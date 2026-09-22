import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import { teamMembers } from '../src/modules/users/users.repository.js';

/**
 * La fila canónica del equipo, ejecutada contra PostgreSQL real.
 *
 * Las pruebas anteriores comprobaban que la consulta **mencionara** cada
 * campo, no que corriera. Por eso una columna inexistente
 * (`cash_sessions.cashier_user_id`) pasó desapercibida y dejó sin cargar
 * Seguridad → Usuarios y Horarios de acceso, que piden la misma lista. Aquí se
 * ejecuta de verdad: si una columna no existe, esto falla.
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

async function context(client: PoolClient, tenantId: string) {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, false),
            set_config('app.branch_scope_enabled', 'true', false),
            set_config('app.branch_all', 'true', false),
            set_config('app.branch_ids', '', false)`,
    [tenantId]
  );
}

test('PostgreSQL: la fila canónica del equipo se ejecuta y trae todo el estado', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const suffix = randomUUID().slice(0, 8);
    const tenantId = randomUUID();
    const ownerId = randomUUID();
    const memberId = randomUUID();
    const ownerRoleId = randomUUID();
    const memberRoleId = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Censo',$2,'DOP','America/Santo_Domingo')`,
      [tenantId, `censo-${suffix}`]
    );
    await context(client, tenantId);
    await client.query(
      `INSERT INTO users (id,name,given_name,family_name,username,email,password_hash)
       VALUES ($1,'Propietario Censo','Propietario','Censo',$2,$3,'integration-test'),
              ($4,'Cajero Censo','Cajero','Censo',$5,$6,'integration-test')`,
      [
        ownerId, `censo-owner-${suffix}`, `censo-owner-${suffix}@example.test`,
        memberId, `censo-member-${suffix}`, `censo-member-${suffix}@example.test`
      ]
    );
    await client.query(
      `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
              ($3,$2,'CASHIER','Cajero',
               ARRAY['cash.view','payments.view']::text[],true,false)`,
      [ownerRoleId, tenantId, memberRoleId]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'OWNER',$3),($1,$4,'CUSTOM',$5)`,
      [tenantId, ownerId, ownerRoleId, memberId, memberRoleId]
    );

    // Función operativa de negocio: es el eje que decide la elegibilidad.
    await client.query(
      `INSERT INTO business_officer_assignments (
         tenant_id, officer_user_id, status, reason, assigned_by
       ) VALUES ($1,$2,'ACTIVE','Alta para la prueba del censo.',$3)`,
      [tenantId, memberId, ownerId]
    );

    const rows = await teamMembers(client, tenantId);
    assert.equal(rows.length, 2, 'Se listan los dos miembros.');

    const member = rows.find((row: any) => row.userId === memberId) as any;
    assert.ok(member, 'El miembro aparece en el censo.');

    // Cada campo que la pantalla necesita viaja en la misma fila: si el
    // guardado devolviera menos, las columnas quedarían vacías hasta
    // recargar el navegador.
    for (const field of [
      'id', 'userId', 'name', 'firstName', 'lastName', 'username', 'email',
      'isActive', 'roleId', 'roleCode', 'roleName', 'permissions',
      'operationalType', 'roles', 'effectivePermissions',
      'primaryBranchId', 'primaryBranchName', 'branches',
      'cashierStatus', 'officerStatus', 'businessOfficerStatus',
      'assignedClients', 'assignedActiveLoans',
      'incomeSequencePrefix', 'egressSequencePrefix',
      'cashSessionId', 'cashSessionStatus',
      'mustChangePassword', 'mfaEnabled', 'createdAt'
    ]) {
      assert.ok(field in member, `falta el campo ${field}`);
    }

    assert.equal(member.businessOfficerStatus, 'ACTIVE');
    assert.equal(member.assignedClients, 0);
    assert.equal(member.assignedActiveLoans, 0);
    // La sucursal principal se asigna sola al crear la membresía.
    assert.ok(member.primaryBranchName, 'Tiene sucursal principal.');
    assert.equal(Array.isArray(member.roles), true);

    // Filtrar por una membresía devuelve exactamente esa fila: es lo que
    // usa la respuesta del guardado.
    const single = await teamMembers(client, tenantId, member.id);
    assert.equal(single.length, 1);
    assert.equal((single[0] as any).userId, memberId);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
