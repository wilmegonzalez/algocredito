import type { PoolClient } from 'pg';
import { financialOperatorSetupReady } from '../../core/policies/financial-operator.js';
import { repository } from '../../core/database/repository.js';

export const readinessRepository = repository;

/**
 * Estado crudo de la empresa: una sola consulta con todo lo que el asistente
 * de configuración y el checklist de producción necesitan evaluar.
 *
 * Todo se deriva de los datos reales; no existe una tabla de "pasos
 * completados" que pueda quedar desincronizada de la realidad.
 */
export async function tenantState(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT
       organization.name,
       organization.legal_name AS "legalName",
       organization.entity_type AS "entityType",
       organization.tax_id AS "taxId",
       organization.tax_id_type AS "taxIdType",
       organization.contact_email AS "contactEmail",
       organization.contact_phone AS "contactPhone",
       organization.address,
       organization.province,
       organization.municipality,
       organization.currency,
       organization.cash_module_enabled AS "cashModuleEnabled",
       organization.email_enabled AS "emailEnabled",
       organization.setup_completed_at AS "setupCompletedAt",
       organization.access_schedule_enabled AS "accessScheduleEnabled",
       organization.access_days AS "accessDays",
       organization.require_mfa_for_all_users AS "requireMfaForAllUsers",
       organization.require_loan_approval AS "requireLoanApproval",
       organization.minimum_loan_approvals AS "minimumLoanApprovals",
       organization.require_identity_document_for_disbursement
         AS "requireIdentityDocumentForDisbursement",
       organization.require_signed_contract_for_disbursement
         AS "requireSignedContractForDisbursement",
       (
         SELECT count(*)::int FROM branches
         WHERE tenant_id = organization.id AND status = 'ACTIVE'
       ) AS "activeBranches",
       (
         SELECT count(*)::int FROM branches
         WHERE tenant_id = organization.id AND is_main = true AND status = 'ACTIVE'
       ) AS "activeMainBranches",
       (
         SELECT count(*)::int FROM memberships
         WHERE tenant_id = organization.id AND membership_is_owner_237(memberships.tenant_id,memberships.id) AND is_active = true
       ) AS "activeOwners",
       (
         SELECT count(*)::int FROM memberships
         WHERE tenant_id = organization.id AND is_active = true
       ) AS "activeMembers",
       (
         SELECT count(*)::int FROM memberships
         WHERE tenant_id = organization.id
           AND is_active = true
           AND membership_is_owner_237(memberships.tenant_id,memberships.id)
           AND mfa_enabled = true
       ) AS "ownersWithMfa",
       (
         SELECT count(*)::int FROM memberships AS membership
         JOIN users AS account ON account.id = membership.user_id
         WHERE membership.tenant_id = organization.id
           AND membership.is_active = true
           AND account.must_change_password = true
       ) AS "membersPendingPasswordChange",
       (
         SELECT count(*)::int FROM roles
         WHERE tenant_id = organization.id
       ) AS "roles",
       (
         SELECT count(*)::int FROM loan_products
         WHERE tenant_id = organization.id AND is_active = true
       ) AS "activeLoanProducts",
       (
         SELECT count(*)::int FROM tenant_payment_methods
         WHERE tenant_id = organization.id AND is_active = true
       ) AS "activePaymentMethods",
       (
         SELECT count(*)::int FROM loan_contract_templates
         WHERE tenant_id = organization.id AND is_active = true
       ) AS "activeContractTemplates",
       (
         SELECT count(*)::int FROM payments
         WHERE tenant_id = organization.id AND status = 'CONFIRMED'
       ) AS "confirmedPayments",
       (
         SELECT count(*)::int FROM cash_registers
         WHERE tenant_id = organization.id AND status = 'ACTIVE'
       ) AS "activeCashRegisters",
       (
         SELECT count(*)::int FROM cash_register_assignments
         WHERE tenant_id = organization.id AND status = 'ACTIVE'
       ) AS "activeCashierAssignments",
       (
         SELECT count(*)::int FROM cash_officer_assignments
         WHERE tenant_id = organization.id AND status = 'ACTIVE'
       ) AS "activeOfficerAssignments",
       (
         SELECT count(*)::int FROM cash_branch_vaults
         WHERE tenant_id = organization.id
       ) AS "vaults",
       (
         SELECT require_session_for_non_privileged FROM cash_settings
         WHERE tenant_id = organization.id
       ) AS "requireSessionForNonPrivileged",
       (
         SELECT count(*)::int FROM tenant_email_settings
         WHERE tenant_id = organization.id
       ) AS "emailSettingsRows",
       (
         SELECT last_test_ok FROM tenant_email_settings
         WHERE tenant_id = organization.id
       ) AS "emailLastTestOk",
       (
         SELECT count(*)::int FROM currency_denominations
         WHERE currency = organization.currency AND is_active = true
       ) AS "activeDenominations"
     FROM organizations AS organization
     WHERE organization.id = $1`,
    [tenantId]
  );
  return result.rows[0] ? {...result.rows[0],operatorSetupReady:await financialOperatorSetupReady(client,tenantId)} : undefined;
}

/** Versión del esquema aplicada: el checklist la compara con la esperada. */
export async function schemaVersion(client: PoolClient): Promise<number> {
  const result = await client.query(
    'SELECT coalesce(max(version), 0)::int AS version FROM schema_migrations'
  );
  return result.rows[0].version as number;
}

/**
 * Tablas sensibles que deben tener RLS habilitada y forzada. Si alguna
 * quedara sin forzar, un rol con BYPASSRLS podría ver datos de otro tenant.
 */
export async function rlsCoverage(client: PoolClient) {
  const result = await client.query(
    `SELECT count(*) FILTER (
       WHERE relrowsecurity = true AND relforcerowsecurity = true
     )::int AS forced,
     count(*)::int AS total
     FROM pg_class
     WHERE relname IN (
       'clients', 'loans', 'payments', 'installments', 'branches',
       'cash_sessions', 'cash_movements', 'audit_logs',
       'accounting_journal_entries'
     )`
  );
  return result.rows[0] as { forced: number; total: number };
}

export async function markSetupCompleted(
  client: PoolClient,
  tenantId: string,
  actorId: string
) {
  const result = await client.query(
    `UPDATE organizations
     SET setup_completed_at = CURRENT_TIMESTAMP, setup_completed_by = $2
     WHERE id = $1
     RETURNING setup_completed_at AS "setupCompletedAt"`,
    [tenantId, actorId]
  );
  return result.rows[0];
}
