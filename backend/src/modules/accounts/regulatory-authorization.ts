import {dateTimeText} from '../../shared/zod-compat.js';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';
import { trustStore, trustStoreFingerprint, type TrustStore } from './regulatory-trust.js';

/**
 * Autorizaciones regulatorias firmadas con Ed25519 por la plataforma (161).
 *
 * La firma cubre los bytes UTF-8 de la serialización canónica del documento
 * (subconjunto de RFC 8785/JCS: objetos con claves ordenadas, sin espacios,
 * cadenas con el escape de JSON, enteros seguros, booleanos y null). Un
 * documento que no esté en forma canónica exacta se rechaza: así la base
 * guarda exactamente lo que se firmó.
 */
export const AUTHORIZATION_FORMAT = 'algocredito.regulatory-authorization/1';
export const REQUEST_FORMAT = 'algocredito.regulatory-authorization-request/1';
export const MAX_REVALIDATION_MONTHS = 13;

export class AuthorizationError extends Error {
  constructor(readonly code: string, readonly status = 422) { super(code); }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new AuthorizationError('AUTHORIZATION_DOCUMENT_INVALID');
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  throw new AuthorizationError('AUTHORIZATION_DOCUMENT_INVALID');
}

function addMonths(date: string, months: number): string {
  const [year, month, day] = date.slice(0, 10).split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(year, month - 1 + months, day));
  // Sin desbordar al mes siguiente (31 + 1 mes = último día del mes destino).
  if (target.getUTCDate() !== day) target.setUTCDate(0);
  return target.toISOString().slice(0, 10);
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)));
export const documentSchema = z.object({
  format: z.literal(AUTHORIZATION_FORMAT),
  authorizationId: z.string().guid('Invalid uuid'),
  sequence: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(1_000_000),
  previousAuthorizationId: z.string().guid('Invalid uuid').nullable(),
  installationId: z.string().guid('Invalid uuid'),
  tenantId: z.string().guid('Invalid uuid'),
  tenantLegalId: z.object({ type: z.enum(['RNC', 'CEDULA']), number: z.string().regex(/^\d{9,11}$/) }).strict(),
  regulatoryClass: z.enum(['DEPOSIT_TAKING', 'CUSTOMER_BALANCE']),
  action: z.enum(['GRANTED', 'SUSPENDED', 'REINSTATED', 'REVOKED']),
  authority: z.string().min(2).max(120),
  licenseReference: z.string().min(1).max(120),
  scope: z.string().max(500).nullable(),
  validFrom: date,
  validUntil: date,
  legalValidUntil: date.nullable(),
  issuedAt: dateTimeText({ offset: false }),
  evidenceSha256: z.string().regex(/^[0-9a-f]{64}$/),
  issuer: z.object({ keyId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/), actorId: z.string().guid('Invalid uuid') }).strict()
}).strict().superRefine((doc, context) => {
  if (doc.validUntil < doc.validFrom) context.addIssue({ code: 'custom', path: ['validUntil'], message: 'Vigencia invertida.' });
  if (doc.legalValidUntil && doc.legalValidUntil < doc.validFrom) {
    context.addIssue({ code: 'custom', path: ['legalValidUntil'], message: 'Vigencia legal invertida.' });
  }
  if (doc.validUntil > addMonths(doc.issuedAt, MAX_REVALIDATION_MONTHS)) {
    context.addIssue({ code: 'custom', path: ['validUntil'], message: 'La revalidación no puede superar 13 meses.' });
  }
});
export type AuthorizationDocument = z.infer<typeof documentSchema>;

export const envelopeSchema = z.object({
  document: z.record(z.string(), z.unknown()),
  keyId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/),
  /** 64 bytes Ed25519 en base64url sin relleno. */
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/)
}).strict();
export type AuthorizationEnvelope = z.infer<typeof envelopeSchema>;

export interface VerifiedAuthorization {
  document: AuthorizationDocument;
  canonical: string;
  documentSha256: string;
  signature: string;
  keyId: string;
}

