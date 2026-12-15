import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import { once } from 'node:events';
import pg, { type PoolClient } from 'pg';
import express, { type Request, type RequestHandler, type Response } from 'express';
import { purgeTenant } from './helpers/purge-tenant.js';
import { closeDatabase } from '../src/core/database/database.js';
import { errorHandler } from '../src/core/http/error.middleware.js';
import { postLoanReview } from '../src/modules/loans/loan-lifecycle.service.js';
import { loansRouter } from '../src/modules/loans/loans.routes.js';
import { operationsRouter } from '../src/modules/operations/operations.routes.js';

/*
 * Segregación de funciones en la aprobación de préstamos.
 *
 * Clientes (`canReviewClient`) y workouts (`SELF_REVIEW`) ya aplican la regla
 * del producto: quien crea no revisa su propia solicitud, salvo el
 * propietario, cuya autoaprobación es una política explícita de la empresa
 * (`ownerAutoApproveLoans`). La revisión de préstamos no la aplicaba: un
 * usuario con `loans.create` y `loans.approve` aprobaba lo que él mismo creó.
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

interface Fixture {
  tenantId: string;
  ownerId: string;
  makerId: string;
  checkerId: string;
  clientId: string;
  branch: { id: string; code: string; name: string };
}

async function createFixture(client: PoolClient): Promise<Fixture> {
  const tenantId = randomUUID();
  const ownerId = randomUUID();
  const makerId = randomUUID();
  const checkerId = randomUUID();
  const clientId = randomUUID();
  const ownerRole = randomUUID();
  const officerRole = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  await client.query(
    `INSERT INTO organizations (id, name, slug, currency, timezone)
     VALUES ($1, 'Segregación préstamos', $2, 'DOP', 'America/Santo_Domingo')`,
    [tenantId, `loan-review-sod-${suffix}`]
  );
  for (const [id, name] of [[ownerId, 'owner'], [makerId, 'maker'], [checkerId, 'checker']]) {
    await client.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES ($1, $2, $3, $4, 'integration-test')`,
      [id, name, `${name}-${suffix}`, `${name}-${suffix}@example.test`]
    );
  }
  await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
  await client.query(
    `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
     VALUES ($1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true),
            ($3, $2, 'LOAN_MANAGER', 'Gestor de crédito',
             ARRAY['loans.view','loans.create','loans.approve']::text[], false, false)`,
    [ownerRole, tenantId, officerRole]
  );
  await client.query(
    `INSERT INTO memberships (tenant_id, user_id, role, role_id)
     VALUES ($1, $2, 'OWNER', $3), ($1, $4, 'CUSTOM', $5), ($1, $6, 'CUSTOM', $5)`,
    [tenantId, ownerId, ownerRole, makerId, officerRole, checkerId]
  );
  await client.query(
    `INSERT INTO tenant_policy_versions (
       id, tenant_id, version, config, config_hash, change_reason, created_by
     ) VALUES ($1, $2, 1, '{}'::jsonb, repeat('a', 64), 'Prueba', $3)`,
    [randomUUID(), tenantId, ownerId]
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
     VALUES ($1, $2, 'Cliente', 'Segregación', '8095550101', $3, $3,
             CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE',
             (SELECT current_policy_version_id FROM organizations WHERE id = $2),
             '{}'::jsonb)`,
    [clientId, tenantId, ownerId]
  );
  const branch = await client.query<{ id: string; code: string; name: string }>(
    `SELECT id, code, name FROM branches WHERE tenant_id = $1 AND is_main = true`,
    [tenantId]
  );
  return { tenantId, ownerId, makerId, checkerId, clientId, branch: branch.rows[0]! };
}

/** Solicitud pendiente de aprobación creada por `createdBy`. */
async function pendingLoan(client: PoolClient, f: Fixture, createdBy: string): Promise<string> {
  const loanId = randomUUID();
  await client.query(
    `INSERT INTO loans
      (id, tenant_id, client_id, loan_number, principal,
       annual_interest_rate, installment_count, frequency,
       disbursement_date, first_payment_date, planned_first_payment_date,
       total_interest, total_payable, status, created_by, currency,
       policy_version_id, policy_snapshot)
     VALUES ($1, $2, $3, $4, 200.00, 12.0000, 2, 'MONTHLY',
             DATE '2026-07-01', DATE '2026-08-01', DATE '2026-08-01',
             20.00, 220.00, 'PENDING_APPROVAL', $5, 'DOP',
             (SELECT current_policy_version_id FROM organizations WHERE id = $2),
             '{}'::jsonb)`,
    [loanId, f.tenantId, f.clientId, `PG-SOD-${randomUUID().slice(0, 8)}`, createdBy]
  );
  return loanId;
}

