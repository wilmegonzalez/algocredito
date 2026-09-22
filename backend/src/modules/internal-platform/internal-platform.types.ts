import type { Request } from 'express';

export interface InternalMachinePrincipal {
  clientId: string;
  keyId: string;
  correlationId: string;
  actorId: string | null;
  idempotencyKey: string | null;
  bodyHash: string;
}

export interface InternalPlatformRequest extends Request {
  rawBody?: Buffer;
  internalMachine?: InternalMachinePrincipal;
}

export interface InternalMutationContext {
  clientId: string;
  keyId: string;
  correlationId: string;
  actorId: string;
  idempotencyKey: string;
  bodyHash: string;
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export interface InternalMutationResult<T> {
  status: number;
  body: T;
  replayed: boolean;
}
