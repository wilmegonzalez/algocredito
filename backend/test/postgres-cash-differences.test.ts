import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as differences from '../src/modules/cash/cash-differences.repository.js';
import * as vaults from '../src/modules/cash/cash-vault.repository.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';

const TEST_OPERATIONAL_DATE = '2026-08-01';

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

test('PostgreSQL: sobrantes y faltantes se resuelven por expediente, nunca editando movimientos', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 62);

    const suffix = randomUUID().slice(0, 8);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();
    const reviewerA = randomUUID();
    const approverA = randomUUID();
    const cashierA = randomUUID();
    const ownerRoleA = randomUUID();
    const staffRoleA = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Diferencias A',$2,'DOP','America/Santo_Domingo')`,
      [tenantA, `diff-a-${suffix}`]
    );
    await context(client, tenantA, { all: true });
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Owner Diferencia',$2,$3,'integration-test'),
              ($4,'Revisor Diferencia',$5,$6,'integration-test'),
              ($7,'Aprobador Diferencia',$8,$9,'integration-test'),
              ($10,'Cajero Diferencia',$11,$12,'integration-test')`,
      [
        ownerA, `dif-owner-${suffix}`, `dif-owner-${suffix}@example.test`,
        reviewerA, `dif-rev-${suffix}`, `dif-rev-${suffix}@example.test`,
        approverA, `dif-apr-${suffix}`, `dif-apr-${suffix}@example.test`,
        cashierA, `dif-cash-${suffix}`, `dif-cash-${suffix}@example.test`
      ]
    );
    await client.query(
      `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
              ($3,$2,'STAFF','Personal',ARRAY['cash.view']::text[],false,false)`,
      [ownerRoleA, tenantA, staffRoleA]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id,operational_type)
       VALUES ($1,$2,'OWNER',$3,'GENERAL'),
              ($1,$4,'CUSTOM',$5,'GENERAL'),
              ($1,$6,'CUSTOM',$5,'GENERAL'),
              ($1,$7,'CUSTOM',$5,'CASHIER')`,
      [tenantA, ownerA, ownerRoleA, reviewerA, staffRoleA, approverA, cashierA]
    );

    const branchResult = await client.query(
      `SELECT id, currency FROM branches WHERE tenant_id=$1 AND is_main=true`,
      [tenantA]
    );
    const mainA = branchResult.rows[0].id as string;
    const currency = branchResult.rows[0].currency as string;
    const denominationResult = await client.query(
      `SELECT id FROM currency_denominations WHERE currency=$1 AND face_value=1000.00`,
      [currency]
    );
    const den1000 = denominationResult.rows[0].id as string;
    const vaultMain = await vaults.ensureVault(client, {
      tenantId: tenantA, branchId: mainA, currency, actorId: ownerA
    });

    // --- 1. Tolerancia configurable por sucursal, moneda y origen --------
    await differences.savePolicy(client, {
      tenantId: tenantA,
      branchId: mainA,
      currency,
      origin: null,
      toleranceAmount: '100.00',
      additionalApprovalAmount: '5000.00',
      recurrenceWindowDays: 30,
      recurrenceAlertThreshold: 2,
      shortageAccountCode: '5-01-FALTANTES',
      overageAccountCode: '4-01-SOBRANTES',
      changeReason: 'Política inicial de tolerancia para toda la sucursal.',
      actorId: ownerA
    });
    const policy = await differences.tolerancePolicy(client, {
      tenantId: tenantA, branchId: mainA, currency, origin: 'VAULT_CLOSURE'
    });
    assert.equal(policy.toleranceAmount, '100.00');
    assert.equal(policy.shortageAccountCode, '5-01-FALTANTES');

    // --- 2. Un faltante abre su expediente con todo su contexto ----------
    const shortage = await differences.openDifference(client, {
      tenantId: tenantA,
      branchId: mainA,
      origin: 'VAULT_CLOSURE',
      vaultId: vaultMain.id,
      cashRegisterId: null,
      cashSessionId: null,
      closureId: null,
      closureLineId: null,
      auditId: null,
      transferId: null,
      currency,
      method: 'CASH',
      differenceType: 'SHORTAGE',
      amount: '6000.00',
      expectedAmount: '20000.00',
      declaredAmount: '14000.00',
      operationalDate: TEST_OPERATIONAL_DATE,
      explanation: 'Faltante detectado al contar la bóveda.',
      evidenceUrls: [],
      responsibleUserId: cashierA,
      withinTolerance: false,
      tolerancePolicyId: policy.policyId,
      requiresAdditionalApproval: true,
      accountingAccountCode: policy.shortageAccountCode
    });
    assert.equal(shortage.status, 'PENDING_EXPLANATION');
    assert.equal(shortage.differenceType, 'SHORTAGE');
    assert.equal(shortage.accountingAccountCode, '5-01-FALTANTES');

    await differences.insertLines(client, {
      tenantId: tenantA,
      differenceId: shortage.id,
      currency,
      lines: [{
        denominationId: den1000, expectedQuantity: 20, declaredQuantity: 14
      }]
    });
    const lines = await differences.lines(client, tenantA, shortage.id);
    assert.equal(lines.length, 1);
    assert.equal(lines[0].differenceQuantity, -6);

    // --- 3. La diferencia no se borra ni se altera en lo esencial --------
    await client.query('SAVEPOINT no_delete');
    await assert.rejects(
      client.query(
        'DELETE FROM cash_reconciliation_differences WHERE tenant_id=$1 AND id=$2',
        [tenantA, shortage.id]
      ),
      (cause: any) => cause.code === 'P0001'
        && /CASH_DIFFERENCE_CANNOT_BE_DELETED/.test(String(cause.message))
    );
    await client.query('ROLLBACK TO SAVEPOINT no_delete');

    await client.query('SAVEPOINT no_amount_edit');
    await assert.rejects(
      client.query(
        `UPDATE cash_reconciliation_differences SET amount = 0
         WHERE tenant_id=$1 AND id=$2`,
        [tenantA, shortage.id]
      ),
      (cause: any) => cause.code === 'P0001'
        && /CASH_DIFFERENCE_IMMUTABLE/.test(String(cause.message))
    );
    await client.query('ROLLBACK TO SAVEPOINT no_amount_edit');

    // --- 4. Circuito: explicación, revisión y decisión -------------------
    const explained = await differences.explainDifference(client, {
      tenantId: tenantA,
      differenceId: shortage.id,
      classification: 'COUNTING_ERROR',
      explanation: 'Se contaron seis billetes de mil de menos al cerrar.',
      evidenceUrls: []
    });
    assert.equal(explained.status, 'UNDER_REVIEW');

    // El responsable nunca revisa su propia diferencia.
    await client.query('SAVEPOINT self_review');
    await assert.rejects(
      client.query(
        `UPDATE cash_reconciliation_differences
         SET reviewer_user_id = $3, status = 'JUSTIFIED'
         WHERE tenant_id=$1 AND id=$2`,
        [tenantA, shortage.id, cashierA]
      ),
      (cause: any) => cause.code === '23514'
    );
    await client.query('ROLLBACK TO SAVEPOINT self_review');

    const decided = await differences.decideDifference(client, {
      tenantId: tenantA,
      differenceId: shortage.id,
      reviewerId: reviewerA,
      decision: 'APPROVED',
      status: 'APPROVED',
      notes: 'Aprobada tras revisar el conteo y las grabaciones.',
      escalatedTo: null
    });
    assert.equal(decided.status, 'APPROVED');
    assert.equal(decided.requiresAdditionalApproval, true);

    // --- 5. Aprobación adicional por monto -------------------------------
    const approved = await differences.grantAdditionalApproval(client, {
      tenantId: tenantA, differenceId: shortage.id, approverId: approverA
    });
    assert.equal(approved.additionalApprovedByUserId, approverA);
    const alreadyApproved = await differences.grantAdditionalApproval(client, {
      tenantId: tenantA, differenceId: shortage.id, approverId: ownerA
    });
    assert.equal(
      alreadyApproved, undefined,
      'La aprobación adicional se otorga una sola vez.'
    );

    // --- 6. Cierre con registro compensatorio ----------------------------
    // El compensatorio saca billetes de verdad: la bóveda tiene que tenerlos.
    await vaults.createVaultMovement(client, {
      tenantId: tenantA,
      branchId: mainA,
      vaultId: vaultMain.id,
      currency,
      movementType: 'FUND_IN',
      direction: 'INFLOW',
      amount: '10000.00',
      operationalDate: TEST_OPERATIONAL_DATE,
      reason: 'Fondeo previo al compensatorio de prueba',
      sourceType: 'VAULT_FUNDING',
      lines: [{ denominationId: den1000, quantity: 10 }],
      actorId: reviewerA,
      idempotencyKey: randomUUID()
    });
    const compensation = await vaults.createVaultMovement(client, {
      tenantId: tenantA,
      branchId: mainA,
      vaultId: vaultMain.id,
      currency,
      movementType: 'FORMAL_ADJUSTMENT',
      direction: 'OUTFLOW',
      amount: '6000.00',
      operationalDate: TEST_OPERATIONAL_DATE,
      reason: 'Registro compensatorio del faltante aprobado.',
      sourceType: 'DIFFERENCE_COMPENSATION',
      sourceId: shortage.id,
      lines: [{ denominationId: den1000, quantity: 6 }],
      actorId: reviewerA,
      idempotencyKey: shortage.id
    });
    const closed = await differences.closeDifference(client, {
      tenantId: tenantA,
      differenceId: shortage.id,
      actorId: reviewerA,
      resolution: 'Cerrada con el asiento compensatorio en la bóveda.',
      compensationMovementId: null,
      compensationVaultMovementId: compensation.id
    });
    assert.equal(closed.status, 'CLOSED');
    assert.equal(closed.compensationVaultMovementId, compensation.id);

    // Cerrada es terminal: ni siquiera el revisor la reabre editándola.
    await client.query('SAVEPOINT reopen');
    await assert.rejects(
      client.query(
        `UPDATE cash_reconciliation_differences SET status = 'UNDER_REVIEW'
         WHERE tenant_id=$1 AND id=$2`,
        [tenantA, shortage.id]
      ),
      (cause: any) => cause.code === 'P0001'
        && /CASH_DIFFERENCE_ALREADY_CLOSED/.test(String(cause.message))
    );
    await client.query('ROLLBACK TO SAVEPOINT reopen');

    // --- 7. La bitácora del expediente es inmutable ----------------------
    const events = await differences.events(client, tenantA, shortage.id);
    assert.equal(events.length, 0, 'Los eventos los escribe el servicio.');
    await differences.recordEvent(client, {
      tenantId: tenantA,
      differenceId: shortage.id,
      eventType: 'CLOSED',
      previousStatus: 'APPROVED',
      nextStatus: 'CLOSED',
      notes: 'Cierre registrado.',
      actorId: reviewerA
    });
    await client.query('SAVEPOINT event_edit');
    await assert.rejects(
      client.query(
        `UPDATE cash_difference_events SET notes = 'otra cosa'
         WHERE tenant_id=$1 AND difference_id=$2`,
        [tenantA, shortage.id]
      ),
      (cause: any) => cause.code === 'P0001'
        && /CASH_DIFFERENCE_EVENT_IMMUTABLE/.test(String(cause.message))
    );
    await client.query('ROLLBACK TO SAVEPOINT event_edit');

    // --- 8. Reincidencia por usuario dentro de la ventana ----------------
    await differences.openDifference(client, {
      tenantId: tenantA,
      branchId: mainA,
      origin: 'DENOMINATION_COUNT',
      vaultId: vaultMain.id,
      cashRegisterId: null,
      cashSessionId: null,
      closureId: null,
      closureLineId: null,
      auditId: null,
      transferId: null,
      currency,
      method: 'CASH',
      differenceType: 'OVERAGE',
      amount: '50.00',
      expectedAmount: '20000.00',
      declaredAmount: '20050.00',
      operationalDate: TEST_OPERATIONAL_DATE,
      explanation: 'Sobrante hallado al recontar las denominaciones.',
      evidenceUrls: [],
      responsibleUserId: cashierA,
      withinTolerance: true,
      tolerancePolicyId: null,
      requiresAdditionalApproval: false,
      accountingAccountCode: null
    });
    const recurrence = await differences.recurrenceCount(client, {
      tenantId: tenantA,
      responsibleUserId: cashierA,
      windowDays: 30,
      referenceDate: TEST_OPERATIONAL_DATE
    });
    assert.equal(recurrence, 2, 'Dos incidencias del mismo responsable.');

    // --- 9. Reporte agregado por período ---------------------------------
    const report = await differences.report(client, {
      tenantId: tenantA,
      branchId: mainA,
      from: TEST_OPERATIONAL_DATE,
      to: TEST_OPERATIONAL_DATE,
      groupBy: 'USER'
    });
    assert.equal(report.length, 1);
    assert.equal(report[0].incidents, 2);
    assert.equal(report[0].shortages, 1);
    assert.equal(report[0].overages, 1);

    // --- 10. OWNER unipersonal no queda esperando su propio revisor ------
    const ownerDifference = await differences.openDifference(client, {
      tenantId: tenantA,
      branchId: mainA,
      origin: 'DENOMINATION_COUNT',
      vaultId: vaultMain.id,
      cashRegisterId: null,
      cashSessionId: null,
      closureId: null,
      closureLineId: null,
      auditId: null,
      transferId: null,
      currency,
      method: 'CASH',
      differenceType: 'SHORTAGE',
      amount: '110000.00',
      expectedAmount: '110000.00',
      declaredAmount: '0.00',
      operationalDate: TEST_OPERATIONAL_DATE,
      explanation: 'Diferencia propia del propietario pendiente de explicar.',
      evidenceUrls: [],
      responsibleUserId: ownerA,
      withinTolerance: false,
      tolerancePolicyId: policy.policyId,
      requiresAdditionalApproval: true,
      accountingAccountCode: policy.shortageAccountCode
    });
    await differences.explainDifference(client, {
      tenantId: tenantA,
      differenceId: ownerDifference.id,
      classification: 'REGISTRATION_ERROR',
      explanation: 'El propietario documentó el error de registro antes del cierre.',
      evidenceUrls: []
    });
    const ownerPrepared = await differences.prepareOwnerDirectClosure(client, {
      tenantId: tenantA,
      differenceId: ownerDifference.id,
      ownerId: ownerA,
      resolution: 'Propietario resuelve directamente con trazabilidad completa.'
    });
    assert.equal(ownerPrepared.status, 'APPROVED');
    assert.equal(ownerPrepared.additionalApprovedByUserId, ownerA);
    const ownerClosed = await differences.closeDifference(client, {
      tenantId: tenantA,
      differenceId: ownerDifference.id,
      actorId: ownerA,
      resolution: 'Expediente cerrado directamente por el propietario.',
      compensationMovementId: null,
      compensationVaultMovementId: null
    });
    assert.equal(ownerClosed.status, 'CLOSED');

    // --- 11. Aislamiento por tenant --------------------------------------
    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Diferencias B',$2,'DOP','America/Santo_Domingo')`,
      [tenantB, `diff-b-${suffix}`]
    );
    await context(client, tenantB, { all: true });
    const foreign = await differences.differences(client, {
      tenantId: tenantA, branchId: null
    });
    assert.equal(
      foreign.length, 0,
      'Sin el contexto del tenant dueño, RLS no devuelve ningún expediente.'
    );
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