function reviewRequest(f: Fixture, userId: string, owner: boolean, loanId: string,
  action: 'APPROVE' | 'REJECT'): Request {
  return {
    query: {}, headers: {}, get: () => undefined,
    params: { id: loanId },
    body: { action, reason: action === 'APPROVE' ? 'Revisión completa' : 'No procede' },
    auth: {
      userId, tenantId: f.tenantId, membershipId: randomUUID(), sessionId: randomUUID(),
      role: owner ? 'OWNER' : 'CUSTOM', roleId: randomUUID(),
      roleCode: owner ? 'OWNER' : 'LOAN_MANAGER', roleName: owner ? 'Propietario' : 'Gestor de crédito',
      isTenantOwner: owner && userId === f.ownerId,
      permissions: owner ? ['*'] : ['loans.view', 'loans.create', 'loans.approve', 'loans.view.all'],
      authVersion: 1, requiresPasswordChange: false, email: 'actor@example.test',
      sessionDurationMinutes: 240, cnf: { jkt: 'integration-test' }
    },
    branchContext: {
      mode: 'BRANCH', branchId: f.branch.id, canViewAll: true, allowedBranchIds: [f.branch.id],
      branches: [{ id: f.branch.id, code: f.branch.code, name: f.branch.name, isMain: true, isPrimary: true }]
    }
  } as unknown as Request;
}

async function invoke(handler: RequestHandler, req: Request) {
  let status = 200;
  let body: any;
  let error: unknown;
  await handler(req, {
    status(value: number) { status = value; return this; },
    json(value: unknown) { body = value; return this; }
  } as Response, (value?: unknown) => { error = value; });
  if (error) throw error;
  return { status, body };
}

async function state(client: PoolClient, f: Fixture, loanId: string) {
  const loan = await client.query(`SELECT status::text AS status FROM loans WHERE tenant_id=$1 AND id=$2`,
    [f.tenantId, loanId]);
  const decisions = await client.query(
    `SELECT count(*)::int AS total FROM loan_approval_decisions WHERE tenant_id=$1 AND loan_id=$2`,
    [f.tenantId, loanId]);
  return { status: loan.rows[0].status as string, decisions: decisions.rows[0].total as number };
}

