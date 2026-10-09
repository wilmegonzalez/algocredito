import { randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { Request } from 'express';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import type { PoolClient } from 'pg';
import { config } from '../../core/config/environment.js';
import { currentRequestContext } from '../../core/http/request-context.js';
import {
  recordTenantPolicyVersion
} from '../../core/policies/tenant-policy.service.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import {
  createLoginSession,
  recordAuthEvent,
  requireInitialDpop
} from '../auth/auth-flow.service.js';
import {
  jwkThumbprint,
  type DpopPublicJwk
} from '../auth/dpop.service.js';
import { audit } from '../../shared/utils.js';
import type { AuthenticatedRequest } from '../../shared/types.js';
import {
  decryptMfaSecret,
  encryptMfaSecret
} from './mfa-crypto.service.js';
import { mfaRepository as repository } from './mfa.repository.js';
import { effectivePermissions } from '../users/users.repository.js';
import {
  generateTotpSecret,
  totpUri,
  validateTotp
} from './mfa-totp.service.js';

const RECOVERY_CODE_COUNT = 10;

export function requiresMfa(
  individualEnabled: boolean,
  tenantPolicyEnabled: boolean
): boolean {
  return individualEnabled || tenantPolicyEnabled;
}

export function mfaLockSeconds(attempts: number): number {
  return attempts >= config.MFA_MAX_ATTEMPTS
    ? Math.min(
      3600,
      config.MFA_LOCK_BASE_SECONDS
        * (2 ** (attempts - config.MFA_MAX_ATTEMPTS))
    )
    : 0;
}

export function isFreshTotpCounter(
  previous: number | null,
  candidate: number
): boolean {
  return previous === null || candidate > previous;
}

export class MfaError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'MfaError';
  }
}

type MfaAccount = {
  membershipId: string;
  userId: string;
  tenantId: string;
  email: string;
  organizationName: string;
  mfaEnabled: boolean;
  mfaEnrollmentPending: boolean;
  requireMfaForAllUsers: boolean;
  mfaSecretCiphertext: Buffer | null;
  mfaSecretIv: Buffer | null;
  mfaSecretAuthTag: Buffer | null;
  mfaKeyVersion: number | null;
  mfaPendingSecretCiphertext: Buffer | null;
  mfaPendingSecretIv: Buffer | null;
  mfaPendingSecretAuthTag: Buffer | null;
  mfaPendingKeyVersion: number | null;
  mfaLastTotpCounter: string | number | null;
  mfaFailedAttempts: number;
  mfaLockedUntil: Date | string | null;
};

type PreauthPayload = JwtPayload & {
  purpose: 'mfa-preauth';
  challengeId: string;
  userId: string;
  tenantId: string;
  membershipId: string;
  flow: 'VERIFY' | 'ENROLLMENT';
  cnf: { jkt: string };
};

function encryptionData(account: MfaAccount) {
  if (
    !account.mfaSecretCiphertext
    || !account.mfaSecretIv
    || !account.mfaSecretAuthTag
    || !account.mfaKeyVersion
  ) {
    throw new MfaError(409, 'MFA_SECRET_MISSING', 'La configuración MFA debe iniciarse nuevamente.');
  }
  return {
    ciphertext: account.mfaSecretCiphertext,
    iv: account.mfaSecretIv,
    authTag: account.mfaSecretAuthTag,
    keyVersion: account.mfaKeyVersion
  };
}

async function loadMfaAccount(
  client: PoolClient,
  tenantId: string,
  userId: string,
  forUpdate = false
): Promise<MfaAccount | null> {
  const result = await client.query(
    `SELECT m.id AS "membershipId", m.user_id AS "userId",
            m.tenant_id AS "tenantId", u.email,
            o.name AS "organizationName",
            m.mfa_enabled AS "mfaEnabled",
            m.mfa_enrollment_pending AS "mfaEnrollmentPending",
            o.require_mfa_for_all_users AS "requireMfaForAllUsers",
            m.mfa_secret_ciphertext AS "mfaSecretCiphertext",
            m.mfa_secret_iv AS "mfaSecretIv",
            m.mfa_secret_auth_tag AS "mfaSecretAuthTag",
            m.mfa_key_version AS "mfaKeyVersion",
            m.mfa_pending_secret_ciphertext AS "mfaPendingSecretCiphertext",
            m.mfa_pending_secret_iv AS "mfaPendingSecretIv",
            m.mfa_pending_secret_auth_tag AS "mfaPendingSecretAuthTag",
            m.mfa_pending_key_version AS "mfaPendingKeyVersion",
            m.mfa_last_totp_counter AS "mfaLastTotpCounter",
            m.mfa_failed_attempts AS "mfaFailedAttempts",
            m.mfa_locked_until AS "mfaLockedUntil"
       FROM memberships m
       JOIN users u ON u.id = m.user_id
       JOIN organizations o ON o.id = m.tenant_id
       WHERE m.tenant_id = $1 AND m.user_id = $2
         AND m.is_active = true AND u.is_active = true AND o.is_active = true
       ${forUpdate ? 'FOR UPDATE OF m' : ''}`,
    [tenantId, userId]
  );
  return result.rows[0] ?? null;
}

function pendingEncryptionData(account: MfaAccount) {
  if (
    !account.mfaPendingSecretCiphertext
    || !account.mfaPendingSecretIv
    || !account.mfaPendingSecretAuthTag
    || !account.mfaPendingKeyVersion
  ) {
    throw new MfaError(409, 'MFA_REPLACEMENT_NOT_STARTED', 'Inicia nuevamente el cambio de autenticador.');
  }
  return {
    ciphertext: account.mfaPendingSecretCiphertext,
    iv: account.mfaPendingSecretIv,
    authTag: account.mfaPendingSecretAuthTag,
    keyVersion: account.mfaPendingKeyVersion
  };
}

