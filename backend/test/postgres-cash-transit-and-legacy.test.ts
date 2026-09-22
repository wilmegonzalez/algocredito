import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import {
  fakeRequest, note, seedCashTenant, withBranch, type CashFixture
} from './helpers/cash-fixture.js';

/**
 * Efectivo en tránsito y efectivo histórico (128), por servicios reales
 * contra PostgreSQL con el rol de la aplicación:
 *
 *   1. el efectivo de los cobros anteriores al módulo de Caja se detecta,
 *      bloquea el cierre y se resuelve por su trámite administrativo;
 *   2. repetir el trámite no duplica nada;
 *   3. un cobro en efectivo normal posterior sigue conciliando contra los
 *      billetes de verdad;
 *   4. un traspaso despachado y todavía no recibido es tránsito, no
 *      descuadre, y no impide cerrar por conciliación;
 *   5. recibido, el tránsito vuelve a cero y el destino cuadra;
 *   6. repetir despacho o recepción deja un solo efecto económico;
 *   7. un tránsito que no corresponde a ningún traspaso en curso sí bloquea;
 *   8. una empresa no ve ni regulariza el efectivo histórico ni el tránsito
 *      de otra.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: efectivo en tránsito y efectivo histórico (128)', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const accountingService = await import('../src/modules/accounting/accounting.service.js');
  const legacyService = await import('../src/modules/cash/cash-legacy.service.js');
  const transfersService = await import('../src/modules/cash/cash-transfers.service.js');
  const vaultService = await import('../src/modules/cash/cash-vault.service.js');
  const vaultDayService = await import('../src/modules/cash/cash-vault-day.service.js');

  let a: CashFixture;   // efectivo histórico
  let b: CashFixture;   // traspasos en tránsito
  let north: string;

  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 128);
    a = await seedCashTenant(setup, { label: 'Historico' });
    b = await seedCashTenant(setup, { label: 'Transito' });
    for (const fixture of [a, b]) {
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenantId]);
      await setup.query(
        `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
         SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'`,
        [fixture.tenantId]
      );
    }
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [b.tenantId]);
    north = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1, 'NORTE', 'Norte', 'ACTIVE', false, 'America/Santo_Domingo', $2, $3) RETURNING id`,
      [b.tenantId, b.ownerId, b.currency]
    )).rows[0].id;
    b.branchContext = {
      ...b.branchContext,
      allowedBranchIds: [b.branchId, north],
      branches: [...b.branchContext.branches, { id: north, code: 'NORTE', name: 'Norte', isMain: false, isPrimary: false }]
    };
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

  // --- Utilidades ----------------------------------------------------------
  const owner = (fixture: CashFixture, body: unknown, params: Record<string, string> = {}, query: Record<string, unknown> = {}) => {
    const request = fakeRequest(fixture, fixture.ownerId, { role: 'OWNER', body, params }) as any;
    request.query = query;
    return request as Request;
  };
  const officer = (fixture: CashFixture, body: unknown, params: Record<string, string> = {}) =>
    fakeRequest(fixture, fixture.officerId, {
      permissions: ['cash.view', 'cash.transfers.approve', 'cash.transfers.receive', 'cash.vault.manage'],
      body, params
    }) as Request;
  const q = (fixture: CashFixture, sql: string, params: unknown[] = []) =>
    withTenant(fixture.tenantId, (client) => client.query(sql, params));
  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' });
  const monthStart = () => `${today().slice(0, 7)}-01`;
  const accountId = async (fixture: CashFixture, code: string) =>
    (await q(fixture, `SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2`, [fixture.tenantId, code])).rows[0].id as string;
  const balance = async (fixture: CashFixture, code: string) =>
    (await q(fixture,
      `SELECT coalesce(sum(CASE WHEN linea.direction='DEBIT' THEN linea.amount ELSE -linea.amount END), 0)::numeric(18,2)::text AS saldo
         FROM accounting_journal_lines linea
         JOIN accounting_journal_entries asiento ON asiento.id = linea.entry_id AND asiento.tenant_id = linea.tenant_id
         JOIN accounting_chart_of_accounts cuenta ON cuenta.id = linea.account_id
        WHERE linea.tenant_id = $1 AND cuenta.code = $2 AND asiento.entry_kind = 'POSTING'`,
      [fixture.tenantId, code])).rows[0].saldo as string;
  const cashReconciliation = (fixture: CashFixture) =>
    withBranch(fixture, () => accountingService.cashReconciliation(owner(fixture, {}, {}, {}))) as Promise<any>;
  const preflight = async (fixture: CashFixture) => {
    const period = (await q(fixture,
      `SELECT id FROM accounting_periods WHERE tenant_id=$1 AND period_start=$2::date`,
      [fixture.tenantId, monthStart()])).rows[0];
    return withBranch(fixture, () => accountingService.periodPreflight(owner(fixture, {}, { periodId: period.id }))) as Promise<any>;
  };
  const codes = (check: any) => check.blockers.map((blocker: any) => blocker.code).sort();
  const legacyPending = (fixture: CashFixture) =>
    withBranch(fixture, () => legacyService.getLegacyCashPending(owner(fixture, {}, {}, {}))) as Promise<any>;
  const regularize = (fixture: CashFixture, body: Record<string, unknown>) =>
    withBranch(fixture, () => legacyService.postLegacyCashRegularization(owner(fixture, body))) as Promise<any>;
  const fails = async (promise: Promise<unknown>, code: string) => {
    let raised: any;
    try { await promise; } catch (error) { raised = error; }
    assert.ok(raised, `esperaba un rechazo con ${code}`);
    const message = `${raised?.code ?? ''} ${raised?.message ?? ''} ${raised?.constraint ?? ''}`;
    assert.ok(message.includes(code), `esperaba ${code} y llegó: ${message}`);
    return raised;
  };

  /** Un cobro en efectivo de los de antes del módulo de Caja. */
  async function seedLegacyCashPayment(fixture: CashFixture, amount: number) {
    const clientId = randomUUID();
    const loanId = randomUUID();
    const paymentId = randomUUID();
    const entryId = randomUUID();
    const eventId = randomUUID();
    const period = (await q(fixture,
      `SELECT id FROM accounting_periods WHERE tenant_id=$1 AND period_start=$2::date`,
      [fixture.tenantId, monthStart()])).rows[0];
    const cashier = await accountId(fixture, '1105');
    const receivable = await accountId(fixture, '1200');
    await withTenant(fixture.tenantId, async (client) => {
      await client.query(
        `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
           approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,'Ana','Reyes','8095550128',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
        [clientId, fixture.tenantId, fixture.ownerId, fixture.policyVersionId, fixture.branchId]);
      await client.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
           installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date,
           total_interest, total_payable, status, created_by, policy_version_id, policy_snapshot, product_snapshot,
           origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,'DOP',$5,12,2,'MONTHLY',CURRENT_DATE,CURRENT_DATE+30,CURRENT_DATE+30,0,$5,'ACTIVE',$6,$7,'{}','{}',$8,$8)`,
        [loanId, fixture.tenantId, clientId, `LEG-${paymentId.slice(0, 6)}`, amount * 10, fixture.ownerId, fixture.policyVersionId, fixture.branchId]);
      await client.query(
        `INSERT INTO payments (id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method,
           payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by,
           collection_branch_id, collection_branch_source, payment_channel, cash_link_status, synchronized_at)
         VALUES ($1,$2,$3,$4,'DOP',$5,CURRENT_TIMESTAMP,'CASH','INSTALLMENT',$6,'CONFIRMED',CURRENT_DATE,$7,$8,$6,$9,
           'LOAN_SERVICING_BRANCH','IN_PERSON','LEGACY_UNLINKED',CURRENT_TIMESTAMP)`,
        [paymentId, fixture.tenantId, loanId, `LEG-${paymentId.slice(0, 8)}`, amount, fixture.ownerId,
          amount * 10, amount * 10 - amount, fixture.branchId]);
      await client.query(
        `INSERT INTO payment_allocations (tenant_id, payment_id, installment_number_snapshot, amount,
           principal_amount, interest_amount, late_fee_amount, charges_amount, other_amount)
         VALUES ($1,$2,1,$3,$3,0,0,0,0)`, [fixture.tenantId, paymentId, amount]);
      await client.query(
        `INSERT INTO accounting_events (id, tenant_id, branch_id, operation_type, source_type, source_id,
           business_date, currency, amount, description, status, idempotency_key, created_by)
         VALUES ($1,$2,$3,'LOAN_PAYMENT','payment',$4,CURRENT_DATE,'DOP',$5,'Cobro anterior al módulo de Caja','PENDING',$6,$7)`,
        [eventId, fixture.tenantId, fixture.branchId, paymentId, amount, `LOAN_PAYMENT:payment:${paymentId}`, fixture.ownerId]);
      await client.query(
        `INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type,
           source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
         VALUES ($1,$2,$3,'POSTING','LOAN_PAYMENT','payment',$4,'DOP',CURRENT_DATE,$5,$6,'Cobro anterior al módulo de Caja',$7,$8,$9)`,
        [entryId, fixture.tenantId, fixture.branchId, paymentId, period.id, amount,
          `LOAN_PAYMENT:payment:${paymentId}`, fixture.ownerId, eventId]);
      await client.query(
        `INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
         VALUES ($1,$2,$3,'DEBIT',$5,$6), ($1,$2,$4,'CREDIT',$5,$6)`,
        [fixture.tenantId, entryId, cashier, receivable, amount, fixture.branchId]);
      await client.query(
        `UPDATE accounting_events SET status='POSTED', journal_entry_id=$2, posted_at=now() WHERE id=$1`,
        [eventId, entryId]);
    });
    return { paymentId, amount };
  }

  // =========================================================================
  await t.test('1. el efectivo histórico se detecta, bloquea y se reconoce por su trámite', async () => {
    await seedLegacyCashPayment(a, 3_000);
    await seedLegacyCashPayment(a, 1_500);
    // Sin billetes ni jornada: el mayor dice 4,500 y la caja física, cero.
    assert.equal(await balance(a, '1105'), '4500.00');
    const cashier = (await cashReconciliation(a)).custodies.find((row: any) => row.custody === 'CASHIER');
    assert.deepEqual([cashier.subledgerBalance, cashier.ledgerBalance, cashier.status], ['0.00', '4500.00', 'MISMATCH']);

    const before = await legacyPending(a);
    const scope = before.scopes.find((row: any) => row.custody === 'CASHIER');
    assert.deepEqual(
      [scope.legacyBalance, scope.regularized, scope.pending, scope.payments],
      ['4500.00', '0.00', '4500.00', 2],
      'El trámite trae su evidencia: cuánto y cuántos cobros lo explican.'
    );
    assert.deepEqual(
      codes(await preflight(a)).filter((code: string) => code.includes('LEGACY') || code.includes('CASH_RECONCILIATION')),
      ['CASH_RECONCILIATION_MISMATCH', 'PENDING_LEGACY_CASH'],
      'Sin reconocerlo, el período no cierra: fail-closed.'
    );
    // La conciliación lo distingue de un descuadre real.
    assert.equal((await cashReconciliation(a)).legacyCash.length, 1);

    const done = await regularize(a, {
      branchId: a.branchId, currency: a.currency, custody: 'CASHIER',
      reason: 'Reconocimiento del efectivo anterior al módulo de Caja'
    });
    assert.equal(done.amount, '4500.00');
    assert.equal(done.accounting.posted, true);
    // El asiento mueve de cuenta lo que los libros ya decían: ni ingreso ni gasto.
    assert.equal(await balance(a, '1105'), '0.00', 'La cuenta de caja queda como su conteo físico: cero.');
    assert.equal(await balance(a, '1195'), '4500.00', 'El saldo histórico vive ahora en su propia cuenta.');
    assert.equal(
      (await q(a, `SELECT count(*)::int AS n FROM accounting_journal_lines linea
                     JOIN accounting_chart_of_accounts cuenta ON cuenta.id = linea.account_id
                    WHERE linea.tenant_id=$1 AND cuenta.account_type IN ('INCOME','EXPENSE')`, [a.tenantId])).rows[0].n,
      0, 'Reconocer un saldo histórico no reconoce ingreso ni gasto.'
    );
    const after = (await cashReconciliation(a)).custodies.find((row: any) => row.custody === 'CASHIER');
    assert.deepEqual([after.subledgerBalance, after.ledgerBalance, after.status], ['0.00', '0.00', 'OK']);
    assert.deepEqual(
      codes(await preflight(a)).filter((code: string) => code.includes('LEGACY') || code.includes('CASH_RECONCILIATION')),
      [], 'Reconocido, deja de impedir el cierre.'
    );
    // Los cobros y sus asientos originales siguen intactos.
    assert.equal((await q(a, `SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1 AND status='CONFIRMED'`, [a.tenantId])).rows[0].n, 2);
    assert.equal((await q(a, `SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1 AND operation_type='LOAN_PAYMENT' AND status='POSTED'`, [a.tenantId])).rows[0].n, 2);
  });

  // =========================================================================
  await t.test('2. repetir el trámite no duplica saldo ni asiento', async () => {
    const entriesBefore = (await q(a, `SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1`, [a.tenantId])).rows[0].n;
    await fails(regularize(a, {
      branchId: a.branchId, currency: a.currency, custody: 'CASHIER',
      reason: 'Segundo intento del mismo reconocimiento'
    }), 'CASH_LEGACY_ALREADY_REGULARIZED');
    assert.equal((await q(a, `SELECT count(*)::int AS n FROM cash_legacy_regularizations WHERE tenant_id=$1`, [a.tenantId])).rows[0].n, 1);
    assert.equal((await q(a, `SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1`, [a.tenantId])).rows[0].n, entriesBefore);
    assert.equal(await balance(a, '1195'), '4500.00');
    // Y el expediente no se edita ni se borra.
    const regularization = (await q(a, `SELECT id FROM cash_legacy_regularizations WHERE tenant_id=$1`, [a.tenantId])).rows[0];
    await fails(q(a, `UPDATE cash_legacy_regularizations SET amount = amount + 1 WHERE id=$1`, [regularization.id]),
      'CASH_LEGACY_REGULARIZATION_IMMUTABLE');
    await fails(q(a, `DELETE FROM cash_legacy_regularizations WHERE id=$1`, [regularization.id]),
      'CASH_LEGACY_REGULARIZATION_CANNOT_BE_DELETED');
  });

  // =========================================================================
  await t.test('3. un cobro en efectivo posterior sigue conciliando contra los billetes', async () => {
    const nuevo = await seedLegacyCashPayment(a, 700);
    // El cobro nuevo no es histórico: entró por una jornada de caja. Desde la
    // 131 decirlo obliga a tenerla, así que la prueba abre la jornada real en
    // vez de marcar solo la etiqueta.
    const jornada = await withTenant(a.tenantId, async (client) => {
      const registro = (await client.query(
        `INSERT INTO cash_registers (tenant_id, branch_id, code, name, currency, status, created_by)
         VALUES ($1,$2,$3,'Caja del cobro posterior',$4,'ACTIVE',$5) RETURNING id`,
        [a.tenantId, a.branchId, `CJ-${randomUUID().slice(0, 6).toUpperCase()}`, a.currency, a.ownerId]
      )).rows[0].id as string;
      const sesion = (await client.query(
        `INSERT INTO cash_sessions (tenant_id, branch_id, cash_register_id, opened_by, responsible_user_id,
           currency, operational_date, opening_amount, opened_at, status, last_activity_at, idempotency_key, session_code)
         VALUES ($1,$2,$3,$4,$4,$5,CURRENT_DATE,0,CURRENT_TIMESTAMP,'OPEN',CURRENT_TIMESTAMP,gen_random_uuid(),$6)
         RETURNING id`,
        [a.tenantId, a.branchId, registro, a.ownerId, a.currency, `S-${randomUUID().slice(0, 6).toUpperCase()}`]
      )).rows[0].id as string;
      return { registro, sesion };
    });
    await q(a,
      `UPDATE payments SET cash_link_status='SESSION_LINKED', cash_session_id=$2, cash_register_id=$3 WHERE id=$1`,
      [nuevo.paymentId, jornada.sesion, jornada.registro]);
    const pending = await legacyPending(a);
    assert.equal(pending.scopes.find((row: any) => row.custody === 'CASHIER')?.pending, '0.00',
      'Un cobro con jornada no es efectivo histórico: no entra en el trámite.');
    const cashier = (await cashReconciliation(a)).custodies.find((row: any) => row.custody === 'CASHIER');
    assert.deepEqual([cashier.subledgerBalance, cashier.ledgerBalance, cashier.status], ['0.00', '700.00', 'MISMATCH'],
      'Un descuadre real posterior sigue viéndose: el trámite no lo tapa.');
    assert.ok(codes(await preflight(a)).includes('CASH_RECONCILIATION_MISMATCH'));
    assert.equal((await cashReconciliation(a)).legacyCash.length, 0, 'Y ya no se informa como histórico.');
  });

  // =========================================================================
  let transferId: string;

  await t.test('4. un traspaso despachado es tránsito, no descuadre', async () => {
    for (const branchId of [b.branchId, north]) {
      await withBranch(b, () => vaultDayService.openVaultDay(owner(b, {
        branchId, currency: b.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID()
      })));
    }
    await withBranch(b, () => vaultService.fundVault(owner(b, {
      branchId: b.branchId, currency: b.currency, amount: 100_000,
      lines: [note(b, '2000.00', 50)], reason: 'Fondeo', idempotencyKey: randomUUID()
    })));
    const transfer = await withBranch(b, () => transfersService.requestTransfer(owner(b, {
      transferType: 'VAULT_TO_VAULT', sourceBranchId: b.branchId, destinationBranchId: north,
      amount: 20_000, reason: 'Fondeo de la sucursal Norte', evidenceUrls: [], idempotencyKey: randomUUID()
    }))) as any;
    transferId = transfer.id;
    await withBranch(b, () => transfersService.approveTransfer(officer(b, { decision: 'APPROVE', reason: 'Aprobado por el oficial' }, { transferId })));
    await withBranch(b, () => transfersService.dispatchTransfer(owner(b, { lines: [note(b, '2000.00', 10)] }, { transferId })));

    // La bóveda de origen bajó, y su cuenta del mayor con ella.
    const rows = await cashReconciliation(b);
    const source = rows.custodies.find((row: any) => row.custody === 'VAULT' && row.branchId === b.branchId);
    const destination = rows.custodies.find((row: any) => row.custody === 'VAULT' && row.branchId === north);
    assert.deepEqual([source.subledgerBalance, source.ledgerBalance, source.status], ['80000.00', '80000.00', 'OK'],
      'Despachado: la bóveda de origen cuadra; el dinero ya no está y el mayor lo dice.');
    assert.deepEqual([destination.subledgerBalance, destination.ledgerBalance, destination.status], ['0.00', '0.00', 'OK'],
      'Y todavía no entró en la de destino.');
    assert.equal(await balance(b, '1110'), '20000.00', 'El dinero está en tránsito, no perdido.');
    assert.deepEqual(rows.inTransit, [{ currency: b.currency, ledgerBalance: '20000.00', dispatchedBalance: '20000.00', transfers: 1 }]);
    assert.deepEqual(
      await q(b, `SELECT operation_type FROM accounting_journal_entries WHERE tenant_id=$1 AND source_id=$2 ORDER BY created_at`, [b.tenantId, transferId])
        .then((result) => result.rows.map((row: any) => row.operation_type)),
      ['CASH_TRANSFER_DISPATCH']
    );
    // Nada de ingreso ni gasto, y el cierre no se traba por el tránsito.
    const blockers = codes(await preflight(b));
    assert.equal(blockers.includes('CASH_RECONCILIATION_MISMATCH'), false,
      'El dinero en camino ya no se llama descuadre de caja.');
    assert.equal(blockers.includes('CASH_IN_TRANSIT_MISMATCH'), false,
      'El tránsito está documentado: coincide con el traspaso en curso.');
  });

  // =========================================================================
  await t.test('5. recibido, el tránsito queda en cero y el destino cuadra', async () => {
    const received = await withBranch(b, () => transfersService.receiveTransfer(officer(b, { lines: [note(b, '2000.00', 10)] }, { transferId }))) as any;
    assert.equal(received.accepted, true);
    assert.equal(await balance(b, '1110'), '0.00', 'Recibido, el tránsito vuelve a cero.');
    const rows = await cashReconciliation(b);
    assert.equal(rows.custodies.every((row: any) => row.status === 'OK'), true, JSON.stringify(rows.exceptions));
    assert.deepEqual(rows.inTransit, [{ currency: b.currency, ledgerBalance: '0.00', dispatchedBalance: '0.00', transfers: 0 }]);
    // La traza completa: origen → tránsito → destino, sobre el mismo hecho.
    const lineas = (await q(b,
      `SELECT entry.operation_type AS "operationType", account.code, line.direction, branch.code AS branch
         FROM accounting_journal_entries entry
         JOIN accounting_journal_lines line ON line.entry_id = entry.id AND line.tenant_id = entry.tenant_id
         JOIN accounting_chart_of_accounts account ON account.id = line.account_id
         JOIN branches branch ON branch.id = line.branch_id
        WHERE entry.tenant_id=$1 AND entry.source_type='cash_transfer' AND entry.source_id=$2
        ORDER BY entry.created_at, line.direction DESC`, [b.tenantId, transferId])).rows
      .map((row: any) => `${row.operationType} ${row.direction} ${row.code}@${row.branch}`);
    assert.deepEqual(lineas, [
      `CASH_TRANSFER_DISPATCH DEBIT 1110@${b.branchContext.branches[0].code}`,
      `CASH_TRANSFER_DISPATCH CREDIT 1100@${b.branchContext.branches[0].code}`,
      'CASH_TRANSFER_RECEIPT DEBIT 1100@NORTE',
      `CASH_TRANSFER_RECEIPT CREDIT 1110@${b.branchContext.branches[0].code}`
    ]);
    assert.equal(
      (await q(b, `SELECT count(*)::int AS n FROM accounting_journal_lines linea
                     JOIN accounting_chart_of_accounts cuenta ON cuenta.id = linea.account_id
                    WHERE linea.tenant_id=$1 AND cuenta.account_type IN ('INCOME','EXPENSE')`, [b.tenantId])).rows[0].n,
      0, 'Mover efectivo de una custodia a otra no reconoce resultado.'
    );
  });

  // =========================================================================
  await t.test('6. repetir despacho o recepción deja un solo efecto económico', async () => {
    // Ya recibida, no vuelve a despacharse por ningún camino.
    await fails(
      withBranch(b, () => transfersService.dispatchTransfer(owner(b, { lines: [note(b, '2000.00', 10)] }, { transferId }))),
      'CASH_TRANSFER_'
    );
    await fails(
      withBranch(b, () => transfersService.receiveTransfer(officer(b, { lines: [note(b, '2000.00', 10)] }, { transferId }))),
      'CASH_TRANSFER_'
    );
    const entries = (await q(b,
      `SELECT operation_type AS "operationType", count(*)::int AS n
         FROM accounting_journal_entries WHERE tenant_id=$1 AND source_id=$2 GROUP BY operation_type ORDER BY 1`,
      [b.tenantId, transferId])).rows;
    assert.deepEqual(entries, [
      { operationType: 'CASH_TRANSFER_DISPATCH', n: 1 },
      { operationType: 'CASH_TRANSFER_RECEIPT', n: 1 }
    ]);
    assert.equal(await balance(b, '1110'), '0.00');
  });

  // =========================================================================
  await t.test('7. un tránsito que ningún traspaso en curso explica sí bloquea', async () => {
    const second = await withBranch(b, () => transfersService.requestTransfer(owner(b, {
      transferType: 'VAULT_TO_VAULT', sourceBranchId: b.branchId, destinationBranchId: north,
      amount: 6_000, reason: 'Segundo envío a Norte', evidenceUrls: [], idempotencyKey: randomUUID()
    }))) as any;
    await withBranch(b, () => transfersService.approveTransfer(officer(b, { decision: 'APPROVE', reason: 'Aprobado por el oficial' }, { transferId: second.id })));
    await withBranch(b, () => transfersService.dispatchTransfer(owner(b, { lines: [note(b, '2000.00', 3)] }, { transferId: second.id })));
    assert.equal(codes(await preflight(b)).includes('CASH_IN_TRANSIT_MISMATCH'), false);
    /*
     * Un traspaso que alguien da por devuelto fuera del flujo: el tránsito del
     * mayor sigue con el dinero y ya no hay traspaso en curso que lo explique.
     * Eso sí es un problema y el cierre se detiene.
     */
    await q(b, `UPDATE cash_transfers SET reversed_at = now(), reversed_by = $2, reversal_reason = 'Marcado fuera del flujo' WHERE id = $1`,
      [second.id, b.ownerId]);
    const blocked = await preflight(b);
    assert.equal(codes(blocked).includes('CASH_IN_TRANSIT_MISMATCH'), true,
      'Un traspaso perdido o cerrado por fuera deja el tránsito sin explicación.');
    const detail = blocked.blockers.find((blocker: any) => blocker.code === 'CASH_IN_TRANSIT_MISMATCH');
    assert.match(String(detail.sample[0]), /mayor 6000\.00 \/ en tránsito 0\.00/);
    await q(b, `UPDATE cash_transfers SET reversed_at = NULL, reversed_by = NULL, reversal_reason = NULL WHERE id = $1`, [second.id]);
    assert.equal(codes(await preflight(b)).includes('CASH_IN_TRANSIT_MISMATCH'), false);
  });

  // =========================================================================
  await t.test('8. una empresa no ve ni regulariza lo de otra', async () => {
    assert.deepEqual(
      (await legacyPending(b)).scopes, [],
      'La empresa del tránsito no ve el efectivo histórico de la otra.'
    );
    /*
     * Con la sucursal de otra empresa el trámite no encuentra nada que
     * reconocer: la RLS no le enseña ni el saldo ni los cobros que lo
     * explican, así que no hay importe que firmar ni fila que escribir.
     */
    await fails(
      withBranch(b, () => legacyService.postLegacyCashRegularization(owner(b, {
        branchId: a.branchId, currency: a.currency, custody: 'CASHIER',
        reason: 'Intento de regularizar la sucursal de otra empresa'
      }))),
      'CASH_LEGACY_NOTHING_TO_REGULARIZE'
    );
    assert.deepEqual(
      (await q(b, `SELECT tenant_id AS "tenantId", branch_id AS "branchId" FROM cash_legacy_regularizations`)).rows,
      [], 'La empresa del tránsito no tiene ningún expediente, ni propio ni ajeno.'
    );
    assert.equal(
      (await q(b, `SELECT count(*)::int AS n FROM cash_legacy_regularizations WHERE tenant_id=$1`, [a.tenantId])).rows[0].n,
      0, 'Ni por SQL directo: la RLS no deja ver el expediente de la otra empresa.'
    );
    assert.equal(
      (await cashReconciliation(a)).inTransit.every((row: any) => row.dispatchedBalance === '0.00'), true,
      'Ni su tránsito.'
    );
  });
});
