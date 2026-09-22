import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import {
  activityMetrics,
  createGoal,
  goalAdjustments,
  goalPaymentDetails
} from '../src/modules/collection-goals/collection-goals.repository.js';
import { createGoalSchema } from '../src/modules/collection-goals/collection-goals.schemas.js';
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

test('PostgreSQL: metas cuentan confirmados, reversos y asignación histórica sin cruzar tenants', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 38);

    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();
    const collectorA = randomUUID();
    const ownerB = randomUUID();
    const ownerRoleA = randomUUID();
    const collectorRoleA = randomUUID();
    const ownerRoleB = randomUUID();
    const policyA = randomUUID();
    const customerA = randomUUID();
    const loanA = randomUUID();
    const goalA = randomUUID();
    const goalB = randomUUID();
    const confirmedPayment = randomUUID();
    const voidedPayment = randomUUID();
    const suffix = randomUUID().slice(0, 8);

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES
         ($1,'Metas A',$2,'DOP','America/Santo_Domingo'),
         ($3,'Metas B',$4,'USD','UTC')`,
      [tenantA, `goals-a-${suffix}`, tenantB, `goals-b-${suffix}`]
    );
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES
         ($1,'Owner A',$2,$3,'integration-test'),
         ($4,'Cobrador A',$5,$6,'integration-test'),
         ($7,'Owner B',$8,$9,'integration-test')`,
      [
        ownerA, `goal-owner-a-${suffix}`, `goal-owner-a-${suffix}@example.test`,
        collectorA, `goal-collector-${suffix}`, `goal-collector-${suffix}@example.test`,
        ownerB, `goal-owner-b-${suffix}`, `goal-owner-b-${suffix}@example.test`
      ]
    );

    await setTenant(client, tenantA);
    await client.query(
      `INSERT INTO roles
        (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES
        ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
        ($3,$2,'COLLECTOR','Cobrador',
         ARRAY['collection-goals.view','portfolio.assigned']::text[],true,false)`,
      [ownerRoleA, tenantA, collectorRoleA]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'OWNER',$3),($1,$4,'COLLECTOR',$5)`,
      [tenantA, ownerA, ownerRoleA, collectorA, collectorRoleA]
    );
    // Recibir cartera exige la función operativa, no el rol Cobrador. Aquí
    // la llevan los dos: el propietario tiene préstamos asignados y el
    // cobrador recibe la reasignación que la prueba comprueba.
    await makeBusinessOfficer(client, {
      tenantId: tenantA, userId: collectorA, assignedBy: ownerA
    });
    await makeBusinessOfficer(client, {
      tenantId: tenantA, userId: ownerA, assignedBy: ownerA
    });
    await client.query(
      `INSERT INTO tenant_policy_versions (
         id,tenant_id,version,config,config_hash,change_reason,created_by
       ) VALUES (
         $1,$2,1,'{}'::jsonb,repeat('a',64),
         'Política de prueba para metas',$3
       )`,
      [policyA, tenantA, ownerA]
    );
    await client.query(
      `UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1`,
      [tenantA, policyA]
    );
    await client.query(
      `INSERT INTO clients (
         id,tenant_id,first_name,last_name,phone,status,approval_status,
         created_by,reviewed_by,reviewed_at,policy_version_id,policy_snapshot
       ) VALUES (
         $1,$2,'Cliente','Meta','8095553000','ACTIVE','APPROVED',
         $3,$3,CURRENT_TIMESTAMP,$4,'{}'::jsonb
       )`,
      [customerA, tenantA, ownerA, policyA]
    );
    await client.query(
      `INSERT INTO loans (
         id,tenant_id,client_id,loan_number,currency,principal,
         annual_interest_rate,installment_count,frequency,
         planned_first_payment_date,total_interest,total_payable,status,
         created_by,assigned_to,product_snapshot,policy_version_id,
         policy_snapshot
       ) VALUES (
         $1,$2,$3,$4,'DOP',1000,12,2,'MONTHLY','2026-07-15',
         100,1100,'ACTIVE',$5,$5,'{}'::jsonb,$6,'{}'::jsonb
       )`,
      [loanA, tenantA, customerA, `PRE-GOAL-${suffix}`, ownerA, policyA]
    );
    await client.query(
      `INSERT INTO collection_goals (
         id,tenant_id,name,period_month,currency,metric_type,target_value,
         scope_type,scope_snapshot,starts_on,ends_on,status,created_by,
         updated_by,activated_at
       ) VALUES (
         $1,$2,'Cobro julio','2026-07-01','DOP','TOTAL_COLLECTED',500,
         'ORGANIZATION','{"baselineLoanCount":1}'::jsonb,
         '2026-07-01','2026-07-31','ACTIVE',$3,$3,'2026-07-01T04:00:00Z'
       )`,
      [goalA, tenantA, ownerA]
    );
    await client.query(
      `INSERT INTO collection_goal_portfolio_snapshots (
         tenant_id,goal_id,snapshot_date,loan_id,client_id,currency,
         responsible_user_id,baseline_bucket_code,baseline_days_overdue,
         baseline_principal_balance,baseline_overdue_amount,
         baseline_total_outstanding
       ) VALUES (
         $1,$2,'2026-07-01',$3,$4,'DOP',$5,'DAYS_1_30',5,1000,200,1100
       )`,
      [tenantA, goalA, loanA, customerA, ownerA]
    );
    await client.query(
      `INSERT INTO payments (
         id,tenant_id,loan_id,receipt_number,amount,payment_date,method,
         received_by,currency,status,operational_date,balance_before,
         balance_after,created_at,recorded_by,collected_by,
         responsible_user_id,collector_is_recorder,attribution_source,
         attribution_reason,payment_channel,cash_link_status,synchronized_at
       ) VALUES
         ($1,$2,$3,$4,100,'2026-07-10T14:00:00Z','CASH',$5,'DOP',
         'CONFIRMED','2026-07-10',1100,1000,'2026-07-10T14:00:00Z',
         $5,$5,$5,true,'RECORDER_CONFIRMED',
         'El owner registró y recibió el pago','IN_PERSON','DIRECT_OWNER',
         CURRENT_TIMESTAMP),
         ($6,$2,$3,$7,50,'2026-07-11T14:00:00Z','CASH',$5,'DOP',
          'CONFIRMED','2026-07-11',1000,950,'2026-07-11T14:00:00Z',
          $5,$5,$5,true,'RECORDER_CONFIRMED',
          'El owner registró y recibió el pago','IN_PERSON','DIRECT_OWNER',
          CURRENT_TIMESTAMP)`,
      [
        confirmedPayment, tenantA, loanA, `REC-GOAL-A-${suffix}`, ownerA,
        voidedPayment, `REC-GOAL-V-${suffix}`
      ]
    );
    await client.query(
      `UPDATE payments
       SET status='VOIDED',voided_at='2026-08-02T14:00:00Z',voided_by=$3,
           void_reason='Reverso posterior al cierre'
       WHERE tenant_id=$1 AND id=$2`,
      [tenantA, voidedPayment, ownerA]
    );
    await client.query(
      `INSERT INTO payment_allocations (
         tenant_id,payment_id,amount,principal_amount,interest_amount,
         late_fee_amount,charges_amount,other_amount
       ) VALUES
         ($1,$2,100,70,20,10,0,0),
         ($1,$3,50,40,5,5,0,0)`,
      [tenantA, confirmedPayment, voidedPayment]
    );
    await client.query(
      `INSERT INTO collection_actions (
         tenant_id,loan_id,client_id,action_type,outcome,operational_date,
         recorded_by
       ) VALUES ($1,$2,$3,'CALL','CONTACTED','2026-07-12',$4)`,
      [tenantA, loanA, customerA, ownerA]
    );
    await client.query(
      `INSERT INTO payment_promises (
         tenant_id,loan_id,client_id,promised_amount,promised_date,status,
         recorded_by,resolved_at
       ) VALUES (
         $1,$2,$3,100,'2026-07-20','KEPT',$4,'2026-07-20T14:00:00Z'
       )`,
      [tenantA, loanA, customerA, ownerA]
    );

    await client.query(
      `UPDATE loans SET assigned_to=$3 WHERE tenant_id=$1 AND id=$2`,
      [tenantA, loanA, collectorA]
    );
    const rows = await activityMetrics(
      client,
      tenantA,
      goalA,
      '2026-07-01',
      '2026-07-31',
      null,
      'America/Santo_Domingo'
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].responsibleUserId, ownerA);
    assert.equal(rows[0].totalCollected, '100.00');
    assert.equal(rows[0].principalRecovered, '70.00');
    assert.equal(rows[0].interestCollected, '20.00');
    assert.equal(rows[0].lateFeeRecovered, '10.00');
    assert.equal(rows[0].paymentCount, 1);
    assert.equal(rows[0].clientsContacted, 1);
    assert.equal(rows[0].promisesKept, 1);

    const detailFilters = {
      responsibleUserId: '',
      status: '',
      channel: '',
      paymentType: '',
      search: '',
      unassignedOnly: false,
      page: 1,
      limit: 25
    };
    const details = await goalPaymentDetails(
      client,
      tenantA,
      goalA,
      '2026-07-01',
      '2026-07-31',
      detailFilters
    );
    assert.equal(details.total, 2);
    assert.equal(details.summary.includedPaymentCount, 1);
    assert.equal(details.summary.includedLoanCount, 1);
    assert.equal(details.summary.responsibleCount, 1);
    assert.equal(details.summary.unassignedPaymentCount, 0);
    assert.equal(details.summary.includedAmount, '100.00');
    assert.equal(details.summary.reversedAmount, '50.00');
    assert.deepEqual(
      details.rows.map((row) => row.paymentStatus),
      ['VOIDED', 'CONFIRMED']
    );

    const confirmedDetails = await goalPaymentDetails(
      client,
      tenantA,
      goalA,
      '2026-07-01',
      '2026-07-31',
      { ...detailFilters, status: 'CONFIRMED' }
    );
    assert.equal(confirmedDetails.total, 1);
    assert.equal(confirmedDetails.rows[0].paymentId, confirmedPayment);

    const responsibleDetails = await goalPaymentDetails(
      client,
      tenantA,
      goalA,
      '2026-07-01',
      '2026-07-31',
      {
        ...detailFilters,
        responsibleUserId: ownerA,
        channel: 'CASH',
        search: `REC-GOAL-A-${suffix}`
      }
    );
    assert.equal(responsibleDetails.total, 1);
    assert.equal(responsibleDetails.rows[0].paymentId, confirmedPayment);

    const emptyDetails = await goalPaymentDetails(
      client,
      tenantA,
      goalA,
      '2026-07-01',
      '2026-07-31',
      { ...detailFilters, search: 'sin-coincidencias' }
    );
    assert.equal(emptyDetails.total, 0);
    assert.deepEqual(emptyDetails.rows, []);
    assert.equal(emptyDetails.summary.includedAmount, '0');

    const adjustments = await goalAdjustments(
      client,
      tenantA,
      goalA,
      '2026-07-01',
      '2026-07-31',
      '2026-08-01T00:00:00Z',
      'America/Santo_Domingo'
    );
    assert.equal(adjustments.postCloseReversedAmount, '50.00');
    assert.equal(adjustments.postCloseReversedPrincipal, '40.00');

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
    await client.query(
      `INSERT INTO collection_goals (
         id,tenant_id,name,period_month,currency,metric_type,target_value,
         scope_type,scope_snapshot,starts_on,ends_on,status,created_by,updated_by
       ) VALUES (
         $1,$2,'Meta B','2026-07-01','USD','PAYMENT_COUNT',10,
         'ORGANIZATION','{}','2026-07-01','2026-07-31','DRAFT',$3,$3
       )`,
      [goalB, tenantB, ownerB]
    );
    const visibleB = await client.query(
      'SELECT id FROM collection_goals ORDER BY id'
    );
    assert.deepEqual(visibleB.rows.map((row) => row.id), [goalB]);

    await setTenant(client, tenantA);
    const visibleA = await client.query(
      'SELECT id FROM collection_goals ORDER BY id'
    );
    assert.deepEqual(visibleA.rows.map((row) => row.id), [goalA]);

    const organizationGoalId = await createGoal(
      client,
      tenantA,
      ownerA,
      createGoalSchema.parse({
        name: 'Meta organizacional',
        month: '2026-07',
        currency: 'DOP',
        metricType: 'TOTAL_COLLECTED',
        targetValue: 100000,
        scopeType: 'ORGANIZATION',
        scopeUserId: null,
        scopeTargetId: null,
        segmentId: null,
        productId: null,
        geography: {
          province: '',
          municipality: '',
          sector: ''
        },
        metricConfig: {},
        startsOn: '2026-07-01',
        endsOn: '2026-07-31',
        observations: '',
        status: 'DRAFT'
      }),
      {}
    );
    const organizationGoal = await client.query(
      `SELECT scope_type, scope_user_id, scope_target_id, segment_id,
              product_id, geography
       FROM collection_goals
       WHERE tenant_id = $1 AND id = $2`,
      [tenantA, organizationGoalId]
    );
    assert.deepEqual(organizationGoal.rows[0], {
      scope_type: 'ORGANIZATION',
      scope_user_id: null,
      scope_target_id: null,
      segment_id: null,
      product_id: null,
      geography: {}
    });
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
