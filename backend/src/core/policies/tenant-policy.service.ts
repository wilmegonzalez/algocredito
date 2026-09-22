import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';

export interface TenantPolicyConfig {
  requireClientDocument: boolean;
  requireClientEmail: boolean;
  requireClientAddress: boolean;
  requireClientApproval: boolean;
  ownerAutoApproveClients: boolean;
  rejectedClientRetentionDays: number;
  minimumLoanAmount: number;
  maximumLoanAmount: number;
  defaultInterestRate: number;
  defaultPaymentFrequency: 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY';
  allowPrincipalPrepayments: boolean;
  requireLoanApproval: boolean;
  ownerAutoApproveLoans: boolean;
  minimumLoanApprovals: number;
  doubleApprovalAbove: number | null;
  requireOwnerApprovalAbove: number | null;
  requireIdentityDocumentForDisbursement: boolean;
  requireSignedContractForDisbursement: boolean;
  requireSignedContractCopyForDisbursement: boolean;
  maxSessionDurationMinutes: number;
  passwordMinimumLength: number;
  passwordRequireLowercase: boolean;
  passwordRequireUppercase: boolean;
  passwordRequireNumber: boolean;
  passwordRequireSpecial: boolean;
  accessScheduleEnabled: boolean;
  accessStartTime: string;
  accessEndTime: string;
  accessDays: number[];
  requireMfaForAllUsers: boolean;
  collectorAssignedPortfolioOnly: true;
  administratorsRequireExplicitPermissions: true;
  productDocumentsAndGuarantees: true;
  authorizedExceptions: {
    schedules: 'ACCESS_SCHEDULE_EXCEPTIONS';
    permissions: 'ROLE_PERMISSIONS';
  };
  currency: string;
  timezone: string;
  name: string;
  legalName: string | null;
  taxId: string | null;
  contactPhone: string | null;
  address: string | null;
}

export interface TenantPolicyVersion {
  id: string;
  tenantId: string;
  version: number;
  config: TenantPolicyConfig;
  configHash: string;
  createdAt: string;
}

type PolicySource = {
  requireClientDocument: boolean;
  requireClientEmail: boolean;
  requireClientAddress: boolean;
  requireClientApproval: boolean;
  ownerAutoApproveClients: boolean;
  rejectedClientRetentionDays: number;
  minimumLoanAmount: number | string;
  maximumLoanAmount: number | string;
  defaultInterestRate: number | string;
  defaultPaymentFrequency: TenantPolicyConfig['defaultPaymentFrequency'];
  allowPrincipalPrepayments: boolean;
  requireLoanApproval: boolean;
  ownerAutoApproveLoans: boolean;
  minimumLoanApprovals: number;
  doubleApprovalAbove: number | string | null;
  requireOwnerApprovalAbove: number | string | null;
  requireIdentityDocumentForDisbursement: boolean;
  requireSignedContractForDisbursement: boolean;
  requireSignedContractCopyForDisbursement: boolean;
  maxSessionDurationMinutes: number;
  passwordMinimumLength: number;
  passwordRequireLowercase: boolean;
  passwordRequireUppercase: boolean;
  passwordRequireNumber: boolean;
  passwordRequireSpecial: boolean;
  accessScheduleEnabled: boolean;
  accessStartTime: string;
  accessEndTime: string;
  accessDays: number[];
  requireMfaForAllUsers: boolean;
  currency: string;
  timezone: string;
  name: string;
  legalName: string | null;
  taxId: string | null;
  contactPhone: string | null;
  address: string | null;
};

const nullableMoney = (value: number | string | null): number | null =>
  value === null ? null : Number(value);

