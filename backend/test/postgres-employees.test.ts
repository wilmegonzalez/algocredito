import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import { purgeTenant } from './helpers/purge-tenant.js';
import { nextEmployeeCode } from '../src/modules/employees/employees.repository.js';

/**
 * Empleados y nómina contra PostgreSQL real.
 *
 * Lo que se comprueba aquí no se puede comprobar de otra forma: que la
 * separación entre empresas la impone la base y no la aplicación, y que una
 * nómina cerrada es intocable **aunque alguien escriba SQL a mano**. Una
 * prueba con datos simulados diría que sí a cualquier cosa.
 */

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

async function scope(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, false),
            set_config('app.branch_scope_enabled', 'true', false),
            set_config('app.branch_all', 'true', false),
            set_config('app.branch_ids', '', false)`,
    [tenantId]
  );
}

/** Empresa desechable con un usuario propietario. */
async function seedTenant(client: PoolClient) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const suffix = tenantId.slice(0, 8);
  await client.query(
    `INSERT INTO organizations (id, name, slug, currency, timezone)
     VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
    [tenantId, `Nomina ${suffix}`, `nomina-${suffix}`]
  );
  await client.query(
    `INSERT INTO users (id, name, email, username, password_hash)
     VALUES ($1, 'Propietario', $2, $3, 'x')`,
    [userId, `owner-${suffix}@example.test`, `owner-${suffix}`]
  );
  return { tenantId, userId };
}

async function seedEmployee(
  client: PoolClient,
  tenantId: string,
  userId: string,
  salary = 45000,
  code = `EMP-${randomUUID().slice(0, 8)}`
) {
  const result = await client.query(
    `INSERT INTO employees
       (tenant_id, employee_code, first_name, last_name, position,
        hired_on, base_salary, currency, created_by)
     VALUES ($1, $2, 'Ana', 'Pérez', 'Cajera', '2026-01-01', $3, 'DOP', $4)
     RETURNING id`,
    [tenantId, code, salary, userId]
  );
  return result.rows[0].id as string;
}

test('el aislamiento por empresa lo impone la base, no la aplicación', {
  skip: enabled ? false : 'Requiere RUN_POSTGRES_TESTS=1'
}, async () => {
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let first: { tenantId: string; userId: string } | null = null;
  let second: { tenantId: string; userId: string } | null = null;
  try {
    first = await seedTenant(client);
    second = await seedTenant(client);
    await scope(client, first.tenantId);
    const employeeId = await seedEmployee(client, first.tenantId, first.userId);

    // Con el contexto de la otra empresa, el empleado no existe: ni siquiera
    // conociendo su identificador. Los sueldos de una empresa no se filtran.
    await scope(client, second.tenantId);
    const foreign = await client.query(
      'SELECT id FROM employees WHERE id = $1',
      [employeeId]
    );
    assert.equal(foreign.rowCount, 0);

    await scope(client, first.tenantId);
    const own = await client.query(
      'SELECT base_salary::float AS salary FROM employees WHERE id = $1',
      [employeeId]
    );
    assert.equal(own.rows[0].salary, 45000);
  } finally {
    if (first) await purgeTenant(client, first.tenantId);
    if (second) await purgeTenant(client, second.tenantId);
    client.release();
    await pool.end();
  }
});

