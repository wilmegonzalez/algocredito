import type { PoolClient } from 'pg';

/**
 * Ejecuta una lectura sobre todas las sucursales de la empresa de la
 * transacción y restaura enseguida el alcance de sucursal de la petición.
 *
 * Para comprobaciones de integridad que son de la empresa y no de una
 * sucursal: la serie de números de préstamo o quién editó un préstamo que
 * después se trasladó. El aislamiento por empresa (RLS `tenant_isolation`)
 * sigue vigente; solo se abre el filtro de sucursal, y la lectura debe
 * devolver un dato acotado (un número, un sí o un no), nunca filas que la
 * persona no podría ver.
 */
export async function companyWideRead<T>(
  client: PoolClient,
  read: () => Promise<T>
): Promise<T> {
  const scope = await client.query<{ value: string | null }>(
    `SELECT current_setting('app.branch_all', true) AS value`
  );
  await client.query(`SELECT set_config('app.branch_all', 'true', true)`);
  try {
    return await read();
  } finally {
    await client.query(`SELECT set_config('app.branch_all', $1, true)`, [scope.rows[0]?.value ?? 'false']);
  }
}
