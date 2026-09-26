import {
  accountingPeriodStatusLabel,
  centsText,
  feeTreatmentLabel,
  manualLinesProblem,
  manualLinesTotals,
  newManualLine,
  toCents,
  trialBalanceTree
} from './accounting-ledger.logic';
import type { AccountingTrialBalanceNode } from '../models/accounting.models';

const node = (accountId: string, code: string, parentId: string | null, isGroup: boolean): AccountingTrialBalanceNode => ({
  accountId, accountCode: code, accountName: code, accountType: 'ASSET', normalBalance: 'DEBIT', parentId,
  level: code.length, isGroup, currency: 'DOP', openingBalance: '0.00', periodDebits: '10.00', periodCredits: '0.00',
  closingBalance: '10.00', closingDebit: '10.00', closingCredit: '0.00'
});

describe('Diario general: cálculo de presentación', () => {
  it('convierte montos a centavos exactos sin coma flotante', () => {
    expect(toCents('1500')).toBe(150000);
    expect(toCents('0.1')).toBe(10);
    expect(toCents('12,5')).toBe(1250);
    expect(toCents('abc')).toBe(0);
    expect(centsText(-1234)).toBe('-12.34');
  });

  it('dice si el borrador cuadra y cuánto falta', () => {
    const lines = [{ ...newManualLine(), accountId: 'a', debit: '100.10' }, { ...newManualLine(), accountId: 'b', credit: '100.1' }];
    expect(manualLinesTotals(lines)).toEqual({ debit: '100.10', credit: '100.10', difference: '0.00', balanced: true });
    expect(manualLinesTotals([{ ...lines[0]! }, { ...lines[1]!, credit: '90' }]).balanced).toBeFalse();
  });

  it('exige dos líneas, cuenta y un solo lado por línea', () => {
    expect(manualLinesProblem([newManualLine()])).toContain('dos líneas');
    expect(manualLinesProblem([newManualLine(), newManualLine()])).toContain('no tiene cuenta');
    expect(manualLinesProblem([
      { ...newManualLine(), accountId: 'a', debit: '5', credit: '5' }, { ...newManualLine(), accountId: 'b', credit: '5' }
    ])).toContain('no ambos');
    expect(manualLinesProblem([
      { ...newManualLine(), accountId: 'a', debit: '5' }, { ...newManualLine(), accountId: 'b', credit: '5' }
    ])).toBeNull();
  });

  it('arma el balance como árbol plegable', () => {
    const nodes = [node('1', '1', null, true), node('12', '12', '1', true), node('1210', '1210', '12', false)];
    expect(trialBalanceTree(nodes, new Set(), 'DOP').map((row) => [row.node.accountCode, row.depth])).toEqual([
      ['1', 0], ['12', 1], ['1210', 2]
    ]);
    const collapsed = trialBalanceTree(nodes, new Set(['12']), 'DOP');
    expect(collapsed.map((row) => row.node.accountCode)).toEqual(['1', '12']);
    expect(collapsed[1]!.collapsed).toBeTrue();
  });

  it('nombra estados y tratamientos en español', () => {
    expect(accountingPeriodStatusLabel('SOFT_CLOSED')).toBe('Cierre blando');
    expect(feeTreatmentLabel('EFFECTIVE_INTEREST')).toContain('interés efectivo');
  });
});
