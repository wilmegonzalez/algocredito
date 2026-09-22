import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';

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

async function setTenant(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
}

test('PostgreSQL real preserves product snapshots, tenant isolation and idempotency', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  const tenantA = randomUUID();
  const policyA = randomUUID();
  const tenantB = randomUUID();
  const policyB = randomUUID();
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const roleA = randomUUID();
  const roleB = randomUUID();
  const customerA = randomUUID();
  const customerB = randomUUID();
  const productA = randomUUID();
  const productB = randomUUID();
  const loanA = randomUUID();
  const guarantorA = randomUUID();
  const offlineId = randomUUID();
  const reversedOperation = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  try {
    await client.query(
      `INSERT INTO organizations (id, name, slug, currency, timezone)
       VALUES
         ($1, 'Crédito A', $2, 'DOP', 'America/Santo_Domingo'),
         ($3, 'Crédito B', $4, 'USD', 'UTC')`,
      [tenantA, `credit-a-${suffix}`, tenantB, `credit-b-${suffix}`]
    );
    await client.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES
         ($1, 'Owner A', $2, $3, 'integration-test'),
         ($4, 'Owner B', $5, $6, 'integration-test')`,
      [
        ownerA, `credit-a-${suffix}`, `credit-a-${suffix}@example.test`,
        ownerB, `credit-b-${suffix}`, `credit-b-${suffix}@example.test`
      ]
    );

    await setTenant(client, tenantA);
    await client.query(
      `INSERT INTO roles
         (id, tenant_id, code, name, permissions, is_system, is_owner)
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
         id, tenant_id, document_type, document_number,
         first_name, last_name, phone, status, approval_status,
         created_by, reviewed_by, reviewed_at,
         policy_version_id, policy_snapshot
       ) VALUES (
         $1,$2,'CEDULA',$3,'Cliente','A','8095550101',
         'ACTIVE','APPROVED',$4,$4,CURRENT_TIMESTAMP,
         (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb
       )`,
      [customerA, tenantA, `402${suffix.replace(/\D/g, '').padEnd(8, '0')}`, ownerA]
    );
    await client.query(
      `INSERT INTO loan_products (
         id, tenant_id, name, minimum_amount, maximum_amount,
         annual_interest_rate, calculation_method,
         minimum_installments, maximum_installments, allowed_frequencies,
         required_guarantees, created_by, updated_by
       ) VALUES (
         $1,$2,'Producto compartido',1000,100000,20,'FRENCH_AMORTIZATION',
         1,24,ARRAY['MONTHLY']::text[],
         '[{"code":"PERSONAL_GUARANTOR","label":"Fiador","minimum":1,"required":true}]'::jsonb,
         $3,$3
       )`,
      [productA, tenantA, ownerA]
    );
    const productSnapshot = {
      id: productA,
      name: 'Producto compartido',
      version: 1,
      annualInterestRate: 20,
      requiredGuarantees: [
        { code: 'PERSONAL_GUARANTOR', label: 'Fiador', minimum: 1, required: true }
      ]
    };
    await client.query(
      `INSERT INTO loans (
         id, tenant_id, product_id, product_snapshot, calculation_method,
         client_id, loan_number, currency, principal, annual_interest_rate,
         installment_count, frequency, planned_first_payment_date,
         total_interest, total_payable, status, created_by,
         policy_version_id, policy_snapshot
       ) VALUES (
         $1,$2,$3,$4::jsonb,'FRENCH_AMORTIZATION',$5,$6,'DOP',
         10000,20,12,'MONTHLY','2026-08-26',1100,11100,'DRAFT',$7,
         (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb
       )`,
      [
        loanA, tenantA, productA, JSON.stringify(productSnapshot),
        customerA, `PRE-A-${suffix}`, ownerA
      ]
    );
    await client.query(
      `UPDATE loan_products
       SET annual_interest_rate=35, version=version+1
       WHERE tenant_id=$1 AND id=$2`,
      [tenantA, productA]
    );
    const historic = await client.query(
      `SELECT product_snapshot->>'annualInterestRate' AS rate
       FROM loans WHERE tenant_id=$1 AND id=$2`,
      [tenantA, loanA]
    );
    assert.equal(historic.rows[0].rate, '20');

    await client.query(
      `INSERT INTO guarantors (
         id, tenant_id, client_id, first_name, last_name,
         document_type, document_number, phone,
         validation_status, validated_by, validated_at, created_by
       ) VALUES (
         $1,$2,$3,'Fiador','A','CEDULA',$4,'8095550102',
         'VALIDATED',$5,CURRENT_TIMESTAMP,$5
       )`,
      [guarantorA, tenantA, customerA, `001${suffix}`, ownerA]
    );
    await client.query(
      `INSERT INTO loan_guarantors (
         tenant_id,loan_id,guarantor_id,relationship_to_client,
         required_by_product,validation_status,linked_by
       ) VALUES ($1,$2,$3,'Familiar',true,'VALIDATED',$4)`,
      [tenantA, loanA, guarantorA, ownerA]
    );
    const guaranteeCount = await client.query(
      `SELECT COUNT(*)::int AS count
       FROM loan_guarantors
       WHERE tenant_id=$1 AND loan_id=$2
         AND is_active=true AND validation_status='VALIDATED'`,
      [tenantA, loanA]
    );
    assert.equal(guaranteeCount.rows[0].count, 1);

    await client.query(
      `INSERT INTO collection_actions (
         tenant_id,loan_id,client_id,action_type,outcome,
         operational_date,offline_id,recorded_by
       ) VALUES ($1,$2,$3,'CALL','Contacto','2026-07-26',$4,$5)`,
      [tenantA, loanA, customerA, offlineId, ownerA]
    );
    await assert.rejects(
      client.query(
        `INSERT INTO collection_actions (
           tenant_id,loan_id,client_id,action_type,outcome,
           operational_date,offline_id,recorded_by
         ) VALUES ($1,$2,$3,'CALL','Reintento','2026-07-26',$4,$5)`,
        [tenantA, loanA, customerA, offlineId, ownerA]
      ),
      (error: any) => error?.code === '23505'
    );

    await client.query(
      `INSERT INTO financial_reversals (
         tenant_id, operation_type, operation_id, compensating_reference,
         reason, previous_snapshot, resulting_snapshot, reversed_by
       ) VALUES (
         $1,'OTHER',$2,$3,'Corrección controlada',
         '{"status":"CONFIRMED"}'::jsonb,'{"status":"REVERSED"}'::jsonb,$4
       )`,
      [tenantA, reversedOperation, `REV-${suffix}`, ownerA]
    );
    await assert.rejects(
      client.query(
        `INSERT INTO financial_reversals (
           tenant_id,operation_type,operation_id,compensating_reference,
           reason,previous_snapshot,resulting_snapshot,reversed_by
         ) VALUES (
           $1,'OTHER',$2,$3,'Segundo reverso',
           '{}'::jsonb,'{}'::jsonb,$4
         )`,
        [tenantA, reversedOperation, `REV2-${suffix}`, ownerA]
      ),
      (error: any) => error?.code === '23505'
    );

    await setTenant(client, tenantB);
    await client.query(
      `INSERT INTO roles
         (id, tenant_id, code, name, permissions, is_system, is_owner)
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
       ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),'Prueba',$3)`,
      [policyB, tenantB, ownerB]
    );
    await client.query(
      `UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1`,
      [tenantB, policyB]
    );
    await client.query(
      `INSERT INTO clients (
         id, tenant_id, document_type, document_number,
         first_name, last_name, phone, status, approval_status,
         created_by, reviewed_by, reviewed_at,
         policy_version_id, policy_snapshot
       ) VALUES (
         $1,$2,'CEDULA',$3,'Cliente','B','8095550199',
         'ACTIVE','APPROVED',$4,$4,CURRENT_TIMESTAMP,
         (SELECT current_policy_version_id FROM organizations WHERE id=$2), '{}'::jsonb
       )`,
      [customerB, tenantB, `403${suffix}`, ownerB]
    );
    await client.query(
      `INSERT INTO loan_products (
         id, tenant_id, name, minimum_amount, maximum_amount,
         annual_interest_rate, calculation_method,
         minimum_installments, maximum_installments, allowed_frequencies,
         created_by, updated_by
       ) VALUES (
         $1,$2,'Producto compartido',500,50000,10,'FLAT_INTEREST',
         1,12,ARRAY['WEEKLY']::text[],$3,$3
       )`,
      [productB, tenantB, ownerB]
    );
    const hidden = await client.query(
      `SELECT id FROM loan_products WHERE tenant_id=$1 AND id=$2`,
      [tenantA, productA]
    );
    assert.equal(hidden.rowCount, 0);
    const own = await client.query(
      `SELECT annual_interest_rate::float AS rate
       FROM loan_products WHERE tenant_id=$1 AND id=$2`,
      [tenantB, productB]
    );
    assert.equal(own.rows[0].rate, 10);
  } finally {
    await setTenant(client, tenantA).catch(() => undefined);
    await client.query('DELETE FROM organizations WHERE id=$1', [tenantA])
      .catch(() => undefined);
    await setTenant(client, tenantB).catch(() => undefined);
    await client.query('DELETE FROM organizations WHERE id=$1', [tenantB])
      .catch(() => undefined);
    await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [
      [ownerA, ownerB]
    ]).catch(() => undefined);
    client.release();
    await pool.end();
  }
});
