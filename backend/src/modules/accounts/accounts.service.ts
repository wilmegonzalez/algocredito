import { assertAdmission } from '../business-savings/business-savings.service.js';
import { setComplianceActor } from '../compliance/compliance-context.js';
import { includesCustomerAccounts } from '../../shared/entitlements.contract.js';
import { getEffectiveEntitlements } from '../subscriptions/effective-entitlements.service.js';
import { createHash } from 'node:crypto';
import { ACCOUNT_IN_PORTFOLIO_SQL } from './account-portfolio-scope.js';
import { assertClientInScope } from '../customers/client-scope.js';
import { accountCapacity } from './account-capacity.service.js';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf, assignedPortfolioOnly } from '../../shared/http/request-helpers.js';
import { dateInTimeZone } from '../../shared/date-time.js';
import { audit } from '../../shared/utils.js';
import { withCommercialNumber } from '../numbering/numbering.engine.js';
import { companyWideRead } from '../../core/database/company-wide-read.js';
import {
  assertNewAccountActivity, assertCommercialAccess, assertTypeOpenable, classAuthorizationStatus, classAuthorized, fail, productType,
  commercialAccess, resolveCommercialAccess
} from './account-gates.js';
import {
  DEFAULT_TERMS, PRODUCT_TYPE_NUMBERING, TERM_KEYS, accountDecisionSchema,
  ACCOUNT_EXPORT_MAX_ROWS, accountListSchema, accountReportSchema, accountRequestSchema, accountRestrictionSchema, affiliationEndSchema, affiliationSchema,
  diligenceSatisfies, productCreateSchema, productStatusSchema, productVersionPublishSchema, productVersionSchema, requestFingerprint,
  terminologySchema, type DueDiligenceLevel, type ProductType
} from './accounts.rules.js';
import { LEDGER_STATE, accountBalanceColumns } from './account-ledger.rules.js';
import { toCsv, type ExportColumn } from '../exports/export-catalog.js';
import { accountActivityJoinSql } from './account-dormancy.js';
import { clientDisplayName, clientNameSql } from '../../shared/client-display-name.js';

type VersionInput = ReturnType<typeof productVersionSchema.parse>;

async function tenantToday(client: PoolClient, tenantId: string) {
  const org = await client.query<{ timezone: string }>('SELECT timezone FROM organizations WHERE id=$1', [tenantId]);
  if (!org.rows[0]) fail(404, 'TENANT_NOT_FOUND', 'Empresa no encontrada.');
  return dateInTimeZone(new Date(), org.rows[0].timezone);
}

const productColumns = `p.id, p.code, p.product_type AS "productType", p.status,
  p.current_version AS "currentVersion", p.created_at AS "createdAt", p.updated_at AS "updatedAt",
  t.label AS "productTypeLabel", t.regulatory_class AS "regulatoryClass", t.family,
  v.id AS "versionId", v.name, v.description, v.currency,
  v.requires_affiliation AS "requiresAffiliation", v.affiliation_type AS "affiliationType",
  v.min_due_diligence_level AS "minDueDiligenceLevel",
  v.requires_identity_document AS "requiresIdentityDocument",
  v.requires_opening_approval AS "requiresOpeningApproval",
  v.max_accounts_per_client AS "maxAccountsPerClient",
  v.min_opening_amount::text AS "minOpeningAmount", v.min_balance::text AS "minBalance",
  v.max_withdrawal_per_operation::text AS "maxWithdrawalPerOperation",
  v.max_withdrawal_per_day::text AS "maxWithdrawalPerDay",
  v.dual_control_threshold::text AS "dualControlThreshold", v.dormancy_days AS "dormancyDays",
  v.transfers_enabled AS "transfersEnabled", v.max_transfer_per_operation::text AS "maxTransferPerOperation",
  v.max_transfer_per_day::text AS "maxTransferPerDay", v.transfer_approval_threshold::text AS "transferApprovalThreshold",
  v.loan_payments_enabled AS "loanPaymentsEnabled", v.loan_payment_approval_threshold::text AS "loanPaymentApprovalThreshold",
  v.loan_autodebit_enabled AS "loanAutodebitEnabled"`;

async function insertVersion(client: PoolClient, tenantId: string, productId: string, version: number,
  input: VersionInput, actorId: string) {
  await client.query(`INSERT INTO account_product_versions(tenant_id,product_id,version,name,description,currency,
      requires_affiliation,affiliation_type,min_due_diligence_level,requires_identity_document,requires_opening_approval,
      max_accounts_per_client,min_opening_amount,min_balance,max_withdrawal_per_operation,max_withdrawal_per_day,
      dual_control_threshold,dormancy_days,change_reason,created_by,transfers_enabled,max_transfer_per_operation,
      max_transfer_per_day,transfer_approval_threshold,loan_payments_enabled,loan_payment_approval_threshold,loan_autodebit_enabled)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)`,
  [tenantId, productId, version, input.name, input.description, input.currency, input.requiresAffiliation,
    input.affiliationType, input.minDueDiligenceLevel, input.requiresIdentityDocument, input.requiresOpeningApproval,
    input.maxAccountsPerClient, input.minOpeningAmount, input.minBalance, input.maxWithdrawalPerOperation,
    input.maxWithdrawalPerDay, input.dualControlThreshold, input.dormancyDays, input.changeReason, actorId,
    input.transfersEnabled, input.maxTransferPerOperation, input.maxTransferPerDay, input.transferApprovalThreshold,
    input.loanPaymentsEnabled, input.loanPaymentApprovalThreshold, input.loanAutodebitEnabled]);
  await client.query('UPDATE account_products SET current_version=$3, updated_at=now() WHERE tenant_id=$1 AND id=$2',
    [tenantId, productId, version]);
}

async function readProduct(client: PoolClient, tenantId: string, productId: string) {
  const result = await client.query(`SELECT ${productColumns}
      FROM account_products p
      JOIN account_product_types t ON t.code = p.product_type
      LEFT JOIN account_product_versions v ON v.tenant_id = p.tenant_id AND v.product_id = p.id AND v.version = p.current_version
     WHERE p.tenant_id=$1 AND p.id=$2`, [tenantId, productId]);
  return result.rows[0];
}

// --- Disponibilidad y catálogo -------------------------------------------------

export async function availability(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    const commercial = await resolveCommercialAccess(client, auth.tenantId);
    if (commercial.available && !includesCustomerAccounts(await getEffectiveEntitlements(client, auth.tenantId))) { commercial.available=false; commercial.reason='ENTERPRISE_REQUIRED'; }
    const catalog = await client.query<{ code: string; label: string; requiresAuthorization: boolean }>(
      `SELECT code, label, requires_authorization AS "requiresAuthorization" FROM account_regulatory_classes ORDER BY code`);
    const classes = [];
    const authorizedByClass = new Map<string, boolean>();
    for (const item of catalog.rows) {
      const status = await classAuthorizationStatus(client, auth.tenantId, item.code);
      const authorized = item.code === 'DEPOSIT_TAKING'
        ? await classAuthorized(client, auth.tenantId, item.code)
        : status.authorized;
      authorizedByClass.set(item.code, authorized);
      classes.push({
        ...item,
        authorized,
        signatureVerified: status.signatureVerified,
        legacyUnsignedRecords: status.legacyUnsignedRecords,
        lastAction: status.latest?.action ?? null,
        authority: status.latest?.authority ?? null,
        licenseReference: status.latest?.licenseReference ?? null,
        validFrom: status.latest?.validFrom ?? null,
        validUntil: status.latest?.validUntil ?? null,
        legalValidUntil: status.latest?.legalValidUntil ?? null,
        keyId: status.latest?.keyId ?? null,
        importedVia: status.latest?.importedVia ?? null,
        recordedAt: status.latest?.importedAt ?? null
      });
    }
    const types = await client.query<{ code: string; regulatoryClass: string; isAvailable: boolean }>(
      `SELECT t.code, t.label, t.regulatory_class AS "regulatoryClass", t.family,
        t.numbering_module AS "numberingModule", t.is_available AS "isAvailable"
      FROM account_product_types t ORDER BY t.is_available DESC, t.code`);
    return {
      commercial,
      licenseMode: commercial.available ? 'FULL' : (await resolveCommercialAccess(client,auth.tenantId,'RETURN')).available ? 'EXIT' : 'READ_ONLY',
      capacity: await accountCapacity(client, auth.tenantId),
      classes,
      types: types.rows.map(type => {
        const authorized = authorizedByClass.get(type.regulatoryClass) === true;
        return { ...type, authorized, canConfigure: commercial.available && type.isAvailable && authorized };
      }),
      monetaryOperations: LEDGER_STATE.monetaryOperations
    };
  });
}

// --- Nomenclatura --------------------------------------------------------------

export async function terminology(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    const rows = await client.query<{ term_key: string; label: string }>(
      'SELECT term_key, label FROM tenant_terminology WHERE tenant_id=$1', [auth.tenantId]);
    const labels: Record<string, string> = { ...DEFAULT_TERMS };
    for (const row of rows.rows) labels[row.term_key] = row.label;
    return { labels, defaults: DEFAULT_TERMS };
  });
}

