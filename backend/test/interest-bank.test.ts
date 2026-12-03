import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { simulatedBankAdapter } from '../src/modules/accounts/interest-bank-provider.js';
import { bankInterest } from '../src/modules/accounts/interest-bank.service.js';
import { repository } from '../src/core/database/repository.js';

const tenantId=randomUUID(), accountId=randomUUID(), orderId=randomUUID(), eventId=randomUUID(), actorId=randomUUID();
function call(action:Parameters<typeof bankInterest>[0], body:unknown={}) {
  const req={auth:{tenantId,userId:actorId},params:{accountId,operationId:orderId},body};
  return new Promise((resolve,reject) => {
    const res={json:resolve,setHeader(){}};
    void bankInterest(action)(req as unknown as Request,res as unknown as Response,reject);
  });
}

test('el adaptador simulado conserva el identificador de evidencia y usa solo PostgreSQL', async t => {
  const query=t.mock.fn(async () => ({rows:[{id:eventId}]}));
  const adapter=simulatedBankAdapter({query} as unknown as PoolClient);
  const input={tenantId,orderId,eventId,actorId,result:'UNCERTAIN' as const};
  assert.equal(adapter.channel,'SIMULATED');
  assert.equal(await adapter.observe(input),eventId);
  assert.equal(await adapter.observe(input),eventId);
  for (const invocation of query.mock.calls) {
    assert.deepEqual(invocation.arguments as unknown,[
      'SELECT public.interest_bank_simulate_227($1,$2,$3,$4,$5) AS id',
      [tenantId,orderId,eventId,actorId,'UNCERTAIN']
    ]);
  }
});

test('las operaciones bancarias permanecen cerradas antes de aplicar 227', async t => {
  const query=t.mock.fn(async()=>({rows:[{ready:false}]}));
  t.mock.method(repository,'withTenant',async (_tenant:string,work:(db:PoolClient)=>Promise<unknown>) =>
    work({query} as unknown as PoolClient));
  assert.deepEqual(await call('list'),{ready:false,rows:[],beneficiaries:[],requests:[]});
  await assert.rejects(call('observe',{eventId,result:'CONFIRMED'}),{status:409});
  await assert.rejects(call('apply',{eventId}),{status:409});
  assert.equal(query.mock.callCount(),3);
});

test('una aplicación repetida de la misma evidencia no vuelve a contabilizar',async t=>{
  const query=t.mock.fn(async (sql:string)=>{
    if(sql.includes('to_regclass')) return {rows:[{ready:true}]};
    if(sql.includes('FOR UPDATE')) return {rows:[{id:orderId,provider:'SIMULATED',dispatch_by:actorId,state:'CONFIRMED',observation_id:eventId}]};
    return {rows:[]};
  });
  t.mock.method(repository,'withTenant',async (_tenant:string,work:(db:PoolClient)=>Promise<unknown>) =>
    work({query} as unknown as PoolClient));
  assert.deepEqual(await call('apply',{eventId}),{id:orderId,state:'CONFIRMED'});
  assert.equal(query.mock.callCount(),3);
});

test('el contrato de 227 restringe el proveedor, bloquea el reenvío tras incertidumbre y verifica el mayor al confirmar',()=>{
  const sql=readFileSync(new URL('../../database/algocredito_upgrade_227_external_bank_interest.sql',import.meta.url),'utf8');
  assert.match(sql,/CHECK \(provider='SIMULATED'\)/);
  assert.match(sql,/ELSIF OLD\.state='APPROVED' AND NEW\.state='SENT'/);
  assert.match(sql,/interest_bank_sandbox_227 sb/);
  assert.match(sql,/i\.signature IS DISTINCT FROM encode\(public\.hmac/);
  assert.match(sql,/WHERE result IN \('CONFIRMED','REJECTED'\)/);
  assert.match(sql,/DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN \(NEW\.state IN \('CONFIRMED','REVERSED'\)/);
});
