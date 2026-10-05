import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { generateRegistrationOptions,verifyRegistrationResponse,verifyAuthenticationResponse } from '@simplewebauthn/server';
import { authenticator } from './helpers/passkey-authenticator.js';
import { webauthnConfiguration,passkeyUserHandle,PASSKEY_MAXIMUM } from '../src/modules/passkeys/passkeys.config.js';
import { loginVerifySchema } from '../src/modules/passkeys/passkeys.schemas.js';

test('WebAuthn trusted RP/origins reject HTTP production, arbitrary hosts and mixed RPs', () => {
  assert.deepEqual(webauthnConfiguration(['https://credito.algoback.com']).rpID, 'credito.algoback.com');
  assert.equal(webauthnConfiguration(['http://localhost:4200']).rpID,'localhost');
  for (const origins of [['http://credito.algoback.com'],['https://credito.algoback.com','https://evil.test'],['http://127.0.0.1:4200']]) assert.throws(() => webauthnConfiguration(origins));
  assert.equal(PASSKEY_MAXIMUM,4);
  const id = randomUUID(); assert.equal(passkeyUserHandle(id),Buffer.from(id.replaceAll('-',''),'hex').toString('base64url'));
});
for (const rsa of [false,true]) {
  test(`Real WebAuthn library verifies ${rsa ? 'RS256' : 'ES256'} registration and signed UV login`, async () => {
    const device = authenticator(rsa);
    const options = await generateRegistrationOptions({ rpID:'localhost',rpName:'Test',userName:'test', supportedAlgorithmIDs:[-7,-257], authenticatorSelection: { residentKey:'required',userVerification:'required' } });
    const registration = await verifyRegistrationResponse({ response:device.register(options.challenge),expectedChallenge:options.challenge,expectedOrigin:'http://localhost:4200',expectedRPID:'localhost',requireUserVerification:true });
    assert.equal(registration.verified,true);
    const credential = registration.registrationInfo!.credential;
    const response = device.assert(options.challenge,passkeyUserHandle(randomUUID()),1);
    const verification = { response, credential,expectedChallenge:options.challenge,expectedOrigin:'http://localhost:4200',expectedRPID:'localhost',requireUserVerification:true };
    assert.equal((await verifyAuthenticationResponse(verification)).verified,true);
    await assert.rejects(() => verifyAuthenticationResponse({ ...verification, response:device.assert(options.challenge,response.response.userHandle!,1,{uv:false}) }));
    await assert.rejects(() => verifyAuthenticationResponse({ ...verification,expectedRPID:'evil.test' }));
    await assert.rejects(() => verifyAuthenticationResponse({ ...verification,expectedOrigin:'https://evil.test' }));
    await assert.rejects(() => verifyAuthenticationResponse({ ...verification,expectedChallenge:'incorrect' }));
    await assert.rejects(() => verifyRegistrationResponse({ response:device.register(options.challenge,{uv:false}),expectedChallenge:options.challenge,expectedOrigin:'http://localhost:4200',expectedRPID:'localhost',requireUserVerification:true }));
    assert.equal(loginVerifySchema.safeParse({ challengeId: randomUUID(), response: {...response,rawId:'wrong'},dpopPublicJwk:{kty:'EC',crv:'P-256',x:'a'.repeat(43),y:'b'.repeat(43)} }).success,false);
  });
}
