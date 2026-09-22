import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as cash from '../src/modules/cash/cash.repository.js';
import * as cashiers from '../src/modules/cash/cash-cashiers.repository.js';
import * as vault from '../src/modules/cash/cash-vault.repository.js';
import * as delivery from '../src/modules/cash/cash-fund-delivery.repository.js';
import * as denomination from '../src/modules/cash/cash-denomination.repository.js';
import * as transfers from '../src/modules/cash/cash-transfers.repository.js';

/**
 * El efectivo que entra o sale de la gaveta durante la jornada.
 *
 * Un cajero no solo recibe el fondo inicial: durante el día el oficial puede
 * entregarle más efectivo (entrega ADDITIONAL) y el cajero puede devolverle
 * el exceso (entrega RETURN). Las dos mueven billetes reales, así que las dos
 * tienen que mover por igual las dos caras del esperado —el inventario por
 * denominación y el monto en dinero—, o el cuadre se contradice a sí mismo:
 * las denominaciones cuadrarían mientras el total declara un sobrante o un
 * faltante que nadie tiene.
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

async function context(client: PoolClient, tenantId: string, branchIds: string[]) {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, false),
            set_config('app.branch_scope_enabled', 'true', false),
            set_config('app.branch_all', 'false', false),
            set_config('app.branch_ids', $2, false)`,
    [tenantId, branchIds.join(',')]
  );
}

function inventoryValue(
  rows: Array<{ faceValue: string; expectedQuantity: number }>
): string {
  const minor = rows.reduce(
    (total, row) =>
      total + BigInt(Math.round(Number(row.faceValue) * 100)) * BigInt(row.expectedQuantity),
    0n
  );
  return `${minor / 100n}.${String(minor % 100n).padStart(2, '0')}`;
}

test('PostgreSQL: entregas y devoluciones mueven el esperado de la jornada', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const suffix = randomUUID().slice(0, 8);
    const tenantId = randomUUID();
    const owner = randomUUID();
    const officer = randomUUID();
    const cashier = randomUUID();
    const ownerRole = randomUUID();
    const officerRole = randomUUID();
    const cashierRole = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Traspasos',$2,'DOP','America/Santo_Domingo')`,
      [tenantId, `handoff-${suffix}`]
    );
    await client.query(
      `SELECT set_config('app.tenant_id', $1, false),
              set_config('app.branch_scope_enabled', 'true', false),
              set_config('app.branch_all', 'true', false),
              set_config('app.branch_ids', '', false)`,
      [tenantId]
    );
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Propietario',$2,$3,'integration-test'),
              ($4,'Oficial',$5,$6,'integration-test'),
              ($7,'Cajero',$8,$9,'integration-test')`,
      [
        owner, `handoff-owner-${suffix}`, `handoff-owner-${suffix}@example.test`,
        officer, `handoff-officer-${suffix}`, `handoff-officer-${suffix}@example.test`,
        cashier, `handoff-cashier-${suffix}`, `handoff-cashier-${suffix}@example.test`
      ]
    );
    await client.query(
      `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
              ($3,$2,'CASH_OFFICER','Oficial de caja',
               ARRAY['cash.view','cash.sessions.fund']::text[],true,false),
              ($4,$2,'CASHIER','Cajero',
               ARRAY['cash.view','cash.sessions.operate']::text[],true,false)`,
      [ownerRole, tenantId, officerRole, cashierRole]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id)
       VALUES ($1,$2,'OWNER',$3),($1,$4,'CUSTOM',$5),($1,$6,'CUSTOM',$7)`,
      [tenantId, owner, ownerRole, officer, officerRole, cashier, cashierRole]
    );

    const branchResult = await client.query(
      'SELECT id FROM branches WHERE tenant_id=$1 AND is_main=true',
      [tenantId]
    );
    const branchId = branchResult.rows[0].id as string;
    const registerResult = await client.query(
      `SELECT id, currency FROM cash_registers
       WHERE tenant_id=$1 AND branch_id=$2 AND code='PRINCIPAL'`,
      [tenantId, branchId]
    );
    const registerId = registerResult.rows[0].id as string;
    const currency = registerResult.rows[0].currency as string;

    const denominations = await client.query(
      `SELECT id, face_value::text AS "faceValue"
       FROM currency_denominations WHERE currency=$1`,
      [currency]
    );
    const den2000 = denominations.rows.find((row: any) => row.faceValue === '2000.00').id;
    const den1000 = denominations.rows.find((row: any) => row.faceValue === '1000.00').id;

    await context(client, tenantId, [branchId]);
    const policy = await vault.currentCustodyPolicy(client, tenantId);
    const branchVault = await vault.ensureVault(client, {
      tenantId, branchId, currency, actorId: owner
    });
    await vault.createVaultMovement(client, {
      tenantId, branchId, vaultId: branchVault.id, currency,
      movementType: 'FUND_IN', direction: 'INFLOW', amount: '1000000.00',
      operationalDate: '2026-09-01', reason: 'Fondeo de prueba',
      sourceType: 'VAULT_FUNDING',
      lines: [{ denominationId: den2000, quantity: 500 }],
      actorId: owner, idempotencyKey: randomUUID()
    });
    await cashiers.createAssignment(client, {
      tenantId, branchId, vaultId: branchVault.id, cashRegisterId: registerId,
      currency, cashierUserId: cashier, reason: 'Habilitación de prueba',
      actorId: officer, effectiveFrom: '2026-01-01', effectiveUntil: null
    });
    const custody = await vault.createCustody(client, {
      tenantId, branchId, vaultId: branchVault.id, officerUserId: officer,
      currency, operationalDate: '2026-09-01',
      custodyCode: `CUS-HAND-${suffix.toUpperCase()}`, policyVersionId: policy.id,
      vaultBalanceAtOpen: '1000000.00',
      allocationPercent: policy.officerAllocationPercent,
      allocatedAmount: '600000.00', openedBy: officer, idempotencyKey: randomUUID()
    });
    await vault.createVaultMovement(client, {
      tenantId, branchId, vaultId: branchVault.id, currency,
      movementType: 'ALLOCATE_TO_OFFICER', direction: 'OUTFLOW', amount: '600000.00',
      operationalDate: '2026-09-01', reason: 'Asignación de custodia de prueba',
      relatedCustodyId: custody.id, sourceType: 'OFFICER_ALLOCATION',
      lines: [{ denominationId: den2000, quantity: 300 }],
      actorId: officer, idempotencyKey: randomUUID()
    });

    // --- Fondo inicial: 100 x 2000 = 200,000 --------------------------------
    const session = await cash.openSession(client, {
      tenantId, branchId, registerId, actorId: officer,
      responsibleUserId: cashier, currency, operationalDate: '2026-09-01',
      openingAmount: 0, idempotencyKey: randomUUID(),
      sessionCode: `CAJ-HAND-${suffix.toUpperCase()}`, status: 'PENDING_FUNDING'
    });
    const opening = await delivery.createDelivery(client, {
      tenantId, branchId, custodyId: custody.id, cashSessionId: session.id,
      cashRegisterId: registerId, officerUserId: officer, cashierUserId: cashier,
      currency, deliveryType: 'OPENING', direction: 'OFFICER_TO_CASHIER',
      amount: '200000.00', operationalDate: '2026-09-01',
      deliveryCode: `ENT-HAND-1-${suffix.toUpperCase()}`,
      reason: 'Fondo inicial de prueba', registeredBy: officer,
      idempotencyKey: randomUUID(),
      lines: [{ denominationId: den2000, currency, quantity: 100, subtotal: '200000.00' }]
    });
    await delivery.insertConfirmationLines(client, {
      tenantId, branchId, deliveryId: opening.id,
      lines: [{ denominationId: den2000, currency, quantity: 100 }]
    });
    await delivery.confirmDelivery(client, {
      tenantId, deliveryId: opening.id, actorId: cashier, amount: '200000.00'
    });
    await delivery.activateSession(client, {
      tenantId, sessionId: session.id, openingAmount: '200000.00',
      sessionCode: `CAJ-HAND-${suffix.toUpperCase()}`
    });
    await denomination.recordDenominationMovements(client, {
      tenantId, branchId, cashRegisterId: registerId, cashSessionId: session.id,
      cashierUserId: cashier, currency, direction: 'IN',
      sourceType: 'FUND_DELIVERY', sourceId: opening.id,
      operationalDate: '2026-09-01', actorId: cashier,
      lines: [{ denominationId: den2000, quantity: 100 }]
    });

    const afterOpening = await cash.sessionSummary(client, tenantId, session.id);
    assert.equal(
      afterOpening.find((line: any) => line.code === 'CASH').expectedAmount,
      '200000.00'
    );

    // --- Entrega adicional confirmada: 50 x 1000 = 50,000 -------------------
    const additional = await delivery.createDelivery(client, {
      tenantId, branchId, custodyId: custody.id, cashSessionId: session.id,
      cashRegisterId: registerId, officerUserId: officer, cashierUserId: cashier,
      currency, deliveryType: 'ADDITIONAL', direction: 'OFFICER_TO_CASHIER',
      amount: '50000.00', operationalDate: '2026-09-01',
      deliveryCode: `ENT-HAND-2-${suffix.toUpperCase()}`,
      reason: 'Reposición de sencillo de prueba', registeredBy: officer,
      idempotencyKey: randomUUID(),
      lines: [{ denominationId: den1000, currency, quantity: 50, subtotal: '50000.00' }]
    });
    await delivery.insertConfirmationLines(client, {
      tenantId, branchId, deliveryId: additional.id,
      lines: [{ denominationId: den1000, currency, quantity: 50 }]
    });
    await delivery.confirmDelivery(client, {
      tenantId, deliveryId: additional.id, actorId: cashier, amount: '50000.00'
    });
    await denomination.recordDenominationMovements(client, {
      tenantId, branchId, cashRegisterId: registerId, cashSessionId: session.id,
      cashierUserId: cashier, currency, direction: 'IN',
      sourceType: 'FUND_DELIVERY', sourceId: additional.id,
      operationalDate: '2026-09-01', actorId: cashier,
      lines: [{ denominationId: den1000, quantity: 50 }]
    });

    const inventoryAfterAdditional = await denomination.expectedInventoryBySession(
      client, tenantId, session.id
    );
    assert.equal(
      inventoryValue(inventoryAfterAdditional), '250000.00',
      'El inventario físico esperado ya cuenta la reposición.'
    );
    const afterAdditional = await cash.sessionSummary(client, tenantId, session.id);
    assert.equal(
      afterAdditional.find((line: any) => line.code === 'CASH').expectedAmount,
      '250000.00',
      'El monto esperado tiene que contar la reposición igual que el inventario.'
    );

    // --- Devolución confirmada del exceso: 20 x 1000 = 20,000 ---------------
    const returned = await delivery.createDelivery(client, {
      tenantId, branchId, custodyId: custody.id, cashSessionId: session.id,
      cashRegisterId: registerId, officerUserId: officer, cashierUserId: cashier,
      currency, deliveryType: 'RETURN', direction: 'CASHIER_TO_OFFICER',
      amount: '20000.00', operationalDate: '2026-09-01',
      deliveryCode: `ENT-HAND-3-${suffix.toUpperCase()}`,
      reason: 'Retiro del exceso de prueba', registeredBy: cashier,
      idempotencyKey: randomUUID(),
      lines: [{ denominationId: den1000, currency, quantity: 20, subtotal: '20000.00' }]
    });
    await delivery.insertConfirmationLines(client, {
      tenantId, branchId, deliveryId: returned.id,
      lines: [{ denominationId: den1000, currency, quantity: 20 }]
    });
    await delivery.confirmDelivery(client, {
      tenantId, deliveryId: returned.id, actorId: officer, amount: '20000.00'
    });
    await denomination.recordDenominationMovements(client, {
      tenantId, branchId, cashRegisterId: registerId, cashSessionId: session.id,
      cashierUserId: cashier, currency, direction: 'OUT',
      sourceType: 'FUND_DELIVERY', sourceId: returned.id,
      operationalDate: '2026-09-01', actorId: officer,
      lines: [{ denominationId: den1000, quantity: 20 }]
    });

    const inventoryAfterReturn = await denomination.expectedInventoryBySession(
      client, tenantId, session.id
    );
    assert.equal(
      inventoryValue(inventoryAfterReturn), '230000.00',
      'Salieron 20 billetes de 1000 de los 50 que había entrado.'
    );
    const afterReturn = await cash.sessionSummary(client, tenantId, session.id);
    assert.equal(
      afterReturn.find((line: any) => line.code === 'CASH').expectedAmount,
      '230000.00',
      'Una devolución confirmada baja el esperado en lo devuelto.'
    );
    assert.equal(
      afterReturn.find((line: any) => line.code === 'CASH').custodyAmount,
      '30000.00',
      'El desglose separa lo traspasado por custodia de la apertura.'
    );

    /*
     * Entrega del efectivo contado al terminar la jornada.
     *
     * Se hace por el circuito de transferencias, que es el que tiene
     * recuento del receptor. El dinero sale de la gaveta al despacharse, así
     * que desde ese momento el esperado tiene que bajar: si no bajara, el
     * cajero que entrega todo y cierra dejaría la jornada aparentando un
     * faltante por el importe íntegro de lo entregado.
     */
    const handoff = await transfers.createTransfer(client, {
      tenantId, transferCode: `TRF-HAND-${suffix.toUpperCase()}`,
      transferType: 'CASHIER_TO_OFFICER',
      sourceBranchId: branchId, destinationBranchId: branchId,
      sourceVaultId: null, destinationVaultId: branchVault.id,
      senderUserId: cashier, receiverUserId: officer,
      cashRegisterId: registerId, cashSessionId: session.id,
      currency, amount: '230000.00', operationalDate: '2026-09-01',
      reason: 'Entrega del efectivo contado al cierre',
      evidenceUrls: [], isExtraordinary: false, extraordinaryReason: null,
      requiresApproval: false, actorId: cashier, idempotencyKey: randomUUID()
    });
    const beforeDispatch = await cash.sessionSummary(client, tenantId, session.id);
    assert.equal(
      beforeDispatch.find((line: any) => line.code === 'CASH').expectedAmount,
      '230000.00',
      'Solicitada pero sin despachar, el dinero sigue en la gaveta.'
    );
    const dispatched = await transfers.dispatchTransfer(client, {
      tenantId, transferId: handoff.id, actorId: cashier,
      sequenceCode: null, fromStatuses: ['REQUESTED', 'APPROVED']
    });
    assert.equal(dispatched.status, 'DISPATCHED');
    const afterHandoff = await cash.sessionSummary(client, tenantId, session.id);
    assert.equal(
      afterHandoff.find((line: any) => line.code === 'CASH').expectedAmount,
      '0.00',
      'Entregado todo lo contado, la gaveta queda en cero y puede cerrarse.'
    );
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
