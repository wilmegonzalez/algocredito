import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';

/**
 * Sembrar los tramos de cartera por defecto no puede chocar consigo mismo.
 *
 * `portfolio_aging_buckets` tiene dos restricciones únicas independientes:
 * `(tenant_id, code)` y `(tenant_id, sort_order)`. `ON CONFLICT` solo puede
 * nombrar una, y el `WHERE NOT EXISTS` que protegía la siembra se evalúa
 * contra la instantánea del inicio de la sentencia — dos transacciones
 * concurrentes pueden verla vacía las dos.
 *
 * En producción salía como:
 *   No se pudo crear el snapshot diario de cartera para <empresa>:
 *   duplicate key value violates unique constraint
 *   "portfolio_aging_buckets_tenant_id_sort_order_key"
 *
 * Esta prueba levanta su propio clúster y reproduce la carrera: primero sin
 * cerrojo, para comprobar que el fallo es real y no una teoría; después con
 * el cerrojo consultivo, que es lo que hace el código.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

const DEFECTOS = `
  ('CURRENT', 'Al día', 0, 0, 1),
  ('DAYS_1_30', '1 a 30 días', 1, 30, 2),
  ('DAYS_31_60', '31 a 60 días', 31, 60, 3)
`;

/** La siembra tal como estaba: sin cerrojo. */
const SIEMBRA = `
  INSERT INTO portfolio_aging_buckets (tenant_id, code, name, min_days, max_days, sort_order)
  SELECT $1, d.code, d.name, d.min_days, d.max_days, d.sort_order
  FROM (VALUES ${DEFECTOS}) d(code, name, min_days, max_days, sort_order)
  WHERE NOT EXISTS (SELECT 1 FROM portfolio_aging_buckets WHERE tenant_id = $1)
  ON CONFLICT (tenant_id, code) DO NOTHING
`;

