import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';

/**
 * Capa fiscal dominicana (142) contra PostgreSQL real:
 *
 *   1. perfil tributario versionado sobre la identidad declarada y siembra del
 *      interés exento de ITBIS;
 *   2. secuencias NCF/e-NCF sin solapes;
 *   3. comprobante de un cobro real (interés exento, comisión gravada, ITBIS
 *      cobrado como cargo) ligado a su asiento; idempotencia y concurrencia;
 *   4. anulación de cobro, 607 que lo detecta, anulación del comprobante y 608;
 *   5. gasto con comprobante de proveedor (606) y retenciones;
 *   6. conciliaciones 607, 606 e ITBIS contra el mayor;
 *   7. IR-2: mapeo, ajustes fuera del mayor, conciliación con estados;
 *   8. exportación con huella, presentación y bloqueo del período;
 *   9. inmutabilidad y aislamiento por empresa.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

/** RNC válido (pesos de la DGII) a partir de ocho dígitos. */
function rnc(seed: string): string {
  const weights = [7, 9, 8, 6, 5, 4, 3, 2];
  const base = seed.replace(/\D/g, '').padEnd(8, '1').slice(0, 8);
  const sum = [...base].reduce((total, digit, index) => total + Number(digit) * weights[index]!, 0);
  const remainder = sum % 11;
  const check = remainder === 0 ? 2 : remainder === 1 ? 1 : 11 - remainder;
  return base + String(check);
}

