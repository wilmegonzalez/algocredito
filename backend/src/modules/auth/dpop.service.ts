import type { Request } from 'express';
import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify as verifySignature,
  type JsonWebKey as NodeJsonWebKey
} from 'node:crypto';
import type { PoolClient } from 'pg';

export interface DpopPublicJwk {
  kty: 'EC';
  crv: 'P-256';
  x: string;
  y: string;
}

interface DpopHeader {
  typ: string;
  alg: string;
  jwk: DpopPublicJwk;
}

interface DpopPayload {
  htm: string;
  htu: string;
  iat: number;
  jti: string;
  ath?: string;
  nonce?: string;
}

export class DpopValidationError extends Error {
  readonly status = 401;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'DpopValidationError';
    this.code = code;
    this.details = details;
  }
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const base64url = (value: Buffer) => value.toString('base64url');

function decodePart<T>(value: string, label: string): T {
  if (!value || value.length > 8_192 || !BASE64URL.test(value)) {
    throw new DpopValidationError('DPOP_MALFORMED', `La ${label} DPoP no es válida.`);
  }
  try {
    return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as T;
  } catch {
    throw new DpopValidationError('DPOP_MALFORMED', `La ${label} DPoP no es válida.`);
  }
}

export function validateDpopPublicJwk(value: unknown): DpopPublicJwk {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new DpopValidationError('DPOP_KEY_INVALID', 'La clave pública DPoP no es válida.');
  }
  const jwk = value as Record<string, unknown>;
  if (
    jwk.kty !== 'EC'
    || jwk.crv !== 'P-256'
    || typeof jwk.x !== 'string'
    || typeof jwk.y !== 'string'
    || jwk.x.length !== 43
    || jwk.y.length !== 43
    || !BASE64URL.test(jwk.x)
    || !BASE64URL.test(jwk.y)
    || 'd' in jwk
  ) {
    throw new DpopValidationError(
      'DPOP_KEY_INVALID',
      'Solo se permiten claves públicas ECDSA P-256 sin material privado.'
    );
  }
  return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
}

export function jwkThumbprint(value: unknown): string {
  const jwk = validateDpopPublicJwk(value);
  const canonical = JSON.stringify({
    crv: jwk.crv,
    kty: jwk.kty,
    x: jwk.x,
    y: jwk.y
  });
  return base64url(createHash('sha256').update(canonical).digest());
}

export function accessTokenHash(token: string): string {
  return base64url(createHash('sha256').update(token).digest());
}

export function newDpopNonce(): string {
  return base64url(randomBytes(32));
}

export async function reserveDpopProof(
  client: PoolClient,
  input: {
    tenantId: string;
    sessionId: string;
    jti: string;
    issuedAt: Date;
    maxAgeSeconds: number;
  }
): Promise<boolean> {
  const inserted = await client.query(
    `INSERT INTO dpop_proofs (
       tenant_id, session_id, jti, proof_iat, expires_at
     )
     VALUES (
       $1, $2, $3, $4,
       CURRENT_TIMESTAMP + ($5::int * interval '1 second')
     )
     ON CONFLICT (tenant_id, session_id, jti) DO NOTHING
     RETURNING jti`,
    [
      input.tenantId,
      input.sessionId,
      input.jti,
      input.issuedAt,
      input.maxAgeSeconds
    ]
  );
  return Boolean(inserted.rowCount);
}

export function canonicalRequestUri(req: Request): string {
  const host = req.get('host');
  if (!host) {
    throw new DpopValidationError('DPOP_URI_INVALID', 'La solicitud no contiene un host válido.');
  }
  const url = new URL(req.originalUrl, `${req.protocol}://${host}`);
  url.hash = '';
  return url.toString();
}

function safeEqual(left: string, right: string): boolean {
  const first = Buffer.from(left);
  const second = Buffer.from(right);
  return first.length === second.length && timingSafeEqual(first, second);
}

