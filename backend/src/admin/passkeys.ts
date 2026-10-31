import { isIP } from 'node:net';
import { Router, type Request, type RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse,
  type RegistrationResponseJSON, type AuthenticationResponseJSON, type AuthenticatorTransport } from '@simplewebauthn/server';
import { decodeClientDataJSON } from '@simplewebauthn/server/helpers';
import type { AdminConfig } from './config.js';
import { adminQuery, adminTx } from './db.js';
import { cookieOptions, loadRoles, profile } from './auth.js';
import { newOpaqueToken, sha256Hex, sameSecret } from './crypto.js';
import { AdminError, handler, principal, ctx, readCookie, writeAudit } from './http.js';

const MAXIMUM = 4;
const proofSchema = z.object({ challengeId: z.string().uuid(), response: z.record(z.string(), z.unknown()) }).strict();
const registerSchema = proofSchema.extend({ name: z.string().trim().min(1).max(80) });
const revokeSchema = z.object({reason: z.string().trim().min(3).max(500)}).strict();
const renameSchema = z.object({ name: z.string().trim().min(1).max(80) }).strict();
const idSchema = z.string().uuid();
const invalid = () => new AdminError(401, 'ADMIN_PASSKEY_INVALID', 'No pudimos verificar la llave de acceso. Intenta de nuevo.');
export function adminWebauthn(config: AdminConfig) {
  const origin = new URL(config.ADMIN_PUBLIC_ORIGIN);
  if (isIP(origin.hostname.replace(/^\[|\]$/g,'')) || (origin.protocol !== 'https:' && origin.hostname !== 'localhost')) {
    throw new AdminError(503, 'ADMIN_PASSKEY_UNAVAILABLE', 'Las llaves de acceso requieren un dominio con HTTPS. En desarrollo, abre el panel con localhost y configura ese mismo origen.');
  }
  return { rpID: origin.hostname, expectedOrigin: origin.origin };
}
const handle = (id: string) => Buffer.from(id.replaceAll('-', ''), 'hex');

