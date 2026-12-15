import { runWithClientActor } from './client-access.js';
import { databaseGuardMessage } from '../http/database-guard-catalog.js';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import {
  AUTH_SESSION_ID_PATTERN,
  revokeAuthSession
} from '../../modules/auth/auth-session.service.js';
import {
  canonicalRequestUri,
  DpopValidationError,
  reserveDpopProof,
  verifyDpopProof
} from '../../modules/auth/dpop.service.js';
import { resolveMembershipAccessPolicy } from '../../modules/schedules/access-policy.service.js';
import { activeAuthorizedBranchContext } from '../../modules/branches/branches.repository.js';
import type { AuthenticatedRequest, SessionUser } from '../../shared/types.js';
import { audit } from '../../shared/utils.js';
import { config } from '../config/environment.js';
import { setRequestClientType } from '../http/request-context.js';
import { withTenant } from '../database/database.js';
import { grantsPermission } from './permissions.js';

function clearSessionCookie(res: Response): void {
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

const LAST_SEEN_INTERVAL_MS = 60_000;
const PROOF_SWEEP_INTERVAL_MS = 60_000;
let lastProofSweepAt = 0;

/**
 * Motivos por los que una sesión que existe en la base deja de valer. Se
 * decide con la fila ya leída, sin más consultas; quien llama revoca y
 * responde. El orden es el de siempre: MFA, versión de credenciales, clave
 * DPoP vinculada.
 */
function decideSession(
  auth: SessionUser,
  membership: {
    requireMfaForAllUsers: boolean; mfaEnabled: boolean; mfaVerifiedAt: string | null;
    authVersion: number; sessionAuthVersion: number; keyThumbprint: string;
  }
): { reason: string; body: Record<string, unknown> } | null {
  if ((membership.requireMfaForAllUsers || membership.mfaEnabled) && !membership.mfaVerifiedAt) {
    return {
      reason: 'MFA_REQUIRED',
      body: {
        code: 'MFA_REQUIRED',
        message: 'Debes completar la autenticación multifactor para iniciar una nueva sesión.'
      }
    };
  }
  if (
    !auth.authVersion
    || auth.authVersion !== membership.authVersion
    || membership.sessionAuthVersion !== membership.authVersion
  ) {
    return {
      reason: 'AUTH_VERSION_CHANGED',
      body: { message: 'Tu sesión fue invalidada. Inicia sesión nuevamente.' }
    };
  }
  if (auth.cnf.jkt !== membership.keyThumbprint) {
    return {
      reason: 'DPOP_TOKEN_BINDING_MISMATCH',
      body: {
        code: 'DPOP_TOKEN_BINDING_MISMATCH',
        message: 'El access token no pertenece a la clave vinculada con esta sesión.'
      }
    };
  }
  return null;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authorization = req.headers.authorization;
  const token = authorization?.match(/^DPoP\s+(.+)$/)?.[1];
  if (!token) {
    res.status(401).json({
      code: 'ACCESS_TOKEN_REQUIRED',
      message: 'Debes iniciar sesión con una credencial vinculada al dispositivo.'
    });
    return;
  }

  let verifiedAuth: SessionUser | null = null;
  try {
    let auth: SessionUser | null = null;
    let verificationError: unknown;
    for (const secret of [
      config.JWT_SECRET,
      ...(config.JWT_SECRET_PREVIOUS ? [config.JWT_SECRET_PREVIOUS] : [])
    ]) {
      try {
        auth = jwt.verify(token, secret, {
          algorithms: ['HS256'],
          issuer: config.JWT_ISSUER,
          audience: config.JWT_AUDIENCE
        }) as SessionUser;
        break;
      } catch (error) {
        verificationError = error;
      }
    }
    if (!auth) throw verificationError;
    verifiedAuth = auth;
    if (
      !auth.membershipId
      || !auth.tenantId
      || !auth.userId
      || !auth.sessionId
      || !AUTH_SESSION_ID_PATTERN.test(auth.sessionId)
      || auth.jti !== auth.sessionId
      || !auth.cnf?.jkt
    ) {
      clearSessionCookie(res);
      res.status(401).json({ message: 'La sesión no contiene una empresa válida.' });
      return;
    }
    if (
      config.DEPLOYMENT.tenancyMode === 'SINGLE_TENANT'
      && auth.tenantId !== config.DEPLOYMENT.singleTenantId
    ) {
      clearSessionCookie(res);
      res.status(401).json({
        code: 'INVALID_DEPLOYMENT_TENANT',
        message: 'La sesión no pertenece a la empresa configurada.'
      });
      return;
    }
    /*
     * Una sola transacción para todo lo que la sesión necesita de la base:
     * la membresía, la reserva de la prueba DPoP, la política de horario y
     * las sucursales autorizadas. Antes eran cuatro transacciones (cada una
     * con su BEGIN, su contexto y su COMMIT) y cada petición autenticada
     * costaba 25 sentencias antes de llegar al controlador; medido con carga,
     * un GET trivial hacía 27 consultas. Ahora son 7. Nada cambia en qué se
     * comprueba ni en qué orden.
     */
    const context = await withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT m.role, m.role_id AS "roleId", r.code AS "roleCode",
                r.name AS "roleName",
                ARRAY(SELECT link.role_id FROM membership_roles link
                  WHERE (link.tenant_id,link.membership_id)=(m.tenant_id,m.id) ORDER BY link.role_id) AS "roleIds",
                membership_is_owner_237(m.tenant_id,m.id) AS "isTenantOwner",
                m.assigned_portfolio_scope AS "assignedPortfolioScope",
                -- Permisos efectivos: la unión de todos los roles del usuario
                -- (un usuario puede tener varios a la vez). El rol principal
                -- sigue siendo el que identifica la sesión.
                membership_effective_permissions_058(m.tenant_id, m.id) AS permissions,
                u.email,
                u.auth_version AS "authVersion",
                u.must_change_password AS "requiresPasswordChange",
                m.preferred_session_duration_minutes AS "preferredSessionDurationMinutes",
                o.max_session_duration_minutes AS "maxSessionDurationMinutes",
                o.timezone,
                o.access_schedule_enabled AS "accessScheduleEnabled",
                to_char(o.access_start_time, 'HH24:MI') AS "accessStartTime",
                to_char(o.access_end_time, 'HH24:MI') AS "accessEndTime",
                o.access_days AS "accessDays",
                o.require_mfa_for_all_users AS "requireMfaForAllUsers",
                m.mfa_enabled AS "mfaEnabled",
                s.auth_version AS "sessionAuthVersion",
                s.client_type AS "sessionClientType",
                s.issued_at AS "sessionIssuedAt",
                s.expires_at AS "sessionExpiresAt",
                s.key_thumbprint AS "keyThumbprint",
                s.public_jwk AS "publicJwk",
                s.dpop_nonce AS "dpopNonce",
                s.mfa_verified_at AS "mfaVerifiedAt",
                s.last_seen_at AS "sessionLastSeenAt"
         FROM memberships m
         JOIN roles r ON r.id = m.role_id AND r.tenant_id = m.tenant_id
         JOIN users u ON u.id = m.user_id
         JOIN organizations o ON o.id = m.tenant_id
         JOIN auth_sessions s
           ON s.id = $4::uuid
          AND s.tenant_id = m.tenant_id
          AND s.membership_id = m.id
          AND s.user_id = m.user_id
         WHERE m.id = $1 AND m.user_id = $2 AND m.tenant_id = $3
           AND m.is_active = true AND u.is_active = true AND o.is_active = true
           AND s.revoked_at IS NULL
           AND s.expires_at > CURRENT_TIMESTAMP`,
        [auth.membershipId, auth.userId, auth.tenantId, auth.sessionId]
      );
      const membership = result.rows[0];
      if (!membership) return { kind: 'missing' as const };
      const decision = decideSession(auth, membership);
      if (decision) return { kind: 'rejected' as const, membership, decision };
      res.setHeader('DPoP-Nonce', membership.dpopNonce);
      const proof = verifyDpopProof({
        proof: req.get('DPoP'),
        method: req.method,
        uri: canonicalRequestUri(req),
        expectedThumbprint: membership.keyThumbprint,
        expectedPublicJwk: membership.publicJwk,
        accessToken: token,
        nonce: membership.dpopNonce,
        maxAgeSeconds: config.DPOP_PROOF_MAX_AGE_SECONDS
      });
      const reserved = await reserveDpopProof(client, {
        tenantId: auth.tenantId,
        sessionId: auth.sessionId,
        jti: proof.jti,
        issuedAt: proof.issuedAt,
        maxAgeSeconds: config.DPOP_PROOF_MAX_AGE_SECONDS
      });
      if (!reserved) {
        await audit(
          client,
          auth.tenantId,
          auth.userId,
          'DPOP_REPLAY_DETECTED',
          'auth_session',
          auth.sessionId,
          {
            jti: proof.jti,
            method: req.method,
            uri: canonicalRequestUri(req)
          }
        );
        return { kind: 'replay' as const };
      }
      /*
       * «Visto por última vez» se escribe como mucho una vez por minuto por
       * sesión: escribirlo en cada petición dejaba una versión muerta de la
       * fila de sesión por cada llamada y WAL por cada lectura.
       */
      const lastSeen = membership.sessionLastSeenAt ? new Date(membership.sessionLastSeenAt).getTime() : 0;
      if (!Number.isFinite(lastSeen) || Date.now() - lastSeen > LAST_SEEN_INTERVAL_MS) {
        await client.query(
          `UPDATE auth_sessions
           SET last_seen_at = CURRENT_TIMESTAMP,
               last_ip_address = NULLIF($3, '')::inet
           WHERE tenant_id = $1 AND id = $2`,
          [
            auth.tenantId,
            auth.sessionId,
            req.ip?.replace(/^::ffff:/, '') ?? null
          ]
        );
      }
      // Las pruebas caducadas se barren de vez en cuando, no en cada petición.
      if (Date.now() - lastProofSweepAt > PROOF_SWEEP_INTERVAL_MS) {
        lastProofSweepAt = Date.now();
        await client.query(
          `DELETE FROM dpop_proofs
           WHERE tenant_id = $1 AND expires_at < CURRENT_TIMESTAMP`,
          [auth.tenantId]
        );
      }
      const accessPolicy = await resolveMembershipAccessPolicy(client, {
        tenantId: auth.tenantId,
        membershipId: auth.membershipId,
        userId: auth.userId
      });
      // Sucursales autorizadas, para que el contexto de sucursal no vuelva a la base.
      const branchRows = await activeAuthorizedBranchContext(client, {
        tenantId: auth.tenantId,
        userId: auth.userId,
        viewAll: grantsPermission(membership.permissions ?? [], 'branches.view-all')
      });
      return { kind: 'ok' as const, membership, accessPolicy, branchRows };
    });
    if (context.kind === 'rejected') {
      await revokeAuthSession(auth.tenantId, auth.sessionId, context.decision.reason, auth.userId);
      clearSessionCookie(res);
      res.status(401).json(context.decision.body);
      return;
    }
    const membership = context.kind === 'ok' ? context.membership : null;
    if (!membership) {
      clearSessionCookie(res);
      res.status(401).json({
        code: 'SESSION_REVOKED',
        message: 'La sesión fue cerrada, venció o ya no tiene acceso a esta empresa.'
      });
      return;
    }
    if (context.kind === 'replay') {
      res.status(401).json({
        code: 'DPOP_REPLAY_DETECTED',
        message: 'Esta prueba criptográfica ya fue utilizada.'
      });
      return;
    }
    const accessPolicy = context.accessPolicy;
    if (!accessPolicy) {
      clearSessionCookie(res);
      res.status(401).json({ message: 'La política de acceso de la sesión ya no es válida.' });
      return;
    }
    res.locals.authorizedBranches = context.branchRows;
    const { policy, evaluation: policyEvaluation } = accessPolicy;
    if (!policyEvaluation.allowed) {
      try {
        await withTenant(auth.tenantId, async (client) => {
          await audit(
            client,
            auth.tenantId,
            auth.userId,
            'ACCESS_BLOCKED_BY_SCHEDULE',
            'membership',
            auth.membershipId,
            {
              policySource: accessPolicy.source,
              scheduleId: accessPolicy.scheduleId,
              scheduleName: accessPolicy.scheduleName,
              exceptionId: accessPolicy.exceptionId,
              exceptionName: accessPolicy.exceptionName,
              timezone: policy.timezone,
              localWeekday: policyEvaluation.localWeekday,
              localTime: policyEvaluation.localTime
            }
          );
        });
      } catch (auditError) {
        console.error('No se pudo auditar el bloqueo por horario.', auditError);
      }
      await revokeAuthSession(
        auth.tenantId,
        auth.sessionId,
        'ACCESS_SCHEDULE_ENDED',
        auth.userId
      );
      clearSessionCookie(res);
      res.status(401).json({
        code: 'ACCESS_SCHEDULE_ENDED',
        message: `Tu horario de acceso terminó. Podrás volver a ingresar dentro del horario ${policy.accessStartTime.slice(0, 5)}–${policy.accessEndTime.slice(0, 5)} (${policy.timezone}).`,
        details: {
          timezone: policy.timezone,
          accessStartTime: policy.accessStartTime.slice(0, 5),
          accessEndTime: policy.accessEndTime.slice(0, 5),
          accessDays: policy.accessDays
        }
      });
      return;
    }
    const issuedAt = new Date(membership.sessionIssuedAt).getTime();
    const effectiveExpiry = Number.isFinite(issuedAt)
      ? issuedAt + policyEvaluation.effectiveDurationMinutes * 60_000
      : 0;
    if (!effectiveExpiry || Date.now() >= effectiveExpiry) {
      await revokeAuthSession(
        auth.tenantId,
        auth.sessionId,
        'SESSION_DURATION_EXCEEDED',
        auth.userId
      );
      clearSessionCookie(res);
      res.status(401).json({
        code: 'SESSION_DURATION_EXCEEDED',
        message: 'Tu sesión alcanzó la duración permitida. Inicia sesión nuevamente.'
      });
      return;
    }
    // The persisted DPoP-bound session is authoritative, including after refresh.
    const clientType = membership.sessionClientType === 'mobile' ? 'mobile' : 'web';
    setRequestClientType(clientType, req.method);
    (req as AuthenticatedRequest).auth = {
      ...auth,
      clientType,
      role: membership.role,
      roleId: membership.roleId,
      roleCode: membership.roleCode,
      roleName: membership.roleName,
      roleIds: membership.roleIds,
      isTenantOwner: membership.isTenantOwner === true,
      assignedPortfolioScope: membership.assignedPortfolioScope === true,
      permissions: membership.permissions,
      authVersion: membership.authVersion,
      requiresPasswordChange: membership.requiresPasswordChange,
      email: membership.email,
      sessionDurationMinutes: policyEvaluation.effectiveDurationMinutes,
      dpopPublicJwk: membership.publicJwk
    };
    runWithClientActor((req as AuthenticatedRequest).auth, next);
  } catch (error) {
    if (error instanceof DpopValidationError) {
      if (verifiedAuth) {
        try {
          await withTenant(verifiedAuth.tenantId, (client) =>
            audit(
              client,
              verifiedAuth!.tenantId,
              verifiedAuth!.userId,
              'DPOP_PROOF_REJECTED',
              'auth_session',
              verifiedAuth!.sessionId,
              { code: error.code, method: req.method }
            )
          );
        } catch {
          // La respuesta de seguridad no debe depender de la auditoría.
        }
      }
      res.status(error.status).json({
        code: error.code,
        message: error.message
      });
      return;
    }
    if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
      clearSessionCookie(res);
      res.status(401).json({ message: 'Tu sesión venció o no es válida.' });
      return;
    }
    next(error);
  }
}

export function requirePasswordChangeResolved(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const auth = (req as AuthenticatedRequest).auth;
  if (auth.requiresPasswordChange) {
    res.status(403).json({
      code: 'PASSWORD_CHANGE_REQUIRED',
      message: 'Debes cambiar tu contraseña temporal antes de continuar.'
    });
    return;
  }
  next();
}

export function allowTenantOwner(req: Request, res: Response, next: NextFunction): void {
  const auth = (req as AuthenticatedRequest).auth;
  if (auth.isTenantOwner !== true) {
    res.status(403).json({ message: 'Esta acción requiere la titularidad de la empresa.' });
    return;
  }
  next();
}

export function hasPermission(auth: SessionUser, permission: string): boolean {
  return grantsPermission(auth.permissions, permission);
}

/** Corporate-only setup routes can reject the channel before parsing or storing evidence. */
export function requireBusinessWeb(req: Request, res: Response, next: NextFunction): void {
  if ((req as AuthenticatedRequest).auth.clientType === 'mobile') {
    res.status(403).json({
      code: 'BUSINESS_MOBILE_READ_ONLY',
      message: databaseGuardMessage('BUSINESS_MOBILE_READ_ONLY')
    });
    return;
  }
  next();
}

export function allowPermission(permission: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const auth = (req as AuthenticatedRequest).auth;
    if (!hasPermission(auth, permission)) {
      // El código y el permiso exigido permiten al cliente explicar qué falta
      // (y a un administrador, qué conceder). No expone nada más.
      res.status(403).json({
        code: 'PERMISSION_DENIED',
        message: 'No tienes permiso para realizar esta acción.',
        details: { permissions: [permission] }
      });
      return;
    }
    next();
  };
}

export function allowAnyPermission(...permissions: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const auth = (req as AuthenticatedRequest).auth;
    if (!permissions.some((permission) => hasPermission(auth, permission))) {
      res.status(403).json({
        code: 'PERMISSION_DENIED',
        message: 'No tienes permiso para realizar esta acción.',
        details: { permissions }
      });
      return;
    }
    next();
  };
}
