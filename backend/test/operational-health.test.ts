import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateOperationalStatus } from '../src/modules/internal-platform/operational-health.service.js';

test('salud general cae solo por componentes críticos', () => {
  assert.equal(aggregateOperationalStatus(['UP', 'UP'], ['UP']), 'UP');
  assert.equal(aggregateOperationalStatus(['UP', 'UP'], ['DOWN']), 'DEGRADED');
  assert.equal(aggregateOperationalStatus(['UP', 'UP'], ['UNKNOWN']), 'DEGRADED');
  assert.equal(aggregateOperationalStatus(['UP', 'DOWN'], ['UP']), 'DOWN');
});
