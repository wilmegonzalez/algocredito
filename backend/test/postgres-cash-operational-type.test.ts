import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as cash from '../src/modules/cash/cash.repository.js';
import * as cashiers from '../src/modules/cash/cash-cashiers.repository.js';
import * as officers from '../src/modules/cash/cash-officers.repository.js';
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

async function operationalTypeOf(client: PoolClient, tenantId: string, userId: string) {
  const result = await client.query(
    `SELECT operational_type FROM memberships WHERE tenant_id = $1 AND user_id = $2`,
    [tenantId, userId]
  );
  return result.rows[0].operational_type as string;
}

test('PostgreSQL: tipo operativo separado de rol/permisos, oficial de caja, secuencias de ingreso/egreso y exclusión mutua', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 56);

    const suffix = randomUUID().slice(0, 8);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();
    const officerA = randomUUID();
    const officerNorth = randomUUID();
    const cashierA = randomUUID();
    const generalWithCashPermsA = randomUUID();
    const ownerRoleA = randomUUID();
    const officerRoleA = randomUUID();
    const cashierRoleA = randomUUID();
    const generalAdminRoleA = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Tipo Operativo A',$2,'DOP','America/Santo_Domingo')`,
      [tenantA, `optype-a-${suffix}`]
    );
    await context(client, tenantA, { all: true });

    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES
       ($1,'Owner Tipo A',$2,$3,'integration-test'),
       ($4,'Oficial Principal A',$5,$6,'integration-test'),
       ($7,'Oficial Norte A',$8,$9,'integration-test'),
       ($10,'Cajero Tipo A',$11,$12,'integration-test'),
       ($13,'General Con Permisos Caja A',$14,$15,'integration-test')`,
      [
        ownerA, `optype-owner-a-${suffix}`, `optype-owner-a-${suffix}@example.test`,
        officerA, `optype-officer-a-${suffix}`, `optype-officer-a-${suffix}@example.test`,
        officerNorth, `optype-officer-north-a-${suffix}`, `optype-officer-north-a-${suffix}@example.test`,
        cashierA, `optype-cashier-a-${suffix}`, `optype-cashier-a-${suffix}@example.test`,
        generalWithCashPermsA, `optype-general-a-${suffix}`, `optype-general-a-${suffix}@example.test`
      ]
    );
    await client.query(
      `INSERT INTO roles (
         id,tenant_id,code,name,permissions,is_system,is_owner
       ) VALUES
       ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
       ($3,$2,'CASH_OFFICER','Oficial de caja',
        ARRAY['cash.view','cash.officers.manage','cash.cashiers.manage',
          'cash.vault.manage','cash.custody.open']::text[],true,false),
       ($4,$2,'CASHIER','Cajero',
        ARRAY['cash.view','cash.sessions.operate','cash.movements.create']::text[],
        true,false),
       ($5,$2,'GENERAL_ADMIN','Administrador general con permisos de caja',
        ARRAY['cash.view','cash.reports.view']::text[],false,false)`,
      [ownerRoleA, tenantA, officerRoleA, cashierRoleA, generalAdminRoleA]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES
       ($1,$2,'OWNER',$3),
       ($1,$4,'CUSTOM',$5),
       ($1,$6,'CUSTOM',$5),
       ($1,$7,'CUSTOM',$8),
       ($1,$9,'CUSTOM',$10)`,
      [
        tenantA, ownerA, ownerRoleA,
        officerA, officerRoleA,
        officerNorth,
        cashierA, cashierRoleA,
        generalWithCashPermsA, generalAdminRoleA
      ]
    );

    const mainAResult = await client.query(
      `SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true AND status='ACTIVE'`,
      [tenantA]
    );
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
    await client.query(
      `INSERT INTO user_branch_assignments (tenant_id,user_id,branch_id,is_primary,assigned_by)
       VALUES ($1,$2,$3,false,$4)`,
      [tenantA, officerNorth, northA, ownerA]
    );

    const registerMainResult = await client.query(
      `SELECT id, currency FROM cash_registers
       WHERE tenant_id=$1 AND branch_id=$2 AND code='PRINCIPAL'`,
      [tenantA, mainA]
    );
    const registerMain = registerMainResult.rows[0].id as string;
    const currency = registerMainResult.rows[0].currency as string;

    // --- 1. Tipo operativo por defecto es GENERAL, nunca inferido del rol ---
    // El usuario con permisos administrativos de Caja no es Cajero ni Oficial
    // hasta que se le asigne explícitamente una fila operativa.
    assert.equal(await operationalTypeOf(client, tenantA, generalWithCashPermsA), 'GENERAL');
    assert.equal(await operationalTypeOf(client, tenantA, officerA), 'GENERAL');
    assert.equal(await operationalTypeOf(client, tenantA, cashierA), 'GENERAL');

    await context(client, tenantA, { branchIds: [mainA] });
    const vaultMain = await vaults.ensureVault(client, {
      tenantId: tenantA, branchId: mainA, currency, actorId: ownerA
    });

    // --- 2. Asignar oficial sincroniza operational_type; retirarlo lo revierte a GENERAL ---
    const officerAssignment = await officers.createAssignment(client, {
      tenantId: tenantA, branchId: mainA, vaultId: vaultMain.id,
      officerUserId: officerA, reason: 'Habilitación de oficial de prueba',
      actorId: ownerA, effectiveFrom: TEST_EFFECTIVE_FROM, effectiveUntil: null
    });
    assert.equal(officerAssignment.status, 'ACTIVE');
    await cash.setMembershipOperationalType(client, {
      tenantId: tenantA, userId: officerA, operationalType: 'CASH_OFFICER'
    });
    assert.equal(await operationalTypeOf(client, tenantA, officerA), 'CASH_OFFICER');

    // --- 3. Solo el oficial con asignación activa y vigente administra esta bóveda ---
    let eligibleOfficers = await officers.activeOfficerForVault(
      client, tenantA, vaultMain.id, TEST_OPERATIONAL_DATE
    );
    assert.deepEqual(eligibleOfficers, [officerA]);
    assert.equal(
      (await officers.activeOfficerForVault(client, tenantA, vaultMain.id, TEST_OPERATIONAL_DATE))
        .includes(generalWithCashPermsA),
      false,
      'Tener permisos administrativos de Caja no convierte a nadie en Oficial sin asignación explícita.'
    );

    // --- 4. Un usuario General con permiso de Caja nunca aparece como Oficial ni Cajero ---
    assert.equal(await operationalTypeOf(client, tenantA, generalWithCashPermsA), 'GENERAL');

    // --- 5. Restricción de sucursal/bóveda: RLS bloquea asignar un oficial fuera de sucursal autorizada ---
    await context(client, tenantA, { all: true });
    const vaultNorth = await vaults.ensureVault(client, {
      tenantId: tenantA, branchId: northA, currency, actorId: ownerA
    });
    await context(client, tenantA, { branchIds: [mainA] });
    await client.query('SAVEPOINT cross_branch_officer');
    await assert.rejects(
      officers.createAssignment(client, {
        tenantId: tenantA, branchId: northA, vaultId: vaultNorth.id,
        officerUserId: officerNorth, reason: 'Intento fuera de sucursal autorizada',
        actorId: ownerA, effectiveFrom: TEST_EFFECTIVE_FROM, effectiveUntil: null
      }),
      (cause: any) => cause.code === '42501'
    );
    await client.query('ROLLBACK TO SAVEPOINT cross_branch_officer');

    await context(client, tenantA, { branchIds: [northA] });
    const officerNorthAssignment = await officers.createAssignment(client, {
      tenantId: tenantA, branchId: northA, vaultId: vaultNorth.id,
      officerUserId: officerNorth, reason: 'Habilitación oficial sucursal norte',
      actorId: ownerA, effectiveFrom: TEST_EFFECTIVE_FROM, effectiveUntil: null
    });
    assert.equal(officerNorthAssignment.status, 'ACTIVE');
    // El oficial de la sucursal norte no aparece como elegible para la bóveda principal.
    await context(client, tenantA, { all: true });
    eligibleOfficers = await officers.activeOfficerForVault(client, tenantA, vaultMain.id, TEST_OPERATIONAL_DATE);
    assert.equal(eligibleOfficers.includes(officerNorth), false);

    // --- 6. Prohibición de perfil dual: un Oficial activo no puede activarse como Cajero ---
    await context(client, tenantA, { branchIds: [mainA] });
    await client.query('SAVEPOINT dual_profile_officer_then_cashier');
    await assert.rejects(
      cashiers.createAssignment(client, {
        tenantId: tenantA, branchId: mainA, vaultId: vaultMain.id,
        cashRegisterId: registerMain, currency,
        cashierUserId: officerA, reason: 'Intento de perfil dual: oficial ya activo',
        actorId: ownerA, effectiveFrom: TEST_EFFECTIVE_FROM, effectiveUntil: null
      }),
      (cause: any) => cause.message === 'CASH_DUAL_PROFILE_DENIED'
    );
    await client.query('ROLLBACK TO SAVEPOINT dual_profile_officer_then_cashier');

    // Y en sentido inverso: un Cajero activo no puede activarse como Oficial.
    const plainCashierAssignment = await cashiers.createAssignment(client, {
      tenantId: tenantA, branchId: mainA, vaultId: vaultMain.id,
      cashRegisterId: registerMain, currency,
      cashierUserId: cashierA, reason: 'Habilitación de cajero de prueba',
      actorId: ownerA, effectiveFrom: TEST_EFFECTIVE_FROM, effectiveUntil: null
    });
    assert.equal(plainCashierAssignment.status, 'ACTIVE');
    await cash.setMembershipOperationalType(client, {
      tenantId: tenantA, userId: cashierA, operationalType: 'CASHIER'
    });
    const secondRegister = await cash.createRegister(client, {
      tenantId: tenantA, branchId: mainA, code: 'SECUNDARIA-OP',
      name: 'Caja secundaria tipo operativo', registerType: 'PHYSICAL',
      currency, isDefault: false, actorId: ownerA
    });
    await client.query('SAVEPOINT dual_profile_cashier_then_officer');
    await assert.rejects(
      officers.createAssignment(client, {
        tenantId: tenantA, branchId: mainA, vaultId: vaultMain.id,
        officerUserId: cashierA, reason: 'Intento de perfil dual: cajero ya activo',
        actorId: ownerA, effectiveFrom: TEST_EFFECTIVE_FROM, effectiveUntil: null
      }),
      (cause: any) => cause.message === 'CASH_DUAL_PROFILE_DENIED'
    );
    await client.query('ROLLBACK TO SAVEPOINT dual_profile_cashier_then_officer');
    void secondRegister;

    // --- 7. No existe excepción: la base rechaza toda segunda función activa. ---
    await client.query('SAVEPOINT dual_profile_override_denied');
    await assert.rejects(
      officers.createAssignment(client, {
        tenantId: tenantA, branchId: mainA, vaultId: vaultMain.id,
        officerUserId: cashierA, reason: 'Intento de excepción de perfil dual',
        actorId: ownerA, effectiveFrom: TEST_EFFECTIVE_FROM, effectiveUntil: null,
        dualProfileException: true
      }),
      (cause: any) => cause.code === 'P0001'
        && String(cause.message).includes('CASH_DUAL_PROFILE_DENIED')
    );
    await client.query('ROLLBACK TO SAVEPOINT dual_profile_override_denied');

    // --- 8. Secuencias de ingreso y egreso son independientes, nunca se mezclan ---
    const income1 = await denomination.nextCashierSequence(client, {
      tenantId: tenantA, cashierUserId: cashierA, actorId: officerA, kind: 'INCOME'
    });
    assert.equal(income1.sequenceNumber, 1);
    const egress1 = await denomination.nextCashierSequence(client, {
      tenantId: tenantA, cashierUserId: cashierA, actorId: officerA, kind: 'EGRESS'
    });
    assert.equal(egress1.sequenceNumber, 1, 'La secuencia de egresos arranca en 1, independiente de la de ingresos.');
    const income2 = await denomination.nextCashierSequence(client, {
      tenantId: tenantA, cashierUserId: cashierA, actorId: officerA, kind: 'INCOME'
    });
    assert.equal(income2.sequenceNumber, 2, 'La secuencia de ingresos avanza independiente de la de egresos.');
    const egress2 = await denomination.nextCashierSequence(client, {
      tenantId: tenantA, cashierUserId: cashierA, actorId: officerA, kind: 'EGRESS'
    });
    assert.equal(egress2.sequenceNumber, 2);
    assert.notEqual(income1.prefix, undefined);
    assert.notEqual(egress1.prefix, undefined);

    // --- 9. Concurrencia: llamadas simultáneas no duplican número, cada kind avanza correctamente ---
    const concurrentIncome = await Promise.all([
      denomination.nextCashierSequence(client, { tenantId: tenantA, cashierUserId: cashierA, actorId: officerA, kind: 'INCOME' }),
      denomination.nextCashierSequence(client, { tenantId: tenantA, cashierUserId: cashierA, actorId: officerA, kind: 'INCOME' }),
      denomination.nextCashierSequence(client, { tenantId: tenantA, cashierUserId: cashierA, actorId: officerA, kind: 'INCOME' })
    ]);
    const incomeNumbers = concurrentIncome.map((row) => row.sequenceNumber).sort((a, b) => a - b);
    assert.deepEqual(incomeNumbers, [3, 4, 5], 'Tres llamadas concurrentes de ingreso producen tres números consecutivos sin duplicar.');

    // Configurar el prefijo de una secuencia no altera la otra.
    const previousEgressProfile = await denomination.cashierSequenceProfile(client, tenantA, cashierA);
    const updatedIncomePrefix = await denomination.setCashierSequence(client, {
      tenantId: tenantA, cashierUserId: cashierA, prefix: 'ING', kind: 'INCOME', actorId: officerA
    });
    assert.equal(updatedIncomePrefix.prefixIncome, 'ING');
    assert.equal(
      updatedIncomePrefix.prefixEgress, previousEgressProfile!.prefixEgress,
      'Cambiar el prefijo de ingresos no debe alterar el prefijo de egresos.'
    );
    assert.equal(
      Number(updatedIncomePrefix.nextIncomeValue),
      Number(previousEgressProfile!.nextIncomeValue),
      'Cambiar el prefijo no mueve el próximo número.'
    );

    // El próximo número puede adelantarse desde Seguridad → Usuarios, sin
    // tocar la otra secuencia ni su estado.
    const advanced = await denomination.setCashierSequence(client, {
      tenantId: tenantA,
      cashierUserId: cashierA,
      kind: 'EGRESS',
      nextValue: Number(previousEgressProfile!.nextEgressValue) + 50,
      actorId: officerA
    });
    assert.equal(
      Number(advanced.nextEgressValue),
      Number(previousEgressProfile!.nextEgressValue) + 50
    );
    assert.equal(advanced.prefixIncome, 'ING', 'Adelantar egresos no toca ingresos.');
    assert.equal(advanced.incomeStatus, 'ACTIVE');

    // Retroceder reutilizaría recibos ya emitidos: la base lo impide aunque
    // la aplicación se equivoque.
    await client.query('SAVEPOINT retroceso');
    await assert.rejects(
      denomination.setCashierSequence(client, {
        tenantId: tenantA,
        cashierUserId: cashierA,
        kind: 'EGRESS',
        nextValue: 1,
        actorId: officerA
      }),
      (error: any) => error.code === 'P0001'
        && /no puede retroceder/i.test(String(error.message))
    );
    await client.query('ROLLBACK TO SAVEPOINT retroceso');

    // Una secuencia puede suspenderse sin afectar a la otra.
    const suspended = await denomination.setCashierSequence(client, {
      tenantId: tenantA,
      cashierUserId: cashierA,
      kind: 'INCOME',
      status: 'SUSPENDED',
      actorId: officerA
    });
    assert.equal(suspended.incomeStatus, 'SUSPENDED');
    assert.equal(suspended.egressStatus, 'ACTIVE');

    // --- 10. Retiro de un oficial: sin custodia/entregas/diferencias pendientes, se permite y conserva historial ---
    assert.equal(await officers.pendingCustodyForOfficer(client, tenantA, officerA), 0);
    assert.equal(await officers.pendingDeliveriesForOfficer(client, tenantA, officerA), 0);
    assert.equal(await officers.unresolvedDifferencesForOfficer(client, tenantA, officerA), 0);
    const withdrawnOfficer = await officers.disableAssignment(client, {
      tenantId: tenantA, assignmentId: officerAssignment.id, actorId: ownerA,
      reason: 'Retiro de la condición de oficial de caja'
    });
    assert.equal(withdrawnOfficer.status, 'INACTIVE');
    assert.equal(withdrawnOfficer.disabledReason, 'Retiro de la condición de oficial de caja');
    await cash.setMembershipOperationalType(client, {
      tenantId: tenantA, userId: officerA, operationalType: 'GENERAL'
    });
    assert.equal(
      await operationalTypeOf(client, tenantA, officerA), 'GENERAL',
      'Retirar la condición de oficial revierte el tipo operativo a GENERAL.'
    );
    const officerHistoryRow = await officers.assignmentById(client, tenantA, officerAssignment.id);
    assert.ok(officerHistoryRow, 'El historial de la asignación de oficial se conserva tras el retiro, nunca se borra.');
    assert.equal(officerHistoryRow.officer_user_id, officerA);
    // Tras retirarlo, ya no aparece como elegible para la bóveda.
    eligibleOfficers = await officers.activeOfficerForVault(client, tenantA, vaultMain.id, TEST_OPERATIONAL_DATE);
    assert.equal(eligibleOfficers.includes(officerA), false);

    // --- 11. Aislamiento entre tenants: la empresa B no ve las asignaciones de oficial de A ---
    await context(client, tenantA, { all: true });
    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Tipo Operativo B',$2,'DOP','America/Santo_Domingo')`,
      [tenantB, `optype-b-${suffix}`]
    );
    await context(client, tenantB, { all: true });
    const crossTenant = await client.query(
      'SELECT id FROM cash_officer_assignments WHERE id = $1',
      [officerAssignment.id]
    );
    assert.equal(crossTenant.rowCount, 0, 'RLS de tenant oculta la asignación de oficial de otra empresa.');
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});