async function createPendingSecret(
  client: PoolClient,
  account: MfaAccount
): Promise<MfaAccount> {
  const secret = await generateTotpSecret();
  const encrypted = encryptMfaSecret(secret);
  await client.query(
    `UPDATE memberships
       SET mfa_enrollment_pending = true,
           mfa_secret_ciphertext = $3,
           mfa_secret_iv = $4,
           mfa_secret_auth_tag = $5,
           mfa_key_version = $6,
           mfa_failed_attempts = 0,
           mfa_locked_until = NULL,
           mfa_last_totp_counter = NULL
       WHERE tenant_id = $1 AND id = $2`,
    [
      account.tenantId,
      account.membershipId,
      encrypted.ciphertext,
      encrypted.iv,
      encrypted.authTag,
      encrypted.keyVersion
    ]
  );
  return {
    ...account,
    mfaEnrollmentPending: true,
    mfaSecretCiphertext: encrypted.ciphertext,
    mfaSecretIv: encrypted.iv,
    mfaSecretAuthTag: encrypted.authTag,
    mfaKeyVersion: encrypted.keyVersion,
    mfaPendingSecretCiphertext: account.mfaPendingSecretCiphertext,
    mfaPendingSecretIv: account.mfaPendingSecretIv,
    mfaPendingSecretAuthTag: account.mfaPendingSecretAuthTag,
    mfaPendingKeyVersion: account.mfaPendingKeyVersion,
    mfaLastTotpCounter: null,
    mfaFailedAttempts: 0,
    mfaLockedUntil: null
  };
}

function issuePreauthToken(
  challengeId: string,
  account: MfaAccount,
  flow: 'VERIFY' | 'ENROLLMENT',
  keyThumbprint: string
): string {
  return jwt.sign(
    {
      purpose: 'mfa-preauth',
      challengeId,
      userId: account.userId,
      tenantId: account.tenantId,
      membershipId: account.membershipId,
      flow,
      cnf: { jkt: keyThumbprint }
    },
    config.JWT_SECRET,
    {
      algorithm: 'HS256',
      issuer: config.JWT_ISSUER,
      audience: config.JWT_AUDIENCE,
      expiresIn: config.MFA_PREAUTH_EXPIRES_IN_SECONDS
    }
  );
}

function verifyPreauthToken(
  token: string,
  publicJwk: DpopPublicJwk
): PreauthPayload {
  let payload: JwtPayload;
  try {
    payload = jwt.verify(token, config.JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: config.JWT_ISSUER,
      audience: config.JWT_AUDIENCE
    }) as JwtPayload;
  } catch {
    throw new MfaError(401, 'MFA_CHALLENGE_INVALID', 'El desafío MFA venció. Inicia sesión nuevamente.');
  }
  if (
    payload.purpose !== 'mfa-preauth'
    || typeof payload.challengeId !== 'string'
    || typeof payload.userId !== 'string'
    || typeof payload.tenantId !== 'string'
    || typeof payload.membershipId !== 'string'
    || !['VERIFY', 'ENROLLMENT'].includes(String(payload.flow))
    || typeof payload.cnf !== 'object'
    || payload.cnf === null
    || (payload.cnf as { jkt?: unknown }).jkt !== jwkThumbprint(publicJwk)
  ) {
    throw new MfaError(401, 'MFA_CHALLENGE_INVALID', 'El desafío MFA no es válido para este dispositivo.');
  }
  return payload as PreauthPayload;
}

function requestMetadata() {
  const context = currentRequestContext();
  return {
    ipAddress: context?.ipAddress?.replace(/^::ffff:/, '') ?? null,
    userAgent: context?.userAgent?.slice(0, 500) ?? null
  };
}

async function qrDataUrl(uri: string): Promise<string> {
  const module = await import('qrcode');
  const qrcode = module.default ?? module;
  return qrcode.toDataURL(uri, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 280
  });
}

export async function beginMfaLogin(
  userId: string,
  tenantId: string,
  publicJwk: DpopPublicJwk,
  deviceName?: string | null,
  clientType?: 'web' | 'mobile'
) {
  return repository.withTenant(tenantId, async (client) => {
    let account = await loadMfaAccount(client, tenantId, userId, true);
    if (!account) return null;
    if (!requiresMfa(account.mfaEnabled, account.requireMfaForAllUsers)) return null;

    const flow = account.mfaEnabled ? 'VERIFY' : 'ENROLLMENT';
    if (
      flow === 'ENROLLMENT'
      && (
        !account.mfaEnrollmentPending
        || !account.mfaSecretCiphertext
        || !account.mfaSecretIv
        || !account.mfaSecretAuthTag
      )
    ) {
      account = await createPendingSecret(client, account);
    }
    const metadata = requestMetadata();
    const keyThumbprint = jwkThumbprint(publicJwk);
    const challenge = await client.query(
      `INSERT INTO mfa_preauth_challenges (
         tenant_id, membership_id, user_id, purpose, key_thumbprint,
         public_jwk, device_name, expires_at, ip_address, user_agent,
         client_type
       )
       VALUES (
         $1, $2, $3, $4, $5, $6::jsonb, $7,
         CURRENT_TIMESTAMP + ($8::text || ' seconds')::interval,
         NULLIF($9, '')::inet, $10, $11
       )
       RETURNING id, expires_at AS "expiresAt"`,
      [
        tenantId,
        account.membershipId,
        userId,
        flow,
        keyThumbprint,
        JSON.stringify(publicJwk),
        deviceName?.trim().slice(0, 160) || null,
        config.MFA_PREAUTH_EXPIRES_IN_SECONDS,
        metadata.ipAddress,
        metadata.userAgent,
        clientType === 'mobile' ? 'mobile' : 'web'
      ]
    );
    await audit(
      client,
      tenantId,
      userId,
      flow === 'VERIFY' ? 'MFA_CHALLENGE_CREATED' : 'MFA_ENROLLMENT_REQUIRED',
      'membership',
      account.membershipId,
      { reason: account.requireMfaForAllUsers ? 'TENANT_POLICY' : 'INDIVIDUAL_MFA' }
    );
    return {
      requiresMfa: true as const,
      requiresMfaEnrollment: flow === 'ENROLLMENT',
      preAuthToken: issuePreauthToken(
        challenge.rows[0].id,
        account,
        flow,
        keyThumbprint
      ),
      expiresAt: new Date(challenge.rows[0].expiresAt).toISOString(),
      organization: {
        id: tenantId,
        name: account.organizationName
      }
    };
  });
}

