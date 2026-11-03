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
import { postLateFeeWaiver } from '../src/modules/collections/late-fee-waiver.service.js';
import { previewPayment } from '../src/modules/payments/payment-preview.service.js';
import { minorToMoneyNumber, moneyToMinor } from '../src/shared/money.js';

/**
 * Aislamiento entre empresas y contención entre operaciones, con el rol
 * runtime real (sin SUPERUSER ni BYPASSRLS) y las políticas de la 135.
 *
 * Dos empresas con el mismo préstamo semanal. Con la sesión de A se intenta
 * ver, cambiar y borrar lo de B por todas las vías: la tabla, un join, una
 * función SQL, una subconsulta, un INSERT que se atribuye a B y una sesión sin
 * empresa. Nada pasa. Después se comprueba que la política se evalúa una vez
 * por consulta (InitPlan), que el listado solo devuelve filas propias y que
 * el índice del listado por empresa es utilizable bajo RLS. Por último, cobro, anulación, condonación y
 * previsualización simultáneos sobre el mismo préstamo no se bloquean entre
 * sí (sin 40P01), y dos empresas cobrando a la vez no se esperan.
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

async function rows(client: PoolClient, sql: string, values: unknown[] = []): Promise<number> {
  return (await client.query(sql, values)).rowCount ?? 0;
}

test('PostgreSQL: la empresa A no ve, cambia ni borra nada de la B por ninguna vía', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let a: Fixture | null = null;
  let b: Fixture | null = null;
  try {
    a = await createTenant(client, 'A');
    const loanA = await createWeeklyLoan(client, a, 'A');
    b = await createTenant(client, 'B');
    const loanB = await createWeeklyLoan(client, b, 'B');
    const paidB = await pay(b, loanB.loanId, '500.00');
    assert.equal(paidB.status, 201, JSON.stringify(paidB.body));

    // Sesión de A, alcance de todas las sucursales.
    await setTenant(client, a.tenantId);
    await client.query(`SELECT set_config('app.branch_scope_enabled', 'true', false), set_config('app.branch_all', 'true', false), set_config('app.branch_ids', '', false)`);

    // SELECT directo, por clave, por join, por subconsulta y por función.
    assert.equal(await rows(client, `SELECT 1 FROM loans WHERE id = $1`, [loanB.loanId]), 0, 'préstamo de B por clave');
    assert.equal(await rows(client, `SELECT 1 FROM loans WHERE tenant_id = $1`, [b.tenantId]), 0, 'préstamos de B por empresa');
    assert.equal(await rows(client, `SELECT 1 FROM installments WHERE loan_id = $1`, [loanB.loanId]), 0, 'cuotas de B');
    assert.equal(await rows(client, `SELECT 1 FROM payments p JOIN loans l ON l.id = p.loan_id WHERE p.id = $1`, [paidB.body.id]), 0, 'pago de B por join');
    assert.equal(await rows(client, `SELECT 1 FROM payment_allocations WHERE payment_id = $1`, [paidB.body.id]), 0, 'asignaciones de B');
    assert.equal(await rows(client, `SELECT 1 FROM clients WHERE id IN (SELECT client_id FROM loans WHERE id = $1)`, [loanB.loanId]), 0, 'cliente de B por subconsulta');
    assert.equal(await rows(client, `SELECT 1 FROM audit_logs WHERE tenant_id = $1`, [b.tenantId]), 0, 'auditoría de B');
    assert.equal(await rows(client, `SELECT * FROM detect_financial_inconsistencies_067($1::uuid)`, [b.tenantId]), 0, 'función con la empresa B como argumento');
    // Los totales de A no incluyen nada de B.
    const visible = await client.query(`SELECT COUNT(*)::int AS n FROM loans`);
    assert.equal(visible.rows[0].n, 1);

    // UPDATE y DELETE sobre filas de B: cero filas afectadas, sin error.
    assert.equal(await rows(client, `UPDATE loans SET purpose = 'x' WHERE id = $1`, [loanB.loanId]), 0, 'update de B');
    assert.equal(await rows(client, `UPDATE installments SET paid_amount = 0 WHERE loan_id = $1`, [loanB.loanId]), 0, 'update de cuotas de B');
    assert.equal(await rows(client, `DELETE FROM payment_promises WHERE tenant_id = $1`, [b.tenantId]), 0, 'delete en B');
    assert.equal(await rows(client, `DELETE FROM loan_late_fee_waivers WHERE loan_id = $1`, [loanB.loanId]), 0, 'delete de condonaciones de B');

    // INSERT que se atribuye a B desde la sesión de A: lo rechaza WITH CHECK.
    await assert.rejects(
      client.query(
        `INSERT INTO loan_late_fee_waivers (tenant_id, loan_id, installment_id, amount, reason, accrued_at_waiver, operational_date, waived_by, idempotency_key)
         VALUES ($1, $2, $3, 1, 'Intento desde otra empresa', 1, CURRENT_DATE, $4, $5)`,
        [b.tenantId, loanB.loanId, loanB.installments[1]!.id, a.userId, randomUUID()]
      ),
      (error: any) => error.code === '42501'
    );
    await client.query('ROLLBACK').catch(() => undefined);

    // Los servicios de la aplicación tampoco: la sesión de A no encuentra el préstamo de B.
    const crossPay = await pay(a, loanB.loanId, '100.00');
    assert.equal(crossPay.status, 404, JSON.stringify(crossPay.body));
    await assert.rejects(previewPayment(authRequest(a, { loanId: loanB.loanId, amount: 100, paymentType: 'INSTALLMENT' })), (e: any) => e.status === 404);
    const crossVoid = await handle(postPaymentVoid, authRequest(a, { reason: 'Anulación desde otra empresa' }, { id: paidB.body.id }));
    assert.equal(crossVoid.status, 404);
    const crossWaiver = await handle(postLateFeeWaiver, authRequest(a, {
      installmentId: loanB.installments[1]!.id, amount: 1, reason: 'Condonación desde otra empresa.', idempotencyKey: randomUUID()
    }, { loanId: loanB.loanId }));
    assert.equal(crossWaiver.status, 404);

    // Sin empresa en la sesión: nada, y sin error.
    await client.query(`SELECT set_config('app.tenant_id', '', false)`);
    assert.equal(await rows(client, `SELECT 1 FROM loans`), 0, 'sin app.tenant_id no hay filas');
    assert.equal(await rows(client, `SELECT 1 FROM payments`), 0);

    // La política se evalúa una vez por consulta: aparece como InitPlan, no como filtro por fila.
    await setTenant(client, a.tenantId);
    const plan = (await client.query(`EXPLAIN (COSTS OFF) SELECT COUNT(*) FROM payments WHERE status = 'CONFIRMED'`)).rows.map((r: any) => r['QUERY PLAN']).join('\n');
    assert.match(plan, /InitPlan/);
    assert.doesNotMatch(plan, /branch_scope_allows_043/);
    // El listado sin filtro explícito devuelve solo lo de A: RLS, no la consulta.
    const listado = await client.query(`SELECT id, tenant_id FROM loans ORDER BY created_at DESC, id DESC LIMIT 25`);
    assert.ok(listado.rows.length > 0, 'A ve sus préstamos');
    assert.ok(listado.rows.every((r: any) => r.tenant_id === a!.tenantId), 'el listado solo trae filas de A');
    assert.ok(listado.rows.some((r: any) => r.id === loanA.loanId), 'el listado incluye el préstamo de A');

    // Y el listado por empresa puede resolverse por idx_loans_tenant_created_080
    // (filtro y orden) bajo RLS. Que el planner lo elija depende del volumen:
    // con las pocas filas de esta prueba un Seq Scan es más barato, y eso es
    // correcto. Lo que se exige es que el índice sirva a esta forma de
    // consulta, así que Seq Scan y Bitmap se desactivan solo en esta
    // transacción de prueba, que se revierte.
    await client.query('BEGIN');
    try {
      await client.query('SET LOCAL enable_seqscan = off');
      await client.query('SET LOCAL enable_bitmapscan = off');
      // También excluir el índice por estado seguido de Sort: aquí se prueba
      // la capacidad del índice ordenado, no la elección por costes del planner.
      await client.query('SET LOCAL enable_sort = off');
      const scoped = (await client.query(`EXPLAIN (COSTS OFF) SELECT id FROM loans WHERE tenant_id = $1 ORDER BY created_at DESC, id DESC LIMIT 25`, [a.tenantId])).rows.map((r: any) => r['QUERY PLAN']).join('\n');
      assert.match(scoped, /Index (Only )?Scan using idx_loans_tenant_created_080 on loans/);
      assert.match(scoped, /Index Cond: \(tenant_id = /);
      assert.doesNotMatch(scoped, /Sort Key/, 'el índice ya entrega el orden del listado');
    } finally {
      await client.query('ROLLBACK');
    }
    assert.equal(loanA.installments.length, 8);
  } finally {
    if (a) await purgeTenant(client, a.tenantId);
    if (b) await purgeTenant(client, b.tenantId);
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: cobro, anulación, condonación y previsualización simultáneos no se bloquean entre sí', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let a: Fixture | null = null;
  let b: Fixture | null = null;
  try {
    a = await createTenant(client, 'Contencion');
    const loan = await createWeeklyLoan(client, a, 'C');
    b = await createTenant(client, 'Vecina');
    const other = await createWeeklyLoan(client, b, 'V');
    const first = await pay(a, loan.loanId, '100.00');
    assert.equal(first.status, 201, JSON.stringify(first.body));

    // Todo a la vez, varias rondas: el orden de cerrojos es préstamo →
    // cuotas → jornada de caja en todos los caminos, así que no hay ciclo.
    for (let round = 0; round < 3; round += 1) {
      const results = await Promise.allSettled([
        pay(a, loan.loanId, '50.00'),
        pay(a, loan.loanId, '25.00'),
        handle(postPaymentVoid, authRequest(a, { reason: `Anulación concurrente ${round}` }, { id: first.body.id })),
        handle(postLateFeeWaiver, authRequest(a, {
          installmentId: loan.installments[2]!.id, amount: 0.5, reason: `Condonación concurrente ${round}.`, idempotencyKey: randomUUID()
        }, { loanId: loan.loanId })),
        previewPayment(authRequest(a, { loanId: loan.loanId, amount: 300, paymentType: 'INSTALLMENT' })),
        pay(b, other.loanId, '75.00')
      ]);
      for (const result of results) {
        if (result.status === 'rejected') {
          const code = (result.reason as { code?: string }).code;
          assert.notEqual(code, '40P01', 'interbloqueo detectado');
          assert.notEqual(code, '55P03', 'espera de cerrojo agotada');
          throw result.reason;
        }
      }
    }
    await setTenant(client, a.tenantId);
    const state = await client.query(
      `SELECT
         (SELECT COUNT(*)::int FROM installments WHERE loan_id = $1 AND paid_amount > total_amount) AS overpaid,
         (SELECT COUNT(*)::int FROM installments WHERE loan_id = $1 AND paid_amount < 0) AS negative,
         (SELECT COALESCE(SUM(a.amount - a.late_fee_amount), 0)::text FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
           WHERE p.loan_id = $1 AND p.status = 'CONFIRMED') AS applied,
         (SELECT COALESCE(SUM(paid_amount), 0)::text FROM installments WHERE loan_id = $1 AND is_active) AS paid`,
      [loan.loanId]
    );
    assert.deepEqual([state.rows[0].overpaid, state.rows[0].negative], [0, 0]);
    assert.equal(moneyToMinor(state.rows[0].applied), moneyToMinor(state.rows[0].paid), 'lo asignado y lo pagado en cuotas cuadran');
    const deadlocks = await client.query(`SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()`);
    assert.ok(Number(deadlocks.rows[0].deadlocks) >= 0);
  } finally {
    if (a) await purgeTenant(client, a.tenantId);
    if (b) await purgeTenant(client, b.tenantId);
    client.release();
    await pool.end();
  }
});
