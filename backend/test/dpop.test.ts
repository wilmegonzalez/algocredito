import assert from 'node:assert/strict';
import {
  generateKeyPairSync,
  randomUUID,
  sign
} from 'node:crypto';
import test from 'node:test';
import type { PoolClient } from 'pg';
import {
  accessTokenHash,
  DpopValidationError,
  jwkThumbprint,
  reserveDpopProof,
  verifyDpopProof,
  type DpopPublicJwk
} from '../src/modules/auth/dpop.service.js';

function keyPair() {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    privateKey: pair.privateKey,
    publicJwk: pair.publicKey.export({ format: 'jwk' }) as DpopPublicJwk
  };
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function proof(input: {
  privateKey: ReturnType<typeof keyPair>['privateKey'];
  publicJwk: DpopPublicJwk;
  method?: string;
  uri?: string;
  accessToken?: string;
  nonce?: string;
  issuedAt?: number;
  jti?: string;
}) {
  const header = encode({
    typ: 'dpop+jwt',
    alg: 'ES256',
    jwk: input.publicJwk
  });
  const payload = encode({
    htm: input.method ?? 'GET',
    htu: input.uri ?? 'https://api.example.test/api/clients',
    iat: input.issuedAt ?? Math.floor(Date.now() / 1000),
    jti: input.jti ?? randomUUID(),
    ...(input.accessToken ? { ath: accessTokenHash(input.accessToken) } : {}),
    ...(input.nonce ? { nonce: input.nonce } : {})
  });
  const signingInput = `${header}.${payload}`;
  const signature = sign('sha256', Buffer.from(signingInput), {
    key: input.privateKey,
    dsaEncoding: 'ieee-p1363'
  }).toString('base64url');
  return `${signingInput}.${signature}`;
}

function expectCode(action: () => unknown, code: string): void {
  assert.throws(action, (error: unknown) =>
    error instanceof DpopValidationError && error.code === code
  );
}

test('accepts a fresh proof from the key bound to the access token session', () => {
  const bound = keyPair();
  const accessToken = 'short-lived-access-token';
  const nonce = 'server-nonce';
  const value = proof({
    ...bound,
    accessToken,
    nonce
  });
  const result = verifyDpopProof({
    proof: value,
    method: 'GET',
    uri: 'https://api.example.test/api/clients',
    expectedThumbprint: jwkThumbprint(bound.publicJwk),
    expectedPublicJwk: bound.publicJwk,
    accessToken,
    nonce
  });
  assert.equal(result.thumbprint, jwkThumbprint(bound.publicJwk));
});

test('rejects a copied access token when another browser signs with a different key', () => {
  const original = keyPair();
  const attacker = keyPair();
  const copiedToken = 'copied-access-token';
  const value = proof({ ...attacker, accessToken: copiedToken });
  expectCode(() => verifyDpopProof({
    proof: value,
    method: 'GET',
    uri: 'https://api.example.test/api/clients',
    expectedThumbprint: jwkThumbprint(original.publicJwk),
    accessToken: copiedToken
  }), 'DPOP_KEY_MISMATCH');
});

test('rejects expired proofs and method, URL, nonce, and access-token mismatches', () => {
  const bound = keyPair();
  const base = {
    ...bound,
    method: 'POST',
    uri: 'https://api.example.test/api/payments',
    accessToken: 'token-a',
    nonce: 'nonce-a'
  };
  const valid = proof(base);
  const verify = (overrides: Partial<Parameters<typeof verifyDpopProof>[0]>) =>
    verifyDpopProof({
      proof: valid,
      method: 'POST',
      uri: base.uri,
      expectedThumbprint: jwkThumbprint(bound.publicJwk),
      accessToken: 'token-a',
      nonce: 'nonce-a',
      ...overrides
    });
  expectCode(() => verify({ method: 'DELETE' }), 'DPOP_METHOD_MISMATCH');
  expectCode(
    () => verify({ uri: 'https://api.example.test/api/loans' }),
    'DPOP_URI_MISMATCH'
  );
  expectCode(() => verify({ accessToken: 'token-b' }), 'DPOP_ACCESS_TOKEN_MISMATCH');
  expectCode(() => verify({ nonce: 'nonce-b' }), 'DPOP_NONCE_MISMATCH');

  const expired = proof({
    ...base,
    issuedAt: Math.floor(Date.now() / 1000) - 121
  });
  expectCode(() => verifyDpopProof({
    proof: expired,
    method: 'POST',
    uri: base.uri,
    expectedPublicJwk: bound.publicJwk,
    accessToken: 'token-a',
    nonce: 'nonce-a',
    maxAgeSeconds: 60
  }), 'DPOP_PROOF_EXPIRED');
});

test('reserves each jti once per tenant session and rejects replay', async () => {
  const seen = new Set<string>();
  const client = {
    async query(_sql: string, values: unknown[]) {
      const key = `${values[0]}:${values[1]}:${values[2]}`;
      if (seen.has(key)) return { rowCount: 0 };
      seen.add(key);
      return { rowCount: 1 };
    }
  } as unknown as PoolClient;
  const input = {
    tenantId: randomUUID(),
    sessionId: randomUUID(),
    jti: randomUUID(),
    issuedAt: new Date(),
    maxAgeSeconds: 60
  };
  assert.equal(await reserveDpopProof(client, input), true);
  assert.equal(await reserveDpopProof(client, input), false);
  assert.equal(await reserveDpopProof(client, {
    ...input,
    tenantId: randomUUID()
  }), true);
});
