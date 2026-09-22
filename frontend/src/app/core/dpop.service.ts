import { Injectable } from '@angular/core';

interface StoredDpopKey {
  id: 'current';
  privateKey: CryptoKey;
  publicJwk: JsonWebKey;
  nonce?: string;
  createdAt: string;
}

const DATABASE_NAME = 'app_security';
const STORE_NAME = 'dpop_keys';

@Injectable({ providedIn: 'root' })
export class DpopService {
  private cached: StoredDpopKey | null = null;

  async rotateKey(): Promise<StoredDpopKey> {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign', 'verify']
    );
    const exportedPublicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const publicJwk = this.normalizedPublicJwk(exportedPublicJwk);
    const record: StoredDpopKey = {
      id: 'current',
      privateKey: pair.privateKey,
      publicJwk,
      createdAt: new Date().toISOString()
    };
    await this.put(record);
    this.cached = record;
    return record;
  }

  async currentKey(): Promise<StoredDpopKey | null> {
    if (this.cached) return this.cached;
    this.cached = await this.get();
    return this.cached;
  }

  async requireKey(): Promise<StoredDpopKey> {
    const key = await this.currentKey();
    if (!key) {
      throw new Error('DPOP_PRIVATE_KEY_MISSING');
    }
    return key;
  }

  async setNonce(nonce: string | null): Promise<void> {
    if (!nonce) return;
    const key = await this.currentKey();
    if (!key) return;
    const updated = { ...key, nonce };
    await this.put(updated);
    this.cached = updated;
  }

  async publicJwk(): Promise<JsonWebKey> {
    return this.normalizedPublicJwk((await this.requireKey()).publicJwk);
  }

  async createProof(input: {
    method: string;
    url: string;
    accessToken?: string;
    includeNonce?: boolean;
  }): Promise<string> {
    const record = await this.requireKey();
    const header = {
      typ: 'dpop+jwt',
      alg: 'ES256',
      jwk: {
        kty: record.publicJwk.kty,
        crv: record.publicJwk.crv,
        x: record.publicJwk.x,
        y: record.publicJwk.y
      }
    };
    const payload: Record<string, unknown> = {
      htm: input.method.toUpperCase(),
      htu: new URL(input.url, window.location.origin).toString(),
      iat: Math.floor(Date.now() / 1000),
      jti: crypto.randomUUID()
    };
    if (input.accessToken) {
      payload['ath'] = this.base64url(
        await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(input.accessToken)
        )
      );
    }
    if (input.includeNonce !== false && record.nonce) {
      payload['nonce'] = record.nonce;
    }
    const encodedHeader = this.encodeJson(header);
    const encodedPayload = this.encodeJson(payload);
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      record.privateKey,
      new TextEncoder().encode(signingInput)
    );
    return `${signingInput}.${this.base64url(signature)}`;
  }

  deviceName(): string {
    const browserNavigator = navigator as Navigator & {
      userAgentData?: { platform?: string };
    };
    const platform = browserNavigator.userAgentData?.platform
      || navigator.platform
      || 'Dispositivo';
    const browser = navigator.userAgent.includes('Firefox')
      ? 'Firefox'
      : navigator.userAgent.includes('Edg/')
        ? 'Edge'
        : navigator.userAgent.includes('Chrome/')
          ? 'Chrome'
          : navigator.userAgent.includes('Safari/')
            ? 'Safari'
            : 'Navegador';
    return `${browser} en ${platform}`.slice(0, 160);
  }

  async removeKey(): Promise<void> {
    const database = await this.open();
    await new Promise<void>((resolve, reject) => {
      const request = database.transaction(STORE_NAME, 'readwrite')
        .objectStore(STORE_NAME)
        .delete('current');
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
    database.close();
    this.cached = null;
  }

  private encodeJson(value: unknown): string {
    return this.base64url(
      new TextEncoder().encode(JSON.stringify(value))
    );
  }

  private normalizedPublicJwk(value: JsonWebKey): JsonWebKey {
    if (
      value.kty !== 'EC'
      || value.crv !== 'P-256'
      || typeof value.x !== 'string'
      || typeof value.y !== 'string'
    ) {
      throw new Error('DPOP_PUBLIC_KEY_INVALID');
    }
    return {
      kty: 'EC',
      crv: 'P-256',
      x: value.x,
      y: value.y
    };
  }

  private base64url(value: ArrayBuffer | Uint8Array): string {
    const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
    let binary = '';
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
  }

  private async get(): Promise<StoredDpopKey | null> {
    const database = await this.open();
    const value = await new Promise<StoredDpopKey | null>((resolve, reject) => {
      const request = database.transaction(STORE_NAME, 'readonly')
        .objectStore(STORE_NAME)
        .get('current');
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return value;
  }

  private async put(record: StoredDpopKey): Promise<void> {
    const database = await this.open();
    await new Promise<void>((resolve, reject) => {
      const request = database.transaction(STORE_NAME, 'readwrite')
        .objectStore(STORE_NAME)
        .put(record);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
    database.close();
  }

  private open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE_NAME)) {
          request.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
}
