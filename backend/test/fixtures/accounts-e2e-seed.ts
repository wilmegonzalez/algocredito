/**
 * Cuentas de Clientes (160/161) en el harness desechable de navegador.
 *
 * Solo datos sintéticos: un cliente aprobado, un segundo usuario aprobador, una
 * coincidencia documental entre otro cliente y una empleada vinculada al
 * aprobador, y la autorización legal firmada con una clave Ed25519 efímera del
 * harness, importada por el rol regulatorio dedicado (nunca por el runtime). La
 * llave comercial usa el simulador de desarrollo (prohibido fuera de
 * development/test): el contrato del proveedor no publica todavía el módulo y
 * no se inventa ninguna respuesta. Las declaraciones de conflictos las registra
 * cada persona en la UI. Para el depósito en efectivo (163): plan de cuentas de
 * la empresa, rol de pasivo de depósitos y una jornada abierta del propietario
 * con fondo en billetes reales del catálogo; el depósito lo registra la UI.
 * Para los pagos de préstamos desde cuentas (170): un préstamo de la titular
 * desembolsado por el servicio real; el pago con la cuenta lo registra la UI.
 */
import { randomUUID } from 'node:crypto';
import { grantPlatformEligibility } from '../helpers/platform-eligibility.js';
import type { PoolClient } from 'pg';
import bcrypt from 'bcryptjs';
import { selectSimulation } from '../../src/modules/subscriptions/dev-subscription.service.js';
import { seedDefaultAccounting } from '../../src/modules/accounting/accounting.repository.js';
import { openSession } from '../../src/modules/cash/cash.repository.js';
import { recordDenominationMovements } from '../../src/modules/cash/cash-denomination.repository.js';
import { verifyEnvelope } from '../../src/modules/accounts/regulatory-authorization.js';
import { importVerifiedAuthorization, regulatoryInstallationId } from '../../src/modules/accounts/regulatory-import.repository.js';
import { authorizationDocument, signEnvelope, type TestSigner } from '../helpers/regulatory-signing.js';
import type { Request, Response } from 'express';
import { withTenant } from '../../src/core/database/database.js';
import { runWithBranchContext } from '../../src/core/database/branch-request-context.js';
import { generateSchedule } from '../../src/modules/loans/amortization.service.js';
import { postLoanDisbursement } from '../../src/modules/loans/loans.service.js';
import { moneyToMinor, minorToMoneyText } from '../../src/shared/money.js';

export const ACCOUNTS_E2E_RNC = '130862346';
const CONFLICT_CEDULA = '00112345673';