async function lockedAccount(account: MfaAccount): Promise<void> {
  const lockedUntil = account.mfaLockedUntil
    ? new Date(account.mfaLockedUntil).getTime()
    : 0;
  if (Number.isFinite(lockedUntil) && lockedUntil > Date.now()) {
    throw new MfaError(
      429,
      'MFA_TEMPORARILY_LOCKED',
      'No pudimos validar el acceso. Espera unos minutos e intenta nuevamente.',
      { retryAfterSeconds: Math.ceil((lockedUntil - Date.now()) / 1000) }
    );
  }
}

async function registerFailure(
  client: PoolClient,
  account: MfaAccount,
  challengeId?: string
): Promise<void> {
  const attempts = Number(account.mfaFailedAttempts ?? 0) + 1;
  const lockSeconds = mfaLockSeconds(attempts);
  await client.query(
    `UPDATE memberships
       SET mfa_failed_attempts = $3,
           mfa_locked_until = CASE
             WHEN $4 > 0
               THEN CURRENT_TIMESTAMP + ($4::text || ' seconds')::interval
             ELSE mfa_locked_until
           END
       WHERE tenant_id = $1 AND id = $2`,
    [account.tenantId, account.membershipId, attempts, lockSeconds]
  );
  if (challengeId) {
    await client.query(
      `UPDATE mfa_preauth_challenges
       SET attempts = attempts + 1
       WHERE tenant_id = $1 AND id = $2`,
      [account.tenantId, challengeId]
    );
  }
  await audit(
    client,
    account.tenantId,
    account.userId,
    lockSeconds ? 'MFA_ATTEMPT_BLOCKED' : 'MFA_VALIDATION_FAILED',
    'membership',
    account.membershipId,
    { attempts, lockSeconds }
  );
}

async function acceptTotp(
  client: PoolClient,
  account: MfaAccount,
  code: string
): Promise<boolean> {
  const secret = decryptMfaSecret(encryptionData(account));
  const result = await validateTotp(secret, code);
  if (!result.valid || result.counter === null) return false;
  const previousCounter = account.mfaLastTotpCounter === null
    ? null
    : Number(account.mfaLastTotpCounter);
  if (!isFreshTotpCounter(previousCounter, result.counter)) {
    return false;
  }
  await client.query(
    `UPDATE memberships
       SET mfa_last_totp_counter = $3,
           mfa_last_used_at = CURRENT_TIMESTAMP,
           mfa_failed_attempts = 0,
           mfa_locked_until = NULL
       WHERE tenant_id = $1 AND id = $2`,
    [account.tenantId, account.membershipId, result.counter]
  );
  return true;
}

function recoveryCodeValue(): string {
  const raw = randomBytes(9).toString('base64url').toUpperCase().replace(/[^A-Z0-9]/g, 'A');
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

async function replaceRecoveryCodes(
  client: PoolClient,
  account: Pick<MfaAccount, 'tenantId' | 'membershipId'>
): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, recoveryCodeValue);
  const hashes: string[] = [];
  for (const code of codes) hashes.push(await bcrypt.hash(code, 12));
  await client.query(
    `DELETE FROM mfa_recovery_codes
     WHERE tenant_id = $1 AND membership_id = $2`,
    [account.tenantId, account.membershipId]
  );
  for (const hash of hashes) {
    await client.query(
      `INSERT INTO mfa_recovery_codes
        (tenant_id, membership_id, code_hash)
       VALUES ($1, $2, $3)`,
      [account.tenantId, account.membershipId, hash]
    );
  }
  return codes;
}

async function acceptRecoveryCode(
  client: PoolClient,
  account: MfaAccount,
  value: string
): Promise<boolean> {
  const normalized = value.trim().toUpperCase();
  const codes = await client.query(
    `SELECT id, code_hash AS "codeHash"
       FROM mfa_recovery_codes
       WHERE tenant_id = $1 AND membership_id = $2 AND used_at IS NULL
       FOR UPDATE`,
    [account.tenantId, account.membershipId]
  );
  for (const row of codes.rows) {
    if (await bcrypt.compare(normalized, row.codeHash)) {
      const used = await client.query(
        `UPDATE mfa_recovery_codes
         SET used_at = CURRENT_TIMESTAMP
         WHERE tenant_id = $1 AND id = $2 AND used_at IS NULL
         RETURNING id`,
        [account.tenantId, row.id]
      );
      if (!used.rowCount) return false;
      await client.query(
        `UPDATE memberships
         SET mfa_last_used_at = CURRENT_TIMESTAMP,
             mfa_failed_attempts = 0,
             mfa_locked_until = NULL
         WHERE tenant_id = $1 AND id = $2`,
        [account.tenantId, account.membershipId]
      );
      await client.query(
        `INSERT INTO security_notifications (tenant_id, user_id, type, message)
         VALUES ($1, $2, 'MFA_RECOVERY_CODE_USED',
                 'Se utilizó un código de recuperación para acceder a tu cuenta.')`,
        [account.tenantId, account.userId]
      );
      return true;
    }
  }
  return false;
}

