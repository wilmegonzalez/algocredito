import { type CookieOptions, type Request, type Response } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../../core/config/environment.js';
import { isValidDominicanCedula, isValidDominicanPhone, isValidDominicanRnc } from '../../shared/dominican.js';

import { repository as sharedRepository } from '../../core/database/repository.js';
import { rateLimit } from '../../core/security/http-security.middleware.js';
import {
  createAuthSessionRecord,
  revokeAuthSessionRecord
} from '../../modules/auth/auth-session.service.js';
import {
  canonicalRequestUri,
  DpopValidationError,
  validateDpopPublicJwk,
  verifyDpopProof,
  type DpopPublicJwk
} from '../../modules/auth/dpop.service.js';
import { resolveMembershipAccessPolicy } from '../../modules/schedules/access-policy.service.js';
import {
  AccessScheduleError,
  MAX_SESSION_DURATION_MINUTES,
  MIN_SESSION_DURATION_MINUTES
} from '../../modules/schedules/session-policy.service.js';
import { refreshSubscriptionAccess } from '../../modules/subscriptions/subscription-policy.service.js';
import type {
  OrganizationOption,
  SessionUser
} from '../../shared/types.js';
import { audit } from '../../shared/utils.js';
import { mobileCapabilitiesFor } from '../../shared/mobile-capabilities.js';
import {
  loginIdentifierSchema,
  normalizedEmailSchema,
  usernameSchema
} from '../../shared/identity.js';
import {
  evaluateSeatAccess, resourceLimitError
} from '../subscriptions/plan-limits.service.js';
import { cheapestPlanWithRoom } from '../subscriptions/plan-limits.repository.js';
import { recommendedExternalPlan } from '../subscriptions/algoback/algoback-catalog.repository.js';
import {
  defaultPasswordSchema,
  passwordInputSchema
} from '../../core/security/password-policy.js';

export const authRateLimiter = rateLimit({
  windowMs: config.AUTH_RATE_LIMIT_WINDOW_MS,
  max: config.AUTH_RATE_LIMIT_MAX,
  scope: 'authentication',
  // Static route identity cannot be changed through query/body or credential IDs.
  // Authenticated routes run requireAuth first: userId is server-verified.
  key: (req) => `${req.method}:${String(req.route?.path ?? 'unknown')}:${
    (req as Partial<import('../../shared/types.js').AuthenticatedRequest>).auth?.userId
      ?? req.ip ?? req.socket.remoteAddress ?? 'unknown'}`
});

export const DUMMY_PASSWORD_HASH = '$2a$12$tj1OpfxnC3SsyyugQofLeu58/vkQoaT6lZSxSNwe9c0BFpeI8SpdO';

// Registro/bootstrap todavía no tienen tenant previo: aplican la política
// segura por defecto. Cambios posteriores usan la política de su empresa.
export const passwordSchema = defaultPasswordSchema;

export const publicJwkSchema = z.object({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  y: z.string().regex(/^[A-Za-z0-9_-]{43}$/)
}).strict();

export const deviceNameSchema = z.string().trim().min(1).max(160).optional();

// 'web' entrega el refresh token en una cookie HttpOnly (comportamiento
// histórico). 'mobile' lo entrega en el cuerpo JSON porque un cliente nativo
// no tiene el manejo de cookies de un navegador; ver sendSession() más abajo.
export const clientTypeSchema = z.enum(['web', 'mobile']).optional().default('web');

/**
 * Identidad del titular del tenant y de la suscripción.
 *
 * Quien contrata es una persona física (cédula) o una empresa (RNC): no hay
 * registro nuevo «sin identificación fiscal». El tipo decide qué se pide y
 * el documento se normaliza a solo dígitos antes de guardarse, de modo que
 * `001-1234567-8` y `00112345678` son el mismo documento. Los mensajes
 * dicen qué falta y para quién, nunca «Required».
 */
const optionalText = (max: number) => z.string().trim().max(max).optional().or(z.literal('').transform(() => undefined));

export const registerIdentitySchema = z.object({
  customerType: z.enum(['PERSON', 'COMPANY'], {
    error: 'Selecciona el tipo de cliente.'
  }),
  documentType: z.enum(['CEDULA', 'RNC'], {
    error: 'Indica el tipo de documento del titular.'
  }),
  documentNumber: z.string().trim().max(40).default(''),
  firstName: optionalText(80),
  lastName: optionalText(80),
  legalName: optionalText(180),
  tradeName: optionalText(140),
  phone: optionalText(40)
});

