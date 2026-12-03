import { clientNameSql } from '../../shared/client-display-name.js';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { assertClientInScope, CLIENT_IN_PORTFOLIO_SQL } from '../customers/client-scope.js';
import { fail, recordComplianceEvent, withCompliance } from './compliance-context.js';

const idSchema = z.string().uuid();
const selection = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const reason = z.string().trim().min(3).max(2000);
const prepareSchema = z.object({
  profileId: idSchema, policyVersionId: idSchema, idempotencyKey: idSchema, reason,
  // Persona: los cinco factores de C2. Empresa (K3): los factores que define la matriz KYB aprobada.
  selections: z.union([
    z.object({ client: selection, product: selection, channel: selection, jurisdiction: selection, activity: selection }).strict(),
    z.record(z.string().regex(/^[a-z][a-z0-9_]{1,39}$/), selection).refine((value) => {
      const size = Object.keys(value).length; return size >= 1 && size <= 12;
    }, 'Entre 1 y 12 factores.')
  ]),
  documentIds: z.array(idSchema).max(20).default([])
}).strict();
const reviewSchema = z.object({ decision: z.enum(['APPROVED', 'RETURNED']), reason }).strict();

const tenantToday = (org: string) => `(statement_timestamp() AT TIME ZONE ${org}.timezone)::date`;
/** Matriz vigente según la naturaleza del cliente: C2 para personas, K3 para empresas ($2). */
const matrixFrom = `FROM compliance_policy_versions v JOIN compliance_policies p
 ON p.tenant_id=v.tenant_id AND p.id=v.policy_id JOIN organizations o ON o.id=v.tenant_id
 WHERE v.tenant_id=$1 AND p.code=$2 AND p.category='RISK' AND v.c2_matrix_approved
 AND v.status='APPROVED' AND v.effective_from<=${tenantToday('o')}`;
export const RISK_MATRIX_CODES = { PERSON: 'C2-RISK-MATRIX', COMPANY: 'K3-KYB-RISK-MATRIX' } as const;

async function clientScope(db: PoolClient, req: Request, clientId: string) {
  await assertClientInScope(db, req, clientId, { hideArchived: true });
  const result = await db.query<{ partyType: 'PERSON' | 'COMPANY' }>(`SELECT party_type AS "partyType" FROM clients
    WHERE tenant_id=$1 AND id=$2 AND NOT is_archived AND NOT is_anonymized`, [authOf(req).tenantId, clientId]);
  if (!result.rows[0]) fail(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
  return result.rows[0].partyType;
}

export async function riskDossier(req: Request) {
  const auth = authOf(req);
  const clientId = idSchema.parse(req.params.clientId);
  const { beforeVersion } = z.object({ beforeVersion: z.coerce.number().int().positive().optional() }).strict().parse(req.query);
  const canViewDocuments = hasPermission(auth, 'clients.documents.view');
  return withCompliance(req, async db => {
    const partyType = await clientScope(db, req, clientId);
    const policy = await db.query(`SELECT v.id,v.version,v.title,v.content::jsonb AS matrix ${matrixFrom}`,
      [auth.tenantId, RISK_MATRIX_CODES[partyType]]);
    const profile = await db.query(`SELECT id, version, pep_status AS "pepStatus", next_review_on::text AS "nextReviewOn"
        FROM client_compliance_profiles WHERE tenant_id=$1 AND client_id=$2 ORDER BY version DESC LIMIT 1`, [auth.tenantId, clientId]);
    const versions = await db.query(`SELECT a.id,a.version,a.profile_id AS "profileId",p.version AS "profileVersion",a.policy_version_id AS "policyVersionId",
         v.version AS "matrixVersion",a.result,a.reason,a.prepared_by AS "preparedBy",u.name AS "preparedByName",
         a.prepared_at AS "preparedAt", CASE WHEN $3::boolean THEN a.evidence ELSE '[]'::jsonb END AS evidence,
         r.decision,r.reason AS "reviewReason",ru.name AS "reviewedByName", r.reviewed_at AS "reviewedAt",r.next_review_on::text AS "nextReviewOn"
        FROM compliance_risk_assessments a JOIN client_compliance_profiles p ON p.tenant_id=a.tenant_id AND p.id=a.profile_id
        JOIN compliance_policy_versions v ON v.tenant_id=a.tenant_id AND v.id=a.policy_version_id
        LEFT JOIN compliance_risk_assessment_reviews r ON r.tenant_id=a.tenant_id AND r.assessment_id=a.id
        JOIN users u ON u.id=a.prepared_by LEFT JOIN users ru ON ru.id=r.reviewed_by
        WHERE a.tenant_id=$1 AND a.client_id=$2 AND ($4::int IS NULL OR a.version<$4)
        ORDER BY a.version DESC LIMIT 51`, [auth.tenantId, clientId, canViewDocuments, beforeVersion ?? null]);
    const documents = !canViewDocuments ? { rows: [] } : partyType === 'COMPANY'
      ? await db.query(`SELECT d.id,d.category AS type,d.title,NULL::text AS side,NULL::int AS version,NULL::text AS "expiresOn"
          FROM client_company_documents d WHERE d.tenant_id=$1 AND d.client_id=$2 ORDER BY d.category,d.created_at,d.id`,
        [auth.tenantId, clientId])
      : await db.query(`SELECT d.id,d.document_type AS type,d.side,d.version,d.expires_on::text AS "expiresOn"
        FROM client_identity_documents d JOIN organizations o ON o.id=d.tenant_id
        WHERE d.tenant_id=$1 AND d.client_id=$2 AND d.is_active AND (d.expires_on IS NULL OR d.expires_on>=${tenantToday('o')})
        ORDER BY d.document_type,d.side,d.id`, [auth.tenantId, clientId]);
    return {
      partyType, matrixCode: RISK_MATRIX_CODES[partyType],
      companyPep: partyType === 'COMPANY'
        ? (await db.query<{ pep: boolean }>('SELECT client_company_has_pep_207($1,$2) AS pep', [auth.tenantId, clientId])).rows[0]!.pep : false,
      matrix: policy.rows[0] ?? null, profile: profile.rows[0] ?? null, documents: documents.rows,
      history: versions.rows.slice(0, 50), hasMore: versions.rows.length > 50,
      canPrepare: hasPermission(auth, 'clients.compliance.edit'),
      canReview: hasPermission(auth, 'clients.compliance.review'),
      canViewDocuments
    };
  }, { readOnlySnapshot: true });
}

async function lockProfile(db: PoolClient, tenantId: string, clientId: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 160))', [`client-compliance:${tenantId}:${clientId}`]);
}

