import assert from 'node:assert/strict';

/** Pool o cliente: a esta comprobación le basta con poder consultar. */
interface Consultable {
  query(text: string, values?: unknown[]): Promise<{ rows: any[] }>;
}

/**
 * Comprueba que el esquema incluye una migración, con o sin baseline.
 *
 * Preguntar `SELECT 1 FROM schema_migrations WHERE version = 62` solo acierta
 * en una base que ejecutó los archivos uno por uno. Una instalación nueva
 * arranca de un baseline canónico y registra una única fila `baseline_vNNN`
 * que representa el resultado de todas las migraciones hasta NNN —así se
 * construye a propósito, para no fingir que ejecutó una historia que no
 * ejecutó—. Contra esa base la pregunta devolvía cero filas y la prueba
 * moría en su primera línea.
 *
 * El efecto era el peor posible: no un fallo ruidoso de lo que se quería
 * probar, sino veintitrés pruebas de integración —caja, bóveda, custodia,
 * transferencias, diferencias, contabilidad, RLS— cayendo antes de tocar
 * nada. La cobertura adversarial existía y no corría.
 *
 * La regla real es la misma que aplica el instalador: la versión N está en el
 * esquema si hay una fila directa N, o si hay un baseline de versión >= N.
 */
export async function assertSchemaIncludes(
  client: Consultable,
  version: number
): Promise<void> {
  const result = await client.query(
    `SELECT
       count(*) FILTER (WHERE version = $1)::int AS directa,
       count(*) FILTER (
         WHERE name ~ '^baseline_v[0-9]{3,}$' AND version >= $1
       )::int AS baseline
     FROM schema_migrations`,
    [version]
  );
  const { directa, baseline } = result.rows[0];
  assert.ok(
    directa > 0 || baseline > 0,
    `Aplica el upgrade ${String(version).padStart(3, '0')}: `
      + 'la base no lo tiene ni directamente ni dentro de un baseline.'
  );
}
