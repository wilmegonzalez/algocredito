import type { RequestHandler } from 'express';
import { z } from 'zod';
import { PERMISSION_CATALOG, grantsPermission } from '../../core/security/permissions.js';
import { permissionConflicts } from './permission-sod.js';
import { resolveMembershipAccessPolicy } from '../schedules/access-policy.service.js';
import { createDetailedReportCsv, createDetailedReportXlsx, type DetailedExportReport } from '../reports/report-export.service.js';
import { audit } from '../../shared/utils.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { SYSTEM_ACTOR_IDS, SYSTEM_ROLE_CODES } from '../../shared/system-actors.js';
import { rolesRepository } from './roles.repository.js';

const querySchema = z.object({
  permission: z.string().trim().min(1).max(120),
  search: z.string().trim().max(120).default(''),
  format: z.enum(['csv','xlsx']).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1)
}).strict();

export const permissionAudit: RequestHandler = async (req, res, next) => {
  try {
    const { permission, search, page, format } = querySchema.parse(req.query);
    if (!PERMISSION_CATALOG.some(group => group.permissions.some(item => item.key === permission))) {
      throw { status: 400, code: 'PERMISSION_UNKNOWN', message: 'Selecciona un permiso del catálogo.' };
    }
    const auth = authOf(req);
    const branch = branchContextOf(req);
    const institutional = (branch.mode === 'ALL' && branch.canViewAll);
    if (format && !grantsPermission(auth.permissions,'reports.export')) {
      throw { status:403, code:'PERMISSION_EXPORT_FORBIDDEN', message:'Necesitas permiso para exportar reportes.' };
    }
    const limit = format ? 501 : 26;
    const rows = await rolesRepository.withTenant(auth.tenantId, async client => {
      const roles = await client.query<{ id: string; name: string; permissions: string[]; isOwner: boolean }>(
        `SELECT id,name,permissions,is_owner AS "isOwner" FROM roles
          WHERE tenant_id=$1 AND code<>ALL($2::text[]) ORDER BY lower(name),id`,
        [auth.tenantId, [...SYSTEM_ROLE_CODES]]);
      const granting = roles.rows.filter(role => grantsPermission(role.permissions, permission));
      const result = await client.query(
        `WITH visible AS (
          SELECT m.id,m.user_id AS "userId",u.name,u.username,
            (m.is_active AND u.is_active) AS active,u.must_change_password AS "requiresPasswordChange",
            m.mfa_enrollment_pending AS "mfaEnrollmentPending", m.assigned_portfolio_scope AS "assignedPortfolioScope", m.owner_managed_schedule AS "ownerManagedSchedule",
            membership_effective_permissions_058(m.tenant_id,m.id) AS permissions
          FROM memberships m JOIN users u ON u.id=m.user_id
          WHERE m.tenant_id=$1 AND m.user_id<>ALL($2::uuid[])
            AND ($3='' OR strpos(lower(concat_ws(' ',u.name,u.username)),lower($3))>0)
            AND ($4::boolean OR EXISTS (SELECT 1 FROM user_branch_assignments a
              WHERE a.tenant_id=m.tenant_id AND a.user_id=m.user_id
                AND a.revoked_at IS NULL AND a.branch_id=ANY($5::uuid[]))
              OR ($5::uuid[] <> ARRAY[]::uuid[] AND EXISTS (
                SELECT 1 FROM branches accessible WHERE accessible.tenant_id=m.tenant_id
                  AND accessible.id=ANY($5::uuid[]) AND accessible.status='ACTIVE' AND accessible.archived_at IS NULL
                  AND membership_effective_permissions_058(m.tenant_id,m.id) && ARRAY['*','branches.view-all']
              )))
        ), matching AS (
          SELECT * FROM visible WHERE $6=ANY(permissions)
            OR ($7::boolean AND '*'=ANY(permissions))
        ), current_page AS (
          SELECT * FROM matching ORDER BY lower(name),id LIMIT $11 OFFSET $8
        )
        SELECT p.id,p."userId",p.name,p.username,p.active,p."requiresPasswordChange",p."mfaEnrollmentPending",p."assignedPortfolioScope",p."ownerManagedSchedule",p.permissions,
          COALESCE((SELECT json_agg(json_build_object('id',r.id,'name',r.name) ORDER BY lower(r.name),r.id)
            FROM membership_roles link JOIN roles r ON r.tenant_id=link.tenant_id AND r.id=link.role_id
            WHERE link.tenant_id=$1 AND link.membership_id=p.id
              AND r.code<>ALL($9::text[]) AND (r.id=ANY($10::uuid[]))), '[]'::json) AS roles,
          COALESCE((SELECT json_agg(json_build_object('id',b.id,'name',b.name) ORDER BY lower(b.name),b.id)
            FROM branches b
            WHERE b.tenant_id=$1 AND b.status='ACTIVE' AND b.archived_at IS NULL
              AND ($4::boolean OR b.id=ANY($5::uuid[]))
              AND (p.permissions && ARRAY['*','branches.view-all'] OR EXISTS (
                SELECT 1 FROM user_branch_assignments a
                WHERE a.tenant_id=$1 AND a.branch_id=b.id AND a.user_id=p."userId" AND a.revoked_at IS NULL)))
            , '[]'::json) AS branches
        FROM current_page p ORDER BY lower(p.name),p.id`,
        [auth.tenantId, [...SYSTEM_ACTOR_IDS], search,institutional,
          branch.branchId ? [branch.branchId] : branch.allowedBranchIds, permission,
          grantsPermission(['*'], permission), format ? 0 : (page - 1) * 25, [...SYSTEM_ROLE_CODES], granting.map(role => role.id),limit]);
      if (format && result.rows.length===limit) throw {status:413,code:'PERMISSION_EXPORT_LIMIT',
        message:'Acota la búsqueda. La exportación admite hasta 500 usuarios.'};
      const users = await Promise.all(result.rows.slice(0,format ? limit : 25).map(async row=>{
        const { permissions, ...member } = row;
        const policy = member.active ? await resolveMembershipAccessPolicy(client, {
          tenantId:auth.tenantId,membershipId:member.id,userId:member.userId
        }) : null;
        const restrictions=[
          ...(!member.active?['Cuenta inactiva']:[]),
          ...(member.requiresPasswordChange?['Cambio de contraseña pendiente']:[]),
          ...(member.mfaEnrollmentPending?['Segundo factor pendiente']:[]),
          ...(member.ownerManagedSchedule ? ['Horario reservado al propietario'] : []),
          ...(member.assignedPortfolioScope ? ['Acceso restringido a la cartera asignada'] : []),
          ...(!member.branches.length?['Sin sucursal autorizada en este alcance']:[]),
          ...(policy && !policy.evaluation.allowed?['Fuera del horario autorizado']:[])
        ];
        return {...member,scope:(member.assignedPortfolioScope || permissions.includes('portfolio.assigned'))?'Cartera asignada':
          grantsPermission(permissions,'branches.view-all')?'Institucional':'Sucursales asignadas',
          schedule:policy?.scheduleName??null,restrictions,conflicts:permissionConflicts(permissions,permission)};
      }));
      if (!format) return { roles: granting.map(({ id, name, isOwner }) => ({ id, name, isOwner })),users,
        page, hasMore: result.rows.length>25,canExport:grantsPermission(auth.permissions,'reports.export') };
      const organization=(await client.query(`SELECT name,currency,timezone,(now() AT TIME ZONE timezone)::date::text AS date
        FROM organizations WHERE id=$1`,[auth.tenantId])).rows[0];
      const report:DetailedExportReport={
        definition:{title:'Matriz inversa de acceso',description:'Autorizaciones, alcance y restricciones vigentes',supportsDateRange:false,
          columns:[['name','Persona'],['origin','Roles de origen'],['scope','Alcance'],['branches','Sucursales'],
            ['restrictions','Restricciones'],['conflicts','Conflictos potenciales y guardas']].map(([key,label])=>({key:key!,label:label!,type:'text'}))},
        organization,period:{from:organization.date,to:organization.date,operationalDate:organization.date},
        filters:{Permiso:permission,Alcance:institutional?'Institucional':'Sucursal'},summary:[],
        rows:users.map((user,index)=>({
          name:grantsPermission(auth.permissions,'sensitive.export')?user.name:`Usuario ${index+1}`,
          origin:user.roles.map((r:{name:string})=>r.name).join(', '),scope:user.scope,
          branches:user.branches.map((branch:{name:string})=>branch.name).join(', '),
          restrictions:user.restrictions.join(', '),conflicts:user.conflicts.map((c: ReturnType<typeof permissionConflicts>[number])=>c.restriction?`${c.label} · Control del expediente: ${c.restriction}`:`Combinación potencial: ${c.label}`).join(', ')
        }))
      };
      const buffer=format==='csv'?createDetailedReportCsv(report):await createDetailedReportXlsx(report);
      await audit(client,auth.tenantId,auth.userId,'PERMISSION_MATRIX_EXPORTED','permission_matrix',auth.membershipId,
        {permission,format,institutional,count:users.length});
      return {buffer};
    }, { readOnlySnapshot: !format });
    res.setHeader('Cache-Control', 'private, no-store');
    if ('buffer' in rows && rows.buffer) {
      res.type(format==='csv'?'text/csv':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .attachment(`matriz-permisos.${format}`).send(rows.buffer);
    } else res.json(rows);
  } catch (error) {
    next(error);
  }
};
