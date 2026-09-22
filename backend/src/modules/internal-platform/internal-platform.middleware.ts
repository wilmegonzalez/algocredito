import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler, Response } from 'express';
import { config } from '../../core/config/environment.js';
import { InternalPlatformError } from './internal-platform.errors.js';
import { internalPlatformRepository as repository } from './internal-platform.repository.js';
import {
  hashInternalBody,
  verifyInternalSignature
} from './internal-platform.signature.js';
import type {
  InternalMachinePrincipal,
  InternalPlatformRequest
} from './internal-platform.types.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const BASE64URL = /^[A-Za-z0-9_-]{43}$/;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{11,159}$/;

interface InternalCredential {
  clientId: string;
  keyId: string;
  secret: string;
  expiresAt: Date;
}

/**
 * Punto de extensión de identidad de máquina. Hoy resuelve claves HMAC;
 * posteriormente puede exigir una identidad de certificado mTLS sin cambiar
 * controladores, servicios ni contratos de los endpoints.
 */
export interface InternalMachineCredentialResolver {
  resolve(clientId: string, keyId: string): InternalCredential | null;
}

const configuredCredentialResolver: InternalMachineCredentialResolver = {
  resolve(clientId, keyId) {
    if (clientId !== config.INTERNAL_PLATFORM_CLIENT_ID) return null;
    if (
      keyId === config.INTERNAL_PLATFORM_CURRENT_KEY_ID
      && config.INTERNAL_PLATFORM_CURRENT_SECRET
      && config.INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT
    ) {
      return {
        clientId,
        keyId,
        secret: config.INTERNAL_PLATFORM_CURRENT_SECRET,
        expiresAt: new Date(config.INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT)
      };
    }
    if (
      keyId === config.INTERNAL_PLATFORM_PREVIOUS_KEY_ID
      && config.INTERNAL_PLATFORM_PREVIOUS_SECRET
      && config.INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT
    ) {
      return {
        clientId,
        keyId,
        secret: config.INTERNAL_PLATFORM_PREVIOUS_SECRET,
        expiresAt: new Date(config.INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT)
      };
    }
    return null;
  }
};

