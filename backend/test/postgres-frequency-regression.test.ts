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
import { postPaymentVoid } from '../src/modules/payments/payment-void.service.js';
import { previewPayment } from '../src/modules/payments/payment-preview.service.js';
import { paymentDueContext } from '../src/modules/payments/payment-due-context.service.js';
import { postLateFeeWaiver } from '../src/modules/collections/late-fee-waiver.service.js';
import { getDelinquencyPortfolio } from '../src/modules/collections/collections.service.js';
import { getLoansById } from '../src/modules/loans/loans.service.js';
import { reportData } from '../src/modules/reports/reports.repository.js';
import { currentLoans, ensureDefaultBuckets } from '../src/modules/portfolio-aging/portfolio-aging.repository.js';
import { generateSchedule, type PaymentFrequency } from '../src/modules/loans/amortization.service.js';
import { addCalendarPeriod } from '../src/shared/date-time.js';
import { daysBetween } from '../src/modules/loans/late-fee.js';
import { moneyToMinor } from '../src/shared/money.js';

/**
 * Regresión del flujo cuotas → atraso → mora → cobro para TODAS las
 * frecuencias del dominio: el enum `payment_frequency` de PostgreSQL y
 * `PaymentFrequency` del generador de cuotas contienen exactamente WEEKLY,
 * BIWEEKLY y MONTHLY. Sus reglas de calendario (`addCalendarPeriod`):
 * WEEKLY +7 días, BIWEEKLY +14 días (no quincena calendario), MONTHLY mismo
 * día del mes siguiente recortado al último día del mes.
 *
 * El mismo escenario corre para cada frecuencia con importes idénticos
 * (cuota #1: capital 1,000 + interés 100 + cargos 60; el resto 1,000 + 100;
 * mora DAILY 36 % anual, ACTUAL_365, sin gracia) y solo cambian las fechas:
 * #1 vencida hace dos períodos, #2 hace uno, #3 vence hoy (0 días), #4 sin
 * vencer. Toda cifra esperada se calcula aquí con la fórmula en centavos, no
 * llamando al motor, y cada pantalla se compara contra ella.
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



const FREQUENCIES: PaymentFrequency[] = ['WEEKLY', 'BIWEEKLY', 'MONTHLY'];

/** Mora DAILY 36 % ACTUAL_365 sobre Σ saldo × días, redondeada una vez. */
function lateFee(balanceDaysMinor: bigint): bigint {
  return (balanceDaysMinor * 360000n + 365_000_000n / 2n) / 365_000_000n;
}

