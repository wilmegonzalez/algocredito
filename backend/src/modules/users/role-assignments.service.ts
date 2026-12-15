import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../../core/config/environment.js';
import type { RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { canAdministerRolePermissions, grantsPermission, OWNER_ONLY_GRANT_PERMISSIONS,
  PERMISSION_KEYS } from '../../core/security/permissions.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { SYSTEM_ACTOR_IDS, SYSTEM_ROLE_CODES } from '../../shared/system-actors.js';
import { audit } from '../../shared/utils.js';
import { usersRepository as repository } from './users.repository.js';

const id = z.string().uuid().transform(value => value.toLowerCase());
const roles = z.array(id).max(100);
const change = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('ADD'), membershipId: id, roleIds: roles.min(1) }).strict(),
  z.object({ operation: z.literal('REMOVE'), membershipId: id, roleIds: roles.min(1) }).strict(),
  z.object({ operation: z.literal('REPLACE'), membershipId: id, roleIds: roles.min(1) }).strict(),
  z.object({ operation: z.literal('TRANSFER'), membershipId: id, fromRoleId: id, toRoleId: id }).strict()
]);
const body = z.object({
  changes: z.array(change).min(1).max(100),
  confirmation: z.string().regex(/^[a-f0-9]{64}$/).optional()
}).strict().refine(input => new Set(input.changes.map(item => item.membershipId)).size === input.changes.length,
  'Incluye cada usuario una sola vez en el lote.');

type AssignedRole = { id: string; code: string; is_owner: boolean; permissions: string[] };
type Member = { id: string; user_id: string; role_id: string; name: string; active: boolean };
const deny = (message: string): never => { throw { status: 403, code: 'ROLE_ASSIGNMENT_FORBIDDEN', message }; };

