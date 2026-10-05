// TEST ONLY: deterministic protocol fixtures signed with throwaway keys.
// Production decoding/signature verification remains SimpleWebAuthn's authority.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import type { RegistrationResponseJSON, AuthenticationResponseJSON } from '@simplewebauthn/server';
export function authenticator(rsa = false, synced = false) {
  const keys = rsa ? generateKeyPairSync('rsa', { modulusLength: 2048 })
    : generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = keys.publicKey.export({ format: 'jwk' });
  const cose = rsa ? new Map<number,number|Uint8Array>([[1,3],[3,-257],[-1,Buffer.from(jwk.n!, 'base64url')],[-2,Buffer.from(jwk.e!, 'base64url')]])
    : new Map<number,number|Uint8Array>([[1,2],[3,-7],[-1,1],[-2,Buffer.from(jwk.x!, 'base64url')],[-3,Buffer.from(jwk.y!, 'base64url')]]);
  const id = randomBytes(32), credentialId = id.toString('base64url');
  const clientData = (type: string, challenge: string, origin: string, crossOrigin = false) =>
    Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin }));
  function authData(rp: string, counter: number, uv: boolean, attestation: boolean, backup = synced) {
    const header = Buffer.alloc(37);
    createHash('sha256').update(rp).digest().copy(header);
    header[32] = 1 | (uv ? 4 : 0) | (synced ? 8 : 0) | (backup ? 16 : 0) | (attestation ? 64 : 0);
    header.writeUInt32BE(counter, 33);
    if (!attestation) return header;
    const length = Buffer.alloc(2); length.writeUInt16BE(id.length);
    return Buffer.concat([header, Buffer.alloc(16), length, id, isoCBOR.encode(cose)]);
  }
  return { credentialId,
    register(challenge: string, options: { rp?: string; origin?: string; uv?: boolean; crossOrigin?: boolean } = {}): RegistrationResponseJSON {
      const data = clientData('webauthn.create', challenge, options.origin ?? 'http://localhost:4200', options.crossOrigin);
      const att = isoCBOR.encode(new Map([['fmt','none'],['attStmt',new Map()],['authData',authData(options.rp ?? 'localhost',0,options.uv ?? true,true)]]));
      return { id: credentialId, rawId: credentialId, type: 'public-key', clientExtensionResults: { credProps: { rk: true } },
        response: { clientDataJSON: data.toString('base64url'), attestationObject: Buffer.from(att).toString('base64url'), transports: ['usb'] } };
    },
    assert(challenge: string, handle: string, counter = 1, options: { rp?: string; origin?: string; uv?: boolean; backup?: boolean; crossOrigin?: boolean } = {}): AuthenticationResponseJSON {
      const data = clientData('webauthn.get',challenge,options.origin ?? 'http://localhost:4200', options.crossOrigin);
      const auth = authData(options.rp ?? 'localhost', counter, options.uv ?? true, false, options.backup ?? synced);
      const signature = sign('sha256',Buffer.concat([auth,createHash('sha256').update(data).digest()]),keys.privateKey);
      return { id: credentialId, rawId: credentialId, type: 'public-key', clientExtensionResults: {},
        response: { clientDataJSON: data.toString('base64url'),authenticatorData: auth.toString('base64url'), signature: signature.toString('base64url'), userHandle: handle } };
    }
  };
}
