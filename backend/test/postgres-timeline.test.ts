import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import { timelineFor, resolveScope } from '../src/modules/timeline/timeline.repository.js';

/**
 * El timeline reúne sucesos desde sus tablas de origen. Lo que se comprueba
 * aquí es que no invente ni pierda ninguno, que respete el alcance de
 * cartera y que marque lo revertido en vez de esconderlo.
 */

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

async function context(client: PoolClient, tenantId: string) {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, false),
            set_config('app.branch_scope_enabled', 'true', false),
            set_config('app.branch_all', 'true', false),
            set_config('app.branch_ids', '', false)`,
    [tenantId]
  );
}

async function seed(client: PoolClient) {
  const suffix = randomUUID().slice(0, 8);
  const tenantId = randomUUID();
  const ownerId = randomUUID();
  const roleId = randomUUID();
  const policyId = randomUUID();
  const productId = randomUUID();
  const clientId = randomUUID();
  const loanId = randomUUID();

  await client.query(
    `INSERT INTO organizations (id,name,slug,currency,timezone)
     VALUES ($1,'Historia',$2,'DOP','America/Santo_Domingo')`,
    [tenantId, `historia-${suffix}`]
  );
  await context(client, tenantId);
  await client.query(
    `INSERT INTO users (id,name,username,email,password_hash)
     VALUES ($1,'Ana Pérez',$2,$3,'integration-test')`,
    [ownerId, `hist-${suffix}`, `hist-${suffix}@example.test`]
  );
  await client.query(
    `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
     VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
    [roleId, tenantId]
  );
  await client.query(
    `INSERT INTO memberships (tenant_id,user_id,role,role_id)
     VALUES ($1,$2,'OWNER',$3)`, [tenantId, ownerId, roleId]
  );
  await client.query(
    `INSERT INTO tenant_policy_versions (
       id,tenant_id,version,config,config_hash,change_reason,created_by
     ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Historia',$3)`,
    [policyId, tenantId, ownerId]
  );
  await client.query(
    'UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1',
    [tenantId, policyId]
  );
  const branch = await client.query<{ id: string }>(
    `SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true`, [tenantId]
  );
  const branchId = branch.rows[0]!.id;
  await client.query(
    `INSERT INTO loan_products (
       id,tenant_id,name,minimum_amount,maximum_amount,annual_interest_rate,
       calculation_method,minimum_installments,maximum_installments,
       allowed_frequencies,created_by,updated_by
     ) VALUES ($1,$2,'Producto',100,1000000,24,'FLAT_INTEREST',1,60,
               ARRAY['MONTHLY']::text[],$3,$3)`,
    [productId, tenantId, ownerId]
  );
  await client.query(
    `INSERT INTO clients (
       id,tenant_id,first_name,last_name,phone,status,approval_status,
       created_by,reviewed_by,reviewed_at,policy_version_id,policy_snapshot,
       origin_branch_id,servicing_branch_id
     ) VALUES ($1,$2,'Cliente','Historia','8095550000','ACTIVE','APPROVED',
               $3,$3,CURRENT_TIMESTAMP,$4,'{}'::jsonb,$5,$5)`,
    [clientId, tenantId, ownerId, policyId, branchId]
  );
  await client.query(
    `INSERT INTO loans (
       id,tenant_id,client_id,loan_number,currency,principal,
       annual_interest_rate,installment_count,frequency,
       planned_first_payment_date,total_interest,total_payable,status,
       created_by,product_id,product_snapshot,policy_version_id,
       policy_snapshot,origin_branch_id,servicing_branch_id,disbursement_date
     ) VALUES ($1,$2,$3,'HIS-1','DOP',10000,24,12,'MONTHLY',CURRENT_DATE+30,
               2400,12400,'ACTIVE',$4,$5,'{}'::jsonb,$6,'{}'::jsonb,$7,$7,
               CURRENT_DATE-30)`,
    [loanId, tenantId, clientId, ownerId, productId, policyId, branchId]
  );
  return { tenantId, ownerId, clientId, loanId, branchId, policyId };
}