export type RegisterIdentity = z.infer<typeof registerIdentitySchema>;

/** Solo dígitos: es lo que se guarda y lo que se compara. */
export function normalizeDocumentNumber(value: string): string {
  return value.replace(/\D/g, '');
}

export function validateRegisterIdentity(data: RegisterIdentity, context: z.RefinementCtx): void {
  const issue = (path: string, message: string) =>
    context.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  const number = normalizeDocumentNumber(data.documentNumber ?? '');
  if (data.customerType === 'PERSON') {
    if (data.documentType !== 'CEDULA') {
      issue('documentType', 'Una persona física se identifica con su cédula, no con un RNC.');
    }
    if (!data.firstName) issue('firstName', 'El nombre es obligatorio para una persona física.');
    if (!data.lastName) issue('lastName', 'Los apellidos son obligatorios para una persona física.');
    if (!number) {
      issue('documentNumber', 'La cédula es obligatoria para una persona física.');
    } else if (data.documentType === 'CEDULA' && !isValidDominicanCedula(number)) {
      issue('documentNumber', 'La cédula no es válida. Verifica los 11 dígitos y su verificador.');
    }
  } else {
    if (data.documentType !== 'RNC') {
      issue('documentType', 'Una empresa se identifica con su RNC, no con una cédula.');
    }
    if (!data.legalName) issue('legalName', 'La razón social es obligatoria para una empresa.');
    if (!number) {
      issue('documentNumber', 'El RNC es obligatorio para una empresa.');
    } else if (data.documentType === 'RNC' && !isValidDominicanRnc(number)) {
      issue('documentNumber', 'El RNC no es válido. Verifica los 9 dígitos y su verificador.');
    }
  }
  if (data.phone && !isValidDominicanPhone(data.phone)) {
    issue('phone', 'Indica un teléfono dominicano válido (809, 829 u 849).');
  }
}

/**
 * Lo que queda en `organizations` y en el usuario propietario, derivado de la
 * identidad: nombre legal, nombre visible del tenant y nombre de la persona.
 */
export function registrationNames(data: RegisterIdentity & { name?: string; organizationName?: string }): {
  legalName: string; organizationName: string; ownerName: string;
} {
  if (data.customerType === 'PERSON') {
    const person = `${data.firstName ?? ''} ${data.lastName ?? ''}`.trim();
    return { legalName: person, organizationName: data.organizationName?.trim() || person, ownerName: data.name?.trim() || person };
  }
  const legalName = data.legalName ?? '';
  return {
    legalName,
    organizationName: data.tradeName || data.organizationName?.trim() || legalName,
    ownerName: data.name?.trim() || ''
  };
}

export const registerSchema = z.object({
  /** Nombre visible del tenant. Opcional: se deriva de la identidad si falta. */
  organizationName: z.string().trim().max(140).optional().or(z.literal('').transform(() => undefined)),
  /** Nombre de quien abre la cuenta. Para una empresa es la persona de contacto. */
  name: z.string().trim().max(140).optional().or(z.literal('').transform(() => undefined)),
  username: usernameSchema,
  email: normalizedEmailSchema,
  password: passwordSchema,
  dpopPublicJwk: publicJwkSchema,
  deviceName: deviceNameSchema,
  clientType: clientTypeSchema
}).merge(registerIdentitySchema).strict().superRefine((data, context) => {
  validateRegisterIdentity(data, context);
  const names = registrationNames(data);
  if (data.customerType === 'COMPANY' && names.ownerName.length < 2) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['name'], message: 'Indica la persona de contacto de la empresa.' });
  }
  if (names.organizationName.length < 3) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['organizationName'], message: 'El nombre debe tener al menos 3 caracteres.' });
  }
});

export const loginSchema = z.object({
  identifier: loginIdentifierSchema.optional(),
  // Compatibilidad temporal con clientes anteriores a la migración 022.
  email: normalizedEmailSchema.optional(),
  password: z.string().min(1).max(72),
  dpopPublicJwk: publicJwkSchema,
  deviceName: deviceNameSchema,
  clientType: clientTypeSchema
}).strict().superRefine((data, context) => {
  if (!data.identifier && !data.email) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['identifier'],
      message: 'Escribe tu correo electrónico o nombre de usuario.'
    });
  }
}).transform((data) => ({
  ...data,
  identifier: data.identifier ?? data.email!
}));

