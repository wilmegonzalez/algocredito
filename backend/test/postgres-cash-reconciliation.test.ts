import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as cash from '../src/modules/cash/cash.repository.js';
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

async function context(
  client: PoolClient,
  tenantId: string,
  all = true
) {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, false),
            set_config('app.branch_scope_enabled', 'true', false),
            set_config('app.branch_all', $2, false),
            set_config('app.branch_ids', '', false)`,
    [tenantId, all ? 'true' : 'false']
  );
}

test('PostgreSQL: caja, conciliación, idempotencia y aislamiento', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 48);
    await assertSchemaIncludes(client, 49);
    await assertSchemaIncludes(client, 50);
    await assertSchemaIncludes(client, 51);

    const suffix = randomUUID().slice(0, 8);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();
    const reviewerA = randomUUID();
    const ownerRoleA = randomUUID();
    const reviewerRoleA = randomUUID();
    const policyA = randomUUID();
    const clientA = randomUUID();
    const loanA = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES
       ($1,'Caja A',$2,'DOP','America/Santo_Domingo'),
       ($3,'Caja B',$4,'USD','America/Santo_Domingo')`,
      [
        tenantA, `cash-a-${suffix}`,
        tenantB, `cash-b-${suffix}`
      ]
    );
    await context(client, tenantA);
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES
       ($1,'Owner Caja A',$2,$3,'integration-test'),
       ($4,'Revisor Caja A',$5,$6,'integration-test')`,
      [
        ownerA, `cash-owner-a-${suffix}`, `cash-owner-a-${suffix}@example.test`,
        reviewerA, `cash-reviewer-a-${suffix}`,
        `cash-reviewer-a-${suffix}@example.test`
      ]
    );
    await client.query(
      `INSERT INTO roles (
         id,tenant_id,code,name,permissions,is_system,is_owner
       ) VALUES
       ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
       ($3,$2,'ADMIN','Administrador',
         ARRAY['cash.view','cash.sessions.review','cash.sessions.approve']::text[],
         true,false)`,
      [ownerRoleA, tenantA, reviewerRoleA]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES
       ($1,$2,'OWNER',$3),
       ($1,$4,'ADMIN',$5)`,
      [
        tenantA, ownerA, ownerRoleA, reviewerA, reviewerRoleA
      ]
    );
    await client.query(
      `INSERT INTO tenant_policy_versions (
         id,tenant_id,version,config,config_hash,is_current,
         change_reason,created_by
       ) VALUES (
         $1,$2,1,'{}'::jsonb,repeat('0',64),true,
         'Prueba de caja',$3
       )`,
      [policyA, tenantA, ownerA]
    );
    await client.query(
      'UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1',
      [tenantA, policyA]
    );

    const branchResult = await client.query(
      `SELECT id FROM branches
       WHERE tenant_id=$1 AND is_main=true AND status='ACTIVE'`,
      [tenantA]
    );
    assert.equal(branchResult.rowCount, 1);
    const branchA = branchResult.rows[0].id as string;
    const registerResult = await client.query(
      `SELECT id FROM cash_registers
       WHERE tenant_id=$1 AND branch_id=$2 AND is_default=true`,
      [tenantA, branchA]
    );
    assert.equal(registerResult.rowCount, 1);
    const registerA = registerResult.rows[0].id as string;

    const sessionKey = randomUUID();
    const session = await cash.openSession(client, {
      tenantId: tenantA,
      branchId: branchA,
      registerId: registerA,
      actorId: ownerA,
      responsibleUserId: ownerA,
      currency: 'DOP',
      operationalDate: '2026-07-31',
      openingAmount: 100,
      idempotencyKey: sessionKey,
      sessionCode: `CAJ-TEST-${randomUUID().slice(0, 8).toUpperCase()}`
    });
    const replay = await cash.openSession(client, {
      tenantId: tenantA,
      branchId: branchA,
      registerId: registerA,
      actorId: ownerA,
      responsibleUserId: ownerA,
      currency: 'DOP',
      operationalDate: '2026-07-31',
      openingAmount: 100,
      idempotencyKey: sessionKey,
      sessionCode: `CAJ-TEST-${randomUUID().slice(0, 8).toUpperCase()}`
    });
    assert.equal(replay.id, session.id, 'La reapertura idempotente no duplica.');
    const storedSession = await cash.sessionById(
      client, tenantA, session.id, true
    );
    assert.equal(
      storedSession.operational_date,
      '2026-07-31',
      'DATE debe llegar al servicio como fecha calendario, no como Date de JS.'
    );

    await client.query('SAVEPOINT duplicate_session');
    await assert.rejects(
      cash.openSession(client, {
        tenantId: tenantA,
        branchId: branchA,
        registerId: registerA,
        actorId: ownerA,
        responsibleUserId: ownerA,
        currency: 'DOP',
        operationalDate: '2026-07-31',
        openingAmount: 0,
        idempotencyKey: randomUUID(),
        sessionCode: `CAJ-TEST-${randomUUID().slice(0, 8).toUpperCase()}`
      }),
      (cause: any) => cause.code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT duplicate_session');

    await client.query(
      `INSERT INTO clients (
         id,tenant_id,first_name,last_name,phone,status,approval_status,
         created_by,reviewed_by,reviewed_at,policy_version_id,policy_snapshot
       ) VALUES (
         $1,$2,'Cliente','Caja','8095552000','ACTIVE','APPROVED',
         $3,$3,CURRENT_TIMESTAMP,$4,'{}'::jsonb
       )`,
      [clientA, tenantA, ownerA, policyA]
    );
    await client.query(
      `INSERT INTO loans (
         id,tenant_id,client_id,loan_number,currency,principal,
         annual_interest_rate,installment_count,frequency,
         planned_first_payment_date,total_interest,total_payable,status,
         created_by,product_snapshot,policy_version_id,policy_snapshot
       ) VALUES (
         $1,$2,$3,$4,'DOP',1000,12,2,'MONTHLY','2026-08-31',
         100,1100,'DISBURSED',$5,'{}'::jsonb,$6,'{}'::jsonb
       )`,
      [loanA, tenantA, clientA, `PRE-CASH-${suffix}`, ownerA, policyA]
    );
    const paymentA = randomUUID();
    const paymentVoided = randomUUID();
    await client.query(
      `INSERT INTO payments (
         id,tenant_id,loan_id,receipt_number,amount,payment_date,method,
         received_by,payment_type,currency,status,classification,
         operational_date,balance_before,balance_after,recorded_by,
         collected_by,collector_is_recorder,collection_branch_id,
         collection_branch_source,cash_session_id,cash_register_id,
         payment_channel,cash_link_status,synchronized_at,
         voided_at,voided_by,void_reason
       ) VALUES
       ($1,$2,$3,$4,250,'2026-07-31T14:00:00Z','CASH',
        $5,'INSTALLMENT','DOP','CONFIRMED','INSTALLMENT_REGULAR',
        '2026-07-31',1100,850,$5,$5,true,$6,'EXPLICIT',
        $7,$8,'IN_PERSON','SESSION_LINKED',CURRENT_TIMESTAMP,
        NULL,NULL,NULL),
       ($9,$2,$3,$10,40,'2026-07-31T14:10:00Z','CASH',
        $5,'INSTALLMENT','DOP','VOIDED','INSTALLMENT_REGULAR',
        '2026-07-31',850,810,$5,$5,true,$6,'EXPLICIT',
        $7,$8,'IN_PERSON','SESSION_LINKED',CURRENT_TIMESTAMP,
        CURRENT_TIMESTAMP,$5,'Pago anulado para prueba')`,
      [
        paymentA, tenantA, loanA, `REC-CASH-${suffix}-1`, ownerA, branchA,
        session.id, registerA, paymentVoided, `REC-CASH-${suffix}-2`
      ]
    );
    await cash.createMovement(client, {
      tenantId: tenantA,
      branchId: branchA,
      sessionId: session.id,
      movementType: 'ADDITIONAL_FUND',
      direction: 'INFLOW',
      category: 'Fondo adicional',
      amount: 25,
      currency: 'DOP',
      operationalDate: '2026-07-31',
      reason: 'Fondo autorizado para prueba',
      evidenceUrls: [],
      actorId: ownerA,
      idempotencyKey: randomUUID()
    });
    const expense = await cash.createMovement(client, {
      tenantId: tenantA,
      branchId: branchA,
      sessionId: session.id,
      movementType: 'AUTHORIZED_EXPENSE',
      direction: 'OUTFLOW',
      category: 'Gasto',
      amount: 10,
      currency: 'DOP',
      operationalDate: '2026-07-31',
      reason: 'Gasto autorizado para prueba',
      evidenceUrls: [],
      actorId: ownerA,
      idempotencyKey: randomUUID()
    });

    let summary = await cash.sessionSummary(client, tenantA, session.id);
    const cashLine = summary.find((line: any) => line.code === 'CASH');
    assert.equal(cashLine.expectedAmount, '365.00');
    assert.equal(cashLine.paymentCount, 1, 'Un pago revertido no cuenta.');
    await cash.reverseMovement(client, {
      tenantId: tenantA,
      movementId: expense.id,
      actorId: ownerA,
      reason: 'Reversión controlada del gasto'
    });
    summary = await cash.sessionSummary(client, tenantA, session.id);
    assert.equal(
      summary.find((line: any) => line.code === 'CASH').expectedAmount,
      '375.00'
    );

    const closure = await cash.createClosure(client, {
      tenantId: tenantA,
      branchId: branchA,
      sessionId: session.id,
      actorId: ownerA,
      expectedTotal: '375.00',
      declaredTotal: '370.00',
      differenceTotal: '-5.00',
      paymentCount: 1,
      snapshot: {
        operationalDate: '2026-07-31',
        responsibleUserId: ownerA,
        observations: 'Cierre con faltante controlado'
      },
      lines: [{
        method: 'CASH',
        expectedAmount: '375.00',
        declaredAmount: '370.00',
        differenceAmount: '-5.00',
        reconciliationAmount: '5.00',
        reference: null,
        evidenceUrls: [],
        status: 'SHORTAGE'
      }]
    });
    assert.equal(await cash.pendingDifferences(client, tenantA, closure.id), 1);
    await cash.markUnderReview(client, {
      tenantId: tenantA,
      sessionId: session.id,
      closureId: closure.id,
      actorId: reviewerA,
      reason: 'Revisión independiente de caja'
    });
    await cash.resolveDifferencesAsException(client, {
      tenantId: tenantA,
      closureId: closure.id,
      actorId: reviewerA,
      reason: 'Excepción aprobada por prueba'
    });
    const approved = await cash.decideClosure(client, {
      tenantId: tenantA,
      sessionId: session.id,
      closureId: closure.id,
      actorId: reviewerA,
      decision: 'APPROVE',
      reason: 'Cierre aprobado con excepción'
    });
    assert.equal(approved.status, 'APPROVED');
    const closed = await cash.closeSession(client, {
      tenantId: tenantA,
      sessionId: session.id,
      reason: 'Cierre definitivo de prueba'
    });
    assert.equal(closed.status, 'CLOSED');

    const ownerDirectSession = await cash.openSession(client, {
      tenantId: tenantA,
      branchId: branchA,
      registerId: registerA,
      actorId: ownerA,
      responsibleUserId: ownerA,
      currency: 'DOP',
      operationalDate: '2026-07-31',
      openingAmount: 0,
      idempotencyKey: randomUUID(),
      sessionCode: `CAJ-TEST-${randomUUID().slice(0, 8).toUpperCase()}`
    });
    const ownerDirectClosure = await cash.createClosure(client, {
      tenantId: tenantA,
      branchId: branchA,
      sessionId: ownerDirectSession.id,
      actorId: ownerA,
      expectedTotal: '0.00',
      declaredTotal: '0.00',
      differenceTotal: '0.00',
      paymentCount: 0,
      snapshot: {
        operationalDate: '2026-07-31',
        responsibleUserId: ownerA,
        observations: 'Cierre directo del propietario'
      },
      lines: [{
        method: 'CASH',
        expectedAmount: '0.00',
        declaredAmount: '0.00',
        differenceAmount: '0.00',
        reconciliationAmount: '0.00',
        reference: null,
        evidenceUrls: [],
        status: 'BALANCED'
      }]
    });
    const ownerDirectClosed = await cash.closeOwnerSession(client, {
      tenantId: tenantA,
      sessionId: ownerDirectSession.id,
      closureId: ownerDirectClosure.id,
      reason: 'Cierre directo de propietario para prueba'
    });
    assert.equal(ownerDirectClosed.status, 'CLOSED');
    const directClosureState = await client.query(
      `SELECT status, reviewed_by
       FROM cash_session_closures
       WHERE tenant_id = $1 AND id = $2`,
      [tenantA, ownerDirectClosure.id]
    );
    assert.equal(directClosureState.rows[0].status, 'CLOSED_DIRECT');
    assert.equal(directClosureState.rows[0].reviewed_by, null);

    const daily = await cash.dailySummary(client, {
      tenantId: tenantA,
      branchId: branchA,
      operationalDate: '2026-07-31'
    });
    assert.equal(daily[0].total, '250.00');
    assert.equal(daily[0].paymentCount, 1);
    const breakdown = await cash.dailyBreakdown(client, {
      tenantId: tenantA,
      branchId: branchA,
      operationalDate: '2026-07-31'
    });
    assert.equal(
      breakdown.find((row: any) => row.dimension === 'USER')?.name,
      'Owner Caja A'
    );
    assert.equal(
      breakdown.find((row: any) => row.dimension === 'METHOD')?.total,
      '250.00'
    );

    const adjustmentA = await cash.createPostClosureAdjustment(client, {
      tenantId: tenantA,
      branchId: branchA,
      sessionId: session.id,
      paymentId: paymentA,
      type: 'PAYMENT_REVERSAL',
      direction: 'OUTFLOW',
      amount: '250.00',
      currency: 'DOP',
      operationalDate: '2026-07-31',
      reason: 'Reversión posterior al cierre'
    });
    const adjustmentReplay = await cash.createPostClosureAdjustment(client, {
      tenantId: tenantA,
      branchId: branchA,
      sessionId: session.id,
      paymentId: paymentA,
      type: 'PAYMENT_REVERSAL',
      direction: 'OUTFLOW',
      amount: '250.00',
      currency: 'DOP',
      operationalDate: '2026-07-31',
      reason: 'Reversión posterior al cierre'
    });
    assert.equal(adjustmentReplay.id, adjustmentA.id);

    await context(client, tenantB);
    assert.equal(
      (await client.query(
        'SELECT id FROM cash_sessions WHERE id=$1',
        [session.id]
      )).rowCount,
      0,
      'RLS no expone jornadas de otro tenant.'
    );
    assert.equal(
      (await client.query(
        'SELECT id FROM cash_registers WHERE tenant_id=$1',
        [tenantB]
      )).rowCount,
      1,
      'Cada tenant recibe su caja principal independiente.'
    );
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
