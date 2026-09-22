import { createHash, createHmac } from 'node:crypto';

/** Body is already serialized. The caller sends these exact UTF-8 bytes. */
export function signAlgoBack(input: {
  method: string; pathWithQuery: string; timestamp: number; body: string; secret: string;
}): string {
  const bodyHash = createHash('sha256').update(input.body, 'utf8').digest('hex');
  const base = [input.method.toUpperCase(), input.pathWithQuery, String(input.timestamp), bodyHash].join('\n');
  return createHmac('sha256', input.secret).update(base, 'utf8').digest('hex');
}

export function operationFingerprint(input: {
  tenantId: string; command: string; target: string; serializedBody: string;
}): string {
  return createHash('sha256').update(JSON.stringify([
    input.tenantId, input.command, input.target, input.serializedBody
  ])).digest('hex');
}
