import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStatement } from '../src/modules/accounts/bank-statement.rules.js';
const head = 'transaction_id,date,currency,amount,reference\n';
const row = 'BANK001,2026-11-11,DOP,100.00,REF-001';
test('statement canonical credits, BOM and CRLF', () => { assert.equal(parseStatement('\uFEFF' + head.replace('\n', '\r\n') + row + '\r\n')[0]?.amount, '100.00'); });
test('statement rejects duplicate stable identities, locale guessing, active content and limits', () => {
    for (const csv of [head + row + '\n' + row, head + row.replace('100.00', '100,00'), head + row.replace('100.00', '-100.00'), head + row.replace('BANK001', '=HYPERLINK'), head + row.replace('2026-11-11', '11/11/2026'), head + row.replace('REF-001', '\u0000'), head + Array.from({ length: 1001 }, (_, i) => row.replace('BANK001', 'B' + i)).join('\n')])
        assert.throws(() => parseStatement(csv));
});
