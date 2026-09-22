import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { AlgoBackError } from '../src/modules/subscriptions/algoback/algoback.errors.js';
import { upsertPaymentMirrors } from '../src/modules/subscriptions/algoback/algoback-provisioning.repository.js';

test('una colisión externa entre tenants exige reconciliación y no confirma el sync', async () => {
  let queries=0;
  const client={
    query:async()=>{
      queries+=1;
      return {rowCount:0,rows:[]};
    }
  } as unknown as PoolClient;

  await assert.rejects(upsertPaymentMirrors(client,{
    tenantId:'10800000-0000-4000-8000-000000000001',
    subscriptionLinkId:'10800000-0000-4000-8000-000000000002',
    payments:[{
      pago_id:73001,fecha:'2026-09-08T12:00:00Z',monto:720,moneda:'DOP',
      monto_origen:12,moneda_origen:'USD',tasa:60,metodo:'tarjeta',
      estado:'completado',encf:'E310000000001'
    }]
  }),error=>error instanceof AlgoBackError
    && error.code==='ALGOBACK_PAYMENT_IDENTITY_COLLISION');
  assert.equal(queries,1,'no debe marcar payments_last_synced_at tras la colisión');
});

test('el servicio eleva una colisión del mirror a reconciliación requerida',()=>{
  const source=readFileSync(new URL(
    '../src/modules/subscriptions/algoback/algoback-provisioning.service.ts',import.meta.url),'utf8');
  assert.match(source,/safe\.code==='ALGOBACK_PAYMENT_IDENTITY_COLLISION'/);
  assert.match(source,/status:'RECONCILIATION_REQUIRED'/);
  assert.match(source,/stage:'PAYMENT_MIRROR'/);
});

test('el espejo de pagos se alimenta solo de #8 y nunca de payments de préstamos',()=>{
  const repository=readFileSync(new URL(
    '../src/modules/subscriptions/algoback/algoback-provisioning.repository.ts',import.meta.url),'utf8');
  const projection=repository.slice(
    repository.indexOf('export async function saveSubscriptionProjection'),
    repository.indexOf('export async function markPendingCommand')
  );
  const mirrors=repository.slice(
    repository.indexOf('export async function upsertPaymentMirrors'),
    repository.indexOf('export async function auditTransition')
  );
  assert.doesNotMatch(projection,/pagos_recientes|upsertPaymentMirrors/);
  assert.match(mirrors,/saas_billing_payment_mirrors/);
  assert.doesNotMatch(mirrors,/\bFROM\s+payments\b|\bJOIN\s+payments\b/i);
  const service=readFileSync(new URL(
    '../src/modules/subscriptions/algoback/algoback-provisioning.service.ts',import.meta.url),'utf8');
  assert.match(service,/operation:'GET_PAYMENTS'[\s\S]{0,500}upsertPaymentMirrors/);
});
