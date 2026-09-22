import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
/**
 * Borra el residuo que dejan las pruebas de integración en la base de pruebas.
 *
 * Cada prueba que necesita PostgreSQL crea su propia empresa con un
 * identificador aleatorio. Cuando su limpieza falla —o cuando se interrumpe la
 * ejecución con Ctrl-C, que es lo habitual— esas filas se quedan. Al cabo de
 * unas semanas eran 1.853 empresas y 3.728 usuarios, y ese volumen provocaba
 * fallos intermitentes: una pasada daba 16 errores y la siguiente ninguno,
 * porque el borrado de una empresa chocaba con filas de otra ejecución.
 *
 * El barrido va después de la suite (`posttest`), no antes: así una ejecución
 * interrumpida deja la base limpia en la siguiente, y el residuo nunca se
 * acumula más allá de una tanda.
 *
 * SEGURIDAD: se niega a correr si encuentra rastro de datos operativos. Una
 * base con clientes o préstamos no es una base de pruebas, y este script no
 * tiene por qué ser el que lo descubra por las malas.
 */
import pg from 'pg';

/*
 * Solo `APP_TEST_DATABASE_URL`. Nunca `DATABASE_URL`.
 *
 * Antes aceptaba `DATABASE_URL` como alternativa, y eso rompió la compilación
 * del release: `build-release.sh` pasa a propósito una URL inalcanzable
 * (`postgresql://build:build@127.0.0.1:1/build`) para que las pruebas se
 * ejecuten sin tocar ninguna base. Este script leía esa URL, veía «127.0.0.1»
 * y se pasaba a socket de Unix, con lo que el puerto 1 —que era justamente la
 * protección— dejaba de existir y acababa buscando el socket de la máquina.
 * En el servidor de producción eso apuntaba al PostgreSQL real.
 *
 * Un script que vacía tablas no se autoconfigura desde la variable que usa la
 * aplicación para su base de verdad. Se declara aparte o no corre.
 *
 * Sin la variable no es un error: se omite y devuelve 0, para que `pretest`
 * no tumbe una compilación que no tiene ni debe tener base de datos.
 */
const connectionString = process.env.APP_TEST_DATABASE_URL;

if (!connectionString) {
  console.log(
    'Limpieza omitida: no hay APP_TEST_DATABASE_URL. '
    + 'Se declara solo en máquinas con base de pruebas.'
  );
  process.exit(0);
}

const soloMirar = process.argv.includes('--dry-run');
const url = new URL(connectionString);

/*
 * El socket de Unix solo si se pide, y con el directorio que diga la máquina.
 * `/tmp` es donde lo pone el instalador de PostgreSQL en macOS; Debian lo pone
 * en `/var/run/postgresql`. Adivinarlo fue parte del problema anterior.
 */
const directorioSocket = process.env.APP_TEST_SOCKET_DIR;

const pool = new pg.Pool(
  directorioSocket
    ? {
        host: directorioSocket,
        port: Number(url.port || 5432),
        database: url.pathname.slice(1),
        user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password)
      }
    : { connectionString }
);

/** Cuenta filas de una tabla, o 0 si la tabla no existe todavía. */
async function contar(cliente, tabla) {
  try {
    const { rows } = await cliente.query(`SELECT count(*)::int AS n FROM ${tabla}`);
    return rows[0].n;
  } catch {
    return 0;
  }
}

/*
 * Qué cuentas hay que reponer después de limpiar.
 *
 * El archivo vive FUERA del árbol del proyecto, en `~/.cuentas-pruebas-locales.json`
 * o donde diga `APP_LOCAL_ACCOUNTS_FILE`.
 *
 * Estuvo un rato dentro de `scripts/`, y ahí no puede estar: `build-release.sh`
 * copia el backend entero al área de compilación del servidor, así que unas
 * credenciales guardadas junto al código acaban en la máquina de producción
 * aunque el paquete final no las incluya. Un .gitignore no protege de un
 * rsync.
 *
 * Sin archivo se repone la cuenta por defecto de `seed-local-account.ts`.
 *
 *   [{ "EMPRESA": "...", "NOMBRE": "...", "USUARIO": "...",
 *      "CORREO": "...", "CLAVE": "..." }]
 */
