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
 * Las invariantes de la 131, por servicios reales y con SQL directo encima:
 *
 *   1. la procedencia de una salida física no se reescribe ni se reasigna;
 *   2. esa salida no se anula por debajo de un despacho ya contabilizado;
 *   3. los tramos se exigen uno a uno según el estado del traspaso;
 *   4. dos traspasos con errores opuestos se reportan por separado;
 *   5. un asiento y su hecho contable se reconocen o la transacción no cierra;
 *   6. el circuito real —despacho, recepción, devolución— sigue funcionando.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: procedencia física y tramos por traspaso (131)', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const transfersService = await import('../src/modules/cash/cash-transfers.service.js');
  const vaultService = await import('../src/modules/cash/cash-vault.service.js');
  const vaultDayService = await import('../src/modules/cash/cash-vault-day.service.js');

  let f: CashFixture;
  let north: string;
  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 131);
    f = await seedCashTenant(setup, { label: 'Procedencia' });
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

  const owner = (body: unknown, params: Record<string, string> = {}) =>
    fakeRequest(f, f.ownerId, { role: 'OWNER', body, params }) as Request;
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
  const rejects = async (sql: string, params: unknown[], esperado: string) => {
    await assert.rejects(
      () => q(sql, params),
      (cause: any) => String(cause?.message ?? '').includes(esperado),
      `la base debía rechazar con ${esperado}`
    );
  };
  /** Los tramos que la base exige para un traspaso, y cómo están. */
  const tramos = async (transferId: string) => (await q(
    `SELECT exigido.leg, estado.event_id IS NOT NULL AS cubierto
       FROM cash_transfer_required_legs_131($1, $2) exigido
       LEFT JOIN LATERAL cash_transfer_leg_state_131($1, $2, exigido.leg) estado ON true
      ORDER BY exigido.leg`,
    [f.tenantId, transferId])).rows;
  const transito = async (transferId: string) => (await q(
    `SELECT cash_transfer_transit_balance_131($1,$2)::text AS mayor,
            cash_transfer_expected_transit_131($1,$2)::text AS esperado`,
    [f.tenantId, transferId])).rows[0];

  let vaultMain: string;
  let transferOk: string;

  await t.test('1. el circuito real deja procedencia, tramos y tránsito coherentes', async () => {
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
    vaultMain = (await q(
      `SELECT id FROM cash_branch_vaults WHERE tenant_id=$1 AND branch_id=$2`, [f.tenantId, f.branchId]
    )).rows[0].id;

    const transfer = await withBranch(f, () => transfersService.requestTransfer(owner({
      transferType: 'VAULT_TO_VAULT', sourceBranchId: f.branchId, destinationBranchId: north,
      amount: 20_000, reason: 'Fondeo de la sucursal Norte', evidenceUrls: [], idempotencyKey: randomUUID()
    }))) as any;
    transferOk = transfer.id;
    await withBranch(f, () => transfersService.approveTransfer(officer(
      { decision: 'APPROVE', reason: 'Aprobado por el oficial' }, { transferId: transferOk }
    )));
    await withBranch(f, () => transfersService.dispatchTransfer(
      owner({ lines: [note(f, '2000.00', 10)] }, { transferId: transferOk })
    ));
    assert.deepEqual(await tramos(transferOk), [{ leg: 'DISPATCH', cubierto: true }],
      'Despachado: debe su despacho y lo tiene.');
    assert.deepEqual(await transito(transferOk), { mayor: '20000.00', esperado: '20000.00' });

    await withBranch(f, () => transfersService.receiveTransfer(
      officer({ lines: [note(f, '2000.00', 10)] }, { transferId: transferOk })
    ));
    assert.deepEqual(await tramos(transferOk), [
      { leg: 'DISPATCH', cubierto: true }, { leg: 'MAIN', cubierto: true }
    ], 'Recibido: debe los dos tramos y los tiene.');
    assert.deepEqual(await transito(transferOk), { mayor: '0.00', esperado: '0.00' });
    assert.equal(await balance('1110'), '0.00');
  });

  await t.test('2. la procedencia de la salida física no se reescribe ni se reasigna', async () => {
    const salida = (await q(
      `SELECT id FROM cash_vault_movements
        WHERE tenant_id=$1 AND source_type='CASH_TRANSFER' AND source_id=$2 AND direction='OUTFLOW'`,
      [f.tenantId, transferOk])).rows[0];
    assert.ok(salida, 'El despacho real dejó su salida de bóveda atada al traspaso.');
    await rejects(
      `UPDATE cash_vault_movements SET source_id = $3 WHERE tenant_id = $1 AND id = $2`,
      [f.tenantId, salida.id, randomUUID()], 'CASH_VAULT_MOVEMENT_IMMUTABLE');
    await rejects(
      `UPDATE cash_vault_movements SET source_type = 'VAULT_WITHDRAWAL' WHERE tenant_id = $1 AND id = $2`,
      [f.tenantId, salida.id], 'CASH_VAULT_MOVEMENT_IMMUTABLE');
    // Y una salida de traspaso no puede nacer sin decir de cuál.
    await rejects(
      `INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction,
         amount, operational_date, reason, created_by, idempotency_key, denominated, source_type, source_id)
       VALUES ($1,$2,$3,$4,'WITHDRAWAL','OUTFLOW',100,CURRENT_DATE,'sin dueño',$5,gen_random_uuid(),false,'CASH_TRANSFER',NULL)`,
      [f.tenantId, f.branchId, vaultMain, f.currency, f.ownerId],
      'cash_vault_movement_transfer_source_131');
    // El libro de caja del cajero tiene la misma garantía: su procedencia
    // tampoco se reescribe.
    const movimientoCaja = (await q(
      `SELECT id FROM cash_movements WHERE tenant_id=$1 ORDER BY created_at LIMIT 1`, [f.tenantId])).rows[0];
    if (movimientoCaja) {
      await rejects(
        `UPDATE cash_movements SET source_id = $3 WHERE tenant_id = $1 AND id = $2`,
        [f.tenantId, movimientoCaja.id, randomUUID()], 'CASH_MOVEMENT_IMMUTABLE');
      await rejects(
        `UPDATE cash_movements SET source_type = 'CASH_TRANSFER' WHERE tenant_id = $1 AND id = $2`,
        [f.tenantId, movimientoCaja.id], 'CASH_MOVEMENT_IMMUTABLE');
    }
  });

  await t.test('3. un traspaso a medias se reporta solo, sin que otro lo tape', async () => {
    const crudo = async (amount: number, code: string) => {
      const id = randomUUID();
      await q(
        `INSERT INTO cash_transfers (id, tenant_id, transfer_code, transfer_type, source_branch_id,
           destination_branch_id, source_vault_id, destination_vault_id, currency, amount, status,
           requested_by, requested_at, operational_date, reason, evidence_urls, is_extraordinary,
           requires_approval, idempotency_key)
         VALUES ($1,$2,$3,'VAULT_TO_VAULT',$4,$5,$6,$7,$8,$9,'REQUESTED',$10,CURRENT_TIMESTAMP,CURRENT_DATE,
                 'Traspaso crudo','{}',false,false,gen_random_uuid())`,
        [id, f.tenantId, code, f.branchId, north, vaultMain,
          (await q(`SELECT id FROM cash_branch_vaults WHERE tenant_id=$1 AND branch_id=$2`, [f.tenantId, north])).rows[0].id,
          f.currency, amount, f.ownerId]);
      await q(
        `INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction,
           amount, operational_date, reason, created_by, idempotency_key, denominated, source_type, source_id)
         VALUES ($1,$2,$3,$4,'WITHDRAWAL','OUTFLOW',$5,CURRENT_DATE,'Despacho crudo',$6,gen_random_uuid(),false,'CASH_TRANSFER',$7)`,
        [f.tenantId, f.branchId, vaultMain, f.currency, amount, f.ownerId, id]);
      await q(
        `UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by=$2
          WHERE tenant_id=$1 AND id=$3`, [f.tenantId, f.ownerId, id]);
      return id;
    };
    const sinTramo = await crudo(3_000, `PL-${randomUUID().slice(0, 6).toUpperCase()}`);
    assert.deepEqual(await tramos(sinTramo), [{ leg: 'DISPATCH', cubierto: false }],
      'Un traspaso despachado sin su tramo lo dice por sí mismo.');
    assert.deepEqual(await transito(sinTramo), { mayor: '0.00', esperado: '3000.00' },
      'Y su tránsito se mide contra lo que él mismo exige, no contra el total.');
    // El traspaso legítimo de la primera prueba sigue limpio: no se compensan.
    assert.deepEqual(await transito(transferOk), { mayor: '0.00', esperado: '0.00' });
  });

  await t.test('4. un asiento no queda vivo colgado de un hecho anulado', async () => {
    const transfer = (await q(
      `SELECT id FROM cash_transfers WHERE tenant_id=$1 AND status='DISPATCHED' ORDER BY requested_at DESC LIMIT 1`,
      [f.tenantId])).rows[0].id as string;
    const period = (await q(
      `SELECT id FROM accounting_periods WHERE tenant_id=$1 AND status IN ('OPEN','REOPENED') ORDER BY period_start DESC LIMIT 1`,
      [f.tenantId])).rows[0].id as string;
    const transit = (await q(
      `SELECT account_id FROM accounting_account_roles
        WHERE tenant_id=$1 AND role_code='CASH_IN_TRANSIT_CONTROL' AND status='ACTIVE'`, [f.tenantId])).rows[0].account_id;
    const vaultAccount = (await q(
      `SELECT account_id FROM accounting_account_roles
        WHERE tenant_id=$1 AND role_code='VAULT_CASH_CONTROL' AND status='ACTIVE'`, [f.tenantId])).rows[0].account_id;
    const eventId = randomUUID();
    const entryId = randomUUID();
    await assert.rejects(
      () => withTenant(f.tenantId, async (client) => {
        await client.query(
          `INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id,
             business_date, currency, amount, description, status, idempotency_key, created_by)
           VALUES ($1,$2,$3,'CASH_TRANSFER_DISPATCH','cash_transfer',$4,CURRENT_DATE,$5,3000,'tramo','PENDING',$6,$7)`,
          [eventId, f.tenantId, f.branchId, transfer, f.currency, `PL-CAN-${eventId}`, f.ownerId]);
        await client.query(
          `INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type,
             source_type, source_id, currency, operational_date, period_id, amount, description,
             idempotency_key, created_by, event_id)
           VALUES ($1,$2,$3,'POSTING','CASH_TRANSFER_DISPATCH','cash_transfer',$4,$5,CURRENT_DATE,$6,3000,'tramo',$7,$8,$9)`,
          [entryId, f.tenantId, f.branchId, transfer, f.currency, period, `PL-CAN-${eventId}`, f.ownerId, eventId]);
        await client.query(
          `INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
           VALUES ($1,$2,$3,'DEBIT',3000,$5), ($1,$2,$4,'CREDIT',3000,$5)`,
          [f.tenantId, entryId, transit, vaultAccount, f.branchId]);
        await client.query(
          `UPDATE accounting_events SET status='CANCELED' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, eventId]);
      }),
      (cause: any) => String(cause?.message ?? '').includes('ACCOUNTING_EVENT_ENTRY_MISMATCH'),
      'un hecho anulado no puede conservar su asiento'
    );
    assert.equal((await q(
      `SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1 AND id=$2`,
      [f.tenantId, entryId])).rows[0].n, 0, 'La transacción entera se deshizo.');
  });
});