export async function updateTerminology(req: Request) {
  const auth = authOf(req), data = terminologySchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async client => {
    const changed: string[] = [];
    for (const key of TERM_KEYS) {
      const label = data.labels[key];
      if (label === undefined) continue;
      if (label === DEFAULT_TERMS[key]) {
        const removed = await client.query('DELETE FROM tenant_terminology WHERE tenant_id=$1 AND term_key=$2', [auth.tenantId, key]);
        if (removed.rowCount) changed.push(key);
        continue;
      }
      const upsert = await client.query(`INSERT INTO tenant_terminology(tenant_id,term_key,label,updated_by)
          VALUES($1,$2,$3,$4)
          ON CONFLICT (tenant_id, term_key) DO UPDATE SET label=EXCLUDED.label, version=tenant_terminology.version+1,
            updated_by=EXCLUDED.updated_by, updated_at=now()
          WHERE tenant_terminology.label <> EXCLUDED.label`,
      [auth.tenantId, key, label, auth.userId]);
      if (upsert.rowCount) changed.push(key);
    }
    if (changed.length) {
      await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_TERMINOLOGY_UPDATED', 'account-terminology',
        auth.tenantId, { keys: changed });
    }
    return { changed };
  }).then(async result => ({ ...result, ...(await terminology(req)) }));
}

// --- Productos -----------------------------------------------------------------

export async function listProducts(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    const result = await client.query(`SELECT ${productColumns}
        FROM account_products p
        JOIN account_product_types t ON t.code = p.product_type
        LEFT JOIN account_product_versions v ON v.tenant_id=p.tenant_id AND v.product_id=p.id AND v.version=p.current_version
       WHERE p.tenant_id=$1 ORDER BY p.status, p.code`, [auth.tenantId]);
    return { items: result.rows };
  });
}

export async function productDetail(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    const product = await readProduct(client, auth.tenantId, String(req.params.productId));
    if (!product) fail(404, 'ACCOUNT_PRODUCT_NOT_FOUND', 'Producto no encontrado.');
    const versions = await client.query(`SELECT v.version, v.name, v.change_reason AS "changeReason", v.created_by AS "createdBy",
        u.name AS "createdByName", v.created_at AS "createdAt"
        FROM account_product_versions v LEFT JOIN users u ON u.id = v.created_by
       WHERE v.tenant_id=$1 AND v.product_id=$2 ORDER BY v.version DESC`,
    [auth.tenantId, product.id]);
    return { ...product, versions: versions.rows };
  });
}

export async function createProduct(req: Request) {
  const auth = authOf(req), data = productCreateSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async client => {
    await assertNewAccountActivity(client, auth.tenantId);
    const type = await assertTypeOpenable(client, auth.tenantId, data.productType);
    if (type.regulatoryClass === 'DEPOSIT_TAKING' && !data.version.requiresOpeningApproval) {
      fail(422, 'ACCOUNT_PRODUCT_APPROVAL_REQUIRED', 'Un producto de captación exige aprobación independiente de la apertura.');
    }
    await client.query('SAVEPOINT account_product_code');
    let productId: string;
    try {
      const inserted = await client.query<{ id: string }>(
        'INSERT INTO account_products(tenant_id,code,product_type,created_by) VALUES($1,$2,$3,$4) RETURNING id',
        [auth.tenantId, data.code, data.productType, auth.userId]);
      productId = inserted.rows[0]!.id;
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT account_product_code');
      if ((error as { code?: string }).code === '23505') fail(409, 'ACCOUNT_PRODUCT_CODE_TAKEN', 'Ya existe un producto con ese código.');
      throw error;
    }
    await client.query('RELEASE SAVEPOINT account_product_code');
    await insertVersion(client, auth.tenantId, productId, 1, data.version, auth.userId);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_PRODUCT_CREATED', 'account-product', productId,
      { code: data.code, productType: data.productType, version: 1, reason: data.version.changeReason });
    return readProduct(client, auth.tenantId, productId);
  });
}

export async function publishProductVersion(req: Request) {
  const auth = authOf(req);
  const { expectedVersion, ...body } = productVersionPublishSchema.parse(req.body ?? {});
  const data = productVersionSchema.parse(body);
  return repository.withTenant(auth.tenantId, async client => {
    await assertNewAccountActivity(client, auth.tenantId);
    const locked = await client.query<{ id: string; product_type: ProductType; current_version: number }>(
      'SELECT id, product_type, current_version FROM account_products WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [auth.tenantId, String(req.params.productId)]);
    const product = locked.rows[0];
    if (!product) fail(404, 'ACCOUNT_PRODUCT_NOT_FOUND', 'Producto no encontrado.');
    if (expectedVersion !== undefined && expectedVersion !== product.current_version) {
      fail(409, 'ACCOUNT_PRODUCT_VERSION_STALE',
        `Otra persona publicó la versión ${product.current_version} de este producto mientras lo editabas. Vuelve a abrirlo para partir de la versión vigente.`);
    }
    const type = await assertTypeOpenable(client, auth.tenantId, product.product_type);
    if (type.regulatoryClass === 'DEPOSIT_TAKING' && !data.requiresOpeningApproval) {
      fail(422, 'ACCOUNT_PRODUCT_APPROVAL_REQUIRED', 'Un producto de captación exige aprobación independiente de la apertura.');
    }
    const version = product.current_version + 1;
    await insertVersion(client, auth.tenantId, product.id, version, data, auth.userId);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_PRODUCT_VERSION_PUBLISHED', 'account-product', product.id,
      { version, previousVersion: product.current_version, reason: data.changeReason });
    return readProduct(client, auth.tenantId, product.id);
  });
}

export async function changeProductStatus(req: Request) {
  const auth = authOf(req), data = productStatusSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async client => {
    await assertNewAccountActivity(client, auth.tenantId);
    const updated = await client.query<{ id: string; previous: string }>(
      `UPDATE account_products p SET status=$3, updated_at=now()
         FROM (SELECT id, status AS previous FROM account_products WHERE tenant_id=$1 AND id=$2 FOR UPDATE) old
        WHERE p.tenant_id=$1 AND p.id=old.id RETURNING p.id, old.previous`,
      [auth.tenantId, String(req.params.productId), data.status]);
    const row = updated.rows[0];
    if (!row) fail(404, 'ACCOUNT_PRODUCT_NOT_FOUND', 'Producto no encontrado.');
    if (row.previous !== data.status) {
      await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_PRODUCT_STATUS_CHANGED', 'account-product', row.id,
        { previousStatus: row.previous, newStatus: data.status, reason: data.reason });
    }
    return readProduct(client, auth.tenantId, row.id);
  });
}

// --- Cuentas -------------------------------------------------------------------

const accountColumns = `a.id, a.account_number AS "accountNumber", a.status, a.restriction, a.currency,
  a.product_id AS "productId", a.product_version_id AS "productVersionId", a.product_type AS "productType",
  a.branch_id AS "branchId", b.name AS "branchName", a.requested_by AS "requestedBy", (SELECT name FROM users WHERE id=a.requested_by) AS "requestedByName", a.requested_at AS "requestedAt",
  a.request_reason AS "requestReason", a.decided_by AS "decidedBy", a.decided_at AS "decidedAt",
  a.decision_reason AS "decisionReason", a.activated_at AS "activatedAt", a.closed_by AS "closedBy",
  a.closed_at AS "closedAt", a.close_reason AS "closeReason", a.version, a.updated_at AS "updatedAt",
  p.code AS "productCode", v.name AS "productName", v.version AS "productVersion",
  v.requires_opening_approval AS "requiresOpeningApproval", t.family,
  holder.client_id AS "holderClientId", c.first_name AS "holderFirstName", c.last_name AS "holderLastName",
  c.party_type AS "holderPartyType",
  v.dormancy_days AS "dormancyDays", activity.last_activity_on::text AS "lastCustomerActivityOn",
  activity.dormant_on::text AS "dormantOn", activity.state AS "activityState",
  ${accountBalanceColumns}`;
const accountJoins = `FROM customer_accounts a
  JOIN account_products p ON p.tenant_id=a.tenant_id AND p.id=a.product_id
  JOIN account_product_versions v ON v.tenant_id=a.tenant_id AND v.id=a.product_version_id
  JOIN account_product_types t ON t.code=a.product_type
  JOIN branches b ON b.tenant_id=a.tenant_id AND b.id=a.branch_id
  LEFT JOIN customer_account_parties holder ON holder.tenant_id=a.tenant_id AND holder.account_id=a.id
    AND holder.role='PRIMARY_HOLDER' AND holder.valid_until IS NULL
  LEFT JOIN clients c ON c.tenant_id=holder.tenant_id AND c.id=holder.client_id
  ${accountActivityJoinSql('a', 'v')}`;

interface DecisionContext { conflicted: Set<string>; declarationCurrent: boolean; licenseMode: 'FULL' | 'EXIT' | 'READ_ONLY' }

/**
 * Conflictos de interés (161): la base decide si el actor tiene relación con
 * alguna parte de cada cuenta y si su declaración está vigente. La pantalla
 * solo refleja esas capacidades; la guarda de la base vuelve a comprobarlo.
 */
