import type { RequestHandler, Response } from 'express';
import { z } from 'zod';
import { config } from '../../core/config/environment.js';
import { repository } from '../../core/database/repository.js';
import { passwordInputSchema } from '../../core/security/password-policy.js';
import { audit } from '../../shared/utils.js';
import { platformMailAvailable, sendPlatformMail } from '../../shared/platform-mail.js';
import { organizationOptions } from './auth-flow.service.js';
import { recoveryCompletedMail } from './password-recovery-mail.js';
import {
  consumeRecoveryToken,
  deliverRecoveryEmail,
  inspectRecoveryToken,
  issueRecoveryToken,
  recoveryLink,
  type RecoveryTokenProblem
} from './password-recovery.service.js';

const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const requestSchema = z.object({ email: z.string().trim().toLowerCase().email().max(254) }).strict();
const verifySchema = z.object({ token: tokenSchema }).strict();
const completeSchema = z.object({ token: tokenSchema, password: passwordInputSchema }).strict();
/** Enlaces por cuenta y hora: limita el correo que un tercero puede provocar a una persona. */
const MAX_TOKENS_PER_ACCOUNT_HOUR = 3;
/** Enlaces por dirección IP y hora, entre todas las cuentas: frena el abuso automatizado del correo. */
const MAX_TOKENS_PER_IP_HOUR = 10;

const TOKEN_PROBLEMS: Record<RecoveryTokenProblem, { code: string; message: string }> = {
  INVALID_TOKEN: { code: 'RECOVERY_TOKEN_INVALID', message: 'El enlace no es válido o fue reemplazado por uno más reciente. Solicita uno nuevo.' },
  EXPIRED_TOKEN: { code: 'RECOVERY_TOKEN_EXPIRED', message: 'El enlace venció. Solicita uno nuevo.' },
  USED_TOKEN: { code: 'RECOVERY_TOKEN_USED', message: 'Este enlace ya se usó. Si necesitas cambiar la contraseña otra vez, solicita uno nuevo.' }
};

function unavailable(res: Response): boolean {
  if (platformMailAvailable()) return false;
  res.status(503).json({ code: 'PASSWORD_RECOVERY_UNAVAILABLE', message: 'La recuperación por correo no está disponible. Contacta al responsable de tu empresa.' });
  return true;
}

function clientIp(ip: string | undefined): string {
  return (ip ?? '').replace(/^::ffff:/, '');
}

/**
 * Solicitud de autoservicio. Responde siempre igual (202), exista o no la
 * cuenta, y el correo se envía en segundo plano después del COMMIT: ni el
 * cuerpo ni el tiempo de respuesta revelan si el correo está registrado.
 */
export const postPasswordRecoveryRequest: RequestHandler = async (req, res, next) => {
  try {
    if (unavailable(res)) return;
    const data = requestSchema.parse(req.body);
    const ip = clientIp(req.ip);
    res.status(202).json({ message: 'Si el correo corresponde a una cuenta activa, recibirás instrucciones.' });
    setImmediate(() => {
      void (async () => {
        const client = await repository.connect();
        let issued: { user: { id: string; name: string; email: string }; token: Awaited<ReturnType<typeof issueRecoveryToken>> } | null = null;
        try {
          await client.query('BEGIN');
          const user = (await client.query(`SELECT id,name,email FROM users WHERE lower(btrim(email))=$1 AND is_active
            AND EXISTS(SELECT 1 FROM memberships m JOIN organizations o ON o.id=m.tenant_id
              WHERE m.user_id=users.id AND m.is_active AND o.is_active) FOR UPDATE`, [data.email])).rows[0];
          // El bloqueo de la cuenta serializa solicitudes simultáneas: el conteo no se adelanta.
          const recent = user ? Number((await client.query(`SELECT count(*) FROM password_recovery_tokens
            WHERE user_id=$1 AND created_at>now()-interval '1 hour'`, [user.id])).rows[0].count) : 0;
          const fromIp = user && ip ? Number((await client.query(`SELECT count(*) FROM password_recovery_tokens
            WHERE request_ip=$1::inet AND created_at>now()-interval '1 hour'`, [ip])).rows[0].count) : 0;
          if (!user || recent >= MAX_TOKENS_PER_ACCOUNT_HOUR || fromIp >= MAX_TOKENS_PER_IP_HOUR) {
            await client.query('ROLLBACK');
            return;
          }
          issued = { user, token: await issueRecoveryToken(client, { userId: user.id, initiatedBy: 'SELF', ip }) };
          await client.query('COMMIT');
        } catch {
          await client.query('ROLLBACK').catch(() => undefined);
          console.error(JSON.stringify({ level: 'error', event: 'password_recovery.request_failed' }));
          return;
        } finally {
          client.release();
        }
        if (!issued) return;
        const { user, token } = issued;
        const delivery = await deliverRecoveryEmail((statement, values) => repository.query(statement, values), {
          tokenId: token.tokenId, to: user.email, name: user.name, expiresAt: token.expiresAt, initiatedBy: 'SELF',
          link: recoveryLink(config.WEB_URL, token.token)
        }).catch(() => 'FAILED' as const);
        // Traza en cada empresa del titular; nunca el token ni el enlace.
        for (const organization of await organizationOptions(user.id).catch(() => [])) {
          await repository.withTenant(organization.id, (tenantClient) => audit(tenantClient, organization.id, user.id,
            'PASSWORD_RECOVERY_REQUESTED', 'user', user.id, { initiatedBy: 'SELF', delivery, expiresAt: token.expiresAt }))
            .catch(() => console.error(JSON.stringify({ level: 'error', event: 'password_recovery.audit_failed' })));
        }
      })();
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Comprueba un enlace al abrirlo, sin consumirlo: la pantalla informa de un
 * enlace vencido o usado antes de pedir la contraseña y muestra la política
 * que se aplicará. El token viaja en el cuerpo, nunca en la URL.
 */
export const postPasswordRecoveryVerify: RequestHandler = async (req, res, next) => {
  try {
    if (unavailable(res)) return;
    const data = verifySchema.parse(req.body);
    const state = await inspectRecoveryToken(repository, data.token);
    if (!state.ok) {
      res.status(400).json(TOKEN_PROBLEMS[state.reason]);
      return;
    }
    res.json({ expiresAt: state.expiresAt, passwordPolicy: state.policy });
  } catch (error) {
    next(error);
  }
};

/** El titular fija su contraseña con el token de un uso; cierra todas sus sesiones. */
export const postPasswordRecoveryComplete: RequestHandler = async (req, res, next) => {
  try {
    if (unavailable(res)) return;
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
        res.status(400).json(TOKEN_PROBLEMS[outcome.reason]);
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
    void sendPlatformMail(recoveryCompletedMail({ to: completed.email, name: completed.name }));
    res.status(204).end();
  } catch (error) {
    next(error);
  }
};
