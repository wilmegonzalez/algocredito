import type { Request, RequestHandler } from 'express';
import { randomUUID } from 'node:crypto';
import { config } from '../../core/config/environment.js';
import { readCookie } from '../../core/security/http-security.middleware.js';
import {
  classifyRefreshToken,
  createRefreshToken,
  parseRefreshToken,
  refreshTokenHash,
  refreshTokenHashCandidates,
  revokeAuthSessionRecord
} from '../../modules/auth/auth-session.service.js';
import {
  canonicalRequestUri,
  DpopValidationError,
  newDpopNonce,
  reserveDpopProof,
  verifyDpopProof
} from '../../modules/auth/dpop.service.js';
import {
  clearSessionCookie,
  createSession,
  sendSession
} from './auth-flow.service.js';
import { audit } from '../../shared/utils.js';
import { authRepository as repository } from './auth.repository.js';

// Web sigue mandando el refresh token en la cookie HttpOnly. Un cliente móvil
// no tiene ese cookie jar: lo manda en el cuerpo JSON, tal como lo recibió en
// el login (ver sendSession() en auth-flow.service.ts). El canal usado no
// relaja la validación: igual se exige la prueba DPoP de la clave del
// dispositivo y el hash del token opaco contra la BD.
export function resolveRawRefreshToken(req: Request): string | undefined {
  const bodyRefreshToken = typeof (req.body as { refreshToken?: unknown } | undefined)
    ?.refreshToken === 'string'
    ? (req.body as { refreshToken: string }).refreshToken
    : undefined;
  return readCookie(req, config.REFRESH_COOKIE_NAME) || bodyRefreshToken;
}

