import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { assertTypeOpenable } from '../src/modules/accounts/account-gates.js';

const tenantId = '00000000-0000-4000-8000-000000000001';

function database(allowed: boolean, isAvailable = true) {
  const queries: string[] = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      queries.push(sql);
      if (sql.includes('FROM account_product_types')) {
        return { rows: [{ code: params[0], regulatoryClass: 'DEPOSIT_TAKING', isAvailable }] };
      }
      assert.match(sql, /public\.account_operational_class_authorized_234/);
      assert.deepEqual(params, [tenantId, 'DEPOSIT_TAKING']);
      return { rows: [{ allowed }] };
    }
  } as unknown as PoolClient;
  return { client, queries };
}

test('ordinary savings opening requires no platform declaration or approval', async () => {
  const { client, queries } = database(true);
  assert.equal((await assertTypeOpenable(client, tenantId, 'SAVINGS_DEMAND')).code, 'SAVINGS_DEMAND');
  assert.equal(queries.length, 2);
});

test('an institutional stop still prevents opening', async () => {
  await assert.rejects(assertTypeOpenable(database(false).client, tenantId, 'SAVINGS_DEMAND'), {
    code: 'ACCOUNT_AUTHORIZATION_REQUIRED'
  });
});

test('eligibility for savings does not enable reserved products in the same class', async () => {
  const { client, queries } = database(true, false);
  await assert.rejects(assertTypeOpenable(client, tenantId, 'TERM_DEPOSIT'), {
    code: 'ACCOUNT_PRODUCT_TYPE_UNAVAILABLE'
  });
  assert.equal(queries.length, 1);
});
