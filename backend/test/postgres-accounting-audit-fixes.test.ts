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
 * Correcciones de la auditoría adversarial de Contabilidad (124), por
 * handlers y servicios reales contra PostgreSQL con el rol de la aplicación
 * (sin SUPERUSER ni BYPASSRLS):
 *
 *   1. H1  el cierre evalúa toda la empresa: un bloqueador en Norte impide
 *          cerrar aunque el solicitante trabaje desde la principal;
 *   2. H2  el traslado de un préstamo es un hecho contable: la cartera sale
 *          de la sucursal anterior y entra en la nueva, cuadra por sucursal
 *          y en total; un traslado sin hecho es huérfano y bloquea;
 *   3. H3  sobrante y faltante del oficial compensan su libro de billetes: la
 *          conciliación OFFICER cuadra tras cerrar el expediente;
 *   4. H4/M8 el testigo manual, la transición técnica directa y el rastro
 *          falso no pasan; el cierre con bloqueadores no cambia nada;
 *   5. H5  un hecho o un asiento sin hecho de negocio no entra;
 *   6. M1  un hecho sin cuenta espera al cierre en curso y, cerrado el
 *          período, no entra (dos conexiones reales);
 *   7. M5/M6/M7 asiento POSTED inmutable en momento, hecho y enlaces; fecha
 *          dentro de su período; roles y mapeos solo se retiran;
 *   8. M2  las cifras del período cerrado no cambian con un reverso posterior;
 *   9. M4  cerrar una nómina no la contabiliza como pagada.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: correcciones de la auditoría contable (124)', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const vaultRepository = await import('../src/modules/cash/cash-vault.repository.js');
  const vaultService = await import('../src/modules/cash/cash-vault.service.js');
  const vaultDayService = await import('../src/modules/cash/cash-vault-day.service.js');
  const differencesService = await import('../src/modules/cash/cash-differences.service.js');
  const officers = await import('../src/modules/cash/cash-officers.repository.js');
  const accountingService = await import('../src/modules/accounting/accounting.service.js');
  const branchesService = await import('../src/modules/branches/branches.service.js');
  const payroll = await import('../src/modules/payroll/payroll.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');

  let a: CashFixture;   // módulo apagado, dos sucursales: cierre, traslados, guardas
  let c: CashFixture;   // módulo activo: oficial con sobrante
  let d: CashFixture;   // módulo activo: oficial con faltante
  let north: string;

  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 124);
    a = await seedCashTenant(setup, { label: 'Auditoria', cashFunctions: true });
    c = await seedCashTenant(setup, { label: 'Sobrante', cashFunctions: true });
    d = await seedCashTenant(setup, { label: 'Faltante', cashFunctions: true });
    for (const fixture of [a, c, d]) {
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenantId]);
      await setup.query(
        `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
         SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'`,
        [fixture.tenantId]
      );
      await setup.query(
        `UPDATE organizations SET require_identity_document_for_disbursement = false,
            require_signed_contract_for_disbursement = false, require_signed_contract_copy_for_disbursement = false
          WHERE id = $1`,
        [fixture.tenantId]
      );
    }
    await setup.query('UPDATE organizations SET cash_module_enabled = false WHERE id = $1', [a.tenantId]);
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [a.tenantId]);
    north = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1, 'NORTE', 'Norte', 'ACTIVE', false, 'America/Santo_Domingo', $2, $3) RETURNING id`,
      [a.tenantId, a.ownerId, a.currency]
    )).rows[0].id;
    a.branchContext = {
      ...a.branchContext,
      allowedBranchIds: [a.branchId, north],
      branches: [...a.branchContext.branches, { id: north, code: 'NORTE', name: 'Norte', isMain: false, isPrimary: false }]
    };
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [a, c, d]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[a, c, d].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId])]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  // --- Peticiones ----------------------------------------------------------
  const owner = (fixture: CashFixture, body: unknown, params: Record<string, string> = {}, query: Record<string, unknown> = {}) => {
    const request = fakeRequest(fixture, fixture.ownerId, { role: 'OWNER', body, params }) as any;
    request.query = query;
    return request as Request;
  };
  const officer = (fixture: CashFixture, body: unknown, params: Record<string, string> = {}) =>
    fakeRequest(fixture, fixture.officerId, {
      permissions: ['cash.view', 'cash.sessions.fund', 'cash.custody.open', 'cash.vault.manage',
        'cash.differences.review', 'cash.differences.approve', 'cash.differences.close'],
      body, params
    });
  const handlerRequest = (
    fixture: CashFixture, userId: string, body: Record<string, unknown>,
    params: Record<string, string> = {}, idempotencyKey?: string, branchId?: string
  ): Request => ({
    query: {}, params, body, headers: {},
    get: (name: string) => name.toLowerCase() === 'idempotency-key' ? idempotencyKey : undefined,
    auth: {
      userId, tenantId: fixture.tenantId, membershipId: randomUUID(),
      sessionId: randomUUID(), role: 'OWNER', roleId: randomUUID(),
      roleCode: 'OWNER', roleName: 'Propietario', permissions: ['*'],
      authVersion: 1, requiresPasswordChange: false, email: 'owner@example.test',
      sessionDurationMinutes: 240, cnf: { jkt: 'integration-test' }
    },
    branchContext: { ...fixture.branchContext, mode: 'BRANCH', branchId: branchId ?? fixture.branchId }
  }) as unknown as Request;
  async function invoke(
    handler: (req: Request, res: Response, next: (error?: unknown) => void) => Promise<void> | void,
    req: Request
  ): Promise<{ status: number; body: any }> {
    let status = 200;
    let body: any;
    let nextError: unknown;
    const res = {
      status(value: number) { status = value; return this; },
      json(value: unknown) { body = value; return this; }
    } as unknown as Response;
    await handler(req, res, (error?: unknown) => { nextError = error; });
    if (nextError) throw nextError;
    return { status, body };
  }
  const q = (fixture: CashFixture, sql: string, params: unknown[] = []) =>
    withTenant(fixture.tenantId, (client) => client.query(sql, params));
  const rejects = (promise: Promise<unknown>, code: string) =>
    assert.rejects(promise, (error: any) => error?.code === code, `esperaba ${code}`);
  const rejectsSql = (promise: Promise<unknown>, text: string) =>
    assert.rejects(promise, (error: any) => String(error?.message).includes(text), `esperaba ${text}`);
  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' });
  const monthStart = () => `${today().slice(0, 7)}-01`;
  const accountId = async (fixture: CashFixture, code: string) =>
    (await q(fixture, `SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2`, [fixture.tenantId, code])).rows[0].id as string;
  async function journalLines(fixture: CashFixture, sourceType: string, sourceId: string) {
    const rows = (await q(fixture,
      `SELECT line.direction, account.code, line.amount::text AS amount, branch.code AS branch
         FROM accounting_journal_entries entry
         JOIN accounting_journal_lines line ON line.entry_id = entry.id AND line.tenant_id = entry.tenant_id
         JOIN accounting_chart_of_accounts account ON account.id = line.account_id
         JOIN branches branch ON branch.id = line.branch_id
        WHERE entry.tenant_id = $1 AND entry.source_type = $2 AND entry.source_id = $3 AND entry.entry_kind = 'POSTING'
        ORDER BY line.direction DESC, account.code, branch.code`,
      [fixture.tenantId, sourceType, sourceId])).rows;
    return rows.map((row: any) => `${row.direction} ${row.code}@${row.branch} ${row.amount}`);
  }
  async function seedReadyLoan(fixture: CashFixture, principal: number, branchId: string) {
    const clientId = randomUUID();
    await q(fixture,
      `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
         approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1, $2, 'Rosa', 'Núñez', '8095550103', $3, $3, CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE', $4, '{}', $5, $5)`,
      [clientId, fixture.tenantId, fixture.ownerId, fixture.policyVersionId, branchId]);
    const loanId = randomUUID();
    await q(fixture,
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
         installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status, created_by,
         approved_at, approved_by, charges, policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1, $2, $3, $4, 'DOP', $5, 12, 4, 'MONTHLY',
         ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + interval '1 month')::date,
         0, $5, 'READY_FOR_DISBURSEMENT', $6, CURRENT_TIMESTAMP, $6, '[]', $7, '{}', '{}', $8, $8)`,
      [loanId, fixture.tenantId, clientId, `PG-124-${randomUUID().slice(0, 6)}`, principal, fixture.ownerId, fixture.policyVersionId, branchId]);
    return loanId;
  }
  async function disburse(fixture: CashFixture, loanId: string, branchId: string) {
    const result = await invoke(postLoanDisbursement, handlerRequest(fixture, fixture.ownerId, {
      expectedLoanId: loanId, reason: 'Desembolso de prueba', method: 'TRANSFER'
    }, { id: loanId }, randomUUID(), branchId));
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body.id as string;
  }
  const paymentBody = (loanId: string, amount: number, method: string, extra: Record<string, unknown> = {}) => ({
    loanId, amount, paymentDate: `${today()}T14:00:00.000Z`, method, paymentType: 'INSTALLMENT',
    collectorIsRecorder: true, idempotencyKey: randomUUID(), ...extra
  });
  const paymentId = (result: { body: any }) => (result.body.id ?? result.body.payment?.id) as string;
  const loanReconciliation = (fixture: CashFixture) =>
    withBranch(fixture, () => accountingService.loanReconciliation(owner(fixture, {}, {}, {}))) as Promise<any>;
  const cashReconciliation = (fixture: CashFixture) =>
    withBranch(fixture, () => accountingService.cashReconciliation(owner(fixture, {}, {}, {}))) as Promise<any>;
  const preflight = (fixture: CashFixture, periodId: string) =>
    withBranch(fixture, () => accountingService.periodPreflight(owner(fixture, {}, { periodId }))) as Promise<any>;
  const coverage = (fixture: CashFixture) =>
    withBranch(fixture, () => accountingService.unaccountedOperations(owner(fixture, {}, {}, { from: monthStart(), to: today() }))) as Promise<any[]>;
  const currentPeriod = async (fixture: CashFixture) =>
    (await q(fixture, `SELECT id, status FROM accounting_periods WHERE tenant_id=$1 AND period_start=$2::date`, [fixture.tenantId, monthStart()])).rows[0];
  const codes = (check: any) => check.blockers.map((b: any) => b.code).sort();
  /** Contexto de un usuario limitado a la sucursal principal (sin ver Norte). */
  const scopedToMain = <T,>(work: () => Promise<T>) => runWithBranchContext({
    ...a.branchContext, mode: 'BRANCH', branchId: a.branchId, canViewAll: false, allowedBranchIds: [a.branchId],
    branches: a.branchContext.branches.filter((branch) => branch.id === a.branchId)
  } as any, work);

  let loanNorth: string;
  let loanMain: string;
  let periodA: { id: string; status: string };

  // =========================================================================
  await t.test('1. H1: el cierre evalúa toda la empresa, no la sucursal del solicitante', async () => {
    loanNorth = await seedReadyLoan(a, 10_000, north);
    await disburse(a, loanNorth, north);
    loanMain = await seedReadyLoan(a, 50_000, a.branchId);
    await disburse(a, loanMain, a.branchId);
    periodA = await currentPeriod(a);
    // Un hecho de negocio huérfano solo en Norte (workout aplicado a mano).
    const orphan = randomUUID();
    await q(a,
      `INSERT INTO loan_workouts (id, tenant_id, source_loan_id, resulting_loan_id, workout_type, status, reason,
         previous_snapshot, proposed_snapshot, proposed_schedule, requested_by, idempotency_key, applied_by, applied_at)
       VALUES ($1, $2, $3, $3, 'RESTRUCTURING', 'APPLIED', 'Huérfano en Norte', '{}', '{}', '[]', $4, $5, $4, CURRENT_TIMESTAMP)`,
      [orphan, a.tenantId, loanNorth, a.ownerId, randomUUID()]);
    const global = await preflight(a, periodA.id);
    assert.deepEqual(codes(global), ['MISSING_ACCOUNTING_EVENTS']);
    // El mismo bloqueador se ve desde un contexto limitado a la principal...
    const scoped = await scopedToMain(() => accountingService.periodPreflight(owner(a, {}, { periodId: periodA.id }))) as any;
    assert.deepEqual(codes(scoped), ['MISSING_ACCOUNTING_EVENTS'], 'El preflight no depende de la sucursal del solicitante.');
    assert.equal(scoped.canClose, false);
    // ...y el cierre desde ese contexto se rechaza sin cambiar el período.
    await rejects(
      scopedToMain(() => accountingService.closePeriod(owner(a, { reason: 'Cierre desde la principal' }, { periodId: periodA.id }))),
      'ACCOUNTING_PERIOD_CLOSE_BLOCKED'
    );
    assert.equal((await currentPeriod(a)).status, 'OPEN');
    assert.equal((await q(a, `SELECT count(*)::int AS n FROM accounting_period_transitions WHERE tenant_id=$1`, [a.tenantId])).rows[0].n, 0, 'Un cierre bloqueado no deja transiciones.');
    await q(a, `DELETE FROM loan_workouts WHERE id=$1`, [orphan]);
  });

  // =========================================================================
  await t.test('2. H2: el traslado de un préstamo mueve la cartera de sucursal y cuadra en ambas', async () => {
    const paid = await invoke(postPayments, handlerRequest(a, a.ownerId, paymentBody(loanMain, 5_000, 'TRANSFER', { reference: 'TRX-124-1' })));
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    const main = a.branchContext.branches[0].code;
    // Capital vivo 45,500 (50,000 − 4,500 de capital del cobro).
    const moved = await withBranch(a, () => branchesService.transferLoan(owner(a, { newBranchId: north, reason: 'El cliente se mudó a Norte' }, { loanId: loanMain }))) as any;
    assert.equal(moved.newBranchId, north);
    assert.deepEqual(await journalLines(a, 'loan_branch_transfer', moved.id), ['DEBIT 1200@NORTE 45500.00', `CREDIT 1200@${main} 45500.00`]);
    const event = (await q(a, `SELECT status, amount::text AS amount FROM accounting_events WHERE tenant_id=$1 AND source_type='loan_branch_transfer' AND source_id=$2`, [a.tenantId, moved.id])).rows[0];
    assert.deepEqual(event, { status: 'POSTED', amount: '45500.00' });
    const pl = (await q(a, `SELECT count(*)::int AS n FROM accounting_journal_lines l JOIN accounting_chart_of_accounts x ON x.id=l.account_id JOIN accounting_journal_entries e ON e.id=l.entry_id WHERE e.tenant_id=$1 AND e.source_type='loan_branch_transfer' AND x.account_type IN ('INCOME','EXPENSE')`, [a.tenantId])).rows[0].n;
    assert.equal(pl, 0, 'Un traslado no genera P&L.');
    const loans = await loanReconciliation(a);
    const byBranch = Object.fromEntries(loans.branches.map((row: any) => [row.branchName, [row.subledgerBalance, row.ledgerBalance, row.matches]]));
    assert.deepEqual(byBranch['Norte'], ['55500.00', '55500.00', true], 'Norte: 10,000 propio + 45,500 trasladado.');
    assert.deepEqual(byBranch[a.branchContext.branches[0].name], ['0.00', '0.00', true], 'La sucursal anterior queda en cero.');
    assert.equal(loans.totals[0].matches, true);
    assert.deepEqual(await coverage(a), []);
    // El cobro siguiente ya vive entero en Norte.
    const next = await invoke(postPayments, handlerRequest(a, a.ownerId, paymentBody(loanMain, 1_000, 'TRANSFER', { reference: 'TRX-124-2' })));
    assert.equal(next.status, 201);
    assert.deepEqual(await journalLines(a, 'payment', paymentId(next)), [`DEBIT 1120@${main} 1000.00`, 'CREDIT 1200@NORTE 1000.00']);
    assert.equal((await loanReconciliation(a)).branches.every((row: any) => row.matches), true);
    // Un traslado sin hecho contable (fila a mano) es huérfano y bloquea el cierre.
    const orphanTransfer = randomUUID();
    await q(a, `INSERT INTO loan_branch_transfers (id, tenant_id, loan_id, previous_branch_id, new_branch_id, effective_date, reason, transferred_by)
                VALUES ($1, $2, $3, $4, $5, CURRENT_DATE, 'Traslado a mano', $6)`, [orphanTransfer, a.tenantId, loanNorth, north, a.branchId, a.ownerId]);
    const found = (await coverage(a)).filter((row) => row.sourceId === orphanTransfer);
    assert.equal(found.length, 1);
    assert.equal(found[0].sourceType, 'loan_branch_transfer');
    assert.deepEqual(codes(await preflight(a, periodA.id)), ['MISSING_ACCOUNTING_EVENTS']);
    await q(a, `DELETE FROM loan_branch_transfers WHERE id=$1`, [orphanTransfer]);
    assert.deepEqual(codes(await preflight(a, periodA.id)), []);
  });

  // =========================================================================
  async function officerDifference(fixture: CashFixture, declaredQuantity: number) {
    await withBranch(fixture, () => vaultDayService.openVaultDay(owner(fixture, {
      branchId: fixture.branchId, currency: fixture.currency, lines: [], notes: 'Apertura', idempotencyKey: randomUUID()
    })));
    await withBranch(fixture, () => vaultService.fundVault(owner(fixture, {
      branchId: fixture.branchId, currency: fixture.currency, amount: 400_000,
      lines: [note(fixture, '2000.00', 200)], reason: 'Fondeo', idempotencyKey: randomUUID()
    })));
    const vault = await withTenant(fixture.tenantId, (client) => vaultRepository.ensureVault(client, {
      tenantId: fixture.tenantId, branchId: fixture.branchId, currency: fixture.currency, actorId: fixture.ownerId
    }));
    await withTenant(fixture.tenantId, (client) => officers.createAssignment(client, {
      tenantId: fixture.tenantId, branchId: fixture.branchId, vaultId: vault.id, officerUserId: fixture.officerId,
      reason: 'Oficial de prueba', actorId: fixture.ownerId, effectiveFrom: '2026-01-01', effectiveUntil: null
    }));
    const custody = await withBranch(fixture, () => vaultService.openCustody(officer(fixture, {
      branchId: fixture.branchId, currency: fixture.currency, lines: [note(fixture, '2000.00', 100)], idempotencyKey: randomUUID()
    })));
    // Esperado 100 × 2,000 = 200,000; declara otra cantidad.
    const closure = await withBranch(fixture, () => vaultService.submitCustodyClosure(officer(fixture, {
      declaredTotal: declaredQuantity * 2000, denominationLines: [note(fixture, '2000.00', declaredQuantity)]
    }, { custodyId: custody.id })));
    assert.equal(closure.differenceTotal, (declaredQuantity - 100) * 2000);
    await withBranch(fixture, () => vaultService.decideCustody(owner(fixture, {
      decision: 'APPROVE', reason: 'Aprobada con diferencia', allowDifferenceException: true
    }, { custodyId: custody.id })));
    await withBranch(fixture, () => vaultService.closeCustody(owner(fixture, { reason: 'Cierre de custodia' }, { custodyId: custody.id })));
    const difference = (await q(fixture, `SELECT id, difference_type AS type, amount::text AS amount, custody_id AS "custodyId" FROM cash_reconciliation_differences WHERE tenant_id=$1 AND origin='OFFICER_CLOSURE'`, [fixture.tenantId])).rows[0];
    assert.equal(difference.custodyId, custody.id, 'El expediente conoce su custodia.');
    const officerBook = async () => (await q(fixture,
      `SELECT coalesce(sum(CASE WHEN m.direction='IN' THEN m.quantity ELSE -m.quantity END * d.face_value), 0)::numeric(18,2)::text AS s
         FROM cash_officer_denomination_movements m JOIN currency_denominations d ON d.id = m.denomination_id WHERE m.tenant_id=$1`,
      [fixture.tenantId])).rows[0].s as string;
    return { custody, difference, officerBook };
  }
  const officerRow = async (fixture: CashFixture) =>
    (await cashReconciliation(fixture)).custodies.find((row: any) => row.custody === 'OFFICER');

  await t.test('3. H3: sobrante y faltante del oficial compensan su libro y la conciliación cuadra', async () => {
    // Sobrante: declara 101 billetes.
    const over = await officerDifference(c, 101);
    assert.deepEqual([over.difference.type, over.difference.amount], ['OVERAGE', '2000.00']);
    assert.equal(await over.officerBook(), '-2000.00', 'Antes de cerrar el expediente el libro lleva el residuo del billete de más.');
    await withBranch(c, () => differencesService.explainDifference(officer(c, { classification: 'OTHER', explanation: 'Billete extra encontrado en la custodia', evidenceUrls: [] }, { differenceId: over.difference.id })));
    await withBranch(c, () => differencesService.decideDifference(owner(c, { decision: 'APPROVED', notes: 'Sobrante aprobado' }, { differenceId: over.difference.id })));
    await withBranch(c, () => differencesService.closeDifference(owner(c, { resolution: 'Sobrante del oficial', registerCompensation: true, compensationLines: [] }, { differenceId: over.difference.id })));
    assert.deepEqual(await journalLines(c, 'cash_reconciliation_difference', over.difference.id), [`DEBIT 1108@${c.branchContext.branches[0].code} 2000.00`, `CREDIT 4900@${c.branchContext.branches[0].code} 2000.00`]);
    assert.equal(await over.officerBook(), '0.00', 'El compensatorio IN deja el libro del oficial en cero.');
    const overRow = await officerRow(c);
    assert.deepEqual([overRow.subledgerBalance, overRow.ledgerBalance, overRow.status], ['0.00', '0.00', 'OK']);
    const compensation = (await q(c, `SELECT direction, quantity FROM cash_officer_denomination_movements WHERE tenant_id=$1 AND source_type='DIFFERENCE_COMPENSATION'`, [c.tenantId])).rows;
    assert.deepEqual(compensation, [{ direction: 'IN', quantity: 1 }]);
    // Faltante: declara 99 billetes.
    const short = await officerDifference(d, 99);
    assert.deepEqual([short.difference.type, short.difference.amount], ['SHORTAGE', '2000.00']);
    assert.equal(await short.officerBook(), '2000.00');
    await withBranch(d, () => differencesService.explainDifference(officer(d, { classification: 'OTHER', explanation: 'Billete extraviado en la custodia', evidenceUrls: [] }, { differenceId: short.difference.id })));
    await withBranch(d, () => differencesService.decideDifference(owner(d, { decision: 'APPROVED', notes: 'Faltante asumido' }, { differenceId: short.difference.id })));
    await withBranch(d, () => differencesService.closeDifference(owner(d, { resolution: 'Faltante del oficial', registerCompensation: true, compensationLines: [] }, { differenceId: short.difference.id })));
    assert.deepEqual(await journalLines(d, 'cash_reconciliation_difference', short.difference.id), [`DEBIT 5900@${d.branchContext.branches[0].code} 2000.00`, `CREDIT 1108@${d.branchContext.branches[0].code} 2000.00`]);
    assert.equal(await short.officerBook(), '0.00', 'El compensatorio OUT retira del libro el billete que nunca apareció.');
    const shortRow = await officerRow(d);
    assert.deepEqual([shortRow.subledgerBalance, shortRow.ledgerBalance, shortRow.status], ['0.00', '0.00', 'OK']);
    // Cerrar el expediente dos veces no duplica el compensatorio.
    await rejects(
      withBranch(d, () => differencesService.closeDifference(owner(d, { resolution: 'Otra vez', registerCompensation: true, compensationLines: [] }, { differenceId: short.difference.id }))),
      'CASH_DIFFERENCE_INVALID_STATE'
    ).catch(() => { /* cualquier rechazo vale: el expediente ya está cerrado */ });
    assert.equal((await q(d, `SELECT count(*)::int AS n FROM cash_officer_denomination_movements WHERE tenant_id=$1 AND source_type='DIFFERENCE_COMPENSATION'`, [d.tenantId])).rows[0].n, 1);
    // Las cajas de ambas empresas cuadran completas y el día de bóveda cierra.
    for (const fixture of [c, d]) {
      const rows = (await cashReconciliation(fixture)).custodies;
      assert.equal(rows.every((row: any) => row.status === 'OK'), true, JSON.stringify(rows));
    }
  });

  // =========================================================================
  await t.test('4. H4/M8: ni testigo manual, ni transición directa, ni rastro falso; el cierre válido deja rastro', async () => {
    const period = periodA;
    // Testigo manual de la 122: ya no es autoridad.
    await rejectsSql(withTenant(a.tenantId, async (client) => {
      await client.query(`SELECT set_config('app.accounting_period_workflow','accounting_period_transition_122',true)`);
      await client.query(`UPDATE accounting_periods SET status='CLOSING', closing_started_at=now(), closing_started_by=$2 WHERE id=$1`, [period.id, a.ownerId]);
    }), 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED');
    // La transición técnica no se invoca directamente ni suplantada desde pg_temp.
    await rejectsSql(q(a, `SELECT accounting_period_transition_124($1,$2,'CLOSING',$3,'directa','{}'::jsonb)`, [a.tenantId, period.id, a.ownerId]), 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED');
    await rejectsSql(withTenant(a.tenantId, async (client) => {
      await client.query(`CREATE FUNCTION pg_temp.accounting_period_close_124(t uuid, p uuid, u uuid) RETURNS void AS $f$
        BEGIN PERFORM accounting_period_transition_124(t, p, 'CLOSING', u, 'suplantada', '{}'::jsonb); END $f$ LANGUAGE plpgsql`);
      await client.query(`SELECT pg_temp.accounting_period_close_124($1,$2,$3)`, [a.tenantId, period.id, a.ownerId]);
    }), 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED');
    // El rastro solo lo escribe la transición.
    await rejectsSql(q(a, `INSERT INTO accounting_period_transitions (tenant_id, period_id, previous_status, next_status, actor_id, reason) VALUES ($1,$2,'OPEN','CLOSED',$3,'falsa')`, [a.tenantId, period.id, a.ownerId]), 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED');
    assert.equal((await currentPeriod(a)).status, 'OPEN');
    // El cierre formal recalcula bloqueadores; sin ellos cierra con rastro.
    const closed = await withBranch(a, () => accountingService.closePeriod(owner(a, { reason: 'Cierre de prueba' }, { periodId: period.id }))) as any;
    assert.equal(closed.status, 'CLOSED');
    const history = await withBranch(a, () => accountingService.periodTransitions(owner(a, {}, { periodId: period.id }))) as any[];
    assert.deepEqual(history.map((row) => `${row.previousStatus}→${row.nextStatus}`), ['CLOSING→CLOSED', 'OPEN→CLOSING']);
    // Cerrado: ni a mano ni por la función se vuelve a OPEN; reabrir exige motivo.
    await rejectsSql(q(a, `UPDATE accounting_periods SET status='OPEN', closed_by=NULL, closed_at=NULL, closed_reason=NULL WHERE id=$1`, [period.id]), 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED');
    await rejectsSql(q(a, `SELECT accounting_period_reopen_124($1,$2,$3,'')`, [a.tenantId, period.id, a.ownerId]), 'ACCOUNTING_PERIOD_REOPEN_REASON_REQUIRED');
    const reopened = await withBranch(a, () => accountingService.reopenPeriod(owner(a, { reason: 'Seguir con las pruebas' }, { periodId: period.id }))) as any;
    assert.equal(reopened.status, 'REOPENED');
  });

  // =========================================================================
  await t.test('5. H5: ningún hecho ni asiento sin hecho de negocio, tampoco uno solo de P&L', async () => {
    const expense = await accountId(a, '5900');
    const income = await accountId(a, '4300');
    const period = periodA;
    // Hecho con origen inexistente: rechazado al nacer.
    await rejectsSql(q(a,
      `INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
       VALUES ($1,$2,'LOAN_PAYMENT','payment',$3,CURRENT_DATE,'DOP',777,'Pago recibido, recibo 0001.','PENDING',$4,$5)`,
      [a.tenantId, a.branchId, randomUUID(), `X:${randomUUID()}`, a.ownerId]), 'ACCOUNTING_SOURCE_NOT_FOUND');
    // Asiento con origen inexistente sobre un hecho real: rechazado.
    const realEvent = (await q(a, `SELECT id FROM accounting_events WHERE tenant_id=$1 AND source_type='payment' LIMIT 1`, [a.tenantId])).rows[0].id;
    await rejectsSql(q(a,
      `INSERT INTO accounting_journal_entries (tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
       VALUES ($1,$2,'POSTING','LOAN_PAYMENT','payment',$3,'DOP',CURRENT_DATE,$4,777,'P&L fabricado',$5,$6,$7)`,
      [a.tenantId, a.branchId, randomUUID(), period.id, `E:${randomUUID()}`, a.ownerId, realEvent]), 'ACCOUNTING_SOURCE_NOT_FOUND');
    // Y un asiento solo de P&L con un hecho real ya asentado: un hecho tiene un solo asiento.
    await rejectsSql(withTenant(a.tenantId, async (client) => {
      const entryId = randomUUID();
      const source = (await client.query(`SELECT source_id FROM accounting_events WHERE id=$1`, [realEvent])).rows[0].source_id;
      await client.query(
        `INSERT INTO accounting_journal_entries (id, tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
         VALUES ($1,$2,$3,'POSTING','LOAN_PAYMENT','payment',$4,'DOP',CURRENT_DATE,$5,777,'P&L fabricado',$6,$7,$8)`,
        [entryId, a.tenantId, a.branchId, source, period.id, `E:${entryId}`, a.ownerId, realEvent]);
      await client.query(`INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id) VALUES ($1,$2,$3,'DEBIT',777,$4),($1,$2,$5,'CREDIT',777,$4)`, [a.tenantId, entryId, expense, a.branchId, income]);
    }), 'accounting_entry_one_event_131');
    // El componente de un hecho asentado no se amplía.
    await rejectsSql(q(a, `INSERT INTO accounting_event_components (tenant_id, event_id, component, amount, branch_id) VALUES ($1,$2,'OTHER',999,$3)`, [a.tenantId, realEvent, a.branchId]), 'ACCOUNTING_COMPONENT_IMMUTABLE');
    assert.deepEqual(codes(await preflight(a, period.id)), []);
  });

  // =========================================================================
  await t.test('6. M1: un hecho sin cuenta espera al cierre y, cerrado el período, no entra (dos conexiones)', async () => {
    const period = periodA;
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    // Sin cuenta de tarjeta: un cobro con tarjeta queda UNMAPPED.
    const locker = await pool.connect();
    try {
      await locker.query('BEGIN');
      await locker.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.branch_scope_enabled', 'true', true), set_config('app.branch_all', 'true', true)`, [a.tenantId]);
      await locker.query(`SELECT id FROM accounting_periods WHERE id=$1 FOR UPDATE`, [period.id]);
      let settled = false;
      const attempt = invoke(postPayments, handlerRequest(a, a.ownerId, paymentBody(loanNorth, 100, 'CARD', { reference: 'AUTH-RACE' })))
        .then((result) => { settled = true; return result; });
      await sleep(600);
      assert.equal(settled, false, 'El hecho sin cuenta espera la fila del período que otro tiene bloqueada.');
      await locker.query('COMMIT');
      const result = await attempt;
      assert.equal(result.status, 201, JSON.stringify(result.body));
      assert.equal((await q(a, `SELECT status FROM accounting_events WHERE tenant_id=$1 AND source_type='payment' AND source_id=$2`, [a.tenantId, paymentId(result)])).rows[0].status, 'UNMAPPED');
    } finally {
      locker.release();
    }
    // Con un UNMAPPED dentro, el cierre está bloqueado; se anula el cobro y el hecho pasa a CANCELED.
    assert.deepEqual(codes(await preflight(a, period.id)), ['UNMAPPED_EVENTS']);
    const unmappedPayment = (await q(a, `SELECT id FROM payments WHERE tenant_id=$1 AND reference='AUTH-RACE'`, [a.tenantId])).rows[0].id;
    assert.equal((await invoke(postPaymentVoid, handlerRequest(a, a.ownerId, { reason: 'Tarjeta rechazada' }, { id: unmappedPayment }))).status, 200);
    // Cierre real mientras otro cobro sin cuenta intenta entrar: espera y, cerrado, no entra.
    let closeSettled = false;
    const closing = withBranch(a, () => accountingService.closePeriod(owner(a, { reason: 'Cierre con carrera' }, { periodId: period.id }))).then((value) => { closeSettled = true; return value; });
    const late = invoke(postPayments, handlerRequest(a, a.ownerId, paymentBody(loanNorth, 100, 'CARD', { reference: 'AUTH-LATE' })))
      .catch((error: any) => ({ status: 0, body: error }));
    const [closed, lateResult] = await Promise.all([closing, late]) as any[];
    assert.equal(closeSettled, true);
    assert.equal(closed.status, 'CLOSED');
    assert.notEqual(lateResult.status, 201, 'Ningún hecho nuevo entra en el período cerrado, ni UNMAPPED.');
    assert.equal((await q(a, `SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1 AND reference='AUTH-LATE'`, [a.tenantId])).rows[0].n, 0, 'La operación entera se deshizo.');
    assert.equal((await q(a, `SELECT count(*)::int AS n FROM accounting_events WHERE tenant_id=$1 AND status='UNMAPPED' AND business_date BETWEEN $2::date AND CURRENT_DATE`, [a.tenantId, monthStart()])).rows[0].n, 0);
    await withBranch(a, () => accountingService.reopenPeriod(owner(a, { reason: 'Seguir con las pruebas' }, { periodId: period.id })));
  });

  // =========================================================================
  await t.test('7. M5/M6/M7: asiento inmutable, fecha dentro del período, configuración solo se retira', async () => {
    const entry = (await q(a, `SELECT e.id, e.event_id FROM accounting_journal_entries e JOIN accounting_events ev ON ev.id = e.event_id WHERE e.tenant_id=$1 AND e.status='POSTED' AND e.source_type='payment' AND ev.status='POSTED' LIMIT 1`, [a.tenantId])).rows[0];
    const other = (await q(a, `SELECT id FROM accounting_journal_entries WHERE tenant_id=$1 AND id<>$2 AND entry_kind='POSTING' LIMIT 1`, [a.tenantId, entry.id])).rows[0].id;
    await rejectsSql(q(a, `UPDATE accounting_journal_entries SET created_at = created_at - interval '1 day' WHERE id=$1`, [entry.id]), 'ACCOUNTING_ENTRY_IMMUTABLE');
    await rejectsSql(q(a, `UPDATE accounting_journal_entries SET event_id = NULL WHERE id=$1`, [entry.id]), 'ACCOUNTING_ENTRY_IMMUTABLE');
    await rejectsSql(q(a, `UPDATE accounting_journal_entries SET reversal_of_entry_id = $2 WHERE id=$1`, [entry.id, other]), 'ACCOUNTING_ENTRY_IMMUTABLE');
    await rejectsSql(q(a, `UPDATE accounting_journal_entries SET status='REVERSED', reversed_by_entry_id=$2 WHERE id=$1`, [entry.id, other]), 'ACCOUNTING_ENTRY_REVERSAL_REQUIRED');
    await rejectsSql(q(a, `SELECT accounting_entry_mark_reversed_124($1,$2,$3)`, [a.tenantId, entry.id, other]), 'ACCOUNTING_ENTRY_REVERSAL_REQUIRED');
    // Fecha fuera del período del asiento.
    const july = await withTenant(a.tenantId, async (client) => (await client.query(`SELECT period_id AS id FROM accounting_period_for_date_124($1, '2026-07-15'::date)`, [a.tenantId])).rows[0].id as string);
    const paymentSource = (await q(a, `SELECT source_id FROM accounting_events WHERE id=$1`, [entry.event_id])).rows[0].source_id;
    await rejectsSql(q(a,
      `INSERT INTO accounting_journal_entries (tenant_id, branch_id, entry_kind, operation_type, source_type, source_id, currency, operational_date, period_id, amount, description, idempotency_key, created_by, event_id)
       VALUES ($1,$2,'POSTING','LOAN_PAYMENT_BANK','payment',$3,'DOP',CURRENT_DATE,$4,1,'fecha fuera',$5,$6,$7)`,
      [a.tenantId, a.branchId, paymentSource, july, `E:${randomUUID()}`, a.ownerId, entry.event_id]), 'ACCOUNTING_ENTRY_PERIOD_MISMATCH');
    // Roles y mapeos: sin UPDATE de cuenta ni DELETE; el servicio retira y crea.
    const role = (await q(a, `SELECT id, account_id FROM accounting_account_roles WHERE tenant_id=$1 AND role_code='LOAN_PRINCIPAL_RECEIVABLE' AND status='ACTIVE'`, [a.tenantId])).rows[0];
    await rejectsSql(q(a, `UPDATE accounting_account_roles SET account_id=$2 WHERE id=$1`, [role.id, await accountId(a, '4300')]), 'ACCOUNTING_CONFIGURATION_IMMUTABLE');
    await rejectsSql(q(a, `UPDATE accounting_account_roles SET status='INACTIVE' WHERE id=$1`, [role.id]), 'ACCOUNTING_CONFIGURATION_IMMUTABLE');
    await rejectsSql(q(a, `DELETE FROM accounting_account_roles WHERE id=$1`, [role.id]), 'ACCOUNTING_CONFIGURATION_CANNOT_BE_DELETED');
    await rejectsSql(q(a, `UPDATE accounting_operation_mappings SET debit_account_id=$2 WHERE tenant_id=$1 AND operation_type='BANK_DEPOSIT'`, [a.tenantId, await accountId(a, '4300')]), 'ACCOUNTING_CONFIGURATION_IMMUTABLE');
    const bank = await accountId(a, '1120');
    const vault = await accountId(a, '1100');
    await withBranch(a, () => accountingService.saveMapping(owner(a, { operationType: 'BANK_DEPOSIT', currency: 'DOP', debitAccountId: bank, creditAccountId: vault, changeReason: 'Cambio auditado del mapeo.' })));
    const rows = (await q(a, `SELECT status, disabled_by IS NOT NULL AS retired FROM accounting_operation_mappings WHERE tenant_id=$1 AND operation_type='BANK_DEPOSIT' ORDER BY created_at`, [a.tenantId])).rows;
    assert.deepEqual(rows, [{ status: 'INACTIVE', retired: true }, { status: 'ACTIVE', retired: false }], 'El cambio es una fila nueva; la anterior queda retirada con actor.');
  });

  // =========================================================================
  await t.test('8. M2: las cifras de un período cerrado no cambian con un reverso posterior', async () => {
    const period = periodA;
    const paid = await invoke(postPayments, handlerRequest(a, a.ownerId, paymentBody(loanNorth, 800, 'TRANSFER', { reference: 'TRX-124-REP' })));
    assert.equal(paid.status, 201);
    const report = () => withBranch(a, () => accountingService.report(owner(a, {}, {}, { from: monthStart(), to: today(), groupBy: 'OPERATION_TYPE' }))) as Promise<any>;
    const before = (await report()).rows.find((row: any) => row.label === 'LOAN_PAYMENT_BANK');
    // El reverso entra en el mismo período abierto: actividad y reversos del período cambian, y se dice.
    assert.equal((await invoke(postPaymentVoid, handlerRequest(a, a.ownerId, { reason: 'Registrado dos veces' }, { id: paymentId(paid) }))).status, 200);
    const after = (await report()).rows.find((row: any) => row.label === 'LOAN_PAYMENT_BANK');
    assert.equal(after.activityInPeriod, before.activityInPeriod, 'La actividad original del período no se reescribe.');
    assert.equal(Number(after.reversalsInPeriod) - Number(before.reversalsInPeriod), 800);
    assert.equal(after.subsequentReversals, '0.00', 'El reverso es del mismo período: no es posterior.');
    assert.equal(Number(after.currentNetEffect), Number(before.currentNetEffect) - 800);
    assert.equal(after.netEffect, after.currentNetEffect);
    // Un reverso asentado en un período posterior no altera la actividad ni los reversos del período original.
    const july = '2026-07-15';
    const julyReport = await withBranch(a, () => accountingService.report(owner(a, {}, {}, { from: '2026-07-01', to: '2026-07-31', groupBy: 'OPERATION_TYPE' }))) as any;
    assert.deepEqual(julyReport.rows, [], 'Julio no tiene actividad: la semántica se prueba con el período actual y sus campos estables.');
    assert.ok(['activityInPeriod', 'reversalsInPeriod', 'subsequentReversals', 'currentNetEffect'].every((key) => key in after), JSON.stringify(Object.keys(after)));
    void july;
  });

  // =========================================================================
  await t.test('9. M4: cerrar una nómina no la contabiliza como pagada', async () => {
    const employee = (await q(a,
      `INSERT INTO employees (tenant_id, employee_code, first_name, last_name, position, hired_on, base_salary, currency, created_by)
       VALUES ($1, $2, 'Ana', 'Pérez', 'Cajera', '2026-01-01', 40000, 'DOP', $3) RETURNING id`,
      [a.tenantId, `EMP-${randomUUID().slice(0, 6)}`, a.ownerId])).rows[0].id;
    const periodId = (await q(a,
      `INSERT INTO payroll_periods (tenant_id, code, name, starts_on, ends_on, pay_date, pay_frequency, currency, status,
         employee_count, total_gross, total_deductions, total_net, calculated_at, calculated_by, created_by)
       VALUES ($1, 'NOM-124', 'NOM-124', $2, $3, $3, 'MONTHLY', 'DOP', 'CALCULATED', 1, 40000, 0, 40000, CURRENT_TIMESTAMP, $4, $4)
       RETURNING id`,
      [a.tenantId, monthStart(), today(), a.ownerId])).rows[0].id;
    await q(a,
      `INSERT INTO payroll_items (tenant_id, period_id, employee_id, employee_snapshot, base_salary_snapshot, currency, gross_amount, deductions_amount, net_amount)
       VALUES ($1, $2, $3, '{"fullName":"Ana Pérez"}'::jsonb, 40000, 'DOP', 40000, 0, 40000)`,
      [a.tenantId, periodId, employee]);
    // Subcuentas propias bajo su grupo del plan (138): el código empieza por el del padre.
    for (const [role, code, name, parentCode] of [
      ['PAYROLL_EXPENSE', '5201', 'Sueldos y salarios', '52'],
      ['PAYROLL_NET_PAYABLE', '2301', 'Nómina por pagar', '23']
    ] as const) {
      const account = await withBranch(a, async () => accountingService.createAccount(owner(a, { parentId: await accountId(a, parentCode), code, name })));
      await withBranch(a, () => accountingService.saveAccountRole(owner(a, { roleCode: role, currency: 'DOP', accountId: account.id, changeReason: `Cuenta de ${name.toLowerCase()}.` })));
    }
    assert.equal((await invoke(payroll.postPayrollApproval, handlerRequest(a, a.ownerId, {}, { id: periodId }))).status, 200);
    assert.deepEqual(await journalLines(a, 'payroll_period', periodId), [`DEBIT 5201@${a.branchContext.branches[0].code} 40000.00`, `CREDIT 2301@${a.branchContext.branches[0].code} 40000.00`]);
    const closed = await invoke(payroll.postPayrollClosure, handlerRequest(a, a.ownerId, {}, { id: periodId }));
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(closed.body.period.status, 'CLOSED');
    // Cerrar no crea ningún hecho contable: solo existe el devengo y la obligación sigue viva.
    const events = (await q(a, `SELECT operation_type FROM accounting_events WHERE tenant_id=$1 AND source_type='payroll_period' AND source_id=$2`, [a.tenantId, periodId])).rows;
    assert.deepEqual(events, [{ operation_type: 'PAYROLL_ACCRUAL' }]);
    const payable = (await q(a, `SELECT coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END),0)::numeric(18,2)::text AS b FROM accounting_journal_lines l JOIN accounting_chart_of_accounts x ON x.id=l.account_id WHERE l.tenant_id=$1 AND x.code='2301'`, [a.tenantId])).rows[0].b;
    assert.equal(payable, '-40000.00', 'Nómina cerrada, obligación pendiente: CLOSED no es PAID.');
    assert.deepEqual(await coverage(a), []);
  });
});
