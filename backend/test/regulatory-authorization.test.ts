import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  AuthorizationError, canonicalJson, storedAuthorizationTrusted, verifyEnvelope
} from '../src/modules/accounts/regulatory-authorization.js';
import * as authorizationModule from '../src/modules/accounts/regulatory-authorization.js';
import { RELEASE_TRUST_STORE, trustStore } from '../src/modules/accounts/regulatory-trust.js';
import { declarationSchema, maskDocument } from '../src/modules/identity/identity.rules.js';
import { run } from '../src/operations/regulatory-authorization.cli.js';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './helpers/regulatory-signing.js';

/** 161: autorizaciones regulatorias firmadas, verificadas sin la base. */
const tenantId = randomUUID(), installationId = randomUUID();
const legalId = { type: 'RNC' as const, number: '101000001' };
const rejects = (work: () => unknown, code: string) =>
  assert.throws(work, (error: unknown) => error instanceof AuthorizationError && error.code === code, code);

test('161: serialización canónica estable, sin espacios y sin decimales', () => {
  assert.equal(canonicalJson({ b: 1, a: [true, null, 'x'], c: { z: 'ü', y: '"' } }), '{"a":[true,null,"x"],"b":1,"c":{"y":"\\"","z":"ü"}}');
  assert.equal(canonicalJson({ a: 1 }), canonicalJson(JSON.parse('{ "a" : 1 }')));
  assert.throws(() => canonicalJson({ amount: 1.5 }));
});

test('161: firma válida, documento alterado y firma alterada', () => {
  const signer = testSigner();
  const trust = trustFor([{ signer }]);
  const envelope = signEnvelope(authorizationDocument({ tenantId, installationId, legalId, signer }), signer);
  const verified = verifyEnvelope(envelope, trust);
  assert.equal(verified.document.tenantId, tenantId);
  assert.match(verified.documentSha256, /^[0-9a-f]{64}$/);
  rejects(() => verifyEnvelope({ ...envelope, document: { ...envelope.document, tenantId: randomUUID() } }, trust), 'AUTHORIZATION_SIGNATURE_INVALID');
  rejects(() => verifyEnvelope({ ...envelope, document: { ...envelope.document, regulatoryClass: 'CUSTOMER_BALANCE' } }, trust), 'AUTHORIZATION_SIGNATURE_INVALID');
  const flipped = envelope.signature.slice(0, 10) + (envelope.signature[10] === 'A' ? 'B' : 'A') + envelope.signature.slice(11);
  rejects(() => verifyEnvelope({ ...envelope, signature: flipped }, trust), 'AUTHORIZATION_SIGNATURE_INVALID');
  rejects(() => verifyEnvelope({ ...envelope, document: { ...envelope.document, extra: true } }, trust), 'AUTHORIZATION_DOCUMENT_INVALID');
  rejects(() => verifyEnvelope({ ...envelope, keyId: 'otra-clave' }, trust), 'AUTHORIZATION_DOCUMENT_INVALID');
});

test('161: confianza de claves, rotación y revocación', () => {
  const oldKey = testSigner('regauth-2026-01'), newKey = testSigner('regauth-2026-02'), stranger = testSigner('ajena');
  const doc = (signer: typeof oldKey, extra: Record<string, unknown> = {}) =>
    signEnvelope(authorizationDocument({ tenantId, installationId, legalId, signer, ...extra }), signer);
  // Clave desconocida: no es de confianza aunque la firma sea matemáticamente válida.
  rejects(() => verifyEnvelope(doc(stranger), trustFor([{ signer: oldKey }])), 'AUTHORIZATION_KEY_UNTRUSTED');
  // Rotación: la anterior RETIRED sigue verificando lo emitido en su ventana; la nueva verifica lo suyo.
  const rotation = trustFor([{ signer: oldKey, status: 'RETIRED' }, { signer: newKey }]);
  assert.ok(verifyEnvelope(doc(oldKey), rotation));
  assert.ok(verifyEnvelope(doc(newKey), rotation));
  // Fuera de la ventana de emisión de la clave.
  rejects(() => verifyEnvelope(doc(oldKey), trustFor([{ signer: oldKey, notAfter: '2021-01-01T00:00:00Z' }])), 'AUTHORIZATION_KEY_UNTRUSTED');
  // Clave revocada invalida todo lo que firmó.
  rejects(() => verifyEnvelope(doc(oldKey), trustFor([{ signer: oldKey, status: 'REVOKED' }])), 'AUTHORIZATION_KEY_REVOKED');
  // Documento revocado por la plataforma.
  const revoked = doc(newKey);
  rejects(() => verifyEnvelope(revoked, trustFor([{ signer: newKey }], [String(revoked.document.authorizationId)])), 'AUTHORIZATION_REVOKED');
});

test('161: revalidación máxima de 13 meses y vigencias coherentes', () => {
  const signer = testSigner();
  const trust = trustFor([{ signer }]);
  const base = authorizationDocument({ tenantId, installationId, legalId, signer });
  const issued = String(base.issuedAt).slice(0, 10);
  const year = Number(issued.slice(0, 4));
  rejects(() => verifyEnvelope(signEnvelope({ ...base, validUntil: `${year + 2}${issued.slice(4)}` }, signer), trust), 'AUTHORIZATION_DOCUMENT_INVALID');
  rejects(() => verifyEnvelope(signEnvelope({ ...base, validUntil: `${year - 1}${issued.slice(4)}` }, signer), trust), 'AUTHORIZATION_DOCUMENT_INVALID');
  // La vigencia legal puede vencer antes que la revalidación: prevalece y se conserva.
  const legal = verifyEnvelope(signEnvelope({ ...base, legalValidUntil: issued }, signer), trust);
  assert.equal(legal.document.legalValidUntil, issued);
});