async function decisionContext(client: PoolClient, tenantId: string, accountIds: string[], actorId: string): Promise<DecisionContext> {
  const declaration = await client.query<{ current: boolean }>(
    'SELECT user_conflict_declaration_current_161($1,$2) AS current', [tenantId, actorId]);
  const conflicted = accountIds.length ? await client.query<{ id: string }>(
    `SELECT id FROM unnest($2::uuid[]) AS account(id) WHERE account_actor_conflicted_161($1, account.id, $3)`,
    [tenantId, accountIds, actorId]) : { rows: [] };
  const e=await getEffectiveEntitlements(client,tenantId);
  const licenseMode = commercialAccess(e).available ? 'FULL' : commercialAccess(e,'RETURN').available ? 'EXIT' : 'READ_ONLY';
  return { licenseMode, conflicted: new Set(conflicted.rows.map(row => row.id)), declarationCurrent: declaration.rows[0]?.current === true };
}

function presentAccount(row: Record<string, unknown>, auth?: ReturnType<typeof authOf>, context?: DecisionContext) {
  const pending = row.status === 'PENDING_APPROVAL';
  const open = row.status === 'ACTIVE' || row.status === 'SUSPENDED';
  const conflictBlocked = context?.conflicted.has(String(row.id)) ?? false;
  const sensitive = auth ? (hasPermission(auth, 'accounts.approve') || hasPermission(auth, 'accounts.manage')
    || hasPermission(auth, 'accounts.holds.manage') || hasPermission(auth, 'accounts.deposits.create')
    || hasPermission(auth, 'accounts.withdrawals.request') || hasPermission(auth, 'accounts.withdrawals.execute')
    || hasPermission(auth, 'accounts.withdrawals.approve') || hasPermission(auth, 'accounts.withdrawals.reject')
    || hasPermission(auth, 'accounts.transfers.create') || hasPermission(auth, 'accounts.transfers.approve')
    || hasPermission(auth, 'accounts.loan-payments.create') || hasPermission(auth, 'accounts.loan-payments.approve')
    || hasPermission(auth, 'accounts.autodebit.manage') || hasPermission(auth, 'accounts.autodebit.approve')) : false;
  const declarationRequired = sensitive && context ? !context.declarationCurrent : false;
  const free = !conflictBlocked && !declarationRequired && context?.licenseMode !== 'READ_ONLY';
  const newActivity = free && (context?.licenseMode ?? 'FULL') === 'FULL';
  return {
    ...row,
    ...LEDGER_STATE,
    licenseMode: context?.licenseMode,
    capabilities: auth ? {
      canApprove: newActivity && pending && hasPermission(auth, 'accounts.approve')
        && !(row.requiresOpeningApproval && row.requestedBy === auth.userId),
      canReject: free && pending && hasPermission(auth, 'accounts.approve')
        && !(row.requiresOpeningApproval && row.requestedBy === auth.userId),
      canSuspend: free && row.status === 'ACTIVE' && hasPermission(auth, 'accounts.manage'),
      canReactivate: newActivity && row.status === 'SUSPENDED' && hasPermission(auth, 'accounts.manage'),
      canRestrict: free && open && hasPermission(auth, 'accounts.manage'),
      canClose: free && open && hasPermission(auth, 'accounts.manage') && row.ledgerBalance === '0.00',
      // 187: cierre en un paso entregando el saldo en caja o a otra cuenta del titular.
      canCloseWithBalance: free && row.status === 'ACTIVE' && row.restriction !== 'NO_DEBITS' && row.restriction !== 'TOTAL'
        && hasPermission(auth, 'accounts.manage') && row.ledgerBalance !== '0.00'
        && (hasPermission(auth, 'accounts.withdrawals.request') || hasPermission(auth, 'accounts.transfers.create')),
      canReleaseHolds: free && open && hasPermission(auth, 'accounts.holds.manage'),
      canPlaceHold: newActivity && open && hasPermission(auth, 'accounts.holds.manage'),
      // 163: depósito en efectivo; la base y Caja vuelven a validar todo al registrar.
      canDeposit: newActivity && row.status === 'ACTIVE' && row.restriction !== 'NO_CREDITS' && row.restriction !== 'TOTAL'
        && hasPermission(auth, 'accounts.deposits.create'),
      // 164: retiro en efectivo (directo o solicitud sujeta a aprobación).
      canWithdraw: free && row.status === 'ACTIVE' && row.restriction !== 'NO_DEBITS' && row.restriction !== 'TOTAL'
        && hasPermission(auth, 'accounts.withdrawals.request'),
      // 169: transferencia interna desde esta cuenta (origen); la base vuelve a validar ambas cuentas.
      canTransfer: newActivity && row.status === 'ACTIVE' && row.restriction !== 'NO_DEBITS' && row.restriction !== 'TOTAL'
        && hasPermission(auth, 'accounts.transfers.create'),
      // 168: estado de cuenta formal; es un documento, no una decisión sobre la cuenta.
      canIssueStatement: context?.licenseMode !== 'READ_ONLY' && Boolean(row.activatedAt) && hasPermission(auth, 'accounts.statements.issue'),
      selfApprovalBlocked: pending && Boolean(row.requiresOpeningApproval) && row.requestedBy === auth.userId,
      conflictBlocked,
      declarationRequired
    } : undefined
  };
}

async function readAccount(client: PoolClient, tenantId: string, accountId: string) {
  const result = await client.query(`SELECT ${accountColumns} ${accountJoins} WHERE a.tenant_id=$1 AND a.id=$2`,
    [tenantId, accountId]);
  return result.rows[0];
}

type AccountFilters = { status?: string; productId?: string; clientId?: string; search?: string; activity?: string };

/**
 * Condición del listado de cuentas: filtros, cartera asignada y búsqueda. La usan el listado, los totales y la
 * exportación, para que los tres hablen del mismo conjunto. Empresa y sucursal las limita además RLS.
 */
function accountListCondition(req: Request, filters: AccountFilters) {
  const auth = authOf(req);
  return scopedAccountListCondition(auth.tenantId, auth.userId, assignedPortfolioOnly(req), filters);
}

function scopedAccountListCondition(tenantId: string, userId: string, assignedOnly: boolean, filters: AccountFilters) {
  const where = ['a.tenant_id=$1'];
  const values: unknown[] = [tenantId];
  const add = (clause: string, value: unknown) => { values.push(value); where.push(clause.replace('?', `$${values.length}`)); };
  if (filters.status) add('a.status=?', filters.status);
  if (filters.productId) add('a.product_id=?', filters.productId);
  if (filters.clientId) add('holder.client_id=?', filters.clientId);
  // Inactividad: estado calculado al leer con la misma regla que los avisos (account-dormancy).
  if (filters.activity) add('activity.state=?', filters.activity);
  if (assignedOnly) {
    values.push(userId);
    where.push(ACCOUNT_IN_PORTFOLIO_SQL('a', `$${values.length}`));
  }
  if (filters.search) {
    values.push(`%${filters.search.replace(/[\\%_]/g, '\\$&')}%`);
    where.push(`(a.account_number ILIKE $${values.length} OR ${clientNameSql('c')} ILIKE $${values.length}
      OR v.name ILIKE $${values.length} OR p.code ILIKE $${values.length} OR b.name ILIKE $${values.length}
      OR (SELECT name FROM users WHERE id=a.requested_by) ILIKE $${values.length})`);
  }
  return { condition: where.join(' AND '), values };
}

export async function listAccounts(req: Request) {
  const auth = authOf(req), filters = accountListSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const { condition, values } = accountListCondition(req, filters);
    const total = await client.query<{ total: number }>(`SELECT count(*)::int AS total ${accountJoins} WHERE ${condition}`, values);
    values.push(filters.pageSize, (filters.page - 1) * filters.pageSize);
    const rows = await client.query(`SELECT ${accountColumns} ${accountJoins} WHERE ${condition}
        ORDER BY a.requested_at DESC, a.id LIMIT $${values.length - 1} OFFSET $${values.length}`, values);
    const context = await decisionContext(client, auth.tenantId, rows.rows.map(row => row.id), auth.userId);
    return { items: rows.rows.map(row => presentAccount(row, auth, context)), total: total.rows[0]!.total,
      page: filters.page, pageSize: filters.pageSize, monetaryOperations: LEDGER_STATE.monetaryOperations };
  });
}

/**
 * Totales del listado filtrado, por moneda (nunca se suman monedas distintas). Saldo contable y retenido salen de
 * las funciones canónicas del subledger (162), igual que cada fila; el contable total es lo que la cartera debe a
 * sus titulares. El disponible no se suma: descuenta el mínimo de cada producto y solo tiene sentido por cuenta.
 */
export async function accountsSummary(req: Request) {
  const auth = authOf(req), filters = accountReportSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const { condition, values } = accountListCondition(req, filters);
    return { totals: await accountBalanceTotals(client, condition, values) };
  });
}

async function accountBalanceTotals(client: PoolClient, condition: string, values: unknown[]) {
  const totals = await client.query<{
    currency: string; accounts: number; activeAccounts: number; dormantAccounts: number;
    ledgerBalance: string; heldBalance: string;
  }>(`SELECT a.currency, count(*)::int AS accounts,
        count(*) FILTER (WHERE a.status='ACTIVE')::int AS "activeAccounts",
        count(*) FILTER (WHERE activity.state='DORMANT')::int AS "dormantAccounts",
        COALESCE(sum(customer_account_ledger_balance_162(a.tenant_id, a.id)), 0)::numeric(20,2)::text AS "ledgerBalance",
        COALESCE(sum(customer_account_held_balance_162(a.tenant_id, a.id)), 0)::numeric(20,2)::text AS "heldBalance"
      ${accountJoins} WHERE ${condition} GROUP BY a.currency ORDER BY a.currency`, values);
  return totals.rows;
}

