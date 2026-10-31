import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { authenticator } from './helpers/passkey-authenticator.js';

const enabled=process.env.RUN_ADMIN_POSTGRES_TESTS==='1';
test('Passkeys Admin: HTTP real, firmas y base dedicada', {skip:!enabled},async t=>{
 assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
 await import('../src/admin/bootstrap-env.js');
 const {default:pg}=await import('pg');
 const {default:bcrypt}=await import('bcryptjs');
 const OTP=await import('otpauth');
 const {loadAdminConfig}=await import('../src/admin/config.js');
 const {createAdminApp}=await import('../src/admin/app.js');
 const {sealSecret}=await import('../src/admin/crypto.js');
 const {closeAdminDatabase}=await import('../src/admin/db.js');
 const {closeDatabase}=await import('../src/core/database/connection.js');
 const owner=new pg.Client({connectionString:process.env.ADMIN_TEST_ADMIN_OWNER_URL});await owner.connect();
 const config=loadAdminConfig({...process.env,ADMIN_AUTH_RATE_LIMIT_MAX:'200'}),origin=config.ADMIN_PUBLIC_ORIGIN,rp=new URL(origin).hostname;
 const server=createAdminApp(config).listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}/admin-api`;
 t.after(async()=>{server.close();await owner.end();await closeAdminDatabase();await closeDatabase();});
 const password='Passkey-Admin-Fixture-123!';
 async function account(){
  const secret=new OTP.Secret({size:20});const sealed=sealSecret(config.mfaKey,secret.base32),id=randomUUID(),email=`${id}@example.test`;
  await owner.query(`INSERT INTO platform_admin_users(id,email,display_name,status,password_hash,mfa_secret_ciphertext,mfa_secret_iv,mfa_secret_auth_tag,mfa_key_version,mfa_enabled_at,created_via)
   VALUES($1,$2,'Passkey prueba','ACTIVE',$3,$4,$5,$6,1,now(),'LOCAL_CLI')`,[id,email,await bcrypt.hash(password,4),sealed.ciphertext,sealed.iv,sealed.authTag]);
  await owner.query(`INSERT INTO platform_admin_role_grants(admin_user_id,role,granted_via,grant_reason) VALUES($1,'SUPPORT_OPERATOR','LOCAL_CLI','Ensayo de passkeys')`,[id]);
  const session=new Session();await session.call('POST','/auth/login',{email,password});
  const login=await session.call('POST','/auth/mfa',{code:new OTP.TOTP({secret}).generate()});assert.equal(login.status,200,JSON.stringify(login.body));session.csrf=login.body.csrfToken;
  return {id,email,session};
 }
 class Session{
  cookies=new Map<string,string>();csrf='';
  async call(method:string,path:string,body?:unknown,headers:Record<string,string>={}){
   const res=await fetch(base+path,{method,headers:{origin,'content-type':'application/json',cookie:[...this.cookies].map(([k,v])=>`${k}=${v}`).join('; '),...(this.csrf?{'x-csrf-token':this.csrf}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
   for(const c of res.headers.getSetCookie()){const [name,value]=c.split(';')[0]!.split('=');this.cookies.set(name!,value!);}
   const text=await res.text();return {status:res.status,body:text?JSON.parse(text):null};
  }
 }
 const a=await account(),b=await account(),key=authenticator(),synced=authenticator(false,true);
 const handle=Buffer.from(a.id.replaceAll('-',''),'hex').toString('base64url');
 async function options(session=a.session){const res=await session.call('POST','/passkeys/register/options');assert.equal(res.status,200,JSON.stringify(res.body));return res.body;}
 async function register(k=key,session=a.session){const ticket=await options(session);return session.call('POST','/passkeys/register/verify',{challengeId:ticket.challengeId,response:k.register(ticket.options.challenge,{rp,origin}),name:'Mi computadora'});}
 async function assertion(session:Session,k=key,counter=1,opts:Parameters<typeof key.assert>[3]={}){const o=await session.call('POST','/auth/passkeys/options');assert.equal(o.status,200);return {challengeId:o.body.challengeId,response:k.assert(o.body.options.challenge,handle,counter,{rp,origin,...opts})};}
 let keyId='';
 await t.test('primera llave exige contraseña+TOTP reciente y CSRF',async()=>{
  await owner.query(`UPDATE platform_admin_sessions SET reauthenticated_at=now()-interval '1 hour' WHERE admin_user_id=$1`,[a.id]);
  assert.equal((await a.session.call('POST','/passkeys/register/options')).status,428);
  await owner.query(`UPDATE platform_admin_sessions SET reauthenticated_at=now(),strong_auth_method='PASSKEY' WHERE admin_user_id=$1`,[a.id]);
  assert.equal((await a.session.call('POST','/passkeys/register/options')).status,428);
  await owner.query(`UPDATE platform_admin_sessions SET strong_auth_method='PASSWORD_TOTP' WHERE admin_user_id=$1`,[a.id]);
  assert.equal((await a.session.call('POST','/passkeys/register/options',{}, {'x-csrf-token':''})).status,403);
  assert.equal((await a.session.call('POST','/passkeys/register/options',{}, {origin:'https://evil.invalid'})).status,403);
 });
 await t.test('registro criptográfico válido, opciones resistentes a phishing y lista sin material secreto',async()=>{
  const ticket=await options();assert.equal(ticket.options.authenticatorSelection.userVerification,'required');assert.equal(ticket.options.authenticatorSelection.residentKey,'required');assert.equal(ticket.options.rp.id,rp);
  const res=await a.session.call('POST','/passkeys/register/verify',{challengeId:ticket.challengeId,response:key.register(ticket.options.challenge,{rp,origin}),name:'Mi computadora'});
  assert.equal(res.status,200,JSON.stringify(res.body));keyId=res.body.id;
  assert.equal((await a.session.call('POST','/passkeys/register/verify',{challengeId:ticket.challengeId,response:key.register(ticket.options.challenge,{rp,origin}),name:'Replay'})).status,401);
  const list=await a.session.call('GET','/passkeys');assert.equal(list.body.passkeys.length,1);assert.equal(list.body.maximum,4);assert.equal(list.body.passkeys[0].name,'Mi computadora');assert.ok(!JSON.stringify(list.body).includes('public_key'));
 });
 await t.test('fallo de auditoría revierte registro, contador y sesión; intento sigue consumido',async()=>{
  await owner.query(`CREATE FUNCTION test_passkey_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action IN ('ADMIN_PASSKEY_REGISTERED','ADMIN_PASSKEY_LOGIN') THEN RAISE EXCEPTION 'SYNTHETIC_PASSKEY_AUDIT_FAILURE';END IF;RETURN NEW;END $$;
    CREATE TRIGGER test_passkey_audit_failure BEFORE INSERT ON platform_admin_audit_log FOR EACH ROW EXECUTE FUNCTION test_passkey_audit_failure()`);
  const before=Number((await owner.query(`SELECT count(*) FROM platform_admin_sessions WHERE admin_user_id=$1`,[a.id])).rows[0].count);
  const s=new Session(),proof=await assertion(s,key,1);
  try{
   assert.equal((await register(authenticator())).status,500);
   assert.equal((await a.session.call('GET','/passkeys')).body.passkeys.length,1);
   assert.equal((await s.call('POST','/auth/passkeys/verify',proof)).status,500);
   assert.equal(Number((await owner.query(`SELECT count(*) FROM platform_admin_sessions WHERE admin_user_id=$1`,[a.id])).rows[0].count),before);
   assert.equal((await owner.query(`SELECT sign_count FROM platform_admin_passkeys WHERE id=$1`,[keyId])).rows[0].sign_count,'0');
  }finally{await owner.query('DROP TRIGGER test_passkey_audit_failure ON platform_admin_audit_log;DROP FUNCTION test_passkey_audit_failure()');}
  assert.equal((await s.call('POST','/auth/passkeys/verify',proof)).status,401);
 });
 await t.test('desafíos ligados a la sesión; errores de firma, UV y origen consumen el intento',async()=>{
  const ticket=await options();assert.equal((await b.session.call('POST','/passkeys/register/verify',{challengeId:ticket.challengeId,response:key.register(ticket.options.challenge,{rp,origin}),name:'Robada'})).status,401);
  for(const bad of [{uv:false},{origin:'https://evil.invalid'},{crossOrigin:true},{rp:'evil.invalid'}]){
   const ticket=await options();const k=authenticator();const response=k.register(ticket.options.challenge,{rp,origin,...bad});
   assert.equal((await a.session.call('POST','/passkeys/register/verify',{challengeId:ticket.challengeId,response,name:'Inválida'})).status,401);
   assert.equal((await a.session.call('POST','/passkeys/register/verify',{challengeId:ticket.challengeId,response:k.register(ticket.options.challenge,{rp,origin}),name:'Repetida'})).status,401);
  }
 });
 await t.test('desafíos vencidos y cambios de auth_version invalidan inscripción',async()=>{
  const ticket=await options();await owner.query(`UPDATE platform_admin_webauthn_challenges SET expires_at=now()-interval '1 second' WHERE id=$1`,[ticket.challengeId]);
  assert.equal((await a.session.call('POST','/passkeys/register/verify',{challengeId:ticket.challengeId,response:key.register(ticket.options.challenge,{rp,origin}),name:'Vencida'})).status,401);
  const o=await options();await owner.query(`UPDATE platform_admin_webauthn_challenges SET auth_version=auth_version-1 WHERE id=$1`,[o.challengeId]);
  assert.equal((await a.session.call('POST','/passkeys/register/verify',{challengeId:o.challengeId,response:key.register(o.options.challenge,{rp,origin}),name:'Versión anterior'})).status,401);
 });
 const passwordless=new Session();
 await t.test('ingreso sin contraseña con firma+UV, cookie nueva y permisos vigentes',async()=>{
  const data=await assertion(passwordless);const res=await passwordless.call('POST','/auth/passkeys/verify',data);assert.equal(res.status,200,JSON.stringify(res.body));passwordless.csrf=res.body.csrfToken;
  assert.equal(res.body.admin.id,a.id);assert.deepEqual(res.body.admin.roles,['SUPPORT_OPERATOR']);assert.equal((await passwordless.call('GET','/auth/session')).status,200);
  assert.equal((await passwordless.call('POST','/auth/passkeys/verify',data)).status,401);
  const proof=(await owner.query(`SELECT strong_auth_method FROM platform_admin_sessions WHERE admin_user_id=$1 ORDER BY created_at DESC LIMIT 1`,[a.id])).rows[0];assert.equal(proof.strong_auth_method,'PASSKEY');
 });
 await t.test('cookie del navegador, user handle, UV, origen y contador se comprueban en login',async()=>{
  const one=new Session(),other=new Session(),data=await assertion(one,key,2);
  assert.equal((await other.call('POST','/auth/passkeys/verify',data)).status,401);
  assert.equal((await one.call('POST','/auth/passkeys/verify',data)).status,200);
  for(const bad of [{uv:false},{origin:'https://evil.invalid'},{crossOrigin:true}]){const s=new Session();assert.equal((await s.call('POST','/auth/passkeys/verify',await assertion(s,key,3,bad))).status,401);}
  const stale=new Session();assert.equal((await stale.call('POST','/auth/passkeys/verify',await assertion(stale,key,1))).status,401);
  const wrongHandle=new Session(),proof=await assertion(wrongHandle,key,3);proof.response.response.userHandle=Buffer.from(b.id.replaceAll('-',''),'hex').toString('base64url');assert.equal((await wrongHandle.call('POST','/auth/passkeys/verify',proof)).status,401);
 });
 await t.test('reautenticación con llave solo de la cuenta y sesión actuales',async()=>{
  const o=await a.session.call('POST','/passkeys/reauth/options');assert.equal(o.status,200);assert.equal(o.body.options.allowCredentials[0].id,key.credentialId);
  const data={challengeId:o.body.challengeId,response:key.assert(o.body.options.challenge,handle,3,{rp,origin})};
  assert.equal((await b.session.call('POST','/passkeys/reauth/verify',data)).status,401);
  assert.equal((await a.session.call('POST','/passkeys/reauth/verify',data)).status,200);
  const another=await b.session.call('POST','/passkeys/reauth/options');assert.equal(another.status,409);
 });
 await t.test('renombrar y revocar son propios; se exige confirmación reciente',async()=>{
  assert.equal((await b.session.call('POST',`/passkeys/${keyId}/rename`,{name:'Ajena'})).status,404);
  assert.equal((await b.session.call('POST',`/passkeys/${keyId}/revoke`,{reason:'Revocación de prueba'})).status,404);
  await owner.query(`UPDATE platform_admin_sessions SET reauthenticated_at=now()-interval '1 hour' WHERE admin_user_id=$1`,[a.id]);
  assert.equal((await a.session.call('POST',`/passkeys/${keyId}/rename`,{name:'Nuevo nombre'})).status,428);
  await owner.query(`UPDATE platform_admin_sessions SET reauthenticated_at=now() WHERE admin_user_id=$1`,[a.id]);
  assert.equal((await a.session.call('POST',`/passkeys/${keyId}/rename`,{name:'Nuevo nombre'})).status,200);
 });
 await t.test('límite cuatro bajo concurrencia, credenciales sincronizadas y auditoría',async()=>{
  assert.equal((await register(synced)).status,200);assert.equal((await register(authenticator())).status,200);
  const tickets=await Promise.all([options(),options()]);const keys=[authenticator(),authenticator()];
  const results=await Promise.all(tickets.map((o,i)=>a.session.call('POST','/passkeys/register/verify',{challengeId:o.challengeId,response:keys[i]!.register(o.options.challenge,{rp,origin}),name:`Concurrente ${i}`})));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);assert.equal((await a.session.call('GET','/passkeys')).body.passkeys.length,4);
  assert.equal((await a.session.call('POST','/passkeys/register/options')).status,409);
  for(let i=0;i<2;i++){const s=new Session();assert.equal((await s.call('POST','/auth/passkeys/verify',await assertion(s,synced,0))).status,200);}
  const audit=(await owner.query(`SELECT count(*)::int AS n FROM platform_admin_audit_log WHERE admin_user_id=$1 AND action='ADMIN_PASSKEY_REGISTERED'`,[a.id])).rows[0];assert.equal(audit.n,4);
 });
 await t.test('cuenta deshabilitada, bloqueo y credencial revocada no autentican',async()=>{
  for(const change of ["status='DISABLED'","locked_until=now()+interval '1 hour'"]){
   await owner.query(`UPDATE platform_admin_users SET ${change} WHERE id=$1`,[a.id]);const s=new Session();assert.equal((await s.call('POST','/auth/passkeys/verify',await assertion(s,key,4))).status,401);
   await owner.query(`UPDATE platform_admin_users SET status='ACTIVE',locked_until=NULL WHERE id=$1`,[a.id]);
  }
  const s=new Session(),old=await assertion(s,key,4);
  assert.equal((await a.session.call('POST',`/passkeys/${keyId}/revoke`,{reason:'Revocación de prueba'})).status,200);
  assert.equal((await passwordless.call('GET','/auth/session')).status,401);assert.equal((await a.session.call('GET','/auth/session')).status,401);
  assert.equal((await s.call('POST','/auth/passkeys/verify',old)).status,401);
  const row=(await owner.query(`SELECT password_hash,mfa_enabled_at FROM platform_admin_users WHERE id=$1`,[a.id])).rows[0];assert.ok(row.mfa_enabled_at);assert.ok(await bcrypt.compare(password,row.password_hash));
 });
});
