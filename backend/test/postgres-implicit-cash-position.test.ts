import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as cash from '../src/modules/cash/cash.repository.js';
import * as denomination from '../src/modules/cash/cash-denomination.repository.js';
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

async function seedTenant(client: PoolClient) {
  const suffix = randomUUID().slice(0, 8);
  const tenantId = randomUUID();
  const ownerId = randomUUID();
  const roleId = randomUUID();

  await client.query(
    `INSERT INTO organizations (id,name,slug,currency,timezone)
     VALUES ($1,'Caja implícita',$2,'DOP','America/Santo_Domingo')`,
    [tenantId, `implicit-${suffix}`]
  );
  await context(client, tenantId);
  await client.query(
    `INSERT INTO users (id,name,username,email,password_hash)
     VALUES ($1,'Propietario',$2,$3,'integration-test')`,
    [ownerId, `implicit-${suffix}`, `implicit-${suffix}@example.test`]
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
  const main = await client.query<{ id: string }>(
    `SELECT id FROM branches
     WHERE tenant_id=$1 AND is_main=true AND status='ACTIVE'`,
    [tenantId]
  );
  return { tenantId, ownerId, mainBranchId: main.rows[0]!.id, suffix };
}

test('PostgreSQL: la caja de una sucursal es implícita, nunca se crea a mano', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 66);

    const { tenantId, ownerId, mainBranchId, suffix } = await seedTenant(client);

    // --- 1. Crear la empresa ya deja lista la caja de su sucursal ---------
    const seeded = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM cash_registers
       WHERE tenant_id=$1 AND branch_id=$2 AND status='ACTIVE'`,
      [tenantId, mainBranchId]
    );
    assert.equal(
      seeded.rows[0]!.count, 1,
      'La sucursal principal nace con su caja: nadie crea Caja-1.'
    );

    // --- 2. Resolverla es idempotente -------------------------------------
    const first = await cash.ensureDefaultRegister(client, {
      tenantId, branchId: mainBranchId, actorId: ownerId
    });
    const second = await cash.ensureDefaultRegister(client, {
      tenantId, branchId: mainBranchId, actorId: ownerId
    });
    assert.equal(first, second, 'Resolver dos veces devuelve la misma caja.');
    const afterResolve = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM cash_registers
       WHERE tenant_id=$1 AND branch_id=$2`,
      [tenantId, mainBranchId]
    );
    assert.equal(
      afterResolve.rows[0]!.count, 1,
      'Resolver la caja no crea duplicados.'
    );

    // --- 3. Una sucursal nueva en otra moneda también nace con su caja ----
    const usdBranch = await client.query<{ id: string }>(
      `INSERT INTO branches (
         tenant_id,code,name,status,is_main,timezone,currency,created_by
       ) VALUES ($1,$2,'Sucursal USD','ACTIVE',false,
                 'America/Santo_Domingo','USD',$3)
       RETURNING id`,
      [tenantId, `USD-${suffix.slice(0, 4).toUpperCase()}`, ownerId]
    );
    const usdBranchId = usdBranch.rows[0]!.id;
    const usdRegister = await client.query<{ currency: string; count: number }>(
      `SELECT currency, count(*) OVER ()::int AS count
       FROM cash_registers
       WHERE tenant_id=$1 AND branch_id=$2 AND status='ACTIVE'`,
      [tenantId, usdBranchId]
    );
    assert.equal(usdRegister.rowCount, 1);
    assert.equal(
      usdRegister.rows[0]!.currency, 'USD',
      'La caja hereda la moneda de la sucursal, no la de la empresa.'
    );

    // --- 4. La sucursal debe existir en la misma empresa ------------------
    await client.query('SAVEPOINT ajena');
    await assert.rejects(
      cash.ensureDefaultRegister(client, {
        tenantId, branchId: randomUUID(), actorId: ownerId
      }),
      (error: any) => error.code === 'P0001'
    );
    await client.query('ROLLBACK TO SAVEPOINT ajena');
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: las dos secuencias del cajero avanzan solas y nunca retroceden', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 4 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const { tenantId, ownerId } = await seedTenant(client);
    const cashierId = randomUUID();
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Cajero',$2,$3,'integration-test')`,
      [
        cashierId,
        `seq-cashier-${cashierId.slice(0, 8)}`,
        `seq-cashier-${cashierId.slice(0, 8)}@example.test`
      ]
    );
    const roleId = await client.query<{ id: string }>(
      `SELECT id FROM roles WHERE tenant_id=$1 AND code='OWNER'`,
      [tenantId]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'CUSTOM',$3)`,
      [tenantId, cashierId, roleId.rows[0]!.id]
    );

    // --- 1. Configurar una secuencia no toca la otra ----------------------
    const configured = await denomination.setCashierSequence(client, {
      tenantId,
      cashierUserId: cashierId,
      kind: 'INCOME',
      prefix: 'ING',
      nextValue: 500,
      actorId: ownerId
    });
    assert.equal(configured.prefixIncome, 'ING');
    assert.equal(Number(configured.nextIncomeValue), 500);
    assert.equal(configured.prefixEgress, 'EG', 'Egresos conserva su prefijo.');
    assert.equal(Number(configured.nextEgressValue), 1);
    assert.equal(configured.egressStatus, 'ACTIVE');

    // --- 2. Cada consumo entrega un número y no lo repite -----------------
    const issued: number[] = [];
    for (let index = 0; index < 3; index += 1) {
      const next = await denomination.nextCashierSequence(client, {
        tenantId, cashierUserId: cashierId, actorId: ownerId, kind: 'INCOME'
      });
      assert.equal(next.prefix, 'ING');
      issued.push(next.sequenceNumber);
    }
    assert.deepEqual(issued, [500, 501, 502]);

    // Consumir ingresos no mueve egresos.
    const afterIncome = await denomination.cashierSequenceProfile(
      client, tenantId, cashierId
    );
    assert.equal(Number(afterIncome!.nextEgressValue), 1);

    // --- 3. Retroceder está prohibido en la propia base -------------------
    await client.query('SAVEPOINT retroceso');
    await assert.rejects(
      denomination.setCashierSequence(client, {
        tenantId,
        cashierUserId: cashierId,
        kind: 'INCOME',
        nextValue: 10,
        actorId: ownerId
      }),
      (error: any) => error.code === 'P0001'
        && /no puede retroceder/i.test(String(error.message))
    );
    await client.query('ROLLBACK TO SAVEPOINT retroceso');

    // --- 4. Suspender una secuencia deja la otra activa -------------------
    const suspended = await denomination.setCashierSequence(client, {
      tenantId,
      cashierUserId: cashierId,
      kind: 'EGRESS',
      status: 'SUSPENDED',
      actorId: ownerId
    });
    assert.equal(suspended.egressStatus, 'SUSPENDED');
    assert.equal(suspended.incomeStatus, 'ACTIVE');
    assert.equal(
      Number(suspended.nextIncomeValue), 503,
      'Suspender egresos no mueve el próximo número de ingresos.'
    );
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: números concurrentes del mismo cajero nunca se duplican', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 6 });
  const setup = await pool.connect();
  let tenantId = '';
  let ownerId = '';
  let cashierId = '';
  try {
    const seeded = await seedTenant(setup);
    tenantId = seeded.tenantId;
    ownerId = seeded.ownerId;
    cashierId = randomUUID();
    await setup.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Cajero concurrente',$2,$3,'integration-test')`,
      [
        cashierId,
        `conc-${cashierId.slice(0, 8)}`,
        `conc-${cashierId.slice(0, 8)}@example.test`
      ]
    );
    const roleId = await setup.query<{ id: string }>(
      `SELECT id FROM roles WHERE tenant_id=$1 AND code='OWNER'`,
      [tenantId]
    );
    await setup.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'CUSTOM',$3)`,
      [tenantId, cashierId, roleId.rows[0]!.id]
    );

    // Cinco conexiones distintas piden número a la vez. El UPSERT bloquea la
    // fila, así que la concurrencia se serializa sin repetir ni saltar.
    const workers = await Promise.all(
      Array.from({ length: 5 }, () => pool.connect())
    );
    try {
      const results = await Promise.all(
        workers.map(async (worker) => {
          await context(worker, tenantId);
          return denomination.nextCashierSequence(worker, {
            tenantId, cashierUserId: cashierId, actorId: ownerId, kind: 'EGRESS'
          });
        })
      );
      const numbers = results.map((row) => row.sequenceNumber).sort((a, b) => a - b);
      assert.deepEqual(
        numbers, [1, 2, 3, 4, 5],
        'Cinco peticiones simultáneas producen cinco números consecutivos.'
      );
      assert.equal(new Set(numbers).size, 5, 'Ningún número se repite.');
    } finally {
      workers.forEach((worker) => worker.release());
    }
  } finally {
    // Esta prueba no puede envolverse en una transacción: la concurrencia
    // necesita conexiones que se vean entre sí, así que limpia lo que creó.
    await setup.query(
      'DELETE FROM cash_cashier_sequences WHERE tenant_id = $1', [tenantId]
    ).catch(() => undefined);
    await setup.query(
      'DELETE FROM memberships WHERE tenant_id = $1', [tenantId]
    ).catch(() => undefined);
    await setup.query(
      'DELETE FROM cash_registers WHERE tenant_id = $1', [tenantId]
    ).catch(() => undefined);
    await setup.query(
      'DELETE FROM cash_settings WHERE tenant_id = $1', [tenantId]
    ).catch(() => undefined);
    await setup.query(
      'DELETE FROM tenant_payment_methods WHERE tenant_id = $1', [tenantId]
    ).catch(() => undefined);
    await setup.query(
      'DELETE FROM user_branch_assignments WHERE tenant_id = $1', [tenantId]
    ).catch(() => undefined);
    await setup.query(
      'DELETE FROM branches WHERE tenant_id = $1', [tenantId]
    ).catch(() => undefined);
    await setup.query(
      'DELETE FROM roles WHERE tenant_id = $1', [tenantId]
    ).catch(() => undefined);
    await setup.query(
      'DELETE FROM organizations WHERE id = $1', [tenantId]
    ).catch(() => undefined);
    await setup.query(
      'DELETE FROM users WHERE id = ANY($1::uuid[])', [[ownerId, cashierId]]
    ).catch(() => undefined);
    setup.release();
    await pool.end();
  }
});
