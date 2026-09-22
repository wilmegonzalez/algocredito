import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { DEV_MODULE_MATRIX, devFeatureAllowed, devSimulation } from '../src/modules/subscriptions/dev-subscription.service.js';
import { OPTIONAL_MODULE_KEYS } from '../src/modules/subscriptions/plan-limits.service.js';
import { getBilling, postAlgoBackPaymentSession } from '../src/modules/subscriptions/billing.controller.js';
import type { Request, Response, NextFunction } from 'express';

test('cada feature tiene decisión explícita en cuatro planes; desconocidas DENY', () => {
  const expected = {
    ESSENTIAL: [],
    PROFESSIONAL: ['collections','portfolio','cash'],
    ADVANCED: [...OPTIONAL_MODULE_KEYS],
    ENTERPRISE: [...OPTIONAL_MODULE_KEYS]
  } as const;
  for (const plan of ['ESSENTIAL','PROFESSIONAL','ADVANCED','ENTERPRISE'] as const) {
    assert.deepEqual(Object.keys(DEV_MODULE_MATRIX[plan]!).sort(), [...OPTIONAL_MODULE_KEYS].sort());
    for (const key of OPTIONAL_MODULE_KEYS) assert.equal(
      devFeatureAllowed(plan,key),expected[plan].includes(key as never)
    );
    assert.equal(devFeatureAllowed(plan, 'future-module'), false);
    assert.equal(devFeatureAllowed(plan, 'toString'), false);
  }
  assert.equal(devFeatureAllowed('UNKNOWN', 'cash'), false);
});
test('sin flag no hay entitlement simulado', () => assert.equal(devSimulation('tenant'), null));
test('LOCAL devuelve estado neutral y rechaza payment-session antes del transporte', async () => {
  const req = { auth: { tenantId: 'local-tenant' } } as unknown as Request;
  let body: any;
  let failure: any;
  const res = { json: (value: unknown) => { body = value; } } as Response;
  const next: NextFunction = error => { failure = error; };
  await getBilling(req,res,next);
  assert.equal(failure, undefined);
  assert.equal(body.state, 'LOCAL_DISABLED');
  assert.equal(body.authority, 'LOCAL');
  await postAlgoBackPaymentSession(req,res,next);
  assert.equal(failure.code, 'WEB_BILLING_DISABLED');
});
test('producción rechaza fixtures aunque authority sea LOCAL', () => {
  const result = spawnSync(process.execPath, ['--import','tsx','--input-type=module','-e',
    "await import('./src/core/config/environment.ts')"], { encoding: 'utf8', env: {
      ...process.env, NODE_ENV:'production', DEV_SUBSCRIPTION_SIMULATOR:'true',
      SUBSCRIPTION_BILLING_AUTHORITY:'LOCAL', BILLING_PROVIDER:'NONE'
    } });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /DEV_SUBSCRIPTION_SIMULATOR/);
});
test('simulador sin HTTP, tarjetas ni escrituras financieras', () => {
  const source = readFileSync('src/modules/subscriptions/dev-subscription.service.ts','utf8');
  assert.doesNotMatch(source, /fetch\(|\/api\/w\/|payment-session|INSERT INTO|UPDATE subscriptions|cardNumber|cvc/i);
  assert.match(readFileSync('src/modules/subscriptions/dev-subscription.repository.ts','utf8'), /FOR UPDATE/);
  const routes = readFileSync('src/modules/subscriptions/subscriptions.routes.ts','utf8');
  assert.match(routes, /dev-simulation', allowPermission\('subscription.manage'\)/);
});