test('PostgreSQL: capa fiscal dominicana sobre el mayor (142)', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const fiscal = await import('../src/modules/fiscal/fiscal.service.js');
  const operations = await import('../src/modules/accounting/operational-accounting.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');

  let f: CashFixture;
  let g: CashFixture;
  const taxpayerId = rnc(String(Date.now()).slice(-8));
  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 142);
    f = await seedCashTenant(setup, { label: 'Fiscal' });
    g = await seedCashTenant(setup, { label: 'Otra' });
    for (const fixture of [f, g]) {
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenantId]);
      await setup.query(
        `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
         SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'`,
        [fixture.tenantId]);
    }
    await setup.query(
      `UPDATE organizations SET cash_module_enabled = false, require_identity_document_for_disbursement = false,
              require_signed_contract_for_disbursement = false, require_signed_contract_copy_for_disbursement = false
        WHERE id = ANY($1::uuid[])`, [[f.tenantId, g.tenantId]]);
    await setup.query(
      `UPDATE organizations SET entity_type='COMPANY', tax_id_type='RNC', tax_id=$2, legal_name='Financiera Prueba SRL',
              identity_declared_at=now() WHERE id=$1`, [f.tenantId, taxpayerId]);
  } finally {
    setup.release();
  }
  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [f, g]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[f, g].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId])]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  // --- Peticiones y lecturas ------------------------------------------------------
  const owner = (body: unknown = {}, params: Record<string, string> = {}, query: Record<string, unknown> = {}) => {
    const request = fakeRequest(f, f.ownerId, { role: 'OWNER', permissions: ['*'], body, params }) as any;
    request.query = query;
    request.get = () => undefined;
    return request as Request;
  };
  const call = <T>(action: () => Promise<T>) => withBranch(f, action);
  const q = (sql: string, params: unknown[] = []) => withTenant(f.tenantId, (client) => client.query(sql, params));
  const rejects = (promise: Promise<unknown>, code: string) =>
    assert.rejects(promise, (error: any) => error?.code === code || String(error?.message).startsWith(code), `esperaba ${code}`);
  const handlerRequest = (body: Record<string, unknown>, params: Record<string, string> = {}, idempotencyKey?: string): Request => ({
    query: {}, params, body, headers: {},
    get: (name: string) => name.toLowerCase() === 'idempotency-key' ? idempotencyKey : undefined,
    auth: {
      userId: f.ownerId, tenantId: f.tenantId, membershipId: randomUUID(), sessionId: randomUUID(), role: 'OWNER',
      roleId: randomUUID(), roleCode: 'OWNER', roleName: 'Propietario', permissions: ['*'], authVersion: 1,
      requiresPasswordChange: false, email: 'owner@example.test', sessionDurationMinutes: 240,
      cnf: { jkt: 'integration-test' }
    },
    branchContext: { ...f.branchContext, mode: 'BRANCH', branchId: f.branchId }
  }) as unknown as Request;
  async function invoke(handler: (req: Request, res: Response, next: (error?: unknown) => void) => unknown, req: Request) {
    let status = 200; let body: any; let nextError: unknown;
    const res = { status(value: number) { status = value; return this; }, json(value: unknown) { body = value; return this; } } as unknown as Response;
    await handler(req, res, (error?: unknown) => { nextError = error; });
    if (nextError) throw nextError;
    return { status, body };
  }
  const account = async (code: string) =>
    (await q('SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2', [f.tenantId, code])).rows[0].id as string;
  const today = (await q(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`,
    [f.tenantId])).rows[0].d as string;
  const period = today.slice(0, 4) + today.slice(5, 7);
  const year = Number(today.slice(0, 4));

  async function seedLoan(charges: Array<{ description: string; amount: number; category: string }>) {
    const clientId = randomUUID();
    await q(`INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
               approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
             VALUES ($1,$2,'Ana','Rosario','8095550100',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}'::jsonb,$5,$5)`,
      [clientId, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]);
    const loanId = randomUUID();
    await q(`INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
               installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status, created_by,
               approved_at, approved_by, charges, policy_version_id, policy_snapshot, product_snapshot,
               origin_branch_id, servicing_branch_id)
             VALUES ($1,$2,$3,$4,'DOP',10000,24,4,'MONTHLY',
               ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + interval '1 month')::date,
               0,10000,'READY_FOR_DISBURSEMENT',$5,CURRENT_TIMESTAMP,$5,$6::jsonb,$7,'{}'::jsonb,'{}'::jsonb,$8,$8)`,
      [loanId, f.tenantId, clientId, `FIS-${randomUUID().slice(0, 6)}`, f.ownerId, JSON.stringify(charges),
        f.policyVersionId, f.branchId]);
    const disbursed = await invoke(postLoanDisbursement, handlerRequest({ expectedLoanId: loanId,
      reason: 'Desembolso de prueba', method: 'TRANSFER' }, { id: loanId }, randomUUID()));
    assert.equal(disbursed.status, 201, JSON.stringify(disbursed.body));
    await q(`UPDATE loans SET total_payable = c.total, total_interest = c.interest
               FROM (SELECT sum(total_amount) AS total, sum(interest_amount) AS interest FROM installments
                      WHERE tenant_id=$1 AND loan_id=$2 AND is_active) c WHERE tenant_id=$1 AND id=$2`, [f.tenantId, loanId]);
    return { loanId, clientId };
  }
  async function pay(loanId: string, amount: number) {
    const body = { loanId, amount, paymentDate: new Date().toISOString(), method: 'TRANSFER', paymentType: 'INSTALLMENT',
      collectorIsRecorder: true, idempotencyKey: randomUUID(), reference: `TRX-${randomUUID().slice(0, 8)}` };
    const result = await invoke(postPayments, handlerRequest(body));
    assert.ok([200, 201].includes(result.status), JSON.stringify(result.body));
    return (result.body.id ?? result.body.payment?.id) as string;
  }
  async function firstInstallment(loanId: string) {
    return (await q(`SELECT total_amount::text AS total, interest_amount::text AS interest, principal_amount::text AS principal
                       FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND is_active ORDER BY installment_number LIMIT 1`,
      [f.tenantId, loanId])).rows[0] as { total: string; interest: string; principal: string };
  }
  const cents = (value: string) => Math.round(Number(value) * 100);

  // =================================================================================
  await t.test('1. perfil tributario versionado sobre la identidad declarada', async () => {
    const overview = await call(() => fiscal.getFiscalOverview(owner())) as any;
    assert.equal(overview.profile, null);
    const interest = overview.taxCodes.find((row: any) => row.code === 'FINANCIAL_INTEREST_EXEMPT_ITBIS');
    assert.equal(interest.treatment, 'EXEMPT');
    assert.equal(interest.rate, '0.0000');
    assert.deepEqual(overview.chargeRules.map((row: any) => [row.chargeCategory, row.taxCode]),
      [['INTEREST', 'FINANCIAL_INTEREST_EXEMPT_ITBIS']], 'Solo el interés trae tratamiento por defecto.');
    assert.ok(overview.unclassifiedCategories.includes('LATE_FEE'));
    assert.ok(overview.unclassifiedCategories.includes('SERVICE_FEE'));

    const base = { effectiveFrom: today, economicActivity: 'Préstamos y financiamiento', sector: 'FINANCIAL_NON_BANK',
      taxRegime: 'ORDINARY', fiscalIssuerMode: 'MIXED', itbisRegistered: true, fiscalYearEndMonth: 12,
      changeReason: 'Alta del perfil tributario.' };
    const first = await call(() => fiscal.publishTaxProfile(owner(base))) as any;
    assert.equal(first.version, 1);
    assert.equal(first.incomeTaxForm, 'IR2');
    assert.equal(first.ir2StatementProfile, null, 'El perfil A1/B1 o A2/B2 no se decide solo.');
    assert.equal(first.taxpayerId, taxpayerId);
    const second = await call(() => fiscal.publishTaxProfile(owner({ ...base, ir2StatementProfile: 'A1_B1',
      changeReason: 'La empresa elige los anexos A1/B1.' }))) as any;
    assert.equal(second.version, 2);
    const history = (await q(`SELECT version, status FROM fiscal_tax_profiles WHERE tenant_id=$1 ORDER BY version`, [f.tenantId])).rows;
    assert.deepEqual(history, [{ version: 1, status: 'SUPERSEDED' }, { version: 2, status: 'ACTIVE' }]);
    await rejects(q(`UPDATE fiscal_tax_profiles SET economic_activity='Otra' WHERE tenant_id=$1 AND version=2`, [f.tenantId]),
      'FISCAL_CONFIGURATION_IMMUTABLE');
    await rejects(q(`INSERT INTO fiscal_tax_profiles (tenant_id, version, effective_from, taxpayer_kind, taxpayer_id_type,
        taxpayer_id, legal_name, economic_activity, sector, tax_regime, income_tax_form, fiscal_issuer_mode,
        itbis_registered, consumer_id_threshold, fiscal_year_end_month, change_reason, created_by)
      VALUES ($1,3,$2,'COMPANY','RNC',$3,'Otra SRL','x','OTHER','ORDINARY','IR2','NCF',true,0,12,'prueba',$4)`,
      [f.tenantId, today, rnc('13245678'), f.ownerId]), 'FISCAL_IDENTITY_MISMATCH');
    // Un tenant sin identidad declarada no configura su fiscalidad.
    await assert.rejects(withBranch(g, () => fiscal.publishTaxProfile({ ...owner(base), auth: {
      tenantId: g.tenantId, userId: g.ownerId, role: 'OWNER', permissions: ['*'] }, branchContext: g.branchContext } as any)),
      (error: any) => error.code === 'FISCAL_IDENTITY_NOT_DECLARED');
  });

  await t.test('2. secuencias autorizadas sin solapes ni retrocesos', async () => {
    for (const [documentType, rangeTo] of [['B02', 100], ['E32', 100], ['B04', 10], ['B01', 5], ['B11', 10]] as const) {
      await call(() => fiscal.createSequence(owner({ documentType, rangeFrom: 1, rangeTo,
        authorizationReference: `DGII-${documentType}-2026` })));
    }
    await rejects(call(() => fiscal.createSequence(owner({ documentType: 'B02', rangeFrom: 50, rangeTo: 150,
      authorizationReference: 'DGII-B02-DUP' }))), 'FISCAL_SEQUENCE_OVERLAP');
    await rejects(q(`UPDATE fiscal_ncf_sequences SET range_to=1000 WHERE tenant_id=$1 AND document_type='B02'`, [f.tenantId]),
      'FISCAL_SEQUENCE_IMMUTABLE');
  });

  let loanA: string;
  let paymentA: string;
  let documentA: any;
  await t.test('3. comprobante de un cobro: interés exento, comisión gravada, ITBIS cobrado', async () => {
    ({ loanId: loanA } = await seedLoan([
      { description: 'Comisión por servicio', amount: 100, category: 'SERVICE_FEE' },
      { description: 'ITBIS de la comisión', amount: 18, category: 'TAX' }
    ]));
    const installment = await firstInstallment(loanA);
    paymentA = await pay(loanA, Number(installment.total));
    const key = randomUUID();
    // La comisión no tiene tratamiento: no se asume el del interés.
    await rejects(call(() => fiscal.issuePaymentDocument(owner({ documentType: 'B02', idempotencyKey: key },
      { paymentId: paymentA }))), 'FISCAL_CHARGE_UNCLASSIFIED');
    await call(() => fiscal.publishChargeRule(owner({ chargeCategory: 'SERVICE_FEE', taxCode: 'ITBIS_18',
      itemKind: 'SERVICES', incomeType: '01', changeReason: 'La comisión por servicio está gravada.' })));
    // Factura de crédito fiscal exige cliente identificado.
    await rejects(call(() => fiscal.issuePaymentDocument(owner({ documentType: 'B01', idempotencyKey: randomUUID() },
      { paymentId: paymentA }))), 'FISCAL_COUNTERPARTY_REQUIRED');

    documentA = await call(() => fiscal.issuePaymentDocument(owner({ documentType: 'B02', idempotencyKey: key },
      { paymentId: paymentA })));
    assert.equal(documentA.ncf, 'B0200000001');
    assert.equal(documentA.direction, 'ISSUED');
    assert.equal(documentA.ecfStatus, 'NOT_APPLICABLE');
    const charges = cents(installment.total) - cents(installment.principal) - cents(installment.interest);
    const fee = Math.round(charges * 100 / 118);
    assert.deepEqual(documentA.lines.map((line: any) => [line.chargeCategory, line.treatment, line.taxCode,
      cents(line.baseAmount), cents(line.itbisAmount)]), [
      ['INTEREST', 'EXEMPT', 'FINANCIAL_INTEREST_EXEMPT_ITBIS', cents(installment.interest), 0],
      ['SERVICE_FEE', 'TAXABLE', 'ITBIS_18', fee, charges - fee]
    ]);
    assert.equal(cents(documentA.exemptAmount), cents(installment.interest));
    assert.equal(cents(documentA.subtotal) + cents(documentA.itbisAmount),
      cents(installment.total) - cents(installment.principal), 'El comprobante nunca incluye capital.');
    const entry = (await q(`SELECT id FROM accounting_journal_entries WHERE tenant_id=$1 AND source_type='payment'
                              AND source_id=$2 AND reversal_of_entry_id IS NULL`, [f.tenantId, paymentA])).rows[0];
    assert.equal(documentA.journalEntryId, entry.id, 'Ligado al asiento del cobro.');
    assert.equal(documentA.incomeType, '02', 'El concepto mayor (interés) define el tipo de ingreso.');

    const replay = await call(() => fiscal.issuePaymentDocument(owner({ documentType: 'B02', idempotencyKey: key },
      { paymentId: paymentA }))) as any;
    assert.equal(replay.id, documentA.id);
    assert.equal(replay.idempotentReplay, true);
    await rejects(call(() => fiscal.issuePaymentDocument(owner({ documentType: 'B02', idempotencyKey: randomUUID() },
      { paymentId: paymentA }))), 'FISCAL_SOURCE_ALREADY_DOCUMENTED');
    // La base rechaza un comprobante que no cuadra con su cobro, aunque se escriba a mano.
    await rejects(withTenant(f.tenantId, async (client) => {
      const taken = (await client.query(`SELECT * FROM fiscal_take_ncf_142($1,'B02',$2)`, [f.tenantId, today])).rows[0];
      const code = (await client.query(`SELECT id FROM fiscal_tax_codes WHERE tenant_id=$1 AND code='ITBIS_EXEMPT' AND status='ACTIVE'`,
        [f.tenantId])).rows[0].id;
      await client.query(`UPDATE fiscal_documents SET status='VOIDED', void_reason_code='04', void_reason='prueba',
        void_date=$3, voided_at=now(), voided_by=$4 WHERE tenant_id=$1 AND id=$2`, [f.tenantId, documentA.id, today, f.ownerId]);
      const doc = (await client.query(`INSERT INTO fiscal_documents (tenant_id, branch_id, direction, document_type,
          document_kind, ncf, sequence_id, issue_date, currency, counterparty_id_type, payment_method, services_amount,
          exempt_amount, ecf_status, source_type, source_id, journal_entry_id, idempotency_key, created_by)
        VALUES ($1,$2,'ISSUED','B02','CONSUMER',$3,$4,$5,'DOP','NONE','BANK',1,1,'NOT_APPLICABLE','payment',$6,$7,$8,$9)
        RETURNING id`, [f.tenantId, f.branchId, taken.ncf, taken.sequence_id, today, paymentA, entry.id, randomUUID(), f.ownerId])).rows[0].id;
      await client.query(`INSERT INTO fiscal_document_lines (tenant_id, document_id, line_number, description, item_kind,
          tax_code_id, treatment, rate, base_amount) VALUES ($1,$2,1,'x','SERVICES',$3,'EXEMPT',0,1)`, [f.tenantId, doc, code]);
    }), 'FISCAL_SOURCE_AMOUNT_MISMATCH');
    assert.equal((await q(`SELECT status FROM fiscal_documents WHERE id=$1`, [documentA.id])).rows[0].status, 'VALID',
      'El intento fallido no dejó nada.');
  });

  await t.test('4. concurrencia: números distintos y un solo comprobante por cobro', async () => {
    const { loanId } = await seedLoan([]);
    const installment = await firstInstallment(loanId);
    const p1 = await pay(loanId, Number(installment.total));
    const p2 = await pay(loanId, Number(installment.total));
    const [d1, d2] = await Promise.all([p1, p2].map((paymentId) => call(() => fiscal.issuePaymentDocument(
      owner({ documentType: 'E32', idempotencyKey: randomUUID() }, { paymentId }))))) as any[];
    assert.notEqual(d1.ncf, d2.ncf);
    assert.deepEqual([d1.ncf, d2.ncf].sort(), ['E320000000001', 'E320000000002']);
    assert.equal(d1.ecfStatus, 'NOT_SENT', 'e-CF preparado; sin firma ni transmisión.');
    const { loanId: loanC } = await seedLoan([]);
    const p3 = await pay(loanC, Number((await firstInstallment(loanC)).total));
    const results = await Promise.allSettled([1, 2].map(() => call(() => fiscal.issuePaymentDocument(
      owner({ documentType: 'B02', idempotencyKey: randomUUID() }, { paymentId: p3 })))));
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    const live = (await q(`SELECT count(*)::int AS n FROM fiscal_documents WHERE tenant_id=$1 AND source_id=$2 AND status='VALID'`,
      [f.tenantId, p3])).rows[0].n;
    assert.equal(live, 1);
  });

  let paymentB: string;
  let documentB: any;
  await t.test('5. cobro anulado: el 607 lo detecta; el comprobante se anula y va al 608', async () => {
    const installment = await firstInstallment(loanA);
    paymentB = await pay(loanA, Number(installment.total));
    documentB = await call(() => fiscal.issuePaymentDocument(owner({ documentType: 'B02', idempotencyKey: randomUUID() },
      { paymentId: paymentB })));
    const voided = await invoke(postPaymentVoid, handlerRequest({ reason: 'Transferencia devuelta' }, { id: paymentB }));
    assert.ok([200, 201].includes(voided.status), JSON.stringify(voided.body));
    const sales = await call(() => fiscal.salesReconciliation(owner({}, {}, { period }))) as any;
    assert.deepEqual(sales.documentsWithVoidedSource.map((row: any) => row.ncf), [documentB.ncf]);
    const preview = await call(() => fiscal.previewReport(owner({}, { report: '607' }, { period }))) as any;
    assert.ok(preview.validation.issues.some((issue: any) => issue.code === 'SOURCE_VOIDED' && issue.ncf === documentB.ncf));
    await rejects(call(() => fiscal.createExport(owner({ period }, { report: '607' }))), 'FISCAL_REPORT_INVALID');
    await call(() => fiscal.voidDocument(owner({ voidDate: today, voidReasonCode: '05', reason: 'Cobro anulado' },
      { documentId: documentB.id })));
    await rejects(call(() => fiscal.voidDocument(owner({ voidDate: today, voidReasonCode: '05', reason: 'Otra vez' },
      { documentId: documentB.id }))), 'FISCAL_DOCUMENT_ALREADY_VOIDED');
    const sequence = (await q(`SELECT id FROM fiscal_ncf_sequences WHERE tenant_id=$1 AND document_type='B02'`, [f.tenantId])).rows[0].id;
    const skipped = await call(() => fiscal.voidNextNumber(owner({ voidDate: today, voidReasonCode: '03', reason: 'Impresión dañada' },
      { sequenceId: sequence }))) as any;
    const report608 = await call(() => fiscal.previewReport(owner({}, { report: '608' }, { period }))) as any;
    assert.deepEqual(report608.rows.map((row: string[]) => [row[0], row[2]]).sort(),
      [[documentB.ncf, '05'], [skipped.ncf, '03']].sort());
    assert.equal(report608.validation.errorCount, 0);
    const after = await call(() => fiscal.salesReconciliation(owner({}, {}, { period }))) as any;
    assert.equal(after.documentsWithVoidedSource.length, 0);
    // El número anulado no se reutiliza y la secuencia no retrocede.
    const next = (await q(`SELECT next_number::int AS n FROM fiscal_ncf_sequences WHERE id=$1`, [sequence])).rows[0].n;
    assert.ok(next > Number(skipped.ncf.slice(3)));
    await rejects(q(`UPDATE fiscal_ncf_sequences SET next_number=next_number-1 WHERE id=$1`, [sequence]),
      'FISCAL_SEQUENCE_IMMUTABLE');
  });

  let expenseId: string;
  await t.test('6. gasto con comprobante del proveedor (606) y retenciones', async () => {
    const date = today;
    const expense = await call(async () => operations.createExpense(owner({ branchId: f.branchId, businessDate: date,
      currency: 'DOP', description: 'Honorarios de auditoría', expenseAccountId: await account('5300'),
      taxAccountId: await account('1400'), withholdingAccountId: await account('2210'),
      payableAccountId: await account('2100'), baseAmount: '1000.00', taxAmount: '180.00', withholdingAmount: '154.00',
      idempotencyKey: randomUUID() }))) as any;
    expenseId = expense.id;
    const purchasesBefore = await call(() => fiscal.purchasesReconciliation(owner({}, {}, { period }))) as any;
    assert.deepEqual(purchasesBefore.expensesWithoutDocument.map((row: any) => row.expenseId), [expenseId]);
    const supplier = rnc('10100310');
    const body = { branchId: f.branchId, documentType: 'B01', ncf: 'B0100004567', issueDate: date,
      counterparty: { idType: 'RNC', taxId: supplier, name: 'Auditores SRL' }, expenseType: '02', paymentMethod: 'BANK',
      paymentDate: date, itbisWithheld: '54.00', isrWithheld: '100.00', isrWithholdingType: '02',
      operationalExpenseId: expenseId,
      lines: [{ description: 'Auditoría', itemKind: 'SERVICES', taxCode: 'ITBIS_18', baseAmount: '1000.00', itbisAmount: '180.00' }],
      idempotencyKey: randomUUID() };
    await rejects(call(() => fiscal.recordReceivedDocument(owner({ ...body, idempotencyKey: randomUUID(),
      lines: [{ ...body.lines[0], itbisAmount: '170.00' }] }))), 'FISCAL_SOURCE_AMOUNT_MISMATCH');
    const received = await call(() => fiscal.recordReceivedDocument(owner(body))) as any;
    assert.equal(received.direction, 'RECEIVED');
    assert.equal(received.sourceType, 'operational_expense');
    assert.ok(received.journalEntryId);
    await assert.rejects(call(() => fiscal.recordReceivedDocument(owner({ ...body, operationalExpenseId: null,
      idempotencyKey: randomUUID() }))), 'El mismo NCF del mismo proveedor no se registra dos veces.');
    const purchases = await call(() => fiscal.purchasesReconciliation(owner({}, {}, { period }))) as any;
    assert.equal(purchases.summary.expensesWithoutDocument, 0);
    assert.equal(purchases.expenseDifference, '0.00');
    assert.equal(purchases.summary.reconciled, true);
    const report606 = await call(() => fiscal.previewReport(owner({}, { report: '606' }, { period }))) as any;
    assert.equal(report606.validation.errorCount, 0, JSON.stringify(report606.validation));
    const row = report606.rows.find((item: string[]) => item[3] === 'B0100004567');
    assert.deepEqual([row[0], row[1], row[2], row[9], row[10], row[11], row[16], row[17], row[22]],
      [supplier, '1', '02', '1000.00', '180.00', '54.00', '02', '100.00', '02']);
  });

  await t.test('7. ITBIS de los documentos contra las cuentas mapeadas del mayor', async () => {
    const unmapped = await call(() => fiscal.itbisReconciliation(owner({}, {}, { period }))) as any;
    assert.ok(unmapped.summary.unmapped > 0, 'Sin mapeo no hay conciliación: se informa.');
    for (const [purpose, code] of [['ITBIS_OUTPUT', '2200'], ['ITBIS_INPUT', '1400'], ['ITBIS_WITHHELD_BY_US', '2210']]) {
      await call(async () => fiscal.addTaxAccount(owner({ purpose, accountId: await account(code!) })));
    }
    await rejects(call(async () => fiscal.addTaxAccount(owner({ purpose: 'ITBIS_INPUT', accountId: await account('2200') }))),
      'FISCAL_TAX_ACCOUNT_INVALID');
    const result = await call(() => fiscal.itbisReconciliation(owner({}, {}, { period }))) as any;
    const byPurpose = Object.fromEntries(result.rows.map((row: any) => [row.purpose, row]));
    assert.equal(byPurpose.ITBIS_INPUT.fiscalAmount, '180.00');
    assert.equal(byPurpose.ITBIS_INPUT.difference, '0.00');
    // El gasto lleva ITBIS e ISR retenidos a la misma cuenta 2210: la diferencia es el ISR y queda a la vista.
    assert.equal(byPurpose.ITBIS_WITHHELD_BY_US.fiscalAmount, '54.00');
    assert.equal(byPurpose.ITBIS_WITHHELD_BY_US.ledgerAmount, '154.00');
    assert.equal(byPurpose.ITBIS_WITHHELD_BY_US.difference, '-100.00');
    assert.equal(byPurpose.ITBIS_OUTPUT.fiscalAmount, documentA.itbisAmount);
    // El cargo completo cayó en la primera cuota: lo reconocido en el mayor y lo facturado coinciden.
    assert.equal(byPurpose.ITBIS_OUTPUT.ledgerAmount, '18.00');
    assert.equal(byPurpose.ITBIS_OUTPUT.difference, '0.00');
  });

  await t.test('8. 607 contra cobros e ingresos del mayor', async () => {
    const sales = await call(() => fiscal.salesReconciliation(owner({}, {}, { period }))) as any;
    assert.equal(sales.paymentsWithoutDocument.length, 0);
    const row = sales.documents.find((item: any) => item.ncf === documentA.ncf);
    assert.equal(row.difference, '0.00', 'Lo facturado = lo acreditado fuera del capital en su asiento.');
    assert.equal(sales.summary.reconciled, true, JSON.stringify(sales.summary));
    const interest = sales.categories.find((item: any) => item.category === 'INTEREST');
    assert.equal(interest.treatment, 'EXEMPT');
  });

  await t.test('9. exportación con huella, presentación y bloqueo del período', async () => {
    const exported = await call(() => fiscal.createExport(owner({ period }, { report: '607' }))) as any;
    assert.equal(exported.validation.errorCount, 0);
    const file = await call(() => fiscal.exportContent(owner({}, { exportId: exported.id }))) as any;
    assert.ok(file.content.startsWith(`607|${taxpayerId}|${period}|`));
    assert.equal(createHash('sha256').update(file.content, 'utf8').digest('hex'), file.contentSha256);
    assert.equal(file.fileName, `DGII_F_607_${taxpayerId}_${period}_v1.txt`);
    await rejects(q(`UPDATE fiscal_report_exports SET content='x' WHERE id=$1`, [exported.id]), 'FISCAL_REPORT_IMMUTABLE');
    const again = await call(() => fiscal.createExport(owner({ period }, { report: '607' }))) as any;
    assert.equal(again.version, 2);
    await rejects(call(() => fiscal.fileExport(owner({ filingReference: 'ACUSE-1' }, { exportId: exported.id }))),
      'FISCAL_REPORT_NOT_FILEABLE');
    await call(() => fiscal.fileExport(owner({ filingReference: 'ACUSE-607-001' }, { exportId: again.id })));
    await rejects(call(() => fiscal.createExport(owner({ period }, { report: '607' }))), 'FISCAL_PERIOD_FILED');
    // Un comprobante nuevo no entra a un 607 presentado.
    const { loanId } = await seedLoan([]);
    const paymentId = await pay(loanId, Number((await firstInstallment(loanId)).total));
    await rejects(call(() => fiscal.issuePaymentDocument(owner({ documentType: 'B02', idempotencyKey: randomUUID() },
      { paymentId }))), 'FISCAL_PERIOD_FILED');
  });

  await t.test('10. IR-2: mapeo mayor → anexo, ajustes fuera del mayor y conciliación', async () => {
    const lines: Record<string, string> = {};
    for (const [annex, lineCode, section] of [['A1', 'A1-ACT', 'ASSET'], ['A1', 'A1-PAS', 'LIABILITY'],
      ['A1', 'A1-PAT', 'EQUITY'], ['B1', 'B1-ING', 'INCOME'], ['B1', 'B1-GAS', 'EXPENSE']]) {
      const created = await call(() => fiscal.createIr2Line(owner({ fiscalYear: year, statementProfile: 'A1_B1', annex,
        lineCode, description: `Línea ${lineCode}`, section }))) as any;
      lines[section!] = created.id;
    }
    const before = await call(() => fiscal.ir2Report(owner({}, {}, { year }))) as any;
    assert.equal(before.statementProfile, 'A1_B1');
    assert.ok(before.validation.issues.some((issue: any) => issue.code === 'IR2_ACCOUNT_UNMAPPED'));
    const accounts = before.unmapped as Array<{ accountId: string }>;
    const types = (await q(`SELECT id, account_type FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND id = ANY($2::uuid[])`,
      [f.tenantId, accounts.map((row) => row.accountId)])).rows;
    const asset = types.find((row: any) => row.account_type === 'ASSET');
    await rejects(call(() => fiscal.mapIr2Account(owner({ fiscalYear: year, statementProfile: 'A1_B1',
      accountId: asset.id, ir2LineId: lines.INCOME }))), 'FISCAL_IR2_MAPPING_INVALID');
    for (const row of types) {
      await call(() => fiscal.mapIr2Account(owner({ fiscalYear: year, statementProfile: 'A1_B1', accountId: row.id,
        ir2LineId: lines[row.account_type] })));
    }
    const mapped = await call(() => fiscal.ir2Report(owner({}, {}, { year }))) as any;
    assert.equal(mapped.unmapped.length, 0);
    assert.equal(mapped.balanceCheck, '0.00', 'Activo = pasivo + patrimonio + resultado.');
    assert.equal(mapped.bookResult, mapped.ledgerResult);

    // Ajustes: ninguno toca el mayor.
    const entriesBefore = (await q(`SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1`, [f.tenantId])).rows[0].n;
    await call(async () => fiscal.publishNondeductibleRule(owner({ accountId: await account('5300'), percent: '50',
      reason: 'Gasto sin comprobante válido para deducción parcial.', fromFiscalYear: year, changeReason: 'Política fiscal.' })));
    await call(() => fiscal.createDepreciation(owner({ fiscalYear: year, assetReference: 'VEH-01',
      assetDescription: 'Vehículo', dgiiCategory: 2, bookDepreciation: '300.00', fiscalDepreciation: '200.00' })));
    await call(() => fiscal.createAdjustment(owner({ fiscalYear: year, kind: 'EXEMPT_INCOME', direction: 'NEGATIVE',
      amount: '50.00', ir2LineId: lines.INCOME, description: 'Ingreso exento de ISR.', idempotencyKey: randomUUID() })));
    const adjusted = await call(() => fiscal.ir2Report(owner({}, {}, { year }))) as any;
    assert.equal(adjusted.positiveAdjustments, '600.00', '50 % de 1000 no deducible + 100 de depreciación.');
    assert.equal(adjusted.negativeAdjustments, '50.00');
    assert.equal(cents(adjusted.taxableIncome), cents(adjusted.bookResult) + 60000 - 5000);
    const expenseLine = adjusted.rows.find((row: any) => row.section === 'EXPENSE');
    assert.equal(cents(expenseLine.fiscalAmount), cents(expenseLine.bookAmount) - 50000,
      'El gasto fiscal excluye la porción no deducible.');
    assert.equal((await q(`SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1`, [f.tenantId])).rows[0].n,
      entriesBefore, 'La capa fiscal no escribe en el mayor.');
    const reconciliation = await call(() => fiscal.ir2Reconciliation(owner({}, {}, { year }))) as any;
    assert.equal(reconciliation.summary.reconciled, true, JSON.stringify(reconciliation.sections));

    const exported = await call(() => fiscal.createExport(owner({ period: String(year) }, { report: 'IR2' }))) as any;
    await call(() => fiscal.fileExport(owner({ filingReference: 'ACUSE-IR2' }, { exportId: exported.id })));
    await rejects(call(() => fiscal.createAdjustment(owner({ fiscalYear: year, kind: 'OTHER', direction: 'POSITIVE',
      amount: '1.00', description: 'Tarde.', idempotencyKey: randomUUID() }))), 'FISCAL_PERIOD_FILED');
    await rejects(call(async () => fiscal.mapIr2Account(owner({ fiscalYear: year, statementProfile: 'A1_B1',
      accountId: asset.id, ir2LineId: lines.ASSET }))), 'FISCAL_PERIOD_FILED');
  });

  await t.test('11. inmutabilidad y aislamiento por empresa', async () => {
    await rejects(q(`UPDATE fiscal_documents SET exempt_amount=1 WHERE id=$1`, [documentA.id]), 'FISCAL_DOCUMENT_IMMUTABLE');
    await rejects(q(`DELETE FROM fiscal_documents WHERE id=$1`, [documentA.id]), 'FISCAL_DOCUMENT_IMMUTABLE');
    await rejects(q(`UPDATE fiscal_document_lines SET base_amount=1 WHERE document_id=$1`, [documentA.id]), 'FISCAL_DOCUMENT_IMMUTABLE');
    await rejects(q(`UPDATE fiscal_document_types SET name='x' WHERE code='B01'`), 'FISCAL_DOCUMENT_TYPE_IMMUTABLE');
    const visible = await withTenant(g.tenantId, async (client) =>
      (await client.query(`SELECT count(*)::int AS n FROM fiscal_documents`)).rows[0].n);
    assert.equal(visible, 0, 'Otra empresa no ve los comprobantes.');
    // Una sucursal sin vista consolidada no consulta formatos de la empresa.
    const branchOnly = owner({}, { report: '607' }, { period }) as any;
    branchOnly.branchContext = { ...f.branchContext, canViewAll: false, mode: 'BRANCH', branchId: f.branchId };
    await rejects(call(() => fiscal.previewReport(branchOnly)), 'FISCAL_COMPANY_SCOPE_REQUIRED');
  });
});
