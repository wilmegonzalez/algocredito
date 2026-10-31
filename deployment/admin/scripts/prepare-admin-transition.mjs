#!/usr/bin/env node
/** Administrative data only. Never loads .env, creates roles, or migrates persistent databases automatically. */
import fs from 'node:fs';import path from 'node:path';import {createRequire} from 'node:module';import {createHash,createDecipheriv} from 'node:crypto';
const require=createRequire(new URL('../../../backend/package.json',import.meta.url));const {Client}=require('pg');
const tables=['platform_admin_users','platform_admin_role_grants','platform_admin_sessions','platform_admin_audit_log','platform_admin_requests','platform_admin_request_events'];
const qi=s=>'"'+s.replaceAll('"','""')+'"';const save=(p,v)=>fs.writeFileSync(p,JSON.stringify(v,null,2)+'\n',{mode:0o600});
const args=process.argv.slice(2),execute=args.includes('--execute');const index=args.indexOf('--output');const out=index>=0?args[index+1]:null;
if(!out||!path.isAbsolute(out))throw Error('Indica --output con un directorio privado absoluto.');
if(execute&&!args.includes('--maintenance-confirmed'))throw Error('Detén ambas aplicaciones y usa --maintenance-confirmed; requiere autorización previa y respaldo completo del negocio.');
if(!process.env.ADMIN_TRANSITION_SOURCE_URL||!process.env.ADMIN_MIGRATION_DATABASE_URL)throw Error('Indica conexiones explícitas de los dos migradores; nunca se lee backend/.env.');
const sourceUrl=new URL(process.env.ADMIN_TRANSITION_SOURCE_URL),targetUrl=new URL(process.env.ADMIN_MIGRATION_DATABASE_URL);
if(sourceUrl.pathname===targetUrl.pathname||!/^\/algocredito_admin(?:_|$)/.test(targetUrl.pathname))throw Error('Destino administrativo dedicado y distinto del origen obligatorio.');
fs.mkdirSync(out,{recursive:true,mode:0o700});if((fs.statSync(out).mode&0o077)!==0)throw Error('El directorio de transición debe ser0700.');
const src=new Client({connectionString:sourceUrl.href}),dst=new Client({connectionString:targetUrl.href});await src.connect();await dst.connect();
async function manifest(client){const result={};for(const t of tables)result[t]=(await client.query(`SELECT count(*)::int AS count,md5(coalesce(string_agg((to_jsonb(t)-'strong_auth_method')::text,E'\n' ORDER BY (to_jsonb(t)-'strong_auth_method')::text COLLATE "C"),'')) AS hash FROM ${qi(t)} t`)).rows[0];return result;}
try{
 // Huellas independientes de las zonas horarias configuradas en cada base/rol.
 await src.query("SET TIME ZONE 'UTC'");await dst.query("SET TIME ZONE 'UTC'");
 await src.query(execute?'BEGIN ISOLATION LEVEL REPEATABLE READ':'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 const before=(await src.query('SELECT max(version)::int AS v FROM schema_migrations')).rows[0].v;if(before!==178)throw Error('La transición preparada es178→179; no adoptar ni reescribir otro ledger.');
 if(execute)await src.query('LOCK TABLE '+tables.map(qi).join(',')+' IN ACCESS EXCLUSIVE MODE');
 await dst.query('BEGIN');
 if(![1,2,3].includes((await dst.query('SELECT max(version)::int AS v FROM admin_schema_migrations')).rows[0].v))throw Error('Instala y verifica primero el ledger administrativo admitido.');
 if(execute)await dst.query('LOCK TABLE '+tables.map(qi).join(',')+' IN ACCESS EXCLUSIVE MODE');
 const sourceManifest=await manifest(src),targetManifest=await manifest(dst);
 const payload={};for(const t of tables)payload[t]=(await src.query(`SELECT to_jsonb(t)::text AS value FROM ${qi(t)} t ORDER BY to_jsonb(t)::text COLLATE "C"`)).rows.map(r=>r.value);
 const sequences={};
 for(const t of ['platform_admin_audit_log','platform_admin_request_events']){
  const name=(await src.query("SELECT pg_get_serial_sequence($1,'id') AS name",[t])).rows[0].name;
  const state=(await src.query(`SELECT last_value::text,is_called FROM ${name}`)).rows[0];
  const max=(await src.query(`SELECT max(id)::text AS value FROM ${qi(t)}`)).rows[0].value;
  if(max!==null&&(BigInt(state.last_value)<BigInt(max)||(state.last_value===max&&!state.is_called)))throw Error('ADMIN_SOURCE_SEQUENCE_INTEGRITY: '+t);
  sequences[t]=state;
 }
 const encrypted=payload.platform_admin_users.map(r=>JSON.parse(r)).filter(r=>r.mfa_enabled_at);
 if(encrypted.length){const key=Buffer.from(process.env.ADMIN_MFA_ENCRYPTION_KEY??'','base64url');if(key.length!==32)throw Error('Proporciona la clave MFA administrativa original; nunca la del API público.');for(const row of encrypted){const bytes=v=>Buffer.from(v.replace(/^\\x/,''),'hex');const d=createDecipheriv('aes-256-gcm',key,bytes(row.mfa_secret_iv));d.setAuthTag(bytes(row.mfa_secret_auth_tag));const text=Buffer.concat([d.update(bytes(row.mfa_secret_ciphertext)),d.final()]).toString('utf8');if(!/^[A-Z2-7]{16,}$/.test(text))throw Error('Clave MFA no corresponde al respaldo.');}}
 const backup=path.join(out,'legacy-admin178.json');
 if(fs.existsSync(backup)){if(createHash('sha256').update(fs.readFileSync(backup)).digest('hex')!==createHash('sha256').update(JSON.stringify({tables:sourceManifest,rows:payload,sequences},null,2)+'\n').digest('hex'))throw Error('El respaldo previo difiere; no sobrescribir evidencia.');}
 else save(backup,{tables:sourceManifest,rows:payload,sequences});
 fs.writeFileSync(backup+'.sha256',createHash('sha256').update(fs.readFileSync(backup)).digest('hex')+'  legacy-admin178.json\n',{mode:0o600});
 if(!execute){await dst.query('ROLLBACK');await src.query('ROLLBACK');save(path.join(out,'plan.json'),{status:'PLAN_ONLY',source:sourceManifest,target:targetManifest,financialDataTouched:false});console.log('Plan y respaldo administrativo preparados; sin escrituras a ninguna base.');}
 else{
  const equal=JSON.stringify(sourceManifest)===JSON.stringify(targetManifest);
  if(!equal&&Object.values(targetManifest).some(row=>row.count))throw Error('El destino ya contiene otra historia administrativa; no mezclar ni reemplazar.');
  if(!equal){
   await dst.query('SET CONSTRAINTS ALL DEFERRED');
   for(const t of tables)await dst.query(`ALTER TABLE ${qi(t)} DISABLE TRIGGER USER`);
   for(const t of tables){const cols=(await src.query('SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass AND attnum>0 AND NOT attisdropped ORDER BY attnum',[t])).rows.map(r=>r.attname);for(const row of payload[t])await dst.query(`INSERT INTO ${qi(t)}(${cols.map(qi).join(',')}) OVERRIDING SYSTEM VALUE SELECT ${cols.map(col=>`r.${qi(col)}`).join(',')} FROM jsonb_populate_record(NULL::${qi(t)},$1::jsonb) r`,[row]);}
   await dst.query('SET CONSTRAINTS ALL IMMEDIATE');
   for(const t of tables)await dst.query(`ALTER TABLE ${qi(t)} ENABLE TRIGGER USER`);
  }
  for(const [t,state] of Object.entries(sequences)){
   const name=(await dst.query("SELECT pg_get_serial_sequence($1,'id') AS name",[t])).rows[0].name;
   await dst.query('SELECT setval($1::regclass,$2,$3)',[name,state.last_value,state.is_called]);
   const actual=(await dst.query(`SELECT last_value::text,is_called FROM ${name}`)).rows[0];
   if(actual.last_value!==state.last_value||actual.is_called!==state.is_called)throw Error('ADMIN_TARGET_SEQUENCE_INTEGRITY: '+t);
  }
  const after=await manifest(dst);if(JSON.stringify(sourceManifest)!==JSON.stringify(after))throw Error('Las huellas destino no coinciden; rollback administrativo.');
  await dst.query('SET CONSTRAINTS ALL IMMEDIATE');
  // Corte en el momento de importar, incluso si la base destino se preparó días antes.
  const identity=(await dst.query('UPDATE admin_database_identity SET sessions_valid_from=clock_timestamp() RETURNING id,sessions_valid_from')).rows[0];
  await dst.query('COMMIT');
  const receipt={formatVersion:1,verified:true,sourceDatabase:sourceUrl.pathname.slice(1),targetDatabase:targetUrl.pathname.slice(1),targetIdentity:identity.id,tables:sourceManifest,sequences,sessionsValidFrom:identity.sessions_valid_from,source178Unchanged:true};
  save(path.join(out,'transition-receipt.json'),receipt);
  const token=Buffer.from(JSON.stringify(receipt)).toString('base64');fs.writeFileSync(path.join(out,'migration.pgoptions'),'-c TimeZone=UTC -c app.admin_transition_receipt='+token+'\n',{mode:0o600});
  await src.query('ROLLBACK');console.log('Copia administrativa y huellas verificadas. Origen178 intacto;179 aún NO aplicada. Usa el recibo únicamente durante mantenimiento por el migrador oficial.');
 }
}catch(error){await dst.query('ROLLBACK').catch(()=>{});await src.query('ROLLBACK').catch(()=>{});throw error;}finally{await src.end();await dst.end();}
