import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * Auditoría de correcciones y reversos operativos: ejercita, con los handlers
 * reales y sin tocar el core, lo que el inventario no encontró probado en un
 * mismo lugar. Anular un cobro (ordinario o abono a capital REDUCE_TERM) fuera
 * de empresa, sucursal o cartera; dos anulaciones seguidas o a la vez; la
 * condonación de mora por encima de lo debido o simultánea; y la edición de un
 * préstamo ya desembolsado. Ningún rechazo puede dejar efecto financiero,
 * contable ni de auditoría.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

const CUOTA = '1531.32';
const SNAPSHOT = {
  name: 'Producto semanal', lateFeeMode: 'DAILY', lateFeePercent: 36,
  gracePeriodDays: 0, fixedPenalty: 0, calculationMethod: 'FRENCH_AMORTIZATION'
};
const CUADRO = [
  ['1475.94', '55.38'], ['1482.75', '48.57'], ['1489.59', '41.73'], ['1496.47', '34.85'],
  ['1503.37', '27.95'], ['1510.31', '21.01'], ['1517.28', '14.04'], ['1524.29', '7.04']
] as const;

function shift(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

test('PostgreSQL: correcciones y reversos operativos', { skip: !enabled }, async (t) => {
  const { pool } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { recordTenantPolicyVersion } = await import('../src/core/policies/tenant-policy.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');
  const { postLateFeeWaiver } = await import('../src/modules/collections/late-fee-waiver.service.js');
  const { paymentDueContext } = await import('../src/modules/payments/payment-due-context.service.js');
  const { patchLoan } = await import('../src/modules/loans/loan-lifecycle.service.js');

  interface Fixture {
    tenantId: string; ownerId: string; clientId: string;
    mainBranch: string; northBranch: string; operationalDate: string;
  }
  const setup = await pool.connect();
  const fixtures: Fixture[] = [];
  t.after(async () => {
    for (const item of fixtures) await purgeTenant(setup, item.tenantId);
    if (fixtures.length) {
      await setup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [fixtures.map((item) => item.ownerId)]);
    }
    setup.release();
  });
  const setTenant = (client: PoolClient, tenantId: string) =>
    client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);

  async function createTenant(label: string): Promise<Fixture> {
    const tenantId = randomUUID();
    const ownerId = randomUUID();
    const roleId = randomUUID();
    const clientId = randomUUID();
    const suffix = randomUUID().slice(0, 8);
    await setup.query(
      `INSERT INTO organizations (id, name, slug, currency, timezone)
       VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
      [tenantId, `Reversos ${label}`, `reversals-${suffix}`]
    );
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES ($1, $2, $3, $4, 'integration-test')`,
      [ownerId, `Owner ${label}`, `reversals-${suffix}`, `reversals-${suffix}@example.test`]
    );
    const fixture: Fixture = { tenantId, ownerId, clientId, mainBranch: '', northBranch: '', operationalDate: '' };
    fixtures.push(fixture);
    await setTenant(setup, tenantId);
    await setup.query(
      `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
       VALUES ($1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true)`,
      [roleId, tenantId]
    );
    await setup.query(
      `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'OWNER', $3)`,
      [tenantId, ownerId, roleId]
    );
    await setup.query(
      `INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason, created_by)
       VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
      [randomUUID(), tenantId, ownerId]
    );
    await setup.query(
      `UPDATE organizations SET current_policy_version_id = (
         SELECT id FROM tenant_policy_versions WHERE tenant_id = $1) WHERE id = $1`,
      [tenantId]
    );
    await setup.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
       SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'`,
      [tenantId]
    );
    await setup.query(
      `INSERT INTO clients
        (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by,
         reviewed_at, approval_status, status, policy_version_id, policy_snapshot)
       VALUES ($1, $2, 'Cliente', $3, '8095550101', $4, $4, CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE',
               (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb)`,
      [clientId, tenantId, `Reversos ${label}`, ownerId]
    );
    await recordTenantPolicyVersion(setup, tenantId, ownerId, 'Política inicial de la prueba.');
    fixture.mainBranch = (await setup.query(
      'SELECT id FROM branches WHERE tenant_id = $1 AND is_main = true', [tenantId]
    )).rows[0].id;
    fixture.northBranch = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1,'NORTE','Norte','ACTIVE',false,'America/Santo_Domingo',$2,'DOP') RETURNING id`,
      [tenantId, ownerId]
    )).rows[0].id;
    fixture.operationalDate = (await setup.query(
      `SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS date FROM organizations WHERE id = $1`,
      [tenantId]
    )).rows[0].date;
    return fixture;
  }

  /**
   * Préstamo semanal de ocho cuotas desembolsado en la sucursal principal.
   * `overdue`: la #1 cobrada y #2/#3 vencidas (mora); si no, todas futuras.
   */
  async function createLoan(fixture: Fixture, overdue: boolean): Promise<string> {
    const loanId = randomUUID();
    const firstDue = shift(fixture.operationalDate, overdue ? -20 : 7);
    await setTenant(setup, fixture.tenantId);
    await setup.query(
      `INSERT INTO loans
        (id, tenant_id, client_id, loan_number, principal, annual_interest_rate,
         installment_count, frequency, disbursement_date, first_payment_date,
         planned_first_payment_date, total_interest, total_payable, status,
         created_by, currency, product_snapshot, interest_rate_day_count,
         policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1, $2, $3, $4, 12000.00, 24.0000, 8, 'WEEKLY', $5::date, $6::date, $6::date,
               250.57, 12250.57, 'DISBURSED', $7, 'DOP', $8::jsonb, 'ACTUAL_365',
               (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb, $9, $9)`,
      [loanId, fixture.tenantId, fixture.clientId, `REV-${randomUUID().slice(0, 10)}`,
        shift(firstDue, -7), firstDue, fixture.ownerId, JSON.stringify(SNAPSHOT), fixture.mainBranch]
    );
    await setup.query(
      `INSERT INTO loan_disbursements (tenant_id, loan_id, idempotency_key, request_hash, operational_date, disbursed_by, status)
       VALUES ($1, $2, $3, repeat('a', 64), $4::date, $5, 'CONFIRMED')`,
      [fixture.tenantId, loanId, randomUUID(), shift(firstDue, -7), fixture.ownerId]
    );
    let balanceCents = 1225057;
    const ids: string[] = [];
    for (let n = 1; n <= 8; n += 1) {
      const [principal, interest] = CUADRO[n - 1]!;
      const total = n === 8 ? '1531.33' : CUOTA;
      balanceCents -= Math.round(Number(total) * 100);
      const paid = overdue && n === 1;
      const row = await setup.query<{ id: string }>(
        `INSERT INTO installments
          (tenant_id, loan_id, installment_number, due_date, principal_amount, interest_amount,
           total_amount, paid_amount, balance_after, status, paid_at)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10::installment_status,
                 CASE WHEN $10 = 'PAID' THEN CURRENT_TIMESTAMP END)
         RETURNING id`,
        [fixture.tenantId, loanId, n, shift(firstDue, 7 * (n - 1)), principal, interest, total,
          paid ? total : '0.00', (balanceCents / 100).toFixed(2), paid ? 'PAID' : 'PENDING']
      );
      ids.push(row.rows[0]!.id);
    }
    if (overdue) {
      const paymentId = randomUUID();
      await setup.query(
        `INSERT INTO payments (
           id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method, payment_type,
           received_by, status, classification, operational_date, balance_before, balance_after,
           recorded_by, payment_channel, cash_link_status, synchronized_at, collection_branch_id)
         VALUES ($1, $2, $3, $4, 'DOP', $5, CURRENT_TIMESTAMP - interval '1 day', 'CASH', 'INSTALLMENT', $6,
                 'CONFIRMED', 'INSTALLMENT_REGULAR', $7::date, 12250.57, 10719.25, $6, 'IN_PERSON',
                 'DIRECT_OWNER', CURRENT_TIMESTAMP, $8)`,
        [paymentId, fixture.tenantId, loanId, `REC-REV-${randomUUID().slice(0, 8)}`, CUOTA,
          fixture.ownerId, firstDue, fixture.mainBranch]
      );
      await setup.query(
        `INSERT INTO payment_allocations (tenant_id, payment_id, installment_id, installment_number_snapshot,
           amount, principal_amount, interest_amount, late_fee_amount, charges_amount, other_amount)
         VALUES ($1, $2, $3, 1, $4, $5, $6, 0, 0, 0)`,
        [fixture.tenantId, paymentId, ids[0], CUOTA, CUADRO[0][0], CUADRO[0][1]]
      );
    }
    return loanId;
  }

  const ownerAuth = (fixture: Fixture) => ({
    userId: fixture.ownerId, tenantId: fixture.tenantId, membershipId: randomUUID(),
    sessionId: randomUUID(), role: 'OWNER', roleId: randomUUID(), roleCode: 'OWNER',
    roleName: 'Propietario', permissions: ['*'], authVersion: 1, requiresPasswordChange: false,
    email: 'owner@example.test', sessionDurationMinutes: 240, cnf: { jkt: 'integration-test' }
  });
  const collectorAuth = (fixture: Fixture) => ({
    ...ownerAuth(fixture), userId: randomUUID(), role: 'CUSTOM', roleCode: 'COLLECTOR',
    roleName: 'Cobrador', permissions: ['payments.void', 'collections.late-fee.waive', 'loans.edit', 'portfolio.assigned']
  });
  const branches = (fixture: Fixture) => [
    { id: fixture.mainBranch, code: 'PRINCIPAL', name: 'Principal', isMain: true, isPrimary: true },
    { id: fixture.northBranch, code: 'NORTE', name: 'Norte', isMain: false, isPrimary: false }
  ];
  const mainContext = (fixture: Fixture) => ({
    mode: 'BRANCH', branchId: fixture.mainBranch, canViewAll: true,
    allowedBranchIds: [fixture.mainBranch, fixture.northBranch], branches: branches(fixture)
  });
  const northOnly = (fixture: Fixture) => ({
    mode: 'BRANCH', branchId: fixture.northBranch, canViewAll: false,
    allowedBranchIds: [fixture.northBranch], branches: branches(fixture).slice(1)
  });

  /** Handler real, con su contexto de sucursal; los errores controlados vuelven como respuesta. */
  async function call(
    handler: (req: any, res: any, next: (error?: unknown) => void) => unknown,
    input: { auth: Record<string, unknown>; branch: Record<string, unknown>;
      body?: unknown; params?: Record<string, string> }
  ): Promise<{ status: number; body: any }> {
    let status = 200;
    let body: any;
    let failure: unknown;
    const req = {
      auth: input.auth, branchContext: input.branch, body: input.body ?? {},
      params: input.params ?? {}, query: {}, headers: {}, get: () => undefined
    };
    const res = {
      status(code: number) { status = code; return res; },
      json(value: unknown) { body = value; return res; }
    };
    await runWithBranchContext(input.branch as never, () =>
      handler(req, res, (error?: unknown) => { failure = error; }) as Promise<void>);
    if (failure) {
      const error = failure as { status?: number; name?: string };
      if (error.status) return { status: error.status, body: error };
      if (error.name === 'ZodError') return { status: 400, body: error };
      throw failure;
    }
    return { status, body };
  }

  async function pay(fixture: Fixture, loanId: string, extra: Record<string, unknown>) {
    return call(postPayments as never, {
      auth: ownerAuth(fixture), branch: mainContext(fixture),
      body: {
        loanId, paymentDate: new Date().toISOString(), method: 'TRANSFER',
        collectorIsRecorder: true, idempotencyKey: randomUUID(), reference: 'REV-AUDIT', ...extra
      }
    });
  }
  const voidPayment = (fixture: Fixture, paymentId: string, auth = ownerAuth(fixture),
    branch: Record<string, unknown> = mainContext(fixture), reason = 'Cobro registrado por error en la prueba.') =>
    call(postPaymentVoid as never, { auth, branch, params: { id: paymentId }, body: { reason } });

  /** Hechos que una anulación produce: estado, reversos contables y auditoría. */
  async function voidEffects(fixture: Fixture, paymentId: string) {
    await setTenant(setup, fixture.tenantId);
    const row = (await setup.query(
      `SELECT p.status,
              (SELECT count(*)::int FROM financial_reversals r
                WHERE r.tenant_id = p.tenant_id AND r.operation_id = p.id) AS reversals,
              (SELECT count(*)::int FROM accounting_events e
                WHERE e.tenant_id = p.tenant_id AND e.source_type = 'payment' AND e.source_id = p.id
                  AND e.reversal_of_event_id IS NOT NULL) AS accounting_reversals,
              (SELECT count(*)::int FROM audit_logs a
                WHERE a.tenant_id = p.tenant_id AND a.action = 'PAYMENT_VOIDED' AND a.entity_id = p.id) AS audits,
              (SELECT count(*)::int FROM payment_receipts r
                WHERE r.tenant_id = p.tenant_id AND r.payment_id = p.id) AS receipts
         FROM payments p WHERE p.tenant_id = $1 AND p.id = $2`,
      [fixture.tenantId, paymentId]
    )).rows[0];
    return row as { status: string; reversals: number; accounting_reversals: number; audits: number; receipts: number };
  }

  const a = await createTenant('A');
  const b = await createTenant('B');

  await t.test('anular fuera de empresa, sucursal o cartera no deja ningún efecto', async () => {
    const loanId = await createLoan(a, true);
    const paid = await pay(a, loanId, { amount: 500, paymentType: 'INSTALLMENT' });
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    const crossTenant = await voidPayment(b, paid.body.id);
    assert.equal(crossTenant.status, 404);
    const crossBranch = await voidPayment(a, paid.body.id, ownerAuth(a), northOnly(a));
    assert.equal(crossBranch.status, 404);
    const crossPortfolio = await voidPayment(a, paid.body.id, collectorAuth(a));
    assert.equal(crossPortfolio.status, 404);
    const effects = await voidEffects(a, paid.body.id);
    assert.deepEqual(
      { status: effects.status, reversals: effects.reversals, accounting: effects.accounting_reversals, audits: effects.audits },
      { status: 'CONFIRMED', reversals: 0, accounting: 0, audits: 0 }
    );
    const noReason = await voidPayment(a, paid.body.id, ownerAuth(a), mainContext(a), '');
    assert.equal(noReason.status, 400);
    assert.equal((await voidEffects(a, paid.body.id)).status, 'CONFIRMED');
  });

  await t.test('segunda anulación y anulaciones simultáneas: un solo reverso, un solo evento', async () => {
    const loanId = await createLoan(a, true);
    const first = await pay(a, loanId, { amount: 700, paymentType: 'INSTALLMENT' });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const racing = await Promise.all([voidPayment(a, first.body.id), voidPayment(a, first.body.id)]);
    assert.deepEqual(racing.map((item) => item.status).sort(), [200, 409]);
    assert.equal(racing.find((item) => item.status === 409)!.body.code, 'PAYMENT_ALREADY_VOIDED');
    const again = await voidPayment(a, first.body.id);
    assert.equal(again.status, 409);
    const effects = await voidEffects(a, first.body.id);
    assert.equal(effects.status, 'VOIDED');
    assert.equal(effects.reversals, 1, 'un solo registro de reverso con su snapshot');
    assert.ok(effects.accounting_reversals <= 1, 'como mucho un reverso contable del cobro');
    assert.equal(effects.audits, 1, 'una sola auditoría de éxito');
    assert.equal(effects.receipts, 1, 'el recibo histórico se conserva');
    // La auditoría del reverso lleva la moneda del cobro: sin ella la
    // bitácora leía el saldo en la moneda de la empresa.
    const voidAudit = (await setup.query(
      `SELECT metadata FROM audit_logs WHERE tenant_id = $1 AND action = 'PAYMENT_VOIDED' AND entity_id = $2`,
      [a.tenantId, first.body.id]
    )).rows[0].metadata;
    assert.equal(voidAudit.currency, 'DOP');
    assert.equal(voidAudit.reason, 'Cobro registrado por error en la prueba.');
    // El contexto de cobro vuelve a pedir lo que el cobro había saldado.
    const due = await call(async (req, res) => res.json(await paymentDueContext(req)), {
      auth: ownerAuth(a), branch: mainContext(a), params: { loanId }
    });
    assert.deepEqual(due.body.installments.map((item: any) => item.installmentNumber), [2, 3]);
    assert.equal(due.body.installments[0].outstandingAmount, Number(CUOTA));
  });

  await t.test('anular un abono a capital REDUCE_TERM devuelve el cronograma exacto', async () => {
    const loanId = await createLoan(a, false);
    await setTenant(setup, a.tenantId);
    const schedule = async () => (await setup.query(
      `SELECT installment_number AS n, due_date::text AS due, total_amount::text AS total,
              principal_amount::text AS principal, interest_amount::text AS interest, status::text AS status
         FROM installments WHERE tenant_id = $1 AND loan_id = $2 AND is_active = true
        ORDER BY installment_number`, [a.tenantId, loanId]
    )).rows;
    const loanTotals = async () => (await setup.query(
      `SELECT installment_count, total_payable::text, total_interest::text, terms_revision
         FROM loans WHERE tenant_id = $1 AND id = $2`, [a.tenantId, loanId]
    )).rows[0];
    const before = { schedule: await schedule(), loan: await loanTotals() };
    const prepay = await pay(a, loanId, { amount: 3000, paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_TERM' });
    assert.equal(prepay.status, 201, JSON.stringify(prepay.body));
    const during = await schedule();
    assert.notDeepEqual(during, before.schedule, 'el abono cambió el cronograma');
    const voided = await voidPayment(a, prepay.body.id);
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    assert.deepEqual(await schedule(), before.schedule);
    const loanAfter = await loanTotals();
    assert.deepEqual(
      { count: loanAfter.installment_count, payable: loanAfter.total_payable, interest: loanAfter.total_interest },
      { count: before.loan.installment_count, payable: before.loan.total_payable, interest: before.loan.total_interest }
    );
    const effects = await voidEffects(a, prepay.body.id);
    assert.equal(effects.status, 'VOIDED');
    assert.equal(effects.reversals, 1);
    assert.equal(effects.audits, 1);
  });

  await t.test('condonación: no supera lo debido, ni en paralelo; fuera de cartera no existe', async () => {
    const loanId = await createLoan(a, true);
    const due = await call(async (req, res) => res.json(await paymentDueContext(req)), {
      auth: ownerAuth(a), branch: mainContext(a), params: { loanId }
    });
    const target = due.body.installments[0];
    assert.ok(target.lateFeeAmount > 0);
    const waive = (amount: number, auth = ownerAuth(a)) => call(postLateFeeWaiver as never, {
      auth, branch: mainContext(a), params: { loanId },
      body: { installmentId: target.id, amount, reason: 'Acuerdo comercial verificado.', idempotencyKey: randomUUID() }
    });
    const above = await waive(Number((target.lateFeeAmount + 0.01).toFixed(2)));
    assert.equal(above.status, 422);
    const foreign = await waive(0.01, collectorAuth(a));
    assert.equal(foreign.status, 404);
    // Dos condonaciones simultáneas del total: el lock del préstamo deja pasar una.
    const racing = await Promise.all([waive(target.lateFeeAmount), waive(target.lateFeeAmount)]);
    assert.deepEqual(racing.map((item) => item.status).sort(), [201, 422]);
    await setTenant(setup, a.tenantId);
    const waived = await setup.query(
      `SELECT count(*)::int AS n, sum(amount)::text AS total FROM loan_late_fee_waivers
        WHERE tenant_id = $1 AND installment_id = $2`, [a.tenantId, target.id]
    );
    assert.equal(waived.rows[0].n, 1);
    const waiverAudit = (await setup.query(
      `SELECT metadata FROM audit_logs WHERE tenant_id = $1 AND action = 'LOAN_LATE_FEE_WAIVED' AND entity_id = $2`,
      [a.tenantId, loanId]
    )).rows;
    assert.equal(waiverAudit.length, 1, 'el intento rechazado no deja auditoría de éxito');
    assert.equal(waiverAudit[0].metadata.currency, 'DOP');
    assert.equal(Number(waived.rows[0].total), target.lateFeeAmount);
  });

  await t.test('condonación: la misma clave para otra operación es un conflicto claro, sin efecto', async () => {
    const loanId = await createLoan(a, true);
    const otherLoanId = await createLoan(a, true);
    const dueOf = async (id: string) => (await call(async (req, res) => res.json(await paymentDueContext(req)), {
      auth: ownerAuth(a), branch: mainContext(a), params: { loanId: id }
    })).body.installments as Array<{ id: string; lateFeeAmount: number }>;
    const [first] = await dueOf(loanId);
    const [, second] = await dueOf(loanId);
    const [foreign] = await dueOf(otherLoanId);
    const key = randomUUID();
    const waive = (fixture: Fixture, id: string, installmentId: string, amount: number) => call(postLateFeeWaiver as never, {
      auth: ownerAuth(fixture), branch: mainContext(fixture), params: { loanId: id },
      body: { installmentId, amount, reason: 'Acuerdo comercial verificado.', idempotencyKey: key }
    });
    const original = await waive(a, loanId, first!.id, 1);
    assert.equal(original.status, 201, JSON.stringify(original.body));
    // Mismo pedido: se reconoce como el mismo registro.
    const replay = await waive(a, loanId, first!.id, 1);
    assert.deepEqual({ status: replay.status, code: replay.body.code }, { status: 409, code: 'REPLAYED' });
    // Otra cuota, otro importe u otro préstamo con la misma clave: conflicto.
    for (const attempt of [
      await waive(a, loanId, second!.id, 1),
      await waive(a, loanId, first!.id, 2),
      await waive(a, otherLoanId, foreign!.id, 1)
    ]) {
      assert.equal(attempt.status, 409);
      assert.equal(attempt.body.code, 'IDEMPOTENCY_CONFLICT');
      assert.equal(attempt.body.message,
        'Esta solicitud utiliza una referencia de operación que ya fue empleada para otro registro.');
      const text = JSON.stringify(attempt.body);
      assert.ok(!text.includes(loanId) && !text.includes(first!.id), 'no expone el registro original');
    }
    // A la vez, una clave nueva en dos préstamos: uno registra, el otro choca.
    const racingKey = randomUUID();
    const [[raceA], [raceB]] = [await dueOf(loanId), await dueOf(otherLoanId)];
    const race = await Promise.all([
      call(postLateFeeWaiver as never, { auth: ownerAuth(a), branch: mainContext(a), params: { loanId },
        body: { installmentId: raceA!.id, amount: 1, reason: 'Acuerdo comercial verificado.', idempotencyKey: racingKey } }),
      call(postLateFeeWaiver as never, { auth: ownerAuth(a), branch: mainContext(a), params: { loanId: otherLoanId },
        body: { installmentId: raceB!.id, amount: 1, reason: 'Acuerdo comercial verificado.', idempotencyKey: racingKey } })
    ]);
    assert.deepEqual(race.map((item) => item.status).sort(), [201, 409]);
    assert.equal(race.find((item) => item.status === 409)!.body.code, 'IDEMPOTENCY_CONFLICT');
    // Otra empresa con la misma clave no choca: las claves son de cada empresa.
    const bLoan = await createLoan(b, true);
    const [bInstallment] = await (async () => (await call(async (req, res) => res.json(await paymentDueContext(req)), {
      auth: ownerAuth(b), branch: mainContext(b), params: { loanId: bLoan }
    })).body.installments)();
    assert.equal((await waive(b, bLoan, bInstallment.id, 1)).status, 201);
    await setTenant(setup, a.tenantId);
    const rows = await setup.query(
      'SELECT count(*)::int AS n, sum(amount)::text AS total FROM loan_late_fee_waivers WHERE tenant_id = $1 AND idempotency_key = $2',
      [a.tenantId, key]
    );
    assert.deepEqual({ n: rows.rows[0].n, total: Number(rows.rows[0].total) }, { n: 1, total: 1 });
  });

  await t.test('un préstamo desembolsado no se edita: 409 sin auditoría ni cambio', async () => {
    const loanId = await createLoan(a, true);
    const edited = await call(patchLoan as never, {
      auth: ownerAuth(a), branch: mainContext(a), params: { id: loanId },
      body: { principal: 15000, reason: 'Intento de corrección posterior al desembolso.' }
    });
    assert.equal(edited.status, 409, JSON.stringify(edited.body));
    await setTenant(setup, a.tenantId);
    const row = (await setup.query(
      `SELECT principal::text, terms_revision,
              (SELECT count(*)::int FROM audit_logs WHERE tenant_id = $1 AND entity_id = $2
                 AND action = 'LOAN_UPDATED') AS audits
         FROM loans WHERE tenant_id = $1 AND id = $2`, [a.tenantId, loanId]
    )).rows[0];
    assert.equal(Number(row.principal), 12000);
    assert.equal(row.audits, 0);
  });
});
