import assert from 'node:assert/strict';
import test from 'node:test';
import { exactBankSuggestions } from '../src/modules/accounting/integral-bank-matches.rules.js';

const bank = { transactionId: 'BANK', date: '2026-11-30', reference: '12', debit: '1.20', credit: '0.00' };
const line = { id: 'GL', date: bank.date, reference: bank.reference, amount: '-1.20', legacyMatched: false };
const proposal = { id: 'p', action: 'AUTO', proposalId: null, bankIds: [bank.transactionId], ledgerIds: [line.id] };

test('221 propone coincidencia automática unívoca por fecha, referencia contable y monto firmado', () => {
  assert.deepEqual(exactBankSuggestions([bank], [line], []), [{ transactionId: 'BANK', ledgerId: 'GL' }]);
  assert.deepEqual(exactBankSuggestions([bank], [{ ...line, amount: '1.20' }], []), []);
  assert.deepEqual(exactBankSuggestions([bank], [{ ...line, date: '2026-11-29' }], []), []);
  assert.deepEqual(exactBankSuggestions([bank], [{ ...line, reference: '13' }], []), []);
});

test('221 mantiene desambiguación en ambos extremos y respeta reservas y reversos', () => {
  assert.deepEqual(exactBankSuggestions([bank, { ...bank, transactionId: 'OTHER' }], [line], []), []);
  assert.deepEqual(exactBankSuggestions([bank], [line, { ...line, id: 'OTHER' }], []), []);
  assert.deepEqual(exactBankSuggestions([bank], [{ ...line, legacyMatched: true }], []), []);
  assert.deepEqual(exactBankSuggestions([bank], [line], [proposal]), []);
  assert.equal(exactBankSuggestions([bank], [line], [proposal, {
    id: 'r', action: 'REVERSE', proposalId: 'p', bankIds: [], ledgerIds: []
  }]).length, 1);
});
