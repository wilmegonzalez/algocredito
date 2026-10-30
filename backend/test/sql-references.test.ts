import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

/**
 * Ninguna consulta puede nombrar una tabla derivada que no exista.
 *
 * El motivo de esta prueba es un fallo concreto. Al reescribir la consulta
 * mensual del panel, una edición automática insertó las referencias
 * `(SELECT window_start FROM bounds)` pero no llegó a insertar el
 * `WITH bounds AS (...)` que las define. TypeScript no ve dentro de una
 * plantilla de texto, y ninguna de las 513 pruebas ejecuta SQL real, así que
 * todo quedó en verde mientras el panel devolvía 500 en producción.
 *
 * Lo que se comprueba aquí es barato y no necesita base de datos: cada nombre
 * que aparece tras `FROM` o `JOIN` tiene que ser una tabla o vista del
 * esquema, una tabla derivada definida en esa misma consulta, o un alias
 * declarado en ella. Si no es ninguna de las tres, la consulta está rota.
 */

const BACKEND_ROOT = new URL('..', import.meta.url).pathname;
const DATABASE_ROOT = join(BACKEND_ROOT, '..', 'database');

/** Palabras que siguen a FROM/JOIN sin ser el nombre de una relación. */
const PALABRAS_SQL = new Set([
  'lateral', 'only', 'select', 'values', 'unnest', 'generate_series', 'rows'
]);

/** Los catálogos del propio PostgreSQL no salen de ninguna migración. */
function esCatalogo(nombre: string): boolean {
  return nombre.startsWith('pg_') || nombre === 'information_schema';
}

function archivosTypeScript(dir: string, acc: string[] = []): string[] {
  for (const entrada of readdirSync(dir)) {
    const ruta = join(dir, entrada);
    if (statSync(ruta).isDirectory()) archivosTypeScript(ruta, acc);
    else if (ruta.endsWith('.ts')) acc.push(ruta);
  }
  return acc;
}

/** Tablas y vistas que el esquema define, leídas del SQL del repositorio. */
function objetosDelEsquema(): Set<string> {
  const objetos = new Set<string>();
  for (const archivo of [...readdirSync(DATABASE_ROOT).filter(name => name.endsWith('.sql')), ...readdirSync(join(DATABASE_ROOT, 'admin')).filter(name => name.endsWith('.sql')).map(name => join('admin', name))]) {
    if (!archivo.endsWith('.sql')) continue;
    const sql = readFileSync(join(DATABASE_ROOT, archivo), 'utf8');
    const patron =
      /CREATE\s+(?:OR\s+REPLACE\s+)?(?:UNLOGGED\s+)?(?:TABLE|VIEW|MATERIALIZED\s+VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/gi;
    for (const encontrado of sql.matchAll(patron)) {
      objetos.add(encontrado[1]!.toLowerCase());
    }
  }
  return objetos;
}

/** Nombres que la propia consulta introduce: tablas derivadas y alias. */
function nombresLocales(sql: string): Set<string> {
  const locales = new Set<string>();
  // `WITH x AS (`, `, x AS (`, y las variantes MATERIALIZED.
  const derivadas =
    /(?:\bWITH\s+|,\s*)([a-z_][a-z0-9_]*)\s+AS\s+(?:NOT\s+)?(?:MATERIALIZED\s+)?\(/gi;
  for (const encontrado of sql.matchAll(derivadas)) {
    locales.add(encontrado[1]!.toLowerCase());
  }
  // Alias de subconsulta: `) AS paid ON`, `) paid ON`.
  for (const encontrado of sql.matchAll(
    /\)\s*(?:AS\s+)?([a-z_][a-z0-9_]*)\s*(?:ON|WHERE|GROUP|ORDER|,|\))/gi
  )) {
    locales.add(encontrado[1]!.toLowerCase());
  }
  // Alias de tabla: `FROM loans l`, `JOIN clients AS c`.
  for (const encontrado of sql.matchAll(
    /\b(?:FROM|JOIN)\s+[a-z_][a-z0-9_.]*\s+(?:AS\s+)?([a-z_][a-z0-9_]*)\b/gi
  )) {
    locales.add(encontrado[1]!.toLowerCase());
  }
  return locales;
}

test('ninguna consulta referencia una tabla derivada inexistente', () => {
  const objetos = objetosDelEsquema();
  assert.ok(
    objetos.size > 100,
    `Se esperaban más de cien tablas en el esquema; se leyeron ${objetos.size}. ` +
      'Si la ruta de las migraciones cambió, esta prueba deja de comprobar nada.'
  );

  const rotas: string[] = [];
  for (const archivo of archivosTypeScript(join(BACKEND_ROOT, 'src'))) {
    const fuente = readFileSync(archivo, 'utf8');
    const relativo = archivo.slice(BACKEND_ROOT.length);
    for (const consulta of fuente.matchAll(/\.query(?:<[^>]*>)?\(\s*`([\s\S]*?)`/g)) {
      const sql = consulta[1]!;
      /*
       * Las consultas armadas por trozos quedan fuera. Un literal con `${…}`
       * no contiene la consulta entera —sus tablas derivadas pueden estar
       * definidas en otra constante— y comprobarlo aquí solo daría falsos
       * positivos. Es una limitación conocida: lo que se cubre es la consulta
       * escrita de una pieza, que es donde ocurrió el fallo.
       */
      if (sql.includes('${')) continue;
      const locales = nombresLocales(sql);
      for (const referencia of sql.matchAll(
        /\b(?:FROM|JOIN)\s+(?:public\.)?([a-z_][a-z0-9_]*)\s*(\()?/gi
      )) {
        const nombre = referencia[1]!.toLowerCase();
        // `FROM alguna_funcion(...)` no nombra una relación del esquema.
        if (referencia[2] === '(') continue;
        if (PALABRAS_SQL.has(nombre) || esCatalogo(nombre)) continue;
        if (objetos.has(nombre) || locales.has(nombre)) continue;
        rotas.push(`${relativo}: "${nombre}" no es tabla, vista ni derivada de esa consulta`);
      }
    }
  }

  assert.deepEqual(
    [...new Set(rotas)],
    [],
    'Hay consultas que nombran relaciones inexistentes:\n' +
      [...new Set(rotas)].join('\n')
  );
});