function header(req: InternalPlatformRequest, name: string): string {
  const value = req.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function equalText(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function denied(
  status: number,
  code: string,
  message: string
): InternalPlatformError {
  return new InternalPlatformError(status, code, message);
}

export function authenticateInternalMachine(
  resolver: InternalMachineCredentialResolver = configuredCredentialResolver,
  now: () => Date = () => new Date()
): RequestHandler {
  return async (request, response, next): Promise<void> => {
    const req = request as InternalPlatformRequest;
    const res = response as Response;
    const clientId = header(req, 'X-Internal-Client-Id');
    const keyId = header(req, 'X-Internal-Key-Id');
    const correlationId = header(req, 'X-Correlation-Id');
    const rawActorId = header(req, 'X-Platform-Actor-Id');
    const actorId = UUID.test(rawActorId) ? rawActorId : '';
    const idempotencyKey = header(req, 'Idempotency-Key');
    const requestId = String(res.locals.requestId ?? '');

    try {
      if (!config.INTERNAL_PLATFORM_API_ENABLED) {
        throw denied(404, 'INTERNAL_API_DISABLED', 'Ruta no encontrada.');
      }
      if (req.headers.authorization || req.headers.cookie || req.get('DPoP')) {
        throw denied(
          401,
          'USER_AUTH_NOT_ACCEPTED',
          'La API interna no acepta credenciales de usuario.'
        );
      }

      const timestamp = header(req, 'X-Internal-Timestamp');
      const nonce = header(req, 'X-Internal-Nonce');
      const suppliedBodyHash = header(req, 'X-Content-SHA256').toLowerCase();
      const signature = header(req, 'X-Internal-Signature');
      if (
        !clientId || !keyId || !/^\d{10}$/.test(timestamp)
        || !UUID.test(nonce) || !UUID.test(correlationId)
        || !SHA256.test(suppliedBodyHash) || !BASE64URL.test(signature)
      ) {
        throw denied(401, 'INVALID_MACHINE_CREDENTIAL', 'Credencial interna inválida.');
      }
      const isWrite = req.method.toUpperCase() !== 'GET';
      if (
        isWrite
        && (!actorId || !IDEMPOTENCY_KEY.test(idempotencyKey))
      ) {
        throw denied(
          400,
          'MUTATION_CONTEXT_REQUIRED',
          'Actor externo e Idempotency-Key son obligatorios.'
        );
      }

      const credential = resolver.resolve(clientId, keyId);
      const current = now();
      if (!credential || credential.expiresAt.getTime() <= current.getTime()) {
        throw denied(401, 'INVALID_MACHINE_CREDENTIAL', 'Credencial interna inválida.');
      }
      const requestTime = Number(timestamp) * 1000;
      if (
        !Number.isSafeInteger(requestTime)
        || Math.abs(current.getTime() - requestTime)
          > config.INTERNAL_PLATFORM_MAX_SKEW_SECONDS * 1000
      ) {
        throw denied(401, 'STALE_MACHINE_REQUEST', 'Solicitud interna vencida.');
      }
      const bodyHash = hashInternalBody(req.rawBody ?? Buffer.alloc(0));
      if (!equalText(bodyHash, suppliedBodyHash)) {
        throw denied(401, 'BODY_HASH_MISMATCH', 'Firma interna inválida.');
      }
      if (!verifyInternalSignature(credential.secret, {
        method: req.method,
        path: req.originalUrl,
        clientId,
        keyId,
        timestamp,
        nonce,
        correlationId,
        actorId,
        idempotencyKey,
        bodyHash
      }, signature)) {
        throw denied(401, 'INVALID_MACHINE_SIGNATURE', 'Firma interna inválida.');
      }

      const nonceAccepted = await repository.consumeNonce({
        clientId,
        keyId,
        nonce,
        requestId,
        expiresAt: new Date(
          current.getTime() + config.INTERNAL_PLATFORM_MAX_SKEW_SECONDS * 1000
        )
      });
      if (!nonceAccepted) {
        throw denied(409, 'MACHINE_REQUEST_REPLAYED', 'Solicitud interna repetida.');
      }

      const principal: InternalMachinePrincipal = {
        clientId,
        keyId,
        correlationId,
        actorId: actorId || null,
        idempotencyKey: idempotencyKey || null,
        bodyHash
      };
      req.internalMachine = principal;
      await repository.recordInternalAudit({
        clientId,
        keyId,
        actorId: actorId || null,
        action: 'INTERNAL_AUTHENTICATION',
        outcome: 'SUCCESS',
        idempotencyKey: idempotencyKey || null,
        requestId,
        correlationId,
        ipAddress: req.ip,
        userAgent: req.get('user-agent') ?? null,
        metadata: { method: req.method, path: req.path }
      });
      res.setHeader('X-Correlation-Id', correlationId);
      next();
    } catch (error) {
      const authError = error instanceof InternalPlatformError
        ? error
        : denied(401, 'INVALID_MACHINE_CREDENTIAL', 'Credencial interna inválida.');
      try {
        await repository.recordInternalAudit({
          clientId: clientId || null,
          keyId: keyId || null,
          actorId: actorId || null,
          action: 'INTERNAL_AUTHENTICATION',
          outcome: 'DENIED',
          reason: authError.code,
          idempotencyKey: idempotencyKey || null,
          requestId,
          correlationId: UUID.test(correlationId) ? correlationId : null,
          ipAddress: req.ip,
          userAgent: req.get('user-agent') ?? null,
          metadata: { method: req.method, path: req.path }
        });
      } catch (auditError) {
        console.error(`[${requestId}] no fue posible auditar rechazo M2M`, auditError);
      }
      next(authError);
    }
  };
}

export const requireInternalMachine = authenticateInternalMachine();

/** El JSON se interpreta después de autenticar la firma del cuerpo crudo. */
export const parseInternalJsonBody: RequestHandler = (request, _response, next) => {
  const req = request as InternalPlatformRequest;
  if (req.method === 'GET') {
    next();
    return;
  }
  const raw = req.rawBody ?? Buffer.alloc(0);
  if (!raw.length) {
    next(new InternalPlatformError(400, 'JSON_BODY_REQUIRED', 'Se requiere un cuerpo JSON.'));
    return;
  }
  try {
    const parsed: unknown = JSON.parse(raw.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('El cuerpo debe ser un objeto.');
    }
    req.body = parsed;
    next();
  } catch {
    next(new InternalPlatformError(400, 'INVALID_JSON_BODY', 'El cuerpo JSON no es válido.'));
  }
};

export function internalPrincipal(req: InternalPlatformRequest): InternalMachinePrincipal {
  if (!req.internalMachine) {
    throw new InternalPlatformError(401, 'INTERNAL_AUTH_REQUIRED', 'Autenticación interna requerida.');
  }
  return req.internalMachine;
}