test('una nómina cerrada no se puede modificar ni con SQL directo', {
  skip: enabled ? false : 'Requiere RUN_POSTGRES_TESTS=1'
}, async () => {
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: { tenantId: string; userId: string } | null = null;
  try {
    fixture = await seedTenant(client);
    const { tenantId, userId } = fixture;
    await scope(client, tenantId);
    const employeeId = await seedEmployee(client, tenantId, userId);
    const period = await client.query(
      `INSERT INTO payroll_periods
         (tenant_id, code, name, starts_on, ends_on, pay_date, pay_frequency,
          currency, status, calculated_at, calculated_by,
          approved_at, approved_by, closed_at, closed_by, created_by)
       VALUES ($1, 'NOM-1', 'Febrero', '2026-02-01', '2026-02-28', '2026-02-28',
               'MONTHLY', 'DOP', 'APPROVED', CURRENT_TIMESTAMP, $2,
               CURRENT_TIMESTAMP, $2, NULL, NULL, $2)
       RETURNING id`,
      [tenantId, userId]
    );
    const periodId = period.rows[0].id as string;
    await client.query(
      `INSERT INTO payroll_items
         (tenant_id, period_id, employee_id, employee_snapshot,
          base_salary_snapshot, currency, gross_amount, deductions_amount,
          net_amount)
       VALUES ($1, $2, $3, '{"position":"Cajera"}'::jsonb, 45000, 'DOP',
               45000, 5000, 40000)`,
      [tenantId, periodId, employeeId]
    );
    // Se cierra.
    await client.query(
      `UPDATE payroll_periods
          SET status = 'CLOSED', closed_at = CURRENT_TIMESTAMP, closed_by = $2
        WHERE id = $1`,
      [periodId, userId]
    );

    await assert.rejects(
      client.query(
        'UPDATE payroll_items SET net_amount = 1 WHERE period_id = $1',
        [periodId]
      ),
      /cerrada y no admite cambios/,
      'la base tiene que rechazar el cambio, no solo la API'
    );
    await client.query('ROLLBACK');
    await scope(client, tenantId);

    // Y tampoco se le pueden añadir renglones nuevos.
    await assert.rejects(
      client.query(
        `INSERT INTO payroll_items
           (tenant_id, period_id, employee_id, employee_snapshot,
            base_salary_snapshot, currency, gross_amount, deductions_amount,
            net_amount)
         VALUES ($1, $2, $3, '{}'::jsonb, 1, 'DOP', 1, 0, 1)`,
        [tenantId, periodId, employeeId]
      ),
      /cerrada y no admite cambios/
    );
    await client.query('ROLLBACK');
  } finally {
    if (fixture) {
      await client.query('ROLLBACK').catch(() => undefined);
      await purgeTenant(client, fixture.tenantId);
    }
    client.release();
    await pool.end();
  }
});

test('el neto siempre es bruto menos deducciones', {
  skip: enabled ? false : 'Requiere RUN_POSTGRES_TESTS=1'
}, async () => {
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: { tenantId: string; userId: string } | null = null;
  try {
    fixture = await seedTenant(client);
    const { tenantId, userId } = fixture;
    await scope(client, tenantId);
    const employeeId = await seedEmployee(client, tenantId, userId);
    const period = await client.query(
      `INSERT INTO payroll_periods
         (tenant_id, code, name, starts_on, ends_on, pay_date, pay_frequency,
          currency, created_by)
       VALUES ($1, 'NOM-2', 'Marzo', '2026-03-01', '2026-03-31', '2026-03-31',
               'MONTHLY', 'DOP', $2)
       RETURNING id`,
      [tenantId, userId]
    );
    // Un neto que no cuadra haría que el volante y la transferencia dijeran
    // cosas distintas: la base no lo permite.
    await assert.rejects(
      client.query(
        `INSERT INTO payroll_items
           (tenant_id, period_id, employee_id, employee_snapshot,
            base_salary_snapshot, currency, gross_amount, deductions_amount,
            net_amount)
         VALUES ($1, $2, $3, '{}'::jsonb, 45000, 'DOP', 45000, 5000, 39000)`,
        [tenantId, period.rows[0].id, employeeId]
      ),
      /payroll_items_net_084/
    );
    await client.query('ROLLBACK');
  } finally {
    if (fixture) {
      await client.query('ROLLBACK').catch(() => undefined);
      await purgeTenant(client, fixture.tenantId);
    }
    client.release();
    await pool.end();
  }
});

test('un empleado dado de baja conserva fecha y motivo, o no se da de baja', {
  skip: enabled ? false : 'Requiere RUN_POSTGRES_TESTS=1'
}, async () => {
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: { tenantId: string; userId: string } | null = null;
  try {
    fixture = await seedTenant(client);
    const { tenantId, userId } = fixture;
    await scope(client, tenantId);
    const employeeId = await seedEmployee(client, tenantId, userId);
    // Una baja a medias dejaría a alguien fuera de nómina sin rastro del
    // motivo: la base exige las tres cosas juntas.
    await assert.rejects(
      client.query(
        `UPDATE employees SET status = 'TERMINATED' WHERE id = $1`,
        [employeeId]
      ),
      /employees_termination_shape_084/
    );
    await client.query('ROLLBACK');
    await scope(client, tenantId);
    await client.query(
      `UPDATE employees
          SET status = 'TERMINATED', terminated_on = '2026-06-30',
              termination_reason = 'Renuncia voluntaria'
        WHERE id = $1`,
      [employeeId]
    );
    const after = await client.query(
      `SELECT status, terminated_on::text AS "terminatedOn"
         FROM employees WHERE id = $1`,
      [employeeId]
    );
    assert.equal(after.rows[0].status, 'TERMINATED');
    assert.equal(after.rows[0].terminatedOn, '2026-06-30');
  } finally {
    if (fixture) {
      await client.query('ROLLBACK').catch(() => undefined);
      await purgeTenant(client, fixture.tenantId);
    }
    client.release();
    await pool.end();
  }
});

