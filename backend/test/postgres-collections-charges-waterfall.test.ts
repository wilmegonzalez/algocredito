import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import pg, { type PoolClient } from 'pg';
import type { Request, Response } from 'express';
import { purgeTenant } from './helpers/purge-tenant.js';
import { closeDatabase } from '../src/core/database/database.js';
import { recordTenantPolicyVersion } from '../src/core/policies/tenant-policy.service.js';
import { postPayments } from '../src/modules/payments/payment-registration.service.js';
import { postPaymentVoid } from '../src/modules/payments/payment-void.service.js';
import { getDelinquencyPortfolio, getDailyCollectionSummary } from '../src/modules/collections/collections.service.js';
import { getLoansById } from '../src/modules/loans/loans.service.js';
import { previewPayment } from '../src/modules/payments/payment-preview.service.js';
import { reportData } from '../src/modules/reports/reports.repository.js';
import { currentLoans, ensureDefaultBuckets } from '../src/modules/portfolio-aging/portfolio-aging.repository.js';
import { moneyToMinor } from '../src/shared/money.js';

/**
 * Cobranza con cargos contractuales en la cuota.
 *
 * La regla de aplicación (payment-allocation.ts) es mora → interés → cargos →
 * capital. Cobranza reconstruía el capital y los cargos vencidos desde
 * `paid_amount` suponiendo cargos al final: con cargos > 0, tras un pago
 * parcial enseñaba capital de menos y cargos de más. Aquí una cuota con
 * capital 1,000, interés 100 y cargos 60, vencida hace 10 días con mora DAILY
 * 36 % (11.44), recibe 300: 11.44 a mora, 100 a interés, 60 a cargos y 128.56
 * a capital. Cobranza debe decir capital 871.44, interés 0, cargos 0.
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


async function createLoanWithCharges(client: PoolClient, fixture: Fixture) {
  const loanId = randomUUID();
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const dueDate = shift(fixture.operationalDate, -10);
  const snapshot = { name: 'Con cargos', lateFeeMode: 'DAILY', lateFeePercent: 36, gracePeriodDays: 0, fixedPenalty: 0 };
  await client.query(
    `INSERT INTO loans
      (id, tenant_id, client_id, loan_number, principal, annual_interest_rate, installment_count, frequency,
       disbursement_date, first_payment_date, planned_first_payment_date, total_interest, total_payable, status,
       created_by, currency, product_snapshot, interest_rate_day_count, policy_version_id, policy_snapshot)
     VALUES ($1, $2, $3, $4, 2000.00, 12.0000, 2, 'MONTHLY', $5::date, $6::date, $6::date, 200.00, 2320.00, 'DISBURSED',
             $7, 'DOP', $8::jsonb, 'ACTUAL_365', (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb)`,
    [loanId, fixture.tenantId, fixture.clientId, `PRE-CARGOS-${suffix}`, shift(fixture.operationalDate, -40), dueDate, fixture.userId, JSON.stringify(snapshot)]
  );
  await client.query(
    `INSERT INTO loan_disbursements (tenant_id, loan_id, idempotency_key, request_hash, operational_date, disbursed_by, status)
     VALUES ($1, $2, $3, repeat('a', 64), $4::date, $5, 'CONFIRMED')`,
    [fixture.tenantId, loanId, randomUUID(), shift(fixture.operationalDate, -40), fixture.userId]
  );
  // total_amount = capital + interés + cargos: los cargos son lo que la cuota lleva por encima.
  await client.query(
    `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date, principal_amount, interest_amount, total_amount, paid_amount, balance_after, status)
     VALUES ($1, $2, 1, $3::date, 1000.00, 100.00, 1160.00, 0, 1000.00, 'PENDING'),
            ($1, $2, 2, ($3::date + 30), 1000.00, 100.00, 1160.00, 0, 0.00, 'PENDING')`,
    [fixture.tenantId, loanId, dueDate]
  );
  return loanId;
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


test('PostgreSQL: cobranza reparte lo vencido con la misma cascada que el cobro cuando hay cargos', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createTenant(client, 'Cargos');
    const loanId = await createLoanWithCharges(client, fixture);

    const portfolio = async () => {
      const { body } = await handle(getDelinquencyPortfolio, authRequest(fixture!, {}));
      return body.items.find((item: any) => item.id === loanId);
    };
    const before = await portfolio();
    assert.deepEqual(
      [before.principalOverdue, before.interestOverdue, before.contractualChargesOverdue, before.overdueAmount, before.lateCharges],
      [1000, 100, 60, 1160, 11.44]
    );

    const paid = await handle(postPayments, authRequest(fixture, {
      loanId, amount: 300, paymentDate: new Date().toISOString(), method: 'CASH',
      paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID()
    }));
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    const allocation = await client.query(
      `SELECT principal_amount::text AS principal, interest_amount::text AS interest, charges_amount::text AS charges, late_fee_amount::text AS "lateFee"
         FROM payment_allocations WHERE tenant_id = $1 AND payment_id = $2`, [fixture.tenantId, paid.body.id]
    );
    assert.deepEqual(allocation.rows[0], { principal: '128.56', interest: '100.00', charges: '60.00', lateFee: '11.44' });

    // Cobranza dice exactamente lo que queda tras la cascada: capital 871.44, nada de interés ni cargos.
    const after = await portfolio();
    assert.deepEqual(
      [after.principalOverdue, after.interestOverdue, after.contractualChargesOverdue, after.overdueAmount, after.lateCharges],
      [871.44, 0, 0, 871.44, 0]
    );
    assert.equal(
      moneyToMinor(String(after.principalOverdue)) + moneyToMinor(String(after.interestOverdue)) + moneyToMinor(String(after.contractualChargesOverdue)),
      moneyToMinor(String(after.overdueAmount)), 'los componentes suman el total vencido'
    );

    // El análisis de cartera, que ya reparte desde las asignaciones, dice lo mismo.
    await ensureDefaultBuckets(client, fixture.tenantId);
    const aging = (await currentLoans(client, fixture.tenantId, fixture.operationalDate, false, fixture.userId, {
      page: 1, limit: 100, bucketCode: '', search: '', productId: '', collectorId: '', geography: '',
      guaranteeType: '', currency: '', collectionStatus: '', dueFrom: '', dueTo: '', promiseStatus: '', branchId: ''
    } as never)).find((row) => row.id === loanId);
    assert.deepEqual([aging.overdueAmount, aging.overdueInterest, aging.overdueCharges, aging.lateFeeAmount], ['871.44', '0.00', '0.00', '0.00']);

    // Agregado diario de cobranza: lo esperado hoy es lo que queda de la cuota vencida.
    const daily = (await handle(getDailyCollectionSummary, authRequest(fixture, {}))).body;
    const dop = daily.amounts.find((a: any) => a.currency === 'DOP');
    assert.equal(Number(dop.expected), 871.44);
    assert.equal(Number(dop.collected), 300);
    /*
     * La ficha («Capital por amortizar») y el abono a capital usan el mismo
     * capital pendiente: capital programado menos capital asignado. Con la
     * inferencia desde paid_amount (interés y luego todo a capital) la ficha
     * decía 1,811.44: los 60 de cargos pagados restaban capital.
     */
    const detail = (await handle(getLoansById, authRequest(fixture, {}, { id: loanId }))).body;
    assert.equal(detail.principalRemaining, 1871.44, '871.44 de la #1 + 1,000 de la #2');
    /*
     * El resumen de reportes («Capital pendiente») sale de la misma fuente:
     * capital programado menos capital asignado por cobros confirmados.
     * Reconstruido desde paid_amount decía 1,811.44, como la ficha antes.
     */
    const summaryReport = async () => {
      const report = await reportData(client, fixture!.tenantId, {
        from: shift(fixture!.operationalDate, -60), to: fixture!.operationalDate, productId: undefined, status: '',
        userId: undefined, clientId: undefined, operationalDate: fixture!.operationalDate, assignedOnly: false,
        currentUserId: fixture!.userId
      } as never);
      return report.portfolio.find((row: any) => row.currency === 'DOP');
    };
    const report = await summaryReport();
    assert.equal(report.principalPending, '1871.44', 'reporte = ficha');
    assert.equal(report.activePortfolio, '2031.44');
    assert.equal(report.overduePortfolio, '871.44');
    assert.equal(detail.balance, 2031.44, '2,320 − 288.56 pagados al calendario');
    // Abono a capital: bloqueado mientras haya cuota parcial o vencida (regla vigente).
    const prepay = await handle(postPayments, authRequest(fixture, {
      loanId, amount: 1871.45, paymentDate: new Date().toISOString(), method: 'CASH',
      paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_TERM', collectorIsRecorder: true, idempotencyKey: randomUUID()
    }));
    assert.equal(prepay.status, 409, JSON.stringify(prepay.body));
    // Sin cuota parcial ni vencida, el tope del abono es el capital realmente pendiente.
    const settle = await handle(postPayments, authRequest(fixture, {
      loanId, amount: 871.44, paymentDate: new Date().toISOString(), method: 'CASH',
      paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID()
    }));
    assert.equal(settle.status, 201, JSON.stringify(settle.body));
    const tooMuch = await handle(postPayments, authRequest(fixture, {
      loanId, amount: 1000.01, paymentDate: new Date().toISOString(), method: 'CASH',
      paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_TERM', collectorIsRecorder: true, idempotencyKey: randomUUID()
    }));
    assert.equal(tooMuch.status, 400, JSON.stringify(tooMuch.body));
    assert.match(tooMuch.body.message, /1000\.00/);
    const previewPrepay = await previewPayment(authRequest(fixture, { loanId, amount: 400, paymentType: 'PRINCIPAL' }));
    assert.equal(previewPrepay.allocation.capital, 400);
    const afterSettle = (await handle(getLoansById, authRequest(fixture, {}, { id: loanId }))).body;
    assert.equal(afterSettle.principalRemaining, 1000);
    assert.equal((await summaryReport()).principalPending, '1000.00', 'cuota completa: solo queda el capital de la #2');
    // Anular el cobro devuelve su capital a la cuota: solo cuentan pagos confirmados.
    const voided = await handle(postPaymentVoid, authRequest(fixture, { reason: 'Anulación de prueba de cargos' }, { id: settle.body.id }));
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    const afterVoid = (await handle(getLoansById, authRequest(fixture, {}, { id: loanId }))).body;
    assert.equal(afterVoid.principalRemaining, 1871.44);
    assert.equal((await summaryReport()).principalPending, '1871.44', 'el reporte tampoco cuenta el cobro anulado');
    assert.equal(afterVoid.balance, 2031.44);
    const voidedPortfolio = await portfolio();
    assert.deepEqual([voidedPortfolio.principalOverdue, voidedPortfolio.contractualChargesOverdue], [871.44, 0]);
  } finally {
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release();
    await pool.end();
  }
});
