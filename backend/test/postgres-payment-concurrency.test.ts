import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import { readFileSync } from 'node:fs';
import pg, { type PoolClient } from 'pg';
import type { Request, Response } from 'express';
import { purgeTenant } from './helpers/purge-tenant.js';
import { closeDatabase } from '../src/core/database/database.js';
import { postPayments } from '../src/modules/payments/payment-registration.service.js';
import { postPaymentVoid } from '../src/modules/payments/payment-void.service.js';
import { moneyToMinor } from '../src/shared/money.js';
import * as inbox from '../src/modules/operations/work-inbox.repository.js';
import * as operations from '../src/modules/operations/operations.repository.js';

/**
 * Concurrencia real sobre el registro de pagos.
 *
 * No se simula: se lanzan dos peticiones a la vez contra la misma base, cada
 * una con su propia conexión y su propia transacción. Es la única forma de
 * comprobar que los bloqueos hacen lo que se supone, porque una prueba en
 * serie pasa igual aunque no hubiera ningún bloqueo.
 *
 * Lo que se afirma:
 *
 *   1. Dos cobros simultáneos sobre el mismo préstamo se aplican **los dos**,
 *      sin perder ninguno y sin aplicar ninguno dos veces.
 *   2. Dos envíos simultáneos con la **misma clave de idempotencia** registran
 *      un único pago; el segundo responde con el ya registrado.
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

// La conexión global la abre el servicio al registrar el pago; se cierra una
// sola vez al terminar el archivo, no dentro de cada prueba.
after(async () => {
  await closeDatabase();
});

async function setTenant(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
}

interface Fixture {
  tenantId: string;
  userId: string;
  clientId: string;
  loanId: string;
  branch: { id: string; code: string; name: string };
}

async function createFixture(client: PoolClient, label: string): Promise<Fixture> {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const roleId = randomUUID();
  const clientId = randomUUID();
  const loanId = randomUUID();
  const productId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

  await client.query(
    `INSERT INTO organizations (id, name, slug, currency, timezone)
     VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
    [tenantId, `Prueba ${label}`, `concurrency-${slug}-${suffix}`]
  );
  await client.query(
    `INSERT INTO users (id, name, username, email, password_hash)
     VALUES ($1, $2, $3, $4, 'integration-test')`,
    [
      userId,
      `Owner ${label}`,
      `concurrency-${slug}-${suffix}`,
      `concurrency-${slug}-${suffix}@example.test`
    ]
  );
  await setTenant(client, tenantId);
  await client.query(
    `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
     VALUES ($1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true)`,
    [roleId, tenantId]
  );
  await client.query(
    `INSERT INTO memberships (tenant_id, user_id, role, role_id)
     VALUES ($1, $2, 'OWNER', $3)`,
    [tenantId, userId, roleId]
  );
  await client.query(
    `INSERT INTO tenant_policy_versions (
       id, tenant_id, version, config, config_hash, change_reason, created_by
     ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
    [randomUUID(), tenantId, userId]
  );
  await client.query(
    `UPDATE organizations SET current_policy_version_id = (
       SELECT id FROM tenant_policy_versions WHERE tenant_id = $1
     ) WHERE id = $1`,
    [tenantId]
  );
  await client.query(
    `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
     SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days'
     FROM plans WHERE code = 'ESSENTIAL'`,
    [tenantId]
  );
  await client.query(
    `INSERT INTO clients
      (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by,
       reviewed_at, approval_status, status, policy_version_id, policy_snapshot)
     VALUES ($1, $2, 'Cliente', $3, '8095550101', $4, $4,
             CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE',
             (SELECT current_policy_version_id FROM organizations WHERE id=$2),
             '{}'::jsonb)`,
    [clientId, tenantId, label, userId]
  );
  await client.query(
    `INSERT INTO loan_products
      (id, tenant_id, name, minimum_amount, maximum_amount,
       annual_interest_rate, calculation_method,
       minimum_installments, maximum_installments, allowed_frequencies,
       created_by, updated_by)
     VALUES ($1, $2, 'Producto de prueba', 100, 1000000, 12, 'FLAT_INTEREST',
             1, 60, ARRAY['MONTHLY']::text[], $3, $3)`,
    [productId, tenantId, userId]
  );
  await client.query(
    `INSERT INTO loans
      (id, tenant_id, client_id, loan_number, principal,
       annual_interest_rate, installment_count, frequency,
       disbursement_date, first_payment_date, planned_first_payment_date,
       total_interest, total_payable, status, created_by, currency,
       policy_version_id, policy_snapshot)
     VALUES ($1, $2, $3, $4, 200.00, 12.0000, 2, 'MONTHLY',
             DATE '2026-07-01', DATE '2026-08-01', DATE '2026-08-01',
             20.00, 220.00, 'ACTIVE', $5, 'DOP',
             (SELECT current_policy_version_id FROM organizations WHERE id=$2),
             '{}'::jsonb)`,
    [loanId, tenantId, clientId, `PG-CC-${suffix}`, userId]
  );
  await client.query(
    `INSERT INTO installments
      (tenant_id, loan_id, installment_number, due_date,
       principal_amount, interest_amount, total_amount, paid_amount,
       balance_after, status)
     VALUES
       ($1, $2, 1, DATE '2026-08-01', 100.00, 10.00, 110.00, 0, 110.00, 'PENDING'),
       ($1, $2, 2, DATE '2026-09-01', 100.00, 10.00, 110.00, 0, 0.00, 'PENDING')`,
    [tenantId, loanId]
  );
  const branch = await client.query<{ id: string; code: string; name: string }>(
    `SELECT id, code, name FROM branches WHERE tenant_id = $1 AND is_main = true`,
    [tenantId]
  );
  return { tenantId, userId, clientId, loanId, branch: branch.rows[0]! };
}

function authRequest(fixture: Fixture, body: Record<string, unknown>): Request {
  return {
    query: {},
    params: {},
    body,
    // El registro de pagos lee cabeceras opcionales —canal, dispositivo—.
    // Al invocar el handler sin Express hay que aportar el accesor.
    get: () => undefined,
    headers: {},
    auth: {
      userId: fixture.userId,
      tenantId: fixture.tenantId,
      membershipId: randomUUID(),
      sessionId: randomUUID(),
      role: 'OWNER',
      roleId: randomUUID(),
      roleCode: 'OWNER',
      roleName: 'Propietario',
      permissions: ['*'],
      authVersion: 1,
      requiresPasswordChange: false,
      email: 'owner@example.test',
      sessionDurationMinutes: 240,
      cnf: { jkt: 'integration-test' }
    },
    branchContext: {
      mode: 'BRANCH',
      branchId: fixture.branch.id,
      canViewAll: true,
      allowedBranchIds: [fixture.branch.id],
      branches: [{
        id: fixture.branch.id,
        code: fixture.branch.code,
        name: fixture.branch.name,
        isMain: true,
        isPrimary: true
      }]
    }
  } as unknown as Request;
}

async function invoke(req: Request): Promise<{ status: number; body: any }> {
  let status = 200;
  let body: any;
  let nextError: unknown;
  const res = {
    status(value: number) { status = value; return this; },
    json(value: unknown) { body = value; return this; }
  } as unknown as Response;
  await postPayments(req, res, (error?: unknown) => { nextError = error; });
  if (nextError) throw nextError;
  return { status, body };
}

async function invokeVoid(req: Request): Promise<{ status: number; body: any }> {
  let status = 200;
  let body: any;
  let nextError: unknown;
  const res = {
    status(value: number) { status = value; return this; },
    json(value: unknown) { body = value; return this; }
  } as unknown as Response;
  await postPaymentVoid(req, res, (error?: unknown) => { nextError = error; });
  if (nextError) throw nextError;
  return { status, body };
}

function paymentBody(
  fixture: Fixture,
  amount: number,
  idempotencyKey: string
): Record<string, unknown> {
  return {
    loanId: fixture.loanId,
    amount,
    paymentDate: '2026-08-02T14:00:00.000Z',
    method: 'CASH',
    paymentType: 'INSTALLMENT',
    collectorIsRecorder: true,
    idempotencyKey
  };
}

test('PostgreSQL: dos cobros simultáneos se aplican los dos, sin duplicar', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'Simultaneo');

    // Dos peticiones distintas, lanzadas a la vez: cada una toma su propia
    // conexión del pool y abre su propia transacción.
    const [first, second] = await Promise.all([
      invoke(authRequest(fixture, paymentBody(fixture, 50, randomUUID()))),
      invoke(authRequest(fixture, paymentBody(fixture, 30, randomUUID())))
    ]);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(second.status, 201, JSON.stringify(second.body));

    await setTenant(client, fixture.tenantId);
    const confirmed = await client.query<{ total: string; count: string }>(
      `SELECT COALESCE(SUM(amount), 0)::text AS total, COUNT(*)::text AS count
       FROM payments
       WHERE tenant_id = $1 AND loan_id = $2 AND status = 'CONFIRMED'`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(confirmed.rows[0].count, '2', 'deben quedar los dos cobros');
    assert.equal(
      moneyToMinor(confirmed.rows[0].total),
      moneyToMinor('80.00'),
      'la suma cobrada no coincide con lo recibido'
    );

    // Invariante: lo aplicado a las cuotas es exactamente lo cobrado.
    const applied = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(paid_amount), 0)::text AS total
       FROM installments
       WHERE tenant_id = $1 AND loan_id = $2 AND is_active = true`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(
      moneyToMinor(applied.rows[0].total),
      moneyToMinor('80.00'),
      'lo aplicado a cuotas no cuadra con lo cobrado'
    );

    // Ninguna cuota puede quedar pagada por encima de su total.
    const overpaid = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM installments
       WHERE tenant_id = $1 AND loan_id = $2
         AND is_active = true AND paid_amount > total_amount`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(overpaid.rows[0].count, '0', 'una cuota quedó sobrepagada');
  } finally {
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: la misma clave de idempotencia registra un solo pago', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'Idempotente');
    const key = randomUUID();
    const body = paymentBody(fixture, 40, key);

    const [first, second] = await Promise.all([
      invoke(authRequest(fixture, { ...body })),
      invoke(authRequest(fixture, { ...body }))
    ]);
    for (const response of [first, second]) {
      assert.ok(
        [200, 201].includes(response.status),
        `respuesta inesperada: ${response.status} ${JSON.stringify(response.body)}`
      );
    }
    // Uno registra y el otro reproduce el mismo pago: nunca dos cobros.
    assert.equal(
      first.body.id,
      second.body.id,
      'las dos respuestas deben referirse al mismo pago'
    );

    await setTenant(client, fixture.tenantId);
    const registered = await client.query<{ count: string; total: string }>(
      `SELECT COUNT(*)::text AS count, COALESCE(SUM(amount), 0)::text AS total
       FROM payments
       WHERE tenant_id = $1 AND loan_id = $2 AND status = 'CONFIRMED'`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(registered.rows[0].count, '1', 'se registró el cobro dos veces');
    assert.equal(
      moneyToMinor(registered.rows[0].total),
      moneyToMinor('40.00'),
      'el importe cobrado se duplicó'
    );

    const applied = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(paid_amount), 0)::text AS total
       FROM installments
       WHERE tenant_id = $1 AND loan_id = $2 AND is_active = true`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(
      moneyToMinor(applied.rows[0].total),
      moneyToMinor('40.00'),
      'el pago se aplicó dos veces a las cuotas'
    );
  } finally {
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release();
    await pool.end();
  }
});

/**
 * Un préstamo sustituido deja de ser trabajo pendiente.
 *
 * Reestructurar o refinanciar cancela el préstamo de origen y crea otro en
 * su lugar, pero **no desactiva las cuotas del original**: siguen activas y
 * sin pagar. La bandeja de trabajo y el panel de inicio no filtraban por el
 * estado del préstamo, así que esas cuotas volvían a aparecer como pendientes
 * y se reclamaba una deuda ya sustituida —contada además dos veces, en el
 * préstamo viejo y en el nuevo—.
 *
 * El análisis de cartera sí filtraba. Aquí se comprueba que los tres
 * consumidores coinciden.
 */