function keyFor(store: TrustStore, keyId: string, issuedAt: string) {
  const key = store.keys.find(item => item.keyId === keyId);
  if (!key) throw new AuthorizationError('AUTHORIZATION_KEY_UNTRUSTED');
  if (key.status === 'REVOKED') throw new AuthorizationError('AUTHORIZATION_KEY_REVOKED');
  const issued = Date.parse(issuedAt);
  if (issued < Date.parse(key.notBefore) || issued > Date.parse(key.notAfter)) {
    throw new AuthorizationError('AUTHORIZATION_KEY_UNTRUSTED');
  }
  return createPublicKey({ key: Buffer.from(key.publicKey, 'base64'), format: 'der', type: 'spki' });
}

function checkSignature(canonical: string, signature: string, keyId: string, issuedAt: string, store: TrustStore) {
  const publicKey = keyFor(store, keyId, issuedAt);
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new AuthorizationError('AUTHORIZATION_KEY_UNTRUSTED');
  const valid = verify(null, Buffer.from(canonical, 'utf8'), publicKey, Buffer.from(signature, 'base64url'));
  if (!valid) throw new AuthorizationError('AUTHORIZATION_SIGNATURE_INVALID');
}

/** Verifica forma, canonicalización, firma, clave de confianza y revocación. */
export function verifyEnvelope(raw: unknown, store: TrustStore = trustStore()): VerifiedAuthorization {
  const envelope = envelopeSchema.safeParse(raw);
  if (!envelope.success) throw new AuthorizationError('AUTHORIZATION_DOCUMENT_INVALID');
  const parsed = documentSchema.safeParse(envelope.data.document);
  if (!parsed.success) throw new AuthorizationError('AUTHORIZATION_DOCUMENT_INVALID');
  const document = parsed.data;
  if (document.issuer.keyId !== envelope.data.keyId) throw new AuthorizationError('AUTHORIZATION_DOCUMENT_INVALID');
  const canonical = canonicalJson(envelope.data.document);
  checkSignature(canonical, envelope.data.signature, envelope.data.keyId, document.issuedAt, store);
  if (store.revokedAuthorizations.includes(document.authorizationId)) throw new AuthorizationError('AUTHORIZATION_REVOKED');
  return { document, canonical, signature: envelope.data.signature, keyId: envelope.data.keyId,
    documentSha256: createHash('sha256').update(canonical, 'utf8').digest('hex') };
}

export interface StoredAuthorizationRow {
  authorizationId: string; tenantId: string; regulatoryClass: string; action: string; sequence: number;
  keyId: string; canonicalDocument: string; documentSha256: string; signature: string;
}

const verifiedCache = new Map<string, boolean>();

/**
 * Verificación en cada decisión: la fila vigente solo habilita si su texto
 * canónico, firma, clave y contenido coinciden con lo que la fila declara.
 * Una fila escrita sin pasar por la importación firmada no habilita nada.
 */
export function storedAuthorizationTrusted(row: StoredAuthorizationRow, store: TrustStore = trustStore()): boolean {
  // La clave cubre cada campo que se contrasta: una fila alterada nunca hereda
  // el resultado de otra con la misma firma.
  const cacheKey = createHash('sha256').update(JSON.stringify([row.authorizationId, row.tenantId, row.regulatoryClass,
    row.action, row.sequence, row.keyId, row.canonicalDocument, row.documentSha256, row.signature,
    trustStoreFingerprint(store)])).digest('hex');
  const known = verifiedCache.get(cacheKey);
  if (known !== undefined) return known;
  let trusted = false;
  try {
    const document = JSON.parse(row.canonicalDocument) as Record<string, unknown>;
    const verified = verifyEnvelope({ document, keyId: row.keyId, signature: row.signature }, store);
    trusted = verified.canonical === row.canonicalDocument
      && verified.documentSha256 === row.documentSha256
      && verified.document.authorizationId === row.authorizationId
      && verified.document.tenantId === row.tenantId
      && verified.document.regulatoryClass === row.regulatoryClass
      && verified.document.action === row.action
      && verified.document.sequence === row.sequence;
  } catch {
    trusted = false;
  }
  if (verifiedCache.size > 1000) verifiedCache.clear();
  verifiedCache.set(cacheKey, trusted);
  return trusted;
}
