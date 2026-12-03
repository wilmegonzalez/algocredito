import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { BranchContext } from '../../shared/types.js';
import { grantsPermission } from '../../core/security/permissions.js';
import { activeAuthorizedBranchContext } from '../branches/branches.repository.js';
import { hasAssignedPortfolioScope } from '../customers/client-workflow.service.js';
import { resolveMembershipAccessPolicy } from '../schedules/access-policy.service.js';
import { REPORT_BY_CODE, type ReportCode } from './report-catalog.js';
import { operationalContext } from './reports.repository.js';
import { assertReportAvailable, canExportReport, type DetailedExportQuery, type ReportActor } from './reports.service.js';

const uuid = z.string().uuid();
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
export const scheduleRecipientSchema = z.object({ userId: uuid, membership: uuid, scope: fingerprint });
export type ScheduleRecipient = z.infer<typeof scheduleRecipientSchema>;

export function scheduleDenied() {
  return { status: 403, code: 'REPORT_SCHEDULE_SCOPE_CHANGED',
    message: 'La programación o el archivo requiere una autorización vigente para el reporte y la sucursal.' };
}

// Automation is opt-in per report. Each of these readers applies branch and portfolio rules.
// Confidential Compliance data is never in this allowlist.
export const SCHEDULABLE_REPORTS: ReadonlySet<ReportCode> = new Set([
  'LOANS', 'INSTALLMENTS', 'PORTFOLIO', 'OVERDUE_LOANS', 'ENDING_SOON', 'COMPLETED_LOANS',
  'DISBURSEMENTS', 'PAYMENTS_RECEIVED', 'COLLECTIONS_PERIOD', 'CLIENTS', 'ACTIVE_CLIENTS',
  'AGING_BALANCE', 'COLLECTION_PROJECTION', 'DELINQUENT_CLIENTS',
  'PRINCIPAL_PREPAYMENTS', 'LOAN_WORKOUTS', 'COLLECTIONS_MONTHLY', 'PORTFOLIO_BY_COLLECTOR', 'PAYMENT_PROMISES',
  'CREDIT_APPLICATIONS_ASSESSMENTS', 'CREDIT_GUARANTEES', 'PAYMENT_AGREEMENTS', 'PORTFOLIO_AT_RISK',
  'CREDIT_CONCENTRATION', 'ACCOUNT_BALANCES', 'ACCOUNT_MOVEMENTS', 'ACCOUNT_LIFECYCLE', 'AUTO_DEBIT_MANDATES',
  'SAVINGS_INTEREST_ACTIVITY', 'SAVINGS_CONCENTRATION', 'SAVINGS_BALANCE_HISTORY', 'COLLECTION_ACTIONS_ACTIVITY',
  'RECORDED_COLLECTION_ATTRIBUTION', 'PAYMENT_RECONCILIATION',
  'OPERATIONAL_SUMMARY', 'BRANCH_PERFORMANCE', 'BRANCH_INSTITUTIONAL_GOALS', 'PORTFOLIO_HISTORY_COMPARISON', 'PORTFOLIO_ARREARS_MIGRATION',
  'PORTFOLIO_OBSERVATION_SERIES', 'PORTFOLIO_LEDGER_OBSERVATIONS', 'LOAN_LOSS_PROVISIONS', 'LOAN_CHARGE_OFF_RECOVERIES',
  'CASH_MOVEMENTS', 'CASH_AUDITS', 'CASH_SESSION_RECONCILIATION', 'VAULT_MOVEMENTS', 'BANK_RECONCILIATION',
  'COLLECTION_COHORT_EFFECTIVENESS', 'COLLECTION_COHORT_RECONCILIATION', 'CLIENT_REGISTRATION_HISTORY', 'COLLECTION_ACTION_RECOVERY', 'CROSS_LOAN_RECOVERY'
]);

