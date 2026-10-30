import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(root, 'src');
const subscriptions = path.join(source, 'modules/subscriptions');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

test('no existe motor, tokenización ni callback de billing web directo', () => {
  for (const file of [
    'azul-provider.adapter.ts','billing-token.crypto.ts','billing-worker.service.ts',
    'billing.repository.ts','billing.service.ts','payment-provider.port.ts',
    'payment-provider.bootstrap.ts'
  ]) assert.equal(existsSync(path.join(subscriptions, file)), false, file);

  const routes = read('src/modules/subscriptions/subscriptions.routes.ts');
  const webhooks = read('src/modules/subscriptions/subscription-webhooks.routes.ts');
  for (const route of [
    'billing/payment-methods','billing/card-registrations','billing/auto-renew',
    'billing/invoices','card-return'
  ]) assert.doesNotMatch(routes + webhooks, new RegExp(route), route);

  const server = read('src/server.ts');
  assert.doesNotMatch(server, /BillingSweep|billingWorker|paymentProvider/i);
});

test('ningún módulo fuera del bridge AlgoBack llama directamente /api/w', () => {
  const visit = (directory: string): string[] => readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => entry.isDirectory()
      ? visit(path.join(directory, entry.name))
      : entry.name.endsWith('.ts') ? [path.join(directory, entry.name)] : []);
  for (const file of visit(source)) {
    if (file.includes('/subscriptions/algoback/')) continue;
    assert.doesNotMatch(readFileSync(file, 'utf8'), /['"`]\/api\/w\//, file);
  }
});

test('los comandos monetarios AlgoBack no tienen ruta, job ni consumidor productivo', () => {
  const visit = (directory: string): string[] => readdirSync(directory, { withFileTypes: true })
    .flatMap(entry => entry.isDirectory()
      ? visit(path.join(directory, entry.name))
      : entry.name.endsWith('.ts') ? [path.join(directory, entry.name)] : []);
  for (const file of visit(source)) {
    if (file.includes('/subscriptions/algoback/')) continue;
    assert.doesNotMatch(
      readFileSync(file, 'utf8'),
      /CHARGE_SUBSCRIPTION|VOID_MANUAL_PAYMENT|MARK_PAID|CARD_REFUND/,
      file
    );
  }

  const routes = read('src/modules/subscriptions/subscriptions.routes.ts');
  // Única excepción contractual (D-015): el propietario pide a AlgoBack el
  // primer cobro de su suscripción. Cualquier otra ruta de cobro, pago manual,
  // anulación o reembolso sigue prohibida.
  assert.doesNotMatch(routes.replaceAll('/subscription/billing/charge-first', ''),
    /billing\/(?:charge|mark-paid|void|refund)/);
});

test('el primer cobro web es un comando S2S a AlgoBack, sin importe ni tarjeta', () => {
  const routes = read('src/modules/subscriptions/subscriptions.routes.ts');
  assert.match(routes,
    /'\/subscription\/billing\/charge-first',\s*allowPermission\('subscription\.manage'\),\s*billing\.postFirstAlgoBackCharge/);

  // El controlador solo recibe la clave idempotente y delega en el bridge.
  const controller = read('src/modules/subscriptions/billing.controller.ts');
  const handler = controller.slice(controller.indexOf('export const postFirstAlgoBackCharge'),
    controller.indexOf('export const postPlanCancellation'));
  assert.match(handler, /z\.object\(\{operationId:z\.string\(\)\.guid\('Invalid uuid'\)\}\)\.strict\(\)/);
  assert.match(handler, /new AlgoBackProvisioningService\(\)\.chargeFirstSubscription/);
  assert.doesNotMatch(handler, /amount|monto|price|precio|pan|cvc|card/i);

  // AlgoBack decide el precio: el comando viaja sin cuerpo y solo por el
  // cliente del bridge, con idempotencia y operación durable obligatorias.
  const client = read('src/modules/subscriptions/algoback/algoback.client.ts');
  assert.match(client, /CHARGE_SUBSCRIPTION: `\/api\/w\/suscripciones\/\$\{input\.externalId\}\/cobrar`/);
  assert.match(client, /: emptyBodySchema;/);
  assert.match(client, /ALGOBACK_IDEMPOTENCY_REQUIRED/);
  assert.match(client, /ALGOBACK_DURABLE_OPERATION_REQUIRED/);
  const service = read('src/modules/subscriptions/algoback/algoback-provisioning.service.ts');
  const charge = service.slice(service.indexOf('async chargeFirstSubscription'));
  assert.match(charge, /withOperationLock\(input\.tenantId,'first-subscription-charge'/);
  assert.match(charge, /ALGOBACK_FIRST_CHARGE_ALREADY_REQUESTED/);
  assert.match(charge, /ALGOBACK_AUTOMATIC_CHARGE_DUE/);
});

test('configuración local directa desapareció y Apple/Google permanecen', () => {
  const environment = read('src/core/config/environment.ts');
  assert.doesNotMatch(environment, /AZUL_|BILLING_TOKEN_ENCRYPTION_KEY|BILLING_PROVIDER_SECRET_KEY/);
  assert.match(environment, /BILLING_PROVIDER !== 'NONE'/);
  assert.match(environment, /CLOUD[\s\S]*SUBSCRIPTION_BILLING_AUTHORITY !== 'ALGOBACK'/);

  const routes = read('src/modules/subscriptions/subscriptions.routes.ts');
  const webhooks = read('src/modules/subscriptions/subscription-webhooks.routes.ts');
  assert.match(routes, /subscription\/purchase-intents/);
  assert.match(routes, /subscription\/store-purchases\/verify/);
  assert.match(webhooks, /\/apple/);
  assert.match(webhooks, /\/google/);
});
