import assert from 'node:assert/strict';
import { readFileSync,writeFileSync } from 'node:fs';
import { createHash,randomUUID } from 'node:crypto';
import pg from 'pg';
const url=new URL(process.env.DATABASE_URL!);
assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');assert.equal(url.hostname,'127.0.0.1');
assert.match(url.pathname,/^\/member185_(upgrade|restore)_test$/);
const db=new pg.Client({connectionString:url.toString()});await db.connect();
const output=process.env.MEMBER185_SNAPSHOT!;assert.match(output,/^\/tmp\/ac-members185\./);
try{
 if(process.argv[2]==='seed'){
  const tenant=randomUUID(),user=randomUUID(),client=randomUUID();
  await db.query(`INSERT INTO organizations(id,name,slug) VALUES($1,'Synthetic member history',$2)`,[tenant,tenant]);
  await db.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,'Synthetic',$2,$3,'test-only')`,[user,user,`${user}@example.test`]);
  await db.query(`INSERT INTO roles(tenant_id,code,name,permissions,is_system,is_owner) VALUES($1,'OWNER','Synthetic',ARRAY['*'],true,true)`,[tenant]);
  await db.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT $1,$2,'OWNER',id FROM roles WHERE tenant_id=$1`,[tenant,user]);
  await db.query(`INSERT INTO branches(tenant_id,name,code,timezone) VALUES($1,'Synthetic branch','MAIN','America/Santo_Domingo')`,[tenant]);
  await db.query(`INSERT INTO tenant_policy_versions(tenant_id,version,config,config_hash,change_reason) VALUES($1,1,'{}',encode(digest('{}','sha256'),'hex'),'Synthetic upgrade')`,[tenant]);
  await db.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
   SELECT $1,$2,'Synthetic','Member','8090000000',$3,p.id,'{}',b.id,b.id FROM tenant_policy_versions p JOIN branches b ON b.tenant_id=p.tenant_id WHERE p.tenant_id=$2 AND b.code='MAIN'`,[client,tenant,user]);
  // Legacy missing/duplicate references are deliberately preserved, not repaired.
  for(const reference of ['LEGACY-SOC-1','LEGACY-SOC-1',null]){
   const row=await db.query(`INSERT INTO party_affiliations(tenant_id,client_id,affiliation_type,member_reference,started_on,created_by) VALUES($1,$2,'MEMBER',$3,CURRENT_DATE-10,$4) RETURNING id`,[tenant,client,reference,user]);
   await db.query(`UPDATE party_affiliations SET status='ENDED',ended_on=CURRENT_DATE,ended_by=$2,ended_at=now(),ended_reason='Historical synthetic departure' WHERE id=$1`,[row.rows[0].id,user]);
  }
 }
 const before=process.argv[2]==='seed'?null:JSON.parse(readFileSync(output,'utf8')) as Record<string,{columns:string[];hash:string}>;
 const tables=await db.query<{name:string}>(`SELECT tablename AS name FROM pg_tables WHERE schemaname='public' ORDER BY tablename`);
 const snapshot:Record<string,{columns:string[];hash:string}>={};
 for(const {name} of tables.rows){
  // Tablas de versiones posteriores no son historia de este paso.
  if(before&&!before[name])continue;
  const quote=(value:string)=>'"'+value.replaceAll('"','""')+'"';
  const columns=before?.[name]?.columns??(await db.query<{name:string}>(`SELECT attname AS name FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped ORDER BY attnum`,[name])).rows.map(row=>row.name);
  const rows=await db.query(`SELECT ${columns.map(quote).join(',')} FROM ${quote(name)}${name==='schema_migrations'?' WHERE version<=184':''}`);
  const hash=createHash('sha256').update(rows.rows.map(row=>JSON.stringify(row)).sort().join('\n')).digest('hex');
  snapshot[name]={columns,hash};if(before)assert.deepEqual(snapshot[name],before[name],`${name}: historical rows/columns changed`);
 }
 if(!before)writeFileSync(output,JSON.stringify(snapshot));
 console.log(`PASS: ${tables.rowCount} historical tables, every previous column/row preserved (${process.argv[2]}).`);
}finally{await db.end();}
