import { companyHolder } from '../business-savings/business-savings-operations.js';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { isLiveLoanStatus } from '../../shared/loan-status.js';
import { audit } from '../../shared/utils.js';
import { assertCommercialAccess, classAuthorized, fail, resolveCommercialAccess } from './account-gates.js';
import { assertDecisionAllowed } from './accounts.service.js';
import { availableFor, holderIdentified, liabilityConfigured } from './account-loan-payment.service.js';
import { documentLast4 } from './account-loan-payment.rules.js';
import {
  autoDebitContextSchema, executionListSchema, mandateCreateSchema, mandateDecisionSchema, mandateFingerprint,
  mandateListSchema, mandateReasonSchema, settingsSchema, type MandateCreate
} from './account-autodebit.rules.js';

/**
 * Débitos automáticos de cuotas desde cuentas (171): mandatos, configuración y
 * consultas. El mandato es el consentimiento explícito del titular, registrado
 * en persona por quien atiende, con evidencia documental verificable; el cobro lo
 * hace el worker (`account-autodebit-runner.service.ts`) con el motor de 2F.
 *
 * Cambiar cuenta, préstamo, límite o vigencia no es una edición: se revoca el
 * mandato y se registra otro (que puede referenciar al anterior). Quien registra
 * no aprueba, sin excepción OWNER, también en la base.
 */

const settingsColumns = `enabled, to_char(window_start,'HH24:MI') AS "windowStart", to_char(window_end,'HH24:MI') AS "windowEnd",
  retry_interval_minutes AS "retryIntervalMinutes", max_attempts AS "maxAttempts", weekend_policy AS "weekendPolicy",
  include_overdue AS "includeOverdue", max_catch_up_days AS "maxCatchUpDays", mandate_approval_required AS "mandateApprovalRequired",
  overdue_alert_minutes AS "overdueAlertMinutes", version, updated_at AS "updatedAt"`;
/** Sin fila la empresa no tiene débitos automáticos; los valores son una sugerencia que hay que guardar. */
const DEFAULT_SETTINGS = { enabled: false, windowStart: '08:00', windowEnd: '17:00', retryIntervalMinutes: 240, maxAttempts: 3,
  weekendPolicy: 'NEXT_BUSINESS_DAY', includeOverdue: true, maxCatchUpDays: 3, mandateApprovalRequired: true, overdueAlertMinutes: 60, version: 0,
  updatedAt: null, configured: false };

async function readSettings(client: PoolClient, tenantId: string) {
  const row = (await client.query(`SELECT ${settingsColumns} FROM customer_account_autodebit_settings WHERE tenant_id=$1`, [tenantId])).rows[0];
  return row ? { ...row, configured: true } : DEFAULT_SETTINGS;
}

export async function getAutoDebitSettings(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => ({
    ...await readSettings(client, auth.tenantId),
    canConfigure: hasPermission(auth, 'accounts.autodebit.configure')
  }));
}

export async function saveAutoDebitSettings(req: Request) {
  const auth = authOf(req), data = settingsSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 171))', [`${auth.tenantId}:autodebit-settings`]);
    const current = await readSettings(client, auth.tenantId);
    if (current.version !== data.version) fail(409, 'ACCOUNT_AUTODEBIT_VERSION_CONFLICT', 'La configuración cambió mientras la editabas.');
    const values = [auth.tenantId, data.enabled, data.windowStart, data.windowEnd, data.retryIntervalMinutes, data.maxAttempts,
      data.weekendPolicy, data.includeOverdue, data.maxCatchUpDays, data.mandateApprovalRequired, auth.userId, data.overdueAlertMinutes];
    if (current.configured) {
      await client.query(`UPDATE customer_account_autodebit_settings SET enabled=$2, window_start=$3::time, window_end=$4::time,
          retry_interval_minutes=$5, max_attempts=$6, weekend_policy=$7, include_overdue=$8, max_catch_up_days=$9,
          mandate_approval_required=$10, updated_by=$11, overdue_alert_minutes=$12, updated_at=CURRENT_TIMESTAMP, version=version+1
        WHERE tenant_id=$1`, values);
    } else {
      await client.query(`INSERT INTO customer_account_autodebit_settings(tenant_id,enabled,window_start,window_end,retry_interval_minutes,
          max_attempts,weekend_policy,include_overdue,max_catch_up_days,mandate_approval_required,updated_by,overdue_alert_minutes)
        VALUES($1,$2,$3::time,$4::time,$5,$6,$7,$8,$9,$10,$11,$12)`, values);
    }
    const { reason, version: _version, ...settings } = data;
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_AUTODEBIT_SETTINGS_UPDATED', 'organization', auth.tenantId,
      { previous: current.configured ? current : null, settings, reason });
    return { ...await readSettings(client, auth.tenantId), canConfigure: true };
  });
}

