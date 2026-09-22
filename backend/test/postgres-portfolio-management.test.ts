import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import { ensureDefaultBuckets } from '../src/modules/portfolio-aging/portfolio-aging.repository.js';
import {
  previewPortfolio,
  processAssignmentItem
} from '../src/modules/portfolio-management/portfolio-management.repository.js';
import { portfolioCriteriaSchema } from '../src/modules/portfolio-management/portfolio-management.schemas.js';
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
  await client.query('SELECT set_config($1, $2, false)', ['app.tenant_id', tenantId]);
}

function addDays(value: string, days: number) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

test('PostgreSQL: combined segmentation, assignment history, collision and RLS', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 34);

    const tenantA = randomUUID();
    const policyA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();
    const ownerB = randomUUID();
    const collectorA = randomUUID();
    const ownerRoleA = randomUUID();
    const collectorRoleA = randomUUID();
    const ownerRoleB = randomUUID();
    const clientA = randomUUID();
    const loanA = randomUUID();
    const targetA = randomUUID();
    const jobA = randomUUID();
    const itemA = randomUUID();
    const suffix = randomUUID().slice(0, 8);

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Segmentación A',$2,'DOP','America/Santo_Domingo'),
              ($3,'Segmentación B',$4,'USD','UTC')`,
      [tenantA, `segment-a-${suffix}`, tenantB, `segment-b-${suffix}`]
    );
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Owner A',$2,$3,'integration-test'),
              ($4,'Cobrador A',$5,$6,'integration-test'),
              ($7,'Owner B',$8,$9,'integration-test')`,
      [
        ownerA, `owner-a-${suffix}`, `owner-a-${suffix}@example.test`,
        collectorA, `collector-a-${suffix}`, `collector-a-${suffix}@example.test`,
        ownerB, `owner-b-${suffix}`, `owner-b-${suffix}@example.test`
      ]
    );

    await setTenant(client, tenantA);
    await client.query(
      `INSERT INTO roles
        (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES
        ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
        ($3,$2,'COLLECTOR','Cobrador',
         ARRAY['portfolio.assigned','loans.view','clients.view']::text[],true,false)`,
      [ownerRoleA, tenantA, collectorRoleA]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'OWNER',$3),($1,$4,'COLLECTOR',$5)`,
      [tenantA, ownerA, ownerRoleA, collectorA, collectorRoleA]
    );
    // Recibir cartera exige la función operativa, no el rol Cobrador.
    await makeBusinessOfficer(client, {
      tenantId: tenantA, userId: collectorA, assignedBy: ownerA
    });
    await client.query(
      `INSERT INTO tenant_policy_versions (
         id,tenant_id,version,config,config_hash,change_reason,created_by
       ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
      [policyA, tenantA, ownerA]
    );
    await client.query(
      `UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1`,
      [tenantA, policyA]
    );
    await client.query(
      `INSERT INTO clients (
         id,tenant_id,first_name,last_name,phone,status,approval_status,
         province,municipality,sector,created_by,reviewed_by,reviewed_at,
         policy_version_id,policy_snapshot
       ) VALUES (
         $1,$2,'Cliente','Segmentado','8095551000','ACTIVE','APPROVED',
         'Santo Domingo','Santo Domingo Este','Los Mina',$3,$3,CURRENT_TIMESTAMP,
         $4,'{}'::jsonb
       )`,
      [clientA, tenantA, ownerA, policyA]
    );
    const context = await client.query(
      `SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')
        ::date::text AS value`
    );
    const operationalDate = context.rows[0].value as string;
    await client.query(
      `INSERT INTO loans (
         id,tenant_id,client_id,loan_number,currency,principal,
         annual_interest_rate,installment_count,frequency,
         planned_first_payment_date,total_interest,total_payable,status,
         created_by,product_snapshot,policy_version_id,policy_snapshot
       ) VALUES (
         $1,$2,$3,$4,'DOP',1000,12,2,'MONTHLY',$5::date,100,1100,'ACTIVE',
         $6,'{"lateFeePercent":2,"fixedPenalty":5}'::jsonb,
         (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb
       )`,
      [
        loanA, tenantA, clientA, `PRE-SEG-${suffix}`,
        addDays(operationalDate, -40), ownerA
      ]
    );
    await client.query(
      `INSERT INTO loan_disbursements (
         tenant_id,loan_id,idempotency_key,request_hash,operational_date,
         disbursed_by,status
       ) VALUES ($1,$2,$3,repeat('a',64),$4::date,$5,'CONFIRMED')`,
      [tenantA, loanA, randomUUID(), addDays(operationalDate, -60), ownerA]
    );
    await client.query(
      `INSERT INTO installments (
         tenant_id,loan_id,installment_number,due_date,principal_amount,
         interest_amount,total_amount,paid_amount,balance_after,status
       ) VALUES
         ($1,$2,1,$3::date,500,50,550,0,500,'PENDING'),
         ($1,$2,2,($3::date + 30),500,50,550,0,0,'PENDING')`,
      [tenantA, loanA, addDays(operationalDate, -40)]
    );
    await ensureDefaultBuckets(client, tenantA);

    const criteria = portfolioCriteriaSchema.parse({
      originalAmountMin: 900,
      principalBalanceMin: 900,
      overdueAmountMin: 500,
      agingBucketCodes: ['DAYS_31_60'],
      province: 'Santo Domingo',
      riskLevels: ['MEDIUM'],
      currencies: ['DOP'],
      contactStatus: 'NONE'
    });
    const preview = await previewPortfolio(
      client,
      {
        tenantId: tenantA,
        operationalDate,
        assignedOnly: false,
        userId: ownerA
      },
      criteria,
      1,
      25
    );
    assert.equal(preview.items.length, 1);
    assert.equal(preview.items[0].id, loanA);
    assert.equal(preview.summary[0].loanCount, 1);

    await client.query(
      `INSERT INTO portfolio_segments (
         tenant_id,name,criteria,created_by,updated_by
       ) VALUES ($1,'Mora temprana',$2::jsonb,$3,$3)`,
      [tenantA, JSON.stringify(criteria), ownerA]
    );
    await client.query(
      `INSERT INTO portfolio_targets (
         id,tenant_id,target_type,name,created_by,updated_by
       ) VALUES ($1,$2,'ROUTE','Ruta Este',$3,$3)`,
      [targetA, tenantA, ownerA]
    );
    await client.query(
      `INSERT INTO portfolio_assignment_jobs (
         id,tenant_id,selection_mode,criteria,selected_loan_ids,
         assignment_type,responsible_user_id,target_id,starts_on,reason,
         idempotency_key,status,total_count,created_by
       ) VALUES (
         $1,$2,'SELECTED','{}'::jsonb,ARRAY[$3]::uuid[],'ROUTE',$4,$5,
         $6::date,'Asignación de prueba PostgreSQL',$7,'PROCESSING',1,$8
       )`,
      [
        jobA, tenantA, loanA, collectorA, targetA, operationalDate,
        `integration:${suffix}`, ownerA
      ]
    );
    await client.query(
      `INSERT INTO portfolio_assignment_job_items
         (id,tenant_id,job_id,loan_id)
       VALUES ($1,$2,$3,$4)`,
      [itemA, tenantA, jobA, loanA]
    );
    const assignmentId = await processAssignmentItem(
      client,
      tenantA,
      itemA,
      loanA,
      {
        id: jobA,
        assignmentType: 'ROUTE',
        responsibleUserId: collectorA,
        targetId: targetA,
        startsOn: operationalDate,
        endsOn: null,
        reason: 'Asignación de prueba PostgreSQL',
        createdBy: ownerA
      },
      operationalDate
    );
    assert.ok(assignmentId);
    const assigned = await client.query(
      'SELECT assigned_to FROM loans WHERE tenant_id=$1 AND id=$2',
      [tenantA, loanA]
    );
    assert.equal(assigned.rows[0].assigned_to, collectorA);

    await client.query('SAVEPOINT duplicate_active_assignment');
    await assert.rejects(
      client.query(
        `INSERT INTO loan_portfolio_assignments (
           tenant_id,loan_id,job_id,assignment_type,responsible_user_id,
           target_id,starts_on,status,reason,assigned_by
         ) VALUES ($1,$2,$3,'ROUTE',$4,$5,$6::date,'ACTIVE',$7,$8)`,
        [
          tenantA, loanA, jobA, collectorA, targetA, operationalDate,
          'Colisión concurrente simulada', ownerA
        ]
      ),
      (cause: unknown) => (cause as { code?: string }).code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT duplicate_active_assignment');

    await setTenant(client, tenantB);
    await client.query(
      `INSERT INTO roles
        (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
      [ownerRoleB, tenantB]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'OWNER',$3)`,
      [tenantB, ownerB, ownerRoleB]
    );
    const leakedSegments = await client.query('SELECT * FROM portfolio_segments');
    assert.equal(leakedSegments.rowCount, 0);
    const crossTenantPreview = await previewPortfolio(
      client,
      {
        tenantId: tenantA,
        operationalDate,
        assignedOnly: false,
        userId: ownerB
      },
      portfolioCriteriaSchema.parse({}),
      1,
      25
    );
    assert.equal(crossTenantPreview.items.length, 0);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
