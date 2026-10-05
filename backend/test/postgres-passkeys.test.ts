import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync,randomUUID,createHash } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import * as OTPAuth from 'otpauth';
import type { SessionUser } from '../src/shared/types.js';
import { pool,withTenant } from '../src/core/database/database.js';
import { createAuthSessionRecord } from '../src/modules/auth/auth-session.service.js';
import { jwkThumbprint,type DpopPublicJwk } from '../src/modules/auth/dpop.service.js';
import { encryptMfaSecret } from '../src/modules/mfa/mfa-crypto.service.js';
import * as service from '../src/modules/passkeys/passkeys.service.js';
import { passkeyUserHandle } from '../src/modules/passkeys/passkeys.config.js';
import { finishPasskeyLogin } from '../src/modules/passkeys/passkeys.login.js';
import { authenticator } from './helpers/passkey-authenticator.js';
import { seedCashTenant } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';

test('PostgreSQL Passkeys: actual cryptography, single use, concurrency, assurance and identity ownership',
{ skip: process.env.RUN_POSTGRES_TESTS !== '1' }, async (t) => {
  const client = await pool.connect();
  const fixture = await seedCashTenant(client,{label:'PasskeyTests'}); client.release();
  const keys = generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const publicJwk = keys.publicKey.export({format:'jwk'}) as DpopPublicJwk;
  const extraTenants: string[] = [];
  const key = jwkThumbprint(publicJwk);
  const q = (sql: string, args: unknown[] = []) => withTenant(fixture.tenantId,c => c.query(sql,args));
  const membership = await q('SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2',[fixture.tenantId,fixture.ownerId]);
  const user = await pool.query('SELECT auth_version FROM users WHERE id=$1',[fixture.ownerId]);
  const session = await withTenant(fixture.tenantId,c => createAuthSessionRecord(c,{tenantId:fixture.tenantId,userId:fixture.ownerId,membershipId:membership.rows[0].id,
    authVersion:user.rows[0].auth_version,expiresAt:new Date(Date.now()+3600000),publicJwk,mfaVerifiedAt:new Date()}));
  const auth: SessionUser = { userId:fixture.ownerId,tenantId:fixture.tenantId,membershipId:membership.rows[0].id,sessionId:session.id,
    role:'OWNER',roleId:randomUUID(),roleCode:'OWNER',roleName:'Propietario',permissions:['*'],authVersion:user.rows[0].auth_version,
    requiresPasswordChange:false,username:'passkey-user',email:'passkey@example.test',sessionDurationMinutes:60,cnf:{jkt:key} };
  t.after(async () => {
    const c = await pool.connect();
    try {
      await pool.query('DELETE FROM webauthn_challenges WHERE user_id=$1 OR user_id IS NULL',[auth.userId]);
      for (const tenant of [fixture.tenantId,...extraTenants]) await withTenant(tenant,x=>x.query("UPDATE auth_sessions SET passkey_id=NULL,phishing_resistant=false,auth_method='LEGACY' WHERE tenant_id=$1",[tenant]));
      await pool.query('DELETE FROM user_passkeys WHERE user_id=$1',[auth.userId]);
      for (const tenant of extraTenants) await purgeTenant(c,tenant);
      await purgeTenant(c,fixture.tenantId);
      await c.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[[fixture.ownerId,fixture.officerId,fixture.cashierId]]);
    } finally { c.release(); await pool.end(); }
  });
  const rejects = async (work: () => Promise<unknown>, code='PASSKEY_VALIDATION_FAILED') => {
    await assert.rejects(work,(e: unknown) => (e as {code?:string}).code===code);
  };
  const recent = () => q("UPDATE auth_sessions SET strong_authenticated_at=CURRENT_TIMESTAMP,strong_auth_method='PASSWORD_TOTP' WHERE id=$1",[auth.sessionId]);
  const login = async (device: ReturnType<typeof authenticator>, counter=1, options: Parameters<ReturnType<typeof authenticator>['assert']>[3]={}) => {
    const ceremony = await service.authenticationOptions(key);
    return service.authenticatePasskey(ceremony.challengeId,device.assert(ceremony.options.challenge,passkeyUserHandle(auth.userId),counter,options),key);
  };
  const device=authenticator(false,true);
  let id='';
  await t.test('MFA timestamp without strong provenance cannot enroll first credential',async()=> {
    await rejects(()=>service.registrationOptions(auth),'PASSKEY_RECENT_AUTH_REQUIRED');
  });
  await t.test('Password-only and recovery cannot bootstrap first credential',async()=> {
    await q("UPDATE auth_sessions SET strong_authenticated_at=CURRENT_TIMESTAMP,strong_auth_method='PASSKEY' WHERE id=$1",[auth.sessionId]);
    await rejects(()=>service.registrationOptions(auth),'PASSKEY_RECENT_AUTH_REQUIRED');
    await rejects(()=>service.passwordTotpStepUp(auth,'invalid','123456'),'PASSKEY_STRONG_AUTH_REQUIRED');
  });
  await t.test('Real password + TOTP strong reauthentication, replay blocked and failure counters persist',async()=> {
    const password=`Local-${randomUUID()}`;
    const otp=new OTPAuth.TOTP({secret:new OTPAuth.Secret({size:20}),digits:6,period:30});
    const secret=encryptMfaSecret(otp.secret.base32);
    await pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[auth.userId,await bcrypt.hash(password,10)]);
    await q(`UPDATE memberships SET mfa_enabled=true,mfa_secret_ciphertext=$2,mfa_secret_iv=$3,mfa_secret_auth_tag=$4,mfa_key_version=$5 WHERE id=$1`,[auth.membershipId,secret.ciphertext,secret.iv,secret.authTag,secret.keyVersion]);
    await service.passwordTotpStepUp(auth,password,otp.generate());
    assert.equal((await q('SELECT strong_auth_method FROM auth_sessions WHERE id=$1',[auth.sessionId])).rows[0].strong_auth_method,'PASSWORD_TOTP');
    await rejects(()=>service.passwordTotpStepUp(auth,password,otp.generate()),'PASSKEY_STRONG_AUTH_REQUIRED');
    assert.equal((await q('SELECT mfa_failed_attempts FROM memberships WHERE id=$1',[auth.membershipId])).rows[0].mfa_failed_attempts,1);
  });
  await t.test('Discoverable options require UV, resident key, no attachment restriction and both algorithms',async()=> {
    const ceremony=await service.registrationOptions(auth);
    assert.equal(ceremony.options.authenticatorSelection?.residentKey,'required');
    assert.equal(ceremony.options.authenticatorSelection?.userVerification,'required');
    assert.equal(ceremony.options.authenticatorSelection?.authenticatorAttachment,undefined);
    assert.deepEqual(ceremony.options.pubKeyCredParams.map(p=>p.alg),[-7,-257]);
    assert.equal(ceremony.options.user.id,passkeyUserHandle(auth.userId));
    id=(await service.registerPasskey(auth,ceremony.challengeId,device.register(ceremony.options.challenge),'Synced test key')).id;
    await rejects(()=>service.registerPasskey(auth,ceremony.challengeId,device.register(ceremony.options.challenge),'replay'));
  });
  for (const [label, options] of [ ['UV absent',{uv:false}],['wrong RP',{rp:'evil.test'}],['wrong origin',{origin:'https://evil.test'}],['cross-origin embedding',{crossOrigin:true}] ] as const) {
    await t.test(`Registration rejects ${label} and creates no credential`,async()=> {
      const ceremony=await service.registrationOptions(auth);
      await rejects(()=>service.registerPasskey(auth,ceremony.challengeId,authenticator().register(ceremony.options.challenge,options),'bad'));
      assert.equal((await service.listPasskeys(auth)).passkeys.length,1);
    });
  }
  await t.test('Duplicate global credential cannot be registered again',async()=> {
    const ceremony=await service.registrationOptions(auth);
    await rejects(()=>service.registerPasskey(auth,ceremony.challengeId,device.register(ceremony.options.challenge),'duplicate'),'PASSKEY_ALREADY_REGISTERED');
  });
  await t.test('Valid username-less login, legitimate zero counter and backup metadata',async()=> {
    const proof=await login(device,0); assert.equal(proof.userId,auth.userId);
    const row=(await pool.query('SELECT sign_count,backup_eligible,backup_state,last_used_at FROM user_passkeys WHERE id=$1',[id])).rows[0];
    assert.equal(row.sign_count,'0'); assert.equal(row.backup_eligible,true);assert.equal(row.backup_state,true);assert.ok(row.last_used_at);
  });
  for (const [label, options] of [ ['UV absent',{uv:false}],['wrong RP',{rp:'evil.test'}],['wrong origin',{origin:'https://evil.test'}],['cross-origin',{crossOrigin:true}] ] as const) {
    await t.test(`Login rejects ${label}`,()=>rejects(()=>login(device,1,options)));
  }
  await t.test('Invalid signature and wrong userHandle fail closed',async()=> {
    for (const handle of [passkeyUserHandle(fixture.cashierId),passkeyUserHandle(auth.userId)]) {
      const ceremony=await service.authenticationOptions(key), response=device.assert(ceremony.options.challenge,handle,1);
      if(handle===passkeyUserHandle(auth.userId))response.response.signature=Buffer.alloc(64).toString('base64url');
      await rejects(()=>service.authenticatePasskey(ceremony.challengeId,response,key));
    }
  });
  await t.test('Challenge expired, unknown credential and DPoP binding mismatch rejected',async()=> {
    const ceremony=await service.authenticationOptions(key);
    await pool.query("UPDATE webauthn_challenges SET expires_at=CURRENT_TIMESTAMP-interval '1 second' WHERE id=$1",[ceremony.challengeId]);
    await rejects(()=>service.authenticatePasskey(ceremony.challengeId,device.assert(ceremony.options.challenge,passkeyUserHandle(auth.userId)),key));
    const unknown=await service.authenticationOptions(key);
    await rejects(()=>service.authenticatePasskey(unknown.challengeId,authenticator().assert(unknown.options.challenge,passkeyUserHandle(auth.userId)),key));
    const binding=await service.authenticationOptions(key);
    await rejects(()=>service.authenticatePasskey(binding.challengeId,device.assert(binding.options.challenge,passkeyUserHandle(auth.userId)),'wrong-key'));
  });
  await t.test('Concurrent assertions on one challenge produce exactly one success',async()=> {
    const ceremony=await service.authenticationOptions(key), response=device.assert(ceremony.options.challenge,passkeyUserHandle(auth.userId),2);
    const results=await Promise.allSettled([service.authenticatePasskey(ceremony.challengeId,response,key),service.authenticatePasskey(ceremony.challengeId,response,key)]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  });
  await t.test('Synced counter anomaly is tracked without rejecting signed legitimate assertions',async()=> {
    assert.equal((await login(device,1)).counterAnomaly,true);
    assert.equal((await pool.query('SELECT sign_count FROM user_passkeys WHERE id=$1',[id])).rows[0].sign_count,'2');
  });
  await t.test('Passkey reauth permits management; stale proof and cross-user editing are rejected',async()=> {
    const ceremony=await service.authenticationOptions(key,auth);
    const proof=await service.authenticatePasskey(ceremony.challengeId,device.assert(ceremony.options.challenge,passkeyUserHandle(auth.userId),1),key,auth);
    assert.equal(proof.counterAnomaly,true);
    await service.finishPasskeyStepUp(auth,proof.ticketId,proof.counterAnomaly);
    assert.equal((await q("SELECT count(*)::int AS total FROM audit_logs WHERE tenant_id=$1 AND action='PASSKEY_COUNTER_ANOMALY'",[auth.tenantId])).rows[0].total,1);
    await service.renamePasskey(auth,id,'Renamed');
    await rejects(()=>service.renamePasskey({...auth,userId:fixture.cashierId},id,'stolen'),'PASSKEY_RECENT_AUTH_REQUIRED');
    await q("UPDATE auth_sessions SET strong_authenticated_at=CURRENT_TIMESTAMP-interval '6 minutes' WHERE id=$1",[auth.sessionId]);
    await rejects(()=>service.renamePasskey(auth,id,'stale'),'PASSKEY_RECENT_AUTH_REQUIRED'); await recent();
  });
  await t.test('Last working method cannot be removed without fallback; no secret material in list',async()=> {
    await q('UPDATE memberships SET mfa_enabled=false WHERE id=$1',[auth.membershipId]);
    await rejects(()=>service.revokePasskey(auth,id),'PASSKEY_LAST_METHOD');
    const summary=(await service.listPasskeys(auth)).passkeys[0]!;
    for(const field of ['credential_id','public_key','private_key','challenge','signature'])assert.equal(field in summary,false);
  });
  await t.test('Four credential maximum is atomic under concurrent registration; fifth rejected',async()=> {
    const attempts=await Promise.all(Array.from({length:4},async()=> {
      const ceremony=await service.registrationOptions(auth), other=authenticator();
      return ()=>service.registerPasskey(auth,ceremony.challengeId,other.register(ceremony.options.challenge),'concurrent');
    }));
    const results=await Promise.allSettled(attempts.map(work=>work()));
    assert.equal(results.filter(r=>r.status==='fulfilled').length,3);
    assert.equal(results.filter(r=>r.status==='rejected' && r.reason.code==='PASSKEY_LIMIT_REACHED').length,1);
    assert.equal((await service.listPasskeys(auth)).passkeys.length,4);
    await rejects(()=>service.registrationOptions(auth),'PASSKEY_LIMIT_REACHED');
  });
  await t.test('Existing session issuance consumes proof atomically and records PASSKEY MFA assurance',async()=> {
    const proof=await login(device,4);
    const session=await finishPasskeyLogin(auth.userId,fixture.tenantId,proof.ticketId,publicJwk,'Local test');
    assert.equal(session.authentication.method,'PASSKEY');assert.equal(session.authentication.phishingResistant,true);
    const row=(await q('SELECT mfa_verified_at,auth_method,passkey_id FROM auth_sessions WHERE id=$1',[session.currentSessionId])).rows[0];
    assert.ok(row.mfa_verified_at);assert.equal(row.passkey_id,id);assert.equal(row.auth_method,'PASSKEY');
    await rejects(()=>finishPasskeyLogin(auth.userId,fixture.tenantId,proof.ticketId,publicJwk));
    const foreign=await login(device,5);
    await rejects(()=>finishPasskeyLogin(auth.userId,randomUUID(),foreign.ticketId,publicJwk),'MEMBERSHIP_INACTIVE');
  });
  await t.test('HTTP real: anonymous DPoP, CSRF, multi-organization passwordless selection and replay',async()=> {
    const otherTenant=randomUUID(),otherRole=randomUUID(); extraTenants.push(otherTenant);
    await pool.query("INSERT INTO organizations(id,name,slug,require_mfa_for_all_users) VALUES($1,'Passkey Other',$2,true)",[otherTenant,`passkey-other-${otherTenant}`]);
    await withTenant(otherTenant,async c=> {
      await c.query("INSERT INTO roles(id,tenant_id,code,name,permissions,is_system,is_owner) VALUES($1,$2,'OWNER','Owner',ARRAY['*'],true,true)",[otherRole,otherTenant]);
      await c.query("INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'OWNER',$3)",[otherTenant,auth.userId,otherRole]);
    });
    const server=createApp().listen(0,'127.0.0.1');await once(server,'listening');
    const address=server.address();assert.ok(address && typeof address!=='string');
    const base=`http://127.0.0.1:${address.port}/api/auth`;
    async function http(path: string,body?: unknown,token?: string,nonce?: string,origin='http://localhost:4200') {
      const method=body===undefined?'GET':'POST',url=base+path;
      const proof=jwt.sign({htm:method,htu:url,iat:Math.floor(Date.now()/1000),jti:randomUUID(),
        ...(token?{ath:createHash('sha256').update(token).digest('base64url'),nonce}: {})},keys.privateKey,
        {algorithm:'ES256',header:{typ:'dpop+jwt',alg:'ES256',jwk:publicJwk}});
      const response=await fetch(url,{method,headers:{Origin:origin,DPoP:proof,'Content-Type':'application/json',
        ...(token?{Authorization:`DPoP ${token}`}:{})},...(body!==undefined?{body:JSON.stringify(body)}:{})});
      return {status:response.status,body:await response.json()};
    }
    try {
      assert.equal((await http('/passkeys')).status,401);
      assert.equal((await http('/passkeys/registration/options',{})).status,401);
      assert.equal((await http('/passkeys/login/options',{dpopPublicJwk:publicJwk},undefined,undefined,'https://evil.test')).status,403);
      const noProof=await fetch(base+'/passkeys/login/options',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dpopPublicJwk:publicJwk})});assert.equal(noProof.status,401);
      const options=await http('/passkeys/login/options',{dpopPublicJwk:publicJwk});assert.equal(options.status,200);
      const verified=await http('/passkeys/login/verify',{dpopPublicJwk:publicJwk,challengeId:options.body.challengeId,
        response:device.assert(options.body.options.challenge,passkeyUserHandle(auth.userId),9)});
      assert.equal(verified.status,200);assert.equal(verified.body.requiresOrganizationSelection,true);
      assert.equal(verified.body.requiresMfaVerification,undefined);assert.equal(verified.body.organizations.length,2);
      const selection={dpopPublicJwk:publicJwk,selectionToken:verified.body.selectionToken,tenantId:otherTenant};
      assert.equal((await http('/select-organization',{...selection,role:'OWNER'})).status,400);
      const selected=await http('/select-organization',selection);assert.equal(selected.status,200);
      assert.equal(selected.body.authentication.method,'PASSKEY');assert.equal(selected.body.authentication.phishingResistant,true);
      assert.equal(selected.body.organization.id,otherTenant);assert.equal(selected.body.requiresMfaVerification,undefined);
      assert.equal((await http('/select-organization',selection)).status,401);
      const listed=await http('/passkeys',undefined,selected.body.accessToken,selected.body.dpopNonce);
      assert.equal(listed.status,200);assert.equal(listed.body.passkeys.length,4);
      const foreign=await http('/select-organization',{...selection,tenantId:randomUUID()});assert.equal(foreign.status,403);
    } finally {await new Promise<void>(resolve=>server.close(()=>resolve()));}
  });
  await t.test('Revocation preserves history, blocks pending login proofs and invalidates sessions across tenants',async()=> {
    const proof=await login(device,6);
    const race=await Promise.allSettled([finishPasskeyLogin(auth.userId,fixture.tenantId,proof.ticketId,publicJwk),service.revokePasskey(auth,id)]);
    assert.equal(race[1]!.status,'fulfilled');
    if (race[0]!.status==='fulfilled') {
      assert.equal((await q('SELECT count(*)::int AS total FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.passkey_id=$1 AND s.auth_version=u.auth_version',[id])).rows[0].total,0);
    } else assert.equal((race[0] as PromiseRejectedResult).reason.code,'PASSKEY_VALIDATION_FAILED');
    assert.ok((await pool.query('SELECT revoked_at FROM user_passkeys WHERE id=$1',[id])).rows[0].revoked_at);
    assert.equal((await pool.query('SELECT auth_version FROM users WHERE id=$1',[auth.userId])).rows[0].auth_version,auth.authVersion+1);
    await rejects(()=>finishPasskeyLogin(auth.userId,fixture.tenantId,proof.ticketId,publicJwk));
    await rejects(()=>login(device,7));
  });
});