export function verifyDpopProof(input: {
  proof: unknown;
  method: string;
  uri: string;
  expectedThumbprint?: string;
  expectedPublicJwk?: unknown;
  accessToken?: string;
  nonce?: string;
  now?: Date;
  maxAgeSeconds?: number;
}): {
  jti: string;
  issuedAt: Date;
  thumbprint: string;
  publicJwk: DpopPublicJwk;
} {
  if (typeof input.proof !== 'string') {
    throw new DpopValidationError(
      'DPOP_PROOF_REQUIRED',
      'Esta sesión requiere una prueba criptográfica DPoP.'
    );
  }
  const parts = input.proof.split('.');
  if (parts.length !== 3) {
    throw new DpopValidationError('DPOP_MALFORMED', 'La prueba DPoP no es válida.');
  }
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [
    string,
    string,
    string
  ];
  const header = decodePart<DpopHeader>(encodedHeader, 'cabecera');
  const payload = decodePart<DpopPayload>(encodedPayload, 'carga');
  if (header.typ !== 'dpop+jwt' || header.alg !== 'ES256') {
    throw new DpopValidationError(
      'DPOP_ALGORITHM_REJECTED',
      'La prueba DPoP debe usar typ dpop+jwt y ES256.'
    );
  }
  const publicJwk = validateDpopPublicJwk(header.jwk);
  const thumbprint = jwkThumbprint(publicJwk);
  if (
    input.expectedThumbprint
    && !safeEqual(thumbprint, input.expectedThumbprint)
  ) {
    throw new DpopValidationError(
      'DPOP_KEY_MISMATCH',
      'La prueba fue firmada con una clave diferente a la sesión.'
    );
  }
  if (
    input.expectedPublicJwk
    && !safeEqual(thumbprint, jwkThumbprint(input.expectedPublicJwk))
  ) {
    throw new DpopValidationError(
      'DPOP_KEY_MISMATCH',
      'La clave pública no coincide con la sesión.'
    );
  }
  if (payload.htm !== input.method.toUpperCase()) {
    throw new DpopValidationError(
      'DPOP_METHOD_MISMATCH',
      'El método HTTP firmado no coincide con la solicitud.'
    );
  }
  if (payload.htu !== input.uri) {
    throw new DpopValidationError(
      'DPOP_URI_MISMATCH',
      'La URL firmada no coincide con la solicitud.'
    );
  }
  if (!UUID_V4.test(payload.jti)) {
    throw new DpopValidationError('DPOP_JTI_INVALID', 'El identificador de la prueba no es válido.');
  }
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  const maxAge = input.maxAgeSeconds ?? 60;
  if (
    !Number.isInteger(payload.iat)
    || payload.iat > nowSeconds + 5
    || payload.iat < nowSeconds - maxAge
  ) {
    throw new DpopValidationError(
      'DPOP_PROOF_EXPIRED',
      'La prueba DPoP venció o tiene una hora inválida.'
    );
  }
  if (input.accessToken) {
    const expectedAth = accessTokenHash(input.accessToken);
    if (!payload.ath || !safeEqual(payload.ath, expectedAth)) {
      throw new DpopValidationError(
        'DPOP_ACCESS_TOKEN_MISMATCH',
        'La prueba no está vinculada al access token utilizado.'
      );
    }
  } else if (payload.ath) {
    throw new DpopValidationError(
      'DPOP_ACCESS_TOKEN_UNEXPECTED',
      'Esta prueba no debe incluir un hash de access token.'
    );
  }
  if (input.nonce && (!payload.nonce || !safeEqual(payload.nonce, input.nonce))) {
    throw new DpopValidationError(
      'DPOP_NONCE_MISMATCH',
      'El nonce DPoP no coincide con la sesión.'
    );
  }
  const signature = Buffer.from(encodedSignature, 'base64url');
  if (signature.length !== 64) {
    throw new DpopValidationError('DPOP_SIGNATURE_INVALID', 'La firma DPoP no es válida.');
  }
  let verified = false;
  try {
    const key = createPublicKey({
      key: publicJwk as unknown as NodeJsonWebKey,
      format: 'jwk'
    });
    verified = verifySignature(
      'sha256',
      Buffer.from(`${encodedHeader}.${encodedPayload}`),
      { key, dsaEncoding: 'ieee-p1363' },
      signature
    );
  } catch {
    verified = false;
  }
  if (!verified) {
    throw new DpopValidationError(
      'DPOP_SIGNATURE_INVALID',
      'La firma criptográfica DPoP no pudo verificarse.'
    );
  }
  return {
    jti: payload.jti,
    issuedAt: new Date(payload.iat * 1000),
    thumbprint,
    publicJwk
  };
}
