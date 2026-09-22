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

async function setTenant(client: PoolClient, tenantId: string) {
  await client.query(
    'SELECT set_config($1, $2, false)',
    ['app.tenant_id', tenantId]
  );
}

test('PostgreSQL: geolocation validates coordinates, mobile capture and tenant RLS', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 39);
    await assertSchemaIncludes(client, 40);
    await assertSchemaIncludes(client, 92);

    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();
    const ownerB = randomUUID();
    const ownerRoleA = randomUUID();
    const ownerRoleB = randomUUID();
    const membershipA = randomUUID();
    const membershipB = randomUUID();
    const sessionA = randomUUID();
    const customerA = randomUUID();
    const policyA = randomUUID();
    const suffix = randomUUID().slice(0, 8);

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES
         ($1,'Ubicación A',$2,'DOP','America/Santo_Domingo'),
         ($3,'Ubicación B',$4,'USD','UTC')`,
      [tenantA, `geo-a-${suffix}`, tenantB, `geo-b-${suffix}`]
    );
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES
         ($1,'Owner Geo A',$2,$3,'integration-test'),
         ($4,'Owner Geo B',$5,$6,'integration-test')`,
      [
        ownerA, `geo-owner-a-${suffix}`, `geo-owner-a-${suffix}@example.test`,
        ownerB, `geo-owner-b-${suffix}`, `geo-owner-b-${suffix}@example.test`
      ]
    );

    await setTenant(client, tenantA);
    await client.query(
      `INSERT INTO roles
        (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
      [ownerRoleA, tenantA]
    );
    await client.query(
      `INSERT INTO memberships (id,tenant_id,user_id,role,role_id)
       VALUES ($1,$2,$3,'OWNER',$4)`,
      [membershipA, tenantA, ownerA, ownerRoleA]
    );
    await client.query(
      `INSERT INTO tenant_policy_versions (
         id,tenant_id,version,config,config_hash,change_reason,created_by
       ) VALUES (
         $1,$2,1,'{}'::jsonb,repeat('c',64),
         'Política de prueba para geolocalización',$3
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
         $1,$2,'Cliente','Geolocalizado','8095558899','ACTIVE','APPROVED',
         $3,$3,CURRENT_TIMESTAMP,$4,'{}'::jsonb
       )`,
      [customerA, tenantA, ownerA, policyA]
    );
    await client.query(
      `INSERT INTO auth_sessions (
         id,tenant_id,membership_id,user_id,auth_version,expires_at,
         key_thumbprint,public_jwk,refresh_family_id,
         current_refresh_token_hash,refresh_expires_at,dpop_nonce
       ) VALUES (
         $1,$2,$3,$4,1,CURRENT_TIMESTAMP + interval '8 hours',
         repeat('a',64),'{}'::jsonb,$5,repeat('b',64),
         CURRENT_TIMESTAMP + interval '8 hours','test-nonce'
       )`,
      [sessionA, tenantA, membershipA, ownerA, randomUUID()]
    );
    await client.query(
      `INSERT INTO tenant_geolocation_settings (
         tenant_id,is_enabled,purpose,configured_by,configured_at
       ) VALUES (
         $1,true,'Prueba controlada de ubicación',$2,CURRENT_TIMESTAMP
       ) ON CONFLICT (tenant_id) DO UPDATE
         SET is_enabled=true, configured_by=EXCLUDED.configured_by,
             configured_at=EXCLUDED.configured_at`,
      [tenantA, ownerA]
    );

    const inserted = await client.query(
      `INSERT INTO geolocation_records (
         tenant_id,client_id,subject_type,location_type,latitude,longitude,
         accuracy_meters,captured_at,captured_by,auth_session_id,source,
         consent_obtained,consent_basis,consent_at,offline_id,location_label
       ) VALUES (
         $1,$2,'CLIENT','PRIMARY_ADDRESS',18.4861,-69.9312,
         20,CURRENT_TIMESTAMP,$3,$4,'MOBILE_GPS',
         true,'Consentimiento informado',CURRENT_TIMESTAMP,$5,'Casa'
       ) RETURNING id`,
      [tenantA, customerA, ownerA, sessionA, randomUUID()]
    );
    assert.equal(inserted.rowCount, 1);
    const secondHome = await client.query(
      `INSERT INTO geolocation_records (
         tenant_id,client_id,subject_type,location_type,location_label,
         latitude,longitude,accuracy_meters,captured_at,captured_by,
         auth_session_id,source,consent_obtained,consent_basis,consent_at,
         offline_id
       ) VALUES (
         $1,$2,'CLIENT','PRIMARY_ADDRESS','Segunda casa',
         18.5000,-69.9500,25,CURRENT_TIMESTAMP,$3,$4,'MOBILE_GPS',
         true,'Consentimiento informado',CURRENT_TIMESTAMP,$5
       ) RETURNING id`,
      [tenantA, customerA, ownerA, sessionA, randomUUID()]
    );
    assert.equal(secondHome.rowCount, 1);

    await client.query('SAVEPOINT duplicate_location_name');
    await assert.rejects(
      client.query(
        `INSERT INTO geolocation_records (
           tenant_id,client_id,subject_type,location_type,location_label,
           latitude,longitude,accuracy_meters,captured_at,captured_by,
           auth_session_id,source
         ) VALUES (
           $1,$2,'CLIENT','PRIMARY_ADDRESS','casa',
           18.51,-69.96,20,CURRENT_TIMESTAMP,$3,$4,'BROWSER_GEOLOCATION'
         )`,
        [tenantA, customerA, ownerA, sessionA]
      ),
      (error: any) => error?.code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT duplicate_location_name');

    await client.query('SAVEPOINT invalid_coordinates');
    await assert.rejects(
      client.query(
        `INSERT INTO geolocation_records (
           tenant_id,client_id,subject_type,location_type,latitude,longitude,
           accuracy_meters,captured_at,captured_by,auth_session_id,source
         ) VALUES (
           $1,$2,'CLIENT','WORK_ADDRESS',91,-69.9,
           20,CURRENT_TIMESTAMP,$3,$4,'BROWSER_GEOLOCATION'
         )`,
        [tenantA, customerA, ownerA, sessionA]
      ),
      (error: any) => error?.code === '23514'
    );
    await client.query('ROLLBACK TO SAVEPOINT invalid_coordinates');

    const captureId = inserted.rows[0].id as string;
    await client.query('DELETE FROM auth_sessions WHERE id=$1', [sessionA]);
    const retainedCapture = await client.query(
      `SELECT auth_session_id, captured_by, device_description
       FROM geolocation_records
       WHERE tenant_id=$1 AND id=$2`,
      [tenantA, captureId]
    );
    assert.equal(retainedCapture.rowCount, 1);
    assert.equal(retainedCapture.rows[0].auth_session_id, null);
    assert.equal(retainedCapture.rows[0].captured_by, ownerA);

    await setTenant(client, tenantB);
    await client.query(
      `INSERT INTO roles
        (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
      [ownerRoleB, tenantB]
    );
    await client.query(
      `INSERT INTO memberships (id,tenant_id,user_id,role,role_id)
       VALUES ($1,$2,$3,'OWNER',$4)`,
      [membershipB, tenantB, ownerB, ownerRoleB]
    );
    const hidden = await client.query(
      'SELECT id FROM geolocation_records WHERE id=$1',
      [inserted.rows[0].id]
    );
    assert.equal(hidden.rowCount, 0);

    const blockedUpdate = await client.query(
      `UPDATE geolocation_records
       SET verification_status='VERIFIED_IN_PERSON',
           verified_by=$2, verified_at=CURRENT_TIMESTAMP
       WHERE id=$1`,
      [inserted.rows[0].id, ownerB]
    );
    assert.equal(blockedUpdate.rowCount, 0);
    const stillHidden = await client.query(
      'SELECT id FROM geolocation_records WHERE id=$1',
      [inserted.rows[0].id]
    );
    assert.equal(stillHidden.rowCount, 0);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
