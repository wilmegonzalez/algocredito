import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after, before } from 'node:test';
import pg, { type PoolClient } from 'pg';
import { closeDatabase } from '../src/core/database/database.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import {
  readLoanAmortization
} from '../src/modules/loans/loan-amortization.service.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';
const { Pool } = pg;
const databaseUrl = new URL(connectionString);
const useLocalSocket = process.env.APP_TEST_USE_TCP !== '1'
  && ['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname);
const pool = new Pool(
  useLocalSocket
    ? {
        host: '/tmp',
        port: Number(databaseUrl.port || 5432),
        database: databaseUrl.pathname.slice(1),
        user: decodeURIComponent(databaseUrl.username),
        password: decodeURIComponent(databaseUrl.password)
      }
    : { connectionString }
);

type Fixture = {
  tenantId: string;
  otherTenantId: string;
  userId: string;
  otherUserId: string;
  clientId: string;
  loanId: string;
  usdLoanId: string;
  operationalDate: string;
  installmentIds: string[];
  paymentIds: string[];
};

let fixture: Fixture;

async function setTenant(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
}

function addDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function createTenant(
  client: PoolClient,
  label: string
): Promise<{ tenantId: string; userId: string }> {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const roleId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  // El identificador de acceso solo admite minúsculas
  // (`users_username_format_024`); la etiqueta legible sí las conserva.
  const slug = label.toLowerCase();
  await client.query(
    `INSERT INTO organizations (
       id, name, slug, currency, timezone
     ) VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
    [tenantId, `Amortización ${label}`, `amortization-${slug}-${suffix}`]
  );
  await client.query(
    `INSERT INTO users (id, name, username, email, password_hash)
     VALUES ($1, $2, $3, $4, 'integration-test')`,
    [
      userId,
      `Owner ${label}`,
      `amort-${slug}-${suffix}`,
      `amort-${slug}-${suffix}@example.test`
    ]
  );
  await setTenant(client, tenantId);
  await client.query(
    `INSERT INTO roles (
       id, tenant_id, code, name, permissions, is_system, is_owner
     ) VALUES (
       $1, $2, 'OWNER', 'Propietario', ARRAY['*']::text[], true, true
     )`,
    [roleId, tenantId]
  );
  await client.query(
    `INSERT INTO memberships (tenant_id, user_id, role, role_id)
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
  return { tenantId, userId };
}

async function insertPayment(
  client: PoolClient,
  input: {
    tenantId: string;
    loanId: string;
    userId: string;
    installmentId: string;
    installmentNumber: number;
    amount: string;
    principal: string;
    interest: string;
    charges: string;
    receipt: string;
    status?: 'CONFIRMED' | 'VOIDED';
    operationalDate: string;
    currency?: 'DOP' | 'USD';
  }
): Promise<string> {
  const id = randomUUID();
  const status = input.status ?? 'CONFIRMED';
  await client.query(
    `INSERT INTO payments (
       id, tenant_id, loan_id, receipt_number, currency, amount,
       payment_date, method, payment_type, received_by,
       status, classification, operational_date,
       balance_before, balance_after, recorded_by,
       payment_channel, cash_link_status, synchronized_at,
       voided_at, voided_by, void_reason
     ) VALUES (
       $1,$2,$3,$4,$9,$5::numeric,
       ($6::date + time '10:00') AT TIME ZONE 'America/Santo_Domingo',
       'CASH','INSTALLMENT',$7,
       $8::payment_status,'INSTALLMENT_REGULAR',$6::date,
       330.00,GREATEST(330.00-$5::numeric,0),$7,
       'IN_PERSON','DIRECT_OWNER',CURRENT_TIMESTAMP,
       CASE WHEN $8::payment_status='VOIDED' THEN CURRENT_TIMESTAMP END,
       CASE WHEN $8::payment_status='VOIDED' THEN $7::uuid END,
       CASE WHEN $8::payment_status='VOIDED' THEN 'Reversión controlada' END
     )`,
    [
      id,
      input.tenantId,
      input.loanId,
      input.receipt,
      input.amount,
      input.operationalDate,
      input.userId,
      status,
      input.currency ?? 'DOP'
    ]
  );
  await client.query(
    `INSERT INTO payment_allocations (
       tenant_id, payment_id, installment_id, installment_number_snapshot,
       amount, principal_amount, interest_amount, late_fee_amount,
       charges_amount, other_amount
     ) VALUES (
       $1,$2,$3,$4,$5::numeric,$6::numeric,$7::numeric,0,$8::numeric,0
     )`,
    [
      input.tenantId,
      id,
      input.installmentId,
      input.installmentNumber,
      input.amount,
      input.principal,
      input.interest,
      input.charges
    ]
  );
  return id;
}

async function insertPayoff(
  client: PoolClient,
  input: {
    tenantId: string;
    loanId: string;
    userId: string;
    amount: string;
    operationalDate: string;
  }
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO payments (
       id, tenant_id, loan_id, receipt_number, currency, amount,
       payment_date, method, payment_type, principal_strategy, received_by,
       status, classification, operational_date, balance_before, balance_after,
       recorded_by, payment_channel, cash_link_status, synchronized_at
     ) VALUES (
       $1,$2,$3,'REC-AMORT-PAYOFF','USD',$4::numeric,
       ($5::date + time '11:00') AT TIME ZONE 'America/Santo_Domingo',
       'TRANSFER','PRINCIPAL','REDUCE_TERM',$6,
       'CONFIRMED','PAYOFF',$5::date,$4::numeric,0,
       $6,'IN_PERSON','DIRECT_OWNER',CURRENT_TIMESTAMP
     )`,
    [
      id,
      input.tenantId,
      input.loanId,
      input.amount,
      input.operationalDate,
      input.userId
    ]
  );
  return id;
}

before(async () => {
  if (!enabled) return;
  const client = await pool.connect();
  try {
    await assertSchemaIncludes(client, 31);
    await assertSchemaIncludes(client, 32);
    const tenant = await createTenant(client, 'A');
    const other = await createTenant(client, 'B');
    await setTenant(client, tenant.tenantId);
    const clientId = randomUUID();
    const loanId = randomUUID();
    const usdLoanId = randomUUID();
    await client.query(
      `INSERT INTO clients (
         id, tenant_id, first_name, last_name, phone, created_by,
         reviewed_by, reviewed_at, approval_status, status,
         policy_version_id, policy_snapshot
       ) VALUES (
         $1,$2,'Ana','Prueba','8095550199',$3,$3,
         CURRENT_TIMESTAMP,'APPROVED','ACTIVE',
         (SELECT current_policy_version_id FROM organizations WHERE id=$2),
         '{}'::jsonb
       )`,
      [clientId, tenant.tenantId, tenant.userId]
    );
    const context = await client.query(
      `SELECT (
         CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo'
       )::date::text AS value`
    );
    const operationalDate = context.rows[0].value as string;
    await client.query(
      `INSERT INTO loans (
         id, tenant_id, client_id, loan_number, currency, principal,
         annual_interest_rate, installment_count, frequency,
         disbursement_date, first_payment_date, planned_first_payment_date,
         total_interest, total_payable, status, created_by, product_snapshot,
         policy_version_id, policy_snapshot
       ) VALUES (
         $1,$2,$3,'PRE-AMORT-DOP','DOP',285.00,
         12,3,'MONTHLY',$4::date,$5::date,$5::date,
         30.00,330.00,'ACTIVE',$6,
         '{"lateFeePercent":2,"fixedPenalty":3}'::jsonb,
         (SELECT current_policy_version_id FROM organizations WHERE id=$2),
         '{}'::jsonb
       )`,
      [
        loanId,
        tenant.tenantId,
        clientId,
        operationalDate,
        addDays(operationalDate, -10),
        tenant.userId
      ]
    );
    const installmentIds = [randomUUID(), randomUUID(), randomUUID()];
    await client.query(
      `INSERT INTO installments (
         id, tenant_id, loan_id, installment_number, due_date,
         principal_amount, interest_amount, total_amount, paid_amount,
         balance_after, status, paid_at
       ) VALUES
         ($1,$4,$5,1,$6::date,95,10,110,110,190,'PAID',CURRENT_TIMESTAMP),
         ($2,$4,$5,2,$7::date,95,10,110,55,95,'PARTIAL',NULL),
         ($3,$4,$5,3,$8::date,95,10,110,20,0,'PARTIAL',NULL)`,
      [
        ...installmentIds,
        tenant.tenantId,
        loanId,
        addDays(operationalDate, -10),
        addDays(operationalDate, -5),
        addDays(operationalDate, 10)
      ]
    );
    const paymentIds = [
      await insertPayment(client, {
        tenantId: tenant.tenantId,
        loanId,
        userId: tenant.userId,
        installmentId: installmentIds[0]!,
        installmentNumber: 1,
        amount: '110.00',
        principal: '95.00',
        interest: '10.00',
        charges: '5.00',
        receipt: 'REC-AMORT-FULL',
        operationalDate
      }),
      await insertPayment(client, {
        tenantId: tenant.tenantId,
        loanId,
        userId: tenant.userId,
        installmentId: installmentIds[1]!,
        installmentNumber: 2,
        amount: '55.00',
        principal: '40.00',
        interest: '10.00',
        charges: '5.00',
        receipt: 'REC-AMORT-PART',
        operationalDate
      }),
      await insertPayment(client, {
        tenantId: tenant.tenantId,
        loanId,
        userId: tenant.userId,
        installmentId: installmentIds[2]!,
        installmentNumber: 3,
        amount: '20.00',
        principal: '5.00',
        interest: '10.00',
        charges: '5.00',
        receipt: 'REC-AMORT-VOID',
        status: 'VOIDED',
        operationalDate
      })
    ];
    await client.query(
      `INSERT INTO payment_financial_snapshots (
         tenant_id, payment_id, loan_id, loan_state, installments_state
       ) VALUES (
         $1,$2,$3,'{}'::jsonb,$4::jsonb
       )`,
      [
        tenant.tenantId,
        paymentIds[0],
        loanId,
        JSON.stringify([
          {
            id: installmentIds[0],
            installmentNumber: 1,
            dueDate: addDays(operationalDate, -10),
            principalAmount: 95,
            interestAmount: 10,
            totalAmount: 110,
            paidAmount: 0,
            balanceAfter: 190,
            status: 'PENDING'
          },
          {
            id: installmentIds[1],
            installmentNumber: 2,
            dueDate: addDays(operationalDate, -5),
            principalAmount: 95,
            interestAmount: 10,
            totalAmount: 110,
            paidAmount: 0,
            balanceAfter: 95,
            status: 'PENDING'
          },
          {
            id: installmentIds[2],
            installmentNumber: 3,
            dueDate: addDays(operationalDate, 10),
            principalAmount: 95,
            interestAmount: 10,
            totalAmount: 110,
            paidAmount: 0,
            balanceAfter: 0,
            status: 'PENDING'
          }
        ])
      ]
    );
    await client.query(
      `INSERT INTO loan_workouts (
         tenant_id, source_loan_id, workout_type, status, reason,
         previous_snapshot, proposed_snapshot, proposed_schedule,
         requested_by, idempotency_key
       ) VALUES (
         $1,$2,'REFINANCING','PENDING_APPROVAL',
         'Solicitud de refinanciamiento de prueba',
         '{}'::jsonb,'{}'::jsonb,'[]'::jsonb,$3,$4
       )`,
      [tenant.tenantId, loanId, tenant.userId, randomUUID()]
    );
    await client.query(
      `INSERT INTO loans (
         id, tenant_id, client_id, loan_number, currency, principal,
         annual_interest_rate, installment_count, frequency,
         disbursement_date, first_payment_date, planned_first_payment_date,
         total_interest, total_payable, status, created_by,
         policy_version_id, policy_snapshot
       ) VALUES (
         $1,$2,$3,'PRE-AMORT-USD','USD',100,0,1,'MONTHLY',
         $4::date,$5::date,$5::date,0,100,'ACTIVE',$6,
         (SELECT current_policy_version_id FROM organizations WHERE id=$2),
         '{}'::jsonb
       )`,
      [
        usdLoanId,
        tenant.tenantId,
        clientId,
        operationalDate,
        addDays(operationalDate, 30),
        tenant.userId
      ]
    );
    const usdInstallmentId = randomUUID();
    await client.query(
      `INSERT INTO installments (
         id, tenant_id, loan_id, installment_number, due_date,
         principal_amount, interest_amount, total_amount,
         paid_amount, balance_after, status
       ) VALUES ($1,$2,$3,1,$4::date,100,0,100,10,0,'PARTIAL')`,
      [
        usdInstallmentId,
        tenant.tenantId,
        usdLoanId,
        addDays(operationalDate, 30)
      ]
    );
    paymentIds.push(
      await insertPayment(client, {
        tenantId: tenant.tenantId,
        loanId: usdLoanId,
        userId: tenant.userId,
        installmentId: usdInstallmentId,
        installmentNumber: 1,
        amount: '10.00',
        principal: '10.00',
        interest: '0.00',
        charges: '0.00',
        receipt: 'REC-AMORT-EARLY',
        operationalDate,
        currency: 'USD'
      }),
      await insertPayoff(client, {
        tenantId: tenant.tenantId,
        loanId: usdLoanId,
        userId: tenant.userId,
        amount: '90.00',
        operationalDate
      })
    );
    fixture = {
      tenantId: tenant.tenantId,
      otherTenantId: other.tenantId,
      userId: tenant.userId,
      otherUserId: other.userId,
      clientId,
      loanId,
      usdLoanId,
      operationalDate,
      installmentIds,
      paymentIds
    };
  } finally {
    client.release();
  }
});

after(async () => {
  if (!enabled || !fixture) {
    await pool.end();
    return;
  }
  const client = await pool.connect();
  try {
    for (const tenantId of [fixture.tenantId, fixture.otherTenantId]) {
      await purgeTenant(client, tenantId);
    }
    await client.query(
      `DELETE FROM users WHERE id = ANY($1::uuid[])`,
      [[fixture.userId, fixture.otherUserId]]
    );
  } finally {
    client.release();
    await pool.end();
    await closeDatabase();
  }
});

test('PostgreSQL: ejecución separa capital, interés, cargos, mora y reversos', {
  skip: !enabled
}, async () => {
  const data = await readLoanAmortization(
    { tenantId: fixture.tenantId, userId: fixture.userId },
    fixture.loanId,
    false,
    { view: 'EXECUTION', status: '', from: undefined, to: undefined }
  );
  assert.ok(data);
  assert.equal(data.loan.currency, 'DOP');
  assert.equal(data.items.length, 3);
  assert.equal(data.items[0]?.status, 'PAID');
  assert.equal(data.items[0]?.paidPrincipal, 95);
  assert.equal(data.items[0]?.paidInterest, 10);
  assert.equal(data.items[0]?.paidCharges, 5);
  assert.equal(data.items[1]?.status, 'OVERDUE');
  assert.equal(data.items[1]?.isPartial, true);
  assert.equal(data.items[1]?.remainingAmount, 55);
  assert.equal(data.items[1]?.daysOverdue, 5);
  assert.equal(data.items[1]?.lateFeeAccrued, 4.1);
  assert.equal(data.items[2]?.status, 'REVERSED');
  assert.equal(data.items[2]?.paidAmount, 0);
  assert.equal(data.items[2]?.movements[0]?.status, 'VOIDED');
});

test('PostgreSQL: conserva cronograma original y filtra sin mezclar moneda', {
  skip: !enabled
}, async () => {
  const original = await readLoanAmortization(
    { tenantId: fixture.tenantId, userId: fixture.userId },
    fixture.loanId,
    false,
    {
      view: 'ORIGINAL',
      status: '',
      from: addDays(fixture.operationalDate, -6),
      to: addDays(fixture.operationalDate, 11)
    }
  );
  assert.ok(original);
  assert.equal(original.items.length, 2);
  assert.equal(original.items.every((item) => item.paidAmount === 0), true);
  assert.equal(
    original.versions.some((version) => version.type === 'REFINANCING'),
    true
  );
  const usd = await readLoanAmortization(
    { tenantId: fixture.tenantId, userId: fixture.userId },
    fixture.usdLoanId,
    false,
    { view: 'EXECUTION', status: '', from: undefined, to: undefined }
  );
  assert.ok(usd);
  assert.equal(usd.loan.currency, 'USD');
  assert.equal(usd.totals.scheduledTotal, 100);
  assert.equal(usd.items[0]?.paidAmount, 10);
  assert.equal(usd.items[0]?.status, 'PARTIAL');
  assert.equal(usd.loanMovements[0]?.classification, 'PAYOFF');
  assert.equal(usd.loanMovements[0]?.amount, 90);
});

test('PostgreSQL: el identificador de otro tenant no atraviesa RLS ni filtro', {
  skip: !enabled
}, async () => {
  const result = await readLoanAmortization(
    { tenantId: fixture.otherTenantId, userId: fixture.otherUserId },
    fixture.loanId,
    false,
    { view: 'EXECUTION', status: '', from: undefined, to: undefined }
  );
  assert.equal(result, null);
});
