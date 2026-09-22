import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as cash from '../src/modules/cash/cash.repository.js';
import * as cashiers from '../src/modules/cash/cash-cashiers.repository.js';
import * as vaults from '../src/modules/cash/cash-vault.repository.js';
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

test('PostgreSQL: cajero y oficial de caja, sucursal propia, secuencias y aislamiento', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 52);

    const suffix = randomUUID().slice(0, 8);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();
    const officerA = randomUUID();
    const cashierMain = randomUUID();
    const cashierNorth = randomUUID();
    const ownerRoleA = randomUUID();
    const officerRoleA = randomUUID();
    const cashierRoleA = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Cajeros A',$2,'DOP','America/Santo_Domingo')`,
      [tenantA, `cashiers-a-${suffix}`]
    );
    await context(client, tenantA, { all: true });

    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES
       ($1,'Owner Cajeros A',$2,$3,'integration-test'),
       ($4,'Oficial de Caja A',$5,$6,'integration-test'),
       ($7,'Cajero Principal A',$8,$9,'integration-test'),
       ($10,'Cajero Norte A',$11,$12,'integration-test')`,
      [
        ownerA, `cashiers-owner-a-${suffix}`, `cashiers-owner-a-${suffix}@example.test`,
        officerA, `cashiers-officer-a-${suffix}`, `cashiers-officer-a-${suffix}@example.test`,
        cashierMain, `cashiers-main-a-${suffix}`, `cashiers-main-a-${suffix}@example.test`,
        cashierNorth, `cashiers-north-a-${suffix}`, `cashiers-north-a-${suffix}@example.test`
      ]
    );
    await client.query(
      `INSERT INTO roles (
         id,tenant_id,code,name,permissions,is_system,is_owner
       ) VALUES
       ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
       ($3,$2,'CASH_OFFICER','Oficial de caja',
        ARRAY[
          'cash.view','cash.cashiers.manage','cash.sessions.open',
          'cash.sessions.fund','cash.sessions.review','cash.sessions.approve',
          'cash.movements.create'
        ]::text[],true,false),
       ($4,$2,'CASHIER','Cajero',
        ARRAY['cash.view','cash.sessions.operate','cash.movements.create']::text[],
        true,false)`,
      [ownerRoleA, tenantA, officerRoleA, cashierRoleA]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES
       ($1,$2,'OWNER',$3),
       ($1,$4,'CUSTOM',$5),
       ($1,$6,'CUSTOM',$7),
       ($1,$8,'CUSTOM',$7)`,
      [
        tenantA, ownerA, ownerRoleA,
        officerA, officerRoleA,
        cashierMain, cashierRoleA,
        cashierNorth
      ]
    );

    const mainAResult = await client.query(
      `SELECT id FROM branches
       WHERE tenant_id=$1 AND is_main=true AND status='ACTIVE'`,
      [tenantA]
    );
    assert.equal(mainAResult.rowCount, 1);
    const mainA = mainAResult.rows[0].id as string;
    const northAResult = await client.query(
      `INSERT INTO branches (
         tenant_id,code,name,status,is_main,timezone,created_by
       ) VALUES ($1,'NORTE','Sucursal Norte','ACTIVE',false,
                 'America/Santo_Domingo',$2)
       RETURNING id`,
      [tenantA, ownerA]
    );
    const northA = northAResult.rows[0].id as string;

    // El cajero del norte también opera en su propia sucursal (además de la
    // asignación por defecto a la sucursal principal del tenant).
    await client.query(
      `INSERT INTO user_branch_assignments (tenant_id,user_id,branch_id,is_primary,assigned_by)
       VALUES ($1,$2,$3,false,$4)`,
      [tenantA, cashierNorth, northA, ownerA]
    );

    const registerMainResult = await client.query(
      `SELECT id, currency FROM cash_registers
       WHERE tenant_id=$1 AND branch_id=$2 AND code='PRINCIPAL'`,
      [tenantA, mainA]
    );
    assert.equal(registerMainResult.rowCount, 1, 'La sucursal principal ya trae su caja por defecto.');
    const registerMain = registerMainResult.rows[0].id as string;
    const currency = registerMainResult.rows[0].currency as string;
    const registerNorthResult = await client.query(
      `SELECT id FROM cash_registers
       WHERE tenant_id=$1 AND branch_id=$2 AND code='PRINCIPAL'`,
      [tenantA, northA]
    );
    assert.equal(registerNorthResult.rowCount, 1, 'La sucursal norte también trae su caja por defecto.');
    const registerNorth = registerNorthResult.rows[0].id as string;

    // El oficial de caja está limitado a su propia sucursal (mainA).
    await context(client, tenantA, { branchIds: [mainA] });

    const vaultMain = await vaults.ensureVault(client, {
      tenantId: tenantA, branchId: mainA, currency, actorId: officerA
    });
    const assignment = await cashiers.createAssignment(client, {
      tenantId: tenantA,
      branchId: mainA,
      vaultId: vaultMain.id,
      cashRegisterId: registerMain,
      currency,
      cashierUserId: cashierMain,
      reason: 'Habilitación inicial del cajero principal',
      actorId: officerA,
      effectiveFrom: TEST_EFFECTIVE_FROM,
      effectiveUntil: null
    });
    assert.equal(assignment.status, 'ACTIVE');
    assert.equal(assignment.cashierUserId, cashierMain);
    assert.equal(assignment.vaultId, vaultMain.id);

    const foundActive = await cashiers.assignedCashierForRegister(
      client, tenantA, registerMain, TEST_OPERATIONAL_DATE
    );
    assert.equal(foundActive, cashierMain);

    // Un cajero tiene una sola caja propia: no puede haber dos cajeros
    // activos en la misma caja.
    await client.query('SAVEPOINT one_active_register');
    await assert.rejects(
      cashiers.createAssignment(client, {
        tenantId: tenantA,
        branchId: mainA,
        vaultId: vaultMain.id,
        cashRegisterId: registerMain,
        currency,
        cashierUserId: officerA,
        reason: 'Intento de doble asignación sobre la misma caja',
        actorId: officerA,
        effectiveFrom: TEST_EFFECTIVE_FROM,
        effectiveUntil: null
      }),
      (cause: any) => cause.code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT one_active_register');

    // Tampoco puede el mismo cajero tener dos cajas activas en la misma
    // moneda a la vez.
    const secondRegister = await cash.createRegister(client, {
      tenantId: tenantA,
      branchId: mainA,
      code: 'SECUNDARIA',
      name: 'Caja secundaria',
      registerType: 'PHYSICAL',
      currency,
      isDefault: false,
      actorId: ownerA
    });
    await client.query('SAVEPOINT one_active_cashier');
    await assert.rejects(
      cashiers.createAssignment(client, {
        tenantId: tenantA,
        branchId: mainA,
        vaultId: vaultMain.id,
        cashRegisterId: secondRegister.id,
        currency,
        cashierUserId: cashierMain,
        reason: 'Intento de doble caja para el mismo cajero',
        actorId: officerA,
        effectiveFrom: TEST_EFFECTIVE_FROM,
        effectiveUntil: null
      }),
      (cause: any) => cause.code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT one_active_cashier');

    // Prepara de antemano la bóveda de la sucursal norte (bajo un contexto
    // sin restricción) para que el rechazo por RLS que sigue sea
    // inequívocamente por sucursal, no por falta de bóveda.
    await context(client, tenantA, { all: true });
    const vaultNorth = await vaults.ensureVault(client, {
      tenantId: tenantA, branchId: northA, currency, actorId: officerA
    });

    // El oficial de la sucursal principal no puede asignar cajeros de otra
    // sucursal: RLS lo bloquea aunque el permiso de aplicación lo permitiera.
    await context(client, tenantA, { branchIds: [mainA] });
    await client.query('SAVEPOINT cross_branch_assignment');
    await assert.rejects(
      cashiers.createAssignment(client, {
        tenantId: tenantA,
        branchId: northA,
        vaultId: vaultNorth.id,
        cashRegisterId: registerNorth,
        currency,
        cashierUserId: cashierNorth,
        reason: 'Intento fuera de sucursal autorizada',
        actorId: officerA,
        effectiveFrom: TEST_EFFECTIVE_FROM,
        effectiveUntil: null
      }),
      (cause: any) => cause.code === '42501'
    );
    await client.query('ROLLBACK TO SAVEPOINT cross_branch_assignment');

    // Con el contexto correcto (sucursal norte autorizada), la asignación sí
    // se puede crear.
    await context(client, tenantA, { branchIds: [northA] });
    const northAssignment = await cashiers.createAssignment(client, {
      tenantId: tenantA,
      branchId: northA,
      vaultId: vaultNorth.id,
      cashRegisterId: registerNorth,
      currency,
      cashierUserId: cashierNorth,
      reason: 'Habilitación del cajero de la sucursal norte',
      actorId: officerA,
      effectiveFrom: TEST_EFFECTIVE_FROM,
      effectiveUntil: null
    });
    assert.equal(northAssignment.status, 'ACTIVE');

    // Deshabilitar conserva el historial (nunca borra) y libera la caja.
    await context(client, tenantA, { branchIds: [mainA] });
    const disabled = await cashiers.disableAssignment(client, {
      tenantId: tenantA,
      assignmentId: assignment.id,
      actorId: officerA,
      reason: 'Cajero de vacaciones'
    });
    assert.equal(disabled.status, 'INACTIVE');
    const stillThere = await cashiers.assignmentById(client, tenantA, assignment.id);
    assert.ok(stillThere, 'La asignación deshabilitada sigue existiendo (no se borra).');
    assert.equal(stillThere.disabled_reason, 'Cajero de vacaciones');

    // La fila histórica es terminal incluso ante SQL directo: una nueva etapa
    // debe insertarse, nunca reactivar la anterior.
    await client.query('SAVEPOINT historical_assignment_terminal');
    await assert.rejects(
      client.query(
        `UPDATE cash_register_assignments SET status = 'ACTIVE'
         WHERE tenant_id = $1 AND id = $2`,
        [tenantA, assignment.id]
      ),
      (cause: any) => cause.code === 'P0001'
        && cause.message.includes('CASH_REGISTER_ASSIGNMENT_ALREADY_FINISHED')
    );
    await client.query('ROLLBACK TO SAVEPOINT historical_assignment_terminal');

    const clearedActive = await cashiers.assignedCashierForRegister(
      client, tenantA, registerMain, TEST_OPERATIONAL_DATE
    );
    assert.equal(clearedActive, undefined);

    // Volver a la misma caja crea una fila nueva. La anterior nunca se
    // reactiva y por eso sigue siendo una pieza inmutable del historial.
    const reassigned = await cashiers.createAssignment(client, {
      tenantId: tenantA,
      branchId: mainA,
      vaultId: vaultMain.id,
      cashRegisterId: registerMain,
      currency,
      cashierUserId: cashierMain,
      reason: 'Nueva asignación al regreso del cajero',
      actorId: officerA,
      effectiveFrom: TEST_EFFECTIVE_FROM,
      effectiveUntil: null
    });
    assert.notEqual(reassigned.id, assignment.id);
    assert.equal(reassigned.status, 'ACTIVE');
    assert.equal((await cashiers.assignmentById(client, tenantA, assignment.id)).status, 'INACTIVE');
    const reactivatedActive = await cashiers.assignedCashierForRegister(
      client, tenantA, registerMain, TEST_OPERATIONAL_DATE
    );
    assert.equal(reactivatedActive, cashierMain);

    // El código de jornada por caja/cajero es único y trazable.
    await context(client, tenantA, { all: true });
    const sessionCodeA = `CAJ-TEST-${randomUUID().slice(0, 8).toUpperCase()}`;
    const openedSession = await cash.openSession(client, {
      tenantId: tenantA,
      branchId: mainA,
      registerId: registerMain,
      actorId: officerA,
      responsibleUserId: cashierMain,
      currency,
      operationalDate: '2026-08-01',
      openingAmount: 500,
      idempotencyKey: randomUUID(),
      sessionCode: sessionCodeA
    });
    assert.equal(openedSession.responsibleUserId, cashierMain);
    assert.equal((openedSession as any).sessionCode, sessionCodeA);

    await client.query('SAVEPOINT duplicate_session_code');
    await assert.rejects(
      cash.openSession(client, {
        tenantId: tenantA,
        branchId: northA,
        registerId: registerNorth,
        actorId: officerA,
        responsibleUserId: cashierNorth,
        currency,
        operationalDate: '2026-08-01',
        openingAmount: 100,
        idempotencyKey: randomUUID(),
        sessionCode: sessionCodeA
      }),
      (cause: any) => cause.code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT duplicate_session_code');

    // La vigencia es una ventana adicional sobre el estado activo: una
    // asignación ACTIVE programada a futuro, o cuya vigencia ya venció, no
    // hace elegible al cajero para operar hoy. Usa un cajero propio para no
    // chocar con la asignación activa de cashierMain en la misma moneda.
    await context(client, tenantA, { all: true });
    const cashierVigencia = randomUUID();
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Cajero Vigencia A',$2,$3,'integration-test')`,
      [cashierVigencia, `cashiers-vigencia-a-${suffix}`, `cashiers-vigencia-a-${suffix}@example.test`]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'CUSTOM',$3)`,
      [tenantA, cashierVigencia, cashierRoleA]
    );
    await context(client, tenantA, { branchIds: [mainA] });
    const futureAssignment = await cashiers.createAssignment(client, {
      tenantId: tenantA,
      branchId: mainA,
      vaultId: vaultMain.id,
      cashRegisterId: secondRegister.id,
      currency,
      cashierUserId: cashierVigencia,
      reason: 'Asignación programada para el futuro',
      actorId: officerA,
      effectiveFrom: '2099-01-01',
      effectiveUntil: null
    });
    assert.equal(futureAssignment.status, 'ACTIVE');
    const notYetEligible = await cashiers.assignedCashierForRegister(
      client, tenantA, secondRegister.id, TEST_OPERATIONAL_DATE
    );
    assert.equal(notYetEligible, undefined, 'Una vigencia futura no hace elegible al cajero todavía.');
    await cashiers.disableAssignment(client, {
      tenantId: tenantA, assignmentId: futureAssignment.id, actorId: officerA,
      reason: 'Cierre de la prueba de vigencia futura'
    });

    const expiredAssignment = await cashiers.createAssignment(client, {
      tenantId: tenantA,
      branchId: mainA,
      vaultId: vaultMain.id,
      cashRegisterId: secondRegister.id,
      currency,
      cashierUserId: cashierVigencia,
      reason: 'Asignación ya vencida',
      actorId: officerA,
      effectiveFrom: '2020-01-01',
      effectiveUntil: '2020-12-31'
    });
    const noLongerEligible = await cashiers.assignedCashierForRegister(
      client, tenantA, secondRegister.id, TEST_OPERATIONAL_DATE
    );
    assert.equal(noLongerEligible, undefined, 'Una vigencia vencida deja de hacer elegible al cajero.');
    await cashiers.disableAssignment(client, {
      tenantId: tenantA, assignmentId: expiredAssignment.id, actorId: officerA,
      reason: 'Cierre de la prueba de vigencia vencida'
    });

    // Un usuario con permisos de Caja (el oficial mismo, cash.cashiers.manage
    // y demás) pero sin asignación activa para esta caja no es su cajero.
    const officerNotEligible = await cashiers.assignedCashierForRegister(
      client, tenantA, secondRegister.id, TEST_OPERATIONAL_DATE
    );
    assert.equal(
      officerNotEligible, undefined,
      'Tener permisos de Caja no convierte a nadie en cajero sin una asignación explícita.'
    );

    // Entregas sin confirmar y diferencias de cuadre sin resolver son el
    // estado pendiente que bloquea desactivar, trasladar o cambiar la
    // secuencia de un cajero (el guard vive en el servicio; aquí se prueban
    // las consultas de conteo que usa. El caso positivo, con una entrega
    // real PENDING_CONFIRMATION, se cubre en postgres-cash-vault-custody).
    assert.equal(
      await cashiers.pendingDeliveriesForCashier(client, tenantA, cashierMain), 0
    );
    assert.equal(
      await cashiers.unresolvedDifferencesForCashier(client, tenantA, cashierMain), 0
    );

    // Aislamiento entre tenants: la empresa B no ve las asignaciones de A.
    // Crear una empresa dispara triggers que siembran su propia sucursal y
    // caja por defecto, así que el contexto debe quedar sin restricción de
    // sucursal antes del INSERT (mismo alcance con el que se creó tenantA).
    await context(client, tenantA, { all: true });
    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Cajeros B',$2,'DOP','America/Santo_Domingo')`,
      [tenantB, `cashiers-b-${suffix}`]
    );
    await context(client, tenantB, { all: true });
    const crossTenant = await client.query(
      'SELECT id FROM cash_register_assignments WHERE id = $1',
      [assignment.id]
    );
    assert.equal(crossTenant.rowCount, 0, 'RLS de tenant oculta la asignación de otra empresa.');
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
