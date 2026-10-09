import {
  amountForSelection,
  defaultInstallmentSelection,
  expectedSettledInstallments,
  selectableInstallmentCount,
  selectionForAmount
} from './payment-installment-selection';
import type { PaymentDueContext } from '../models/payments.models';

// Cifras reales del contexto del servidor: cuotas de 1,531.32 con su mora.
const due: Pick<PaymentDueContext, 'installments'> = {
  installments: [
    { id: 'i4', installmentNumber: 4, dueDate: '2026-09-21', outstandingAmount: 1531.32, lateFeeAmount: 25.68, settlementAmount: 1557, cumulativeSettlementAmount: 1557 },
    { id: 'i5', installmentNumber: 5, dueDate: '2026-09-28', outstandingAmount: 1531.32, lateFeeAmount: 15.1, settlementAmount: 1546.42, cumulativeSettlementAmount: 3103.42 },
    { id: 'i6', installmentNumber: 6, dueDate: '2026-10-05', outstandingAmount: 1531.32, lateFeeAmount: 4.53, settlementAmount: 1535.85, cumulativeSettlementAmount: 4639.27 }
  ]
};

describe('selección de cuotas al cobrar', () => {
  it('propone la cuota más antigua, no todo lo vencido', () => {
    expect(defaultInstallmentSelection(due)).toEqual({ kind: 'INSTALLMENTS', count: 1 });
    expect(defaultInstallmentSelection({ installments: [] })).toEqual({ kind: 'CUSTOM' });
    expect(selectableInstallmentCount(due)).toBe(3);
  });

  it('usa el importe del servidor, que incluye la mora de cada cuota', () => {
    expect(amountForSelection(due, { kind: 'INSTALLMENTS', count: 1 })).toBe(1557);
    expect(amountForSelection(due, { kind: 'INSTALLMENTS', count: 2 })).toBe(3103.42);
    expect(amountForSelection(due, { kind: 'INSTALLMENTS', count: 3 })).toBe(4639.27);
    expect(amountForSelection(due, { kind: 'INSTALLMENTS', count: 4 })).toBeNull();
    expect(amountForSelection(due, { kind: 'CUSTOM' })).toBeNull();
  });

  it('un monto editado pasa a monto libre salvo que coincida al centavo', () => {
    expect(selectionForAmount(due, 3103.42)).toEqual({ kind: 'INSTALLMENTS', count: 2 });
    expect(selectionForAmount(due, 1531.32)).toEqual({ kind: 'CUSTOM' });
    expect(selectionForAmount(due, 2000)).toEqual({ kind: 'CUSTOM' });
    expect(selectionForAmount(due, null)).toEqual({ kind: 'CUSTOM' });
  });

  it('solo una selección de cuotas promete completar cuotas', () => {
    expect(expectedSettledInstallments({ kind: 'INSTALLMENTS', count: 2 })).toBe(2);
    expect(expectedSettledInstallments({ kind: 'CUSTOM' })).toBeNull();
  });

  it('sin el importe acumulado del servidor no ofrece cuotas ni lo suma', () => {
    const sinAcumulado = {
      installments: due.installments.map(({ cumulativeSettlementAmount: _omit, ...item }) => item)
    } as unknown as Pick<PaymentDueContext, 'installments'>;
    expect(selectableInstallmentCount(sinAcumulado)).toBe(0);
    expect(defaultInstallmentSelection(sinAcumulado)).toEqual({ kind: 'CUSTOM' });
    expect(amountForSelection(sinAcumulado, { kind: 'INSTALLMENTS', count: 1 })).toBeNull();
    expect(selectionForAmount(sinAcumulado, 1557)).toEqual({ kind: 'CUSTOM' });
  });
});