/** Siempre vuelve a validar la cuenta y sesión bajo bloqueo, también tras verificar la firma. */
async function current(client: PoolClient, req: Request, config: AdminConfig, recent = false, first = false) {
  const who = principal(req);
  const user = (await client.query(`SELECT * FROM platform_admin_users WHERE id=$1 FOR UPDATE`, [who.adminId])).rows[0];
  if (!user || user.status !== 'ACTIVE' || (user.locked_until && user.locked_until > new Date())) throw invalid();
  const session = (await client.query(`SELECT * FROM platform_admin_sessions WHERE id=$1 AND admin_user_id=$2
    AND auth_version=$3 AND stage='ACTIVE' AND revoked_at IS NULL AND idle_expires_at>now() AND absolute_expires_at>now()
    AND created_at>=(SELECT sessions_valid_from FROM admin_database_identity) FOR UPDATE`, [who.sessionId, who.adminId, user.auth_version])).rows[0];
  if (!session) throw invalid();
  if (recent && (!session.reauthenticated_at || Date.now()-session.reauthenticated_at.getTime() > config.ADMIN_REAUTH_MINUTES*60000
    || (first && session.strong_auth_method !== 'PASSWORD_TOTP'))) {
    throw new AdminError(428, 'ADMIN_REAUTH_REQUIRED', first ? 'Confirma contraseña y código autenticador para registrar tu primera llave.' : 'Confirma tu identidad para administrar tus llaves.');
  }
  return { user, session };
}
async function saveChallenge(req: Request, config: AdminConfig, purpose: string, challenge: string, client?: PoolClient, version?: number) {
  const binding = purpose === 'LOGIN' ? newOpaqueToken() : ctx(req).sessionToken!;
  const who = purpose === 'LOGIN' ? null : principal(req);
  const db = {query:(sql: string, values: unknown[] = []) => client ? client.query(sql,values) : adminQuery(sql,values)};
  await db.query("DELETE FROM platform_admin_webauthn_challenges WHERE expires_at<now()-interval '1 day'");
  const row = (await db.query(`INSERT INTO platform_admin_webauthn_challenges(challenge,purpose,binding_hash,rp_id,admin_user_id,session_id,auth_version)
    VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [challenge,purpose,sha256Hex(binding),adminWebauthn(config).rpID,who?.adminId??null,who?.sessionId??null,version??null])).rows[0];
  return { challengeId: row.id as string, binding };
}
interface Challenge {challenge:string;auth_version:number|null}
async function consume(req: Request, config: AdminConfig, id: string, purpose: string) {
  const binding = purpose === 'LOGIN' ? readCookie(req, `${config.cookieName}_pk`) : ctx(req).sessionToken;
  if (!binding) throw invalid();
  const who = purpose === 'LOGIN' ? null : principal(req);
  // Consumido fuera de la transacción criptográfica: ni siquiera una firma inválida puede repetirse.
  const row = (await adminQuery(`UPDATE platform_admin_webauthn_challenges SET consumed_at=now()
    WHERE id=$1 AND purpose=$2 AND binding_hash=$3 AND rp_id=$4 AND consumed_at IS NULL AND expires_at>now()
    AND ($5::uuid IS NULL OR (admin_user_id=$5 AND session_id=$6)) RETURNING *`,
  [id,purpose,sha256Hex(binding),adminWebauthn(config).rpID,who?.adminId??null,who?.sessionId??null])).rows[0];
  if (!row) throw invalid();
  return row as Challenge;
}
function sameContext(response: RegistrationResponseJSON | AuthenticationResponseJSON) {
  try { const data = decodeClientDataJSON(response.response.clientDataJSON); if (data.crossOrigin || data.topOrigin) throw invalid(); }
  catch { throw invalid(); }
}

export function adminPasskeyLoginRouter(config: AdminConfig, limiter: RequestHandler) {
  const router = Router();
  router.post('/auth/passkeys/options', limiter, handler(async (req,res) => {
    const { rpID } = adminWebauthn(config);
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required', timeout: 60000 });
    const ticket = await saveChallenge(req,config,'LOGIN',options.challenge);
    res.cookie(`${config.cookieName}_pk`,ticket.binding,cookieOptions(config,300000));
    return { options,challengeId:ticket.challengeId };
  }));
  router.post('/auth/passkeys/verify', limiter, handler(async (req,res) => {
    const data=proofSchema.parse(req.body);
    const challenge=await consume(req,config,data.challengeId,'LOGIN');
    const result=await authenticateProof(req,config,challenge,data.response as unknown as AuthenticationResponseJSON,false);
    res.clearCookie(`${config.cookieName}_pk`,cookieOptions(config));
    res.cookie(config.cookieName,result.token!,cookieOptions(config,config.ADMIN_SESSION_ABSOLUTE_HOURS*3600000));
    return { csrfToken:result.csrf,admin:result.admin };
  }));
  return router;
}

async function authenticateProof(req: Request, config: AdminConfig, challenge: Challenge, response: AuthenticationResponseJSON, reauth: boolean) {
  sameContext(response);
  const { rpID, expectedOrigin }=adminWebauthn(config);
  const outcome=await adminTx(async client => {
    // Orden de bloqueo uniforme: usuario → sesión → credencial.
    const candidate=(await client.query(`SELECT admin_user_id FROM platform_admin_passkeys WHERE credential_id=$1 AND revoked_at IS NULL AND rp_id=$2`,[response.id,rpID])).rows[0];
    if (!candidate || (reauth && candidate.admin_user_id!==principal(req).adminId)) return null;
    const user=(await client.query(`SELECT * FROM platform_admin_users WHERE id=$1 FOR UPDATE`,[candidate.admin_user_id])).rows[0];
    if (!user || user.status!=='ACTIVE' || (user.locked_until && user.locked_until>new Date())) return null;
    if (reauth) { await current(client,req,config); if(challenge.auth_version!==user.auth_version) return null; }
    const key=(await client.query(`SELECT * FROM platform_admin_passkeys WHERE credential_id=$1 AND revoked_at IS NULL FOR UPDATE`,[response.id])).rows[0];
    if (!key || !response.response.userHandle || !sameSecret(response.response.userHandle,handle(user.id).toString('base64url'))) return null;
    let verification;
    try { verification=await verifyAuthenticationResponse({ response,expectedChallenge:challenge.challenge,expectedOrigin,expectedRPID:rpID,requireUserVerification:true,
      credential:{id:key.credential_id,publicKey:new Uint8Array(key.public_key),counter:key.backup_eligible?0:Number(key.sign_count),transports:key.transports} }); }
    catch { return null; }
    if (!verification.verified || (verification.authenticationInfo.credentialDeviceType === 'multiDevice') !== key.backup_eligible) return null;
    const info=verification.authenticationInfo;
    await client.query(`UPDATE platform_admin_passkeys SET sign_count=$2,backup_state=$3,last_used_at=now() WHERE id=$1`,[key.id,info.newCounter,info.credentialBackedUp]);
    if(key.backup_eligible && Number(key.sign_count)>0 && info.newCounter<=Number(key.sign_count))
      await writeAudit(req,{action:'ADMIN_PASSKEY_COUNTER_ANOMALY',outcome:'SUCCESS',adminId:user.id,targetType:'passkey',targetId:key.id},client);
    if (reauth) {
      await client.query(`UPDATE platform_admin_sessions SET reauthenticated_at=now(),strong_auth_method='PASSKEY' WHERE id=$1`,[principal(req).sessionId]);
      await writeAudit(req,{action:'ADMIN_PASSKEY_REAUTHENTICATED',outcome:'SUCCESS'},client);
      return {token:null,csrf:null,admin:null};
    }
    const token=newOpaqueToken(),csrf=newOpaqueToken();
    const session=(await client.query(`INSERT INTO platform_admin_sessions(admin_user_id,token_hash,csrf_token_hash,stage,auth_version,
      idle_expires_at,absolute_expires_at,mfa_verified_at,reauthenticated_at,strong_auth_method,ip_address,user_agent)
      VALUES($1,$2,$3,'ACTIVE',$4,now()+make_interval(mins=>$5::int),now()+make_interval(hours=>$6::int),now(),now(),'PASSKEY',NULLIF($7,'')::inet,$8) RETURNING id`,
      [user.id,sha256Hex(token),sha256Hex(csrf),user.auth_version,config.ADMIN_SESSION_IDLE_MINUTES,config.ADMIN_SESSION_ABSOLUTE_HOURS,
        (ctx(req).ip??'').replace(/^::ffff:/,''),ctx(req).userAgent?.slice(0,300)??null])).rows[0];
    await client.query(`UPDATE platform_admin_users SET failed_attempts=0,locked_until=NULL,last_login_at=now() WHERE id=$1`,[user.id]);
    await writeAudit(req,{action:'ADMIN_PASSKEY_LOGIN',outcome:'SUCCESS',adminId:user.id,sessionId:session.id},client);
    return {token,csrf,admin:await profile(user,await loadRoles(client,user.id))};
  });
  if (!outcome) { await writeAudit(req,{action:reauth?'ADMIN_PASSKEY_REAUTHENTICATED':'ADMIN_PASSKEY_LOGIN',outcome:'DENIED'});throw invalid(); }
  return outcome;
}

export function adminPasskeySessionRouter(config: AdminConfig, limiter: RequestHandler) {
  const router=Router();
  router.get('/passkeys',handler(async req => {
    const rows=await adminQuery(`SELECT id,name,created_at AS "createdAt",last_used_at AS "lastUsedAt" FROM platform_admin_passkeys WHERE admin_user_id=$1 AND revoked_at IS NULL ORDER BY created_at,id`,[principal(req).adminId]);
    return {maximum:MAXIMUM,passkeys:rows.rows};
  }));
  router.post('/passkeys/register/options',limiter,handler(req => adminTx(async client => {
    const who=principal(req);
    const keys=(await client.query(`SELECT credential_id,transports FROM platform_admin_passkeys WHERE admin_user_id=$1 AND revoked_at IS NULL`,[who.adminId])).rows;
    const {user}=await current(client,req,config,true,keys.length===0);
    if(keys.length>=MAXIMUM) throw new AdminError(409,'ADMIN_PASSKEY_LIMIT','Puedes registrar hasta cuatro llaves de acceso.');
    const options=await generateRegistrationOptions({rpName:'AlgoCrédito Admin',rpID:adminWebauthn(config).rpID,
      userID:new Uint8Array(handle(who.adminId)),userName:user.email,userDisplayName:user.display_name,attestationType:'none',
      supportedAlgorithmIDs:[-7,-257],authenticatorSelection:{residentKey:'required',userVerification:'required'},
      excludeCredentials:keys.map(k=>({id:k.credential_id,transports:k.transports as AuthenticatorTransport[]}))});
    const ticket=await saveChallenge(req,config,'REGISTER',options.challenge,client,user.auth_version);
    return {options,challengeId:ticket.challengeId};
  })));
  router.post('/passkeys/register/verify',limiter,handler(async req => {
    const data=registerSchema.parse(req.body),challenge=await consume(req,config,data.challengeId,'REGISTER');
    const response=data.response as unknown as RegistrationResponseJSON;
    sameContext(response);
    let verified;
    try {verified=await verifyRegistrationResponse({response,expectedChallenge:challenge.challenge,expectedOrigin:adminWebauthn(config).expectedOrigin,
      expectedRPID:adminWebauthn(config).rpID,requireUserVerification:true,supportedAlgorithmIDs:[-7,-257]});} catch {throw invalid();}
    if(!verified.verified || !verified.registrationInfo || response.clientExtensionResults.credProps?.rk===false) throw invalid();
    const info=verified.registrationInfo;
    return adminTx(async client => {
      const {user}=await current(client,req,config,true);
      if(challenge.auth_version!==user.auth_version) throw invalid();
      const count=Number((await client.query(`SELECT count(*) FROM platform_admin_passkeys WHERE admin_user_id=$1 AND revoked_at IS NULL`,[user.id])).rows[0].count);
      await current(client,req,config,true,count===0);
      if(count>=MAXIMUM) throw new AdminError(409,'ADMIN_PASSKEY_LIMIT','Puedes registrar hasta cuatro llaves de acceso.');
      const row=(await client.query(`INSERT INTO platform_admin_passkeys(admin_user_id,name,credential_id,public_key,sign_count,transports,rp_id,backup_eligible,backup_state)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(credential_id) DO NOTHING RETURNING id`,[user.id,data.name,info.credential.id,Buffer.from(info.credential.publicKey),info.credential.counter,
        info.credential.transports??[],adminWebauthn(config).rpID,info.credentialDeviceType==='multiDevice',info.credentialBackedUp])).rows[0];
      if(!row) throw new AdminError(409,'ADMIN_PASSKEY_EXISTS','Esta llave ya está registrada.');
      await writeAudit(req,{action:'ADMIN_PASSKEY_REGISTERED',outcome:'SUCCESS',targetType:'passkey',targetId:row.id},client);
      return {id:row.id};
    });
  }));
  router.post('/passkeys/reauth/options',limiter,handler(req=>adminTx(async client=>{
    const {user}=await current(client,req,config);
    const keys=(await client.query(`SELECT credential_id,transports FROM platform_admin_passkeys WHERE admin_user_id=$1 AND revoked_at IS NULL AND rp_id=$2`,[user.id,adminWebauthn(config).rpID])).rows;
    if(!keys.length) throw new AdminError(409,'ADMIN_PASSKEY_NOT_FOUND','Registra primero una llave de acceso en Seguridad.');
    const options=await generateAuthenticationOptions({rpID:adminWebauthn(config).rpID,userVerification:'required',allowCredentials:keys.map(k=>({id:k.credential_id,transports:k.transports}))});
    const ticket=await saveChallenge(req,config,'REAUTH',options.challenge,client,user.auth_version);
    return {options,challengeId:ticket.challengeId};
  })));
  router.post('/passkeys/reauth/verify',limiter,handler(async req=>{
    const data=proofSchema.parse(req.body),challenge=await consume(req,config,data.challengeId,'REAUTH');
    await authenticateProof(req,config,challenge,data.response as unknown as AuthenticationResponseJSON,true);
    return {reauthenticated:true};
  }));
  for(const action of ['rename','revoke'] as const) router.post(`/passkeys/:id/${action}`,limiter,handler(req=>adminTx(async client=>{
    const id=idSchema.parse(req.params.id),{user}=await current(client,req,config,true);
    const name=action==='rename'?renameSchema.parse(req.body).name:null;
    const reason=action==='revoke'?revokeSchema.parse(req.body).reason:undefined;
    const row=await client.query(action==='rename'?`UPDATE platform_admin_passkeys SET name=$3 WHERE id=$1 AND admin_user_id=$2 AND revoked_at IS NULL RETURNING id`:
      `UPDATE platform_admin_passkeys SET revoked_at=now() WHERE id=$1 AND admin_user_id=$2 AND revoked_at IS NULL RETURNING id`,action==='rename'?[id,user.id,name]:[id,user.id]);
    if(!row.rowCount) throw new AdminError(404,'ADMIN_PASSKEY_NOT_FOUND','No encontramos esa llave de acceso.');
    if(action==='revoke') {
      await client.query(`UPDATE platform_admin_users SET auth_version=auth_version+1 WHERE id=$1`,[user.id]);
      await client.query(`UPDATE platform_admin_sessions SET revoked_at=now(),revoked_reason='PASSKEY_REVOKED' WHERE admin_user_id=$1 AND revoked_at IS NULL`,[user.id]);
    }
    await writeAudit(req,{action:action==='rename'?'ADMIN_PASSKEY_RENAMED':'ADMIN_PASSKEY_REVOKED',outcome:'SUCCESS',targetType:'passkey',targetId:id,reason},client);
    return {updated:true};
  })));
  return router;
}