async function challengeAndAccount(
  client: PoolClient,
  payload: PreauthPayload
) {
  const challenge = await client.query(
    `SELECT id, purpose, key_thumbprint AS "keyThumbprint",
            public_jwk AS "publicJwk", device_name AS "deviceName",
            client_type AS "clientType"
       FROM mfa_preauth_challenges
       WHERE tenant_id = $1 AND id = $2
         AND membership_id = $3 AND user_id = $4
         AND consumed_at IS NULL AND expires_at > CURRENT_TIMESTAMP
       FOR UPDATE`,
    [
      payload.tenantId,
      payload.challengeId,
      payload.membershipId,
      payload.userId
    ]
  );
  if (!challenge.rowCount || challenge.rows[0].purpose !== payload.flow) {
    throw new MfaError(401, 'MFA_CHALLENGE_INVALID', 'El desafío MFA venció. Inicia sesión nuevamente.');
  }
  const account = await loadMfaAccount(client, payload.tenantId, payload.userId, true);
  if (!account || account.membershipId !== payload.membershipId) {
    throw new MfaError(401, 'MFA_CHALLENGE_INVALID', 'El acceso ya no está disponible.');
  }
  await lockedAccount(account);
  return { challenge: challenge.rows[0], account };
}

export async function preauthEnrollmentView(
  req: Request,
  token: string,
  publicJwk: DpopPublicJwk
) {
  requireInitialDpop(req, publicJwk);
  const payload = verifyPreauthToken(token, publicJwk);
  if (payload.flow !== 'ENROLLMENT') {
    throw new MfaError(409, 'MFA_ENROLLMENT_NOT_REQUIRED', 'Este desafío solo requiere validar MFA.');
  }
  return repository.withTenant(payload.tenantId, async (client) => {
    const { account } = await challengeAndAccount(client, payload);
    const secret = decryptMfaSecret(encryptionData(account));
    const uri = await totpUri(
      secret,
      `${account.email} · ${account.organizationName}`
    );
    return {
      manualKey: secret,
      qrCodeDataUrl: await qrDataUrl(uri),
      issuer: config.APP_DISPLAY_NAME,
      account: account.email
    };
  });
}

export async function completePreauth(
  req: Request,
  data: {
    preAuthToken: string;
    code: string;
    recoveryCode: boolean;
    dpopPublicJwk: DpopPublicJwk;
  }
) {
  requireInitialDpop(req, data.dpopPublicJwk);
  const payload = verifyPreauthToken(data.preAuthToken, data.dpopPublicJwk);
  const verified = await repository.withTenant(payload.tenantId, async (client) => {
    const { challenge, account } = await challengeAndAccount(client, payload);
    let recoveryCodes: string[] | undefined;
    let accepted = false;
    if (payload.flow === 'ENROLLMENT') {
      if (data.recoveryCode) {
        throw new MfaError(400, 'MFA_ENROLLMENT_CODE_REQUIRED', 'Confirma el enrolamiento con el código de tu autenticador.');
      }
      accepted = await acceptTotp(client, account, data.code);
      if (accepted) {
        recoveryCodes = await replaceRecoveryCodes(client, account);
        await client.query(
          `UPDATE memberships
           SET mfa_enabled = true,
               mfa_enrollment_pending = false,
               mfa_enabled_at = CURRENT_TIMESTAMP
           WHERE tenant_id = $1 AND id = $2`,
          [account.tenantId, account.membershipId]
        );
      }
    } else if (data.recoveryCode) {
      accepted = await acceptRecoveryCode(client, account, data.code);
    } else {
      accepted = await acceptTotp(client, account, data.code);
    }
    if (!accepted) {
      await registerFailure(client, account, payload.challengeId);
      return { error: 'MFA_VALIDATION_FAILED' as const };
    }
    const consumed = await client.query(
      `UPDATE mfa_preauth_challenges
       SET consumed_at = CURRENT_TIMESTAMP
       WHERE tenant_id = $1 AND id = $2 AND consumed_at IS NULL
       RETURNING id`,
      [payload.tenantId, payload.challengeId]
    );
    if (!consumed.rowCount) {
      throw new MfaError(401, 'MFA_CHALLENGE_USED', 'Este desafío ya fue utilizado.');
    }
    await audit(
      client,
      payload.tenantId,
      payload.userId,
      data.recoveryCode ? 'MFA_RECOVERY_CODE_USED' : 'MFA_VALIDATION_SUCCESS',
      'membership',
      payload.membershipId,
      { flow: payload.flow }
    );
    return {
      recoveryCodes,
      deviceName: challenge.deviceName as string | null,
      clientType: (challenge.clientType as string | null) === 'mobile' ? 'mobile' as const : 'web' as const
    };
  });
  if ('error' in verified) {
    throw new MfaError(401, 'MFA_VALIDATION_FAILED', 'No pudimos validar el acceso.');
  }

  const session = await createLoginSession(
    payload.userId,
    payload.tenantId,
    payload.flow === 'ENROLLMENT' ? 'PASSWORD_MFA_ENROLLMENT' : 'PASSWORD_MFA',
    data.dpopPublicJwk,
    verified.deviceName,
    new Date(),
    verified.clientType,
    data.recoveryCode ? 'PASSWORD_RECOVERY_CODE' : 'PASSWORD_TOTP'
  );
  if (!session) {
    throw new MfaError(403, 'MEMBERSHIP_INACTIVE', 'Tu acceso a esa empresa ya no está activo.');
  }
  await recordAuthEvent(payload.tenantId, payload.userId, 'LOGIN_SUCCESS', {
    method: data.recoveryCode ? 'PASSWORD_RECOVERY_CODE' : 'PASSWORD_TOTP',
    deviceName: verified.deviceName
  });
  return { session, recoveryCodes: verified.recoveryCodes };
}

