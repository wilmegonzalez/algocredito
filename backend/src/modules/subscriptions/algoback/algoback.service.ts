import { z } from 'zod';
import { config } from '../../../core/config/environment.js';
import { AlgoBackClient } from './algoback.client.js';
import { AlgoBackError, normalizeAlgoBackError } from './algoback.errors.js';
import { operationFingerprint } from './algoback.signature.js';
import { externalIdSchema } from './algoback.schemas.js';
import * as persistence from './algoback.repository.js';
import type { AlgoBackCommand, MinimalResult, OperationRow, OperationStatus } from './algoback.types.js';

const commandSchema = z.object({
  operationId: z.string().guid('Invalid uuid'), tenantId: z.string().guid('Invalid uuid'), correlationId: z.string().guid('Invalid uuid'),
  command: z.enum(['CREATE_CUSTOMER','CHARGE_SUBSCRIPTION','MARK_PAID','VOID_MANUAL_PAYMENT','CARD_REFUND']),
  subscriptionLinkId: z.string().guid('Invalid uuid').optional()
}).strict();
export type PrepareInput = z.infer<typeof commandSchema>;

export const CONTRACT_BLOCKERS: Partial<Record<AlgoBackCommand, string>> = {
  CREATE_CUSTOMER: 'ALGOBACK_ONBOARDING_PENDING',
  MARK_PAID: 'ALGOBACK_MARK_PAID_CONTRACT_PENDING',
  CARD_REFUND: 'ALGOBACK_CARD_REFUND_CONTRACT_PENDING',
  // P0 has no payment mirror or authorized manual-payment workflow yet.
  VOID_MANUAL_PAYMENT: 'ALGOBACK_PAYMENT_RECONCILIATION_REQUIRED'
};

function requireAuthority() {
  if (config.SUBSCRIPTION_BILLING_AUTHORITY !== 'ALGOBACK' || !config.DEPLOYMENT.subscriptionsEnabled) {
    throw new AlgoBackError('CONTRACT', 'ALGOBACK_AUTHORITY_REQUIRED');
  }
}

export function configuredAlgoBackClient(): AlgoBackClient {
  requireAuthority();
  return new AlgoBackClient({
    baseUrl: config.ALGOBACK_BILLING_API_BASE_URL!, apiKey: config.ALGOBACK_BILLING_API_KEY!,
    secret: config.ALGOBACK_BILLING_HMAC_SECRET!, timeoutMs: Math.max(130_000,config.ALGOBACK_BILLING_TIMEOUT_MS),
    maxRetries: config.ALGOBACK_BILLING_MAX_RETRIES, backoffMs: config.ALGOBACK_BILLING_BACKOFF_MS,
    allowLocalHttp: config.NODE_ENV !== 'production'
  });
}

/** No routes or scheduler in P0. Trusted application callers must authorize
 * the actor first. tenantId comes from backend session/context, never a body. */
export class AlgoBackBillingService {
  constructor(private readonly client: AlgoBackClient) {}

  async prepare(input: PrepareInput): Promise<OperationRow> {
    requireAuthority();
    const parsed = commandSchema.safeParse(input);
    if (!parsed.success) throw new AlgoBackError('CONTRACT', 'ALGOBACK_COMMAND_INVALID');
    const data = parsed.data;
    return persistence.algobackRepository.withTenant(data.tenantId, async sql => {
      let target = '';
      if (data.command === 'CHARGE_SUBSCRIPTION') {
        if (!data.subscriptionLinkId) throw new AlgoBackError('CONTRACT', 'ALGOBACK_LINK_NOT_FOUND');
        target = String(await persistence.subscriptionTarget(sql, data.tenantId, data.subscriptionLinkId));
        if (!externalIdSchema.safeParse(Number(target)).success) throw new AlgoBackError('CONTRACT', 'ALGOBACK_TARGET_INVALID');
      }
      const row = await persistence.prepareOperation(sql, {
        id: data.operationId, tenantId: data.tenantId, command: data.command,
        correlationId: data.correlationId, subscriptionLinkId: data.subscriptionLinkId,
        fingerprint: operationFingerprint({ tenantId: data.tenantId, command: data.command,
          target: `${data.subscriptionLinkId ?? ''}:${target}`, serializedBody: '{}' })
      });
      const blocker = CONTRACT_BLOCKERS[data.command];
      if (blocker && row.status === 'PENDING') {
        await persistence.finishOperation(sql, row, 'RECONCILIATION_REQUIRED', {}, blocker);
        return (await persistence.getOperation(sql, data.tenantId, data.operationId))!;
      }
      return row;
    });
  }

