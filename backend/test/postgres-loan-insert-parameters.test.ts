import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import {
  INSERT_LOAN_SQL,
  insertLoanRecord
} from '../src/modules/loans/loans.repository.js';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';
const databaseUrl = new URL(connectionString);
const { Pool } = pg;
const poolOptions = process.env.APP_TEST_USE_TCP !== '1'
  && ['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname)
  ? {
      host: '/tmp',
      port: Number(databaseUrl.port || 5432),
      database: databaseUrl.pathname.slice(1),
      user: decodeURIComponent(databaseUrl.username),
      password: decodeURIComponent(databaseUrl.password)
    }
  : { connectionString };

async function setTenant(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(
    'SELECT set_config($1, $2, false)',
    ['app.tenant_id', tenantId]
  );
}

test('PostgreSQL: creación de préstamo separa método y base de tasa', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  const suffix = randomUUID().slice(0, 8);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const ownerA = randomUUID();
  const roleA = randomUUID();
  const policyA = randomUUID();
  const clientA = randomUUID();
  const productA = randomUUID();

  await client.query('BEGIN');
  try {
    await client.query(`PREPARE loan_insert_parameter_contract AS ${INSERT_LOAN_SQL}`);
    await client.query('DEALLOCATE loan_insert_parameter_contract');

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES
         ($1,'Préstamos A',$2,'DOP','America/Santo_Domingo'),
         ($3,'Préstamos B',$4,'USD','UTC')`,
      [tenantA, `loan-a-${suffix}`, tenantB, `loan-b-${suffix}`]
    );
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Owner préstamo',$2,$3,'integration-test')`,
      [
        ownerA,
        `loan-owner-${suffix}`,
        `loan-owner-${suffix}@example.test`
      ]
    );

    await setTenant(client, tenantA);
    await client.query(
      `INSERT INTO roles
        (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
      [roleA, tenantA]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'OWNER',$3)`,
      [tenantA, ownerA, roleA]
    );
    await client.query(
      `INSERT INTO tenant_policy_versions (
         id,tenant_id,version,config,config_hash,change_reason,created_by
       ) VALUES (
         $1,$2,1,'{}'::jsonb,repeat('d',64),
         'Prueba de parámetros del préstamo',$3
       )`,
      [policyA, tenantA, ownerA]
    );
    await client.query(
      'UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1',
      [tenantA, policyA]
    );
    await client.query(
      `INSERT INTO clients (
         id,tenant_id,first_name,last_name,phone,status,approval_status,
         created_by,reviewed_by,reviewed_at,policy_version_id,policy_snapshot
       ) VALUES (
         $1,$2,'Cliente','Préstamo','8095556000','ACTIVE','APPROVED',
         $3,$3,CURRENT_TIMESTAMP,$4,'{}'::jsonb
       )`,
      [clientA, tenantA, ownerA, policyA]
    );
    await client.query(
      `INSERT INTO loan_products (
         id,tenant_id,name,minimum_amount,maximum_amount,
         annual_interest_rate,calculation_method,minimum_installments,
         maximum_installments,allowed_frequencies,created_by,updated_by
       ) VALUES (
         $1,$2,'Producto plano',100,100000,20,'FLAT_INTEREST',1,60,
         ARRAY['MONTHLY']::text[],$3,$3
       )`,
      [productA, tenantA, ownerA]
    );

    const inserted = await insertLoanRecord(client, {
      tenantId: tenantA,
      productId: productA,
      productSnapshot: { id: productA, version: 1 },
      calculationMethod: 'FLAT_INTEREST',
      policyVersionId: policyA,
      policySnapshot: { currency: 'DOP' },
      clientId: clientA,
      loanNumber: `PRE-PARAM-${suffix}`,
      currency: 'DOP',
      principal: 1000,
      annualInterestRate: 20,
      interestRateBasis: 'FLAT_ANNUAL',
      installmentCount: 12,
      frequency: 'MONTHLY',
      plannedFirstPaymentDate: '2026-08-30',
      totalInterest: 200,
      totalPayable: 1200,
      purpose: null,
      guarantees: [],
      charges: [],
      status: 'PENDING_APPROVAL',
      createdBy: ownerA,
      assignedTo: null
    });
    assert.equal(inserted.rowCount, 1);

    const stored = await client.query(
      `SELECT calculation_method AS "calculationMethod",
              interest_rate_basis AS "interestRateBasis",
              principal::text, status::text
       FROM loans
       WHERE tenant_id=$1 AND id=$2`,
      [tenantA, inserted.rows[0].id]
    );
    assert.deepEqual(stored.rows[0], {
      calculationMethod: 'FLAT_INTEREST',
      interestRateBasis: 'FLAT_ANNUAL',
      principal: '1000.00',
      status: 'PENDING_APPROVAL'
    });

    await setTenant(client, tenantB);
    const hidden = await client.query(
      'SELECT id FROM loans WHERE id=$1',
      [inserted.rows[0].id]
    );
    assert.equal(hidden.rowCount, 0);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
