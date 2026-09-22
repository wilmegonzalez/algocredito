import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as cashRepository from '../src/modules/cash/cash.repository.js';
import * as readiness from '../src/modules/readiness/readiness.repository.js';
import {
  readinessStage,
  setupChecklist
} from '../src/modules/readiness/readiness.rules.js';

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

async function context(client: PoolClient, tenantId: string) {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, false),
            set_config('app.branch_scope_enabled', 'true', false),
            set_config('app.branch_all', 'true', false),
            set_config('app.branch_ids', '', false)`,
    [tenantId]
  );
}

test('PostgreSQL: identificación dominicana, módulo de Caja y estado de preparación', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const migration = await client.query<{ ready: boolean }>(
      'SELECT coalesce(max(version),0) >= 64 AS ready FROM schema_migrations'
    );
    assert.equal(migration.rows[0]?.ready, true, 'Schema incluye resultado del upgrade 064.');

    const suffix = randomUUID().slice(0, 8);
    const tenantId = randomUUID();
    const ownerId = randomUUID();
    const ownerRoleId = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Financiera RD',$2,'DOP','America/Santo_Domingo')`,
      [tenantId, `rd-${suffix}`]
    );
    await context(client, tenantId);
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Propietario RD',$2,$3,'integration-test')`,
      [ownerId, `rd-owner-${suffix}`, `rd-owner-${suffix}@example.test`]
    );
    await client.query(
      `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
      [ownerRoleId, tenantId]
    );
    // MFA activo exige secreto cifrado: se usan valores de prueba, nunca
    // credenciales reales.
    await client.query(
      `INSERT INTO memberships (
         tenant_id, user_id, role, role_id, operational_type,
         mfa_enabled, mfa_secret_ciphertext, mfa_secret_iv, mfa_secret_auth_tag,
         mfa_key_version
       ) VALUES ($1,$2,'OWNER',$3,'GENERAL',true,'test-ciphertext','test-iv','test-tag',1)`,
      [tenantId, ownerId, ownerRoleId]
    );

    // --- 1. La identificación fiscal se valida contra su tipo declarado ---
    await client.query('SAVEPOINT bad_rnc');
    await assert.rejects(
      client.query(
        `UPDATE organizations SET tax_id_type='RNC', tax_id='130-86234-5'
         WHERE id=$1`,
        [tenantId]
      ),
      (cause: any) => cause.code === '23514'
        && String(cause.constraint) === 'organizations_tax_id_valid_064'
    );
    await client.query('ROLLBACK TO SAVEPOINT bad_rnc');

    await client.query('SAVEPOINT cedula_as_rnc');
    await assert.rejects(
      client.query(
        `UPDATE organizations SET tax_id_type='CEDULA', tax_id='130-86234-6'
         WHERE id=$1`,
        [tenantId]
      ),
      (cause: any) => cause.code === '23514'
    );
    await client.query('ROLLBACK TO SAVEPOINT cedula_as_rnc');

    await client.query(
      `UPDATE organizations
       SET tax_id_type='RNC', tax_id='130-86234-6',
           contact_phone='809-555-1234', contact_email='contacto@financiera.do',
           legal_name='Financiera RD SRL', address='Calle Principal 1',
           province='Santiago', municipality='Santiago de los Caballeros'
       WHERE id=$1`,
      [tenantId]
    );

    // --- 2. Un teléfono no dominicano se rechaza -------------------------
    await client.query('SAVEPOINT bad_phone');
    await assert.rejects(
      client.query(
        `UPDATE organizations SET contact_phone='800-555-1234' WHERE id=$1`,
        [tenantId]
      ),
      (cause: any) => cause.code === '23514'
        && String(cause.constraint) === 'organizations_contact_phone_valid_064'
    );
    await client.query('ROLLBACK TO SAVEPOINT bad_phone');

    // --- 3. Caja apagada nunca exige jornada -----------------------------
    // La empresa nace en modalidad sencilla.
    const initialModule = await cashRepository.cashModuleEnabled(client, tenantId);
    assert.equal(initialModule, false, 'una empresa nueva no usa Caja.');

    // La fila de cash_settings ya existe: se intenta encender la exigencia.
    await client.query(
      `UPDATE cash_settings
       SET require_session_for_non_privileged = true, updated_by = $2
       WHERE tenant_id = $1`,
      [tenantId, ownerId]
    );
    // El trigger la vuelve a apagar porque el módulo está deshabilitado.
    const settingsWithoutCash = await cashRepository.settings(client, tenantId);
    assert.equal(settingsWithoutCash.cashModuleEnabled, false);
    assert.equal(
      settingsWithoutCash.requireSessionForNonPrivileged, false,
      'Con Caja apagada, un pago manual nunca exige abrir jornada.'
    );

    // Habilitada, la empresa vuelve a decidir su política.
    await client.query(
      'UPDATE organizations SET cash_module_enabled = true WHERE id = $1',
      [tenantId]
    );
    await client.query(
      `UPDATE cash_settings SET require_session_for_non_privileged = true
       WHERE tenant_id = $1`,
      [tenantId]
    );
    const settingsWithCash = await cashRepository.settings(client, tenantId);
    assert.equal(settingsWithCash.cashModuleEnabled, true);
    assert.equal(settingsWithCash.requireSessionForNonPrivileged, true);

    // Y al apagarla otra vez, la exigencia cae con ella.
    await client.query(
      'UPDATE organizations SET cash_module_enabled = false WHERE id = $1',
      [tenantId]
    );
    const settingsAfterDisable = await cashRepository.settings(client, tenantId);
    assert.equal(
      settingsAfterDisable.requireSessionForNonPrivileged, false,
      'Apagar el módulo apaga la jornada obligatoria en la propia tabla.'
    );
    const stored = await client.query(
      `SELECT require_session_for_non_privileged AS required
       FROM cash_settings WHERE tenant_id = $1`,
      [tenantId]
    );
    assert.equal(stored.rows[0].required, false);

    // --- 4. Estado de preparación derivado de datos reales ---------------
    const state = await readiness.tenantState(client, tenantId);
    assert.equal(state.cashModuleEnabled, false);
    assert.equal(state.emailEnabled, false);
    assert.equal(state.activeOwners, 1);
    assert.equal(state.ownersWithMfa, 1);
    assert.equal(state.activeMainBranches, 1, 'la sucursal principal se crea sola.');

    // Sin productos ni plantilla todavía: no puede salir a producción.
    const early = setupChecklist(state);
    assert.notEqual(readinessStage(early), 'LISTA_PARA_PRODUCCION');
    assert.ok(
      early.some(
        (item) => item.key === 'loans.products' && item.status === 'PENDING'
      ),
      'falta configurar un producto de préstamo.'
    );
    // Los requisitos de Caja no aplican porque el módulo está apagado.
    assert.ok(
      early.filter((item) => item.key.startsWith('cash.'))
        .every((item) => item.status === 'NOT_APPLICABLE'),
      'Caja apagada no bloquea la salida a producción.'
    );

    // --- 5. Esquema y RLS que el checklist verifica -----------------------
    const version = await readiness.schemaVersion(client);
    assert.ok(version >= 64, 'el esquema incluye el upgrade 064.');
    const rls = await readiness.rlsCoverage(client);
    assert.equal(
      rls.forced, rls.total,
      'todas las tablas sensibles tienen RLS forzada.'
    );

    // --- 6. Aislamiento por tenant ---------------------------------------
    const otherTenant = randomUUID();
    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Otra RD',$2,'DOP','America/Santo_Domingo')`,
      [otherTenant, `rd-b-${suffix}`]
    );
    await context(client, otherTenant);
    const foreign = await client.query(
      'SELECT count(*)::int AS count FROM cash_settings WHERE tenant_id = $1',
      [tenantId]
    );
    assert.equal(
      foreign.rows[0].count, 0,
      'RLS impide leer la configuración de otra empresa.'
    );
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end();
  }
});
