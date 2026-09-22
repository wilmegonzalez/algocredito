import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as transfers from '../src/modules/cash/cash-transfers.repository.js';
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

test('PostgreSQL: transferencias de efectivo con doble control, estados y reverso', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 60);

    const suffix = randomUUID().slice(0, 8);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();
    const officerA = randomUUID();
    const cashierA = randomUUID();
    const cashierB = randomUUID();
    const approverA = randomUUID();
    const ownerRoleA = randomUUID();
    const staffRoleA = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Transferencias A',$2,'DOP','America/Santo_Domingo')`,
      [tenantA, `transfers-a-${suffix}`]
    );
    await context(client, tenantA, { all: true });
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Owner Transf',$2,$3,'integration-test'),
              ($4,'Oficial Transf',$5,$6,'integration-test'),
              ($7,'Cajero Transf A',$8,$9,'integration-test'),
              ($10,'Cajero Transf B',$11,$12,'integration-test'),
              ($13,'Aprobador Transf',$14,$15,'integration-test')`,
      [
        ownerA, `trf-owner-${suffix}`, `trf-owner-${suffix}@example.test`,
        officerA, `trf-officer-${suffix}`, `trf-officer-${suffix}@example.test`,
        cashierA, `trf-cashier-a-${suffix}`, `trf-cashier-a-${suffix}@example.test`,
        cashierB, `trf-cashier-b-${suffix}`, `trf-cashier-b-${suffix}@example.test`,
        approverA, `trf-approver-${suffix}`, `trf-approver-${suffix}@example.test`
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
              ($1,$4,'CUSTOM',$5,'CASH_OFFICER'),
              ($1,$6,'CUSTOM',$5,'CASHIER'),
              ($1,$7,'CUSTOM',$5,'CASHIER'),
              ($1,$8,'CUSTOM',$5,'GENERAL')`,
      [tenantA, ownerA, ownerRoleA, officerA, staffRoleA, cashierA, cashierB, approverA]
    );

    const mainResult = await client.query(
      `SELECT id, currency FROM branches WHERE tenant_id=$1 AND is_main=true`,
      [tenantA]
    );
    const mainA = mainResult.rows[0].id as string;
    const currency = mainResult.rows[0].currency as string;
    const northResult = await client.query(
      `INSERT INTO branches (tenant_id,code,name,status,is_main,timezone,created_by,currency)
       VALUES ($1,'NORTE','Norte','ACTIVE',false,'America/Santo_Domingo',$2,$3)
       RETURNING id`,
      [tenantA, ownerA, currency]
    );
    const northA = northResult.rows[0].id as string;
    const registerResult = await client.query(
      `SELECT id FROM cash_registers
       WHERE tenant_id=$1 AND branch_id=$2 AND code='PRINCIPAL'`,
      [tenantA, mainA]
    );
    const registerMain = registerResult.rows[0].id as string;
    const denominationResult = await client.query(
      `SELECT id FROM currency_denominations
       WHERE currency=$1 AND face_value=1000.00`,
      [currency]
    );
    const den1000 = denominationResult.rows[0].id as string;

    const vaultMain = await vaults.ensureVault(client, {
      tenantId: tenantA, branchId: mainA, currency, actorId: ownerA
    });
    const vaultNorth = await vaults.ensureVault(client, {
      tenantId: tenantA, branchId: northA, currency, actorId: ownerA
    });
    await vaults.createVaultMovement(client, {
      tenantId: tenantA, branchId: mainA, vaultId: vaultMain.id, currency,
      movementType: 'FUND_IN', direction: 'INFLOW', amount: '500000.00',
      operationalDate: TEST_OPERATIONAL_DATE, reason: 'Fondeo para transferencias',
      sourceType: 'VAULT_FUNDING',
      lines: [{ denominationId: den1000, quantity: 500 }],
      actorId: ownerA, idempotencyKey: randomUUID()
    });

    // --- 1. Los seis flujos se registran con sus extremos propios ---------
    const flows: Array<[transfers.CashTransferType, Record<string, unknown>]> = [
      ['VAULT_TO_OFFICER', {
        sourceVaultId: vaultMain.id, receiverUserId: officerA, senderUserId: null,
        destinationVaultId: null, cashRegisterId: null
      }],
      ['OFFICER_TO_CASHIER', {
        senderUserId: officerA, receiverUserId: cashierA,
        cashRegisterId: registerMain, sourceVaultId: null, destinationVaultId: null
      }],
      ['CASHIER_TO_OFFICER', {
        senderUserId: cashierA, receiverUserId: officerA,
        cashRegisterId: registerMain, sourceVaultId: null, destinationVaultId: null
      }],
      ['OFFICER_TO_VAULT', {
        senderUserId: officerA, destinationVaultId: vaultMain.id,
        sourceVaultId: null, receiverUserId: null, cashRegisterId: null
      }]
    ];
    const created: Record<string, string> = {};
    for (const [type, endpoints] of flows) {
      const row = await transfers.createTransfer(client, {
        tenantId: tenantA,
        transferCode: `TRF-${type.replace(/_/g, '')}-${suffix.toUpperCase()}`,
        transferType: type,
        sourceBranchId: mainA,
        destinationBranchId: mainA,
        sourceVaultId: (endpoints.sourceVaultId as string) ?? null,
        destinationVaultId: (endpoints.destinationVaultId as string) ?? null,
        senderUserId: (endpoints.senderUserId as string) ?? null,
        receiverUserId: (endpoints.receiverUserId as string) ?? null,
        cashRegisterId: (endpoints.cashRegisterId as string) ?? null,
        cashSessionId: null,
        currency,
        amount: '10000.00',
        operationalDate: TEST_OPERATIONAL_DATE,
        reason: `Transferencia de prueba ${type}`,
        evidenceUrls: [],
        isExtraordinary: false,
        extraordinaryReason: null,
        requiresApproval: true,
        actorId: ownerA,
        idempotencyKey: randomUUID()
      });
      assert.equal(row.status, 'REQUESTED');
      created[type] = row.id;
    }

    // Bóveda a bóveda entre sucursales distintas.
    const vaultToVault = await transfers.createTransfer(client, {
      tenantId: tenantA,
      transferCode: `TRF-VV-${suffix.toUpperCase()}`,
      transferType: 'VAULT_TO_VAULT',
      sourceBranchId: mainA, destinationBranchId: northA,
      sourceVaultId: vaultMain.id, destinationVaultId: vaultNorth.id,
      senderUserId: null, receiverUserId: null,
      cashRegisterId: null, cashSessionId: null,
      currency, amount: '25000.00', operationalDate: TEST_OPERATIONAL_DATE,
      reason: 'Traslado entre bóvedas de sucursales', evidenceUrls: [],
      isExtraordinary: false, extraordinaryReason: null, requiresApproval: true,
      actorId: ownerA, idempotencyKey: randomUUID()
    });
    assert.equal(vaultToVault.status, 'REQUESTED');

    // Un traslado entre bóvedas exige bóvedas distintas.
    await client.query('SAVEPOINT same_vault');
    await assert.rejects(
      transfers.createTransfer(client, {
        tenantId: tenantA, transferCode: `TRF-BAD-${suffix.toUpperCase()}`,
        transferType: 'VAULT_TO_VAULT',
        sourceBranchId: mainA, destinationBranchId: mainA,
        sourceVaultId: vaultMain.id, destinationVaultId: vaultMain.id,
        senderUserId: null, receiverUserId: null,
        cashRegisterId: null, cashSessionId: null,
        currency, amount: '100.00', operationalDate: TEST_OPERATIONAL_DATE,
        reason: 'Traslado a la misma bóveda', evidenceUrls: [],
        isExtraordinary: false, extraordinaryReason: null, requiresApproval: true,
        actorId: ownerA, idempotencyKey: randomUUID()
      }),
      (cause: any) => cause.code === '23514'
    );
    await client.query('ROLLBACK TO SAVEPOINT same_vault');

    // --- 2. Cajero a cajero prohibido salvo excepción autorizada ---------
    await client.query('SAVEPOINT cashier_to_cashier');
    await assert.rejects(
      transfers.createTransfer(client, {
        tenantId: tenantA, transferCode: `TRF-CC-${suffix.toUpperCase()}`,
        transferType: 'OFFICER_TO_CASHIER',
        sourceBranchId: mainA, destinationBranchId: mainA,
        sourceVaultId: null, destinationVaultId: null,
        senderUserId: cashierA, receiverUserId: cashierB,
        cashRegisterId: registerMain, cashSessionId: null,
        currency, amount: '500.00', operationalDate: TEST_OPERATIONAL_DATE,
        reason: 'Intento de traslado directo entre cajeros', evidenceUrls: [],
        isExtraordinary: false, extraordinaryReason: null, requiresApproval: false,
        actorId: ownerA, idempotencyKey: randomUUID()
      }),
      (cause: any) => cause.message.includes('CASH_TRANSFER_CASHIER_TO_CASHIER_DENIED')
    );
    await client.query('ROLLBACK TO SAVEPOINT cashier_to_cashier');

    // La misma operación como extraordinaria autorizada sí se registra.
    const extraordinary = await transfers.createTransfer(client, {
      tenantId: tenantA, transferCode: `TRF-EX-${suffix.toUpperCase()}`,
      transferType: 'EXTRAORDINARY',
      sourceBranchId: mainA, destinationBranchId: mainA,
      sourceVaultId: null, destinationVaultId: null,
      senderUserId: cashierA, receiverUserId: cashierB,
      cashRegisterId: registerMain, cashSessionId: null,
      currency, amount: '500.00', operationalDate: TEST_OPERATIONAL_DATE,
      reason: 'Traslado extraordinario entre cajeros', evidenceUrls: [],
      isExtraordinary: true,
      extraordinaryReason: 'Autorizado por gerencia ante cierre imprevisto',
      requiresApproval: true, actorId: ownerA, idempotencyKey: randomUUID()
    });
    assert.equal(extraordinary.status, 'REQUESTED');

    // Una extraordinaria sin justificación propia es imposible.
    await client.query('SAVEPOINT extraordinary_without_reason');
    await assert.rejects(
      transfers.createTransfer(client, {
        tenantId: tenantA, transferCode: `TRF-EX2-${suffix.toUpperCase()}`,
        transferType: 'EXTRAORDINARY',
        sourceBranchId: mainA, destinationBranchId: mainA,
        sourceVaultId: null, destinationVaultId: null,
        senderUserId: cashierA, receiverUserId: cashierB,
        cashRegisterId: null, cashSessionId: null,
        currency, amount: '500.00', operationalDate: TEST_OPERATIONAL_DATE,
        reason: 'Extraordinaria sin justificar', evidenceUrls: [],
        isExtraordinary: true, extraordinaryReason: null,
        requiresApproval: true, actorId: ownerA, idempotencyKey: randomUUID()
      }),
      (cause: any) => cause.code === '23514'
    );
    await client.query('ROLLBACK TO SAVEPOINT extraordinary_without_reason');

    // --- 3. Idempotencia: la misma clave no crea dos transferencias ------
    const idempotencyKey = randomUUID();
    await transfers.createTransfer(client, {
      tenantId: tenantA, transferCode: `TRF-ID1-${suffix.toUpperCase()}`,
      transferType: 'VAULT_TO_OFFICER',
      sourceBranchId: mainA, destinationBranchId: mainA,
      sourceVaultId: vaultMain.id, destinationVaultId: null,
      senderUserId: null, receiverUserId: officerA,
      cashRegisterId: null, cashSessionId: null,
      currency, amount: '1000.00', operationalDate: TEST_OPERATIONAL_DATE,
      reason: 'Primera con esta clave', evidenceUrls: [],
      isExtraordinary: false, extraordinaryReason: null, requiresApproval: true,
      actorId: ownerA, idempotencyKey
    });
    // Un reintento con la misma clave devuelve la misma transferencia, no
    // una segunda ni un error: la idempotencia es real (118).
    const firstWithKey = (await client.query(
      'SELECT id FROM cash_transfers WHERE tenant_id=$1 AND requested_by=$2 AND idempotency_key=$3',
      [tenantA, ownerA, idempotencyKey]
    )).rows[0].id;
    const replayed = await transfers.createTransfer(client, {
      tenantId: tenantA, transferCode: `TRF-ID2-${suffix.toUpperCase()}`,
      transferType: 'VAULT_TO_OFFICER',
      sourceBranchId: mainA, destinationBranchId: mainA,
      sourceVaultId: vaultMain.id, destinationVaultId: null,
      senderUserId: null, receiverUserId: officerA,
      cashRegisterId: null, cashSessionId: null,
      currency, amount: '1000.00', operationalDate: TEST_OPERATIONAL_DATE,
      reason: 'Reintento con la misma clave', evidenceUrls: [],
      isExtraordinary: false, extraordinaryReason: null, requiresApproval: true,
      actorId: ownerA, idempotencyKey
    });
    assert.equal(replayed.id, firstWithKey);
    assert.equal(replayed.inserted, false);

    // --- 4. Ciclo completo: aprobar, despachar, recibir, conciliar -------
    const target = created['VAULT_TO_OFFICER'];

    // Aprobar exige un usuario distinto de quien solicitó.
    await client.query('SAVEPOINT self_approval');
    await assert.rejects(
      transfers.approveTransfer(client, {
        tenantId: tenantA, transferId: target, actorId: ownerA,
        reason: 'Intento de aprobar mi propia solicitud'
      }),
      (cause: any) => cause.code === '23514'
        && String(cause.constraint) === 'cash_transfers_approval_shape_060'
    );
    await client.query('ROLLBACK TO SAVEPOINT self_approval');

    const approved = await transfers.approveTransfer(client, {
      tenantId: tenantA, transferId: target, actorId: approverA,
      reason: 'Autorizado por tesorería'
    });
    assert.equal(approved.status, 'APPROVED');

    // No se puede recibir lo que no se ha despachado.
    assert.equal(
      await transfers.receiveTransfer(client, {
        tenantId: tenantA, transferId: target, actorId: officerA,
        confirmedAmount: '10000.00'
      }),
      undefined,
      'Sin despacho no hay recepción posible.'
    );

    await transfers.insertLines(client, {
      tenantId: tenantA, transferId: target, lineType: 'DISPATCHED',
      currency, lines: [{ denominationId: den1000, quantity: 10 }]
    });
    const dispatched = await transfers.dispatchTransfer(client, {
      tenantId: tenantA, transferId: target, actorId: ownerA,
      sequenceCode: null, fromStatuses: ['REQUESTED', 'APPROVED']
    });
    assert.equal(dispatched.status, 'DISPATCHED');

    // En tránsito: el dinero todavía no está disponible para quien recibe.
    assert.equal(
      await transfers.inTransitForReceiver(client, tenantA, officerA, currency),
      '10000.00',
      'Lo despachado y sin confirmar cuenta como en tránsito, nunca como disponible.'
    );

    const received = await transfers.receiveTransfer(client, {
      tenantId: tenantA, transferId: target, actorId: officerA,
      confirmedAmount: '10000.00'
    });
    assert.equal(received.status, 'RECEIVED');
    assert.equal(received.confirmedAmount, '10000.00');
    assert.equal(
      await transfers.inTransitForReceiver(client, tenantA, officerA, currency),
      '0',
      'Confirmada la recepción, deja de estar en tránsito.'
    );

    const reconciled = await transfers.reconcileTransfer(client, {
      tenantId: tenantA, transferId: target, actorId: approverA
    });
    assert.equal(reconciled.status, 'RECONCILED');

    // --- 5. Transiciones inválidas bloqueadas por la base de datos -------
    await client.query('SAVEPOINT invalid_transition');
    await assert.rejects(
      client.query(
        `UPDATE cash_transfers SET status = 'DISPATCHED'
         WHERE tenant_id = $1 AND id = $2`,
        [tenantA, target]
      ),
      (cause: any) => cause.message.includes('CASH_TRANSFER_INVALID_TRANSITION')
    );
    await client.query('ROLLBACK TO SAVEPOINT invalid_transition');

    // Los hechos económicos de una transferencia nunca se reescriben.
    await client.query('SAVEPOINT immutable');
    await assert.rejects(
      client.query(
        `UPDATE cash_transfers SET amount = 999999.00
         WHERE tenant_id = $1 AND id = $2`,
        [tenantA, target]
      ),
      (cause: any) => cause.message.includes('CASH_TRANSFER_IMMUTABLE')
    );
    await client.query('ROLLBACK TO SAVEPOINT immutable');

    // --- 6. Reverso compensatorio: el original se marca, no se borra -----
    const reversedOriginal = await transfers.markReversed(client, {
      tenantId: tenantA, transferId: target, actorId: approverA,
      reason: 'El efectivo se devolvió por error de conteo posterior'
    });
    assert.equal(reversedOriginal.status, 'REVERSED');
    const stillThere = await transfers.transferById(client, tenantA, target);
    assert.ok(stillThere, 'La transferencia reversada sigue existiendo.');
    assert.equal(stillThere.amount, '10000.00');

    const reversal = await transfers.createTransfer(client, {
      tenantId: tenantA, transferCode: `REV-${suffix.toUpperCase()}`,
      transferType: 'OFFICER_TO_VAULT',
      sourceBranchId: mainA, destinationBranchId: mainA,
      sourceVaultId: null, destinationVaultId: vaultMain.id,
      senderUserId: officerA, receiverUserId: null,
      cashRegisterId: null, cashSessionId: null,
      currency, amount: '10000.00', operationalDate: TEST_OPERATIONAL_DATE,
      reason: 'Reverso compensatorio de la transferencia original',
      evidenceUrls: [], isExtraordinary: false, extraordinaryReason: null,
      requiresApproval: true, actorId: approverA, idempotencyKey: randomUUID()
    });
    await transfers.linkReversal(client, {
      tenantId: tenantA, reversalId: reversal.id, originalId: target
    });

    // Una transferencia solo se reversa una vez.
    await client.query('SAVEPOINT double_reversal');
    const secondReversal = await transfers.createTransfer(client, {
      tenantId: tenantA, transferCode: `REV2-${suffix.toUpperCase()}`,
      transferType: 'OFFICER_TO_VAULT',
      sourceBranchId: mainA, destinationBranchId: mainA,
      sourceVaultId: null, destinationVaultId: vaultMain.id,
      senderUserId: officerA, receiverUserId: null,
      cashRegisterId: null, cashSessionId: null,
      currency, amount: '10000.00', operationalDate: TEST_OPERATIONAL_DATE,
      reason: 'Segundo reverso de la misma transferencia', evidenceUrls: [],
      isExtraordinary: false, extraordinaryReason: null, requiresApproval: true,
      actorId: approverA, idempotencyKey: randomUUID()
    });
    await assert.rejects(
      transfers.linkReversal(client, {
        tenantId: tenantA, reversalId: secondReversal.id, originalId: target
      }),
      (cause: any) => cause.code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT double_reversal');

    // --- 7. Aislamiento por sucursal y por tenant ------------------------
    await context(client, tenantA, { branchIds: [mainA] });
    const visibleFromMain = await transfers.transfers(client, {
      tenantId: tenantA, branchId: null
    });
    assert.ok(
      visibleFromMain.some((row: any) => row.id === vaultToVault.id),
      'La sucursal de origen ve el traslado entre bóvedas.'
    );

    await context(client, tenantA, { all: true });
    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Transferencias B',$2,'DOP','America/Santo_Domingo')`,
      [tenantB, `transfers-b-${suffix}`]
    );
    await context(client, tenantB, { all: true });
    const crossTenant = await client.query(
      'SELECT id FROM cash_transfers WHERE id = $1', [target]
    );
    assert.equal(
      crossTenant.rowCount, 0,
      'RLS oculta las transferencias de otra empresa.'
    );
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