interface CandidateAccount {
  id: string; account_number: string; status: string; restriction: string; currency: string; branch_id: string;
  branch_name: string; regulatory_class: string; product_name: string; loan_payments_enabled: boolean;
  loan_autodebit_enabled: boolean;
}

async function borrowerAccounts(client: PoolClient, tenantId: string, clientId: string) {
  return (await client.query<CandidateAccount>(`SELECT a.id, a.account_number, a.status, a.restriction, a.currency, a.branch_id,
        b.name AS branch_name, t.regulatory_class, v.name AS product_name, v.loan_payments_enabled, v.loan_autodebit_enabled
      FROM customer_accounts a
      JOIN customer_account_parties p ON p.tenant_id=a.tenant_id AND p.account_id=a.id AND p.role='PRIMARY_HOLDER'
        AND p.valid_until IS NULL AND p.client_id=$2
      JOIN account_product_types t ON t.code=a.product_type
      JOIN account_product_versions v ON v.tenant_id=a.tenant_id AND v.id=a.product_version_id
      JOIN branches b ON b.tenant_id=a.tenant_id AND b.id=a.branch_id
     WHERE a.tenant_id=$1 AND a.status IN ('ACTIVE','SUSPENDED') ORDER BY a.account_number`, [tenantId, clientId])).rows;
}

async function readLoan(client: PoolClient, tenantId: string, loanId: string, assignedOnly: boolean, userId: string) {
  const loan = (await client.query<{ id: string; client_id: string; currency: string; status: string; loan_number: string }>(
    `SELECT l.id, l.client_id, l.currency, l.status::text AS status, l.loan_number FROM loans l
      WHERE l.tenant_id=$1 AND l.id=$2 AND ($3::boolean = false OR l.assigned_to = $4)`,
    [tenantId, loanId, assignedOnly, userId])).rows[0];
  if (!loan) fail(404, 'LOAN_NOT_FOUND', 'Préstamo no encontrado o fuera de tu cartera autorizada.');
  return loan;
}

async function accountReasons(client: PoolClient, tenantId: string, account: CandidateAccount, loanCurrency: string) {
  const reasons: string[] = [];
  if (account.status !== 'ACTIVE') reasons.push('STATUS');
  if (account.restriction === 'NO_DEBITS' || account.restriction === 'TOTAL') reasons.push('RESTRICTED');
  if (account.currency !== loanCurrency) reasons.push('CURRENCY');
  if (!account.loan_payments_enabled || !account.loan_autodebit_enabled) reasons.push('PRODUCT');
  if (!await classAuthorized(client, tenantId, account.regulatory_class)) reasons.push('AUTHORIZATION');
  if (!await liabilityConfigured(client, tenantId, account.branch_id, account.currency)) reasons.push('ACCOUNTING');
  return reasons;
}