export function buildTenantPolicy(source: PolicySource): TenantPolicyConfig {
  return {
    requireClientDocument: source.requireClientDocument,
    requireClientEmail: source.requireClientEmail,
    requireClientAddress: source.requireClientAddress,
    requireClientApproval: source.requireClientApproval,
    ownerAutoApproveClients: source.ownerAutoApproveClients,
    rejectedClientRetentionDays: source.rejectedClientRetentionDays,
    minimumLoanAmount: Number(source.minimumLoanAmount),
    maximumLoanAmount: Number(source.maximumLoanAmount),
    defaultInterestRate: Number(source.defaultInterestRate),
    defaultPaymentFrequency: source.defaultPaymentFrequency,
    allowPrincipalPrepayments: source.allowPrincipalPrepayments,
    requireLoanApproval: source.requireLoanApproval,
    ownerAutoApproveLoans: source.ownerAutoApproveLoans,
    minimumLoanApprovals: Number(source.minimumLoanApprovals),
    doubleApprovalAbove: nullableMoney(source.doubleApprovalAbove),
    requireOwnerApprovalAbove: nullableMoney(source.requireOwnerApprovalAbove),
    requireIdentityDocumentForDisbursement:
      source.requireIdentityDocumentForDisbursement,
    requireSignedContractForDisbursement:
      source.requireSignedContractForDisbursement,
    requireSignedContractCopyForDisbursement:
      source.requireSignedContractCopyForDisbursement,
    maxSessionDurationMinutes: source.maxSessionDurationMinutes,
    passwordMinimumLength: source.passwordMinimumLength,
    passwordRequireLowercase: source.passwordRequireLowercase,
    passwordRequireUppercase: source.passwordRequireUppercase,
    passwordRequireNumber: source.passwordRequireNumber,
    passwordRequireSpecial: source.passwordRequireSpecial,
    accessScheduleEnabled: source.accessScheduleEnabled,
    accessStartTime: source.accessStartTime,
    accessEndTime: source.accessEndTime,
    accessDays: [...source.accessDays],
    requireMfaForAllUsers: source.requireMfaForAllUsers,
    collectorAssignedPortfolioOnly: true,
    administratorsRequireExplicitPermissions: true,
    productDocumentsAndGuarantees: true,
    authorizedExceptions: {
      schedules: 'ACCESS_SCHEDULE_EXCEPTIONS',
      permissions: 'ROLE_PERMISSIONS'
    },
    currency: source.currency,
    timezone: source.timezone,
    name: source.name,
    legalName: source.legalName,
    taxId: source.taxId,
    contactPhone: source.contactPhone,
    address: source.address
  };
}

function policyHash(config: TenantPolicyConfig): string {
  return createHash('sha256').update(JSON.stringify(config)).digest('hex');
}

