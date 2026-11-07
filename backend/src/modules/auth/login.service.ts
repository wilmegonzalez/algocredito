import bcrypt from 'bcryptjs';
import { finishPasskeyLogin } from '../passkeys/passkeys.login.js';
import type { RequestHandler } from 'express';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import { config } from '../../core/config/environment.js';
import {
  jwkThumbprint
} from '../../modules/auth/dpop.service.js';
import {
  createLoginSession,
  DUMMY_PASSWORD_HASH,
  issueSelectionToken,
  organizationOptions,
  recordAuthEvent,
  requireInitialDpop,
  sendSession
} from './auth-flow.service.js';
import { authRepository as repository } from './auth.repository.js';
import {
  loginSchema,
  selectOrganizationSchema
} from './auth.schemas.js';
import { beginMfaLogin } from '../mfa/mfa.service.js';
import { failedLoginThrottle } from './login-throttle.js';

export const postLogin: RequestHandler = async (req, res, next) => {
  try {
    const data = loginSchema.parse(req.body);
    requireInitialDpop(req, data.dpopPublicJwk);
    const retryAfter = failedLoginThrottle.retryAfterSeconds(data.identifier);
    if (retryAfter) {
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ message: 'Demasiadas solicitudes. Espera un momento e intenta nuevamente.' });
      return;
    }
    const result = await repository.query(
      `SELECT id, name, username, email, password_hash, is_active, auth_version
       FROM users
       WHERE lower(btrim(email)) = $1
          OR lower(btrim(username)) = $1
       LIMIT 1`,
      [data.identifier]
    );
    const user = result.rows[0];
    const passwordMatches = await bcrypt.compare(
      data.password,
      user?.password_hash ?? DUMMY_PASSWORD_HASH
    );
    if (!user || !user.is_active || !passwordMatches) {
      failedLoginThrottle.recordFailure(data.identifier);
      if (user) {
        const organizations = await organizationOptions(user.id);
        for (const organization of organizations) {
          try {
            await recordAuthEvent(
              organization.id,
              user.id,
              'LOGIN_FAILED',
              { reason: user.is_active ? 'INVALID_CREDENTIALS' : 'INACTIVE_USER' }
            );
          } catch (auditError) {
            const message = auditError instanceof Error
              ? auditError.message
              : 'Error desconocido';
            console.error(`No se pudo registrar el intento de acceso: ${message}`);
          }
        }
      }
      res.status(401).json({ message: 'Credenciales inválidas.' });
      return;
    }
    failedLoginThrottle.clear(data.identifier);

    const organizations = await organizationOptions(user.id);
    if (!organizations.length) {
      res.status(403).json({ message: 'Tu cuenta no tiene acceso a ninguna empresa activa.' });
      return;
    }
    if (organizations.length === 1) {
      const mfaChallenge = await beginMfaLogin(
        user.id,
        organizations[0]!.id,
        data.dpopPublicJwk,
        data.deviceName,
        data.clientType
      );
      if (mfaChallenge) {
        res.json(mfaChallenge);
        return;
      }
      const session = await createLoginSession(
        user.id,
        organizations[0]!.id,
        'PASSWORD',
        data.dpopPublicJwk,
        data.deviceName,
        undefined,
        data.clientType
      );
      if (!session) {
        res.status(403).json({ message: 'Tu acceso a esa empresa ya no está activo.' });
        return;
      }
      await recordAuthEvent(
        organizations[0]!.id,
        user.id,
        'LOGIN_SUCCESS',
        {
          method: 'PASSWORD',
          deviceName: data.deviceName?.trim().slice(0, 160) || null
        }
      );
      sendSession(res, session);
      return;
    }

    res.json({
      requiresOrganizationSelection: true,
      selectionToken: issueSelectionToken(
        user.id,
        user.email,
        user.auth_version,
        jwkThumbprint(data.dpopPublicJwk)
      ),
      user: {
        id: user.id,
        name: user.name,
        username: user.username,
        email: user.email
      },
      organizations
    });
  } catch (error) {
    next(error);
  }
};

export const postSelectOrganization: RequestHandler = async (req, res, next) => {
  try {
    if (!config.DEPLOYMENT.organizationSelectionEnabled) {
      res.status(404).json({
        code: 'ORGANIZATION_SELECTION_DISABLED',
        message: 'Esta instalación utiliza una sola empresa.'
      });
      return;
    }
    const data = selectOrganizationSchema.parse(req.body);
    requireInitialDpop(req, data.dpopPublicJwk);
    const payload = jwt.verify(data.selectionToken, config.JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: config.JWT_ISSUER,
      audience: config.JWT_AUDIENCE
    }) as JwtPayload;
    if (
      payload.purpose !== 'tenant-selection'
      || typeof payload.userId !== 'string'
      || typeof payload.authVersion !== 'number'
      || typeof payload.cnf !== 'object'
      || payload.cnf === null
      || (payload.cnf as { jkt?: unknown; }).jkt !== jwkThumbprint(data.dpopPublicJwk)
    ) {
      res.status(401).json({ message: 'La selección de empresa ya no es válida.' });
      return;
    }
    const currentUser = await repository.query(
      `SELECT 1 FROM users
       WHERE id = $1 AND is_active = true AND auth_version = $2`,
      [payload.userId, payload.authVersion]
    );
    if (!currentUser.rowCount) {
      res.status(401).json({ message: 'La selección de empresa ya no es válida.' });
      return;
    }
    if (typeof payload.passkeyTicketId === 'string') {
      const session = await finishPasskeyLogin(payload.userId, data.tenantId, payload.passkeyTicketId,
        data.dpopPublicJwk, data.deviceName);
      sendSession(res, session);
      return;
    }
    const mfaChallenge = await beginMfaLogin(
      payload.userId,
      data.tenantId,
      data.dpopPublicJwk,
      data.deviceName,
      data.clientType
    );
    if (mfaChallenge) {
      res.json(mfaChallenge);
      return;
    }
    const finalSession = await createLoginSession(
      payload.userId,
      data.tenantId,
      'PASSWORD_AND_ORGANIZATION_SELECTION',
      data.dpopPublicJwk,
      data.deviceName,
      undefined,
      data.clientType
    );
    if (!finalSession) {
      res.status(403).json({ message: 'No tienes acceso a la empresa seleccionada.' });
      return;
    }
    await recordAuthEvent(
      data.tenantId,
      payload.userId,
      'LOGIN_SUCCESS',
      {
        method: 'PASSWORD_AND_ORGANIZATION_SELECTION',
        deviceName: data.deviceName?.trim().slice(0, 160) || null
      }
    );
    sendSession(res, finalSession);
  } catch (error) {
    if (error instanceof jwt.JsonWebTokenError || error instanceof jwt.TokenExpiredError) {
      res.status(401).json({ message: 'La selección de empresa venció. Inicia sesión nuevamente.' });
      return;
    }
    next(error);
  }
};
