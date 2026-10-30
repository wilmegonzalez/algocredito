import { randomUUID } from 'node:crypto';
import { devSimulation } from './dev-subscription.service.js';
import type { RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { config } from '../../core/config/environment.js';
import { audit } from '../../shared/utils.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { refreshSubscriptionAccess } from './subscription-policy.service.js';
import { subscriptionsRepository as repository } from './subscriptions.repository.js';
import {
  createPurchaseIntentSchema,
  storePlatformSchema,
  verifyPurchaseSchema
} from './subscription-store.schemas.js';
import {
  verificationHash,
  verifyApplePurchase,
  verifyGooglePurchase
} from './subscription-store-verifier.js';
import type {
  BillingCycle,
  StorePlatform,
  VerifiedStorePurchase
} from './subscription-store.types.js';
import { SubscriptionStoreError } from './subscription-store.types.js';
import { AlgoBackEntitlementService } from './algoback/algoback-catalog.service.js';
import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';

const idempotencyKeySchema = z.string().guid('Invalid uuid');

function requireSaas(): void {
  if (!config.DEPLOYMENT.subscriptionsEnabled) {
    throw new SubscriptionStoreError(
      404, 'SAAS_FEATURE_DISABLED',
      'Las suscripciones SaaS no están disponibles en modo local.'
    );
  }
}

function idempotencyKey(req: Parameters<RequestHandler>[0]): string {
  return idempotencyKeySchema.parse(req.get('idempotency-key'));
}

async function ensureWebhookRoute(
  client: PoolClient,
  provider: 'INTENT' | StorePlatform,
  identifier: string,
  tenantId: string
): Promise<void> {
  const routeHash = verificationHash(identifier);
  await client.query(
    `INSERT INTO subscription_webhook_routes (provider, route_hash, tenant_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (provider, route_hash) DO NOTHING`,
    [provider, routeHash, tenantId]
  );
  const route = await client.query<{ tenantId: string }>(
    `SELECT tenant_id AS "tenantId"
       FROM subscription_webhook_routes
      WHERE provider = $1 AND route_hash = $2`,
    [provider, routeHash]
  );
  if (route.rows[0]?.tenantId !== tenantId) {
    throw new SubscriptionStoreError(
      403, 'STORE_TRANSACTION_TENANT_MISMATCH',
      'La compra ya está vinculada a otra empresa.'
    );
  }
}

function managementUrl(platform: StorePlatform, productId?: string | null): string {
  if (platform === 'APP_STORE') return 'https://apps.apple.com/account/subscriptions';
  const query = new URLSearchParams({
    package: config.GOOGLE_PLAY_PACKAGE_NAME ?? '',
    ...(productId ? { sku: productId } : {})
  });
  return `https://play.google.com/store/account/subscriptions?${query}`;
}

async function subscriptionPayload(client: PoolClient, tenantId: string) {
  const access = await refreshSubscriptionAccess(client, tenantId);
  if (!access) return null;
  const result = await client.query(
    `SELECT p.price_monthly::float AS "priceMonthly",
            p.price_yearly::float AS "priceYearly", p.currency,
            p.max_users AS "maxUsers", p.max_active_loans AS "maxActiveLoans",
            p.max_clients AS "maxClients",
            p.max_branches AS "maxBranches",
            p.max_loan_products AS "maxLoanProducts",
            p.included_modules AS "includedModules", p.features,
            s.billing_cycle AS "billingCycle", s.auto_renew AS "autoRenew",
            s.cancel_at_period_end AS "cancelAtPeriodEnd",
            s.grace_period_ends_at AS "gracePeriodEndsAt",
            s.last_payment_failed_at AS "lastPaymentFailedAt",
            s.suspended_at AS "suspendedAt", s.expired_at AS "expiredAt",
            s.provider, s.provider_product_id AS "providerProductId",
            s.last_verified_at AS "lastVerifiedAt",
            (SELECT COUNT(*)::int FROM memberships
             WHERE tenant_id = $1 AND is_active = true) AS "userCount",
            (SELECT COUNT(*)::int FROM loans
             WHERE tenant_id = $1 AND status IN (${LIVE_LOAN_STATUSES_SQL}))
              AS "activeLoanCount",
            -- Consumo de los otros cupos de la prueba. La pantalla enseñaba
            -- solo préstamos y el resto de límites no se veía en ninguna parte.
            (SELECT COUNT(*)::int FROM clients WHERE tenant_id = $1)
              AS "clientCount",
            (SELECT COUNT(*)::int FROM branches
              WHERE tenant_id = $1 AND archived_at IS NULL) AS "branchCount",
            (SELECT COUNT(*)::int FROM loan_products
              WHERE tenant_id = $1 AND is_active = true) AS "loanProductCount"
       FROM subscriptions s JOIN plans p ON p.id = s.plan_id
      WHERE s.tenant_id = $1`,
    [tenantId]
  );
  const details = result.rows[0] ?? {};
  const simulation = devSimulation(tenantId);
  if (simulation) Object.assign(details, {
    billingCycle: simulation.cycle, includedModules: simulation.modules,
    features: simulation.features,
    maxUsers: simulation.limits.users, maxClients: simulation.limits.clients,
    maxActiveLoans: simulation.limits.loans, maxBranches: simulation.limits.branches,
    maxLoanProducts: simulation.limits.loanProducts,
    userCount: Math.max(details.userCount, simulation.usage.users),
    clientCount: Math.max(details.clientCount, simulation.usage.clients),
    activeLoanCount: Math.max(details.activeLoanCount, simulation.usage.loans),
    branchCount: Math.max(details.branchCount, simulation.usage.branches),
    loanProductCount: Math.max(details.loanProductCount, simulation.usage.loanProducts)
  });
  const provider = details.provider as StorePlatform | null;
  return {
    ...details,
    // En ALGOBACK, el snapshot confirmado prevalece sobre el plan histórico
    // guardado en subscriptions/plans. El detalle local aporta solo consumo.
    ...access,
    managementUrl: provider
      ? managementUrl(provider, details.providerProductId)
      : null
  };
}

export const getSubscription: RequestHandler = async (req, res, next) => {
  try {
    requireSaas();
    const auth = authOf(req);
    if (config.SUBSCRIPTION_BILLING_AUTHORITY === 'ALGOBACK') {
      await new AlgoBackEntitlementService().refreshIfNeeded(
        auth.tenantId,
        String(res.locals.requestId ?? '') || undefined
      );
    }
    const subscription = await repository.withTenant(auth.tenantId, (client) =>
      subscriptionPayload(client, auth.tenantId)
    );
    res.json(subscription);
  } catch (error) {
    next(error);
  }
};

export const getStoreProducts: RequestHandler = async (req, res, next) => {
  try {
    requireSaas();
    const platform = storePlatformSchema.parse(req.query.platform);
    const result = await repository.query(
      `SELECT product.product_id AS "productId", product.platform,
              product.billing_cycle AS "billingCycle",
              plan.code AS "planCode", plan.name AS "planName",
              plan.price_monthly::float AS "referencePriceMonthly",
              plan.max_users AS "maxUsers",
              plan.max_active_loans AS "maxActiveLoans", plan.features
         FROM plan_store_products product
         JOIN plans plan ON plan.id = product.plan_id
        WHERE product.platform = $1 AND product.is_active = true
          AND plan.is_active = true AND plan.price_monthly > 0
        ORDER BY plan.price_monthly, product.billing_cycle`,
      [platform]
    );
    res.json({ platform, configured: result.rows.length > 0, products: result.rows });
  } catch (error) {
    next(error);
  }
};

export const createPurchaseIntent: RequestHandler = async (req, res, next) => {
  try {
    requireSaas();
    const auth = authOf(req);
    const body = createPurchaseIntentSchema.parse(req.body);
    const key = idempotencyKey(req);
    const fingerprint = verificationHash(`${body.platform}\u0000${body.productId}`);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const replay = await client.query(
        `SELECT intent.id, product.product_id AS "productId",
                product.platform, product.billing_cycle AS "billingCycle",
                plan.code AS "planCode", intent.expires_at AS "expiresAt",
                intent.request_fingerprint AS "requestFingerprint"
           FROM subscription_purchase_intents intent
           JOIN plan_store_products product ON product.id = intent.store_product_id
           JOIN plans plan ON plan.id = product.plan_id
          WHERE intent.tenant_id = $1 AND intent.idempotency_key = $2`,
        [auth.tenantId, key]
      );
      if (replay.rows[0]) {
        if (replay.rows[0].requestFingerprint !== fingerprint) {
          throw new SubscriptionStoreError(
            409, 'IDEMPOTENCY_KEY_REUSED',
            'La clave de idempotencia ya fue usada con otra compra.'
          );
        }
        const { requestFingerprint: _fingerprint, ...prior } = replay.rows[0];
        await ensureWebhookRoute(client, 'INTENT', prior.id, auth.tenantId);
        return { ...prior, idempotentReplay: true };
      }
      const product = await client.query(
        `SELECT product.id, product.product_id AS "productId", product.platform,
                product.billing_cycle AS "billingCycle", plan.code AS "planCode"
           FROM plan_store_products product
           JOIN plans plan ON plan.id = product.plan_id
          WHERE product.product_id = $1 AND product.platform = $2
            AND product.is_active = true AND plan.is_active = true`,
        [body.productId, body.platform]
      );
      if (!product.rows[0]) {
        throw new SubscriptionStoreError(
          404, 'STORE_PRODUCT_NOT_FOUND',
          'El producto de suscripción no está disponible.'
        );
      }
      const intentId = randomUUID();
      const inserted = await client.query(
        `INSERT INTO subscription_purchase_intents
          (id, tenant_id, user_id, store_product_id, idempotency_key,
           request_fingerprint)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
         RETURNING id, expires_at AS "expiresAt"`,
        [
          intentId, auth.tenantId, auth.userId, product.rows[0].id, key,
          fingerprint
        ]
      );
      if (!inserted.rows[0]) {
        const concurrent = await client.query(
          `SELECT intent.id, intent.expires_at AS "expiresAt",
                  intent.request_fingerprint AS "requestFingerprint"
             FROM subscription_purchase_intents intent
            WHERE intent.tenant_id = $1 AND intent.idempotency_key = $2`,
          [auth.tenantId, key]
        );
        if (concurrent.rows[0]?.requestFingerprint !== fingerprint) {
          throw new SubscriptionStoreError(
            409, 'IDEMPOTENCY_KEY_REUSED',
            'La clave de idempotencia ya fue usada con otra compra.'
          );
        }
        await ensureWebhookRoute(
          client, 'INTENT', concurrent.rows[0].id, auth.tenantId
        );
        return {
          ...product.rows[0],
          id: concurrent.rows[0].id,
          expiresAt: concurrent.rows[0].expiresAt,
          idempotentReplay: true
        };
      }
      await ensureWebhookRoute(client, 'INTENT', intentId, auth.tenantId);
      await audit(
        client, auth.tenantId, auth.userId,
        'SUBSCRIPTION_PURCHASE_STARTED', 'subscription_purchase_intent', intentId,
        { platform: body.platform, productId: body.productId }
      );
      return { ...product.rows[0], ...inserted.rows[0], idempotentReplay: false };
    });
    res.status(201).json({ ...result, applicationUserName: result.id });
  } catch (error) {
    next(error);
  }
};