async function policySource(
  client: PoolClient,
  tenantId: string,
  lock = false
): Promise<PolicySource> {
  const result = await client.query(
    `SELECT
       require_client_document AS "requireClientDocument",
       require_client_email AS "requireClientEmail",
       require_client_address AS "requireClientAddress",
       require_client_approval AS "requireClientApproval",
       owner_auto_approve_clients AS "ownerAutoApproveClients",
       rejected_client_retention_days AS "rejectedClientRetentionDays",
       minimum_loan_amount AS "minimumLoanAmount",
       maximum_loan_amount AS "maximumLoanAmount",
       default_interest_rate AS "defaultInterestRate",
       default_payment_frequency AS "defaultPaymentFrequency",
       allow_principal_prepayments AS "allowPrincipalPrepayments",
       require_loan_approval AS "requireLoanApproval",
       owner_auto_approve_loans AS "ownerAutoApproveLoans",
       minimum_loan_approvals AS "minimumLoanApprovals",
       double_approval_above AS "doubleApprovalAbove",
       require_owner_approval_above AS "requireOwnerApprovalAbove",
       require_identity_document_for_disbursement
         AS "requireIdentityDocumentForDisbursement",
       require_signed_contract_for_disbursement
         AS "requireSignedContractForDisbursement",
       require_signed_contract_copy_for_disbursement
         AS "requireSignedContractCopyForDisbursement",
       max_session_duration_minutes AS "maxSessionDurationMinutes",
       password_min_length AS "passwordMinimumLength",
       password_require_lowercase AS "passwordRequireLowercase",
       password_require_uppercase AS "passwordRequireUppercase",
       password_require_number AS "passwordRequireNumber",
       password_require_special AS "passwordRequireSpecial",
       access_schedule_enabled AS "accessScheduleEnabled",
       to_char(access_start_time, 'HH24:MI') AS "accessStartTime",
       to_char(access_end_time, 'HH24:MI') AS "accessEndTime",
       access_days AS "accessDays",
       require_mfa_for_all_users AS "requireMfaForAllUsers",
       currency, timezone, name, legal_name AS "legalName",
       tax_id AS "taxId", contact_phone AS "contactPhone", address
     FROM organizations
     WHERE id = $1
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId]
  );
  if (!result.rowCount) {
    throw new Error('No se encontró la empresa de la política.');
  }
  return result.rows[0] as PolicySource;
}

const policyFields = `
  id, tenant_id AS "tenantId", version, config,
  config_hash AS "configHash", created_at AS "createdAt"`;

export async function recordTenantPolicyVersion(
  client: PoolClient,
  tenantId: string,
  actorId: string | null,
  reason: string
): Promise<TenantPolicyVersion> {
  const source = await policySource(client, tenantId, true);
  const config = buildTenantPolicy(source);
  const configHash = policyHash(config);
  const current = await client.query(
    `SELECT ${policyFields},
            config = $2::jsonb AS "matchesConfig"
     FROM tenant_policy_versions
     WHERE tenant_id = $1 AND is_current = true
     FOR UPDATE`,
    [tenantId, JSON.stringify(config)]
  );
  if (current.rows[0]?.matchesConfig) {
    return current.rows[0] as TenantPolicyVersion;
  }
  // El número se toma del máximo existente, no de la versión vigente: si
  // alguna vez no hay ninguna vigente pero sí historial, derivarlo de la
  // vigente reiniciaría la numeración en 1 y chocaría con
  // `tenant_policy_versions_tenant_id_version_key`.
  const highest = await client.query<{ version: number }>(
    `SELECT COALESCE(MAX(version), 0) AS version
     FROM tenant_policy_versions
     WHERE tenant_id = $1`,
    [tenantId]
  );
  const nextVersion = Number(highest.rows[0]!.version) + 1;
  await client.query(
    `UPDATE tenant_policy_versions
     SET is_current = false
     WHERE tenant_id = $1 AND is_current = true`,
    [tenantId]
  );
  const inserted = await client.query(
    `INSERT INTO tenant_policy_versions (
       tenant_id, version, config, config_hash, is_current,
       change_reason, created_by
     )
     VALUES ($1, $2, $3::jsonb, $4, true, $5, $6)
     RETURNING ${policyFields}`,
    [
      tenantId,
      nextVersion,
      JSON.stringify(config),
      configHash,
      reason,
      actorId
    ]
  );
  await client.query(
    `UPDATE organizations
     SET current_policy_version_id = $2
     WHERE id = $1`,
    [tenantId, inserted.rows[0].id]
  );
  return inserted.rows[0] as TenantPolicyVersion;
}

export async function currentTenantPolicy(
  client: PoolClient,
  tenantId: string
): Promise<TenantPolicyVersion> {
  const result = await client.query(
    `SELECT ${policyFields}
     FROM tenant_policy_versions
     WHERE tenant_id = $1 AND is_current = true`,
    [tenantId]
  );
  if (
    result.rowCount
    && Number.isInteger(
      result.rows[0]?.config?.rejectedClientRetentionDays
    )
  ) {
    return result.rows[0] as TenantPolicyVersion;
  }
  return recordTenantPolicyVersion(
    client,
    tenantId,
    null,
    result.rowCount
      ? 'Política actualizada con retención de clientes rechazados.'
      : 'Política inicial generada por el sistema.'
  );
}

export function clientApprovalDecision(
  policy: TenantPolicyConfig,
  isOwner: boolean
): { approved: boolean; reason: string } {
  if (!policy.requireClientApproval) {
    return {
      approved: true,
      reason: 'La política empresarial no requiere aprobación de clientes.'
    };
  }
  if (isOwner && policy.ownerAutoApproveClients) {
    return {
      approved: true,
      reason: 'Aprobación automática del propietario según la política empresarial.'
    };
  }
  return {
    approved: false,
    reason: 'La política empresarial requiere aprobación del cliente.'
  };
}

export function loanApprovalRequirement(input: {
  policy: TenantPolicyConfig;
  productApprovalRules?: {
    minimumApprovals?: number;
    requireOwnerAbove?: number | null;
  } | null;
  principal: number;
}): {
  required: boolean;
  minimumApprovals: number;
  ownerApprovalRequired: boolean;
} {
  if (!input.policy.requireLoanApproval) {
    return {
      required: false,
      minimumApprovals: 0,
      ownerApprovalRequired: false
    };
  }
  let minimumApprovals = Math.max(
    1,
    input.policy.minimumLoanApprovals,
    Number(input.productApprovalRules?.minimumApprovals ?? 1)
  );
  if (
    input.policy.doubleApprovalAbove !== null
    && input.principal >= input.policy.doubleApprovalAbove
  ) {
    minimumApprovals = Math.max(minimumApprovals, 2);
  }
  const ownerThresholds = [
    input.policy.requireOwnerApprovalAbove,
    input.productApprovalRules?.requireOwnerAbove ?? null
  ].filter((value): value is number => value !== null);
  return {
    required: true,
    minimumApprovals,
    ownerApprovalRequired: ownerThresholds.some(
      (threshold) => input.principal >= threshold
    )
  };
}

export function canAutomaticallyApproveLoan(input: {
  policy: TenantPolicyConfig;
  isOwner: boolean;
  requirement: ReturnType<typeof loanApprovalRequirement>;
}): boolean {
  if (!input.requirement.required) return true;
  return input.isOwner
    && input.policy.ownerAutoApproveLoans
    && input.requirement.minimumApprovals === 1;
}
