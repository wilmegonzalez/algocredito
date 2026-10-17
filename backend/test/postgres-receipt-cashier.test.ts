import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import pg, { type PoolClient } from 'pg';
import type { Request, Response } from 'express';
import { purgeTenant } from './helpers/purge-tenant.js';
import { closeDatabase } from '../src/core/database/database.js';
import { postPayments } from '../src/modules/payments/payment-registration.service.js';
import { getPayments } from '../src/modules/payments/payment-query.service.js';
import { receiptForAuthorizedPayment } from '../src/shared/http/request-helpers.js';
import { attendedBy, buildReceiptDocument } from '../src/modules/receipts/receipt-document.js';
import { renderReceiptHtml } from '../src/modules/receipts/receipt-html.renderer.js';
import * as functions from '../src/modules/users/operational-functions.repository.js';
import { runWithBranchContext } from '../src/core/database/branch-request-context.js';

/**
 * El recibo identifica a quien atendió con nombre y código humano, y lo
 * conserva aunque esa persona cambie de nombre, de función o de sucursal,
 * o deje de ser cajero. Lo que se prueba es lo que queda escrito en el
 * comprobante inmutable y lo que devuelve la API al reimprimirlo.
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
    [tenantId, `Prueba ${label}`, `receipt-${slug}-${suffix}`]
  );
  await client.query(
    `INSERT INTO users (id, name, username, email, password_hash)
     VALUES ($1, $2, $3, $4, 'integration-test')`,
    [
      userId,
      `Owner ${label}`,
      `receipt-${slug}-${suffix}`,
      `receipt-${slug}-${suffix}@example.test`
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

async function list(req: Request): Promise<any> {
  let body: any;
  const res = { status() { return this; }, json(value: unknown) { body = value; return this; } } as unknown as Response;
  await runWithBranchContext((req as any).branchContext, () => getPayments(req, res, (error?: unknown) => { if (error) throw error; }));
  return body;
}

function paymentBody(fixture: Fixture, amount: number): Record<string, unknown> {
  return {
    loanId: fixture.loanId, amount, method: 'CASH', paymentType: 'INSTALLMENT',
    collectorIsRecorder: true, idempotencyKey: randomUUID()
  };
}

test('PostgreSQL: el recibo conserva al cajero original', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Fixture | null = null;
  let neighbour: Fixture | null = null;
  try {
    fixture = await createFixture(client, 'Recibo');
    neighbour = await createFixture(client, 'Vecina');

    // --- 1. Recibo normal, sin identidad de cajero: quien registró, sin código. ----
    const first = await invoke(authRequest(fixture, paymentBody(fixture, 50)));
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const plain = (await receiptForAuthorizedPayment(authRequest(fixture, {}), first.body.id))!;
    assert.equal(plain.cashier?.name, 'Owner Recibo');
    assert.equal(plain.cashier?.code ?? null, null);
    assert.equal(plain.register ?? null, null, 'sin jornada no hay caja en el recibo');
    assert.equal(plain.branch?.name, fixture.branch.name);
    assert.equal(attendedBy(plain), 'Owner Recibo');

    // --- 2. Con identidad de cajero: nombre · CAJ0000 en el comprobante (158). --
    await setTenant(client, fixture.tenantId);
    await functions.assign(client, {
      tenantId: fixture.tenantId, userId: fixture.userId, functionCode: 'CASHIER', branchId: fixture.branch.id,
      effectiveFrom: '2026-01-01', reason: 'Alta de cajero en pruebas', actorId: fixture.userId
    });
    const code = (await client.query<{ code: string }>(
      'SELECT cashier_code AS code FROM cashier_identities_132 WHERE tenant_id = $1 AND user_id = $2',
      [fixture.tenantId, fixture.userId]
    )).rows[0].code;
    assert.match(code, /^CAJ\d{4}$/, 'código predeterminado distinto de las operaciones CJ');
    const second = await invoke(authRequest(fixture, paymentBody(fixture, 30)));
    assert.equal(second.status, 201, JSON.stringify(second.body));
    const withCode = (await receiptForAuthorizedPayment(authRequest(fixture, {}), second.body.id))!;
    assert.deepEqual(withCode.cashier, { name: 'Owner Recibo', code });
    assert.equal(attendedBy(withCode), `Owner Recibo · ${code}`);

    // El documento lo dice en una fila propia, y la caja va aparte del cajero.
    const document = buildReceiptDocument({ ...withCode, register: { name: 'Caja 02', code: 'CAJA-02' } });
    const transaction = document.sections.find((section) => section.title === 'Transacción')!;
    const rows = Object.fromEntries(transaction.rows.map((row) => [row.label, row.value]));
    assert.equal(rows['Atendido por'], `Owner Recibo · ${code}`);
    assert.equal(rows['Caja'], 'Caja 02');
    assert.equal(rows['Sucursal'], fixture.branch.name);
    assert.equal(rows['Recibido por'], undefined, 'quien atendió y quien recibió son la misma persona');
    const html = renderReceiptHtml({ ...withCode, register: { name: 'Caja 02', code: 'CAJA-02' } });
    assert.match(html, new RegExp(`Owner Recibo · ${code}`));
    assert.doesNotMatch(html, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, 'el recibo no enseña UUID');

    // --- 3. Histórico estable: cambia el nombre, la función y la baja; el recibo no. --
    await client.query('UPDATE users SET name = $1 WHERE id = $2', ['Owner Renombrado', fixture.userId]);
    // Deja de ser cajero (queda General) y luego cambia de función.
    await functions.finish(client, {
      tenantId: fixture.tenantId, userId: fixture.userId, functionCode: 'CASHIER',
      reason: 'Fin de cajero en pruebas', actorId: fixture.userId
    });
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    await functions.assign(client, {
      tenantId: fixture.tenantId, userId: fixture.userId, functionCode: 'BUSINESS_OFFICER',
      effectiveFrom: tomorrow, reason: 'Cambio de función en pruebas', actorId: fixture.userId
    });
    await client.query('UPDATE memberships SET is_active = false WHERE tenant_id = $1 AND user_id = $2', [fixture.tenantId, fixture.userId]);
    const reprint = (await receiptForAuthorizedPayment(authRequest(fixture, {}), second.body.id))!;
    assert.deepEqual(reprint.cashier, { name: 'Owner Recibo', code });
    assert.equal(reprint.receiptNumber, withCode.receiptNumber);
    assert.deepEqual(reprint.allocation, withCode.allocation, 'la reimpresión es el mismo comprobante');
    await client.query('UPDATE memberships SET is_active = true WHERE tenant_id = $1 AND user_id = $2', [fixture.tenantId, fixture.userId]);
    // Vuelve a ser cajero: misma identidad, mismo código, mismo recibo.
    await client.query(
      `UPDATE operational_function_assignments SET status = 'INACTIVE', effective_until = effective_from, ended_by = $3, ended_at = CURRENT_TIMESTAMP, ended_reason = 'Vuelve a caja'
        WHERE tenant_id = $1 AND user_id = $2 AND function_code = 'BUSINESS_OFFICER' AND status = 'ACTIVE'`,
      [fixture.tenantId, fixture.userId, fixture.userId]
    );
    const afterTomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    await functions.assign(client, {
      tenantId: fixture.tenantId, userId: fixture.userId, functionCode: 'CASHIER', branchId: fixture.branch.id,
      effectiveFrom: afterTomorrow, reason: 'De nuevo cajero en pruebas', actorId: fixture.userId
    });
    const codeAgain = (await client.query<{ code: string }>(
      'SELECT cashier_code AS code FROM cashier_identities_132 WHERE tenant_id = $1 AND user_id = $2',
      [fixture.tenantId, fixture.userId]
    )).rows[0].code;
    assert.equal(codeAgain, code, 'la identidad de cajero es permanente');
    assert.deepEqual((await receiptForAuthorizedPayment(authRequest(fixture, {}), second.body.id))!.cashier, { name: 'Owner Recibo', code });

    // --- 4. Tenant: la vecina no lee el recibo; «mis recibos» y fecha filtran. ------
    assert.equal(await receiptForAuthorizedPayment(authRequest(neighbour, {}), second.body.id), null);
    const mine = await list({ ...authRequest(fixture, {}), query: { mine: 'true', limit: '25', page: '1' } } as Request);
    assert.equal(mine.items.length, 2);
    assert.ok(mine.items.every((item: any) => item.receiptNumber));
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' });
    const dated = await list({ ...authRequest(fixture, {}), query: { mine: 'true', date: today, limit: '25', page: '1' } } as Request);
    assert.equal(dated.items.length, 2);
    const other = await list({ ...authRequest(fixture, {}), query: { mine: 'true', date: '2020-01-01', limit: '25', page: '1' } } as Request);
    assert.equal(other.items.length, 0);
    assert.equal(other.pagination.total, 0, 'el conteo filtra igual que el listado');
    const byNumber = await list({ ...authRequest(fixture, {}), query: { q: second.body.receiptNumber, limit: '25', page: '1' } } as Request);
    assert.equal(byNumber.items.length, 1);
    const neighbourList = await list({ ...authRequest(neighbour, {}), query: { mine: 'true', limit: '25', page: '1' } } as Request);
    assert.equal(neighbourList.items.length, 0);
  } finally {
    for (const item of [fixture, neighbour]) {
      if (item) {
        await purgeTenant(client, item.tenantId);
        await client.query('DELETE FROM users WHERE id = $1', [item.userId]);
      }
    }
    client.release();
    await pool.end();
  }
});