test('PostgreSQL: la aprobación de préstamos separa a quien crea de quien revisa', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let f: Fixture | undefined;
  try {
    f = await createFixture(client);
    const fixture = f;

    await t.test('quien creó la solicitud no puede aprobarla ni rechazarla', async () => {
      const loanId = await pendingLoan(client, fixture, fixture.makerId);
      for (const action of ['APPROVE', 'REJECT'] as const) {
        const result = await invoke(postLoanReview, reviewRequest(fixture, fixture.makerId, false, loanId, action));
        assert.equal(result.status, 403, JSON.stringify(result.body));
        assert.match(result.body.message, /creaste/);
        assert.equal(result.body.code, 'LOAN_SELF_REVIEW_FORBIDDEN');
      }
      assert.deepEqual(await state(client, fixture, loanId), { status: 'PENDING_APPROVAL', decisions: 0 });
    });

    await t.test('otro usuario con permiso de aprobación sí revisa', async () => {
      const loanId = await pendingLoan(client, fixture, fixture.makerId);
      const result = await invoke(postLoanReview, reviewRequest(fixture, fixture.checkerId, false, loanId, 'APPROVE'));
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.deepEqual(await state(client, fixture, loanId),
        { status: 'APPROVED_PENDING_DOCUMENTS', decisions: 1 });
    });

    await t.test('el propietario conserva su excepción y revisa su propia solicitud', async () => {
      const loanId = await pendingLoan(client, fixture, fixture.ownerId);
      const result = await invoke(postLoanReview, reviewRequest(fixture, fixture.ownerId, true, loanId, 'APPROVE'));
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.deepEqual(await state(client, fixture, loanId),
        { status: 'APPROVED_PENDING_DOCUMENTS', decisions: 1 });
    });

    /*
     * Centro de aprobaciones, bandeja y revisión por HTTP real: la solicitud
     * propia se ve sin acciones de revisión, otro revisor sí las tiene y el
     * intento directo sigue rechazado por el backend.
     */
    await t.test('centro de aprobaciones y bandeja no ofrecen revisar lo propio', async () => {
      const own = await pendingLoan(client, fixture, fixture.makerId);
      const ownerLoan = await pendingLoan(client, fixture, fixture.ownerId);
      await withApi(fixture, async (call) => {
        const asMaker = await call('maker', 'GET', '/operations/approvals?kind=LOAN&limit=100');
        assert.equal(asMaker.status, 200, JSON.stringify(asMaker.body));
        const makerItem = asMaker.body.items.find((item: any) => item.id === own);
        assert.deepEqual(makerItem.allowedActions, []);
        assert.equal(makerItem.reviewBlockedReason, 'SELF_REVIEW');
        assert.equal('ownRequest' in makerItem, false);

        const asChecker = await call('checker', 'GET', '/operations/approvals?kind=LOAN&limit=100');
        const checkerItem = asChecker.body.items.find((item: any) => item.id === own);
        assert.deepEqual(checkerItem.allowedActions, ['APPROVE', 'REJECT']);
        assert.equal(checkerItem.reviewBlockedReason, undefined);

        const asOwner = await call('owner', 'GET', '/operations/approvals?kind=LOAN&limit=100');
        const ownerItem = asOwner.body.items.find((item: any) => item.id === ownerLoan);
        assert.deepEqual(ownerItem.allowedActions, ['APPROVE', 'REJECT']);

        const makerTasks = await call('maker', 'GET', '/operations/tasks?limit=100');
        assert.equal(makerTasks.status, 200, JSON.stringify(makerTasks.body));
        const makerTask = makerTasks.body.items.find((task: any) => task.id === `LOANS_PENDING_APPROVAL:${own}`);
        assert.equal(makerTask.kindLabel, 'Requiere revisión por otro usuario');
        assert.equal(makerTask.requiresAction, false);
        assert.equal(makerTask.action.label, 'Ver solicitud');

        const checkerTasks = await call('checker', 'GET', '/operations/tasks?limit=100');
        const checkerTask = checkerTasks.body.items.find((task: any) => task.id === `LOANS_PENDING_APPROVAL:${own}`);
        assert.equal(checkerTask.kindLabel, 'Solicitud por aprobar');
        assert.equal(checkerTask.requiresAction, true);

        const direct = await call('maker', 'POST', `/loans/${own}/review`,
          { action: 'APPROVE', reason: 'Intento directo' });
        assert.equal(direct.status, 403, JSON.stringify(direct.body));
        assert.equal(direct.body.code, 'LOAN_SELF_REVIEW_FORBIDDEN');
      });
      assert.deepEqual(await state(client, fixture, own), { status: 'PENDING_APPROVAL', decisions: 0 });
    });
  } finally {
    if (f) await purgeTenant(client, f.tenantId);
    client.release();
    await pool.end();
  }
});

/** API real (rutas, servicios, manejador de errores) con sesión sintética de confianza. */
async function withApi(
  f: Fixture,
  run: (call: (who: 'owner' | 'maker' | 'checker', method: string, path: string, body?: unknown)
    => Promise<{ status: number; body: any }>) => Promise<void>
) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = String(req.headers['x-test-user']);
    const userId = who === 'owner' ? f.ownerId : who === 'maker' ? f.makerId : f.checkerId;
    const base = reviewRequest(f, userId, who === 'owner', randomUUID(), 'APPROVE');
    Object.assign(req, {
      auth: (base as any).auth,
      branchContext: { ...(base as any).branchContext, mode: 'ALL', branchId: null }
    });
    next();
  });
  app.use('/api', operationsRouter, loansRouter);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    await run(async (who, method, path, body) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api${path}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-test-user': who },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { status: response.status, body: await response.json() };
    });
  } finally {
    server.close();
    await once(server, 'close');
  }
}
