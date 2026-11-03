import { createHmac, timingSafeEqual } from 'node:crypto';
import { hashInternalBody, signInternalRequest, verifyInternalSignature, type InternalSignatureInput } from '../modules/internal-platform/internal-platform.signature.js';

export const EVIDENCE_PROTOCOL = 'algocredito-institution-evidence/1';
export const EVIDENCE_PATH = '/institution-evidence/v1/read';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export interface EvidenceClaims {
  tenantId: string; linkId?: string; declarationId?:string; requestId?:string; requestVersion?:number; documentId: string; actorId: string;
  sessionId: string; expectedVersion: number; purpose: 'LEGAL_REVIEW' | 'CAPABILITY' | 'SAVINGS_REVIEW';
}
export function validEvidenceClaims(value: unknown): value is EvidenceClaims {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const common=['tenantId','documentId','actorId','sessionId'].every(k=>typeof v[k]==='string'&&UUID.test(v[k] as string))
    && Number.isSafeInteger(v.expectedVersion)&&Number(v.expectedVersion)>0;
  if(!common)return false;
  if(v.purpose==='SAVINGS_REVIEW')return Object.keys(v).sort().join(',')==='actorId,declarationId,documentId,expectedVersion,purpose,requestId,requestVersion,sessionId,tenantId'
    && ['declarationId','requestId'].every(k=>typeof v[k]==='string'&&UUID.test(v[k] as string))&&Number.isSafeInteger(v.requestVersion)&&Number(v.requestVersion)>0;
  return Object.keys(v).sort().join(',')==='actorId,documentId,expectedVersion,linkId,purpose,sessionId,tenantId'
    &&typeof v.linkId==='string'&&UUID.test(v.linkId)&&(v.purpose==='LEGAL_REVIEW'||v.purpose==='CAPABILITY');
}
function envelope(claims: EvidenceClaims, body: Buffer, timestamp: string, nonce: string): InternalSignatureInput {
  return { method: 'POST', path: EVIDENCE_PATH, clientId: EVIDENCE_PROTOCOL, keyId: 'dedicated-document-key',
    timestamp, nonce, actorId: claims.actorId, correlationId: claims.sessionId,
    idempotencyKey: claims.purpose==='SAVINGS_REVIEW'?`${claims.requestId}:${claims.requestVersion}:${claims.declarationId}:${claims.expectedVersion}`:`${claims.linkId}:${claims.expectedVersion}`, bodyHash: hashInternalBody(body) };
}
export function signEvidenceRequest(secret: string, claims: EvidenceClaims, timestamp: string, nonce: string) {
  if (!validEvidenceClaims(claims) || Buffer.from(secret,'base64url').length !== 32) throw new Error('EVIDENCE_PROTOCOL_INVALID');
  const body = Buffer.from(JSON.stringify(claims));
  return { body, signature: signInternalRequest(secret,envelope(claims,body,timestamp,nonce)) };
}
/** Per-custodian admission: bounded replay state, no silent eviction of valid nonces. */
export class EvidenceRequestVerifier {
  private readonly nonces = new Map<string,number>();
  constructor(private readonly secret: string, private readonly now = () => Date.now()) {
    if (Buffer.from(secret,'base64url').length !== 32) throw new Error('EVIDENCE_KEY_INVALID');
  }
  verify(body: Buffer, timestamp: string, nonce: string, signature: string): EvidenceClaims {
    const deny = () => new Error('EVIDENCE_AUTHENTICATION_DENIED');
    if (body.length > 2048 || !/^\d{13}$/.test(timestamp) || !/^[A-Za-z0-9_-]{43}$/.test(nonce)
      || !/^[A-Za-z0-9_-]{43}$/.test(signature)) throw deny();
    const now = this.now(), at = Number(timestamp);
    if (Math.abs(now-at) > 30_000) throw deny();
    let claims: unknown;
    try { claims = JSON.parse(body.toString('utf8')); } catch { throw deny(); }
    if (!validEvidenceClaims(claims) || !verifyInternalSignature(this.secret,envelope(claims,body,timestamp,nonce),signature)) throw deny();
    for (const [key,expires] of this.nonces) if (expires < now) this.nonces.delete(key);
    if (this.nonces.has(nonce) || this.nonces.size >= 4096) throw deny();
    // Retain through the latest acceptance instant (including allowed future timestamps).
    this.nonces.set(nonce, at+30_000);
    return claims;
  }
}
export function evidenceResponseMac(secret: string, nonce: string, status: number, body: Buffer) {
  return createHmac('sha256',Buffer.from(secret,'base64url'))
    .update([EVIDENCE_PROTOCOL,nonce,String(status),hashInternalBody(body)].join('\n')).digest('base64url');
}
export function verifyEvidenceResponse(secret: string, nonce: string, status: number, body: Buffer, mac: string) {
  const expected = Buffer.from(evidenceResponseMac(secret,nonce,status,body));
  const received = Buffer.from(mac);
  return expected.length === received.length && timingSafeEqual(expected,received);
}
