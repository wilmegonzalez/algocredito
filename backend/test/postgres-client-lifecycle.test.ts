import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import pg, { type PoolClient } from 'pg';
import {
  getClientLifecycle,
  postClientAnonymize,
  postClientArchive,
  postClientPurge,
  postClientRestore
} from '../src/modules/customers/client-lifecycle.service.js';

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

function requestFor(input: {
  tenantId: string;
  userId: string;
  membershipId: string;
  roleId: string;
  clientId: string;
  body?: Record<string, unknown>;
}): Request {
  return {
    params: { id: input.clientId },
    body: input.body ?? {},
    auth: {
      userId: input.userId,
      tenantId: input.tenantId,
      membershipId: input.membershipId,
      sessionId: randomUUID(),
      role: 'OWNER',
      roleId: input.roleId,
      roleCode: 'OWNER',
      roleName: 'Propietario',
      permissions: ['*'],
      authVersion: 1,
      requiresPasswordChange: false,
      username: 'lifecycle-owner',
      email: 'lifecycle-owner@example.test',
      sessionDurationMinutes: 240,
      cnf: { jkt: 'postgres-lifecycle' }
    }
  } as unknown as Request;
}

async function invoke(
  handler: typeof getClientLifecycle,
  req: Request
): Promise<{ status: number; body: any }> {
  let status = 200;
  let body: any;
  let nextError: unknown;
  const response = {
    status(value: number) {
      status = value;
      return this;
    },
    json(value: unknown) {
      body = value;
      return this;
    }
  } as unknown as Response;
  await handler(req, response, (error?: unknown) => {
    nextError = error;
  });
  if (nextError) throw nextError;
  return { status, body };
}

