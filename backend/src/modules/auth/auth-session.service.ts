import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { config } from '../../core/config/environment.js';
import { withTenant } from '../../core/database/database.js';
import { currentRequestContext } from '../../core/http/request-context.js';
import {
  jwkThumbprint,
  newDpopNonce,
  validateDpopPublicJwk,
  type DpopPublicJwk
} from './dpop.service.js';

export const AUTH_SESSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REFRESH_TOKEN_PATTERN =
  /^rt1\.([0-9a-f-]{36})\.([0-9a-f-]{36})\.([A-Za-z0-9_-]{43})$/i;

function requestMetadata() {
  const context = currentRequestContext();
  return {
    ipAddress: context?.ipAddress?.replace(/^::ffff:/, '') ?? null,
    userAgent: context?.userAgent?.slice(0, 500) ?? null
  };
}

export interface CreatedAuthSessionRecord {
  id: string;
  refreshToken: string;
  refreshFamilyId: string;
  dpopNonce: string;
  keyThumbprint: string;
}

export function refreshTokenHash(token: string): string {
  return createHmac('sha256', config.REFRESH_TOKEN_PEPPER)
    .update(token)
    .digest('hex');
}

export function refreshTokenHashCandidates(token: string): string[] {
  return [...new Set([
    refreshTokenHash(token),
    ...(config.REFRESH_TOKEN_PEPPER_PREVIOUS
      ? [
        createHmac('sha256', config.REFRESH_TOKEN_PEPPER_PREVIOUS)
          .update(token)
          .digest('hex')
      ]
      : [])
  ])];
}

export function classifyRefreshToken(
  storedToken: {
    tokenHash: string;
    usedAt?: Date | string | null;
    revokedAt?: Date | string | null;
    expiresAt?: Date | string | null;
  } | null | undefined,
  currentRefreshTokenHash: string,
  now = new Date()
): 'VALID' | 'MISSING' | 'REUSED' | 'EXPIRED' {
  if (!storedToken) return 'MISSING';
  if (
    storedToken.usedAt
    || storedToken.revokedAt
    || storedToken.tokenHash !== currentRefreshTokenHash
  ) return 'REUSED';
  const expiresAt = new Date(storedToken.expiresAt ?? '').getTime();
  if (!Number.isFinite(expiresAt) || expiresAt <= now.getTime()) return 'EXPIRED';
  return 'VALID';
}

export function createRefreshToken(tenantId: string, sessionId: string): string {
  return `rt1.${tenantId}.${sessionId}.${randomBytes(32).toString('base64url')}`;
}

export function parseRefreshToken(token: unknown): {
  tenantId: string;
  sessionId: string;
} | null {
  if (typeof token !== 'string' || token.length > 256) return null;
  const match = REFRESH_TOKEN_PATTERN.exec(token);
  if (
    !match
    || !AUTH_SESSION_ID_PATTERN.test(match[1]!)
    || !AUTH_SESSION_ID_PATTERN.test(match[2]!)
  ) return null;
  return { tenantId: match[1]!, sessionId: match[2]! };
}