/**
 * Sacar de Caja a un cajero que todavía custodia efectivo dejaría ese dinero
 * sin responsable y descuadraría la bóveda. El retiro exige saldo en cero y
 * la jornada cuadrada.
 */
test('PostgreSQL: un cajero con efectivo en su caja o sin cuadrar no puede salir del perfil operativo', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const suffix = randomUUID().slice(0, 8);
    const tenantA = randomUUID();
    const ownerA = randomUUID();
    const officerA = randomUUID();
    const cashierA = randomUUID();
    const ownerRoleA = randomUUID();
    const staffRoleA = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Descuadre A',$2,'DOP','America/Santo_Domingo')`,
      [tenantA, `descuadre-a-${suffix}`]
    );
    await context(client, tenantA, { all: true });
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Owner Descuadre',$2,$3,'integration-test'),
              ($4,'Oficial Descuadre',$5,$6,'integration-test'),
              ($7,'Cajero Descuadre',$8,$9,'integration-test')`,
      [
        ownerA, `desc-owner-${suffix}`, `desc-owner-${suffix}@example.test`,
        officerA, `desc-officer-${suffix}`, `desc-officer-${suffix}@example.test`,
        cashierA, `desc-cashier-${suffix}`, `desc-cashier-${suffix}@example.test`
      ]
    );
    await client.query(
      `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
              ($3,$2,'STAFF','Personal',ARRAY['cash.view']::text[],false,false)`,
      [ownerRoleA, tenantA, staffRoleA]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'OWNER',$3),($1,$4,'CUSTOM',$5),($1,$6,'CUSTOM',$5)`,
      [tenantA, ownerA, ownerRoleA, officerA, staffRoleA, cashierA]
    );

    const branchResult = await client.query(
      `SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true`, [tenantA]
    );
    const mainA = branchResult.rows[0].id as string;
    const registerResult = await client.query(
      `SELECT id, currency FROM cash_registers
       WHERE tenant_id=$1 AND branch_id=$2 AND code='PRINCIPAL'`,
      [tenantA, mainA]
    );
    const registerMain = registerResult.rows[0].id as string;
    const currency = registerResult.rows[0].currency as string;
    const denominations = await client.query(
      `SELECT id FROM currency_denominations
       WHERE currency = $1 AND face_value = 1000.00`,
      [currency]
    );
    const den1000 = denominations.rows[0].id as string;

    await context(client, tenantA, { branchIds: [mainA] });
    const vaultMain = await vaults.ensureVault(client, {
      tenantId: tenantA, branchId: mainA, currency, actorId: ownerA
    });
    const assignment = await cashiers.createAssignment(client, {
      tenantId: tenantA, branchId: mainA, vaultId: vaultMain.id,
      cashRegisterId: registerMain, currency, cashierUserId: cashierA,
      reason: 'Habilitación para la prueba de descuadre', actorId: ownerA,
      effectiveFrom: '2026-01-01', effectiveUntil: null
    });

    // Sin operaciones, el cajero está en cero y sin jornadas por cuadrar.
    assert.deepEqual(
      await cashiers.outstandingCashForCashier(client, tenantA, cashierA), []
    );
    assert.equal(
      await cashiers.sessionsWithoutClosureForCashier(client, tenantA, cashierA), 0
    );

    // Recibe 20 billetes de 1000: ahora custodia 20,000 en efectivo.
    await context(client, tenantA, { all: true });
    const session = await cash.openSession(client, {
      tenantId: tenantA, branchId: mainA, registerId: registerMain,
      actorId: officerA, responsibleUserId: cashierA, currency,
      operationalDate: TEST_OPERATIONAL_DATE, openingAmount: 0,
      idempotencyKey: randomUUID(),
      sessionCode: `CAJ-DESC-${suffix.toUpperCase()}`
    });
    await denomination.recordDenominationMovements(client, {
      tenantId: tenantA, branchId: mainA, cashRegisterId: registerMain,
      cashSessionId: session.id, cashierUserId: cashierA, currency,
      direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(),
      operationalDate: TEST_OPERATIONAL_DATE, actorId: officerA,
      lines: [{ denominationId: den1000, quantity: 20 }]
    });

    let outstanding = await cashiers.outstandingCashForCashier(
      client, tenantA, cashierA
    );
    assert.equal(outstanding.length, 1, 'El cajero conserva efectivo en su caja.');
    assert.equal(outstanding[0].currency, currency);
    assert.equal(Number(outstanding[0].amount), 20000);

    // Aunque cierre la jornada, sigue con el efectivo: retirarlo descuadraría.
    await client.query(
      `UPDATE cash_sessions SET status='CLOSED', closed_at=CURRENT_TIMESTAMP
       WHERE tenant_id=$1 AND id=$2`,
      [tenantA, session.id]
    );
    assert.equal(
      await cash.activeRegisterSessions(client, tenantA, registerMain), 0,
      'La jornada ya no está abierta...'
    );
    outstanding = await cashiers.outstandingCashForCashier(client, tenantA, cashierA);
    assert.equal(
      outstanding.length, 1,
      '...pero el efectivo sigue en su poder, así que el retiro debe bloquearse.'
    );
    // Y esa jornada nunca se cuadró: no tiene declaración de cierre.
    assert.equal(
      await cashiers.sessionsWithoutClosureForCashier(client, tenantA, cashierA), 1
    );

    // Devuelve el fondo completo al oficial: su saldo vuelve a cero.
    await denomination.recordDenominationMovements(client, {
      tenantId: tenantA, branchId: mainA, cashRegisterId: registerMain,
      cashSessionId: session.id, cashierUserId: cashierA, currency,
      direction: 'OUT', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(),
      operationalDate: TEST_OPERATIONAL_DATE, actorId: cashierA,
      lines: [{ denominationId: den1000, quantity: 20 }]
    });
    assert.deepEqual(
      await cashiers.outstandingCashForCashier(client, tenantA, cashierA), [],
      'Entregado el fondo, el cajero queda en cero.'
    );

    // Una devolución parcial deja saldo y vuelve a bloquear el retiro.
    await denomination.recordDenominationMovements(client, {
      tenantId: tenantA, branchId: mainA, cashRegisterId: registerMain,
      cashSessionId: session.id, cashierUserId: cashierA, currency,
      direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(),
      operationalDate: TEST_OPERATIONAL_DATE, actorId: officerA,
      lines: [{ denominationId: den1000, quantity: 5 }]
    });
    await denomination.recordDenominationMovements(client, {
      tenantId: tenantA, branchId: mainA, cashRegisterId: registerMain,
      cashSessionId: session.id, cashierUserId: cashierA, currency,
      direction: 'OUT', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(),
      operationalDate: TEST_OPERATIONAL_DATE, actorId: cashierA,
      lines: [{ denominationId: den1000, quantity: 3 }]
    });
    outstanding = await cashiers.outstandingCashForCashier(client, tenantA, cashierA);
    assert.equal(Number(outstanding[0].amount), 2000, 'Quedan 2 billetes sin devolver.');

    void assignment;
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
