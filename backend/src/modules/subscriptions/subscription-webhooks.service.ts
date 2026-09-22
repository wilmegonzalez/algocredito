import type { RequestHandler } from 'express';
import {
  appleNotificationSchema,
  googleNotificationSchema
} from './subscription-store.schemas.js';
import {
  decodeAppleNotification,
  verificationHash,
  verifyGooglePubSubIdentity,
  verifyGooglePurchase
} from './subscription-store-verifier.js';
import type {
  SubscriptionStoreStatus,
  VerifiedStorePurchase
} from './subscription-store.types.js';
import { SubscriptionStoreError } from './subscription-store.types.js';
import { subscriptionsRepository as repository } from './subscriptions.repository.js';
import { applyVerifiedPurchase } from './subscriptions.service.js';

async function tenantFor(provider: string, identifier: string): Promise<string | null> {
  const result = await repository.query(
    `SELECT tenant_id AS "tenantId"
       FROM subscription_webhook_routes
      WHERE provider = $1 AND route_hash = $2`,
    [provider, verificationHash(identifier)]
  );
  return result.rows[0]?.tenantId ?? null;
}

async function tenantForIntent(intentId?: string | null): Promise<string | null> {
  if (!intentId || !/^[0-9a-f-]{36}$/i.test(intentId)) return null;
  return tenantFor('INTENT', intentId);
}

export function appleStatus(
  notificationType?: string,
  subtype?: string
): SubscriptionStoreStatus {
  if (['EXPIRED', 'GRACE_PERIOD_EXPIRED', 'REFUND', 'REVOKE'].includes(
    notificationType ?? ''
  )) return 'EXPIRED';
  if (notificationType === 'DID_FAIL_TO_RENEW') {
    return subtype === 'GRACE_PERIOD' ? 'GRACE_PERIOD' : 'PAST_DUE';
  }
  return 'ACTIVE';
}

export const appleSubscriptionWebhook: RequestHandler = async (req, res, next) => {
  try {
    const body = appleNotificationSchema.parse(req.body);
    const { payload, transaction, renewal } = await decodeAppleNotification(
      body.signedPayload
    );
    // TEST no contiene una transacción y solo comprueba conectividad/firma.
    if (payload.notificationType === 'TEST') {
      res.status(204).end();
      return;
    }
    const originalId = transaction?.originalTransactionId
      ?? renewal?.originalTransactionId;
    const productId = transaction?.productId ?? renewal?.productId;
    if (!originalId || !productId) {
      res.status(204).end();
      return;
    }
    const accountToken = transaction?.appAccountToken ?? renewal?.appAccountToken ?? null;
    const tenantId = await tenantFor('APP_STORE', originalId)
      ?? await tenantForIntent(accountToken);
    if (!tenantId) {
      // Apple reintenta los 5xx. Una transacción desconocida no debe crear
      // bucle ni acreditar una empresa al azar.
      res.status(204).end();
      return;
    }
    const expiresAt = transaction?.expiresDate
      ? new Date(transaction.expiresDate)
      : renewal?.renewalDate ? new Date(renewal.renewalDate) : null;
    const status = appleStatus(
      String(payload.notificationType ?? ''), String(payload.subtype ?? '')
    );
    const autoRenew = renewal?.autoRenewStatus === 1;
    const purchase: VerifiedStorePurchase = {
      provider: 'APP_STORE',
      productId,
      externalTransactionId: payload.notificationUUID
        ?? `apple:${verificationHash(body.signedPayload)}`,
      originalTransactionId: originalId,
      accountToken,
      status,
      periodStartsAt: transaction?.purchaseDate
        ? new Date(transaction.purchaseDate) : null,
      periodEndsAt: expiresAt,
      autoRenew,
      cancelAtPeriodEnd: status === 'ACTIVE' && !autoRenew,
      gracePeriodEndsAt: renewal?.gracePeriodExpiresDate
        ? new Date(renewal.gracePeriodExpiresDate) : null,
      eventType: payload.notificationType === 'DID_RENEW'
        ? 'RENEWAL' : 'STATUS_CHANGE',
      environment: String(transaction?.environment ?? renewal?.environment ?? ''),
      safeMetadata: {
        notificationType: payload.notificationType ?? null,
        subtype: payload.subtype ?? null,
        expirationIntent: renewal?.expirationIntent ?? null
      }
    };
    await applyVerifiedPurchase({
      tenantId,
      userId: null,
      intentId: accountToken,
      source: 'WEBHOOK',
      verificationData: body.signedPayload,
      purchase
    });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
};

type GoogleRtdn = {
  packageName?: string;
  subscriptionNotification?: {
    purchaseToken?: string;
    subscriptionId?: string;
    notificationType?: number;
  };
};

export const googleSubscriptionWebhook: RequestHandler = async (req, res, next) => {
  try {
    await verifyGooglePubSubIdentity(req.get('authorization'));
    const body = googleNotificationSchema.parse(req.body);
    let decoded: GoogleRtdn;
    try {
      decoded = JSON.parse(Buffer.from(body.message.data, 'base64').toString('utf8'));
    } catch {
      throw new SubscriptionStoreError(
        400, 'GOOGLE_PLAY_NOTIFICATION_INVALID',
        'La notificación de Google Play no contiene JSON válido.'
      );
    }
    const token = decoded.subscriptionNotification?.purchaseToken;
    if (!token) {
      res.status(204).end();
      return;
    }
    const verified = await verifyGooglePurchase(token);
    const tokenHash = verificationHash(token);
    const tenantId = await tenantFor('GOOGLE_PLAY', tokenHash)
      ?? await tenantForIntent(verified.accountToken);
    if (!tenantId) {
      res.status(204).end();
      return;
    }
    await applyVerifiedPurchase({
      tenantId,
      userId: null,
      intentId: verified.accountToken,
      source: 'WEBHOOK',
      verificationData: `${body.message.messageId}:${body.message.data}`,
      purchase: {
        ...verified,
        externalTransactionId: `google:${body.message.messageId}`,
        eventType: 'STATUS_CHANGE',
        safeMetadata: {
          ...verified.safeMetadata,
          notificationType:
            decoded.subscriptionNotification?.notificationType ?? null
        }
      }
    });
    res.status(204).end();
  } catch (error) {
    next(error);
  }
};
