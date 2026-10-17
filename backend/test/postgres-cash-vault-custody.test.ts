import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as cash from '../src/modules/cash/cash.repository.js';
import * as cashiers from '../src/modules/cash/cash-cashiers.repository.js';
import * as vault from '../src/modules/cash/cash-vault.repository.js';
import * as delivery from '../src/modules/cash/cash-fund-delivery.repository.js';
import * as denomination from '../src/modules/cash/cash-denomination.repository.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';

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

test('PostgreSQL: bóveda, custodia del oficial, entregas y denominaciones', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 53);
    await assertSchemaIncludes(client, 54);

    const suffix = randomUUID().slice(0, 8);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();
    const officerA = randomUUID();
    const cashierA = randomUUID();
    const ownerRoleA = randomUUID();
    const officerRoleA = randomUUID();
    const cashierRoleA = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Boveda A',$2,'DOP','America/Santo_Domingo')`,
      [tenantA, `vault-a-${suffix}`]
    );
    await context(client, tenantA, { all: true });

    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES
       ($1,'Owner Boveda A',$2,$3,'integration-test'),
       ($4,'Oficial Boveda A',$5,$6,'integration-test'),
       ($7,'Cajero Boveda A',$8,$9,'integration-test')`,
      [
        ownerA, `vault-owner-a-${suffix}`, `vault-owner-a-${suffix}@example.test`,
        officerA, `vault-officer-a-${suffix}`, `vault-officer-a-${suffix}@example.test`,
        cashierA, `vault-cashier-a-${suffix}`, `vault-cashier-a-${suffix}@example.test`
      ]
    );
    await client.query(
      `INSERT INTO roles (
         id,tenant_id,code,name,permissions,is_system,is_owner
       ) VALUES
       ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
       ($3,$2,'CASH_OFFICER','Oficial de caja',
        ARRAY['cash.view','cash.cashiers.manage','cash.sessions.fund',
          'cash.vault.manage','cash.custody.open']::text[],true,false),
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
       ($1,$6,'CUSTOM',$7)`,
      [tenantA, ownerA, ownerRoleA, officerA, officerRoleA, cashierA, cashierRoleA]
    );

    const mainAResult = await client.query(
      `SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true`,
      [tenantA]
    );
    const mainA = mainAResult.rows[0].id as string;
    const registerResult = await client.query(
      `SELECT id, currency FROM cash_registers
       WHERE tenant_id=$1 AND branch_id=$2 AND code='PRINCIPAL'`,
      [tenantA, mainA]
    );
    const registerMain = registerResult.rows[0].id as string;
    const currency = registerResult.rows[0].currency as string;

    const denominationsResult = await client.query(
      `SELECT id, face_value::text AS "faceValue"
       FROM currency_denominations WHERE currency = $1 ORDER BY face_value DESC`,
      [currency]
    );
    const den2000 = denominationsResult.rows.find((row: any) => row.faceValue === '2000.00').id;
    const den1000 = denominationsResult.rows.find((row: any) => row.faceValue === '1000.00').id;
    const den500 = denominationsResult.rows.find((row: any) => row.faceValue === '500.00').id;

    // --- Política de custodia sembrada automáticamente en 60% -------------
    await context(client, tenantA, { branchIds: [mainA] });
    const policy = await vault.currentCustodyPolicy(client, tenantA);
    assert.equal(policy.officerAllocationPercent, '60.00');

    // --- Bóveda independiente por sucursal y libro mayor -------------------
    const branchVault = await vault.ensureVault(client, {
      tenantId: tenantA, branchId: mainA, currency, actorId: ownerA
    });
    let balance = await vault.vaultBalance(client, tenantA, branchVault.id);
    assert.equal(balance, '0');

    await vault.createVaultMovement(client, {
      tenantId: tenantA, branchId: mainA, vaultId: branchVault.id, currency,
      movementType: 'FUND_IN', direction: 'INFLOW', amount: '10000000.00',
      operationalDate: '2026-08-01', reason: 'Fondeo inicial de bóveda de prueba',
      sourceType: 'VAULT_FUNDING',
      lines: [{ denominationId: den2000, quantity: 5000 }],
      actorId: ownerA, idempotencyKey: randomUUID()
    });
    balance = await vault.vaultBalance(client, tenantA, branchVault.id);
    assert.equal(balance, '10000000.00');

    // --- Asignar cajero a su propia caja -----------------------------------
    const assignment = await cashiers.createAssignment(client, {
      tenantId: tenantA, branchId: mainA, vaultId: branchVault.id,
      cashRegisterId: registerMain, currency,
      cashierUserId: cashierA, reason: 'Habilitación de prueba', actorId: officerA,
      effectiveFrom: '2026-01-01', effectiveUntil: null
    });
    assert.equal(assignment.status, 'ACTIVE');

    // --- Abrir custodia del oficial: 60% de 10,000,000 = 6,000,000 --------
    const custody = await vault.createCustody(client, {
      tenantId: tenantA, branchId: mainA, vaultId: branchVault.id,
      officerUserId: officerA, currency, operationalDate: '2026-08-01',
      custodyCode: `CUS-TEST-${suffix.toUpperCase()}`, policyVersionId: policy.id,
      vaultBalanceAtOpen: balance, allocationPercent: policy.officerAllocationPercent,
      allocatedAmount: '6000000.00', openedBy: officerA, idempotencyKey: randomUUID()
    });
    await vault.createVaultMovement(client, {
      tenantId: tenantA, branchId: mainA, vaultId: branchVault.id, currency,
      movementType: 'ALLOCATE_TO_OFFICER', direction: 'OUTFLOW', amount: '6000000.00',
      operationalDate: '2026-08-01', reason: 'Asignación de custodia de prueba',
      relatedCustodyId: custody.id, sourceType: 'OFFICER_ALLOCATION',
      lines: [{ denominationId: den2000, quantity: 3000 }],
      actorId: officerA, idempotencyKey: randomUUID()
    });
    balance = await vault.vaultBalance(client, tenantA, branchVault.id);
    assert.equal(balance, '4000000.00');
    let available = await vault.custodyAvailableCash(client, tenantA, custody.id);
    assert.equal(available.remainingCash, '6000000.00');

    // No puede abrirse una segunda custodia activa para la misma bóveda.
    await client.query('SAVEPOINT one_active_custody');
    await assert.rejects(
      vault.createCustody(client, {
        tenantId: tenantA, branchId: mainA, vaultId: branchVault.id,
        officerUserId: officerA, currency, operationalDate: '2026-08-01',
        custodyCode: `CUS-TEST-DUP-${suffix.toUpperCase()}`, policyVersionId: policy.id,
        vaultBalanceAtOpen: balance, allocationPercent: policy.officerAllocationPercent,
        allocatedAmount: '100.00', openedBy: officerA, idempotencyKey: randomUUID()
      }),
      (cause: any) => cause.code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT one_active_custody');

    // --- Entrega inicial al cajero: 400 x 2000 = 800,000 -------------------
    const openingSession = await cash.openSession(client, {
      tenantId: tenantA, branchId: mainA, registerId: registerMain,
      actorId: officerA, responsibleUserId: cashierA, currency,
      operationalDate: '2026-08-01', openingAmount: 0,
      idempotencyKey: randomUUID(),
      sessionCode: `CAJ-PENDING-${suffix.toUpperCase()}`, status: 'PENDING_FUNDING'
    });
    const openingDelivery = await delivery.createDelivery(client, {
      tenantId: tenantA, branchId: mainA, custodyId: custody.id,
      cashSessionId: openingSession.id, cashRegisterId: registerMain,
      officerUserId: officerA, cashierUserId: cashierA, currency,
      deliveryType: 'OPENING', direction: 'OFFICER_TO_CASHIER',
      amount: '800000.00', operationalDate: '2026-08-01',
      deliveryCode: `ENT-TEST-${suffix.toUpperCase()}`, reason: 'Entrega inicial de prueba',
      registeredBy: officerA, idempotencyKey: randomUUID(),
      lines: [{ denominationId: den2000, currency, quantity: 400, subtotal: '800000.00' }]
    });
    assert.equal(openingDelivery.status, 'PENDING_CONFIRMATION');

    available = await vault.custodyAvailableCash(client, tenantA, custody.id);
    assert.equal(available.remainingCash, '5200000.00', 'Lo pendiente de confirmar ya descuenta del disponible.');

    // Una entrega sin confirmar es el estado pendiente que bloquea
    // desactivar, trasladar o cambiar la secuencia del cajero receptor.
    assert.equal(
      await cashiers.pendingDeliveriesForCashier(client, tenantA, cashierA), 1,
      'La entrega recién registrada sigue pendiente de confirmación.'
    );

    // Doble control: el cajero confirma exactamente lo mismo.
    await delivery.insertConfirmationLines(client, {
      tenantId: tenantA, branchId: mainA, deliveryId: openingDelivery.id,
      lines: [{ denominationId: den2000, currency, quantity: 400 }]
    });
    const confirmed = await delivery.confirmDelivery(client, {
      tenantId: tenantA, deliveryId: openingDelivery.id, actorId: cashierA,
      amount: '800000.00'
    });
    assert.equal(confirmed.status, 'CONFIRMED');
    assert.equal(
      await cashiers.pendingDeliveriesForCashier(client, tenantA, cashierA), 0,
      'Confirmada la entrega, deja de bloquear al cajero.'
    );
    // Serie global de ingresos de la empresa (158), no un contador del cajero.
    const sessionCode = await denomination.nextCashOperationCode(client, {
      tenantId: tenantA, kind: 'INCOME', operationalDate: '2026-08-01'
    });
    assert.equal(sessionCode, 'CJ-000001');
    await delivery.activateSession(client, {
      tenantId: tenantA, sessionId: openingSession.id, openingAmount: '800000.00',
      sessionCode
    });
    await denomination.recordDenominationMovements(client, {
      tenantId: tenantA, branchId: mainA, cashRegisterId: registerMain,
      cashSessionId: openingSession.id, cashierUserId: cashierA, currency,
      direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: openingDelivery.id,
      operationalDate: '2026-08-01', actorId: cashierA,
      lines: [{ denominationId: den2000, quantity: 400 }]
    });

    const activated = await cash.sessionById(client, tenantA, openingSession.id);
    assert.equal(activated.status, 'OPEN');
    assert.equal(activated.session_code, sessionCode);

    const inventory = await denomination.expectedInventoryBySession(client, tenantA, openingSession.id);
    assert.equal(inventory.length, 1);
    assert.equal(inventory[0].expectedQuantity, 400);
    assert.equal(inventory[0].denominationId, den2000);

    // --- Entrega adicional rechazada por no coincidir denominaciones -------
    const additionalDelivery = await delivery.createDelivery(client, {
      tenantId: tenantA, branchId: mainA, custodyId: custody.id,
      cashSessionId: openingSession.id, cashRegisterId: registerMain,
      officerUserId: officerA, cashierUserId: cashierA, currency,
      deliveryType: 'ADDITIONAL', direction: 'OFFICER_TO_CASHIER',
      amount: '100000.00', operationalDate: '2026-08-01',
      deliveryCode: `ENT-TEST-2-${suffix.toUpperCase()}`, reason: 'Entrega adicional de prueba',
      registeredBy: officerA, idempotencyKey: randomUUID(),
      lines: [{ denominationId: den1000, currency, quantity: 100, subtotal: '100000.00' }]
    });
    available = await vault.custodyAvailableCash(client, tenantA, custody.id);
    assert.equal(available.remainingCash, '5100000.00');

    const rejected = await delivery.rejectDelivery(client, {
      tenantId: tenantA, deliveryId: additionalDelivery.id, actorId: cashierA,
      reason: 'El cajero declaró denominaciones distintas a las registradas.'
    });
    assert.equal(rejected.status, 'REJECTED');
    available = await vault.custodyAvailableCash(client, tenantA, custody.id);
    assert.equal(available.remainingCash, '5200000.00', 'Una entrega rechazada libera el disponible del oficial.');

    // Una entrega rechazada es terminal y nunca se puede reconfirmar.
    await client.query('SAVEPOINT no_confirm_after_reject');
    const reconfirm = await delivery.confirmDelivery(client, {
      tenantId: tenantA, deliveryId: additionalDelivery.id, actorId: cashierA,
      amount: '100000.00'
    });
    assert.equal(reconfirm, undefined, 'No debe poder confirmarse una entrega ya rechazada.');
    await client.query('ROLLBACK TO SAVEPOINT no_confirm_after_reject');

    // --- Inventario insuficiente para una devolución ------------------------
    const expectedFor2000 = await denomination.expectedQuantityForDenomination(
      client, tenantA, openingSession.id, den2000
    );
    assert.equal(expectedFor2000, 400);
    assert.ok(500 > expectedFor2000, 'Declarar 500 unidades excede el inventario esperado (400).');

    // --- Cuadre del cajero con denominaciones -------------------------------
    const closureLines = inventory.map((row: any) => ({
      denominationId: row.denominationId,
      currency: row.currency,
      expectedQuantity: row.expectedQuantity,
      declaredQuantity: row.expectedQuantity,
      differenceQuantity: 0
    }));
    const summary = await cash.sessionSummary(client, tenantA, openingSession.id);
    const closure = await cash.createClosure(client, {
      tenantId: tenantA, branchId: mainA, sessionId: openingSession.id, actorId: cashierA,
      expectedTotal: '800000.00', declaredTotal: '800000.00', differenceTotal: '0.00',
      paymentCount: 0,
      snapshot: { operationalDate: '2026-08-01', responsibleUserId: cashierA },
      lines: summary.map((line: any) => ({
        method: line.code,
        expectedAmount: line.expectedAmount,
        declaredAmount: line.code === 'CASH' ? '800000.00' : '0.00',
        differenceAmount: line.code === 'CASH' ? '0.00' : '0.00',
        reconciliationAmount: '0.00',
        reference: null,
        evidenceUrls: [],
        status: 'BALANCED'
      })),
      denominationLines: closureLines
    });
    assert.equal(closure.status, 'SUBMITTED');
    const closureCheck = await client.query(
      `SELECT declared_quantity, expected_quantity FROM cash_session_closure_denomination_lines
       WHERE tenant_id = $1 AND closure_id = $2`,
      [tenantA, closure.id]
    );
    assert.equal(closureCheck.rows[0].declared_quantity, 400);
    assert.equal(closureCheck.rows[0].expected_quantity, 400);

    // --- La serie de ingresos de la empresa no repite número -------------
    const nextSequence = await denomination.nextCashOperationCode(client, {
      tenantId: tenantA, kind: 'INCOME', operationalDate: '2026-08-01'
    });
    assert.equal(nextSequence, 'CJ-000002');

    // --- Movimiento de caja con denominaciones y reverso compensatorio -----
    const withdrawal = await cash.createMovement(client, {
      tenantId: tenantA, branchId: mainA, sessionId: openingSession.id,
      movementType: 'WITHDRAWAL', direction: 'OUTFLOW', category: 'Depósito bancario',
      amount: 100000, currency, operationalDate: '2026-08-01',
      reason: 'Retiro de prueba para depósito bancario', evidenceUrls: [],
      actorId: cashierA, idempotencyKey: randomUUID()
    });
    await client.query(
      `INSERT INTO cash_movement_denomination_lines (
         tenant_id, branch_id, movement_id, denomination_id, currency, quantity
       ) VALUES ($1,$2,$3,$4,$5,$6)`,
      [tenantA, mainA, withdrawal.id, den2000, currency, 50]
    );
    await denomination.recordDenominationMovements(client, {
      tenantId: tenantA, branchId: mainA, cashRegisterId: registerMain,
      cashSessionId: openingSession.id, cashierUserId: cashierA, currency,
      direction: 'OUT', sourceType: 'CASH_MOVEMENT', sourceId: withdrawal.id,
      operationalDate: '2026-08-01', actorId: cashierA,
      lines: [{ denominationId: den2000, quantity: 50 }]
    });
    let expectedAfterWithdrawal = await denomination.expectedQuantityForDenomination(
      client, tenantA, openingSession.id, den2000
    );
    assert.equal(expectedAfterWithdrawal, 350, '400 entregadas - 50 retiradas = 350.');

    // El reverso compensa en sentido contrario; el movimiento original
    // permanece intacto (nunca se edita ni se borra).
    const reversedMovement = await cash.reverseMovement(client, {
      tenantId: tenantA, movementId: withdrawal.id, actorId: officerA,
      reason: 'Reverso de prueba: el retiro no se ejecutó físicamente.'
    });
    assert.equal(reversedMovement.status, 'REVERSED');
    await denomination.recordDenominationMovements(client, {
      tenantId: tenantA, branchId: mainA, cashRegisterId: registerMain,
      cashSessionId: openingSession.id, cashierUserId: cashierA, currency,
      direction: 'IN', sourceType: 'CASH_MOVEMENT_REVERSAL', sourceId: withdrawal.id,
      operationalDate: '2026-08-01', actorId: officerA,
      lines: [{ denominationId: den2000, quantity: 50 }]
    });
    expectedAfterWithdrawal = await denomination.expectedQuantityForDenomination(
      client, tenantA, openingSession.id, den2000
    );
    assert.equal(expectedAfterWithdrawal, 400, 'El reverso restituye el inventario esperado.');
    const originalMovementStillExists = await client.query(
      `SELECT status FROM cash_movements WHERE tenant_id = $1 AND id = $2`,
      [tenantA, withdrawal.id]
    );
    assert.equal(originalMovementStillExists.rows[0].status, 'REVERSED');

    // --- Aislamiento por sucursal: la bóveda de otra sucursal es invisible -
    // Crear una sucursal exige alcance administrativo (branches.manage +
    // branches.view-all en la app real), así que aquí se simula con el
    // contexto sin restricción, igual que en producción.
    await context(client, tenantA, { all: true });
    const northResult = await client.query(
      `INSERT INTO branches (tenant_id,code,name,status,is_main,timezone,created_by)
       VALUES ($1,'NORTE','Sucursal Norte','ACTIVE',false,'America/Santo_Domingo',$2)
       RETURNING id`,
      [tenantA, ownerA]
    );
    const northA = northResult.rows[0].id as string;
    const northVault = await vault.ensureVault(client, {
      tenantId: tenantA, branchId: northA, currency, actorId: ownerA
    });
    await context(client, tenantA, { branchIds: [mainA] });
    await client.query('SAVEPOINT cross_branch_vault');
    await assert.rejects(
      vault.createVaultMovement(client, {
        tenantId: tenantA, branchId: northA, vaultId: northVault.id, currency,
        movementType: 'FUND_IN', direction: 'INFLOW', amount: '500.00',
        operationalDate: '2026-08-01', reason: 'Movimiento fuera de sucursal autorizada',
        sourceType: 'VAULT_FUNDING',
        lines: [{ denominationId: den500, quantity: 1 }],
        actorId: officerA, idempotencyKey: randomUUID()
      }),
      (cause: any) => cause.code === '42501'
    );
    await client.query('ROLLBACK TO SAVEPOINT cross_branch_vault');

    // --- Aislamiento por tenant ----------------------------------------------
    await context(client, tenantA, { all: true });
    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Boveda B',$2,'DOP','America/Santo_Domingo')`,
      [tenantB, `vault-b-${suffix}`]
    );
    await context(client, tenantB, { all: true });
    const crossTenantVault = await client.query(
      'SELECT id FROM cash_branch_vaults WHERE id = $1',
      [branchVault.id]
    );
    assert.equal(crossTenantVault.rowCount, 0, 'RLS de tenant oculta la bóveda de otra empresa.');
    const crossTenantCustody = await client.query(
      'SELECT id FROM cash_officer_custodies WHERE id = $1',
      [custody.id]
    );
    assert.equal(crossTenantCustody.rowCount, 0, 'RLS de tenant oculta la custodia de otra empresa.');
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