/** Elegibilidad para registrar un mandato: cuentas del prestatario, documentos del expediente y mandato vigente. */
export async function autoDebitContext(req: Request) {
  const auth = authOf(req), query = autoDebitContextSchema.parse(req.query ?? {}), assignedOnly = assignedPortfolioOnly(req);
  return repository.withTenant(auth.tenantId, async client => {
    const loan = await readLoan(client, auth.tenantId, query.loanId, assignedOnly, auth.userId);
    const settings = await readSettings(client, auth.tenantId);
    const commercial = await resolveCommercialAccess(client, auth.tenantId);
    const accounts = [];
    for (const account of await borrowerAccounts(client, auth.tenantId, loan.client_id)) {
      const reasons = await accountReasons(client, auth.tenantId, account, loan.currency);
      accounts.push({ accountId: account.id, accountNumber: account.account_number, productName: account.product_name,
        currency: account.currency, branchName: account.branch_name, status: account.status, restriction: account.restriction,
        availableBalance: await availableFor(client, auth.tenantId, account.id, null), eligible: reasons.length === 0, reasons });
    }
    const documents = (await client.query(`SELECT d.id, d.title, d.document_type AS "documentType", d.version,
        d.created_at AS "createdAt" FROM loan_supporting_documents d
       WHERE d.tenant_id=$1 AND d.loan_id=$2 AND NOT d.is_archived ORDER BY d.created_at DESC LIMIT 50`,
    [auth.tenantId, loan.id])).rows;
    const live = (await client.query(`SELECT m.id FROM customer_account_autodebit_mandates m
       WHERE m.tenant_id=$1 AND m.loan_id=$2 AND m.status IN ('PENDING_APPROVAL','ACTIVE','SUSPENDED')`, [auth.tenantId, loan.id])).rows[0];
    const today = (await client.query<{ d: string }>('SELECT customer_account_autodebit_today_171($1)::text AS d', [auth.tenantId])).rows[0]!.d;
    return {
      loanId: loan.id, loanNumber: loan.loan_number, currency: loan.currency, loanPayable: isLiveLoanStatus(loan.status),
      holderIdentified: await holderIdentified(client, auth.tenantId, loan.client_id), commercialAvailable: commercial.available,
      settings: { enabled: settings.enabled, configured: settings.configured, mandateApprovalRequired: settings.mandateApprovalRequired,
        windowStart: settings.windowStart, windowEnd: settings.windowEnd, maxAttempts: settings.maxAttempts,
        retryIntervalMinutes: settings.retryIntervalMinutes, weekendPolicy: settings.weekendPolicy, includeOverdue: settings.includeOverdue },
      today, accounts, documents, liveMandateId: live?.id ?? null,
      canRegister: hasPermission(auth, 'accounts.autodebit.manage') && settings.enabled && commercial.available && !live
    };
  });
}

const mandateColumns = `m.id, m.account_id AS "accountId", a.account_number AS "accountNumber", m.loan_id AS "loanId",
  l.loan_number AS "loanNumber", m.client_id AS "clientId", c.first_name AS "holderFirstName", c.last_name AS "holderLastName",
  m.branch_id AS "branchId", b.name AS "branchName", m.currency, m.scope, m.max_amount::text AS "maxAmount",
  m.start_date::text AS "startDate", m.end_date::text AS "endDate", m.consent_method AS "consentMethod",
  m.consent_reference AS "consentReference", m.evidence_document_id AS "evidenceDocumentId", ed.title AS "evidenceTitle",
  m.archive_location AS "archiveLocation", m.consent_notes AS "consentNotes", m.identity_document_type AS "identityDocumentType",
  m.identity_document_last4 AS "identityDocumentLast4", m.requires_approval AS "requiresApproval", m.status,
  m.registered_by AS "registeredBy", ru.name AS "registeredByName", m.registered_at AS "registeredAt",
  m.decided_by AS "decidedBy", du.name AS "decidedByName", m.decided_at AS "decidedAt", m.decision_reason AS "decisionReason",
  m.suspended_by AS "suspendedBy", su.name AS "suspendedByName", m.suspended_at AS "suspendedAt", m.suspension_reason AS "suspensionReason",
  m.reactivated_by AS "reactivatedBy", m.reactivated_at AS "reactivatedAt", m.revoked_by AS "revokedBy", vu.name AS "revokedByName",
  m.revoked_at AS "revokedAt", m.revocation_reason AS "revocationReason", m.expired_at AS "expiredAt",
  m.replaces_mandate_id AS "replacesMandateId", m.version,
  (SELECT min(i.due_date)::text FROM installments i WHERE i.tenant_id=m.tenant_id AND i.loan_id=m.loan_id AND i.is_active
     AND i.status <> 'PAID' AND i.due_date >= greatest(m.start_date, customer_account_autodebit_today_171(m.tenant_id))
     AND (m.end_date IS NULL OR i.due_date <= m.end_date)) AS "nextDueDate",
  (SELECT x.status FROM customer_account_autodebit_executions x WHERE x.tenant_id=m.tenant_id AND x.mandate_id=m.id
     ORDER BY x.obligation_due_date DESC LIMIT 1) AS "lastExecutionStatus"`;
const mandateJoins = `FROM customer_account_autodebit_mandates m
  JOIN customer_accounts a ON a.tenant_id=m.tenant_id AND a.id=m.account_id
  JOIN loans l ON l.tenant_id=m.tenant_id AND l.id=m.loan_id
  JOIN clients c ON c.tenant_id=m.tenant_id AND c.id=m.client_id
  JOIN branches b ON b.tenant_id=m.tenant_id AND b.id=m.branch_id
  LEFT JOIN loan_supporting_documents ed ON ed.tenant_id=m.tenant_id AND ed.id=m.evidence_document_id
  LEFT JOIN users ru ON ru.id=m.registered_by LEFT JOIN users du ON du.id=m.decided_by
  LEFT JOIN users su ON su.id=m.suspended_by LEFT JOIN users vu ON vu.id=m.revoked_by`;