const ACCOUNT_STATUS_LABEL: Record<string, string> = {
  PENDING_APPROVAL: 'Pendiente de aprobación', ACTIVE: 'Activa', SUSPENDED: 'Suspendida', CLOSED: 'Cerrada', REJECTED: 'Rechazada'
};
const ACCOUNT_RESTRICTION_LABEL: Record<string, string> = {
  NONE: 'Sin restricción', NO_DEBITS: 'Sin débitos', NO_CREDITS: 'Sin créditos', TOTAL: 'Total'
};
const ACCOUNT_EXPORT_COLUMNS: ExportColumn[] = [
  { key: 'accountNumber', label: 'Número' }, { key: 'holder', label: 'Titular' }, { key: 'product', label: 'Producto' },
  { key: 'branch', label: 'Sucursal' }, { key: 'status', label: 'Estado' }, { key: 'restriction', label: 'Restricción' },
  { key: 'currency', label: 'Moneda' }, { key: 'ledgerBalance', label: 'Saldo contable' },
  { key: 'heldBalance', label: 'Retenido' }, { key: 'availableBalance', label: 'Disponible' },
  { key: 'activatedAt', label: 'Activada' }, { key: 'closedAt', label: 'Cerrada' },
  { key: 'lastActivity', label: 'Última actividad del titular' }, { key: 'activity', label: 'Inactividad' }
];
const ACTIVITY_LABEL: Record<string, string> = {
  NOT_APPLICABLE: '', ACTIVE: 'Al día', APPROACHING: 'Próxima a inactividad', DORMANT: 'Inactiva'
};

