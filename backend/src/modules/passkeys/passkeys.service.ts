import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  generateRegistrationOptions, verifyRegistrationResponse,
  generateAuthenticationOptions, verifyAuthenticationResponse,
  type RegistrationResponseJSON, type AuthenticationResponseJSON,
  type AuthenticatorTransport
} from '@simplewebauthn/server';
import { decodeClientDataJSON } from '@simplewebauthn/server/helpers';
import { repository } from './passkeys.repository.js';
import { audit } from '../../shared/utils.js';
import type { SessionUser } from '../../shared/types.js';
import { reauthenticateForSensitiveAction, MfaError } from '../mfa/mfa.service.js';
import {
  PASSKEY_MAXIMUM, PASSKEY_ALGORITHM_IDS, PASSKEY_CHALLENGE_TTL_SECONDS, PASSKEY_RECENT_AUTH_SECONDS,
  webauthnConfiguration, passkeyUserHandle, PasskeyError, invalidPasskey
} from './passkeys.config.js';

interface Challenge {
  id: string; challenge: string; rp_id: string; purpose: string;
  user_id: string | null; session_id: string | null; auth_version: number | null;
  passkey_id: string | null; verified_at: Date | null;
}
interface Credential {
  id: string; user_id: string; credential_id: string; public_key: Buffer;
  sign_count: string; transports: AuthenticatorTransport[];
  backup_eligible: boolean; backup_state: boolean; rp_id: string;
  auth_version: number; is_active: boolean;
}

async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await repository.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}

async function lockUser(client: PoolClient, userId: string, version?: number) {
  const result = await client.query('SELECT auth_version,is_active FROM users WHERE id=$1 FOR UPDATE', [userId]);
  if (!result.rows[0]?.is_active || (version !== undefined && result.rows[0].auth_version !== version)) throw invalidPasskey();
}

async function assertRecent(client: PoolClient, auth: SessionUser, first = false) {
  const result = await client.query(`SELECT strong_auth_method FROM auth_sessions
    WHERE tenant_id=$1 AND id=$2 AND user_id=$3 AND revoked_at IS NULL
    AND expires_at>CURRENT_TIMESTAMP AND auth_version=$4
    AND strong_authenticated_at>CURRENT_TIMESTAMP-($5*interval '1 second') FOR UPDATE`,
  [auth.tenantId, auth.sessionId, auth.userId, auth.authVersion, PASSKEY_RECENT_AUTH_SECONDS]);
  const method = result.rows[0]?.strong_auth_method;
  if (!method || (first && method !== 'PASSWORD_TOTP')) {
    throw new PasskeyError(403, 'PASSKEY_RECENT_AUTH_REQUIRED', first
      ? 'Confirma tu contraseña y código TOTP para registrar tu primera passkey.'
      : 'Confirma tu identidad nuevamente para administrar tus passkeys.');
  }
}

export async function passwordTotpStepUp(auth: SessionUser, password: string, code: string) {
  // Return failed MFA checks rather than throw inside the transaction: failure counters must commit.
  const result = await repository.withTenant(auth.tenantId, async (client) => {
    const membership = await client.query('SELECT mfa_enabled FROM memberships WHERE tenant_id=$1 AND id=$2 AND user_id=$3 FOR UPDATE',
      [auth.tenantId, auth.membershipId, auth.userId]);
    if (!membership.rows[0]?.mfa_enabled) return { denied: true };
    try { await reauthenticateForSensitiveAction(client, auth.tenantId, auth.userId, password, code); }
    catch (error) { if (error instanceof MfaError) return { denied: true }; throw error; }
    const verifiedSession = await client.query(`UPDATE auth_sessions SET strong_authenticated_at=CURRENT_TIMESTAMP,
      strong_auth_method='PASSWORD_TOTP' WHERE tenant_id=$1 AND id=$2 AND user_id=$3
      AND revoked_at IS NULL AND expires_at>CURRENT_TIMESTAMP RETURNING id`, [auth.tenantId, auth.sessionId, auth.userId]);
    if (!verifiedSession.rowCount) return { denied: true };
    await audit(client, auth.tenantId, auth.userId, 'PASSKEY_REAUTHENTICATED', 'user', auth.userId, { method: 'PASSWORD_TOTP' });
    return { denied: false };
  });
  if ('denied' in result && result.denied) throw new PasskeyError(401, 'PASSKEY_STRONG_AUTH_REQUIRED', 'Se requiere contraseña y un código TOTP válido. Activa TOTP si todavía no lo tienes.');
}