/** Sin `clients.view`, sin nombre del titular (mismo criterio que alertas y excepciones). */
function withHolderPrivacy<T extends Record<string, unknown>>(row: T, auth: ReturnType<typeof authOf>): T {
  return hasPermission(auth, 'clients.view') ? row : { ...row, holderFirstName: null, holderLastName: null };
}

/** Acciones que la pantalla puede ofrecer; el servidor y la base vuelven a decidir. */
function presentMandate(row: Record<string, unknown>, auth: ReturnType<typeof authOf>) {
  const self = auth.userId, status = row.status, manage = hasPermission(auth, 'accounts.autodebit.manage');
  const approve = hasPermission(auth, 'accounts.autodebit.approve');
  const independent = row.registeredBy !== self && row.suspendedBy !== self;
  return {
    ...withHolderPrivacy(row, auth),
    capabilities: {
      canApprove: status === 'PENDING_APPROVAL' && row.registeredBy !== self && approve,
      canReject: status === 'PENDING_APPROVAL' && row.registeredBy !== self && approve,
      canSuspend: status === 'ACTIVE' && manage,
      canReactivate: status === 'SUSPENDED' && (row.requiresApproval ? approve && independent : manage || approve),
      canRevoke: ['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED'].includes(String(status)) && manage,
      selfApprovalBlocked: status === 'PENDING_APPROVAL' && row.registeredBy === self
    }
  };
}

/** Con cartera asignada, solo los mandatos de préstamos asignados a quien consulta (fuera de alcance: 404). */
async function mandateById(client: PoolClient, auth: ReturnType<typeof authOf>, id: string, scopeUser: string | null = null) {
  const row = (await client.query(`SELECT ${mandateColumns} ${mandateJoins} WHERE m.tenant_id=$1 AND m.id=$2
      AND ($3::uuid IS NULL OR l.assigned_to = $3)`, [auth.tenantId, id, scopeUser])).rows[0];
  if (!row) fail(404, 'ACCOUNT_AUTODEBIT_MANDATE_NOT_FOUND', 'Débito automático no encontrado.');
  return presentMandate(row, auth);
}

async function lockedMandate(client: PoolClient, tenantId: string, id: string) {
  const row = (await client.query<{ id: string; account_id: string; loan_id: string; status: string; version: number;
    registered_by: string; requires_approval: boolean; suspended_by: string | null; consent_reference: string }>(
    `SELECT m.id, m.account_id, m.loan_id, m.status, m.version, m.registered_by, m.requires_approval, m.suspended_by,
        m.consent_reference
       FROM customer_account_autodebit_mandates m JOIN customer_accounts a ON a.tenant_id=m.tenant_id AND a.id=m.account_id
      WHERE m.tenant_id=$1 AND m.id=$2 FOR UPDATE OF m`, [tenantId, id])).rows[0];
  if (!row) fail(404, 'ACCOUNT_AUTODEBIT_MANDATE_NOT_FOUND', 'Débito automático no encontrado.');
  return row;
}

async function mandateAccountId(tenantId: string, id: string) {
  return repository.withTenant(tenantId, async client => {
    const row = (await client.query<{ account_id: string }>(`SELECT m.account_id FROM customer_account_autodebit_mandates m
        JOIN customer_accounts a ON a.tenant_id=m.tenant_id AND a.id=m.account_id WHERE m.tenant_id=$1 AND m.id=$2`, [tenantId, id])).rows[0];
    if (!row) fail(404, 'ACCOUNT_AUTODEBIT_MANDATE_NOT_FOUND', 'Débito automático no encontrado.');
    return row.account_id;
  });
}

/**
 * Registrar un mandato: consentimiento presencial con evidencia. Según la
 * configuración de la empresa nace pendiente de aprobación por otra persona o
 * activo. Nunca se cobra nada al registrar.
 */
