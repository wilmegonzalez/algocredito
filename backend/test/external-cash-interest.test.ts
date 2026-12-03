import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { repository } from '../src/core/database/repository.js';
import { externalCashInterest, externalCashQueue } from '../src/modules/accounts/external-cash-interest.service.js';

const tenantId = randomUUID();
const userId = randomUUID();
const params = { productId: randomUUID(), accountId: randomUUID(), operationId: randomUUID() };

function invoke(handler: ReturnType<typeof externalCashInterest>, body: unknown = {}, mode: 'ALL' | 'BRANCH' = 'ALL') {
  const request = {
    auth: { tenantId, userId, permissions: ['*'], role: 'OWNER' },
    branchContext: { mode, canViewAll: mode === 'ALL' },
    params, body
  } as unknown as Request;
  return new Promise((resolve,reject) => {
    const response = { setHeader() {}, json: resolve } as unknown as Response;
    void handler(request,response,reject);
  });
}

test('226 no ofrece operaciones si la migración candidata no está disponible', async t => {
  const query = t.mock.fn(async () => ({ rows:[{ ready:false }] }));
  t.mock.method(repository,'withTenant',async (_tenant: string, fn: (db: PoolClient) => Promise<unknown>) =>
    fn({query} as unknown as PoolClient));
  assert.deepEqual(await invoke(externalCashQueue),{ available:false,rows:[] });
  assert.deepEqual(await invoke(externalCashInterest('activity')),{ available:false,rows:[] });
  await assert.rejects(invoke(externalCashInterest('pay')),{status:409,code:'EXTERNAL_INTEREST_SCHEMA_REQUIRED'});
  await assert.rejects(invoke(externalCashInterest('rules'),{},'BRANCH'),{status:403,code:'EXTERNAL_INTEREST_FORBIDDEN_226'});
  assert.equal(query.mock.callCount(),3);
});

test('226 rechaza montos enviados por el cliente, tasas inválidas y reversos sin confirmación de retención', async t => {
  const query = t.mock.fn(async () => ({ rows:[{ ready:true }] }));
  t.mock.method(repository,'withTenant',async (_tenant: string, fn: (db: PoolClient) => Promise<unknown>) =>
    fn({query} as unknown as PoolClient));
  await assert.rejects(invoke(externalCashInterest('propose'),{
    id:randomUUID(), currency:'USD', effectiveFrom:'2026-12-01', effectiveUntil:null, enabled:true,
    payableAccountId:randomUUID(), cashAccountId:randomUUID(), taxAccountId:randomUUID(),
    taxMode:'WITHHOLD', rateBps:10_001, exemptThrough:'0.00', evidence:'Dictamen sintético'
  }),{name:'ZodError'});
  await assert.rejects(invoke(externalCashInterest('pay'),{
    id:randomUUID(),cashSessionId:randomUUID(),ruleId:randomUUID(),evidence:'Evidencia sintética',gross:'999999.00',
    lines:[{denominationId:randomUUID(),quantity:1}]
  }),{name:'ZodError'});
  await assert.rejects(invoke(externalCashInterest('approve-return'),{withholdingUnremitted:false}),{name:'ZodError'});
  assert.equal(query.mock.callCount(),6,'solo se detecta versión e identidad, sin escrituras financieras');
});
