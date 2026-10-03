import { limitAllowsAdditional } from '../../shared/entitlements.contract.js';

export type LoanLimitDecision =
  | { allowed: true }
  | {
      allowed: false;
      reason: 'TRIAL_ACTIVE_LIMIT' | 'PLAN_ACTIVE_LIMIT';
      used: number;
      limit: number;
    };

/**
 * Si cabe un préstamo más.
 *
 * El cupo es de préstamos **activos**, no de préstamos creados. Antes la
 * prueba contaba contra `trial_loan_usage`, que es un registro histórico: una
 * empresa que originaba cinco y los liquidaba los cinco se quedaba sin poder
 * crear ninguno más, con la cartera vacía. Contar lo vivo hace que liquidar
 * libere sitio, que es como se entiende un cupo.
 *
 * `trial_loan_usage` se sigue escribiendo: sirve para saber cuántos originó
 * una empresa durante la prueba, que es otra pregunta y tiene otras respuestas.
 *
 * `maxActiveLoans` en `null` es sin límite, que es como se expresa el plan
 * Empresarial.
 */
export function evaluateLoanCreationLimit(input: {
  subscriptionStatus: string;
  activeLoans: number;
  trialLoanLimit: number;
  maxActiveLoans: number | null;
}): LoanLimitDecision {
  if (input.subscriptionStatus === 'TRIALING') {
    return !limitAllowsAdditional(input.trialLoanLimit, input.activeLoans)
      ? {
          allowed: false,
          reason: 'TRIAL_ACTIVE_LIMIT',
          used: input.activeLoans,
          limit: input.trialLoanLimit
        }
      : { allowed: true };
  }
  if (
    !limitAllowsAdditional(input.maxActiveLoans, input.activeLoans)
  ) {
    return {
      allowed: false,
      reason: 'PLAN_ACTIVE_LIMIT',
      used: input.activeLoans,
      limit: input.maxActiveLoans ?? 0
    };
  }
  return { allowed: true };
}
