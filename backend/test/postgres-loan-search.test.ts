import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { NextFunction, Request, Response } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';

/**
 * Cómo encuentra el cajero el préstamo al cobrar (`GET /loans?q=`): por
 * nombre sin distinguir acentos, por cédula, por teléfono (dígitos), por
 * número de préstamo y por el recibo de un pago anterior. Y lo que no
 * encuentra: otra empresa, y un teléfono con menos de cuatro dígitos.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: búsqueda de préstamos para cobrar', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const loans = await import('../src/modules/loans/loans.service.js');

  let a: CashFixture;
  let b: CashFixture;
  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 132);
    a = await seedCashTenant(setup, { label: 'Buscar' });
    b = await seedCashTenant(setup, { label: 'BuscarVecina' });
  } finally {
    setup.release();
  }
  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [a, b]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[a, b].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId])]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const clientId = randomUUID();
  const loanId = randomUUID();
  const paymentId = randomUUID();
  await withTenant(a.tenantId, async (client) => {
    await client.query(
      `INSERT INTO clients (id, tenant_id, first_name, last_name, document_number, phone, created_by, reviewed_by, reviewed_at,
         approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,'José','Núñez','00112345678','(809) 555-0199',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
      [clientId, a.tenantId, a.ownerId, a.policyVersionId, a.branchId]
    );
    await client.query(
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
         installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date,
         total_interest, total_payable, status, created_by, policy_version_id, policy_snapshot, product_snapshot,
         origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,$3,'PR-000123','DOP',9000,12,2,'MONTHLY',CURRENT_DATE,CURRENT_DATE+30,CURRENT_DATE+30,0,9000,'DISBURSED',$4,$5,'{}','{}',$6,$6)`,
      [loanId, a.tenantId, clientId, a.ownerId, a.policyVersionId, a.branchId]
    );
    await client.query(
      `INSERT INTO payments (id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method,
         payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by,
         collection_branch_id, collection_branch_source, payment_channel, cash_link_status, synchronized_at)
       VALUES ($1,$2,$3,'REC-000400','DOP',1000,CURRENT_TIMESTAMP,'CASH','INSTALLMENT',$4,'CONFIRMED',CURRENT_DATE,9000,8000,$4,$5,
         'LOAN_SERVICING_BRANCH','IN_PERSON','DIRECT_BYPASS',CURRENT_TIMESTAMP)`,
      [paymentId, a.tenantId, loanId, a.ownerId, a.branchId]
    );
  });

  async function search(fixture: CashFixture, q: string): Promise<string[]> {
    let body: any = null;
    const res = { json: (value: unknown) => { body = value; }, status() { return this; } } as unknown as Response;
    const req = { ...(fakeRequest(fixture, fixture.ownerId, { role: 'OWNER',
      permissions: ['loans.view', 'clients.view', 'clients.scope.legacy', 'clients.sensitive.view'] }) as object),
      query: { q, status: 'DISBURSED' } } as unknown as Request;
    await withBranch(fixture, () => loans.getLoans(req, res, ((error: unknown) => { throw error; }) as NextFunction));
    return (body?.items ?? []).map((item: any) => item.loanNumber);
  }

  assert.deepEqual(await search(a, 'jose nunez'), ['PR-000123'], 'nombre sin acentos');
  assert.deepEqual(await search(a, 'NÚÑEZ'), ['PR-000123'], 'nombre con acentos y mayúsculas');
  assert.deepEqual(await search(a, '00112345678'), ['PR-000123'], 'cédula');
  assert.deepEqual(await search(a, '809-555-0199'), ['PR-000123'], 'teléfono con guiones');
  assert.deepEqual(await search(a, '5550199'), ['PR-000123'], 'teléfono parcial');
  assert.deepEqual(await search(a, 'pr-000123'), ['PR-000123'], 'número de préstamo en minúsculas');
  assert.deepEqual(await search(a, 'rec-000400'), ['PR-000123'], 'recibo de un pago anterior');
  assert.deepEqual(await search(a, '019'), [], 'menos de cuatro dígitos no busca por teléfono');
  assert.deepEqual(await search(a, 'nadie'), []);
  assert.deepEqual(await search(b, 'nunez'), [], 'otra empresa no ve el préstamo');
  assert.deepEqual(await search(b, 'rec-000400'), [], 'ni por el recibo');
});