export async function createAutoDebitMandate(req: Request) {
  const auth = authOf(req), data = mandateCreateSchema.parse(req.body), assignedOnly = assignedPortfolioOnly(req);
  const print = mandateFingerprint(auth.userId, data);
  const replay = await repository.withTenant(auth.tenantId, client => existingByKey(client, auth.tenantId, data, print));
  if (replay) return { replayed: true, ...await repository.withTenant(auth.tenantId, client => mandateById(client, auth, replay)) };
  if (!hasPermission(auth, 'accounts.autodebit.manage')) {
    fail(403, 'ACCOUNT_AUTODEBIT_FORBIDDEN', 'Registrar débitos automáticos requiere el permiso correspondiente.');
  }
  await assertDecisionAllowed(req, data.accountId, 'AUTODEBIT_MANDATE');
  const outcome = await repository.withTenant(auth.tenantId, async client => {
    const existing = await existingByKey(client, auth.tenantId, data, print);
    if (existing) return { id: existing, replayed: true };
    await assertCommercialAccess(client, auth.tenantId);
    const settings = await readSettings(client, auth.tenantId);
    if (!settings.enabled) fail(409, 'ACCOUNT_AUTODEBIT_DISABLED', 'La empresa no tiene habilitados los débitos automáticos.');
    const loan = await readLoan(client, auth.tenantId, data.loanId, assignedOnly, auth.userId);
    const account = (await borrowerAccounts(client, auth.tenantId, loan.client_id)).find(item => item.id === data.accountId);
    if (!account) fail(422, 'ACCOUNT_LOAN_PAYMENT_NOT_HOLDER', 'La cuenta debe ser del mismo cliente que figura como prestatario del préstamo.');
    if (!isLiveLoanStatus(loan.status)) fail(409, 'LOAN_NOT_ACTIVE', 'El préstamo no admite cobros en su estado actual.');
    const reasons = await accountReasons(client, auth.tenantId, account, loan.currency);
    if (reasons.length) {
      fail(409, 'ACCOUNT_AUTODEBIT_ACCOUNT_INELIGIBLE', `La cuenta no admite débitos automáticos de este préstamo (${reasons.join(', ')}).`);
    }
    const holder = (await client.query<{ document_type: string | null; document_number: string | null }>(
      `SELECT document_type::text AS document_type, document_number FROM clients WHERE tenant_id=$1 AND id=$2`,
      [auth.tenantId, loan.client_id])).rows[0];
    if (!holder?.document_number || !await holderIdentified(client, auth.tenantId, loan.client_id)) {
      fail(422, 'ACCOUNT_LOAN_PAYMENT_HOLDER_INVALID', 'El titular debe ser un cliente aprobado, vigente e identificado con documento.');
    }
    // K5-B (FC-K5-3): el mandato de una empresa se liga a su instrumento aprobado; la base lo revalida.
    const company = await companyHolder(client, auth.tenantId, account.id);
    if (company && !data.businessInstrumentId) {
      fail(409, 'BUSINESS_SAVINGS_MANDATE_INSTRUMENT_REQUIRED', 'El débito automático de una cuenta de empresa exige su mandato aprobado por los firmantes.');
    }
    if (!company && data.businessInstrumentId) {
      fail(422, 'BUSINESS_SAVINGS_MANDATE_INSTRUMENT_UNEXPECTED', 'El mandato empresarial solo aplica a cuentas de empresa.');
    }
    if (data.replacesMandateId) {
      const previous = (await client.query<{ status: string; loan_id: string }>(`SELECT status, loan_id FROM customer_account_autodebit_mandates
          WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, data.replacesMandateId])).rows[0];
      if (!previous || previous.loan_id !== loan.id || ['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED'].includes(previous.status)) {
        fail(409, 'ACCOUNT_AUTODEBIT_REPLACEMENT_INVALID', 'Revoca primero el débito automático anterior de este préstamo.');
      }
    }
    const id = randomUUID();
    await client.query(`INSERT INTO customer_account_autodebit_mandates(id,tenant_id,account_id,loan_id,client_id,branch_id,currency,scope,
        max_amount,start_date,end_date,consent_method,consent_reference,evidence_document_id,archive_location,consent_notes,
        identity_document_type,identity_document_last4,requires_approval,status,registered_by,replaces_mandate_id,idempotency_key,
        request_fingerprint,business_instrument_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,'DUE_INSTALLMENTS',$8::numeric,$9::date,$10::date,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
    [id, auth.tenantId, account.id, loan.id, loan.client_id, account.branch_id, account.currency, data.maxAmount, data.startDate,
      data.endDate, data.consent.method, data.consent.reference, data.consent.evidenceDocumentId, data.consent.archiveLocation,
      data.consent.notes, holder.document_type ?? 'UNKNOWN', documentLast4(holder.document_number), settings.mandateApprovalRequired,
      settings.mandateApprovalRequired ? 'PENDING_APPROVAL' : 'ACTIVE', auth.userId, data.replacesMandateId, data.idempotencyKey, print,
      data.businessInstrumentId]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_AUTODEBIT_MANDATE_REGISTERED', 'customer-account', account.id, {
      mandateId: id, loanId: loan.id, maxAmount: data.maxAmount, startDate: data.startDate, endDate: data.endDate,
      consentMethod: data.consent.method, consentReference: data.consent.reference, evidenceDocumentId: data.consent.evidenceDocumentId,
      identityVerified: true, informed: true, requiresApproval: settings.mandateApprovalRequired, replacesMandateId: data.replacesMandateId
    });
    return { id, replayed: false };
  });
  return { replayed: outcome.replayed, ...await repository.withTenant(auth.tenantId, client => mandateById(client, auth, outcome.id)) };
}

async function existingByKey(client: PoolClient, tenantId: string, data: MandateCreate, print: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 171))', [`${tenantId}:autodebit:${data.idempotencyKey}`]);
  const row = (await client.query<{ id: string; request_fingerprint: string }>(`SELECT id, request_fingerprint
      FROM customer_account_autodebit_mandates WHERE tenant_id=$1 AND idempotency_key=$2`, [tenantId, data.idempotencyKey])).rows[0];
  if (!row) return null;
  if (row.request_fingerprint !== print) fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otro débito automático.');
  return row.id;
}