export async function mfaStatus(auth: AuthenticatedRequest['auth']) {
  return repository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(
      `SELECT m.mfa_enabled AS "enabled",
              m.mfa_enrollment_pending AS "enrollmentPending",
              m.mfa_enabled_at AS "enabledAt",
              m.mfa_last_used_at AS "lastUsedAt",
              o.require_mfa_for_all_users AS "requiredByOrganization",
              COUNT(rc.id)::int AS "remainingRecoveryCodes"
       FROM memberships m
       JOIN organizations o ON o.id = m.tenant_id
       LEFT JOIN mfa_recovery_codes rc
         ON rc.tenant_id = m.tenant_id
        AND rc.membership_id = m.id
        AND rc.used_at IS NULL
       WHERE m.tenant_id = $1 AND m.id = $2 AND m.user_id = $3
       GROUP BY m.id, o.id`,
      [auth.tenantId, auth.membershipId, auth.userId]
    );
    return result.rows[0] ?? null;
  });
}

async function validateCurrentPassword(
  client: PoolClient,
  userId: string,
  password: string
): Promise<void> {
  const result = await client.query(
    'SELECT password_hash AS "passwordHash" FROM users WHERE id = $1 AND is_active = true',
    [userId]
  );
  if (!result.rowCount || !await bcrypt.compare(password, result.rows[0].passwordHash)) {
    throw new MfaError(401, 'REAUTHENTICATION_FAILED', 'No pudimos confirmar tu identidad.');
  }
}

export async function startEnrollment(
  auth: AuthenticatedRequest['auth'],
  currentPassword: string
) {
  return repository.withTenant(auth.tenantId, async (client) => {
    await validateCurrentPassword(client, auth.userId, currentPassword);
    let account = await loadMfaAccount(client, auth.tenantId, auth.userId, true);
    if (!account) throw new MfaError(404, 'MEMBERSHIP_NOT_FOUND', 'No se encontró tu acceso.');
    if (account.mfaEnabled) {
      throw new MfaError(409, 'MFA_ALREADY_ENABLED', 'MFA ya está activo.');
    }
    account = await createPendingSecret(client, account);
    const secret = decryptMfaSecret(encryptionData(account));
    const uri = await totpUri(secret, `${account.email} · ${account.organizationName}`);
    await audit(client, auth.tenantId, auth.userId, 'MFA_ENROLLMENT_STARTED', 'membership', auth.membershipId);
    return {
      manualKey: secret,
      qrCodeDataUrl: await qrDataUrl(uri)
    };
  });
}

export async function confirmEnrollment(
  auth: AuthenticatedRequest['auth'],
  code: string
) {
  const result = await repository.withTenant(auth.tenantId, async (client) => {
    const account = await loadMfaAccount(client, auth.tenantId, auth.userId, true);
    if (!account || !account.mfaEnrollmentPending || account.mfaEnabled) {
      throw new MfaError(409, 'MFA_ENROLLMENT_NOT_STARTED', 'Inicia nuevamente la configuración MFA.');
    }
    await lockedAccount(account);
    if (!await acceptTotp(client, account, code)) {
      await registerFailure(client, account);
      return { error: 'MFA_VALIDATION_FAILED' as const };
    }
    const recoveryCodes = await replaceRecoveryCodes(client, account);
    await client.query(
      `UPDATE memberships
       SET mfa_enabled = true,
           mfa_enrollment_pending = false,
           mfa_enabled_at = CURRENT_TIMESTAMP
       WHERE tenant_id = $1 AND id = $2`,
      [auth.tenantId, auth.membershipId]
    );
    await client.query(
      `UPDATE auth_sessions
       SET mfa_verified_at = CURRENT_TIMESTAMP
       WHERE tenant_id = $1 AND id = $2 AND user_id = $3`,
      [auth.tenantId, auth.sessionId, auth.userId]
    );
    await client.query(
      `INSERT INTO security_notifications (tenant_id, user_id, type, message)
       VALUES ($1, $2, 'MFA_ENABLED', 'Se activó la autenticación multifactor en tu cuenta.')`,
      [auth.tenantId, auth.userId]
    );
    await audit(client, auth.tenantId, auth.userId, 'MFA_ENABLED', 'membership', auth.membershipId);
    return { recoveryCodes };
  });
  if ('error' in result) {
    throw new MfaError(401, 'MFA_VALIDATION_FAILED', 'Código incorrecto. Inténtalo nuevamente.');
  }
  return result;
}

async function verifySensitiveAction(
  client: PoolClient,
  account: MfaAccount,
  password: string,
  code?: string
): Promise<boolean> {
  await validateCurrentPassword(client, account.userId, password);
  if (account.mfaEnabled) {
    if (!code || !await acceptTotp(client, account, code)) {
      await registerFailure(client, account);
      return false;
    }
  }
  return true;
}