export async function createAuthSessionRecord(
  client: PoolClient,
  data: {
    tenantId: string;
    membershipId: string;
    userId: string;
    authVersion: number;
    expiresAt: Date;
    publicJwk: DpopPublicJwk;
    deviceName?: string | null;
    mfaVerifiedAt?: Date | null;
    clientType?: 'web' | 'mobile';
    authMethod?: 'PASSWORD' | 'PASSWORD_TOTP' | 'PASSWORD_RECOVERY_CODE' | 'PASSKEY';
    passkeyId?: string;
    strongAuthenticatedAt?: Date;
  }
): Promise<CreatedAuthSessionRecord> {
  const id = randomUUID();
  const refreshFamilyId = randomUUID();
  const dpopNonce = newDpopNonce();
  const publicJwk = validateDpopPublicJwk(data.publicJwk);
  const keyThumbprint = jwkThumbprint(publicJwk);
  const refreshToken = createRefreshToken(data.tenantId, id);
  const tokenHash = refreshTokenHash(refreshToken);
  const metadata = requestMetadata();
  await client.query(
    `INSERT INTO auth_sessions (
       id, tenant_id, membership_id, user_id, auth_version,
       expires_at, ip_address, user_agent, key_thumbprint, public_jwk,
       refresh_family_id, current_refresh_token_hash, refresh_expires_at,
       dpop_nonce, device_name, last_ip_address, mfa_verified_at, client_type, auth_method, phishing_resistant,
       strong_authenticated_at, strong_auth_method, passkey_id
     )
     VALUES (
       $1, $2, $3, $4, $5, $6, NULLIF($7, '')::inet, $8, $9, $10::jsonb,
       $11, $12, $6, $13, $14, NULLIF($7, '')::inet, $15, $16, $17, $18, $19, $20, $21
     )`,
    [
      id,
      data.tenantId,
      data.membershipId,
      data.userId,
      data.authVersion,
      data.expiresAt,
      metadata.ipAddress,
      metadata.userAgent,
      keyThumbprint,
      JSON.stringify(publicJwk),
      refreshFamilyId,
      tokenHash,
      dpopNonce,
      data.deviceName?.trim().slice(0, 160) || null,
      data.mfaVerifiedAt ?? null,
      data.clientType === 'mobile' ? 'mobile' : 'web',
      data.authMethod ?? 'LEGACY',
      data.authMethod === 'PASSKEY',
      data.strongAuthenticatedAt ?? null,
      data.strongAuthenticatedAt ? 'PASSKEY' : null,
      data.passkeyId ?? null
    ]
  );
  await client.query(
    `INSERT INTO auth_refresh_tokens (
       tenant_id, session_id, family_id, token_hash, expires_at,
       created_ip_address
     )
     VALUES ($1, $2, $3, $4, $5, NULLIF($6, '')::inet)`,
    [
      data.tenantId,
      id,
      refreshFamilyId,
      tokenHash,
      data.expiresAt,
      metadata.ipAddress
    ]
  );
  return { id, refreshToken, refreshFamilyId, dpopNonce, keyThumbprint };
}

export async function revokeAuthSessionRecord(
  client: PoolClient,
  sessionId: string,
  reason: string,
  userId?: string
): Promise<boolean> {
  const result = await client.query(
    `UPDATE auth_sessions
     SET revoked_at = COALESCE(revoked_at, CURRENT_TIMESTAMP),
         revoked_reason = COALESCE(revoked_reason, $2)
     WHERE id = $1
       AND ($3::uuid IS NULL OR user_id = $3)
       AND revoked_at IS NULL`,
    [sessionId, reason.slice(0, 80), userId ?? null]
  );
  return Boolean(result.rowCount);
}

export async function revokeAuthSession(
  tenantId: string,
  sessionId: string,
  reason: string,
  userId?: string
): Promise<boolean> {
  if (!AUTH_SESSION_ID_PATTERN.test(sessionId)) return false;
  return withTenant(tenantId, (client) =>
    revokeAuthSessionRecord(client, sessionId, reason, userId)
  );
}

export async function revokeOtherAuthSessions(
  tenantId: string,
  userId: string,
  currentSessionId: string,
  reason: string
): Promise<number> {
  return withTenant(tenantId, async (client) => {
    const result = await client.query(
      `UPDATE auth_sessions
       SET revoked_at = CURRENT_TIMESTAMP,
           revoked_reason = $4
       WHERE tenant_id = $1
         AND user_id = $2
         AND id <> $3
         AND revoked_at IS NULL
         AND expires_at > CURRENT_TIMESTAMP`,
      [tenantId, userId, currentSessionId, reason.slice(0, 80)]
    );
    return result.rowCount ?? 0;
  });
}

export async function revokeUserTenantSessions(
  tenantId: string,
  userId: string,
  reason: string
): Promise<number> {
  return withTenant(tenantId, async (client) => {
    const result = await client.query(
      `UPDATE auth_sessions
       SET revoked_at = CURRENT_TIMESTAMP,
           revoked_reason = $3
       WHERE tenant_id = $1
         AND user_id = $2
         AND revoked_at IS NULL`,
      [tenantId, userId, reason.slice(0, 80)]
    );
    return result.rowCount ?? 0;
  });
}
