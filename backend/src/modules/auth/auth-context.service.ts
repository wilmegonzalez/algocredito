import type { RequestHandler } from 'express';
import {
  revokeAuthSession,
  revokeAuthSessionRecord
} from '../../modules/auth/auth-session.service.js';
import {
  clearSessionCookie,
  createSession,
  organizationOptions,
  recordAuthEvent,
  sendSession
} from './auth-flow.service.js';
import type {
  AuthenticatedRequest
} from '../../shared/types.js';
import { audit } from '../../shared/utils.js';
import { authRepository as repository } from './auth.repository.js';
import {
  switchOrganizationSchema
} from './auth.schemas.js';
import { beginMfaLogin } from '../mfa/mfa.service.js';
import { config } from '../../core/config/environment.js';

export const getOrganizations: RequestHandler = async (req, res, next) => {
  try {
    const auth = (req as AuthenticatedRequest).auth;
    res.json(await organizationOptions(auth.userId));
  } catch (error) {
    next(error);
  }
};

export const getSession: RequestHandler = async (req, res, next) => {
  try {
    const auth = (req as AuthenticatedRequest).auth;
    const session = await createSession(
      auth.userId,
      auth.tenantId,
      {
        issue: false,
        issueAccessToken: false,
        existingSessionId: auth.sessionId
      }
    );
    if (!session) {
      res.status(401).json({ message: 'Tu sesión ya no tiene acceso a esta empresa.' });
      return;
    }
    const {
      accessToken: _accessToken,
      refreshToken: _refreshToken,
      ...publicSession
    } = session;
    res.json({
      ...publicSession,
      sessionDurationMinutes: auth.sessionDurationMinutes,
      sessionExpiresAt: auth.exp
        ? new Date(auth.exp * 1000).toISOString()
        : publicSession.sessionExpiresAt
    });
  } catch (error) {
    next(error);
  }
};

export const postSwitchOrganization: RequestHandler = async (req, res, next) => {
  try {
    if (!config.DEPLOYMENT.organizationSelectionEnabled) {
      res.status(404).json({
        code: 'ORGANIZATION_SELECTION_DISABLED',
        message: 'Esta instalación utiliza una sola empresa.'
      });
      return;
    }
    const auth = (req as AuthenticatedRequest).auth;
    const data = switchOrganizationSchema.parse(req.body);
    if (!auth.dpopPublicJwk) {
      res.status(401).json({
        code: 'DPOP_KEY_REQUIRED',
        message: 'La sesión no contiene una clave DPoP válida.'
      });
      return;
    }
    const mfaChallenge = await beginMfaLogin(
      auth.userId,
      data.tenantId,
      auth.dpopPublicJwk,
      req.get('user-agent')?.slice(0, 160),
      auth.clientType
    );
    if (mfaChallenge) {
      res.json(mfaChallenge);
      return;
    }
    const session = await createSession(auth.userId, data.tenantId, {
      dpopPublicJwk: auth.dpopPublicJwk,
      deviceName: req.get('user-agent')?.slice(0, 160),
      clientType: auth.clientType
    });
    if (!session) {
      res.status(403).json({ message: 'No tienes acceso a la empresa seleccionada.' });
      return;
    }
    await recordAuthEvent(
      data.tenantId,
      auth.userId,
      'ORGANIZATION_SWITCHED',
      { previousTenantId: auth.tenantId }
    );
    await revokeAuthSession(
      auth.tenantId,
      auth.sessionId,
      'ORGANIZATION_SWITCHED',
      auth.userId
    );
    sendSession(res, session);
  } catch (error) {
    next(error);
  }
};

export const postLogout: RequestHandler = async (req, res, next) => {
  try {
    const auth = (req as AuthenticatedRequest).auth;
    await repository.withTenant(auth.tenantId, async (client) => {
      await revokeAuthSessionRecord(
        client,
        auth.sessionId,
        'USER_LOGOUT',
        auth.userId
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOGOUT',
        'auth_session',
        auth.sessionId
      );
    });
    clearSessionCookie(res);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
};
