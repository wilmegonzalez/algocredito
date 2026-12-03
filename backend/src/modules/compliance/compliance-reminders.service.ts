import type { Request } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { CLIENT_IN_PORTFOLIO_SQL } from '../customers/client-scope.js';
import { withCompliance } from './compliance-context.js';

interface Reminder {
  code: 'COMPLIANCE_CLIENT_REVIEW' | 'COMPLIANCE_PROGRAM_DUE';
  overdue: boolean;
}

// Only institutional program and client due diligence. Investigations, ROS and
// screening signals never leave their own workspaces through this projection.
export async function complianceReminders(req: Request): Promise<Reminder[]> {
  const auth = authOf(req);
  if (!hasPermission(auth, 'compliance.view')) return [];
  const portfolioOnly = assignedPortfolioOnly(req);
  const canReadClients = hasPermission(auth, 'clients.compliance.view');
  const canReadProgram = branchContextOf(req)?.mode === 'ALL' && !portfolioOnly;
  if (!canReadClients && !canReadProgram) return [];

  return withCompliance(req, async db => {
    const reminders: Reminder[] = [];
    if (canReadClients) {
      const { rows } = await db.query<{ overdue: boolean; pending: boolean }>(`
        SELECT coalesce(bool_or(issue.due < t.today), false) AS overdue,
               coalesce(bool_or(issue.due <= t.today OR issue.pending), false) AS pending
          FROM clients c JOIN organizations o ON o.id=c.tenant_id
          CROSS JOIN LATERAL (SELECT (statement_timestamp() AT TIME ZONE o.timezone)::date AS today) t
          JOIN LATERAL (
            SELECT id, next_review_on, prepared_by FROM client_compliance_profiles
              WHERE tenant_id=c.tenant_id AND client_id=c.id ORDER BY version DESC LIMIT 1
          ) p ON true
          LEFT JOIN client_compliance_reviews pr ON (pr.tenant_id,pr.profile_id)=(c.tenant_id,p.id)
          LEFT JOIN LATERAL (
            SELECT ar.next_review_on, ar.decision, a.prepared_by FROM compliance_risk_assessments a
              LEFT JOIN compliance_risk_assessment_reviews ar ON (ar.tenant_id,ar.assessment_id)=(a.tenant_id,a.id)
              WHERE a.tenant_id=c.tenant_id AND a.client_id=c.id ORDER BY a.version DESC LIMIT 1
          ) r ON true
          LEFT JOIN LATERAL (
            SELECT min(d.expires_on) AS due FROM client_identity_documents d
              WHERE $5::boolean AND d.tenant_id=c.tenant_id AND d.client_id=c.id
                AND d.is_active AND d.expires_on <= t.today
          ) expired ON true
          CROSS JOIN LATERAL (SELECT least(p.next_review_on,r.next_review_on,expired.due) AS due,
              $4::boolean AND ((pr.decision IS NULL AND p.prepared_by<>$2)
                OR (r.decision IS NULL AND r.prepared_by<>$2)) AS pending) issue
          WHERE c.tenant_id=$1 AND NOT c.is_archived AND NOT c.is_anonymized
            AND (NOT $3::boolean OR ${CLIENT_IN_PORTFOLIO_SQL('c', '$2::uuid')})`,
        [auth.tenantId, auth.userId, portfolioOnly, hasPermission(auth, 'clients.compliance.review'), hasPermission(auth, 'clients.documents.view')]);
      const status = rows[0];
      if (status?.pending) reminders.push({ code: 'COMPLIANCE_CLIENT_REVIEW', overdue: status.overdue });
    }
    if (canReadProgram && (await db.query<{ allowed: boolean }>(
      'SELECT compliance_program_allowed_204($1,$2,$3) AS allowed', [auth.tenantId, auth.userId, 'compliance.view']
    )).rows[0]?.allowed) {
      const { rows } = await db.query<{ overdue: boolean; pending: boolean }>(`
        SELECT coalesce(bool_or((e.definition->>'dueOn')::date < t.today), false) AS overdue,
               coalesce(bool_or(coalesce(e.definition->>'reminderOn',e.definition->>'dueOn')::date <= t.today), false) AS pending
        FROM compliance_program_items i JOIN organizations o ON o.id=i.tenant_id
        CROSS JOIN LATERAL (SELECT (statement_timestamp() AT TIME ZONE o.timezone)::date AS today) t
        JOIN LATERAL (
          SELECT status, definition FROM compliance_program_events
            WHERE (tenant_id,item_id)=(i.tenant_id,i.id) ORDER BY revision DESC LIMIT 1
        ) e ON true
        WHERE i.tenant_id=$1 AND e.status IN ('ACTIVE','IN_REVIEW')
          AND e.definition->>'assigneeId'=$2
          AND i.kind IN ('ACTIVITY','TRAINING','CONTROL','REMEDIATION')`, [auth.tenantId, auth.userId]);
      const status = rows[0];
      if (status?.pending) reminders.push({ code: 'COMPLIANCE_PROGRAM_DUE', overdue: status.overdue });
    }
    return reminders;
  }, { readOnlySnapshot: true });
}