/**
 * Reautenticación para una acción sensible de otro módulo, ejecutada sobre el
 * cliente de la transacción que ya está en curso (por ejemplo la aprobación de
 * una excepción de límite de Caja, que debe quedar en la misma transacción
 * financiera). Reutiliza exactamente la misma verificación que MFA aplica a
 * sus propias acciones sensibles: contraseña vigente y, si el usuario tiene
 * MFA activo, un TOTP fresco que nunca se reutiliza.
 */
export async function reauthenticateForSensitiveAction(
  client: PoolClient,
  tenantId: string,
  userId: string,
  password: string,
  code?: string
): Promise<void> {
  const account = await loadMfaAccount(client, tenantId, userId, true);
  if (!account) {
    throw new MfaError(401, 'REAUTHENTICATION_FAILED', 'No pudimos confirmar tu identidad.');
  }
  if (!await verifySensitiveAction(client, account, password, code)) {
    throw new MfaError(401, 'REAUTHENTICATION_FAILED', 'No pudimos confirmar tu identidad.');
  }
}

/**
 * La misma reautenticación como paso previo de una ruta sensible, fuera de la
 * transacción de la operación. Se confirma en su propia transacción, igual que
 * `disableMfa`, para que un TOTP rechazado cuente para el bloqueo aunque la
 * operación nunca llegue a ejecutarse.
 */
export async function confirmSensitiveAction(
  auth: AuthenticatedRequest['auth'],
  password: string,
  code?: string
): Promise<void> {
  const confirmed = await repository.withTenant(auth.tenantId, async (client) => {
    const account = await loadMfaAccount(client, auth.tenantId, auth.userId, true);
    return Boolean(account) && await verifySensitiveAction(client, account!, password, code);
  });
  if (!confirmed) {
    throw new MfaError(401, 'REAUTHENTICATION_FAILED', 'No pudimos confirmar tu identidad.');
  }
}

export async function disableMfa(
  auth: AuthenticatedRequest['auth'],
  password: string,
  code: string
) {
  const result = await repository.withTenant(auth.tenantId, async (client) => {
    const account = await loadMfaAccount(client, auth.tenantId, auth.userId, true);
    if (!account?.mfaEnabled) throw new MfaError(409, 'MFA_NOT_ENABLED', 'MFA no está activo.');
    if (account.requireMfaForAllUsers) {
      throw new MfaError(409, 'MFA_REQUIRED_BY_POLICY', 'La política de la empresa exige MFA.');
    }
    if (!await verifySensitiveAction(client, account, password, code)) {
      return { error: 'REAUTHENTICATION_FAILED' as const };
    }
    await clearMfa(client, account, auth.userId, 'SELF_DISABLED');
    await client.query(
      `UPDATE auth_sessions
       SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = 'MFA_DISABLED'
       WHERE tenant_id = $1 AND user_id = $2
         AND id <> $3 AND revoked_at IS NULL`,
      [auth.tenantId, auth.userId, auth.sessionId]
    );
    await audit(client, auth.tenantId, auth.userId, 'MFA_DISABLED', 'membership', auth.membershipId);
    return { enabled: false };
  });
  if ('error' in result) {
    throw new MfaError(401, 'REAUTHENTICATION_FAILED', 'No pudimos confirmar tu identidad.');
  }
  return result;
}

export async function regenerateRecoveryCodes(
  auth: AuthenticatedRequest['auth'],
  password: string,
  code: string
) {
  const result = await repository.withTenant(auth.tenantId, async (client) => {
    const account = await loadMfaAccount(client, auth.tenantId, auth.userId, true);
    if (!account?.mfaEnabled) throw new MfaError(409, 'MFA_NOT_ENABLED', 'MFA no está activo.');
    if (!await verifySensitiveAction(client, account, password, code)) {
      return { error: 'REAUTHENTICATION_FAILED' as const };
    }
    const recoveryCodes = await replaceRecoveryCodes(client, account);
    await audit(client, auth.tenantId, auth.userId, 'MFA_RECOVERY_CODES_REGENERATED', 'membership', auth.membershipId);
    return { recoveryCodes };
  });
  if ('error' in result) {
    throw new MfaError(401, 'REAUTHENTICATION_FAILED', 'No pudimos confirmar tu identidad.');
  }
  return result;
}

export async function startMfaReplacement(
  auth: AuthenticatedRequest['auth'],
  password: string,
  code: string
) {
  const result = await repository.withTenant(auth.tenantId, async (client) => {
    const account = await loadMfaAccount(client, auth.tenantId, auth.userId, true);
    if (!account?.mfaEnabled) {
      throw new MfaError(409, 'MFA_NOT_ENABLED', 'MFA no está activo.');
    }
    if (!await verifySensitiveAction(client, account, password, code)) {
      return { error: 'REAUTHENTICATION_FAILED' as const };
    }
    const secret = await generateTotpSecret();
    const encrypted = encryptMfaSecret(secret);
    await client.query(
      `UPDATE memberships
       SET mfa_pending_secret_ciphertext = $3,
           mfa_pending_secret_iv = $4,
           mfa_pending_secret_auth_tag = $5,
           mfa_pending_key_version = $6
       WHERE tenant_id = $1 AND id = $2`,
      [
        auth.tenantId,
        auth.membershipId,
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.authTag,
        encrypted.keyVersion
      ]
    );
    const uri = await totpUri(
      secret,
      `${account.email} · ${account.organizationName}`
    );
    await audit(
      client,
      auth.tenantId,
      auth.userId,
      'MFA_REPLACEMENT_STARTED',
      'membership',
      auth.membershipId
    );
    return {
      manualKey: secret,
      qrCodeDataUrl: await qrDataUrl(uri)
    };
  });
  if ('error' in result) {
    throw new MfaError(401, 'REAUTHENTICATION_FAILED', 'No pudimos confirmar tu identidad.');
  }
  return result;
}

