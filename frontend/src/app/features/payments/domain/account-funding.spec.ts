import type { LoanPaymentContext } from '../../accounts/accounts.models';
import {
  accountFundingOffered, accountFundingRequirement, accountLoanPaymentInput, accountPaymentNeedsApproval,
  amountAsText, createEmptyAccountFunding, eligibleFundingAccounts, selectedFundingAccount
} from './account-funding';
import { createEmptyPaymentForm } from './payments-page.logic';

function context(overrides: Partial<LoanPaymentContext> = {}): LoanPaymentContext {
  return {
    loanId: 'loan-1', loanNumber: 'PRE-2026-000001', currency: 'DOP', clientId: 'client-1', holderIdentified: true,
    commercialAvailable: true, loanPayable: true, canRequest: true,
    accounts: [
      { accountId: 'a-1', accountNumber: 'AHO-000001', productName: 'Ahorro', currency: 'DOP', branchName: 'Principal',
        status: 'ACTIVE', restriction: 'NONE', availableBalance: '10000.00', approvalThreshold: '7000.00', eligible: true, reasons: [] },
      { accountId: 'a-2', accountNumber: 'AHO-000002', productName: 'Ahorro', currency: 'USD', branchName: 'Principal',
        status: 'ACTIVE', restriction: 'NONE', availableBalance: '500.00', approvalThreshold: null, eligible: false, reasons: ['CURRENCY'] }
    ],
    ...overrides
  } as LoanPaymentContext;
}

describe('fuente de pago: cuenta del cliente (170)', () => {
  it('solo se ofrece con contexto del servidor, permiso, llave comercial y préstamo vigente', () => {
    expect(accountFundingOffered(null)).toBeFalse();
    expect(accountFundingOffered(context())).toBeTrue();
    expect(accountFundingOffered(context({ canRequest: false }))).toBeFalse();
    expect(accountFundingOffered(context({ commercialAvailable: false }))).toBeFalse();
    expect(accountFundingOffered(context({ loanPayable: false }))).toBeFalse();
    expect(eligibleFundingAccounts(context()).map(account => account.accountId)).toEqual(['a-1']);
  });

  it('exige cuenta apta, importe dentro del disponible, identidad verificada y referencia', () => {
    const form = { ...createEmptyPaymentForm({ idempotencyKey: 'k', deviceId: 'd' }), loanId: 'loan-1', amount: 6000 };
    const funding = createEmptyAccountFunding('key-1');
    expect(accountFundingRequirement(form, funding, context())).toContain('Selecciona la cuenta');
    expect(accountFundingRequirement(form, { ...funding, accountId: 'a-2' }, context())).toContain('no puede usarse');
    const chosen = { ...funding, accountId: 'a-1' };
    expect(accountFundingRequirement({ amount: 10000.01 }, chosen, context())).toContain('supera el disponible');
    expect(accountFundingRequirement(form, chosen, context())).toContain('identidad');
    expect(accountFundingRequirement(form, { ...chosen, identityVerified: true, authorizationReference: 'ab' }, context()))
      .toContain('referencia');
    expect(accountFundingRequirement(form, { ...chosen, identityVerified: true, authorizationReference: 'FORM-1' }, context()))
      .toBe('');
    // Exactamente el disponible es válido.
    expect(accountFundingRequirement({ amount: 10000 }, { ...chosen, identityVerified: true, authorizationReference: 'FORM-1' }, context()))
      .toBe('');
  });

  it('envía solo lo que el servidor admite, con el importe como texto exacto', () => {
    const form = {
      ...createEmptyPaymentForm({ idempotencyKey: 'k', deviceId: 'd' }), loanId: 'loan-1', amount: 1500.5,
      method: 'CASH', cashSessionId: 'session', reference: 'no-viaja', notes: '  nota  '
    };
    const funding = { ...createEmptyAccountFunding('key-1'), accountId: 'a-1', identityVerified: true,
      authorizationReference: ' FORM-1 ', authorizationNotes: '' };
    // Cierre 2H: la huella confirmada de la previsualización viaja tal cual; el navegador no la calcula.
    const intent = 'f'.repeat(64);
    expect(accountLoanPaymentInput(form, funding, intent)).toEqual({
      loanId: 'loan-1', amount: '1500.50', paymentType: 'INSTALLMENT', principalStrategy: null, notes: 'nota',
      idempotencyKey: 'key-1', expectedIntent: intent,
      authorization: { identityVerified: true, method: 'SIGNED_FORM', reference: 'FORM-1', notes: null }
    });
    const principal = accountLoanPaymentInput({ ...form, paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_TERM' }, funding, intent);
    expect(principal.principalStrategy).toBe('REDUCE_TERM');
    expect(amountAsText(0)).toBeNull();
    expect(amountAsText(10.001)).toBeNull();
  });

  it('anticipa la aprobación desde el umbral del producto, igual que el servidor', () => {
    const account = selectedFundingAccount(context(), { ...createEmptyAccountFunding('k'), accountId: 'a-1' });
    expect(accountPaymentNeedsApproval(account, 6999.99)).toBeFalse();
    expect(accountPaymentNeedsApproval(account, 7000)).toBeTrue();
    expect(accountPaymentNeedsApproval(selectedFundingAccount(context(), { ...createEmptyAccountFunding('k'), accountId: 'a-2' }), 7000))
      .toBeFalse();
  });
});
