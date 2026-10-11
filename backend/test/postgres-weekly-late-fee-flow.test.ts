import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import pg, { type PoolClient } from 'pg';
import type { Request, Response } from 'express';
import { postgresTestClock } from './helpers/postgres-test-clock.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { closeDatabase } from '../src/core/database/database.js';
import { recordTenantPolicyVersion } from '../src/core/policies/tenant-policy.service.js';
import { postPayments } from '../src/modules/payments/payment-registration.service.js';
import { previewPayment } from '../src/modules/payments/payment-preview.service.js';
import { paymentDueContext } from '../src/modules/payments/payment-due-context.service.js';
import { postLateFeeWaiver } from '../src/modules/collections/late-fee-waiver.service.js';
import { getLoansById } from '../src/modules/loans/loans.service.js';
import { getLateFeeWorkbench } from '../src/modules/collections/late-fee-workbench.service.js';
import {
  annotateLateFees,
  lateFeeTermsFromLoan,
  outstandingLateFeesByLoan,
  settledLateFeeByInstallment
} from '../src/modules/loans/late-fee.repository.js';
import { daysBetween } from '../src/modules/loans/late-fee.js';
import { currentLoans, ensureDefaultBuckets } from '../src/modules/portfolio-aging/portfolio-aging.repository.js';
import { minorToMoneyNumber, moneyToMinor } from '../src/shared/money.js';

