export type StorePlatform = 'APP_STORE' | 'GOOGLE_PLAY';
export type BillingCycle = 'MONTHLY' | 'ANNUAL';
export type StoreEventType = 'PURCHASE' | 'RESTORE' | 'RENEWAL' | 'STATUS_CHANGE';

export type SubscriptionStoreStatus =
  | 'ACTIVE'
  | 'PAST_DUE'
  | 'GRACE_PERIOD'
  | 'SUSPENDED'
  | 'CANCELLED'
  | 'EXPIRED';

export interface VerifiedStorePurchase {
  provider: StorePlatform;
  productId: string;
  externalTransactionId: string;
  originalTransactionId: string | null;
  accountToken: string | null;
  status: SubscriptionStoreStatus;
  periodStartsAt: Date | null;
  periodEndsAt: Date | null;
  autoRenew: boolean;
  cancelAtPeriodEnd: boolean;
  gracePeriodEndsAt: Date | null;
  eventType: StoreEventType;
  environment: string | null;
  safeMetadata: Record<string, unknown>;
}

export class SubscriptionStoreError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
  }
}