export async function seedAccountsUi(sql: PoolClient, tenantId: string, ownerId: string, options:{prepareCash?:boolean}={}) {
  await sql.query(`UPDATE subscriptions SET plan_id=(SELECT id FROM plans WHERE code='ENTERPRISE'),
    status='ACTIVE', trial_ends_at=NULL, current_period_ends_at=now()+interval '1 month' WHERE tenant_id=$1`, [tenantId]);
  await selectSimulation(sql, tenantId, { plan: 'ENTERPRISE', cycle: 'MONTHLY', status: 'ACTIVE',
    usage: { users: 0, clients: 0, loans: 0, branches: 0, loanProducts: 0 } });
  await sql.query(`UPDATE organizations SET tax_id_type='RNC', tax_id=$2 WHERE id=$1`, [tenantId, ACCOUNTS_E2E_RNC]);
  const policyId = randomUUID();
  await sql.query(`INSERT INTO tenant_policy_versions(id,tenant_id,version,config,config_hash,change_reason)
    SELECT $1,$2,coalesce(max(version),0)+1,'{}'::jsonb,$3,'Política sintética del harness' FROM tenant_policy_versions WHERE tenant_id=$2`,
  [policyId, tenantId, '0'.repeat(64)]);
  await sql.query('UPDATE organizations SET current_policy_version_id=coalesce(current_policy_version_id,$2) WHERE id=$1', [tenantId, policyId]);
  const clientId = randomUUID();
  const branch = (await sql.query<{ id: string }>('SELECT id FROM branches WHERE tenant_id=$1 AND is_main', [tenantId])).rows[0]!;
  await sql.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,approval_status,status,
      policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
    SELECT $1,$2,'Lucía','Ahorro','8095550160',$3,$3,now(),'APPROVED','ACTIVE',current_policy_version_id,'{}',$4,$4
      FROM organizations WHERE id=$2`, [clientId, tenantId, ownerId, branch.id]);
  // 163: el titular depositante está identificado con documento.
  await sql.query(`UPDATE clients SET document_type='CEDULA', document_number='40212345678' WHERE tenant_id=$1 AND id=$2`, [tenantId, clientId]);
  if(options.prepareCash!==false)await seedCashForDeposits(sql, tenantId, ownerId, branch.id);
  const approverId = randomUUID(), roleId = randomUUID();
  const approver = { username: `aprob-${randomUUID().slice(0, 8)}`, password: `Aprob-${randomUUID()}` };
  await sql.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,'Aprobadora de cuentas',$2,$3,$4)`,
    [approverId, approver.username, `${approverId}@example.test`, await bcrypt.hash(approver.password, 10)]);
  await sql.query(`INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES($1,$2,'ACCOUNTS_APPROVER','Aprobación de cuentas',
    ARRAY['dashboard.view','clients.view','clients.approve','accounts.view','accounts.approve','accounts.reversals.approve','accounts.deposits.approve','accounts.transfers.approve', 'accounts.autodebit.approve'${process.env.BANK_STATEMENT_E2E === '1' ? ", 'accounting.view'" : ''}]::text[])`, [roleId, tenantId]);
  await sql.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'CUSTOM',$3)`, [tenantId, approverId, roleId]);
  // Coincidencia objetiva: la ficha laboral del aprobador comparte cédula con otro cliente.
  await sql.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,approval_status,status,
      policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
    SELECT $1,$2,'Mario','Coincidencia','8095550161',$3,$3,now(),'APPROVED','ACTIVE',current_policy_version_id,'{}',$4,$4,'CEDULA',$5
      FROM organizations WHERE id=$2`, [randomUUID(), tenantId, ownerId, branch.id, CONFLICT_CEDULA]);
  await sql.query(`INSERT INTO employees(tenant_id,employee_code,user_id,first_name,last_name,document_type,document_number,
      position,hired_on,created_by) VALUES($1,$2,$3,'Aprobadora','De cuentas','CEDULA',$4,'Oficial',CURRENT_DATE,$5)`,
  [tenantId, `EMP-${randomUUID().slice(0, 6)}`, approverId, CONFLICT_CEDULA, ownerId]);
  return { clientId, clientName: 'Lucía Ahorro', conflictClientName: 'Mario Coincidencia', approver };
}

/**
 * Después del COMMIT del tenant: autorización firmada importada por el rol
 * regulatorio (REGULATORY_DATABASE_URL), igual que la plataforma o la
 * herramienta ON_PREMISES. El runtime no tiene EXECUTE sobre la importación.
 */
export async function authorizeAccountsUi(tenantId: string, signer: TestSigner) {
  const installationId = await regulatoryInstallationId();
  const document = authorizationDocument({ tenantId, installationId, signer, legalId: { type: 'RNC', number: ACCOUNTS_E2E_RNC },
    licenseReference: 'LIC-E2E-161' });
  await importVerifiedAuthorization({ tenantId, verified: verifyEnvelope(signEnvelope(document, signer)),
    via: 'PLATFORM_API', importedBy: 'platform:e2e-harness' });
  // 180: la firma es la base jurídica; la elegibilidad la decide AlgoCrédito Admin (contrato del puente).
  const platformUrl = process.env.ACCOUNTS_E2E_PLATFORM_DATABASE_URL;
  if (!platformUrl) throw new Error('ACCOUNTS_E2E_PLATFORM_DATABASE_URL es obligatoria para simular la decisión de Admin.');
  await grantPlatformEligibility(tenantId, platformUrl);
}

/** 163: contabilidad, pasivo de depósitos y una jornada abierta del propietario con fondo real. */
export async function seedCashForDeposits(sql: PoolClient, tenantId: string, ownerId: string, branchId: string) {
  await seedDefaultAccounting(sql, tenantId, ownerId);
  await sql.query('UPDATE organizations SET cash_module_enabled=true WHERE id=$1', [tenantId]);
  await sql.query(`WITH parent AS (SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='29'),
      created AS (INSERT INTO accounting_chart_of_accounts(tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,created_by)
        SELECT $1,parent.id,'2920','Depósitos de clientes a la vista','LIABILITY','CREDIT',true,$2 FROM parent RETURNING id)
    INSERT INTO accounting_account_roles(tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
      SELECT $1,NULL,'CUSTOMER_DEPOSITS_LIABILITY','DOP',id,'Pasivo de depósitos del harness',$2 FROM created`, [tenantId, ownerId]);
  const register = (await sql.query<{ id: string }>(`SELECT id FROM cash_registers WHERE tenant_id=$1 AND branch_id=$2 AND code='PRINCIPAL'`,
    [tenantId, branchId])).rows[0]!;
  const date = (await sql.query<{ d: string }>(`SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`,
    [tenantId])).rows[0]!.d;
  const session = await openSession(sql, { tenantId, branchId, registerId: register.id, actorId: ownerId, responsibleUserId: ownerId,
    currency: 'DOP', operationalDate: date, openingAmount: 2000, idempotencyKey: randomUUID(),
    sessionCode: `CAJ-${randomUUID().slice(0, 8).toUpperCase()}` });
  const notes = (await sql.query<{ id: string; face: string }>(`SELECT id, face_value::text AS face FROM currency_denominations
    WHERE currency='DOP' AND face_value IN (500, 100)`)).rows;
  await recordDenominationMovements(sql, { tenantId, branchId, cashRegisterId: register.id, cashSessionId: session.id,
    cashierUserId: ownerId, currency: 'DOP', direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(),
    operationalDate: date, actorId: ownerId,
    lines: notes.map(note => ({ denominationId: note.id, quantity: note.face === '500.00' ? 2 : 10 })) });
}