async function saveChallenge(purpose: string, challenge: string, key: string, auth?: SessionUser, client?: PoolClient) {
  const { rpID } = webauthnConfiguration();
  // Bounded retention; consumed and expired challenges contain no private key material.
  const database = { query: (sql: string, values: unknown[] = []) => client ? client.query(sql, values) : repository.query(sql, values) };
  await database.query("DELETE FROM webauthn_challenges WHERE expires_at<CURRENT_TIMESTAMP-interval '1 day'");
  const result = await database.query(`INSERT INTO webauthn_challenges
    (purpose,challenge,rp_id,key_thumbprint,user_id,session_id,auth_version,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,CURRENT_TIMESTAMP+($8*interval '1 second')) RETURNING id`,
  [purpose, challenge, rpID, key, auth?.userId ?? null, auth?.sessionId ?? null, auth?.authVersion ?? null, PASSKEY_CHALLENGE_TTL_SECONDS]);
  return result.rows[0]!.id as string;
}

async function consumeChallenge(id: string, purpose: string, key: string, auth?: SessionUser): Promise<Challenge> {
  // Consume before crypto verification, independently of its transaction: even a failed attempt is single-use.
  const result = await repository.query(`UPDATE webauthn_challenges SET consumed_at=CURRENT_TIMESTAMP
    WHERE id=$1 AND purpose=$2 AND key_thumbprint=$3 AND rp_id=$4 AND consumed_at IS NULL
    AND expires_at>CURRENT_TIMESTAMP AND ($5::uuid IS NULL OR (user_id=$5 AND session_id=$6 AND auth_version=$7))
    RETURNING *`, [id, purpose, key, webauthnConfiguration().rpID, auth?.userId ?? null, auth?.sessionId ?? null, auth?.authVersion ?? null]);
  if (!result.rowCount) throw invalidPasskey();
  return result.rows[0] as Challenge;
}

export async function listPasskeys(auth: SessionUser) {
  const result = await repository.query(`SELECT id,name,created_at AS "createdAt",last_used_at AS "lastUsedAt",
    backup_eligible AS "backupEligible",backup_state AS "backupState" FROM user_passkeys
    WHERE user_id=$1 AND revoked_at IS NULL ORDER BY created_at,id`, [auth.userId]);
  return { maximum: PASSKEY_MAXIMUM, passkeys: result.rows };
}

export async function registrationOptions(auth: SessionUser) {
  return repository.withTenant(auth.tenantId, async (client) => {
    await lockUser(client, auth.userId, auth.authVersion);
    const credentials = await client.query('SELECT credential_id,transports FROM user_passkeys WHERE user_id=$1 AND revoked_at IS NULL', [auth.userId]);
    await assertRecent(client, auth, credentials.rowCount === 0);
    if (credentials.rowCount! >= PASSKEY_MAXIMUM) throw new PasskeyError(409, 'PASSKEY_LIMIT_REACHED', 'Puedes registrar hasta cuatro passkeys.');
    const { rpID, rpName } = webauthnConfiguration();
    const options = await generateRegistrationOptions({
      rpID, rpName, userName: auth.username, userID: new Uint8Array(Buffer.from(passkeyUserHandle(auth.userId), 'base64url')),
      attestationType: 'none', supportedAlgorithmIDs: PASSKEY_ALGORITHM_IDS, timeout: 60000,
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      excludeCredentials: credentials.rows.map((row) => ({ id: row.credential_id, transports: row.transports }))
    });
    const challengeId = await saveChallenge('REGISTER', options.challenge, auth.cnf.jkt, auth, client);
    return { challengeId, options };
  });
}

