import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import * as OTPAuth from 'otpauth';
import { config } from '../src/core/config/environment.js';
import { createApp } from '../src/app.js';
import { pool, withTenant } from '../src/core/database/database.js';
import { createAuthSessionRecord } from '../src/modules/auth/auth-session.service.js';
import { issueToken } from '../src/modules/auth/auth-flow.service.js';
import { jwkThumbprint, type DpopPublicJwk } from '../src/modules/auth/dpop.service.js';
import * as mfa from '../src/modules/mfa/mfa.service.js';
import * as passkeys from '../src/modules/passkeys/passkeys.service.js';
import type { SessionUser } from '../src/shared/types.js';
import { seedCashTenant } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { authenticator } from './helpers/passkey-authenticator.js';

test('PostgreSQL authentication lifecycle preserves primary session across factor/challenge failures',
  { skip: process.env.RUN_POSTGRES_TESTS !== '1' }, async t => {
  const c = await pool.connect();
  const fixture = await seedCashTenant(c, {label:'AuthLifecycle'}); c.release();
  const q = (sql:string, values:unknown[]=[]) => withTenant(fixture.tenantId, client=>client.query(sql,values));
  const password = `Isolated-${randomUUID()}`;
  await pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[fixture.ownerId,await bcrypt.hash(password,10)]);
  const membership=(await q('SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2',[fixture.tenantId,fixture.ownerId])).rows[0];
  const authVersion=(await pool.query('SELECT auth_version FROM users WHERE id=$1',[fixture.ownerId])).rows[0].auth_version;
  const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const publicJwk=keys.publicKey.export({format:'jwk'}) as DpopPublicJwk;
  const session=await withTenant(fixture.tenantId,client=>createAuthSessionRecord(client,{
    tenantId:fixture.tenantId,userId:fixture.ownerId,membershipId:membership.id,
    authVersion,expiresAt:new Date(Date.now()+3600000),publicJwk
  }));
  const auth:SessionUser={tenantId:fixture.tenantId,userId:fixture.ownerId,membershipId:membership.id,sessionId:session.id,
    role:'OWNER',roleId:randomUUID(),roleCode:'OWNER',roleName:'Propietario',permissions:['*'],authVersion,
    requiresPasswordChange:false,username:'fixture',email:'fixture@example.test',sessionDurationMinutes:60,cnf:{jkt:jwkThumbprint(publicJwk)}};
  const server=createApp().listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(async()=> {
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await pool.query('DELETE FROM webauthn_challenges WHERE user_id=$1',[auth.userId]);
    const cleanup=await pool.connect();
    try {await purgeTenant(cleanup,fixture.tenantId); await cleanup.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[[fixture.ownerId,fixture.officerId,fixture.cashierId]]);}
    finally {cleanup.release();await pool.end();}
  });
  const address=server.address();assert.ok(address&&typeof address!=='string');
  const token=issueToken(auth,300);
  const valid=async()=> {
    const row=(await q('SELECT revoked_at,expires_at FROM auth_sessions WHERE id=$1',[session.id])).rows[0];
    assert.equal(row.revoked_at,null);assert.ok(new Date(row.expires_at).getTime()>Date.now());
  };
  async function post(path:string, body:unknown) {
    const url=`http://127.0.0.1:${address.port}/api/auth${path}`;
    const nonce=(await q('SELECT dpop_nonce FROM auth_sessions WHERE id=$1',[session.id])).rows[0].dpop_nonce;
    const proof=jwt.sign({htm:'POST',htu:url,iat:Math.floor(Date.now()/1000),jti:randomUUID(),nonce,
      ath:createHash('sha256').update(token).digest('base64url')},keys.privateKey,
      {algorithm:'ES256',header:{typ:'dpop+jwt',alg:'ES256',jwk:publicJwk}});
    const response=await fetch(url,{method:'POST',headers:{Origin:'http://localhost:4200',Authorization:`DPoP ${token}`,DPoP:proof,'Content-Type':'application/json'},body:JSON.stringify(body)});
    return {status:response.status,body:await response.json(),cookies:response.headers.get('Set-Cookie')};
  }
  await t.test('wrong enrollment TOTP returns one HTTP 401, persists failure, keeps cookie/session, then correct code succeeds',async()=> {
    const enrollment=await mfa.startEnrollment(auth,password);
    const otp=new OTPAuth.TOTP({secret:OTPAuth.Secret.fromBase32(enrollment.manualKey),period:30,digits:6});
    const wrong=otp.generate()==='000000'?'111111':'000000';
    const failure=await post('/mfa/enrollment/confirm',{code:wrong});
    assert.equal(failure.status,401);assert.equal(failure.body.code,'MFA_VALIDATION_FAILED');assert.equal(failure.cookies,null);
    assert.equal((await q('SELECT mfa_failed_attempts FROM memberships WHERE id=$1',[membership.id])).rows[0].mfa_failed_attempts,1);
    await valid();
    const success=await post('/mfa/enrollment/confirm',{code:otp.generate()});assert.equal(success.status,200);
    assert.ok(success.body.recoveryCodes.length);await valid();
  });
  await t.test('expired recent-auth returns 403 without revoking principal session',async()=> {
    await q("UPDATE auth_sessions SET strong_authenticated_at=CURRENT_TIMESTAMP-interval '6 minutes',strong_auth_method='PASSWORD_TOTP' WHERE id=$1",[session.id]);
    const response=await post('/passkeys/registration/options',{});
    assert.equal(response.status,403);assert.equal(response.body.code,'PASSKEY_RECENT_AUTH_REQUIRED');assert.equal(response.cookies,null);await valid();
  });
  await t.test('expired registration challenge returns 401 without revoking principal session or creating credential',async()=> {
    await q("UPDATE auth_sessions SET strong_authenticated_at=CURRENT_TIMESTAMP,strong_auth_method='PASSWORD_TOTP' WHERE id=$1",[session.id]);
    const ceremony=await passkeys.registrationOptions(auth);
    await pool.query("UPDATE webauthn_challenges SET expires_at=CURRENT_TIMESTAMP-interval '1 second' WHERE id=$1",[ceremony.challengeId]);
    const response=await post('/passkeys/registration/verify',{challengeId:ceremony.challengeId,response:authenticator().register(ceremony.options.challenge),name:'Expired fixture'});
    assert.equal(response.status,401);assert.equal(response.body.code,'PASSKEY_VALIDATION_FAILED');assert.equal(response.cookies,null);await valid();
    assert.equal((await passkeys.listPasskeys(auth)).passkeys.length,0);
  });
  await t.test('real password login works before threshold; genuine repeated failures reach 429 with Retry-After',async()=> {
    const username=(await pool.query('SELECT username FROM users WHERE id=$1',[auth.userId])).rows[0].username;
    const url=`http://127.0.0.1:${address.port}/api/auth/login`;
    async function attempt(attemptPassword:string) {
      const proof=jwt.sign({htm:'POST',htu:url,iat:Math.floor(Date.now()/1000),jti:randomUUID()},keys.privateKey,
        {algorithm:'ES256',header:{typ:'dpop+jwt',alg:'ES256',jwk:publicJwk}});
      const response=await fetch(url,{method:'POST',headers:{Origin:'http://localhost:4200',DPoP:proof,'Content-Type':'application/json'},body:JSON.stringify({identifier:username,password:attemptPassword,dpopPublicJwk:publicJwk})});
      await response.arrayBuffer();return response;
    }
    assert.equal((await attempt(password)).status,200);
    for(let n=1;n<config.AUTH_RATE_LIMIT_MAX;n++)assert.notEqual((await attempt('invalid-test-password')).status,429);
    const denied=await attempt('invalid-test-password');assert.equal(denied.status,429);
    assert.ok(Number(denied.headers.get('Retry-After'))>0);
    await valid();
  });

  await t.test('genuine repeated enrollment failures lock the factor but preserve the principal session',async()=> {
    await q('UPDATE memberships SET mfa_enabled=false,mfa_enrollment_pending=false,mfa_failed_attempts=0,mfa_locked_until=NULL,mfa_last_totp_counter=NULL WHERE id=$1',[membership.id]);
    const enrollment=await mfa.startEnrollment(auth,password);
    const otp=new OTPAuth.TOTP({secret:OTPAuth.Secret.fromBase32(enrollment.manualKey),period:30,digits:6});
    const wrong=otp.generate()==='000000'?'111111':'000000';
    for(let n=0;n<config.MFA_MAX_ATTEMPTS;n++)assert.equal((await post('/mfa/enrollment/confirm',{code:wrong})).status,401);
    const locked=await post('/mfa/enrollment/confirm',{code:wrong});
    assert.equal(locked.status,429);assert.equal(locked.body.code,'MFA_TEMPORARILY_LOCKED');
    assert.ok(locked.body.details.retryAfterSeconds>0);assert.equal(locked.cookies,null);await valid();
  });

});
