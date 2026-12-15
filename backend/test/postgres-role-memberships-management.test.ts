import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import {AUTODEBIT_EXECUTOR_ID, ensureAutoDebitExecutor, ensureAutoDebitExecutorMembership} from '../src/shared/system-actors.js';
import type {Request,Response,RequestHandler} from 'express';
import {seedCashTenant,withBranch} from './helpers/cash-fixture.js';
import {purgeAsOwner} from './helpers/owner-cleanup.js';
import {allowPermission} from '../src/core/security/auth.middleware.js';
const enabled=process.env.RUN_POSTGRES_TESTS==='1';
function call(handler:RequestHandler,req:Request):Promise<{status:number;body:any}>{return new Promise((resolve,reject)=>{let status=200;const res={status(n:number){status=n;return res;},json(body:unknown){resolve({status,body});return res;}} as unknown as Response;allowPermission('team.manage')(req,res,()=>{void Promise.resolve(handler(req,res,e=>e?reject(e):resolve({status,body:null}))).catch(reject);});});}
test('PostgreSQL: membresías bidireccionales, deltas atómicos y controles existentes',{skip:!enabled},async t=>{
 const {pool,withTenant}=await import('../src/core/database/database.js');const handlers=await import('../src/modules/users/users.service.js');
 const c=await pool.connect();let f:Awaited<ReturnType<typeof seedCashTenant>>,other:typeof f;
 try{f=await seedCashTenant(c,{label:'Membresías'});other=await seedCashTenant(c,{label:'Otra membresía'});}finally{c.release();}
 const context={...f.branchContext,mode:'ALL' as const,branchId:null,canViewAll:true,allowedBranchIds:[f.branchId]};
 const memberships=(await withTenant(f.tenantId,c=>c.query('SELECT id,user_id,role_id FROM memberships WHERE tenant_id=$1',[f.tenantId]))).rows;
 const target=memberships.find(m=>m.user_id===f.cashierId)!,owner=memberships.find(m=>m.user_id===f.ownerId)!,actor=memberships.find(m=>m.user_id===f.officerId)!;
 const extraUsers:string[]=[];const a=randomUUID(),b=randomUUID();await withTenant(f.tenantId,c=>c.query("INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES($1,$3,'EXTRA_A','A',ARRAY['dashboard.view']),($2,$3,'EXTRA_B','B',ARRAY['clients.view'])",[a,b,f.tenantId]));
 const request=(roleId:string,member=target.id,actorId=f.ownerId,permissions=['*'])=>({auth:{tenantId:f.tenantId,userId:actorId,membershipId:memberships.find(m=>m.user_id===actorId)!.id,role:actorId===f.ownerId?'OWNER':'CUSTOM',roleCode:actorId===f.ownerId?'OWNER':'CUSTOM',permissions},params:{membershipId:member,roleId},body:{}} as unknown as Request);
 const run=(handler:RequestHandler,req:Request)=>withBranch({...f,branchContext:context},()=>call(handler,req));
 const roles=async()=> (await withTenant(f.tenantId,c=>c.query('SELECT role_id FROM membership_roles WHERE tenant_id=$1 AND membership_id=$2',[f.tenantId,target.id]))).rows.map(r=>r.role_id);
 const auditCount=async()=>Number((await withTenant(f.tenantId,c=>c.query("SELECT count(*) FROM audit_logs WHERE tenant_id=$1 AND entity_id=$2 AND action='MEMBER_UPDATED'",[f.tenantId,target.id]))).rows[0].count);
 try{
 await t.test('dos altas concurrentes conservan ambos roles y principal',async()=>{const r=await Promise.all([run(handlers.putMemberRole,request(a)),run(handlers.putMemberRole,request(b))]);assert.deepEqual(r.map(x=>x.status),[200,200]);assert.deepEqual(new Set(await roles()),new Set([target.role_id,a,b]));assert.equal(await auditCount(),2);});
 await t.test('Owner asigna y retira un rol explícito de Cumplimiento sin adquirir sus facultades', async () => {
   const complianceRole = randomUUID();
   await withTenant(f.tenantId, client => client.query(
     "INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES($1,$2,'COMPLIANCE_TEST','Informes',ARRAY['compliance.view','branches.view','branches.view-all','compliance.reports.view'])",
     [complianceRole, f.tenantId]
   ));
   assert.equal((await run(handlers.putMemberRole, request(complianceRole, target.id, f.officerId, ['team.manage']))).status, 403);
   assert.equal((await run(handlers.putMemberRole, request(complianceRole))).status, 200);
   assert.ok((await roles()).includes(complianceRole));
   assert.equal((await run(handlers.deleteMemberRole, request(complianceRole))).status, 200);
   assert.ok(!(await roles()).includes(complianceRole));
 });
 await t.test('reintento idempotente no duplica relación ni auditoría',async()=>{const before=await auditCount();await Promise.all(Array.from({length:4},()=>run(handlers.putMemberRole,request(a))));assert.equal((await roles()).filter(r=>r===a).length,1);assert.equal(await auditCount(),before);});
 await t.test('retiro conserva otras relaciones y auditoría previous/next',async()=>{assert.equal((await run(handlers.deleteMemberRole,request(a))).status,200);assert.deepEqual(new Set(await roles()),new Set([target.role_id,b]));const audit=(await withTenant(f.tenantId,c=>c.query("SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND entity_id=$2 AND action='MEMBER_UPDATED' ORDER BY created_at DESC LIMIT 1",[f.tenantId,target.id]))).rows[0].metadata;assert.ok(audit.previous.additionalRoleIds.includes(a));assert.ok(!audit.next.additionalRoleIds.includes(a));});
 await t.test('gestión institucional de acceso conserva las asignaciones de sucursal', async () => {
   const north = await withTenant(f.tenantId, async client => {
     const inserted = await client.query(`INSERT INTO branches(tenant_id,code,name,currency,timezone,is_main,status)
       SELECT tenant_id,'MEMBER_NORTH','Norte',currency,timezone,false,'ACTIVE' FROM branches WHERE id=$1
       RETURNING id`, [f.branchId]);
     const id = inserted.rows[0].id;
     await client.query(`INSERT INTO user_branch_assignments(tenant_id,user_id,branch_id)
       VALUES($1,$2,$3)`, [f.tenantId,target.user_id,id]);
     return id;
   });
   const branchAssignments = () => withTenant(f.tenantId, async client => (await client.query(
     'SELECT branch_id, is_primary, revoked_at FROM user_branch_assignments WHERE tenant_id=$1 AND user_id=$2 ORDER BY branch_id',
     [f.tenantId,target.user_id])).rows);
   const original = await branchAssignments();
   assert.ok(original.some(row => row.branch_id === north));
   const scoped = {...f,branchContext:{...context,mode:'BRANCH' as const,branchId:f.branchId,canViewAll:false}};
   assert.equal((await withBranch(scoped,()=>call(handlers.putMemberRole,request(a)))).status,200);
   assert.deepEqual(await branchAssignments(),original);
   assert.equal((await withBranch(scoped,()=>call(handlers.deleteMemberRole,request(a)))).status,200);
   assert.deepEqual(await branchAssignments(),original);
 });
 await t.test('retira el rol heredado si queda otro, conserva el último y protege propietario y autoasignación', async () => {
  assert.equal((await run(handlers.deleteMemberRole, request(target.role_id))).status, 200);
  assert.deepEqual(await roles(), [b]);
  assert.equal((await run(handlers.deleteMemberRole, request(b))).status, 409);
  assert.deepEqual(await roles(), [b]);
  assert.equal((await run(handlers.putMemberRole, request(owner.role_id))).status, 400);
  assert.equal((await run(handlers.deleteMemberRole, request(owner.role_id, owner.id))).status, 403);
  assert.equal((await run(handlers.putMemberRole, request(a, actor.id, f.officerId))).status, 400);
  assert.equal((await run(handlers.putMemberRole, request(target.role_id))).status, 200);
 });
 await t.test('las identidades técnicas no admiten cambios desde Usuarios', async () => {
  const technical = await withTenant(f.tenantId, async client => {
   await ensureAutoDebitExecutor(client);
   await ensureAutoDebitExecutorMembership(client, f.tenantId);
   return (await client.query('SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2',
    [f.tenantId, AUTODEBIT_EXECUTOR_ID])).rows[0].id;
  });
  assert.equal((await run(handlers.putMemberRole, request(a, technical))).status, 403);
  assert.equal((await run(handlers.deleteMemberRole, request(a, technical))).status, 403);
 });
 await t.test('sin team.manage denegado en middleware',async()=>{assert.equal((await run(handlers.putMemberRole,request(a,target.id,f.officerId,['team.view']))).status,403);});
 await t.test('IDOR: membresía y rol de otra empresa invisibles',async()=>{const foreign=(await withTenant(other.tenantId,c=>c.query('SELECT id,role_id FROM memberships WHERE tenant_id=$1 LIMIT 1',[other.tenantId]))).rows[0];assert.equal((await run(handlers.putMemberRole,request(a,foreign.id))).status,404);assert.equal((await run(handlers.putMemberRole,request(foreign.role_id))).status,400);});
 await t.test('mismo usuario en otra empresa conserva sus relaciones (RLS efectivo)',async()=>{const row=(await withTenant(other.tenantId,c=>c.query('SELECT id FROM roles WHERE tenant_id=$1 AND is_owner=false LIMIT 1',[other.tenantId]))).rows[0];await withTenant(other.tenantId,c=>c.query("INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'CUSTOM',$3)",[other.tenantId,f.cashierId,row.id]));const visible=await withTenant(f.tenantId,c=>c.query('SELECT tenant_id FROM membership_roles WHERE tenant_id=$1',[other.tenantId]));assert.equal(visible.rowCount,0);assert.equal((await run(handlers.putMemberRole,request(a))).status,200);assert.equal((await withTenant(other.tenantId,c=>c.query('SELECT count(*)::int AS n FROM membership_roles WHERE tenant_id=$1 AND user_id=$2',[other.tenantId,f.cashierId]))).rows[0].n,1);});
 await t.test('actor revocado después de autenticar y antes de ejecutar: denegado',async()=>{await withTenant(f.tenantId,c=>c.query('UPDATE memberships SET is_active=false WHERE id=$1',[actor.id]));assert.equal((await run(handlers.putMemberRole,request(a,target.id,f.officerId,['*']))).status,403);await withTenant(f.tenantId,c=>c.query('UPDATE memberships SET is_active=true WHERE id=$1',[actor.id]));});
 await t.test('escalamiento: rol superior y objetivo superior denegados',async()=>{await withTenant(f.tenantId,c=>c.query("UPDATE roles SET permissions=ARRAY['team.view','team.manage'] WHERE id=$1",[actor.role_id]));assert.equal((await run(handlers.putMemberRole,request(b,target.id,f.officerId,['team.manage']))).status,403);});
 await t.test('no concede un rol superior a un objetivo de acceso mínimo',async()=>{
  const lowUser=randomUUID(),lowRole=randomUUID();extraUsers.push(lowUser);
  const low=await withTenant(f.tenantId,async c=>{
   await c.query("INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES($1,$2,'MINIMUM','Mínimo',ARRAY[]::text[])",[lowRole,f.tenantId]);
   await c.query("INSERT INTO users(id,name,username,email,password_hash) VALUES($1,'Acceso mínimo',$2,$3,'integration-test')",[lowUser,lowUser,`${lowUser}@example.test`]);
   return (await c.query("INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'CUSTOM',$3) RETURNING id",[f.tenantId,lowUser,lowRole])).rows[0].id;
  });
  const result=await run(handlers.putMemberRole,request(b,low,f.officerId,['team.manage']));assert.equal(result.status,403);assert.match(result.body.message,/asignar un rol con permisos superiores/);
 });
 await t.test('una sesión de la misma persona en otra empresa no se revoca',async()=>{
  const foreignSession=randomUUID();await withTenant(other.tenantId,async c=>{
   const m=(await c.query('SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2',[other.tenantId,f.cashierId])).rows[0];
   await c.query("INSERT INTO auth_sessions(id,tenant_id,membership_id,user_id,auth_version,expires_at,key_thumbprint,public_jwk,refresh_family_id,current_refresh_token_hash,refresh_expires_at,dpop_nonce) VALUES($1,$2,$3,$4,1,now()+interval '1 hour',repeat('c',43),'{}',gen_random_uuid(),repeat('b',64),now()+interval '1 day','nonce')",[foreignSession,other.tenantId,m.id,f.cashierId]);
  });
  assert.equal((await run(handlers.deleteMemberRole,request(a))).status,200);
  assert.equal((await run(handlers.putMemberRole,request(a))).status,200);
  assert.equal((await withTenant(other.tenantId,c=>c.query('SELECT revoked_at FROM auth_sessions WHERE id=$1',[foreignSession]))).rows[0].revoked_at,null);
 });
 await t.test('solo revoca sesiones del objetivo y tenant cambiado; reintento conserva sesiones nuevas',async()=>{const session=randomUUID(),ownSession=randomUUID();await withTenant(f.tenantId,async c=>{for(const [id,m] of [[session,target],[ownSession,owner]] as const)await c.query("INSERT INTO auth_sessions(id,tenant_id,membership_id,user_id,auth_version,expires_at,key_thumbprint,public_jwk,refresh_family_id,current_refresh_token_hash,refresh_expires_at,dpop_nonce) VALUES($1,$2,$3,$4,1,now()+interval '1 hour',repeat('c',43),'{}',gen_random_uuid(),repeat('b',64),now()+interval '1 day','nonce')",[id,f.tenantId,m.id,m.user_id]);});await run(handlers.deleteMemberRole,request(a));let rows=(await withTenant(f.tenantId,c=>c.query('SELECT id,revoked_at,revoked_reason FROM auth_sessions WHERE id=ANY($1::uuid[])',[[session,ownSession]]))).rows;assert.ok(rows.find(r=>r.id===session).revoked_at);assert.equal(rows.find(r=>r.id===session).revoked_reason,'MEMBERSHIP_ROLES_CHANGED');assert.equal(rows.find(r=>r.id===ownSession).revoked_at,null);await withTenant(f.tenantId,c=>c.query('UPDATE auth_sessions SET revoked_at=null, revoked_reason=null WHERE id=$1',[session]));await run(handlers.deleteMemberRole,request(a));assert.equal((await withTenant(f.tenantId,c=>c.query('SELECT revoked_at FROM auth_sessions WHERE id=$1',[session]))).rows[0].revoked_at,null);});
 await t.test('auditoría obligatoria fallida revierte relación y revocación de sesiones',async()=>{
  const admin=process.env.SECURITY_SWEEP_OWNER_URL?new pg.Pool({connectionString:process.env.SECURITY_SWEEP_OWNER_URL}):pool;
  const before=new Set(await roles()),beforeAudit=await auditCount();
  const sessions=(await withTenant(f.tenantId,c=>c.query('SELECT id,revoked_at,revoked_reason FROM auth_sessions WHERE tenant_id=$1 ORDER BY id',[f.tenantId]))).rows;
  try{
   await admin.query(`CREATE FUNCTION public.test_membership_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='MEMBER_UPDATED' THEN RAISE EXCEPTION 'synthetic mandatory audit failure'; END IF; RETURN NEW; END $$`);
   await admin.query('CREATE TRIGGER test_membership_audit_failure BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION public.test_membership_audit_failure()');
   await assert.rejects(()=>run(handlers.deleteMemberRole,request(b)),/synthetic mandatory audit failure/);
   assert.deepEqual(new Set(await roles()),before);assert.equal(await auditCount(),beforeAudit);
   assert.deepEqual((await withTenant(f.tenantId,c=>c.query('SELECT id,revoked_at,revoked_reason FROM auth_sessions WHERE tenant_id=$1 ORDER BY id',[f.tenantId]))).rows,sessions);
  }finally{await admin.query('DROP TRIGGER IF EXISTS test_membership_audit_failure ON audit_logs');await admin.query('DROP FUNCTION IF EXISTS public.test_membership_audit_failure()');if(admin!==pool)await admin.end();}
 });
 await t.test('UUID inválido y payload ajeno no se aceptan ni alteran relaciones',async()=>{
  const before=new Set(await roles());
  await assert.rejects(()=>run(handlers.putMemberRole,request('texto')),/UUID/i);
  const malicious=request(a);malicious.body={tenantId:other.tenantId,isActive:false,roleId:owner.role_id};
  await assert.rejects(()=>run(handlers.putMemberRole,malicious),/Unrecognized|unrecognized/);
  assert.deepEqual(new Set(await roles()),before);
 });
 await t.test('conflicto alta/baja concurrente equivale a algún orden serial, sin duplicados',async()=>{const results=await Promise.all([run(handlers.putMemberRole,request(a)),run(handlers.deleteMemberRole,request(a)),run(handlers.putMemberRole,request(b))]);assert.ok(results.every(r=>r.status===200));const result=await roles();assert.equal(result.filter(r=>r===b).length,1);assert.ok(result.includes(target.role_id));assert.equal(result.length,new Set(result).size);});
 }finally{try{await purgeAsOwner(pool,[other.tenantId,f.tenantId],[other.ownerId,other.officerId,other.cashierId,f.ownerId,f.officerId,f.cashierId,...extraUsers]);}finally{await pool.end();}}
});