export const changeRoleAssignments: RequestHandler = async (req,res,next) => {
  try {
    const auth = authOf(req);
    const input = body.parse(req.body);
    const branch = branchContextOf(req);
    const result = await repository.withTenant(auth.tenantId, async db => {
      const schema = (await db.query('SELECT max(version)::int AS version FROM schema_migrations')).rows[0]?.version;
      if (!schema || schema<237) {
        throw { status:503,code:'ROLE_ASSIGNMENTS_SCHEMA_REQUIRED',message:'La administración por lote requiere el esquema 237 de permisos.' };
      }
      const ids = [...input.changes.map(item => item.membershipId), auth.membershipId];
      const members = await db.query<Member>(`SELECT m.id,m.user_id,m.role_id,u.name,m.is_active AND u.is_active AS active
        FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 AND m.id=ANY($2::uuid[])
        ORDER BY m.id FOR UPDATE OF m FOR SHARE OF u`, [auth.tenantId,ids]);
      const actor = members.rows.find(member => member.id===auth.membershipId);
      if (!actor?.active || actor.user_id!==auth.userId) deny('Tu membresía ya no está habilitada.');
      const session = await db.query(`SELECT 1 FROM auth_sessions WHERE tenant_id=$1 AND id=$2
        AND user_id=$3 AND membership_id=$4 AND revoked_at IS NULL AND expires_at>CURRENT_TIMESTAMP
        FOR SHARE`, [auth.tenantId,auth.sessionId,auth.userId,auth.membershipId]);
      if (!session.rowCount) {
        throw { status:401, code:'SESSION_REVOKED', message:'Tu sesión ya no está habilitada. Vuelve a iniciar sesión.' };
      }
      const links = await db.query<{ membership_id:string; role_id:string }>(`SELECT membership_id,role_id FROM membership_roles
        WHERE tenant_id=$1 AND membership_id=ANY($2::uuid[]) ORDER BY membership_id,role_id`,[auth.tenantId,ids]);
      const roleIds = [...links.rows.map(link=>link.role_id),...input.changes.flatMap(item=>
        item.operation==='TRANSFER' ? [item.fromRoleId,item.toRoleId] : item.roleIds)];
      const catalog = await db.query<AssignedRole>(`SELECT id,code,is_owner,permissions FROM roles
        WHERE tenant_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR SHARE`,[auth.tenantId,roleIds]);
      const byId = new Map(catalog.rows.map(role=>[role.id,role]));
      const assigned = (memberId:string) => links.rows.filter(link=>link.membership_id===memberId).map(link=>link.role_id);
      const permissions = (ids: string[]) => [...new Set(ids.flatMap(roleId=>byId.get(roleId)?.permissions??[]))].sort();
      const live = {...auth, permissions:permissions(assigned(auth.membershipId))};
      const owner = assigned(auth.membershipId).some(roleId=>byId.get(roleId)?.is_owner);
      if (!grantsPermission(live.permissions,'team.manage')) deny('Tu acceso ya no permite administrar usuarios.');
      const viewAll = grantsPermission(live.permissions,'branches.view-all');
      if (branch.mode==='ALL' && (!viewAll || !branch.canViewAll)) deny('Tu acceso ya no permite operar en todas las sucursales.');
      const scopedUsers = branch.mode==='ALL' ? null
        : new Set((await db.query<{ user_id:string }>(`SELECT DISTINCT a.user_id FROM user_branch_assignments a
          JOIN branches b ON (a.tenant_id,a.branch_id)=(b.tenant_id,b.id)
          WHERE a.tenant_id=$1 AND a.branch_id=$2 AND a.revoked_at IS NULL
            AND b.status='ACTIVE' AND b.archived_at IS NULL
            AND ($3 OR EXISTS (
              SELECT FROM user_branch_assignments actor_scope
              WHERE (actor_scope.tenant_id,actor_scope.branch_id)=(a.tenant_id,a.branch_id)
                AND actor_scope.user_id=$4 AND actor_scope.revoked_at IS NULL
            ))`, [auth.tenantId,branch.branchId,viewAll,auth.userId])).rows.map(item=>item.user_id));
      const plans = input.changes.map(item=>{
        const member = members.rows.find(member=>member.id===item.membershipId);
        if (!member || member.id===auth.membershipId || (scopedUsers && !scopedUsers.has(member.user_id)) || (SYSTEM_ACTOR_IDS as readonly string[]).includes(member.user_id))
          return deny('Hay una membresía fuera de alcance o protegida.');
        const before = assigned(member.id);
        const mentioned = item.operation==='TRANSFER' ? [item.fromRoleId,item.toRoleId] : item.roleIds;
        for (const roleId of new Set([...before,...mentioned])) {
          const role = byId.get(roleId);
          if (!role || role.is_owner || (SYSTEM_ROLE_CODES as readonly string[]).includes(role.code)
            || (!owner && (!canAdministerRolePermissions({...live,isTenantOwner:owner},role.permissions)
              || role.permissions.some(key=>(OWNER_ONLY_GRANT_PERMISSIONS as readonly string[]).includes(key)))))
            deny('El lote contiene roles protegidos, superiores a tu acceso o ajenos a la empresa.');
        }
        const after = new Set(before);
        if (item.operation==='REPLACE') {
          after.clear();
          item.roleIds.forEach(roleId=>after.add(roleId));
        } else if (item.operation==='TRANSFER') {
          if (!after.delete(item.fromRoleId)) throw { status:409, code:'ROLE_TRANSFER_STALE', message:'Un usuario ya no pertenece al rol de origen.' };
          after.add(item.toRoleId);
        } else {
          for (const roleId of item.roleIds) {
            if (item.operation==='ADD') after.add(roleId);
            else after.delete(roleId);
          }
        }
        if (!after.size) throw { status:409, code:'ROLE_ASSIGNMENT_EMPTY', message:'Reemplaza el último rol antes de retirarlo.' };
        const next = [...after].sort();
        const oldKeys=permissions(before), newKeys=permissions(next);
        const gained=PERMISSION_KEYS.filter(key=>!grantsPermission(oldKeys,key)&&grantsPermission(newKeys,key));
        const lost=PERMISSION_KEYS.filter(key=>grantsPermission(oldKeys,key)&&!grantsPermission(newKeys,key));
        return { member,before,next,oldKeys,newKeys,gained,lost };
      }).sort((a,b)=>a.member.id.localeCompare(b.member.id));
      const confirmation = createHmac('sha256',config.JWT_SECRET).update('role-assignments:preview:v1:')
        .update(JSON.stringify([auth.tenantId,auth.membershipId,auth.sessionId,branch.branchId,input.changes,plans])).digest('hex');
      if (input.confirmation && !timingSafeEqual(Buffer.from(input.confirmation,'hex'),Buffer.from(confirmation,'hex'))) {
        throw { status:409, code:'ROLE_ASSIGNMENT_STALE', message:'El acceso cambió. Vuelve a previsualizar el lote.' };
      }
      if (input.confirmation) {
        for (const plan of plans) {
          if (plan.before.length===plan.next.length && plan.before.every(roleId=>plan.next.includes(roleId))) continue;
          await apply(db,auth.tenantId,auth.userId,plan.member,plan.next);
          await audit(db,auth.tenantId,auth.userId,'MEMBERSHIP_ROLE_SET_CHANGED','membership',plan.member.id,
            { previousRoleIds:plan.before,roleIds:plan.next,granted:plan.gained,revoked:plan.lost });
        }
      }
      return { confirmation, applied:Boolean(input.confirmation), users:plans.map(plan=>({
        membershipId:plan.member.id,name:plan.member.name,gained:plan.gained,lost:plan.lost
      })) };
    });
    res.setHeader('Cache-Control','private, no-store');
    res.json(result);
  } catch(error) {
    next(error);
  }
};

async function apply(db: PoolClient, tenantId:string, actorId:string, member:Member, next:string[]) {
  // The historical non-null FK remains a projection for older clients. Keep
  // its current value as long as that role still belongs to the set.
  const displayId=next.includes(member.role_id)?member.role_id:next[0]!;
  await db.query(`INSERT INTO membership_roles(tenant_id,membership_id,user_id,role_id,assigned_by)
    SELECT $1,$2,$3,r.id,$5 FROM unnest($4::uuid[]) r(id)
    ON CONFLICT (tenant_id,membership_id,role_id) DO NOTHING`,[tenantId,member.id,member.user_id,next,actorId]);
  await db.query('DELETE FROM membership_roles WHERE tenant_id=$1 AND membership_id=$2 AND NOT (role_id=ANY($3::uuid[]))',
    [tenantId,member.id,next]);
  if (displayId!==member.role_id) {
    await db.query(`UPDATE memberships SET role_id=$3
      WHERE tenant_id=$1 AND id=$2`,[tenantId,member.id,displayId]);
  }
  await db.query(`UPDATE auth_sessions SET revoked_at=CURRENT_TIMESTAMP,revoked_reason='MEMBERSHIP_ROLES_CHANGED'
    WHERE tenant_id=$1 AND membership_id=$2 AND revoked_at IS NULL`,[tenantId,member.id]);
}
