import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { canonicalJson, AUTHORIZATION_FORMAT } from '../../src/modules/accounts/regulatory-authorization.js';
import type { TrustStore } from '../../src/modules/accounts/regulatory-trust.js';

/**
 * Solo pruebas: genera claves Ed25519 efímeras y firma documentos como lo
 * haría la plataforma. El producto no incluye ningún firmador ni clave privada.
 */
export interface TestSigner { keyId: string; privateKey: KeyObject; publicKeyDer: string }

export function testSigner(keyId = `test-${randomUUID().slice(0, 8)}`): TestSigner {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { keyId, privateKey, publicKeyDer: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
}

export function trustFor(signers: Array<{ signer: TestSigner; status?: 'ACTIVE' | 'RETIRED' | 'REVOKED';
  notBefore?: string; notAfter?: string }>, revokedAuthorizations: string[] = []): TrustStore {
  return { version: 1, revokedAuthorizations, keys: signers.map(({ signer, status, notBefore, notAfter }) => ({
    keyId: signer.keyId, algorithm: 'Ed25519', publicKey: signer.publicKeyDer,
    notBefore: notBefore ?? '2020-01-01T00:00:00Z', notAfter: notAfter ?? '2099-01-01T00:00:00Z', status: status ?? 'ACTIVE' })) };
}

export function authorizationDocument(overrides: Record<string, unknown> & { tenantId: string; installationId: string;
  legalId: { type: 'RNC' | 'CEDULA'; number: string }; signer: TestSigner }) {
  const { legalId, signer, ...rest } = overrides;
  const issuedAt = new Date(Date.now() - 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  // La vigencia empieza el día UTC anterior: el día local de la empresa (UTC-4)
  // puede ser todavía el anterior al día UTC y la autorización no estaría vigente.
  const today = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const year = Number(today.slice(0, 4));
  return {
    format: AUTHORIZATION_FORMAT, authorizationId: randomUUID(), sequence: 1, previousAuthorizationId: null,
    tenantLegalId: legalId, regulatoryClass: 'DEPOSIT_TAKING', action: 'GRANTED',
    authority: 'Superintendencia sintética', licenseReference: 'LIC-TEST-161', scope: null,
    validFrom: today, validUntil: `${year + 1}${today.slice(4)}`, legalValidUntil: null, issuedAt,
    evidenceSha256: 'a'.repeat(64), issuer: { keyId: signer.keyId, actorId: randomUUID() },
    ...rest
  };
}

export function signEnvelope(document: Record<string, unknown>, signer: TestSigner) {
  const signature = sign(null, Buffer.from(canonicalJson(document), 'utf8'), signer.privateKey).toString('base64url');
  return { document, keyId: signer.keyId, signature };
}
