import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {AddressInfo} from 'node:net';
import test from 'node:test';
import express from 'express';
import pg from 'pg';
import {patchProduct} from '../src/modules/products/products.service.js';
import {errorHandler} from '../src/core/http/error.middleware.js';
import {closeDatabase} from '../src/core/database/connection.js';
import type {AuthenticatedRequest} from '../src/shared/types.js';

const enabled=process.env.RUN_POSTGRES_TESTS==='1';
test('PostgreSQL/Zod: PATCH real de nombre/descripción conserva todos los términos omitidos y audita el cambio',{skip:!enabled},async t=>{
 const pool=new pg.Pool({connectionString:process.env.APP_TEST_DATABASE_URL??process.env.DATABASE_URL});
 const db=await pool.connect();const tenant=randomUUID(),actor=randomUUID(),product=randomUUID(),role=randomUUID();
 t.after(async()=>{db.release();await pool.end();await closeDatabase();});
 await db.query("INSERT INTO organizations(id,name,slug,currency,timezone) VALUES($1,'Zod equivalencia',$2,'DOP','America/Santo_Domingo')",[tenant,`zod-${tenant}`]);
 await db.query("INSERT INTO users(id,name,username,email,password_hash) VALUES($1,'Prueba Zod',$2,$3,'synthetic')",[actor,`zod-${actor}`,`${actor}@example.test`]);
 await db.query("SELECT set_config('app.tenant_id',$1,false)",[tenant]);
 await db.query("INSERT INTO roles(id,tenant_id,code,name,permissions,is_system,is_owner) VALUES($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)",[role,tenant]);
 await db.query("INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'OWNER',$3)",[tenant,actor,role]);
 await db.query(`INSERT INTO loan_products(id,tenant_id,name,description,minimum_amount,maximum_amount,annual_interest_rate,
 minimum_interest_rate,maximum_interest_rate,calculation_method,minimum_installments,maximum_installments,allowed_frequencies,
 grace_period_days,late_fee_percent,late_fee_mode,fixed_penalty,charges,required_guarantees,required_documents,approval_rules,is_active,created_by,updated_by)
 VALUES($1,$2,'Original','Descripción original',100,100000,24,12,36,'FRENCH_AMORTIZATION',1,52,ARRAY['MONTHLY'],5,36,'DAILY',10,
 '[{"name":"Servicio","kind":"FIXED","value":25,"category":"SERVICE_FEE","collection":"FIRST_INSTALLMENT"}]',
 '[{"code":"GARANTIA","label":"Garantía","minimum":2,"required":true}]',
 '[{"code":"CEDULA","label":"Identificación","minimum":1,"required":true}]',
 '{"minimumApprovals":2,"requireOwnerAbove":50000}',false,$3,$3)`,[product,tenant,actor]);
 const app=express();app.use(express.json());
 // Auth is fixed only in this fixture; the real service, tenant transaction, SQL and audit run unchanged.
 app.use((req,_res,next)=>{(req as AuthenticatedRequest).auth={tenantId:tenant,userId:actor,roleCode:'OWNER',permissions:['*']} as AuthenticatedRequest['auth'];next();});
 app.patch('/products/:id',patchProduct);app.use(errorHandler);
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
 t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())));
 const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}/products/${product}`;
 const row=async()=> (await db.query('SELECT to_jsonb(p) AS data FROM loan_products p WHERE tenant_id=$1 AND id=$2',[tenant,product])).rows[0].data;
 for(const patch of [{name:'Nombre actualizado'},{description:'Descripción actualizada'}]){
  const before=await row();
  const response=await fetch(url,{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({...patch,reason:'Equivalencia Zod'})});
  assert.equal(response.status,200,await response.text());const after=await row();
  // Bookkeeping already updated by the existing service under Zod3; financial/business columns must be identical.
  const bookkeeping=new Set(['version','updated_at','updated_by','deactivated_at']);
  for(const key of Object.keys(before)) if(!bookkeeping.has(key))assert.deepEqual(after[key],key in patch?patch[key as keyof typeof patch]:before[key],key);
  assert.equal(after.version,before.version+1);assert.equal(after.updated_by,actor);
 }
 const audit=await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND entity_id=$2 AND action='LOAN_PRODUCT_UPDATED'",[tenant,product]);
 assert.equal(audit.rows[0].n,2);
});