/** Primera fecha mensual cuya segunda cuota posterior cae exactamente en `today`, o null. */
function monthlyFirstDue(today: string): string | null {
  const [y, m, d] = today.split('-').map(Number);
  for (let day = d!; day <= d! + 3; day += 1) {
    const monthIndex = m! - 3;
    const year = y! + Math.floor(monthIndex / 12);
    const month = ((monthIndex % 12) + 12) % 12;
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const candidate = `${year}-${String(month + 1).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
    if (addCalendarPeriod(addCalendarPeriod(candidate, 'MONTHLY'), 'MONTHLY') === today) return candidate;
  }
  return null;
}

/** Primera fecha tal que dos períodos después cae exactamente en `today`. */
function firstDueFor(frequency: PaymentFrequency, today: string): string {
  if (frequency !== 'MONTHLY') return shift(today, frequency === 'WEEKLY' ? -14 : -28);
  const first = monthlyFirstDue(today);
  if (!first) throw new Error(`sin primera fecha mensual que caiga en ${today}`);
  return first;
}

/** Fecha de hoy en UTC-12, la zona que usa la prueba. */
function todayAtUtcMinus12(): string {
  return new Date(Date.now() - 12 * 3_600_000).toISOString().slice(0, 10);
}

/**
 * La regla MONTHLY conserva el día ya ajustado (31 ago → 30 sep → 30 oct): algunos días
 * (p. ej. 31 oct, 29–31 mar) ninguna cuota mensual con dos anteriores puede vencer. Para
 * que «la #3 vence hoy» siga siendo verdad, esos días el reloj de la prueba (JS y
 * CURRENT_TIMESTAMP enviado por pg.Client) se fija en el día alcanzable anterior más
 * cercano, a las 11:00 de UTC-12. Las aserciones no cambian.
 */
function pinMonthlyClockIfNeeded(t: import('node:test').TestContext, frequency: PaymentFrequency) {
  if (frequency !== 'MONTHLY') return;
  const today = todayAtUtcMinus12();
  if (monthlyFirstDue(today)) return;
  for (let back = 1; back <= 7; back += 1) {
    const candidate = shift(today, -back);
    if (monthlyFirstDue(candidate)) {
      postgresTestClock(t, `${candidate}T23:00:00Z`);
      return;
    }
  }
  throw new Error(`sin fecha mensual alcanzable cerca de ${today}`);
}

async function createLoan(client: PoolClient, fixture: Fixture, frequency: PaymentFrequency) {
  const loanId = randomUUID();
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const firstDue = firstDueFor(frequency, fixture.operationalDate);
  // El generador real decide las fechas; los importes se fijan para aislar la frecuencia.
  const schedule = generateSchedule({ principal: 6000, annualRate: 24, installments: 6, frequency, firstPaymentDate: firstDue });
  const snapshot = { name: `Producto ${frequency}`, lateFeeMode: 'DAILY', lateFeePercent: 36, gracePeriodDays: 0, fixedPenalty: 0 };
  await client.query(
    `INSERT INTO loans
      (id, tenant_id, client_id, loan_number, principal, annual_interest_rate, installment_count, frequency,
       disbursement_date, first_payment_date, planned_first_payment_date, total_interest, total_payable, status,
       created_by, currency, product_snapshot, interest_rate_day_count, policy_version_id, policy_snapshot)
     VALUES ($1, $2, $3, $4, 6000.00, 24.0000, 6, $9::payment_frequency, $5::date, $6::date, $6::date, 600.00, 6660.00, 'DISBURSED',
             $7, 'DOP', $8::jsonb, 'ACTUAL_365', (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb)`,
    [loanId, fixture.tenantId, fixture.clientId, `PRE-${frequency}-${suffix}`, shift(firstDue, -7), firstDue, fixture.userId, JSON.stringify(snapshot), frequency]
  );
  await client.query(
    `INSERT INTO loan_disbursements (tenant_id, loan_id, idempotency_key, request_hash, operational_date, disbursed_by, status)
     VALUES ($1, $2, $3, repeat('a', 64), $4::date, $5, 'CONFIRMED')`,
    [fixture.tenantId, loanId, randomUUID(), shift(firstDue, -7), fixture.userId]
  );
  const installments: Array<{ id: string; number: number; dueDate: string }> = [];
  for (const item of schedule) {
    const total = item.installmentNumber === 1 ? '1160.00' : '1100.00';
    const row = await client.query<{ id: string }>(
      `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date, principal_amount, interest_amount, total_amount, paid_amount, balance_after, status)
       VALUES ($1, $2, $3, $4::date, 1000.00, 100.00, $5, 0, $6, 'PENDING') RETURNING id`,
      [fixture.tenantId, loanId, item.installmentNumber, item.dueDate, total, (6000 - 1000 * item.installmentNumber).toFixed(2)]
    );
    installments.push({ id: row.rows[0]!.id, number: item.installmentNumber, dueDate: item.dueDate });
  }
  return { loanId, installments, schedule };
}

const pay = (fixture: Fixture, loanId: string, amount: string, idempotencyKey = randomUUID()) =>
  handle(postPayments, authRequest(fixture, {
    loanId, amount: Number(amount), paymentDate: new Date().toISOString(), method: 'CASH',
    paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey
  }));
const money = (value: unknown) => moneyToMinor(String(value));

/** Lo que cada pantalla dice del préstamo, todo en centavos. */
async function screens(client: PoolClient, fixture: Fixture, loanId: string, operationalDate: string) {
  const detail = (await handle(getLoansById, authRequest(fixture, {}, { id: loanId }))).body;
  const due = await paymentDueContext(authRequest(fixture, {}, { loanId }));
  const portfolio = (await handle(getDelinquencyPortfolio, authRequest(fixture, {}))).body.items.find((i: any) => i.id === loanId);
  await ensureDefaultBuckets(client, fixture.tenantId);
  const aging = (await currentLoans(client, fixture.tenantId, operationalDate, false, fixture.userId, {
    page: 1, limit: 100, bucketCode: '', search: '', productId: '', collectorId: '', geography: '', guaranteeType: '',
    currency: '', collectionStatus: '', dueFrom: '', dueTo: '', promiseStatus: '', branchId: ''
  } as never)).find((r) => r.id === loanId);
  const report = (await reportData(client, fixture.tenantId, {
    from: shift(operationalDate, -120), to: operationalDate, productId: undefined, status: '', userId: undefined,
    clientId: undefined, operationalDate, assignedOnly: false, currentUserId: fixture.userId
  } as never)).portfolio.find((r: any) => r.currency === 'DOP');
  const rows = await client.query(
    `SELECT installment_number AS n, status::text AS status, (total_amount - paid_amount)::text AS remaining
       FROM installments WHERE tenant_id = $1 AND loan_id = $2 AND is_active = true ORDER BY installment_number`,
    [fixture.tenantId, loanId]
  );
  return {
    detail, due, portfolio, aging, report,
    rows: rows.rows as Array<{ n: number; status: string; remaining: string }>,
    lateFeeByInstallment: new Map<number, bigint>(detail.installments.map((i: any) => [i.installmentNumber, money(i.lateFeeOutstanding)])),
    lateFeeTotal: detail.installments.reduce((s: bigint, i: any) => s + money(i.lateFeeOutstanding), 0n)
  };
}

/** Todas las pantallas dicen lo mismo que la fórmula. */
function assertConsistent(label: string, s: Awaited<ReturnType<typeof screens>>, expected: {
  lateFee: Map<number, bigint>; principalRemaining: bigint; balance: bigint; overdue: bigint;
  principalOverdue: bigint; interestOverdue: bigint; chargesOverdue: bigint;
  /** Cuota no vencida que la sugerencia incluye: la que vence hoy o, al día, la siguiente. */
  dueToday?: bigint;
}) {
  const totalLateFee = [...expected.lateFee.values()].reduce((a, b) => a + b, 0n);
  for (const [n, value] of expected.lateFee) {
    assert.equal(s.lateFeeByInstallment.get(n) ?? 0n, value, `${label}: mora cuota #${n}`);
  }
  assert.equal(s.lateFeeTotal, totalLateFee, `${label}: ficha Σ mora`);
  assert.equal(s.due.installments.reduce((t: bigint, i: any) => t + money(i.lateFeeAmount), 0n), totalLateFee, `${label}: cuota exigible mora`);
  assert.equal(money(s.due.amount), expected.overdue + (expected.dueToday ?? 0n) + totalLateFee, `${label}: total para poner al día`);
  assert.equal(money(s.due.balance), expected.balance, `${label}: saldo exigible`);
  assert.equal(money(s.detail.balance), expected.balance, `${label}: ficha saldo`);
  assert.equal(money(s.detail.principalRemaining), expected.principalRemaining, `${label}: ficha capital`);
  assert.equal(money(s.portfolio.lateCharges), totalLateFee, `${label}: cobranza mora`);
  assert.deepEqual(
    [money(s.portfolio.principalOverdue), money(s.portfolio.interestOverdue), money(s.portfolio.contractualChargesOverdue), money(s.portfolio.overdueAmount)],
    [expected.principalOverdue, expected.interestOverdue, expected.chargesOverdue, expected.overdue], `${label}: cobranza componentes`
  );
  assert.equal(money(s.aging.lateFeeAmount), totalLateFee, `${label}: aging mora`);
  assert.equal(money(s.aging.overdueAmount), expected.overdue, `${label}: aging vencido`);
  assert.equal(money(s.aging.principalBalance), expected.principalRemaining, `${label}: aging capital`);
  assert.equal(money(s.aging.totalOutstanding), expected.balance + totalLateFee, `${label}: aging total`);
  assert.equal(money(s.report.principalPending), expected.principalRemaining, `${label}: reporte capital`);
  assert.equal(money(s.report.activePortfolio), expected.balance, `${label}: reporte cartera activa`);
  assert.equal(money(s.report.overduePortfolio), expected.overdue, `${label}: reporte vencido`);
  assert.equal(s.rows.reduce((t, r) => t + money(r.remaining), 0n), expected.balance, `${label}: Σ cuotas = saldo`);
}

