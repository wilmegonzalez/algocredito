/**
 * Da acceso al inquilino de rendimiento.
 *
 * Medir contra una empresa con un cliente no enseña nada: los cuellos de
 * botella que importan —tablas largas, agregados de cartera, reportes— solo
 * aparecen con volumen. Este usuario existe únicamente para medir.
 */
import bcrypt from 'bcryptjs';
import pg from 'pg';

const TENANT = '00000000-0000-4000-8000-0000000000ff';
const USER = '00000000-0000-4000-8000-0000000000fe';
const USERNAME = 'perfbench';
const PASSWORD = 'Rendimiento-2026-Local!';

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL
    ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito'
});
const client = await pool.connect();
try {
  await client.query('BEGIN');
  await client.query(
    `SELECT set_config('app.tenant_id', $1, true),
            set_config('app.branch_scope_enabled', 'true', true),
            set_config('app.branch_all', 'true', true)`,
    [TENANT]
  );
  const hash = await bcrypt.hash(PASSWORD, 10);
  await client.query(
    `INSERT INTO users (id, name, username, email, password_hash, is_active)
     VALUES ($1, 'Medición', $2, $3, $4, true)
     ON CONFLICT (id) DO UPDATE
       SET password_hash = EXCLUDED.password_hash, is_active = true`,
    [USER, USERNAME, `${USERNAME}@example.test`, hash]
  );
  const role = await client.query(
    `SELECT id FROM roles WHERE tenant_id = $1 AND is_owner = true LIMIT 1`,
    [TENANT]
  );
  if (!role.rowCount) throw new Error('El inquilino no tiene rol propietario.');
  await client.query(
    `INSERT INTO memberships (tenant_id, user_id, role, role_id, is_active)
     VALUES ($1, $2, 'ADMIN', $3, true)
     ON CONFLICT DO NOTHING`,
    [TENANT, USER, role.rows[0].id]
  );
  await client.query('COMMIT');
  console.log(JSON.stringify({ username: USERNAME, password: PASSWORD }));
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
  await pool.end();
}