  async execute(tenantId: string, operationId: string): Promise<MinimalResult> {
    requireAuthority();
    if (!z.string().guid('Invalid uuid').safeParse(tenantId).success || !z.string().guid('Invalid uuid').safeParse(operationId).success) {
      throw new AlgoBackError('CONTRACT', 'ALGOBACK_COMMAND_INVALID');
    }
    return persistence.algobackRepository.withOperationLock(tenantId, operationId, async () => {
      const prepared = await persistence.algobackRepository.withTenant(tenantId, async sql => {
        const row = await persistence.getOperation(sql, tenantId, operationId);
        if (!row) throw new AlgoBackError('CONTRACT', 'ALGOBACK_OPERATION_NOT_FOUND');
        const generation=await sql.query<{correlation_id:string}>(`SELECT correlation_id FROM algoback_operations
          WHERE tenant_id=$1 AND subscription_link_id=$2 AND command='CREATE_SUBSCRIPTION'
          ORDER BY created_at DESC,id DESC LIMIT 1`,[tenantId,row.subscription_link_id]);
        if(generation.rows[0]&&generation.rows[0].correlation_id!==row.correlation_id)
          throw new AlgoBackError('CONTRACT','ALGOBACK_OPERATION_GENERATION_MISMATCH');

        if (row.status === 'SUCCEEDED') return { row, target: null };
        if (row.command !== 'CHARGE_SUBSCRIPTION' || !row.subscription_link_id) {
          throw new AlgoBackError('CONTRACT', CONTRACT_BLOCKERS[row.command] ?? 'ALGOBACK_OPERATION_BLOCKED');
        }
        const target = await persistence.subscriptionTarget(sql, tenantId, row.subscription_link_id);
        const fingerprint = operationFingerprint({ tenantId, command: row.command,
          target: `${row.subscription_link_id}:${target}`, serializedBody: '{}' });
        if (fingerprint !== row.fingerprint) throw new AlgoBackError('CONTRACT', 'ALGOBACK_FINGERPRINT_MISMATCH');
        if (!await persistence.claimOperation(sql, row)) {
          throw new AlgoBackError('UNCERTAIN', 'ALGOBACK_UNCERTAIN', null, false, true);
        }
        return { row, target };
      }); // The durable key/claim commits before HTTP starts.
      const { row, target } = prepared;
      if (row.status === 'SUCCEEDED') return {
        ...(row.result_payment_id ? { paymentId: Number(row.result_payment_id) } : {}),
        ...(row.result_outcome ? { outcome: row.result_outcome } : {})
      };
      let result: MinimalResult;
      try {
        const response = await this.client.request({
          operation: 'CHARGE_SUBSCRIPTION', externalId: target!, body: {},
          tenantId, correlationId: row.correlation_id, idempotencyKey: row.idempotency_key!,
          beforeAttempt: async () => persistence.algobackRepository.withTenant(tenantId,
            sql => persistence.recordAttempt(sql, tenantId, operationId))
        });
        result = { paymentId: response.data.pago_id,
          outcome: response.data.resultado === 'aprobado' ? 'APPROVED' : 'DECLINED' };
      } catch (error) {
        const safe = normalizeAlgoBackError(error);
        const status: OperationStatus = safe.retryable && row.idempotency_key ? 'FAILED_RETRYABLE'
          : safe.uncertain ? 'RECONCILIATION_REQUIRED' : 'FAILED_TERMINAL';
        await persistence.algobackRepository.withTenant(tenantId, sql => persistence.finishOperation(
          sql, row, status, {}, safe.code, safe.httpStatus, safe.retryAfterMs ?? config.ALGOBACK_BILLING_BACKOFF_MS
        ));
        throw safe;
      }
      // Never catch a DB commit failure as a provider decline: IN_FLIGHT remains
      // recoverable with the SAME key on the next explicit execution.
      await persistence.algobackRepository.withTenant(tenantId,
        sql => persistence.finishOperation(sql, row, 'SUCCEEDED', result));
      return result;
    });
  }
}