for (const frequency of FREQUENCIES) {
  test(`PostgreSQL: cuotas, mora y pagos con frecuencia ${frequency}`, async (t) => {
    if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
    pinMonthlyClockIfNeeded(t, frequency);
    const pool = new Pool(poolOptions);
    const client = await pool.connect();
    let fixture: Fixture | null = null;
    try {
      fixture = await createTenant(client, frequency);
      await client.query(`UPDATE organizations SET timezone = 'Etc/GMT+12' WHERE id = $1`, [fixture.tenantId]);
      await recordTenantPolicyVersion(client, fixture.tenantId, fixture.userId, 'Zona UTC-12 para la prueba.');
      fixture.operationalDate = (await client.query<{ date: string }>(
        `SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS date FROM organizations WHERE id = $1`, [fixture.tenantId]
      )).rows[0]!.date;
      const today = fixture.operationalDate;
      const { loanId, installments } = await createLoan(client, fixture, frequency);

      // --- 1. Fechas: el generador aplica la regla de la frecuencia y la #3 cae hoy. ---
      for (let i = 1; i < installments.length; i += 1) {
        assert.equal(installments[i]!.dueDate, addCalendarPeriod(installments[i - 1]!.dueDate, frequency), `${frequency}: vencimiento #${i + 1}`);
        if (frequency !== 'MONTHLY') {
          assert.equal(daysBetween(installments[i - 1]!.dueDate, installments[i]!.dueDate), frequency === 'WEEKLY' ? 7 : 14);
        }
      }
      assert.equal(installments[2]!.dueDate, today, 'la #3 vence hoy');
      const d1 = daysBetween(installments[0]!.dueDate, today);
      const d2 = daysBetween(installments[1]!.dueDate, today);
      assert.ok(d1 > d2 && d2 > 0, `${frequency}: #1 más atrasada que #2`);
      if (frequency === 'MONTHLY') assert.ok(d1 >= 59 && d1 <= 62 && d2 >= 28 && d2 <= 31, 'meses reales, no 30 días');

      // --- 2. Estado inicial: #1 y #2 vencidas, #3 con 0 días, #4+ sin vencer. ---
      const mora1 = lateFee(116000n * BigInt(d1));
      const mora2 = lateFee(110000n * BigInt(d2));
      let s = await screens(client, fixture, loanId, today);
      assert.deepEqual(s.detail.installments.map((i: any) => i.isOverdue), [true, true, false, false, false, false]);
      assert.equal(s.lateFeeByInstallment.get(3), 0n, 'el día del vencimiento no devenga');
      assert.equal(s.due.installments.map((i: any) => i.installmentNumber).join(','), '1,2,3', 'lo exigible incluye la que vence hoy');
      assert.equal(money(s.due.amount), 116000n + 110000n * 2n + mora1 + mora2);
      assert.equal(money(s.portfolio.daysOverdue), BigInt(d1) * 100n);
      assertConsistent(`${frequency} inicial`, s, {
        lateFee: new Map([[1, mora1], [2, mora2]]), principalRemaining: 600000n, balance: 666000n, overdue: 226000n,
        principalOverdue: 200000n, interestOverdue: 20000n, chargesOverdue: 6000n, dueToday: 110000n
      });
      const previewed = await previewPayment(authRequest(fixture, { loanId, amount: 300, paymentType: 'INSTALLMENT' }));
      assert.deepEqual(previewed.allocation, { capital: Number(30000n - 16000n - mora1) / 100, interest: 100, lateFee: Number(mora1) / 100, charges: 60, other: 0 });

      // --- 3. Pago parcial 300: mora → interés → cargos → capital, todo en la #1. ---
      const key = randomUUID();
      const partial = await pay(fixture, loanId, '300.00', key);
      assert.equal(partial.status, 201, JSON.stringify(partial.body));
      const capital1 = 30000n - 16000n - mora1;
      const allocation = await client.query(
        `SELECT installment_number_snapshot AS n, principal_amount::text AS p, interest_amount::text AS i, charges_amount::text AS c, late_fee_amount::text AS m
           FROM payment_allocations WHERE tenant_id = $1 AND payment_id = $2`, [fixture.tenantId, partial.body.id]
      );
      assert.deepEqual(allocation.rows, [{ n: 1, p: (Number(capital1) / 100).toFixed(2), i: '100.00', c: '60.00', m: (Number(mora1) / 100).toFixed(2) }]);
      assert.equal(money(partial.body.balanceBefore) - 30000n, money(partial.body.balanceAfter), 'antes − recibido = después');
      const remaining1 = 116000n - (30000n - mora1);
      s = await screens(client, fixture, loanId, today);
      assert.equal(s.rows[0]!.status, 'PARTIAL');
      assertConsistent(`${frequency} tras parcial`, s, {
        lateFee: new Map([[1, 0n], [2, mora2]]), principalRemaining: 600000n - capital1, balance: 666000n - (30000n - mora1),
        overdue: remaining1 + 110000n, principalOverdue: 200000n - capital1, interestOverdue: 10000n, chargesOverdue: 0n, dueToday: 110000n
      });
      // Reintento con la misma clave: el mismo pago.
      const replay = await pay(fixture, loanId, '300.00', key);
      assert.equal(replay.body.id, partial.body.id);
      assert.equal(replay.body.idempotentReplay, true);

      // --- 4. Pago completo de lo vencido: el importe que propone el servidor. ---
      const settleAmount = s.due.amount;
      const settle = await pay(fixture, loanId, Number(settleAmount).toFixed(2));
      assert.equal(settle.status, 201, JSON.stringify(settle.body));
      s = await screens(client, fixture, loanId, today);
      assert.deepEqual(s.rows.slice(0, 3).map((r) => [r.status, r.remaining]), [['PAID', '0.00'], ['PAID', '0.00'], ['PAID', '0.00']]);
      assert.equal(s.lateFeeTotal, 0n);
      assert.equal(s.due.installments[0]!.installmentNumber, 4, 'la siguiente cuota es la #4');
      assertConsistent(`${frequency} al día`, s, {
        lateFee: new Map([[1, 0n], [2, 0n], [3, 0n]]), principalRemaining: 300000n, balance: 330000n, overdue: 0n,
        principalOverdue: 0n, interestOverdue: 0n, chargesOverdue: 0n, dueToday: 110000n
      });

      // --- 5. Void del pago completo: todo vuelve al estado tras el parcial. ---
      const voided = await handle(postPaymentVoid, authRequest(fixture, { reason: `Anulación de prueba ${frequency}` }, { id: settle.body.id }));
      assert.equal(voided.status, 200, JSON.stringify(voided.body));
      s = await screens(client, fixture, loanId, today);
      assertConsistent(`${frequency} tras void`, s, {
        lateFee: new Map([[1, 0n], [2, mora2]]), principalRemaining: 600000n - capital1, balance: 666000n - (30000n - mora1),
        overdue: remaining1 + 110000n, principalOverdue: 200000n - capital1, interestOverdue: 10000n, chargesOverdue: 0n, dueToday: 110000n
      });
      const statuses = await client.query(`SELECT status::text AS s, COUNT(*)::int AS n FROM payments WHERE loan_id = $1 GROUP BY 1 ORDER BY 1`, [loanId]);
      assert.deepEqual(statuses.rows, [{ s: 'CONFIRMED', n: 1 }, { s: 'VOIDED', n: 1 }]);

      // --- 6. Condonación total de la #2. ---
      const waived = await handle(postLateFeeWaiver, authRequest(fixture, {
        installmentId: installments[1]!.id, amount: Number(mora2) / 100, reason: `Condonación de prueba ${frequency}.`, idempotencyKey: randomUUID()
      }, { loanId }));
      assert.equal(waived.status, 201, JSON.stringify(waived.body));
      s = await screens(client, fixture, loanId, today);
      assert.equal(s.lateFeeTotal, 0n);

      // --- 7. Avance de fecha operativa: tramos, 1 día y lo condonado. ---
      await client.query(`UPDATE organizations SET timezone = 'Etc/GMT-14' WHERE id = $1`, [fixture.tenantId]);
      await recordTenantPolicyVersion(client, fixture.tenantId, fixture.userId, 'Avance de fecha operativa.');
      const tomorrow = (await client.query<{ date: string }>(
        `SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS date FROM organizations WHERE id = $1`, [fixture.tenantId]
      )).rows[0]!.date;
      const dias = BigInt(daysBetween(today, tomorrow));
      assert.ok(dias >= 1n);
      // #1: los d1 días previos sobre 1,160 (ya cobrados) y los nuevos sobre lo que quedó.
      const mora1Manana = lateFee(116000n * BigInt(d1) + remaining1 * dias) - mora1;
      // #2: lo condonado no reaparece; solo corren los días nuevos.
      const mora2Manana = lateFee(110000n * (BigInt(d2) + dias)) - mora2;
      // #3: 1 día (o los que hayan pasado) sobre la cuota entera.
      const mora3Manana = lateFee(110000n * dias);
      assert.ok(mora1Manana > 0n && mora1Manana < mora3Manana, 'la #1 devenga sobre su resto, no sobre la cuota completa');
      s = await screens(client, fixture, loanId, tomorrow);
      assert.deepEqual(s.detail.installments.map((i: any) => i.isOverdue), [true, true, true, false, false, false]);
      assertConsistent(`${frequency} mañana`, s, {
        lateFee: new Map([[1, mora1Manana], [2, mora2Manana], [3, mora3Manana]]),
        principalRemaining: 600000n - capital1, balance: 666000n - (30000n - mora1),
        overdue: remaining1 + 220000n, principalOverdue: 300000n - capital1, interestOverdue: 20000n, chargesOverdue: 0n
      });
      assert.equal(money(s.portfolio.daysOverdue), (BigInt(d1) + dias) * 100n);
    } finally {
      if (fixture) await purgeTenant(client, fixture.tenantId);
      client.release();
      await pool.end();
    }
  });
}
