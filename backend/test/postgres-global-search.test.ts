import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { runWithBranchContext } from '../src/core/database/branch-request-context.js';

/**
 * Búsqueda global contra PostgreSQL con RLS:
 *
 *   1. parcial y sin acentos encuentra «José Núñez»;
 *   2. teléfono y cédula se encuentran por sus dígitos, con o sin guiones;
 *   3. préstamo, recibo y código de cajero por prefijo;
 *   4. sin permiso no hay grupo; otra empresa no ve nada;
 *   5. una sucursal no autorizada no aparece aunque se busque por nombre;
 *   6. las acciones respetan permisos y estado;
 *   7. la búsqueda responde en tiempo razonable.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: búsqueda global', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const search = await import('../src/modules/search/search.service.js');
  const functions = await import('../src/modules/users/operational-functions.repository.js');

  let a: CashFixture;
  let b: CashFixture;
  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 132);
    a = await seedCashTenant(setup, { label: 'Busqueda' });
    b = await seedCashTenant(setup, { label: 'Otra' });
  } finally {
    setup.release();
  }
  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [a, b]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[a, b].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId])]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const ALL = ['clients.view', 'clients.sensitive.view', 'loans.view', 'payments.view', 'team.view', 'cash.view', 'loans.create', 'payments.create'];
  const find = (fixture: CashFixture, q: string, permissions = ALL, userId = fixture.ownerId) => {
    const request = fakeRequest(fixture, userId, { permissions }) as any;
    request.query = { q };
    return withBranch(fixture, () => search.globalSearch(request as Request)) as Promise<any>;
  };
  const items = (result: any, type: string) =>
    result.groups.find((group: any) => group.type === type)?.items ?? [];

  // --- Datos: un cliente con acentos, una segunda sucursal con otro cliente --
  const northBranch = randomUUID();
  const clientId = randomUUID();
  const northClientId = randomUUID();
  const loanId = randomUUID();
  const paymentId = randomUUID();
  await withTenant(a.tenantId, async (client) => {
    await client.query(
      `INSERT INTO branches (id, tenant_id, code, name, status, is_main, timezone, created_by, currency)
       VALUES ($1, $2, 'NORTE', 'Norte', 'ACTIVE', false, 'America/Santo_Domingo', $3, $4)`,
      [northBranch, a.tenantId, a.ownerId, a.currency]);
    await client.query(
      `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, document_type, document_number, created_by, reviewed_by, reviewed_at,
         approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,'José','Núñez Peña','(809) 555-0123','CEDULA','001-1234567-8',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}',$5,$5),
              ($6,$2,'Ramona','Norteña','8295559876','CEDULA','402-7654321-1',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}',$7,$7)`,
      [clientId, a.tenantId, a.ownerId, a.policyVersionId, a.branchId, northClientId, northBranch]);
    await client.query(
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
         installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date,
         total_interest, total_payable, status, created_by, policy_version_id, policy_snapshot, product_snapshot,
         origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,$3,'PR-2026-001245','DOP',50000,12,12,'MONTHLY',CURRENT_DATE-10,CURRENT_DATE+20,CURRENT_DATE+20,6000,56000,'ACTIVE',$4,$5,'{}','{}',$6,$6)`,
      [loanId, a.tenantId, clientId, a.ownerId, a.policyVersionId, a.branchId]);
    await client.query(
      `INSERT INTO payments (id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method, reference,
         payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by,
         collection_branch_id, collection_branch_source, payment_channel, cash_link_status, synchronized_at)
       VALUES ($1,$2,$3,'REC-0004028','DOP',5000,CURRENT_TIMESTAMP,'TRANSFER','TRF-99887',
         'INSTALLMENT',$4,'CONFIRMED',CURRENT_DATE,56000,51000,$4,$5,'LOAN_SERVICING_BRANCH','IN_PERSON','DIRECT_OWNER',CURRENT_TIMESTAMP)`,
      [paymentId, a.tenantId, loanId, a.ownerId, a.branchId]);
    await functions.assign(client, {
      tenantId: a.tenantId, userId: a.cashierId, functionCode: 'CASHIER', branchId: a.branchId,
      effectiveFrom: '2026-01-01', reason: 'Alta de cajero en pruebas', actorId: a.ownerId
    });
  });
  const cashierCode = (await withTenant(a.tenantId, (client) =>
    client.query(`SELECT cashier_code FROM cashier_identities_132 WHERE tenant_id=$1 AND user_id=$2`, [a.tenantId, a.cashierId])
  )).rows[0].cashier_code as string;

  // --- 1. Parcial y sin acentos ------------------------------------------------
  for (const q of ['nuñ', 'nunez', 'NÚÑEZ PE', 'jose nu']) {
    const found = items(await find(a, q), 'CLIENT');
    assert.equal(found.length, 1, `«${q}» debe encontrar al cliente`);
    assert.equal(found[0].title, 'José Núñez Peña');
    assert.equal(found[0].url, `/clientes/${clientId}`);
  }
  // El préstamo también se encuentra por el nombre del cliente sin acentos.
  assert.equal(items(await find(a, 'nunez'), 'LOAN')[0]?.title, 'PR-2026-001245');

  // --- 2. Teléfono y cédula por dígitos ------------------------------------------
  for (const q of ['5550123', '809-555-0123', '(809) 555']) {
    assert.equal(items(await find(a, q), 'CLIENT')[0]?.title, 'José Núñez Peña', `teléfono «${q}»`);
  }
  for (const q of ['0011234567', '001-1234567-8', '1234567']) {
    assert.equal(items(await find(a, q), 'CLIENT')[0]?.title, 'José Núñez Peña', `cédula «${q}»`);
  }

  // --- 3. Códigos por prefijo -------------------------------------------------------
  {
    const loans = items(await find(a, 'pr-2026-0012'), 'LOAN');
    assert.equal(loans[0]?.title, 'PR-2026-001245');
    assert.equal(loans[0]?.kind, 'Préstamo');
    const receipts = items(await find(a, 'REC-00040'), 'PAYMENT');
    assert.equal(receipts[0]?.title, 'REC-0004028');
    assert.equal(receipts[0]?.actions[0].label, 'Ver recibo');
    // Referencia bancaria del pago.
    assert.equal(items(await find(a, 'TRF-998'), 'PAYMENT')[0]?.title, 'REC-0004028');
    const users = items(await find(a, cashierCode.slice(0, 6)), 'USER');
    assert.equal(users.length, 1, 'el código de cajero encuentra al cajero');
    assert.equal(users[0].kind, 'Cajero');
    assert.ok(users[0].subtitle.includes(cashierCode));
  }

  // --- 4. Permisos y empresa -------------------------------------------------------
  {
    const limited = await find(a, 'nunez', ['clients.view']);
    assert.deepEqual(limited.groups.map((group: any) => group.type), ['CLIENT']);
    const none = await find(a, 'nunez', ['cash.view']);
    assert.equal(none.groups.length, 0, 'sin permisos de lectura no hay grupos');
    const foreign = await find(b, 'nunez');
    assert.equal(foreign.groups.flatMap((group: any) => group.items).length, 0, 'otra empresa no ve nada');
  }

  // --- 5. Sucursal: el alcance de la petición manda ---------------------------------
  {
    const request = fakeRequest(a, a.officerId, { permissions: ALL }) as any;
    request.query = { q: 'norteña' };
    const restricted = { ...a.branchContext, mode: 'BRANCH' as const, branchId: a.branchId, canViewAll: false, allowedBranchIds: [a.branchId] };
    request.branchContext = restricted;
    const scoped = await runWithBranchContext(restricted, () => search.globalSearch(request as Request)) as any;
    assert.equal(items(scoped, 'CLIENT').length, 0, 'un cliente de otra sucursal no aparece');
    const wide = await find(a, 'norteña');
    assert.equal(items(wide, 'CLIENT').length, 1, 'con alcance total sí');
  }

  // --- 6. Acciones según permiso y estado ------------------------------------------
  {
    const full = await find(a, 'nunez');
    const clientActions = items(full, 'CLIENT')[0].actions.map((action: any) => action.code);
    assert.deepEqual(clientActions, ['NEW_LOAN', 'PORTFOLIO']);
    const loanActions = items(full, 'LOAN')[0].actions.map((action: any) => action.code);
    assert.deepEqual(loanActions, ['REGISTER_PAYMENT', 'STATEMENT']);
    assert.equal(items(full, 'LOAN')[0].actions[0].url, `/pagos?loanId=${loanId}`);

    const readOnly = await find(a, 'nunez', ['clients.view', 'loans.view']);
    assert.deepEqual(items(readOnly, 'CLIENT')[0].actions.map((action: any) => action.code), ['PORTFOLIO']);
    assert.deepEqual(items(readOnly, 'LOAN')[0].actions.map((action: any) => action.code), ['STATEMENT']);
  }

  // --- 7. Rendimiento básico --------------------------------------------------------
  {
    const started = performance.now();
    for (let i = 0; i < 5; i += 1) await find(a, 'nunez');
    const perQuery = (performance.now() - started) / 5;
    assert.ok(perQuery < 400, `una búsqueda tardó ${perQuery.toFixed(0)} ms de media`);
  }
});
