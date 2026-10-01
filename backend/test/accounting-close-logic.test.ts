import assert from 'node:assert/strict';
import test from 'node:test';
import {
  balanceOpening,
  blockingChecks,
  closingEntry,
  derivedFingerprint,
  fiscalYearOf,
  fiscalYearRange,
  transferEntry,
  worst,
  type AdoptionLineDraft
} from '../src/modules/accounting-close/accounting-close.logic.js';

test('cierre (144): rango y numeración del ejercicio iguales a la 139', () => {
  assert.deepEqual(fiscalYearRange(2025, 1), { start: '2025-01-01', end: '2025-12-31', transferDate: '2026-01-01' });
  // Ejercicio julio–junio: el 2026 va de 2025-07-01 a 2026-06-30.
  assert.deepEqual(fiscalYearRange(2026, 7), { start: '2025-07-01', end: '2026-06-30', transferDate: '2026-07-01' });
  // Febrero bisiesto como último mes.
  assert.deepEqual(fiscalYearRange(2024, 3), { start: '2023-03-01', end: '2024-02-29', transferDate: '2024-03-01' });
  assert.equal(fiscalYearOf('2025-12-31', 1), 2025);
  assert.equal(fiscalYearOf('2025-06-30', 7), 2025);
  assert.equal(fiscalYearOf('2025-07-01', 7), 2026);
  for (const start of [1, 4, 7, 10]) {
    for (const year of [2024, 2025]) {
      const range = fiscalYearRange(year, start);
      assert.equal(fiscalYearOf(range.start, start), year);
      assert.equal(fiscalYearOf(range.end, start), year);
      assert.equal(fiscalYearOf(range.transferDate, start), year + 1);
    }
  }
});

test('cierre (144): cada cuenta de resultados queda en cero y el neto va a resultado por sucursal', () => {
  const closing = closingEntry([
    { accountId: 'ing', accountType: 'INCOME', branchId: 'b1', balance: -100000n },
    { accountId: 'gas', accountType: 'EXPENSE', branchId: 'b1', balance: 30000n },
    { accountId: 'ing', accountType: 'INCOME', branchId: 'b2', balance: -5000n },
    { accountId: 'gas', accountType: 'EXPENSE', branchId: 'b2', balance: 8000n },
    { accountId: 'cero', accountType: 'EXPENSE', branchId: 'b1', balance: 0n }
  ], 'res');
  assert.equal(closing.income, 105000n);
  assert.equal(closing.expense, 38000n);
  assert.equal(closing.result, 67000n);
  assert.equal(closing.debits, closing.credits);
  assert.equal(closing.resultByBranch.get('b1'), 70000n);
  assert.equal(closing.resultByBranch.get('b2'), -3000n);
  // La cuenta con saldo cero no genera línea.
  assert.ok(!closing.lines.some((line) => line.accountId === 'cero'));
  // Ingreso se debita, gasto se acredita.
  assert.deepEqual(closing.lines.find((line) => line.accountId === 'ing' && line.branchId === 'b1'),
    { accountId: 'ing', branchId: 'b1', direction: 'DEBIT', amountMinor: 100000n });
  assert.deepEqual(closing.lines.filter((line) => line.accountId === 'res'), [
    { accountId: 'res', branchId: 'b1', direction: 'CREDIT', amountMinor: 70000n },
    { accountId: 'res', branchId: 'b2', direction: 'DEBIT', amountMinor: 3000n }
  ]);
  // Cada sucursal cuadra por separado.
  for (const branch of ['b1', 'b2']) {
    const lines = closing.lines.filter((line) => line.branchId === branch);
    const net = lines.reduce((sum, line) => sum + (line.direction === 'DEBIT' ? line.amountMinor : -line.amountMinor), 0n);
    assert.equal(net, 0n, branch);
  }
  const transfer = transferEntry(closing.transfer, 'acum');
  assert.deepEqual(transfer, [
    { accountId: 'res', branchId: 'b1', direction: 'DEBIT', amountMinor: 70000n },
    { accountId: 'acum', branchId: 'b1', direction: 'CREDIT', amountMinor: 70000n },
    { accountId: 'res', branchId: 'b2', direction: 'CREDIT', amountMinor: 3000n },
    { accountId: 'acum', branchId: 'b2', direction: 'DEBIT', amountMinor: 3000n }
  ]);
});

