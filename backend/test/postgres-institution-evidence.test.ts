import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,chmod,chown,readFile,rename,rm,symlink} from 'node:fs/promises';
import {spawn,spawnSync,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {request as unixRequest,createServer} from 'node:http';
const enabled=process.env.RUN_ADMIN_POSTGRES_TESTS==='1'&&process.env.EVIDENCE_PG_DIR!==undefined;
test('Institution evidence: two Linux identities, real Unix channel, real Admin and official approval',{skip:!enabled},async t=>{
 assert.equal(process.platform,'linux');assert.equal(process.getuid!(),0);assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
 const {default:pg}=await import('pg');
 const superuser=new pg.Client({connectionString:process.env.EVIDENCE_SUPER_URL});await superuser.connect();
 // Replace bootstrap trust with individual SCRAM credentials before starting runtime processes.
 const secrets:Record<string,string>={};
 for(const role of ['adm_owner','adm_runtime','adm_panel','adm_admin_owner','adm_bridge']){const password=randomBytes(24).toString('hex');secrets[role]=password;await superuser.query(`ALTER ROLE ${role} PASSWORD '${password}'`);}
 let hba=await readFile(process.env.EVIDENCE_PG_DIR+'/pg_hba.conf','utf8');hba=hba.split('\n').map(line=>line.startsWith('host')?line.replace(/trust\s*$/,'scram-sha-256'):line).join('\n');await writeFile(process.env.EVIDENCE_PG_DIR+'/pg_hba.conf',hba);await superuser.query('SELECT pg_reload_conf()');await superuser.end();
 const url=(value:string)=>{const u=new URL(value);u.password=secrets[u.username]!;return u.href;};
 const owner=new pg.Client({connectionString:url(process.env.ADMIN_TEST_OWNER_URL!)}),adminOwner=new pg.Client({connectionString:url(process.env.ADMIN_TEST_ADMIN_OWNER_URL!)});await owner.connect();await adminOwner.connect();
 const work=await mkdtemp('/tmp/evidence-runtime-');await chmod(work,0o755);
 const storage=work+'/storage',runtime=work+'/run',socket=runtime+'/custodian.sock';
 await mkdir(storage,{mode:0o700});await chown(storage,1001,1001);await mkdir(runtime,{mode:0o710});await chown(runtime,1001,1003);
 const key=JSON.stringify({secret:randomBytes(32).toString('base64url'),expiresAt:new Date(Date.now()+3600000).toISOString()});
 for(const [name,gid]of [['public-key',1001],['admin-key',1002]] as const){await writeFile(work+'/'+name,key,{mode:0o640});await chown(work+'/'+name,0,gid);}
 process.env.ADMIN_INTEGRATION_DATABASE_URL=url(process.env.ADMIN_INTEGRATION_DATABASE_URL!);process.env.ADMIN_DATABASE_URL=url(process.env.ADMIN_DATABASE_URL!);
 process.env.INSTITUTION_EVIDENCE_SOCKET=socket;process.env.INSTITUTION_EVIDENCE_KEY_FILE=work+'/admin-key';
 const cleanEnv={...process.env};for(const k of Object.keys(cleanEnv))if(k.startsWith('ADMIN_')||k.startsWith('EVIDENCE_')||k==='APP_PROCESS_ROLE')delete cleanEnv[k];
 const publicEnv={...cleanEnv,DATABASE_URL:url(process.env.ADMIN_TEST_RUNTIME_URL!),JWT_SECRET:'synthetic-public-only-jwt-key-not-admin-000123',FILE_STORAGE_ROOT:storage,INSTITUTION_EVIDENCE_SOCKET_GID:'1003',INSTITUTION_EVIDENCE_KEY_FILE:work+'/public-key',PLATFORM_MAIL_MODE:'disabled'};
 let custodian:ChildProcess;
 let adminProcess:ChildProcess|undefined;
 t.after(async()=>{adminProcess?.kill();custodian?.kill();await owner.end();await adminOwner.end();await rm(work,{recursive:true,force:true});});
 async function startCustodian(){
  custodian=spawn('setpriv',['--reuid=1001','--regid=1001','--groups=1003',process.execPath,'--import','tsx','test/fixtures/evidence-custodian.ts'],{env:publicEnv,stdio:['ignore','pipe','pipe','ipc']});
  let stderr='';custodian.stderr?.on('data',d=>{stderr+=d;});
  await Promise.race([once(custodian,'message'),once(custodian,'exit').then(()=>{throw Error('Custodian failed: '+stderr);}),new Promise((_,reject)=>setTimeout(()=>reject(Error('Custodian start timeout: '+stderr)),15000).unref())]);
 }
 await startCustodian();
 // The real Admin runs separately with ONLY its private connection and bridge.
 const adminEnv={...process.env,ADMIN_DATABASE_URL:process.env.ADMIN_DATABASE_URL!,ADMIN_INTEGRATION_DATABASE_URL:process.env.ADMIN_INTEGRATION_DATABASE_URL!,INSTITUTION_EVIDENCE_KEY_FILE:work+'/admin-key',ADMIN_PORT:'4310',PLATFORM_MAIL_MODE:'disabled'};
 delete adminEnv.EVIDENCE_SUPER_URL;delete adminEnv.EVIDENCE_PG_DIR;delete adminEnv.ADMIN_TEST_OWNER_URL;delete adminEnv.ADMIN_TEST_ADMIN_OWNER_URL;delete adminEnv.ADMIN_TEST_RUNTIME_URL;
 const admin=adminProcess=spawn('setpriv',['--reuid=1002','--regid=1002','--groups=1003',process.execPath,'--import','tsx','src/admin/server.ts'],{env:adminEnv,stdio:['ignore','pipe','pipe']});let adminErr='';admin.stderr?.on('data',d=>{adminErr+=d;});
 const base='http://127.0.0.1:4310/admin-api';
 for(let i=0;i<100;i++){if(await fetch(base+'/health').then(r=>r.ok).catch(()=>false))break;if(admin.exitCode!==null)throw Error(adminErr);await new Promise(r=>setTimeout(r,100));}

 const tenantId=randomUUID(),userId=randomUUID();
 await owner.query("SELECT set_config('app.tenant_id',$1,false)",[tenantId]);
 await owner.query(`INSERT INTO organizations(id,name,slug,legal_name,entity_type,tax_id_type,tax_id,contact_email) VALUES($1,'Evidence institution',$2,'Persona suscriptora','PERSON','CEDULA','00113918205','owner@example.test')`,[tenantId,'evidence-'+tenantId]);
 const {default:bcrypt}=await import('bcryptjs');const OTP=await import('otpauth');
 const {createDefaultTenantRoles}=await import('../src/core/security/permissions.js');await createDefaultTenantRoles(owner as never,tenantId);
 await owner.query(`INSERT INTO users(id,name,email,username,password_hash) VALUES($1,'Propietario','owner@example.test',$2,$3)`,[userId,'owner-'+userId,await bcrypt.hash('Owner-Fixture-Only-123!',4)]);
 // The owner membership is the existing legal authority accepted by176/177.
 await owner.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT $1,$2,'OWNER',id FROM roles WHERE tenant_id=$1 AND code='OWNER'`,[tenantId,userId]);
 const fileId=randomUUID(),docId=randomUUID(),fileUUID=randomUUID(),storageKey=`${tenantId}/${fileUUID.slice(0,2)}/${fileUUID}.pdf`;
 // A complete one-page PDF (objects/xref/trailer), not only a matching magic header.
 const content='BT /F1 14 Tf 50 750 Td (Synthetic representation for legal review.) Tj 0 -24 Td (Controlled test evidence - no real personal documents.) Tj ET';
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`];
 let pdf='%PDF-1.7\n';const offsets=[0];for(const [i,obj] of objects.entries()){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${obj}\nendobj\n`;}
 const xref=Buffer.byteLength(pdf);pdf+=`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
 const bytes=Buffer.from(pdf);
 const sha=createHash('sha256').update(bytes).digest('hex');
 await mkdir(storage+'/'+tenantId,{mode:0o700});await chown(storage+'/'+tenantId,1001,1001);await mkdir(storage+'/'+tenantId+'/'+fileUUID.slice(0,2),{mode:0o700});await chown(storage+'/'+tenantId+'/'+fileUUID.slice(0,2),1001,1001);
 const file=storage+'/'+storageKey;await writeFile(file,bytes,{mode:0o600});await chown(file,1001,1001);
 await owner.query(`INSERT INTO stored_files(id,tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by) VALUES($1,$2,$3,'representation.pdf','application/pdf','pdf',$4,$5,'SKIPPED_DEVELOPMENT',$6)`,[fileId,tenantId,storageKey,bytes.length,sha,userId]);
 await owner.query(`INSERT INTO account_enablement_documents(id,tenant_id,file_id,kind,reference,sha256,created_by,upload_key) VALUES($1,$2,$3,'REPRESENTATION','Documento jurídico sintético',$4,$5,$6)`,[docId,tenantId,fileId,sha,userId,randomUUID()]);
 const linkId=randomUUID();
 function rnc(){for(let n=45000000;;n++){const str=String(n),weights=[7,9,8,6,5,4,3,2],rem=[...str].reduce((a,d,i)=>a+Number(d)*weights[i]!,0)%11,check=rem===0?2:rem===1?1:11-rem;if(check<10)return str+check;}}
 await owner.query(`INSERT INTO account_institution_links(id,tenant_id,legal_name,tax_id,representative_role,document_ids,owner_confirmed,requested_by,terms_version,idempotency_key,fingerprint) VALUES($1,$2,'Institución representada sintética',$3,'Presidente del consejo',$4,true,$5,'INSTITUTION-177-1',$6,$7)`,[linkId,tenantId,rnc(),[docId],userId,randomUUID(),'a'.repeat(64)]);
 const otherTenant=randomUUID(),otherFile=randomUUID(),otherDoc=randomUUID(),otherStorageKey=`${otherTenant}/${fileUUID.slice(0,2)}/${fileUUID}.pdf`;
 await owner.query("SELECT set_config('app.tenant_id',$1,false)",[otherTenant]);
 await owner.query(`INSERT INTO organizations(id,name,slug,legal_name,entity_type,tax_id_type,tax_id,contact_email) VALUES($1,'Otra empresa',$2,'Otra persona','PERSON','CEDULA','00113918205','other@example.test')`,[otherTenant,'other-'+otherTenant]);
 await createDefaultTenantRoles(owner as never,otherTenant);await owner.query("INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT $1,$2,'OWNER',id FROM roles WHERE tenant_id=$1 AND code='OWNER'",[otherTenant,userId]);
 await mkdir(storage+'/'+otherTenant,{mode:0o700});await chown(storage+'/'+otherTenant,1001,1001);await mkdir(storage+'/'+otherTenant+'/'+fileUUID.slice(0,2),{mode:0o700});await chown(storage+'/'+otherTenant+'/'+fileUUID.slice(0,2),1001,1001);await writeFile(storage+'/'+otherStorageKey,bytes,{mode:0o600});await chown(storage+'/'+otherStorageKey,1001,1001);
 await owner.query(`INSERT INTO stored_files(id,tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by) VALUES($1,$2,$3,'other.pdf','application/pdf','pdf',$4,$5,'SKIPPED_DEVELOPMENT',$6)`,[otherFile,otherTenant,otherStorageKey,bytes.length,sha,userId]);
 await owner.query(`INSERT INTO account_enablement_documents(id,tenant_id,file_id,kind,reference,sha256,created_by,upload_key) VALUES($1,$2,$3,'REPRESENTATION','Otro tenant',$4,$5,$6)`,[otherDoc,otherTenant,otherFile,sha,userId,randomUUID()]);await owner.query("SELECT set_config('app.tenant_id',$1,false)",[tenantId]);
 const password='Evidence-Admin-Fixture-123!',secret=new OTP.Secret({size:20});
 const {loadAdminConfig}=await import('../src/admin/config.js');const {sealSecret}=await import('../src/admin/crypto.js');const sealed=sealSecret(loadAdminConfig().mfaKey,secret.base32);
 const actorId=randomUUID(),email='reviewer@example.test';await adminOwner.query(`INSERT INTO platform_admin_users(id,email,display_name,status,password_hash,mfa_secret_ciphertext,mfa_secret_iv,mfa_secret_auth_tag,mfa_key_version,mfa_enabled_at,created_via) VALUES($1,$2,'Revisor jurídico','ACTIVE',$3,$4,$5,$6,1,now(),'LOCAL_CLI')`,[actorId,email,await bcrypt.hash(password,4),sealed.ciphertext,sealed.iv,sealed.authTag]);
 await adminOwner.query(`INSERT INTO platform_admin_role_grants(admin_user_id,role,granted_via,grant_reason) VALUES($1,'SECURITY_ADMIN','LOCAL_CLI','Fixture jurídica')`,[actorId]);
 const roleManager=randomUUID();await adminOwner.query("INSERT INTO platform_admin_users(id,email,display_name,created_via) VALUES($1,'role-manager@example.test','Gestor de fixture','LOCAL_CLI')",[roleManager]);
 let cookie='',csrf='';
 async function call(path:string,body?:unknown){const response=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{origin:process.env.ADMIN_PUBLIC_ORIGIN!,'Content-Type':'application/json',cookie,...(csrf?{'X-CSRF-Token':csrf}:{})},body:body===undefined?undefined:JSON.stringify(body)});const set=response.headers.get('set-cookie');if(set)cookie=set.split(';')[0]!;const data=response.headers.get('content-type')?.includes('application/json')?await response.json():Buffer.from(await response.arrayBuffer());return {status:response.status,data,headers:response.headers};}
 assert.equal((await call('/auth/login',{email,password})).status,200);const login=await call('/auth/mfa',{code:new OTP.TOTP({secret}).generate()});assert.equal(login.status,200,JSON.stringify(login.data));csrf=login.data.csrfToken;
 const route=`/institutions/${tenantId}/links/${linkId}`;
 await t.test('custodian active, internet path absent, direct Admin storage denied',async()=>{
  const view=await call(`/institutions/${tenantId}`);assert.equal(view.status,200,JSON.stringify(view.data));assert.equal(view.data.documentReviewAvailable,true);
  for(const child of [custodian,admin]){const status=await readFile(`/proc/${child.pid}/status`,'utf8');assert.match(status,/CapEff:\s+0+\n/);}
  const socketStat=spawnSync('setpriv',['--reuid=1002','--regid=1002','--groups=1003',process.execPath,'--input-type=module','-e',`import{unlink}from'node:fs/promises';try{await unlink(${JSON.stringify(socket)});process.exit(8)}catch(e){if(e.code!=='EACCES')process.exit(9)}`]);assert.equal(socketStat.status,0);
  const denied=spawnSync('setpriv',['--reuid=1002','--regid=1002','--groups=1003',process.execPath,'--input-type=module','-e',`import{readFile}from'node:fs/promises';try{await readFile(${JSON.stringify(file)});process.exit(8)}catch(e){if(e.code!=='EACCES')process.exit(9)}`]);assert.equal(denied.status,0);
  assert.equal((await fetch('http://127.0.0.1:4311/institution-evidence/v1/read',{method:'POST'})).status,404);
 });
 await t.test('review cannot be asserted without download; authorized bytes have secure headers',async()=>{
  assert.equal((await call(route+'/review',{expectedVersion:1,observations:'He examinado la representación jurídica',outcome:'ACCEPTED'})).status,409);
  const read=await call(route+`/documents/${docId}/download`,{expectedVersion:1});assert.equal(read.status,200,JSON.stringify(read.data));assert.deepEqual(read.data,bytes);assert.match(read.headers.get('content-disposition')!,/attachment/);assert.equal(read.headers.get('cache-control'),'no-store');
 });
 await t.test('scope, version, missing files, symlinks and physical integrity fail closed',async()=>{
  for(const path of [route+`/documents/${otherDoc}/download`,`/institutions/${otherTenant}/links/${linkId}/documents/${docId}/download`,route+`/documents/${randomUUID()}/download`,`/institutions/${randomUUID()}/links/${linkId}/documents/${docId}/download`,`/institutions/${tenantId}/links/${randomUUID()}/documents/${docId}/download`])assert.notEqual((await call(path,{expectedVersion:1})).status,200);
  assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:2})).status,409);
  assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1,path:'/etc/passwd'})).status,400);
  await rename(file,file+'.held');assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1})).status,503);
  await symlink(file+'.held',file);assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1})).status,503);await rm(file);await rename(file+'.held',file);
  await writeFile(file,Buffer.from('%PDF-invalid integrity'));assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1})).status,503);await writeFile(file,bytes);
 });
 await t.test('HMAC alteration, wrong key, expiry and durable replay across custodian restart',async()=>{
  const {signEvidenceRequest}=await import('../src/institution-evidence/protocol.js');
  const {capabilityClaims}=await import('../src/institution-evidence/channel.js');
  const claims=capabilityClaims(),at=String(Date.now()),nonce=randomBytes(32).toString('base64url');
  const signed=signEvidenceRequest(JSON.parse(key).secret,claims,at,nonce);
  const raw=(body:Buffer,signature:string,time=at,n=nonce)=>new Promise<number>((resolve,reject)=>{const r=unixRequest({socketPath:socket,path:'/institution-evidence/v1/read',method:'POST',headers:{'Content-Type':'application/json','Content-Length':body.length,'X-Evidence-Time':time,'X-Evidence-Nonce':n,'X-Evidence-Signature':signature}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode!));});r.on('error',reject);r.end(body);});
  assert.equal(await raw(signed.body,signed.signature),200);assert.equal(await raw(signed.body,signed.signature),503);
  custodian.kill();await once(custodian,'exit');await startCustodian();assert.equal(await raw(signed.body,signed.signature),503);
  assert.equal(await raw(Buffer.from(signed.body.toString().replace('CAPABILITY','LEGAL_REVIEW')),signed.signature),503);
  const wrongNonce=randomBytes(32).toString('base64url'),wrong=signEvidenceRequest(randomBytes(32).toString('base64url'),claims,at,wrongNonce);assert.equal(await raw(wrong.body,wrong.signature,at,wrongNonce),503);
  const past=String(Date.now()-60000),expiredNonce=randomBytes(32).toString('base64url'),expired=signEvidenceRequest(JSON.parse(key).secret,claims,past,expiredNonce);assert.equal(await raw(expired.body,expired.signature,past,expiredNonce),503);
  custodian.kill('SIGKILL');await once(custodian,'exit');
  assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1})).status,503);
  assert.equal((await call(route+'/decision',{decision:'APPROVE',expectedVersion:1,reason:'Custodio no disponible'})).status,503);
  await startCustodian();assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1})).status,200);
 });
 await t.test('RBAC, expired reauthentication, inactive actor, revoked session and conflicts deny access',async()=>{
  await adminOwner.query("UPDATE platform_admin_role_grants SET revoked_at=now(),revoked_by=$2,revoke_reason='Cambio de rol sintético' WHERE admin_user_id=$1 AND revoked_at IS NULL",[actorId,roleManager]);await adminOwner.query("INSERT INTO platform_admin_role_grants(admin_user_id,role,granted_via,grant_reason) VALUES($1,'SUPPORT_OPERATOR','LOCAL_CLI','Prueba de autorización')",[actorId]);assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1})).status,403);
  await adminOwner.query("UPDATE platform_admin_role_grants SET revoked_at=now(),revoked_by=$2,revoke_reason='Fin de prueba de soporte' WHERE admin_user_id=$1 AND revoked_at IS NULL",[actorId,roleManager]);await adminOwner.query("INSERT INTO platform_admin_role_grants(admin_user_id,role,granted_via,grant_reason) VALUES($1,'SECURITY_ADMIN','LOCAL_CLI','Restauración de fixture')",[actorId]);
  await adminOwner.query("UPDATE platform_admin_sessions SET reauthenticated_at=now()-interval '1 hour' WHERE admin_user_id=$1",[actorId]);assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1})).status,428);await adminOwner.query('UPDATE platform_admin_sessions SET reauthenticated_at=now() WHERE admin_user_id=$1',[actorId]);
  await adminOwner.query("UPDATE platform_admin_users SET status='DISABLED' WHERE id=$1",[actorId]);assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1})).status,401);await adminOwner.query("UPDATE platform_admin_users SET status='ACTIVE' WHERE id=$1",[actorId]);
  await adminOwner.query("UPDATE platform_admin_sessions SET revoked_at=now(),revoked_reason='TEST' WHERE admin_user_id=$1",[actorId]);assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1})).status,401);await adminOwner.query('UPDATE platform_admin_sessions SET revoked_at=NULL,revoked_reason=NULL WHERE admin_user_id=$1',[actorId]);
  await owner.query('UPDATE users SET email=$2 WHERE id=$1',[userId,email]);assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1})).status,409);await owner.query("UPDATE users SET email='owner@example.test' WHERE id=$1",[userId]);
 });
 await t.test('mandatory audit failure blocks delivery and leaves institution pending',async()=>{
  await owner.query(`CREATE FUNCTION evidence_test_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.action='INSTITUTION_EVIDENCE_DELIVERED' THEN RAISE EXCEPTION 'synthetic audit unavailable'; END IF;RETURN NEW;END$$;CREATE TRIGGER evidence_test_audit_failure BEFORE INSERT ON internal_platform_audit_log FOR EACH ROW EXECUTE FUNCTION evidence_test_audit_failure()`);
  try{assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1})).status,503);}finally{await owner.query('DROP TRIGGER evidence_test_audit_failure ON internal_platform_audit_log;DROP FUNCTION evidence_test_audit_failure()');}
  await adminOwner.query(`CREATE FUNCTION evidence_test_admin_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.action='INSTITUTION_EVIDENCE_DOWNLOADED' THEN RAISE EXCEPTION 'synthetic admin audit unavailable'; END IF;RETURN NEW;END$$;CREATE TRIGGER evidence_test_admin_audit_failure BEFORE INSERT ON platform_admin_audit_log FOR EACH ROW EXECUTE FUNCTION evidence_test_admin_audit_failure()`);
  try{assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1})).status,500);}finally{await adminOwner.query('DROP TRIGGER evidence_test_admin_audit_failure ON platform_admin_audit_log;DROP FUNCTION evidence_test_admin_audit_failure()');}

 });
 let reviewId:string;
 await t.test('constancia persists; modification invalidates approval',async()=>{
  assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1})).status,200);
  const review=await call(route+'/review',{expectedVersion:1,observations:'He examinado los documentos y la representación jurídica',outcome:'ACCEPTED'});assert.equal(review.status,200,JSON.stringify(review.data));reviewId=review.data.reviewId;
  assert.equal((await call(route+'/decision',{decision:'APPROVE',expectedVersion:2,reason:'Solicitud desactualizada',reviewId})).status,409);
  const correction=await call(route+'/review',{expectedVersion:1,observations:'El examen humano requiere correcciones documentales',outcome:'NEEDS_CORRECTION'});assert.equal(correction.status,200);
  assert.equal((await call(route+'/decision',{decision:'APPROVE',expectedVersion:1,reason:'Una constancia anterior no vale',reviewId})).status,409);
  assert.equal((await call(route+'/decision',{decision:'APPROVE',expectedVersion:1,reason:'Una corrección pendiente no vale',reviewId:correction.data.reviewId})).status,409);
  const renewed=await call(route+'/review',{expectedVersion:1,observations:'Nueva revisión humana completa y satisfactoria',outcome:'ACCEPTED'});assert.equal(renewed.status,200);reviewId=renewed.data.reviewId;
  await writeFile(file,Buffer.from('%PDF-modified evidence'));await chown(file,1001,1001);
  assert.equal((await call(route+'/decision',{decision:'APPROVE',expectedVersion:1,reason:'Aprobación jurídica de prueba',reviewId})).status,503);
  assert.equal((await owner.query('SELECT status FROM account_institution_links WHERE id=$1',[linkId])).rows[0].status,'PENDING_REVIEW');await writeFile(file,bytes);
  assert.equal((await call(route+'/decision',{decision:'APPROVE',expectedVersion:1,reason:'La revisión invalidada sigue inválida',reviewId})).status,409);
  assert.equal((await call(route+'/review',{expectedVersion:1,observations:'No vale reutilizar una descarga invalidada',outcome:'ACCEPTED'})).status,409);
  assert.equal((await call(route+`/documents/${docId}/download`,{expectedVersion:1})).status,200);
  const fresh=await call(route+'/review',{expectedVersion:1,observations:'Volví a descargar y examinar la evidencia íntegra restaurada',outcome:'ACCEPTED'});assert.equal(fresh.status,200);reviewId=fresh.data.reviewId;
 });
 await t.test('failed mandatory decision audit rolls back official effect and receipt',async()=>{
  await owner.query(`CREATE FUNCTION evidence_test_decision_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.action='PLATFORM_ACCOUNT_INSTITUTION_LINK_APPROVED' THEN RAISE EXCEPTION 'synthetic decision audit unavailable'; END IF;RETURN NEW;END$$;CREATE TRIGGER evidence_test_decision_audit_failure BEFORE INSERT ON internal_platform_audit_log FOR EACH ROW EXECUTE FUNCTION evidence_test_decision_audit_failure()`);
  try{assert.equal((await call(route+'/decision',{decision:'APPROVE',expectedVersion:1,reason:'Aprobación jurídica de prueba',reviewId})).status,500);assert.equal((await owner.query('SELECT status FROM account_institution_links WHERE id=$1',[linkId])).rows[0].status,'PENDING_REVIEW');}finally{await owner.query('DROP TRIGGER evidence_test_decision_audit_failure ON internal_platform_audit_log;DROP FUNCTION evidence_test_decision_audit_failure()');}
 });
 await t.test('official approval succeeds, replay has one transition and immutable audit',async()=>{
  const body={decision:'APPROVE',expectedVersion:1,reason:'Aprobación jurídica de prueba',reviewId};
  const concurrent=await Promise.all([call(route+'/decision',body),call(route+'/decision',body)]);for(const approved of concurrent){assert.equal(approved.status,200,JSON.stringify(approved.data));assert.equal(approved.data.version,2);}
  assert.equal((await call(route+'/decision',body)).status,200);
  const row=(await owner.query('SELECT status,version FROM account_institution_links WHERE id=$1',[linkId])).rows[0];assert.deepEqual(row,{status:'APPROVED',version:2});
  assert.equal((await adminOwner.query(`SELECT count(*)::int AS n FROM platform_admin_audit_log WHERE action='INSTITUTION_EVIDENCE_REVIEWED' AND target_id=$1`,[linkId])).rows[0].n,4);
 });
 await t.test('official rejection/revocation and PostgreSQL segregation remain intact',async()=>{
  const revoke={decision:'REVOKE',expectedVersion:2,reason:'Fin de representación de prueba'};assert.equal((await call(route+'/decision',revoke)).status,200);assert.equal((await call(route+'/decision',revoke)).status,200);
  const rejected=randomUUID();await owner.query(`INSERT INTO account_institution_links(id,tenant_id,legal_name,tax_id,representative_role,document_ids,owner_confirmed,requested_by,terms_version,idempotency_key,fingerprint) VALUES($1,$2,'Institución representada sintética',$3,'Presidente del consejo',$4,true,$5,'INSTITUTION-177-1',$6,$7)`,[rejected,tenantId,rnc(),[docId],userId,randomUUID(),'a'.repeat(64)]);
  const body={decision:'REJECT',expectedVersion:1,reason:'Evidencia insuficiente en revisión sintética'};assert.equal((await call(`/institutions/${tenantId}/links/${rejected}/decision`,body)).status,200);assert.equal((await call(`/institutions/${tenantId}/links/${rejected}/decision`,body)).status,200);
  const panel=new pg.Client({connectionString:process.env.ADMIN_DATABASE_URL});await panel.connect();await assert.rejects(panel.query('UPDATE platform_admin_audit_log SET reason=reason'),(e:any)=>e.code==='42501');await panel.end();
  const bridge=new pg.Client({connectionString:process.env.ADMIN_INTEGRATION_DATABASE_URL});await bridge.connect();await assert.rejects(bridge.query('SELECT 1 FROM loans LIMIT 1'),(e:any)=>e.code==='42501');await bridge.end();
  for(const [connectionString,database] of [[process.env.ADMIN_DATABASE_URL!,'algocredito_main_test'],[url(process.env.ADMIN_TEST_RUNTIME_URL!),'algocredito_admin_test']]){const u=new URL(connectionString!);u.pathname='/'+database;const c=new pg.Client({connectionString:u.href});try{await assert.rejects(c.connect(),(e:any)=>e.code==='42501');}finally{await c.end();}}
  const log=(await adminOwner.query("SELECT action FROM platform_admin_audit_log WHERE subject_tenant_id=$1",[tenantId])).rows.map(r=>r.action);for(const action of ['INSTITUTION_EVIDENCE_REQUESTED','INSTITUTION_EVIDENCE_DOWNLOADED','INSTITUTION_EVIDENCE_REVIEWED','INSTITUTION_EVIDENCE_INVALIDATED','INSTITUTION_OPERATION_DENIED','INSTITUTION_LINK_APPROVE','INSTITUTION_LINK_REVOKE','INSTITUTION_LINK_REJECT'])assert.ok(log.includes(action),action);
 });
 if(process.env.EVIDENCE_BROWSER_TEST==='1'){
  const projects:Record<string,unknown>={};
  for(const project of ['chromium-desktop','chromium-mobile','webkit-desktop','webkit-mobile']){
   const tenant=randomUUID(),fileId2=randomUUID(),docId2=randomUUID(),f=randomUUID(),link=randomUUID(),actor=randomUUID(),sec=new OTP.Secret({size:20});
   await owner.query("SELECT set_config('app.tenant_id',$1,false)",[tenant]);
   await owner.query(`INSERT INTO organizations(id,name,slug,legal_name,entity_type,tax_id_type,tax_id,contact_email) VALUES($1,'Revisión institucional de navegador',$2,'Titular sintético','PERSON','CEDULA','00113918205','owner@example.test')`,[tenant,'browser-'+tenant]);
   await createDefaultTenantRoles(owner as never,tenant);
   await owner.query("INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT $1,$2,'OWNER',id FROM roles WHERE tenant_id=$1 AND code='OWNER'",[tenant,userId]);
   const sk=`${tenant}/${f.slice(0,2)}/${f}.pdf`;
   await mkdir(storage+'/'+tenant,{mode:0o700});await chown(storage+'/'+tenant,1001,1001);await mkdir(storage+'/'+tenant+'/'+f.slice(0,2),{mode:0o700});await chown(storage+'/'+tenant+'/'+f.slice(0,2),1001,1001);await writeFile(storage+'/'+sk,bytes,{mode:0o600});await chown(storage+'/'+sk,1001,1001);
   await owner.query(`INSERT INTO stored_files(id,tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by) VALUES($1,$2,$3,'representation.pdf','application/pdf','pdf',$4,$5,'SKIPPED_DEVELOPMENT',$6)`,[fileId2,tenant,sk,bytes.length,sha,userId]);
   await owner.query(`INSERT INTO account_enablement_documents(id,tenant_id,file_id,kind,reference,sha256,created_by,upload_key) VALUES($1,$2,$3,'REPRESENTATION','Evidencia de navegador',$4,$5,$6)`,[docId2,tenant,fileId2,sha,userId,randomUUID()]);
   await owner.query(`INSERT INTO account_institution_links(id,tenant_id,legal_name,tax_id,representative_role,document_ids,owner_confirmed,requested_by,terms_version,idempotency_key,fingerprint) VALUES($1,$2,'Institución de navegador',$3,'Presidente',$4,true,$5,'INSTITUTION-177-1',$6,$7)`,[link,tenant,rnc(),[docId2],userId,randomUUID(),'a'.repeat(64)]);
   const sealed2=sealSecret(loadAdminConfig().mfaKey,sec.base32),mail=project+'@example.test';
   await adminOwner.query(`INSERT INTO platform_admin_users(id,email,display_name,status,password_hash,mfa_secret_ciphertext,mfa_secret_iv,mfa_secret_auth_tag,mfa_key_version,mfa_enabled_at,created_via) VALUES($1,$2,'Revisor de navegador','ACTIVE',$3,$4,$5,$6,1,now(),'LOCAL_CLI')`,[actor,mail,await bcrypt.hash(password,4),sealed2.ciphertext,sealed2.iv,sealed2.authTag]);
   await adminOwner.query(`INSERT INTO platform_admin_role_grants(admin_user_id,role,granted_via,grant_reason) VALUES($1,'SECURITY_ADMIN','LOCAL_CLI','Fixture navegador')`,[actor]);
   projects[project]={tenantId:tenant,linkId:link,documentId:docId2,security:{email:mail,secret:sec.base32}};
  }
  // Only the disposable test exposes this proxy, published on host loopback.
  const proxy=createServer((req,res)=>{const upstream=unixRequest({host:'127.0.0.1',port:4310,path:req.url,method:req.method,headers:req.headers},response=>{res.writeHead(response.statusCode!,response.headers);response.pipe(res);});upstream.on('error',()=>{res.writeHead(503);res.end();});req.pipe(upstream);});
  await new Promise<void>(resolve=>proxy.listen(4391,'0.0.0.0',resolve));t.after(()=>{proxy.closeAllConnections();proxy.close();});
  await writeFile('/work/e2e.json',JSON.stringify({password,projects}));
  let done=false;for(let i=0;i<2400;i++){if(await readFile('/work/e2e.done').then(()=>true).catch(()=>false)){done=true;break;}await new Promise(r=>setTimeout(r,100));}assert.equal(done,true,'browser runner completed');
  for(const value of Object.values(projects) as Array<{tenantId:string;linkId:string}>){await owner.query("SELECT set_config('app.tenant_id',$1,false)",[value.tenantId]);assert.deepEqual((await owner.query('SELECT status,version FROM account_institution_links WHERE id=$1',[value.linkId])).rows[0],{status:'APPROVED',version:2});}
 }

});
