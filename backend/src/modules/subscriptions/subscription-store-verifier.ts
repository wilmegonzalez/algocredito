import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  Environment,
  SignedDataVerifier,
  VerificationException
} from '@apple/app-store-server-library';
import { GoogleAuth, OAuth2Client } from 'google-auth-library';
import { config } from '../../core/config/environment.js';
import type {
  SubscriptionStoreStatus,
  VerifiedStorePurchase
} from './subscription-store.types.js';
import { SubscriptionStoreError } from './subscription-store.types.js';

export const verificationHash = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

function requiredDate(value: unknown, field: string): Date {
  const date = new Date(String(value ?? ''));
  if (!Number.isFinite(date.getTime())) {
    throw new SubscriptionStoreError(
      422, 'STORE_RESPONSE_INVALID', `La tienda no devolvió ${field} válido.`
    );
  }
  return date;
}

function appleVerifiers(): SignedDataVerifier[] {
  if (
    !config.APPLE_IAP_BUNDLE_ID
    || !config.APPLE_IAP_APP_ID
    || !config.APPLE_IAP_ROOT_CERT_PATHS
  ) {
    throw new SubscriptionStoreError(
      503,
      'APP_STORE_NOT_CONFIGURED',
      'La validación de App Store no está configurada en el servidor.'
    );
  }
  let roots: Buffer[];
  try {
    roots = config.APPLE_IAP_ROOT_CERT_PATHS.split(',')
      .map((value) => value.trim())
      .filter(Boolean)
      .map((filePath) => readFileSync(filePath));
  } catch {
    throw new SubscriptionStoreError(
      503,
      'APP_STORE_CONFIGURATION_INVALID',
      'El servidor no pudo leer los certificados raíz de App Store.'
    );
  }
  return [
    new SignedDataVerifier(
      roots, true, Environment.PRODUCTION,
      config.APPLE_IAP_BUNDLE_ID, config.APPLE_IAP_APP_ID
    ),
    new SignedDataVerifier(
      roots, true, Environment.SANDBOX, config.APPLE_IAP_BUNDLE_ID
    )
  ];
}

async function verifyAppleJws(signedTransaction: string) {
  let lastError: unknown;
  for (const verifier of appleVerifiers()) {
    try {
      return await verifier.verifyAndDecodeTransaction(signedTransaction);
    } catch (error) {
      lastError = error;
    }
  }
  throw new SubscriptionStoreError(
    422,
    'APP_STORE_TRANSACTION_INVALID',
    'App Store rechazó o no pudo verificar la transacción.',
    lastError instanceof VerificationException
      ? { verificationStatus: lastError.status }
      : undefined
  );
}

export async function verifyApplePurchase(
  signedTransaction: string
): Promise<VerifiedStorePurchase> {
  const decoded = await verifyAppleJws(signedTransaction);
  if (!decoded.productId || !decoded.transactionId || !decoded.expiresDate) {
    throw new SubscriptionStoreError(
      422, 'APP_STORE_TRANSACTION_INVALID',
      'La transacción de App Store está incompleta.'
    );
  }
  const expiresAt = new Date(decoded.expiresDate);
  const revoked = Boolean(decoded.revocationDate);
  const expired = expiresAt.getTime() <= Date.now();
  return {
    provider: 'APP_STORE',
    productId: decoded.productId,
    externalTransactionId: decoded.transactionId,
    originalTransactionId: decoded.originalTransactionId ?? null,
    accountToken: decoded.appAccountToken ?? null,
    status: revoked || expired ? 'EXPIRED' : 'ACTIVE',
    periodStartsAt: decoded.purchaseDate ? new Date(decoded.purchaseDate) : null,
    periodEndsAt: expiresAt,
    autoRenew: !revoked && !expired,
    cancelAtPeriodEnd: false,
    gracePeriodEndsAt: null,
    eventType: decoded.transactionReason === 'RENEWAL' ? 'RENEWAL' : 'PURCHASE',
    environment: String(decoded.environment ?? ''),
    safeMetadata: {
      ownershipType: decoded.inAppOwnershipType ?? null,
      transactionReason: decoded.transactionReason ?? null,
      revocationReason: decoded.revocationReason ?? null
    }
  };
}