export async function prepareRisk(req: Request) {
  const auth = authOf(req);
  const clientId = idSchema.parse(req.params.clientId);
  const data = prepareSchema.parse(req.body);
  return withCompliance(req, async db => {
    await clientScope(db, req, clientId);
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 198))', [`compliance-risk-request:${auth.tenantId}:${data.idempotencyKey}`]);
    const previous = (await db.query<{ id: string; same: boolean }>(`SELECT id,(client_id=$3 AND profile_id=$4 AND policy_version_id=$5
       AND selections=$6::jsonb AND document_ids=$7::uuid[] AND reason=$8 AND prepared_by=$9) AS same
       FROM compliance_risk_assessments WHERE tenant_id=$1 AND idempotency_key=$2`,
      [auth.tenantId, data.idempotencyKey, clientId, data.profileId, data.policyVersionId,
        JSON.stringify(data.selections), data.documentIds, data.reason, auth.userId])).rows[0];
    if (previous) {
      if (!previous.same) fail(409, 'COMPLIANCE_KEY_REUSED', 'La clave ya corresponde a otra evaluación.');
      return { id: previous.id, replayed: true };
    }
    await lockProfile(db, auth.tenantId, clientId);
    const row = (await db.query<{ id: string; version: number }>(`INSERT INTO compliance_risk_assessments
       (tenant_id,client_id,profile_id,policy_version_id,selections,document_ids,reason,prepared_by,idempotency_key)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,version`,
      [auth.tenantId, clientId, data.profileId, data.policyVersionId,
        JSON.stringify(data.selections), data.documentIds, data.reason, auth.userId, data.idempotencyKey])).rows[0]!;
    await recordComplianceEvent(db, auth.tenantId, auth.userId, {
      action: 'RISK_ASSESSMENT_PREPARED', entityType: 'risk-assessment', entityId: row.id,
      detail: { policyVersionId: data.policyVersionId, version: row.version }
    });
    return { id: row.id, replayed: false };
  });
}