/**
 * 170: préstamo de 1,000.00 DOP a la titular, dos cuotas de 500.00 sin interés,
 * desembolsado por transferencia con el servicio real (después del COMMIT del
 * tenant, como cualquier desembolso). La UI paga una cuota con su cuenta.
 */
export async function seedAccountsUiLoan(tenantId: string, ownerId: string, clientId: string, firstDue: 'NEXT_MONTH' | 'TODAY' = 'NEXT_MONTH', options:{disburse?:boolean}={}) {
  const id = randomUUID(), loanNumber = `PRE-E2E-${id.slice(0, 6).toUpperCase()}`;
  const branch = await withTenant(tenantId, async sql => {
    await sql.query(`UPDATE organizations SET require_identity_document_for_disbursement=false,
      require_signed_contract_for_disbursement=false, require_signed_contract_copy_for_disbursement=false WHERE id=$1`, [tenantId]);
    const main = (await sql.query<{ id: string; code: string; name: string }>(
      'SELECT id, code, name FROM branches WHERE tenant_id=$1 AND is_main', [tenantId])).rows[0]!;
    await sql.query(`INSERT INTO loans (id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,installment_count,
        frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,approved_by,approved_at,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      SELECT $1,$2,$3,$4,1000,'DOP',0,2,'MONTHLY',
        ((now() AT TIME ZONE timezone)::date + CASE WHEN $7 THEN interval '0 days' ELSE interval '1 month' END)::date,
        0,1000,'READY_FOR_DISBURSEMENT',$5,$5,now(),current_policy_version_id,'{}',$6,$6 FROM organizations WHERE id=$2`,
    [id, tenantId, clientId, loanNumber, ownerId, main.id, firstDue === 'TODAY']);
    const first = (await sql.query<{ d: string }>('SELECT planned_first_payment_date::text AS d FROM loans WHERE id=$1', [id])).rows[0]!.d;
    const schedule = generateSchedule({ principal: 1000, annualRate: 0, installments: 2, frequency: 'MONTHLY', firstPaymentDate: first });
    const total = schedule.reduce((sum, item) => sum + moneyToMinor(item.totalAmount), 0n);
    await sql.query('UPDATE loans SET total_payable=$2 WHERE id=$1', [id, minorToMoneyText(total)]);
    return main;
  });
  if(options.disburse===false)return {loanId:id,loanNumber};
  const key = randomUUID();
  const request = {
    auth: { tenantId, userId: ownerId, role: 'OWNER', permissions: ['*'] },
    body: { expectedLoanId: id, method: 'TRANSFER', reason: 'Desembolso sintético del harness' },
    params: { id }, query: {}, headers: {},
    get: (name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined
  } as unknown as Request;
  let failure: unknown; let status = 200;
  const response = { status(value: number) { status = value; return this; }, json() { return this; } } as unknown as Response;
  await runWithBranchContext({ mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [branch.id],
    branches: [{ id: branch.id, code: branch.code, name: branch.name, isMain: true, isPrimary: true }] },
  () => postLoanDisbursement(request, response, error => { failure = error; }));
  if (failure || status >= 300) throw new Error(`Desembolso del harness rechazado (${status}): ${String(failure)}`);
  return { loanId: id, loanNumber };
}

/**
 * 2H (validación integral, solo con ACCOUNTS_INTEGRATION_UI_E2E=1): una cuenta activa de la
 * titular con fondos, abierta y aprobada por los servicios reales (declaraciones de ambas
 * personas, producto con doble control desde 1,000.00 y pagos de préstamos), un cliente
 * sin cuenta con su préstamo y un usuario sin permisos de Cuentas. La UI hace el resto.
 */
export async function seedAccountsIntegrationUi(tenantId: string, ownerId: string,
  seed: { clientId: string; approver: { username: string; password: string } }, options: { deferInterestWorker?: boolean } = {}) {
  const accounts = await import('../../src/modules/accounts/accounts.service.js');
  const deposits = await import('../../src/modules/accounts/account-deposit.service.js');
  const identity = await import('../../src/modules/identity/identity.service.js');
  const context = await withTenant(tenantId, async sql => {
    const main = (await sql.query<{ id: string; code: string; name: string }>(
      'SELECT id, code, name FROM branches WHERE tenant_id=$1 AND is_main', [tenantId])).rows[0]!;
    const approverId = (await sql.query<{ id: string }>('SELECT id FROM users WHERE username=$1', [seed.approver.username])).rows[0]!.id;
    // El aprobador del harness decide también retiros y pagos con cuenta en este recorrido.
    await sql.query(`UPDATE roles SET permissions = permissions || ARRAY['accounts.withdrawals.approve','accounts.withdrawals.reject',
      'accounts.loan-payments.approve']::text[] WHERE tenant_id=$1 AND code='ACCOUNTS_APPROVER'`, [tenantId]);
    const viewerId = randomUUID(), viewerRole = randomUUID();
    const viewer = { username: `lector-${randomUUID().slice(0, 8)}`, password: `Lector-${randomUUID()}` };
    await sql.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,'Lectora sin Cuentas',$2,$3,$4)`,
      [viewerId, viewer.username, `${viewerId}@example.test`, await bcrypt.hash(viewer.password, 10)]);
    await sql.query(`INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES($1,$2,'LOANS_VIEWER','Consulta de préstamos',
      ARRAY['dashboard.view','clients.view','loans.view']::text[])`, [viewerRole, tenantId]);
    await sql.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'CUSTOM',$3)`, [tenantId, viewerId, viewerRole]);
    const plainClientId = randomUUID();
    await sql.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,approval_status,status,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
      SELECT $1,$2,'Carla','Sincuenta','8095550170',$3,$3,now(),'APPROVED','ACTIVE',current_policy_version_id,'{}',$4,$4,'CEDULA','40212345679'
        FROM organizations WHERE id=$2`, [plainClientId, tenantId, ownerId, main.id]);
    // 189: un banco de la sucursal ligado a su hoja del mayor, receptor de transferencias y cheques.
    await sql.query(`INSERT INTO accounting_bank_accounts(tenant_id,branch_id,name,currency,gl_account_id,created_by)
      SELECT $1,$2,'Banco del harness','DOP',id,$3 FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='1120'`,
    [tenantId, main.id, ownerId]);
    return { main, approverId, viewer, plainClientId };
  });
  const branch = { mode: 'ALL' as const, branchId: null, canViewAll: true, allowedBranchIds: [context.main.id],
    branches: [{ id: context.main.id, code: context.main.code, name: context.main.name, isMain: true, isPrimary: true }] };
  const request = (userId: string, body: unknown, params: Record<string, string> = {}) => ({
    auth: { tenantId, userId, role: 'OWNER', roleCode: 'OWNER', permissions: ['*'] }, branchContext: branch,
    body, params, query: {}, headers: {}, get: () => undefined
  }) as unknown as Request;
  const run = <T>(work: () => Promise<T>) => runWithBranchContext(branch, work);
  if (process.env.BANK_STATEMENT_221_TEST === '1') {
    const { createExpense } = await import('../../src/modules/accounting/operational-accounting.service.js');
    const { rows: [bankSeed] } = await withTenant(tenantId, sql => sql.query(`
      SELECT b.id AS bank_id, a.id AS expense_id, (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date::text AS date
      FROM accounting_bank_accounts b
      JOIN organizations o ON o.id=b.tenant_id
      JOIN accounting_chart_of_accounts a ON a.tenant_id=b.tenant_id AND a.code='5300'
      WHERE b.tenant_id=$1 AND b.branch_id=$2 AND b.name='Banco del harness'`, [tenantId, context.main.id]));
    await withTenant(tenantId, sql => sql.query(`
      UPDATE roles SET permissions=(SELECT ARRAY(SELECT DISTINCT unnest(permissions ||
        ARRAY['accounting.view','accounting.period.manage','branches.view-all']::text[])))
      WHERE tenant_id=$1 AND code='ACCOUNTS_APPROVER'`, [tenantId]));
    await run(() => createExpense(request(ownerId, {
      branchId: context.main.id, businessDate: bankSeed.date, currency: 'DOP',
      description: 'Comisión sintética de prueba', expenseAccountId: bankSeed.expense_id,
      paidFromBankAccountId: bankSeed.bank_id, baseAmount: '1.00', idempotencyKey: randomUUID()
    })));
  }
  for (const actor of [ownerId, context.approverId]) {
    await run(() => identity.submitDeclaration(request(actor, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
  }
  const product = await run(() => accounts.createProduct(request(ownerId, { code: 'AHO-2H', productType: 'SAVINGS_DEMAND',
    version: { name: 'Ahorro integral 2H', changeReason: 'Producto sintético de la validación integral', requiresIdentityDocument: false,
      dualControlThreshold: '1000.00', transfersEnabled: true, loanPaymentsEnabled: true, loanAutodebitEnabled: true } }))) as { id: string };
  const requested = (await run(() => accounts.requestAccount(request(ownerId, { productId: product.id, clientId: seed.clientId,
    idempotencyKey: randomUUID() }))) as unknown as { body: { id: string; version: number } }).body;
  const active = await run(() => accounts.approveAccount(request(context.approverId, { version: requested.version,
    reason: 'Aprobación sintética del harness' }, { accountId: requested.id }))) as unknown as { id: string; accountNumber: string };
  const notes = await withTenant(tenantId, async sql => (await sql.query<{ id: string; face: string }>(`SELECT id, face_value::text AS face
    FROM currency_denominations WHERE currency='DOP' AND face_value IN (500, 100)`)).rows);
  const note = (face: string, quantity: number) => ({ denominationId: notes.find(item => item.face === face)!.id, quantity });
  await run(() => deposits.createDeposit(request(ownerId, { depositorClientId: seed.clientId, amount: '900.00', idempotencyKey: randomUUID(),
    receivedLines: [note('500.00', 1), note('100.00', 4)] }, { accountId: active.id })));
  const plainLoan = await seedAccountsUiLoan(tenantId, ownerId, context.plainClientId);
  // Cierre 2H (2H-02): otro préstamo de la titular con un débito automático activo, para el aviso en Pagos.
  // El servidor E2E no ejecuta workers: el mandato no cobra durante el recorrido.
  const autodebit = await import('../../src/modules/accounts/account-autodebit.service.js');
  const { canConfigure: _c, configured: _k, updatedAt: _u, ...settings } =
    await run(() => autodebit.getAutoDebitSettings(request(ownerId, {}))) as unknown as Record<string, unknown> & { version: number };
  // Ventana de todo el día y un solo intento: la alerta de 2H-03 nace en la semilla a cualquier hora.
  await run(() => autodebit.saveAutoDebitSettings(request(ownerId, { ...settings, enabled: true, windowStart: '00:00', windowEnd: '23:59',
    retryIntervalMinutes: 15, maxAttempts: 1, weekendPolicy: 'SAME_DAY', includeOverdue: true, maxCatchUpDays: 3,
    mandateApprovalRequired: true, overdueAlertMinutes: 60, version: settings.version, reason: 'Configuración sintética del harness 2H' })));
  const mandateLoan = await seedAccountsUiLoan(tenantId, ownerId, seed.clientId);
  const startDate = await withTenant(tenantId, async sql => (await sql.query<{ d: string }>(
    'SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1', [tenantId])).rows[0]!.d);
  const pendingMandate = (await run(() => autodebit.createAutoDebitMandate(request(ownerId, { loanId: mandateLoan.loanId,
    accountId: active.id, startDate, idempotencyKey: randomUUID(), consent: { identityVerified: true, informed: true,
      method: 'SIGNED_FORM_ARCHIVED', reference: `AUT-E2E-2H-${randomUUID().slice(0, 8)}`, archiveLocation: 'Archivo sintético del harness' } }))
  )) as unknown as { id: string; version: number };
  await run(() => autodebit.transitionAutoDebitMandate(request(context.approverId, { version: pendingMandate.version,
    reason: 'Formulario sintético verificado' }, { mandateId: pendingMandate.id }), 'approve'));
  // Cierre 2H-03: otra titular sin fondos con una cuota que vence hoy y su débito automático. El worker real
  // (una pasada, aquí) no puede cobrarla, agota su único intento y el barrido deja la alerta en la bandeja.
  const alertClientId = randomUUID();
  await withTenant(tenantId, sql => sql.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
      approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
    SELECT $1,$2,'Elena','Sinfondos','8095550173',$3,$3,now(),'APPROVED','ACTIVE',current_policy_version_id,'{}',$4,$4,'CEDULA','40212345680'
      FROM organizations WHERE id=$2`, [alertClientId, tenantId, ownerId, context.main.id]));
  const alertRequested = (await run(() => accounts.requestAccount(request(ownerId, { productId: product.id, clientId: alertClientId,
    idempotencyKey: randomUUID() }))) as unknown as { body: { id: string; version: number } }).body;
  const alertAccount = await run(() => accounts.approveAccount(request(context.approverId, { version: alertRequested.version,
    reason: 'Aprobación sintética del harness' }, { accountId: alertRequested.id }))) as unknown as { id: string; accountNumber: string };
  const alertLoan = await seedAccountsUiLoan(tenantId, ownerId, alertClientId, 'TODAY');
  const alertMandate = (await run(() => autodebit.createAutoDebitMandate(request(ownerId, { loanId: alertLoan.loanId,
    accountId: alertAccount.id, startDate, idempotencyKey: randomUUID(), consent: { identityVerified: true, informed: true,
      method: 'SIGNED_FORM_ARCHIVED', reference: `AUT-E2E-2H03-${randomUUID().slice(0, 8)}`, archiveLocation: 'Archivo sintético del harness' } }))
  )) as unknown as { id: string; version: number };
  await run(() => autodebit.transitionAutoDebitMandate(request(context.approverId, { version: alertMandate.version,
    reason: 'Formulario sintético verificado' }, { mandateId: alertMandate.id }), 'approve'));
  const { runAutoDebits } = await import('../../src/modules/accounts/account-autodebit-runner.service.js');
  const pass = await runAutoDebits({ tenantId });
  if (pass.failed < 1) throw new Error(`La semilla 2H-03 esperaba un débito fallido: ${JSON.stringify(pass)}`);
  // 193: con BRANCH_TRANSFER_E2E=1, otra sucursal y una segunda cuenta de la misma titular en ella (transferencia entre sucursales).
  let branchTransfer: { accountId: string; accountNumber: string; branchId: string; branchName: string } | undefined;
  let branchTransferOther: typeof branchTransfer;
  if (process.env.BRANCH_TRANSFER_E2E === '1') {
    const north = await withTenant(tenantId, async sql => {
      const id = randomUUID();
      await sql.query(`INSERT INTO branches (id, tenant_id, code, name, status, is_main, timezone, created_by, currency)
        VALUES ($1,$2,'NORTE','Sucursal Norte','ACTIVE',false,'America/Santo_Domingo',$3,'DOP')`, [id, tenantId, ownerId]);
      return id;
    });
    const both = { ...branch, allowedBranchIds: [context.main.id, north],
      branches: [...branch.branches, { id: north, code: 'NORTE', name: 'Sucursal Norte', isMain: false, isPrimary: false }] };
    const runBoth = <T>(work: () => Promise<T>) => runWithBranchContext(both, work);
    const set = (branchId: string | null) => withTenant(tenantId, sql => sql.query(
      'UPDATE clients SET servicing_branch_id=COALESCE($3,origin_branch_id) WHERE tenant_id=$1 AND id=$2', [tenantId, seed.clientId, branchId]));
    await set(north);
    const requestedNorth = (await runBoth(() => accounts.requestAccount({ ...request(ownerId, { productId: product.id, clientId: seed.clientId,
      idempotencyKey: randomUUID() }), branchContext: both } as never))) as unknown as { body: { id: string; version: number } };
    await set(null);
    const northAccount = await runBoth(() => accounts.approveAccount({ ...request(context.approverId, { version: requestedNorth.body.version,
      reason: 'Aprobación sintética del harness' }, { accountId: requestedNorth.body.id }), branchContext: both } as never)) as unknown as { id: string; accountNumber: string };
    branchTransfer = { accountId: northAccount.id, accountNumber: northAccount.accountNumber, branchId: north, branchName: 'Sucursal Norte' };
    //194: otra titular identificada, sin duplicar cliente, conserva su cuenta anterior.
    await withTenant(tenantId,sql=>sql.query('UPDATE clients SET servicing_branch_id=$3 WHERE tenant_id=$1 AND id=$2',[tenantId,alertClientId,north]));
    const otherRequest=(await runBoth(()=>accounts.requestAccount({...request(ownerId,{productId:product.id,clientId:alertClientId,idempotencyKey:randomUUID()}),branchContext:both} as never))) as unknown as {body:{id:string;version:number}};
    await withTenant(tenantId,sql=>sql.query('UPDATE clients SET servicing_branch_id=$3 WHERE tenant_id=$1 AND id=$2',[tenantId,alertClientId,context.main.id]));
    const otherAccount=await runBoth(()=>accounts.approveAccount({...request(context.approverId,{version:otherRequest.body.version,reason:'Beneficiaria sintética de otra sucursal'},{accountId:otherRequest.body.id}),branchContext:both} as never)) as unknown as {id:string;accountNumber:string};
    branchTransferOther={accountId:otherAccount.id,accountNumber:otherAccount.accountNumber,branchId:north,branchName:'Sucursal Norte'};
  }
  const interest = await seedAccountsInterestUi(tenantId, ownerId, { branchId: context.main.id, approverId: context.approverId,
    request, run, note }, options.deferInterestWorker);
  return { accountId: active.id, accountNumber: active.accountNumber, plainClientName: 'Carla Sincuenta', plainLoan, mandateLoan,
    viewer: context.viewer, alertLoan, alertAccount: { id: alertAccount.id, accountNumber: alertAccount.accountNumber }, interest,
    ...(branchTransfer ? { branchTransfer, branchTransferOther } : {}) };
}