export async function scheduledBranchIdentities(client: PoolClient, tenantId: string, userId: string,
  membership: string, branchIds: readonly string[], report: ReportCode, checkHours: boolean) {
  if (!SCHEDULABLE_REPORTS.has(report)) throw scheduleDenied();
  const { rows: [identity] } = await client.query<ReportActor & { authVersion: number; roleId: string }>(
    `SELECT m.user_id AS "userId", m.tenant_id AS "tenantId", m.role, r.code AS "roleCode",
       r.id AS "roleId", u.auth_version AS "authVersion",
       membership_effective_permissions_058(m.tenant_id,m.id) AS permissions
     FROM memberships m JOIN roles r ON r.tenant_id=m.tenant_id AND r.id=m.role_id
     JOIN users u ON u.id=m.user_id JOIN organizations o ON o.id=m.tenant_id
     WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.id=$3
       AND m.is_active AND u.is_active AND o.is_active AND NOT u.must_change_password`,
    [tenantId, userId, membership]);
  if (!identity) throw scheduleDenied();
  const definition = REPORT_BY_CODE.get(report)!;
  const organization = await operationalContext(client, tenantId);
  assertReportAvailable(identity, definition, organization.cashModuleEnabled === true);
  if (!canExportReport(identity, definition)) throw scheduleDenied();
  const branches = await activeAuthorizedBranchContext(client, { tenantId, userId,
    viewAll: identity.role === 'OWNER' || grantsPermission(identity.permissions, 'branches.view-all') });
  if (checkHours) {
    const policy = await resolveMembershipAccessPolicy(client, { tenantId, userId, membershipId: membership });
    if (!policy?.evaluation.allowed) throw scheduleDenied();
  }
  const permissions = [...identity.permissions].sort();
  return branchIds.map(branchId => {
    const selected = branches.find(item => item.id === branchId);
    if (!selected) throw scheduleDenied();
    const branch: BranchContext = { mode: 'BRANCH', branchId, canViewAll: false,
      allowedBranchIds: [branchId], branches: [selected] };
    const scope = createHash('sha256').update(JSON.stringify([membership, branchId, identity.authVersion,
      identity.roleId, identity.role, identity.roleCode, permissions])).digest('hex');
    return { identity, definition, branch, scope };
  });
}

export async function scheduledIdentity(client: PoolClient, tenantId: string, userId: string,
  membership: string, branchId: string, report: ReportCode, checkHours: boolean) {
  const [access] = await scheduledBranchIdentities(client, tenantId, userId, membership, [branchId], report, checkHours);
  return access!;
}

export function assertScheduleDistribution(owner: ReportActor, recipient: ReportActor) {
  if (owner.userId === recipient.userId) return;
  if (!grantsPermission(owner.permissions, 'users.view')
      || hasAssignedPortfolioScope(owner.roleCode, owner.permissions)
      || (recipient.role === 'OWNER' && owner.role !== 'OWNER')
      || (owner.role !== 'OWNER' && owner.roleCode !== recipient.roleCode)
      || recipient.permissions.some(permission => !grantsPermission(owner.permissions, permission))) throw scheduleDenied();
}

export async function checkedScheduledExport(client: PoolClient, tenant: string, user: string,
  membership: string, branchId: string, report: ReportCode, scope: string, deliveryId: string, jobId: string, filters: DetailedExportQuery, checkHours = true) {
  const { rows: [binding] } = await client.query<{
    owner: string; ownerMembership: string; ownerScope: string; scope: string;
  }>(`SELECT s.owner_id AS owner,s.owner_membership_id AS "ownerMembership", s.owner_scope AS "ownerScope",
             d.recipient_scope AS scope
       FROM report_schedule_deliveries d JOIN report_schedules s ON s.tenant_id=d.tenant_id AND s.id=d.schedule_id
       WHERE d.tenant_id=$1 AND d.id=$2 AND d.recipient_id=$3 AND d.recipient_membership_id=$4
         AND d.job_id=$7 AND d.status='QUEUED' AND s.status<>'CANCELED' AND s.branch_id=$5 AND s.report=$6
         AND $8::jsonb=(s.filters || jsonb_build_object('format',d.format,'from',d.filter_from::text,'to',d.filter_to::text))
       FOR SHARE OF s`, [tenant, deliveryId, user, membership, branchId, report, jobId, JSON.stringify(filters)]);
  if (!binding || binding.scope !== scope) throw scheduleDenied();
  const owner = await scheduledIdentity(client, tenant, binding.owner, binding.ownerMembership, branchId, report, checkHours);
  const recipient = await scheduledIdentity(client, tenant, user, membership, branchId, report, checkHours);
  assertScheduleDistribution(owner.identity, recipient.identity);
  if (binding.ownerScope !== owner.scope || scope !== recipient.scope) throw scheduleDenied();
  return recipient;
}