type Transition = 'approve' | 'reject' | 'suspend' | 'reactivate' | 'revoke';
const TRANSITION_PERMISSION: Record<Transition, 'accounts.autodebit.manage' | 'accounts.autodebit.approve'> = {
  approve: 'accounts.autodebit.approve', reject: 'accounts.autodebit.approve', suspend: 'accounts.autodebit.manage',
  reactivate: 'accounts.autodebit.approve', revoke: 'accounts.autodebit.manage'
};
const AUDIT_ACTION: Record<Transition, string> = {
  approve: 'ACCOUNT_AUTODEBIT_MANDATE_APPROVED', reject: 'ACCOUNT_AUTODEBIT_MANDATE_REJECTED',
  suspend: 'ACCOUNT_AUTODEBIT_MANDATE_SUSPENDED', reactivate: 'ACCOUNT_AUTODEBIT_MANDATE_REACTIVATED',
  revoke: 'ACCOUNT_AUTODEBIT_MANDATE_REVOKED'
};

/**
 * Cambios de estado del mandato. La revocación impide cobros futuros; un cobro
 * ya en curso termina o se descarta según quién llegue primero al bloqueo del
 * mandato (el worker lo revalida antes de cobrar). Nada se borra.
 */
export async function transitionAutoDebitMandate(req: Request, action: Transition) {
  const auth = authOf(req), id = String(req.params.mandateId);
  const data = action === 'approve' ? mandateDecisionSchema.parse(req.body) : mandateReasonSchema.parse(req.body);
  const allowed = hasPermission(auth, TRANSITION_PERMISSION[action])
    // Sin aprobación exigida, quien gestiona también reactiva.
    || (action === 'reactivate' && hasPermission(auth, 'accounts.autodebit.manage'));
  if (!allowed) fail(403, 'ACCOUNT_AUTODEBIT_FORBIDDEN', 'No tienes permiso para esta acción sobre débitos automáticos.');
  await assertDecisionAllowed(req, await mandateAccountId(auth.tenantId, id), `AUTODEBIT_${action.toUpperCase()}`);
  const scopeUser = assignedPortfolioOnly(req) ? auth.userId : null;
  await repository.withTenant(auth.tenantId, async client => {
    await mandateById(client, auth, id, scopeUser);
    if (action === 'approve' || action === 'reactivate') await assertCommercialAccess(client, auth.tenantId);
    const row = await lockedMandate(client, auth.tenantId, id);
    if (row.version !== data.version) fail(409, 'ACCOUNT_AUTODEBIT_VERSION_CONFLICT', 'El débito automático cambió mientras lo revisabas.');
    const from: Record<Transition, string[]> = {
      approve: ['PENDING_APPROVAL'], reject: ['PENDING_APPROVAL'], suspend: ['ACTIVE'], reactivate: ['SUSPENDED'],
      revoke: ['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED']
    };
    if (!from[action].includes(row.status)) fail(409, 'ACCOUNT_AUTODEBIT_TRANSITION_INVALID', 'El débito automático no admite ese cambio de estado.');
    if ((action === 'approve' || action === 'reject') && row.registered_by === auth.userId) {
      fail(403, 'ACCOUNT_AUTODEBIT_SELF_APPROVAL', 'Quien registra un débito automático no puede decidirlo: corresponde a otra persona.');
    }
    if (action === 'reactivate' && row.requires_approval) {
      if (!hasPermission(auth, 'accounts.autodebit.approve')) fail(403, 'ACCOUNT_AUTODEBIT_FORBIDDEN', 'Reactivar requiere aprobar débitos automáticos.');
      if (row.suspended_by === auth.userId || row.registered_by === auth.userId) {
        fail(403, 'ACCOUNT_AUTODEBIT_SELF_APPROVAL', 'Reactiva otra persona distinta de quien registró o suspendió el débito automático.');
      }
    }
    const reason = data.reason;
    const statement: Record<Transition, string> = {
      approve: `status='ACTIVE', decided_by=$3, decision_reason=$4`,
      reject: `status='REJECTED', decided_by=$3, decision_reason=$4`,
      suspend: `status='SUSPENDED', suspended_by=$3, suspension_reason=$4`,
      reactivate: `status='ACTIVE', reactivated_by=$3`,
      revoke: `status='REVOKED', revoked_by=$3, revocation_reason=$4`
    };
    const values = action === 'reactivate' ? [auth.tenantId, id, auth.userId] : [auth.tenantId, id, auth.userId, reason];
    await client.query(`UPDATE customer_account_autodebit_mandates SET ${statement[action]}, version=version+1
      WHERE tenant_id=$1 AND id=$2`, values);
    await audit(client, auth.tenantId, auth.userId, AUDIT_ACTION[action], 'customer-account', row.account_id,
      { mandateId: id, loanId: row.loan_id, consentReference: row.consent_reference, reason });
  });
  return repository.withTenant(auth.tenantId, client => mandateById(client, auth, id, scopeUser));
}

