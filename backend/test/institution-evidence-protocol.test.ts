import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { EvidenceRequestVerifier, signEvidenceRequest, validEvidenceClaims, evidenceResponseMac, verifyEvidenceResponse, type EvidenceClaims } from '../src/institution-evidence/protocol.js';
const secret = randomBytes(32).toString('base64url');
const claims = (): EvidenceClaims => ({tenantId:randomUUID(),linkId:randomUUID(),documentId:randomUUID(),actorId:randomUUID(),sessionId:randomUUID(),expectedVersion:1,purpose:'LEGAL_REVIEW'});
const nonce = () => randomBytes(32).toString('base64url');
test('document protocol: signature binds exact institution/document/actor/session/version/purpose and bytes',()=>{
 const now=Date.now(),at=String(now),n=nonce(),c=claims(),signed=signEvidenceRequest(secret,c,at,n);
 assert.deepEqual(new EvidenceRequestVerifier(secret,()=>now).verify(signed.body,at,n,signed.signature),c);
 for(const field of ['tenantId','linkId','documentId','actorId','sessionId'] as const){
  const tampered=Buffer.from(JSON.stringify({...c,[field]:randomUUID()}));
  assert.throws(()=>new EvidenceRequestVerifier(secret,()=>now).verify(tampered,at,n,signed.signature),/DENIED/);
 }
 assert.throws(()=>new EvidenceRequestVerifier(randomBytes(32).toString('base64url'),()=>now).verify(signed.body,at,n,signed.signature),/DENIED/);
 assert.throws(()=>new EvidenceRequestVerifier(secret,()=>now).verify(Buffer.from(JSON.stringify({...c,expectedVersion:2})),at,n,signed.signature),/DENIED/);
 assert.equal(validEvidenceClaims({...c,purpose:'APPROVE'}),false);
 assert.equal(validEvidenceClaims({...c,path:'/etc/passwd'}),false);
});
test('document protocol: expiry, future timestamp, malformed/oversized claims, replay and saturation fail closed',()=>{
 const now=Date.now(),v=new EvidenceRequestVerifier(secret,()=>now),at=String(now),n=nonce(),signed=signEvidenceRequest(secret,claims(),at,n);
 v.verify(signed.body,at,n,signed.signature);assert.throws(()=>v.verify(signed.body,at,n,signed.signature),/DENIED/);
 for(const delta of [-30001,30001])assert.throws(()=>new EvidenceRequestVerifier(secret,()=>now+delta).verify(signed.body,at,n,signed.signature),/DENIED/);
 assert.throws(()=>v.verify(Buffer.alloc(2049),at,nonce(),signed.signature),/DENIED/);
 assert.throws(()=>v.verify(Buffer.from('{'),at,nonce(),signed.signature),/DENIED/);
 const full=new EvidenceRequestVerifier(secret,()=>now);
 for(let i=0;i<4096;i++){const n=nonce(),s=signEvidenceRequest(secret,claims(),at,n);full.verify(s.body,at,n,s.signature);}
 const next=nonce(),s=signEvidenceRequest(secret,claims(),at,next);assert.throws(()=>full.verify(s.body,at,next,s.signature),/DENIED/);
});
test('document protocol: response signature rejects content, status and nonce substitution',()=>{
 const n=nonce(),body=Buffer.from('synthetic evidence'),mac=evidenceResponseMac(secret,n,200,body);
 assert.equal(verifyEvidenceResponse(secret,n,200,body,mac),true);
 assert.equal(verifyEvidenceResponse(secret,nonce(),200,body,mac),false);
 assert.equal(verifyEvidenceResponse(secret,n,503,body,mac),false);
 assert.equal(verifyEvidenceResponse(secret,n,200,Buffer.from('modified'),mac),false);
});

test('savings review signature binds declaration and request versions without institutional impersonation',()=>{
 const original=claims();const {linkId:_link,...common}=original;
 const c:EvidenceClaims={...common,purpose:'SAVINGS_REVIEW',declarationId:randomUUID(),requestId:randomUUID(),requestVersion:2};
 const now=Date.now(),at=String(now),n=nonce(),signed=signEvidenceRequest(secret,c,at,n);
 assert.equal(validEvidenceClaims(c),true);
 assert.deepEqual(new EvidenceRequestVerifier(secret,()=>now).verify(signed.body,at,n,signed.signature),c);
 for(const changed of [{...c,declarationId:randomUUID()},{...c,requestId:randomUUID()},{...c,requestVersion:3},{...c,expectedVersion:2}]){
  assert.throws(()=>new EvidenceRequestVerifier(secret,()=>now).verify(Buffer.from(JSON.stringify(changed)),at,n,signed.signature),/DENIED/);
 }
 for(const invalid of [{...c,linkId:randomUUID()},{...c,path:'/private/file'},{...c,requestVersion:0},{...c,requestVersion:1.5},{...c,declarationId:undefined}])assert.equal(validEvidenceClaims(invalid),false);
});
