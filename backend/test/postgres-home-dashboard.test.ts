import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { makeBusinessOfficer } from './helpers/business-officer.js';
import {
  fakeRequest, seedCashTenant, withBranch, type CashFixture
} from './helpers/cash-fixture.js';

/**
 * Inicio por función operativa, por servicio real contra PostgreSQL:
 *
 *   1. un Cajero ve su caja, su jornada y acciones que dependen del estado
 *      real de la jornada (desactivadas con motivo cuando no proceden);
 *   2. un Oficial de caja ve el estado de las cajas de su sucursal y sus
 *      pendientes de aprobación;
 *   3. un Oficial de negocios ve su cartera, su mora y sus tareas;
 *   4. General no recibe bloques especializados;
 *   5. un permiso extra no rompe la lógica: añade una acción, no un bloque;
 *   6. otra empresa no aparece en el estado de cajas;
 *   7. sin módulo de Caja, la función de Caja se presenta como General.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: Inicio orientado a la función operativa', {
  skip: !enabled
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const homeService = await import('../src/modules/dashboard/home.service.js');
  const functions = await import('../src/modules/users/operational-functions.repository.js');
  const cash = await import('../src/modules/cash/cash.repository.js');
  const cashiers = await import('../src/modules/cash/cash-cashiers.repository.js');
  const officers = await import('../src/modules/cash/cash-officers.repository.js');
  const vault = await import('../src/modules/cash/cash-vault.repository.js');
  const delivery = await import('../src/modules/cash/cash-fund-delivery.repository.js');

  let a: CashFixture; // empresa principal
  let b: CashFixture; // empresa vecina (aislamiento)
  let c: CashFixture; // sin módulo de Caja

  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 132);
    a = await seedCashTenant(setup, { label: 'Inicio' });
    b = await seedCashTenant(setup, { label: 'Vecina' });
    c = await seedCashTenant(setup, { label: 'SinCaja' });
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [a, b, c]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[a, b, c].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId])]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' });
  const home = (fixture: CashFixture, userId: string, options: { role?: 'OWNER' | 'CUSTOM'; permissions?: string[] } = {}) =>
    withBranch(fixture, () => homeService.getHome(fakeRequest(fixture, userId, options) as Request)) as Promise<any>;
  const action = (result: any, code: string) => result.actions.find((item: any) => item.code === code);
  const pendingCodes = (result: any) => result.pending.map((item: any) => item.code);

  /** Cajero y oficial habilitados como en la empresa: función + asignación. */
  async function enableCashTeam(fixture: CashFixture) {
    return withTenant(fixture.tenantId, async (client) => {
      await functions.assign(client, {
        tenantId: fixture.tenantId, userId: fixture.cashierId, functionCode: 'CASHIER', branchId: fixture.branchId,
        effectiveFrom: '2026-01-01', reason: 'Alta de cajero en pruebas', actorId: fixture.ownerId
      });
      await functions.assign(client, {
        tenantId: fixture.tenantId, userId: fixture.officerId, functionCode: 'CASH_OFFICER', branchId: fixture.branchId,
        effectiveFrom: '2026-01-01', reason: 'Alta de oficial en pruebas', actorId: fixture.ownerId
      });
      const branchVault = await vault.ensureVault(client, {
        tenantId: fixture.tenantId, branchId: fixture.branchId, currency: fixture.currency, actorId: fixture.ownerId
      });
      await officers.createAssignment(client, {
        tenantId: fixture.tenantId, branchId: fixture.branchId, vaultId: branchVault.id,
        officerUserId: fixture.officerId, reason: 'Habilitación de prueba', actorId: fixture.ownerId,
        effectiveFrom: '2026-01-01', effectiveUntil: null
      });
      await cashiers.createAssignment(client, {
        tenantId: fixture.tenantId, branchId: fixture.branchId, vaultId: branchVault.id,
        cashRegisterId: fixture.registerId, currency: fixture.currency,
        cashierUserId: fixture.cashierId, reason: 'Habilitación de prueba',
        actorId: fixture.officerId, effectiveFrom: '2026-01-01', effectiveUntil: null
      });
      return branchVault;
    });
  }

  await enableCashTeam(a);
  await enableCashTeam(b);

  // --- 1. Cajero sin jornada ------------------------------------------------
  {
    const result = await home(a, a.cashierId, {
      permissions: ['dashboard.view', 'cash.view', 'cash.sessions.operate', 'payments.create', 'payments.view']
    });
    assert.equal(result.functionCode, 'CASHIER');
    assert.match(result.identity.cashierCode, /^CJ-\d{6}$/, 'el código de cajero viene de la identidad permanente');
    assert.equal(result.cashier.assignment.registerCode, 'PRINCIPAL');
    assert.equal(result.cashier.session, null);
    assert.equal(result.cashOfficer, undefined);
    assert.equal(result.businessOfficer, undefined);

    assert.equal(result.cashier.state, 'NO_SESSION');
    assert.equal(result.cashier.openingDelivery, null);
    // Sin jornada no se ofrece cobrar ni cerrar: no hay caja donde hacerlo.
    assert.equal(action(result, 'REGISTER_PAYMENT'), undefined, 'sin jornada abierta no se puede cobrar');
    assert.equal(action(result, 'CLOSE_SESSION'), undefined);
    assert.equal(action(result, 'VIEW_RECEIPTS').enabled, true);
    // Con caja asignada, la apertura pasa por la entrega del oficial: no hay «Abrir caja» directo.
    assert.equal(action(result, 'OPEN_SESSION'), undefined);
    assert.deepEqual(result.pending, []);
  }

  // --- 1a. Cajero sin caja asignada -----------------------------------------
  const unassignedCashier = randomUUID();
  await withTenant(a.tenantId, async (client) => {
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Cajero sin caja',$2,$3,'integration-test')`,
      [unassignedCashier, `cj-${unassignedCashier.slice(0, 8)}`, `cj-${unassignedCashier.slice(0, 8)}@example.test`]
    );
    const role = (await client.query(
      `SELECT id FROM roles WHERE tenant_id=$1 AND code='CASHIER'`, [a.tenantId]
    )).rows[0].id;
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id) VALUES ($1,$2,'CUSTOM',$3)`,
      [a.tenantId, unassignedCashier, role]
    );
    await functions.assign(client, {
      tenantId: a.tenantId, userId: unassignedCashier, functionCode: 'CASHIER', branchId: a.branchId,
      effectiveFrom: '2026-01-01', reason: 'Cajero sin caja en pruebas', actorId: a.ownerId
    });
  });
  {
    const result = await home(a, unassignedCashier, {
      permissions: ['dashboard.view', 'cash.view', 'cash.sessions.operate', 'payments.create', 'payments.view']
    });
    assert.equal(result.functionCode, 'CASHIER');
    assert.equal(result.cashier.assignment, null);
    assert.equal(result.cashier.state, 'NO_ASSIGNMENT');
    assert.equal(action(result, 'REGISTER_PAYMENT'), undefined);
    assert.equal(action(result, 'OPEN_SESSION'), undefined, 'sin cash.sessions.open no se ofrece abrir');
    const withOpen = await home(a, unassignedCashier, {
      permissions: ['dashboard.view', 'cash.view', 'cash.sessions.open']
    });
    assert.equal(withOpen.cashier.state, 'NO_ASSIGNMENT');
    assert.equal(action(withOpen, 'OPEN_SESSION'), undefined, 'sin caja asignada tampoco: no hay caja que abrir');
  }

  // --- 1b. Cajero con jornada pendiente de fondo y luego abierta ------------
  const sessionCode = `CAJ-HOME-${randomUUID().slice(0, 6).toUpperCase()}`;
  const session = await withTenant(a.tenantId, async (client) => {
    const branchVault = await vault.ensureVault(client, {
      tenantId: a.tenantId, branchId: a.branchId, currency: a.currency, actorId: a.ownerId
    });
    const policy = await vault.currentCustodyPolicy(client, a.tenantId);
    const den2000 = a.denominations.get('2000.00')!;
    await vault.createVaultMovement(client, {
      tenantId: a.tenantId, branchId: a.branchId, vaultId: branchVault.id, currency: a.currency,
      movementType: 'FUND_IN', direction: 'INFLOW', amount: '1000000.00',
      operationalDate: today(), reason: 'Fondeo de prueba', sourceType: 'VAULT_FUNDING',
      lines: [{ denominationId: den2000, quantity: 500 }], actorId: a.ownerId, idempotencyKey: randomUUID()
    });
    const custody = await vault.createCustody(client, {
      tenantId: a.tenantId, branchId: a.branchId, vaultId: branchVault.id, officerUserId: a.officerId,
      currency: a.currency, operationalDate: today(),
      custodyCode: `CUS-HOME-${randomUUID().slice(0, 6).toUpperCase()}`, policyVersionId: policy.id,
      vaultBalanceAtOpen: '1000000.00', allocationPercent: policy.officerAllocationPercent,
      allocatedAmount: '600000.00', openedBy: a.officerId, idempotencyKey: randomUUID()
    });
    await vault.createVaultMovement(client, {
      tenantId: a.tenantId, branchId: a.branchId, vaultId: branchVault.id, currency: a.currency,
      movementType: 'ALLOCATE_TO_OFFICER', direction: 'OUTFLOW', amount: '600000.00',
      operationalDate: today(), reason: 'Asignación de custodia de prueba',
      relatedCustodyId: custody.id, sourceType: 'OFFICER_ALLOCATION',
      lines: [{ denominationId: den2000, quantity: 300 }], actorId: a.officerId, idempotencyKey: randomUUID()
    });
    const opened = await cash.openSession(client, {
      tenantId: a.tenantId, branchId: a.branchId, registerId: a.registerId, actorId: a.officerId,
      responsibleUserId: a.cashierId, currency: a.currency, operationalDate: today(),
      openingAmount: 0, idempotencyKey: randomUUID(), sessionCode, status: 'PENDING_FUNDING'
    });
    const opening = await delivery.createDelivery(client, {
      tenantId: a.tenantId, branchId: a.branchId, custodyId: custody.id, cashSessionId: opened.id,
      cashRegisterId: a.registerId, officerUserId: a.officerId, cashierUserId: a.cashierId,
      currency: a.currency, deliveryType: 'OPENING', direction: 'OFFICER_TO_CASHIER',
      amount: '200000.00', operationalDate: today(),
      deliveryCode: `ENT-HOME-${randomUUID().slice(0, 6).toUpperCase()}`,
      reason: 'Fondo inicial de prueba', registeredBy: a.officerId, idempotencyKey: randomUUID(),
      lines: [{ denominationId: den2000, currency: a.currency, quantity: 100, subtotal: '200000.00' }]
    });
    return { id: opened.id, deliveryId: opening.id, custodyId: custody.id };
  });

  {
    const cashierHome = await home(a, a.cashierId, {
      permissions: ['dashboard.view', 'cash.view', 'cash.sessions.operate', 'payments.create']
    });
    assert.equal(cashierHome.cashier.session.status, 'PENDING_FUNDING');
    assert.equal(cashierHome.cashier.state, 'PENDING_FUNDING');
    assert.equal(cashierHome.cashier.openingDelivery.id, session.deliveryId);
    assert.equal(cashierHome.cashier.openingDelivery.amount, '200000.00');
    // El pendiente es el hecho concreto, con su acción y su enlace directo.
    const toConfirm = cashierHome.pending.find((item: any) => item.code === 'DELIVERY_TO_CONFIRM');
    assert.ok(toConfirm, 'la entrega espera su confirmación');
    assert.equal(toConfirm.actionLabel, 'Recibir');
    assert.deepEqual(toConfirm.query, { entrega: session.deliveryId });
    assert.match(toConfirm.reference, /^ENT-HOME-/);
    assert.ok(!('id' in toConfirm), 'el pendiente no expone identificadores técnicos sueltos');
    // La acción principal es abrir la caja confirmando el fondo; cobrar todavía no procede.
    const opening = action(cashierHome, 'CONFIRM_OPENING');
    assert.equal(opening.tone, 'primary');
    assert.deepEqual(opening.query, { entrega: session.deliveryId });
    assert.equal(action(cashierHome, 'REGISTER_PAYMENT'), undefined, 'todavía no hay fondo');
    assert.equal(cashierHome.cashier.session.cashFlows.opening, '0.00');
    assert.equal(cashierHome.cashier.recentActivity[0].kind, 'DELIVERY');
    assert.equal(cashierHome.cashier.recentActivity[0].status, 'PENDING_CONFIRMATION');
    // Sin cash.sessions.operate el pendiente no se lista: no podría confirmarlo.
    const readOnly = await home(a, a.cashierId, { permissions: ['dashboard.view', 'cash.view'] });
    assert.deepEqual(readOnly.pending, []);
    assert.equal(action(readOnly, 'CONFIRM_OPENING'), undefined);

    const officerHome = await home(a, a.officerId, {
      permissions: ['dashboard.view', 'cash.view', 'cash.sessions.fund', 'cash.custody.open', 'cash.sessions.review']
    });
    assert.equal(officerHome.functionCode, 'CASH_OFFICER');
    assert.equal(officerHome.cashier, undefined);
    assert.equal(officerHome.cashOfficer.custody.id, session.custodyId);
    assert.equal(officerHome.cashOfficer.registers.length, 1, 'solo las cajas de su empresa y sucursal');
    assert.equal(officerHome.cashOfficer.registers[0].state, 'PENDING_FUNDING');
    assert.equal(officerHome.cashOfficer.registers[0].cashierName, 'Cajero');
    assert.equal(officerHome.cashOfficer.counts.deliveriesAwaitingCashier, 1);
    assert.equal(action(officerHome, 'OPEN_CUSTODY').enabled, false, 'ya tiene custodia');
    assert.ok(action(officerHome, 'OPEN_CUSTODY').reason);
    assert.equal(action(officerHome, 'FUND_CASHIER').enabled, true);
    assert.equal(action(officerHome, 'REVIEW_CLOSURES').enabled, false, 'no hay cierres por revisar');
  }

  await withTenant(a.tenantId, async (client) => {
    const den2000 = a.denominations.get('2000.00')!;
    await delivery.insertConfirmationLines(client, {
      tenantId: a.tenantId, branchId: a.branchId, deliveryId: session.deliveryId,
      lines: [{ denominationId: den2000, currency: a.currency, quantity: 100 }]
    });
    await delivery.confirmDelivery(client, {
      tenantId: a.tenantId, deliveryId: session.deliveryId, actorId: a.cashierId, amount: '200000.00'
    });
    await delivery.activateSession(client, {
      tenantId: a.tenantId, sessionId: session.id, openingAmount: '200000.00', sessionCode
    });
  });

  {
    const result = await home(a, a.cashierId, {
      permissions: ['dashboard.view', 'cash.view', 'cash.sessions.operate', 'payments.create']
    });
    assert.equal(result.cashier.session.status, 'OPEN');
    assert.equal(result.cashier.state, 'OPEN');
    assert.equal(result.cashier.session.expectedCash, '200000.00', 'el esperado sale del mismo cálculo que el cuadre');
    assert.equal(result.cashier.closurePending, false);
    assert.equal(action(result, 'REGISTER_PAYMENT').tone, 'primary');
    assert.equal(action(result, 'CLOSE_SESSION').tone, 'secondary');
    assert.equal(action(result, 'CASH_HANDOVER').enabled, true);
    assert.equal(action(result, 'CONFIRM_OPENING'), undefined, 'ya no hay fondo que confirmar');
    assert.equal(action(result, 'VIEW_RECEIPTS'), undefined, 'sin payments.view no se ofrece ver recibos');
    assert.equal(action(result, 'FIND_CLIENT'), undefined, 'sin clients.view no se ofrece buscar clientes');
    assert.deepEqual(result.pending, []);
    assert.equal(action(result, 'VIEW_PENDING'), undefined, 'sin pendientes no hay a dónde ir');

    const officerHome = await home(a, a.officerId, { permissions: ['dashboard.view', 'cash.view'] });
    assert.equal(officerHome.cashOfficer.registers[0].state, 'OPEN');
    assert.equal(officerHome.cashOfficer.counts.deliveriesAwaitingCashier, 0);
    // Sin permisos de fondeo ni revisión, esas acciones no existen: no un botón que devolvería 403.
    assert.equal(action(officerHome, 'FUND_CASHIER'), undefined);
    assert.equal(action(officerHome, 'REVIEW_CLOSURES'), undefined);
  }

  // --- 2b. Cajero operando: cobros, movimientos y actividad reciente ---------
  const cashClientId = randomUUID();
  const cashLoanId = randomUUID();
  const paymentId = randomUUID();
  await withTenant(a.tenantId, async (client) => {
    await client.query(
      `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
         approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,'Juan','Pérez','8095550199',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
      [cashClientId, a.tenantId, a.ownerId, a.policyVersionId, a.branchId]
    );
    await client.query(
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
         installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date,
         total_interest, total_payable, status, created_by, policy_version_id, policy_snapshot, product_snapshot,
         origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,$3,$4,'DOP',9000,12,2,'MONTHLY',CURRENT_DATE,CURRENT_DATE+30,CURRENT_DATE+30,0,9000,'ACTIVE',$5,$6,'{}','{}',$7,$7)`,
      [cashLoanId, a.tenantId, cashClientId, `HOMECJ-${cashLoanId.slice(0, 6)}`, a.ownerId, a.policyVersionId, a.branchId]
    );
    await client.query(
      `INSERT INTO payments (id, tenant_id, loan_id, receipt_number, currency, amount, payment_date, method,
         payment_type, received_by, status, operational_date, balance_before, balance_after, recorded_by,
         collection_branch_id, collection_branch_source, payment_channel, cash_link_status, synchronized_at, cash_session_id, cash_register_id)
       VALUES ($1,$2,$3,$4,'DOP',4000,CURRENT_TIMESTAMP,'CASH','INSTALLMENT',$5,'CONFIRMED',CURRENT_DATE,9000,5000,$5,$6,
         'LOAN_SERVICING_BRANCH','IN_PERSON','SESSION_LINKED',CURRENT_TIMESTAMP,$7,$8)`,
      [paymentId, a.tenantId, cashLoanId, `REC-HOME-${paymentId.slice(0, 6).toUpperCase()}`, a.cashierId, a.branchId, session.id, a.registerId]
    );
    await client.query(
      `INSERT INTO cash_movements (tenant_id, branch_id, cash_session_id, movement_type, direction, category, amount, currency,
         operational_date, reason, evidence_urls, authorized_by, created_by, idempotency_key)
       VALUES ($1,$2,$3,'AUTHORIZED_EXPENSE','OUTFLOW','Mensajería',500,$4,$5::date,'Envío de documentos','{}',$6,$7,$8)`,
      [a.tenantId, a.branchId, session.id, a.currency, today(), a.officerId, a.cashierId, randomUUID()]
    );
  });

  {
    const result = await home(a, a.cashierId, {
      permissions: ['dashboard.view', 'cash.view', 'cash.sessions.operate', 'payments.create', 'payments.view', 'clients.view']
    });
    const flows = result.cashier.session.cashFlows;
    assert.equal(flows.opening, '200000.00');
    assert.equal(flows.cashPayments, '4000.00');
    assert.equal(flows.cashPaymentCount, 1);
    assert.equal(flows.inflows, '0.00');
    assert.equal(flows.outflows, '500.00');
    assert.equal(flows.expected, '203500.00', 'apertura + cobros − salidas');
    assert.equal(result.cashier.session.expectedCash, flows.expected, 'la lectura del cajero cuadra con el cálculo del cierre');
    // Actividad reciente: lo último primero (cobro y gasto van en la misma
    // transacción, así que empatan), con recibo y cliente, sin UUID como referencia.
    const kinds = result.cashier.recentActivity.map((item: any) => item.kind);
    assert.deepEqual([...kinds.slice(0, 2)].sort(), ['MOVEMENT', 'PAYMENT']);
    assert.equal(kinds[2], 'DELIVERY');
    const paid = result.cashier.recentActivity.find((item: any) => item.kind === 'PAYMENT');
    assert.equal(paid.subject, 'Juan Pérez');
    assert.match(paid.reference, /^REC-HOME-/);
    assert.equal(paid.amount, '4000.00');
    assert.equal(paid.direction, 'IN');
    const expense = result.cashier.recentActivity.find((item: any) => item.kind === 'MOVEMENT');
    assert.equal(expense.direction, 'OUT');
    assert.equal(expense.subject, 'Envío de documentos');
    assert.ok(result.cashier.recentActivity.some((item: any) => item.kind === 'DELIVERY' && item.status === 'CONFIRMED'));
    assert.equal(action(result, 'FIND_CLIENT').route, '/clientes');
    assert.equal(action(result, 'VIEW_RECEIPTS').route, '/pagos');
  }

  // --- 2c. Diferencia por explicar: pendiente accionable, no un aviso ------
  const differenceId = randomUUID();
  await withTenant(a.tenantId, async (client) => {
    await client.query(
      `INSERT INTO cash_reconciliation_differences (id, tenant_id, branch_id, method, difference_type, amount,
         responsible_user_id, status, origin, custody_kind, delivery_id, cash_register_id, cash_session_id, currency, operational_date)
       VALUES ($1,$2,$3,'CASH','SHORTAGE',150,$4,'PENDING_EXPLANATION','FUND_DELIVERY','CASHIER',$5,$6,$7,$8,$9::date)`,
      [differenceId, a.tenantId, a.branchId, a.cashierId, session.deliveryId, a.registerId, session.id, a.currency, today()]
    );
  });
  {
    const result = await home(a, a.cashierId, {
      permissions: ['dashboard.view', 'cash.view', 'cash.sessions.operate', 'payments.create']
    });
    const difference = result.pending.find((item: any) => item.code === 'DIFFERENCE_TO_EXPLAIN');
    assert.ok(difference);
    assert.equal(difference.actionLabel, 'Explicar');
    assert.equal(difference.severity, 'CRITICAL');
    assert.deepEqual(difference.query, { vista: 'reconciliation', diferencia: differenceId });
    assert.equal(result.cashier.differences, 1);
    assert.equal(result.cashier.differencesInReview, 0);
    assert.equal(action(result, 'VIEW_PENDING').route, '/mis-tareas');

    // Cuando pasa a revisión del oficial deja de ser tarea del cajero.
    await withTenant(a.tenantId, (client) => client.query(
      `UPDATE cash_reconciliation_differences SET status='UNDER_REVIEW' WHERE tenant_id=$1 AND id=$2`,
      [a.tenantId, differenceId]
    ));
    const later = await home(a, a.cashierId, {
      permissions: ['dashboard.view', 'cash.view', 'cash.sessions.operate', 'payments.create']
    });
    assert.equal(later.pending.find((item: any) => item.code === 'DIFFERENCE_TO_EXPLAIN'), undefined);
    assert.equal(later.cashier.differences, 0);
    assert.equal(later.cashier.differencesInReview, 1);
  }

  // --- 2d. Cajero de otra empresa: nada de la primera -----------------------
  {
    const result = await home(b, b.cashierId, {
      permissions: ['dashboard.view', 'cash.view', 'cash.sessions.operate', 'payments.create']
    });
    assert.equal(result.functionCode, 'CASHIER');
    assert.equal(result.cashier.state, 'NO_SESSION');
    assert.equal(result.cashier.session, null);
    assert.deepEqual(result.pending, []);
    assert.deepEqual(result.cashier.recentActivity, []);
  }

  // --- 2d''. Cajero mirando otra sucursal: nada de la suya se cuela ---------
  const north = await withTenant(a.tenantId, async (client) => (await client.query(
    `INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
     VALUES ($1, 'NORTE', 'Norte', 'ACTIVE', false, 'America/Santo_Domingo', $2, $3) RETURNING id`,
    [a.tenantId, a.ownerId, a.currency]
  )).rows[0].id as string);
  {
    const elsewhere: CashFixture = {
      ...a,
      branchContext: {
        ...a.branchContext, mode: 'BRANCH', branchId: north, canViewAll: false, allowedBranchIds: [north],
        branches: [{ id: north, code: 'NORTE', name: 'Norte', isMain: false, isPrimary: true }]
      }
    };
    const result = await home(elsewhere, a.cashierId, {
      permissions: ['dashboard.view', 'cash.view', 'cash.sessions.operate', 'payments.create']
    });
    assert.equal(result.functionCode, 'CASHIER');
    assert.equal(result.identity.branchName, 'Norte');
    // Con el alcance en Norte, su caja y su jornada de la Principal no se leen.
    assert.equal(result.cashier.assignment, null);
    assert.equal(result.cashier.session, null);
    assert.equal(result.cashier.state, 'NO_ASSIGNMENT');
    assert.deepEqual(result.pending, []);
    assert.equal(action(result, 'REGISTER_PAYMENT'), undefined);
  }

  // --- 2d'. Listo para cierre: la jornada de ayer sigue abierta -------------
  const yesterday = () => {
    const date = new Date(`${today()}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() - 1);
    return date.toISOString().slice(0, 10);
  };
  const staleCode = `CAJ-STALE-${randomUUID().slice(0, 6).toUpperCase()}`;
  const stale = await withTenant(b.tenantId, (client) => cash.openSession(client, {
    tenantId: b.tenantId, branchId: b.branchId, registerId: b.registerId, actorId: b.officerId,
    responsibleUserId: b.cashierId, currency: b.currency, operationalDate: yesterday(),
    openingAmount: 0, idempotencyKey: randomUUID(), sessionCode: staleCode, status: 'OPEN'
  }));
  {
    const result = await home(b, b.cashierId, {
      permissions: ['dashboard.view', 'cash.view', 'cash.sessions.operate', 'payments.create']
    });
    assert.equal(result.cashier.state, 'CLOSURE_OVERDUE');
    assert.equal(result.cashier.closurePending, true);
    const close = action(result, 'CLOSE_SESSION');
    assert.equal(close.tone, 'primary', 'cerrar pasa a ser la acción principal');
    assert.deepEqual(close.query, { sesion: stale.id });
    assert.equal(action(result, 'REGISTER_PAYMENT'), undefined, 'una jornada atrasada no sigue cobrando desde el inicio');
    const overdue = result.pending.find((item: any) => item.code === 'CLOSURE_OVERDUE');
    assert.equal(overdue.actionLabel, 'Cerrar');
    assert.equal(overdue.reference, staleCode);
    // La empresa principal no ve la jornada atrasada de la vecina.
    const own = await home(a, a.cashierId, { permissions: ['dashboard.view', 'cash.view', 'cash.sessions.operate'] });
    assert.equal(own.pending.find((item: any) => item.code === 'CLOSURE_OVERDUE'), undefined);
  }

  // --- 2e. Cierre rechazado: corregir ----------------------------------------
  await withTenant(a.tenantId, (client) => client.query(
    `UPDATE cash_sessions SET status='REJECTED', rejection_reason='Faltan 150' WHERE tenant_id=$1 AND id=$2`,
    [a.tenantId, session.id]
  ));
  {
    const result = await home(a, a.cashierId, {
      permissions: ['dashboard.view', 'cash.view', 'cash.sessions.operate', 'payments.create']
    });
    assert.equal(result.cashier.state, 'REJECTED');
    assert.equal(action(result, 'CLOSE_SESSION').label, 'Corregir cierre');
    assert.equal(result.pending.find((item: any) => item.code === 'CLOSURE_REJECTED').actionLabel, 'Corregir');
  }
  await withTenant(a.tenantId, (client) => client.query(
    `UPDATE cash_sessions SET status='OPEN', rejection_reason=NULL WHERE tenant_id=$1 AND id=$2`,
    [a.tenantId, session.id]
  ));

  // --- 3. Oficial de negocios -----------------------------------------------
  const officerUser = randomUUID();
  await withTenant(a.tenantId, async (client) => {
    await client.query(
      `INSERT INTO users (id,name,username,email,password_hash)
       VALUES ($1,'Negocios',$2,$3,'integration-test')`,
      [officerUser, `bo-${officerUser.slice(0, 8)}`, `bo-${officerUser.slice(0, 8)}@example.test`]
    );
    const role = (await client.query(
      `SELECT id FROM roles WHERE tenant_id=$1 AND code='CASHIER'`, [a.tenantId]
    )).rows[0].id;
    await client.query(
      `INSERT INTO memberships (tenant_id,user_id,role,role_id) VALUES ($1,$2,'CUSTOM',$3)`,
      [a.tenantId, officerUser, role]
    );
    await makeBusinessOfficer(client, { tenantId: a.tenantId, userId: officerUser, assignedBy: a.ownerId });
    await functions.assign(client, {
      tenantId: a.tenantId, userId: officerUser, functionCode: 'BUSINESS_OFFICER',
      effectiveFrom: '2026-01-01', reason: 'Alta de oficial de negocios en pruebas', actorId: a.ownerId
    });
    const clientId = randomUUID();
    const loanId = randomUUID();
    await client.query(
      `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
         approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id, assigned_to)
       VALUES ($1,$2,'Ana','Reyes','8095550128',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}',$5,$5,$6)`,
      [clientId, a.tenantId, a.ownerId, a.policyVersionId, a.branchId, officerUser]
    );
    await client.query(
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
         installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date,
         total_interest, total_payable, status, created_by, policy_version_id, policy_snapshot, product_snapshot,
         origin_branch_id, servicing_branch_id, assigned_to)
       VALUES ($1,$2,$3,$4,'DOP',10000,12,2,'MONTHLY',CURRENT_DATE-60,CURRENT_DATE-30,CURRENT_DATE-30,0,10000,'ACTIVE',$5,$6,'{}','{}',$7,$7,$8)`,
      [loanId, a.tenantId, clientId, `HOME-${loanId.slice(0, 6)}`, a.ownerId, a.policyVersionId, a.branchId, officerUser]
    );
    await client.query(
      `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date, principal_amount, interest_amount,
         total_amount, paid_amount, balance_after, status, is_active)
       VALUES ($1,$2,1,CURRENT_DATE-30,5000,0,5000,0,5000,'PENDING',true),
              ($1,$2,2,CURRENT_DATE,5000,0,5000,0,0,'PENDING',true)`,
      [a.tenantId, loanId]
    );
    await client.query(
      `INSERT INTO payment_promises (tenant_id, loan_id, client_id, promised_amount, promised_date, status, recorded_by, servicing_branch_id)
       VALUES ($1,$2,$3,2500,CURRENT_DATE,'OPEN',$4,$5)`,
      [a.tenantId, loanId, clientId, officerUser, a.branchId]
    );
    await client.query(
      `INSERT INTO agenda_tasks (tenant_id, title, task_type, status, priority, scheduled_for, client_id, loan_id,
         assigned_to_user_id, branch_id, created_by)
       VALUES ($1,'Visitar a Ana','VISIT','PENDING','HIGH',CURRENT_TIMESTAMP,$2,$3,$4,$5,$6)`,
      [a.tenantId, clientId, loanId, officerUser, a.branchId, a.ownerId]
    );
  });

  {
    const result = await home(a, officerUser, {
      permissions: ['dashboard.view', 'clients.view', 'loans.view', 'collections.view', 'agenda.view', 'payments.create']
    });
    assert.equal(result.functionCode, 'BUSINESS_OFFICER');
    assert.equal(result.cashier, undefined);
    assert.equal(result.cashOfficer, undefined);
    assert.equal(result.businessOfficer.portfolio.clients, 1);
    assert.equal(result.businessOfficer.portfolio.activeLoans, 1);
    assert.equal(result.businessOfficer.portfolio.overdueLoans, 1);
    assert.equal(result.businessOfficer.portfolio.dueToday, 1);
    assert.equal(result.businessOfficer.portfolio.promisesToday, 1);
    assert.equal(result.businessOfficer.portfolio.balanceByCurrency[0].amount, '10000.00');
    assert.equal(result.businessOfficer.portfolio.overdueByCurrency[0].amount, '5000.00');
    assert.equal(result.businessOfficer.promises.length, 1);
    assert.equal(result.businessOfficer.tasks.todayCount, 1);
    assert.ok(pendingCodes(result).includes('OVERDUE_LOANS'));
    assert.ok(pendingCodes(result).includes('PROMISES_TODAY'));
    assert.equal(action(result, 'NEW_CLIENT'), undefined, 'sin clients.create no hay «Nuevo cliente»');
    assert.equal(action(result, 'REGISTER_PAYMENT').enabled, true);

    // Un permiso más añade una acción, no cambia la función ni sus bloques.
    const withCreate = await home(a, officerUser, {
      permissions: ['dashboard.view', 'clients.create', 'cash.view', 'cash.sessions.operate']
    });
    assert.equal(withCreate.functionCode, 'BUSINESS_OFFICER');
    assert.equal(withCreate.cashier, undefined, 'un permiso de Caja no convierte a nadie en cajero');
    assert.ok(action(withCreate, 'NEW_CLIENT'));
    assert.equal(withCreate.businessOfficer.tasks.todayCount, 0, 'sin agenda.view no se leen tareas');
  }

  // --- 4. General ----------------------------------------------------------
  {
    const result = await home(a, a.ownerId, { role: 'OWNER', permissions: ['*'] });
    assert.equal(result.functionCode, 'GENERAL');
    assert.equal(result.cashier, undefined);
    assert.equal(result.cashOfficer, undefined);
    assert.equal(result.businessOfficer, undefined);
    assert.ok(action(result, 'NEW_LOAN'));
    assert.ok(action(result, 'TEAM'));
  }

  // --- 6. Aislamiento: la vecina solo ve su caja y su jornada atrasada -----
  {
    const result = await home(b, b.officerId, { permissions: ['dashboard.view', 'cash.view'] });
    assert.equal(result.cashOfficer.registers.length, 1);
    // La jornada viva de ayer sigue siendo lo que el oficial tiene que ver en esa caja.
    assert.equal(result.cashOfficer.registers[0].state, 'OPEN');
    assert.equal(result.cashOfficer.registers[0].sessionDate, yesterday());
    const cashierResult = await home(b, b.cashierId, { permissions: ['dashboard.view', 'cash.view'] });
    assert.equal(cashierResult.cashier.session.sessionCode, staleCode);
    assert.equal(cashierResult.cashier.recentActivity.length, 0, 'nada de la empresa principal');
  }

  // --- 7. Sin módulo de Caja la función de Caja se presenta como General ----
  await withTenant(c.tenantId, async (client) => {
    await functions.assign(client, {
      tenantId: c.tenantId, userId: c.cashierId, functionCode: 'CASHIER', branchId: c.branchId,
      effectiveFrom: '2026-01-01', reason: 'Alta de cajero en pruebas', actorId: c.ownerId
    });
    await client.query('UPDATE organizations SET cash_module_enabled = false WHERE id = $1', [c.tenantId]);
  });
  {
    const result = await home(c, c.cashierId, { permissions: ['dashboard.view', 'cash.view', 'payments.create'] });
    assert.equal(result.functionCode, 'GENERAL');
    assert.equal(result.cashier, undefined);
    assert.ok(action(result, 'REGISTER_PAYMENT'));
  }

  // --- 8. Contexto operativo para la barra --------------------------------------
  {
    const request = fakeRequest(a, a.cashierId, { permissions: ['dashboard.view'] }) as any;
    const context = await withBranch(a, () => homeService.getOperationalContext(request as Request)) as any;
    assert.equal(context.functionCode, 'CASHIER');
    assert.match(context.cashierCode, /^CJ-\d{6}$/);
    assert.equal(context.register.code, 'PRINCIPAL');
    assert.equal(context.session.status, 'OPEN');
    assert.equal(context.viewingAllBranches, true, 'el contexto de prueba mira todas');
    assert.equal(context.primaryBranch.id, a.branchId);
    const general = await withBranch(a, () => homeService.getOperationalContext(fakeRequest(a, a.ownerId, { role: 'OWNER', permissions: ['*'] }) as Request)) as any;
    assert.equal(general.functionCode, 'GENERAL');
    assert.equal(general.register, null);
  }
});
