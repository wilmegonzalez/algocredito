import type {
  LoanPaymentAccountOption, LoanPaymentAuthorizationMethod, LoanPaymentContext, LoanPaymentInput
} from '../../accounts/accounts.models';
import type { PaymentForm } from './payments-page.types';

/**
 * Fuente de los fondos de un cobro (170).
 *
 * `METHOD` es el cobro de siempre: efectivo u otro método, con su Caja. `ACCOUNT`
 * paga con el saldo de una cuenta del prestatario, que el titular autoriza en
 * persona. El reparto, el recibo REC y la contabilidad son los mismos en los dos
 * casos: los decide el cobro canónico del servidor; aquí solo se elige de dónde
 * sale el dinero.
 */
export type PaymentFundingSource = 'METHOD' | 'ACCOUNT';

/** Datos de la autorización presencial del titular y de la cuenta elegida. */
export interface AccountFundingForm {
  accountId: string;
  identityVerified: boolean;
  authorizationMethod: LoanPaymentAuthorizationMethod;
  authorizationReference: string;
  authorizationNotes: string;
  idempotencyKey: string;
}

export function createEmptyAccountFunding(idempotencyKey: string): AccountFundingForm {
  return {
    accountId: '', identityVerified: false, authorizationMethod: 'SIGNED_FORM',
    authorizationReference: '', authorizationNotes: '', idempotencyKey
  };
}

/** La fuente «Cuenta del cliente» se ofrece si el servidor devolvió el contexto y quien cobra puede pedirlo. */
export function accountFundingOffered(context: LoanPaymentContext | null): boolean {
  return !!context && context.canRequest && context.commercialAvailable && context.loanPayable;
}

export function eligibleFundingAccounts(context: LoanPaymentContext | null): LoanPaymentAccountOption[] {
  return context?.accounts.filter(account => account.eligible) ?? [];
}

export function selectedFundingAccount(
  context: LoanPaymentContext | null, funding: AccountFundingForm
): LoanPaymentAccountOption | null {
  return context?.accounts.find(account => account.accountId === funding.accountId) ?? null;
}

/** Importe en centavos desde texto decimal exacto del servidor; nunca se suma dinero aquí. */
function cents(value: string | number | null | undefined): bigint | null {
  const text = typeof value === 'number' ? value.toFixed(2) : String(value ?? '').trim();
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  const amount = BigInt(match[2]!) * 100n + BigInt((match[3] ?? '').padEnd(2, '0') || '0');
  return match[1] ? -amount : amount;
}

/** Importe del formulario como texto con dos decimales, tal como lo exige el servidor. */
export function amountAsText(amount: number | null): string | null {
  if (amount === null || !Number.isFinite(amount) || amount <= 0) return null;
  const text = amount.toFixed(2);
  return Math.abs(Number(text) - amount) < 0.000001 ? text : null;
}

/** Por qué no se puede enviar todavía el cobro con cuenta; vacío si está completo. */
export function accountFundingRequirement(
  form: Pick<PaymentForm, 'amount'>, funding: AccountFundingForm, context: LoanPaymentContext | null
): string {
  const account = selectedFundingAccount(context, funding);
  if (!account) return 'Selecciona la cuenta del cliente que pagará el préstamo.';
  if (!account.eligible) return 'La cuenta elegida no puede usarse para este pago.';
  const amount = amountAsText(form.amount);
  if (!amount) return 'Escribe un monto válido con hasta dos decimales.';
  const available = cents(account.availableBalance);
  if (available !== null && cents(amount)! > available) return 'El monto supera el disponible de la cuenta.';
  if (!funding.identityVerified) return 'Confirma que verificaste la identidad del titular presente.';
  if (funding.authorizationReference.trim().length < 3) return 'Indica la referencia de la autorización del titular.';
  return '';
}

/** Cuerpo de `POST /accounts/:id/loan-payments`: solo lo que el servidor admite. */
export function accountLoanPaymentInput(form: PaymentForm, funding: AccountFundingForm, expectedIntent: string): LoanPaymentInput {
  return {
    loanId: form.loanId,
    amount: amountAsText(form.amount) ?? '',
    paymentType: form.paymentType,
    principalStrategy: form.paymentType === 'PRINCIPAL' ? form.principalStrategy : null,
    notes: form.notes.trim() || null,
    idempotencyKey: funding.idempotencyKey,
    expectedIntent,
    authorization: {
      identityVerified: true,
      method: funding.authorizationMethod,
      reference: funding.authorizationReference.trim(),
      notes: funding.authorizationNotes.trim() || null
    }
  };
}

/** Desde el umbral del producto el pago queda como solicitud para otra persona. */
export function accountPaymentNeedsApproval(account: LoanPaymentAccountOption | null, amount: number | null): boolean {
  const threshold = cents(account?.approvalThreshold ?? null), value = cents(amountAsText(amount));
  return threshold !== null && value !== null && value >= threshold;
}
