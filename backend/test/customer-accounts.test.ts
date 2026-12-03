import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import express from 'express';
import { accountsRouter } from '../src/modules/accounts/accounts.routes.js';
import { commercialAccess } from '../src/modules/accounts/account-gates.js';
import {
  PRODUCT_TYPE_NUMBERING, complianceProfileSchema, diligenceSatisfies,
  productCreateSchema, productVersionSchema, requestFingerprint, terminologySchema
} from '../src/modules/accounts/accounts.rules.js';
import { LEDGER_STATE, amountText, fingerprint, holdCreateSchema, movementListSchema } from '../src/modules/accounts/account-ledger.rules.js';
import { DEFAULT_TENANT_ROLES, OWNER_ONLY_GRANT_PERMISSIONS, PERMISSION_KEYS } from '../src/core/security/permissions.js';
import { modules } from '../src/modules/numbering/numbering.rules.js';
import type { EffectiveEntitlements } from '../src/shared/entitlements.contract.js';

/** Cuentas de Clientes, fase 1 (160): contrato, llaves y ausencia de dinero. */

const ACCOUNT_PERMISSIONS = ['accounts.view', 'accounts.open', 'accounts.approve', 'accounts.manage',
  'accounts.products.manage', 'accounts.holds.manage', 'accounts.deposits.create',
  'accounts.withdrawals.request', 'accounts.withdrawals.execute', 'accounts.withdrawals.approve', 'accounts.withdrawals.reject',
  'accounts.statements.issue', 'accounts.transfers.create', 'accounts.transfers.execute', 'accounts.transfers.approve',
  'clients.compliance.view', 'clients.compliance.edit', 'clients.compliance.review'];

test('cuentas: permisos nuevos existen y ningún rol del sistema los recibe por defecto', () => {
  for (const permission of ACCOUNT_PERMISSIONS) {
    assert.ok((PERMISSION_KEYS as readonly string[]).includes(permission), permission);
    assert.ok((OWNER_ONLY_GRANT_PERMISSIONS as readonly string[]).includes(permission), permission);
  }
  for (const role of DEFAULT_TENANT_ROLES) {
    if (role.isOwner) continue;
    for (const permission of ACCOUNT_PERMISSIONS) {
      assert.equal((role.permissions as readonly string[]).includes(permission), false, `${role.code} ${permission}`);
    }
  }
});

test('cuentas existentes: la vigencia de suscripción no sustituye la licencia Enterprise de nuevas operaciones', () => {
  for (const source of ['ON_PREMISES','DEVELOPMENT_SIMULATION','ALGOBACK_SUBSCRIPTION','REGISTRATION_TRIAL','LOCAL_LEGACY','LEGACY_BACKEND_PROJECTION'] as const) {
    for (const planCode of ['ESSENTIAL','PROFESSIONAL','ADVANCED','ENTERPRISE']) for (const clients of [0,100,500,1000,null]) {
      assert.deepEqual(commercialAccess({ source, planCode, canWrite:true, limits:{clients} } as EffectiveEntitlements, 'RETURN'),{available:true,reason:null});
    }
  }
  assert.deepEqual(commercialAccess({source:'UNAVAILABLE'} as EffectiveEntitlements),{available:false,reason:'ENTITLEMENT_UNAVAILABLE'});
  assert.equal(commercialAccess({source:'ALGOBACK_SUBSCRIPTION',canWrite:false,limits:{clients:500}} as EffectiveEntitlements).available,false);
});

test('cuentas: cada familia tiene su numeración independiente sin tocar CJ/EG/PRE/REC', () => {
  assert.deepEqual(PRODUCT_TYPE_NUMBERING, { SAVINGS_DEMAND: 'ACCOUNT_SAVINGS', CUSTOMER_BALANCE: 'ACCOUNT_BALANCE',
    CURRENT_ACCOUNT: 'ACCOUNT_CURRENT', TERM_DEPOSIT: 'ACCOUNT_TERM', INTERNAL_ACCOUNT: 'ACCOUNT_INTERNAL' });
  const templates = Object.fromEntries(Object.entries(modules).map(([key, spec]) => [key, spec.template]));
  assert.equal(templates.ACCOUNT_SAVINGS, 'AHO-{YYYY}-{SEQ:6}');
  assert.equal(templates.ACCOUNT_BALANCE, 'SAF-{YYYY}-{SEQ:6}');
  assert.equal(templates.ACCOUNT_CURRENT, 'CTE-{SEQ:8}');
  assert.equal(templates.ACCOUNT_TERM, 'DPF-{YYYY}-{SEQ:6}');
  assert.equal(templates.ACCOUNT_INTERNAL, 'INT-{SEQ:6}');
  assert.equal(templates.LOANS, 'PRE-{YYYY}-{SEQ:6}');
  assert.equal(templates.RECEIPTS, 'REC-{YYYY}-{SEQ:6}');
  assert.equal(templates.ACCOUNT_STMT, 'EDC-{YYYY}-{SEQ:6}');
  assert.equal(modules.ACCOUNT_STMT.table, 'customer_account_statements');
  for (const key of Object.keys(modules)) assert.ok(key.length <= 16, `${key} cabe en varchar(16)`);
  for (const key of Object.values(PRODUCT_TYPE_NUMBERING)) {
    assert.equal(modules[key].table, 'customer_accounts');
    assert.equal(modules[key].column, 'account_number');
  }
});

