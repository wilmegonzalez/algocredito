import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as agenda from '../src/modules/operations/agenda.repository.js';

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
      host: '/tmp', port: Number(databaseUrl.port || 5432),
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

async function seedTenant(client: PoolClient, label: string) {
  const suffix = randomUUID().slice(0, 8);
  const tenantId = randomUUID();
  const userId = randomUUID();
  const roleId = randomUUID();
  await client.query(
    `INSERT INTO organizations (id,name,slug,currency,timezone)
     VALUES ($1,$2,$3,'DOP','America/Santo_Domingo')`,
    [tenantId, label, `agenda-${suffix}`]
  );
  await context(client, tenantId);
  await client.query(
    `INSERT INTO users (id,name,username,email,password_hash)
     VALUES ($1,$2,$3,$4,'integration-test')`,
    [userId, `${label} Usuario`, `agenda-${suffix}`, `agenda-${suffix}@example.test`]
  );
  await client.query(
    `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
     VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
    [roleId, tenantId]
  );
  await client.query(
    `INSERT INTO memberships (tenant_id,user_id,role,role_id)
     VALUES ($1,$2,'OWNER',$3)`,
    [tenantId, userId, roleId]
  );
  const branch = await client.query<{ id: string }>(
    'SELECT id FROM branches WHERE tenant_id = $1 AND is_main = true', [tenantId]
  );
  return { tenantId, userId, branchId: branch.rows[0]!.id };
}

test('PostgreSQL: Agenda crea, reprograma, completa y aísla tareas', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const first = await seedTenant(client, 'Agenda Uno');
    const taskId = await agenda.createTask(client, {
      tenantId: first.tenantId,
      title: 'Visitar cliente',
      description: 'Seguimiento de campo',
      taskType: 'VISIT',
      priority: 'HIGH',
      scheduledFor: '2026-08-27T14:30:00-04:00',
      clientId: null,
      loanId: null,
      applicationId: null,
      employeeId: null,
      assignedToUserId: first.userId,
      branchId: first.branchId,
      createdBy: first.userId
    });
    const scope: agenda.AgendaRange = {
      tenantId: first.tenantId,
      branchId: first.branchId,
      allowedBranchIds: [],
      userId: first.userId,
      startDate: '2026-08-27',
      endDate: '2026-08-27',
      pending: false,
      mine: true,
      limit: 20
    };
    assert.equal((await agenda.tasks(client, scope)).length, 1);

    await agenda.updateTask(client, first.tenantId, taskId, {
      scheduledFor: '2026-08-28T18:30:00.000Z'
    });
    assert.equal((await agenda.taskById(client, first.tenantId, taskId))!.localDate, '2026-08-28');
    await agenda.completeTask(client, first.tenantId, taskId, first.userId);
    assert.equal((await agenda.taskById(client, first.tenantId, taskId))!.status, 'COMPLETED');

    const second = await seedTenant(client, 'Agenda Dos');
    await context(client, first.tenantId);
    assert.equal(
      await agenda.taskById(client, second.tenantId, taskId),
      null,
      'RLS y tenant_id no exponen una tarea entre empresas'
    );
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
