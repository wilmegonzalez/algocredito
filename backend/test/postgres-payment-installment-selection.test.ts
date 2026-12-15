import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import pg, { type PoolClient } from 'pg';
import type { Request, Response } from 'express';
import { purgeTenant } from './helpers/purge-tenant.js';
import { closeDatabase } from '../src/core/database/database.js';
import { recordTenantPolicyVersion } from '../src/core/policies/tenant-policy.service.js';
import { postPayments } from '../src/modules/payments/payment-registration.service.js';
import { previewPayment } from '../src/modules/payments/payment-preview.service.js';
import { paymentDueContext } from '../src/modules/payments/payment-due-context.service.js';
import { postLateFeeWaiver } from '../src/modules/collections/late-fee-waiver.service.js';
import { minorToMoneyNumber, moneyToMinor } from '../src/shared/money.js';

/*
 * Selección de cuotas al cobrar (experiencia de pago).
 *
 * El importe para completar las N cuotas exigibles más antiguas lo da el
 * contexto de cobro del servidor (`cumulativeSettlementAmount`), sumando lo
 * que el mismo repartidor cobrará por cada cuota: su mora y su saldo. La
 * prueba no fija cifras: las toma del servidor y comprueba que la
 * previsualización y el cobro real hacen exactamente eso. Mismo escenario
 * semanal que la prueba de mora (#1 pagada, #2 y #3 vencidas con mora).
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

test('PostgreSQL: importes por cuotas exigibles = preview = cobro real', { skip: !enabled }, async (t) => {
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  const created: Fixture[] = [];
  t.after(async () => {
    for (const item of created) await purgeTenant(client, item.tenantId);
    if (created.length) {
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [created.map((item) => item.userId)]);
    }
    client.release();
    await pool.end();
  });
  const other = await createTenant(client, 'Ajena');
  created.push(other);
  const fixture = await createTenant(client, 'Seleccion');
  created.push(fixture);
  await setTenant(client, fixture.tenantId);
  const { loanId, installments } = await createWeeklyLoan(client, fixture, 'SEL');
  const due = async () => (await paymentDueContext(authRequest(fixture, {}, { loanId }))) as any;
  const preview = async (amount: number) => (await previewPayment(authRequest(fixture, {
    loanId, amount, paymentType: 'INSTALLMENT'
  }))) as any;

  await t.test('cada cuota exigible trae el importe acumulado para completarla', async () => {
    const context = await due();
    assert.deepEqual(context.installments.map((item: any) => item.installmentNumber), [2, 3]);
    let running = 0n;
    for (const item of context.installments) {
      assert.ok(item.lateFeeAmount > 0, 'el escenario tiene mora');
      running += moneyToMinor(item.settlementAmount);
      assert.equal(item.cumulativeSettlementAmount, minorToMoneyNumber(running));
    }
    assert.equal(context.installments.at(-1).cumulativeSettlementAmount, context.amount,
      'todo lo vencido = total para ponerse al día');
    assert.ok(context.installments[0].cumulativeSettlementAmount > Number(CUOTA),
      'completar la cuota más antigua exige su mora, no solo el importe contractual');
  });

  await t.test('el preview confirma: N cuotas completas con su importe, N-1 con un centavo menos', async () => {
    const context = await due();
    for (const [index, item] of context.installments.entries()) {
      const exact = await preview(item.cumulativeSettlementAmount);
      assert.deepEqual(exact.blockers, []);
      assert.equal(exact.installmentsSettled, index + 1, `importe para ${index + 1} cuota(s)`);
      const short = await preview(minorToMoneyNumber(moneyToMinor(item.cumulativeSettlementAmount) - 1n));
      assert.equal(short.installmentsSettled, index, 'un centavo menos no completa esa cuota');
    }
    const partial = await preview(500);
    assert.equal(partial.installmentsSettled, 0, 'un abono parcial no marca cuotas pagadas');
    assert.ok(partial.allocation.lateFee > 0, 'la mora se cobra primero');
  });

  await t.test('cobro real de la cuota más antigua: la deja PAID, cobra su mora y nada más', async () => {
    const context = await due();
    const oldest = context.installments[0];
    const paid = await handle(postPayments, authRequest(fixture, {
      loanId, amount: oldest.cumulativeSettlementAmount, paymentDate: new Date().toISOString(),
      method: 'TRANSFER', paymentType: 'INSTALLMENT', collectorIsRecorder: true,
      idempotencyKey: randomUUID(), reference: 'SEL-1'
    }));
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    const rows = (await client.query(
      `SELECT installment_number AS n, status::text AS status FROM installments
        WHERE tenant_id=$1 AND loan_id=$2 AND installment_number IN (2,3) ORDER BY 1`,
      [fixture.tenantId, loanId]
    )).rows;
    assert.deepEqual(rows, [{ n: 2, status: 'PAID' }, { n: 3, status: 'PENDING' }]);
    const allocation = (await client.query(
      `SELECT sum(amount)::text AS amount, sum(late_fee_amount)::text AS mora
         FROM payment_allocations WHERE tenant_id=$1 AND payment_id=$2`,
      [fixture.tenantId, paid.body.id]
    )).rows[0];
    assert.equal(Number(allocation.amount), oldest.cumulativeSettlementAmount);
    assert.equal(Number(allocation.mora), oldest.lateFeeAmount);
    // Es un cobro ordinario: recibo y evento contable como cualquier otro.
    const hechos = (await client.query(
      `SELECT (SELECT count(*)::int FROM payment_receipts r
                WHERE r.tenant_id=p.tenant_id AND r.payment_id=p.id) AS receipts,
              (SELECT count(*)::int FROM accounting_events e
                WHERE e.tenant_id=p.tenant_id AND e.source_type='payment' AND e.source_id=p.id) AS events
         FROM payments p WHERE p.tenant_id=$1 AND p.id=$2`,
      [fixture.tenantId, paid.body.id]
    )).rows[0];
    assert.deepEqual(hechos, { receipts: 1, events: 1 });
    const after = await due();
    assert.deepEqual(after.installments.map((item: any) => item.installmentNumber), [3]);
    assert.equal(after.installments[0].cumulativeSettlementAmount, context.installments[1].settlementAmount,
      'la cuota siguiente conserva su importe');
    assert.equal(installments.length, 8);
  });

  await t.test('una condonación reduce el importe acumulado; otra empresa y otra cartera no lo ven', async () => {
    const before = await due();
    const target = before.installments[0];
    const waived = await handle(postLateFeeWaiver, authRequest(fixture, {
      installmentId: target.id, amount: target.lateFeeAmount,
      reason: 'Acuerdo comercial verificado con el cliente.', idempotencyKey: randomUUID()
    }, { loanId }));
    assert.equal(waived.status, 201, JSON.stringify(waived.body));
    const after = await due();
    assert.equal(after.installments[0].lateFeeAmount, 0);
    assert.equal(after.installments[0].cumulativeSettlementAmount, after.installments[0].outstandingAmount);
    await assert.rejects(paymentDueContext(authRequest(other, {}, { loanId })),
      (error: any) => error?.status === 404);
    const collector = authRequest(fixture, {}, { loanId }) as any;
    collector.auth = { ...collector.auth, role: 'CUSTOM', roleCode: 'COLLECTOR', permissions: ['payments.create'],
      assignedPortfolioScope: true, userId: randomUUID() };
    await assert.rejects(paymentDueContext(collector), (error: any) => error?.status === 404);
  });
});
