import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { runRecoveryCli } from '../src/operations/billing-cancellation-recovery.cli.js';
import { hashInternalBody, verifyInternalSignature } from '../src/modules/internal-platform/internal-platform.signature.js';

test('operational recovery client: explicit stages, durable intent and safe signing', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'recovery-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tenantId = randomUUID(), operationId = randomUUID(), actorId = randomUUID();
  const secret = Buffer.alloc(32, 9).toString('base64url');
  const profile = join(dir, 'profile.json'), other = join(dir, 'reviewer.json');
  const evidence = join(dir, 'evidence.txt');
  writeFileSync(profile, JSON.stringify({ origin: 'http://127.0.0.1:3000', clientId: 'trusted-test', keyId: 'test-key', secret, actorId }), { mode: 0o600 });
  writeFileSync(other, JSON.stringify({ ...JSON.parse(readFileSync(profile, 'utf8')), actorId: randomUUID() }), { mode: 0o600 });
  writeFileSync(evidence, 'Synthetic official evidence; never a real cancellation.');
  const messages: string[] = [], calls: {method:string;body:string;key:string;nonce:string}[] = [];
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), headers = new Headers(init?.headers), body = String(init?.body ?? '');
    const method = init?.method ?? 'GET';
    assert.equal(url.pathname, `/internal/platform/tenants/${tenantId}/subscription/cancellation-recovery`);
    assert.equal(init?.redirect, 'error');
    assert.equal(headers.get('Authorization'), null);
    assert.ok(verifyInternalSignature(secret, {method,path:url.pathname,clientId:headers.get('X-Internal-Client-Id')!,keyId:headers.get('X-Internal-Key-Id')!,
      timestamp:headers.get('X-Internal-Timestamp')!,nonce:headers.get('X-Internal-Nonce')!,correlationId:headers.get('X-Correlation-Id')!,
      actorId:headers.get('X-Platform-Actor-Id')!,idempotencyKey:headers.get('Idempotency-Key')??'',bodyHash:hashInternalBody(body)}, headers.get('X-Internal-Signature')!));
    calls.push({method,body,key:headers.get('Idempotency-Key')??'',nonce:headers.get('X-Internal-Nonce')!});
    if (method === 'GET') return Response.json({externalSubscriptionId:99001,currentState:'expirada',operation:{id:operationId,status:'RECONCILIATION_REQUIRED',requestedAt:'2026-01-01T00:00:00.000001Z',cancellationIntentConfirmed:true},proposals:[]});
    const parsed = JSON.parse(body);
    return Response.json({ status:parsed.stage==='PROPOSE'?'REVIEW_REQUIRED':'RESOLVED',proposalId:parsed.stage==='APPROVE'?parsed.proposalId:randomUUID(),operationId,externalSubscriptionId:99001 });
  };
  const run = (args: string[], fetchImpl = transport) => runRecoveryCli(args, { fetch:fetchImpl, print:message=>messages.push(message) });
  const inspection = join(dir,'inspection.json'), request = join(dir,'request.json'), receipt = join(dir,'receipt.json');
  await t.test('inspection is a signed GET and preparation performs no HTTP or database access', async () => {
    await run(['inspect','--profile',profile,'--tenant',tenantId,'--output',inspection]);
    await run(['prepare-proposal','--profile',profile,'--inspection',inspection,'--evidence',evidence,'--reference','synthetic-official-record',
      '--confirmed-at','2026-01-02T00:00:00Z','--reason','Confirmación externa revisada','--output',request]);
    assert.equal(calls.length,1);
    const intent=JSON.parse(readFileSync(request,'utf8'));
    assert.equal(intent.body.operationId,operationId);
    assert.equal(intent.body.evidence.sha256,hashInternalBody(readFileSync(evidence)));
    assert.equal(intent.body.evidence.confirmedAt,'2026-01-02T00:00:00Z');
    assert.equal(intent.actorId,actorId);
    assert.ok(!readFileSync(request,'utf8').includes(secret));
  });
  await t.test('a mutation without --execute or with changed evidence never leaves the machine', async () => {
    await assert.rejects(run(['submit','--profile',profile,'--request',request,'--evidence',evidence,'--output',receipt]),/EXECUTE_REQUIRED/);
    writeFileSync(evidence,'changed');
    await assert.rejects(run(['submit','--profile',profile,'--request',request,'--evidence',evidence,'--output',receipt,'--execute']),/EVIDENCE_HASH_MISMATCH/);
    writeFileSync(evidence,'Synthetic official evidence; never a real cancellation.');
    assert.equal(calls.length,1);
  });
  await t.test('a lost response preserves the same key and body; only the nonce changes on explicit replay', async () => {
    const lost=join(dir,'lost.json');
    const failing:typeof fetch=async(input,init)=>{await transport(input,init);throw new Error(`network ${secret}`);};
    await assert.rejects(run(['submit','--profile',profile,'--request',request,'--evidence',evidence,'--output',lost,'--execute'],failing),/RESULT_UNKNOWN/);
    const record=readFileSync(lost,'utf8');assert.ok(!record.includes(secret));assert.equal(JSON.parse(record).status,'UNKNOWN');
    await run(['submit','--profile',profile,'--request',request,'--evidence',evidence,'--output',receipt,'--execute']);
    assert.equal(calls[1]!.key,calls[2]!.key);assert.equal(calls[1]!.body,calls[2]!.body);assert.notEqual(calls[1]!.nonce,calls[2]!.nonce);
    assert.equal(JSON.parse(readFileSync(receipt,'utf8')).result.status,'REVIEW_REQUIRED');
    assert.ok(messages.every(message=>!message.includes(secret)));
  });
  await t.test('approval preparation requires another delegated actor and the same evidence', async () => {
    const approval=join(dir,'approval.json');
    await assert.rejects(run(['prepare-approval','--profile',profile,'--receipt',receipt,'--evidence',evidence,'--reason','Revisión independiente realizada','--output',approval]),/INDEPENDENT_REVIEW_REQUIRED/);
    await run(['prepare-approval','--profile',other,'--receipt',receipt,'--evidence',evidence,'--reason','Revisión independiente realizada','--output',approval]);
    await run(['submit','--profile',other,'--request',approval,'--evidence',evidence,'--output',join(dir,'resolved.json'),'--execute']);
    assert.equal(JSON.parse(readFileSync(join(dir,'resolved.json'),'utf8')).result.status,'RESOLVED');
    assert.equal(JSON.parse(calls.at(-1)!.body).stage,'APPROVE');
  });
  await t.test('credential permissions, unknown options and unsafe origins fail before HTTP', async () => {
    chmodSync(profile,0o644);
    await assert.rejects(run(['inspect','--profile',profile,'--tenant',tenantId,'--output',join(dir,'unsafe.json')]),/PRIVATE_PROFILE_REQUIRED/);
    chmodSync(profile,0o600);
    await assert.rejects(run(['inspect','--profile',profile,'--tenant',tenantId,'--output',join(dir,'unsafe.json'),'--actor',randomUUID()]),/INVALID_ARGUMENTS/);
    const unsafe=join(dir,'unsafe-profile.json');writeFileSync(unsafe,JSON.stringify({...JSON.parse(readFileSync(profile,'utf8')),origin:'http://example.test'}),{mode:0o600});
    await assert.rejects(run(['inspect','--profile',unsafe,'--tenant',tenantId,'--output',join(dir,'unsafe.json')]),/INVALID_ORIGIN/);
  });
  await t.test('existing intent is never overwritten and evidence dates are not fabricated', async () => {
    await assert.rejects(run(['prepare-proposal','--profile',profile,'--inspection',inspection,'--evidence',evidence,'--reference','synthetic-record',
      '--confirmed-at','2026-01-02T00:00:00Z','--reason','Revisión de evidencia externa','--output',request]),/EEXIST/);
    for(const confirmed of ['2000-01-01T00:00:00Z','2999-01-01T00:00:00Z'])
      await assert.rejects(run(['prepare-proposal','--profile',profile,'--inspection',inspection,'--evidence',evidence,'--reference','synthetic-record',
        '--confirmed-at',confirmed,'--reason','Revisión de evidencia externa','--output',join(dir,'invalid-time.json')]),/INVALID_EVIDENCE_TIME/);
    await assert.rejects(run(['submit','--profile',other,'--request',request,'--evidence',evidence,'--output',join(dir,'wrong-actor.json'),'--execute']),/REQUEST_IDENTITY_MISMATCH/);
  });
  await t.test('a server denial is actionable without printing raw bodies or credentials', async () => {
    const output=join(dir,'rejected.json');
    await assert.rejects(run(['submit','--profile',profile,'--request',request,'--evidence',evidence,'--output',output,'--execute'],
      async()=>Response.json({code:'RECOVERY_EVIDENCE_TIME_INVALID',message:secret},{status:409})),/RECOVERY_EVIDENCE_TIME_INVALID/);
    const saved=readFileSync(output,'utf8');assert.equal(JSON.parse(saved).status,'REJECTED');assert.ok(!saved.includes(secret));
    assert.ok(messages.every(message=>!message.includes(secret)));
  });
});
