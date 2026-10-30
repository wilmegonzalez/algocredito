import type { RequestHandler } from 'express';
import { z } from 'zod';

import {
  revokeAuthSessionRecord,
  revokeOtherAuthSessions,
  revokeUserTenantSessions
} from '../../modules/auth/auth-session.service.js';
import {
  clearSessionCookie,
  recordAuthEvent
} from '../auth/auth-flow.service.js';
import type {
  AuthenticatedRequest
} from '../../shared/types.js';
import { audit } from '../../shared/utils.js';
import { sessionsRepository as repository } from './sessions.repository.js';

export const getSessions: RequestHandler = async (req, res, next) => {
  try {
    const auth = (req as AuthenticatedRequest).auth;
    const sessions = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT id,
                  issued_at AS "issuedAt",
                  expires_at AS "expiresAt",
                  last_seen_at AS "lastSeenAt",
                  host(ip_address) AS "ipAddress",
                  host(last_ip_address) AS "lastIpAddress",
                  user_agent AS "userAgent",
                  device_name AS "deviceName",
                  (key_thumbprint IS NOT NULL AND public_jwk IS NOT NULL) AS "keyBound",
                  'ACTIVE'::text AS status,
                  (id = $3::uuid) AS "isCurrent"
           FROM auth_sessions
           WHERE tenant_id = $1
             AND user_id = $2
             AND auth_version = $4
             AND revoked_at IS NULL
             AND expires_at > CURRENT_TIMESTAMP
           ORDER BY (id = $3::uuid) DESC, last_seen_at DESC`,
        [auth.tenantId, auth.userId, auth.sessionId, auth.authVersion]
      );
      return result.rows;
    });
    res.json(sessions);
  } catch (error) {
    next(error);
  }
};

export const postSessionsRevokeOthers: RequestHandler = async (req, res, next) => {
  try {
    const auth = (req as AuthenticatedRequest).auth;
    const revokedCount = await revokeOtherAuthSessions(
      auth.tenantId,
      auth.userId,
      auth.sessionId,
      'USER_REVOKED_OTHERS'
    );
    await recordAuthEvent(
      auth.tenantId,
      auth.userId,
      'OTHER_SESSIONS_REVOKED',
      { revokedCount }
    );
    res.json({ revokedCount });
  } catch (error) {
    next(error);
  }
};

export const postSessionsRevokeAll: RequestHandler = async (req, res, next) => {
  try {
    const auth = (req as AuthenticatedRequest).auth;
    const revokedCount = await revokeUserTenantSessions(
      auth.tenantId,
      auth.userId,
      'USER_REVOKED_ALL'
    );
    await recordAuthEvent(
      auth.tenantId,
      auth.userId,
      'ALL_SESSIONS_REVOKED',
      { revokedCount }
    );
    clearSessionCookie(res);
    res.json({ revokedCount });
  } catch (error) {
    next(error);
  }
};

export const deleteSessionsBySessionId: RequestHandler = async (req, res, next) => {
  try {
    const auth = (req as AuthenticatedRequest).auth;
    const sessionId = z.string().guid('Invalid uuid').parse(req.params.sessionId);
    const revoked = await repository.withTenant(auth.tenantId, async (client) => {
      const changed = await revokeAuthSessionRecord(
        client,
        sessionId,
        sessionId === auth.sessionId ? 'USER_LOGOUT' : 'USER_REVOKED',
        auth.userId
      );
      if (!changed) return false;
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'SESSION_REVOKED',
        'auth_session',
        sessionId,
        { revokedCurrent: sessionId === auth.sessionId }
      );
      return true;
    });
    if (!revoked) {
      res.status(404).json({ message: 'La sesión ya no está activa.' });
      return;
    }
    const revokedCurrent = sessionId === auth.sessionId;
    if (revokedCurrent) clearSessionCookie(res);
    res.json({ revokedCurrent });
  } catch (error) {
    next(error);
  }
};

export const getAdminUsersByUserIdSessions: RequestHandler = async (req, res, next) => {
  try {
    const auth = (req as AuthenticatedRequest).auth;
    const userId = z.string().guid('Invalid uuid').parse(req.params.userId);
    const sessions = await repository.withTenant(auth.tenantId, async (client) => {
      const membership = await client.query(
        `SELECT 1
           FROM memberships
           WHERE tenant_id = $1 AND user_id = $2 AND is_active = true`,
        [auth.tenantId, userId]
      );
      if (!membership.rowCount) return null;
      const result = await client.query(
        `SELECT id,
                  issued_at AS "issuedAt",
                  expires_at AS "expiresAt",
                  last_seen_at AS "lastSeenAt",
                  host(ip_address) AS "ipAddress",
                  host(last_ip_address) AS "lastIpAddress",
                  user_agent AS "userAgent",
                  device_name AS "deviceName",
                  (key_thumbprint IS NOT NULL AND public_jwk IS NOT NULL) AS "keyBound",
                  CASE
                    WHEN revoked_at IS NOT NULL THEN 'REVOKED'
                    WHEN expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED'
                    ELSE 'ACTIVE'
                  END AS status,
                  (id = $3::uuid) AS "isCurrent"
           FROM auth_sessions
           WHERE tenant_id = $1 AND user_id = $2
           ORDER BY issued_at DESC
           LIMIT 100`,
        [auth.tenantId, userId, auth.sessionId]
      );
      return result.rows;
    });
    if (!sessions) {
      res.status(404).json({ message: 'El usuario no pertenece a esta empresa.' });
      return;
    }
    res.json(sessions);
  } catch (error) {
    next(error);
  }
};

export const deleteAdminUsersByUserIdSessionsBySessionId: RequestHandler = async (req, res, next) => {
  try {
    const auth = (req as AuthenticatedRequest).auth;
    const userId = z.string().guid('Invalid uuid').parse(req.params.userId);
    const sessionId = z.string().guid('Invalid uuid').parse(req.params.sessionId);
    const revoked = await repository.withTenant(auth.tenantId, async (client) => {
      const changed = await client.query(
        `UPDATE auth_sessions
           SET revoked_at = CURRENT_TIMESTAMP,
               revoked_reason = 'OWNER_REVOKED'
           WHERE tenant_id = $1
             AND user_id = $2
             AND id = $3
             AND revoked_at IS NULL
           RETURNING id`,
        [auth.tenantId, userId, sessionId]
      );
      if (!changed.rowCount) return false;
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'USER_SESSION_REVOKED_BY_OWNER',
        'auth_session',
        sessionId,
        { userId }
      );
      return true;
    });
    if (!revoked) {
      res.status(404).json({ message: 'La sesión ya no existe o no pertenece a esta empresa.' });
      return;
    }
    res.json({ revoked: true });
  } catch (error) {
    next(error);
  }
};
