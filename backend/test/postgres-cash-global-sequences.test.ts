import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import type { Request, Response, RequestHandler } from 'express';
import { pool, withTenant } from '../src/core/database/database.js';
import { fakeRequest, note, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { useCashRecognition } from './helpers/accounting-policy.js';
import { moneyToMinor, minorToMoneyText } from '../src/shared/money.js';
import { generateSchedule } from '../src/modules/loans/amortization.service.js';
import { currentTenantPolicy } from '../src/core/policies/tenant-policy.service.js';
import { postLoanDisbursement } from '../src/modules/loans/loans.service.js';
import { postPayments } from '../src/modules/payments/payment-registration.service.js';
import * as cash from '../src/modules/cash/cash.service.js';
import * as vaults from '../src/modules/cash/cash-vault.repository.js';
import * as vaultService from '../src/modules/cash/cash-vault.service.js';
import * as vaultDay from '../src/modules/cash/cash-vault-day.service.js';
import * as officers from '../src/modules/cash/cash-officers.repository.js';
import * as deliveries from '../src/modules/cash/cash-fund-delivery.service.js';
import * as cashiers from '../src/modules/cash/cash-cashiers.repository.js';
import * as cashierService from '../src/modules/cash/cash-cashiers.service.js';
import * as denomination from '../src/modules/cash/cash-denomination.repository.js';
import * as numbering from '../src/modules/numbering/numbering.service.js';
import { receiptForAuthorizedPayment } from '../src/shared/http/request-helpers.js';
import { buildReceiptDocument } from '../src/modules/receipts/receipt-document.js';

/**
 * Identidad de cajeros y series globales de caja (schema 158).
 *
 * Cuatro identificadores independientes: el código del cajero (quién), la
 * caja física (dónde), el consecutivo CJ/EG (qué operación) y el número REC
 * (el recibo). Todos los servicios reales de Caja, Préstamos y Pagos corren
 * sobre PostgreSQL desechable; la prueba no calcula importes ni números.
 */
test('PostgreSQL 158: identidad de cajeros y series CJ/EG de la empresa',
  { skip: process.env.RUN_POSTGRES_TESTS !== '1' }, async (t) => {
    assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
    const fixtures: CashFixture[] = [];
    const extraUsers: string[] = [];
    t.after(async () => {
      const client = await pool.connect();
      try {
        for (const f of fixtures) await purgeTenant(client, f.tenantId);
        await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])',
          [[...fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId]), ...extraUsers]]);
      } finally { client.release(); await pool.end(); }
    });
    const q = (f: CashFixture, sql: string, values: unknown[] = []) =>
      withBranch(f, () => withTenant(f.tenantId, c => c.query(sql, values)));
    const run = <T>(f: CashFixture, work: () => Promise<T>) => withBranch(f, work);
    function req(f: CashFixture, body: unknown = {}, params: Record<string, string> = {},
      key?: string, actor = f.ownerId, permissions = ['*'], role: 'OWNER' | 'CUSTOM' = 'OWNER') {
      const value = fakeRequest(f, actor, { role, permissions, body, params }) as Request;
      value.query = {} as Request['query'];
      value.headers = {};
      value.get = ((name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined) as Request['get'];
      return value;
    }
    async function invoke(handler: RequestHandler, request: Request) {
      let status = 200; let body: any; let error: unknown;
      await handler(request, { status(value: number) { status = value; return this; },
        json(value: unknown) { body = value; return this; } } as Response, value => { error = value; });
      if (error) throw error;
      return { status, body };
    }
    async function fixture(label: string) {
      const client = await pool.connect();
      try {
        const f = await seedCashTenant(client, { label: `S158 ${label}`, cashFunctions: true });
        fixtures.push(f);
        await useCashRecognition(client, f.tenantId, f.ownerId);
        await currentTenantPolicy(client, f.tenantId);
        await client.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
          SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
        await client.query(`UPDATE organizations SET require_identity_document_for_disbursement=false,
          require_signed_contract_for_disbursement=false,require_signed_contract_copy_for_disbursement=false
          WHERE id=$1`, [f.tenantId]);
        return f;
      } finally { client.release(); }
    }
    const today = async (f: CashFixture) => (await q(f, `SELECT
      (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
    const issue = (f: CashFixture, kind: 'INCOME' | 'EGRESS', date = '2026-10-17') =>
      run(f, () => withTenant(f.tenantId, c => denomination.nextCashOperationCode(c, { tenantId: f.tenantId, kind, operationalDate: date })));
    async function readyLoan(f: CashFixture) {
      const customer = randomUUID(); const id = randomUUID();
      await q(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,
        reviewed_by,reviewed_at,approval_status,status,policy_version_id,policy_snapshot,
        origin_branch_id,servicing_branch_id)
        VALUES ($1,$2,'Pedro','Martínez','8095550100',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
      [customer, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]);
      await q(f, `INSERT INTO loans (id,tenant_id,client_id,loan_number,principal,currency,
        annual_interest_rate,installment_count,frequency,planned_first_payment_date,
        total_interest,total_payable,status,created_by,approved_by,approved_at,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
        VALUES ($1,$2,$3,$4,200,'DOP',0,2,'MONTHLY',
          ((now() AT TIME ZONE 'America/Santo_Domingo')::date+interval '1 month')::date,
          0,200,'READY_FOR_DISBURSEMENT',$5,$5,now(),$6,'{}',$7,$7)`,
      [id, f.tenantId, customer, `S158-${id.slice(0, 16)}`, f.ownerId, f.policyVersionId, f.branchId]);
      const firstDate = (await q(f, 'SELECT planned_first_payment_date::text AS d FROM loans WHERE id=$1', [id])).rows[0].d;
      const schedule = generateSchedule({ principal: 200, annualRate: 0, installments: 2, frequency: 'MONTHLY', firstPaymentDate: firstDate });
      const total = schedule.reduce((sum, item) => sum + moneyToMinor(item.totalAmount), 0n);
      await q(f, 'UPDATE loans SET total_interest=0,total_payable=$2 WHERE id=$1', [id, minorToMoneyText(total)]);
      return id;
    }
    /**
     * Dos cajeros, cada uno con su caja física y su jornada abierta por una
     * entrega del oficial: el propietario en PRINCIPAL y el cajero en CAJA-02.
     */
    async function twoCashierBranch(f: CashFixture) {
      const date = await today(f);
      const asOfficer = (value: unknown) => fakeRequest(f, f.officerId,
        { permissions: ['cash.view', 'cash.vault.manage', 'cash.custody.open', 'cash.sessions.fund'], body: value });
      await run(f, () => vaultDay.openVaultDay(req(f, { branchId: f.branchId, currency: 'DOP', lines: [],
        notes: 'Apertura 158', idempotencyKey: randomUUID() })));
      await run(f, () => vaultService.fundVault(req(f, { branchId: f.branchId, currency: 'DOP', amount: 1000,
        lines: [note(f, '200.00', 5)], reason: 'Fondo de bóveda para series 158', idempotencyKey: randomUUID() })));
      const secondRegister = randomUUID();
      await run(f, () => withTenant(f.tenantId, async client => {
        await client.query(`INSERT INTO cash_registers (id,tenant_id,branch_id,code,name,currency)
          VALUES ($1,$2,$3,'CAJA-02','Caja dos','DOP')`, [secondRegister, f.tenantId, f.branchId]);
        const vault = await vaults.ensureVault(client, { tenantId: f.tenantId, branchId: f.branchId, currency: 'DOP', actorId: f.ownerId });
        await officers.createAssignment(client, { tenantId: f.tenantId, branchId: f.branchId, vaultId: vault.id,
          officerUserId: f.officerId, actorId: f.ownerId, reason: 'Oficial de prueba 158', effectiveFrom: date, effectiveUntil: null });
        await cashiers.createAssignment(client, { tenantId: f.tenantId, branchId: f.branchId, vaultId: vault.id,
          cashRegisterId: f.registerId, currency: 'DOP', cashierUserId: f.ownerId, actorId: f.ownerId,
          reason: 'Cajero propietario de prueba', effectiveFrom: date, effectiveUntil: null });
        await cashiers.createAssignment(client, { tenantId: f.tenantId, branchId: f.branchId, vaultId: vault.id,
          cashRegisterId: secondRegister, currency: 'DOP', cashierUserId: f.cashierId, actorId: f.ownerId,
          reason: 'Cajero de prueba en caja dos', effectiveFrom: date, effectiveUntil: null });
        const { assign } = await import('../src/modules/users/operational-functions.repository.js');
        await assign(client, { tenantId: f.tenantId, userId: f.ownerId, functionCode: 'CASHIER',
          branchId: f.branchId, effectiveFrom: date, reason: 'Nombramiento de prueba 158', actorId: f.ownerId });
        // Identidad de las dos personas: el código no depende de la caja.
        await client.query('SELECT ensure_cashier_identity_158($1,$2)', [f.tenantId, f.ownerId]);
        await client.query('SELECT ensure_cashier_identity_158($1,$2)', [f.tenantId, f.cashierId]);
      }));
      await run(f, () => vaultService.openCustody(asOfficer({ branchId: f.branchId, currency: 'DOP',
        lines: [note(f, '200.00', 2)], idempotencyKey: randomUUID() })));
      const open = async (cashierUserId: string, registerId: string) => {
        const delivery = await run(f, () => deliveries.registerDelivery(asOfficer({ cashierUserId,
          cashRegisterId: registerId, deliveryType: 'OPENING', amount: 200, lines: [note(f, '200.00', 1)],
          reason: 'Fondo inicial de prueba 158', idempotencyKey: randomUUID() })));
        await run(f, () => deliveries.confirmDelivery(req(f, { confirmedAmount: 200, lines: [note(f, '200.00', 1)] },
          { deliveryId: delivery.id }, undefined, cashierUserId)));
        const row = (await q(f, `SELECT d.sequence_code AS "deliveryCode", s.id AS "sessionId", s.session_code AS "sessionCode"
          FROM cash_fund_deliveries d JOIN cash_sessions s ON s.tenant_id=d.tenant_id AND s.id=d.cash_session_id
          WHERE d.tenant_id=$1 AND d.id=$2`, [f.tenantId, delivery.id])).rows[0];
        return row as { deliveryCode: string; sessionId: string; sessionCode: string };
      };
      return { open, secondRegister };
    }

    await t.test('cajeros intercalados en dos cajas comparten CJ y EG; montos sin cambios', async () => {
      const f = await fixture('Intercalados');
      const branch = await twoCashierBranch(f);
      // Propietario abre PRINCIPAL; cajero abre CAJA-02. Entrega y apertura son
      // dos operaciones distintas y consumen dos ingresos, como antes.
      const owner = await branch.open(f.ownerId, f.registerId);
      assert.deepEqual([owner.deliveryCode, owner.sessionCode], ['CJ-000001', 'CJ-000002']);
      const second = await branch.open(f.cashierId, branch.secondRegister);
      assert.deepEqual([second.deliveryCode, second.sessionCode], ['CJ-000003', 'CJ-000004']);

      // Desembolso en efectivo del propietario: primer egreso de la empresa.
      const loanId = await readyLoan(f);
      const disbursed = await run(f, () => invoke(postLoanDisbursement, req(f, { expectedLoanId: loanId, method: 'CASH',
        cashSessionId: owner.sessionId, denominationLines: [note(f, '200.00', 1)], reason: 'Desembolso en caja 158' },
        { id: loanId }, randomUUID())));
      assert.equal(disbursed.status, 201, JSON.stringify(disbursed.body));
      const disbursementCode = (await q(f, `SELECT sequence_code AS c FROM cash_movements
        WHERE tenant_id=$1 AND movement_type='LOAN_DISBURSEMENT'`, [f.tenantId])).rows[0].c;
      assert.equal(disbursementCode, 'EG-000001');

      // Cobro en efectivo del cajero en CAJA-02: siguiente ingreso global.
      const paymentKey = randomUUID();
      const paymentBody = { loanId, amount: 100, method: 'CASH', paymentType: 'INSTALLMENT', collectorIsRecorder: true,
        idempotencyKey: paymentKey, cashSessionId: second.sessionId, receivedDenominationLines: [note(f, '100.00', 1)] };
      const payment = await run(f, () => invoke(postPayments, req(f, paymentBody, {}, undefined, f.cashierId)));
      assert.equal(payment.status, 201, JSON.stringify(payment.body));
      const paid = (await q(f, `SELECT cash_sequence_code AS code, receipt_number AS receipt, amount::text AS amount
        FROM payments WHERE tenant_id=$1 AND id=$2`, [f.tenantId, payment.body.id])).rows[0];
      assert.equal(paid.code, 'CJ-000005');
      assert.equal(paid.amount, '100.00', 'el consecutivo no altera el importe');
      assert.match(paid.receipt, /^REC-\d{4}-\d{6}$/, 'REC conserva su serie independiente');

      // Reintento idempotente: mismo pago, ningún número nuevo.
      const replay = await run(f, () => invoke(postPayments, req(f, paymentBody, {}, undefined, f.cashierId)));
      assert.equal(replay.body.id, payment.body.id);
      // Depósito del propietario: segundo egreso global.
      const bank = await q(f, `SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='1120'`, [f.tenantId]);
      const account = await run(f, async () => (await import('../src/modules/accounting/operational-accounting.service.js'))
        .createBankAccount(req(f, { branchId: f.branchId, currency: 'DOP', name: 'Banco 158', glAccountId: bank.rows[0].id })));
      await run(f, () => cash.addMovement(req(f, { movementType: 'DEPOSIT', direction: 'OUTFLOW', category: 'Depósito banco',
        amount: 100, reason: 'Depósito de prueba 158', bankAccountId: account.id, denominationLines: [note(f, '100.00', 1)],
        idempotencyKey: randomUUID() }, { sessionId: second.sessionId }, undefined, f.cashierId)));
      const deposit = (await q(f, `SELECT sequence_code AS c, amount::text AS amount FROM cash_movements
        WHERE tenant_id=$1 AND movement_type='DEPOSIT'`, [f.tenantId])).rows[0];
      assert.deepEqual(deposit, { c: 'EG-000002', amount: '100.00' });
      assert.equal(await issue(f, 'INCOME'), 'CJ-000006', 'el reintento no consumió número');

      // Una reserva por número, ninguna repetida, ninguna por cajero.
      const reserved = (await q(f, `SELECT module, array_agg(number ORDER BY sequence_number) AS numbers
        FROM commercial_numbering_issues WHERE tenant_id=$1 GROUP BY module ORDER BY module`, [f.tenantId])).rows;
      const byModule = Object.fromEntries(reserved.map(row => [row.module, row.numbers]));
      assert.deepEqual(byModule.CASH_INCOME, ['CJ-000001', 'CJ-000002', 'CJ-000003', 'CJ-000004', 'CJ-000005', 'CJ-000006']);
      assert.deepEqual(byModule.CASH_EGRESS, ['EG-000001', 'EG-000002']);
      assert.equal((await q(f, 'SELECT count(*)::int AS n FROM cash_cashier_sequences WHERE tenant_id=$1', [f.tenantId])).rows[0].n, 0,
        'ningún contador individual');

      // --- Recibo: REC, cajero, código, sucursal, caja y operación CJ. ------
      const receipt = (await receiptForAuthorizedPayment(req(f), payment.body.id))!;
      const cashierCode = (await q(f, 'SELECT cashier_code AS c FROM cashier_identities_132 WHERE tenant_id=$1 AND user_id=$2',
        [f.tenantId, f.cashierId])).rows[0].c;
      const ownerCode = (await q(f, 'SELECT cashier_code AS c FROM cashier_identities_132 WHERE tenant_id=$1 AND user_id=$2',
        [f.tenantId, f.ownerId])).rows[0].c;
      // El nombramiento del fixture emite el primer código antes de asignar las gavetas.
      assert.deepEqual([cashierCode, ownerCode], ['CAJ0001', 'CAJ0002']);
      assert.deepEqual(receipt.cashier, { name: 'Cajero', code: cashierCode });
      assert.deepEqual(receipt.register, { name: 'Caja dos', code: 'CAJA-02' });
      assert.deepEqual(receipt.cashInfo, { incomeOperationCode: 'CJ-000005' });
      const document = buildReceiptDocument(receipt);
      const info = Object.fromEntries(document.sections.find(s => s.title === 'Información de caja')!.rows
        .map(row => [row.label, row.value]));
      assert.deepEqual(info, { 'Cajero': 'Cajero', 'Código de cajero': cashierCode, 'Sucursal': f.branchContext.branches[0]!.name,
        'Caja': 'CAJA-02 · Caja dos', 'Operación de ingreso': 'CJ-000005' });
      assert.equal(document.header.receiptNumber, paid.receipt);

      // --- Cambio posterior del código: el recibo emitido no cambia. --------
      const changed = await run(f, () => cashierService.updateCashierCode(req(f,
        { code: 'caj-maria', reason: 'Código personalizado de la cajera' }, { cashierUserId: f.cashierId })));
      assert.deepEqual(changed, { cashierUserId: f.cashierId, cashierCode: 'CAJ-MARIA', previousCode: cashierCode, changed: true });
      const reprint = (await receiptForAuthorizedPayment(req(f), payment.body.id))!;
      assert.deepEqual(reprint.cashier, { name: 'Cajero', code: cashierCode }, 'el recibo conserva el código de su emisión');
      assert.deepEqual(reprint.cashInfo, { incomeOperationCode: 'CJ-000005' });
    });

    await t.test('código de cajero: personalizable, único por empresa sin distinguir mayúsculas, auditado y con permisos', async () => {
      const f = await fixture('Codigo');
      const other = await fixture('Codigo otra');
      await run(f, () => withTenant(f.tenantId, async client => {
        await client.query('SELECT ensure_cashier_identity_158($1,$2)', [f.tenantId, f.ownerId]);
      }));
      await run(other, () => withTenant(other.tenantId, async client => {
        await client.query('SELECT ensure_cashier_identity_158($1,$2)', [other.tenantId, other.ownerId]);
      }));
      const code = async (fx: CashFixture, user: string) => (await q(fx,
        'SELECT cashier_code AS c FROM cashier_identities_132 WHERE tenant_id=$1 AND user_id=$2', [fx.tenantId, user])).rows[0]?.c;
      assert.equal(await code(f, f.cashierId), 'CAJ0001');
      assert.equal(await code(f, f.ownerId), 'CAJ0002');
      const change = (fx: CashFixture, user: string, value: string, actor = fx.ownerId, permissions = ['*'],
        role: 'OWNER' | 'CUSTOM' = 'OWNER') => run(fx, () => cashierService.updateCashierCode(req(fx,
        { code: value, reason: 'Cambio de código de cajero en prueba' }, { cashierUserId: user }, undefined, actor, permissions, role)));

      assert.equal((await change(f, f.cashierId, 'CAJEPRUEBA')).cashierCode, 'CAJEPRUEBA');
      // Repetir el mismo código es idempotente y no audita otra vez.
      assert.equal((await change(f, f.cashierId, 'cajeprueba')).changed, false);
      await assert.rejects(change(f, f.ownerId, 'CajePrueba'), { code: 'CASH_CASHIER_CODE_TAKEN', status: 409 });
      // Otra empresa puede usar el mismo código.
      assert.equal((await change(other, other.ownerId, 'CAJEPRUEBA')).cashierCode, 'CAJEPRUEBA');
      await assert.rejects(change(f, f.ownerId, '-MAL'), { name: 'ZodError' });
      await assert.rejects(change(f, f.ownerId, 'A'), { name: 'ZodError' });
      await assert.rejects(change(f, f.ownerId, 'CÓDIGO'), { name: 'ZodError' });
      // Sin permiso de gestión de cajeros: 403, sin cambios.
      await assert.rejects(change(f, f.ownerId, 'CAJ-X', f.cashierId, ['cash.view', 'cash.sessions.operate'], 'CUSTOM'),
        { code: 'CASH_CASHIER_CODE_DENIED', status: 403 });
      assert.equal(await code(f, f.ownerId), 'CAJ0002');
      // Un usuario sin identidad de cajero: 404, no se inventa.
      await assert.rejects(change(f, f.officerId, 'CAJ-OF'), { code: 'CASH_CASHIER_IDENTITY_NOT_FOUND', status: 404 });
      // Otra empresa no ve ni cambia la identidad de esta.
      await assert.rejects(change(other, f.cashierId, 'CAJ-AJENO'), { code: 'CASH_CASHIER_IDENTITY_NOT_FOUND', status: 404 });
      assert.equal(await code(f, f.cashierId), 'CAJEPRUEBA');

      // Auditoría: actor, cajero, anterior, nuevo y motivo; nada más que eso.
      const audits = (await q(f, `SELECT user_id AS actor, entity_id AS entity, metadata FROM audit_logs
        WHERE tenant_id=$1 AND action='CASH_CASHIER_CODE_UPDATED' ORDER BY created_at`, [f.tenantId])).rows;
      assert.equal(audits.length, 1);
      assert.equal(audits[0].actor, f.ownerId);
      assert.equal(audits[0].entity, f.cashierId);
      assert.equal(audits[0].metadata.previousCode, 'CAJ0001');
      assert.equal(audits[0].metadata.newCode, 'CAJEPRUEBA');
      assert.equal(audits[0].metadata.cashierUserId, f.cashierId);
      assert.ok('correlationId' in audits[0].metadata);

      // Generador predeterminado: salta códigos elegidos por un administrador.
      await change(f, f.ownerId, 'CAJ0003');
      const newcomer = randomUUID();
      extraUsers.push(newcomer);
      await q(f, `INSERT INTO users (id,name,username,email,password_hash) VALUES ($1,'Nuevo',$2,$3,'integration-test')`,
        [newcomer, `nuevo-${newcomer.slice(0, 8)}`, `nuevo-${newcomer.slice(0, 8)}@example.test`]);
      await q(f, `INSERT INTO memberships (tenant_id,user_id,role,role_id)
        SELECT $1,$2,'CUSTOM',id FROM roles WHERE tenant_id=$1 AND code='CASHIER'`, [f.tenantId, newcomer]);
      const generated = await q(f, 'SELECT ensure_cashier_identity_158($1,$2) AS c', [f.tenantId, newcomer]);
      assert.equal(generated.rows[0].c, 'CAJ0004', 'nunca reutiliza un código ya tomado');
      const again = await q(f, 'SELECT ensure_cashier_identity_132($1,$2) AS c', [f.tenantId, newcomer]);
      assert.equal(again.rows[0].c, 'CAJ0004', 'el generador 132 delega en 158 y es idempotente');

      // La base exige mayúsculas: otra forma del mismo código no se cuela.
      await assert.rejects(q(f, `UPDATE cashier_identities_132 SET cashier_code='cajeprueba'
        WHERE tenant_id=$1 AND user_id=$2`, [f.tenantId, f.ownerId]), { code: '23514' });

      // La ruta antigua de secuencias por cajero ya no configura nada.
      await assert.rejects(cashierService.retiredCashierSequence(req(f)), { code: 'CASH_CASHIER_SEQUENCE_RETIRED', status: 410 });
      // El perfil del cajero muestra su código y ya no secuencias propias.
      const profile = await run(f, () => cashierService.cashierProfile(req(f, {}, { cashierUserId: f.cashierId })));
      assert.equal(profile.cashierCode, 'CAJEPRUEBA');
      assert.equal('sequence' in profile, false);
    });

    await t.test('concurrencia, rollback, tipos independientes y aislamiento entre empresas', async () => {
      const a = await fixture('Concurrencia A');
      const b = await fixture('Concurrencia B');
      const incomes = await Promise.all(Array.from({ length: 12 }, () => issue(a, 'INCOME')));
      const egresses = await Promise.all(Array.from({ length: 6 }, () => issue(a, 'EGRESS')));
      assert.deepEqual([...incomes].sort(), Array.from({ length: 12 }, (_, i) => `CJ-${String(i + 1).padStart(6, '0')}`));
      assert.deepEqual([...egresses].sort(), Array.from({ length: 6 }, (_, i) => `EG-${String(i + 1).padStart(6, '0')}`));
      // Otra empresa tiene sus propios contadores.
      assert.equal(await issue(b, 'INCOME'), 'CJ-000001');
      assert.equal(await issue(b, 'EGRESS'), 'EG-000001');

      // Rollback: la reserva desaparece con la transacción y el número se reusa.
      await assert.rejects(run(a, () => withTenant(a.tenantId, async client => {
        assert.equal(await denomination.nextCashOperationCode(client, { tenantId: a.tenantId, kind: 'INCOME', operationalDate: '2026-10-17' }), 'CJ-000013');
        throw new Error('ROLLBACK_158');
      })), /ROLLBACK_158/);
      assert.equal(await issue(a, 'INCOME'), 'CJ-000013', 'un rollback no consume número');

      // Las reservas son de solo añadir y aisladas por RLS.
      await assert.rejects(q(a, `UPDATE commercial_numbering_issues SET number='CJ-999999'
        WHERE tenant_id=$1 AND module='CASH_INCOME'`, [a.tenantId]));
      const foreign = await run(a, () => withTenant(a.tenantId, c => c.query(
        `SELECT count(*)::int AS n FROM commercial_numbering_issues WHERE tenant_id=$1`, [b.tenantId])));
      assert.equal(foreign.rows[0].n, 0, 'RLS: una empresa no ve las reservas de otra');
    });

    await t.test('historia por cajero: duplicados conservados, base sobre el máximo y sin reutilizar códigos', async () => {
      const f = await fixture('Historia');
      // Historia congelada por la migración: dos cajeros con CJ-0001, un
      // prefijo propio y un contador adelantado (no se renumera nada).
      await q(f, `INSERT INTO cash_sequence_legacy_codes (tenant_id,module,code,ordinal,source) VALUES
        ($1,'CASH_INCOME','CJ-0001',1,'OPERATION'),($1,'CASH_INCOME','CJ-0002',2,'OPERATION'),
        ($1,'CASH_INCOME','ING-0040',40,'COUNTER'),($1,'CASH_EGRESS','EG-0004',4,'OPERATION'),
        ($1,'CASH_INCOME','CJ-000085',85,'OPERATION')`, [f.tenantId]);
      // La serie global empieza después del máximo histórico de su tipo.
      assert.equal(await issue(f, 'INCOME'), 'CJ-000086');
      assert.equal(await issue(f, 'EGRESS'), 'EG-000005');
      // Los códigos históricos son inmutables.
      await assert.rejects(q(f, `UPDATE cash_sequence_legacy_codes SET ordinal=0 WHERE tenant_id=$1`, [f.tenantId]), { code: '23514' });
      await assert.rejects(q(f, `DELETE FROM cash_sequence_legacy_codes WHERE tenant_id=$1`, [f.tenantId]), { code: '23514' });

      // Cambio de formato desde Numeraciones: solo números futuros; un formato
      // que reproduciría un código histórico lo salta en vez de reutilizarlo.
      const owner = { tenantId: f.tenantId, userId: f.ownerId, role: 'OWNER', permissions: ['*'] };
      const admin = (body: unknown) => ({ auth: owner, body, branchContext: f.branchContext } as unknown as Request);
      const listed = await run(f, () => numbering.list(admin({})));
      const incomeItem = listed.items.find((item: any) => item.module === 'CASH_INCOME');
      assert.equal(incomeItem.label, 'Ingresos de caja');
      assert.equal(incomeItem.template, 'CJ-{SEQ:6}');
      assert.equal(incomeItem.reset, 'NONE');
      assert.equal(incomeItem.nextNumber, 'CJ-000087');
      const preview = await run(f, () => numbering.preview(admin({ module: 'CASH_INCOME', template: 'CJ-{SEQ:4}', reset: 'NONE', revision: 0 })));
      assert.equal(preview.nextNumber, 'CJ-0087');
      await run(f, () => numbering.update(admin({ module: 'CASH_INCOME', template: 'CJ-{SEQ:4}', reset: 'NONE', revision: 0, nextSequence: '1', sequenceDate: listed.date })))
        .then(() => assert.fail('CJ-0001 es histórico: no se puede volver a emitir'))
        .catch((error: any) => assert.equal(error.code, 'NUMBERING_SEQUENCE_USED'));
      await run(f, () => numbering.update(admin({ module: 'CASH_INCOME', template: 'ING-{YYYY}-{SEQ:6}', reset: 'YEARLY', revision: 0 })));
      assert.equal(await issue(f, 'INCOME', '2026-10-17'), 'ING-2026-000001');
      assert.equal(await issue(f, 'EGRESS'), 'EG-000006', 'cambiar ingresos no toca egresos');
      // Los históricos siguen ahí, duplicados entre cajeros incluidos.
      const legacy = await q(f, `SELECT count(*)::int AS n FROM cash_sequence_legacy_codes WHERE tenant_id=$1`, [f.tenantId]);
      assert.equal(legacy.rows[0].n, 5);
      const issued = await q(f, `SELECT count(*)::int AS n FROM commercial_numbering_issues WHERE tenant_id=$1 AND number='CJ-000086'`, [f.tenantId]);
      assert.equal(issued.rows[0].n, 1, 'la emisión anterior al cambio permanece');
    });
  });
