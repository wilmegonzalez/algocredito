import { isOverdue, loanOverview, riskLabel } from './loan-overview.logic';
import type { Installment, LoanDetail } from '../models/loans.models';

function installment(overrides: Partial<Installment> = {}): Installment {
  return {
    id: `i${overrides.installmentNumber ?? 1}`,
    installmentNumber: 1,
    dueDate: '2026-07-01',
    principalAmount: 1000,
    interestAmount: 240,
    totalAmount: 1240,
    paidAmount: 0,
    remainingAmount: 1240,
    status: 'PENDING',
    ...overrides
  } as Installment;
}

function loan(installments: Installment[]): LoanDetail {
  return {
    id: 'l1',
    currency: 'DOP',
    operationalDate: '2026-08-17',
    principalRemaining: 9000,
    installments
  } as unknown as LoanDetail;
}

describe('resumen 360° del préstamo', () => {
  it('una cuota vencida es la que pasó de fecha y todavía debe algo', () => {
    const fecha = '2026-08-17';
    expect(isOverdue(installment({ dueDate: '2026-07-01' }), fecha)).toBeTrue();
    // Pagada del todo: no cuenta aunque su fecha pasara.
    expect(isOverdue(
      installment({ dueDate: '2026-07-01', status: 'PAID', remainingAmount: 0 }),
      fecha
    )).toBeFalse();
    // Saldada aunque figure pendiente.
    expect(isOverdue(
      installment({ dueDate: '2026-07-01', remainingAmount: 0 }), fecha
    )).toBeFalse();
    // Todavía no vence.
    expect(isOverdue(installment({ dueDate: '2026-09-01' }), fecha)).toBeFalse();
    // Vence hoy: no está vencida.
    expect(isOverdue(installment({ dueDate: fecha }), fecha)).toBeFalse();
  });

  it('suma la mora y señala el atraso de la cuota más antigua', () => {
    const overview = loanOverview(loan([
      installment({ installmentNumber: 1, dueDate: '2026-06-01' }),
      installment({ installmentNumber: 2, dueDate: '2026-07-01' }),
      installment({ installmentNumber: 3, dueDate: '2026-09-01' })
    ]));

    expect(overview.overdueCount).toBe(2);
    expect(overview.overdueAmount).toBe(2480);
    expect(overview.worstDaysOverdue).toBe(77);
    expect(overview.atRisk).toBeTrue();
  });

  it('sin cuotas vencidas el préstamo está al día', () => {
    const overview = loanOverview(loan([
      installment({ installmentNumber: 1, dueDate: '2026-09-01' })
    ]));

    expect(overview.atRisk).toBeFalse();
    expect(overview.overdueCount).toBe(0);
    expect(overview.overdueAmount).toBe(0);
    expect(riskLabel(overview)).toBe('Al día');
  });

  it('la próxima cuota es la primera pendiente, esté vencida o no', () => {
    const overview = loanOverview(loan([
      installment({ installmentNumber: 1, status: 'PAID', remainingAmount: 0 }),
      installment({ installmentNumber: 2, dueDate: '2026-07-01', remainingAmount: 400 }),
      installment({ installmentNumber: 3, dueDate: '2026-09-01' })
    ]));

    expect(overview.nextDueDate).toBe('2026-07-01');
    expect(overview.nextAmount).toBe(400);
    expect(overview.paidInstallments).toBe(1);
    expect(overview.totalInstallments).toBe(3);
    expect(overview.progressPercent).toBe(33);
  });

  it('un préstamo liquidado no tiene próxima cuota', () => {
    const overview = loanOverview(loan([
      installment({ installmentNumber: 1, status: 'PAID', remainingAmount: 0 })
    ]));

    expect(overview.nextInstallment).toBeNull();
    expect(overview.nextDueDate).toBeNull();
    expect(overview.outstanding).toBe(0);
    expect(overview.progressPercent).toBe(100);
  });

  it('el atraso se dice en palabras, no obliga a contar filas', () => {
    const uno = loanOverview(loan([
      installment({ installmentNumber: 1, dueDate: '2026-08-10' })
    ]));
    expect(riskLabel(uno)).toBe('1 cuota vencida · 7 días de atraso');

    const varias = loanOverview(loan([
      installment({ installmentNumber: 1, dueDate: '2026-06-01' }),
      installment({ installmentNumber: 2, dueDate: '2026-07-01' })
    ]));
    expect(riskLabel(varias)).toContain('2 cuotas vencidas');
  });

  it('un préstamo sin cuotas no rompe el resumen', () => {
    const overview = loanOverview(loan([]));
    expect(overview.progressPercent).toBe(0);
    expect(overview.outstanding).toBe(0);
    expect(overview.atRisk).toBeFalse();
  });
});
