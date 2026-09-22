import type { RequestHandler } from 'express';
import { config } from '../../core/config/environment.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { registerPushDeviceSchema, unregisterPushDeviceSchema } from './mobile-push.schemas.js';
import { encryptPushToken, hashPushToken } from './push-token.crypto.js';
import { notificationsRepository } from './notifications.repository.js';

function requireMobile(auth: ReturnType<typeof authOf>): void {
  if (auth.clientType !== 'mobile') {
    throw {
      status: 403,
      code: 'MOBILE_SESSION_REQUIRED',
      message: 'El dispositivo push requiere una sesión móvil válida.'
    };
  }
  if (!config.FIREBASE_PROJECT_ID || !config.PUSH_TOKEN_ENCRYPTION_KEY) {
    throw {
      status: 503,
      code: 'PUSH_NOT_CONFIGURED',
      message: 'Las notificaciones push no están configuradas en esta instalación.'
    };
  }
}

export const putPushDevice: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    requireMobile(auth);
    const body = registerPushDeviceSchema.parse(req.body);
    const tokenHash = hashPushToken(body.token);
    const result = await notificationsRepository.withTenant(auth.tenantId, async (client) => {
      const saved = await client.query(
        `INSERT INTO mobile_push_devices (
           tenant_id, user_id, auth_session_id, platform,
           token_hash, token_ciphertext
         ) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (tenant_id, token_hash) DO UPDATE
           SET user_id = EXCLUDED.user_id,
               auth_session_id = EXCLUDED.auth_session_id,
               platform = EXCLUDED.platform,
               token_ciphertext = EXCLUDED.token_ciphertext,
               is_active = true,
               last_seen_at = CURRENT_TIMESTAMP
         RETURNING id, platform, last_seen_at AS "lastSeenAt"`,
        [
          auth.tenantId, auth.userId, auth.sessionId, body.platform,
          tokenHash, encryptPushToken(body.token)
        ]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'MOBILE_PUSH_DEVICE_REGISTERED', 'auth_session', auth.sessionId,
        { platform: body.platform }
      );
      return saved.rows[0];
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const deletePushDevice: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    requireMobile(auth);
    const body = unregisterPushDeviceSchema.parse(req.body);
    const removed = await notificationsRepository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `UPDATE mobile_push_devices
         SET is_active = false
         WHERE tenant_id = $1 AND user_id = $2 AND auth_session_id = $3
           AND token_hash = $4 AND is_active = true`,
        [auth.tenantId, auth.userId, auth.sessionId, hashPushToken(body.token)]
      );
      if ((result.rowCount ?? 0) > 0) {
        await audit(
          client, auth.tenantId, auth.userId,
          'MOBILE_PUSH_DEVICE_UNREGISTERED', 'auth_session', auth.sessionId
        );
      }
      return result.rowCount ?? 0;
    });
    res.json({ removed });
  } catch (error) {
    next(error);
  }
};