test('PostgreSQL real enforces rejected client lifecycle and tenant isolation', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 8 });
  const setup = await pool.connect();
  const suffix = randomUUID().slice(0, 8);
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  const roleA = randomUUID();
  const roleB = randomUUID();
  const membershipA = randomUUID();
  const membershipB = randomUUID();
  const policyA = randomUUID();
  const policyB = randomUUID();
  const archiveClient = randomUUID();
  const documentClient = randomUUID();
  const anonymizeClient = randomUUID();
  const purgeClient = randomUUID();
  const concurrentClient = randomUUID();
  const password = `Strong-${suffix}-Password!`;
  const passwordHash = await bcrypt.hash(password, 12);
  const clientIds = [
    archiveClient,
    documentClient,
    anonymizeClient,
    purgeClient,
    concurrentClient
  ];
  try {
    await setup.query(
      `INSERT INTO organizations (
         id,name,slug,currency,timezone,rejected_client_retention_days
       ) VALUES
         ($1,'Lifecycle A',$2,'DOP','America/Santo_Domingo',0),
         ($3,'Lifecycle B',$4,'DOP','America/Santo_Domingo',0)`,
      [tenantA, `lifecycle-a-${suffix}`, tenantB, `lifecycle-b-${suffix}`]
    );
    await setup.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES
         ($1,'Owner A',$2,$3,$4),
         ($5,'Owner B',$6,$7,$4)`,
      [
        userA,
        `lifecycle-a-${suffix}`,
        `lifecycle-a-${suffix}@example.test`,
        passwordHash,
        userB,
        `lifecycle-b-${suffix}`,
        `lifecycle-b-${suffix}@example.test`
      ]
    );
    await setTenant(setup, tenantA);
    await setup.query(
      `INSERT INTO roles (
         id,tenant_id,code,name,permissions,is_system,is_owner
       ) VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
      [roleA, tenantA]
    );
    await setup.query(
      `INSERT INTO memberships (id,tenant_id,user_id,role,role_id)
       VALUES ($1,$2,$3,'OWNER',$4)`,
      [membershipA, tenantA, userA, roleA]
    );
    await setup.query(
      `INSERT INTO tenant_policy_versions (
         id,tenant_id,version,config,config_hash,is_current,change_reason
       ) VALUES ($1,$2,1,'{}'::jsonb,repeat('a',64),true,'Prueba')`,
      [policyA, tenantA]
    );
    await setup.query(
      `UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1`,
      [tenantA, policyA]
    );
    await setup.query(
      `INSERT INTO clients (
         id,tenant_id,first_name,last_name,phone,email,status,
         approval_status,created_by,reviewed_by,reviewed_at,
         policy_version_id,policy_snapshot
       )
       SELECT item,$1,'Cliente','Prueba','8095550101',
              item::text || '@example.test','INACTIVE','REJECTED',
              $2,$2,CURRENT_TIMESTAMP,$3,'{}'::jsonb
       FROM unnest($4::uuid[]) item`,
      [tenantA, userA, policyA, clientIds]
    );

    await setTenant(setup, tenantB);
    await setup.query(
      `INSERT INTO roles (
         id,tenant_id,code,name,permissions,is_system,is_owner
       ) VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
      [roleB, tenantB]
    );
    await setup.query(
      `INSERT INTO memberships (id,tenant_id,user_id,role,role_id)
       VALUES ($1,$2,$3,'OWNER',$4)`,
      [membershipB, tenantB, userB, roleB]
    );
    await setup.query(
      `INSERT INTO tenant_policy_versions (
         id,tenant_id,version,config,config_hash,is_current,change_reason
       ) VALUES ($1,$2,1,'{}'::jsonb,repeat('b',64),true,'Prueba')`,
      [policyB, tenantB]
    );
    await setup.query(
      `UPDATE organizations SET current_policy_version_id=$2 WHERE id=$1`,
      [tenantB, policyB]
    );

    await assert.rejects(invoke(
      getClientLifecycle,
      requestFor({
        tenantId: tenantB,
        userId: userB,
        membershipId: membershipB,
        roleId: roleB,
        clientId: archiveClient
      })
    ), { status: 404, code: 'CLIENT_NOT_FOUND' });

    const archived = await invoke(
      postClientArchive,
      requestFor({
        tenantId: tenantA,
        userId: userA,
        membershipId: membershipA,
        roleId: roleA,
        clientId: archiveClient,
        body: { reason: 'Registro rechazado fuera de operación.' }
      })
    );
    assert.equal(archived.status, 200);
    const restored = await invoke(
      postClientRestore,
      requestFor({
        tenantId: tenantA,
        userId: userA,
        membershipId: membershipA,
        roleId: roleA,
        clientId: archiveClient,
        body: { reason: 'Debe volver a revisión operativa.' }
      })
    );
    assert.equal(restored.status, 200);

    await setTenant(setup, tenantA);
    const storedFile = randomUUID();
    await setup.query(
      `INSERT INTO stored_files (
         id,tenant_id,storage_key,original_name,mime_type,extension,
         byte_size,sha256,malware_scan_status,created_by
       ) VALUES (
         $1,$2,$3,'documento.pdf','application/pdf','pdf',
         10,repeat('c',64),'SKIPPED_DEVELOPMENT',$4
       )`,
      [storedFile, tenantA, `tests/${suffix}/${storedFile}.pdf`, userA]
    );
    await setup.query(
      `INSERT INTO client_identity_documents (
         tenant_id,client_id,file_id,document_type,side,version,created_by
       ) VALUES ($1,$2,$3,'CEDULA','FRONT',1,$4)`,
      [tenantA, documentClient, storedFile, userA]
    );
    const blocked = await invoke(
      postClientPurge,
      requestFor({
        tenantId: tenantA,
        userId: userA,
        membershipId: membershipA,
        roleId: roleA,
        clientId: documentClient,
        body: {
          reason: 'Registro de prueba con documento relacionado.',
          currentPassword: password,
          confirmation: 'ELIMINAR DEFINITIVAMENTE'
        }
      })
    );
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.reasons.join(' '), /documentos de identidad/);

    const anonymized = await invoke(
      postClientAnonymize,
      requestFor({
        tenantId: tenantA,
        userId: userA,
        membershipId: membershipA,
        roleId: roleA,
        clientId: anonymizeClient,
        body: {
          reason: 'Registro creado por error sin operación asociada.',
          currentPassword: password,
          confirmation: 'ANONIMIZAR'
        }
      })
    );
    assert.equal(anonymized.status, 200);
    await setTenant(setup, tenantA);
    const scrubbed = await setup.query(
      `SELECT document_number,email,address,notes,is_anonymized
       FROM clients WHERE tenant_id=$1 AND id=$2`,
      [tenantA, anonymizeClient]
    );
    assert.equal(scrubbed.rows[0].document_number, null);
    assert.equal(scrubbed.rows[0].email, null);
    assert.equal(scrubbed.rows[0].address, null);
    assert.equal(scrubbed.rows[0].notes, null);
    assert.equal(scrubbed.rows[0].is_anonymized, true);

    const purged = await invoke(
      postClientPurge,
      requestFor({
        tenantId: tenantA,
        userId: userA,
        membershipId: membershipA,
        roleId: roleA,
        clientId: purgeClient,
        body: {
          reason: 'Registro duplicado sin relación operativa.',
          currentPassword: password,
          confirmation: 'ELIMINAR DEFINITIVAMENTE'
        }
      })
    );
    assert.equal(purged.status, 200);
    await setTenant(setup, tenantA);
    const gone = await setup.query(
      `SELECT 1 FROM clients WHERE tenant_id=$1 AND id=$2`,
      [tenantA, purgeClient]
    );
    assert.equal(gone.rowCount, 0);

    const concurrentRequest = () => requestFor({
      tenantId: tenantA,
      userId: userA,
      membershipId: membershipA,
      roleId: roleA,
      clientId: concurrentClient,
      body: {
        reason: 'Prueba concurrente de eliminación definitiva.',
        currentPassword: password,
        confirmation: 'ELIMINAR DEFINITIVAMENTE'
      }
    });
    const concurrent = await Promise.all([
      invoke(postClientPurge, concurrentRequest()),
      invoke(postClientPurge, concurrentRequest())
    ]);
    assert.deepEqual(
      concurrent.map((item) => item.status).sort(),
      [200, 404]
    );

    await setTenant(setup, tenantA);
    const tombstones = await setup.query(
      `SELECT client_id,operation,performed_by,reason
       FROM client_lifecycle_tombstones
       WHERE tenant_id=$1
         AND client_id=ANY($2::uuid[])
       ORDER BY client_id`,
      [tenantA, [anonymizeClient, purgeClient, concurrentClient]]
    );
    assert.equal(tombstones.rowCount, 3);
    assert.ok(tombstones.rows.every((row) => row.performed_by === userA));
    assert.deepEqual(
      new Set(tombstones.rows.map((row) => row.operation)),
      new Set(['ANONYMIZED', 'PURGED'])
    );
  } finally {
    await setTenant(setup, tenantA).catch(() => undefined);
    await setup.query('DELETE FROM organizations WHERE id=$1', [tenantA])
      .catch(() => undefined);
    await setTenant(setup, tenantB).catch(() => undefined);
    await setup.query('DELETE FROM organizations WHERE id=$1', [tenantB])
      .catch(() => undefined);
    await setup.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[userA, userB]])
      .catch(() => undefined);
    setup.release();
    await pool.end();
  }
});