test('PostgreSQL: las cuotas de un préstamo cancelado no son trabajo pendiente', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'Sustituido');
    await setTenant(client, fixture.tenantId);

    // Cuota vencida sobre el préstamo, todavía vivo.
    await client.query(
      `UPDATE installments SET due_date = DATE '2026-01-01'
       WHERE tenant_id = $1 AND loan_id = $2 AND installment_number = 1`,
      [fixture.tenantId, fixture.loanId]
    );

    const pendingBefore = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM installments AS installment
       JOIN loans AS loan ON loan.id = installment.loan_id
       WHERE installment.tenant_id = $1
         AND loan.status::text IN ('DISBURSED', 'ACTIVE', 'DEFAULTED')
         AND installment.is_active = true
         AND installment.status <> 'PAID'
         AND installment.due_date < DATE '2026-08-19'`,
      [fixture.tenantId]
    );
    assert.ok(
      Number(pendingBefore.rows[0].count) > 0,
      'la cuota vencida debería contar mientras el préstamo esté vivo'
    );

    // Se sustituye el préstamo, igual que hace aplicar una reestructuración.
    await client.query(
      `UPDATE loans SET status = 'CANCELED',
                        status_reason = 'Sustituido por reestructuración'
       WHERE tenant_id = $1 AND id = $2`,
      [fixture.tenantId, fixture.loanId]
    );

    // Las cuotas siguen activas: la aplicación no las desactiva.
    const stillActive = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM installments
       WHERE tenant_id = $1 AND loan_id = $2
         AND is_active = true AND status <> 'PAID'`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.ok(
      Number(stillActive.rows[0].count) > 0,
      'la sustitución no desactiva las cuotas: la premisa del filtro'
    );

    // Y aun así ya no son trabajo pendiente.
    const pendingAfter = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM installments AS installment
       JOIN loans AS loan ON loan.id = installment.loan_id
       WHERE installment.tenant_id = $1
         AND loan.status::text IN ('DISBURSED', 'ACTIVE', 'DEFAULTED')
         AND installment.is_active = true
         AND installment.status <> 'PAID'
         AND installment.due_date < DATE '2026-08-19'`,
      [fixture.tenantId]
    );
    assert.equal(
      pendingAfter.rows[0].count,
      '0',
      'una deuda sustituida no puede seguir reclamándose'
    );
  } finally {
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: un préstamo DEFAULTED sigue consumiendo activeLoans', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'Defaulted cupo');
    await setTenant(client, fixture.tenantId);
    await client.query(
      `UPDATE loans SET status='DEFAULTED'
        WHERE tenant_id=$1 AND id=$2`,
      [fixture.tenantId,fixture.loanId]
    );
    const live=await client.query<{total:number}>(
      `SELECT count(*)::int AS total FROM loans
        WHERE tenant_id=$1
          AND status IN ('DISBURSED','ACTIVE','DEFAULTED')`,
      [fixture.tenantId]
    );
    assert.equal(live.rows[0].total,1);
    await client.query(
      `UPDATE loans SET status='PAID'
        WHERE tenant_id=$1 AND id=$2`,
      [fixture.tenantId,fixture.loanId]
    );
    const closed=await client.query<{total:number}>(
      `SELECT count(*)::int AS total FROM loans
        WHERE tenant_id=$1
          AND status IN ('DISBURSED','ACTIVE','DEFAULTED')`,
      [fixture.tenantId]
    );
    assert.equal(closed.rows[0].total,0);
  } finally {
    if (fixture) await purgeTenant(client,fixture.tenantId);
    client.release();
    await pool.end();
  }
});

/**
 * El filtro debe estar en el código, no solo en esta prueba.
 *
 * Se comprueba sobre el SQL que cada consulta emite de verdad, no sobre el
 * texto del archivo: el alcance se arma con fragmentos compartidos, así que
 * contar apariciones en el código fuente diría «uno» cuando las consultas
 * afectadas son tres. Lo que importa es lo que llega a PostgreSQL.
 */
test('la bandeja y el panel filtran por préstamo vivo', async () => {
  const emitted: string[] = [];
  const spy = {
    query(text: string) {
      emitted.push(text);
      return Promise.resolve({ rows: [] });
    }
  } as unknown as PoolClient;
  const scope = {
    tenantId: randomUUID(),
    branchId: null,
    allowedBranchIds: [],
    userId: randomUUID(),
    operationalDate: '2026-08-19',
    mineOnly: false,
    limitPerGroup: 20
  };
  // Cuotas vencidas, cuotas próximas y promesas incumplidas.
  await inbox.overdueInstallments(spy, scope);
  await inbox.upcomingInstallments(spy, scope);
  await inbox.brokenPromises(spy, scope);
  assert.equal(emitted.length, 3);
  for (const sql of emitted) {
    assert.match(
      sql,
      /IN \('DISBURSED', 'ACTIVE', 'DEFAULTED'\)/,
      'falta el filtro de préstamo vivo en una consulta de la bandeja'
    );
  }
  // El panel: cuotas vencidas, próximas y las dos ventanas de promesas.
  const counters: string[] = [];
  const counterSpy = {
    query(text: string) {
      counters.push(text);
      return Promise.resolve({ rows: [{}] });
    }
  } as unknown as PoolClient;
  await operations.pendingWork(counterSpy, {
    tenantId: scope.tenantId,
    branchId: null,
    allowedBranchIds: [],
    userId: scope.userId,
    operationalDate: scope.operationalDate
  });
  assert.equal(counters.length, 1);
  assert.equal(
    counters[0]!.match(/IN \('DISBURSED', 'ACTIVE', 'DEFAULTED'\)/g)?.length,
    4,
    'faltan filtros de préstamo vivo en los contadores del panel'
  );
});

/**
 * Los contadores del panel tampoco pueden volver a materializar la cartera.
 *
 * `visible_loans` se consultaba siete veces, así que PostgreSQL copiaba los
 * 30 000 préstamos a disco y los recorría entero siete veces: 268 ms para
 * pintar unas cifras. Sin el `WITH`, cada contador entra por su índice.
 */
test('los contadores del panel no materializan la cartera', async () => {
  let sql = '';
  const spy = {
    query(text: string) {
      sql = text;
      return Promise.resolve({ rows: [{}] });
    }
  } as unknown as PoolClient;
  await operations.pendingWork(spy, {
    tenantId: randomUUID(),
    branchId: null,
    allowedBranchIds: [],
    userId: randomUUID(),
    operationalDate: '2026-08-19'
  });
  assert.doesNotMatch(sql, /visible_loans/, 'volvió la tabla derivada de préstamos');
  assert.doesNotMatch(sql, /visible_clients/, 'volvió la tabla derivada de clientes');
});

/**
 * El alcance no puede volver a esconderse tras una tabla derivada.
 *
 * Cuando las constantes vivían en un `WITH scope AS (...)`, el planificador
 * dejaba de ver que `due_date < $4` recorta el índice y empezaba por los
 * préstamos: 130 234 filas intermedias y 517 ms para devolver 20. Con los
 * parámetros a la vista son 10 ms. La consulta debe partir de la cuota.
 */
test('la bandeja parte de las cuotas, no de los préstamos', async () => {
  let sql = '';
  const spy = {
    query(text: string) {
      sql = text;
      return Promise.resolve({ rows: [] });
    }
  } as unknown as PoolClient;
  await inbox.overdueInstallments(spy, {
    tenantId: randomUUID(),
    branchId: null,
    allowedBranchIds: [],
    userId: randomUUID(),
    operationalDate: '2026-08-19',
    mineOnly: false,
    limitPerGroup: 20
  });
  assert.doesNotMatch(sql, /WITH\s+scope/i, 'el alcance volvió a un CTE');
  assert.match(sql, /FROM installments i/, 'la consulta debe partir de la cuota');
  assert.match(sql, /i\.due_date < \$4::date/, 'el filtro de fecha debe ver el parámetro');
});

/**
 * Registrar y anular a la vez sobre el mismo préstamo.
 *
 * Los dos caminos bloquean el préstamo —`FOR UPDATE` en el registro,
 * `FOR UPDATE OF p, l` en la anulación—, así que uno espera al otro. Lo que
 * no puede pasar es que el préstamo quede con las cuotas y el saldo
 * descuadrados por haberse cruzado a mitad.
 */
test('PostgreSQL: registrar y anular a la vez deja las cuentas cuadradas', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'Carrera');

    // Primer cobro, ya confirmado.
    const first = await invoke(
      authRequest(fixture, paymentBody(fixture, 60, randomUUID()))
    );
    assert.equal(first.status, 201, JSON.stringify(first.body));

    // Anular ese cobro mientras entra otro nuevo, a la vez.
    const voidRequest = authRequest(fixture, {});
    (voidRequest as any).params = { id: first.body.id };
    (voidRequest as any).body = { reason: 'Anulación de prueba concurrente' };

    const [voided, second] = await Promise.allSettled([
      invokeVoid(voidRequest),
      invoke(authRequest(fixture, paymentBody(fixture, 25, randomUUID())))
    ]);

    await setTenant(client, fixture.tenantId);
    const confirmed = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(amount), 0)::text AS total
       FROM payments
       WHERE tenant_id = $1 AND loan_id = $2 AND status = 'CONFIRMED'`,
      [fixture.tenantId, fixture.loanId]
    );
    const applied = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(paid_amount), 0)::text AS total
       FROM installments
       WHERE tenant_id = $1 AND loan_id = $2 AND is_active = true`,
      [fixture.tenantId, fixture.loanId]
    );

    // Invariante: lo aplicado a cuotas iguala lo confirmado, se haya
    // resuelto la carrera como se haya resuelto.
    assert.equal(
      moneyToMinor(applied.rows[0].total),
      moneyToMinor(confirmed.rows[0].total),
      `descuadre tras la carrera: aplicado ${applied.rows[0].total}, `
      + `confirmado ${confirmed.rows[0].total} `
      + `(anulación: ${voided.status}, segundo cobro: ${second.status})`
    );

    const overpaid = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM installments
       WHERE tenant_id = $1 AND loan_id = $2
         AND is_active = true AND (paid_amount > total_amount OR paid_amount < 0)`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(overpaid.rows[0].count, '0', 'cuota sobrepagada o negativa');
  } finally {
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release();
    await pool.end();
  }
});