/**
 * El flujo completo de cuotas, atraso, mora y cobro sobre el escenario
 * semanal observado en el ambiente, contra PostgreSQL real y el rol runtime:
 *
 *   préstamo de 12,000 al 24 % en 8 cuotas semanales de 1,531.32, mora DAILY
 *   36 % anual (ACTUAL_365), cuota #1 pagada, #2 con 13 días de atraso y #3
 *   con 6, #4 vence mañana.
 *
 * El reloj JS/SQL se controla en fixtures desechables; las fechas siguen la zona empresarial, así
 * que los importes son los mismos cualquier día que se ejecute: 19.63 + 9.06
 * de mora, 3,062.64 vencido, 3,091.33 para poner al día, 10,719.25 de saldo.
 *
 * Se comprueba lo que cada camino devuelve —sugerencia de cuota exigible,
 * previsualización, cobro, ficha, banco de mora, cartera vencida— y que todos
 * dicen la misma cifra; después, lo que pasa con pagos exactos, parciales,
 * sobrepago, condonación, reintento, concurrencia y el cambio de fecha
 * operativa.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';
const { Pool } = pg;
const databaseUrl = new URL(connectionString);
const useLocalSocket = process.env.APP_TEST_USE_TCP !== '1'
  && ['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname);
const poolOptions = useLocalSocket
  ? {
      host: '/tmp',
      port: Number(databaseUrl.port || 5432),
      database: databaseUrl.pathname.slice(1),
      user: decodeURIComponent(databaseUrl.username),
      password: decodeURIComponent(databaseUrl.password)
    }
  : { connectionString };

after(async () => { await closeDatabase(); });

const CUOTA = '1531.32';
const SNAPSHOT = {
  name: 'Producto semanal', lateFeeMode: 'DAILY', lateFeePercent: 36,
  gracePeriodDays: 0, fixedPenalty: 0, calculationMethod: 'FRENCH_AMORTIZATION'
};
// Capital e interés por cuota del cuadro francés real del ambiente.
const CUADRO = [
  ['1475.94', '55.38'], ['1482.75', '48.57'], ['1489.59', '41.73'], ['1496.47', '34.85'],
  ['1503.37', '27.95'], ['1510.31', '21.01'], ['1517.28', '14.04'], ['1524.29', '7.04']
] as const;

function shift(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

async function setTenant(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
}

interface Fixture {
  tenantId: string;
  userId: string;
  clientId: string;
  branch: { id: string; code: string; name: string };
  operationalDate: string;
}

async function createTenant(client: PoolClient, label: string): Promise<Fixture> {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const roleId = randomUUID();
  const clientId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  await client.query(
    `INSERT INTO organizations (id, name, slug, currency, timezone)
     VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
    [tenantId, `Prueba ${label}`, `weekly-${suffix}`]
  );
  await client.query(
    `INSERT INTO users (id, name, username, email, password_hash)
     VALUES ($1, $2, $3, $4, 'integration-test')`,
    [userId, `Owner ${label}`, `weekly-${suffix}`, `weekly-${suffix}@example.test`]
  );
  await setTenant(client, tenantId);
  await client.query(
    `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
     VALUES ($1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true)`,
    [roleId, tenantId]
  );
  await client.query(
    `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'OWNER', $3)`,
    [tenantId, userId, roleId]
  );
  await client.query(
    `INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason, created_by)
     VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
    [randomUUID(), tenantId, userId]
  );
  await client.query(
    `UPDATE organizations SET current_policy_version_id = (
       SELECT id FROM tenant_policy_versions WHERE tenant_id = $1) WHERE id = $1`,
    [tenantId]
  );
  await client.query(
    `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
     SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'`,
    [tenantId]
  );
  await client.query(
    `INSERT INTO clients
      (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by,
       reviewed_at, approval_status, status, policy_version_id, policy_snapshot)
     VALUES ($1, $2, 'Cliente', $3, '8095550101', $4, $4, CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE',
             (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb)`,
    [clientId, tenantId, `Moroso ${label}`, userId]
  );
  // La política vigente se materializa desde la organización (zona horaria incluida).
  await recordTenantPolicyVersion(client, tenantId, userId, 'Política inicial de la prueba.');
  const branch = await client.query<{ id: string; code: string; name: string }>(
    `SELECT id, code, name FROM branches WHERE tenant_id = $1 AND is_main = true`, [tenantId]
  );
  const context = await client.query<{ date: string }>(
    `SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS date FROM organizations WHERE id = $1`,
    [tenantId]
  );
  return { tenantId, userId, clientId, branch: branch.rows[0]!, operationalDate: context.rows[0]!.date };
}

/** Un préstamo semanal con la #1 pagada y #2/#3 vencidas hace 13 y 6 días. */
async function createWeeklyLoan(client: PoolClient, fixture: Fixture, label: string): Promise<{ loanId: string; installments: Array<{ id: string; number: number; dueDate: string }> }> {
  const loanId = randomUUID();
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const firstDue = shift(fixture.operationalDate, -20);
  await client.query(
    `INSERT INTO loans
      (id, tenant_id, client_id, loan_number, principal, annual_interest_rate,
       installment_count, frequency, disbursement_date, first_payment_date,
       planned_first_payment_date, total_interest, total_payable, status,
       created_by, currency, product_snapshot, interest_rate_day_count,
       policy_version_id, policy_snapshot)
     VALUES ($1, $2, $3, $4, 12000.00, 24.0000, 8, 'WEEKLY', $5::date, $6::date, $6::date,
             250.57, 12250.57, 'DISBURSED', $7, 'DOP', $8::jsonb, 'ACTUAL_365',
             (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb)`,
    [loanId, fixture.tenantId, fixture.clientId, `PRE-SEM-${label}-${suffix}`,
      shift(fixture.operationalDate, -27), firstDue, fixture.userId, JSON.stringify(SNAPSHOT)]
  );
  await client.query(
    `INSERT INTO loan_disbursements (tenant_id, loan_id, idempotency_key, request_hash, operational_date, disbursed_by, status)
     VALUES ($1, $2, $3, repeat('a', 64), $4::date, $5, 'CONFIRMED')`,
    [fixture.tenantId, loanId, randomUUID(), shift(fixture.operationalDate, -27), fixture.userId]
  );
  let balance = moneyToMinor('12250.57');
  const installments: Array<{ id: string; number: number; dueDate: string }> = [];
  for (let n = 1; n <= 8; n += 1) {
    const [principal, interest] = CUADRO[n - 1]!;
    const total = n === 8 ? '1531.33' : CUOTA;
    balance -= moneyToMinor(total);
    const dueDate = shift(firstDue, 7 * (n - 1));
    const row = await client.query<{ id: string }>(
      `INSERT INTO installments
        (tenant_id, loan_id, installment_number, due_date, principal_amount, interest_amount,
         total_amount, paid_amount, balance_after, status, paid_at)
       VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10::installment_status,
               CASE WHEN $10 = 'PAID' THEN CURRENT_TIMESTAMP END)
       RETURNING id`,
      [fixture.tenantId, loanId, n, dueDate, principal, interest, total,
        n === 1 ? total : '0.00', minorToMoneyNumber(balance).toFixed(2), n === 1 ? 'PAID' : 'PENDING']
    );
    installments.push({ id: row.rows[0]!.id, number: n, dueDate });
  }
  // La #1 se cobró a tiempo: el pago y su asignación existen como los deja el registro.
  const paymentId = randomUUID();
  await client.query(
    `INSERT INTO payments (
       id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method, payment_type,
       received_by, status, classification, operational_date, balance_before, balance_after,
       recorded_by, payment_channel, cash_link_status, synchronized_at)
     VALUES ($1, $2, $3, $4, 'DOP', $5, CURRENT_TIMESTAMP, 'CASH', 'INSTALLMENT', $6, 'CONFIRMED',
             'INSTALLMENT_REGULAR', $7::date, 12250.57, 10719.25, $6, 'IN_PERSON', 'DIRECT_OWNER', CURRENT_TIMESTAMP)`,
    [paymentId, fixture.tenantId, loanId, `REC-SEM-${suffix}`, CUOTA, fixture.userId, firstDue]
  );
  await client.query(
    `INSERT INTO payment_allocations (tenant_id, payment_id, installment_id, installment_number_snapshot,
       amount, principal_amount, interest_amount, late_fee_amount, charges_amount, other_amount)
     VALUES ($1, $2, $3, 1, $4, $5, $6, 0, 0, 0)`,
    [fixture.tenantId, paymentId, installments[0]!.id, CUOTA, CUADRO[0][0], CUADRO[0][1]]
  );
  return { loanId, installments };
}