export async function confirmMfaReplacement(
  auth: AuthenticatedRequest['auth'],
  code: string
) {
  const result = await repository.withTenant(auth.tenantId, async (client) => {
    const account = await loadMfaAccount(client, auth.tenantId, auth.userId, true);
    if (!account?.mfaEnabled) {
      throw new MfaError(409, 'MFA_NOT_ENABLED', 'MFA no está activo.');
    }
    const secret = decryptMfaSecret(pendingEncryptionData(account));
    const validation = await validateTotp(secret, code);
    if (!validation.valid || validation.counter === null) {
      await registerFailure(client, account);
      return { error: 'MFA_VALIDATION_FAILED' as const };
    }
    const recoveryCodes = await replaceRecoveryCodes(client, account);
    await client.query(
      `UPDATE memberships
       SET mfa_secret_ciphertext = mfa_pending_secret_ciphertext,
           mfa_secret_iv = mfa_pending_secret_iv,
           mfa_secret_auth_tag = mfa_pending_secret_auth_tag,
           mfa_key_version = mfa_pending_key_version,
           mfa_pending_secret_ciphertext = NULL,
           mfa_pending_secret_iv = NULL,
           mfa_pending_secret_auth_tag = NULL,
           mfa_pending_key_version = NULL,
           mfa_last_totp_counter = $3,
           mfa_last_used_at = CURRENT_TIMESTAMP,
           mfa_failed_attempts = 0,
           mfa_locked_until = NULL
       WHERE tenant_id = $1 AND id = $2`,
      [auth.tenantId, auth.membershipId, validation.counter]
    );
    await client.query(
      `UPDATE auth_sessions
       SET revoked_at = CURRENT_TIMESTAMP,
           revoked_reason = 'MFA_FACTOR_REPLACED'
       WHERE tenant_id = $1 AND user_id = $2
         AND id <> $3 AND revoked_at IS NULL`,
      [auth.tenantId, auth.userId, auth.sessionId]
    );
    await client.query(
      `INSERT INTO security_notifications (tenant_id, user_id, type, message)
       VALUES ($1, $2, 'MFA_FACTOR_REPLACED',
               'Se cambió la aplicación autenticadora vinculada a tu cuenta.')`,
      [auth.tenantId, auth.userId]
    );
    await audit(
      client,
      auth.tenantId,
      auth.userId,
      'MFA_FACTOR_REPLACED',
      'membership',
      auth.membershipId
    );
    return { recoveryCodes };
  });
  if ('error' in result) {
    throw new MfaError(401, 'MFA_VALIDATION_FAILED', 'No pudimos validar el nuevo autenticador.');
  }
  return result;
}