test('códigos consecutivos de empleados: concurrencia, tenant y códigos legacy', {
  skip: enabled ? false : 'Requiere RUN_POSTGRES_TESTS=1'
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 10 });
  const setup = await pool.connect();
  let first: Awaited<ReturnType<typeof seedTenant>> | null = null;
  let second: Awaited<ReturnType<typeof seedTenant>> | null = null;
  try {
    first = await seedTenant(setup);
    second = await seedTenant(setup);
    await scope(setup, first.tenantId);
    const year = Number((await setup.query(
      'SELECT EXTRACT(YEAR FROM CURRENT_TIMESTAMP AT TIME ZONE timezone)::int AS year FROM organizations WHERE id=$1',
      [first.tenantId]
    )).rows[0].year);
    const legacy = `EMP-${year}-1111111111`;
    const legacyId = await seedEmployee(setup, first.tenantId, first.userId, 45000, legacy);
    const fixture = first;
    const codes = await Promise.all(Array.from({ length: 8 }, async () => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await scope(client, fixture.tenantId);
        const code = await nextEmployeeCode(client, fixture.tenantId);
        await seedEmployee(client, fixture.tenantId, fixture.userId, 45000, code);
        await client.query('COMMIT');
        return code;
      } catch (error) {
        await client.query('ROLLBACK'); throw error;
      } finally { client.release(); }
    }));
    assert.deepEqual(codes.sort(), Array.from({ length: 8 }, (_, i) => `EMP-${year}-${String(i + 1).padStart(4, '0')}`));
    assert.equal((await setup.query('SELECT employee_code FROM employees WHERE id=$1', [legacyId])).rows[0].employee_code, legacy);
    await setup.query('BEGIN');
    await scope(setup, second.tenantId);
    assert.equal(await nextEmployeeCode(setup, second.tenantId), `EMP-${year}-0001`);
    await setup.query('ROLLBACK');
  } finally {
    if (first) await purgeTenant(setup, first.tenantId);
    if (second) await purgeTenant(setup, second.tenantId);
    setup.release(); await pool.end();
  }
});

test('numeración de empleados: rollback, bajas, otro año y crecimiento a cinco dígitos', {
  skip: enabled ? false : 'Requiere RUN_POSTGRES_TESTS=1'
}, async () => {
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Awaited<ReturnType<typeof seedTenant>> | null = null;
  try {
    fixture = await seedTenant(client);
    await scope(client, fixture.tenantId);
    const year = Number((await client.query(
      'SELECT EXTRACT(YEAR FROM CURRENT_TIMESTAMP AT TIME ZONE timezone)::int AS year FROM organizations WHERE id=$1',
      [fixture.tenantId]
    )).rows[0].year);
    await seedEmployee(client, fixture.tenantId, fixture.userId, 45000, `EMP-${year - 1}-9999`);
    await client.query('BEGIN');
    const aborted = await nextEmployeeCode(client, fixture.tenantId);
    await seedEmployee(client, fixture.tenantId, fixture.userId, 45000, aborted);
    await client.query('ROLLBACK');
    await client.query('BEGIN');
    assert.equal(await nextEmployeeCode(client, fixture.tenantId), aborted);
    assert.equal(aborted, `EMP-${year}-0001`);
    const id = await seedEmployee(client, fixture.tenantId, fixture.userId, 45000, aborted);
    await client.query('COMMIT');
    await client.query("UPDATE employees SET status='INACTIVE' WHERE id=$1", [id]);
    await client.query('BEGIN');
    assert.equal(await nextEmployeeCode(client, fixture.tenantId), `EMP-${year}-0002`);
    await client.query('ROLLBACK');
    await client.query('UPDATE employees SET employee_code=$2 WHERE id=$1', [id, `EMP-${year}-9999`]);
    await client.query('BEGIN');
    assert.equal(await nextEmployeeCode(client, fixture.tenantId), `EMP-${year}-10000`);
    await client.query('ROLLBACK');
    await client.query('UPDATE employees SET employee_code=$2 WHERE id=$1', [id, `EMP-${year}-999999999`]);
    await client.query('BEGIN');
    await assert.rejects(nextEmployeeCode(client, fixture.tenantId), {
      status: 409, code: 'EMPLOYEE_CODE_EXHAUSTED'
    });
    await client.query('ROLLBACK');
  } finally {
    await client.query('ROLLBACK');
    if (fixture) await purgeTenant(client, fixture.tenantId);
    client.release(); await pool.end();
  }
});
