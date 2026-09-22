import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import {
  fakeRequest, note, seedCashTenant, withBranch, type CashFixture
} from './helpers/cash-fixture.js';

/**
 * Los tramos de un traspaso y el reconocimiento del saldo histórico (129),
 * por servicios reales y con conexiones simultáneas:
 *
 *   1. el circuito real despacho → recepción funciona, deja el tránsito en
 *      cero y no reconoce resultado;
 *   2. dos despachos a la vez producen un solo efecto económico;
 *   3. dos recepciones a la vez, lo mismo;
 *   4. un rechazo devuelto a su origen cierra su tránsito y deja la bóveda
 *      como estaba;
 *   5. dos reconocimientos de saldo histórico a la vez dejan uno solo, por el
 *      importe que dicen los cobros.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: tramos del traspaso y saldo histórico bajo concurrencia (129)', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const transfersService = await import('../src/modules/cash/cash-transfers.service.js');
  const vaultService = await import('../src/modules/cash/cash-vault.service.js');
  const vaultDayService = await import('../src/modules/cash/cash-vault-day.service.js');
  const legacyService = await import('../src/modules/cash/cash-legacy.service.js');

  let f: CashFixture;
  let north: string;
  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 129);
    f = await seedCashTenant(setup, { label: 'Tramos' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    await setup.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
       SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'`,
      [f.tenantId]
    );
    north = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1, 'NORTE', 'Norte', 'ACTIVE', false, 'America/Santo_Domingo', $2, $3) RETURNING id`,
      [f.tenantId, f.ownerId, f.currency]
    )).rows[0].id;
    f.branchContext = {
      ...f.branchContext,
      allowedBranchIds: [f.branchId, north],
      branches: [...f.branchContext.branches, { id: north, code: 'NORTE', name: 'Norte', isMain: false, isPrimary: false }]
    };
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, f.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[f.ownerId, f.officerId, f.cashierId]]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const owner = (body: unknown, params: Record<string, string> = {}, query: Record<string, unknown> = {}) => {
    const request = fakeRequest(f, f.ownerId, { role: 'OWNER', body, params }) as any;
    request.query = query;
    return request as Request;
  };
  const officer = (body: unknown, params: Record<string, string> = {}) =>
    fakeRequest(f, f.officerId, {
      permissions: ['cash.view', 'cash.transfers.approve', 'cash.transfers.receive', 'cash.vault.manage'],
      body, params
    }) as Request;
  const q = (sql: string, params: unknown[] = []) =>
    withTenant(f.tenantId, (client) => client.query(sql, params));
  const balance = async (code: string) => (await q(
    `SELECT coalesce(sum(CASE WHEN linea.direction='DEBIT' THEN linea.amount ELSE -linea.amount END), 0)::numeric(18,2)::text AS saldo
       FROM accounting_journal_lines linea
       JOIN accounting_journal_entries asiento ON asiento.id = linea.entry_id AND asiento.tenant_id = linea.tenant_id
       JOIN accounting_chart_of_accounts cuenta ON cuenta.id = linea.account_id
      WHERE linea.tenant_id = $1 AND cuenta.code = $2 AND asiento.entry_kind = 'POSTING'`,
    [f.tenantId, code])).rows[0].saldo as string;
  const legs = async (transferId: string) => (await q(
    `SELECT operation_type AS "operationType", count(*)::int AS n
       FROM accounting_journal_entries
      WHERE tenant_id = $1 AND source_type = 'cash_transfer' AND source_id = $2
      GROUP BY operation_type ORDER BY 1`, [f.tenantId, transferId])).rows;
  const profitAndLoss = async () => (await q(
    `SELECT count(*)::int AS n FROM accounting_journal_lines linea
       JOIN accounting_chart_of_accounts cuenta ON cuenta.id = linea.account_id
      WHERE linea.tenant_id = $1 AND cuenta.account_type IN ('INCOME', 'EXPENSE')`,
    [f.tenantId])).rows[0].n as number;

  async function newTransfer(amount: number) {
    const transfer = await withBranch(f, () => transfersService.requestTransfer(owner({
      transferType: 'VAULT_TO_VAULT', sourceBranchId: f.branchId, destinationBranchId: north,
      amount, reason: 'Fondeo de la sucursal Norte', evidenceUrls: [], idempotencyKey: randomUUID()
    }))) as any;
    await withBranch(f, () => transfersService.approveTransfer(officer(
      { decision: 'APPROVE', reason: 'Aprobado por el oficial' }, { transferId: transfer.id }
    )));
    return transfer.id as string;
  }

  await t.test('1. despacho y recepción reales: un tramo cada uno, tránsito a cero, sin resultado', async () => {
    await withBranch(f, () => vaultDayService.openVaultDay(owner({
      branchId: f.branchId, currency: f.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID()
    })));
    await withBranch(f, () => vaultDayService.openVaultDay(owner({
      branchId: north, currency: f.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID()
    })));
    await withBranch(f, () => vaultService.fundVault(owner({
      branchId: f.branchId, currency: f.currency, amount: 200_000,
      lines: [note(f, '2000.00', 100)], reason: 'Fondeo', idempotencyKey: randomUUID()
    })));
    const transferId = await newTransfer(20_000);
    await withBranch(f, () => transfersService.dispatchTransfer(owner({ lines: [note(f, '2000.00', 10)] }, { transferId })));
    assert.equal(await balance('1110'), '20000.00', 'Despachado: el dinero vive en el tránsito.');
    const received = await withBranch(f, () => transfersService.receiveTransfer(officer({ lines: [note(f, '2000.00', 10)] }, { transferId }))) as any;
    assert.equal(received.accepted, true);
    assert.equal(await balance('1110'), '0.00', 'Recibido: el tránsito vuelve a cero.');
    assert.deepEqual(await legs(transferId), [
      { operationType: 'CASH_TRANSFER_DISPATCH', n: 1 },
      { operationType: 'CASH_TRANSFER_RECEIPT', n: 1 }
    ]);
    assert.equal(await profitAndLoss(), 0);
  });

  await t.test('2. dos despachos a la vez: un solo efecto económico', async () => {
    const transferId = await newTransfer(6_000);
    const intento = () => withBranch(f, () => transfersService.dispatchTransfer(owner({ lines: [note(f, '2000.00', 3)] }, { transferId })));
    const [uno, otro] = await Promise.allSettled([intento(), intento()]);
    assert.equal([uno, otro].filter((r) => r.status === 'fulfilled').length, 1, 'solo uno despacha');
    assert.deepEqual(await legs(transferId), [{ operationType: 'CASH_TRANSFER_DISPATCH', n: 1 }]);
    assert.equal(await balance('1110'), '6000.00');
  });

  await t.test('3. dos recepciones a la vez: un solo efecto económico', async () => {
    const transferId = (await q(
      `SELECT id FROM cash_transfers WHERE tenant_id=$1 AND status='DISPATCHED' ORDER BY dispatched_at DESC LIMIT 1`,
      [f.tenantId])).rows[0].id as string;
    const intento = () => withBranch(f, () => transfersService.receiveTransfer(officer({ lines: [note(f, '2000.00', 3)] }, { transferId })));
    const [uno, otro] = await Promise.allSettled([intento(), intento()]);
    const aceptadas = [uno, otro].filter((r) => r.status === 'fulfilled' && (r.value as any)?.accepted === true);
    assert.equal(aceptadas.length, 1, 'solo una recepción');
    assert.deepEqual(await legs(transferId), [
      { operationType: 'CASH_TRANSFER_DISPATCH', n: 1 },
      { operationType: 'CASH_TRANSFER_RECEIPT', n: 1 }
    ]);
    assert.equal(await balance('1110'), '0.00');
    assert.equal(await profitAndLoss(), 0);
  });

  await t.test('4. rechazado y devuelto: el tránsito se cierra y la bóveda vuelve a su saldo', async () => {
    const antes = await balance('1100');
    const transferId = await newTransfer(4_000);
    await withBranch(f, () => transfersService.dispatchTransfer(owner({ lines: [note(f, '2000.00', 2)] }, { transferId })));
    assert.equal(await balance('1110'), '4000.00');
    const rechazo = await withBranch(f, () => transfersService.receiveTransfer(officer({ lines: [note(f, '2000.00', 1)] }, { transferId }))) as any;
    assert.equal(rechazo.accepted, false);
    assert.equal(await balance('1110'), '4000.00', 'Rechazado, el dinero sigue en tránsito.');
    const devuelto = await withBranch(f, () => transfersService.reverseTransfer(officer(
      { reason: 'Vuelve a la bóveda de origen', idempotencyKey: randomUUID() }, { transferId }
    ))) as any;
    assert.equal(devuelto.returnedToSender, true);
    assert.equal(await balance('1110'), '0.00', 'Devuelto, el tránsito queda en cero.');
    assert.equal(await balance('1100'), antes, 'La bóveda recupera su saldo.');
    assert.equal(await profitAndLoss(), 0);
  });

  await t.test('5. dos reconocimientos de saldo histórico a la vez: uno solo y por su importe', async () => {
    const clientId = randomUUID();
    const loanId = randomUUID();
    const paymentId = randomUUID();
    const eventId = randomUUID();
    const entryId = randomUUID();
    const period = (await q(
      `SELECT id FROM accounting_periods WHERE tenant_id=$1 ORDER BY period_start DESC LIMIT 1`, [f.tenantId])).rows[0].id;
    const cashier = (await q(`SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='1105'`, [f.tenantId])).rows[0].id;
    const receivable = (await q(`SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='1200'`, [f.tenantId])).rows[0].id;
    await withTenant(f.tenantId, async (client) => {
      await client.query(
        `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
           approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,'Ana','Reyes','8095550130',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
        [clientId, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]);
      await client.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
           installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date,
           total_interest, total_payable, status, created_by, policy_version_id, policy_snapshot, product_snapshot,
           origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,'DOP',9000,12,2,'MONTHLY',CURRENT_DATE,CURRENT_DATE+30,CURRENT_DATE+30,0,9000,'ACTIVE',$5,$6,'{}','{}',$7,$7)`,
        [loanId, f.tenantId, clientId, `LG-${paymentId.slice(0, 6)}`, f.ownerId, f.policyVersionId, f.branchId]);
      await client.query(
        `INSERT INTO payments (id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method,
           payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by,
           collection_branch_id, collection_branch_source, payment_channel, cash_link_status, synchronized_at)
         VALUES ($1,$2,$3,$4,'DOP',900,CURRENT_TIMESTAMP,'CASH','INSTALLMENT',$5,'CONFIRMED',CURRENT_DATE,9000,8100,$5,$6,
           'LOAN_SERVICING_BRANCH','IN_PERSON','DIRECT_BYPASS',CURRENT_TIMESTAMP)`,
        [paymentId, f.tenantId, loanId, `LG-${paymentId.slice(0, 8)}`, f.ownerId, f.branchId]);
      await client.query(
        `INSERT INTO payment_allocations (tenant_id, payment_id, installment_number_snapshot, amount,
           principal_amount, interest_amount, late_fee_amount, charges_amount, other_amount)
         VALUES ($1,$2,1,900,900,0,0,0,0)`, [f.tenantId, paymentId]);
      await client.query(
        `INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id,
           business_date, currency, amount, description, status, idempotency_key, created_by)
         VALUES ($1,$2,$3,'LOAN_PAYMENT','payment',$4,CURRENT_DATE,'DOP',900,'Cobro sin jornada','PENDING',$5,$6)`,
        [eventId, f.tenantId, f.branchId, paymentId, `LOAN_PAYMENT:payment:${paymentId}`, f.ownerId]);
      await client.query(
        `INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type,
           source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
         VALUES ($1,$2,$3,'POSTING','LOAN_PAYMENT','payment',$4,'DOP',CURRENT_DATE,$5,900,'Cobro sin jornada',$6,$7,$8)`,
        [entryId, f.tenantId, f.branchId, paymentId, period, `LOAN_PAYMENT:payment:${paymentId}`, f.ownerId, eventId]);
      await client.query(
        `INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
         VALUES ($1,$2,$3,'DEBIT',900,$5), ($1,$2,$4,'CREDIT',900,$5)`,
        [f.tenantId, entryId, cashier, receivable, f.branchId]);
      await client.query(
        `UPDATE accounting_events SET status='POSTED', journal_entry_id=$2, posted_at=now() WHERE id=$1`,
        [eventId, entryId]);
    });

    const intento = () => withBranch(f, () => legacyService.postLegacyCashRegularization(owner({
      branchId: f.branchId, currency: f.currency, custody: 'CASHIER',
      reason: 'Reconocimiento del efectivo sin jornada'
    })));
    const [uno, otro] = await Promise.allSettled([intento(), intento()]);
    assert.equal([uno, otro].filter((r) => r.status === 'fulfilled').length, 1, 'un solo reconocimiento');
    const filas = (await q(
      `SELECT count(*)::int AS n, coalesce(sum(amount), 0)::numeric(18,2)::text AS total
         FROM cash_legacy_regularizations WHERE tenant_id=$1`, [f.tenantId])).rows[0];
    assert.deepEqual([filas.n, filas.total], [1, '900.00']);
    assert.equal(await balance('1195'), '900.00');
    assert.equal(await profitAndLoss(), 0);
  });
});