async function clearMfa(
  client: PoolClient,
  account: MfaAccount,
  actorId: string,
  reason: string
) {
  const notificationType = reason === 'SELF_DISABLED' ? 'MFA_DISABLED' : 'MFA_RESET';
  const notificationMessage = reason === 'SELF_DISABLED'
    ? 'Se desactivó la autenticación multifactor de tu cuenta.'
    : 'Tu autenticación multifactor fue restablecida. Si la empresa exige MFA, deberás configurarla al ingresar.';
  await client.query(
    `UPDATE memberships
     SET mfa_enabled = false,
         mfa_enrollment_pending = false,
         mfa_secret_ciphertext = NULL,
         mfa_secret_iv = NULL,
         mfa_secret_auth_tag = NULL,
         mfa_key_version = NULL,
         mfa_pending_secret_ciphertext = NULL,
         mfa_pending_secret_iv = NULL,
         mfa_pending_secret_auth_tag = NULL,
         mfa_pending_key_version = NULL,
         mfa_enabled_at = NULL,
         mfa_last_totp_counter = NULL,
         mfa_failed_attempts = 0,
         mfa_locked_until = NULL,
         mfa_last_reset_at = CURRENT_TIMESTAMP,
         mfa_last_reset_by = $3
     WHERE tenant_id = $1 AND id = $2`,
    [account.tenantId, account.membershipId, actorId]
  );
  await client.query(
    `DELETE FROM mfa_recovery_codes
     WHERE tenant_id = $1 AND membership_id = $2`,
    [account.tenantId, account.membershipId]
  );
  await client.query(
    `UPDATE auth_sessions
     SET revoked_at = CURRENT_TIMESTAMP, revoked_reason = $3
     WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [account.tenantId, account.userId, reason]
  );
  await client.query(
    `INSERT INTO security_notifications (tenant_id, user_id, type, message)
     VALUES ($1, $2, $3, $4)`,
    [
      account.tenantId,
      account.userId,
      notificationType,
      notificationMessage
    ]
  );
}

export async function updateTenantMfaPolicy(
  auth: AuthenticatedRequest['auth'],
  enabled: boolean,
  password: string,
  code?: string
) {
  const result = await repository.withTenant(auth.tenantId, async (client) => {
    const account = await loadMfaAccount(client, auth.tenantId, auth.userId, true);
    if (!account) throw new MfaError(404, 'MEMBERSHIP_NOT_FOUND', 'No se encontró tu acceso.');
    if (!await verifySensitiveAction(client, account, password, code)) {
      return { error: 'REAUTHENTICATION_FAILED' as const };
    }
    if (enabled && !account.mfaEnabled) {
      throw new MfaError(
        409,
        'OWNER_MFA_REQUIRED',
        'Activa MFA en tu propia cuenta antes de exigirlo a toda la empresa.'
      );
    }
    const previous = await client.query(
      `SELECT require_mfa_for_all_users AS "enabled"
       FROM organizations WHERE id = $1 FOR UPDATE`,
      [auth.tenantId]
    );
    await client.query(
      `UPDATE organizations
       SET require_mfa_for_all_users = $2
       WHERE id = $1`,
      [auth.tenantId, enabled]
    );
    const policyVersion = await recordTenantPolicyVersion(
      client,
      auth.tenantId,
      auth.userId,
      enabled
        ? 'MFA obligatorio activado para toda la empresa.'
        : 'MFA obligatorio desactivado; se conserva el MFA individual.'
    );
    if (enabled) {
      await client.query(
        `UPDATE memberships
         SET mfa_enrollment_pending = true
         WHERE tenant_id = $1 AND is_active = true AND mfa_enabled = false`,
        [auth.tenantId]
      );
      await client.query(
        `UPDATE auth_sessions session
         SET revoked_at = CURRENT_TIMESTAMP,
             revoked_reason = 'MFA_POLICY_ENABLED'
         FROM memberships membership
         WHERE session.tenant_id = $1
           AND membership.tenant_id = session.tenant_id
           AND membership.id = session.membership_id
           AND session.revoked_at IS NULL
           AND (
             membership.mfa_enabled = false
             OR session.mfa_verified_at IS NULL
           )`,
        [auth.tenantId]
      );
    }
    await client.query(
      `INSERT INTO security_notifications (tenant_id, user_id, type, message)
       SELECT $1, user_id, 'MFA_POLICY_CHANGED', $2
       FROM memberships WHERE tenant_id = $1 AND is_active = true`,
      [
        auth.tenantId,
        enabled
          ? 'La empresa ahora requiere autenticación multifactor para todos los usuarios.'
          : 'La empresa dejó de exigir MFA globalmente; los factores individuales permanecen activos.'
      ]
    );
    await audit(
      client,
      auth.tenantId,
      auth.userId,
      'MFA_POLICY_UPDATED',
      'organization',
      auth.tenantId,
      {
        previousValue: previous.rows[0]?.enabled ?? false,
        newValue: enabled,
        policyVersion: policyVersion.version,
        policyVersionId: policyVersion.id,
        policyHash: policyVersion.configHash
      }
    );
    return { requireMfaForAllUsers: enabled };
  });
  if ('error' in result) {
    throw new MfaError(401, 'REAUTHENTICATION_FAILED', 'No pudimos confirmar tu identidad.');
  }
  return result;
}

export async function resetMemberMfa(
  auth: AuthenticatedRequest['auth'],
  membershipId: string,
  reason: string,
  password: string,
  code?: string
) {
  const result = await repository.withTenant(auth.tenantId, async (client) => {
    const operator = await loadMfaAccount(client, auth.tenantId, auth.userId, true);
    if (!operator) throw new MfaError(404, 'MEMBERSHIP_NOT_FOUND', 'No se encontró tu acceso.');
    if (membershipId === auth.membershipId) {
      throw new MfaError(403, 'MFA_SELF_RESET_FORBIDDEN', 'No puedes usar el restablecimiento administrativo sobre tu propia cuenta.');
    }
    const targetResult = await client.query(
      `SELECT m.user_id AS "userId", r.code AS "roleCode"
       FROM memberships m
       JOIN roles r ON r.id = m.role_id AND r.tenant_id = m.tenant_id
       WHERE m.tenant_id = $1 AND m.id = $2
       FOR UPDATE OF m`,
      [auth.tenantId, membershipId]
    );
    if (!targetResult.rowCount) {
      throw new MfaError(404, 'MEMBERSHIP_NOT_FOUND', 'Usuario no encontrado.');
    }
    if (auth.role !== 'OWNER' && targetResult.rows[0].roleCode === 'OWNER') {
      throw new MfaError(403, 'OWNER_MFA_RESET_FORBIDDEN', 'Ningún administrador puede restablecer el MFA del propietario.');
    }
    const targetPermissions = await effectivePermissions(
      client, auth.tenantId, membershipId
    );
    if (targetPermissions.some(
      (permission: string) => !hasPermission(auth, permission)
    )) {
      throw new MfaError(
        403,
        'TARGET_ACCESS_HIGHER',
        'No puedes restablecer el MFA de una cuenta con permisos superiores a los tuyos.'
      );
    }
    if (!await verifySensitiveAction(client, operator, password, code)) {
      return { error: 'REAUTHENTICATION_FAILED' as const };
    }
    const target = await loadMfaAccount(
      client,
      auth.tenantId,
      targetResult.rows[0].userId,
      true
    );
    if (!target) throw new MfaError(404, 'MEMBERSHIP_NOT_FOUND', 'Usuario no encontrado.');
    await clearMfa(client, target, auth.userId, 'MFA_ADMINISTRATIVE_RESET');
    if (target.requireMfaForAllUsers) {
      await client.query(
        `UPDATE memberships SET mfa_enrollment_pending = true
         WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, target.membershipId]
      );
    }
    await audit(
      client,
      auth.tenantId,
      auth.userId,
      'MFA_ADMINISTRATIVE_RESET',
      'membership',
      target.membershipId,
      {
        affectedUserId: target.userId,
        reason,
        requestId: randomUUID()
      }
    );
    return { membershipId: target.membershipId, mfaEnabled: false };
  });
  if ('error' in result) {
    throw new MfaError(401, 'REAUTHENTICATION_FAILED', 'No pudimos confirmar tu identidad.');
  }
  return result;
}
