import {
  QUICK_MODE_DEFAULTS,
  applyQuickModeDefaults,
  canPreview,
  quickModeAvailable,
  quickModeUnavailableReason,
  resolveInitialMode
} from './payment-form-mode';
import type { PaymentForm } from './payments-page.types';

function form(overrides: Partial<PaymentForm> = {}): PaymentForm {
  return {
    loanId: 'loan-1',
    amount: 1000,
    method: 'TRANSFER',
    paymentType: 'INSTALLMENT',
    principalStrategy: null,
    reference: 'REF-1',
    notes: '',
    collectorIsRecorder: false,
    collectedByUserId: 'user-9',
    cashSessionId: '',
    evidenceFileId: null,
    ...overrides
  } as PaymentForm;
}

describe('modo del formulario de pago', () => {
  it('el modo rápido está disponible cuando no hay nada ambiguo que preguntar', () => {
    expect(quickModeAvailable({
      eligibleCashSessionCount: 1, collectorCount: 1
    })).toBeTrue();
    expect(quickModeAvailable({
      eligibleCashSessionCount: 0, collectorCount: 0
    })).toBeTrue();
  });

  it('con varias jornadas abiertas se exige el formulario completo', () => {
    // Elegir a qué jornada entra el cobro no es burocracia: es cuadre.
    expect(quickModeAvailable({
      eligibleCashSessionCount: 2, collectorCount: 1
    })).toBeFalse();
    expect(quickModeUnavailableReason({
      eligibleCashSessionCount: 2, collectorCount: 1
    })).toContain('jornada de caja');
  });

  it('con varios cobradores se exige indicar quién recibió el dinero', () => {
    // Es separación de funciones, no un campo de más.
    expect(quickModeAvailable({
      eligibleCashSessionCount: 1, collectorCount: 3
    })).toBeFalse();
    expect(quickModeUnavailableReason({
      eligibleCashSessionCount: 1, collectorCount: 3
    })).toContain('quién recibió');
  });

  it('el modo rápido nunca se impone: sin disponibilidad se usa el completo', () => {
    expect(resolveInitialMode('QUICK', false)).toBe('FULL');
    expect(resolveInitialMode('QUICK', true)).toBe('QUICK');
    expect(resolveInitialMode(null, true)).toBe('FULL');
    // El formulario completo es el predeterminado: el atajo se elige.
    expect(resolveInitialMode('cualquier-cosa', true)).toBe('FULL');
  });

  it('los valores por defecto del modo rápido no tocan préstamo ni monto', () => {
    const original = form();
    const quick = applyQuickModeDefaults(original);

    expect(quick.method).toBe(QUICK_MODE_DEFAULTS.method);
    expect(quick.collectorIsRecorder).toBeTrue();
    expect(quick.collectedByUserId).toBe('');
    // Lo que la persona ya escribió se conserva.
    expect(quick.loanId).toBe('loan-1');
    expect(quick.amount).toBe(1000);
    expect(quick.reference).toBe('REF-1');
    // No muta el original.
    expect(original.method).toBe('TRANSFER');
  });

  it('el resumen solo se pide cuando hay préstamo y monto', () => {
    expect(canPreview({ loanId: 'loan-1', amount: 500 })).toBeTrue();
    expect(canPreview({ loanId: '', amount: 500 })).toBeFalse();
    expect(canPreview({ loanId: 'loan-1', amount: 0 })).toBeFalse();
    expect(canPreview({ loanId: 'loan-1', amount: null })).toBeFalse();
  });
});
