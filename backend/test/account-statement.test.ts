import assert from 'node:assert/strict';
import test from 'node:test';
import { renderStatementPdf, type StatementSnapshot } from '../src/modules/accounts/account-statement-pdf.js';
import {
  MAX_STATEMENT_PERIOD_DAYS, addMoney, canonicalJson, maskIdentification, movementConcept, movementKind, referencesOf,
  sha256Hex, statementIssueSchema, statementQuerySchema
} from '../src/modules/accounts/account-statement.rules.js';

/** Fase 2D (168): reglas puras y PDF determinista del estado de cuenta. */
function snapshot(movements: number, overrides: Partial<StatementSnapshot> = {}): StatementSnapshot {
  let balance = '1000.00';
  const items = Array.from({ length: movements }, (_, index) => {
    const credit = index % 3 !== 2;
    const amount = `${100 + index}.25`;
    balance = addMoney(balance, credit ? amount : `-${amount}`);
    return { sequence: String(index + 1), operationalDate: '2026-03-15', recordedAt: '2026-03-15 10:30',
      kind: credit ? 'DEPOSIT' : 'WITHDRAWAL', concept: credit ? 'Depósito en efectivo' : 'Retiro en efectivo',
      voucher: `MOV-2026-${String(index + 1).padStart(6, '0')}`, cashOperation: credit ? `CJ-${index}` : `EG-${index}`,
      credit: credit ? amount : null, debit: credit ? null : amount, balanceAfter: balance,
      original: null, reversedBy: null };
  });
  return {
    templateVersion: 'ACCOUNT_STATEMENT_V1', statementId: '00000000-0000-4000-8000-000000000001', statementNumber: 'EDC-2026-000001',
    issuedAt: '2026-04-01T14:00:00Z', issuedAtLocal: '2026-04-01 10:00', timezone: 'America/Santo_Domingo',
    company: { name: 'Financiera Peña', legalName: 'Financiera Peña SRL', taxIdType: 'RNC', taxId: '130862346',
      address: 'Av. Núñez de Cáceres', phone: '8095550000', email: null, logoConfigured: false },
    branch: { name: 'Principal' },
    holder: { name: 'María José Peña', documentType: 'CEDULA', identification: '•••••••1234' },
    account: { id: '00000000-0000-4000-8000-000000000002', number: 'AHO-2026-000001', productName: 'Ahorro a la vista',
      productCode: 'AHO-01', productVersion: 1, currency: 'DOP', status: 'ACTIVE', statusLabel: 'Activa' },
    period: { from: '2026-03-01', to: '2026-03-31' },
    summary: { openingBalance: '1000.00', totalCredits: '0.00', totalDebits: '0.00', closingBalance: balance,
      movementCount: movements, creditCount: 0, debitCount: 0 },
    movements: items, cutoffSequence: movements ? String(movements) : null, notes: ['Nota institucional.'], ...overrides
  };
}

test('estado de cuenta: clasificación de depósitos, retiros y reversos sin duplicar efectos', () => {
  assert.equal(movementKind('CASH_DEPOSIT', 'CREDIT', null), 'DEPOSIT');
  assert.equal(movementKind('CASH_WITHDRAWAL', 'DEBIT', null), 'WITHDRAWAL');
  assert.equal(movementKind('CASH_DEPOSIT', 'DEBIT', 'original'), 'DEPOSIT_REVERSAL');
  assert.equal(movementKind('CASH_WITHDRAWAL', 'CREDIT', 'original'), 'WITHDRAWAL_REVERSAL');
  assert.equal(movementKind('TEST_DEBIT', 'CREDIT', 'original'), 'COMPENSATION');
  assert.equal(movementConcept('DEPOSIT_REVERSAL', 'Depósito en efectivo'), 'Reverso de depósito');
  assert.equal(movementConcept('OTHER', 'Crédito sintético'), 'Crédito sintético');
  assert.deepEqual(referencesOf([{ kind: 'CASH_OPERATION', reference: 'CJ-000001' }, { kind: 'ACCOUNT_VOUCHER', reference: 'MOV-2026-000001' }]),
    { voucher: 'MOV-2026-000001', cashOperation: 'CJ-000001' });
  assert.deepEqual(referencesOf(null), { voucher: null, cashOperation: null });
});

