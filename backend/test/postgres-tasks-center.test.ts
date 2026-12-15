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
 * Centro único «Mis tareas», por servicio real contra PostgreSQL:
 *
 *   1. una tarea nace de un hecho (entrega sin confirmar, cuota vencida,
 *      promesa rota, tarea de agenda) y desaparece cuando el hecho se
 *      resuelve; no hay tabla intermedia que pueda quedarse desfasada;
 *   2. cada tarea lleva a la pantalla donde se actúa, con el expediente;
 *   3. sin permiso no se ve la fuente; otra empresa no ve nada;
 *   4. el vencimiento decide el estado: hoy = urgente, pasado = vencida;
 *   5. completar una tarea de agenda la saca de «Todas» y la pone en
 *      «Completadas»;
 *   6. no hay identificadores repetidos, aunque dos fuentes describan el
 *      mismo expediente.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: centro único de tareas', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const tasksService = await import('../src/modules/operations/tasks.service.js');
  const agendaService = await import('../src/modules/operations/agenda.service.js');
  const functions = await import('../src/modules/users/operational-functions.repository.js');
  const cash = await import('../src/modules/cash/cash.repository.js');
  const cashiers = await import('../src/modules/cash/cash-cashiers.repository.js');
  const officers = await import('../src/modules/cash/cash-officers.repository.js');
  const vault = await import('../src/modules/cash/cash-vault.repository.js');
  const delivery = await import('../src/modules/cash/cash-fund-delivery.repository.js');

  let a: CashFixture;
  let b: CashFixture;
  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 132);
    a = await seedCashTenant(setup, { label: 'Tareas' });
    b = await seedCashTenant(setup, { label: 'Ajena' });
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

  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Santo_Domingo' });
  const list = (fixture: CashFixture, userId: string, options: { role?: 'OWNER' | 'CUSTOM'; permissions?: string[]; query?: Record<string, string> } = {}) => {
    const request = fakeRequest(fixture, userId, options) as any;
    request.query = options.query ?? {};
    return withBranch(fixture, () => tasksService.listTasks(request as Request)) as Promise<any>;
  };
  const codes = (result: any) => result.items.map((item: any) => item.code);
  const find = (result: any, code: string) => result.items.find((item: any) => item.code === code);

  // --- Caja: entrega pendiente ------------------------------------------------
  await withTenant(a.tenantId, async (client) => {
    await functions.assign(client, { tenantId: a.tenantId, userId: a.cashierId, functionCode: 'CASHIER', branchId: a.branchId, effectiveFrom: '2026-01-01', reason: 'Alta de cajero en pruebas', actorId: a.ownerId });
    await functions.assign(client, { tenantId: a.tenantId, userId: a.officerId, functionCode: 'CASH_OFFICER', branchId: a.branchId, effectiveFrom: '2026-01-01', reason: 'Alta de oficial en pruebas', actorId: a.ownerId });
    const branchVault = await vault.ensureVault(client, { tenantId: a.tenantId, branchId: a.branchId, currency: a.currency, actorId: a.ownerId });
    await officers.createAssignment(client, { tenantId: a.tenantId, branchId: a.branchId, vaultId: branchVault.id, officerUserId: a.officerId, reason: 'Habilitación de prueba', actorId: a.ownerId, effectiveFrom: '2026-01-01', effectiveUntil: null });
    await cashiers.createAssignment(client, { tenantId: a.tenantId, branchId: a.branchId, vaultId: branchVault.id, cashRegisterId: a.registerId, currency: a.currency, cashierUserId: a.cashierId, reason: 'Habilitación de prueba', actorId: a.officerId, effectiveFrom: '2026-01-01', effectiveUntil: null });
    const policy = await vault.currentCustodyPolicy(client, a.tenantId);
    const den2000 = a.denominations.get('2000.00')!;
    await vault.createVaultMovement(client, { tenantId: a.tenantId, branchId: a.branchId, vaultId: branchVault.id, currency: a.currency, movementType: 'FUND_IN', direction: 'INFLOW', amount: '1000000.00', operationalDate: today(), reason: 'Fondeo de prueba', sourceType: 'VAULT_FUNDING', lines: [{ denominationId: den2000, quantity: 500 }], actorId: a.ownerId, idempotencyKey: randomUUID() });
    const custody = await vault.createCustody(client, { tenantId: a.tenantId, branchId: a.branchId, vaultId: branchVault.id, officerUserId: a.officerId, currency: a.currency, operationalDate: today(), custodyCode: `CUS-TSK-${randomUUID().slice(0, 6).toUpperCase()}`, policyVersionId: policy.id, vaultBalanceAtOpen: '1000000.00', allocationPercent: policy.officerAllocationPercent, allocatedAmount: '600000.00', openedBy: a.officerId, idempotencyKey: randomUUID() });
    await vault.createVaultMovement(client, { tenantId: a.tenantId, branchId: a.branchId, vaultId: branchVault.id, currency: a.currency, movementType: 'ALLOCATE_TO_OFFICER', direction: 'OUTFLOW', amount: '600000.00', operationalDate: today(), reason: 'Asignación de custodia de prueba', relatedCustodyId: custody.id, sourceType: 'OFFICER_ALLOCATION', lines: [{ denominationId: den2000, quantity: 300 }], actorId: a.officerId, idempotencyKey: randomUUID() });
    const session = await cash.openSession(client, { tenantId: a.tenantId, branchId: a.branchId, registerId: a.registerId, actorId: a.officerId, responsibleUserId: a.cashierId, currency: a.currency, operationalDate: today(), openingAmount: 0, idempotencyKey: randomUUID(), sessionCode: `CAJ-TSK-${randomUUID().slice(0, 6).toUpperCase()}`, status: 'PENDING_FUNDING' });
    const opening = await delivery.createDelivery(client, { tenantId: a.tenantId, branchId: a.branchId, custodyId: custody.id, cashSessionId: session.id, cashRegisterId: a.registerId, officerUserId: a.officerId, cashierUserId: a.cashierId, currency: a.currency, deliveryType: 'OPENING', direction: 'OFFICER_TO_CASHIER', amount: '200000.00', operationalDate: today(), deliveryCode: `ENT-TSK-${randomUUID().slice(0, 6).toUpperCase()}`, reason: 'Fondo inicial de prueba', registeredBy: a.officerId, idempotencyKey: randomUUID(), lines: [{ denominationId: den2000, currency: a.currency, quantity: 100, subtotal: '200000.00' }] });
    (a as any).deliveryId = opening.id;
    (a as any).sessionId = session.id;
  });

  {
    const result = await list(a, a.cashierId, { permissions: ['cash.view', 'cash.sessions.operate'] });
    const task = find(result, 'CASH_DELIVERY_TO_CONFIRM');
    assert.ok(task, 'la entrega sin confirmar es una tarea del cajero');
    assert.equal(task.action.label, 'Confirmar');
    assert.equal(task.action.route, '/caja');
    assert.equal(task.status, 'URGENT', 'vence hoy: urgente');
    assert.equal(task.amount, 200000);
    assert.equal(result.actionable, 1);
    // El oficial no ve la entrega como tarea suya: la confirma el cajero.
    const officer = await list(a, a.officerId, { permissions: ['cash.view', 'cash.sessions.fund', 'cash.sessions.review'] });
    assert.equal(find(officer, 'CASH_DELIVERY_TO_CONFIRM'), undefined);
    // Sin el permiso de operar caja, el mismo cajero no ve la fuente.
    const withoutPermission = await list(a, a.cashierId, { permissions: ['cash.view'] });
    assert.equal(withoutPermission.items.length, 0);
  }

  await withTenant(a.tenantId, async (client) => {
    const den2000 = a.denominations.get('2000.00')!;
    await delivery.insertConfirmationLines(client, { tenantId: a.tenantId, branchId: a.branchId, deliveryId: (a as any).deliveryId, lines: [{ denominationId: den2000, currency: a.currency, quantity: 100 }] });
    await delivery.confirmDelivery(client, { tenantId: a.tenantId, deliveryId: (a as any).deliveryId, actorId: a.cashierId, amount: '200000.00' });
  });
  {
    const result = await list(a, a.cashierId, { permissions: ['cash.view', 'cash.sessions.operate'] });
    assert.equal(find(result, 'CASH_DELIVERY_TO_CONFIRM'), undefined, 'confirmada, la tarea desaparece sola');
  }

  // --- Cartera: cuota vencida, promesa rota, agenda ------------------------------
  const officerUser = randomUUID();
  const loanId = randomUUID();
  const clientId = randomUUID();
  let agendaTaskId = '';
  await withTenant(a.tenantId, async (client) => {
    await client.query(`INSERT INTO users (id,name,username,email,password_hash) VALUES ($1,'Negocios',$2,$3,'integration-test')`,
      [officerUser, `bo-${officerUser.slice(0, 8)}`, `bo-${officerUser.slice(0, 8)}@example.test`]);
    const role = (await client.query(`SELECT id FROM roles WHERE tenant_id=$1 AND code='CASHIER'`, [a.tenantId])).rows[0].id;
    await client.query(`INSERT INTO memberships (tenant_id,user_id,role,role_id) VALUES ($1,$2,'CUSTOM',$3)`, [a.tenantId, officerUser, role]);
    await makeBusinessOfficer(client, { tenantId: a.tenantId, userId: officerUser, assignedBy: a.ownerId });
    await client.query(
      `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
         approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id, assigned_to)
       VALUES ($1,$2,'Juan','Pérez','8095550128',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}',$5,$5,$6)`,
      [clientId, a.tenantId, a.ownerId, a.policyVersionId, a.branchId, officerUser]);
    await client.query(
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
         installment_count, frequency, disbursement_date, first_payment_date, planned_first_payment_date,
         total_interest, total_payable, status, created_by, policy_version_id, policy_snapshot, product_snapshot,
         origin_branch_id, servicing_branch_id, assigned_to)
       VALUES ($1,$2,$3,'PR-00125','DOP',10000,12,2,'MONTHLY',CURRENT_DATE-60,CURRENT_DATE-30,CURRENT_DATE-30,0,10000,'ACTIVE',$4,$5,'{}','{}',$6,$6,$7)`,
      [loanId, a.tenantId, clientId, a.ownerId, a.policyVersionId, a.branchId, officerUser]);
    await client.query(
      `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date, principal_amount, interest_amount, total_amount, paid_amount, balance_after, status, is_active)
       VALUES ($1,$2,1,(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date-30,5000,0,5000,0,5000,'PENDING',true),
              ($1,$2,2,(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date,5000,0,5000,0,0,'PENDING',true)`,
      [a.tenantId, loanId]);
    await client.query(
      `INSERT INTO payment_promises (tenant_id, loan_id, client_id, promised_amount, promised_date, status, recorded_by, servicing_branch_id)
       VALUES ($1,$2,$3,2500,CURRENT_DATE-2,'OPEN',$4,$5)`,
      [a.tenantId, loanId, clientId, officerUser, a.branchId]);
    agendaTaskId = (await client.query(
      `INSERT INTO agenda_tasks (tenant_id, title, task_type, status, priority, scheduled_for, client_id, loan_id, assigned_to_user_id, branch_id, created_by)
       VALUES ($1,'Visitar a Juan','VISIT','PENDING','HIGH',CURRENT_TIMESTAMP - interval '2 days',$2,$3,$4,$5,$6) RETURNING id`,
      [a.tenantId, clientId, loanId, officerUser, a.branchId, a.ownerId])).rows[0].id;
  });

  const businessPermissions = ['collections.view', 'loans.view', 'agenda.view', 'agenda.complete'];
  {
    const result = await list(a, officerUser, { permissions: businessPermissions });
    const overdue = find(result, 'OVERDUE_INSTALLMENTS');
    assert.ok(overdue, 'la cuota vencida es una tarea');
    assert.equal(overdue.status, 'OVERDUE');
    assert.equal(overdue.action.route, `/prestamos/${loanId}`, 'lleva al préstamo, no a la lista');
    assert.equal(overdue.clientName, 'Juan Pérez');
    assert.equal(overdue.loanNumber, 'PR-00125');

    const promise = find(result, 'BROKEN_PROMISES');
    assert.ok(promise, 'la promesa rota es una tarea');
    assert.equal(promise.action.label, 'Revisar');
    assert.deepEqual(promise.action.query, { buscar: 'PR-00125' }, 'abre Cobranza con el préstamo ya buscado');

    const upcoming = find(result, 'UPCOMING_INSTALLMENTS');
    assert.ok(upcoming, 'la cuota de hoy también aparece');
    assert.equal(upcoming.status, 'URGENT', 'vence hoy');
    assert.equal(upcoming.requiresAction, false, 'una cuota por vencer informa, no suma al contador');

    const agendaTask = find(result, 'AGENDA_TASK');
    assert.ok(agendaTask);
    assert.equal(agendaTask.status, 'OVERDUE', 'agendada hace dos días y sin completar');
    assert.equal(agendaTask.completable, true);
    assert.equal(agendaTask.action.route, `/prestamos/${loanId}`);

    // Sin repetidos aunque cuota y agenda apunten al mismo préstamo.
    const ids = result.items.map((item: any) => item.id);
    assert.equal(new Set(ids).size, ids.length);
    // Contadores coherentes con la lista.
    assert.equal(result.counts.all, result.items.length);
    assert.equal(result.counts.overdue, result.items.filter((item: any) => item.status === 'OVERDUE').length);
    assert.ok(result.actionable < result.counts.all, 'el contador global no cuenta lo informativo');

    // Filtros del servidor.
    const onlyOverdue = await list(a, officerUser, { permissions: businessPermissions, query: { filter: 'OVERDUE' } });
    assert.ok(onlyOverdue.items.every((item: any) => item.status === 'OVERDUE'));
    assert.ok(onlyOverdue.items.length >= 2);

    // Sin collections.view no hay cuotas ni promesas; la agenda sigue.
    const limited = await list(a, officerUser, { permissions: ['agenda.view'] });
    assert.deepEqual([...new Set(codes(limited))], ['AGENDA_TASK']);
  }

  // Completar desde el centro usa el flujo canónico de la agenda.
  await withBranch(a, () => agendaService.completeTask(fakeRequest(a, officerUser, {
    permissions: ['agenda.view', 'agenda.complete'], params: { taskId: agendaTaskId }
  }) as Request));
  {
    const open = await list(a, officerUser, { permissions: businessPermissions });
    assert.equal(find(open, 'AGENDA_TASK'), undefined, 'completada, sale de Todas');
    const completed = await list(a, officerUser, { permissions: businessPermissions, query: { filter: 'COMPLETED' } });
    const done = find(completed, 'AGENDA_TASK');
    assert.ok(done, 'y aparece en Completadas');
    assert.equal(done.status, 'COMPLETED');
    assert.equal(done.requiresAction, false);
    assert.equal(completed.counts.completed, 1);
  }

  // --- Otra empresa no ve nada; el resumen cuenta lo mismo que la lista ------
  {
    const foreign = await list(b, b.officerId, { role: 'OWNER', permissions: ['*'] });
    assert.equal(foreign.items.length, 0, 'la empresa vecina no ve tareas ajenas');
    /*
     * Como en Express 5: `req.query` es un getter sin setter. El resumen no
     * debe tocar la petición; recibe sus filtros como parámetro y deja la
     * consulta original tal cual.
     */
    const request = fakeRequest(a, officerUser, { permissions: businessPermissions }) as any;
    const original = Object.freeze({ filter: 'URGENT', mine: 'true', limit: '10' });
    Object.defineProperty(request, 'query', { get: () => original, configurable: false });
    const summary = await withBranch(a, () => tasksService.tasksSummary(request as Request)) as any;
    assert.strictEqual(request.query, original, 'la consulta de la petición sigue siendo la misma');
    assert.deepEqual(request.query, { filter: 'URGENT', mine: 'true', limit: '10' });
    // Sin filtros: el resumen cuenta lo mismo que la lista completa.
    const full = await list(a, officerUser, { permissions: businessPermissions });
    assert.equal(summary.actionable, full.actionable);
    assert.equal(summary.urgent, full.urgent);
    assert.equal(summary.operationalDate, full.operationalDate);
    // Con filtros en la petición: el resumen no los hereda («mío», «urgentes»).
    const filtered = await list(a, officerUser, { permissions: businessPermissions, query: { filter: 'URGENT', mine: 'true', limit: '10' } });
    assert.ok(filtered.items.length <= full.items.length);
    assert.equal(summary.actionable, full.actionable, 'el contador global ignora los filtros de la lista');
    // Filtros explícitos por parámetro: misma lista que por consulta.
    const byParameter = await withBranch(a, () => tasksService.listTasks(
      fakeRequest(a, officerUser, { permissions: businessPermissions }) as Request,
      tasksService.parseTasksQuery({ filter: 'URGENT', mine: 'true', limit: '10' })
    )) as any;
    assert.deepEqual(byParameter.items.map((item: any) => item.id), filtered.items.map((item: any) => item.id));
    // Alcance: otro usuario de la misma empresa sin permisos de cartera no cuenta lo mismo; otra empresa cuenta cero.
    const bare = fakeRequest(a, a.cashierId, { permissions: ['dashboard.view'] }) as any;
    Object.defineProperty(bare, 'query', { get: () => ({}) });
    const bareSummary = await withBranch(a, () => tasksService.tasksSummary(bare as Request)) as any;
    assert.ok(bareSummary.actionable < summary.actionable, 'sin permisos de cartera el contador es menor');
    const foreignRequest = fakeRequest(b, b.officerId, { role: 'OWNER', permissions: ['*'] }) as any;
    Object.defineProperty(foreignRequest, 'query', { get: () => ({}) });
    const foreignSummary = await withBranch(b, () => tasksService.tasksSummary(foreignRequest as Request)) as any;
    assert.equal(foreignSummary.actionable, 0);
  }
});