/**
 * Fase 3A (173): una cuenta de ahorro remunerada con dos meses de historia y sus intereses
 * acreditados por el worker real, más una solicitud de condiciones nuevas que la UI hace
 * decidir a otra persona. La historia (activación, depósito y condiciones con vigencia
 * pasada) se prepara solo en esta base desechable, con la conexión administrativa del
 * harness y las guardas deshabilitadas dentro de esa transacción; devengo y acreditación
 * corren después con las guardas activas y el runtime no dueño.
 */
async function seedAccountsInterestUi(tenantId: string, ownerId: string, seed: {
  branchId: string; approverId: string;
  request: (userId: string, body: unknown, params?: Record<string, string>) => Request;
  run: <T>(work: () => Promise<T>) => Promise<T>;
  note: (face: string, quantity: number) => { denominationId: string; quantity: number };
}, deferWorker = false) {
  const adminUrl = process.env.ACCOUNTS_E2E_ADMIN_DATABASE_URL;
  if (process.env.APP_TEST_DISPOSABLE_DATABASE !== '1' || !adminUrl || new URL(adminUrl).hostname !== '127.0.0.1') {
    throw new Error('La historia de intereses solo se prepara en el harness desechable.');
  }
  const accounts = await import('../../src/modules/accounts/accounts.service.js');
  const deposits = await import('../../src/modules/accounts/account-deposit.service.js');
  const interest = await import('../../src/modules/accounts/account-interest.service.js');
  const { runInterest } = await import('../../src/modules/accounts/account-interest-runner.service.js');
  const { request, run } = seed;
  const today = await withTenant(tenantId, async sql => {
    // Gasto por intereses e intereses por pagar: cuentas propias de la empresa del harness.
    for (const [parent, code, name, type, balance, roleCode] of [
      ['56', '5690', 'Intereses sobre depósitos de ahorro', 'EXPENSE', 'DEBIT', 'CUSTOMER_SAVINGS_INTEREST_EXPENSE'],
      ['29', '2930', 'Intereses por pagar sobre depósitos', 'LIABILITY', 'CREDIT', 'CUSTOMER_SAVINGS_INTEREST_PAYABLE']
    ] as const) {
      await sql.query(`WITH parent AS (SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$3),
          created AS (INSERT INTO accounting_chart_of_accounts(tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,created_by)
            SELECT $1,parent.id,$4,$5,$6,$7,true,$2 FROM parent RETURNING id)
        INSERT INTO accounting_account_roles(tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
          SELECT $1,NULL,$8,'DOP',id,'Intereses de ahorro del harness',$2 FROM created`,
      [tenantId, ownerId, parent, code, name, type, balance, roleCode]);
    }
    // El aprobador del harness decide también las condiciones de interés.
    await sql.query(`UPDATE roles SET permissions = permissions || ARRAY['accounts.interest.approve']::text[]
      WHERE tenant_id=$1 AND code='ACCOUNTS_APPROVER'`, [tenantId]);
    return (await sql.query<{ d: string }>('SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1',
      [tenantId])).rows[0]!.d;
  });
  const [year, month] = today.split('-').map(Number) as [number, number];
  const since = new Date(Date.UTC(year, month - 3, 1)).toISOString().slice(0, 10);
  const product = await run(() => accounts.createProduct(request(ownerId, { code: 'AHO-3A', productType: 'SAVINGS_DEMAND',
    version: { name: 'Ahorro remunerado 3A', changeReason: 'Producto sintético de intereses', requiresIdentityDocument: false } }))) as { id: string };
  const clientId = randomUUID();
  await withTenant(tenantId, sql => sql.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
      approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
    SELECT $1,$2,'Irene','Ahorrista','8095550174',$3,$3,now(),'APPROVED','ACTIVE',current_policy_version_id,'{}',$4,$4,'CEDULA','40212345681'
      FROM organizations WHERE id=$2`, [clientId, tenantId, ownerId, seed.branchId]));
  const requested = (await run(() => accounts.requestAccount(request(ownerId, { productId: product.id, clientId,
    idempotencyKey: randomUUID() }))) as unknown as { body: { id: string; version: number } }).body;
  const account = await run(() => accounts.approveAccount(request(seed.approverId, { version: requested.version,
    reason: 'Aprobación sintética del harness' }, { accountId: requested.id }))) as unknown as { id: string; accountNumber: string };
  const deposit = await run(() => deposits.createDeposit(request(ownerId, { depositorClientId: clientId, amount: '5000.00',
    idempotencyKey: randomUUID(), receivedLines: [seed.note('500.00', 10)] }, { accountId: account.id }))) as { accountMovementId: string };
  const { default: pg } = await import('pg');
  const admin = new pg.Client({ connectionString: adminUrl, application_name: 'accounts-e2e-interest-history' });
  await admin.connect();
  const tables = ['customer_accounts', 'customer_account_status_events', 'customer_account_movements', 'account_product_interest_terms'];
  try {
    await admin.query('BEGIN');
    await admin.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.branch_all', 'true', true)`, [tenantId]);
    for (const table of tables) await admin.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    const shift = (await admin.query<{ shift: string }>(`SELECT (a.activated_at - (($3::date + time '12:00') AT TIME ZONE o.timezone))::text AS shift
       FROM customer_accounts a JOIN organizations o ON o.id=a.tenant_id WHERE a.tenant_id=$1 AND a.id=$2`,
    [tenantId, account.id, since])).rows[0]!.shift;
    await admin.query(`UPDATE customer_accounts SET activated_at = activated_at - $3::interval, requested_at = requested_at - $3::interval,
        decided_at = decided_at - $3::interval WHERE tenant_id=$1 AND id=$2`, [tenantId, account.id, shift]);
    await admin.query(`UPDATE customer_account_status_events SET created_at = created_at - $3::interval WHERE tenant_id=$1 AND account_id=$2`,
      [tenantId, account.id, shift]);
    await admin.query('UPDATE customer_account_movements SET operational_date=$3::date WHERE tenant_id=$1 AND id=$2',
      [tenantId, deposit.accountMovementId, since]);
    await admin.query(`INSERT INTO account_product_interest_terms(tenant_id,product_id,remunerated,annual_rate,day_count,balance_basis,min_balance,
        posting_frequency,suspended_policy,tax_treatment,tax_basis,effective_from,status,request_reason,requested_by,decided_by,decided_at,
        idempotency_key,request_fingerprint,version)
      VALUES($1,$2,true,5,'ACT_365F','LEDGER',0,'MONTHLY','ACCRUE','NO_WITHHOLDING_DECLARED','Dictamen fiscal sintético del harness',$3::date,
        'APPROVED','Condiciones históricas del harness',$4,$5,now(),$6,repeat('a',64),2)`,
    [tenantId, product.id, since, ownerId, seed.approverId, randomUUID()]);
    for (const table of tables) await admin.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
    await admin.query('COMMIT');
  } catch (error) { await admin.query('ROLLBACK'); throw error; } finally { await admin.end(); }
  const pass = deferWorker ? null : await runInterest({ tenantId });
  if (pass && pass.postings < 2) throw new Error(`La semilla 3A esperaba dos acreditaciones: ${JSON.stringify(pass)}`);
  const postings = await withTenant(tenantId, async sql => (await sql.query<{ voucher: string; amount: string }>(
    `SELECT voucher_number AS voucher, amount::text AS amount FROM customer_account_interest_postings
      WHERE tenant_id=$1 AND account_id=$2 AND status='CREDITED' ORDER BY period_start`, [tenantId, account.id])).rows);
  // Condiciones nuevas desde hoy, solicitadas por el propietario: las decide otra persona en la UI.
  await run(() => interest.requestInterestTerms(request(ownerId, { remunerated: true, annualRate: '5.5', dayCount: 'ACT_365F',
    balanceBasis: 'LEDGER', minBalance: '0.00', postingFrequency: 'MONTHLY', suspendedPolicy: 'ACCRUE',
    taxTreatment: 'NO_WITHHOLDING_DECLARED', taxBasis: 'Dictamen fiscal sintético del harness', effectiveFrom: today,
    reason: 'Tasa nueva del harness', idempotencyKey: randomUUID() }, { productId: product.id })));
  const cents = postings.reduce((sum, item) => sum + BigInt(item.amount.replace('.', '')), 0n);
  return { accountId: account.id, accountNumber: account.accountNumber, productName: 'Ahorro remunerado 3A',
    postings, credited: `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}` };
}