test('cuentas: productos restringen el tipo y no admiten parámetros monetarios activos', () => {
  const base = { name: 'Ahorro', changeReason: 'Configuración inicial' };
  assert.equal(productVersionSchema.parse(base).requiresOpeningApproval, true);
  assert.equal(productVersionSchema.parse(base).currency, 'DOP');
  assert.throws(() => productVersionSchema.parse({ ...base, currency: 'USD' }));
  assert.throws(() => productVersionSchema.parse({ ...base, interestRate: '5' }), /Unrecognized/);
  assert.throws(() => productVersionSchema.parse({ ...base, overdraftLimit: '100' }), /Unrecognized/);
  assert.throws(() => productVersionSchema.parse({ ...base, requiresAffiliation: true }), /afiliación/);
  assert.throws(() => productVersionSchema.parse({ ...base, affiliationType: 'MEMBER' }), /afiliación/);
  assert.throws(() => productCreateSchema.parse({ code: 'AHO', productType: 'LOAN', version: base }));
  assert.equal(productCreateSchema.parse({ code: 'aho-01', productType: 'SAVINGS_DEMAND', version: base }).code, 'AHO-01');
});

test('cuentas: cumplimiento exige diligencia reforzada para PEP o riesgo alto', () => {
  const profile = { nationality: 'do', residenceCountry: 'DO', pepStatus: 'NOT_PEP', economicActivity: 'Comercio',
    sourceOfFunds: 'SALARY', expectedMonthlyBand: 'UP_TO_25K', riskRating: 'LOW', dueDiligenceLevel: 'SIMPLIFIED',
    nextReviewOn: '2030-01-01' };
  assert.equal(complianceProfileSchema.parse(profile).nationality, 'DO');
  assert.throws(() => complianceProfileSchema.parse({ ...profile, pepStatus: 'PEP' }), /reforzada/);
  assert.throws(() => complianceProfileSchema.parse({ ...profile, riskRating: 'HIGH', dueDiligenceLevel: 'STANDARD' }), /reforzada/);
  assert.throws(() => complianceProfileSchema.parse({ ...profile, sourceOfFunds: 'OTHER' }), /origen/);
  assert.ok(complianceProfileSchema.parse({ ...profile, pepStatus: 'PEP_RELATED', dueDiligenceLevel: 'ENHANCED' }));
  assert.equal(diligenceSatisfies('ENHANCED', 'STANDARD'), true);
  assert.equal(diligenceSatisfies('SIMPLIFIED', 'STANDARD'), false);
  assert.equal(diligenceSatisfies('SIMPLIFIED', null), true);
});

test('cuentas: huella idempotente estable y nomenclatura sin marcado', () => {
  const input = { productId: randomUUID(), clientId: randomUUID(), reason: null, actorId: randomUUID() };
  assert.equal(requestFingerprint(input), requestFingerprint({ ...input }));
  assert.notEqual(requestFingerprint(input), requestFingerprint({ ...input, actorId: randomUUID() }));
  assert.notEqual(requestFingerprint(input), requestFingerprint({ ...input, reason: 'otra' }));
  assert.ok(terminologySchema.parse({ labels: { 'client.singular': 'Socio' } }));
  assert.throws(() => terminologySchema.parse({ labels: { 'client.singular': '<i>x</i>' } }), /marcado/);
  assert.throws(() => terminologySchema.parse({ labels: { 'loan.singular': 'Crédito' } }));
});

