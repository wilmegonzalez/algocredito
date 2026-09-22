import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import type { Request, Response } from 'express';
import { purgeTenant } from './helpers/purge-tenant.js';
import { closeDatabase } from '../src/core/database/database.js';
import {
  getLoanClientOptions,
  postLoans
} from '../src/modules/loans/loans.service.js';
import { addCalendarPeriod } from '../src/shared/date-time.js';
import {
  captureFinancialSnapshot,
  restoreFinancialSnapshot
} from '../src/modules/payments/payment-financial-snapshot.service.js';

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

async function setTenant(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
}

async function createTenantFixture(
  client: PoolClient,
  label: string
): Promise<{
  tenantId: string;
  userId: string;
  clientId: string;
  loanId: string;
}> {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const roleId = randomUUID();
  const clientId = randomUUID();
  const loanId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  // El identificador de acceso solo admite minúsculas
  // (`users_username_format_024`); la etiqueta legible sí las conserva.
  const slug = label.toLowerCase();

  await client.query(
    `INSERT INTO organizations (id, name, slug, currency, timezone)
     VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
    [tenantId, `Prueba ${label}`, `financial-${slug}-${suffix}`]
  );
  await client.query(
    `INSERT INTO users (id, name, username, email, password_hash)
     VALUES ($1, $2, $3, $4, 'integration-test')`,
    [
      userId,
      `Owner ${label}`,
      `financial-${slug}-${suffix}`,
      `financial-${slug}-${suffix}@example.test`
    ]
  );
  await setTenant(client, tenantId);
  await client.query(
    `INSERT INTO roles
      (id, tenant_id, code, name, permissions, is_system, is_owner)
     VALUES ($1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true)`,
    [roleId, tenantId]
  );
  await client.query(
    `INSERT INTO memberships
      (tenant_id, user_id, role, role_id)
     VALUES ($1, $2, 'OWNER', $3)`,
    [tenantId, userId, roleId]
  );
  // Un cliente nace bajo la política vigente de su empresa, igual que en
  // producción: la referencia se resuelve desde la organización.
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
  // Un préstamo nace siempre de un producto: sin él, crear uno se rechaza
  // con `productId` requerido.
  const productId = randomUUID();
  await client.query(
    `INSERT INTO loan_products
      (id, tenant_id, name, minimum_amount, maximum_amount,
       annual_interest_rate, calculation_method,
       minimum_installments, maximum_installments, allowed_frequencies,
       created_by, updated_by)
     VALUES (
       $1, $2, 'Producto de prueba', 100, 1000000,
       12, 'FLAT_INTEREST', 1, 60, ARRAY['MONTHLY']::text[], $3, $3
     )`,
    [productId, tenantId, userId]
  );
  await createLoan(client, tenantId, clientId, userId, loanId, `PG-${label}-${suffix}`, '220.00');
  // La sucursal principal la siembra un disparador al crear la empresa.
  const branch = await client.query<{ id: string; code: string; name: string }>(
    `SELECT id, code, name FROM branches
     WHERE tenant_id = $1 AND is_main = true`,
    [tenantId]
  );
  return {
    tenantId, userId, clientId, loanId, productId,
    branch: branch.rows[0]!
  };
}

function authRequest(
  fixture: Awaited<ReturnType<typeof createTenantFixture>>,
  input: { query?: Record<string, string>; body?: Record<string, unknown> }
): Request {
  return {
    query: input.query ?? {},
    body: input.body ?? {},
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
    // En producción lo inyecta el middleware de sucursales; al invocar el
    // handler directamente hay que aportarlo, o toda escritura se queda sin
    // sucursal operativa.
    branchContext: {
      mode: 'BRANCH',
      branchId: fixture.branch.id,
      canViewAll: true,
      allowedBranchIds: [fixture.branch.id],
      branches: [
        {
          id: fixture.branch.id,
          code: fixture.branch.code,
          name: fixture.branch.name,
          isMain: true,
          isPrimary: true
        }
      ]
    }
  } as unknown as Request;
}

async function invokeHandler(
  handler: typeof getLoanClientOptions,
  req: Request
): Promise<{ status: number; body: any }> {
  let status = 200;
  let body: any;
  let nextError: unknown;
  const res = {
    status(value: number) {
      status = value;
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    }
  } as unknown as Response;
  await handler(req, res, (error?: unknown) => {
    nextError = error;
  });
  if (nextError) throw nextError;
  return { status, body };
}

async function createLoan(
  client: PoolClient,
  tenantId: string,
  clientId: string,
  userId: string,
  loanId: string,
  loanNumber: string,
  totalPayable: string
): Promise<void> {
  await client.query(
    `INSERT INTO loans
      (id, tenant_id, client_id, loan_number, principal,
       annual_interest_rate, installment_count, frequency,
       disbursement_date, first_payment_date, planned_first_payment_date, total_interest,
       total_payable, status, created_by, currency,
       policy_version_id, policy_snapshot)
     VALUES (
       $1, $2, $3, $4, 200.00,
       12.0000, 2, 'MONTHLY',
       DATE '2026-07-01', DATE '2026-08-01', DATE '2026-08-01',
       ($5::numeric - 200.00), $5::numeric, 'ACTIVE', $6, 'DOP',
       (SELECT current_policy_version_id FROM organizations WHERE id=$2),
       '{}'::jsonb
     )`,
    [loanId, tenantId, clientId, loanNumber, totalPayable, userId]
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
}

async function insertPayment(
  client: PoolClient,
  input: {
    tenantId: string;
    loanId: string;
    userId: string;
    amount: string;
    receipt: string;
    idempotencyKey?: string;
    status?: 'CONFIRMED' | 'VOIDED';
  }
): Promise<string> {
  const paymentId = randomUUID();
  const status = input.status ?? 'CONFIRMED';
  await client.query(
    `INSERT INTO payments
      (id, tenant_id, loan_id, receipt_number, amount, payment_date,
       method, received_by, currency, idempotency_key, request_fingerprint,
       status, classification, operational_date, balance_before, balance_after,
       recorded_by, payment_channel, cash_link_status, synchronized_at,
       voided_at, voided_by, void_reason)
     VALUES (
       $1, $2, $3, $4, $5::numeric, '2026-07-25T23:59:59-04:00',
       'CASH', $6, 'DOP', $7, repeat('a', 64),
       $8::payment_status, 'INSTALLMENT_PARTIAL', DATE '2026-07-25',
       220.00, GREATEST(220.00 - $5::numeric, 0),
       $6, 'IN_PERSON', 'DIRECT_OWNER', CURRENT_TIMESTAMP,
       CASE WHEN $8::payment_status = 'VOIDED' THEN CURRENT_TIMESTAMP END,
       CASE WHEN $8::payment_status = 'VOIDED' THEN $6::uuid END,
       CASE WHEN $8::payment_status = 'VOIDED' THEN 'Reversión de prueba' END
     )`,
    [
      paymentId,
      input.tenantId,
      input.loanId,
      input.receipt,
      input.amount,
      input.userId,
      input.idempotencyKey ?? randomUUID(),
      status
    ]
  );
  return paymentId;
}

test('PostgreSQL real preserves financial integrity under retries, concurrency, reversal and RLS', {
  skip: !enabled
}, async (t) => {
  const pool = new Pool({ ...poolOptions, max: 8 });
  const setup = await pool.connect();
  let tenantA: Awaited<ReturnType<typeof createTenantFixture>> | undefined;
  let tenantB: Awaited<ReturnType<typeof createTenantFixture>> | undefined;
  try {
    tenantA = await createTenantFixture(setup, 'A');
    tenantB = await createTenantFixture(setup, 'B');

    await t.test('the enum uses CANCELED and rejects the inconsistent CANCELLED spelling', async () => {
      await setTenant(setup, tenantA!.tenantId);
      await setup.query('BEGIN');
      try {
        await setup.query(
          `UPDATE loans SET status = 'CANCELED' WHERE tenant_id = $1 AND id = $2`,
          [tenantA!.tenantId, tenantA!.loanId]
        );
        await setup.query('SAVEPOINT invalid_status');
        await assert.rejects(
          setup.query(
            `UPDATE loans SET status = 'CANCELLED' WHERE tenant_id = $1 AND id = $2`,
            [tenantA!.tenantId, tenantA!.loanId]
          ),
          (error: unknown) => (error as { code?: string }).code === '22P02'
        );
        await setup.query('ROLLBACK TO SAVEPOINT invalid_status');
      } finally {
        await setup.query('ROLLBACK');
      }
    });

    await t.test('confirmed balances ignore VOIDED payments', async () => {
      await setTenant(setup, tenantA!.tenantId);
      await insertPayment(setup, {
        ...tenantA!,
        amount: '30.10',
        receipt: `REC-C-${randomUUID().slice(0, 8)}`
      });
      await insertPayment(setup, {
        ...tenantA!,
        amount: '99.90',
        receipt: `REC-V-${randomUUID().slice(0, 8)}`,
        status: 'VOIDED'
      });
      const result = await setup.query(
        `SELECT COALESCE(SUM(amount), 0)::text AS total
         FROM payments
         WHERE tenant_id = $1 AND loan_id = $2 AND status = 'CONFIRMED'`,
        [tenantA!.tenantId, tenantA!.loanId]
      );
      assert.equal(result.rows[0].total, '30.10');
    });

    await t.test('a duplicate idempotency key is accepted exactly once under concurrent requests', async () => {
      const loanId = randomUUID();
      await setTenant(setup, tenantA!.tenantId);
      await createLoan(
        setup,
        tenantA!.tenantId,
        tenantA!.clientId,
        tenantA!.userId,
        loanId,
        `PG-IDEM-${randomUUID().slice(0, 8)}`,
        '220.00'
      );
      const key = randomUUID();
      const first = await pool.connect();
      const second = await pool.connect();
      try {
        await setTenant(first, tenantA!.tenantId);
        await setTenant(second, tenantA!.tenantId);
        const attempts = await Promise.allSettled([
          insertPayment(first, {
            ...tenantA!,
            loanId,
            amount: '10.00',
            receipt: `REC-I1-${randomUUID().slice(0, 8)}`,
            idempotencyKey: key
          }),
          insertPayment(second, {
            ...tenantA!,
            loanId,
            amount: '10.00',
            receipt: `REC-I2-${randomUUID().slice(0, 8)}`,
            idempotencyKey: key
          })
        ]);
        assert.equal(attempts.filter((item) => item.status === 'fulfilled').length, 1);
        assert.equal(attempts.filter((item) => item.status === 'rejected').length, 1);
        const count = await first.query(
          `SELECT count(*)::int AS count
           FROM payments WHERE tenant_id = $1 AND idempotency_key = $2`,
          [tenantA!.tenantId, key]
        );
        assert.equal(count.rows[0].count, 1);
      } finally {
        first.release();
        second.release();
      }
    });

    await t.test('loan row locking serializes concurrent balance decisions', async () => {
      const loanId = randomUUID();
      await setTenant(setup, tenantA!.tenantId);
      await createLoan(
        setup,
        tenantA!.tenantId,
        tenantA!.clientId,
        tenantA!.userId,
        loanId,
        `PG-CON-${randomUUID().slice(0, 8)}`,
        '100.00'
      );
      const first = await pool.connect();
      const second = await pool.connect();
      try {
        await first.query('BEGIN');
        await second.query('BEGIN');
        await first.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantA!.tenantId]);
        await second.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantA!.tenantId]);
        await first.query(
          `SELECT id FROM loans WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantA!.tenantId, loanId]
        );
        const waitingLock = second.query(
          `SELECT id FROM loans WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantA!.tenantId, loanId]
        );
        await insertPayment(first, {
          ...tenantA!,
          loanId,
          amount: '60.00',
          receipt: `REC-L1-${randomUUID().slice(0, 8)}`
        });
        await first.query('COMMIT');
        await waitingLock;
        const paid = await second.query(
          `SELECT COALESCE(SUM(amount), 0)::text AS total
           FROM payments
           WHERE tenant_id = $1 AND loan_id = $2 AND status = 'CONFIRMED'`,
          [tenantA!.tenantId, loanId]
        );
        assert.equal(paid.rows[0].total, '60.00');
        assert.equal(Number(paid.rows[0].total) + 60 > 100, true);
        await second.query('ROLLBACK');
      } finally {
        first.release();
        second.release();
      }
    });

    await t.test('snapshot restoration reverses a principal schedule without deleting payment history', async () => {
      const loanId = randomUUID();
      await setTenant(setup, tenantA!.tenantId);
      await createLoan(
        setup,
        tenantA!.tenantId,
        tenantA!.clientId,
        tenantA!.userId,
        loanId,
        `PG-VOID-${randomUUID().slice(0, 8)}`,
        '220.00'
      );
      const paymentId = await insertPayment(setup, {
        ...tenantA!,
        loanId,
        amount: '50.00',
        receipt: `REC-P-${randomUUID().slice(0, 8)}`
      });
      await setup.query('BEGIN');
      try {
        await setup.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantA!.tenantId]);
        await captureFinancialSnapshot(setup, tenantA!.tenantId, paymentId, loanId);
        const originalIds = await setup.query(
          `SELECT id FROM installments WHERE tenant_id = $1 AND loan_id = $2`,
          [tenantA!.tenantId, loanId]
        );
        await setup.query(
          `DELETE FROM installments WHERE tenant_id = $1 AND loan_id = $2`,
          [tenantA!.tenantId, loanId]
        );
        const replacement = await setup.query(
          `INSERT INTO installments
            (tenant_id, loan_id, installment_number, due_date,
             principal_amount, interest_amount, total_amount, paid_amount,
             balance_after, status)
           VALUES ($1, $2, 1, DATE '2026-08-01', 150, 5, 155, 0, 0, 'PENDING')
           RETURNING id`,
          [tenantA!.tenantId, loanId]
        );
        await setup.query(
          `INSERT INTO payment_allocations
            (tenant_id, payment_id, installment_id, installment_number_snapshot,
             amount, principal_amount, interest_amount, late_fee_amount,
             charges_amount, other_amount)
           VALUES ($1, $2, $3, 1, 50, 50, 0, 0, 0, 0)`,
          [tenantA!.tenantId, paymentId, replacement.rows[0].id]
        );
        await setup.query(
          `UPDATE loans
           SET installment_count = 1, total_interest = 5, total_payable = 155
           WHERE tenant_id = $1 AND id = $2`,
          [tenantA!.tenantId, loanId]
        );

        const restored = await restoreFinancialSnapshot(
          setup,
          tenantA!.tenantId,
          paymentId,
          loanId
        );
        assert.deepEqual(restored, {
          installmentCount: 2,
          totalInterest: '20.00',
          totalPayable: '220.00',
          status: 'ACTIVE'
        });
        const restoredInstallments = await setup.query(
          `SELECT id FROM installments
           WHERE tenant_id = $1 AND loan_id = $2 ORDER BY installment_number`,
          [tenantA!.tenantId, loanId]
        );
        assert.deepEqual(
          restoredInstallments.rows.map((row) => row.id).sort(),
          originalIds.rows.map((row) => row.id).sort()
        );
        const allocation = await setup.query(
          `SELECT installment_id, installment_number_snapshot
           FROM payment_allocations WHERE tenant_id = $1 AND payment_id = $2`,
          [tenantA!.tenantId, paymentId]
        );
        assert.equal(allocation.rows[0].installment_id, null);
        assert.equal(allocation.rows[0].installment_number_snapshot, 1);
        const paymentStillExists = await setup.query(
          `SELECT count(*)::int AS count FROM payments
           WHERE tenant_id = $1 AND id = $2`,
          [tenantA!.tenantId, paymentId]
        );
        assert.equal(paymentStillExists.rows[0].count, 1);
        await setup.query('ROLLBACK');
      } catch (error) {
        await setup.query('ROLLBACK');
        throw error;
      }
    });

    await t.test('a critical failure rolls the whole payment mutation back', async () => {
      await setTenant(setup, tenantA!.tenantId);
      await setup.query('BEGIN');
      try {
        await setup.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantA!.tenantId]);
        await setup.query(
          `UPDATE installments SET paid_amount = 25, status = 'PARTIAL'
           WHERE tenant_id = $1 AND loan_id = $2 AND installment_number = 1`,
          [tenantA!.tenantId, tenantA!.loanId]
        );
        await assert.rejects(
          insertPayment(setup, {
            ...tenantA!,
            amount: '-1.00',
            receipt: `REC-FAIL-${randomUUID().slice(0, 6)}`
          }),
          (error: unknown) => (error as { code?: string }).code === '23514'
        );
      } finally {
        await setup.query('ROLLBACK');
      }
      await setTenant(setup, tenantA!.tenantId);
      const state = await setup.query(
        `SELECT paid_amount::text, status
         FROM installments
         WHERE tenant_id = $1 AND loan_id = $2 AND installment_number = 1`,
        [tenantA!.tenantId, tenantA!.loanId]
      );
      assert.equal(state.rows[0].paid_amount, '0.00');
      assert.equal(state.rows[0].status, 'PENDING');
    });

    await t.test('company timezone defines the operational day around midnight', async () => {
      const result = await setup.query(
        `SELECT
           ('2026-07-26T03:59:59Z'::timestamptz AT TIME ZONE $1)::date::text AS before_midnight,
           ('2026-07-26T04:00:00Z'::timestamptz AT TIME ZONE $1)::date::text AS at_midnight`,
        ['America/Santo_Domingo']
      );
      assert.equal(result.rows[0].before_midnight, '2026-07-25');
      assert.equal(result.rows[0].at_midnight, '2026-07-26');
    });

    await t.test('loan client search is paginated and cannot expose another tenant', async () => {
      await setTenant(setup, tenantA!.tenantId);
      for (let index = 0; index < 6; index += 1) {
        await setup.query(
          `INSERT INTO clients
            (tenant_id, first_name, last_name, phone, document_number,
             created_by, reviewed_by, reviewed_at, approval_status, status,
             policy_version_id, policy_snapshot)
           VALUES ($1, 'Ana', $2, '8095550101', $3, $4, $4,
                   CURRENT_TIMESTAMP, 'APPROVED', 'ACTIVE',
                   (SELECT current_policy_version_id
                    FROM organizations WHERE id=$1),
                   '{}'::jsonb)`,
          [
            tenantA!.tenantId,
            `Paginada ${index}`,
            `DOC-${index}`,
            tenantA!.userId
          ]
        );
      }
      const firstPage = await invokeHandler(
        getLoanClientOptions,
        authRequest(tenantA!, {
          query: {
            q: 'Ana Paginada',
            page: '1',
            pageSize: '5',
            selectedId: tenantB!.clientId
          }
        })
      );
      assert.equal(firstPage.status, 200);
      assert.equal(firstPage.body.items.length, 5);
      assert.equal(firstPage.body.hasMore, true);
      assert.equal(firstPage.body.selected, null);
      assert.equal(
        firstPage.body.items.every((item: { firstName: string }) => item.firstName === 'Ana'),
        true
      );
      const secondPage = await invokeHandler(
        getLoanClientOptions,
        authRequest(tenantA!, {
          query: { q: 'DOC-', page: '2', pageSize: '5' }
        })
      );
      assert.equal(secondPage.body.items.length, 1);
      assert.equal(secondPage.body.hasMore, false);
    });

    await t.test('loan creation uses the company operational date and ignores the browser date', async () => {
      await setTenant(setup, tenantA!.tenantId);
      await setup.query(
        `UPDATE organizations SET timezone = 'Pacific/Kiritimati' WHERE id = $1`,
        [tenantA!.tenantId]
      );
      // La política es un snapshot versionado: el servicio lee la zona
      // horaria de la versión vigente, no de `organizations`. Cambiarla a
      // mano exige retirar la versión actual para que el servicio grabe una
      // nueva a partir de la empresa, igual que hace el endpoint de
      // configuración.
      await setup.query(
        `UPDATE tenant_policy_versions SET is_current = false
         WHERE tenant_id = $1`,
        [tenantA!.tenantId]
      );
      const expected = await setup.query(
        `SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Pacific/Kiritimati')::date::text AS value`
      );
      const operationalDate = expected.rows[0].value as string;
      const response = await invokeHandler(
        postLoans,
        authRequest(tenantA!, {
          body: {
            clientId: tenantA!.clientId,
            productId: tenantA!.productId,
            principal: 500,
            annualInterestRate: 12,
            installmentCount: 2,
            frequency: 'MONTHLY',
            disbursementDate: '1999-01-01',
            firstPaymentDate: addCalendarPeriod(operationalDate, 'MONTHLY'),
            purpose: 'Prueba de fecha del servidor'
          }
        })
      );
      assert.equal(response.status, 201);
      assert.ok(response.body.createdAt);
      await setTenant(setup, tenantA!.tenantId);
      const stored = await setup.query(
        `SELECT disbursement_date::text AS "disbursementDate", created_at,
                (
                  SELECT metadata
                  FROM audit_logs
                  WHERE tenant_id = $1
                    AND entity_type = 'loan'
                    AND entity_id = $2
                    AND action = 'LOAN_CREATED'
                  ORDER BY created_at DESC
                  LIMIT 1
                ) AS audit
         FROM loans WHERE tenant_id = $1 AND id = $2`,
        [tenantA!.tenantId, response.body.id]
      );
      // Crear un préstamo no lo desembolsa: el desembolso es una operación
      // aparte con su propia fecha operativa, así que la fecha que mandó el
      // navegador no se guarda en ningún sitio.
      assert.equal(stored.rows[0].disbursementDate, null);
      assert.ok(stored.rows[0].created_at);
      assert.equal(stored.rows[0].audit.operationalDate, operationalDate);
      assert.equal(stored.rows[0].audit.clientId, tenantA!.clientId);
      assert.equal(stored.rows[0].audit.ignoredClientDisbursementDate, '1999-01-01');
    });

    await t.test('forced RLS hides another company even when its identifier is known', async () => {
      await setTenant(setup, tenantA!.tenantId);
      const hidden = await setup.query(
        `SELECT id FROM loans WHERE tenant_id = $1 AND id = $2`,
        [tenantB!.tenantId, tenantB!.loanId]
      );
      assert.equal(hidden.rowCount, 0);
    });
  } finally {
    try {
      await setup.query('ROLLBACK');
    } catch {
      // The connection may not have an open transaction.
    }
    for (const tenantId of [tenantA?.tenantId, tenantB?.tenantId]) {
      if (tenantId) await purgeTenant(setup, tenantId);
    }
    await setup.query(
      `DELETE FROM users WHERE id = ANY($1::uuid[])`,
      [[tenantA?.userId, tenantB?.userId].filter(Boolean)]
    );
    setup.release();
    await pool.end();
    if (enabled) await closeDatabase();
  }
});
