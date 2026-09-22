import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import pg, { type PoolClient } from 'pg';
import { closeDatabase } from '../src/core/database/database.js';
import { postLoanDisbursement } from '../src/modules/loans/loans.service.js';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';
const databaseUrl = new URL(connectionString);
const { Pool } = pg;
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

function requestFor(
  tenantId: string,
  userId: string,
  loanId: string,
  idempotencyKey: string
): Request {
  return {
    params: { id: loanId },
    body: { expectedLoanId: loanId, reason: 'Prueba de desembolso real' },
    get(name: string) {
      return name.toLowerCase() === 'idempotency-key' ? idempotencyKey : undefined;
    },
    auth: {
      userId,
      tenantId,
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
      cnf: { jkt: 'postgres-test' }
    }
  } as unknown as Request;
}

async function invoke(request: Request): Promise<{ status: number; body: any }> {
  let status = 200;
  let body: any;
  let nextError: unknown;
  const response = {
    status(value: number) {
      status = value;
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    }
  } as unknown as Response;
  await postLoanDisbursement(request, response, (error?: unknown) => {
    nextError = error;
  });
  if (nextError) throw nextError;
  return { status, body };
}

test('PostgreSQL real serializes disbursement, blocks duplicates and isolates tenants', {
  skip: !enabled
}, async () => {
  const setupPool = new Pool({ ...poolOptions, max: 4 });
  const client = await setupPool.connect();
  const tenantId = randomUUID();
  const policyId = randomUUID();
  const foreignTenantId = randomUUID();
  const userId = randomUUID();
  const foreignUserId = randomUUID();
  const roleId = randomUUID();
  const foreignRoleId = randomUUID();
  const clientId = randomUUID();
  const loanId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  try {
    await client.query(
      `INSERT INTO organizations (
         id, name, slug, currency, timezone,
         require_identity_document_for_disbursement,
         require_signed_contract_for_disbursement,
         require_signed_contract_copy_for_disbursement
       )
       VALUES
         ($1, 'Tenant desembolso', $2, 'DOP', 'America/Santo_Domingo',
          false, false, false),
         ($3, 'Tenant externo', $4, 'DOP', 'UTC', false, false, false)`,
      [
        tenantId,
        `disbursement-${suffix}`,
        foreignTenantId,
        `foreign-${suffix}`
      ]
    );
    await client.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES
         ($1, 'Owner desembolso', $2, $3, 'integration-test'),
         ($4, 'Owner externo', $5, $6, 'integration-test')`,
      [
        userId,
        `disbursement-${suffix}`,
        `disbursement-${suffix}@example.test`,
        foreignUserId,
        `foreign-${suffix}`,
        `foreign-${suffix}@example.test`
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
      `INSERT INTO memberships (tenant_id, user_id, role, role_id)
       VALUES ($1, $2, 'OWNER', $3)`,
      [tenantId, userId, roleId]
    );
    await client.query(
      `INSERT INTO tenant_policy_versions (
         id,tenant_id,version,config,config_hash,change_reason,created_by
       ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
      [policyId, tenantId, userId]
    );
    await client.query(
      `UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1`,
      [tenantId, policyId]
    );
    await client.query(
      `INSERT INTO clients (
         id, tenant_id, document_type, first_name, last_name, phone,
         status, approval_status, created_by, reviewed_by, reviewed_at,
         policy_version_id, policy_snapshot
       )
       VALUES (
         $1, $2, 'CEDULA', 'Cliente', 'Desembolso', '8095550101',
         'ACTIVE', 'APPROVED', $3, $3, CURRENT_TIMESTAMP,
         (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb
       )`,
      [clientId, tenantId, userId]
    );
    await client.query(
      `INSERT INTO loans (
         id, tenant_id, client_id, loan_number, currency,
         principal, annual_interest_rate, installment_count, frequency,
         planned_first_payment_date, total_interest, total_payable,
         status, created_by, approved_at, approved_by,
         policy_version_id, policy_snapshot
       )
       VALUES (
         $1, $2, $3, $4, 'DOP',
         10000, 12, 4, 'MONTHLY',
         ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date
           + interval '1 month')::date,
         250, 10250, 'READY_FOR_DISBURSEMENT',
         $5, CURRENT_TIMESTAMP, $5,
         (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb
       )`,
      [loanId, tenantId, clientId, `PRE-${suffix}`, userId]
    );
    await setTenant(client, foreignTenantId);
    await client.query(
      `INSERT INTO roles
         (id, tenant_id, code, name, permissions, is_system, is_owner)
       VALUES ($1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true)`,
      [foreignRoleId, foreignTenantId]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id, user_id, role, role_id)
       VALUES ($1, $2, 'OWNER', $3)`,
      [foreignTenantId, foreignUserId, foreignRoleId]
    );

    const [first, second] = await Promise.all([
      invoke(requestFor(tenantId, userId, loanId, randomUUID())),
      invoke(requestFor(tenantId, userId, loanId, randomUUID()))
    ]);
    assert.equal([first.status, second.status].filter((status) => status === 201).length, 1);
    assert.equal([first.status, second.status].filter((status) => status === 409).length, 1);

    const replayKey = randomUUID();
    const unavailable = await invoke(requestFor(tenantId, userId, loanId, replayKey));
    assert.equal(unavailable.status, 409);

    const foreign = await invoke(
      requestFor(foreignTenantId, foreignUserId, loanId, randomUUID())
    );
    assert.equal(foreign.status, 404);

    await setTenant(client, tenantId);
    const stored = await client.query(
      `SELECT loan.status::text AS status,
              loan.disbursement_date::text AS "disbursementDate",
              COUNT(DISTINCT disbursement.id)::int AS disbursements,
              COUNT(DISTINCT installment.id)::int AS installments
       FROM loans loan
       LEFT JOIN loan_disbursements disbursement
         ON disbursement.tenant_id = loan.tenant_id
        AND disbursement.loan_id = loan.id
       LEFT JOIN installments installment
         ON installment.tenant_id = loan.tenant_id
        AND installment.loan_id = loan.id
       WHERE loan.tenant_id = $1 AND loan.id = $2
       GROUP BY loan.id`,
      [tenantId, loanId]
    );
    assert.equal(stored.rows[0].status, 'DISBURSED');
    assert.equal(stored.rows[0].disbursements, 1);
    assert.equal(stored.rows[0].installments, 4);
    assert.match(stored.rows[0].disbursementDate, /^\d{4}-\d{2}-\d{2}$/);
  } finally {
    await setTenant(client, tenantId).catch(() => undefined);
    await client.query('DELETE FROM organizations WHERE id = $1', [tenantId])
      .catch(() => undefined);
    await setTenant(client, foreignTenantId).catch(() => undefined);
    await client.query('DELETE FROM organizations WHERE id = $1', [foreignTenantId])
      .catch(() => undefined);
    await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [
      [userId, foreignUserId]
    ]).catch(() => undefined);
    client.release();
    await setupPool.end();
    await closeDatabase();
  }
});