export async function registerPasskey(auth: SessionUser, challengeId: string, response: RegistrationResponseJSON, name: string) {
  const challenge = await consumeChallenge(challengeId, 'REGISTER', auth.cnf.jkt, auth);
  let verified;
  try {
    if (decodeClientDataJSON(response.response.clientDataJSON).crossOrigin) throw invalidPasskey();
    verified = await verifyRegistrationResponse({ response, expectedChallenge: challenge.challenge,
      expectedOrigin: webauthnConfiguration().origins, expectedRPID: challenge.rp_id, requireUserVerification: true,
      supportedAlgorithmIDs: PASSKEY_ALGORITHM_IDS });
  } catch { throw invalidPasskey(); }
  if (!verified.verified || !verified.registrationInfo?.userVerified) throw invalidPasskey();
  const info = verified.registrationInfo;
  return repository.withTenant(auth.tenantId, async (client) => {
    await lockUser(client, auth.userId, auth.authVersion);
    const count = await client.query('SELECT count(*)::int AS total FROM user_passkeys WHERE user_id=$1 AND revoked_at IS NULL', [auth.userId]);
    await assertRecent(client, auth, count.rows[0].total === 0);
    if (count.rows[0].total >= PASSKEY_MAXIMUM) throw new PasskeyError(409, 'PASSKEY_LIMIT_REACHED', 'Puedes registrar hasta cuatro passkeys.');
    const duplicate = await client.query('SELECT 1 FROM user_passkeys WHERE credential_id=$1', [info.credential.id]);
    if (duplicate.rowCount) throw new PasskeyError(409, 'PASSKEY_ALREADY_REGISTERED', 'Esta passkey ya está registrada.');
    const result = await client.query(`INSERT INTO user_passkeys
      (user_id,rp_id,credential_id,public_key,sign_count,transports,backup_eligible,backup_state,aaguid,name)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [auth.userId, challenge.rp_id, info.credential.id,
      Buffer.from(info.credential.publicKey), info.credential.counter, info.credential.transports ?? [],
      info.credentialDeviceType === 'multiDevice', info.credentialBackedUp, info.aaguid, name]);
    await audit(client, auth.tenantId, auth.userId, 'PASSKEY_REGISTERED', 'user', auth.userId, { passkeyId: result.rows[0].id });
    return { id: result.rows[0].id as string };
  });
}

export async function authenticationOptions(key: string, auth?: SessionUser) {
  const options = await generateAuthenticationOptions({ rpID: webauthnConfiguration().rpID,
    userVerification: 'required', timeout: 60000 });
  const challengeId = await saveChallenge(auth ? 'STEP_UP' : 'LOGIN', options.challenge, key, auth);
  return { challengeId, options };
}

export async function authenticatePasskey(challengeId: string, response: AuthenticationResponseJSON, key: string, auth?: SessionUser) {
  const challenge = await consumeChallenge(challengeId, auth ? 'STEP_UP' : 'LOGIN', key, auth);
  return transaction(async (client) => {
    const candidate = await client.query(`SELECT p.*,u.auth_version,u.is_active FROM user_passkeys p
      JOIN users u ON u.id=p.user_id WHERE p.credential_id=$1 AND p.revoked_at IS NULL AND p.rp_id=$2`, [response.id, challenge.rp_id]);
    if (!candidate.rowCount) throw invalidPasskey();
    const credential = candidate.rows[0] as Credential;
    await lockUser(client, credential.user_id, auth?.authVersion ?? credential.auth_version);
    // Lock order shared with revoke/registration: user, then credential.
    const locked = await client.query('SELECT sign_count,revoked_at FROM user_passkeys WHERE id=$1 FOR UPDATE', [credential.id]);
    if (locked.rows[0]?.revoked_at || (auth && auth.userId !== credential.user_id)
      || response.response.userHandle !== passkeyUserHandle(credential.user_id)) throw invalidPasskey();
    const priorCounter = Number(locked.rows[0].sign_count);
    let result;
    try {
      if (decodeClientDataJSON(response.response.clientDataJSON).crossOrigin) throw invalidPasskey();
      result = await verifyAuthenticationResponse({ response, expectedChallenge: challenge.challenge,
        expectedOrigin: webauthnConfiguration().origins, expectedRPID: challenge.rp_id, requireUserVerification: true,
        credential: { id: credential.credential_id, publicKey: new Uint8Array(credential.public_key),
          // Synced credentials do not provide a reliable monotonic counter; signatures/challenges/UV stay mandatory.
          counter: credential.backup_eligible ? 0 : priorCounter, transports: credential.transports } });
    } catch { throw invalidPasskey(); }
    const info = result.authenticationInfo;
    if (!result.verified || !info.userVerified || (info.credentialDeviceType === 'multiDevice') !== credential.backup_eligible) throw invalidPasskey();
    await client.query(`UPDATE user_passkeys SET sign_count=$2,backup_state=$3,last_used_at=CURRENT_TIMESTAMP,
      updated_at=CURRENT_TIMESTAMP WHERE id=$1`, [credential.id, Math.max(priorCounter, info.newCounter), info.credentialBackedUp]);
    const proof = await client.query(`INSERT INTO webauthn_challenges
      (purpose,challenge,rp_id,key_thumbprint,user_id,auth_version,passkey_id,verified_at,expires_at)
      VALUES('SELECT',$1,$2,$3,$4,$5,$6,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP+($7*interval '1 second')) RETURNING id,verified_at`,
    [randomBytes(32).toString('base64url'), challenge.rp_id, key, credential.user_id, credential.auth_version, credential.id, PASSKEY_CHALLENGE_TTL_SECONDS]);
    return { ticketId: proof.rows[0].id as string, verifiedAt: proof.rows[0].verified_at as Date,
      userId: credential.user_id, authVersion: credential.auth_version, passkeyId: credential.id,
      counterAnomaly: credential.backup_eligible && priorCounter > 0 && info.newCounter <= priorCounter };
  });
}

// Called inside the EXISTING session transaction, before it writes sessions/refresh records.
export async function consumeLoginProof(client: PoolClient, ticketId: string, userId: string, key: string) {
  await lockUser(client, userId);
  const result = await client.query(`UPDATE webauthn_challenges c SET consumed_at=CURRENT_TIMESTAMP
    FROM user_passkeys p,users u WHERE c.id=$1 AND c.purpose='SELECT' AND c.user_id=$2
    AND c.key_thumbprint=$3 AND c.consumed_at IS NULL AND c.expires_at>CURRENT_TIMESTAMP
    AND p.id=c.passkey_id AND p.revoked_at IS NULL AND u.id=c.user_id AND u.is_active
    AND u.auth_version=c.auth_version RETURNING c.passkey_id,c.verified_at`, [ticketId, userId, key]);
  if (!result.rowCount) throw invalidPasskey();
  return result.rows[0] as { passkey_id: string; verified_at: Date };
}

export async function finishPasskeyStepUp(auth: SessionUser, ticketId: string, counterAnomaly = false) {
  await repository.withTenant(auth.tenantId, async (client) => {
    const proof = await consumeLoginProof(client, ticketId, auth.userId, auth.cnf.jkt);
    const verifiedSession = await client.query(`UPDATE auth_sessions SET strong_authenticated_at=$4,strong_auth_method='PASSKEY'
      WHERE tenant_id=$1 AND id=$2 AND user_id=$3 AND revoked_at IS NULL AND expires_at>CURRENT_TIMESTAMP RETURNING id`,
    [auth.tenantId, auth.sessionId, auth.userId, proof.verified_at]);
    if (!verifiedSession.rowCount) throw invalidPasskey();
    if (counterAnomaly) await audit(client, auth.tenantId, auth.userId, 'PASSKEY_COUNTER_ANOMALY', 'user', auth.userId, { syncedCredential: true });
    await audit(client, auth.tenantId, auth.userId, 'PASSKEY_REAUTHENTICATED', 'user', auth.userId, { method: 'PASSKEY' });
  });
}

export async function renamePasskey(auth: SessionUser, id: string, name: string) {
  await repository.withTenant(auth.tenantId, async (client) => {
    await lockUser(client, auth.userId, auth.authVersion);
    await assertRecent(client, auth);
    const result = await client.query(`UPDATE user_passkeys SET name=$3,updated_at=CURRENT_TIMESTAMP
      WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL`, [id, auth.userId, name]);
    if (!result.rowCount) throw new PasskeyError(404, 'PASSKEY_NOT_FOUND', 'No encontramos esa passkey.');
    await audit(client, auth.tenantId, auth.userId, 'PASSKEY_RENAMED', 'user', auth.userId, { passkeyId: id });
  });
}

export async function revokePasskey(auth: SessionUser, id: string) {
  await repository.withTenant(auth.tenantId, async (client) => {
    await lockUser(client, auth.userId, auth.authVersion);
    await assertRecent(client, auth);
    const remaining = await client.query('SELECT count(*)::int AS total FROM user_passkeys WHERE user_id=$1 AND id<>$2 AND revoked_at IS NULL', [auth.userId, id]);
    const fallback = await client.query(`SELECT 1 FROM users u JOIN memberships m ON m.user_id=u.id
      WHERE u.id=$1 AND m.tenant_id=$2 AND m.is_active AND m.mfa_enabled AND length(u.password_hash)>0 AND NOT u.must_change_password`, [auth.userId, auth.tenantId]);
    if (!remaining.rows[0].total && !fallback.rowCount) throw new PasskeyError(409, 'PASSKEY_LAST_METHOD', 'Conserva una passkey o activa contraseña y TOTP antes de eliminar el último método.');
    const result = await client.query('UPDATE user_passkeys SET revoked_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL', [id, auth.userId]);
    if (!result.rowCount) throw new PasskeyError(404, 'PASSKEY_NOT_FOUND', 'No encontramos esa passkey.');
    // Global auth_version invalidates all existing sessions/tickets across tenants; no RLS bypass.
    // Caller must sign in again after removing a passkey. Credentials and history remain stored.
    await client.query('UPDATE users SET auth_version=auth_version+1 WHERE id=$1', [auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'PASSKEY_REVOKED', 'user', auth.userId, { passkeyId: id, sessionsInvalidated: true });
  });
}

export async function loginIdentity(userId: string) {
  const result = await repository.query('SELECT id,name,username,email FROM users WHERE id=$1 AND is_active',[userId]);
  return result.rows[0] ?? null;
}