export const selectOrganizationSchema = z.object({
  selectionToken: z.string().min(1),
  tenantId: z.string().guid('Invalid uuid'),
  dpopPublicJwk: publicJwkSchema,
  deviceName: deviceNameSchema,
  clientType: clientTypeSchema
}).strict();

export const switchOrganizationSchema = z.object({
  tenantId: z.string().guid('Invalid uuid')
}).strict();

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(72),
  newPassword: passwordInputSchema
}).strict();

export const sessionPreferenceSchema = z.object({
  sessionDurationMinutes: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float')
    .min(MIN_SESSION_DURATION_MINUTES)
    .max(MAX_SESSION_DURATION_MINUTES)
}).strict();

export function issueToken(payload: SessionUser, expiresInSeconds: number): string {
  return jwt.sign(payload, config.JWT_SECRET, {
    algorithm: 'HS256',
    issuer: config.JWT_ISSUER,
    audience: config.JWT_AUDIENCE,
    jwtid: payload.sessionId,
    expiresIn: expiresInSeconds
  });
}

export function issueSelectionToken(
  userId: string,
  email: string,
  authVersion: number,
  keyThumbprint: string,
  passkeyTicketId?: string
): string {
  return jwt.sign(
    {
      userId,
      email,
      authVersion,
      purpose: 'tenant-selection',
      ...(passkeyTicketId ? { passkeyTicketId } : {}),
      cnf: { jkt: keyThumbprint }
    },
    config.JWT_SECRET,
    {
      algorithm: 'HS256',
      issuer: config.JWT_ISSUER,
      audience: config.JWT_AUDIENCE,
      expiresIn: '5m'
    }
  );
}

export const refreshCookieOptions: CookieOptions = {
  httpOnly: true,
  secure: config.COOKIE_SECURE,
  sameSite: config.COOKIE_SAME_SITE,
  path: '/api/auth/refresh',
  priority: 'high'
};

export function clearSessionCookie(res: Response): void {
  res.clearCookie(config.JWT_COOKIE_NAME, {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: config.COOKIE_SAME_SITE,
    path: '/api'
  });
  res.clearCookie(config.REFRESH_COOKIE_NAME, {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: config.COOKIE_SAME_SITE,
    path: '/api/auth/refresh'
  });
}

export function sendSession<T extends {
  accessToken: string;
  refreshToken: string;
  sessionExpiresAt: string;
  dpopNonce: string;
  clientType?: 'web' | 'mobile';
}>(
  res: Response,
  session: T,
  status = 200
): void {
  const { refreshToken, ...publicSession } = session;
  const remainingMilliseconds = Math.max(
    1000,
    new Date(session.sessionExpiresAt).getTime() - Date.now()
  );
  res.clearCookie(config.JWT_COOKIE_NAME, {
    httpOnly: true,
    secure: config.COOKIE_SECURE,
    sameSite: config.COOKIE_SAME_SITE,
    path: '/api'
  });
  res.setHeader('DPoP-Nonce', session.dpopNonce);
  if (session.clientType === 'mobile') {
    // Sin cookie: un cliente nativo la guarda en Keychain/Keystore, no en un
    // cookie jar de navegador. Se limpia igual la cookie legada por si el
    // dispositivo alguna vez tuvo una sesión web previa en el mismo backend.
    res.clearCookie(config.REFRESH_COOKIE_NAME, {
      httpOnly: true,
      secure: config.COOKIE_SECURE,
      sameSite: config.COOKIE_SAME_SITE,
      path: '/api/auth/refresh'
    });
    res.status(status).json({ ...publicSession, refreshToken });
    return;
  }
  res.cookie(config.REFRESH_COOKIE_NAME, refreshToken, {
    ...refreshCookieOptions,
    maxAge: Math.min(config.REFRESH_COOKIE_MAX_AGE_MS, remainingMilliseconds)
  });
  res.status(status).json(publicSession);
}

export function requireInitialDpop(req: Request, publicJwk: DpopPublicJwk): void {
  verifyDpopProof({
    proof: req.get('DPoP'),
    method: req.method,
    uri: canonicalRequestUri(req),
    expectedPublicJwk: publicJwk,
    maxAgeSeconds: config.DPOP_PROOF_MAX_AGE_SECONDS
  });
}