export async function listAutoDebitMandates(req: Request) {
  const auth = authOf(req), filters = mandateListSchema.parse(req.query ?? {});
  const scopeUser = assignedPortfolioOnly(req) ? auth.userId : null;
  return repository.withTenant(auth.tenantId, async client => {
    const where = `WHERE m.tenant_id=$1 AND ($2::text IS NULL OR m.status=$2) AND ($3::uuid IS NULL OR m.loan_id=$3)
      AND ($4::uuid IS NULL OR m.account_id=$4) AND ($5::uuid IS NULL OR l.assigned_to=$5)`;
    const values = [auth.tenantId, filters.status ?? null, filters.loanId ?? null, filters.accountId ?? null, scopeUser];
    const rows = (await client.query(`SELECT ${mandateColumns} ${mandateJoins} ${where}
        ORDER BY CASE m.status WHEN 'PENDING_APPROVAL' THEN 0 WHEN 'ACTIVE' THEN 1 WHEN 'SUSPENDED' THEN 2 ELSE 3 END,
          m.registered_at DESC LIMIT $6 OFFSET $7`,
    [...values, filters.pageSize, (filters.page - 1) * filters.pageSize])).rows;
    const total = (await client.query<{ total: number }>(`SELECT count(*)::int AS total ${mandateJoins} ${where}`, values)).rows[0]!.total;
    return { items: rows.map(row => presentMandate(row, auth)), total, page: filters.page, pageSize: filters.pageSize };
  });
}

const executionColumns = `x.id, x.mandate_id AS "mandateId", m.consent_reference AS "consentReference", x.loan_id AS "loanId",
  l.loan_number AS "loanNumber", x.account_id AS "accountId", a.account_number AS "accountNumber",
  c.first_name AS "holderFirstName", c.last_name AS "holderLastName", x.obligation_due_date::text AS "obligationDueDate",
  x.scheduled_for::text AS "scheduledFor", x.status, x.attempts, x.max_attempts AS "maxAttempts",
  x.next_attempt_at AS "nextAttemptAt", x.last_outcome AS "lastOutcome", x.last_detail AS "lastDetail",
  x.loan_payment_id AS "loanPaymentId", x.payment_id AS "paymentId", x.receipt_number AS "receiptNumber",
  x.voucher_number AS "voucherNumber", x.amount::text AS amount, m.currency, x.created_at AS "createdAt",
  x.updated_at AS "updatedAt", x.completed_at AS "completedAt"`;
