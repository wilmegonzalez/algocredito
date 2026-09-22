import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import { purgeTenant } from './helpers/purge-tenant.js';
import { calculatePayrollItem } from '../src/modules/payroll/payroll-calculation.js';
import { minorToMoneyText } from '../src/shared/money.js';

/**
 * El ciclo completo de una nómina contra PostgreSQL real.
 *
 * Lo que prueba y no se puede probar de otra forma: que una nómina cerrada
 * **no cambia cuando cambia el salario del empleado**. Es el requisito que
 * más fácil se rompe —basta con leer el sueldo actual al imprimir el volante
 * en vez de la copia guardada— y el que peor se detecta, porque solo se nota
 * meses después, cuando alguien reimprime un recibo antiguo.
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

async function seed(client: PoolClient) {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const suffix = tenantId.slice(0, 8);
  await client.query(
    `INSERT INTO organizations (id, name, slug, currency, timezone)
     VALUES ($1, $2, $3, 'DOP', 'America/Santo_Domingo')`,
    [tenantId, `Ciclo ${suffix}`, `ciclo-${suffix}`]
  );
  await client.query(
    `INSERT INTO users (id, name, email, username, password_hash)
     VALUES ($1, 'Propietario', $2, $3, 'x')`,
    [userId, `owner-${suffix}@example.test`, `owner-${suffix}`]
  );
  await scope(client, tenantId);
  const employee = await client.query(
    `INSERT INTO employees
       (tenant_id, employee_code, first_name, last_name, position,
        hired_on, base_salary, currency, created_by)
     VALUES ($1, $2, 'Ana', 'Pérez', 'Cajera', '2026-01-01', 40000, 'DOP', $3)
     RETURNING id`,
    [tenantId, `EMP-${suffix}`, userId]
  );
  return { tenantId, userId, employeeId: employee.rows[0].id as string };
}

test('una nómina cerrada no se mueve aunque suba el salario después', {
  skip: enabled ? false : 'Requiere RUN_POSTGRES_TESTS=1'
}, async () => {
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Awaited<ReturnType<typeof seed>> | null = null;
  try {
    fixture = await seed(client);
    const { tenantId, userId, employeeId } = fixture;

    // El cálculo que haría el servicio, con el sueldo de ese momento.
    const calculated = calculatePayrollItem({
      baseSalary: '40000.00',
      concepts: [{
        id: randomUUID(), code: 'RET', label: 'Retención',
        kind: 'DEDUCTION', calculation: 'PERCENT_OF_BASE',
        value: '2.87', capAmount: null, sortOrder: 10
      }]
    });

    const period = await client.query(
      `INSERT INTO payroll_periods
         (tenant_id, code, name, starts_on, ends_on, pay_date, pay_frequency,
          currency, created_by)
       VALUES ($1, 'NOM-CICLO', 'Febrero', '2026-02-01', '2026-02-28',
               '2026-02-28', 'MONTHLY', 'DOP', $2)
       RETURNING id`,
      [tenantId, userId]
    );
    const periodId = period.rows[0].id as string;
    await client.query(
      `INSERT INTO payroll_items
         (tenant_id, period_id, employee_id, employee_snapshot,
          base_salary_snapshot, currency, gross_amount, deductions_amount,
          net_amount)
       VALUES ($1, $2, $3, $4::jsonb, '40000.00', 'DOP', $5, $6, $7)`,
      [
        tenantId, periodId, employeeId,
        JSON.stringify({ fullName: 'Ana Pérez', position: 'Cajera' }),
        minorToMoneyText(calculated.grossMinor),
        minorToMoneyText(calculated.deductionsMinor),
        minorToMoneyText(calculated.netMinor)
      ]
    );
    // Se aprueba y se cierra.
    await client.query(
      `UPDATE payroll_periods
          SET status = 'APPROVED', calculated_at = CURRENT_TIMESTAMP,
              calculated_by = $2, approved_at = CURRENT_TIMESTAMP, approved_by = $2
        WHERE id = $1`,
      [periodId, userId]
    );
    await client.query(
      `UPDATE payroll_periods
          SET status = 'CLOSED', closed_at = CURRENT_TIMESTAMP, closed_by = $2
        WHERE id = $1`,
      [periodId, userId]
    );

    // Ahora sube el sueldo: de 40 000 a 60 000.
    await client.query(
      'UPDATE employees SET base_salary = 60000 WHERE id = $1',
      [employeeId]
    );

    const stored = await client.query(
      `SELECT base_salary_snapshot::text AS snapshot,
              net_amount::text AS net,
              employee_snapshot->>'position' AS position
         FROM payroll_items WHERE period_id = $1`,
      [periodId]
    );
    // La nómina de febrero sigue diciendo 40 000, no 60 000.
    assert.equal(stored.rows[0].snapshot, '40000.00');
    assert.equal(stored.rows[0].net, minorToMoneyText(calculated.netMinor));
    assert.equal(stored.rows[0].position, 'Cajera');

    const current = await client.query(
      'SELECT base_salary::text AS salary FROM employees WHERE id = $1',
      [employeeId]
    );
    assert.equal(current.rows[0].salary, '60000.00');
  } finally {
    if (fixture) {
      await client.query('ROLLBACK').catch(() => undefined);
      await purgeTenant(client, fixture.tenantId);
    }
    client.release();
    await pool.end();
  }
});

test('cerrar la nómina baja el saldo del adelanto exactamente una vez', {
  skip: enabled ? false : 'Requiere RUN_POSTGRES_TESTS=1'
}, async () => {
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Awaited<ReturnType<typeof seed>> | null = null;
  try {
    fixture = await seed(client);
    const { tenantId, userId, employeeId } = fixture;
    const advance = await client.query(
      `INSERT INTO employee_advances
         (tenant_id, employee_id, granted_on, amount, currency, installments,
          installment_amount, outstanding, reason, created_by)
       VALUES ($1, $2, '2026-01-15', 6000, 'DOP', 3, 2000, 6000,
               'Adelanto de enero', $3)
       RETURNING id`,
      [tenantId, employeeId, userId]
    );
    const advanceId = advance.rows[0].id as string;
    const period = await client.query(
      `INSERT INTO payroll_periods
         (tenant_id, code, name, starts_on, ends_on, pay_date, pay_frequency,
          currency, status, calculated_at, calculated_by, approved_at,
          approved_by, created_by)
       VALUES ($1, 'NOM-ADEL', 'Febrero', '2026-02-01', '2026-02-28',
               '2026-02-28', 'MONTHLY', 'DOP', 'APPROVED', CURRENT_TIMESTAMP,
               $2, CURRENT_TIMESTAMP, $2, $2)
       RETURNING id`,
      [tenantId, userId]
    );
    const periodId = period.rows[0].id as string;
    const item = await client.query(
      `INSERT INTO payroll_items
         (tenant_id, period_id, employee_id, employee_snapshot,
          base_salary_snapshot, currency, gross_amount, deductions_amount,
          net_amount)
       VALUES ($1, $2, $3, '{}'::jsonb, 40000, 'DOP', 40000, 2000, 38000)
       RETURNING id`,
      [tenantId, periodId, employeeId]
    );
    await client.query(
      `INSERT INTO payroll_item_lines
         (tenant_id, item_id, advance_id, kind, code, label, calculation,
          amount, source)
       VALUES ($1, $2, $3, 'DEDUCTION', 'ADVANCE', 'Adelanto', 'FIXED',
               2000, 'ADVANCE')`,
      [tenantId, item.rows[0].id, advanceId]
    );

    // La liquidación del cierre, tal como la ejecuta el servicio.
    const settle = `
      UPDATE employee_advances AS advance
         SET outstanding = GREATEST(advance.outstanding - applied.total, 0),
             status = CASE
               WHEN advance.outstanding - applied.total <= 0 THEN 'SETTLED'
               ELSE advance.status
             END
        FROM (
          SELECT line.advance_id, SUM(line.amount) AS total
            FROM payroll_item_lines AS line
            JOIN payroll_items AS item
              ON item.id = line.item_id AND item.tenant_id = line.tenant_id
           WHERE line.tenant_id = $1 AND item.period_id = $2
             AND line.advance_id IS NOT NULL
           GROUP BY line.advance_id
        ) AS applied
       WHERE advance.tenant_id = $1 AND advance.id = applied.advance_id`;
    await client.query(settle, [tenantId, periodId]);

    const after = await client.query(
      'SELECT outstanding::text AS outstanding, status FROM employee_advances WHERE id = $1',
      [advanceId]
    );
    assert.equal(after.rows[0].outstanding, '4000.00');
    assert.equal(after.rows[0].status, 'ACTIVE');
  } finally {
    if (fixture) {
      await client.query('ROLLBACK').catch(() => undefined);
      await purgeTenant(client, fixture.tenantId);
    }
    client.release();
    await pool.end();
  }
});

test('dos nóminas abiertas del mismo período y alcance no pueden coexistir', {
  skip: enabled ? false : 'Requiere RUN_POSTGRES_TESTS=1'
}, async () => {
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let fixture: Awaited<ReturnType<typeof seed>> | null = null;
  try {
    fixture = await seed(client);
    const { tenantId, userId } = fixture;
    const insert = `
      INSERT INTO payroll_periods
        (tenant_id, code, name, starts_on, ends_on, pay_date, pay_frequency,
         currency, created_by)
      VALUES ($1, $2, 'Marzo', '2026-03-01', '2026-03-31', '2026-03-31',
              'MONTHLY', 'DOP', $3)`;
    await client.query(insert, [tenantId, 'NOM-A', userId]);
    // Duplicar el período pagaría dos veces el mismo mes.
    await assert.rejects(
      client.query(insert, [tenantId, 'NOM-B', userId]),
      /payroll_periods_open_range_084/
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
