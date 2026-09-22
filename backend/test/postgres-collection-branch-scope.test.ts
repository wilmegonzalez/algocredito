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

/**
 * El upgrade 042 compartía una sola función entre cinco tablas y decidía
 * dentro con `TG_TABLE_NAME`. PL/pgSQL no evalúa esa condición de forma
 * perezosa: compila la expresión entera contra el rowtype real de `NEW`, así
 * que `NEW.origin_branch_id` rompía toda inserción en las dos tablas que no
 * tienen esa columna. El módulo de cobranza quedaba inutilizable.
 */
test('PostgreSQL: gestiones y promesas heredan la sucursal del préstamo', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 65);

    const suffix = randomUUID().slice(0, 8);
    const tenantId = randomUUID();
    const ownerId = randomUUID();
    const roleId = randomUUID();
    const policyId = randomUUID();
    const clientId = randomUUID();
    const loanId = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Cobranza RD',$2,'DOP','America/Santo_Domingo')`,
      [tenantId, `cobranza-${suffix}`]
    );
    await context(client, tenantId);
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Propietario',$2,$3,'integration-test')`,
      [ownerId, `cobranza-${suffix}`, `cobranza-${suffix}@example.test`]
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
         $1,$2,'Cliente','Cobranza','8095550101','ACTIVE','APPROVED',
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
      [loanId, tenantId, clientId, `PRE-COB-${suffix}`, ownerId, policyId]
    );

    const loanBranch = await client.query<{ servicing: string; origin: string }>(
      `SELECT servicing_branch_id AS servicing, origin_branch_id AS origin
       FROM loans WHERE tenant_id=$1 AND id=$2`,
      [tenantId, loanId]
    );
    const servicingBranchId = loanBranch.rows[0]!.servicing;
    assert.ok(servicingBranchId, 'el préstamo nace con sucursal de servicio.');

    // --- 1. Una gestión de cobranza se registra y hereda la sucursal ------
    await client.query(
      `INSERT INTO collection_actions (
         tenant_id,loan_id,client_id,action_type,outcome,
         operational_date,recorded_by
       ) VALUES ($1,$2,$3,'CALL','Sin respuesta',DATE '2026-08-01',$4)`,
      [tenantId, loanId, clientId, ownerId]
    );
    const action = await client.query<{ branchId: string }>(
      `SELECT servicing_branch_id AS "branchId"
       FROM collection_actions WHERE tenant_id=$1 AND loan_id=$2`,
      [tenantId, loanId]
    );
    assert.equal(action.rowCount, 1, 'la gestión de cobranza se registra.');
    assert.equal(
      action.rows[0]!.branchId, servicingBranchId,
      'la gestión hereda la sucursal que atiende el préstamo.'
    );

    // --- 2. Una promesa de pago, igual --------------------------------
    await client.query(
      `INSERT INTO payment_promises (
         tenant_id,loan_id,client_id,promised_amount,promised_date,
         status,recorded_by
       ) VALUES ($1,$2,$3,500,DATE '2026-08-15','OPEN',$4)`,
      [tenantId, loanId, clientId, ownerId]
    );
    const promise = await client.query<{ branchId: string }>(
      `SELECT servicing_branch_id AS "branchId"
       FROM payment_promises WHERE tenant_id=$1 AND loan_id=$2`,
      [tenantId, loanId]
    );
    assert.equal(promise.rowCount, 1, 'la promesa de pago se registra.');
    assert.equal(promise.rows[0]!.branchId, servicingBranchId);

    // --- 3. Las fotos de cartera conservan además la sucursal de origen ---
    const goalId = randomUUID();
    await client.query(
      `INSERT INTO collection_goals (
         id,tenant_id,name,period_month,currency,metric_type,target_value,
         scope_type,scope_snapshot,starts_on,ends_on,status,created_by,
         updated_by,activated_at
       ) VALUES (
         $1,$2,'Meta agosto',DATE '2026-08-01','DOP','TOTAL_COLLECTED',1000,
         'ORGANIZATION','{}'::jsonb,DATE '2026-08-01',DATE '2026-08-31',
         'ACTIVE',$3,$3,CURRENT_TIMESTAMP
       )`,
      [goalId, tenantId, ownerId]
    );
    await client.query(
      `INSERT INTO collection_goal_portfolio_snapshots (
         tenant_id,goal_id,snapshot_date,loan_id,client_id,currency,
         responsible_user_id,baseline_bucket_code,baseline_days_overdue,
         baseline_principal_balance,baseline_overdue_amount,
         baseline_total_outstanding
       ) VALUES (
         $1,$2,DATE '2026-08-01',$3,$4,'DOP',$5,'CURRENT',0,1000,0,1100
       )`,
      [tenantId, goalId, loanId, clientId, ownerId]
    );
    const snapshot = await client.query<{ servicing: string; origin: string }>(
      `SELECT servicing_branch_id AS servicing, origin_branch_id AS origin
       FROM collection_goal_portfolio_snapshots
       WHERE tenant_id=$1 AND loan_id=$2`,
      [tenantId, loanId]
    );
    assert.equal(snapshot.rows[0]!.servicing, servicingBranchId);
    assert.equal(
      snapshot.rows[0]!.origin, loanBranch.rows[0]!.origin,
      'la foto conserva la sucursal que colocó el préstamo.'
    );

    // --- 4. La sucursal de servicio del préstamo no puede faltar ---------
    // La guardia `loan_child_branch_required_042` es la última red; lo que
    // de verdad garantiza que una gestión siempre tenga sucursal es que el
    // préstamo no pueda quedarse sin la suya.
    const notNull = await client.query<{ nullable: string }>(
      `SELECT is_nullable AS nullable
       FROM information_schema.columns
       WHERE table_name = 'loans' AND column_name = 'servicing_branch_id'`
    );
    assert.equal(notNull.rows[0]!.nullable, 'NO');
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end();
  }
});
