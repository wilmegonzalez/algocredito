import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { config } from '../../core/config/environment.js';

const VERSION = 'v1';

function key(): Buffer {
  if (!config.PUSH_TOKEN_ENCRYPTION_KEY) {
    throw new Error('Push móvil no está configurado.');
  }
  return Buffer.from(config.PUSH_TOKEN_ENCRYPTION_KEY, 'base64url');
}

export function hashPushToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function encryptPushToken(token: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv, tag, encrypted]
    .map((part) => typeof part === 'string' ? part : part.toString('base64url'))
    .join('.');
}

export function decryptPushToken(value: string): string {
  const [version, ivText, tagText, encryptedText] = value.split('.');
  if (version !== VERSION || !ivText || !tagText || !encryptedText) {
    throw new Error('Token push cifrado inválido.');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm', key(), Buffer.from(ivText, 'base64url')
  );
  decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(encryptedText, 'base64url')),
    decipher.final()
  ]).toString('utf8');
}