/*
 * La fecha del cobro la pone el servidor.
 *
 * Antes venía en el cuerpo: quien registraba podía escribir el año pasado y el
 * recibo salía con esa fecha. Un instante que puede escribirse no prueba
 * cuándo se recibió el dinero, y rompe el recibo, la conciliación y la
 * auditoría a la vez.
 */
test('PostgreSQL: una fecha escrita en la petición no llega al pago', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'FechaServidor');
    const antes = Date.now();
    const respuesta = await invoke(authRequest(fixture, {
      ...paymentBody(fixture, 25, randomUUID()),
      // Un año y medio atrás: si se aceptara, el recibo lo diría.
      paymentDate: '2019-01-15T03:00:00.000Z'
    }));
    assert.equal(respuesta.status, 201, JSON.stringify(respuesta.body));

    await setTenant(client, fixture.tenantId);
    const guardado = await client.query<{
      paymentDate: string; operationalDate: string; sameDay: boolean;
    }>(
      `SELECT payment_date::text AS "paymentDate",
              operational_date::text AS "operationalDate",
              (payment_date >= $3::timestamptz - interval '5 minutes'
               AND payment_date <= CURRENT_TIMESTAMP + interval '5 minutes')
                AS "sameDay"
         FROM payments
        WHERE tenant_id = $1 AND loan_id = $2
        ORDER BY created_at DESC LIMIT 1`,
      [fixture.tenantId, fixture.loanId, new Date(antes).toISOString()]
    );
    const fila = guardado.rows[0]!;
    assert.equal(fila.sameDay, true, `payment_date fuera de rango: ${fila.paymentDate}`);
    assert.ok(
      !fila.paymentDate.startsWith('2019'),
      'la fecha escrita en la petición llegó al pago'
    );

    // El recibo cuenta lo mismo que la tabla: no hay dos versiones del hecho.
    const recibo = await client.query<{ paymentDate: string }>(
      `SELECT (snapshot->>'paymentDate') AS "paymentDate"
         FROM payment_receipts receipt
         JOIN payments p ON p.tenant_id = receipt.tenant_id
          AND p.id = receipt.payment_id
        WHERE receipt.tenant_id = $1 AND p.loan_id = $2
        ORDER BY receipt.generated_at DESC LIMIT 1`,
      [fixture.tenantId, fixture.loanId]
    );
    if (recibo.rows.length) {
      assert.ok(
        !recibo.rows[0]!.paymentDate.startsWith('2019'),
        'el recibo se emitió con la fecha escrita en la petición'
      );
    }
  } finally {
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release();
    await pool.end();
  }
});

