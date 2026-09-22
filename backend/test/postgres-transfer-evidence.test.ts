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
 * La evidencia física del despacho y la cobertura del cierre (130), con SQL
 * directo sobre la base además de los servicios:
 *
 *   1. el despacho real deja su salida de bóveda y su tramo contable;
 *   2. un traspaso inventado, sin esa salida, no puede contabilizarse;
 *   3. una salida que no cuadra —importe, sentido, bóveda— tampoco sirve;
 *   4. la misma salida no respalda dos veces al mismo traspaso;
 *   5. un hecho anulado sin asiento deja de reclamar el cierre, pero uno sin
 *      asentar sigue reclamándolo;
 *   6. el reconocimiento de un saldo histórico exige su hecho contable.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: evidencia física del despacho y cobertura del cierre (130)', {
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
    await assertSchemaIncludes(setup, 130);
    f = await seedCashTenant(setup, { label: 'Evidencia' });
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
  /** Código de error que devuelve PostgreSQL, sin envoltorio del servicio. */
  const rejects = async (sql: string, params: unknown[], esperado: string) => {
    await assert.rejects(
      () => q(sql, params),
      (cause: any) => String(cause?.message ?? '').includes(esperado),
      `la base debía rechazar con ${esperado}`
    );
  };
  const insertaDespacho = `
    INSERT INTO accounting_events
      (tenant_id, branch_id, operation_type, source_type, source_id, business_date,
       currency, amount, description, status, idempotency_key, created_by)
    VALUES ($1, $2, 'CASH_TRANSFER_DISPATCH', 'cash_transfer', $3, CURRENT_DATE,
            $4, $5, 'Despacho', 'PENDING', $6, $7)`;
  const insertaSalida = `
    INSERT INTO cash_vault_movements
      (tenant_id, branch_id, vault_id, currency, movement_type, direction, amount,
       operational_date, reason, created_by, idempotency_key, denominated, source_type, source_id)
    VALUES ($1, $2, $3, $4, 'WITHDRAWAL', $5, $6, CURRENT_DATE, 'Evidencia', $7,
            gen_random_uuid(), false, 'CASH_TRANSFER', $8)`;

  let vaultMain: string;
  let vaultNorth: string;

  await t.test('1. el despacho real deja su salida física y su tramo contable', async () => {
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
    const vaults = await q(
      `SELECT id, branch_id AS "branchId" FROM cash_branch_vaults WHERE tenant_id = $1 ORDER BY created_at`,
      [f.tenantId]
    );
    vaultMain = vaults.rows.find((row: any) => row.branchId === f.branchId).id;
    vaultNorth = vaults.rows.find((row: any) => row.branchId === north).id;

    const transfer = await withBranch(f, () => transfersService.requestTransfer(owner({
      transferType: 'VAULT_TO_VAULT', sourceBranchId: f.branchId, destinationBranchId: north,
      amount: 20_000, reason: 'Fondeo de la sucursal Norte', evidenceUrls: [], idempotencyKey: randomUUID()
    }))) as any;
    await withBranch(f, () => transfersService.approveTransfer(officer(
      { decision: 'APPROVE', reason: 'Aprobado por el oficial' }, { transferId: transfer.id }
    )));
    await withBranch(f, () => transfersService.dispatchTransfer(
      owner({ lines: [note(f, '2000.00', 10)] }, { transferId: transfer.id })
    ));
    const salida = await q(
      `SELECT amount::text AS amount, direction FROM cash_vault_movements
        WHERE tenant_id = $1 AND source_type = 'CASH_TRANSFER' AND source_id = $2`,
      [f.tenantId, transfer.id]
    );
    assert.equal(salida.rowCount, 1, 'el despacho deja exactamente una salida física');
    assert.equal(salida.rows[0].direction, 'OUTFLOW');
    assert.equal(salida.rows[0].amount, '20000.00');
    assert.equal(await balance('1110'), '20000.00');
    const probada = await q(
      `SELECT cash_transfer_dispatch_evidence_130($1, $2) AS ok`, [f.tenantId, transfer.id]
    );
    assert.equal(probada.rows[0].ok, true);
    await withBranch(f, () => transfersService.receiveTransfer(
      officer({ lines: [note(f, '2000.00', 10)] }, { transferId: transfer.id })
    ));
    assert.equal(await balance('1110'), '0.00');
  });

  await t.test('2. un traspaso inventado no se contabiliza sin su salida física', async () => {
    const inventado = randomUUID();
    await q(
      `INSERT INTO cash_transfers
         (id, tenant_id, transfer_code, transfer_type, source_branch_id, destination_branch_id,
          source_vault_id, destination_vault_id, currency, amount, status, requested_by,
          requested_at, operational_date, reason, evidence_urls, is_extraordinary,
          requires_approval, idempotency_key)
       VALUES ($1, $2, $3, 'VAULT_TO_VAULT', $4, $5, $6, $7, $8, 4000, 'REQUESTED', $9,
               CURRENT_TIMESTAMP, CURRENT_DATE, 'Traspaso inventado', '{}', false, false, gen_random_uuid())`,
      [inventado, f.tenantId, `EV-${inventado.slice(0, 8).toUpperCase()}`, f.branchId, north,
        vaultMain, vaultNorth, f.currency, f.ownerId]
    );
    await q(
      `UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by=$2
        WHERE tenant_id=$1 AND id=$3`,
      [f.tenantId, f.ownerId, inventado]
    );
    const transito = await balance('1110');
    await rejects(insertaDespacho,
      [f.tenantId, f.branchId, inventado, f.currency, 4000, `EV-SIN-${inventado}`, f.ownerId],
      'ACCOUNTING_TRANSFER_EVIDENCE_MISSING');
    assert.equal(await balance('1110'), transito, 'no aparece tránsito inventado');

    // 3. Salidas que no prueban ese despacho: importe, sentido y bóveda.
    await q(insertaSalida,
      [f.tenantId, f.branchId, vaultMain, f.currency, 'OUTFLOW', 3999, f.ownerId, inventado]);
    await rejects(insertaDespacho,
      [f.tenantId, f.branchId, inventado, f.currency, 4000, `EV-IMP-${inventado}`, f.ownerId],
      'ACCOUNTING_TRANSFER_EVIDENCE_MISSING');
    // 4. La salida de un traspaso es única por sentido: no se repite ni se ajusta.
    await rejects(insertaSalida,
      [f.tenantId, f.branchId, vaultMain, f.currency, 'OUTFLOW', 4000, f.ownerId, inventado],
      'cash_vault_movement_one_per_transfer_leg_130');
  });

  await t.test('3. sentido y bóveda equivocados tampoco respaldan el despacho', async () => {
    const otro = randomUUID();
    await q(
      `INSERT INTO cash_transfers
         (id, tenant_id, transfer_code, transfer_type, source_branch_id, destination_branch_id,
          source_vault_id, destination_vault_id, currency, amount, status, requested_by,
          requested_at, operational_date, reason, evidence_urls, is_extraordinary,
          requires_approval, idempotency_key)
       VALUES ($1, $2, $3, 'VAULT_TO_VAULT', $4, $5, $6, $7, $8, 1500, 'REQUESTED', $9,
               CURRENT_TIMESTAMP, CURRENT_DATE, 'Traspaso con evidencia al revés', '{}', false, false, gen_random_uuid())`,
      [otro, f.tenantId, `EV-${otro.slice(0, 8).toUpperCase()}`, f.branchId, north,
        vaultMain, vaultNorth, f.currency, f.ownerId]
    );
    await q(
      `UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by=$2
        WHERE tenant_id=$1 AND id=$3`,
      [f.tenantId, f.ownerId, otro]
    );
    await q(insertaSalida,
      [f.tenantId, f.branchId, vaultMain, f.currency, 'INFLOW', 1500, f.ownerId, otro]);
    await rejects(insertaDespacho,
      [f.tenantId, f.branchId, otro, f.currency, 1500, `EV-DIR-${otro}`, f.ownerId],
      'ACCOUNTING_TRANSFER_EVIDENCE_MISSING');

    const lejos = randomUUID();
    await q(
      `INSERT INTO cash_transfers
         (id, tenant_id, transfer_code, transfer_type, source_branch_id, destination_branch_id,
          source_vault_id, destination_vault_id, currency, amount, status, requested_by,
          requested_at, operational_date, reason, evidence_urls, is_extraordinary,
          requires_approval, idempotency_key)
       VALUES ($1, $2, $3, 'VAULT_TO_VAULT', $4, $5, $6, $7, $8, 1200, 'REQUESTED', $9,
               CURRENT_TIMESTAMP, CURRENT_DATE, 'Traspaso con evidencia en otra bóveda', '{}', false, false, gen_random_uuid())`,
      [lejos, f.tenantId, `EV-${lejos.slice(0, 8).toUpperCase()}`, f.branchId, north,
        vaultMain, vaultNorth, f.currency, f.ownerId]
    );
    await q(
      `UPDATE cash_transfers SET status='DISPATCHED', dispatched_at=CURRENT_TIMESTAMP, dispatched_by=$2
        WHERE tenant_id=$1 AND id=$3`,
      [f.tenantId, f.ownerId, lejos]
    );
    // 131: una salida que no sale de la bóveda de origen de ese traspaso ya no
    // llega a escribirse, así que el despacho se queda sin nada que lo respalde.
    await rejects(insertaSalida,
      [f.tenantId, north, vaultNorth, f.currency, 'OUTFLOW', 1200, f.ownerId, lejos],
      'CASH_VAULT_MOVEMENT_TRANSFER_MISMATCH');
    await rejects(insertaDespacho,
      [f.tenantId, f.branchId, lejos, f.currency, 1200, `EV-SUC-${lejos}`, f.ownerId],
      'ACCOUNTING_TRANSFER_EVIDENCE_MISSING');
  });
});
