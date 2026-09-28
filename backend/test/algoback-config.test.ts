import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const fakeKey = 'test_algoback_key_never_real';
const fakeSecret = 'test_algoback_hmac_secret_never_real_106';
const base = {
  PATH: process.env.PATH, NODE_ENV: 'test', DOTENV_CONFIG_PATH: '/dev/null',
  DATABASE_URL: 'postgresql://test@127.0.0.1/test', JWT_SECRET: 'test-jwt-secret-never-use-in-production',
  BILLING_PROVIDER: 'NONE'
};
function load(extra: Record<string, string>) {
  return spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e',
    `import { config } from './src/core/config/environment.ts';
     console.log(JSON.stringify({authority: config.SUBSCRIPTION_BILLING_AUTHORITY,
       schema: config.EXPECTED_SCHEMA_VERSION, provider: config.BILLING_PROVIDER}));`],
  { cwd: root, env: { ...base, ...extra }, encoding: 'utf8', timeout: 15000 });
}
const algo = { SUBSCRIPTION_BILLING_AUTHORITY: 'ALGOBACK',
  ALGOBACK_BILLING_API_BASE_URL: 'https://billing.example.invalid',
  ALGOBACK_BILLING_MODAL_BASE_URL: 'https://billing.example.invalid',
  ALGOBACK_BILLING_API_KEY: fakeKey, ALGOBACK_BILLING_HMAC_SECRET: fakeSecret };

/*
 * El número exacto del esquema no es lo que prueba este archivo.
 *
 * Fijarlo en 112 convertía cualquier migración posterior —de caja, de
 * préstamos, de lo que fuera— en un fallo de la configuración de facturación,
 * que no tiene nada que ver. Lo que sí importa aquí es que el esperado no
 * retroceda por debajo del que exige AlgoBack.
 */
const SCHEMA_MINIMO_ALGOBACK = 112;

function assertEsquemaVigente(schema: unknown) {
  assert.equal(typeof schema, 'number');
  assert.ok(
    (schema as number) >= SCHEMA_MINIMO_ALGOBACK,
    `El esquema esperado retrocedió a ${schema}.`
  );
}

test('LOCAL queda disponible en test y el proveedor siempre es NONE', () => {
  const result = load({}); assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.authority, 'LOCAL');
  assert.equal(parsed.provider, 'NONE');
  assertEsquemaVigente(parsed.schema);
});
test('authority ALGOBACK: proveedor directo deshabilitado', () => {
  const result = load(algo); assert.equal(result.status, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.authority, 'ALGOBACK');
  assert.equal(parsed.provider, 'NONE');
  assertEsquemaVigente(parsed.schema);
});
for (const provider of ['AZUL', 'STRIPE']) {
  test(`ALGOBACK + ${provider}: falla al iniciar sin revelar credenciales`, () => {
    const result = load({ ...algo, BILLING_PROVIDER: provider });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /BILLING_PROVIDER debe ser NONE/);
    assert.ok(!(result.stdout + result.stderr).includes(fakeKey));
    assert.ok(!(result.stdout + result.stderr).includes(fakeSecret));
  });
}
test('configuración incompleta, origen HTTP externo y URL con secretos rechazados', () => {
  for (const extra of [
    { SUBSCRIPTION_BILLING_AUTHORITY: 'ALGOBACK' },
    { ...algo, ALGOBACK_BILLING_API_BASE_URL: 'http://billing.example.invalid' },
    { ...algo, ALGOBACK_BILLING_API_BASE_URL: `https://user:${fakeSecret}@billing.example.invalid` },
    { ...algo, ALGOBACK_BILLING_API_BASE_URL: `https://billing.example.invalid/?key=${fakeKey}` }
  ]) {
    const result = load(extra); assert.notEqual(result.status, 0);
    assert.ok(!(result.stdout + result.stderr).includes(fakeKey));
    assert.ok(!(result.stdout + result.stderr).includes(fakeSecret));
  }
});
function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? files(file) : file.endsWith('.ts') ? [file] : [];
  });
}
test('frontera única S2S; secretos no publicados en frontend/runtime; sin worker especulativo', () => {
  for (const file of files(path.join(root, 'src'))) {
    if (file.includes('/subscriptions/algoback/')) continue;
    assert.doesNotMatch(readFileSync(file, 'utf8'), /['"`]\/api\/w\//, file);
  }
  for (const file of files(path.join(root, '../frontend/src'))) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /ALGOBACK_BILLING_(?:API_KEY|HMAC_SECRET)/, file);
  }
  assert.ok(!readdirSync(path.join(root, 'src/modules/subscriptions/algoback')).includes('algoback.worker.ts'));
});

test('P3 expone payment-session y reconciliación solo con subscription.manage',()=>{
  const routes=readFileSync(path.join(root,'src/modules/subscriptions/subscriptions.routes.ts'),'utf8');
  for (const route of [
    '/subscription/billing','/subscription/billing/payments',
    '/subscription/integration-status','/subscription/billing/plan',
    '/subscription/billing/plan/cancel','/subscription/billing/plan/resume'
  ]) assert.ok(routes.includes(`'${route}'`),route);
  for (const route of ['/subscription/billing/payment-session',
    '/subscription/billing/reconcile','/subscription/billing/charge-first']) {
    const offset=routes.indexOf(`'${route}'`);
    assert.ok(offset>=0,route);
    assert.match(routes.slice(offset,offset+180),/allowPermission\('subscription\.manage'\)/);
  }
  assert.doesNotMatch(routes,/\/api\/w\/suscripciones/);
});

test('P3 mantiene token efímero fuera de DB, logs y respuesta ampliada',()=>{
  const file=readFileSync(path.join(root,
    'src/modules/subscriptions/algoback/algoback-provisioning.service.ts'),'utf8');
  const start=file.indexOf('async createPaymentSession');
  const end=file.indexOf('private async saveEntitlement',start);
  assert.ok(start>=0&&end>start);
  const block=file.slice(start,end);
  assert.match(block,/withTenant\(input\.tenantId/);
  assert.match(block,/readSubscriptionLink\(sql,input\.tenantId\)/);
  assert.doesNotMatch(block,/insert|update|save[A-Z]|finishOperation|log\(/i);
  assert.match(block,/return \{token:response\.data\.token,expiresAt:response\.data\.expira_en,/);
  assert.doesNotMatch(block,/purpose:input\.purpose/);

  const browser=readFileSync(path.join(root,
    '../frontend/src/app/features/subscription/data-access/algoback-payment-api.service.ts'),'utf8');
  assert.match(browser,/credentials: 'omit'/);
  assert.doesNotMatch(browser,/localStorage|sessionStorage|indexedDB|console\.|telemetry/i);
});

test('las rutas de recuperación conservan RBAC pero no quedan detrás del modo solo lectura',()=>{
  const middleware=readFileSync(path.join(root,
    'src/modules/subscriptions/subscription.middleware.ts'),'utf8');
  for (const route of ['/subscription/billing/payment-session',
    '/subscription/billing/reconcile','/subscription/billing/plan',
    '/subscription/billing/plan/resume','/subscription/billing/charge-first']) {
    assert.match(middleware,new RegExp(route.replaceAll('/','\\/')));
  }
  const routes=readFileSync(path.join(root,'src/modules/subscriptions/subscriptions.routes.ts'),'utf8');
  assert.match(routes,/subscription\/billing\/plan\/resume[\s\S]*subscription\.manage/);
  assert.match(routes,/subscription\/billing\/reconcile[\s\S]*subscription\.manage/);
});
