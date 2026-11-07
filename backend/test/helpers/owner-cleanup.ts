import assert from 'node:assert/strict';
import pg from 'pg';
import { purgeTenant } from './purge-tenant.js';

/**
 * Limpieza de una suite que prueba con el rol real de la aplicación.
 *
 * Vaciar una empresa suelta las guardas de los libros y exige ser dueño de las
 * tablas (ver purgeTenant), justo lo que el rol real no puede hacer. El arnés da
 * la conexión del dueño solo para esto; sin ella, la suite ya corre como dueño.
 * Antes confirma que las pruebas no corrieron con más privilegios de la cuenta.
 */
export async function purgeAsOwner(runtime: pg.Pool, tenantIds: string[], userIds: string[]): Promise<void> {
  const ownerUrl = process.env.SECURITY_SWEEP_OWNER_URL;
  if (ownerUrl) {
    const role = (await runtime.query<{ name: string; rolsuper: boolean; rolbypassrls: boolean; owned: number }>(
      `SELECT r.rolname AS name, r.rolsuper, r.rolbypassrls,
              (SELECT count(*)::int FROM pg_class c
                WHERE c.relowner = r.oid AND c.relnamespace = 'public'::regnamespace) AS owned
         FROM pg_roles r WHERE r.rolname = current_user`)).rows[0]!;
    assert.deepEqual(role, { name: role.name, rolsuper: false, rolbypassrls: false, owned: 0 }, 'el rol de las pruebas no es el real');
  }
  const pool = ownerUrl ? new pg.Pool({ connectionString: ownerUrl }) : runtime;
  const client = await pool.connect();
  try {
    for (const tenantId of tenantIds) {
      await purgeTenant(client, tenantId);
      const left = await client.query('SELECT 1 FROM organizations WHERE id = $1', [tenantId]);
      assert.equal(left.rowCount, 0, `la empresa ${tenantId} no se borró`);
    }
    await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds]);
  } finally {
    client.release();
    if (pool !== runtime) await pool.end();
  }
}