type GoogleSubscription = {
  subscriptionState?: string;
  acknowledgementState?: string;
  startTime?: string;
  latestOrderId?: string;
  externalAccountIdentifiers?: { obfuscatedExternalAccountId?: string };
  pausedStateContext?: { autoResumeTime?: string };
  canceledStateContext?: unknown;
  lineItems?: Array<{
    productId?: string;
    expiryTime?: string;
    latestSuccessfulOrderId?: string;
    autoRenewingPlan?: { autoRenewEnabled?: boolean };
  }>;
};

export function googleSubscriptionStatus(
  state: string | undefined,
  expiresAt: Date,
  autoRenew: boolean
): { status: SubscriptionStoreStatus; cancelAtPeriodEnd: boolean } {
  if (expiresAt.getTime() <= Date.now()) {
    return { status: 'EXPIRED', cancelAtPeriodEnd: false };
  }
  switch (state) {
    case 'SUBSCRIPTION_STATE_ACTIVE':
      return { status: 'ACTIVE', cancelAtPeriodEnd: !autoRenew };
    case 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD':
      return { status: 'GRACE_PERIOD', cancelAtPeriodEnd: false };
    case 'SUBSCRIPTION_STATE_ON_HOLD':
      return { status: 'PAST_DUE', cancelAtPeriodEnd: false };
    case 'SUBSCRIPTION_STATE_PAUSED':
      return { status: 'SUSPENDED', cancelAtPeriodEnd: false };
    case 'SUBSCRIPTION_STATE_CANCELED':
      return { status: 'ACTIVE', cancelAtPeriodEnd: true };
    case 'SUBSCRIPTION_STATE_EXPIRED':
    case 'SUBSCRIPTION_STATE_PENDING_PURCHASE_CANCELED':
      return { status: 'EXPIRED', cancelAtPeriodEnd: false };
    case 'SUBSCRIPTION_STATE_PENDING':
      throw new SubscriptionStoreError(
        409, 'STORE_PURCHASE_PENDING',
        'La compra todavía está pendiente de confirmación en Google Play.'
      );
    default:
      throw new SubscriptionStoreError(
        422, 'GOOGLE_PLAY_STATE_UNSUPPORTED',
        'Google Play devolvió un estado de suscripción no reconocido.'
      );
  }
}

async function googlePublisherRequest<T>(url: string, method = 'GET'): Promise<T> {
  if (!config.GOOGLE_PLAY_PACKAGE_NAME) {
    throw new SubscriptionStoreError(
      503, 'GOOGLE_PLAY_NOT_CONFIGURED',
      'La validación de Google Play no está configurada en el servidor.'
    );
  }
  try {
    const auth = new GoogleAuth({
      scopes: ['https://www.googleapis.com/auth/androidpublisher']
    });
    const client = await auth.getClient();
    const response = await client.request<T>({ url, method });
    return response.data;
  } catch (error) {
    throw new SubscriptionStoreError(
      502, 'GOOGLE_PLAY_VERIFICATION_FAILED',
      'Google Play no pudo validar la compra en este momento.',
      { providerStatus: (error as { response?: { status?: number } }).response?.status ?? null }
    );
  }
}

