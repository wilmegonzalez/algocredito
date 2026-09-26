import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import * as accounting from '../src/modules/accounting/accounting.repository.js';
import {
  recordAccountingCheckpoint,
  recordAccountingEvent,
  reverseAccountingEvent
} from '../src/modules/accounting/accounting-ledger.service.js';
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

test('PostgreSQL: la integración contable postea, previene duplicados, reversa y respeta períodos', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 63);

    const suffix = randomUUID().slice(0, 8);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const ownerA = randomUUID();

    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Contabilidad A',$2,'DOP','America/Santo_Domingo')`,
      [tenantA, `acct-a-${suffix}`]
    );
    await context(client, tenantA, { all: true });
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Owner Contable',$2,$3,'integration-test')`,
      [ownerA, `acct-owner-${suffix}`, `acct-owner-${suffix}@example.test`]
    );
    const ownerRoleA = randomUUID();
    await client.query(
      `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
       VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,
      [ownerRoleA, tenantA]
    );
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id,operational_type)
       VALUES ($1,$2,'OWNER',$3,'GENERAL')`,
      [tenantA, ownerA, ownerRoleA]
    );

    const branchResult = await client.query(
      `SELECT id, currency FROM branches WHERE tenant_id=$1 AND is_main=true`,
      [tenantA]
    );
    const mainA = branchResult.rows[0].id as string;
    const currency = branchResult.rows[0].currency as string;

    // --- 1. La semilla de un tenant nuevo instala catálogo, mapeo y período
    await accounting.seedDefaultAccounting(client, tenantA, ownerA);
    const seededAccounts = await accounting.accounts(client, { tenantId: tenantA });
    // 138: el plan por defecto es la plantilla RD_LENDING_SME entera (97
    // cuentas en árbol desde la edición 2026.2 de la 140), y contiene las doce cuentas operativas de siempre:
    // caja, tránsito, histórico, banco, cartera, tres ingresos del reparto,
    // sobrantes y faltantes, todas posteables.
    assert.equal(seededAccounts.length, 97, 'Plan por defecto: la plantilla RD_LENDING_SME.');
    const operational = ['1100', '1105', '1108', '1110', '1120', '1195', '1200', '4100', '4200', '4300', '4900', '5900'];
    assert.deepEqual(
      seededAccounts.filter((row) => operational.includes(row.code) && row.allowsPosting).map((row) => row.code),
      operational
    );
    const seededMappings = await accounting.mappings(client, tenantA);
    assert.equal(
      seededMappings.filter((row) => row.status === 'ACTIVE').length, 21
    );

    /*
     * 124: todo hecho contable prueba su hecho de negocio. El motor ya no
     * acepta un `sourceId` inventado: cada prueba siembra la fila real de su
     * origen (movimiento de bóveda, traspaso, día de bóveda).
     */
    const vaultA = (await client.query(
      `INSERT INTO cash_branch_vaults (tenant_id, branch_id, currency, created_by)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [tenantA, mainA, currency, ownerA]
    )).rows[0].id as string;
    async function seedVaultMovement(amount: string, date = TEST_OPERATIONAL_DATE) {
      return (await client.query(
        `INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction,
           amount, operational_date, reason, created_by, idempotency_key)
         VALUES ($1, $2, $3, $4, 'FUND_IN', 'INFLOW', $5, $6::date, 'Movimiento de prueba', $7, $8) RETURNING id`,
        [tenantA, mainA, vaultA, currency, amount, date, ownerA, randomUUID()]
      )).rows[0].id as string;
    }
    async function seedTransfer(amount: string, transferCurrency = currency) {
      // 129: un traspaso solo admite sus tramos económicos y el despacho
      // exige haber salido; se siembra ya despachado.
      // 130: y el despacho exige la salida física de la bóveda de origen, que
      // se siembra con su importe, su moneda y su sentido.
      const transferId = (await client.query(
        `INSERT INTO cash_transfers (tenant_id, transfer_code, transfer_type, source_branch_id, destination_branch_id,
           source_vault_id, destination_vault_id,
           currency, amount, operational_date, reason, requested_by, idempotency_key, is_extraordinary, extraordinary_reason,
           status, dispatched_by, dispatched_at)
         VALUES ($1, $2, 'EXTRAORDINARY', $3, $3, $9, $9, $4, $5, $6::date, 'Traspaso de prueba', $7, $8, true, 'Traspaso extraordinario de prueba',
           'DISPATCHED', $7, CURRENT_TIMESTAMP) RETURNING id`,
        [tenantA, `TR-${randomUUID().slice(0, 8).toUpperCase()}`, mainA, transferCurrency, amount, TEST_OPERATIONAL_DATE, ownerA, randomUUID(), vaultA]
      )).rows[0].id as string;
      await client.query(
        `INSERT INTO cash_vault_movements (tenant_id, branch_id, vault_id, currency, movement_type, direction,
           amount, operational_date, reason, created_by, idempotency_key, denominated, source_type, source_id)
         VALUES ($1, $2, $3, $4, 'WITHDRAWAL', 'OUTFLOW', $5, $6::date, 'Salida del traspaso de prueba', $7,
           gen_random_uuid(), false, 'CASH_TRANSFER', $8)`,
        [tenantA, mainA, vaultA, transferCurrency, amount, TEST_OPERATIONAL_DATE, ownerA, transferId]
      );
      return transferId;
    }

    // --- 2. Un evento posteable genera un asiento balanceado --------------
    const posted = await recordAccountingEvent(client, {
      tenantId: tenantA,
      operationType: 'VAULT_FUNDING',
      sourceType: 'cash_vault_movement',
      sourceId: await seedVaultMovement('5000.00'),
      branchId: mainA,
      currency,
      amount: '5000.00',
      operationalDate: TEST_OPERATIONAL_DATE,
      description: 'Fondeo inicial de bóveda.',
      actorId: ownerA
    });
    assert.equal(posted.posted, true);
    if (!posted.posted) throw new Error('unreachable');
    const entryLines = await accounting.lines(client, tenantA, posted.entryId);
    assert.equal(entryLines.length, 2);
    const debit = entryLines.find((line) => line.direction === 'DEBIT');
    const credit = entryLines.find((line) => line.direction === 'CREDIT');
    assert.equal(debit?.amount, '5000.00');
    assert.equal(credit?.amount, '5000.00');
    assert.equal(debit?.accountCode, '1100', 'Débito a Efectivo en bóveda.');
    assert.equal(credit?.accountCode, '1120', 'Crédito a Bancos.');

    // --- 3. Prevención de duplicados: repetir el mismo origen no duplica --
    const sameEntryId = (posted as { entryId: string }).entryId;
    const repeated = await recordAccountingEvent(client, {
      tenantId: tenantA,
      operationType: 'VAULT_FUNDING',
      sourceType: 'cash_vault_movement',
      sourceId: (await accounting.entryById(client, tenantA, sameEntryId))!.source_id,
      branchId: mainA,
      currency,
      amount: '5000.00',
      operationalDate: TEST_OPERATIONAL_DATE,
      description: 'Fondeo inicial de bóveda.',
      actorId: ownerA
    });
    assert.equal(repeated.posted, true);
    if (repeated.posted) assert.equal(repeated.entryId, sameEntryId);
    const linesAfterRepeat = await client.query(
      'SELECT count(*)::int AS count FROM accounting_journal_lines WHERE tenant_id=$1 AND entry_id=$2',
      [tenantA, sameEntryId]
    );
    assert.equal(linesAfterRepeat.rows[0].count, 2, 'No se duplican las líneas.');

    // --- 4. Sin mapeo configurado, la operación no se bloquea -------------
    const unmapped = await recordAccountingEvent(client, {
      tenantId: tenantA,
      operationType: 'CASH_TRANSFER_DISPATCH',
      sourceType: 'cash_transfer',
      sourceId: await seedTransfer('10.00', 'EUR'),
      branchId: mainA,
      creditBranchId: mainA,
      currency: 'EUR',
      amount: '10.00',
      operationalDate: TEST_OPERATIONAL_DATE,
      description: 'Moneda sin mapeo configurado.',
      actorId: ownerA
    });
    assert.equal(unmapped.posted, false);
    if (!unmapped.posted) assert.ok(unmapped.unmappedId);
    const unmappedRows = await accounting.unmappedOperations(client, {
      tenantId: tenantA, branchId: null, status: 'PENDING'
    });
    assert.equal(unmappedRows.length, 1);

    // --- 5. No se editan asientos confirmados ------------------------------
    await client.query('SAVEPOINT no_edit_amount');
    await assert.rejects(
      client.query(
        `UPDATE accounting_journal_entries SET amount = 1 WHERE tenant_id=$1 AND id=$2`,
        [tenantA, sameEntryId]
      ),
      (cause: any) => cause.code === 'P0001' && /ACCOUNTING_ENTRY_IMMUTABLE/.test(cause.message)
    );
    await client.query('ROLLBACK TO SAVEPOINT no_edit_amount');

    await client.query('SAVEPOINT no_delete_entry');
    await assert.rejects(
      client.query(
        `DELETE FROM accounting_journal_entries WHERE tenant_id=$1 AND id=$2`,
        [tenantA, sameEntryId]
      ),
      (cause: any) => cause.code === 'P0001'
        && /ACCOUNTING_ENTRY_CANNOT_BE_DELETED/.test(cause.message)
    );
    await client.query('ROLLBACK TO SAVEPOINT no_delete_entry');

    await client.query('SAVEPOINT no_edit_line');
    await assert.rejects(
      client.query(
        `UPDATE accounting_journal_lines SET amount = 1
         WHERE tenant_id=$1 AND entry_id=$2 AND direction='DEBIT'`,
        [tenantA, sameEntryId]
      ),
      (cause: any) => cause.code === 'P0001' && /ACCOUNTING_LINE_IMMUTABLE/.test(cause.message)
    );
    await client.query('ROLLBACK TO SAVEPOINT no_edit_line');

    // --- 6. Débito = crédito, verificado por PostgreSQL --------------------
    // La restricción es diferida (se evalúa al final de la transacción), así
    // que se fuerza a evaluarse ya mismo, dentro de un savepoint, sin
    // comprometer el resto de la transacción de la prueba.
    await client.query('SAVEPOINT unbalanced_entry');
    // Desde la 120 el asiento nace de un hecho contable y su origen tiene que
    // ser formal: se crea el hecho como lo haría el motor.
    const unbalancedSourceId = await seedVaultMovement('100.00');
    const unbalancedEvent = await accounting.upsertEvent(client, {
      tenantId: tenantA,
      branchId: mainA,
      operationType: 'CASH_INFLOW',
      sourceType: 'cash_vault_movement',
      sourceId: unbalancedSourceId,
      businessDate: TEST_OPERATIONAL_DATE,
      currency,
      amount: '100.00',
      description: 'Asiento desbalanceado de prueba.',
      idempotencyKey: `UNBALANCED:${unbalancedSourceId}`,
      controlRole: null,
      reversalOfEventId: null,
      actorId: ownerA
    });
    const badEntry = await accounting.insertEntry(client, {
      tenantId: tenantA,
      branchId: mainA,
      entryKind: 'POSTING',
      operationType: 'CASH_INFLOW',
      sourceType: 'cash_vault_movement',
      sourceId: unbalancedSourceId,
      currency,
      operationalDate: TEST_OPERATIONAL_DATE,
      periodId: (await accounting.periodForDate(client, tenantA, TEST_OPERATIONAL_DATE)).id,
      amount: '100.00',
      description: 'Asiento desbalanceado de prueba.',
      idempotencyKey: `UNBALANCED:${unbalancedSourceId}`,
      actorId: ownerA,
      eventId: unbalancedEvent.id
    });
    await accounting.insertLine(client, {
      tenantId: tenantA, entryId: badEntry.id, accountId: debit!.accountId,
      direction: 'DEBIT', amount: '100.00', branchId: mainA
    });
    await accounting.insertLine(client, {
      tenantId: tenantA, entryId: badEntry.id, accountId: credit!.accountId,
      direction: 'CREDIT', amount: '60.00', branchId: mainA
    });
    await assert.rejects(
      client.query('SET CONSTRAINTS accounting_entry_balanced_120 IMMEDIATE'),
      (cause: any) => cause.code === 'P0001' && /ACCOUNTING_ENTRY_NOT_BALANCED/.test(cause.message)
    );
    await client.query('ROLLBACK TO SAVEPOINT unbalanced_entry');
    // La restricción diferida vuelve a su modo normal para el resto de la
    // transacción de la prueba.
    await client.query('SET CONSTRAINTS ALL DEFERRED');

    // --- 7. Reverso: compensa con líneas invertidas y marca REVERSED ------
    const reversal = await reverseAccountingEvent(client, {
      tenantId: tenantA,
      operationType: 'VAULT_FUNDING',
      sourceType: 'cash_vault_movement',
      sourceId: (await accounting.entryById(client, tenantA, sameEntryId))!.source_id,
      operationalDate: TEST_OPERATIONAL_DATE,
      reason: 'Prueba de reverso automatizada.',
      actorId: ownerA
    });
    assert.equal(reversal.reversed, true);
    const originalAfterReversal = await accounting.entryById(client, tenantA, sameEntryId);
    assert.equal(originalAfterReversal.status, 'REVERSED');
    if (reversal.reversed) {
      const reversalLines = await accounting.lines(client, tenantA, reversal.reversalEntryId);
      const reversalDebit = reversalLines.find((line) => line.direction === 'DEBIT');
      assert.equal(reversalDebit?.accountCode, '1120', 'El reverso invierte débito y crédito.');
    }
    // Reversar dos veces no falla ni duplica: se informa que ya estaba
    // reversado, sin crear un segundo asiento compensatorio.
    const secondReversal = await reverseAccountingEvent(client, {
      tenantId: tenantA,
      operationType: 'VAULT_FUNDING',
      sourceType: 'cash_vault_movement',
      sourceId: (await accounting.entryById(client, tenantA, sameEntryId))!.source_id,
      operationalDate: TEST_OPERATIONAL_DATE,
      reason: 'Segundo intento.',
      actorId: ownerA
    });
    assert.equal(secondReversal.reversed, false);
    if (!secondReversal.reversed) assert.equal(secondReversal.reason, 'ALREADY_REVERSED');

    // --- 8. Reversar una operación nunca posteada no falla -----------------
    const neverPosted = await reverseAccountingEvent(client, {
      tenantId: tenantA,
      operationType: 'CASH_OUTFLOW',
      sourceType: 'cash_movement',
      sourceId: randomUUID(),
      operationalDate: TEST_OPERATIONAL_DATE,
      reason: 'Nunca existió.',
      actorId: ownerA
    });
    assert.equal(neverPosted.reversed, false);
    if (!neverPosted.reversed) assert.equal(neverPosted.reason, 'NOT_POSTED');

    // --- 9. Checkpoint de cierre: sin líneas, monto informativo -----------
    const vaultDayId = (await client.query(
      `INSERT INTO cash_vault_days (tenant_id, branch_id, vault_id, currency, business_date, opening_expected,
         opening_declared, opening_difference, opened_by, idempotency_key)
       VALUES ($1, $2, $3, $4, $5::date, 0, 0, 0, $6, $7) RETURNING id`,
      [tenantA, mainA, vaultA, currency, TEST_OPERATIONAL_DATE, ownerA, randomUUID()]
    )).rows[0].id as string;
    const checkpoint = await recordAccountingCheckpoint(client, {
      tenantId: tenantA,
      operationType: 'VAULT_CLOSURE',
      sourceType: 'cash_vault_day',
      sourceId: vaultDayId,
      branchId: mainA,
      currency,
      amount: '0.00',
      operationalDate: TEST_OPERATIONAL_DATE,
      description: 'Cierre de prueba sin diferencia.',
      actorId: ownerA
    });
    const checkpointLines = await accounting.lines(client, tenantA, checkpoint.entryId);
    assert.equal(checkpointLines.length, 0, 'El checkpoint no lleva líneas.');
    const checkpointEntry = await accounting.entryById(client, tenantA, checkpoint.entryId);
    assert.equal(checkpointEntry.entry_kind, 'CHECKPOINT');

    // --- 10. Un período cerrado no admite asientos nuevos ------------------
    // 124: el cierre es una función formal de la base que calcula sus propios
    // bloqueadores; el de agosto tiene actividad de prueba (un hecho sin
    // cuenta, un movimiento reversado), así que se cierra un mes limpio.
    const JULY = '2026-07-15';
    const openPeriod = await accounting.periodForDate(client, tenantA, JULY);
    assert.equal(openPeriod.status, 'OPEN');
    const closed = await accounting.closePeriodInDatabase(client, {
      tenantId: tenantA, periodId: openPeriod.id, actorId: ownerA,
      reason: 'Cierre de prueba del período.'
    });
    assert.equal(closed.closed, true, JSON.stringify(closed.blockers));
    assert.equal(closed.status, 'CLOSED');
    // Y con bloqueadores no cierra ni cambia nada: agosto tiene un hecho sin cuenta.
    const august = await accounting.periodForDate(client, tenantA, TEST_OPERATIONAL_DATE);
    const blocked = await accounting.closePeriodInDatabase(client, {
      tenantId: tenantA, periodId: august.id, actorId: ownerA, reason: 'Intento con pendientes.'
    });
    assert.equal(blocked.closed, false);
    assert.ok(blocked.blockers.some((blocker) => blocker.code === 'UNMAPPED_EVENTS'), JSON.stringify(blocked.blockers));
    assert.equal((await accounting.periodById(client, tenantA, august.id)).status, 'OPEN');
    await client.query('SAVEPOINT closed_period_post');
    // El hecho no entra ni siquiera como PENDING: el período de su fecha está
    // cerrado (124: la guarda del evento toma la fila del período).
    await assert.rejects(
      recordAccountingEvent(client, {
        tenantId: tenantA,
        operationType: 'CASH_INFLOW',
        sourceType: 'cash_vault_movement',
        sourceId: await seedVaultMovement('25.00', JULY),
        branchId: mainA,
        currency,
        amount: '25.00',
        operationalDate: JULY,
        description: 'Intento de postear en un período cerrado.',
        actorId: ownerA
      }),
      (cause: any) => cause.code === 'P0001' && /ACCOUNTING_PERIOD_CLOSED/.test(cause.message)
    );
    await client.query('ROLLBACK TO SAVEPOINT closed_period_post');

    /*
     * El listado de períodos se consulta con el período ya cerrado, que es
     * cuando el JOIN con `users` devuelve fila. Una columna sin calificar deja
     * la consulta ambigua y PostgreSQL la rechaza entera: la pantalla de
     * contabilidad se quedaba sin cargar por eso, y sin fila cerrada el fallo
     * no se nota.
     */
    const listado = await accounting.periods(client, tenantA);
    const cerrado = listado.find((fila: any) => fila.id === openPeriod.id);
    assert.ok(cerrado, 'El período cerrado tiene que salir en el listado.');
    assert.equal(cerrado.status, 'CLOSED');
    assert.equal(cerrado.closedByUserId, ownerA);
    assert.equal(typeof cerrado.closedBy, 'string', 'Falta el nombre de quien cerró.');
    assert.equal(cerrado.closedReason, 'Cierre de prueba del período.');

    const reopened = await accounting.reopenPeriodInDatabase(client, {
      tenantId: tenantA, periodId: openPeriod.id, actorId: ownerA,
      reason: 'Reapertura de prueba del período.'
    });
    assert.equal(reopened.status, 'REOPENED');

    // --- 11. Mapeo específico de sucursal gana sobre el general -----------
    const secondBranch = await client.query(
      `INSERT INTO branches (
         tenant_id, name, code, is_main, status, currency, timezone
       ) VALUES ($1,'Sucursal Contable',$2,false,'ACTIVE',$3,'America/Santo_Domingo')
       RETURNING id`,
      [tenantA, `SUC-ACCT-${suffix}`.toUpperCase(), currency]
    );
    const branchB = secondBranch.rows[0].id as string;
    const accountsByCode = new Map(
      seededAccounts.map((row) => [row.code, row.id])
    );
    await accounting.saveMapping(client, {
      tenantId: tenantA,
      branchId: branchB,
      operationType: 'CASH_INFLOW',
      currency,
      debitAccountId: accountsByCode.get('1108')!,
      // La cartera (1200) la administra Préstamos: un movimiento de caja no
      // puede tocarla (accounting_line_guard_120). Se usa una cuenta libre.
      creditAccountId: accountsByCode.get('4900')!,
      changeReason: 'Mapeo específico de la sucursal para la prueba.',
      actorId: ownerA
    });
    const specificPost = await recordAccountingEvent(client, {
      tenantId: tenantA,
      operationType: 'CASH_INFLOW',
      sourceType: 'cash_vault_movement',
      sourceId: await seedVaultMovement('30.00'),
      branchId: branchB,
      currency,
      amount: '30.00',
      operationalDate: TEST_OPERATIONAL_DATE,
      description: 'Entrada en la sucursal con mapeo específico.',
      actorId: ownerA
    });
    assert.equal(specificPost.posted, true);
    if (specificPost.posted) {
      const specificLines = await accounting.lines(client, tenantA, specificPost.entryId);
      const specificDebit = specificLines.find((line) => line.direction === 'DEBIT');
      assert.equal(
        specificDebit?.accountCode, '1108',
        'La sucursal con mapeo propio usa su propia cuenta, no la general.'
      );
    }

    // --- 12. Aislamiento por tenant -----------------------------------------
    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone)
       VALUES ($1,'Contabilidad B',$2,'DOP','America/Santo_Domingo')`,
      [tenantB, `acct-b-${suffix}`]
    );
    await context(client, tenantB, { all: true });
    const foreignEntries = await accounting.entries(client, {
      tenantId: tenantA, branchId: null
    });
    assert.equal(
      foreignEntries.length, 0,
      'Sin el contexto del tenant dueño, RLS no devuelve ningún asiento.'
    );
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end();
  }
});
