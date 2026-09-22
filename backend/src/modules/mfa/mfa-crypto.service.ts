import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes
} from 'node:crypto';
import { config } from '../../core/config/environment.js';

export interface EncryptedMfaSecret {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
  keyVersion: number;
}

function decodeConfiguredKey(value: string | undefined, fallback: string): Buffer {
  if (!value) {
    return createHash('sha256').update(fallback).digest();
  }
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length !== 32) {
    throw new Error('La clave MFA debe contener exactamente 32 bytes en Base64URL.');
  }
  return decoded;
}

function keyForVersion(version: number): Buffer {
  if (version === config.MFA_ENCRYPTION_KEY_VERSION) {
    return decodeConfiguredKey(
      config.MFA_ENCRYPTION_KEY,
      `algocredito-mfa-development:${config.JWT_SECRET}`
    );
  }
  if (
    version === config.MFA_ENCRYPTION_KEY_VERSION - 1
    && config.MFA_ENCRYPTION_KEY_PREVIOUS
  ) {
    return decodeConfiguredKey(config.MFA_ENCRYPTION_KEY_PREVIOUS, '');
  }
  throw new Error(`No existe una clave MFA disponible para la versión ${version}.`);
}

export function encryptMfaSecret(secret: string): EncryptedMfaSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    'aes-256-gcm',
    keyForVersion(config.MFA_ENCRYPTION_KEY_VERSION),
    iv
  );
  const ciphertext = Buffer.concat([
    cipher.update(secret, 'utf8'),
    cipher.final()
  ]);
  return {
    ciphertext,
    iv,
    authTag: cipher.getAuthTag(),
    keyVersion: config.MFA_ENCRYPTION_KEY_VERSION
  };
}

export function decryptMfaSecret(data: EncryptedMfaSecret): string {
  const decipher = createDecipheriv(
    'aes-256-gcm',
    keyForVersion(data.keyVersion),
    data.iv
  );
  decipher.setAuthTag(data.authTag);
  return Buffer.concat([
    decipher.update(data.ciphertext),
    decipher.final()
  ]).toString('utf8');
}
