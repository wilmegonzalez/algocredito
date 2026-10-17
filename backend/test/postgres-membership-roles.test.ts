import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as cash from '../src/modules/cash/cash.repository.js';
import * as cashiers from '../src/modules/cash/cash-cashiers.repository.js';
import * as officers from '../src/modules/cash/cash-officers.repository.js';
import * as users from '../src/modules/users/users.repository.js';
import * as vaults from '../src/modules/cash/cash-vault.repository.js';
import * as denomination from '../src/modules/cash/cash-denomination.repository.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';

const TEST_OPERATIONAL_DATE = '2026-08-01';
const TEST_EFFECTIVE_FROM = '2026-01-01';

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

async function context(
  client: PoolClient,
  tenantId: string,
  options: { all?: boolean; branchIds?: string[] } = {}
) {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, false),
            set_config('app.branch_scope_enabled', 'true', false),
            set_config('app.branch_all', $2, false),
            set_config('app.branch_ids', $3, false)`,
    [
      tenantId,
      options.all ? 'true' : 'false',
      (options.branchIds ?? []).join(',')
    ]
  );
}

test('PostgreSQL: varios roles por usuario, separados del perfil operativo de Caja', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 58);

    const suffix = randomUUID().slice(0, 8);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();
    const officerA = randomUUID();
    const cashierA = randomUUID();
    const generalA = randomUUID();
    const ownerRoleA = randomUUID();
    const cashierRoleA = randomUUID();
    const serviceRoleA = randomUUID();
    const collectorRoleA = randomUUID();
    const auditorRoleA = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Roles A',$2,'DOP','America/Santo_Domingo')`,
      [tenantA, `roles-a-${suffix}`]
    );
    await context(client, tenantA, { all: true });

    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES
       ($1,'Owner Roles A',$2,$3,'integration-test'),
       ($4,'Oficial Roles A',$5,$6,'integration-test'),
       ($7,'Cajero Roles A',$8,$9,'integration-test'),
       ($10,'General Roles A',$11,$12,'integration-test')`,
      [
        ownerA, `roles-owner-a-${suffix}`, `roles-owner-a-${suffix}@example.test`,
        officerA, `roles-officer-a-${suffix}`, `roles-officer-a-${suffix}@example.test`,
        cashierA, `roles-cashier-a-${suffix}`, `roles-cashier-a-${suffix}@example.test`,
        generalA, `roles-general-a-${suffix}`, `roles-general-a-${suffix}@example.test`
      ]
    );
    await client.query(
      `INSERT INTO roles (
         id,tenant_id,code,name,permissions,is_system,is_owner
       ) VALUES
       ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
       ($3,$2,'CASHIER','Cajero',
        ARRAY['cash.view','cash.sessions.operate']::text[],true,false),
       ($4,$2,'SERVICE','Servicio al cliente',
        ARRAY['clients.view','clients.create']::text[],false,false),
       ($5,$2,'COLLECTOR','Cobrador',
        ARRAY['payments.view','payments.create']::text[],false,false),
       ($6,$2,'AUDITOR','Auditor',
        ARRAY['audit.view','cash.reports.view']::text[],false,false)`,
      [ownerRoleA, tenantA, cashierRoleA, serviceRoleA, collectorRoleA, auditorRoleA]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'OWNER',$3),($1,$4,'CUSTOM',$5),
              ($1,$6,'CUSTOM',$5),($1,$7,'CUSTOM',$8)`,
      [
        tenantA, ownerA, ownerRoleA,
        officerA, cashierRoleA,
        cashierA,
        generalA, auditorRoleA
      ]
    );

    const membershipOf = async (userId: string) => {
      const result = await client.query(
        `SELECT id FROM memberships WHERE tenant_id = $1 AND user_id = $2`,
        [tenantA, userId]
      );
      return result.rows[0].id as string;
    };
    const cashierMembership = await membershipOf(cashierA);
    const generalMembership = await membershipOf(generalA);
    const officerMembership = await membershipOf(officerA);

    // --- 1. El trigger respalda el rol principal en la tabla puente -------
    let roles = await users.membershipRoles(client, tenantA, cashierMembership);
    assert.equal(roles.length, 1);
    assert.equal(roles[0].roleId, cashierRoleA);
    assert.equal(roles[0].isPrimary, true);

    // --- 2. Varios roles a la vez: Cajero + Servicio al cliente + Cobrador -
    await users.replaceAdditionalRoles(client, {
      tenantId: tenantA,
      membershipId: cashierMembership,
      userId: cashierA,
      primaryRoleId: cashierRoleA,
      roleIds: [serviceRoleA, collectorRoleA],
      actorId: ownerA
    });
    roles = await users.membershipRoles(client, tenantA, cashierMembership);
    assert.equal(roles.length, 3, 'El usuario conserva su rol principal y suma dos más.');
    assert.equal(roles.filter((row: any) => row.isPrimary).length, 1);

    // Los permisos efectivos son la unión de todos los roles.
    const effective = await users.effectivePermissions(
      client, tenantA, cashierMembership
    );
    for (const permission of [
      'cash.view', 'cash.sessions.operate',
      'clients.view', 'clients.create',
      'payments.view', 'payments.create'
    ]) {
      assert.ok(
        effective.includes(permission),
        `Los permisos efectivos incluyen ${permission}.`
      );
    }
    assert.equal(
      effective.includes('audit.view'), false,
      'No aparecen permisos de un rol que el usuario no tiene.'
    );

    // Quitar un rol adicional retira solo sus permisos, nunca el principal.
    await users.replaceAdditionalRoles(client, {
      tenantId: tenantA,
      membershipId: cashierMembership,
      userId: cashierA,
      primaryRoleId: cashierRoleA,
      roleIds: [serviceRoleA],
      actorId: ownerA
    });
    const afterRemoval = await users.effectivePermissions(
      client, tenantA, cashierMembership
    );
    assert.equal(afterRemoval.includes('payments.create'), false);
    assert.ok(afterRemoval.includes('cash.sessions.operate'), 'El rol principal se conserva.');
    assert.ok(afterRemoval.includes('clients.view'));

    // Un mismo rol no se duplica aunque se asigne dos veces.
    await client.query('SAVEPOINT duplicate_role');
    await assert.rejects(
      client.query(
        `INSERT INTO membership_roles (tenant_id, membership_id, user_id, role_id)
         VALUES ($1,$2,$3,$4)`,
        [tenantA, cashierMembership, cashierA, serviceRoleA]
      ),
      (cause: any) => cause.code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT duplicate_role');

    // --- 3. Tener el rol "Cajero" no otorga el perfil operativo ----------
    let operationalType = await client.query(
      `SELECT operational_type FROM memberships WHERE tenant_id=$1 AND user_id=$2`,
      [tenantA, cashierA]
    );
    assert.equal(
      operationalType.rows[0].operational_type, 'GENERAL',
      'El rol llamado Cajero no convierte al usuario en cajero operativo.'
    );

    // --- 4. Usuario General con permisos de consulta de Caja -------------
    const generalPermissions = await users.effectivePermissions(
      client, tenantA, generalMembership
    );
    assert.ok(
      generalPermissions.includes('cash.reports.view'),
      'Un usuario General puede tener permisos de consulta de Caja.'
    );
    operationalType = await client.query(
      `SELECT operational_type FROM memberships WHERE tenant_id=$1 AND user_id=$2`,
      [tenantA, generalA]
    );
    assert.equal(
      operationalType.rows[0].operational_type, 'GENERAL',
      'Tener permisos de Caja nunca convierte a nadie en cajero ni oficial.'
    );

    // --- 5. El perfil operativo se otorga solo por asignación explícita ---
    const branchResult = await client.query(
      `SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true`,
      [tenantA]
    );
    const mainA = branchResult.rows[0].id as string;
    const registerResult = await client.query(
      `SELECT id, currency FROM cash_registers
       WHERE tenant_id=$1 AND branch_id=$2 AND code='PRINCIPAL'`,
      [tenantA, mainA]
    );
    const registerMain = registerResult.rows[0].id as string;
    const currency = registerResult.rows[0].currency as string;

    await context(client, tenantA, { branchIds: [mainA] });
    const vaultMain = await vaults.ensureVault(client, {
      tenantId: tenantA, branchId: mainA, currency, actorId: ownerA
    });
    const assignment = await cashiers.createAssignment(client, {
      tenantId: tenantA, branchId: mainA, vaultId: vaultMain.id,
      cashRegisterId: registerMain, currency, cashierUserId: cashierA,
      reason: 'Habilitación desde la edición del usuario', actorId: ownerA,
      effectiveFrom: TEST_EFFECTIVE_FROM, effectiveUntil: null
    });
    await cash.setMembershipOperationalType(client, {
      tenantId: tenantA, userId: cashierA, operationalType: 'CASHIER'
    });
    operationalType = await client.query(
      `SELECT operational_type FROM memberships WHERE tenant_id=$1 AND user_id=$2`,
      [tenantA, cashierA]
    );
    assert.equal(operationalType.rows[0].operational_type, 'CASHIER');

    // Cambiar de rol no altera el tipo operativo.
    await client.query(
      `UPDATE memberships SET role_id = $3 WHERE tenant_id = $1 AND user_id = $2`,
      [tenantA, cashierA, serviceRoleA]
    );
    operationalType = await client.query(
      `SELECT operational_type FROM memberships WHERE tenant_id=$1 AND user_id=$2`,
      [tenantA, cashierA]
    );
    assert.equal(
      operationalType.rows[0].operational_type, 'CASHIER',
      'Cambiar el rol nunca cambia el perfil operativo.'
    );
    // El trigger movió el rol principal sin perder los adicionales.
    roles = await users.membershipRoles(client, tenantA, cashierMembership);
    assert.equal(
      roles.find((row: any) => row.isPrimary)?.roleId, serviceRoleA
    );
    assert.ok(
      roles.some((row: any) => row.roleId === cashierRoleA),
      'El rol anterior queda como adicional, no se pierde.'
    );

    // --- 6. Series de ingresos y egresos independientes (158: de la empresa)
    const date = new Date().toISOString().slice(0, 10);
    const income = await denomination.nextCashOperationCode(client, {
      tenantId: tenantA, kind: 'INCOME', operationalDate: date
    });
    const egress = await denomination.nextCashOperationCode(client, {
      tenantId: tenantA, kind: 'EGRESS', operationalDate: date
    });
    assert.equal(income, 'CJ-000001');
    assert.equal(egress, 'EG-000001', 'Cada serie lleva su propio consecutivo.');
    const secondIncome = await denomination.nextCashOperationCode(client, {
      tenantId: tenantA, kind: 'INCOME', operationalDate: date
    });
    assert.equal(secondIncome, 'CJ-000002');

    // --- 7. Retiro bloqueado por jornada abierta -------------------------
    await context(client, tenantA, { all: true });
    const session = await cash.openSession(client, {
      tenantId: tenantA, branchId: mainA, registerId: registerMain,
      actorId: ownerA, responsibleUserId: cashierA, currency,
      operationalDate: TEST_OPERATIONAL_DATE, openingAmount: 500,
      idempotencyKey: randomUUID(),
      sessionCode: `CAJ-ROLES-${suffix.toUpperCase()}`
    });
    const openSessions = await cash.activeRegisterSessions(
      client, tenantA, registerMain
    );
    assert.ok(
      openSessions > 0,
      'Con la jornada abierta, el guard de retiro encuentra estado pendiente.'
    );

    // Resuelta la jornada, el retiro sí procede y conserva el historial.
    await client.query(
      `UPDATE cash_sessions SET status = 'CLOSED', closed_at = CURRENT_TIMESTAMP
       WHERE tenant_id = $1 AND id = $2`,
      [tenantA, session.id]
    );
    assert.equal(
      await cash.activeRegisterSessions(client, tenantA, registerMain), 0
    );
    await context(client, tenantA, { branchIds: [mainA] });
    const disabled = await cashiers.disableAssignment(client, {
      tenantId: tenantA, assignmentId: assignment.id, actorId: ownerA,
      reason: 'Retiro del perfil operativo desde la edición del usuario'
    });
    assert.equal(disabled.status, 'INACTIVE');
    await cash.setMembershipOperationalType(client, {
      tenantId: tenantA, userId: cashierA, operationalType: 'GENERAL'
    });

    // --- 8. El historial se conserva íntegro tras el retiro --------------
    const history = await cashiers.assignmentById(client, tenantA, assignment.id);
    assert.ok(history, 'La asignación retirada nunca se borra.');
    assert.equal(history.branch_id, mainA);
    assert.equal(history.vault_id, vaultMain.id);
    assert.equal(history.cash_register_id, registerMain);
    assert.equal(
      history.disabled_reason,
      'Retiro del perfil operativo desde la edición del usuario'
    );
    // La serie de la empresa continúa: retirar a un cajero no reinicia ni
    // libera números (158).
    assert.equal(
      await denomination.nextCashOperationCode(client, { tenantId: tenantA, kind: 'INCOME', operationalDate: date }),
      'CJ-000003'
    );
    assert.equal(
      await denomination.nextCashOperationCode(client, { tenantId: tenantA, kind: 'EGRESS', operationalDate: date }),
      'EG-000002'
    );

    // Retirado el perfil, deja de ser elegible para recibir fondos.
    const eligible = await cashiers.assignedCashierForRegister(
      client, tenantA, registerMain, TEST_OPERATIONAL_DATE
    );
    assert.equal(
      eligible, undefined,
      'Solo un cajero activo aparece para recibir fondos y abrir caja.'
    );

    // Sus roles y permisos siguen intactos: retirar el perfil no los toca.
    const rolesAfterWithdrawal = await users.effectivePermissions(
      client, tenantA, cashierMembership
    );
    assert.ok(rolesAfterWithdrawal.includes('clients.view'));

    // --- 9. Restricción por sucursal y bóveda del oficial ----------------
    const officerAssignment = await officers.createAssignment(client, {
      tenantId: tenantA, branchId: mainA, vaultId: vaultMain.id,
      officerUserId: officerA, reason: 'Habilitación del oficial de la bóveda',
      actorId: ownerA, effectiveFrom: TEST_EFFECTIVE_FROM, effectiveUntil: null
    });
    assert.equal(officerAssignment.status, 'ACTIVE');
    const eligibleOfficers = await officers.activeOfficerForVault(
      client, tenantA, vaultMain.id, TEST_OPERATIONAL_DATE
    );
    assert.deepEqual(eligibleOfficers, [officerA]);
    assert.equal(
      eligibleOfficers.includes(generalA), false,
      'Solo un oficial activo administra la bóveda, nunca por permisos.'
    );
    void officerMembership;

    // --- 10. Aislamiento entre tenants -----------------------------------
    await context(client, tenantA, { all: true });
    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Roles B',$2,'DOP','America/Santo_Domingo')`,
      [tenantB, `roles-b-${suffix}`]
    );
    await context(client, tenantB, { all: true });
    const crossTenant = await client.query(
      'SELECT id FROM membership_roles WHERE membership_id = $1',
      [cashierMembership]
    );
    assert.equal(
      crossTenant.rowCount, 0,
      'RLS oculta los roles asignados de otra empresa.'
    );
    const crossTenantPermissions = await users.effectivePermissions(
      client, tenantB, cashierMembership
    );
    assert.deepEqual(
      crossTenantPermissions, [],
      'La unión de permisos nunca cruza de una empresa a otra.'
    );
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
