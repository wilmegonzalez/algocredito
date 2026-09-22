import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

test('store purchase routes require backend subscription permissions', () => {
  const routes = read('src/modules/subscriptions/subscriptions.routes.ts');
  assert.match(routes, /store-products[\s\S]*subscription\.view/);
  assert.match(routes, /purchase-intents[\s\S]*subscription\.manage/);
  assert.match(routes, /store-purchases\/verify[\s\S]*subscription\.manage/);
});

test('Apple JWS and Google purchase tokens are verified server-side', () => {
  const verifier = read(
    'src/modules/subscriptions/subscription-store-verifier.ts'
  );
  assert.match(verifier, /SignedDataVerifier/);
  assert.match(verifier, /verifyAndDecodeTransaction/);
  assert.match(verifier, /purchases\/subscriptionsv2\/tokens/);
  assert.match(verifier, /ACKNOWLEDGEMENT_STATE_PENDING/);
  assert.match(verifier, /:acknowledge/);
  assert.doesNotMatch(verifier, /console\.(?:log|debug).*purchase/i);
});

test('migration stores only proof hashes and enforces tenant RLS/idempotency', () => {
  const migration = read(
    '../algocredito-database/algocredito_upgrade_085_mobile_saas_subscriptions.sql'
  );
  assert.match(migration, /verification_hash char\(64\)/);
  assert.doesNotMatch(migration, /purchase_token\s+(?:text|varchar)/i);
  assert.doesNotMatch(migration, /signed_payload\s+(?:text|varchar)/i);
  assert.match(migration, /subscription_event_external_tx_085/);
  assert.match(migration, /ALTER TABLE %I FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /request_fingerprint char\(64\)/);
  assert.match(migration, /subscription_webhook_routes/);
  assert.doesNotMatch(migration, /SECURITY DEFINER/);
});

test('webhooks authenticate providers and never accept tenant from payload', () => {
  const service = read(
    'src/modules/subscriptions/subscription-webhooks.service.ts'
  );
  assert.match(service, /decodeAppleNotification/);
  assert.match(service, /verifyGooglePubSubIdentity/);
  assert.match(service, /subscription_webhook_routes/);
  assert.match(service, /verificationHash\(identifier\)/);
  assert.doesNotMatch(service, /req\.body\.tenantId/);
});

test('Apple/Google permanecen independientes del motor web retirado', () => {
  const service = read('src/modules/subscriptions/subscriptions.service.ts');
  assert.doesNotMatch(service, /billing\.service|billing\.repository|payment-provider/);
  assert.doesNotMatch(service, /ALGOBACK_BILLING_API|\/api\/w\//);
  const apply = service.indexOf('async function applyVerifiedPurchase');
  assert.ok(apply >= 0);
  const update = service.slice(service.indexOf('`UPDATE subscriptions', apply));
  assert.doesNotMatch(update, /\bs\.(?:auto_renew|cancel_at_period_end)\b/);
  assert.match(update, /subscriptions\.auto_renew/);
});