function authRequest(fixture: Fixture, body: Record<string, unknown>, params: Record<string, string> = {}): Request {
  return {
    query: {}, params, body, get: () => undefined, headers: {},
    auth: {
      userId: fixture.userId, tenantId: fixture.tenantId, membershipId: randomUUID(), sessionId: randomUUID(),
      role: 'OWNER', roleId: randomUUID(), roleCode: 'OWNER', roleName: 'Propietario', permissions: ['*'],
      authVersion: 1, requiresPasswordChange: false, email: 'owner@example.test',
      sessionDurationMinutes: 240, cnf: { jkt: 'integration-test' }
    },
    branchContext: {
      mode: 'BRANCH', branchId: fixture.branch.id, canViewAll: true, allowedBranchIds: [fixture.branch.id],
      branches: [{ id: fixture.branch.id, code: fixture.branch.code, name: fixture.branch.name, isMain: true, isPrimary: true }]
    }
  } as unknown as Request;
}

async function handle(handler: (req: Request, res: Response, next: (e?: unknown) => void) => unknown, req: Request): Promise<{ status: number; body: any }> {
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

const pay = (fixture: Fixture, loanId: string, amount: string, idempotencyKey = randomUUID()) =>
  handle(postPayments, authRequest(fixture, {
    loanId, amount: Number(amount), paymentDate: new Date().toISOString(), method: 'CASH',
    paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey
  }));
const dueContext = (fixture: Fixture, loanId: string) =>
  paymentDueContext(authRequest(fixture, {}, { loanId }));
const preview = (fixture: Fixture, loanId: string, amount: string) =>
  previewPayment(authRequest(fixture, { loanId, amount: Number(amount), paymentType: 'INSTALLMENT' }));
const loanDetail = async (fixture: Fixture, loanId: string) =>
  (await handle(getLoansById, authRequest(fixture, {}, { id: loanId }))).body;
const workbench = async (fixture: Fixture) =>
  (await handle(getLateFeeWorkbench, authRequest(fixture, {}))).body;

async function installmentRows(client: PoolClient, tenantId: string, loanId: string) {
  const result = await client.query(
    `SELECT installment_number AS n, status::text AS status,
            (total_amount - paid_amount)::text AS remaining, paid_amount::text AS paid
       FROM installments WHERE tenant_id = $1 AND loan_id = $2 AND is_active = true
      ORDER BY installment_number`,
    [tenantId, loanId]
  );
  return result.rows as Array<{ n: number; status: string; remaining: string; paid: string }>;
}

async function allocationsOf(client: PoolClient, tenantId: string, paymentId: string) {
  const result = await client.query(
    `SELECT installment_number_snapshot AS n, amount::text, principal_amount::text AS principal,
            interest_amount::text AS interest, late_fee_amount::text AS "lateFee", charges_amount::text AS charges
       FROM payment_allocations WHERE tenant_id = $1 AND payment_id = $2 ORDER BY installment_number_snapshot`,
    [tenantId, paymentId]
  );
  return result.rows;
}

/** La mora del préstamo calculada por el motor con la fecha operativa vigente. */
async function engineLateFee(client: PoolClient, tenantId: string, loanId: string, operationalDate: string) {
  const loan = await client.query(
    `SELECT product_snapshot AS "productSnapshot", interest_rate_day_count AS "interestRateDayCount" FROM loans WHERE tenant_id = $1 AND id = $2`,
    [tenantId, loanId]
  );
  const rows = await client.query(
    `SELECT id, installment_number AS "installmentNumber", due_date::text AS "dueDate",
            total_amount::text AS "totalAmount", paid_amount::text AS "paidAmount"
       FROM installments WHERE tenant_id = $1 AND loan_id = $2 AND is_active = true ORDER BY installment_number`,
    [tenantId, loanId]
  );
  const anotadas = annotateLateFees(rows.rows, {
    terms: lateFeeTermsFromLoan(loan.rows[0]!),
    operationalDate,
    settled: await settledLateFeeByInstallment(client, tenantId, loanId)
  });
  return {
    perInstallment: new Map(anotadas.map((c) => [c.installmentNumber as number, c.lateFeeDueMinor])),
    totalMinor: anotadas.reduce((s, c) => s + c.lateFeeDueMinor, 0n)
  };
}

/** Todas las pantallas dicen la misma mora: motor, sugerencia, banco, cartera. */
async function assertReconciled(client: PoolClient, fixture: Fixture, loanId: string, operationalDate: string, label: string) {
  const engine = await engineLateFee(client, fixture.tenantId, loanId, operationalDate);
  const perLoan = await outstandingLateFeesByLoan(client, fixture.tenantId, [loanId], operationalDate);
  assert.equal(moneyToMinor(String(perLoan.get(loanId))), engine.totalMinor, `${label}: cobranza ≠ motor`);
  const due = await dueContext(fixture, loanId);
  const dueTotal = due.installments.reduce((s, i) => s + moneyToMinor(String(i.lateFeeAmount)), 0n);
  assert.equal(dueTotal, engine.totalMinor, `${label}: cuota exigible ≠ motor`);
  for (const item of due.installments) {
    assert.equal(moneyToMinor(String(item.lateFeeAmount)), engine.perInstallment.get(item.installmentNumber) ?? 0n, `${label}: cuota #${item.installmentNumber}`);
  }
  await ensureDefaultBuckets(client, fixture.tenantId);
  const aging = await currentLoans(client, fixture.tenantId, operationalDate, false, fixture.userId, {
    page: 1, limit: 100, bucketCode: '', search: '', productId: '', collectorId: '', geography: '',
    guaranteeType: '', currency: '', collectionStatus: '', dueFrom: '', dueTo: '', promiseStatus: '', branchId: ''
  } as never);
  const row = aging.find((r) => r.id === loanId);
  if (row) {
    assert.equal(moneyToMinor(String(row.lateFeeAmount)), engine.totalMinor, `${label}: cartera vencida ≠ motor`);
    const rows = await installmentRows(client, fixture.tenantId, loanId);
    const remaining = rows.reduce((s, r) => s + moneyToMinor(r.remaining), 0n);
    assert.equal(moneyToMinor(String(row.totalOutstanding)), remaining + engine.totalMinor, `${label}: total pendiente de cartera`);
  } else {
    assert.equal(engine.totalMinor, 0n, `${label}: el préstamo ya no tiene saldo pero sí mora`);
  }
  const detail = await loanDetail(fixture, loanId);
  const detailTotal = detail.installments.reduce((s: bigint, i: any) => s + moneyToMinor(String(i.lateFeeOutstanding)), 0n);
  assert.equal(detailTotal, engine.totalMinor, `${label}: ficha ≠ motor`);
  return engine;
}

/** Mueve la fecha operativa un día (o más) hacia adelante sin tocar el reloj. */
async function advanceOperationalDate(client: PoolClient, fixture: Fixture): Promise<string> {
  // De UTC-12 a UTC+14: entre ambas siempre hay al menos un día natural.
  await client.query(`UPDATE organizations SET timezone = 'Etc/GMT-14' WHERE id = $1`, [fixture.tenantId]);
  await recordTenantPolicyVersion(client, fixture.tenantId, fixture.userId, 'Cambio de zona para avanzar la fecha operativa.');
  const context = await client.query<{ date: string }>(
    `SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS date FROM organizations WHERE id = $1`,
    [fixture.tenantId]
  );
  assert.ok(context.rows[0]!.date > fixture.operationalDate, 'la fecha operativa debe avanzar');
  return context.rows[0]!.date;
}

test('PostgreSQL: cuotas semanales, atraso, mora y cobro de extremo a extremo', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const instants = [
    '2024-02-15T18:00:00Z', // contained week, one-day timezone advance
    '2024-03-01T11:00:00Z', // leap-February/month boundary, two days
    '2025-01-01T11:00:00Z', // year boundary, two days
    '2026-10-10T11:00:00Z', // original Audit15 failing clock
    '2026-10-10T18:00:00Z'  // same calendar day, one day
  ];
  const clock = postgresTestClock(t, instants[0]!);
  for (const instant of instants) await t.test(`controlled weekly flow at ${instant}`, async () => {
  clock.set(instant);
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    // La fecha operativa debe ser la de UTC-12 para que el avance posterior sea de un día exacto o más.
    fixture = await createTenant(client, 'Semanal');
    await client.query(`UPDATE organizations SET timezone = 'Etc/GMT+12' WHERE id = $1`, [fixture.tenantId]);
    await recordTenantPolicyVersion(client, fixture.tenantId, fixture.userId, 'Zona UTC-12 para la prueba.');
    fixture.operationalDate = (await client.query<{ date: string }>(
      `SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS date FROM organizations WHERE id = $1`, [fixture.tenantId]
    )).rows[0]!.date;
    const today = fixture.operationalDate;

    const A = await createWeeklyLoan(client, fixture, 'A');
    const B = await createWeeklyLoan(client, fixture, 'B');
    const C = await createWeeklyLoan(client, fixture, 'C');
    const D = await createWeeklyLoan(client, fixture, 'D');
    const E = await createWeeklyLoan(client, fixture, 'E');
    const loans = { A, B, C, D, E };

    // --- 1. Periodicidad: el calendario es semanal de verdad. ---------------------
    const stored = await client.query(`SELECT frequency::text AS frequency FROM loans WHERE id = $1`, [A.loanId]);
    assert.equal(stored.rows[0]!.frequency, 'WEEKLY');
    for (let i = 1; i < A.installments.length; i += 1) {
      assert.equal(daysBetween(A.installments[i - 1]!.dueDate, A.installments[i]!.dueDate), 7);
    }
    assert.equal(daysBetween(A.installments[1]!.dueDate, today), 13);
    assert.equal(daysBetween(A.installments[2]!.dueDate, today), 6);
    assert.equal(daysBetween(today, A.installments[3]!.dueDate), 1);

    // --- 2. El escenario observado, en cada camino. ------------------------------
    const due = await dueContext(fixture, A.loanId);
    assert.equal(due.balance, 10719.25, 'saldo = suma de cuotas pendientes');
    assert.equal(due.amount, 3091.33, 'total para poner al día');
    assert.deepEqual(
      due.installments.map((i) => [i.installmentNumber, i.outstandingAmount, i.lateFeeAmount, i.settlementAmount]),
      [[2, 1531.32, 19.63, 1550.95], [3, 1531.32, 9.06, 1540.38]]
    );
    const previewed = await preview(fixture, A.loanId, '3091.33');
    assert.deepEqual(previewed.allocation, { capital: 2972.34, interest: 90.3, lateFee: 28.69, charges: 0, other: 0 });
    assert.equal(previewed.balanceBefore, 10747.94, 'saldo + mora antes del cobro');
    assert.equal(previewed.balanceAfter, 7656.61);
    assert.equal(previewed.installmentsSettled, 2);
    assert.equal(previewed.overdueInstallmentsAfter, 0);

    const detail = await loanDetail(fixture, A.loanId);
    assert.equal(detail.balance, 10719.25, 'la ficha enseña el saldo del calendario');
    assert.equal(detail.amountPaid, 1531.32);
    assert.equal(detail.principalRemaining, 10524.06);
    assert.deepEqual(
      detail.installments.filter((i: any) => i.isOverdue).map((i: any) => [i.installmentNumber, i.lateFeeOutstanding, i.lateFeeDaily]),
      [[2, 19.63, 1.51], [3, 9.06, 1.51]]
    );
    const banco = await workbench(fixture);
    assert.equal(banco.totalLateFee, 143.45, 'cinco préstamos iguales: 5 × 28.69');
    assert.equal(banco.totalDailyAccrual, 15.1, '5 × 2 cuotas × 1.51');
    assert.equal(banco.items.find((i: any) => i.loanId === A.loanId).lateFeeTotal, 28.69);
    for (const [label, loan] of Object.entries(loans)) {
      const engine = await assertReconciled(client, fixture, loan.loanId, today, label);
      assert.equal(engine.totalMinor, 2869n);
    }

    // --- 3. Pago exacto para poner al día (A). ---------------------------------
    const keyA = randomUUID();
    const exact = await pay(fixture, A.loanId, '3091.33', keyA);
    assert.equal(exact.status, 201, JSON.stringify(exact.body));
    assert.equal(exact.body.balanceBefore, 10747.94);
    assert.equal(exact.body.balanceAfter, 7656.61, 'lo que queda del calendario, sin descontar la mora cobrada');
    assert.deepEqual(
      (await allocationsOf(client, fixture.tenantId, exact.body.id)).map((a) => [a.n, a.amount, a.principal, a.interest, a.lateFee]),
      [[2, '1550.95', '1482.75', '48.57', '19.63'], [3, '1540.38', '1489.59', '41.73', '9.06']]
    );
    let rows = await installmentRows(client, fixture.tenantId, A.loanId);
    assert.deepEqual(rows.slice(0, 4).map((r) => [r.n, r.status, r.remaining]), [[1, 'PAID', '0.00'], [2, 'PAID', '0.00'], [3, 'PAID', '0.00'], [4, 'PENDING', '1531.32']]);
    const afterA = await dueContext(fixture, A.loanId);
    assert.equal(afterA.balance, 7656.61);
    assert.equal(afterA.installments[0]!.installmentNumber, 4, 'la próxima cuota es la siguiente semanal');
    assert.equal((await assertReconciled(client, fixture, A.loanId, today, 'A tras pago')).totalMinor, 0n);
    // Reintento con la misma clave: el mismo pago, no otro.
    const replay = await pay(fixture, A.loanId, '3091.33', keyA);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.id, exact.body.id);
    assert.equal(replay.body.idempotentReplay, true);
    // Liquidar el resto: el saldo real, no el saldo menos la mora cobrada.
    const tooMuch = await pay(fixture, A.loanId, '7656.62');
    assert.equal(tooMuch.status, 400);
    assert.match(tooMuch.body.message, /7656\.61/);
    const settle = await pay(fixture, A.loanId, '7656.61');
    assert.equal(settle.status, 201, JSON.stringify(settle.body));
    assert.equal(settle.body.balanceAfter, 0);
    rows = await installmentRows(client, fixture.tenantId, A.loanId);
    assert.ok(rows.every((r) => r.status === 'PAID' && r.remaining === '0.00'), 'ninguna cuota queda con saldo');
    assert.equal((await client.query(`SELECT status::text AS s FROM loans WHERE id = $1`, [A.loanId])).rows[0]!.s, 'PAID');
    const paidDetail = await loanDetail(fixture, A.loanId);
    assert.equal(paidDetail.balance, 0);
    assert.equal(paidDetail.amountPaid, 12279.26, '12,250.57 del calendario + 28.69 de mora');

    // --- 4. Pago de solo las cuotas (B): la mora sale primero. ------------------
    const onlyInstallments = await pay(fixture, B.loanId, '3062.64');
    assert.equal(onlyInstallments.status, 201, JSON.stringify(onlyInstallments.body));
    assert.deepEqual([onlyInstallments.body.balanceBefore, onlyInstallments.body.balanceAfter], [10747.94, 7685.3]);
    assert.deepEqual(
      (await allocationsOf(client, fixture.tenantId, onlyInstallments.body.id)).map((a) => [a.n, a.amount, a.lateFee]),
      [[2, '1550.95', '19.63'], [3, '1511.69', '9.06']]
    );
    rows = await installmentRows(client, fixture.tenantId, B.loanId);
    assert.deepEqual(rows.slice(1, 3).map((r) => [r.n, r.status, r.remaining]), [[2, 'PAID', '0.00'], [3, 'PARTIAL', '28.69']]);
    let engineB = await assertReconciled(client, fixture, B.loanId, today, 'B tras pago');
    assert.equal(engineB.totalMinor, 0n, 'hoy ya no debe mora: la de hoy se cobró');
    assert.equal((await dueContext(fixture, B.loanId)).amount, 28.69);

    // --- 5. Parciales (C). ------------------------------------------------------
    const partials: Array<[string, Array<[number, string, string, string, string]>]> = [
      ['500.00', [[2, '500.00', '431.80', '48.57', '19.63']]],
      ['1000.00', [[2, '1000.00', '1000.00', '0.00', '0.00']]],
      ['1531.32', [[2, '50.95', '50.95', '0.00', '0.00'], [3, '1480.37', '1429.58', '41.73', '9.06']]],
      ['1560.01', [[3, '60.01', '60.01', '0.00', '0.00'], [4, '1500.00', '1465.15', '34.85', '0.00']]]
    ];
    for (const [amount, expected] of partials) {
      const result = await pay(fixture, C.loanId, amount);
      assert.equal(result.status, 201, `${amount}: ${JSON.stringify(result.body)}`);
      // El recibo cuadra: saldo antes − recibido = saldo después, mora incluida.
      assert.equal(
        moneyToMinor(String(result.body.balanceBefore)) - moneyToMinor(amount),
        moneyToMinor(String(result.body.balanceAfter)), `saldo tras ${amount}`
      );
      assert.deepEqual(
        (await allocationsOf(client, fixture.tenantId, result.body.id)).map((a) => [a.n, a.amount, a.principal, a.interest, a.lateFee]),
        expected, `reparto de ${amount}`
      );
      await assertReconciled(client, fixture, C.loanId, today, `C tras ${amount}`);
    }
    rows = await installmentRows(client, fixture.tenantId, C.loanId);
    assert.deepEqual(rows.slice(1, 5).map((r) => [r.n, r.status, r.remaining]), [[2, 'PAID', '0.00'], [3, 'PAID', '0.00'], [4, 'PARTIAL', '31.32'], [5, 'PENDING', '1531.32']]);
    const detailC = await loanDetail(fixture, C.loanId);
    assert.equal(detailC.amountPaid, 6122.65);
    assert.equal(detailC.balance, 6156.61, 'saldo = 10,719.25 − 4,562.64 pagados al calendario');
    const lateFeeC = await client.query(
      `SELECT SUM(a.late_fee_amount)::text AS total FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE p.loan_id = $1 AND p.status = 'CONFIRMED'`, [C.loanId]
    );
    assert.equal(lateFeeC.rows[0]!.total, '28.69', 'la mora se cobró una sola vez en total');

    // --- 6. Concurrencia (D): dos cobros a la vez no duplican la mora. ----------
    const [d1, d2] = await Promise.all([pay(fixture, D.loanId, '1531.32'), pay(fixture, D.loanId, '1531.32')]);
    assert.equal(d1.status, 201, JSON.stringify(d1.body));
    assert.equal(d2.status, 201, JSON.stringify(d2.body));
    const lateFeeD = await client.query(
      `SELECT SUM(a.late_fee_amount)::text AS late, SUM(a.amount - a.late_fee_amount)::text AS schedule
         FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
        WHERE p.loan_id = $1 AND p.status = 'CONFIRMED' AND p.id IN ($2, $3)`,
      [D.loanId, d1.body.id, d2.body.id]
    );
    assert.equal(lateFeeD.rows[0]!.late, '28.69');
    assert.equal(lateFeeD.rows[0]!.schedule, '3033.95');
    rows = await installmentRows(client, fixture.tenantId, D.loanId);
    assert.ok(rows.every((r) => moneyToMinor(r.remaining) >= 0n), 'ninguna cuota negativa');
    assert.equal(rows.reduce((s, r) => s + moneyToMinor(r.paid), 0n), moneyToMinor(CUOTA) + 303395n);
    await assertReconciled(client, fixture, D.loanId, today, 'D tras concurrencia');

    // --- 7. Condonación (E): total en una cuota, parcial en otra. --------------
    const waiveKey = randomUUID();
    const waiveFull = await handle(postLateFeeWaiver, authRequest(fixture, {
      installmentId: E.installments[1]!.id, amount: 19.63, reason: 'Retraso bancario comprobado por el cliente.', idempotencyKey: waiveKey
    }, { loanId: E.loanId }));
    assert.equal(waiveFull.status, 201, JSON.stringify(waiveFull.body));
    assert.deepEqual([waiveFull.body.lateFeeBefore, waiveFull.body.lateFeeAfter], [19.63, 0]);
    const waiveReplay = await handle(postLateFeeWaiver, authRequest(fixture, {
      installmentId: E.installments[1]!.id, amount: 19.63, reason: 'Retraso bancario comprobado por el cliente.', idempotencyKey: waiveKey
    }, { loanId: E.loanId }));
    assert.equal(waiveReplay.status, 409, 'la misma clave no condona dos veces');
    const waiveTooMuch = await handle(postLateFeeWaiver, authRequest(fixture, {
      installmentId: E.installments[2]!.id, amount: 9.07, reason: 'Más de lo que debe: no debe pasar.', idempotencyKey: randomUUID()
    }, { loanId: E.loanId }));
    assert.equal(waiveTooMuch.status, 422);
    const waivePartial = await handle(postLateFeeWaiver, authRequest(fixture, {
      installmentId: E.installments[2]!.id, amount: 5, reason: 'Acuerdo comercial parcial con el cliente.', idempotencyKey: randomUUID()
    }, { loanId: E.loanId }));
    assert.equal(waivePartial.status, 201);
    const engineE = await assertReconciled(client, fixture, E.loanId, today, 'E tras condonar');
    assert.equal(engineE.totalMinor, 406n, '0 en la #2 y 4.06 en la #3');
    assert.equal((await dueContext(fixture, E.loanId)).amount, 3066.7);
    const waivers = await client.query(`SELECT COUNT(*)::int AS n, SUM(amount)::text AS total FROM loan_late_fee_waivers WHERE loan_id = $1`, [E.loanId]);
    assert.deepEqual(waivers.rows[0], { n: 2, total: '24.63' });
    const auditRows = await client.query(`SELECT COUNT(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action = 'LOAN_LATE_FEE_WAIVED' AND entity_id = $2`, [fixture.tenantId, E.loanId]);
    assert.equal(auditRows.rows[0]!.n, 2, 'cada condonación deja auditoría');

    // --- 8. Auditoría del cobro: el pago se reconstruye sin el estado actual. ----
    const receipt = await client.query(`SELECT snapshot FROM payment_receipts WHERE payment_id = $1`, [exact.body.id]);
    const snapshot = receipt.rows[0]!.snapshot;
    assert.equal(snapshot.operationalDate, today);
    assert.deepEqual(snapshot.allocation, { capital: 2972.34, interest: 90.3, lateFee: 28.69, charges: 0, other: 0 });
    assert.deepEqual([snapshot.balanceBefore, snapshot.balanceAfter], [10747.94, 7656.61]);
    const financial = await client.query(`SELECT COUNT(*)::int AS n FROM payment_financial_snapshots WHERE payment_id = $1`, [exact.body.id]);
    assert.equal(financial.rows[0]!.n, 1);

    // --- 9. Invariantes globales. ------------------------------------------------
    const invariants = await client.query(
      `SELECT
         (SELECT COUNT(*) FROM installments WHERE tenant_id = $1 AND paid_amount > total_amount)::int AS overpaid,
         (SELECT COUNT(*) FROM payments p WHERE p.tenant_id = $1 AND p.status = 'CONFIRMED'
            AND p.amount <> (SELECT COALESCE(SUM(a.amount), 0) FROM payment_allocations a WHERE a.payment_id = p.id))::int AS unbalanced,
         (SELECT COUNT(*) FROM installments i WHERE i.tenant_id = $1 AND i.is_active
            AND i.paid_amount <> (SELECT COALESCE(SUM(a.amount - a.late_fee_amount), 0) FROM payment_allocations a
                                    JOIN payments p ON p.id = a.payment_id AND p.status = 'CONFIRMED'
                                   WHERE a.installment_id = i.id))::int AS drift`,
      [fixture.tenantId]
    );
    assert.deepEqual(invariants.rows[0], { overpaid: 0, unbalanced: 0, drift: 0 });

    // --- 10. Cambio de fecha operativa. ------------------------------------------
    const tomorrow = await advanceOperationalDate(client, fixture);
    const dias = daysBetween(today, tomorrow);
    // H15-03: accrued mora is rounded per installment at the effective date.
    // A two-day advance also makes #4 overdue. These exact independent fixtures
    // preserve the existing annual DAILY/ACTUAL_365 contract, without tolerance.
    assert.ok(dias === 1 || dias === 2);
    const engineE2 = await assertReconciled(client, fixture, E.loanId, tomorrow, 'E mañana');
    const expectedE = dias === 1 ? [151n, 557n, 0n] : [303n, 708n, 151n];
    assert.deepEqual([2, 3, 4].map(n => engineE2.perInstallment.get(n)), expectedE);
    assert.equal(engineE2.totalMinor, dias === 1 ? 708n : 1162n);
    // B: la #3 quedó con 28.69; corre sobre ese saldo, no sobre 1,531.32 ni se congela.
    engineB = await assertReconciled(client, fixture, B.loanId, tomorrow, 'B mañana');
    const esperadoB = ((153132n * 6n + 2869n * BigInt(dias)) * 360000n + 365_000_000n / 2n) / 365_000_000n - 906n;
    assert.equal(engineB.perInstallment.get(3), esperadoB);
    assert.ok(esperadoB > 0n && esperadoB < 151n, 'menos que un día entero de la cuota completa, más que cero');
    // C: la #4 vence hoy (día 1 del avance): aún no devenga si dias = 1; ya devenga sobre 31.32 si dias = 2.
    const engineC2 = await assertReconciled(client, fixture, C.loanId, tomorrow, 'C mañana');
    assert.equal(engineC2.perInstallment.get(4), dias === 1 ? 0n : (3132n * 360000n * BigInt(dias - 1) + 365_000_000n / 2n) / 365_000_000n);
    assert.equal(engineC2.perInstallment.get(2), 0n, 'una cuota pagada no sigue devengando');
    assert.equal(engineC2.perInstallment.get(3), 0n);
    // D: las dos cuotas siguen parcialmente vencidas; ambas corren sobre lo que quedó.
    const engineD2 = await assertReconciled(client, fixture, D.loanId, tomorrow, 'D mañana');
    assert.ok(engineD2.totalMinor > 0n);
  } finally {
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release();
    await pool.end();
  }
  });
});
