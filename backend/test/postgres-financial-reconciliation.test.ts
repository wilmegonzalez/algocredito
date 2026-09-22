import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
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

async function context(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, false),
            set_config('app.branch_scope_enabled', 'true', false),
            set_config('app.branch_all', 'true', false),
            set_config('app.branch_ids', '', false)`,
    [tenantId]
  );
}

type Fixture = {
  tenantId: string;
  ownerId: string;
  clientId: string;
  loanId: string;
  branchId: string;
};

async function seed(client: PoolClient): Promise<Fixture> {
  const suffix = randomUUID().slice(0, 8);
  const tenantId = randomUUID();
  const ownerId = randomUUID();
  const roleId = randomUUID();
  const policyId = randomUUID();
  const clientId = randomUUID();
  const loanId = randomUUID();

  await client.query(
    `INSERT INTO organizations (id,name,slug,currency,timezone)
     VALUES ($1,'Conciliación',$2,'DOP','America/Santo_Domingo')`,
    [tenantId, `recon-${suffix}`]
  );
  await context(client, tenantId);
  await client.query(
    `INSERT INTO users (id,name,username,email,password_hash)
     VALUES ($1,'Propietario',$2,$3,'integration-test')`,
    [ownerId, `recon-${suffix}`, `recon-${suffix}@example.test`]
  );
  await client.query(
    `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
     VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
    [roleId, tenantId]
  );
  await client.query(
    `INSERT INTO memberships (tenant_id,user_id,role,role_id)
     VALUES ($1,$2,'OWNER',$3)`,
    [tenantId, ownerId, roleId]
  );
  await client.query(
    `INSERT INTO tenant_policy_versions (
       id,tenant_id,version,config,config_hash,change_reason,created_by
     ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
    [policyId, tenantId, ownerId]
  );
  await client.query(
    'UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1',
    [tenantId, policyId]
  );
  await client.query(
    `INSERT INTO clients (
       id,tenant_id,first_name,last_name,phone,status,approval_status,
       created_by,reviewed_by,reviewed_at,policy_version_id,policy_snapshot
     ) VALUES (
       $1,$2,'Cliente','Conciliación','8095550101','ACTIVE','APPROVED',
       $3,$3,CURRENT_TIMESTAMP,$4,'{}'::jsonb
     )`,
    [clientId, tenantId, ownerId, policyId]
  );
  await client.query(
    `INSERT INTO loans (
       id,tenant_id,client_id,loan_number,currency,principal,
       annual_interest_rate,installment_count,frequency,
       planned_first_payment_date,total_interest,total_payable,status,
       created_by,product_snapshot,policy_version_id,policy_snapshot
     ) VALUES (
       $1,$2,$3,$4,'DOP',1000,12,2,'MONTHLY',DATE '2026-09-01',
       100,1100,'ACTIVE',$5,'{}'::jsonb,$6,'{}'::jsonb
     )`,
    [loanId, tenantId, clientId, `REC-${suffix}`, ownerId, policyId]
  );
  await client.query(
    `INSERT INTO installments (
       tenant_id,loan_id,installment_number,due_date,principal_amount,
       interest_amount,total_amount,paid_amount,balance_after,status
     ) VALUES
       ($1,$2,1,DATE '2026-09-01',500,50,550,0,550,'PENDING'),
       ($1,$2,2,DATE '2026-10-01',500,50,550,0,0,'PENDING')`,
    [tenantId, loanId]
  );
  const branch = await client.query<{ id: string }>(
    `SELECT servicing_branch_id AS id FROM loans WHERE tenant_id=$1 AND id=$2`,
    [tenantId, loanId]
  );
  return { tenantId, ownerId, clientId, loanId, branchId: branch.rows[0]!.id };
}

async function insertPayment(
  client: PoolClient,
  fixture: Fixture,
  input: { amount: number; receipt: string; operationalDate?: string }
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO payments (
       id,tenant_id,loan_id,receipt_number,currency,amount,payment_date,
       method,payment_type,received_by,recorded_by,status,classification,
       operational_date,balance_before,balance_after,
       payment_channel,cash_link_status,synchronized_at,collection_branch_id
     ) VALUES (
       $1,$2,$3,$4,'DOP',$5::numeric,CURRENT_TIMESTAMP,'CASH','INSTALLMENT',$6,$6,
       'CONFIRMED','INSTALLMENT_PARTIAL',$7::date,1100,1100-$5::numeric,
       'IN_PERSON','DIRECT_OWNER',CURRENT_TIMESTAMP,$8
     )`,
    [
      id, fixture.tenantId, fixture.loanId, input.receipt, input.amount,
      fixture.ownerId, input.operationalDate ?? '2026-08-06', fixture.branchId
    ]
  );
  return id;
}

