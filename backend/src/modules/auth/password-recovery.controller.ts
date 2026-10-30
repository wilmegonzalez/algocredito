import type { RequestHandler } from 'express';
import { z } from 'zod';
import { config } from '../../core/config/environment.js';
import { repository } from '../../core/database/repository.js';
import { passwordInputSchema } from '../../core/security/password-policy.js';
import { audit } from '../../shared/utils.js';
import { platformMailAvailable, sendPlatformMail } from '../../shared/platform-mail.js';
import {
  consumeRecoveryToken,
  deliverRecoveryEmail,
  issueRecoveryToken,
  recoveryLink
} from './password-recovery.service.js';

const requestSchema = z.object({ email: z.string().trim().toLowerCase().email().max(254) }).strict();
const completeSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/), password: passwordInputSchema }).strict();
const MAX_TOKENS_PER_HOUR = 3;

/**
 * Solicitud de autoservicio. Responde siempre igual (202), exista o no la
 * cuenta, y el correo se envía en segundo plano después del COMMIT: ni el
 * cuerpo ni el tiempo de respuesta revelan si el correo está registrado.
 */
export const postPasswordRecoveryRequest: RequestHandler = async (req, res, next) => {
  try {
    if (!platformMailAvailable()) {
      res.status(503).json({ code: 'PASSWORD_RECOVERY_UNAVAILABLE', message: 'La recuperación por correo no está disponible. Contacta al responsable de tu empresa.' });
      return;
    }
    const data = requestSchema.parse(req.body);
    res.status(202).json({ message: 'Si el correo corresponde a una cuenta activa, recibirás instrucciones.' });
    setImmediate(() => {
      void (async () => {
        const client = await repository.connect();
        try {
          await client.query('BEGIN');
          const user = (await client.query(`SELECT id,name,email FROM users WHERE lower(btrim(email))=$1 AND is_active
            AND EXISTS(SELECT 1 FROM memberships m WHERE m.user_id=users.id AND m.is_active) FOR UPDATE`, [data.email])).rows[0];
          const recent = user ? Number((await client.query(`SELECT count(*) FROM password_recovery_tokens
            WHERE user_id=$1 AND created_at>now()-interval '1 hour'`, [user.id])).rows[0].count) : 0;
          if (!user || recent >= MAX_TOKENS_PER_HOUR) { await client.query('ROLLBACK'); return; }
          const token = await issueRecoveryToken(client, { userId: user.id, initiatedBy: 'SELF', ip: req.ip ?? null });
          await client.query('COMMIT');
          await deliverRecoveryEmail((statement, values) => repository.query(statement, values), {
            tokenId: token.tokenId, to: user.email, name: user.name, expiresAt: token.expiresAt, initiatedBy: 'SELF',
            link: recoveryLink(config.WEB_URL, token.token)
          });
        } catch {
          await client.query('ROLLBACK').catch(() => undefined);
          console.error(JSON.stringify({ level: 'error', event: 'password_recovery.request_failed' }));
        } finally {
          client.release();
        }
      })();
    });
  } catch (error) {
    next(error);
  }
};

/** El titular fija su contraseña con el token de un uso; cierra todas sus sesiones. */
export const postPasswordRecoveryComplete: RequestHandler = async (req, res, next) => {
  try {
    if (!platformMailAvailable()) {
      res.status(503).json({ code: 'PASSWORD_RECOVERY_UNAVAILABLE', message: 'La recuperación por correo no está disponible. Contacta al responsable de tu empresa.' });
      return;
    }
    const data = completeSchema.parse(req.body);
    const client = await repository.connect();
    let outcome;
    try {
      await client.query('BEGIN');
      outcome = await consumeRecoveryToken(client, data.token, data.password);
      await client.query(outcome.ok ? 'COMMIT' : 'ROLLBACK');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    if (!outcome.ok) {
      if (outcome.reason === 'PASSWORD_POLICY') {
        res.status(422).json({ code: 'PASSWORD_POLICY', message: outcome.message });
      } else {
        res.status(400).json({ code: 'RECOVERY_TOKEN_INVALID', message: 'El enlace no es válido, ya se usó o venció. Solicita uno nuevo.' });
      }
      return;
    }
    const completed = outcome;
    // auth_version ya invalidó todas las sesiones; se marcan además como revocadas
    // y se avisa en cada empresa del usuario.
    for (const tenantId of completed.tenantIds) {
      await repository.withTenant(tenantId, async (tenantClient) => {
        await tenantClient.query(`UPDATE auth_sessions SET revoked_at=now(),revoked_reason='PASSWORD_RECOVERED'
          WHERE tenant_id=$1 AND user_id=$2 AND revoked_at IS NULL`, [tenantId, completed.userId]);
        await tenantClient.query(`INSERT INTO security_notifications(tenant_id,user_id,type,message)
          VALUES($1,$2,'PASSWORD_RECOVERED','Tu contraseña se cambió mediante un enlace de recuperación y se cerraron tus sesiones.')`,
          [tenantId, completed.userId]);
        await audit(tenantClient, tenantId, completed.userId, 'PASSWORD_RECOVERY_COMPLETED', 'user', completed.userId);
      }).catch(() => console.error(JSON.stringify({ level: 'error', event: 'password_recovery.tenant_cleanup_failed' })));
    }
    void sendPlatformMail({
      to: completed.email,
      subject: 'AlgoCrédito: tu contraseña fue cambiada',
      text: `Hola ${completed.name}:\n\nTu contraseña se cambió con un enlace de recuperación y se cerraron todas tus sesiones.\n`
        + 'Si no fuiste tú, comunícate de inmediato con el responsable de tu empresa.\n'
    });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
};
