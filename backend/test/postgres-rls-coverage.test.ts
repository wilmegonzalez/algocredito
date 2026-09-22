import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';

/**
 * Ninguna tabla con `tenant_id` puede quedarse sin seguridad por fila.
 *
 * Las verificaciones de cada migración comprueban la tabla que esa migración
 * añade, y funcionan. Lo que faltaba era la pregunta al revés: ¿queda alguna
 * tabla con `tenant_id` **sin** protección? Nadie la hacía, así que un
 * `CREATE TABLE algo (tenant_id uuid, ...)` sin su `ENABLE ROW LEVEL SECURITY`
 * pasaba la integración entera sin que nada se quejara, y el fallo solo se
 * vería el día que una empresa leyera los datos de otra.
 *
 * Esta prueba no mira migraciones ni código: le pregunta al catálogo de
 * PostgreSQL cómo quedó el esquema de verdad, después de aplicarlo todo.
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

/**
 * Tablas que llevan `tenant_id` y aun así no pueden tener seguridad por fila.
 *
 * No es una lista de excepciones toleradas: son los tres casos en los que la
 * política sería **circular**. La seguridad por fila filtra por
 * `app.tenant_id`, y estas tres tablas se leen justamente para averiguar cuál
 * es ese valor. Protegerlas haría imposible iniciar sesión.
 *
 * Cada entrada dice por qué. Añadir una cuarta debería costar exactamente lo
 * mismo que escribir esa justificación y que alguien la lea.
 */
const TABLAS_GLOBALES: Record<string, string> = {
  memberships:
    'Se consulta para saber a qué empresa pertenece la sesión. La política '
    + 'filtraría por un app.tenant_id que todavía no se conoce: nadie podría '
    + 'entrar. El aislamiento lo impone auth.middleware, que exige que la '
    + 'membresía, el rol, el usuario y la sesión sean todos de la misma empresa.',
  subscription_webhook_routes:
    'Un webhook de cobro llega sin sesión y se identifica por el hash de su '
    + 'ruta; la fila es la que dice de qué empresa es. El servicio compara '
    + 'después el tenant encontrado con el esperado y rechaza si no coincide.',
  internal_platform_audit_log:
    'Auditoría del plano de control, que por definición abarca todas las '
    + 'empresas. No la consulta la aplicación de ninguna empresa: solo la API '
    + 'interna, que tiene su propia autenticación.'
};

test('ninguna tabla con tenant_id se queda sin seguridad por fila', { skip: !enabled }, async () => {
  const pool = new Pool(poolOptions);
  try {
    const { rows } = await pool.query<{
      tabla: string;
      rls: boolean;
      forzada: boolean;
      politicas: number;
    }>(`
      SELECT c.relname          AS tabla,
             c.relrowsecurity   AS rls,
             c.relforcerowsecurity AS forzada,
             (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid)::int AS politicas
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relkind = 'r'
         AND EXISTS (
               SELECT 1 FROM information_schema.columns i
                WHERE i.table_schema = 'public'
                  AND i.table_name = c.relname
                  AND i.column_name = 'tenant_id'
             )
       ORDER BY c.relname
    `);

    assert.ok(
      rows.length > 100,
      `solo se encontraron ${rows.length} tablas con tenant_id: la consulta `
      + 'dejó de funcionar o el esquema no está aplicado.'
    );

    const desprotegidas = rows
      .filter((fila) => !(fila.tabla in TABLAS_GLOBALES))
      .filter((fila) => !fila.rls);

    assert.deepEqual(
      desprotegidas.map((fila) => fila.tabla),
      [],
      'estas tablas tienen tenant_id y no tienen seguridad por fila. Añádeles '
      + 'ENABLE ROW LEVEL SECURITY con su política, o documéntalas en '
      + 'TABLAS_GLOBALES explicando por qué no pueden tenerla.'
    );

    // `ENABLE` no basta: sin `FORCE`, el dueño de la tabla se salta la
    // política. Las migraciones corren como el dueño, así que sin FORCE el
    // aislamiento no aplica a quien más datos toca.
    const sinForzar = rows
      .filter((fila) => !(fila.tabla in TABLAS_GLOBALES))
      .filter((fila) => fila.rls && !fila.forzada);

    assert.deepEqual(
      sinForzar.map((fila) => fila.tabla),
      [],
      'estas tablas tienen seguridad por fila pero no forzada: el dueño de la '
      + 'tabla se la salta. Añade FORCE ROW LEVEL SECURITY.'
    );

    // Una tabla con RLS activada y sin ninguna política no filtra: la niega
    // entera. Es un fallo distinto y más silencioso, porque nadie ve datos de
    // otra empresa; simplemente la funcionalidad deja de existir.
    const sinPolitica = rows
      .filter((fila) => !(fila.tabla in TABLAS_GLOBALES))
      .filter((fila) => fila.rls && fila.politicas === 0);

    assert.deepEqual(
      sinPolitica.map((fila) => fila.tabla),
      [],
      'estas tablas tienen seguridad por fila activada y ninguna política: '
      + 'no devuelven ninguna fila a nadie.'
    );
  } finally {
    await pool.end();
  }
});

test('la lista de tablas globales no crece sola', { skip: !enabled }, async () => {
  const pool = new Pool(poolOptions);
  try {
    // Cada excepción se justifica por escrito. Una entrada sin razón es una
    // excepción que nadie revisó.
    for (const [tabla, razon] of Object.entries(TABLAS_GLOBALES)) {
      assert.ok(
        razon.length > 80,
        `la exención de ${tabla} no explica por qué no puede tener RLS.`
      );
    }

    // Y tienen que seguir existiendo: una exención sobre una tabla que ya no
    // está oculta que la lista lleva tiempo sin mirarse.
    const { rows } = await pool.query<{ tabla: string }>(
      `SELECT tablename AS tabla FROM pg_tables WHERE schemaname = 'public'`
    );
    const existentes = new Set(rows.map((fila) => fila.tabla));
    for (const tabla of Object.keys(TABLAS_GLOBALES)) {
      assert.ok(
        existentes.has(tabla),
        `${tabla} está exenta de RLS y ya no existe: retira la entrada.`
      );
    }
  } finally {
    await pool.end();
  }
});