test('161: una fila guardada solo habilita si coincide exactamente con lo firmado', () => {
  const signer = testSigner();
  const trust = trustFor([{ signer }]);
  const envelope = signEnvelope(authorizationDocument({ tenantId, installationId, legalId, signer }), signer);
  const verified = verifyEnvelope(envelope, trust);
  const row = { authorizationId: verified.document.authorizationId, tenantId, regulatoryClass: 'DEPOSIT_TAKING',
    action: 'GRANTED', sequence: 1, keyId: signer.keyId, canonicalDocument: verified.canonical,
    documentSha256: verified.documentSha256, signature: verified.signature };
  assert.equal(storedAuthorizationTrusted(row, trust), true);
  assert.equal(storedAuthorizationTrusted({ ...row, action: 'REVOKED' }, trust), false);
  assert.equal(storedAuthorizationTrusted({ ...row, tenantId: randomUUID() }, trust), false);
  assert.equal(storedAuthorizationTrusted({ ...row, canonicalDocument: JSON.stringify(envelope.document, null, 1) }, trust), false);
  assert.equal(storedAuthorizationTrusted({ ...row, signature: 'A'.repeat(86) }, trust), false);
  // Sin claves de confianza (almacén del release vacío), nada habilita.
  assert.equal(storedAuthorizationTrusted(row, RELEASE_TRUST_STORE), false);
});

test('161: el almacén de producción no tiene claves y no acepta reemplazo fuera de development/test', () => {
  assert.equal(RELEASE_TRUST_STORE.keys.length, 0);
  const signer = testSigner();
  const dir = mkdtempSync(join(tmpdir(), 'trust161-'));
  const file = join(dir, 'trust.json');
  writeFileSync(file, JSON.stringify(trustFor([{ signer }])));
  const previous = { file: process.env.REGULATORY_TRUST_FILE, env: process.env.NODE_ENV };
  try {
    process.env.REGULATORY_TRUST_FILE = file;
    process.env.NODE_ENV = 'test';
    assert.equal(trustStore().keys.length, 1);
    process.env.NODE_ENV = 'production';
    assert.equal(trustStore().keys.length, 0, 'producción ignora el archivo de pruebas');
  } finally {
    process.env.REGULATORY_TRUST_FILE = previous.file;
    if (previous.env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous.env;
  }
});

test('161: el producto no incluye firmador ni claves privadas', () => {
  assert.equal(Object.keys(authorizationModule).some(name => /sign(?!ature)/i.test(name) && name !== 'storedAuthorizationTrusted'), false);
  const sources = ['../src/modules/accounts/regulatory-trust.ts', '../src/modules/accounts/regulatory-authorization.ts',
    '../src/operations/regulatory-authorization.cli.ts'].map(path => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n');
  assert.doesNotMatch(sources, /PRIVATE KEY|createPrivateKey|crypto\.sign\(|\bsign\(null/);
});

test('161: CLI verifica sin base y exige --execute para importar', async () => {
  const signer = testSigner();
  const dir = mkdtempSync(join(tmpdir(), 'cli161-'));
  const trustFile = join(dir, 'trust.json'), docFile = join(dir, 'auth.json');
  writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
  writeFileSync(docFile, JSON.stringify(signEnvelope(authorizationDocument({ tenantId, installationId, legalId, signer }), signer)));
  const previous = { file: process.env.REGULATORY_TRUST_FILE, env: process.env.NODE_ENV };
  process.env.REGULATORY_TRUST_FILE = trustFile; process.env.NODE_ENV = 'test';
  try {
    const output: unknown[] = [];
    await run(['verify', '--file', docFile], value => output.push(value));
    assert.equal((output[0] as { verified: boolean; tenantId: string }).verified, true);
    await assert.rejects(run(['import', '--file', docFile, '--operator', 'Operador']), /EXECUTE_FLAG_REQUIRED/);
    const previousUrl = process.env.REGULATORY_DATABASE_URL;
    delete process.env.REGULATORY_DATABASE_URL;
    await assert.rejects(run(['import', '--file', docFile, '--operator', 'Operador', '--execute']), /REGULATORY_DATABASE_URL_REQUIRED/);
    if (previousUrl) process.env.REGULATORY_DATABASE_URL = previousUrl;
    writeFileSync(join(dir, 'tampered.json'), readFileSync(docFile, 'utf8').replace('LIC-TEST-161', 'LIC-FALSA-161'));
    await assert.rejects(run(['verify', '--file', join(dir, 'tampered.json')]), (error: unknown) =>
      error instanceof AuthorizationError && error.code === 'AUTHORIZATION_SIGNATURE_INVALID');
  } finally {
    process.env.REGULATORY_TRUST_FILE = previous.file;
    if (previous.env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous.env;
  }
});

test('161: declaraciones coherentes y documentos enmascarados', () => {
  assert.ok(declarationSchema.parse({ statement: 'NO_RELEVANT_RELATIONSHIPS' }));
  assert.throws(() => declarationSchema.parse({ statement: 'HAS_RELATIONSHIPS', relations: [] }), /al menos una/);
  assert.throws(() => declarationSchema.parse({ statement: 'NO_RELEVANT_RELATIONSHIPS',
    relations: [{ relationship: 'SPOUSE_PARTNER', description: 'Cónyuge' }] }), /sin relaciones/);
  assert.throws(() => declarationSchema.parse({ statement: 'HAS_RELATIONSHIPS', relations: [{ relationship: 'OTHER' }] }), /Identifica/);
  assert.equal(maskDocument('00100000001'), '•••0001');
  assert.equal(maskDocument(null), null);
});