test('estado de cuenta: aritmética exacta, huella canónica e identificación enmascarada', () => {
  assert.equal(addMoney('9999999999999999.99', '0.01'), '10000000000000000.00');
  assert.equal(addMoney('0.10', '0.20', '-0.30'), '0.00');
  assert.equal(addMoney('-5.00', '2.50'), '-2.50');
  assert.equal(canonicalJson({ b: 1, a: { d: null, c: ['x'] } }), canonicalJson({ a: { c: ['x'], d: null }, b: 1 }));
  assert.equal(sha256Hex(canonicalJson({ a: '1.00' })), sha256Hex('{"a":"1.00"}'));
  assert.equal(maskIdentification('00112345678'), '•••••••5678');
  assert.equal(maskIdentification('123'), '••••');
  assert.equal(maskIdentification(null), null);
});

test('estado de cuenta: período válido, sin futuro técnico ni rangos excesivos', () => {
  const key = '6f1d1b3c-6e1c-4b55-9a9e-1f1f1f1f1f1f';
  assert.ok(statementIssueSchema.parse({ from: '2025-12-15', to: '2026-01-15', idempotencyKey: key }));
  assert.ok(statementIssueSchema.parse({ from: '2024-01-01', to: '2024-12-31', idempotencyKey: key }), 'año bisiesto completo');
  assert.throws(() => statementIssueSchema.parse({ from: '2026-01-02', to: '2026-01-01', idempotencyKey: key }), /anterior/);
  assert.throws(() => statementIssueSchema.parse({ from: '2025-01-01', to: '2026-01-02', idempotencyKey: key }),
    new RegExp(String(MAX_STATEMENT_PERIOD_DAYS)));
  assert.throws(() => statementIssueSchema.parse({ from: '2026-01-01', to: '2026-01-31', idempotencyKey: key, type: 'X' }), /Unrecognized/);
  assert.deepEqual(statementQuerySchema.parse({}), { page: 1, pageSize: 25 }, 'sin período: lo propone el servidor con la fecha de la empresa');
  assert.throws(() => statementQuerySchema.parse({ from: '2026-01-01', to: '2026-01-31', tenantId: 'x' }), /Unrecognized/);
  assert.equal(statementQuerySchema.parse({ from: '2026-01-01', to: '2026-01-01', pageSize: '100' }).pageSize, 100);
  assert.throws(() => statementQuerySchema.parse({ from: '2026-01-01', to: '2026-01-01', pageSize: '101' }));
});

test('estado de cuenta PDF: determinista, multipágina, encabezados y pie en cada página, filas completas', () => {
  const big = snapshot(95);
  const first = renderStatementPdf(big), second = renderStatementPdf(JSON.parse(JSON.stringify(big)) as StatementSnapshot);
  assert.equal(sha256Hex(first.pdf), sha256Hex(second.pdf), 'mismo snapshot, mismos bytes');
  assert.ok(first.pages >= 3, `páginas: ${first.pages}`);
  const text = first.pdf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4') && text.trimEnd().endsWith('%%EOF'));
  assert.equal(text.match(/\/Type \/Page /g)?.length, first.pages);
  for (let page = 1; page <= first.pages; page += 1) assert.ok(text.includes(`P\\341gina ${page} de ${first.pages}`), `pie ${page}`);
  assert.equal(text.match(/\(ESTADO DE CUENTA\)/g)?.length, first.pages, 'encabezado institucional en cada página');
  assert.equal(text.match(/\(Referencia\)/g)?.length, first.pages, 'encabezado de tabla en cada página');
  for (const movement of big.movements) {
    assert.equal(text.split(`(${movement.voucher})`).length - 1, 1, `${movement.voucher} aparece una sola vez`);
  }
  // Acentos y eñe en WinAnsi, no sustituidos por «?».
  assert.ok(text.includes('Financiera Pe\\361a') && text.includes('Mar\\355a Jos\\351 Pe\\361a'));
  assert.ok(!text.includes('/CreationDate'), 'sin fecha de creación variable');
  const changed = renderStatementPdf({ ...big, summary: { ...big.summary, closingBalance: '0.01' } });
  assert.notEqual(sha256Hex(changed.pdf), sha256Hex(first.pdf), 'otra cifra, otra huella');
});

test('estado de cuenta PDF: período sin movimientos en una página con su aviso', () => {
  const empty = renderStatementPdf(snapshot(0));
  assert.equal(empty.pages, 1);
  assert.ok(empty.pdf.toString('latin1').includes('(Sin movimientos en el per\\355odo.'));
});