function cuentasLocales() {
  const ruta = process.env.APP_LOCAL_ACCOUNTS_FILE
    ?? path.join(homedir(), '.cuentas-pruebas-locales.json');
  if (!existsSync(ruta)) return [{}];
  try {
    const declaradas = JSON.parse(readFileSync(ruta, 'utf8'));
    return Array.isArray(declaradas) && declaradas.length ? declaradas : [{}];
  } catch {
    console.error(
      `  aviso: ${ruta} no es JSON válido. Se repone la cuenta por defecto.`
    );
    return [{}];
  }
}

const cliente = await pool.connect();
let salida = 0;
try {
  // ---------------------------------------------------------------------
  // Guarda: datos operativos significan que esto NO es una base de pruebas.
  // ---------------------------------------------------------------------
  const clientes = await contar(cliente, 'clients');
  const prestamos = await contar(cliente, 'loans');
  if (clientes > 0 || prestamos > 0) {
    console.error(
      `Esta base tiene ${clientes} cliente(s) y ${prestamos} préstamo(s).`
    );
    console.error('  No parece una base de pruebas. No se borra nada.');
    process.exit(65);
  }

  const empresas = await contar(cliente, 'organizations');
  const usuarios = await contar(cliente, 'users');
  if (empresas === 0 && usuarios === 0) {
    console.log('Base de pruebas limpia: nada que borrar.');
    process.exit(0);
  }

  if (soloMirar) {
    console.log(`Se borrarían ${empresas} empresa(s) y ${usuarios} usuario(s).`);
    process.exit(0);
  }

  // ---------------------------------------------------------------------
  // Borrado en pasadas: el orden de las llaves foráneas se resuelve solo.
  //
  // Se repite hasta que una pasada entera no borra nada, en vez de un número
  // fijo de vueltas elegido a ojo. Sin contexto de empresa fijado, así que se
  // desactiva la seguridad por fila para poder ver el residuo de todas.
  // ---------------------------------------------------------------------
  // ---------------------------------------------------------------------
  // TRUNCATE ... CASCADE en vez de borrar tabla por tabla.
  //
  // El borrado por pasadas no bastaba: `audit_logs` referencia `memberships`
  // por clave compuesta `(tenant_id, user_id)`, y hay cadenas parecidas en
  // varias tablas más. Enumerar el orden a mano se rompe en cuanto alguien
  // añade una llave foránea.
  //
  // CASCADE lo resuelve solo: vacía también todo lo que apunte a estas dos
  // tablas, que en una base de pruebas es exactamente lo que se busca. Se deja
  // fuera `schema_migrations`, que no referencia a ninguna de las dos y debe
  // sobrevivir — sin ella la base dejaría de estar migrada.
  //
  // RESTART IDENTITY no se usa: las claves son UUID, no secuencias.
  // ---------------------------------------------------------------------
  /*
   * El CASCADE se lleva por delante catálogos que no son de nadie.
   *
   * `algoback_plan_mappings` referencia `users` por la columna que dice quién
   * asignó el mapeo, así que truncar usuarios lo vacía entero. No es dato de
   * una empresa: es la correspondencia contractual entre cada plan local y su
   * código externo, y sin ella la proyección del catálogo comercial sale vacía
   * aunque la sincronización funcione. Lo mismo vale para cualquier otro
   * catálogo global que quede enganchado a esa cadena.
   *
   * Se copia antes y se repone después, en vez de volver a escribir a mano lo
   * que ya dice una migración: una lista escrita aquí se separaría de la suya
   * en cuanto una de las dos cambiara.
   */
  const catalogosGlobales = await cliente.query(
    `SELECT t.tablename AS nombre
       FROM pg_tables t
      WHERE t.schemaname = 'public'
        AND t.tablename <> 'schema_migrations'
        AND NOT EXISTS (
          SELECT 1 FROM information_schema.columns c
           WHERE c.table_schema = 'public' AND c.table_name = t.tablename
             AND c.column_name = 'tenant_id'
        )
        -- Solo lo que el TRUNCATE puede arrastrar: algo que apunte a la
        -- tabla de empresas o a la de usuarios.
        AND EXISTS (
          SELECT 1 FROM pg_constraint fk
           WHERE fk.conrelid = ('public.' || t.tablename)::regclass
             AND fk.contype = 'f'
             AND fk.confrelid IN ('public.organizations'::regclass,
                                  'public.users'::regclass)
        )
      ORDER BY t.tablename`
  );

  await cliente.query('BEGIN');
  for (const { nombre } of catalogosGlobales.rows) {
    await cliente.query(
      `CREATE TEMP TABLE respaldo_${nombre} ON COMMIT DROP AS
         TABLE ${nombre}`
    );
  }
  await cliente.query('TRUNCATE TABLE organizations, users CASCADE');
  for (const { nombre } of catalogosGlobales.rows) {
    // Las columnas que apuntan a un usuario borrado no pueden volver: se
    // reponen en nulo, que es lo que significan cuando nadie las firmó.
    const referencias = await cliente.query(
      `SELECT a.attname AS columna
         FROM pg_constraint fk
         JOIN pg_attribute a
           ON a.attrelid = fk.conrelid AND a.attnum = ANY (fk.conkey)
        WHERE fk.conrelid = ('public.' || $1)::regclass
          AND fk.contype = 'f'
          AND fk.confrelid IN ('public.organizations'::regclass,
                               'public.users'::regclass)`,
      [nombre]
    );
    const limpieza = referencias.rows
      .map(({ columna }) => `${columna} = NULL`)
      .join(', ');
    if (limpieza) {
      await cliente.query(`UPDATE respaldo_${nombre} SET ${limpieza}`);
    }
    await cliente.query(
      `INSERT INTO ${nombre} SELECT * FROM respaldo_${nombre}
       ON CONFLICT DO NOTHING`
    );
  }
  await cliente.query('COMMIT');

  /*
   * Reponer las cuentas locales, en la misma corrida.
   *
   * El TRUNCATE es correcto para una base de pruebas, pero se lleva por
   * delante la cuenta con la que se entra a la aplicación en el portátil, y
   * la salvaguarda de arriba no la protege: una cuenta recién sembrada no
   * tiene clientes ni préstamos, así que la base sigue pareciendo de
   * pruebas. Ya pasó tres veces; el que limpia repone.
   *
   * `seed-local-account.ts` es idempotente, así que repetirlo no duplica
   * nada. Si falla, no se convierte en un fallo de la limpieza: la base
   * quedó limpia, que es lo que se pedía.
   */
  const quedan = await contar(cliente, 'organizations');
  if (quedan > 0) {
    console.error(`Quedaron ${quedan} empresa(s) sin borrar.`);
    salida = 70;
  } else {
    console.log(`Base de pruebas limpia: ${empresas} empresa(s) y ${usuarios} usuario(s) borrados.`);
  }

  for (const cuenta of cuentasLocales()) {
    try {
      execFileSync(
        process.execPath,
        [
          '--import', 'tsx',
          new URL('seed-local-account.ts', import.meta.url).pathname
        ],
        {
          env: {
            ...process.env,
            ...cuenta,
            // El seed pertenece a la misma base que se acaba de limpiar.
            // Nunca heredar DATABASE_URL de desarrollo/producción.
            DATABASE_URL: connectionString
          },
          stdio: 'ignore'
        }
      );
      console.log(`  cuenta local repuesta: ${cuenta.CORREO ?? 'la de por defecto'}`);
    } catch {
      console.error(
        '  aviso: no se pudo reponer una cuenta local. '
        + 'Ejecuta `npm run seed:local` a mano.'
      );
    }
  }

} catch (error) {
  await cliente.query('ROLLBACK').catch(() => undefined);
  console.error('No se pudo limpiar la base de pruebas.', error);
  salida = 70;
} finally {
  cliente.release();
  await pool.end();
}
process.exit(salida);
