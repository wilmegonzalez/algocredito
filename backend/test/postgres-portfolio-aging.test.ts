import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import {
  agingHistory,
  captureSnapshot,
  currentLoans,
  currentSummary,
  ensureDefaultBuckets
} from '../src/modules/portfolio-aging/portfolio-aging.repository.js';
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

async function setTenant(
  client: PoolClient,
  tenantId: string
): Promise<void> {
  await client.query(
    'SELECT set_config($1, $2, false)',
    ['app.tenant_id', tenantId]
  );
}

function addDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

test('PostgreSQL: aging respects partials, reversals, dates, currency, snapshots and RLS', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 33);
    const tenantA = randomUUID();
    const policyA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();
    const ownerB = randomUUID();
    const roleA = randomUUID();
    const roleB = randomUUID();
    const customerA = randomUUID();
    const loanA = randomUUID();
    const loanUsd = randomUUID();
    const suffix = randomUUID().slice(0, 8);
    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES
         ($1,'Aging A',$2,'DOP','America/Santo_Domingo'),
         ($3,'Aging B',$4,'USD','UTC')`,
      [tenantA, `aging-a-${suffix}`, tenantB, `aging-b-${suffix}`]
    );
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES
         ($1,'Owner Aging A',$2,$3,'integration-test'),
         ($4,'Owner Aging B',$5,$6,'integration-test')`,
      [
        ownerA, `aging-a-${suffix}`, `aging-a-${suffix}@example.test`,
        ownerB, `aging-b-${suffix}`, `aging-b-${suffix}@example.test`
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
         created_by,reviewed_by,reviewed_at,policy_version_id,policy_snapshot
       ) VALUES (
         $1,$2,'Cliente','Aging','8095550101','ACTIVE','APPROVED',
         $3,$3,CURRENT_TIMESTAMP,$4,'{}'::jsonb
       )`,
      [customerA, tenantA, ownerA, policyA]
    );
    const context = await client.query(
      `SELECT (
         CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo'
       )::date::text AS value`
    );
    const operationalDate = context.rows[0].value as string;
    for (const [loanId, number, currency, dueDate] of [
      [loanA, `PRE-AGING-DOP-${suffix}`, 'DOP', addDays(operationalDate, -40)],
      [loanUsd, `PRE-AGING-USD-${suffix}`, 'USD', addDays(operationalDate, 10)]
    ] as const) {
      await client.query(
        `INSERT INTO loans (
           id,tenant_id,client_id,loan_number,currency,principal,
           annual_interest_rate,installment_count,frequency,
           planned_first_payment_date,total_interest,total_payable,status,
           created_by,product_snapshot,policy_version_id,policy_snapshot
         ) VALUES (
           $1,$2,$3,$4,$5,200,12,2,'MONTHLY',$6::date,20,220,'ACTIVE',
           $7,'{"lateFeePercent":2,"fixedPenalty":3}'::jsonb,
           (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb
         )`,
        [loanId, tenantA, customerA, number, currency, dueDate, ownerA]
      );
      await client.query(
        `INSERT INTO loan_disbursements (
           tenant_id,loan_id,idempotency_key,request_hash,operational_date,
           disbursed_by,status
         ) VALUES (
           $1,$2,$3,repeat('a',64),$4::date,$5,'CONFIRMED'
         )`,
        [
          tenantA, loanId, randomUUID(),
          addDays(operationalDate, -60), ownerA
        ]
      );
      await client.query(
        // La primera cuota queda vencida y la segunda todavía no: así el
        // resumen distingue lo vencido (solo la primera) de lo pendiente
        // total (ambas). Con las dos vencidas los dos importes coincidirían
        // y el filtro `due_date < fecha operativa` no quedaría probado.
        `INSERT INTO installments (
           tenant_id,loan_id,installment_number,due_date,principal_amount,
           interest_amount,total_amount,paid_amount,balance_after,status
         ) VALUES
           ($1,$2,1,$3::date,100,10,110,0,100,'PENDING'),
           ($1,$2,2,($3::date + 60),100,10,110,0,0,'PENDING')`,
        [tenantA, loanId, dueDate]
      );
    }
    const installments = await client.query(
      `SELECT id, installment_number
       FROM installments
       WHERE tenant_id=$1 AND loan_id=$2
       ORDER BY installment_number`,
      [tenantA, loanA]
    );
    const confirmedPayment = randomUUID();
    const voidedPayment = randomUUID();
    await client.query(
      `INSERT INTO payments (
         id,tenant_id,loan_id,receipt_number,currency,amount,payment_date,
         method,payment_type,received_by,status,classification,
         operational_date,balance_before,balance_after,recorded_by,
         payment_channel,cash_link_status,synchronized_at,
         voided_at,voided_by,void_reason
       ) VALUES
         ($1,$2,$3,$4,'DOP',30,CURRENT_TIMESTAMP,'CASH','INSTALLMENT',$5,
          'CONFIRMED','INSTALLMENT_PARTIAL',$6::date,220,190,$5,
          'IN_PERSON','DIRECT_OWNER',CURRENT_TIMESTAMP,NULL,NULL,NULL),
         ($7,$2,$3,$8,'DOP',80,CURRENT_TIMESTAMP,'CASH','INSTALLMENT',$5,
          'VOIDED','INSTALLMENT_REGULAR',$6::date,190,110,$5,
          'IN_PERSON','DIRECT_OWNER',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,$5,
          'Reversión de integración')`,
      [
        confirmedPayment, tenantA, loanA, `REC-A-${suffix}`, ownerA,
        operationalDate, voidedPayment, `REC-V-${suffix}`
      ]
    );
    await client.query(
      `INSERT INTO payment_allocations (
         tenant_id,payment_id,installment_id,installment_number_snapshot,
         amount,principal_amount,interest_amount,late_fee_amount,
         charges_amount,other_amount
       ) VALUES
         ($1,$2,$3,1,30,20,10,0,0,0),
         ($1,$4,$3,1,80,80,0,0,0,0)`,
      [
        tenantA, confirmedPayment, installments.rows[0].id, voidedPayment
      ]
    );
    // El cobro confirmado también quedó en la cuota, como lo deja el
    // registro de pagos: `paid_amount` y las asignaciones cuentan lo mismo.
    // La mora corre sobre el saldo de la cuota (110 - 30 = 80), la misma
    // base que usa el cobro.
    await client.query(
      `UPDATE installments SET paid_amount = 30, status = 'PARTIAL'
       WHERE tenant_id = $1 AND id = $2`,
      [tenantA, installments.rows[0].id]
    );
    await client.query(
      `INSERT INTO payment_promises (
         tenant_id,loan_id,client_id,promised_amount,promised_date,
         status,recorded_by
       ) VALUES
         ($1,$2,$3,40,$4::date,'OPEN',$5),
         ($1,$2,$3,20,$6::date,'BROKEN',$5)`,
      [
        tenantA, loanA, customerA, addDays(operationalDate, 2),
        ownerA, addDays(operationalDate, -2)
      ]
    );
    await ensureDefaultBuckets(client, tenantA);
    const summary = await currentSummary(
      client, tenantA, operationalDate, false, ownerA
    );
    const dop = summary.find(
      (item) => item.currency === 'DOP' && item.bucketCode === 'DAYS_31_60'
    );
    assert.ok(dop);
    assert.equal(dop.loanCount, 1);
    assert.equal(dop.principalBalance, '180.00');
    assert.equal(dop.overdueAmount, '80.00');
    assert.equal(dop.lateFeeAmount, '4.60');
    assert.equal(dop.totalOutstanding, '194.60');
    assert.equal(dop.activePromises, 1);
    assert.equal(dop.brokenPromises, 1);
    assert.ok(summary.some((item) =>
      item.currency === 'USD' && item.bucketCode === 'CURRENT'
    ));
    const later = await currentSummary(
      client, tenantA, addDays(operationalDate, 25), false, ownerA
    );
    assert.ok(later.some((item) =>
      item.currency === 'DOP' && item.bucketCode === 'DAYS_61_90'
    ));
    const loans = await currentLoans(
      client,
      tenantA,
      operationalDate,
      false,
      ownerA,
      {
        bucketCode: 'DAYS_31_60',
        search: '',
        productId: '',
        collectorId: '',
        geography: '',
        guaranteeType: '',
        currency: 'DOP',
        collectionStatus: '',
        dueFrom: '',
        dueTo: '',
        promiseStatus: 'BROKEN',
        page: 1,
        limit: 25
      }
    );
    assert.equal(loans.length, 1);
    assert.equal(loans[0].id, loanA);
    const firstSnapshot = await captureSnapshot(
      client, tenantA, operationalDate, 'America/Santo_Domingo', ownerA
    );
    const repeatedSnapshot = await captureSnapshot(
      client, tenantA, operationalDate, 'America/Santo_Domingo', ownerA
    );
    assert.equal(firstSnapshot.created, true);
    assert.equal(repeatedSnapshot.created, false);
    const history = await agingHistory(
      client, tenantA, operationalDate, 12, ''
    );
    assert.ok(history.series.length >= 2);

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
    await ensureDefaultBuckets(client, tenantB);
    const crossTenant = await currentSummary(
      client, tenantA, operationalDate, false, ownerB
    );
    assert.equal(crossTenant.length, 0);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