async function findings(client: PoolClient, tenantId: string) {
  const result = await client.query<{
    findingType: string; severity: string; difference: string | null;
  }>(
    `SELECT finding_type AS "findingType", severity,
            difference_amount::text AS difference
     FROM detect_financial_inconsistencies_067($1)
     ORDER BY finding_type`,
    [tenantId]
  );
  return result.rows;
}

test('PostgreSQL: el detector encuentra cada clase de inconsistencia financiera', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 67);

    const fixture = await seed(client);

    // Un préstamo recién sembrado ya arrastra un hallazgo legítimo: está
    // ACTIVE sin desembolso confirmado.
    const baseline = await findings(client, fixture.tenantId);
    assert.deepEqual(
      baseline.map((row) => row.findingType),
      ['DISBURSED_WITHOUT_CONFIRMATION'],
      'Un préstamo activo sin desembolso confirmado se detecta.'
    );

    await client.query(
      `INSERT INTO loan_disbursements (
         tenant_id,loan_id,idempotency_key,request_hash,operational_date,
         disbursed_by,status
       ) VALUES ($1,$2,$3,repeat('a',64),DATE '2026-08-01',$4,'CONFIRMED')`,
      [fixture.tenantId, fixture.loanId, randomUUID(), fixture.ownerId]
    );
    assert.deepEqual(
      (await findings(client, fixture.tenantId)).map((row) => row.findingType),
      [],
      'Con el desembolso confirmado no queda ningún hallazgo.'
    );

    // --- a) Pago confirmado sin distribución ------------------------------
    await client.query('SAVEPOINT sin_distribucion');
    const orphan = await insertPayment(client, fixture, {
      amount: 300, receipt: 'REC-SIN-ALLOC'
    });
    const orphanFindings = await findings(client, fixture.tenantId);
    assert.ok(
      orphanFindings.some((row) => row.findingType === 'PAYMENT_WITHOUT_ALLOCATION'),
      'Un pago sin distribución es un hallazgo crítico.'
    );
    assert.equal(
      orphanFindings.find(
        (row) => row.findingType === 'PAYMENT_WITHOUT_ALLOCATION'
      )!.severity,
      'CRITICAL'
    );
    assert.ok(
      orphanFindings.some((row) => row.findingType === 'PAYMENT_WITHOUT_RECEIPT'),
      'Un pago sin recibo es un hallazgo de advertencia.'
    );
    await client.query('ROLLBACK TO SAVEPOINT sin_distribucion');

    // --- b) La distribución no suma el importe del pago -------------------
    await client.query('SAVEPOINT suma_distinta');
    const partial = await insertPayment(client, fixture, {
      amount: 300, receipt: 'REC-SUMA'
    });
    const installment = await client.query<{ id: string }>(
      `SELECT id FROM installments
       WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1`,
      [fixture.tenantId, fixture.loanId]
    );
    await client.query(
      `INSERT INTO payment_allocations (
         tenant_id,payment_id,installment_id,installment_number_snapshot,
         amount,principal_amount,interest_amount,late_fee_amount,
         charges_amount,other_amount
       ) VALUES ($1,$2,$3,1,200,180,20,0,0,0)`,
      [fixture.tenantId, partial, installment.rows[0]!.id]
    );
    const sumFindings = await findings(client, fixture.tenantId);
    const mismatch = sumFindings.find(
      (row) => row.findingType === 'ALLOCATION_SUM_MISMATCH'
    );
    assert.ok(mismatch, 'Distribuir 200 de un pago de 300 se detecta.');
    assert.equal(mismatch!.difference, '100.00', 'La diferencia es exacta.');
    await client.query('ROLLBACK TO SAVEPOINT suma_distinta');

    // --- c) Las partes no suman su propio total ---------------------------
    // Este caso no puede existir: `payment_allocations_component_total` ya lo
    // impide en la propia tabla. El detector lo mantiene como red de
    // seguridad por si esa restricción llegara a retirarse, pero lo que se
    // comprueba aquí es que la base lo rechaza de entrada.
    await client.query('SAVEPOINT partes');
    const broken = await insertPayment(client, fixture, {
      amount: 300, receipt: 'REC-PARTES'
    });
    const target = await client.query<{ id: string }>(
      `SELECT id FROM installments
       WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1`,
      [fixture.tenantId, fixture.loanId]
    );
    await assert.rejects(
      client.query(
        `INSERT INTO payment_allocations (
           tenant_id,payment_id,installment_id,installment_number_snapshot,
           amount,principal_amount,interest_amount,late_fee_amount,
           charges_amount,other_amount
         ) VALUES ($1,$2,$3,1,300,100,50,0,0,0)`,
        [fixture.tenantId, broken, target.rows[0]!.id]
      ),
      (error: any) => error.code === '23514'
        && String(error.constraint) === 'payment_allocations_component_total'
    );
    await client.query('ROLLBACK TO SAVEPOINT partes');

    // --- f) La amortización no cuadra con el total a pagar ----------------
    await client.query('SAVEPOINT calendario');
    await client.query(
      `UPDATE installments SET total_amount = 600
       WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1`,
      [fixture.tenantId, fixture.loanId]
    );
    const schedule = (await findings(client, fixture.tenantId)).find(
      (row) => row.findingType === 'SCHEDULE_TOTAL_MISMATCH'
    );
    assert.ok(schedule, 'Una amortización que no suma el total se detecta.');
    assert.equal(schedule!.difference, '-50.00');
    await client.query('ROLLBACK TO SAVEPOINT calendario');

    // --- g) Cuota cobrada por encima de su importe ------------------------
    await client.query('SAVEPOINT sobrepago');
    await client.query(
      `UPDATE installments SET paid_amount = 700
       WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1`,
      [fixture.tenantId, fixture.loanId]
    );
    const overpaid = (await findings(client, fixture.tenantId)).find(
      (row) => row.findingType === 'INSTALLMENT_OVERPAID'
    );
    assert.ok(overpaid, 'Una cuota cobrada de más se detecta.');
    assert.equal(overpaid!.difference, '150.00');
    await client.query('ROLLBACK TO SAVEPOINT sobrepago');

    // --- El detector no toca ningún importe -------------------------------
    const untouched = await client.query<{ total: string; paid: string }>(
      `SELECT total_amount::text AS total, paid_amount::text AS paid
       FROM installments
       WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1`,
      [fixture.tenantId, fixture.loanId]
    );
    assert.equal(untouched.rows[0]!.total, '550.00');
    assert.equal(
      untouched.rows[0]!.paid, '0.00',
      'Detectar nunca modifica una cifra confirmada.'
    );
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: un hallazgo se revisa y se conserva, nunca se borra', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const fixture = await seed(client);
    const findingId = randomUUID();
    await client.query(
      `INSERT INTO financial_reconciliation_findings (
         id,tenant_id,branch_id,client_id,loan_id,finding_type,severity,
         expected_amount,found_amount,difference_amount,operational_date,
         fingerprint
       ) VALUES (
         $1,$2,$3,$4,$5,'ALLOCATION_SUM_MISMATCH','CRITICAL',
         300,200,100,DATE '2026-08-06',$6
       )`,
      [
        findingId, fixture.tenantId, fixture.branchId, fixture.clientId,
        fixture.loanId, `ALLOCATION_SUM_MISMATCH:${findingId}`
      ]
    );

    // Resolver sin explicar no vale.
    await client.query('SAVEPOINT sin_nota');
    await assert.rejects(
      client.query(
        `UPDATE financial_reconciliation_findings
         SET review_status='RESOLVED', reviewed_by=$2,
             reviewed_at=CURRENT_TIMESTAMP
         WHERE id=$1`,
        [findingId, fixture.ownerId]
      ),
      (error: any) => error.code === '23514'
        && String(error.constraint) === 'financial_finding_reviewed_state_067'
    );
    await client.query('ROLLBACK TO SAVEPOINT sin_nota');

    await client.query(
      `UPDATE financial_reconciliation_findings
       SET review_status='RESOLVED', reviewed_by=$2,
           reviewed_at=CURRENT_TIMESTAMP,
           review_notes='Compensado con un reverso auditado.'
       WHERE id=$1`,
      [findingId, fixture.ownerId]
    );

    // Borrarlo tampoco.
    await client.query('SAVEPOINT borrado');
    await assert.rejects(
      client.query(
        'DELETE FROM financial_reconciliation_findings WHERE id=$1',
        [findingId]
      ),
      (error: any) => error.code === 'P0001'
        && /no se elimina/i.test(String(error.message))
    );
    await client.query('ROLLBACK TO SAVEPOINT borrado');

    // El mismo problema detectado dos veces no duplica el registro.
    await client.query('SAVEPOINT duplicado');
    await assert.rejects(
      client.query(
        `INSERT INTO financial_reconciliation_findings (
           tenant_id,finding_type,severity,operational_date,fingerprint
         ) VALUES ($1,'ALLOCATION_SUM_MISMATCH','CRITICAL',DATE '2026-08-06',$2)`,
        [fixture.tenantId, `ALLOCATION_SUM_MISMATCH:${findingId}`]
      ),
      (error: any) => error.code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT duplicado');
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: una fecha operativa cerrada rechaza operaciones nuevas', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const fixture = await seed(client);
    await client.query(
      `INSERT INTO loan_disbursements (
         tenant_id,loan_id,idempotency_key,request_hash,operational_date,
         disbursed_by,status
       ) VALUES ($1,$2,$3,repeat('a',64),DATE '2026-08-01',$4,'CONFIRMED')`,
      [fixture.tenantId, fixture.loanId, randomUUID(), fixture.ownerId]
    );

    // Antes de cerrar, el pago entra sin problema.
    await client.query('SAVEPOINT antes');
    await insertPayment(client, fixture, {
      amount: 100, receipt: 'REC-ABIERTO', operationalDate: '2026-08-06'
    });
    await client.query('ROLLBACK TO SAVEPOINT antes');

    await client.query(
      `INSERT INTO operational_day_closures (
         tenant_id,operational_date,closed_by,summary
       ) VALUES ($1,DATE '2026-08-06',$2,'{"payments":0}'::jsonb)`,
      [fixture.tenantId, fixture.ownerId]
    );
    assert.equal(
      (await client.query<{ closed: boolean }>(
        'SELECT operational_day_is_closed_067($1, DATE \'2026-08-06\') AS closed',
        [fixture.tenantId]
      )).rows[0]!.closed,
      true
    );

    // Cerrado el día, ni un pago ni un desembolso pueden fecharse ahí.
    await client.query('SAVEPOINT cerrado');
    await assert.rejects(
      insertPayment(client, fixture, {
        amount: 100, receipt: 'REC-CERRADO', operationalDate: '2026-08-06'
      }),
      (error: any) => error.code === 'P0001'
        && /está cerrada/i.test(String(error.message))
    );
    await client.query('ROLLBACK TO SAVEPOINT cerrado');

    await client.query('SAVEPOINT desembolso');
    await assert.rejects(
      client.query(
        `INSERT INTO loan_disbursements (
           tenant_id,loan_id,idempotency_key,request_hash,operational_date,
           disbursed_by,status
         ) VALUES ($1,$2,$3,repeat('b',64),DATE '2026-08-06',$4,'CONFIRMED')`,
        [fixture.tenantId, fixture.loanId, randomUUID(), fixture.ownerId]
      ),
      (error: any) => error.code === 'P0001'
    );
    await client.query('ROLLBACK TO SAVEPOINT desembolso');

    // Otro día sigue abierto: cerrar uno no paraliza la operación.
    await insertPayment(client, fixture, {
      amount: 100, receipt: 'REC-OTRO-DIA', operationalDate: '2026-08-07'
    });

    // Reabrir sin motivo suficiente no se admite.
    await client.query('SAVEPOINT reapertura');
    await assert.rejects(
      client.query(
        `UPDATE operational_day_closures
         SET status='REOPENED', reopened_by=$2,
             reopened_at=CURRENT_TIMESTAMP, reopen_reason='corto'
         WHERE tenant_id=$1 AND operational_date=DATE '2026-08-06'`,
        [fixture.tenantId, fixture.ownerId]
      ),
      (error: any) => error.code === '23514'
    );
    await client.query('ROLLBACK TO SAVEPOINT reapertura');

    await client.query(
      `UPDATE operational_day_closures
       SET status='REOPENED', reopened_by=$2, reopened_at=CURRENT_TIMESTAMP,
           reopen_reason='Ajuste autorizado por la gerencia financiera.'
       WHERE tenant_id=$1 AND operational_date=DATE '2026-08-06'`,
      [fixture.tenantId, fixture.ownerId]
    );
    // Reabierto, el día vuelve a aceptar operaciones.
    await insertPayment(client, fixture, {
      amount: 100, receipt: 'REC-REABIERTO', operationalDate: '2026-08-06'
    });
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: los hallazgos respetan el aislamiento por empresa', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const first = await seed(client);
    await client.query(
      `INSERT INTO financial_reconciliation_findings (
         tenant_id,finding_type,severity,operational_date,fingerprint
       ) VALUES ($1,'PAYMENT_WITHOUT_ALLOCATION','CRITICAL',
                 DATE '2026-08-06','PAYMENT_WITHOUT_ALLOCATION:a')`,
      [first.tenantId]
    );

    const second = await seed(client);
    const foreign = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM financial_reconciliation_findings WHERE tenant_id=$1`,
      [first.tenantId]
    );
    assert.equal(
      foreign.rows[0]!.count, 0,
      'La RLS impide ver los hallazgos de otra empresa.'
    );

    // Y el detector de una empresa nunca alcanza los datos de la otra.
    const detected = await findings(client, second.tenantId);
    assert.ok(
      detected.every((row) => row.findingType === 'DISBURSED_WITHOUT_CONFIRMATION'),
      'El detector solo ve lo de su propia empresa.'
    );
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end();
  }
});