export async function organizationOptions(userId: string): Promise<OrganizationOption[]> {
  const singleTenantId = config.DEPLOYMENT.singleTenantId;
  const result = await sharedRepository.query(
    `SELECT o.id, o.name, o.slug, o.currency, m.id AS "membershipId", m.role
     FROM memberships m
     JOIN organizations o ON o.id = m.tenant_id
     WHERE m.user_id = $1 AND m.is_active = true AND o.is_active = true
       AND ($2::uuid IS NULL OR o.id = $2::uuid)
     ORDER BY o.name`,
    [userId, singleTenantId]
  );
  return result.rows as OrganizationOption[];
}

export async function recordAuthEvent(
  tenantId: string,
  userId: string,
  action: string,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  await sharedRepository.withTenant(tenantId, async (client) => {
    await audit(client, tenantId, userId, action, 'user', userId, metadata);
  });
}

export async function profileFor(userId: string, tenantId: string) {
  return sharedRepository.withTenant(tenantId, async (client) => {
    const result = await client.query(
      `SELECT u.id, u.name, u.username, u.email,
              u.created_at AS "createdAt",
              u.password_changed_at AS "passwordChangedAt",
              m.id AS "membershipId",
              m.created_at AS "joinedAt",
              m.preferred_session_duration_minutes AS "preferredSessionDurationMinutes",
              m.mfa_enabled AS "mfaEnabled",
              m.mfa_enabled_at AS "mfaEnabledAt",
              m.mfa_last_used_at AS "mfaLastUsedAt",
              o.require_mfa_for_all_users AS "requireMfaForAllUsers",
              r.name AS "roleName", r.code AS "roleCode",
              o.id AS "organizationId", o.name AS "organizationName",
              o.max_session_duration_minutes AS "maxSessionDurationMinutes",
              o.password_min_length AS "passwordMinimumLength",
              o.password_require_lowercase AS "passwordRequireLowercase",
              o.password_require_uppercase AS "passwordRequireUppercase",
              o.password_require_number AS "passwordRequireNumber",
              o.password_require_special AS "passwordRequireSpecial",
              LEAST(
                m.preferred_session_duration_minutes,
                o.max_session_duration_minutes
              ) AS "effectiveSessionDurationMinutes",
              o.timezone,
              o.access_schedule_enabled AS "accessScheduleEnabled",
              to_char(o.access_start_time, 'HH24:MI') AS "accessStartTime",
              to_char(o.access_end_time, 'HH24:MI') AS "accessEndTime",
              o.access_days AS "accessDays"
       FROM users u
       JOIN memberships m
         ON m.user_id = u.id AND m.tenant_id = $2 AND m.is_active = true
       JOIN roles r ON r.id = m.role_id AND r.tenant_id = m.tenant_id
       JOIN organizations o ON o.id = m.tenant_id AND o.is_active = true
       WHERE u.id = $1 AND u.is_active = true`,
      [userId, tenantId]
    );
    const profile = result.rows[0];
    if (!profile) return null;
    const accessPolicy = await resolveMembershipAccessPolicy(client, {
      tenantId,
      membershipId: profile.membershipId,
      userId
    });
    if (!accessPolicy) return null;
    return {
      ...profile,
      accessScheduleEnabled: accessPolicy.policy.accessScheduleEnabled,
      accessStartTime: accessPolicy.policy.accessStartTime.slice(0, 5),
      accessEndTime: accessPolicy.policy.accessEndTime.slice(0, 5),
      accessDays: accessPolicy.policy.accessDays,
      accessPolicySource: accessPolicy.source,
      accessScheduleId: accessPolicy.scheduleId,
      accessScheduleName: accessPolicy.scheduleName,
      accessExceptionId: accessPolicy.exceptionId,
      accessExceptionName: accessPolicy.exceptionName,
      scheduleBypassed: accessPolicy.bypassed
    };
  });
}

export interface CreateSessionOptions {
  issue?: boolean;
  issueAccessToken?: boolean;
  existingSessionId?: string;
  replaceSessionId?: string;
  revokeAllActive?: boolean;
  revocationReason?: string;
  dpopPublicJwk?: DpopPublicJwk;
  bindingSessionId?: string;
  deviceName?: string | null;
  mfaVerifiedAt?: Date | null;
  clientType?: 'web' | 'mobile';
  authMethod?: 'PASSWORD' | 'PASSWORD_TOTP' | 'PASSWORD_RECOVERY_CODE' | 'PASSKEY';
  beforeSessionIssue?: (client: import('pg').PoolClient) => Promise<{ passkeyId: string; verifiedAt: Date }>;
}

