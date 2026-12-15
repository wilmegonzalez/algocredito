import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import test from 'node:test';
import { seedCashTenant, withBranch } from './helpers/cash-fixture.js';

test('237 changes role sets atomically while independent operational restrictions survive', {
  skip: process.env.RUN_PERMISSION_AUDIT_TEST!=='1'
}, async t=>{
  const {pool,withTenant}=await import('../src/core/database/database.js');
  const {changeRoleAssignments}=await import('../src/modules/users/role-assignments.service.js');
  t.after(()=>pool.end());
  const connection=await pool.connect();
  let local, external;
  try { local=await seedCashTenant(connection,{label:'Lotes'}); external=await seedCashTenant(connection,{label:'Otra empresa'}); }
  finally { connection.release(); }
  const {tenantId}=local;
  const actor=await withTenant(tenantId,async db=>(await db.query(
    'SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2',[tenantId,local.ownerId])).rows[0].id);
  const members=await withTenant(tenantId,async db=>(await db.query(
    'SELECT id,role_id,user_id FROM memberships WHERE tenant_id=$1 AND user_id<>$2 ORDER BY id',[tenantId,local.ownerId])).rows);
  const foreign=await withTenant(external.tenantId,async db=>(await db.query(
    'SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2',[external.tenantId,external.cashierId])).rows[0].id);
  const roleId=randomUUID(),destination=randomUUID(),sessionId=randomUUID(),actorSessionId=randomUUID();
  await withTenant(tenantId,async db=>{
    await db.query(`INSERT INTO roles(id,tenant_id,code,name,permissions)
      VALUES ($1,$3,'BATCH_A','Consulta',ARRAY['clients.view']),($2,$3,'BATCH_B','Roles',ARRAY['roles.view'])`,[roleId,destination,tenantId]);
    await db.query(`INSERT INTO auth_sessions(id,tenant_id,membership_id,user_id,auth_version,expires_at,key_thumbprint,
      public_jwk,refresh_family_id,current_refresh_token_hash,refresh_expires_at,dpop_nonce)
      VALUES($1,$2,$3,$4,1,now()+interval '1 hour',repeat('c',43),'{}',gen_random_uuid(),repeat('b',64),now()+interval '1 day','nonce')`,
      [sessionId,tenantId,members[0].id,members[0].user_id]);
    await db.query(`INSERT INTO auth_sessions(id,tenant_id,membership_id,user_id,auth_version,expires_at,key_thumbprint,
      public_jwk,refresh_family_id,current_refresh_token_hash,refresh_expires_at,dpop_nonce)
      VALUES($1,$2,$3,$4,1,now()+interval '1 hour',repeat('d',43),'{}',gen_random_uuid(),repeat('e',64),now()+interval '1 day','nonce')`,
      [actorSessionId,tenantId,actor,local.ownerId]);
  });
  function call(changes:unknown[],confirmation?:string):Promise<any> {
    return withBranch(local,()=>new Promise((resolve,reject)=>{
      const req={auth:{tenantId,membershipId:actor,userId:local.ownerId,sessionId:actorSessionId},
        branchContext:local.branchContext,body:{changes,confirmation}} as unknown as Request;
      const res={setHeader(){},json(value:unknown){resolve(value);}} as unknown as Response;
      void changeRoleAssignments(req,res,reject);
    }));
  }
  const set=async(memberId:string)=>withTenant(tenantId,async db=>(await db.query(
    'SELECT membership_effective_permissions_058($1,$2) AS keys',[tenantId,memberId])).rows[0].keys as string[]);
  const initial=await set(members[0].id);
  const draft=members.map(member=>({membershipId:member.id,operation:'REPLACE',roleIds:[roleId]}));
  const preview=await call(draft);
  assert.ok(preview.users[0].gained.includes('clients.view'));
  assert.deepEqual(await set(members[0].id),initial);
  await assert.rejects(call(draft, '0'.repeat(64)), { status:409 });
  await assert.rejects(call([...draft,{membershipId:foreign,operation:'ADD',roleIds:[destination]}]),{status:403});
  await assert.rejects(call([{membershipId:actor,operation:'ADD',roleIds:[roleId]}]),{status:403});
  assert.deepEqual(await set(members[0].id),initial);
  assert.equal((await call(draft,preview.confirmation)).applied,true);
  for(const member of members) assert.deepEqual(await set(member.id),['clients.view']);
  assert.equal((await withTenant(tenantId,db=>db.query('SELECT revoked_reason FROM auth_sessions WHERE id=$1',[sessionId]))).rows[0].revoked_reason,'MEMBERSHIP_ROLES_CHANGED');
  await assert.rejects(call(draft,preview.confirmation),{status:409});
  const move=members.map(member=>({membershipId:member.id,operation:'TRANSFER',fromRoleId:roleId,toRoleId:destination}));
  const transfer=await call(move);
  assert.deepEqual(transfer.users.map((user:any)=>[user.gained,user.lost]),members.map(()=>[['roles.view'],['clients.view']]));
  await call(move,transfer.confirmation);
  for(const member of members) assert.deepEqual(await set(member.id),['roles.view']);
  await assert.rejects(call([{membershipId:members[0].id,operation:'REMOVE',roleIds:[destination]}]),{status:409});
  assert.equal(Number((await withTenant(tenantId,db=>db.query(`SELECT count(*) FROM audit_logs
    WHERE tenant_id=$1 AND action='MEMBERSHIP_ROLE_SET_CHANGED'`,[tenantId]))).rows[0].count),4);
  const legacyAdminId = randomUUID();
  await withTenant(tenantId, async db => {
    await db.query(`INSERT INTO roles(id,tenant_id,code,name,permissions)
      VALUES ($1,$2,'ADMIN','Administración',ARRAY['roles.view'])`, [legacyAdminId,tenantId]);
    await db.query("UPDATE memberships SET role='ADMIN',role_id=$2,owner_managed_schedule=true,bypass_schedule_restrictions=true,assigned_portfolio_scope=true WHERE id=$1", [members[1].id,legacyAdminId]);
  });
  await withTenant(tenantId, async db => {
    await db.query('UPDATE membership_roles SET is_primary=false WHERE membership_id=$1', [members[1].id]);
    await db.query("UPDATE roles SET name='Nombre personalizado' WHERE id=$1", [legacyAdminId]);
  });
  const replacing = [{ membershipId:members[1].id,operation:'REPLACE',roleIds:[destination] }];
  const replacePreview = await call(replacing);
  assert.deepEqual(replacePreview.users.map((item:any)=>[item.gained,item.lost]), [[[],[]]]);
  await call(replacing,replacePreview.confirmation);
  const policy = await withTenant(tenantId,db=>db.query(
    'SELECT owner_managed_schedule,bypass_schedule_restrictions,assigned_portfolio_scope FROM memberships WHERE id=$1',
    [members[1].id]));
  assert.deepEqual(policy.rows[0], {owner_managed_schedule:true,bypass_schedule_restrictions:true,assigned_portfolio_scope:true});
  const {resolveMembershipAccessPolicy}=await import('../src/modules/schedules/access-policy.service.js');
  const schedule=await withTenant(tenantId, db=>resolveMembershipAccessPolicy(db,{
    tenantId,membershipId:members[1].id,userId:members[1].user_id
  }));
  assert.equal(schedule?.source,'ADMIN_BYPASS');
  assert.equal(schedule?.bypassed,true);
  const {resolveClientScope}=await import('../src/core/security/client-access.js');
  assert.equal(resolveClientScope(['clients.scope.institution','branches.view-all'],true),'portfolio');
  assert.equal(resolveClientScope([],true),'none');

  const {patchTeamByMembershipIdScheduleBypass}=await import('../src/modules/schedules/member-schedule.service.js');
  function changeSchedulePolicy(actorId:string,userId:string,managed:boolean,bypass:boolean) {
    return withBranch(local,()=>new Promise<{status:number;body:any}>((resolve,reject)=>{
      let status=200;
      const req={auth:{tenantId,membershipId:actorId,userId}, params:{membershipId:members[1].id},
        body:{ownerManagedSchedule:managed,bypassScheduleRestrictions:bypass}} as unknown as Request;
      const res={status(code:number){status=code;return this;},json(body:unknown){resolve({status,body});}} as unknown as Response;
      void patchTeamByMembershipIdScheduleBypass(req,res,reject);
    }));
  }
  assert.equal((await changeSchedulePolicy(members[0].id,members[0].user_id,false,false)).status,403);
  assert.equal((await changeSchedulePolicy(actor,local.ownerId,false,true)).status,400);
  assert.equal((await changeSchedulePolicy(actor,local.ownerId,false,false)).body.ownerManagedSchedule,false);
  assert.equal((await changeSchedulePolicy(actor,local.ownerId,true,false)).body.ownerManagedSchedule,true);
  await withTenant(tenantId, db => db.query("UPDATE auth_sessions SET revoked_at=now(),revoked_reason='TEST_REVOKED' WHERE id=$1", [actorSessionId]));
  await assert.rejects(call(draft), { status:401 });
  const ownerRoleId = await withTenant(tenantId, async db => {
    const current = await db.query('SELECT role_id FROM memberships WHERE id=$1', [actor]);
    const role = current.rows[0].role_id;
    await db.query("UPDATE memberships SET role='CUSTOM', role_id=$2 WHERE id=$1", [actor, destination]);
    await db.query("UPDATE memberships SET role='OWNER', role_id=$2 WHERE id=$1", [members[0].id, role]);
    return role;
  });
  assert.deepEqual(await set(actor), ['roles.view']);
  assert.deepEqual(await set(members[0].id), ['*', 'roles.view']);
  const retired = await withTenant(tenantId, db => db.query(
    'SELECT 1 FROM membership_roles WHERE membership_id=$1 AND role_id=$2', [actor, ownerRoleId]));
  assert.equal(retired.rowCount, 0);

});
