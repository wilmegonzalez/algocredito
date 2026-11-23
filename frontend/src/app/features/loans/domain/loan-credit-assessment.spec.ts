import { assessMonthlyEntries, compareMonthlyCapacity, peakScheduledMonth } from './loan-credit-assessment';
import type { MonthlyEntry } from './loan-credit-assessment';
import type { LoanSimulation } from '../models/loans.models';

function entry(kind: MonthlyEntry['kind'], amount: number | null, currency = 'DOP'): MonthlyEntry {
  return { id: 0, kind, amount, currency };
}

function installment(dueDate: string, totalAmount: number): LoanSimulation['schedule'][number] {
  return { dueDate, totalAmount, installmentNumber: 1, principalAmount: 0, interestAmount: 0 };
}

describe('evaluación crediticia declarada', () => {
  it('agrupa partidas y obligaciones de la misma moneda sin compensarlas con otra', () => {
    const report = assessMonthlyEntries([
      entry('income', 4000), entry('income', 1000, 'dop'),
      entry('expenses', 3000), entry('obligations', 600), entry('obligations', 400),
      entry('income', 6000, 'USD'), entry('expenses', 0, 'USD'), entry('obligations', 0, 'USD')
    ]);
    expect(report.incomplete).toBeFalse();
    expect(report.currencies).toEqual([
      { currency: 'DOP', income: 5000, expenses: 3000, obligations: 1000, available: 1000 },
      { currency: 'USD', income: 6000, expenses: 0, obligations: 0, available: 6000 }
    ]);
    expect(compareMonthlyCapacity(report.currencies[0], 1200)).toEqual({
      remaining: -200, proposedRatio: 24, combinedRatio: 44
    });
  });

  it('distingue datos faltantes, moneda incompleta y precisión incorrecta de cero explícito', () => {
    for (const entries of [
      [entry('income', null), entry('expenses', 0), entry('obligations', 0)],
      [entry('income', 0), entry('expenses', 0), entry('obligations', 0, 'U')],
      [entry('income', 1.234), entry('expenses', 0), entry('obligations', 0)]
    ]) {
      const report = assessMonthlyEntries(entries);
      expect(report.incomplete).toBeTrue();
      expect(compareMonthlyCapacity(report.currencies[0], 1)).toBeNull();
    }
    const report = assessMonthlyEntries([entry('income', 0), entry('expenses', 0), entry('obligations', 0)]);
    expect(report.incomplete).toBeFalse();
    expect(compareMonthlyCapacity(report.currencies[0], 1)).toEqual({
      remaining: -1, proposedRatio: null, combinedRatio: null
    });
  });

  it('usa el mes con mayor suma de cuotas reales del cronograma, incluidas las diferencias de la primera cuota', () => {
    const peak = peakScheduledMonth([
      installment('2026-01-19', 100.05), installment('2026-01-26', 80.05),
      installment('2026-02-02', 60), installment('2026-02-09', 60),
      installment('2026-02-16', 60), installment('2026-02-23', 60)
    ]);
    expect(peak).toEqual({ month: '2026-02', amount: 240 });
    expect(peakScheduledMonth([])).toBeNull();
    expect(peakScheduledMonth([installment('2026-01-19', 100.05), installment('2026-01-26', 80.05)]))
      .toEqual({ month: '2026-01', amount: 180.10 });
  });
});