export async function readAccountBalanceReport(client: PoolClient, scope: {
  tenantId: string; userId: string; assignedOnly: boolean; names: boolean;
}, filters: Pick<AccountFilters, 'status' | 'clientId'>, branchId: string, page: number, limit: number) {
  const base = scopedAccountListCondition(scope.tenantId, scope.userId, scope.assignedOnly, {
    ...filters,
    status: filters.status === 'DORMANT' || filters.status === 'RESTRICTED' ? undefined : filters.status,
    activity: filters.status === 'DORMANT' ? 'DORMANT' : undefined
  });
  const values = [...base.values, branchId || null];
  const restricted = filters.status === 'RESTRICTED' ? " AND a.restriction<>'NONE'" : '';
  const condition = `${base.condition}${restricted} AND ($${values.length}::uuid IS NULL OR a.branch_id=$${values.length})`;
  const totals = await accountBalanceTotals(client, condition, values);
  const rows = await client.query(`SELECT ${accountColumns} ${accountJoins} WHERE ${condition}
    ORDER BY a.account_number NULLS LAST, a.requested_at, a.id LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
  [...values, limit, (page - 1) * limit]);
  return { items: rows.rows.map(row => ({
    accountId: row.id, accountNumber: row.accountNumber,
    holder: scope.names ? clientDisplayName({ firstName: row.holderFirstName, lastName: row.holderLastName }) : null,
    product: row.productName, branch: row.branchName, status: ACCOUNT_STATUS_LABEL[row.status] ?? row.status,
    restriction: ACCOUNT_RESTRICTION_LABEL[row.restriction] ?? row.restriction, currency: row.currency,
    ledgerBalance: row.ledgerBalance, heldBalance: row.heldBalance,
    activity: ACTIVITY_LABEL[row.activityState] ?? '',
    activatedAt: row.activatedAt ? new Date(row.activatedAt).toISOString() : null,
    closedAt: row.closedAt ? new Date(row.closedAt).toISOString() : null
  })), total: totals.reduce((count, row) => count + row.accounts, 0), totals };
}

/** Institutional projection of the same persisted events shown in account detail. */
export async function readAccountLifecycleReport(client: PoolClient, scope: {
  tenantId: string; userId: string; assignedOnly: boolean;
}, filters: { from: string; to: string; branchId: string; status: string }, page: number, limit: number) {
  const values = [scope.tenantId, filters.from, filters.to, filters.branchId || null, filters.status, scope.assignedOnly, scope.userId];
  const source = `FROM customer_account_status_events event
    JOIN customer_accounts a ON a.tenant_id=event.tenant_id AND a.id=event.account_id
    JOIN organizations institution ON institution.id=event.tenant_id
    JOIN branches branch ON branch.tenant_id=a.tenant_id AND branch.id=a.branch_id
    WHERE event.tenant_id=$1 AND ($4::uuid IS NULL OR a.branch_id=$4)
      AND event.event_type IN ('REQUESTED','APPROVED','REJECTED','CLOSED')
      AND ($5::text='' OR event.event_type=$5)
      AND event.created_at >= ($2::date::timestamp AT TIME ZONE institution.timezone)
      AND event.created_at < (($3::date+1)::timestamp AT TIME ZONE institution.timezone)
      AND (NOT $6::boolean OR ${ACCOUNT_IN_PORTFOLIO_SQL('a', '$7::uuid')})`;
  const result = await client.query(`SELECT event.id, a.id AS "accountId", a.account_number AS "accountNumber",
      branch.name AS branch, event.event_type AS "eventType", event.new_status AS status,
      (event.created_at AT TIME ZONE institution.timezone)::date::text AS "eventDate", count(*) OVER()::int AS total
    ${source} ORDER BY event.created_at DESC, event.id LIMIT $8 OFFSET $9`, [...values, limit, (page-1)*limit]);
  const total = result.rows[0]?.total ?? (page > 1
    ? (await client.query(`SELECT count(*)::int AS total ${source}`, values)).rows[0]?.total ?? 0 : 0);
  return { total, items: result.rows.map(({ total: _total, ...row }) => row) };
}

/**
 * Reporte de saldos de cuentas: todo el resultado filtrado, con el mismo alcance que el listado. El nombre del
 * titular solo sale con `clients.view` (política de reportes con clientes identificables); sin él la columna se
 * conserva vacía para que el archivo tenga siempre la misma forma. No incluye documentos de identidad. La entrega
 * se audita en la misma transacción y, si la bitácora falla, no hay archivo. El disponible solo se informa en
 * cuentas abiertas: en las demás no hay fondos que disponer.
 */
export async function exportAccounts(req: Request) {
  const auth = authOf(req), filters = accountReportSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const { condition, values } = accountListCondition(req, filters);
    const total = await client.query<{ total: number }>(`SELECT count(*)::int AS total ${accountJoins} WHERE ${condition}`, values);
    const count = total.rows[0]!.total;
    if (count > ACCOUNT_EXPORT_MAX_ROWS) {
      fail(422, 'ACCOUNTS_EXPORT_TOO_LARGE', `El resultado supera ${ACCOUNT_EXPORT_MAX_ROWS} cuentas: acota los filtros.`);
    }
    const rows = await client.query(`SELECT ${accountColumns} ${accountJoins} WHERE ${condition}
        ORDER BY a.account_number NULLS LAST, a.requested_at, a.id`, values);
    const names = hasPermission(auth, 'clients.view');
    await audit(client, auth.tenantId, auth.userId, 'REPORT_EXPORTED', 'organization', auth.tenantId, {
      report: 'ACCOUNT_BALANCES', format: 'CSV', rows: count, holderNamesIncluded: names,
      filters: { status: filters.status ?? null, productId: filters.productId ?? null, clientId: filters.clientId ?? null,
        activity: filters.activity ?? null, search: Boolean(filters.search) }
    });
    return toCsv(ACCOUNT_EXPORT_COLUMNS, rows.rows.map(row => ({
      accountNumber: row.accountNumber ?? 'Sin número',
      holder: names ? clientDisplayName({ firstName: row.holderFirstName, lastName: row.holderLastName }) : '',
      product: row.productName, branch: row.branchName,
      status: ACCOUNT_STATUS_LABEL[row.status] ?? row.status,
      restriction: ACCOUNT_RESTRICTION_LABEL[row.restriction] ?? row.restriction,
      currency: row.currency, ledgerBalance: row.ledgerBalance, heldBalance: row.heldBalance,
      availableBalance: row.status === 'ACTIVE' || row.status === 'SUSPENDED' ? row.availableBalance : '',
      activatedAt: row.activatedAt ? new Date(row.activatedAt).toISOString() : '',
      closedAt: row.closedAt ? new Date(row.closedAt).toISOString() : '',
      lastActivity: row.lastCustomerActivityOn ?? '',
      activity: ACTIVITY_LABEL[row.activityState] ?? ''
    })), true);
  });
}

export async function accountDetail(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    const account = await readAccount(client, auth.tenantId, String(req.params.accountId));
    if (!account) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
    const parties = await client.query(`SELECT party.id, party.client_id AS "clientId", party.role,
        party.valid_from AS "validFrom", party.valid_until AS "validUntil",
        c.first_name AS "firstName", c.last_name AS "lastName"
      FROM customer_account_parties party
      JOIN clients c ON c.tenant_id=party.tenant_id AND c.id=party.client_id
      WHERE party.tenant_id=$1 AND party.account_id=$2 ORDER BY party.valid_from`, [auth.tenantId, account.id]);
    const events = await client.query(`SELECT e.id, e.event_type AS "eventType", e.previous_status AS "previousStatus",
        e.new_status AS "newStatus", e.previous_restriction AS "previousRestriction", e.new_restriction AS "newRestriction",
        e.reason, e.created_at AS "createdAt", e.actor_id AS "actorId", u.name AS "actorName"
      FROM customer_account_status_events e
      LEFT JOIN users u ON u.id=e.actor_id
      WHERE e.tenant_id=$1 AND e.account_id=$2 ORDER BY e.created_at, e.id`, [auth.tenantId, account.id]);
    const context = await decisionContext(client, auth.tenantId, [account.id], auth.userId);
    return { ...presentAccount(account, auth, context), parties: parties.rows, events: events.rows };
  });
}

export async function clientAccounts(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    await assertClientInScope(client, req, String(req.params.clientId), { hideArchived: true });
    const owner = await client.query('SELECT id FROM clients WHERE tenant_id=$1 AND id=$2', [auth.tenantId, String(req.params.clientId)]);
    if (!owner.rowCount) fail(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
    const rows = await client.query(`SELECT ${accountColumns} ${accountJoins}
        WHERE a.tenant_id=$1 AND holder.client_id=$2 ORDER BY a.requested_at DESC`, [auth.tenantId, owner.rows[0].id]);
    const context = await decisionContext(client, auth.tenantId, rows.rows.map(row => row.id), auth.userId);
    return { items: rows.rows.map(row => presentAccount(row, auth, context)), monetaryOperations: LEDGER_STATE.monetaryOperations };
  });
}

/**
 * Cuentas propias (161): solo las de clientes vinculados al usuario con un
 * vínculo CONFIRMED por otra persona. Solo lectura, sin accounts.view, sin
 * capacidades ni parámetros del navegador que definan la titularidad.
 */
export async function myAccounts(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, client => companyWideRead(client, async () => {
    const rows = await client.query(`SELECT a.id, a.account_number AS "accountNumber", a.status, a.restriction, a.currency,
        a.activated_at AS "activatedAt", a.requested_at AS "requestedAt", v.name AS "productName", t.family,
        b.name AS "branchName", ${accountBalanceColumns}
      FROM customer_accounts a
      JOIN account_product_versions v ON v.tenant_id=a.tenant_id AND v.id=a.product_version_id
      JOIN account_product_types t ON t.code=a.product_type
      JOIN branches b ON b.tenant_id=a.tenant_id AND b.id=a.branch_id
     WHERE a.tenant_id=$1 AND EXISTS (
       SELECT 1 FROM customer_account_parties party
         JOIN user_client_links link ON link.tenant_id=party.tenant_id AND link.client_id=party.client_id
        WHERE party.tenant_id=a.tenant_id AND party.account_id=a.id AND party.valid_until IS NULL
          AND link.user_id=$2 AND link.status='CONFIRMED')
     ORDER BY a.requested_at DESC, a.id LIMIT 100`, [auth.tenantId, auth.userId]);
    return { items: rows.rows.map(row => ({ ...row, ...LEDGER_STATE })),
      monetaryOperations: LEDGER_STATE.monetaryOperations };
  }));
}

/**
 * Antes de una decisión sensible: declaración vigente y ausencia de conflicto.
 * El bloqueo se audita en su propia transacción (la decisión no ocurre) y la
 * guarda de la base lo vuelve a aplicar dentro de la transacción de la decisión.
 * Sin excepción de OWNER.
 */
export async function assertDecisionAllowed(req: Request, accountId: string, decision: string) {
  const auth = authOf(req);
  const outcome = await repository.withTenant(auth.tenantId, async client => {
    const context = await decisionContext(client, auth.tenantId, [accountId], auth.userId);
    if (!context.declarationCurrent) return 'DECLARATION' as const;
    if (context.conflicted.has(accountId)) {
      await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_CONFLICT_BLOCKED', 'customer-account', accountId, { decision });
      return 'CONFLICT' as const;
    }
    return null;
  });
  if (outcome === 'DECLARATION') {
    fail(409, 'CONFLICT_DECLARATION_REQUIRED', 'Registra o actualiza tu declaración de conflictos de interés antes de decidir sobre cuentas.');
  }
  if (outcome === 'CONFLICT') {
    fail(403, 'ACCOUNT_CONFLICT_OF_INTEREST', 'Tienes una relación con el titular de esta cuenta: la decisión corresponde a otra persona.');
  }
}

async function event(client: PoolClient, tenantId: string, accountId: string, type: string, previous: { status: string | null; restriction: string | null },
  next: { status: string; restriction: string }, actorId: string, reason: string | null) {
  await client.query(`INSERT INTO customer_account_status_events(tenant_id,account_id,event_type,previous_status,new_status,
      previous_restriction,new_restriction,actor_id,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
  [tenantId, accountId, type, previous.status, next.status, previous.restriction, next.restriction, actorId, reason]);
}

interface HolderVersion {
  requires_affiliation: boolean;
  affiliation_type: string | null;
  min_due_diligence_level: DueDiligenceLevel | null;
  requires_identity_document: boolean;
}

async function isCompanyClient(client: PoolClient, tenantId: string, clientId: string) {
  return (await client.query<{ company: boolean }>(`SELECT party_type='COMPANY' AS company FROM clients WHERE tenant_id=$1 AND id=$2`,
    [tenantId, clientId])).rows[0]?.company === true;
}

async function isCompanyAccount(client: PoolClient, tenantId: string, accountId: string) {
  return (await client.query<{ company: string | null }>('SELECT business_savings_company_holder_211($1,$2) AS company',
    [tenantId, accountId])).rows[0]?.company != null;
}

/** Requisitos del titular según la versión del producto; mismos al solicitar y al aprobar. */
async function assertHolderRequirements(client: PoolClient, tenantId: string, clientId: string, version: HolderVersion, today: string) {
  const holder = await client.query<{ approval_status: string; is_archived: boolean; is_anonymized: boolean }>(
    'SELECT approval_status::text, is_archived, is_anonymized FROM clients WHERE tenant_id=$1 AND id=$2', [tenantId, clientId]);
  const row = holder.rows[0];
  if (!row) fail(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
  if (row.approval_status !== 'APPROVED' || row.is_archived || row.is_anonymized) {
    fail(422, 'ACCOUNT_HOLDER_NOT_ELIGIBLE', 'El titular debe ser un cliente aprobado y vigente.');
  }
  const declarations = await client.query<{ present: boolean }>(
    `SELECT to_regclass('public.account_type_declarations') IS NOT NULL AS present`);
  const cooperative = declarations.rows[0]?.present && (await client.query<{ required: boolean }>(
    `SELECT EXISTS(SELECT 1 FROM account_current_declaration_174($1,'DEPOSIT_TAKING')
       WHERE action='ENABLED' AND institution_kind='COOPERATIVE') AS required`, [tenantId])).rows[0]?.required;
  // La captación cooperativa exige un socio vigente, aunque el producto omita la casilla.
  // Solo se evalúa al solicitar/aprobar: no cambia obligaciones de cuentas existentes.
  if (cooperative || version.requires_affiliation) {
    const affiliation = await client.query(`SELECT 1 FROM party_affiliations WHERE tenant_id=$1 AND client_id=$2
        AND affiliation_type=$3 AND status='ACTIVE'`, [tenantId, clientId, cooperative ? 'MEMBER' : version.affiliation_type]);
    if (!affiliation.rowCount) fail(422, 'ACCOUNT_AFFILIATION_REQUIRED', cooperative
      ? 'La apertura en esta cooperativa requiere que el cliente sea socio vigente.'
      : 'El producto exige una afiliación vigente del cliente.');
  }
  // Una empresa no tiene documento de identidad personal: su expediente lo exige K5 (admisión).
  if (version.requires_identity_document && !await isCompanyClient(client, tenantId, clientId)) {
    const document = await client.query(`SELECT 1 FROM client_identity_documents WHERE tenant_id=$1 AND client_id=$2
        AND is_active AND (expires_on IS NULL OR expires_on >= $3::date)`, [tenantId, clientId, today]);
    if (!document.rowCount) fail(422, 'ACCOUNT_IDENTITY_DOCUMENT_REQUIRED', 'El producto exige un documento de identidad vigente del cliente.');
  }
  if (version.min_due_diligence_level) {
    const profile = await client.query<{ level: DueDiligenceLevel; decision: string | null; next_review_on: string }>(
      `SELECT p.due_diligence_level AS level, r.decision, p.next_review_on::text AS next_review_on
         FROM client_compliance_profiles p
         LEFT JOIN client_compliance_reviews r ON r.tenant_id=p.tenant_id AND r.profile_id=p.id
        WHERE p.tenant_id=$1 AND p.client_id=$2 ORDER BY p.version DESC LIMIT 1`, [tenantId, clientId]);
    const current = profile.rows[0];
    if (!current || current.decision !== 'APPROVED' || current.next_review_on < today
        || !diligenceSatisfies(current.level, version.min_due_diligence_level)) {
      fail(422, 'ACCOUNT_COMPLIANCE_REQUIRED',
        'El cliente necesita un perfil de cumplimiento revisado, vigente y con el nivel de debida diligencia que exige el producto.');
    }
  }
}

/** Read-only orientation; request and approval revalidate the canonical rules. No reservation or number. */
export async function openingContext(req: Request) {
  const auth = authOf(req);
  const { clientId } = accountRequestSchema.pick({ clientId: true }).parse(req.query);
  return repository.withTenant(auth.tenantId, async client => {
    await assertClientInScope(client, req, clientId);
    await assertNewAccountActivity(client, auth.tenantId);
    const holder = await client.query<{ branchName: string; clientName: string }>(`SELECT b.name AS "branchName", ${clientNameSql('c')} AS "clientName" FROM clients c
      JOIN branches b ON b.tenant_id=c.tenant_id AND b.id=c.servicing_branch_id
      WHERE c.tenant_id=$1 AND c.id=$2`, [auth.tenantId, clientId]);
    if (!holder.rows[0]) fail(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
    const today = await tenantToday(client, auth.tenantId);
    const company = await isCompanyClient(client, auth.tenantId, clientId);
    if (company) await setComplianceActor(client, auth.userId);
    const products = await client.query<HolderVersion & { id: string; version_id: string; product_type: ProductType; max_accounts_per_client: number | null }>(
      `SELECT p.id, v.id AS version_id, p.product_type, v.requires_affiliation, v.affiliation_type, v.min_due_diligence_level,
        v.requires_identity_document, v.max_accounts_per_client FROM account_products p
        JOIN account_product_versions v ON v.tenant_id=p.tenant_id AND v.product_id=p.id AND v.version=p.current_version
        WHERE p.tenant_id=$1 AND p.status='ACTIVE' ORDER BY p.code`, [auth.tenantId]);
    const items: Array<{ productId: string; eligible: boolean; code: string | null; message: string | null }> = [];
    const expected = new Set(['ACCOUNT_HOLDER_NOT_ELIGIBLE', 'ACCOUNT_AFFILIATION_REQUIRED',
      'ACCOUNT_IDENTITY_DOCUMENT_REQUIRED', 'ACCOUNT_COMPLIANCE_REQUIRED', 'ACCOUNT_LIMIT_PER_CLIENT',
      'BUSINESS_SAVINGS_ADMISSION', 'BUSINESS_SAVINGS_PRODUCT']);
    for (const product of products.rows) {
      // Do not offer a product without the institution's current signed authorization.
      try { await assertTypeOpenable(client, auth.tenantId, product.product_type); }
      catch (error) {
        const e = error as { code?: string };
        if (['ACCOUNT_AUTHORIZATION_REQUIRED', 'ACCOUNT_PRODUCT_TYPE_UNAVAILABLE'].includes(e.code ?? '')) continue;
        throw error;
      }
      try {
        if (company) await assertAdmission(client, req, clientId, product.version_id);
        await assertHolderRequirements(client, auth.tenantId, clientId, product, today);
        if (product.max_accounts_per_client !== null) {
          const count = await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM customer_accounts a
            JOIN customer_account_parties h ON h.tenant_id=a.tenant_id AND h.account_id=a.id
              AND h.role='PRIMARY_HOLDER' AND h.valid_until IS NULL
            WHERE a.tenant_id=$1 AND a.product_id=$2 AND h.client_id=$3 AND a.status NOT IN ('REJECTED','CLOSED')`,
          [auth.tenantId, product.id, clientId]);
          if (count.rows[0]!.total >= product.max_accounts_per_client) {
            fail(409, 'ACCOUNT_LIMIT_PER_CLIENT', 'El cliente alcanzó el número máximo de cuentas de este producto.');
          }
        }
        items.push({ productId: product.id, eligible: true, code: null, message: null });
      } catch (error) {
        const e = error as { code?: string; message?: string };
        if (!e.code || !expected.has(e.code)) throw error;
        items.push({ productId: product.id, eligible: false, code: e.code, message: e.message! });
      }
    }
    return { clientId, clientName: holder.rows[0].clientName, branchName: holder.rows[0].branchName, items, capacity: await accountCapacity(client, auth.tenantId) };
  });
}

export async function requestAccount(req: Request) {
  const auth = authOf(req), data = accountRequestSchema.parse(req.body);
  const fingerprint = requestFingerprint({ productId: data.productId, clientId: data.clientId, reason: data.reason, actorId: auth.userId,
    ...(data.businessContractId ? { businessContractId: data.businessContractId } : {}) });
  const outcome = await repository.withTenant(auth.tenantId, async client => {
    await assertClientInScope(client, req, data.clientId);
    await assertNewAccountActivity(client, auth.tenantId);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 160))',
      [`customer-account-request:${auth.tenantId}:${data.idempotencyKey}`]);
    const previous = await client.query<{ id: string; request_fingerprint: string }>(
      'SELECT id, request_fingerprint FROM customer_accounts WHERE tenant_id=$1 AND idempotency_key=$2',
      [auth.tenantId, data.idempotencyKey]);
    if (previous.rows[0]) {
      if (previous.rows[0].request_fingerprint !== fingerprint) {
        fail(409, 'IDEMPOTENCY_CONFLICT', 'Esta clave ya se usó para otra solicitud de apertura.');
      }
      return { id: previous.rows[0].id, replayed: true };
    }
    await accountCapacity(client, auth.tenantId, 'REQUEST');
    const productResult = await client.query<HolderVersion & { status: string; product_type: ProductType;
      version_id: string; requires_opening_approval: boolean; max_accounts_per_client: number | null; currency: string }>(
      `SELECT p.status, p.product_type, v.id AS version_id, v.currency, v.requires_affiliation, v.affiliation_type,
              v.min_due_diligence_level, v.requires_identity_document, v.requires_opening_approval, v.max_accounts_per_client
         FROM account_products p
         JOIN account_product_versions v ON v.tenant_id=p.tenant_id AND v.product_id=p.id AND v.version=p.current_version
        WHERE p.tenant_id=$1 AND p.id=$2 FOR SHARE OF p`, [auth.tenantId, data.productId]);
    const product = productResult.rows[0];
    if (!product) fail(404, 'ACCOUNT_PRODUCT_NOT_FOUND', 'Producto no encontrado.');
    if (product.status !== 'ACTIVE') fail(409, 'ACCOUNT_PRODUCT_INACTIVE', 'El producto no admite nuevas aperturas.');
    await assertTypeOpenable(client, auth.tenantId, product.product_type);
    const today = await tenantToday(client, auth.tenantId);
    const holder = await client.query<{ servicing_branch_id: string }>(
      'SELECT servicing_branch_id FROM clients WHERE tenant_id=$1 AND id=$2', [auth.tenantId, data.clientId]);
    if (!holder.rows[0]) fail(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
    const company = await isCompanyClient(client, auth.tenantId, data.clientId);
    if (company) {
      // K5-B (FC-K5-1): contrato aprobado de la empresa y todos los requisitos de admisión.
      if (!data.businessContractId) {
        fail(409, 'BUSINESS_SAVINGS_CONTRACT_REQUIRED', 'La apertura de una cuenta de empresa exige su contrato aprobado: ábrela desde Cliente 360° con el contrato de Ahorro empresarial.');
      }
      await setComplianceActor(client, auth.userId);
      await assertAdmission(client, req, data.clientId, product.version_id);
    } else if (data.businessContractId) {
      fail(422, 'BUSINESS_SAVINGS_CONTRACT_UNEXPECTED', 'El contrato empresarial solo aplica a cuentas de empresa.');
    }
    await assertHolderRequirements(client, auth.tenantId, data.clientId, product, today);
    if (product.max_accounts_per_client !== null) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 160))',
        [`customer-account-holder:${auth.tenantId}:${data.clientId}:${data.productId}`]);
      const count = await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM customer_accounts a
          JOIN customer_account_parties holder ON holder.tenant_id=a.tenant_id AND holder.account_id=a.id
           AND holder.role='PRIMARY_HOLDER' AND holder.valid_until IS NULL
         WHERE a.tenant_id=$1 AND a.product_id=$2 AND holder.client_id=$3 AND a.status NOT IN ('REJECTED','CLOSED')`,
      [auth.tenantId, data.productId, data.clientId]);
      if (count.rows[0]!.total >= product.max_accounts_per_client) {
        fail(409, 'ACCOUNT_LIMIT_PER_CLIENT', 'El cliente alcanzó el número máximo de cuentas de este producto.');
      }
    }
    const inserted = await client.query<{ id: string }>(`INSERT INTO customer_accounts(tenant_id,product_id,product_version_id,
        product_type,currency,branch_id,requested_by,request_reason,idempotency_key,request_fingerprint)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [auth.tenantId, data.productId, product.version_id, product.product_type, product.currency,
      holder.rows[0].servicing_branch_id, auth.userId, data.reason, data.idempotencyKey, fingerprint]);
    const accountId = inserted.rows[0]!.id;
    if (company) {
      // La base exige el vínculo con el contrato en la misma transacción antes del titular.
      await client.query(`INSERT INTO business_savings_account_links(tenant_id,account_id,client_id,instrument_id,created_by)
        VALUES($1,$2,$3,$4,$5)`, [auth.tenantId, accountId, data.clientId, data.businessContractId, auth.userId]);
    }
    await client.query(`INSERT INTO customer_account_parties(tenant_id,account_id,client_id,role,created_by)
      VALUES($1,$2,$3,'PRIMARY_HOLDER',$4)`, [auth.tenantId, accountId, data.clientId, auth.userId]);
    await event(client, auth.tenantId, accountId, 'REQUESTED', { status: null, restriction: null },
      { status: 'PENDING_APPROVAL', restriction: 'NONE' }, auth.userId, data.reason);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_OPENING_REQUESTED', 'customer-account', accountId,
      { productId: data.productId, clientId: data.clientId, servicingBranchId: holder.rows[0].servicing_branch_id });
    // Una cuenta de empresa siempre la aprueba otra persona.
    if (!product.requires_opening_approval && !company) {
      await activate(client, auth.tenantId, accountId, auth.userId, 'Apertura sin aprobación independiente según el producto.', today);
    }
    return { id: accountId, replayed: false };
  });
  const detail = await accountDetail(Object.assign(Object.create(req), { params: { accountId: outcome.id } }) as Request);
  return { status: outcome.replayed ? 200 : 201, body: { ...detail, idempotentReplay: outcome.replayed } };
}

interface LockedAccount {
  id: string; status: string; restriction: string; version: number; requested_by: string;
  product_type: ProductType; product_version_id: string; requires_opening_approval: boolean;
}

async function lockAccount(client: PoolClient, tenantId: string, accountId: string, version?: number) {
  const result = await client.query<LockedAccount>(`SELECT a.id, a.status, a.restriction, a.version, a.requested_by,
      a.product_type, a.product_version_id, v.requires_opening_approval
    FROM customer_accounts a JOIN account_product_versions v ON v.tenant_id=a.tenant_id AND v.id=a.product_version_id
    WHERE a.tenant_id=$1 AND a.id=$2 FOR UPDATE OF a`, [tenantId, accountId]);
  const account = result.rows[0];
  if (!account) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
  if (version !== undefined && account.version !== version) {
    fail(409, 'ACCOUNT_VERSION_CONFLICT', 'La cuenta cambió mientras la revisabas. Actualiza y vuelve a intentarlo.');
  }
  return account;
}

async function activate(client: PoolClient, tenantId: string, accountId: string, actorId: string, reason: string, today: string) {
  const account = await lockAccount(client, tenantId, accountId);
  const module = PRODUCT_TYPE_NUMBERING[account.product_type];
  const allocated = await withCommercialNumber(client, tenantId, module, today, async number => {
    await client.query(`UPDATE customer_accounts SET status='ACTIVE', account_number=$3, decided_by=$4, decided_at=now(),
        decision_reason=$5, activated_at=now(), version=version+1, updated_at=now()
      WHERE tenant_id=$1 AND id=$2`, [tenantId, accountId, number, actorId, reason]);
    return number;
  });
  await event(client, tenantId, accountId, 'APPROVED', { status: 'PENDING_APPROVAL', restriction: 'NONE' },
    { status: 'ACTIVE', restriction: 'NONE' }, actorId, reason);
  await audit(client, tenantId, actorId, 'ACCOUNT_OPENING_APPROVED', 'customer-account', accountId,
    { accountNumber: allocated.number, numberingModule: module });
  return allocated.number;
}

async function decide(req: Request, approve: boolean) {
  const auth = authOf(req), data = accountDecisionSchema.parse(req.body);
  const accountId = String(req.params.accountId);
  await assertDecisionAllowed(req, accountId, approve ? 'APPROVE' : 'REJECT');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, approve ? 'NEW_ACTIVITY' : 'RELEASE');
    if (approve) await assertNewAccountActivity(client, auth.tenantId);
    if (approve) await accountCapacity(client, auth.tenantId, 'APPROVE');
    const account = await lockAccount(client, auth.tenantId, accountId, data.version);
    if (account.status !== 'PENDING_APPROVAL') fail(409, 'ACCOUNT_NOT_PENDING', 'La solicitud ya fue decidida.');
    // Nadie decide su propia solicitud cuando el producto exige aprobación
    // independiente, tampoco el propietario.
    const companyHolder = (await client.query<{ company: string | null }>(
      'SELECT business_savings_company_holder_211($1,$2) AS company', [auth.tenantId, accountId])).rows[0]?.company ?? null;
    if ((account.requires_opening_approval || companyHolder) && account.requested_by === auth.userId) {
      fail(403, 'ACCOUNT_SELF_APPROVAL_FORBIDDEN', 'No puedes decidir una apertura que solicitaste tú.');
    }
    if (approve) {
      const type = await productType(client, account.product_type);
      if (!type?.isAvailable || !await classAuthorized(client, auth.tenantId, type.regulatoryClass)) {
        fail(409, 'ACCOUNT_AUTHORIZATION_REQUIRED', 'La institución tiene un bloqueo para activar este tipo de cuenta.');
      }
      const version = await client.query<HolderVersion>(`SELECT requires_affiliation, affiliation_type, min_due_diligence_level,
          requires_identity_document FROM account_product_versions WHERE tenant_id=$1 AND id=$2`,
      [auth.tenantId, account.product_version_id]);
      const holder = await client.query<{ client_id: string }>(`SELECT client_id FROM customer_account_parties
          WHERE tenant_id=$1 AND account_id=$2 AND role='PRIMARY_HOLDER' AND valid_until IS NULL`, [auth.tenantId, accountId]);
      const today = await tenantToday(client, auth.tenantId);
      if (companyHolder) {
        await setComplianceActor(client, auth.userId);
        await assertAdmission(client, req, companyHolder, account.product_version_id);
      }
      await assertHolderRequirements(client, auth.tenantId, holder.rows[0]!.client_id, version.rows[0]!, today);
      await activate(client, auth.tenantId, accountId, auth.userId, data.reason, today);
    } else {
      await client.query(`UPDATE customer_accounts SET status='REJECTED', decided_by=$3, decided_at=now(), decision_reason=$4,
          version=version+1, updated_at=now() WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, accountId, auth.userId, data.reason]);
      await event(client, auth.tenantId, accountId, 'REJECTED', { status: 'PENDING_APPROVAL', restriction: 'NONE' },
        { status: 'REJECTED', restriction: 'NONE' }, auth.userId, data.reason);
      await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_OPENING_REJECTED', 'customer-account', accountId, { reason: data.reason });
    }
  });
  return accountDetail(req);
}

export const approveAccount = (req: Request) => decide(req, true);
export const rejectAccount = (req: Request) => decide(req, false);

type Transition = 'SUSPEND' | 'REACTIVATE' | 'CLOSE';
const TRANSITIONS: Record<Transition, { from: string[]; to: string; event: string; action: string }> = {
  SUSPEND: { from: ['ACTIVE'], to: 'SUSPENDED', event: 'SUSPENDED', action: 'ACCOUNT_SUSPENDED' },
  REACTIVATE: { from: ['SUSPENDED'], to: 'ACTIVE', event: 'REACTIVATED', action: 'ACCOUNT_REACTIVATED' },
  CLOSE: { from: ['ACTIVE', 'SUSPENDED'], to: 'CLOSED', event: 'CLOSED', action: 'ACCOUNT_CLOSED' }
};

async function transition(req: Request, kind: Transition) {
  const auth = authOf(req), data = accountDecisionSchema.parse(req.body), spec = TRANSITIONS[kind];
  const accountId = String(req.params.accountId);
  await assertDecisionAllowed(req, accountId, kind);
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, kind === 'REACTIVATE' ? 'NEW_ACTIVITY' : 'CLOSURE');
    const account = await lockAccount(client, auth.tenantId, accountId, data.version);
    if (!spec.from.includes(account.status)) {
      fail(409, 'ACCOUNT_STATUS_TRANSITION_INVALID', 'La cuenta no admite ese cambio de estado.');
    }
    const companyAccount = await isCompanyAccount(client, auth.tenantId, accountId);
    if (companyAccount) await setComplianceActor(client, auth.userId);
    if (kind === 'CLOSE' && companyAccount) {
      fail(409, 'BUSINESS_SAVINGS_CLOSING_REQUIRED', 'Una cuenta de empresa se cierra con el flujo de cierre, con sus firmantes y aprobación.');
    }
    // Desde 162 la base rechaza el cierre con saldo o con retenciones activas
    // (customer_account_close_guard_162); aquí no se liquida ningún fondo.
    await client.query(`UPDATE customer_accounts SET status=$3::varchar, version=version+1, updated_at=now(),
        closed_by=CASE WHEN $3::varchar='CLOSED' THEN $4::uuid ELSE closed_by END,
        closed_at=CASE WHEN $3::varchar='CLOSED' THEN now() ELSE closed_at END,
        close_reason=CASE WHEN $3::varchar='CLOSED' THEN $5 ELSE close_reason END
      WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, accountId, spec.to, auth.userId, data.reason]);
    await event(client, auth.tenantId, accountId, spec.event, { status: account.status, restriction: account.restriction },
      { status: spec.to, restriction: account.restriction }, auth.userId, data.reason);
    if (kind === 'CLOSE') await settleOpenClosings(client, auth.tenantId, accountId, auth.userId);
    await audit(client, auth.tenantId, auth.userId, spec.action, 'customer-account', accountId,
      { previousStatus: account.status, newStatus: spec.to, reason: data.reason });
  });
  return accountDetail(req);
}

/**
 * 187: cierre de la cuenta dentro de la transacción del cierre en un paso, después de
 * entregar el saldo. Mismas columnas, evento y auditoría que el cierre ordinario; la base
 * vuelve a exigir saldo 0.00, sin retenciones ni intereses pendientes.
 */
export async function closeAccountInTransaction(client: PoolClient, tenantId: string, accountId: string, actorId: string,
  reason: string, closingId: string) {
  const account = await lockAccount(client, tenantId, accountId);
  if (!TRANSITIONS.CLOSE.from.includes(account.status)) {
    fail(409, 'ACCOUNT_STATUS_TRANSITION_INVALID', 'La cuenta no admite ese cambio de estado.');
  }
  await client.query(`UPDATE customer_accounts SET status='CLOSED', version=version+1, updated_at=now(), closed_by=$3,
      closed_at=now(), close_reason=$4 WHERE tenant_id=$1 AND id=$2`, [tenantId, accountId, actorId, reason]);
  await event(client, tenantId, accountId, 'CLOSED', { status: account.status, restriction: account.restriction },
    { status: 'CLOSED', restriction: account.restriction }, actorId, reason);
  await audit(client, tenantId, actorId, 'ACCOUNT_CLOSED', 'customer-account', accountId,
    { previousStatus: account.status, newStatus: 'CLOSED', reason, closingId });
}

/**
 * 187: un cierre en un paso pendiente se resuelve si la cuenta se cierra por la vía
 * ordinaria: completado si su entrega se ejecutó; si no, cancelado.
 */
export async function settleOpenClosings(client: PoolClient, tenantId: string, accountId: string, actorId: string) {
  await client.query(`UPDATE customer_account_closings c SET
      status = CASE WHEN w.status = 'EXECUTED' OR t.status = 'EXECUTED' THEN 'COMPLETED' ELSE 'CANCELLED' END,
      completed_by = CASE WHEN w.status = 'EXECUTED' OR t.status = 'EXECUTED' THEN $3::uuid END,
      cancelled_by = CASE WHEN w.status = 'EXECUTED' OR t.status = 'EXECUTED' THEN NULL ELSE $3::uuid END,
      cancel_reason = CASE WHEN w.status = 'EXECUTED' OR t.status = 'EXECUTED' THEN NULL
        ELSE 'La cuenta se cerró por la vía ordinaria.' END,
      version = c.version + 1
    FROM customer_account_closings x
    LEFT JOIN customer_account_withdrawals w ON w.tenant_id = x.tenant_id AND w.id = x.withdrawal_id
    LEFT JOIN customer_account_transfers t ON t.tenant_id = x.tenant_id AND t.id = x.transfer_id
   WHERE x.tenant_id = c.tenant_id AND x.id = c.id AND c.tenant_id = $1 AND c.account_id = $2 AND c.status = 'PENDING'`,
  [tenantId, accountId, actorId]);
}

export const suspendAccount = (req: Request) => transition(req, 'SUSPEND');
export const reactivateAccount = (req: Request) => transition(req, 'REACTIVATE');
export const closeAccount = (req: Request) => transition(req, 'CLOSE');

export async function restrictAccount(req: Request) {
  const auth = authOf(req), data = accountRestrictionSchema.parse(req.body);
  const accountId = String(req.params.accountId);
  await assertDecisionAllowed(req, accountId, 'RESTRICT');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'RELEASE');
    const account = await lockAccount(client, auth.tenantId, accountId, data.version);
    if (!['ACTIVE', 'SUSPENDED'].includes(account.status)) {
      fail(409, 'ACCOUNT_STATUS_TRANSITION_INVALID', 'Solo una cuenta activa o suspendida admite restricciones.');
    }
    if (account.restriction === data.restriction) fail(409, 'ACCOUNT_RESTRICTION_UNCHANGED', 'La cuenta ya tiene esa restricción.');
    await client.query('UPDATE customer_accounts SET restriction=$3, version=version+1, updated_at=now() WHERE tenant_id=$1 AND id=$2',
      [auth.tenantId, accountId, data.restriction]);
    await event(client, auth.tenantId, accountId, 'RESTRICTED', { status: account.status, restriction: account.restriction },
      { status: account.status, restriction: data.restriction }, auth.userId, data.reason);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_RESTRICTION_CHANGED', 'customer-account', accountId,
      { previousRestriction: account.restriction, newRestriction: data.restriction, reason: data.reason });
  });
  return accountDetail(req);
}

// --- Afiliaciones opcionales ------------------------------------------------------

const affiliationColumns = `id, client_id AS "clientId", affiliation_type AS "affiliationType",
  member_reference AS "memberReference", status, started_on::text AS "startedOn", ended_on::text AS "endedOn",
  ended_reason AS "endedReason", created_at AS "createdAt", ended_at AS "endedAt"`;

export async function clientAffiliations(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    await assertClientInScope(client, req, String(req.params.clientId), { hideArchived: true });
    const owner = await client.query('SELECT id FROM clients WHERE tenant_id=$1 AND id=$2', [auth.tenantId, String(req.params.clientId)]);
    if (!owner.rowCount) fail(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
    const rows = await client.query(`SELECT ${affiliationColumns} FROM party_affiliations
        WHERE tenant_id=$1 AND client_id=$2 ORDER BY started_on DESC, created_at DESC`, [auth.tenantId, owner.rows[0].id]);
    return { items: rows.rows };
  });
}

export async function createAffiliation(req: Request) {
  const auth = authOf(req), data = affiliationSchema.parse(req.body);
  const clientId = String(req.params.clientId);
  const fingerprint = createHash('sha256').update(JSON.stringify([clientId, data.startedOn, data.memberReference, auth.userId])).digest('hex');
  return repository.withTenant(auth.tenantId, async client => {
    await assertClientInScope(client, req, clientId);
    await assertCommercialAccess(client, auth.tenantId, 'MEMBERSHIP');
    // One registration at a time per customer, including retries after a lost response.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,185))', [`member:${auth.tenantId}:${clientId}`]);
    const owner = await client.query<{ id: string; is_anonymized: boolean; branchId: string; branchCode: string }>(
      `SELECT c.id,c.is_anonymized,COALESCE(c.servicing_branch_id,c.origin_branch_id) AS "branchId",b.code AS "branchCode" FROM clients c
       JOIN branches b ON b.tenant_id=c.tenant_id AND b.id=COALESCE(c.servicing_branch_id,c.origin_branch_id) WHERE c.tenant_id=$1 AND c.id=$2`, [auth.tenantId, clientId]);
    if (!owner.rows[0]) fail(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
    if (owner.rows[0].is_anonymized) fail(422, 'ACCOUNT_HOLDER_NOT_ELIGIBLE', 'Un cliente anonimizado no puede afiliarse.');
    if (data.idempotencyKey) {
      const replay=await client.query(`SELECT ${affiliationColumns},registration_fingerprint FROM party_affiliations WHERE tenant_id=$1 AND registration_key=$2`,[auth.tenantId,data.idempotencyKey]);
      if(replay.rows[0]){
        if(replay.rows[0].registration_fingerprint!==fingerprint)fail(409,'MEMBER_REGISTRATION_KEY_REUSED','Esta solicitud ya se utilizó con otros datos. Actualiza antes de continuar.');
        const {registration_fingerprint: _fingerprint,...record}=replay.rows[0];return record;
      }
    }
    const active=await client.query(`SELECT 1 FROM party_affiliations WHERE tenant_id=$1 AND client_id=$2 AND affiliation_type=$3 AND status='ACTIVE'`,[auth.tenantId,clientId,data.affiliationType]);
    if(active.rowCount)fail(409,'ACCOUNT_AFFILIATION_ACTIVE','El cliente ya tiene una afiliación vigente de ese tipo.');
    if(data.memberReference && !hasPermission(auth,'organization.manage'))fail(403,'MEMBER_REFERENCE_MANAGED','El número se asigna automáticamente. La administración gestiona las referencias anteriores.');
    const insert=async(reference:string)=>{
      const inserted=await client.query(`INSERT INTO party_affiliations(tenant_id,client_id,affiliation_type,member_reference,
        started_on,created_by,registration_key,registration_fingerprint,numbering_branch_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${affiliationColumns}`,
        [auth.tenantId,clientId,data.affiliationType,reference,data.startedOn,auth.userId,data.idempotencyKey??null,data.idempotencyKey?fingerprint:null,owner.rows[0]!.branchId]);
      return inserted.rows[0];
    };
    const date=await tenantToday(client,auth.tenantId);
    const result=data.memberReference ? await insert(data.memberReference)
      : (await withCommercialNumber(client,auth.tenantId,'MEMBERS',date,insert,{branchCode:owner.rows[0].branchCode})).result;
    await audit(client,auth.tenantId,auth.userId,'ACCOUNT_AFFILIATION_CREATED','party-affiliation',result.id,
      {clientId,affiliationType:data.affiliationType,numberingModule:data.memberReference?null:'MEMBERS',numberingBranchId:owner.rows[0].branchId});
    return result;
  });
}

export async function endAffiliation(req: Request) {
  const auth = authOf(req), data = affiliationEndSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async client => {
    await assertClientInScope(client, req, String(req.params.clientId));
    await assertCommercialAccess(client, auth.tenantId, 'MEMBERSHIP');
    const updated = await client.query(`UPDATE party_affiliations SET status='ENDED', ended_on=$4, ended_reason=$5,
        ended_by=$6, ended_at=now()
      WHERE tenant_id=$1 AND client_id=$2 AND id=$3 AND status='ACTIVE' RETURNING ${affiliationColumns}`,
    [auth.tenantId, String(req.params.clientId), String(req.params.affiliationId), data.endedOn, data.reason, auth.userId]);
    if (!updated.rows[0]) fail(404, 'ACCOUNT_AFFILIATION_NOT_FOUND', 'Afiliación vigente no encontrada.');
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_AFFILIATION_ENDED', 'party-affiliation', updated.rows[0].id,
      { clientId: req.params.clientId, reason: data.reason });
    return updated.rows[0];
  });
}
