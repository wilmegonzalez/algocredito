import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool } from 'pg';

test('PostgreSQL 225: la cuenta runtime puede consultar reservas y el SQL directo no puede reservar ni liberar', {
  skip: process.env.EXTERNAL_INTEREST_225_TEST !== '1'
}, async () => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const connectionString = process.env.APP_TEST_RUNTIME_DATABASE_URL;
  assert.ok(connectionString, 'Use the runtime role of the disposable schema 225 database');
  const pool = new Pool({ connectionString });
  try {
    const privileges = (await pool.query<{
      dangerous_role: boolean;
      owner_access: boolean;
      deployed: boolean;
      read_reservations: boolean;
    }>(`SELECT r.rolsuper OR r.rolbypassrls AS dangerous_role,
      (SELECT bool_or(pg_has_role(current_user,c.relowner,'MEMBER')) FROM pg_class c
        WHERE c.oid IN ('public.external_interest_reservations_225'::regclass,'public.external_interest_fences_225'::regclass))
        AS owner_access,
      EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=225) AS deployed,
      has_table_privilege('public.external_interest_reservations_225','SELECT') AS read_reservations
      FROM pg_roles r WHERE r.rolname=current_user`)).rows[0];
    assert.deepEqual(privileges, {
      dangerous_role: false, owner_access: false, deployed: true, read_reservations: true
    });
    for (const sql of [
      'INSERT INTO public.external_interest_reservations_225 DEFAULT VALUES',
      "UPDATE public.external_interest_reservations_225 SET release_kind='EXPIRED' WHERE false",
      'DELETE FROM public.external_interest_reservations_225 WHERE false',
      'TRUNCATE public.external_interest_reservations_225',
      'SELECT revision FROM public.external_interest_fences_225',
      'SELECT public.external_interest_take_fence_225(NULL::uuid,NULL::uuid)'
    ]) {
      await assert.rejects(async () => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(sql);
        } finally {
          await client.query('ROLLBACK');
          client.release();
        }
      }, { code: '42501' }, sql);
    }
  } finally {
    await pool.end();
  }
});
