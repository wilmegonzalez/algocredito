import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export interface InternalSignatureInput {
  method: string;
  path: string;
  clientId: string;
  keyId: string;
  timestamp: string;
  nonce: string;
  correlationId: string;
  actorId: string;
  idempotencyKey: string;
  bodyHash: string;
}

export function hashInternalBody(body: Buffer | string): string {
  return createHash('sha256').update(body).digest('hex');
}

export function canonicalInternalRequest(input: InternalSignatureInput): string {
  return [
    input.method.toUpperCase(),
    input.path,
    input.clientId,
    input.keyId,
    input.timestamp,
    input.nonce,
    input.correlationId,
    input.actorId,
    input.idempotencyKey,
    input.bodyHash
  ].join('\n');
}

export function signInternalRequest(
  secret: string,
  input: InternalSignatureInput
): string {
  return createHmac('sha256', Buffer.from(secret, 'base64url'))
    .update(canonicalInternalRequest(input))
    .digest('base64url');
}

export function verifyInternalSignature(
  secret: string,
  input: InternalSignatureInput,
  signature: string
): boolean {
  const expected = Buffer.from(signInternalRequest(secret, input));
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
}