export const postRefresh: RequestHandler = async (req, res, next) => {
  try {
    const rawRefreshToken = resolveRawRefreshToken(req);
    const parsedToken = parseRefreshToken(rawRefreshToken);
    if (!rawRefreshToken || !parsedToken) {
      clearSessionCookie(res);
      res.status(401).json({
        code: 'REFRESH_TOKEN_INVALID',
        message: 'La sesión no puede renovarse. Inicia sesión nuevamente.'
      });
      return;
    }
    const rotation = await repository.withTenant(parsedToken.tenantId, async (client) => {
      const sessionResult = await client.query(
        `SELECT id, tenant_id AS "tenantId", user_id AS "userId",
                key_thumbprint AS "keyThumbprint",
                public_jwk AS "publicJwk",
                current_refresh_token_hash AS "currentRefreshTokenHash",
                refresh_family_id AS "refreshFamilyId",
                refresh_expires_at AS "refreshExpiresAt",
                dpop_nonce AS "dpopNonce",
                revoked_at AS "revokedAt",
                expires_at AS "expiresAt"
         FROM auth_sessions
         WHERE tenant_id = $1 AND id = $2
         FOR UPDATE`,
        [parsedToken.tenantId, parsedToken.sessionId]
      );
      const session = sessionResult.rows[0];
      if (
        !session
        || session.revokedAt
        || new Date(session.expiresAt).getTime() <= Date.now()
        || new Date(session.refreshExpiresAt).getTime() <= Date.now()
      ) {
        return { error: 'SESSION_EXPIRED' } as const;
      }
      res.setHeader('DPoP-Nonce', session.dpopNonce);
      const proof = verifyDpopProof({
        proof: req.get('DPoP'),
        method: req.method,
        uri: canonicalRequestUri(req),
        expectedThumbprint: session.keyThumbprint,
        expectedPublicJwk: session.publicJwk,
        nonce: session.dpopNonce,
        maxAgeSeconds: config.DPOP_PROOF_MAX_AGE_SECONDS
      });
      const proofReserved = await reserveDpopProof(client, {
        tenantId: parsedToken.tenantId,
        sessionId: parsedToken.sessionId,
        jti: proof.jti,
        issuedAt: proof.issuedAt,
        maxAgeSeconds: config.DPOP_PROOF_MAX_AGE_SECONDS
      });
      if (!proofReserved) {
        await revokeAuthSessionRecord(
          client,
          parsedToken.sessionId,
          'DPOP_REPLAY_DETECTED',
          session.userId
        );
        await client.query(
          `UPDATE auth_refresh_tokens
           SET revoked_at = COALESCE(revoked_at, CURRENT_TIMESTAMP)
           WHERE tenant_id = $1 AND family_id = $2`,
          [parsedToken.tenantId, session.refreshFamilyId]
        );
        await audit(
          client,
          parsedToken.tenantId,
          session.userId,
          'DPOP_REPLAY_DETECTED',
          'auth_session',
          parsedToken.sessionId,
          { jti: proof.jti, endpoint: 'refresh' }
        );
        return { error: 'DPOP_REPLAY' } as const;
      }

      const requestedHashes = refreshTokenHashCandidates(rawRefreshToken);
      const tokenResult = await client.query(
        `SELECT id, token_hash AS "tokenHash",
                used_at AS "usedAt", revoked_at AS "revokedAt",
                expires_at AS "expiresAt"
         FROM auth_refresh_tokens
         WHERE tenant_id = $1
           AND session_id = $2
           AND token_hash = ANY($3::text[])
         FOR UPDATE`,
        [parsedToken.tenantId, parsedToken.sessionId, requestedHashes]
      );
      const storedToken = tokenResult.rows[0];
      const tokenState = classifyRefreshToken(
        storedToken,
        session.currentRefreshTokenHash
      );
      if (tokenState === 'REUSED') {
        await revokeAuthSessionRecord(
          client,
          parsedToken.sessionId,
          'REFRESH_TOKEN_REUSE_DETECTED',
          session.userId
        );
        await client.query(
          `UPDATE auth_refresh_tokens
           SET revoked_at = COALESCE(revoked_at, CURRENT_TIMESTAMP)
           WHERE tenant_id = $1 AND family_id = $2`,
          [parsedToken.tenantId, session.refreshFamilyId]
        );
        await audit(
          client,
          parsedToken.tenantId,
          session.userId,
          'REFRESH_TOKEN_REUSE_DETECTED',
          'auth_session',
          parsedToken.sessionId,
          { refreshFamilyId: session.refreshFamilyId }
        );
        return { error: 'REFRESH_REUSE' } as const;
      }
      if (
        tokenState === 'MISSING'
        || tokenState === 'EXPIRED'
      ) {
        return { error: 'REFRESH_INVALID' } as const;
      }

      const nextToken = createRefreshToken(
        parsedToken.tenantId,
        parsedToken.sessionId
      );
      const nextHash = refreshTokenHash(nextToken);
      const nextTokenId = randomUUID();
      const nextNonce = newDpopNonce();
      await client.query(
        `INSERT INTO auth_refresh_tokens (
           id, tenant_id, session_id, family_id, token_hash,
           expires_at, created_ip_address
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, NULLIF($7, '')::inet
         )`,
        [
          nextTokenId,
          parsedToken.tenantId,
          parsedToken.sessionId,
          session.refreshFamilyId,
          nextHash,
          session.refreshExpiresAt,
          req.ip?.replace(/^::ffff:/, '') ?? null
        ]
      );
      await client.query(
        `UPDATE auth_refresh_tokens
         SET used_at = CURRENT_TIMESTAMP,
             used_ip_address = NULLIF($4, '')::inet,
             replaced_by_id = $5
         WHERE tenant_id = $1 AND session_id = $2 AND id = $3`,
        [
          parsedToken.tenantId,
          parsedToken.sessionId,
          storedToken.id,
          req.ip?.replace(/^::ffff:/, '') ?? null,
          nextTokenId
        ]
      );
      await client.query(
        `UPDATE auth_sessions
         SET current_refresh_token_hash = $3,
             dpop_nonce = $4,
             last_seen_at = CURRENT_TIMESTAMP,
             last_ip_address = NULLIF($5, '')::inet
         WHERE tenant_id = $1 AND id = $2`,
        [
          parsedToken.tenantId,
          parsedToken.sessionId,
          nextHash,
          nextNonce,
          req.ip?.replace(/^::ffff:/, '') ?? null
        ]
      );
      await audit(
        client,
        parsedToken.tenantId,
        session.userId,
        'SESSION_REFRESHED',
        'auth_session',
        parsedToken.sessionId,
        { proofJti: proof.jti }
      );
      return {
        refreshToken: nextToken,
        dpopNonce: nextNonce,
        userId: session.userId
      };
    });

    if ('error' in rotation) {
      clearSessionCookie(res);
      const compromised = rotation.error === 'REFRESH_REUSE'
        || rotation.error === 'DPOP_REPLAY';
      res.status(401).json({
        code: compromised
          ? 'SESSION_COMPROMISED'
          : 'REFRESH_TOKEN_INVALID',
        message: compromised
          ? 'Se detectó reutilización de credenciales. La sesión fue revocada.'
          : 'La sesión no puede renovarse. Inicia sesión nuevamente.'
      });
      return;
    }
    const session = await createSession(
      rotation.userId,
      parsedToken.tenantId,
      {
        issue: false,
        existingSessionId: parsedToken.sessionId
      }
    );
    if (!session) {
      clearSessionCookie(res);
      res.status(401).json({ message: 'La sesión ya no está disponible.' });
      return;
    }
    sendSession(res, {
      ...session,
      refreshToken: rotation.refreshToken,
      dpopNonce: rotation.dpopNonce
    });
  } catch (error) {
    if (error instanceof DpopValidationError) {
      res.status(error.status).json({
        code: error.code,
        message: error.message
      });
      return;
    }
    next(error);
  }
};
