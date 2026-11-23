import type { LoanSimulation } from '../models/loans.models';

export type MonthlyEntryKind = 'income' | 'expenses' | 'obligations';

export interface MonthlyEntry {
  id: number;
  kind: MonthlyEntryKind;
  currency: string;
  amount: number | null;
}

export interface CurrencyAssessment {
  currency: string;
  income: number | null;
  expenses: number | null;
  obligations: number | null;
  available: number | null;
}

/** Solo agrupa cuotas ya calculadas por el servidor. No convierte frecuencias ni monedas. */
export function peakScheduledMonth(schedule: LoanSimulation['schedule']): { month: string; amount: number } | null {
  const months = new Map<string, number>();
  for (const installment of schedule) {
    const month = installment.dueDate.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month) || !validAmount(installment.totalAmount)) return null;
    const cents = (months.get(month) ?? 0) + Math.round(installment.totalAmount * 100);
    if (!Number.isSafeInteger(cents)) return null;
    months.set(month, cents);
  }
  let peak: { month: string; amount: number } | null = null;
  for (const [month, cents] of months) {
    if (!peak || cents / 100 > peak.amount) peak = { month, amount: cents / 100 };
  }
  return peak;
}

export function isCurrencyCode(value: string): boolean {
  return /^[A-Z]{3}$/.test(value.trim().toUpperCase());
}

function validAmount(amount: number | null): amount is number {
  return amount !== null && Number.isFinite(amount) && amount >= 0 && amount <= 1_000_000_000_000
    && Math.round(amount * 100) / 100 === amount;
}

export function assessMonthlyEntries(entries: readonly MonthlyEntry[]) {
  const grouped = new Map<string, MonthlyEntry[]>();
  let incomplete = false;
  for (const entry of entries) {
    const currency = entry.currency.trim().toUpperCase();
    if (!isCurrencyCode(currency)) { incomplete = true; continue; }
    const group = grouped.get(currency) ?? [];
    group.push(entry);
    grouped.set(currency, group);
  }
  const currencies = Array.from(grouped, ([currency, group]): CurrencyAssessment => {
    const total = (kind: MonthlyEntryKind): number | null => {
      const amounts = group.filter(entry => entry.kind === kind).map(entry => entry.amount);
      return amounts.length && amounts.every(validAmount)
        ? amounts.reduce((sum, amount) => sum + Math.round(amount * 100), 0)
        : null;
    };
    const income = total('income');
    const expenses = total('expenses');
    const obligations = total('obligations');
    if (income === null || expenses === null || obligations === null) {
      incomplete = true;
      return { currency, income: income === null ? null : income / 100, expenses: expenses === null ? null : expenses / 100,
        obligations: obligations === null ? null : obligations / 100, available: null };
    }
    return { currency, income: income / 100, expenses: expenses / 100, obligations: obligations / 100,
      available: (income - expenses - obligations) / 100 };
  });
  return { currencies, incomplete };
}

export function compareMonthlyCapacity(budget: CurrencyAssessment | undefined, peakAmount: number) {
  if (!budget || budget.available === null || budget.income === null || budget.obligations === null) return null;
  return {
    remaining: (Math.round(budget.available * 100) - Math.round(peakAmount * 100)) / 100,
    proposedRatio: budget.income > 0 ? peakAmount / budget.income * 100 : null,
    combinedRatio: budget.income > 0 ? (budget.obligations + peakAmount) / budget.income * 100 : null
  };
}
