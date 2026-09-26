import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';

/**
 * Cartera integrada con el mayor (140), con casos reales contra PostgreSQL:
 *
 *   A. préstamo con comisión de originación (interés efectivo) y seguro
 *      (por cuenta de terceros): desembolso a cartera, reconocimiento de
 *      cargos, devengo por lote (idempotente), cobro parcial que liquida lo
 *      reconocido, cobro total, anulación con reverso enlazado;
 *   B. mora devengada, condonación, provisión por tramos de la empresa,
 *      castigo con maker-checker contra la provisión y recuperación;
 *   C. concurrencia e idempotencia del motor, y guardas de la base;
 *   D. devengo diario y conciliación cartera ↔ mayor con drill-down.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: cartera devengada integrada con el mayor (140)', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const loanAccounting = await import('../src/modules/accounting/loan-accounting.service.js');
  const logic = await import('../src/modules/accounting/loan-accounting.logic.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');
  const { postLateFeeWaiver } = await import('../src/modules/collections/late-fee-waiver.service.js');

  let f: CashFixture;   // devengo al vencimiento: casos A, B y C
  let g: CashFixture;   // devengo diario y sin política de provisión: caso D

  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 140);
    f = await seedCashTenant(setup, { label: 'Cartera' });
    g = await seedCashTenant(setup, { label: 'Diario' });
    for (const fixture of [f, g]) {
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenantId]);
      await setup.query(
        `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
         SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'`,
        [fixture.tenantId]
      );
    }
    await setup.query(
      `UPDATE organizations
          SET cash_module_enabled = false,
              require_identity_document_for_disbursement = false,
              require_signed_contract_for_disbursement = false,
              require_signed_contract_copy_for_disbursement = false
        WHERE id = ANY($1::uuid[])`,
      [[f.tenantId, g.tenantId]]
    );
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [f, g]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query(
        'DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[f, g].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId])]
      );
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  // --- Peticiones --------------------------------------------------------------
  const asUser = (
    fixture: CashFixture, userId: string, body: unknown = {}, params: Record<string, string> = {},
    query: Record<string, unknown> = {}
  ) => {
    const request = fakeRequest(fixture, userId, { role: 'OWNER', permissions: ['*'], body, params }) as any;
    request.query = query;
    request.get = () => undefined;
    return request as Request;
  };
  const owner = (fixture: CashFixture, body: unknown = {}, params: Record<string, string> = {}, query: Record<string, unknown> = {}) =>
    asUser(fixture, fixture.ownerId, body, params, query);
  const handlerRequest = (
    fixture: CashFixture, userId: string, body: Record<string, unknown>,
    params: Record<string, string> = {}, idempotencyKey?: string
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
    branchContext: { ...fixture.branchContext, mode: 'BRANCH', branchId: fixture.branchId }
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
    assert.rejects(promise, (error: any) => error?.code === code || String(error?.message).startsWith(code), `esperaba ${code}`);
  const today = async (fixture: CashFixture) =>
    (await q(fixture, `SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [fixture.tenantId])).rows[0].d as string;

  // --- Lecturas --------------------------------------------------------------------
  /** Líneas de un asiento por su origen, con su préstamo. */
  async function lines(fixture: CashFixture, sourceType: string, sourceId: string, reversal = false) {
    const rows = (await q(fixture,
      `SELECT line.direction, account.code, line.amount::text AS amount, line.loan_id AS "loanId"
         FROM accounting_journal_entries entry
         JOIN accounting_journal_lines line ON line.entry_id = entry.id AND line.tenant_id = entry.tenant_id
         JOIN accounting_chart_of_accounts account ON account.id = line.account_id
        WHERE entry.tenant_id = $1 AND entry.source_type = $2 AND entry.source_id = $3
          AND (entry.reversal_of_entry_id IS NOT NULL) = $4
        ORDER BY line.direction DESC, account.code`,
      [fixture.tenantId, sourceType, sourceId, reversal])).rows;
    return rows.map((row: any) => `${row.direction} ${row.code} ${row.amount}`);
  }
  async function adjustments(fixture: CashFixture, loanId: string) {
    return (await q(fixture,
      `SELECT ajuste.id, ajuste.kind, ajuste.amount::text AS amount, ajuste.trigger_type AS "trigger",
              evento.status AS "eventStatus"
         FROM loan_accounting_adjustments ajuste
         LEFT JOIN accounting_events evento
           ON evento.tenant_id = ajuste.tenant_id AND evento.source_type = 'loan_accounting_adjustment'
          AND evento.source_id = ajuste.id
        WHERE ajuste.tenant_id = $1 AND ajuste.loan_id = $2
        ORDER BY ajuste.created_at, ajuste.kind`,
      [fixture.tenantId, loanId])).rows;
  }
  /** Saldo del mayor de una cuenta para un préstamo (débitos − créditos). */
  async function loanBalance(fixture: CashFixture, loanId: string, code: string) {
    return (await q(fixture,
      `SELECT coalesce(sum(CASE WHEN line.direction = 'DEBIT' THEN line.amount ELSE -line.amount END), 0)::numeric(18,2)::text AS b
         FROM accounting_journal_lines line
         JOIN accounting_chart_of_accounts account ON account.id = line.account_id AND account.tenant_id = line.tenant_id
        WHERE line.tenant_id = $1 AND line.loan_id = $2 AND account.code = $3`,
      [fixture.tenantId, loanId, code])).rows[0].b as string;
  }
  async function position(fixture: CashFixture, loanId: string, kind: string) {
    return (await q(fixture, `SELECT loan_accounting_kind_position_140($1, $2, $3)::numeric(18,2)::text AS p`,
      [fixture.tenantId, loanId, kind])).rows[0].p as string;
  }
  async function schedule(fixture: CashFixture, loanId: string) {
    return (await q(fixture,
      `SELECT installment_number AS n, due_date::text AS due, principal_amount::text AS principal,
              interest_amount::text AS interest, total_amount::text AS total, paid_amount::text AS paid
         FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND is_active ORDER BY installment_number`,
      [fixture.tenantId, loanId])).rows as Array<{ n: number; due: string; principal: string; interest: string; total: string; paid: string }>;
  }

  // --- Datos ------------------------------------------------------------------------
  async function seedReadyLoan(
    fixture: CashFixture,
    principal: number,
    charges: Array<{ description: string; amount: number; category?: string }> = [],
    productSnapshot: Record<string, unknown> = {}
  ) {
    const clientId = randomUUID();
    await q(fixture,
      `INSERT INTO clients
        (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
         approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1, $2, 'Marta', 'Peña', '8095550199', $3, $3, CURRENT_TIMESTAMP,
               'APPROVED', 'ACTIVE', $4, '{}'::jsonb, $5, $5)`,
      [clientId, fixture.tenantId, fixture.ownerId, fixture.policyVersionId, fixture.branchId]);
    const loanId = randomUUID();
    await q(fixture,
      `INSERT INTO loans (
         id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
         installment_count, frequency, planned_first_payment_date, total_interest, total_payable,
         status, created_by, approved_at, approved_by, charges, policy_version_id, policy_snapshot,
         product_snapshot, origin_branch_id, servicing_branch_id
       ) VALUES (
         $1, $2, $3, $4, 'DOP', $5, 24, 4, 'MONTHLY',
         ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + interval '1 month')::date,
         0, $5, 'READY_FOR_DISBURSEMENT', $6, CURRENT_TIMESTAMP, $6, $7::jsonb, $8, '{}'::jsonb,
         $9::jsonb, $10, $10
       )`,
      [loanId, fixture.tenantId, clientId, `PG-DEV-${randomUUID().slice(0, 6)}`, principal,
        fixture.ownerId, JSON.stringify(charges), fixture.policyVersionId, JSON.stringify(productSnapshot),
        fixture.branchId]);
    return loanId;
  }
  async function disburse(fixture: CashFixture, loanId: string) {
    const result = await invoke(postLoanDisbursement, handlerRequest(fixture, fixture.ownerId, {
      expectedLoanId: loanId, reason: 'Desembolso de prueba', method: 'TRANSFER'
    }, { id: loanId }, randomUUID()));
    assert.equal(result.status, 201, JSON.stringify(result.body));
    // El préstamo sembrado aquí no pasó por el alta: su total pagadero lo da el calendario.
    await q(fixture, `UPDATE loans SET total_payable = cuotas.total, total_interest = cuotas.interest
       FROM (SELECT sum(total_amount) AS total, sum(interest_amount) AS interest FROM installments
              WHERE tenant_id=$1 AND loan_id=$2 AND is_active) cuotas
      WHERE tenant_id=$1 AND id=$2`, [fixture.tenantId, loanId]);
    return result.body.id as string;
  }
  /** Simula el paso del tiempo: el préstamo se desembolsó `days` días antes. */
  async function age(fixture: CashFixture, loanId: string, days: number) {
    await q(fixture, `UPDATE loans SET disbursement_date = disbursement_date - $3::int,
                       interest_rate_effective_from = interest_rate_effective_from - $3::int
                      WHERE tenant_id=$1 AND id=$2`, [fixture.tenantId, loanId, days]);
    await q(fixture, `UPDATE installments SET due_date = due_date - $3::int WHERE tenant_id=$1 AND loan_id=$2`,
      [fixture.tenantId, loanId, days]);
  }
  const paymentBodies = new Map<string, Record<string, unknown>>();
  async function pay(fixture: CashFixture, loanId: string, amount: number, idempotencyKey = randomUUID()) {
    // Un reintento es la misma petición: mismo cuerpo, misma clave.
    const body = paymentBodies.get(idempotencyKey) ?? {
      loanId, amount, paymentDate: new Date().toISOString(), method: 'TRANSFER', paymentType: 'INSTALLMENT',
      collectorIsRecorder: true, idempotencyKey, reference: `TRX-${randomUUID().slice(0, 8)}`
    };
    paymentBodies.set(idempotencyKey, body);
    const result = await invoke(postPayments, handlerRequest(fixture, fixture.ownerId, body));
    assert.ok([200, 201].includes(result.status), JSON.stringify(result.body));
    return (result.body.id ?? result.body.payment?.id) as string;
  }
  const accrualRun = (fixture: CashFixture, runId = randomUUID()) =>
    loanAccounting.runLoanAccountingBatch({ tenantId: fixture.tenantId, actorId: fixture.ownerId, kind: 'ACCRUAL', runId });
  const minor = (value: string) => BigInt(Math.round(Number(value) * 100));
  const money = (value: bigint) => (Number(value) / 100).toFixed(2);

  await withBranch(f, () => loanAccounting.putLoanPolicy(owner(f, {
    recognitionBasis: 'ACCRUAL', interestAccrualMethod: 'DUE_DATE', accrualSuspensionDays: null,
    feeTreatments: [
      { category: 'ORIGINATION_FEE', treatment: 'EFFECTIVE_INTEREST' },
      { category: 'INSURANCE', treatment: 'PASS_THROUGH' }
    ],
    changeReason: 'Devengo al vencimiento para la prueba.'
  })));

  // =================================================================================
  let loanA: string;
  let interest1: string;
  await t.test('A1. desembolso a cartera y reconocimiento de cargos según su tratamiento', async () => {
    loanA = await seedReadyLoan(f, 10_000, [
      { description: 'Comisión de originación', amount: 300, category: 'ORIGINATION_FEE' },
      { description: 'Seguro de vida', amount: 100, category: 'INSURANCE' }
    ]);
    const disbursementId = await disburse(f, loanA);
    // El principal desembolsado es cartera (activo), nunca gasto.
    assert.deepEqual(await lines(f, 'loan_disbursement', disbursementId), ['DEBIT 1200 10000.00', 'CREDIT 1120 10000.00']);
    const [recognition] = await adjustments(f, loanA);
    assert.equal(recognition.kind, 'FEE_RECOGNITION');
    assert.equal(recognition.amount, '400.00');
    assert.equal(recognition.trigger, 'DISBURSEMENT');
    assert.equal(recognition.eventStatus, 'POSTED');
    // Comisión diferida (interés efectivo) y seguro por cuenta de terceros: ningún ingreso inmediato.
    assert.deepEqual(await lines(f, 'loan_accounting_adjustment', recognition.id),
      ['DEBIT 1230 400.00', 'CREDIT 1295 300.00', 'CREDIT 2910 100.00']);
    const entry = (await q(f, `SELECT source_module, entry_type, idempotency_key, entry_number FROM accounting_journal_entries
       WHERE tenant_id=$1 AND source_type='loan_accounting_adjustment' AND source_id=$2`, [f.tenantId, recognition.id])).rows[0];
    assert.equal(entry.source_module, 'LOANS');
    assert.equal(entry.entry_type, 'OPERATIONAL');
    assert.equal(entry.idempotency_key, `LOAN_FEE_RECOGNITION:loan_accounting_adjustment:${recognition.id}`);
    assert.ok(Number(entry.entry_number) > 0);
    const dims = (await q(f, `SELECT DISTINCT loan_id AS "loanId", client_id IS NOT NULL AS "hasClient"
       FROM accounting_journal_lines WHERE tenant_id=$1 AND entry_id=(SELECT journal_entry_id FROM accounting_events
       WHERE source_type='loan_accounting_adjustment' AND source_id=$2)`, [f.tenantId, recognition.id])).rows;
    assert.deepEqual(dims, [{ loanId: loanA, hasClient: true }], 'Cada línea lleva préstamo y cliente.');
    assert.equal(await position(f, loanA, 'FEE_RECOGNITION'), '400.00');
    assert.equal(await position(f, loanA, 'INTEREST_ACCRUAL'), '0.00', 'Nada vencido: nada devengado al vencimiento.');
  });

  await t.test('A2. devengo por lote: interés al vencer, comisión por interés efectivo; repetir no duplica', async () => {
    await age(f, loanA, 45);
    const rows = await schedule(f, loanA);
    interest1 = rows[0]!.interest;
    // Antes del lote la conciliación dice qué falta devengar, préstamo por préstamo.
    const pending = await withBranch(f, () => loanAccounting.portfolioReconciliationLoans(owner(f, {}, {}, { component: 'INTEREST' }))) as any;
    const pendingRow = pending.rows.find((row: any) => row.loanId === loanA);
    assert.equal(pendingRow.expected, interest1);
    assert.equal(pendingRow.pendingAccrual, interest1);
    assert.equal(pendingRow.unexplained, '0.00');

    const runId = randomUUID();
    const first = await accrualRun(f, runId);
    assert.equal(first.failed, 0, JSON.stringify(first.failures));
    const kinds = (await adjustments(f, loanA)).map((row: any) => [row.kind, row.amount]);
    const loan = (await q(f, `SELECT disbursement_date::text AS start, principal::text AS p FROM loans WHERE id=$1`, [loanA])).rows[0];
    const asOf = await today(f);
    const fraction = logic.effectiveInterestFraction({
      principalMinor: minor(loan.p), startDate: loan.start, asOf,
      flows: rows.map((row) => ({
        dueDate: row.due,
        amountMinor: minor(row.principal) + minor(row.interest)
          + (minor(row.total) - minor(row.principal) - minor(row.interest)) * 30000n / 40000n
      }))
    });
    const amortized = logic.fractionOf(30000n, fraction);
    assert.ok(amortized > 0n && amortized < 30000n, 'amortiza una parte, no todo');
    assert.deepEqual(
      kinds.map((row: string[]) => row.join(' ')).sort(),
      [`FEE_AMORTIZATION ${money(amortized)}`, 'FEE_RECOGNITION 400.00', `INTEREST_ACCRUAL ${interest1}`]
    );
    assert.equal(await loanBalance(f, loanA, '1210'), interest1);
    assert.equal(await loanBalance(f, loanA, '4100'), money(-(minor(interest1) + amortized)));
    assert.equal(await loanBalance(f, loanA, '1295'), money(-(30000n - amortized)));
    // La misma ejecución repetida y una nueva: nada que asentar.
    const again = await accrualRun(f, runId);
    const fresh = await accrualRun(f);
    assert.equal(again.adjustments + fresh.adjustments, 0);
    assert.equal((await adjustments(f, loanA)).length, 3);
    // Y la conciliación del préstamo cuadra en todos sus conceptos.
    const detail = await withBranch(f, () => loanAccounting.portfolioReconciliationLoan(owner(f, {}, { loanId: loanA }))) as any;
    for (const component of detail.components) {
      assert.equal(component.difference, '0.00', `${component.component} cuadra`);
    }
    assert.ok(detail.components.find((row: any) => row.component === 'INTEREST').lines.length >= 1, 'drill-down hasta la línea');
  });

  let partialPayment: string;
  await t.test('A3. cobro parcial: liquida lo reconocido por cobrar, no inventa ingreso', async () => {
    partialPayment = await pay(f, loanA, Number(interest1) + 200);
    assert.deepEqual(await lines(f, 'payment', partialPayment),
      [`DEBIT 1120 ${money(minor(interest1) + 20000n)}`, 'CREDIT 1210 ' + interest1, 'CREDIT 1230 200.00']);
    const components = (await q(f, `SELECT component, amount::text AS amount, role_code AS role FROM accounting_event_components
       WHERE tenant_id=$1 AND event_id=(SELECT id FROM accounting_events WHERE source_type='payment' AND source_id=$2) ORDER BY component`,
      [f.tenantId, partialPayment])).rows;
    assert.deepEqual(components, [
      { component: 'FEE_SETTLED', amount: '200.00', role: 'LOAN_FEE_RECEIVABLE' },
      { component: 'INTEREST_SETTLED', amount: interest1, role: 'INTEREST_RECEIVABLE' }
    ]);
    assert.equal(await position(f, loanA, 'INTEREST_ACCRUAL'), '0.00');
    assert.equal(await position(f, loanA, 'FEE_RECOGNITION'), '200.00');
  });

  let payoff: string;
  await t.test('A4. cobro total: capital a cartera, interés futuro a ingreso, comisión diferida amortizada', async () => {
    const rows = await schedule(f, loanA);
    const outstanding = rows.reduce((total, row) => total + minor(row.total) - minor(row.paid), 0n);
    const futureInterest = rows.slice(1).reduce((total, row) => total + minor(row.interest), 0n);
    payoff = await pay(f, loanA, Number(money(outstanding)));
    assert.deepEqual(await lines(f, 'payment', payoff), [
      `DEBIT 1120 ${money(outstanding)}`, 'CREDIT 1200 10000.00', 'CREDIT 1230 200.00', `CREDIT 4100 ${money(futureInterest)}`
    ], 'La recuperación de capital nunca es ingreso.');
    assert.equal((await q(f, `SELECT status::text FROM loans WHERE id=$1`, [loanA])).rows[0].status, 'PAID');
    // Saldado: todo lo reconocido por cobrar en cero y la comisión diferida amortizada entera.
    for (const code of ['1200', '1210', '1230', '1295']) {
      assert.equal(await loanBalance(f, loanA, code), '0.00', `${code} en cero`);
    }
    assert.equal(await loanBalance(f, loanA, '2910'), '-100.00', 'El seguro se debe al tercero, no es ingreso.');
    assert.equal(await position(f, loanA, 'FEE_AMORTIZATION'), '300.00');
  });

  await t.test('A5. anulación: reverso enlazado al original y el devengo vuelve a lo que el préstamo debe', async () => {
    const voided = await invoke(postPaymentVoid, handlerRequest(f, f.ownerId, { reason: 'Transferencia devuelta' }, { id: payoff }));
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    const original = (await q(f, `SELECT id, status, reversed_by_entry_id, correlation_id FROM accounting_journal_entries
       WHERE tenant_id=$1 AND source_type='payment' AND source_id=$2 AND reversal_of_entry_id IS NULL`, [f.tenantId, payoff])).rows[0];
    const reversal = (await q(f, `SELECT id, entry_type, reversal_of_entry_id, correlation_id FROM accounting_journal_entries
       WHERE tenant_id=$1 AND source_type='payment' AND source_id=$2 AND reversal_of_entry_id IS NOT NULL`, [f.tenantId, payoff])).rows[0];
    assert.equal(original.status, 'REVERSED');
    assert.equal(original.reversed_by_entry_id, reversal.id);
    assert.equal(reversal.reversal_of_entry_id, original.id);
    assert.equal(reversal.entry_type, 'REVERSAL');
    assert.equal(reversal.correlation_id, original.correlation_id, 'El reverso hereda la correlación.');
    const reversedLines = (await q(f, `SELECT count(*)::int AS n FROM accounting_journal_lines WHERE tenant_id=$1 AND entry_id=$2 AND loan_id=$3`,
      [f.tenantId, reversal.id, loanA])).rows[0].n;
    assert.ok(reversedLines >= 3, 'El reverso conserva el préstamo de cada línea.');
    assert.equal(await loanBalance(f, loanA, '1200'), money(1_000_000n));
    assert.equal(await loanBalance(f, loanA, '1230'), '200.00');
    // La comisión deja de estar amortizada entera: el préstamo vuelve a estar vivo.
    const amortization = (await adjustments(f, loanA)).filter((row: any) => row.kind === 'FEE_AMORTIZATION' && row.trigger === 'PAYMENT_VOID');
    assert.equal(amortization.length, 1);
    assert.ok(Number(amortization[0].amount) < 0, 'se desamortiza lo que la anulación devolvió');
    assert.deepEqual((await lines(f, 'loan_accounting_adjustment', amortization[0].id)).map((line) => line.split(' ').slice(0, 2).join(' ')),
      ['DEBIT 4100', 'CREDIT 1295']);
  });

  // =================================================================================
  let loanB: string;
  await t.test('B1. mora devengada, condonación que la reduce y provisión por tramos de la empresa', async () => {
    loanB = await seedReadyLoan(f, 10_000, [], { lateFeeMode: 'FLAT', lateFeePercent: 0, fixedPenalty: 25, gracePeriodDays: 0 });
    await disburse(f, loanB);
    await age(f, loanB, 75);
    await accrualRun(f);
    const rows = await schedule(f, loanB);
    const asOf = await today(f);
    const dueInterest = rows.filter((row) => row.due <= asOf).reduce((total, row) => total + minor(row.interest), 0n);
    assert.equal(await loanBalance(f, loanB, '1210'), money(dueInterest));
    assert.equal(await loanBalance(f, loanB, '1220'), '25.00', 'la penalidad de la cuota vencida más antigua');
    assert.equal(await loanBalance(f, loanB, '4200'), '-25.00');
    const oldest = (await q(f, `SELECT id FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1`, [f.tenantId, loanB])).rows[0].id;
    const waived = await invoke(postLateFeeWaiver, handlerRequest(f, f.ownerId, {
      installmentId: oldest, amount: 10, reason: 'Acuerdo de pago', idempotencyKey: randomUUID()
    }, { loanId: loanB }));
    assert.equal(waived.status, 201, JSON.stringify(waived.body));
    const waiverAdjustment = (await adjustments(f, loanB)).find((row: any) => row.trigger === 'WAIVER');
    assert.equal(waiverAdjustment.amount, '-10.00');
    assert.deepEqual(await lines(f, 'loan_accounting_adjustment', waiverAdjustment.id), ['DEBIT 4200 10.00', 'CREDIT 1220 10.00']);

    // Sin política publicada no hay provisión: la base no impone tramos.
    await rejects(loanAccounting.runLoanAccountingBatch({ tenantId: g.tenantId, actorId: g.ownerId, kind: 'PROVISION', runId: randomUUID() }),
      'ACCOUNTING_CREDIT_LOSS_POLICY_REQUIRED');
    await withBranch(f, () => loanAccounting.putCreditLossPolicy(owner(f, {
      exposureBase: 'PRINCIPAL', changeReason: 'Tramos de la empresa, no regulatorios.',
      buckets: [{ minDaysPastDue: 0, ratePercent: 1 }, { minDaysPastDue: 30, ratePercent: 25 }, { minDaysPastDue: 120, ratePercent: 100 }]
    })));
    const provision = await loanAccounting.runLoanAccountingBatch({ tenantId: f.tenantId, actorId: f.ownerId, kind: 'PROVISION', runId: randomUUID() });
    assert.equal(provision.failed, 0, JSON.stringify(provision.failures));
    assert.equal(await loanBalance(f, loanB, '1290'), '-2500.00', '25 % de 10,000 con más de 30 días de atraso');
    assert.equal(await loanBalance(f, loanB, '5100'), '2500.00');
    // Una política publicada no se edita.
    await rejects(q(f, `UPDATE accounting_credit_loss_policies SET exposure_base='PRINCIPAL_AND_ACCRUED' WHERE tenant_id=$1`, [f.tenantId]),
      'ACCOUNTING_POLICY_IMMUTABLE');
  });

  let chargeOffId: string;
  await t.test('B2. castigo: maker-checker, provisión primero y el resto a pérdida', async () => {
    const requested = await withBranch(f, () => loanAccounting.requestChargeOff(owner(f, { loanId: loanB, reason: 'Incobrable tras gestión' }))) as any;
    chargeOffId = requested.id;
    assert.equal(requested.status, 'REQUESTED');
    await rejects(withBranch(f, () => loanAccounting.approveChargeOff(owner(f, { reason: 'Aprobado' }, { chargeOffId }))),
      'LOAN_CHARGE_OFF_SELF_APPROVAL');
    // La base tampoco lo acepta.
    await assert.rejects(q(f, `UPDATE loan_charge_offs SET status='REJECTED', decided_by=requested_by, decided_at=now(), decision_reason='Yo mismo' WHERE id=$1`, [chargeOffId]));
    const checker = asUser(f, f.officerId, { reason: 'Castigo aprobado por comité' }, { chargeOffId });
    const applied = await withBranch(f, () => loanAccounting.approveChargeOff(checker)) as any;
    assert.equal(applied.status, 'APPLIED');
    const interest = await position(f, loanB, 'INTEREST_ACCRUAL');
    assert.equal(interest, '0.00');
    const gross = minor(applied.principalAmount) + minor(applied.interestAmount) + minor(applied.lateFeeAmount) + minor(applied.feeAmount);
    assert.equal(applied.allowanceUsed, '2500.00');
    assert.equal(applied.lossAmount, money(gross - 250000n));
    assert.deepEqual(await lines(f, 'loan_charge_off', chargeOffId), [
      'DEBIT 1290 2500.00', `DEBIT 5110 ${applied.lossAmount}`, 'CREDIT 1200 10000.00',
      `CREDIT 1210 ${applied.interestAmount}`, 'CREDIT 1220 15.00'
    ]);
    for (const code of ['1200', '1210', '1220', '1290']) {
      assert.equal(await loanBalance(f, loanB, code), '0.00', `${code} dado de baja`);
    }
    // Castigado: no devenga ni provisiona, ni por el motor ni por SQL.
    const next = await accrualRun(f);
    assert.equal(next.failed, 0);
    assert.equal((await adjustments(f, loanB)).filter((row: any) => row.trigger === 'BATCH').length, 2, 'sin ajustes nuevos');
    await rejects(q(f, `INSERT INTO loan_accounting_adjustments (tenant_id, loan_id, kind, operational_date, position_before, target, amount, trigger_type, run_key, created_by)
      VALUES ($1,$2,'INTEREST_ACCRUAL',CURRENT_DATE,0,1,1,'MANUAL','sql',$3)`, [f.tenantId, loanB, f.ownerId]), 'LOAN_CHARGED_OFF');
    const summary = await withBranch(f, () => loanAccounting.portfolioReconciliation(owner(f))) as any;
    assert.equal(summary.chargedOff.loans, 1);
  });

  await t.test('B3. recuperación posterior: caja contra recuperaciones, nunca contra cartera', async () => {
    const recovery = await pay(f, loanB, 1_000);
    assert.deepEqual(await lines(f, 'payment', recovery), ['DEBIT 1120 1000.00', 'CREDIT 4400 1000.00']);
    assert.equal(await loanBalance(f, loanB, '1200'), '0.00');
    const voided = await invoke(postPaymentVoid, handlerRequest(f, f.ownerId, { reason: 'Cheque sin fondos' }, { id: recovery }));
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    assert.deepEqual(await lines(f, 'payment', recovery, true), ['DEBIT 4400 1000.00', 'CREDIT 1120 1000.00']);
  });

  // =================================================================================
  await t.test('C1. concurrencia: cuatro sincronizaciones simultáneas asientan una sola vez', async () => {
    const loanC = await seedReadyLoan(f, 5_000);
    await disburse(f, loanC);
    await age(f, loanC, 40);
    const sync = (runKey: string) => withTenant(f.tenantId, (client) => loanAccounting.syncLoanAccounting(client, {
      tenantId: f.tenantId, loanId: loanC, actorId: f.ownerId, trigger: 'MANUAL', runKey
    }));
    const results = await Promise.all([sync('a'), sync('b'), sync('c'), sync('a')]);
    const posted = results.flatMap((result) => result.adjustments).filter((row) => row.kind === 'INTEREST_ACCRUAL');
    assert.equal(posted.length, 1, 'un solo devengo');
    const accruals = (await adjustments(f, loanC)).filter((row: any) => row.kind === 'INTEREST_ACCRUAL');
    assert.equal(accruals.length, 1);
    assert.equal(await loanBalance(f, loanC, '1210'), accruals[0].amount);
    // Un pago reintentado con la misma clave es el mismo pago: sin devengos repetidos.
    const key = randomUUID();
    const first = await pay(f, loanC, 50, key);
    const replay = await pay(f, loanC, 50, key);
    assert.equal(first, replay);
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM accounting_events WHERE tenant_id=$1 AND source_type='payment' AND source_id=$2`, [f.tenantId, first])).rows[0].n, 1);
  });

  await t.test('C2. guardas de la base: posición vieja, posición negativa, rol del componente y clase de cuenta', async () => {
    const loanC = (await q(f, `SELECT loan_id AS id FROM loan_accounting_adjustments WHERE tenant_id=$1 AND trigger_type='MANUAL' LIMIT 1`, [f.tenantId])).rows[0].id;
    // Un ajuste calculado sobre una posición que ya cambió se rechaza.
    await rejects(q(f, `INSERT INTO loan_accounting_adjustments (tenant_id, loan_id, kind, operational_date, position_before, target, amount, trigger_type, run_key, created_by)
      VALUES ($1,$2,'INTEREST_ACCRUAL',CURRENT_DATE,0,1,1,'MANUAL',$3,$4)`, [f.tenantId, loanC, randomUUID(), f.ownerId]), 'LOAN_ACCOUNTING_POSITION_STALE');
    // Hechos de prueba sobre cobros propios (un hecho vivo por origen).
    const paymentRow = async () => (await q(f,
      `INSERT INTO payments (tenant_id, loan_id, receipt_number, currency, amount, payment_date, method, payment_type, received_by, status,
         operational_date, balance_before, balance_after, recorded_by, collection_branch_id, collection_branch_source, payment_channel,
         cash_link_status, synchronized_at)
       VALUES ($1, $2, $3, 'DOP', 1, CURRENT_TIMESTAMP, 'TRANSFER', 'INSTALLMENT', $4, 'CONFIRMED', CURRENT_DATE, 1, 0, $4, $5,
         'LOAN_SERVICING_BRANCH', 'BANK', 'DIRECT_OWNER', CURRENT_TIMESTAMP) RETURNING id`,
      [f.tenantId, loanC, `PG-${randomUUID().slice(0, 10).toUpperCase()}`, f.ownerId, f.branchId])).rows[0].id as string;
    const withEvent = (work: (client: any, eventId: string) => Promise<unknown>) => async () => {
      const sourceId = await paymentRow();
      return withTenant(f.tenantId, async (client) => {
        const event = (await client.query(
          `INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount,
             description, status, idempotency_key, created_by)
           VALUES ($1,$2,'LOAN_PAYMENT_BANK','payment',$3,CURRENT_DATE,'DOP',1,'Prueba','PENDING',$4,$5) RETURNING id`,
          [f.tenantId, f.branchId, sourceId, `prueba:${randomUUID()}`, f.ownerId])).rows[0].id;
        return work(client, event);
      });
    };
    // Un hecho no puede liquidar más de lo reconocido por cobrar.
    await rejects(withEvent((client, event) => client.query(
      `INSERT INTO accounting_event_components (tenant_id, event_id, component, amount, loan_id) VALUES ($1,$2,'INTEREST_SETTLED',99999,$3)`,
      [f.tenantId, event, loanC]))(), 'LOAN_ACCOUNTING_POSITION_NEGATIVE');
    // El capital es cartera: su componente no puede apuntar a un ingreso ni invertirse.
    await rejects(withEvent((client, event) => client.query(
      `INSERT INTO accounting_event_components (tenant_id, event_id, component, amount, role_code) VALUES ($1,$2,'PRINCIPAL',1,'INTEREST_INCOME')`,
      [f.tenantId, event]))(), 'ACCOUNTING_COMPONENT_ROLE_MISMATCH');
    await rejects(withEvent((client, event) => client.query(
      `INSERT INTO accounting_event_components (tenant_id, event_id, component, amount, direction) VALUES ($1,$2,'PRINCIPAL',1,'DEBIT')`,
      [f.tenantId, event]))(), 'ACCOUNTING_COMPONENT_ROLE_MISMATCH');
    // La recuperación solo existe para un préstamo castigado.
    await rejects(withEvent((client, event) => client.query(
      `INSERT INTO accounting_event_components (tenant_id, event_id, component, amount, loan_id) VALUES ($1,$2,'RECOVERY',1,$3)`,
      [f.tenantId, event, loanC]))(), 'ACCOUNTING_COMPONENT_INVALID');
    // Un rol de ingreso no puede apuntar a un activo; el desembolso no puede debitar un gasto.
    const cash = (await q(f, `SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='1101'`, [f.tenantId])).rows[0].id;
    const expense = (await q(f, `SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='5300'`, [f.tenantId])).rows[0].id;
    const bank = (await q(f, `SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='1120'`, [f.tenantId])).rows[0].id;
    await rejects(q(f, `INSERT INTO accounting_account_roles (tenant_id, role_code, currency, account_id, change_reason, created_by)
      VALUES ($1,'INTEREST_INCOME','DOP',$2,'Prueba',$3)`, [f.tenantId, cash, f.ownerId]), 'ACCOUNTING_ROLE_ACCOUNT_CLASS_MISMATCH');
    await rejects(q(f, `INSERT INTO accounting_operation_mappings (tenant_id, operation_type, currency, debit_account_id, credit_account_id, change_reason, created_by)
      VALUES ($1,'LOAN_DISBURSEMENT','DOP',$2,$3,'Prueba',$4)`, [f.tenantId, expense, bank, f.ownerId]), 'ACCOUNTING_MAPPING_ACCOUNT_CLASS_MISMATCH');
  });

  // =================================================================================
  await t.test('D1. devengo diario: el interés de la cuota corre por días dentro de su período', async () => {
    await withBranch(g, () => loanAccounting.putLoanPolicy(owner(g, {
      recognitionBasis: 'ACCRUAL', interestAccrualMethod: 'DAILY', accrualSuspensionDays: null,
      feeTreatments: [], changeReason: 'Devengo diario.'
    })));
    const loanD = await seedReadyLoan(g, 12_000);
    await disburse(g, loanD);
    await age(g, loanD, 10);
    await accrualRun(g);
    const [first] = await schedule(g, loanD);
    const start = (await q(g, `SELECT disbursement_date::text AS d FROM loans WHERE id=$1`, [loanD])).rows[0].d;
    const asOf = await today(g);
    const expected = logic.interestReceivableTarget({
      installments: [{
        installmentNumber: 1, dueDate: first!.due, principalMinor: minor(first!.principal), interestMinor: minor(first!.interest),
        totalMinor: minor(first!.total), interestPaidMinor: 0n, chargesPaidMinor: 0n
      }],
      startDate: start, asOf, method: 'DAILY'
    });
    assert.ok(expected > 0n && expected < minor(first!.interest));
    assert.equal(await loanBalance(g, loanD, '1210'), money(expected));
    // Política versionada: la historia queda, la vigente es la última.
    const policy = await withBranch(g, () => loanAccounting.getLoanPolicy(owner(g))) as any;
    assert.equal(policy.policy.interestAccrualMethod, 'DAILY');
    assert.equal(policy.history[0].version, 1);
    const summary = await withBranch(g, () => loanAccounting.portfolioReconciliation(owner(g))) as any;
    assert.equal(summary.matches, true, JSON.stringify(summary.components));
  });
});
