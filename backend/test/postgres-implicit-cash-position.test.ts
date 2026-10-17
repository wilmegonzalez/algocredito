import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as cash from '../src/modules/cash/cash.repository.js';
import * as denomination from '../src/modules/cash/cash-denomination.repository.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';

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

test('PostgreSQL: las series CJ/EG son de la empresa y los contadores por cajero quedan como historia', {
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

    const date = '2026-08-01';
    const next = (kind: 'INCOME' | 'EGRESS') => denomination.nextCashOperationCode(client, {
      tenantId, kind, operationalDate: date
    });

    // --- 1. Cada consumo entrega un número de la serie de la empresa ------
    const issued: string[] = [];
    for (let index = 0; index < 3; index += 1) issued.push(await next('INCOME'));
    assert.deepEqual(issued, ['CJ-000001', 'CJ-000002', 'CJ-000003']);

    // --- 2. Consumir ingresos no mueve egresos ----------------------------
    assert.equal(await next('EGRESS'), 'EG-000001');
    assert.equal(await next('INCOME'), 'CJ-000004');

    // --- 3. El contador antiguo del cajero ya no se escribe ---------------
    const counters = await client.query(
      'SELECT count(*)::int AS n FROM cash_cashier_sequences WHERE tenant_id = $1 AND cashier_user_id = $2',
      [tenantId, cashierId]
    );
    assert.equal(counters.rows[0]!.n, 0, 'La serie global no crea contadores individuales.');

    // --- 4. La evidencia histórica conserva su guarda de no retroceso -----
    await client.query(
      `INSERT INTO cash_cashier_sequences (tenant_id, cashier_user_id, prefix_income,
         next_income_value, prefix_egress, next_egress_value, updated_by)
       VALUES ($1, $2, 'ING', 500, 'EG', 1, $3)`,
      [tenantId, cashierId, ownerId]
    );
    await client.query('SAVEPOINT retroceso');
    await assert.rejects(
      client.query(
        `UPDATE cash_cashier_sequences SET next_income_value = 10
          WHERE tenant_id = $1 AND cashier_user_id = $2`,
        [tenantId, cashierId]
      ),
      (error: any) => error.code === 'P0001'
        && /no puede retroceder/i.test(String(error.message))
    );
    await client.query('ROLLBACK TO SAVEPOINT retroceso');
    // Un contador histórico no altera la serie global vigente.
    assert.equal(await next('INCOME'), 'CJ-000005');
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: números concurrentes de la serie de la empresa nunca se duplican', {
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

    // Cinco conexiones distintas piden número a la vez, cada una en su
    // transacción. La reserva única por empresa y tipo serializa la colisión:
    // quien pierde reintenta en su savepoint, sin repetir ni saltar.
    const workers = await Promise.all(
      Array.from({ length: 5 }, () => pool.connect())
    );
    try {
      const results = await Promise.all(
        workers.map(async (worker) => {
          await context(worker, tenantId);
          await worker.query('BEGIN');
          try {
            const code = await denomination.nextCashOperationCode(worker, {
              tenantId, kind: 'EGRESS', operationalDate: '2026-08-01'
            });
            await worker.query('COMMIT');
            return code;
          } catch (error) {
            await worker.query('ROLLBACK');
            throw error;
          }
        })
      );
      const numbers = [...results].sort();
      assert.deepEqual(
        numbers, ['EG-000001', 'EG-000002', 'EG-000003', 'EG-000004', 'EG-000005'],
        'Cinco peticiones simultáneas producen cinco números consecutivos.'
      );
      assert.equal(new Set(numbers).size, 5, 'Ningún número se repite.');
    } finally {
      workers.forEach((worker) => worker.release());
    }
  } finally {
    // Esta prueba no puede envolverse en una transacción: la concurrencia
    // necesita conexiones que se vean entre sí, así que limpia lo que creó.
    // Las reservas de numeración son de solo añadir: purgeTenant las retira
    // en el clúster desechable junto al resto de la empresa.
    if (tenantId) await purgeTenant(setup, tenantId).catch(() => undefined);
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
