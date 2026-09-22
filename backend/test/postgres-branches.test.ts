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

async function context(
  client: PoolClient,
  tenantId: string,
  options: { all?: boolean; branchIds?: string[] } = {}
) {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, false),
            set_config('app.branch_scope_enabled', 'true', false),
            set_config('app.branch_all', $2, false),
            set_config('app.branch_ids', $3, false)`,
    [
      tenantId,
      options.all ? 'true' : 'false',
      (options.branchIds ?? []).join(',')
    ]
  );
}

test('PostgreSQL: sucursales, backfill, alcance y aislamiento', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 47);

    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();
    const ownerB = randomUUID();
    const collectorA = randomUUID();
    const ownerRoleA = randomUUID();
    const ownerRoleB = randomUUID();
    const collectorRoleA = randomUUID();
    const policyA = randomUUID();
    const policyB = randomUUID();
    const clientA = randomUUID();
    const loanA = randomUUID();
    const suffix = randomUUID().slice(0, 8);

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Sucursales A',$2,'DOP','America/Santo_Domingo')`,
      [tenantA, `branches-a-${suffix}`]
    );
    await context(client, tenantA, { all: true });
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Owner A',$2,$3,'integration-test'),
              ($4,'Cobrador A',$5,$6,'integration-test')`,
      [
        ownerA, `branch-owner-a-${suffix}`, `branch-owner-a-${suffix}@example.test`,
        collectorA, `branch-collector-a-${suffix}`,
        `branch-collector-a-${suffix}@example.test`
      ]
    );
    await client.query(
      `INSERT INTO roles (
         id,tenant_id,code,name,permissions,is_system,is_owner
       ) VALUES
       ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
       ($3,$2,'COLLECTOR','Cobrador',
        ARRAY['branches.view','clients.view','loans.view']::text[],true,false)`,
      [ownerRoleA, tenantA, collectorRoleA]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'OWNER',$3),($1,$4,'COLLECTOR',$5)`,
      [tenantA, ownerA, ownerRoleA, collectorA, collectorRoleA]
    );
    await client.query(
      `INSERT INTO tenant_policy_versions (
         id,tenant_id,version,config,config_hash,is_current,
         change_reason,created_by
       ) VALUES (
         $1,$2,1,'{}'::jsonb,repeat('0',64),true,
         'Política de prueba de sucursales',$3
       )`,
      [policyA, tenantA, ownerA]
    );
    await client.query(
      'UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1',
      [tenantA, policyA]
    );

    const mainAResult = await client.query(
      `SELECT id FROM branches
       WHERE tenant_id=$1 AND is_main=true AND status='ACTIVE'`,
      [tenantA]
    );
    assert.equal(mainAResult.rowCount, 1);
    const mainA = mainAResult.rows[0].id as string;
    const northAResult = await client.query(
      `INSERT INTO branches (
         tenant_id,code,name,status,is_main,timezone,created_by
       ) VALUES ($1,'NORTE','Sucursal Norte','ACTIVE',false,
                 'America/Santo_Domingo',$2)
       RETURNING id`,
      [tenantA, ownerA]
    );
    const northA = northAResult.rows[0].id as string;

    await client.query('SAVEPOINT branch_duplicate');
    await assert.rejects(
      client.query(
        `INSERT INTO branches (
           tenant_id,code,name,status,is_main,timezone,created_by
         ) VALUES ($1,'NORTE','Duplicada','ACTIVE',false,
                   'America/Santo_Domingo',$2)`,
        [tenantA, ownerA]
      ),
      (cause: any) => cause.code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT branch_duplicate');

    await client.query(
      `INSERT INTO clients (
         id,tenant_id,first_name,last_name,phone,status,approval_status,
         created_by,reviewed_by,reviewed_at,policy_version_id,policy_snapshot
       ) VALUES (
         $1,$2,'Cliente','Sucursal','8095551000','ACTIVE','APPROVED',
         $3,$3,CURRENT_TIMESTAMP,$4,'{}'::jsonb
       )`,
      [clientA, tenantA, ownerA, policyA]
    );
    const clientBranches = await client.query(
      `SELECT origin_branch_id, servicing_branch_id
       FROM clients WHERE tenant_id=$1 AND id=$2`,
      [tenantA, clientA]
    );
    assert.equal(clientBranches.rows[0].origin_branch_id, mainA);
    assert.equal(clientBranches.rows[0].servicing_branch_id, mainA);

    await client.query(
      `INSERT INTO loans (
         id,tenant_id,client_id,loan_number,currency,principal,
         annual_interest_rate,installment_count,frequency,
         planned_first_payment_date,total_interest,total_payable,status,
         created_by,product_snapshot,policy_version_id,policy_snapshot
       ) VALUES (
         $1,$2,$3,$4,'DOP',1000,12,2,'MONTHLY',CURRENT_DATE,
         100,1100,'DRAFT',$5,'{}'::jsonb,$6,'{}'::jsonb
       )`,
      [loanA, tenantA, clientA, `PRE-BR-${suffix}`, ownerA, policyA]
    );
    const loanBranches = await client.query(
      `SELECT origin_branch_id, servicing_branch_id
       FROM loans WHERE tenant_id=$1 AND id=$2`,
      [tenantA, loanA]
    );
    assert.equal(loanBranches.rows[0].origin_branch_id, mainA);
    assert.equal(loanBranches.rows[0].servicing_branch_id, mainA);

    await client.query(
      `INSERT INTO client_branch_transfers (
         tenant_id,client_id,previous_branch_id,new_branch_id,
         effective_date,reason,transferred_by
       ) VALUES ($1,$2,$3,$4,CURRENT_DATE,
                 'Transferencia de integración',$5)`,
      [tenantA, clientA, mainA, northA, ownerA]
    );
    await client.query(
      `UPDATE clients SET servicing_branch_id=$3
       WHERE tenant_id=$1 AND id=$2`,
      [tenantA, clientA, northA]
    );

    await context(client, tenantA, { branchIds: [mainA] });
    const hidden = await client.query(
      'SELECT id FROM clients WHERE tenant_id=$1 AND id=$2',
      [tenantA, clientA]
    );
    assert.equal(hidden.rowCount, 0, 'La sucursal no autorizada debe quedar oculta.');

    await context(client, tenantA, { branchIds: [northA] });
    const visible = await client.query(
      'SELECT id FROM clients WHERE tenant_id=$1 AND id=$2',
      [tenantA, clientA]
    );
    assert.equal(visible.rowCount, 1);

    // Crear una empresa dispara `seed_cash_for_organization_048`, que le
    // siembra su sucursal principal y su caja. Con el contexto todavía
    // restringido a una sucursal de otro tenant, la RLS restrictiva bloquea
    // esa caja: el alcance debe abrirse ANTES de insertar la empresa.
    await context(client, tenantB, { all: true });
    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Sucursales B',$2,'USD','UTC')`,
      [tenantB, `branches-b-${suffix}`]
    );
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Owner B',$2,$3,'integration-test')`,
      [ownerB, `branch-owner-b-${suffix}`, `branch-owner-b-${suffix}@example.test`]
    );
    await client.query(
      `INSERT INTO roles (
         id,tenant_id,code,name,permissions,is_system,is_owner
       ) VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
      [ownerRoleB, tenantB]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'OWNER',$3)`,
      [tenantB, ownerB, ownerRoleB]
    );
    await client.query(
      `INSERT INTO tenant_policy_versions (
         id,tenant_id,version,config,config_hash,is_current,
         change_reason,created_by
       ) VALUES (
         $1,$2,1,'{}'::jsonb,repeat('0',64),true,
         'Política de prueba de sucursales',$3
       )`,
      [policyB, tenantB, ownerB]
    );
    await client.query(
      'UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1',
      [tenantB, policyB]
    );
    const mainBResult = await client.query(
      'SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true',
      [tenantB]
    );
    assert.equal(mainBResult.rowCount, 1);
    await client.query(
      `INSERT INTO branches (
         tenant_id,code,name,status,is_main,timezone,created_by
       ) VALUES ($1,'NORTE','Sucursal Norte B','ACTIVE',false,'UTC',$2)`,
      [tenantB, ownerB]
    );

    await client.query('SAVEPOINT cross_tenant_branch');
    await assert.rejects(
      client.query(
        `INSERT INTO clients (
           tenant_id,first_name,last_name,phone,status,approval_status,
           origin_branch_id,servicing_branch_id,created_by,
           policy_version_id,policy_snapshot
         ) VALUES (
           $1,'Cruce','Inválido','8090000000','ACTIVE','APPROVED',
           $2,$2,$3,$4,'{}'::jsonb
         )`,
        [tenantB, northA, ownerB, policyB]
      ),
      (cause: any) => cause.code === '23503'
    );
    await client.query('ROLLBACK TO SAVEPOINT cross_tenant_branch');

    await context(client, tenantA, { all: true });
    const assignments = await client.query(
      `SELECT COUNT(*)::int AS count
       FROM user_branch_assignments
       WHERE tenant_id=$1 AND branch_id=$2 AND revoked_at IS NULL`,
      [tenantA, mainA]
    );
    assert.equal(assignments.rows[0].count, 2);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
