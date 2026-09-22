import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import {
  captureSnapshot,
  currentRateAnalysis
} from '../src/modules/portfolio-rates/portfolio-rates.repository.js';
import type { PortfolioRateFilters } from '../src/modules/portfolio-rates/portfolio-rates.schemas.js';
import { makeBusinessOfficer } from './helpers/business-officer.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';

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

async function setTenant(client: PoolClient, tenantId: string) {
  await client.query(
    'SELECT set_config($1, $2, false)',
    ['app.tenant_id', tenantId]
  );
}

function filters(
  userId: string,
  values: Partial<PortfolioRateFilters> = {}
): PortfolioRateFilters {
  return {
    operationalDate: '2026-07-30',
    assignedOnly: false,
    currentUserId: userId,
    weightingBasis: 'OUTSTANDING_PRINCIPAL',
    includePaid: false,
    currency: 'DOP',
    productId: '',
    collectorId: '',
    status: '',
    riskLevel: '',
    agingBucketCode: '',
    guaranteeType: '',
    disbursedFrom: '',
    disbursedTo: '',
    branchId: '',
    segmentId: '',
    segmentLoanIds: null,
    ...values
  };
}

test('PostgreSQL: tasa ponderada separa moneda, pagos, refinanciamientos y saldo cero', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 36);

    const suffix = randomUUID().slice(0, 8);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();
    const ownerB = randomUUID();
    const roleA = randomUUID();
    const roleB = randomUUID();
    const policyA = randomUUID();
    const policyB = randomUUID();
    const clientA = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES
         ($1,'Tasas A',$2,'DOP','America/Santo_Domingo'),
         ($3,'Tasas B',$4,'USD','UTC')`,
      [tenantA, `rates-a-${suffix}`, tenantB, `rates-b-${suffix}`]
    );
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES
         ($1,'Owner tasa A',$2,$3,'integration-test'),
         ($4,'Owner tasa B',$5,$6,'integration-test')`,
      [
        ownerA, `rate-owner-a-${suffix}`, `rate-owner-a-${suffix}@example.test`,
        ownerB, `rate-owner-b-${suffix}`, `rate-owner-b-${suffix}@example.test`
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
    // Recibir cartera exige la función operativa, no el rol.
    await makeBusinessOfficer(client, {
      tenantId: tenantA, userId: ownerA, assignedBy: ownerA
    });
    await client.query(
      `INSERT INTO tenant_policy_versions (
         id,tenant_id,version,config,config_hash,change_reason,created_by
       ) VALUES (
         $1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba tasa ponderada',$3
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
         $1,$2,'Cliente','Tasa','8095554000','ACTIVE','APPROVED',
         $3,$3,CURRENT_TIMESTAMP,$4,'{}'::jsonb
       )`,
      [clientA, tenantA, ownerA, policyA]
    );

    const loans = [
      { id: randomUUID(), number: `RATE-A-${suffix}`, currency: 'DOP', principal: 100000, rate: 20, status: 'DISBURSED' },
      { id: randomUUID(), number: `RATE-B-${suffix}`, currency: 'DOP', principal: 10000, rate: 40, status: 'DISBURSED' },
      { id: randomUUID(), number: `RATE-PAID-${suffix}`, currency: 'DOP', principal: 10000, rate: 80, status: 'PAID' },
      { id: randomUUID(), number: `RATE-USD-${suffix}`, currency: 'USD', principal: 50000, rate: 50, status: 'DISBURSED' },
      { id: randomUUID(), number: `RATE-OLD-${suffix}`, currency: 'DOP', principal: 20000, rate: 60, status: 'DISBURSED' },
      { id: randomUUID(), number: `RATE-NEW-${suffix}`, currency: 'DOP', principal: 20000, rate: 15, status: 'DISBURSED' }
    ];
    for (const loan of loans) {
      await client.query(
        `INSERT INTO loans (
           id,tenant_id,client_id,loan_number,currency,principal,
           annual_interest_rate,installment_count,frequency,
           planned_first_payment_date,disbursement_date,first_payment_date,
           total_interest,total_payable,status,created_by,assigned_to,
           product_snapshot,policy_version_id,policy_snapshot,
           predecessor_loan_id,interest_rate_effective_from
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,1,'MONTHLY','2026-08-30',
           '2026-07-01','2026-08-30',0,$6,$8::loan_status,$9,$9,
           '{}'::jsonb,$10,'{}'::jsonb,$11,'2026-07-01'
         )`,
        [
          loan.id, tenantA, clientA, loan.number, loan.currency,
          loan.principal, loan.rate, loan.status, ownerA, policyA,
          loan.number.includes('NEW') ? loans[4].id : null
        ]
      );
      await client.query(
        `INSERT INTO loan_disbursements (
           tenant_id,loan_id,idempotency_key,request_hash,operational_date,
           disbursed_by
         ) VALUES ($1,$2,$3,repeat('b',64),'2026-07-01',$4)`,
        [tenantA, loan.id, randomUUID(), ownerA]
      );
    }

    const initial = await currentRateAnalysis(
      client,
      tenantA,
      filters(ownerA)
    );
    assert.equal(initial.groups.length, 1);
    assert.equal(initial.groups[0].loanCount, 3);
    assert.equal(Number(initial.groups[0].weightedRate).toFixed(6), '20.769231');
    assert.equal(
      initial.exclusions.some((item) => item.reason === 'PAID_EXCLUDED'),
      true
    );
    assert.equal(
      initial.exclusions.some((item) => item.reason === 'SUPERSEDED_LOAN'),
      true
    );

    const paymentId = randomUUID();
    await client.query(
      `INSERT INTO payments (
         id,tenant_id,loan_id,receipt_number,currency,amount,payment_date,
         method,payment_type,received_by,status,classification,
         operational_date,balance_before,balance_after,
         payment_channel,cash_link_status,synchronized_at
       ) VALUES (
         $1,$2,$3,$4,'DOP',50000,'2026-07-15T12:00:00Z',
         'CASH','INSTALLMENT',$5,'CONFIRMED','INSTALLMENT_PARTIAL',
         '2026-07-15',100000,50000,
         'IN_PERSON','DIRECT_OWNER',CURRENT_TIMESTAMP
       )`,
      [
        paymentId, tenantA, loans[0].id,
        `REC-RATE-${suffix}`, ownerA
      ]
    );
    await client.query(
      `INSERT INTO payment_allocations (
         tenant_id,payment_id,amount,principal_amount,interest_amount,
         late_fee_amount,charges_amount,other_amount
       ) VALUES ($1,$2,50000,50000,0,0,0,0)`,
      [tenantA, paymentId]
    );
    const afterPayment = await currentRateAnalysis(
      client,
      tenantA,
      filters(ownerA)
    );
    assert.equal(
      Number(afterPayment.groups[0].weightedRate).toFixed(6),
      '21.250000'
    );

    const originalWithPaid = await currentRateAnalysis(
      client,
      tenantA,
      filters(ownerA, {
        weightingBasis: 'ORIGINAL_DISBURSED',
        includePaid: true
      })
    );
    assert.equal(originalWithPaid.groups[0].loanCount, 4);
    assert.equal(
      Number(originalWithPaid.groups[0].weightedRate).toFixed(6),
      '25.000000'
    );

    const firstSnapshot = await captureSnapshot(
      client, tenantA, '2026-07-30', 'America/Santo_Domingo', ownerA
    );
    const repeatedSnapshot = await captureSnapshot(
      client, tenantA, '2026-07-30', 'America/Santo_Domingo', ownerA
    );
    assert.equal(firstSnapshot.created, true);
    assert.equal(repeatedSnapshot.created, false);

    await setTenant(client, tenantB);
    await client.query(
      `INSERT INTO roles
        (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
      [roleB, tenantB]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'OWNER',$3)`,
      [tenantB, ownerB, roleB]
    );
    await client.query(
      `INSERT INTO tenant_policy_versions (
         id,tenant_id,version,config,config_hash,change_reason,created_by
       ) VALUES (
         $1,$2,1,'{}'::jsonb,repeat('c',64),'Prueba aislamiento',$3
       )`,
      [policyB, tenantB, ownerB]
    );
    const isolated = await currentRateAnalysis(
      client,
      tenantB,
      filters(ownerB, { currency: '' })
    );
    assert.equal(isolated.groups.length, 0);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
