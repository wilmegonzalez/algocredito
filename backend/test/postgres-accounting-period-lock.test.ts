import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { purgeTenant } from './helpers/purge-tenant.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';

/**
 * Migración 136: el período contable se comparte entre asientos.
 *
 * Dos hechos contables de la misma empresa y el mismo mes no se esperan
 * (antes el `ON CONFLICT DO UPDATE` dejaba la fila bloqueada en exclusiva
 * hasta el COMMIT de cada uno), pero un cierre de período —que toma la fila
 * `FOR UPDATE`— sigue esperando a que terminen los asientos en vuelo, y un
 * asiento espera a un cierre en curso. Se prueba con tres conexiones reales
 * del rol runtime.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';
const { Pool } = pg;

test('PostgreSQL 136: los asientos comparten el período y el cierre los espera', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool({ connectionString, max: 4 });
  const setup = await pool.connect();
  const tenantId = randomUUID();
  try {
    await assertSchemaIncludes(setup, 136);
    await setup.query(
      `INSERT INTO organizations (id, name, slug, currency, timezone) VALUES ($1, 'Período compartido', $2, 'DOP', 'America/Santo_Domingo')`,
      [tenantId, `period-lock-${tenantId.slice(0, 8)}`]
    );
    const session = async (client: pg.PoolClient) => {
      await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    };
    const first = await pool.connect();
    const second = await pool.connect();
    const closer = await pool.connect();
    try {
      await Promise.all([session(first), session(second), session(closer)]);

      // El primer hecho del mes crea el período (ese sí se serializa con
      // quien llegue en el mismo instante: una vez por mes y empresa). Desde
      // que existe, se comparte.
      const created = await first.query(`SELECT * FROM accounting_period_for_date_124($1, CURRENT_DATE)`, [tenantId]);
      assert.equal(created.rowCount, 1);
      const periodId = created.rows[0].period_id as string;
      await first.query('BEGIN');
      const again = await first.query(`SELECT * FROM accounting_period_for_date_124($1, CURRENT_DATE)`, [tenantId]);
      assert.equal(again.rows[0].period_id, periodId);

      // Segundo asiento a la vez: no espera al primero.
      await second.query('BEGIN');
      const started = Date.now();
      const shared = await second.query(`SELECT * FROM accounting_period_for_date_124($1, CURRENT_DATE)`, [tenantId]);
      assert.equal(shared.rows[0].period_id, periodId, 'mismo período para los dos');
      assert.ok(Date.now() - started < 500, 'el segundo asiento no debe esperar al primero');

      // El cierre (FOR UPDATE) sí espera a que ambos terminen.
      await closer.query('BEGIN');
      await closer.query(`SET LOCAL lock_timeout = '300ms'`);
      await assert.rejects(
        closer.query(`SELECT id FROM accounting_periods WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, periodId]),
        (error: any) => error.code === '55P03',
        'el cierre debe esperar mientras haya asientos en vuelo'
      );
      await closer.query('ROLLBACK');
      await first.query('COMMIT');
      await second.query('COMMIT');

      // Sin asientos en vuelo el cierre toma la fila, y entonces un asiento nuevo espera al cierre.
      await closer.query('BEGIN');
      await closer.query(`SELECT id FROM accounting_periods WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, periodId]);
      await first.query('BEGIN');
      await first.query(`SET LOCAL lock_timeout = '300ms'`);
      await assert.rejects(
        first.query(`SELECT * FROM accounting_period_for_date_124($1, CURRENT_DATE)`, [tenantId]),
        (error: any) => error.code === '55P03',
        'un asiento debe esperar a un cierre en curso'
      );
      await first.query('ROLLBACK');
      await closer.query('ROLLBACK');
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
      const rows = await setup.query(`SELECT COUNT(*)::int AS n FROM accounting_periods WHERE tenant_id = $1`, [tenantId]);
      assert.equal(rows.rows[0].n, 1, 'un solo período por mes');
    } finally {
      first.release();
      second.release();
      closer.release();
    }
  } finally {
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    await purgeTenant(setup, tenantId);
    setup.release();
    await pool.end();
  }
});
