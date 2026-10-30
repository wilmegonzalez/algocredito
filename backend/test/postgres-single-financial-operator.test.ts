import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';

const enabled=process.env.RUN_POSTGRES_TESTS==='1';
test('PostgreSQL177: una identidad operadora estable por tenant',{skip:!enabled},async t=>{
 assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
 const {default:pg}=await import('pg');
 const admin=new pg.Client({connectionString:process.env.APP_TEST_DATABASE_URL});await admin.connect();
 const runtime=new pg.Client({connectionString:process.env.ACCOUNTS_RUNTIME_DATABASE_URL});await runtime.connect();
 const {seedCashTenant}=await import('./helpers/cash-fixture.js');
 const {purgeTenant}=await import('./helpers/purge-tenant.js');
 const fixtures:Array<Awaited<ReturnType<typeof seedCashTenant>>>=[];
 t.after(async()=>{try{for(const f of fixtures)await purgeTenant(admin,f.tenantId);}finally{await runtime.end();await admin.end();}});
 const ctx=async(c:typeof admin,tenant:string)=>{await c.query("SELECT set_config('app.tenant_id',$1,false),set_config('app.branch_all','true',false)",[tenant]);};
 const fixture=async(label:string,person=false)=>{const f=await seedCashTenant(admin,{label});fixtures.push(f);
  await admin.query(`UPDATE organizations SET legal_name=$2,entity_type=$3,tax_id_type=$4,tax_id=$5 WHERE id=$1`,
   [f.tenantId,label,person?'PERSON':'COMPANY',person?'CEDULA':'RNC',person?'00113918205':'130862346']);return f;};
 await t.test('RED176: la identidad estable no existía',async()=>{
  assert.equal((await admin.query("SELECT to_regclass('public.tenant_operator_versions') IS NOT NULL AS present")).rows[0].present,true);
 });
 if(!(await admin.query("SELECT to_regclass('public.tenant_operator_versions') IS NOT NULL AS present")).rows[0].present)return;
 const direct=await fixture('Operadora directa177');const person=await fixture('Prestamista propio177',true);
 await t.test('empresa y persona propia conservan identidad sin exigir cuentas',async()=>{
  for(const f of [direct,person]){await ctx(runtime,f.tenantId);await runtime.query('SELECT financial_operator_pin_177($1)',[f.tenantId]);
   const v=(await runtime.query('SELECT * FROM financial_operator_current_177($1)',[f.tenantId])).rows[0];
   assert.equal(v.source,'DIRECT');assert.equal(v.entity_type,f===person?'PERSON':'COMPANY');assert.equal(v.version,1);
   await runtime.query('SELECT financial_operator_pin_177($1)',[f.tenantId]);assert.equal((await runtime.query('SELECT count(*)::int AS n FROM tenant_operator_versions')).rows[0].n,1);
  }
 });
 await t.test('cambiar facturación no cambia al operador ni autoriza sustitución',async()=>{
  await ctx(admin,direct.tenantId);await admin.query("UPDATE organizations SET legal_name='Otro nombre comercial' WHERE id=$1",[direct.tenantId]);
  const v=(await admin.query('SELECT * FROM financial_operator_current_177($1)',[direct.tenantId])).rows[0];assert.equal(v.legal_name,'Operadora directa177');
  await assert.rejects(admin.query(`INSERT INTO tenant_operator_versions(tenant_id,version,source,entity_type,tax_id_type,tax_id,legal_name,origin,reason)
   VALUES($1,2,'DIRECT','COMPANY','RNC','101010632','Otra institución','NAME_UPDATE','No autorizado')`,[direct.tenantId]),/FINANCIAL_OPERATOR_SUBSTITUTION_FORBIDDEN/);
 });
 await t.test('versiones son append-only y el runtime no cruza tenants',async()=>{
  await ctx(runtime,person.tenantId);
  assert.equal((await runtime.query('SELECT count(*)::int AS n FROM tenant_operator_versions WHERE tenant_id=$1',[direct.tenantId])).rows[0].n,0);
  await assert.rejects(runtime.query("UPDATE tenant_operator_versions SET legal_name='Otro nombre'"));
  await assert.rejects(runtime.query('DELETE FROM tenant_operator_versions'));
  await assert.rejects(runtime.query('SELECT financial_operator_history_177($1)',[direct.tenantId]),/FINANCIAL_OPERATOR_TENANT_REQUIRED/);
  await runtime.query("SELECT set_config('app.tenant_id','',false)");assert.equal((await runtime.query('SELECT count(*)::int AS n FROM tenant_operator_versions')).rows[0].n,0);
 });
 await t.test('todas las raíces existentes tienen guarda y no se usa saldo para fijar identidad',async()=>{
  const roots=(await admin.query('SELECT financial_operator_roots_177() AS roots')).rows[0].roots as string[];
  assert.ok(roots.includes('loan_contracts')&&roots.includes('cash_session_closures')&&roots.includes('customer_account_statements'));
  for(const root of roots)assert.equal((await admin.query(`SELECT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass($1) AND tgname='a_operator_fact_guard_177' AND tgenabled='O') AS guarded`,[root])).rows[0].guarded,true,root);
 });
 await t.test('nombre distinto exige evidencia jurídica y OWNER',async()=>{
  await ctx(runtime,direct.tenantId);
  await assert.rejects(runtime.query(`INSERT INTO tenant_operator_versions(tenant_id,version,source,entity_type,tax_id_type,tax_id,legal_name,origin,reason,actor_id)
   VALUES($1,2,'DIRECT','COMPANY','RNC','130862346','Nombre nuevo','NAME_UPDATE','Cambio documentado',$2)`,[direct.tenantId,direct.ownerId]),/FINANCIAL_OPERATOR_NAME_EVIDENCE_REQUIRED/);
 });
});