const executionJoins = `FROM customer_account_autodebit_executions x
  JOIN customer_account_autodebit_mandates m ON m.tenant_id=x.tenant_id AND m.id=x.mandate_id
  JOIN customer_accounts a ON a.tenant_id=x.tenant_id AND a.id=x.account_id
  JOIN loans l ON l.tenant_id=x.tenant_id AND l.id=x.loan_id
  JOIN clients c ON c.tenant_id=m.tenant_id AND c.id=m.client_id`;

async function attemptsOf(client: PoolClient, tenantId: string, executionIds: string[]) {
  if (!executionIds.length) return new Map<string, unknown[]>();
  const rows = (await client.query<{ executionId: string }>(`SELECT t.execution_id AS "executionId", t.attempt_no AS "attemptNo",
      t.outcome, t.amount_due::text AS "amountDue", t.available::text AS available, t.detail, t.worker,
      t.attempted_at AS "attemptedAt" FROM customer_account_autodebit_attempts t
     WHERE t.tenant_id=$1 AND t.execution_id = ANY($2::uuid[]) ORDER BY t.execution_id, t.attempt_no`, [tenantId, executionIds])).rows;
  const grouped = new Map<string, unknown[]>();
  for (const row of rows) grouped.set(row.executionId, [...(grouped.get(row.executionId) ?? []), row]);
  return grouped;
}

/** Ejecuciones con sus intentos: cobradas, sin importe, fallidas, pendientes o revertidas. */
export async function listAutoDebitExecutions(req: Request) {
  const auth = authOf(req), filters = executionListSchema.parse(req.query ?? {});
  const scopeUser = assignedPortfolioOnly(req) ? auth.userId : null;
  return repository.withTenant(auth.tenantId, async client => {
    const where = `WHERE x.tenant_id=$1 AND ($2::text IS NULL OR x.status=$2) AND ($3::uuid IS NULL OR x.mandate_id=$3)
      AND ($4::text <> 'FAILED' OR x.status IN ('FAILED','RETRY_PENDING'))
      AND ($4::text <> 'OPEN' OR x.status IN ('SCHEDULED','RETRY_PENDING')) AND ($5::uuid IS NULL OR l.assigned_to=$5)`;
    const values = [auth.tenantId, filters.status ?? null, filters.mandateId ?? null, filters.view, scopeUser];
    const rows = (await client.query<{ id: string }>(`SELECT ${executionColumns} ${executionJoins} ${where}
        ORDER BY x.obligation_due_date DESC, x.created_at DESC LIMIT $6 OFFSET $7`,
    [...values, filters.pageSize, (filters.page - 1) * filters.pageSize])).rows;
    const total = (await client.query<{ total: number }>(`SELECT count(*)::int AS total ${executionJoins} ${where}`, values)).rows[0]!.total;
    const attempts = await attemptsOf(client, auth.tenantId, rows.map(row => row.id));
    return { items: rows.map(row => ({ ...withHolderPrivacy(row, auth), attemptHistory: attempts.get(row.id) ?? [] })), total, page: filters.page,
      pageSize: filters.pageSize };
  });
}

export async function autoDebitMandateDetail(req: Request) {
  const auth = authOf(req), id = String(req.params.mandateId);
  const scopeUser = assignedPortfolioOnly(req) ? auth.userId : null;
  return repository.withTenant(auth.tenantId, async client => {
    const mandate = await mandateById(client, auth, id, scopeUser);
    const events = (await client.query(`SELECT e.from_status AS "fromStatus", e.to_status AS "toStatus", u.name AS "actorName",
        e.reason, e.recorded_at AS "recordedAt" FROM customer_account_autodebit_mandate_events e LEFT JOIN users u ON u.id=e.actor_id
       WHERE e.tenant_id=$1 AND e.mandate_id=$2 ORDER BY e.recorded_at, e.version`, [auth.tenantId, id])).rows;
    const executions = (await client.query<{ id: string }>(`SELECT ${executionColumns} ${executionJoins}
       WHERE x.tenant_id=$1 AND x.mandate_id=$2 ORDER BY x.obligation_due_date DESC LIMIT 60`, [auth.tenantId, id])).rows;
    const attempts = await attemptsOf(client, auth.tenantId, executions.map(row => row.id));
    return { ...mandate, events, executions: executions.map(row => ({ ...withHolderPrivacy(row, auth), attemptHistory: attempts.get(row.id) ?? [] })) };
  });
}
