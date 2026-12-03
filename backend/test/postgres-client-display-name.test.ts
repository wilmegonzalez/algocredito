import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { clientNameSql, clientSearchTextSql } from '../src/shared/client-display-name.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';

/**
 * K0: la expresión central da el mismo nombre que las cuatro variantes que
 * reemplazó, con nombres con acentos, varias palabras, anonimizados y datos
 * antiguos con espacios sobrantes (aquí solo se recortan). Con el rol real.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: nombre visible de cliente equivalente al anterior', { skip: !enabled }, async (t) => {
  const { pool } = await import('../src/core/database/database.js');
  const tenantId = randomUUID();
  const ownerId = randomUUID();
  const setup = await pool.connect();
  try {
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    await setup.query(`INSERT INTO organizations (id, name, slug, currency, timezone) VALUES ($1, 'K0 Nombres', $2, 'DOP', 'America/Santo_Domingo')`,
      [tenantId, `k0-${tenantId.slice(0, 8)}`]);
    await setup.query(`INSERT INTO users (id, name, username, email, password_hash) VALUES ($1, 'Dueña K0', $2, $3, 'x')`,
      [ownerId, `k0-${ownerId.slice(0, 8)}`, `k0-${ownerId.slice(0, 8)}@example.test`]);
    const roleId = randomUUID();
    await setup.query(`INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1, $2, 'OWNER', 'Propietaria', ARRAY['*'], true, true)`, [roleId, tenantId]);
    await setup.query(`INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'OWNER', $3)`, [tenantId, ownerId, roleId]);
    const branch = (await setup.query(`SELECT id FROM branches WHERE tenant_id = $1 AND is_main`, [tenantId])).rows[0].id;
    const policy = randomUUID();
    await setup.query(`INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason) VALUES ($1, $2, 1, '{}', $3, 'K0')`,
      [policy, tenantId, '0'.repeat(64)]);
    const names: Array<[string, string]> = [
      ['Ana', 'Pérez'], ['José Miguel', 'De la Cruz Núñez'], ['María', 'Ñúñez-Ortíz'], ['Cliente', 'anonimizado-1a2b3c4d'],
      ['  Rosa ', ' Peña  ']
    ];
    for (const [first, last] of names) {
      await setup.query(`INSERT INTO clients (id, tenant_id, first_name, last_name, document_number, phone, created_by, approval_status, status,
          policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
        VALUES ($1, $2, $3, $4, $5, '8095550100', $6, 'APPROVED', 'ACTIVE', $7, '{}', $8, $8)`,
      [randomUUID(), tenantId, first, last, String(Math.floor(Math.random() * 1e10)).padStart(11, '0'), ownerId, policy, branch]);
    }
  } finally {
    setup.release();
  }
  t.after(() => purgeAsOwner(pool, [tenantId], [ownerId]));

  const db = await pool.connect();
  try {
    await db.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    const rows = (await db.query<{ fresh: string; trimmed: string; joined: string; ws: string; legacySearch: string; search: string }>(
      `SELECT ${clientNameSql('c')} AS fresh,
              trim(c.first_name || ' ' || c.last_name) AS trimmed,
              c.first_name || ' ' || c.last_name AS joined,
              concat_ws(' ', c.first_name, c.last_name) AS ws,
              concat_ws(' ', c.first_name, c.last_name, c.document_number) AS "legacySearch",
              ${clientSearchTextSql('c')} AS search
         FROM clients c WHERE c.tenant_id = $1 ORDER BY c.first_name`, [tenantId])).rows;
    assert.equal(rows.length, 5);
    for (const row of rows) {
      assert.equal(row.fresh, row.trimmed, 'igual a la variante recortada (71 usos)');
      // Con nombres recortados, idéntico también a las variantes sin recorte.
      if (row.joined === row.trimmed) {
        assert.equal(row.fresh, row.joined);
        assert.equal(row.fresh, row.ws);
        assert.equal(row.search, row.legacySearch);
      } else {
        // Dato antiguo con espacios: solo cambian los espacios de los extremos.
        assert.equal(row.fresh, row.joined.trim());
      }
    }
    assert.ok(rows.some((row) => row.fresh === 'José Miguel De la Cruz Núñez'));
  } finally {
    db.release();
  }
});