test('cuentas: las rutas monetarias y sus permisos incluyen la liquidación externa (226)', () => {
  assert.deepEqual(LEDGER_STATE, { balanceSource: 'SUBLEDGER', monetaryOperations: 'CASH_DEPOSITS_WITHDRAWALS_TRANSFERS_AND_LOAN_PAYMENTS' });
  const routeSource = readFileSync(new URL('../src/modules/accounts/accounts.routes.ts', import.meta.url), 'utf8');
  const declared = [...routeSource.matchAll(/accountsRouter\.(get|post|put|patch|delete)\('([^']+)'/g)]
    .map(match => [match[1]!, match[2]!] as const);
  assert.equal(declared.length, 201);
  assert.equal(new Set(declared.map(([method, path]) => `${method} ${path}`)).size, declared.length);
  assert.deepEqual(declared.filter(([, path]) => path === '/accounts/statements/:statementId/export'),
    [['get', '/accounts/statements/:statementId/export']]);
  assert.match(routeSource,
    /get\('\/accounts\/statements\/:statementId\/export', view, allowPermission\('reports\.view'\),\s*allowPermission\('reports\.export'\), scope\.statementId, controller\.statementExport\)/);
  assert.match(routeSource,
    /get\('\/accounts\/:accountId\/business-authorities', allowPermission\('accounts\.view'\), scope\.accountId, controller\.businessAuthorities\)/);
  // 189: depósitos por transferencia bancaria y cheque: registrar, confirmar (otra persona), rechazar, devolver y reversar.
  const bankRoutes = declared.filter(([, path]) => /bank-deposit/.test(path));
  assert.deepEqual(bankRoutes.map(([method, path]) => `${method} ${path}`).sort(), [
    'get /accounts/:accountId/bank-deposits', 'get /accounts/:accountId/bank-deposits/context', 'get /accounts/bank-deposit-reversals/pending',
    'get /accounts/bank-deposits/:bankDepositId', 'get /accounts/bank-deposits/:bankDepositId/voucher', 'get /accounts/bank-deposits/pending',
    'post /accounts/:accountId/bank-deposits', 'post /accounts/bank-deposit-reversals/:bankReversalId/approve',
    'post /accounts/bank-deposit-reversals/:bankReversalId/cancel', 'post /accounts/bank-deposit-reversals/:bankReversalId/reject',
    'post /accounts/bank-deposits/:bankDepositId/confirm', 'post /accounts/bank-deposits/:bankDepositId/reject',
    'post /accounts/bank-deposits/:bankDepositId/return', 'post /accounts/bank-deposits/:bankDepositId/reversals'].sort());
  assert.match(routeSource, /post\('\/accounts\/:accountId\/bank-deposits', allowPermission\('accounts\.deposits\.create'\)/);
  assert.match(routeSource, /const bankConfirm = allowPermission\('accounts\.deposits\.approve'\)/);
  assert.match(routeSource, /post\('\/accounts\/bank-deposits\/:bankDepositId\/confirm', bankConfirm,/);
  assert.match(routeSource, /post\('\/accounts\/bank-deposit-reversals\/:bankReversalId\/approve', allowPermission\('accounts\.reversals\.approve'\)/);
  // 188: comisión de mantenimiento (tarifas, historial, comprobante y devoluciones).
  assert.equal(declared.filter(([, path]) => /fee/.test(path)).length, 13);
  // 187: cierre con saldo en un paso (contexto, historial, pedir, consultar, completar y cancelar).
  assert.equal(declared.filter(([, path]) => /closing/.test(path)).length, 6);
  // Reporte de movimientos (2026-11-10): resumen y archivo del subledger por período; solo lectura.
  assert.deepEqual(declared.filter(([, path]) => path.startsWith('/accounts/movements/')),
    [['get', '/accounts/movements/summary'], ['get', '/accounts/movements/detail'], ['get', '/accounts/movements/export']]);
  assert.match(routeSource, /get\('\/accounts\/movements\/detail', view, controller\.accountMovementsDetail\)/);
  assert.match(routeSource, /get\('\/accounts\/movements\/export', view, allowPermission\('reports\.export'\), controller\.exportAccountMovements\)/);
  // Reporte de saldos (2026-11-09): dos consultas del mismo conjunto del listado; ninguna escribe ni mueve dinero.
  assert.deepEqual(declared.filter(([, path]) => path === '/accounts/summary' || path === '/accounts/export'),
    [['get', '/accounts/summary'], ['get', '/accounts/export']]);
  assert.match(routeSource, /get\('\/accounts\/summary', view, controller\.accountsSummary\)/);
  assert.match(routeSource, /get\('\/accounts\/export', view, allowPermission\('reports\.export'\), controller\.exportAccounts\)/);
  assert.deepEqual(declared.filter(([,path])=>path==='/clients/compliance-reviews'),[['get','/clients/compliance-reviews']]);
  //3D añade cuatro rutas administrativas/documentales,176 tres de representación y177 una de nombre documentado. Ninguna es una operación monetaria nueva.
  assert.deepEqual(declared.filter(([,path])=>/enablement/.test(path)).map(([method,path])=>`${method} ${path}`).sort(),[
    'get /accounts/enablement', 'get /accounts/enablement-documents/:documentId/content',
    'post /accounts/enablement-documents', 'post /accounts/enablement/:productType', 'post /accounts/enablement/operator-name',
    'post /accounts/enablement/institution', 'post /accounts/enablement/institution/:linkId/retract',
    'post /accounts/enablement/institution/:linkId/revoke'
  ].sort());
  assert.ok(declared.some(([method,path]) => method === 'get' && path === '/accounts/opening-context'));
  // 170: las únicas rutas de pagos son las de pagos de préstamos desde cuentas, con sus permisos.
  const loanPaymentRoutes = declared.filter(([, path]) => /loan-payments/.test(path));
  assert.deepEqual(loanPaymentRoutes.map(([method, path]) => `${method} ${path}`).sort(), [
    'get /accounts/:accountId/loan-payments', 'get /accounts/loan-payments/:loanPaymentId',
    'get /accounts/loan-payments/:loanPaymentId/reversal-voucher', 'get /accounts/loan-payments/:loanPaymentId/voucher',
    'get /accounts/loan-payments/context', 'get /accounts/loan-payments/pending', 'post /accounts/:accountId/loan-payments',
    'post /accounts/loan-payments/:loanPaymentId/approve', 'post /accounts/loan-payments/:loanPaymentId/cancel',
    'post /accounts/loan-payments/:loanPaymentId/reject'].sort());
  assert.match(routeSource, /post\('\/accounts\/:accountId\/loan-payments', allowPermission\('accounts\.loan-payments\.create'\)/);
  assert.match(routeSource, /post\('\/accounts\/loan-payments\/:loanPaymentId\/approve', allowPermission\('accounts\.loan-payments\.approve'\)/);
  // 171: débitos automáticos. Mandatos, configuración y consultas; ninguna ruta cobra:
  // el cobro lo ejecuta el worker con el motor de 170.
  assert.deepEqual(declared.filter(([,path])=>path.includes('/bank-documents/')).map(([method,path])=>`${method} ${path}`).sort(),[
    'get /accounts/bank-documents/:targetType/:targetId', 'post /accounts/bank-documents/:targetType/:targetId',
    'get /accounts/bank-documents/:targetType/:targetId/:documentId/content', 'post /accounts/bank-documents/:targetType/:targetId/:documentId/archive',
  ].sort());
  const autodebitRoutes = declared.filter(([, path]) => /autodebit/.test(path));
  assert.deepEqual(autodebitRoutes.map(([method, path]) => `${method} ${path}`).sort(), [
    'get /accounts/autodebit/alerts', 'get /accounts/autodebit/alerts/:alertId', 'post /accounts/autodebit/alerts/:alertId/acknowledge',
    'post /accounts/autodebit/alerts/:alertId/resolve',
    'get /accounts/autodebit/exceptions', 'get /accounts/autodebit/exceptions/:executionId',
    'post /accounts/autodebit/exceptions/:executionId/notes',
    'post /accounts/autodebit/exceptions/:executionId/retry',
    'get /accounts/autodebit/context', 'get /accounts/autodebit/executions', 'get /accounts/autodebit/mandates',
    'get /accounts/autodebit/mandates/:mandateId', 'get /accounts/autodebit/settings', 'post /accounts/autodebit/mandates',
    'post /accounts/autodebit/mandates/:mandateId/approve', 'post /accounts/autodebit/mandates/:mandateId/reactivate',
    'post /accounts/autodebit/mandates/:mandateId/reject', 'post /accounts/autodebit/mandates/:mandateId/revoke',
    'post /accounts/autodebit/mandates/:mandateId/suspend', 'put /accounts/autodebit/settings'].sort());
  assert.match(routeSource, /post\('\/accounts\/autodebit\/mandates', allowPermission\('accounts\.autodebit\.manage'\)/);
  assert.match(routeSource, /post\('\/accounts\/autodebit\/mandates\/:mandateId\/approve', allowPermission\('accounts\.autodebit\.approve'\)/);
  assert.match(routeSource, /put\('\/accounts\/autodebit\/settings', allowPermission\('accounts\.autodebit\.configure'\)/);
  // 172: las alertas se consultan con permiso de Cuentas y se reconocen o atienden con el de gestionar débitos.
  assert.match(routeSource, /get\('\/accounts\/autodebit\/alerts', view,/);
  assert.match(routeSource, /post\('\/accounts\/autodebit\/alerts\/:alertId\/acknowledge', allowPermission\('accounts\.autodebit\.manage'\)/);
  assert.match(routeSource, /post\('\/accounts\/autodebit\/alerts\/:alertId\/resolve', allowPermission\('accounts\.autodebit\.manage'\)/);
  // Excepciones: consulta con permiso de Cuentas; solo se registran observaciones, con el de gestionar débitos.
  // Ninguna ruta reintenta, cobra ni cambia el estado de una ejecución.
  assert.match(routeSource, /get\('\/accounts\/autodebit\/exceptions', view,/);
  assert.match(routeSource, /get\('\/accounts\/autodebit\/exceptions\/:executionId', view,/);
  assert.match(routeSource, /post\('\/accounts\/autodebit\/exceptions\/:executionId\/notes', allowPermission\('accounts\.autodebit\.manage'\)/);
  // 173: intereses de ahorro. Condiciones y reversos con aprobación de otra persona, consulta y liquidación
  // anticipada antes de cerrar; el devengo y la acreditación periódicos los hace solo el worker.
  const cashInterestRoutes = declared.filter(([, path]) => /interest-cash|external-cash/.test(path));
  assert.deepEqual(cashInterestRoutes.map(([method,path]) => `${method} ${path}`).sort(), [
    'get /accounts/interest-cash-queue',
    'get /accounts/products/:productId/interest-cash-rules',
    'post /accounts/products/:productId/interest-cash-rules',
    'post /accounts/products/:productId/interest-cash-rules/:operationId/decision',
    'get /accounts/:accountId/interest/external-cash',
    'get /accounts/:accountId/interest/external-cash/:operationId/receipt',
    'post /accounts/:accountId/interest/external-cash/:operationId/reserve',
    'post /accounts/:accountId/interest/external-cash/:operationId/cancel',
    'post /accounts/:accountId/interest/external-cash/:operationId/pay',
    'post /accounts/:accountId/interest/external-cash/:operationId/request-return',
    'post /accounts/:accountId/interest/external-cash/:operationId/approve-return',
    'post /accounts/:accountId/interest/external-cash/:operationId/return'
  ].sort());
  assert.match(routeSource, /const operateExternalCash = \[allowPermission\('cash\.movements\.create'\), allowPermission\('cash\.sessions\.operate'\)\]/);
  for (const action of ['pay','return']) {
    const scoped = routeSource.split(`/:operationId/${action}', view, ...operateExternalCash,`)[1];
    assert.match(scoped ?? '', /^\s*write\.account, requireAccountLicense,/);
  }
  const interestRoutes = declared.filter(([, path]) => /interest/.test(path) && !/interest-cash|external-cash/.test(path));
  assert.deepEqual(interestRoutes.map(([method, path]) => `${method} ${path}`).sort(), [
    'get /accounts/:accountId/interest', 'get /accounts/:accountId/interest/daily', 'get /accounts/interest-postings/:postingId/voucher',
    'get /accounts/interest-reversals/pending', 'get /accounts/interest-terms/pending', 'get /accounts/interest/reconciliation',
    'get /accounts/:accountId/interest/external-preparations/:preparationId/receipt',
    'get /accounts/interest/runs', 'get /accounts/products/:productId/interest-terms', 'post /accounts/:accountId/interest/settle',
    'post /accounts/interest-postings/:postingId/reversals', 'post /accounts/interest-reversals/:reversalId/approve',
    'post /accounts/interest-reversals/:reversalId/cancel', 'post /accounts/interest-reversals/:reversalId/reject',
    'post /accounts/interest-terms/:termsId/approve', 'post /accounts/interest-terms/:termsId/cancel',
    'post /accounts/interest-terms/:termsId/reject', 'post /accounts/products/:productId/interest-terms'].sort());
  assert.match(routeSource, /post\('\/accounts\/products\/:productId\/interest-terms', allowPermission\('accounts\.interest\.manage'\)/);
  assert.match(routeSource, /post\('\/accounts\/interest-terms\/:termsId\/approve', interestDecide,/);
  assert.match(routeSource, /const interestDecide = allowPermission\('accounts\.interest\.approve'\)/);
  assert.match(routeSource, /post\('\/accounts\/interest-postings\/:postingId\/reversals', allowPermission\('accounts\.interest\.reverse'\)/);
  assert.match(routeSource, /post\('\/accounts\/:accountId\/interest\/settle', allowPermission\('accounts\.interest\.manage'\)/);
  // 188: comisión de mantenimiento. Tarifas y devoluciones con aprobación de otra persona; ninguna ruta
  // cobra: el cobro mensual lo hace solo el worker.
  const feeRoutes = declared.filter(([, path]) => /fee/.test(path));
  assert.deepEqual(feeRoutes.map(([method, path]) => `${method} ${path}`).sort(), [
    'get /accounts/:accountId/fees', 'get /accounts/fee-charges/:chargeId/voucher', 'get /accounts/fee-refunds/pending',
    'get /accounts/fee-terms/pending', 'get /accounts/products/:productId/fee-terms', 'post /accounts/fee-charges/:chargeId/refunds',
    'post /accounts/fee-refunds/:refundId/approve', 'post /accounts/fee-refunds/:refundId/cancel', 'post /accounts/fee-refunds/:refundId/reject',
    'post /accounts/fee-terms/:termsId/approve', 'post /accounts/fee-terms/:termsId/cancel', 'post /accounts/fee-terms/:termsId/reject',
    'post /accounts/products/:productId/fee-terms'].sort());
  assert.match(routeSource, /post\('\/accounts\/products\/:productId\/fee-terms', allowPermission\('accounts\.fees\.manage'\)/);
  assert.match(routeSource, /const feeDecide = allowPermission\('accounts\.fees\.approve'\)/);
  assert.match(routeSource, /post\('\/accounts\/fee-terms\/:termsId\/approve', feeDecide,/);
  assert.match(routeSource, /post\('\/accounts\/fee-refunds\/:refundId\/approve', feeDecide,/);
  for (const [method, path] of declared.filter(([, path]) => !/loan-payments|autodebit|interest|fee/.test(path))) {
    assert.doesNotMatch(path, /payment|credit|debit|transaction|interest|fee/i, path);
    // Saldo, historial y conciliación (162) solo se consultan; ninguna ruta registra movimientos.
    if (/movement|balance|reconciliation|voucher/i.test(path)) assert.equal(method, 'get', `${method} ${path}`);
  }
  const writesDeposits = declared.filter(([method, path]) => method !== 'get' && /deposit/i.test(path) && !/bank-deposit/.test(path));
  assert.deepEqual(writesDeposits, [['post', '/accounts/:accountId/deposits']]);
  assert.match(routeSource, /post\('\/accounts\/:accountId\/deposits', allowPermission\('accounts\.deposits\.create'\)/);
  // 164: el retiro se solicita, decide, cancela y entrega con permisos separados.
  const writesWithdrawals = declared.filter(([method, path]) => method !== 'get' && /withdraw/i.test(path)).map(([, path]) => path);
  assert.deepEqual(writesWithdrawals, ['/accounts/withdrawals/:withdrawalId/approve', '/accounts/withdrawals/:withdrawalId/reject',
    '/accounts/withdrawals/:withdrawalId/cancel', '/accounts/withdrawals/:withdrawalId/execute', '/accounts/:accountId/withdrawals']);
  for (const [path, permission] of [['/accounts/:accountId/withdrawals', 'request'], ['/accounts/withdrawals/:withdrawalId/approve', 'approve'],
    ['/accounts/withdrawals/:withdrawalId/reject', 'reject'], ['/accounts/withdrawals/:withdrawalId/execute', 'execute']] as const) {
    assert.match(routeSource, new RegExp(`post\\('${path.replace(/\//g, '\\/')}', allowPermission\\('accounts\\.withdrawals\\.${permission}'\\)`), path);
  }
  const directory = new URL('../src/modules/accounts/', import.meta.url);
  const source = readdirSync(directory).filter(name => name.endsWith('.ts'))
    .map(name => readFileSync(new URL(name, directory), 'utf8')).join('\n')
    + readFileSync(new URL('../src/modules/customers/client-compliance.service.ts', import.meta.url), 'utf8');
  // Cuentas no escribe pagos, caja, préstamos ni contabilidad: Caja y
  // Contabilidad registran sus hechos con sus propios servicios.
  const writes = [...source.matchAll(/(?:INSERT\s+INTO|UPDATE)\s+(?!SET\b|OF\b|SKIP\b|NOWAIT\b)([a-z_][a-z_0-9]*)/gi)].map(match => match[1]!.toLowerCase());
  //177 permite únicamente la revisión de identidad legal; conserva la prohibición de DML monetario directo.
  const allowed = new Set(['bank_operation_documents','bank_statement_imports','bank_statement_credits','bank_statement_import_credits','bank_statement_deposit_matches', 'customer_account_autodebit_manual_retries','tenant_operator_versions','account_type_declarations', 'account_enablement_documents', 'stored_files', 'account_institution_links',
    'account_products', 'account_product_versions', 'customer_accounts', 'customer_account_parties',
    'customer_account_status_events', 'tenant_terminology', 'party_affiliations', 'client_compliance_profiles',
    'client_compliance_reviews', 'customer_account_holds', 'customer_account_movements', 'customer_account_deposits',
    'customer_account_operations', 'customer_account_operation_vouchers', 'customer_account_vouchers', 'customer_account_withdrawals', 'customer_account_closings', 'customer_account_withdrawal_vouchers',
    'customer_account_statements', 'customer_account_transfers', 'customer_account_transfer_reversals',
    'customer_account_transfer_vouchers', 'customer_account_loan_payments', 'customer_account_loan_payment_vouchers',
    'customer_account_autodebit_settings', 'customer_account_autodebit_mandates', 'customer_account_autodebit_executions',
    'customer_account_autodebit_attempts', 'customer_account_autodebit_alerts', 'account_product_interest_terms',
    'customer_account_interest_accruals', 'customer_account_interest_postings', 'customer_account_interest_reversals',
    'customer_account_interest_vouchers', 'customer_account_interest_runs', 'account_product_fee_terms',
    // 226 solo escribe el libro propio y sus decisiones. Caja y el mayor siguen en sus servicios.
    'external_interest_cash_rules_226', 'external_interest_cash_postings_226', 'external_interest_return_requests_226', 'interest_bank_beneficiaries_227', 'interest_bank_orders_227',
    'customer_account_fee_charges', 'customer_account_fee_refunds', 'customer_account_fee_vouchers',
    'customer_account_bank_deposits', 'customer_account_bank_deposit_reversals', 'customer_account_bank_deposit_vouchers',
    // K5-B (211): vínculo del contrato empresarial con la cuenta.
    'business_savings_account_links']);
  for (const table of writes) assert.ok(allowed.has(table), `escritura fuera del módulo: ${table}`);
  // 172: el servicio de alertas solo escribe alertas (su historia la escribe la base): nunca dinero, cuotas,
  // ejecuciones, intentos ni mandatos.
  const alertService = readFileSync(new URL('../src/modules/accounts/account-autodebit-alerts.service.ts', import.meta.url), 'utf8');
  const alertWrites = new Set([...alertService.matchAll(/(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?!SET\b|OF\b|SKIP\b)([a-z_]+)/gi)]
    .map(match => match[1]!.toLowerCase()));
  assert.deepEqual([...alertWrites], ['customer_account_autodebit_alerts']);
  const deposit = readFileSync(new URL('../src/modules/accounts/account-deposit.service.ts', import.meta.url), 'utf8');
  assert.match(deposit, /receiveAccountDeposit\(/, 'la caja la registra el servicio de Caja');
  assert.match(deposit, /recordExplicitAccountingEvent\(/, 'el asiento lo registra el motor contable');
  assert.doesNotMatch(deposit, /INCOME|recordAccountingEvent\(/, 'nunca ingreso ni mapeo que pueda quedar UNMAPPED');
  const withdrawal = readFileSync(new URL('../src/modules/accounts/account-withdrawal.service.ts', import.meta.url), 'utf8');
  assert.match(withdrawal, /deliverAccountWithdrawal\(/, 'la salida la registra el servicio de Caja');
  assert.match(withdrawal, /recordExplicitAccountingEvent\(/, 'el asiento lo registra el motor contable');
  assert.doesNotMatch(withdrawal, /EXPENSE|recordAccountingEvent\(/, 'nunca gasto ni mapeo que pueda quedar UNMAPPED');
  const migration = readFileSync(new URL('../../database/algocredito_upgrade_160_customer_accounts_foundation.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(migration, /\b(INSERT\s+INTO|UPDATE)\s+(payments|payment_allocations|loans|loan_installments|cash_[a-z_]+|accounting_[a-z_]+)\b/i);
  assert.doesNotMatch(migration, /ALTER\s+TABLE\s+(payments|loans|cash_[a-z_]+|accounting_[a-z_]+)\b/i);
  // 162: el subledger no escribe ni altera pagos, caja, préstamos ni contabilidad.
  const ledger = readFileSync(new URL('../../database/algocredito_upgrade_162_customer_accounts_ledger.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(ledger, /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(public\.)?(payments|payment_allocations|loans|loan_installments|cash_[a-z_]+|accounting_[a-z_]+)\b/i);
  assert.doesNotMatch(ledger, /ALTER\s+TABLE\s+(payments|loans|cash_[a-z_]+|accounting_[a-z_]+)\b/i);
  for (const line of ledger.match(/\('(CASH_DEPOSIT|CASH_WITHDRAWAL|TRANSFER_IN|TRANSFER_OUT|INTEREST_CREDIT|FEE_DEBIT)'[^)]*\)/g) ?? []) {
    assert.match(line, /'RESERVED',true\)$/, line);
  }
  // 163: solo amplía restricciones protegidas (mismo nombre) y habilita CASH_DEPOSIT;
  // no escribe datos de pagos, préstamos, caja ni contabilidad, ni toca préstamos.
  const deposits = readFileSync(new URL('../../database/algocredito_upgrade_163_customer_accounts_deposits.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(deposits, /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(public\.)?(payments|payment_allocations|loans|loan_installments|installments|cash_[a-z_]+|accounting_[a-z_]+)\b/i);
  assert.doesNotMatch(deposits, /ALTER\s+TABLE\s+(payments|payment_allocations|loans|installments|loan_[a-z_]+)\b/i);
  for (const statement of deposits.match(/ALTER\s+TABLE\s+[a-z_]+\s+[^;]+;/gi) ?? []) {
    assert.match(statement, /^ALTER\s+TABLE\s+[a-z_]+\s+(DROP\s+CONSTRAINT\s+IF\s+EXISTS|ADD\s+CONSTRAINT|ENABLE|FORCE)/i, statement);
  }
  assert.match(deposits, /UPDATE account_movement_types SET status = 'ENABLED' WHERE code = 'CASH_DEPOSIT'/);
  assert.doesNotMatch(deposits, /code\s*(=|IN)\s*\(?'(CASH_WITHDRAWAL|TRANSFER_IN|TRANSFER_OUT|INTEREST_CREDIT|FEE_DEBIT)'.*ENABLED/);
  // 164: mismas reglas que 163; solo habilita CASH_WITHDRAWAL.
  const withdrawals = readFileSync(new URL('../../database/algocredito_upgrade_164_customer_accounts_withdrawals.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(withdrawals, /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(public\.)?(payments|payment_allocations|loans|loan_installments|installments|cash_[a-z_]+|accounting_[a-z_]+)\b/i);
  assert.doesNotMatch(withdrawals, /ALTER\s+TABLE\s+(payments|payment_allocations|loans|installments|loan_[a-z_]+)\b/i);
  for (const statement of withdrawals.match(/ALTER\s+TABLE\s+[a-z_]+\s+[^;]+;/gi) ?? []) {
    assert.match(statement, /^ALTER\s+TABLE\s+[a-z_]+\s+(DROP\s+CONSTRAINT\s+IF\s+EXISTS|ADD\s+CONSTRAINT|ENABLE|FORCE)/i, statement);
  }
  assert.doesNotMatch(withdrawals, /FUNCTION\s+(public\.)?(accounting_line_guard_124|accounting_role_account_compatible_140)\b|accounting_role_code_valid_140|controlled_by/);
  assert.match(withdrawals, /UPDATE account_movement_types SET status = 'ENABLED' WHERE code = 'CASH_WITHDRAWAL'/);
  assert.doesNotMatch(withdrawals, /code\s*(=|IN)\s*\(?'(TRANSFER_IN|TRANSFER_OUT|INTEREST_CREDIT|FEE_DEBIT)'.*ENABLED/);
  // 168: estados de cuenta, solo documentos. La emisión exige su permiso; el resto es consulta.
  const writesStatements = declared.filter(([method, path]) => method !== 'get' && /\/statements?(?:\/|$)/i.test(path)).map(([, path]) => path);
  assert.deepEqual(writesStatements, ['/me/accounts/:accountId/statements', '/accounts/:accountId/statements']);
  assert.match(routeSource, /post\('\/accounts\/:accountId\/statements', allowPermission\('accounts\.statements\.issue'\)/);
  for (const path of ['/accounts/:accountId/statement', '/accounts/:accountId/statements', '/accounts/statements/:statementId',
    '/accounts/statements/:statementId/pdf']) {
    assert.match(routeSource, new RegExp(`get\\('${path.replace(/\//g, '\\/')}', view,`), path);
  }
  const statementSource = readFileSync(new URL('../src/modules/accounts/account-statement.service.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(statementSource, /postMovement|reserveFunds|recordExplicitAccountingEvent|INSERT\s+INTO\s+(?!customer_account_statements)/,
    'el estado de cuenta no escribe movimientos, reservas ni asientos');
  assert.doesNotMatch(statementSource, /\bloans?\b|payments?\b|installments?/i, 'no lee ni escribe préstamos ni pagos');
  const statementsSql = readFileSync(new URL('../../database/algocredito_upgrade_168_customer_accounts_statements.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(statementsSql, /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(public\.)?(payments|payment_allocations|loans|loan_installments|installments|cash_[a-z_]+|accounting_[a-z_]+|customer_account_movements|account_movement_types)\b/i);
  assert.doesNotMatch(statementsSql, /ALTER\s+TABLE\s+(payments|payment_allocations|loans|installments|loan_[a-z_]+|cash_[a-z_]+|accounting_[a-z_]+|customer_account_movements)\b/i);
  assert.doesNotMatch(statementsSql, /FUNCTION\s+(public\.)?(accounting_line_guard_124|customer_account_movement_guard_162|customer_account_ledger_balance_162)\b/);
  // 169: transferencias internas. Se solicitan, deciden y revierten con permisos propios;
  // el asiento lo registra el motor contable (pasivo a pasivo) y nunca hay Caja.
  const writesTransfers = declared.filter(([method, path]) => method !== 'get' && /transfer/i.test(path)).map(([, path]) => path);
  assert.deepEqual(writesTransfers, ['/accounts/transfers/:transferId/approve', '/accounts/transfers/:transferId/reject',
    '/accounts/transfers/:transferId/cancel', '/accounts/transfers/:transferId/reversals',
    '/accounts/transfer-reversals/:reversalId/approve', '/accounts/transfer-reversals/:reversalId/reject',
    '/accounts/transfer-reversals/:reversalId/cancel', '/accounts/:accountId/transfers']);
  for (const [path, permission] of [['/accounts/:accountId/transfers', 'transfers.create'],
    ['/accounts/transfers/:transferId/approve', 'transfers.approve'], ['/accounts/transfers/:transferId/reject', 'transfers.approve'],
    ['/accounts/transfers/:transferId/reversals', 'reversals.request'],
    ['/accounts/transfer-reversals/:reversalId/approve', 'reversals.approve']] as const) {
    assert.match(routeSource, new RegExp(`post\\('${path.replace(/\//g, '\\/')}', allowPermission\\('accounts\\.${permission.replace('.', '\\.')}'\\)`), path);
  }
  const transferSource = readFileSync(new URL('../src/modules/accounts/account-transfer.service.ts', import.meta.url), 'utf8');
  assert.match(transferSource, /recordExplicitAccountingEvent\(/, 'el asiento lo registra el motor contable');
  assert.match(transferSource, /reverseAccountingEvent\(/, 'el reverso usa el asiento inverso canónico');
  assert.doesNotMatch(transferSource, /INCOME|EXPENSE|CASHIER_CASH_CONTROL|recordAccountingEvent\(|cash_movements|receiveAccountDeposit|deliverAccountWithdrawal/,
    'sin ingreso, gasto, Caja ni mapeo que pueda quedar UNMAPPED');
  assert.doesNotMatch(transferSource, /\bloans?\b|payments?\b|installments?/i, 'no lee ni escribe préstamos ni pagos');
  const transfersSql = readFileSync(new URL('../../database/algocredito_upgrade_169_customer_accounts_transfers.sql', import.meta.url), 'utf8');
  assert.doesNotMatch(transfersSql, /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(public\.)?(payments|payment_allocations|loans|loan_installments|installments|cash_[a-z_]+|customer_account_deposits|customer_account_withdrawals|customer_account_operations)\b/i);
  assert.doesNotMatch(transfersSql, /ALTER\s+TABLE\s+(payments|payment_allocations|loans|installments|loan_[a-z_]+|cash_[a-z_]+|customer_account_deposits|customer_account_withdrawals|customer_account_operations)\b/i);
  assert.match(transfersSql, /UPDATE account_movement_types SET status = 'ENABLED' WHERE code IN \('TRANSFER_IN','TRANSFER_OUT'\)/);
  assert.doesNotMatch(transfersSql, /code\s*(=|IN)\s*\(?'(INTEREST_CREDIT|FEE_DEBIT)'.*ENABLED/);
  // postMovement es un contrato interno: ningún controlador lo expone.
  const controller = readFileSync(new URL('../src/modules/accounts/accounts.controller.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(controller, /postMovement|reserveFunds|releaseReserve/);
});

test('subledger: importes exactos como texto, sin Number', () => {
  assert.equal(amountText.parse('5'), '5.00');
  assert.equal(amountText.parse('0.1'), '0.10');
  assert.equal(amountText.parse('0012.30'), '12.30');
  assert.equal(amountText.parse('9999999999999999.99'), '9999999999999999.99');
  assert.throws(() => amountText.parse('0'), /mayor que cero/);
  assert.throws(() => amountText.parse('0.001'), /Importe inválido/);
  assert.throws(() => amountText.parse('-1'), /Importe inválido/);
  assert.throws(() => amountText.parse('1e3'), /Importe inválido/);
  assert.throws(() => amountText.parse('10000000000000000'), /Importe inválido/);
  assert.equal(fingerprint(['a', 1]), fingerprint(['a', 1]));
  assert.notEqual(fingerprint(['a', '1.00']), fingerprint(['a', '1.0']));
  assert.throws(() => holdCreateSchema.parse({ amount: '10', reason: 'ok', idempotencyKey: 'no' }));
  assert.throws(() => movementListSchema.parse({ from: '2026-10-02', to: '2026-10-01' }), /anterior/);
});

test('cuentas HTTP: sin permisos cada ruta responde 403 PERMISSION_DENIED', async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { auth: { tenantId: randomUUID(), userId: randomUUID(), roleCode: 'CUSTOM', permissions: [] } });
    next();
  });
  app.use('/api', accountsRouter);
  const id = randomUUID();
  const routes: Array<[string, string]> = [
    ['GET','/clients/compliance-reviews'], ['GET', '/accounts/opening-context?clientId=' + id], ['GET', '/accounts/availability'], ['GET', '/accounts/terminology'], ['PUT', '/accounts/terminology'],
    ['GET', '/accounts/products'], ['GET', `/accounts/products/${id}`], ['POST', '/accounts/products'],
    ['POST', `/accounts/products/${id}/versions`], ['POST', `/accounts/products/${id}/status`],
    ['GET', '/accounts'], ['POST', '/accounts'], ['GET', `/accounts/${id}`],
    ['GET', '/accounts/ledger/reconciliation'], ['GET', `/accounts/${id}/balance`], ['GET', `/accounts/${id}/movements`],
    ['GET', `/accounts/${id}/movements/${id}`], ['GET', `/accounts/${id}/holds`], ['POST', `/accounts/${id}/holds`],
    ['POST', `/accounts/${id}/holds/${id}/release`],
    ['GET', `/accounts/${id}/deposits`], ['POST', `/accounts/${id}/deposits`], ['GET', `/accounts/${id}/deposits/context`],
    ['GET', `/accounts/deposits/${id}`], ['GET', `/accounts/deposits/${id}/voucher`],
    ['GET', `/accounts/${id}/withdrawals`], ['POST', `/accounts/${id}/withdrawals`], ['GET', `/accounts/${id}/withdrawals/context`],
    ['GET', '/accounts/withdrawals/pending'], ['GET', `/accounts/withdrawals/${id}`], ['GET', `/accounts/withdrawals/${id}/voucher`],
    ['GET', `/accounts/${id}/statement?from=2026-01-01&to=2026-01-31`], ['GET', `/accounts/${id}/statements`],
    ['POST', `/accounts/${id}/statements`], ['GET', `/accounts/statements/${id}`], ['GET', `/accounts/statements/${id}/pdf`],
    ['GET', `/accounts/${id}/transfers`], ['POST', `/accounts/${id}/transfers`], ['GET', `/accounts/${id}/transfers/context`],
    ['GET', `/accounts/${id}/transfers/destination?accountNumber=AHO-1`], ['GET', '/accounts/transfers/pending'],
    ['GET', `/accounts/transfers/${id}`], ['GET', `/accounts/transfers/${id}/voucher`],
    ...['approve', 'reject', 'cancel', 'reversals'].map(action => ['POST', `/accounts/transfers/${id}/${action}`] as [string, string]),
    ['GET', '/accounts/transfer-reversals/pending'], ['GET', `/accounts/transfer-reversals/${id}`],
    ['GET', `/accounts/transfer-reversals/${id}/voucher`],
    ...['approve', 'reject', 'cancel'].map(action => ['POST', `/accounts/transfer-reversals/${id}/${action}`] as [string, string]),
    ...['approve', 'reject', 'cancel', 'execute'].map(action => ['POST', `/accounts/withdrawals/${id}/${action}`] as [string, string]),
    ...['approve', 'reject', 'suspend', 'reactivate', 'restriction', 'close'].map(action => ['POST', `/accounts/${id}/${action}`] as [string, string]),
    ['GET', `/clients/${id}/accounts`], ['GET', `/clients/${id}/affiliations`], ['POST', `/clients/${id}/affiliations`],
    ['POST', `/clients/${id}/affiliations/${id}/end`], ['GET', `/clients/${id}/compliance-profile`],
    ['POST', `/clients/${id}/compliance-profile`], ['POST', `/clients/${id}/compliance-profile/${id}/review`]
  ];
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    for (const [method, route] of routes) {
      const res = await fetch(`http://127.0.0.1:${address.port}/api${route}`, {
        method, headers: { 'Content-Type': 'application/json' }, ...(method === 'GET' ? {} : { body: '{}' })
      });
      assert.equal(res.status, 403, `${method} ${route}`);
      assert.equal((await res.json() as { code: string }).code, 'PERMISSION_DENIED');
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('estados de cuenta HTTP: consultar no concede emitir (168)', async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { auth: { tenantId: randomUUID(), userId: randomUUID(), roleCode: 'CUSTOM', permissions: ['accounts.view'] } });
    next();
  });
  app.use('/api', accountsRouter);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const res = await fetch(`http://127.0.0.1:${address.port}/api/accounts/${randomUUID()}/statements`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 403);
    assert.equal((await res.json() as { code: string }).code, 'PERMISSION_DENIED');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
