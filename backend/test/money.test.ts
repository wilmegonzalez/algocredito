import assert from 'node:assert/strict';
import test from 'node:test';
import {
  minorToMoneyNumber,
  minorToMoneyText,
  moneyToMinor
} from '../src/shared/money.js';

test('converts PostgreSQL numeric strings without passing through floating point', () => {
  assert.equal(moneyToMinor('999999999999.99'), 99_999_999_999_999n);
  assert.equal(minorToMoneyText(10n), '0.10');
  assert.equal(minorToMoneyText(-101n), '-1.01');
});

test('rounds a JSON number once at the cents boundary', () => {
  assert.equal(moneyToMinor(0.1 + 0.2), 30n);
  assert.equal(minorToMoneyNumber(30n), 0.3);
});

test('rejects non-zero precision beyond cents', () => {
  assert.throws(() => moneyToMinor('10.001'), /más de dos decimales/);
});
