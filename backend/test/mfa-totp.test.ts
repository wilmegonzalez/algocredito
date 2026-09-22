import assert from 'node:assert/strict';
import test from 'node:test';
import {
  generateTotpSecret,
  totpUri,
  validateTotp
} from '../src/modules/mfa/mfa-totp.service.js';

const dependencyAvailable = await import('otpauth')
  .then(() => true)
  .catch(() => false);

test('TOTP uses six digits, 30 seconds and rejects malformed codes', {
  skip: dependencyAvailable ? false : 'Ejecuta npm install para instalar otpauth.'
}, async () => {
  const OTPAuth = await import('otpauth');
  const secret = await generateTotpSecret();
  const uri = await totpUri(secret, 'persona@example.com');
  assert.match(uri, /^otpauth:\/\/totp\//);
  assert.match(uri, /digits=6/);
  assert.match(uri, /period=30/);
  assert.deepEqual(await validateTotp(secret, 'ABC123'), {
    valid: false,
    counter: null
  });

  const parsed = OTPAuth.URI.parse(uri);
  const token = parsed.generate();
  const accepted = await validateTotp(secret, token);
  assert.equal(accepted.valid, true);
  assert.equal(typeof accepted.counter, 'number');
});