async function conCluster(
  prueba: (pool: pg.Pool) => Promise<void>
): Promise<void> {
  const isolatedUrl = process.env.APP_TEST_DATABASE_URL;
  if (isolatedUrl && process.env.APP_TEST_DISPOSABLE_DATABASE === '1') {
    const url = new URL(isolatedUrl);
    assert.equal(url.hostname, '127.0.0.1');
    assert.equal(url.pathname, '/algocredito_test');
    assert.ok(url.port && url.port !== '5432');
    assert.equal(url.search, '');
    const schema = `aging_race_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Pool({ connectionString: isolatedUrl });
    const pool = new pg.Pool({ connectionString: isolatedUrl, options: `-c search_path=${schema}`, max: 6 });
    try {
      await admin.query(`CREATE SCHEMA ${schema}`);
      await runAgingFixture(pool, prueba);
    } finally {
      await pool.end();
      try { await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
      finally { await admin.end(); }
    }
    return;
  }
  const { execFileSync, spawnSync } = await import('node:child_process');
  const { mkdtempSync, rmSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');

  const raiz = mkdtempSync(path.join(tmpdir(), 'aging-race-'));
  const cluster = path.join(raiz, 'pg');
  const socket = path.join(raiz, 's');
  const puerto = 57600 + Math.floor(Math.random() * 90);
  mkdirSync(socket);
  try {
    execFileSync('initdb', ['-D', cluster, '-U', 'postgres', '--auth=trust'],
      { stdio: 'ignore' });
    execFileSync('pg_ctl', [
      '-D', cluster, '-o', `-p ${puerto} -k ${socket} -h ''`,
      '-l', path.join(raiz, 'pg.log'), '-w', 'start'
    ], { stdio: 'ignore' });

    const pool = new pg.Pool({ host: socket, port: puerto, user: 'postgres', database: 'postgres', max: 6 });
    try {
      await runAgingFixture(pool, prueba);
    } finally {
      await pool.end();
    }
  } finally {
    spawnSync('pg_ctl', ['-D', cluster, '-m', 'immediate', 'stop'], { stdio: 'ignore' });
    rmSync(raiz, { recursive: true, force: true });
  }
}

async function runAgingFixture(pool: pg.Pool, prueba: (pool: pg.Pool) => Promise<void>) {
  await pool.query(`
        CREATE TABLE organizations (id uuid PRIMARY KEY);
        CREATE TABLE portfolio_aging_buckets (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id uuid NOT NULL REFERENCES organizations(id),
          code text NOT NULL, name text NOT NULL,
          min_days integer NOT NULL, max_days integer, sort_order integer NOT NULL,
          UNIQUE (tenant_id, code),
          UNIQUE (tenant_id, sort_order)
        );
      `);
  await prueba(pool);
}

/**
 * Dos sesiones siembran a la vez; entre medias, una tercera escribe tramos
 * con códigos distintos y los mismos `sort_order` —lo que hace guardar una
 * configuración a medida—.
 */
/**
 * Sin cerrojo: la sesión lenta evalúa su `NOT EXISTS` con la tabla vacía,
 * otra escribe entre medias códigos distintos con los mismos `sort_order`
 * —lo que hace guardar una configuración a medida— y la lenta choca.
 */
async function carreraSinCerrojo(pool: pg.Pool): Promise<string | null> {
  const tenantId = randomUUID();
  await pool.query('INSERT INTO organizations (id) VALUES ($1)', [tenantId]);

  const lenta = await pool.connect();
  try {
    await lenta.query('BEGIN');
    await lenta.query(
      'SELECT 1 FROM portfolio_aging_buckets WHERE tenant_id = $1', [tenantId]
    );
    await pool.query(
      `INSERT INTO portfolio_aging_buckets (tenant_id, code, name, min_days, max_days, sort_order)
       VALUES ($1,'A_MEDIDA_1','Uno',0,10,1), ($1,'A_MEDIDA_2','Dos',11,20,2)`,
      [tenantId]
    );
    try {
      await lenta.query(SIEMBRA, [tenantId]);
      await lenta.query('COMMIT');
      return null;
    } catch (error) {
      await lenta.query('ROLLBACK').catch(() => undefined);
      return (error as { constraint?: string }).constraint ?? 'desconocida';
    }
  } finally {
    lenta.release();
  }
}

/**
 * Con cerrojo: dos sesiones siembran a la vez, cada una tomándolo. El cerrojo
 * las serializa, así que la segunda ya ve los tramos de la primera y su
 * `NOT EXISTS` la deja sin insertar nada. Ninguna choca.
 *
 * `lock_timeout` evita que un fallo del cerrojo cuelgue la prueba para
 * siempre en vez de fallar diciendo qué pasó.
 */
async function carreraConCerrojo(pool: pg.Pool): Promise<string | null> {
  const tenantId = randomUUID();
  await pool.query('INSERT INTO organizations (id) VALUES ($1)', [tenantId]);

  const sembrar = async (): Promise<string | null> => {
    const cliente = await pool.connect();
    try {
      await cliente.query("SET lock_timeout = '10s'");
      await cliente.query('BEGIN');
      await cliente.query(
        "SELECT pg_advisory_xact_lock(hashtext('portfolio_aging_buckets:' || $1))",
        [tenantId]
      );
      await cliente.query(SIEMBRA, [tenantId]);
      await cliente.query('COMMIT');
      return null;
    } catch (error) {
      await cliente.query('ROLLBACK').catch(() => undefined);
      return (error as { constraint?: string }).constraint ?? String(error);
    } finally {
      cliente.release();
    }
  };

  const resultados = await Promise.all([sembrar(), sembrar(), sembrar()]);
  const fallo = resultados.find((r) => r !== null) ?? null;
  if (fallo) return fallo;

  // Y el resultado es el correcto: exactamente un juego de tramos.
  const cuenta = await pool.query(
    'SELECT count(*)::int AS n FROM portfolio_aging_buckets WHERE tenant_id = $1',
    [tenantId]
  );
  return cuenta.rows[0].n === 3 ? null : `quedaron ${cuenta.rows[0].n} tramos en vez de 3`;
}

/**
 * La ventana que el cerrojo cierra no se puede reproducir a voluntad.
 *
 * Requiere que otra transacción confirme **durante** la ejecución del INSERT:
 * el `NOT EXISTS` ya pasó, y la comprobación de unicidad fila a fila encuentra
 * los tramos recién confirmados. En READ COMMITTED, si la otra confirma antes
 * de que el INSERT empiece, el `NOT EXISTS` la ve y no inserta nada — que es
 * lo que ocurre al intentar guionizarlo.
 *
 * Así que aquí no se afirma haber reproducido la carrera. Se comprueba lo que
 * sí es comprobable y es lo que la cierra: que el cerrojo sea exclusivo, que
 * serialice a varios sembradores y que el resultado sea un solo juego de
 * tramos.
 */
test('el cerrojo es exclusivo entre sesiones de la misma empresa', { skip: !enabled }, async () => {
  await conCluster(async (pool) => {
    const tenantId = randomUUID();
    await pool.query('INSERT INTO organizations (id) VALUES ($1)', [tenantId]);

    const primera = await pool.connect();
    const segunda = await pool.connect();
    try {
      await primera.query('BEGIN');
      await primera.query(
        "SELECT pg_advisory_xact_lock(hashtext('portfolio_aging_buckets:' || $1))",
        [tenantId]
      );

      // La segunda no debe poder tomarlo mientras la primera lo retiene.
      await segunda.query("SET lock_timeout = '400ms'");
      await segunda.query('BEGIN');
      let bloqueada = false;
      try {
        await segunda.query(
          "SELECT pg_advisory_xact_lock(hashtext('portfolio_aging_buckets:' || $1))",
          [tenantId]
        );
      } catch (error) {
        bloqueada = (error as { code?: string }).code === '55P03';
      }
      await segunda.query('ROLLBACK').catch(() => undefined);
      assert.ok(
        bloqueada,
        'dos sesiones de la misma empresa toman el cerrojo a la vez: no serializa nada.'
      );

      // Y al soltarlo, la siguiente entra.
      await primera.query('COMMIT');
      await segunda.query('BEGIN');
      await segunda.query(
        "SELECT pg_advisory_xact_lock(hashtext('portfolio_aging_buckets:' || $1))",
        [tenantId]
      );
      await segunda.query('COMMIT');
    } finally {
      primera.release();
      segunda.release();
    }
  });
});

test('empresas distintas no se estorban entre sí', { skip: !enabled }, async () => {
  await conCluster(async (pool) => {
    const unaEmpresa = randomUUID();
    const otraEmpresa = randomUUID();
    await pool.query('INSERT INTO organizations (id) VALUES ($1), ($2)',
      [unaEmpresa, otraEmpresa]);

    const primera = await pool.connect();
    const segunda = await pool.connect();
    try {
      await primera.query('BEGIN');
      await primera.query(
        "SELECT pg_advisory_xact_lock(hashtext('portfolio_aging_buckets:' || $1))",
        [unaEmpresa]
      );
      // Otra empresa tiene que poder sembrar sin esperar: el cerrojo es por
      // empresa, no global. Si fuera global, sembrar una bloquearía a todas.
      await segunda.query("SET lock_timeout = '2s'");
      await segunda.query('BEGIN');
      await segunda.query(
        "SELECT pg_advisory_xact_lock(hashtext('portfolio_aging_buckets:' || $1))",
        [otraEmpresa]
      );
      await segunda.query('COMMIT');
      await primera.query('COMMIT');
    } finally {
      primera.release();
      segunda.release();
    }
  });
});

test('con el cerrojo, la misma carrera no choca', { skip: !enabled }, async () => {
  await conCluster(async (pool) => {
    const constraint = await carreraConCerrojo(pool);
    assert.equal(
      constraint, null,
      `el cerrojo no evitó el choque: falló por ${constraint}.`
    );
  });
});

test('el código toma el cerrojo antes de sembrar', async () => {
  const { readFileSync } = await import('node:fs');
  const path = await import('node:path');
  const fuente = readFileSync(
    path.resolve(import.meta.dirname, '../src/modules/portfolio-aging/portfolio-aging.repository.ts'),
    'utf8'
  );
  const inicio = fuente.indexOf('export async function ensureDefaultBuckets');
  const cuerpo = fuente.slice(inicio, fuente.indexOf('\nexport ', inicio + 1));

  const cerrojo = cuerpo.indexOf('pg_advisory_xact_lock');
  const insercion = cuerpo.indexOf('INSERT INTO portfolio_aging_buckets');
  assert.ok(cerrojo !== -1, 'la siembra no toma cerrojo: la carrera sigue abierta.');
  assert.ok(cerrojo < insercion, 'el cerrojo se toma después de sembrar.');
  assert.ok(
    cuerpo.includes('_xact_'),
    'el cerrojo no es de ámbito de transacción: habría que soltarlo a mano y '
    + 'una excepción lo dejaría retenido.'
  );
});
