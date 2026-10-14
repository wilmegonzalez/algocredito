export type AlgoBackCommand = 'CREATE_CUSTOMER' | 'CREATE_SUBSCRIPTION'
  | 'CHANGE_SUBSCRIPTION_STATE' | 'CHANGE_SUBSCRIPTION_PLAN'
  | 'CHARGE_SUBSCRIPTION' | 'MARK_PAID' | 'VOID_MANUAL_PAYMENT' | 'CARD_REFUND';
export type OperationStatus = 'PENDING' | 'IN_FLIGHT' | 'SUCCEEDED'
  | 'FAILED_RETRYABLE' | 'FAILED_TERMINAL' | 'RECONCILIATION_REQUIRED';
export type RequestOperation = 'GET_PLANS' | 'GET_SUBSCRIPTION' | 'GET_PAYMENTS'
  | 'GET_PAYMENT_METHOD'
  | 'CREATE_CUSTOMER' | 'CREATE_SUBSCRIPTION' | 'CHANGE_SUBSCRIPTION_STATE'
  | 'CHANGE_SUBSCRIPTION_PLAN' | 'CREATE_PAYMENT_SESSION'
  | 'CHARGE_SUBSCRIPTION' | 'VOID_MANUAL_PAYMENT';
export interface AlgoBackClientOptions {
  baseUrl: string;
  apiKey: string;
  secret: string;
  timeoutMs: number;
  maxRetries: number;
  backoffMs: number;
  allowLocalHttp?: boolean;
}
export interface RequestContext {
  correlationId: string;
  tenantId: string;
}
export interface SafeRequestLog extends RequestContext {
  operation: RequestOperation;
  route: string;
  status: number | null;
  code: string;
  durationMs: number;
  attempt: number;
  responseDiagnostic?: {
    reason: 'INVALID_JSON' | 'SCHEMA_MISMATCH' | 'RESPONSE_TOO_LARGE';
    contentType: 'JSON' | 'HTML' | 'OTHER' | 'MISSING';
    issues?: {path:string;code:string;expected:string;received:string}[];
  };
}
export interface MinimalResult {
  tenantId?: number;
  subscriptionId?: number;
  paymentId?: number;
  outcome?: 'APPROVED' | 'DECLINED' | 'VOIDED' | 'CREATED';
}
export interface OperationRow {
  id: string;
  tenant_id: string;
  command: AlgoBackCommand;
  fingerprint: string;
  idempotency_key: string | null;
  tenant_link_id: string | null;
  subscription_link_id: string | null;
  status: OperationStatus;
  attempts: number;
  correlation_id: string;
  result_tenant_id: string | null;
  result_subscription_id: string | null;
  result_payment_id: string | null;
  result_outcome: MinimalResult['outcome'] | null;
}
export const MONEY_COMMANDS: readonly AlgoBackCommand[] = [
  'MARK_PAID', 'CHARGE_SUBSCRIPTION', 'VOID_MANUAL_PAYMENT'
];
