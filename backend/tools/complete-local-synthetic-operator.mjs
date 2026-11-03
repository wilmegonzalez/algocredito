/** Offline maintenance for explicitly confirmed synthetic local data. Never a public API. */
import fs from 'node:fs/promises';import path from 'node:path';import crypto from 'node:crypto';import pg from 'pg';import dotenv from 'dotenv';
const args=process.argv.slice(2),value=k=>args[args.indexOf(k)+1];
const tenant=value('--tenant'),confirmation=value('--confirm-synthetic-company'),apply=args.includes('--apply');
if(!args.includes('--tenant')||!args.includes('--confirm-synthetic-company')||!tenant||!confirmation)throw Error('Require --tenant UUID --confirm-synthetic-company NAME; --apply after backup/restore rehearsal.');
const url=new URL(process.env.OPERATOR_REPAIR_DATABASE_URL??'');if(!['localhost','127.0.0.1'].includes(url.hostname)||url.pathname!='/algocredito'&&!process.env.APP_TEST_DISPOSABLE_DATABASE)throw Error('Only explicitly local PostgreSQL.');
const config=process.env.OPERATOR_REPAIR_STORAGE?{}:dotenv.parse(await fs.readFile('.env').catch(()=>''));const storage=path.resolve(process.env.OPERATOR_REPAIR_STORAGE??config.FILE_STORAGE_ROOT??'./var/private-files');
const c=new pg.Client({connectionString:url.href});let filePath;await c.connect();
try{
 await c.query('BEGIN');await c.query("SELECT set_config('app.tenant_id',$1,true),set_config('app.branch_all','true',true)",[tenant]);
 await c.query("SELECT pg_advisory_xact_lock(hashtextextended('financial-operator:'||$1,177))",[tenant]);
 const org=(await c.query('SELECT name,legal_name,tax_id,tax_id_type,entity_type,identity_declared_at FROM organizations WHERE id=$1 FOR UPDATE',[tenant])).rows[0];
 if(!org||org.name!==confirmation)throw Error('Synthetic company confirmation mismatch.');
 if(!(await c.query("SELECT current_user=pg_get_userbyid(relowner) AS ok FROM pg_class WHERE oid='tenant_operator_versions'::regclass")).rows[0].ok)throw Error('Migration owner role required.');
 const prior=(await c.query('SELECT * FROM tenant_operator_identity_completions WHERE tenant_id=$1',[tenant])).rows[0];
 if(prior){console.log(JSON.stringify({replayed:true,version:prior.completed_version}));await c.query('ROLLBACK');process.exitCode=0;}
 else{
 const v=(await c.query('SELECT * FROM tenant_operator_versions WHERE tenant_id=$1 ORDER BY version DESC LIMIT 1',[tenant])).rows[0];
 if(!v||v.source!=='DIRECT'||v.origin!=='HISTORICAL'||v.entity_type!=='COMPANY'||v.tax_id||v.tax_id_type||org.entity_type!=='COMPANY'||org.tax_id_type!=='RNC'||!org.identity_declared_at||(org.legal_name!==v.legal_name&&org.name!==v.legal_name))throw Error('Incomplete same-entity historical operator required; substitution forbidden.');
 // Inspect historical issuer/creditor fields, not balances or customer IDs.
 // No documents or obligations may be silently assigned to another tax identity.
 for(const [table,column] of [['loans','policy_snapshot'],['loans','operator_identity_snapshot'],['loan_contracts','terms_snapshot'],['payment_receipts','snapshot'],
  ...['customer_account_vouchers','customer_account_withdrawal_vouchers','customer_account_transfer_vouchers','customer_account_loan_payment_vouchers','customer_account_operation_vouchers','customer_account_interest_vouchers','customer_account_statements'].map(table=>[table,'snapshot'])]){
  const identity=`coalesce(${column}#>>'{company,taxId}',${column}->>'companyTaxId',${column}->>'taxId')`;
  const conflict=(await c.query(`SELECT EXISTS(SELECT 1 FROM ${table} WHERE tenant_id=$1 AND nullif(regexp_replace(${identity},'[^0-9]','','g'),'') IS NOT NULL AND regexp_replace(${identity},'[^0-9]','','g')<>regexp_replace($2,'[^0-9]','','g')) AS found`,[tenant,org.tax_id])).rows[0].found;
  if(conflict)throw Error(`Historical issuer conflict in ${table}; no repair applied.`);
 }
 const conflict=(await c.query(`SELECT EXISTS(SELECT 1 FROM fiscal_tax_profiles WHERE tenant_id=$1 AND regexp_replace(taxpayer_id,'[^0-9]','','g') IS DISTINCT FROM regexp_replace($2,'[^0-9]','','g'))
  OR EXISTS(SELECT 1 FROM customer_accounts a LEFT JOIN LATERAL(SELECT d.action,d.tax_id FROM account_type_declarations d WHERE d.tenant_id=a.tenant_id AND d.product_type=a.product_type AND d.action<>'DRAFT' AND d.created_at<=coalesce(a.activated_at,a.requested_at) ORDER BY d.version DESC LIMIT 1) d ON true
  LEFT JOIN LATERAL(SELECT x.action,x.legal_id_number FROM account_signed_authorizations x WHERE x.tenant_id=a.tenant_id AND x.regulatory_class='DEPOSIT_TAKING' AND x.imported_at<=coalesce(a.activated_at,a.requested_at) ORDER BY x.sequence DESC LIMIT 1) x ON true
  WHERE a.tenant_id=$1 AND (d.action='ENABLED' AND regexp_replace(d.tax_id,'[^0-9]','','g') IS DISTINCT FROM regexp_replace($2,'[^0-9]','','g') OR d.action IS NULL AND x.action IN ('GRANTED','REINSTATED') AND regexp_replace(x.legal_id_number,'[^0-9]','','g') IS DISTINCT FROM regexp_replace($2,'[^0-9]','','g'))) AS found`,[tenant,org.tax_id])).rows[0].found;
 if(conflict)throw Error('Historical fiscal/account authority conflict; no repair applied.');
 const actor=(await c.query("SELECT user_id FROM memberships WHERE tenant_id=$1 AND account_declaration_owner_174($1,user_id) ORDER BY user_id LIMIT 1",[tenant])).rows[0]?.user_id;if(!actor)throw Error('Current OWNER required.');
 if(!apply){console.log(JSON.stringify({preflight:'PASS',syntheticOnly:true,currentVersion:v.version,targetVersion:v.version+1}));await c.query('ROLLBACK');}
 else{
 const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6lLsAAAAASUVORK5CYII=','base64'),sha=crypto.createHash('sha256').update(bytes).digest('hex'),id=crypto.randomUUID(),key=`${tenant}/${id.slice(0,2)}/${id}.png`;
 filePath=path.join(storage,key);await fs.mkdir(path.dirname(filePath),{recursive:true,mode:0o700});await fs.writeFile(filePath,bytes,{mode:0o600,flag:'wx'});
 const f=(await c.query("INSERT INTO stored_files(tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by) VALUES($1,$2,'synthetic-maintenance.png','image/png','png',$3,$4,'CLEAN',$5) RETURNING id",[tenant,key,bytes.length,sha,actor])).rows[0];
 const doc=(await c.query("INSERT INTO account_enablement_documents(tenant_id,file_id,kind,reference,sha256,created_by,upload_key) VALUES($1,$2,'LEGAL_BASIS','Evidencia sintética de mantenimiento local; NO es licencia ni documento jurídico real',$3,$4,$5) RETURNING id",[tenant,f.id,sha,actor,crypto.randomUUID()])).rows[0];
 const reason='Completar identificación ausente de la misma empresa de prueba; propietario confirma que todo el historial es sintético.';
 await c.query('INSERT INTO tenant_operator_identity_completions(tenant_id,completed_version,tax_id_type,tax_id,legal_name,actor_id,reason,evidence) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[tenant,v.version+1,org.tax_id_type,org.tax_id,org.legal_name,actor,reason,{scope:'LOCAL_SYNTHETIC_ONLY',ownerConfirmation:'Todo es de prueba',originalVersion:v.version,documentId:doc.id}]);
 await c.query("INSERT INTO tenant_operator_versions(tenant_id,version,source,entity_type,tax_id_type,tax_id,legal_name,origin,actor_id,reason,document_ids,idempotency_key) VALUES($1,$2,'DIRECT','COMPANY',$3,$4,$5,'IDENTITY_COMPLETION',$6,$7,ARRAY[$8]::uuid[],$9)",[tenant,v.version+1,org.tax_id_type,org.tax_id,org.legal_name,actor,reason,doc.id,crypto.randomUUID()]);
 await c.query("INSERT INTO audit_logs(tenant_id,user_id,action,entity_type,entity_id,metadata) VALUES($1,$2,'FINANCIAL_OPERATOR_IDENTITY_COMPLETED','financial-operator',$1,$3)",[tenant,actor,{scope:'LOCAL_SYNTHETIC_ONLY',originalVersion:v.version,newVersion:v.version+1}]);
 const effective=(await c.query('SELECT * FROM account_effective_institution_176($1)',[tenant])).rows;if(!effective.length)throw Error('Repair did not produce a valid effective institution.');
 await c.query('COMMIT');filePath=undefined;console.log(JSON.stringify({completed:true,version:v.version+1,historyPreserved:true}));
 }
 }
}catch(error){await c.query('ROLLBACK').catch(()=>{});if(filePath)await fs.unlink(filePath).catch(()=>{});throw error;}finally{await c.end();}