test('PostgreSQL: el timeline reúne cada suceso desde su propia tabla', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const data = await seed(client);

    // Un pago confirmado y otro anulado. La anulación exige constancia de
    // quién, cuándo y por qué: la restricción de la base lo obliga.
    await client.query(
      `INSERT INTO payments (
         tenant_id,loan_id,receipt_number,currency,amount,payment_date,
         method,payment_type,received_by,recorded_by,status,classification,
         operational_date,balance_before,balance_after,payment_channel,
         cash_link_status,synchronized_at,collection_branch_id
       ) VALUES ($1,$2,'HIS-R1','DOP',1240,CURRENT_TIMESTAMP,'CASH','INSTALLMENT',
                 $3,$3,'CONFIRMED','INSTALLMENT_REGULAR',CURRENT_DATE,12400,11160,
                 'IN_PERSON','DIRECT_OWNER',CURRENT_TIMESTAMP,$4)`,
      [data.tenantId, data.loanId, data.ownerId, data.branchId]
    );
    await client.query(
      `INSERT INTO payments (
         tenant_id,loan_id,receipt_number,currency,amount,payment_date,
         method,payment_type,received_by,recorded_by,status,classification,
         operational_date,balance_before,balance_after,payment_channel,
         cash_link_status,synchronized_at,collection_branch_id,
         voided_at,voided_by,void_reason
       ) VALUES ($1,$2,'HIS-R2','DOP',1240,CURRENT_TIMESTAMP,'CASH','INSTALLMENT',
                 $3,$3,'VOIDED','INSTALLMENT_REGULAR',CURRENT_DATE,12400,11160,
                 'IN_PERSON','DIRECT_OWNER',CURRENT_TIMESTAMP,$4,
                 CURRENT_TIMESTAMP,$3,'Cobro duplicado por error.')`,
      [data.tenantId, data.loanId, data.ownerId, data.branchId]
    );
    await client.query(
      `INSERT INTO payment_promises (
         tenant_id,loan_id,client_id,promised_amount,promised_date,status,
         recorded_by,servicing_branch_id
       ) VALUES ($1,$2,$3,1240,CURRENT_DATE+3,'OPEN',$4,$5)`,
      [data.tenantId, data.loanId, data.clientId, data.ownerId, data.branchId]
    );
    await client.query(
      `INSERT INTO collection_actions (
         tenant_id,loan_id,client_id,action_type,outcome,operational_date,
         occurred_at,recorded_by,servicing_branch_id
       ) VALUES ($1,$2,$3,'CALL','PROMISED',CURRENT_DATE,CURRENT_TIMESTAMP,$4,$5)`,
      [data.tenantId, data.loanId, data.clientId, data.ownerId, data.branchId]
    );
    await client.query(
      `INSERT INTO loan_approval_decisions (
         tenant_id,loan_id,terms_revision,policy_version_id,decision,
         approver_user_id,approver_role_code,reason
       ) VALUES ($1,$2,1,$3,'APPROVE',$4,'OWNER','Cumple la política.')`,
      [data.tenantId, data.loanId, data.policyId, data.ownerId]
    );
    await client.query(
      `INSERT INTO loan_disbursements (
         tenant_id,loan_id,idempotency_key,request_hash,operational_date,
         disbursed_by,status
       ) VALUES ($1,$2,$3,repeat('a',64),CURRENT_DATE-30,$4,'CONFIRMED')`,
      [data.tenantId, data.loanId, randomUUID(), data.ownerId]
    );

    const entries = await timelineFor(client, {
      tenantId: data.tenantId,
      clientId: data.clientId,
      loanId: data.loanId,
      limit: 60
    });

    const kinds = new Set(entries.map((entry) => entry.kind));
    for (const expected of [
      'PAYMENT', 'PROMISE', 'COLLECTION_ACTION', 'LOAN_DECISION', 'DISBURSEMENT'
    ]) {
      assert.ok(kinds.has(expected), `falta el suceso ${expected}`);
    }

    // Un pago anulado se marca, no se esconde: la historia no se reescribe.
    const payments = entries.filter((entry) => entry.kind === 'PAYMENT');
    assert.equal(payments.length, 2);
    assert.equal(payments.filter((entry) => entry.reverted).length, 1);

    // Orden global por fecha, de lo más reciente a lo más antiguo.
    const dates = entries.map((entry) => new Date(entry.occurredAt).getTime());
    assert.deepEqual(dates, [...dates].sort((a, b) => b - a));

    // Cada suceso dice quién lo hizo.
    assert.ok(entries.every((entry) => entry.actorName === 'Ana Pérez'));

    // La ficha del cliente añade sus propias decisiones.
    const delCliente = await timelineFor(client, {
      tenantId: data.tenantId, clientId: data.clientId, loanId: null, limit: 60
    });
    assert.ok(delCliente.length >= entries.length);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: el alcance de cartera protege la historia ajena', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const data = await seed(client);
    const otro = randomUUID();

    // Sin restricción de cartera, el expediente se resuelve.
    const abierto = await resolveScope(client, {
      tenantId: data.tenantId, entityKind: 'LOAN', entityId: data.loanId,
      assignedOnly: false, userId: otro
    });
    assert.ok(abierto);
    assert.equal(abierto!.clientId, data.clientId);

    // Con restricción y sin ser el responsable, no se resuelve: no se puede
    // leer la historia de un préstamo ajeno pidiéndola por identificador.
    const cerrado = await resolveScope(client, {
      tenantId: data.tenantId, entityKind: 'LOAN', entityId: data.loanId,
      assignedOnly: true, userId: otro
    });
    assert.equal(cerrado, null);

  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