export async function verifyGooglePurchase(
  purchaseToken: string
): Promise<VerifiedStorePurchase> {
  const packageName = encodeURIComponent(config.GOOGLE_PLAY_PACKAGE_NAME ?? '');
  const token = encodeURIComponent(purchaseToken);
  const url = 'https://androidpublisher.googleapis.com/androidpublisher/v3/'
    + `applications/${packageName}/purchases/subscriptionsv2/tokens/${token}`;
  const decoded = await googlePublisherRequest<GoogleSubscription>(url);
  const line = decoded.lineItems?.reduce((latest, candidate) => {
    if (!latest) return candidate;
    return Date.parse(candidate.expiryTime ?? '') > Date.parse(latest.expiryTime ?? '')
      ? candidate : latest;
  }, undefined as GoogleSubscription['lineItems'] extends Array<infer T> | undefined ? T | undefined : never);
  if (!line?.productId || !line.expiryTime) {
    throw new SubscriptionStoreError(
      422, 'GOOGLE_PLAY_RESPONSE_INVALID',
      'Google Play devolvió una suscripción incompleta.'
    );
  }
  const expiresAt = requiredDate(line.expiryTime, 'la fecha de expiración');
  const autoRenew = line.autoRenewingPlan?.autoRenewEnabled === true;
  const mapped = googleSubscriptionStatus(
    decoded.subscriptionState, expiresAt, autoRenew
  );
  const orderId = line.latestSuccessfulOrderId ?? decoded.latestOrderId
    ?? `token:${verificationHash(purchaseToken)}`;
  if (decoded.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_PENDING'
      && mapped.status !== 'EXPIRED') {
    const subscriptionId = encodeURIComponent(line.productId);
    const acknowledgeUrl = 'https://androidpublisher.googleapis.com/androidpublisher/v3/'
      + `applications/${packageName}/purchases/subscriptions/${subscriptionId}`
      + `/tokens/${token}:acknowledge`;
    await googlePublisherRequest<Record<string, never>>(acknowledgeUrl, 'POST');
  }
  return {
    provider: 'GOOGLE_PLAY',
    productId: line.productId,
    externalTransactionId: orderId,
    originalTransactionId: verificationHash(purchaseToken),
    accountToken:
      decoded.externalAccountIdentifiers?.obfuscatedExternalAccountId ?? null,
    status: mapped.status,
    periodStartsAt: decoded.startTime ? requiredDate(decoded.startTime, 'el inicio') : null,
    periodEndsAt: expiresAt,
    autoRenew,
    cancelAtPeriodEnd: mapped.cancelAtPeriodEnd,
    gracePeriodEndsAt: mapped.status === 'GRACE_PERIOD' ? expiresAt : null,
    eventType: 'STATUS_CHANGE',
    environment: null,
    safeMetadata: {
      subscriptionState: decoded.subscriptionState ?? null,
      acknowledgementState: decoded.acknowledgementState ?? null
    }
  };
}

export async function verifyGooglePubSubIdentity(authorization?: string): Promise<void> {
  if (!config.GOOGLE_PLAY_PUBSUB_AUDIENCE) {
    throw new SubscriptionStoreError(
      503, 'GOOGLE_PLAY_WEBHOOK_NOT_CONFIGURED',
      'El webhook de Google Play no está configurado.'
    );
  }
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) {
    throw new SubscriptionStoreError(401, 'WEBHOOK_UNAUTHORIZED', 'Firma ausente.');
  }
  try {
    const ticket = await new OAuth2Client().verifyIdToken({
      idToken: token,
      audience: config.GOOGLE_PLAY_PUBSUB_AUDIENCE
    });
    const payload = ticket.getPayload();
    if (
      payload?.email !== config.GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT_EMAIL
      || payload?.email_verified !== true
    ) {
      throw new Error('Cuenta de servicio inesperada.');
    }
  } catch {
    throw new SubscriptionStoreError(401, 'WEBHOOK_UNAUTHORIZED', 'Firma inválida.');
  }
}

export async function decodeAppleNotification(signedPayload: string) {
  let lastError: unknown;
  for (const verifier of appleVerifiers()) {
    try {
      const payload = await verifier.verifyAndDecodeNotification(signedPayload);
      const signedTransaction = payload.data?.signedTransactionInfo;
      const transaction = signedTransaction
        ? await verifier.verifyAndDecodeTransaction(signedTransaction)
        : null;
      const renewal = payload.data?.signedRenewalInfo
        ? await verifier.verifyAndDecodeRenewalInfo(payload.data.signedRenewalInfo)
        : null;
      return { payload, transaction, renewal };
    } catch (error) {
      lastError = error;
    }
  }
  throw new SubscriptionStoreError(
    422, 'APP_STORE_NOTIFICATION_INVALID',
    'La notificación de App Store no pudo verificarse.',
    lastError instanceof VerificationException
      ? { verificationStatus: lastError.status }
      : undefined
  );
}