export async function createSession(
  userId: string,
  tenantId: string,
  options: CreateSessionOptions = {}
) {
  return sharedRepository.withTenant(tenantId, async (client) => {
    const result = await client.query(
      `SELECT u.id, u.name, u.username, u.email, m.id AS "membershipId", m.role,
              r.id AS "roleId", r.code AS "roleCode", r.name AS "roleName",
                ARRAY(SELECT link.role_id FROM membership_roles link
                  WHERE (link.tenant_id,link.membership_id)=(m.tenant_id,m.id) ORDER BY link.role_id) AS "roleIds",
                membership_is_owner_237(m.tenant_id,m.id) AS "isTenantOwner",
                m.assigned_portfolio_scope AS "assignedPortfolioScope",
              membership_effective_permissions_058(m.tenant_id, m.id) AS permissions,
              u.auth_version AS "authVersion",
              u.must_change_password AS "requiresPasswordChange",
              o.id AS "organizationId", o.name AS "organizationName",
              o.slug, o.currency, o.timezone,
              o.cash_module_enabled AS "cashModuleEnabled",
              o.require_client_document AS "requireClientDocument",
              o.require_client_email AS "requireClientEmail",
              o.require_client_address AS "requireClientAddress",
              o.require_client_approval AS "requireClientApproval",
              o.owner_auto_approve_clients AS "ownerAutoApproveClients",
              o.rejected_client_retention_days AS "rejectedClientRetentionDays",
              o.minimum_loan_amount::float AS "minimumLoanAmount",
              o.maximum_loan_amount::float AS "maximumLoanAmount",
              o.default_interest_rate::float AS "defaultInterestRate",
              o.default_payment_frequency AS "defaultPaymentFrequency",
              o.allow_principal_prepayments AS "allowPrincipalPrepayments",
              o.require_loan_approval AS "requireLoanApproval",
              o.owner_auto_approve_loans AS "ownerAutoApproveLoans",
              o.minimum_loan_approvals AS "minimumLoanApprovals",
              o.double_approval_above::float AS "doubleApprovalAbove",
              o.require_owner_approval_above::float
                AS "requireOwnerApprovalAbove",
              o.require_identity_document_for_disbursement
                AS "requireIdentityDocumentForDisbursement",
              o.require_signed_contract_for_disbursement
                AS "requireSignedContractForDisbursement",
              o.require_signed_contract_copy_for_disbursement
                AS "requireSignedContractCopyForDisbursement",
              o.max_session_duration_minutes AS "maxSessionDurationMinutes",
              o.password_min_length AS "passwordMinimumLength",
              o.password_require_lowercase AS "passwordRequireLowercase",
              o.password_require_uppercase AS "passwordRequireUppercase",
              o.password_require_number AS "passwordRequireNumber",
              o.password_require_special AS "passwordRequireSpecial",
              o.access_schedule_enabled AS "accessScheduleEnabled",
              to_char(o.access_start_time, 'HH24:MI') AS "accessStartTime",
              to_char(o.access_end_time, 'HH24:MI') AS "accessEndTime",
              o.access_days AS "accessDays",
              o.require_mfa_for_all_users AS "requireMfaForAllUsers",
              m.mfa_enabled AS "mfaEnabled",
              m.preferred_session_duration_minutes AS "preferredSessionDurationMinutes"
       FROM users u
       JOIN memberships m ON m.user_id = u.id
       JOIN roles r ON r.id = m.role_id AND r.tenant_id = m.tenant_id
       JOIN organizations o ON o.id = m.tenant_id
       WHERE u.id = $1 AND m.tenant_id = $2
         AND u.is_active = true AND m.is_active = true AND o.is_active = true`,
      [userId, tenantId]
    );
    const account = result.rows[0];
    if (!account) return null;

    const subscription = config.DEPLOYMENT.subscriptionsEnabled
      ? await refreshSubscriptionAccess(client, tenantId)
      : undefined;
    /*
     * El cupo de personas es de USO, no de existencia, y vale para cualquier
     * plan.
     *
     * Las cuentas del equipo no se borran ni se desactivan: simplemente, las
     * que exceden el cupo no abren sesión, y vuelven a entrar en cuanto se
     * amplía el plan. Así una empresa que ya tenía diez personas no pierde
     * nada al aplicársele esta política, ni al bajar de plan.
     *
     * Antes esto solo se comprobaba durante la prueba. Fuera de ella el cupo
     * se aplicaba únicamente al invitar, así que una empresa con diez miembros
     * que pasara a un plan de dos seguía con diez personas entrando: el cupo
     * quedaba escrito en la tarjeta de precios y en ningún otro sitio.
     *
     * Se comprueba aquí y no en el login porque por aquí pasan todos los
     * caminos que abren sesión: acceso normal, MFA, selección y cambio de
     * empresa, y renovación.
     */
    if (subscription && account.isTenantOwner !== true) {
      const cupo = await client.query<{
        puesto: number | null;
        hayDuenno: boolean;
      }>(
        /*
         * Quién entra no lo decide quién llegó primero.
         *
         * Un cupo por orden de llegada cambiaría de dueño cada mañana y no
         * habría forma de explicarle a nadie por qué hoy no entra. Se ordena
         * por antigüedad de la membresía, con el propietario siempre delante,
         * y entran los primeros del cupo: las mismas personas todos los días,
         * y la empresa decide a quién desactiva si quiere cambiarlas.
         *
         * `id` desempata para que dos membresías creadas en el mismo instante
         * no se turnen el puesto entre consultas.
         */
        `WITH activos AS (
           SELECT m.user_id,
                  ROW_NUMBER() OVER (
                    ORDER BY membership_is_owner_237(m.tenant_id,m.id) DESC, m.created_at, m.id
                  ) AS puesto
             FROM memberships m
            WHERE m.tenant_id = $1 AND m.is_active = true
         )
         SELECT (SELECT puesto FROM activos WHERE user_id = $2) AS puesto,
                EXISTS (
                  SELECT 1 FROM memberships duenno
                   WHERE duenno.tenant_id = $1
                     AND membership_is_owner_237(duenno.tenant_id,duenno.id)
                     AND duenno.is_active = true
                ) AS "hayDuenno"
          `,
        [tenantId, userId]
      );
      const fila = cupo.rows[0];
      const numero = (valor: number | null | undefined): number | null =>
        valor === null || valor === undefined ? null : Number(valor);
      const asiento = evaluateSeatAccess({
        isOwner: false,
        seatPosition: numero(fila?.puesto),
        limit: subscription.entitlements.limits.users,
        hasActiveOwner: fila?.hayDuenno === true
      });
      if (!asiento.allowed) {
        throw resourceLimitError(
          'USERS',
          {
            allowed: false,
            used: asiento.seatPosition,
            limit: asiento.limit,
            scope: subscription.entitlements.scope
          },
          config.SUBSCRIPTION_BILLING_AUTHORITY === 'ALGOBACK'
            ? await recommendedExternalPlan(client, {
                limitColumn: 'max_users', used: asiento.seatPosition - 1
              })
            : await cheapestPlanWithRoom(
                client, 'max_users', asiento.seatPosition - 1
              )
        );
      }
    }
    const accessPolicy = await resolveMembershipAccessPolicy(client, {
      tenantId,
      membershipId: account.membershipId,
      userId
    });
    if (!accessPolicy) return null;
    const { policy: sessionPolicy, evaluation: policyEvaluation } = accessPolicy;
    if (!policyEvaluation.allowed || !policyEvaluation.expiresAt) {
      throw new AccessScheduleError(sessionPolicy, policyEvaluation, {
        policySource: accessPolicy.source,
        scheduleId: accessPolicy.scheduleId,
        scheduleName: accessPolicy.scheduleName,
        exceptionId: accessPolicy.exceptionId,
        exceptionName: accessPolicy.exceptionName
      });
    }
    let expiresInSeconds = Math.min(
      policyEvaluation.expiresInSeconds,
      config.JWT_LIFETIME_SECONDS
    );
    let sessionExpiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();
    let sessionId = options.existingSessionId ?? '';
    let publicJwk = options.dpopPublicJwk;
    let keyThumbprint = '';
    let dpopNonce = '';
    let refreshToken = '';
    // Sesión nueva: el llamador (login/select-org/switch-org) ya sabe el
    // tipo de cliente. Sesión reutilizada (refresh, getSession): no hay
    // dpopPublicJwk en las options, así que se recupera junto con el resto
    // del binding más abajo.
    let clientType: 'web' | 'mobile' = options.clientType ?? 'web';
    const bindingSessionId = options.bindingSessionId
      ?? options.replaceSessionId
      ?? options.existingSessionId;
    if (!publicJwk && bindingSessionId) {
      const binding = await client.query(
        `SELECT public_jwk AS "publicJwk",
                key_thumbprint AS "keyThumbprint",
                dpop_nonce AS "dpopNonce",
                expires_at AS "expiresAt",
                client_type AS "clientType"
         FROM auth_sessions
         WHERE tenant_id = $1 AND id = $2 AND user_id = $3`,
        [tenantId, bindingSessionId, userId]
      );
      const row = binding.rows[0];
      if (row?.publicJwk) {
        publicJwk = validateDpopPublicJwk(row.publicJwk);
        keyThumbprint = row.keyThumbprint;
        dpopNonce = row.dpopNonce;
        clientType = row.clientType === 'mobile' ? 'mobile' : 'web';
        if (options.issue === false) {
          sessionExpiresAt = new Date(row.expiresAt).toISOString();
          expiresInSeconds = Math.max(
            1,
            Math.floor((new Date(row.expiresAt).getTime() - Date.now()) / 1000)
          );
        }
      }
    }
    if (!publicJwk) {
      throw new DpopValidationError(
        'DPOP_KEY_REQUIRED',
        'No se proporcionó una clave pública para vincular la sesión.'
      );
    }
    if (options.issue !== false) {
      if (options.revokeAllActive) {
        await client.query(
          `UPDATE auth_sessions
           SET revoked_at = CURRENT_TIMESTAMP,
               revoked_reason = $3
           WHERE tenant_id = $1
             AND user_id = $2
             AND revoked_at IS NULL`,
          [
            tenantId,
            userId,
            (options.revocationReason ?? 'SESSION_REPLACED').slice(0, 80)
          ]
        );
      } else if (options.replaceSessionId) {
        await revokeAuthSessionRecord(
          client,
          options.replaceSessionId,
          options.revocationReason ?? 'SESSION_REPLACED',
          userId
        );
      }
      const proof = await options.beforeSessionIssue?.(client);
      const createdSession = await createAuthSessionRecord(client, {
        tenantId,
        membershipId: account.membershipId,
        userId: account.id,
        authVersion: account.authVersion,
        expiresAt: new Date(sessionExpiresAt),
        publicJwk,
        deviceName: options.deviceName,
        mfaVerifiedAt: proof?.verifiedAt ?? options.mfaVerifiedAt,
        authMethod: options.authMethod,
        passkeyId: proof?.passkeyId,
        strongAuthenticatedAt: proof?.verifiedAt,
        clientType
      });
      sessionId = createdSession.id;
      refreshToken = createdSession.refreshToken;
      keyThumbprint = createdSession.keyThumbprint;
      dpopNonce = createdSession.dpopNonce;
    }
    if (!sessionId) {
      throw new Error('No se indicó la sesión existente para construir la respuesta.');
    }

    const assurance = await client.query(`SELECT auth_method,phishing_resistant,strong_authenticated_at,strong_auth_method
      FROM auth_sessions WHERE tenant_id=$1 AND id=$2 AND user_id=$3`, [tenantId, sessionId, userId]);
    const authentication = { method: assurance.rows[0]?.auth_method ?? 'LEGACY',
      phishingResistant: assurance.rows[0]?.phishing_resistant === true,
      strongAuthenticatedAt: assurance.rows[0]?.strong_authenticated_at ?? null,
      strongAuthMethod: assurance.rows[0]?.strong_auth_method ?? null };
    const session: SessionUser = {
      userId: account.id,
      tenantId: account.organizationId,
      membershipId: account.membershipId,
      sessionId,
      role: account.role,
      roleId: account.roleId,
      roleCode: account.roleCode,
      roleName: account.roleName,
      roleIds: account.roleIds,
      isTenantOwner: account.isTenantOwner === true,
      assignedPortfolioScope: account.assignedPortfolioScope === true,
      permissions: account.permissions,
      authVersion: account.authVersion,
      requiresPasswordChange: account.requiresPasswordChange,
      username: account.username,
      email: account.email,
      sessionDurationMinutes: policyEvaluation.effectiveDurationMinutes,
      clientType,
      cnf: { jkt: keyThumbprint }
    };
    const accessExpiresInSeconds = Math.min(
      config.ACCESS_TOKEN_LIFETIME_SECONDS,
      expiresInSeconds
    );
    const accessTokenExpiresAt = new Date(
      Date.now() + accessExpiresInSeconds * 1000
    ).toISOString();

    return {
      accessToken: options.issueAccessToken === false
        ? ''
        : issueToken(session, accessExpiresInSeconds),
      refreshToken,
      accessTokenExpiresAt,
      dpopNonce,
      clientType,
      authentication,
      currentSessionId: sessionId,
      sessionDurationMinutes: policyEvaluation.effectiveDurationMinutes,
      sessionExpiresAt,
      user: {
        id: account.id,
        name: account.name,
        username: account.username,
        email: account.email
      },
      organization: {
        id: account.organizationId,
        name: account.organizationName,
        slug: account.slug,
        currency: account.currency,
        timezone: account.timezone,
        cashModuleEnabled: account.cashModuleEnabled === true,
        policies: {
          requireClientDocument: account.requireClientDocument,
          requireClientEmail: account.requireClientEmail,
          requireClientAddress: account.requireClientAddress,
          requireClientApproval: account.requireClientApproval,
          ownerAutoApproveClients: account.ownerAutoApproveClients,
          rejectedClientRetentionDays: account.rejectedClientRetentionDays,
          minimumLoanAmount: account.minimumLoanAmount,
          maximumLoanAmount: account.maximumLoanAmount,
          defaultInterestRate: account.defaultInterestRate,
          defaultPaymentFrequency: account.defaultPaymentFrequency,
          allowPrincipalPrepayments: account.allowPrincipalPrepayments,
          requireLoanApproval: account.requireLoanApproval,
          ownerAutoApproveLoans: account.ownerAutoApproveLoans,
          minimumLoanApprovals: account.minimumLoanApprovals,
          doubleApprovalAbove: account.doubleApprovalAbove,
          requireOwnerApprovalAbove: account.requireOwnerApprovalAbove,
          requireIdentityDocumentForDisbursement:
            account.requireIdentityDocumentForDisbursement,
          requireSignedContractForDisbursement:
            account.requireSignedContractForDisbursement,
          requireSignedContractCopyForDisbursement:
            account.requireSignedContractCopyForDisbursement,
          maxSessionDurationMinutes: account.maxSessionDurationMinutes,
          passwordMinimumLength: account.passwordMinimumLength,
          passwordRequireLowercase: account.passwordRequireLowercase,
          passwordRequireUppercase: account.passwordRequireUppercase,
          passwordRequireNumber: account.passwordRequireNumber,
          passwordRequireSpecial: account.passwordRequireSpecial,
          accessScheduleEnabled: account.accessScheduleEnabled,
          accessStartTime: account.accessStartTime,
          accessEndTime: account.accessEndTime,
          accessDays: account.accessDays,
          requireMfaForAllUsers: account.requireMfaForAllUsers
        }
      },
      membershipId: account.membershipId,
      role: account.role,
      roleId: account.roleId,
      roleCode: account.roleCode,
      roleName: account.roleName,
      roleIds: account.roleIds,
      isTenantOwner: account.isTenantOwner === true,
      assignedPortfolioScope: account.assignedPortfolioScope === true,
      permissions: account.permissions,
      authVersion: account.authVersion,
      requiresPasswordChange: account.requiresPasswordChange,
      subscription,
      mobileCapabilities: mobileCapabilitiesFor(
        account.permissions,
        subscription,
        config.DEPLOYMENT.subscriptionsEnabled
      ),
      deployment: {
        deploymentMode: config.DEPLOYMENT.deploymentMode,
        tenancyMode: config.DEPLOYMENT.tenancyMode,
        publicRegistrationEnabled: config.DEPLOYMENT.publicRegistrationEnabled,
        organizationSelectionEnabled: config.DEPLOYMENT.organizationSelectionEnabled,
        subscriptionsEnabled: config.DEPLOYMENT.subscriptionsEnabled
      }
    };
  });
}

export async function createLoginSession(
  userId: string,
  tenantId: string,
  method: string,
  dpopPublicJwk: DpopPublicJwk,
  deviceName?: string | null,
  mfaVerifiedAt?: Date | null,
  clientType?: 'web' | 'mobile',
  authMethod?: 'PASSWORD_TOTP' | 'PASSWORD_RECOVERY_CODE'
) {
  try {
    return await createSession(userId, tenantId, {
      dpopPublicJwk,
      deviceName,
      mfaVerifiedAt,
      authMethod: authMethod ?? 'PASSWORD',
      clientType
    });
  } catch (error) {
    if (error instanceof AccessScheduleError) {
      try {
        await recordAuthEvent(
          tenantId,
          userId,
          'LOGIN_FAILED',
          {
            reason: 'OUTSIDE_ACCESS_SCHEDULE',
            method,
            ...error.details
          }
        );
      } catch (auditError) {
        const message = auditError instanceof Error
          ? auditError.message
          : 'Error desconocido';
        console.error(`No se pudo registrar el bloqueo por horario: ${message}`);
      }
    }
    throw error;
  }
}
