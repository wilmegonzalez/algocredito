import {dateTimeText} from '../../shared/zod-compat.js';
import { readFileSync, statSync } from 'node:fs';
import { z } from 'zod';

/**
 * Claves públicas de confianza para autorizaciones regulatorias (161).
 *
 * Solo claves públicas Ed25519. La clave privada vive exclusivamente en la
 * plataforma: nunca en el repositorio, el frontend, los paquetes, las
 * instalaciones ON_PREMISES ni las bases de los clientes.
 *
 * El almacén de producción viaja dentro del release (cubierto por SHA256SUMS y
 * por la firma del release cuando existe) y no se reemplaza por configuración.
 * Está vacío hasta que la plataforma publique su primera clave: mientras tanto
 * ninguna clase regulada se habilita, que es el resultado seguro.
 *
 * Rotación: varias claves a la vez, cada una con su ventana de emisión. Una
 * clave RETIRED sigue verificando documentos emitidos dentro de su ventana;
 * una REVOKED invalida todo lo que firmó. `revokedAuthorizations` permite a la
 * plataforma retirar documentos concretos con un release.
 */
const keySchema = z.object({
  keyId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/),
  algorithm: z.literal('Ed25519'),
  /** SubjectPublicKeyInfo DER en base64. */
  publicKey: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).min(40).max(200),
  notBefore: dateTimeText({ offset: true }),
  notAfter: dateTimeText({ offset: true }),
  status: z.enum(['ACTIVE', 'RETIRED', 'REVOKED'])
}).strict();

export const trustStoreSchema = z.object({
  version: z.literal(1),
  keys: z.array(keySchema).max(32),
  revokedAuthorizations: z.array(z.string().guid('Invalid uuid')).max(10_000)
}).strict().superRefine((store, context) => {
  const ids = new Set<string>();
  for (const key of store.keys) {
    if (ids.has(key.keyId)) context.addIssue({ code: 'custom', message: `Clave repetida: ${key.keyId}` });
    ids.add(key.keyId);
    if (key.notAfter <= key.notBefore) context.addIssue({ code: 'custom', message: `Ventana inválida: ${key.keyId}` });
  }
});
export type TrustStore = z.infer<typeof trustStoreSchema>;
export type TrustedKey = TrustStore['keys'][number];

/** Almacén publicado con el release. Sin claves de la plataforma todavía. */
export const RELEASE_TRUST_STORE: TrustStore = Object.freeze({
  version: 1,
  keys: [],
  revokedAuthorizations: []
}) as TrustStore;

let cached: { path: string; mtimeMs: number; store: TrustStore } | null = null;

/**
 * Almacén vigente. En development/test puede venir de REGULATORY_TRUST_FILE
 * (la configuración lo rechaza en producción). Un archivo inválido falla
 * cerrado: no hay claves de confianza.
 */
export function trustStore(): TrustStore {
  const path = process.env.REGULATORY_TRUST_FILE;
  if (!path) return RELEASE_TRUST_STORE;
  // Igual que la validación de configuración: nunca fuera de development/test.
  if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')) return { version: 1, keys: [], revokedAuthorizations: [] };
  try {
    const mtimeMs = statSync(path).mtimeMs;
    if (cached && cached.path === path && cached.mtimeMs === mtimeMs) return cached.store;
    const store = trustStoreSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    cached = { path, mtimeMs, store };
    return store;
  } catch {
    return { version: 1, keys: [], revokedAuthorizations: [] };
  }
}

/** Huella del almacén para invalidar verificaciones en caché tras una rotación. */
export function trustStoreFingerprint(store: TrustStore): string {
  return JSON.stringify([store.keys.map(key => [key.keyId, key.status, key.notBefore, key.notAfter, key.publicKey]),
    store.revokedAuthorizations.length, store.revokedAuthorizations.slice(-5)]);
}