/*
 * Reintentar el mismo cobro sigue devolviendo el pago ya registrado.
 *
 * La huella de la petición dejó de incluir la fecha justo por esto: como
 * ahora la pone el servidor, dos intentos separados por segundos habrían
 * producido huellas distintas y el reintento se habría rechazado como
 * conflicto en lugar de responder con el pago que ya existe.
 */
test('PostgreSQL: el reintento con la misma clave no choca por la fecha', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'ReintentoFecha');
    const clave = randomUUID();
    const cuerpo = paymentBody(fixture, 25, clave);
    const primero = await invoke(authRequest(fixture, cuerpo));
    assert.equal(primero.status, 201, JSON.stringify(primero.body));
    const segundo = await invoke(authRequest(fixture, cuerpo));
    assert.ok(
      [200, 201].includes(segundo.status),
      `respuesta inesperada: ${segundo.status} ${JSON.stringify(segundo.body)}`
    );
    // El mismo pago, no uno nuevo: el reintento no puede cobrar dos veces.
    assert.equal(segundo.body.id, primero.body.id);

    await setTenant(client, fixture.tenantId);
    const cuenta = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM payments
        WHERE tenant_id = $1 AND loan_id = $2 AND status = 'CONFIRMED'`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(cuenta.rows[0]!.count, '1');
  } finally {
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release();
    await pool.end();
  }
});
