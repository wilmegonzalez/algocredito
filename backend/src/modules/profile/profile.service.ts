import bcrypt from 'bcryptjs';
import type { RequestHandler } from 'express';

import {
  createSession,
  profileFor,
  sendSession
} from '../auth/auth-flow.service.js';
import type {
  AuthenticatedRequest
} from '../../shared/types.js';
import { audit } from '../../shared/utils.js';
import { profileRepository as repository } from './profile.repository.js';
import {
  changePasswordSchema,
  sessionPreferenceSchema
} from './profile.schemas.js';
import {
  passwordPolicyMessage,
  tenantPasswordPolicy
} from '../../core/security/password-policy.js';

export const getProfile: RequestHandler = async (req, res, next) => {
  try {
    const auth = (req as AuthenticatedRequest).auth;
    const profile = await profileFor(auth.userId, auth.tenantId);
    if (!profile) {
      res.status(404).json({ message: 'No pudimos encontrar tu perfil.' });
      return;
    }
    res.json(profile);
  } catch (error) {
    next(error);
  }
};

/*
 * El nombre, el correo y el usuario no se editan desde el perfil propio.
 *
 * Son datos institucionales: identifican a la persona dentro de la empresa, y
 * aparecen firmando préstamos, recibos y cada línea de la auditoría. Dejar que
 * cada quien los cambie permite que un usuario reemplace la identidad con la
 * que operó por otra, y ninguna de las dos vuelve a corresponder con lo que
 * quedó registrado.
 *
 * Los administra quien tenga `team.manage`, desde Usuarios, con su propio rastro
 * de auditoría. Lo que sí es del usuario —su contraseña, su MFA, la duración de
 * su sesión y sus dispositivos— se sigue administrando aquí.
 *
 * El endpoint se retiró entero en vez de dejarlo rechazando: una ruta que
 * acepta cuerpo y responde 403 invita a seguir intentándolo, y deja la puerta
 * puesta para que alguien la vuelva a abrir sin recordar por qué se cerró.
 */

export const patchProfileSessionPreference: RequestHandler = async (req, res, next) => {
  try {
    const auth = (req as AuthenticatedRequest).auth;
    const data = sessionPreferenceSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const organization = await client.query(
        `SELECT max_session_duration_minutes AS "maxSessionDurationMinutes"
           FROM organizations
           WHERE id = $1 AND is_active = true
           FOR UPDATE`,
        [auth.tenantId]
      );
      const maximum = organization.rows[0]?.maxSessionDurationMinutes;
      if (!maximum) return { error: 'NOT_FOUND' } as const;
      if (data.sessionDurationMinutes > maximum) {
        return { error: 'ABOVE_MAXIMUM', maximum } as const;
      }

      const updated = await client.query(
        `UPDATE memberships
           SET preferred_session_duration_minutes = $4
           WHERE id = $1 AND user_id = $2 AND tenant_id = $3 AND is_active = true
           RETURNING preferred_session_duration_minutes AS "sessionDurationMinutes"`,
        [
          auth.membershipId,
          auth.userId,
          auth.tenantId,
          data.sessionDurationMinutes
        ]
      );
      if (!updated.rowCount) return { error: 'NOT_FOUND' } as const;
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'SESSION_PREFERENCE_UPDATED',
        'membership',
        auth.membershipId,
        { sessionDurationMinutes: data.sessionDurationMinutes }
      );
      return { sessionDurationMinutes: updated.rows[0].sessionDurationMinutes };
    });

    if ('error' in result) {
      if (result.error === 'ABOVE_MAXIMUM') {
        res.status(400).json({
          code: 'SESSION_DURATION_ABOVE_COMPANY_MAXIMUM',
          message: `La empresa permite un máximo de ${result.maximum / 60} horas por sesión.`,
          maximumSessionDurationMinutes: result.maximum
        });
        return;
      }
      res.status(404).json({ message: 'No pudimos encontrar tu acceso a esta empresa.' });
      return;
    }

    const profile = await profileFor(auth.userId, auth.tenantId);
    if (!profile) {
      res.status(404).json({ message: 'No pudimos encontrar tu perfil.' });
      return;
    }
    res.json(profile);
  } catch (error) {
    next(error);
  }
};

export const postChangePassword: RequestHandler = async (req, res, next) => {
  try {
    const auth = (req as AuthenticatedRequest).auth;
    const data = changePasswordSchema.parse(req.body);
    const current = await repository.query(
      `SELECT password_hash, auth_version
         FROM users WHERE id = $1 AND is_active = true`,
      [auth.userId]
    );
    const user = current.rows[0];
    if (!user || !await bcrypt.compare(data.currentPassword, user.password_hash)) {
      res.status(400).json({ message: 'La contraseña actual no es correcta.' });
      return;
    }
    if (await bcrypt.compare(data.newPassword, user.password_hash)) {
      res.status(400).json({ message: 'La contraseña nueva debe ser diferente a la actual.' });
      return;
    }

    const changed = await repository.withTenant(auth.tenantId, async (client) => {
      const policy = await tenantPasswordPolicy(client, auth.tenantId);
      const passwordError = passwordPolicyMessage(data.newPassword, policy);
      if (passwordError) return { error: 'PASSWORD_POLICY', message: passwordError } as const;
      const passwordHash = await bcrypt.hash(data.newPassword, 12);
      const result = await client.query(
        `UPDATE users
           SET password_hash = $2,
               must_change_password = false,
               password_changed_at = now(),
               auth_version = auth_version + 1
           WHERE id = $1 AND auth_version = $3
           RETURNING auth_version`,
        [auth.userId, passwordHash, user.auth_version]
      );
      if (!result.rowCount) return { error: 'CONFLICT' } as const;
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'PASSWORD_CHANGED',
        'user',
        auth.userId
      );
      return { ok: true } as const;
    });
    if ('error' in changed) {
      if (changed.error === 'PASSWORD_POLICY') {
        res.status(400).json({
          code: 'PASSWORD_POLICY_VIOLATION',
          message: changed.message
        });
        return;
      }
      res.status(409).json({
        message: 'La contraseña cambió desde otra sesión. Inicia sesión nuevamente.'
      });
      return;
    }

    const session = await createSession(auth.userId, auth.tenantId, {
      revokeAllActive: true,
      bindingSessionId: auth.sessionId,
      revocationReason: 'PASSWORD_CHANGED'
    });
    if (!session) {
      res.status(401).json({ message: 'No fue posible renovar tu sesión.' });
      return;
    }
    sendSession(res, session);
  } catch (error) {
    next(error);
  }
};