test('cierre (144): un año sin movimiento de resultados no produce líneas', () => {
  const closing = closingEntry([], 'res');
  assert.deepEqual(closing.lines, []);
  assert.equal(closing.result, 0n);
  assert.deepEqual(transferEntry(closing.transfer, 'acum'), []);
});

test('adopción (144): la apertura cuadra contra patrimonio por sucursal y nunca contra ingreso', () => {
  const lines: AdoptionLineDraft[] = [
    { kind: 'LOAN_POSITION', accountId: 'cartera', direction: 'DEBIT', amountMinor: 500000n, branchId: 'b1', loanId: 'l1', component: 'ADOPTION_PRINCIPAL', evidence: 'x' },
    { kind: 'CASH_CUSTODY', accountId: 'caja', direction: 'DEBIT', amountMinor: 20000n, branchId: 'b1', evidence: 'x' },
    // Un sobregiro bancario llega negativo: pasa al lado contrario.
    { kind: 'BANK_STATEMENT', accountId: 'banco', direction: 'DEBIT', amountMinor: -15000n, branchId: 'b2', evidence: 'x' },
    { kind: 'MANUAL', accountId: 'prestamo', direction: 'CREDIT', amountMinor: 100000n, branchId: 'b1', evidence: 'x' },
    { kind: 'MANUAL', accountId: 'nada', direction: 'DEBIT', amountMinor: 0n, branchId: 'b1', evidence: 'x' }
  ];
  const opening = balanceOpening(lines, 'patrimonio');
  assert.equal(opening.debits, opening.credits);
  assert.ok(!opening.lines.some((line) => line.accountId === 'nada'));
  assert.deepEqual(opening.lines.find((line) => line.accountId === 'banco'),
    { kind: 'BANK_STATEMENT', accountId: 'banco', direction: 'CREDIT', amountMinor: 15000n, branchId: 'b2', evidence: 'x' });
  const offsets = opening.lines.filter((line) => line.kind === 'EQUITY_OFFSET');
  assert.deepEqual(offsets.map((line) => [line.branchId, line.direction, line.amountMinor]),
    [['b1', 'CREDIT', 420000n], ['b2', 'DEBIT', 15000n]]);
  assert.ok(offsets.every((line) => line.accountId === 'patrimonio'));
  // La entrada no se muta.
  assert.equal(lines[2]!.amountMinor, -15000n);
});

test('adopción (144): hallazgos bloqueantes por estrategia y huella del subledger', () => {
  const checks = [
    { code: 'ALLOCATION_MISMATCH', count: 2, blocks: ['OPENING_BALANCE_DATE', 'HISTORICAL_REPLAY'] as const, description: '' },
    { code: 'EVENT_COVERAGE', count: 1, blocks: ['HISTORICAL_REPLAY'] as const, description: '' },
    { code: 'OPEN_CASH_SESSIONS', count: 0, blocks: ['OPENING_BALANCE_DATE'] as const, description: '' }
  ].map((check) => ({ ...check, blocks: [...check.blocks] }));
  assert.deepEqual(blockingChecks(checks, 'OPENING_BALANCE_DATE').map((check) => check.code), ['ALLOCATION_MISMATCH']);
  assert.deepEqual(blockingChecks(checks, 'HISTORICAL_REPLAY').map((check) => check.code), ['ALLOCATION_MISMATCH', 'EVENT_COVERAGE']);
  const a = [
    { kind: 'LOAN_POSITION', accountId: 'c', direction: 'DEBIT', amount: '10.00', branchId: 'b', loanId: 'l', component: 'ADOPTION_PRINCIPAL' },
    { kind: 'CASH_CUSTODY', accountId: 'k', direction: 'DEBIT', amount: '5.00', branchId: 'b' },
    { kind: 'MANUAL', accountId: 'm', direction: 'CREDIT', amount: '1.00', branchId: 'b' }
  ];
  // El orden y las líneas declaradas no alteran la huella; un importe distinto sí.
  assert.equal(derivedFingerprint(a), derivedFingerprint([a[2]!, a[1]!, a[0]!]));
  assert.equal(derivedFingerprint(a), derivedFingerprint(a.slice(0, 2)));
  assert.notEqual(derivedFingerprint(a), derivedFingerprint([{ ...a[0]!, amount: '10.01' }, a[1]!]));
  assert.equal(worst(['OK', 'WARNING']), 'WARNING');
  assert.equal(worst(['OK', 'ERROR', 'WARNING']), 'ERROR');
  assert.equal(worst([]), 'OK');
});