async function verifiedPurchase(
  platform: StorePlatform,
  verificationData: string
): Promise<VerifiedStorePurchase> {
  return platform === 'APP_STORE'
    ? verifyApplePurchase(verificationData)
    : verifyGooglePurchase(verificationData);
}

type StoreProductRow = {
  id: string;
  planId: string;
  planCode: string;
  billingCycle: BillingCycle;
};

async function productFor(
  client: PoolClient,
  platform: StorePlatform,
  productId: string
): Promise<StoreProductRow> {
  const result = await client.query<StoreProductRow>(
    `SELECT product.id, product.plan_id AS "planId",
            product.billing_cycle AS "billingCycle", plan.code AS "planCode"
       FROM plan_store_products product
       JOIN plans plan ON plan.id = product.plan_id
      WHERE product.platform = $1 AND product.product_id = $2`,
    [platform, productId]
  );
  if (!result.rows[0]) {
    throw new SubscriptionStoreError(
      422, 'STORE_PRODUCT_UNMAPPED',
      'La compra es válida, pero el producto no está asociado a un plan.'
    );
  }
  return result.rows[0];
}

async function applyVerifiedPurchase(input: {
  tenantId: string;
  userId: string | null;
  intentId: string | null;
  source: 'PURCHASE' | 'RESTORE' | 'WEBHOOK';
  verificationData: string;
  purchase: VerifiedStorePurchase;
}) {
  return repository.withTenant(input.tenantId, async (client) => {
    const product = await productFor(
      client, input.purchase.provider, input.purchase.productId
    );
    const proofHash = verificationHash(input.verificationData);
    const replay = await client.query(
      `SELECT id FROM subscription_purchase_events
        WHERE tenant_id = $1 AND provider = $2
          AND (external_transaction_id = $3 OR verification_hash = $4)
        LIMIT 1`,
      [
        input.tenantId, input.purchase.provider,
        input.purchase.externalTransactionId, proofHash
      ]
    );

    let intentUserId = input.userId;
    if (input.intentId) {
      const intent = await client.query(
        `SELECT intent.user_id AS "userId", intent.status, intent.expires_at AS "expiresAt",
                product.product_id AS "productId", product.platform
           FROM subscription_purchase_intents intent
           JOIN plan_store_products product ON product.id = intent.store_product_id
          WHERE intent.tenant_id = $1 AND intent.id = $2
          FOR UPDATE OF intent`,
        [input.tenantId, input.intentId]
      );
      const row = intent.rows[0];
      if (!row || row.productId !== input.purchase.productId
          || row.platform !== input.purchase.provider) {
        throw new SubscriptionStoreError(
          422, 'PURCHASE_INTENT_MISMATCH',
          'La compra no coincide con la intención creada por el servidor.'
        );
      }
      if (new Date(row.expiresAt).getTime() <= Date.now() && row.status === 'PENDING') {
        await client.query(
          `UPDATE subscription_purchase_intents SET status = 'EXPIRED'
            WHERE tenant_id = $1 AND id = $2`,
          [input.tenantId, input.intentId]
        );
        throw new SubscriptionStoreError(
          409, 'PURCHASE_INTENT_EXPIRED',
          'La sesión de compra expiró. Inicia la compra nuevamente.'
        );
      }
      intentUserId = row.userId;
      if (input.purchase.accountToken !== input.intentId) {
        throw new SubscriptionStoreError(
          422, 'PURCHASE_ACCOUNT_MISMATCH',
          'La compra no pertenece a esta sesión de suscripción.'
        );
      }
    } else if (input.source === 'RESTORE') {
      const prior = await client.query(
        `SELECT 1 FROM subscription_purchase_events
          WHERE tenant_id = $1 AND provider = $2
            AND original_transaction_id = $3`,
        [
          input.tenantId, input.purchase.provider,
          input.purchase.originalTransactionId
        ]
      );
      if (!prior.rowCount) {
        throw new SubscriptionStoreError(
          403, 'RESTORE_TENANT_MISMATCH',
          'La compra no está vinculada a esta empresa.'
        );
      }
    }

    let eventId = replay.rows[0]?.id as string | undefined;
    let replayed = Boolean(eventId);
    if (!eventId) {
      const inserted = await client.query(
        `INSERT INTO subscription_purchase_events
          (tenant_id, purchase_intent_id, provider, product_id,
           external_transaction_id, original_transaction_id, verification_hash,
           event_type, result_status, period_starts_at, period_ends_at,
           auto_renew, safe_metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'ACCEPTED',$9,$10,$11,$12)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [
          input.tenantId, input.intentId, input.purchase.provider,
          input.purchase.productId, input.purchase.externalTransactionId,
          input.purchase.originalTransactionId, proofHash,
          input.source === 'RESTORE' ? 'RESTORE' : input.purchase.eventType,
          input.purchase.periodStartsAt, input.purchase.periodEndsAt,
          input.purchase.autoRenew, input.purchase.safeMetadata
        ]
      );
      eventId = inserted.rows[0]?.id;
      if (!eventId) {
        const concurrent = await client.query(
          `SELECT id FROM subscription_purchase_events
            WHERE tenant_id = $1 AND provider = $2
              AND (external_transaction_id = $3 OR verification_hash = $4)
            LIMIT 1`,
          [
            input.tenantId, input.purchase.provider,
            input.purchase.externalTransactionId, proofHash
          ]
        );
        eventId = concurrent.rows[0]?.id;
        replayed = true;
        if (!eventId) {
          throw new SubscriptionStoreError(
            403, 'STORE_TRANSACTION_TENANT_MISMATCH',
            'La transacción ya está vinculada a otra empresa.'
          );
        }
      }
    }

    const originalIdentifier = input.purchase.originalTransactionId ?? proofHash;
    await ensureWebhookRoute(
      client, input.purchase.provider, originalIdentifier, input.tenantId
    );
    await client.query(
      `UPDATE subscriptions
          SET plan_id = $2, status = $3, billing_cycle = $4,
              current_period_ends_at = $5, provider = $6,
              provider_subscription_id = $7, provider_product_id = $8,
              provider_environment = $9,
              auto_renew = CASE WHEN $13 THEN subscriptions.auto_renew ELSE $10 END,
              cancel_at_period_end = CASE
                WHEN $13 THEN subscriptions.cancel_at_period_end ELSE $11 END,
              grace_period_ends_at = $12,
              last_payment_failed_at = CASE
                WHEN $3 IN ('PAST_DUE', 'GRACE_PERIOD') THEN CURRENT_TIMESTAMP
                ELSE NULL END,
              suspended_at = CASE WHEN $3 = 'SUSPENDED' THEN CURRENT_TIMESTAMP ELSE NULL END,
              expired_at = CASE WHEN $3 = 'EXPIRED' THEN CURRENT_TIMESTAMP ELSE NULL END,
              last_verified_at = CURRENT_TIMESTAMP
        WHERE tenant_id = $1`,
      [
        input.tenantId, product.planId, input.purchase.status,
        product.billingCycle, input.purchase.periodEndsAt,
        input.purchase.provider, originalIdentifier, input.purchase.productId,
        input.purchase.environment, input.purchase.autoRenew,
        input.purchase.cancelAtPeriodEnd, input.purchase.gracePeriodEndsAt,
        input.source === 'RESTORE' && input.purchase.provider === 'APP_STORE'
      ]
    );
    if (input.intentId) {
      await client.query(
        `UPDATE subscription_purchase_intents
            SET status = 'COMPLETED', completed_at = CURRENT_TIMESTAMP
          WHERE tenant_id = $1 AND id = $2`,
        [input.tenantId, input.intentId]
      );
    }
    if (intentUserId) {
      await audit(
        client, input.tenantId, intentUserId,
        replayed ? 'SUBSCRIPTION_PURCHASE_REPLAYED' : 'SUBSCRIPTION_UPDATED',
        'subscription_purchase_event', eventId ?? randomUUID(),
        {
          provider: input.purchase.provider,
          productId: input.purchase.productId,
          planCode: product.planCode,
          status: input.purchase.status,
          source: input.source
        }
      );
    } else {
      await client.query(
        `INSERT INTO audit_logs
          (tenant_id, user_id, action, entity_type, entity_id, metadata)
         VALUES ($1, NULL, 'SUBSCRIPTION_PROVIDER_UPDATED', 'subscription', NULL, $2)`,
        [input.tenantId, {
          provider: input.purchase.provider,
          productId: input.purchase.productId,
          status: input.purchase.status,
          source: input.source
        }]
      );
    }
    return subscriptionPayload(client, input.tenantId);
  });
}

export const verifyStorePurchase: RequestHandler = async (req, res, next) => {
  try {
    requireSaas();
    const auth = authOf(req);
    idempotencyKey(req);
    const body = verifyPurchaseSchema.parse(req.body);
    const purchase = await verifiedPurchase(body.platform, body.verificationData);
    if (purchase.provider !== body.platform || purchase.productId !== body.productId) {
      throw new SubscriptionStoreError(
        422, 'STORE_PRODUCT_MISMATCH',
        'El comprobante no corresponde al producto comprado.'
      );
    }
    if (body.transactionId && body.transactionId !== purchase.externalTransactionId) {
      throw new SubscriptionStoreError(
        422, 'STORE_TRANSACTION_MISMATCH',
        'El identificador local no coincide con la transacción verificada.'
      );
    }
    const effectiveIntentId = body.intentId
      ?? (body.source === 'PURCHASE' ? purchase.accountToken : null);
    if (body.source === 'PURCHASE' && !effectiveIntentId) {
      throw new SubscriptionStoreError(
        422, 'PURCHASE_INTENT_REQUIRED',
        'La transacción no contiene la intención emitida por el servidor.'
      );
    }
    const subscription = await applyVerifiedPurchase({
      tenantId: auth.tenantId,
      userId: auth.userId,
      intentId: effectiveIntentId,
      source: body.source,
      verificationData: body.verificationData,
      purchase
    });
    res.json({ verified: true, subscription });
  } catch (error) {
    next(error);
  }
};

export const getManagementLink: RequestHandler = async (req, res, next) => {
  try {
    requireSaas();
    const auth = authOf(req);
    const subscription = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT provider, provider_product_id AS "productId"
           FROM subscriptions WHERE tenant_id = $1`,
        [auth.tenantId]
      );
      return result.rows[0];
    });
    if (!subscription?.provider) {
      throw new SubscriptionStoreError(
        409, 'STORE_SUBSCRIPTION_NOT_FOUND',
        'No existe una suscripción de tienda para administrar.'
      );
    }
    res.json({ url: managementUrl(subscription.provider, subscription.productId) });
  } catch (error) {
    next(error);
  }
};

export { applyVerifiedPurchase };