export async function reviewRisk(req: Request) {
  const auth = authOf(req);
  const clientId = idSchema.parse(req.params.clientId);
  const assessmentId = idSchema.parse(req.params.assessmentId);
  const data = reviewSchema.parse(req.body);
  return withCompliance(req, async db => {
    await clientScope(db, req, clientId);
    await lockProfile(db, auth.tenantId, clientId);
    const row = (await db.query<{ hasEvidence: boolean }>(`SELECT cardinality(document_ids)>0 AS "hasEvidence"
      FROM compliance_risk_assessments WHERE tenant_id=$1 AND client_id=$2 AND id=$3`,
      [auth.tenantId, clientId, assessmentId])).rows[0];
    if (!row) fail(404, 'COMPLIANCE_RISK_NOT_FOUND', 'No se encontró la evaluación.');
    if (data.decision === 'APPROVED' && row.hasEvidence && !hasPermission(auth, 'clients.documents.view')) {
      fail(403, 'COMPLIANCE_RISK_EVIDENCE_FORBIDDEN', 'Necesitas acceso a los documentos para aprobar esta evaluación.');
    }
    const decision = await db.query(`INSERT INTO compliance_risk_assessment_reviews
      (tenant_id,assessment_id,reviewed_by,decision,reason) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT (tenant_id,assessment_id) DO NOTHING RETURNING next_review_on::text AS "nextReviewOn"`,
      [auth.tenantId, assessmentId, auth.userId, data.decision, data.reason]);
    if (!decision.rowCount) fail(409, 'COMPLIANCE_RISK_ALREADY_REVIEWED', 'Esta evaluación ya fue revisada.');
    await recordComplianceEvent(db, auth.tenantId, auth.userId, {
      action: 'RISK_ASSESSMENT_REVIEWED', entityType: 'risk-assessment', entityId: assessmentId, detail: { decision: data.decision }
    });
    return decision.rows[0];
  });
}

const followUpQuery = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1) }).strict();

export async function riskFollowUp(req: Request) {
  const auth = authOf(req);
  const { page } = followUpQuery.parse(req.query);
  const canViewDocuments = hasPermission(auth, 'clients.documents.view');
  return withCompliance(req, async db => {
    const rows = (await db.query(`SELECT c.id AS "clientId", c.party_type AS "partyType", ${clientNameSql('c')} AS "clientName",
       issue.pending AS "pendingReview", issue.kyc_pending AS "kycPendingReview", issue.due AS "riskReviewDue", issue.kyc_due AS "kycReviewDue",
       issue.changed AS "profileChanged", issue.expired AS "documentExpired",
       issue.returned AS "returned", issue.matrix_changed AS "matrixChanged",
       a.next_review_on::text AS "nextRiskReviewOn", p.next_review_on::text AS "nextKycReviewOn"
      FROM clients c JOIN organizations o ON o.id=c.tenant_id
      JOIN LATERAL (SELECT id,next_review_on FROM client_compliance_profiles WHERE tenant_id=c.tenant_id AND client_id=c.id ORDER BY version DESC LIMIT 1) p ON true
      LEFT JOIN client_compliance_reviews pr ON (pr.tenant_id,pr.profile_id)=(c.tenant_id,p.id)
      LEFT JOIN LATERAL (
        SELECT a.profile_id,a.policy_version_id,r.decision,r.next_review_on FROM compliance_risk_assessments a
        LEFT JOIN compliance_risk_assessment_reviews r ON r.tenant_id=a.tenant_id AND r.assessment_id=a.id
        WHERE a.tenant_id=c.tenant_id AND a.client_id=c.id ORDER BY a.version DESC LIMIT 1
      ) a ON true
      CROSS JOIN LATERAL (SELECT
        a.profile_id IS NOT NULL AND a.decision IS NULL AS pending,
        pr.decision IS NULL AS kyc_pending,
        coalesce(a.decision='RETURNED',false) AS returned,
        a.policy_version_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM compliance_policy_versions v WHERE v.tenant_id=c.tenant_id AND v.id=a.policy_version_id
           AND v.c2_matrix_approved AND v.status='APPROVED' AND v.effective_from<=${tenantToday('o')}
        ) AS matrix_changed,
        coalesce(a.next_review_on<=${tenantToday('o')},false) AS due,
        p.next_review_on<=${tenantToday('o')} AS kyc_due,
        coalesce(a.profile_id<>p.id,false) AS changed,
        $4::boolean AND EXISTS (SELECT 1 FROM client_identity_documents d WHERE d.tenant_id=c.tenant_id AND d.client_id=c.id
          AND d.is_active AND d.expires_on<=${tenantToday('o')}) AS expired
      ) issue
      WHERE c.tenant_id=$1 AND NOT c.is_archived AND NOT c.is_anonymized
        AND (NOT $2::boolean OR ${CLIENT_IN_PORTFOLIO_SQL('c', '$3::uuid')})
        AND (issue.pending OR issue.kyc_pending OR issue.due OR issue.kyc_due OR issue.changed OR issue.expired OR issue.returned OR issue.matrix_changed)
      ORDER BY lower(${clientNameSql('c')}),c.id LIMIT 21 OFFSET $5`,
      [auth.tenantId, assignedPortfolioOnly(req), auth.userId, canViewDocuments, (page - 1) * 20])).rows;
    return { items: rows.slice(0, 20), hasMore: rows.length > 20, page };
  }, { readOnlySnapshot: true });
}
