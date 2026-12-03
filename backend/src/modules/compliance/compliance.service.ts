import { createHash } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { complianceReviewQueue } from '../customers/client-compliance.service.js';
import {
  confidentialAccess, fail, recordComplianceEvent, withCompliance
} from './compliance-context.js';
import { decisionSchema, eventsQuerySchema, proposeProfileSchema } from './compliance.schemas.js';
import { designationSummary } from './compliance-governance.service.js';

/** Huella de una solicitud para reconocer reintentos con la misma clave. */
export function requestHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

const PROFILE_COLUMNS = `p.id, p.version, p.jurisdiction, p.institution_type AS "institutionType",
  p.supervisor_code AS "supervisorCode", coalesce(s.name, p.supervisor_name) AS "supervisorName",
  p.obligated_status AS "obligatedStatus", p.legal_basis AS "legalBasis",
  p.effective_from::text AS "effectiveFrom", p.effective_until::text AS "effectiveUntil", p.status,
  p.proposed_by AS "proposedBy", pu.name AS "proposedByName", p.proposed_at AS "proposedAt",
  p.decided_by AS "decidedBy", du.name AS "decidedByName", p.decided_at AS "decidedAt",
  p.decision_reason AS "decisionReason", p.superseded_at AS "supersededAt",
  t.label AS "institutionTypeLabel", t.statutory_status AS "statutoryStatus", t.legal_reference AS "statutoryReference",
  t.verification_status AS "statutoryVerification",
  (SELECT count(*)::int FROM compliance_evidence e WHERE e.tenant_id = p.tenant_id AND e.target_type = 'PROFILE' AND e.target_id = p.id) AS "evidenceCount"`;
const PROFILE_FROM = `FROM compliance_regulatory_profiles p
  JOIN users pu ON pu.id = p.proposed_by
  LEFT JOIN users du ON du.id = p.decided_by
  LEFT JOIN compliance_supervisors s ON s.jurisdiction = p.jurisdiction AND s.code = p.supervisor_code
  LEFT JOIN compliance_institution_types t ON t.jurisdiction = p.jurisdiction AND t.code = p.institution_type`;

type ProfileRow = Record<string, unknown> & {
  id: string; version: number; status: string; jurisdiction: string; institutionType: string;
  obligatedStatus: string; statutoryStatus: string | null; proposedBy: string;
};

async function profiles(db: PoolClient, tenantId: string): Promise<ProfileRow[]> {
  return (await db.query<ProfileRow>(`SELECT ${PROFILE_COLUMNS} ${PROFILE_FROM} WHERE p.tenant_id = $1 ORDER BY p.version DESC`, [tenantId])).rows;
}

/**
 * Una condición que contradice el catálogo se acepta (la determina la
 * institución con su fundamento), pero se señala para quien revisa.
 */
function profileNotices(profile: ProfileRow): string[] {
  const notices: string[] = [];
  if (profile.statutoryStatus === 'LISTED' && profile.obligatedStatus === 'NOT_OBLIGATED') {
    notices.push('El tipo de institución figura como sujeto obligado en la ley; declararlo no obligado contradice el catálogo.');
  }
  if (profile.statutoryStatus === null) {
    notices.push('Este país o tipo de institución no está en el catálogo de AlgoCrédito: ninguna obligación se activa automáticamente.');
  }
  return notices;
}

type Obligation = {
  code: string; title: string; legalReference: string; kind: string; verificationStatus: string;
  institutionTypes: string[] | null; plannedPhase: string; applicability: string; availability: string;
};

/**
 * Qué obligaciones aplican según el perfil aprobado. Las pendientes de
 * confirmación quedan identificadas y nunca se activan solas.
 */
export function obligationApplicability(rows: Omit<Obligation, 'applicability' | 'availability'>[], profile: ProfileRow | undefined): Obligation[] {
  return rows.map((row) => {
    let applicability: string;
    if (!profile) applicability = 'PROFILE_PENDING';
    else if (profile.obligatedStatus === 'UNDETERMINED') applicability = 'PENDING_DETERMINATION';
    else if (profile.obligatedStatus === 'NOT_OBLIGATED') applicability = 'NOT_APPLICABLE_DECLARED';
    else if (row.institutionTypes && !row.institutionTypes.includes(profile.institutionType)) applicability = 'NOT_APPLICABLE';
    else if (row.verificationStatus === 'PENDING_CONFIRMATION') applicability = 'PENDING_CONFIRMATION';
    else applicability = 'APPLICABLE';
    return { ...row, applicability, availability: row.plannedPhase === 'C1' ? 'AVAILABLE' : 'PLANNED' };
  });
}

export async function catalog(req: Request) {
  const jurisdiction = String(req.query.jurisdiction ?? 'DO').toUpperCase();
  if (!/^[A-Z]{2}$/.test(jurisdiction)) fail(400, 'COMPLIANCE_JURISDICTION_INVALID', 'Indica el país con su código de dos letras.');
  return withCompliance(req, async (db) => ({
    jurisdiction,
    supervisors: (await db.query(`SELECT code, name, scope, legal_reference AS "legalReference" FROM compliance_supervisors WHERE jurisdiction = $1 ORDER BY name`, [jurisdiction])).rows,
    institutionTypes: (await db.query(`SELECT code, label, statutory_status AS "statutoryStatus", supervisor_code AS "supervisorCode",
        legal_reference AS "legalReference", verification_status AS "verificationStatus", note
      FROM compliance_institution_types WHERE jurisdiction = $1 ORDER BY statutory_status, label`, [jurisdiction])).rows,
    retentionRules: (await db.query(`SELECT record_class AS "recordClass", label, minimum_years AS "minimumYears", starts_at AS "startsAt",
        legal_reference AS "legalReference", verification_status AS "verificationStatus" FROM compliance_retention_rules ORDER BY record_class`)).rows
  }), { readOnlySnapshot: true });
}

export async function overview(req: Request) {
  const auth = authOf(req);
  const kyc = hasPermission(auth, 'clients.compliance.view')
    // La misma consulta de la bandeja KYC, con su alcance, pidiendo solo el total.
    // En Express 5 `query` es un getter: se define en el objeto derivado.
    ? await complianceReviewQueue(Object.create(req, { query: { value: { page: '1', pageSize: '1' } } }) as Request)
      .then((queue) => ({ available: true, pendingReviews: queue.total }))
      .catch(() => ({ available: false, pendingReviews: null }))
    : { available: false, pendingReviews: null };
  return withCompliance(req, async (db) => {
    const all = await profiles(db, auth.tenantId);
    const current = all.find((profile) => profile.status === 'APPROVED');
    const pending = all.find((profile) => profile.status === 'PROPOSED');
    const obligations = obligationApplicability((await db.query(
      `SELECT code, title, legal_reference AS "legalReference", kind, verification_status AS "verificationStatus",
              institution_types AS "institutionTypes", planned_phase AS "plannedPhase"
         FROM compliance_obligation_catalog WHERE jurisdiction = $1 ORDER BY sort_order`,
      [current?.jurisdiction ?? pending?.jurisdiction ?? 'DO'])).rows, current);
    const policies = (await db.query<{ approved: number; drafts: number; reviewDue: number }>(
      `SELECT count(*) FILTER (WHERE status = 'APPROVED')::int AS approved,
              count(*) FILTER (WHERE status = 'DRAFT')::int AS drafts,
              count(*) FILTER (WHERE status = 'APPROVED' AND review_due_on <= CURRENT_DATE)::int AS "reviewDue"
         FROM compliance_policy_versions WHERE tenant_id = $1`, [auth.tenantId])).rows[0]!;
    return {
      profile: current ? { ...current, notices: profileNotices(current) } : null,
      pendingProfile: pending ? { ...pending, notices: profileNotices(pending) } : null,
      obligations,
      governance: await designationSummary(db, req),
      confidential: await confidentialAccess(db, auth.tenantId, auth.userId),
      policies,
      retention: await retentionStatus(db, auth.tenantId),
      kyc
    };
  }, { readOnlySnapshot: true });
}

export async function listProfiles(req: Request) {
  const auth = authOf(req);
  return withCompliance(req, async (db) => ({
    items: (await profiles(db, auth.tenantId)).map((profile) => ({
      ...profile,
      notices: profileNotices(profile),
      canApprove: profile.status === 'PROPOSED' && profile.proposedBy !== auth.userId && hasPermission(auth, 'compliance.profile.approve'),
      canWithdraw: profile.status === 'PROPOSED' && profile.proposedBy === auth.userId
    }))
  }), { readOnlySnapshot: true });
}

export async function proposeProfile(req: Request) {
  const auth = authOf(req);
  const input = proposeProfileSchema.parse(req.body);
  if (input.effectiveUntil && input.effectiveUntil < input.effectiveFrom) {
    fail(400, 'COMPLIANCE_DATES_INVALID', 'La vigencia termina antes de empezar.');
  }
  const { idempotencyKey, expectedVersion, ...content } = input;
  const hash = requestHash(content);
  return withCompliance(req, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 197))', [`compliance-profile:${auth.tenantId}`]);
    const replay = (await db.query(`SELECT id, version, request_hash, proposed_by FROM compliance_regulatory_profiles
      WHERE tenant_id = $1 AND idempotency_key = $2`, [auth.tenantId, idempotencyKey])).rows[0];
    if (replay) {
      if (replay.request_hash !== hash || replay.proposed_by !== auth.userId) fail(409, 'COMPLIANCE_KEY_REUSED', 'La solicitud corresponde a otra propuesta.');
      return { id: replay.id, version: replay.version, replayed: true };
    }
    const last = (await db.query<{ version: number }>(`SELECT coalesce(max(version), 0)::int AS version FROM compliance_regulatory_profiles WHERE tenant_id = $1`, [auth.tenantId])).rows[0]!.version;
    if (last !== expectedVersion) fail(409, 'COMPLIANCE_STALE', 'El perfil regulatorio cambió. Vuelve a consultarlo antes de proponer.');
    const catalogued = (await db.query(`SELECT 1 FROM compliance_institution_types WHERE jurisdiction = $1`, [content.jurisdiction])).rowCount! > 0;
    if (catalogued) {
      const type = (await db.query(`SELECT 1 FROM compliance_institution_types WHERE jurisdiction = $1 AND code = $2`, [content.jurisdiction, content.institutionType])).rows[0];
      if (!type) fail(400, 'COMPLIANCE_INSTITUTION_TYPE_INVALID', 'El tipo de institución no está en el catálogo de este país.');
      if (content.supervisorCode) {
        const supervisor = (await db.query(`SELECT 1 FROM compliance_supervisors WHERE jurisdiction = $1 AND code = $2`, [content.jurisdiction, content.supervisorCode])).rows[0];
        if (!supervisor) fail(400, 'COMPLIANCE_SUPERVISOR_INVALID', 'La autoridad supervisora no está en el catálogo de este país.');
      }
    } else if (content.supervisorCode) {
      fail(400, 'COMPLIANCE_SUPERVISOR_INVALID', 'Para un país fuera del catálogo, escribe el nombre de la autoridad supervisora.');
    }
    if (content.supervisorCode && content.supervisorName) {
      fail(400, 'COMPLIANCE_SUPERVISOR_INVALID', 'Elige una autoridad del catálogo o escribe su nombre, no ambas.');
    }
    const row = (await db.query<{ id: string; version: number }>(
      `INSERT INTO compliance_regulatory_profiles (tenant_id, version, jurisdiction, institution_type, supervisor_code, supervisor_name,
         obligated_status, legal_basis, effective_from, effective_until, proposed_by, idempotency_key, request_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id, version`,
      [auth.tenantId, last + 1, content.jurisdiction, content.institutionType, content.supervisorCode ?? null, content.supervisorName ?? null,
        content.obligatedStatus, content.legalBasis, content.effectiveFrom, content.effectiveUntil ?? null, auth.userId, idempotencyKey, hash])).rows[0]!;
    await recordComplianceEvent(db, auth.tenantId, auth.userId, {
      action: 'PROFILE_PROPOSED', entityType: 'regulatory-profile', entityId: row.id,
      detail: { version: row.version, jurisdiction: content.jurisdiction, institutionType: content.institutionType, obligatedStatus: content.obligatedStatus }
    });
    return { id: row.id, version: row.version, replayed: false };
  });
}

export async function decideProfile(req: Request, decision: 'APPROVED' | 'REJECTED' | 'WITHDRAWN') {
  const auth = authOf(req);
  const input = decisionSchema.parse(req.body);
  const id = String(req.params.profileId ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) fail(404, 'COMPLIANCE_PROFILE_NOT_FOUND', 'No se encontró la propuesta de perfil.');
  if (decision !== 'WITHDRAWN' && !hasPermission(auth, 'compliance.profile.approve')) {
    fail(403, 'PERMISSION_DENIED', 'No tienes permiso para decidir el perfil regulatorio.', { permissions: ['compliance.profile.approve'] });
  }
  return withCompliance(req, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 197))', [`compliance-profile:${auth.tenantId}`]);
    const profile = (await db.query(`SELECT * FROM compliance_regulatory_profiles WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [auth.tenantId, id])).rows[0];
    if (!profile) fail(404, 'COMPLIANCE_PROFILE_NOT_FOUND', 'No se encontró la propuesta de perfil.');
    if (input.expectedVersion !== undefined && input.expectedVersion !== profile.version) fail(409, 'COMPLIANCE_STALE', 'El perfil regulatorio cambió. Vuelve a consultarlo.');
    if (profile.status !== 'PROPOSED') fail(409, 'COMPLIANCE_TRANSITION_INVALID', 'La propuesta ya no está pendiente.');
    if (decision === 'WITHDRAWN') {
      if (profile.proposed_by !== auth.userId) fail(403, 'COMPLIANCE_WITHDRAW_FORBIDDEN', 'Solo quien propuso el perfil puede retirarlo.');
    } else if (profile.proposed_by === auth.userId) {
      fail(403, 'COMPLIANCE_SELF_DECISION_FORBIDDEN',
        'Quien propone el perfil no puede aprobarlo ni rechazarlo. Lo decide otra persona con permiso de aprobación.');
    }
    if (decision === 'APPROVED') {
      if (profile.obligated_status !== 'UNDETERMINED') {
        const evidence = (await db.query(`SELECT 1 FROM compliance_evidence WHERE tenant_id = $1 AND target_type = 'PROFILE' AND target_id = $2 LIMIT 1`, [auth.tenantId, id])).rows[0];
        if (!evidence) fail(409, 'COMPLIANCE_PROFILE_EVIDENCE_REQUIRED', 'Adjunta al menos una evidencia antes de aprobar una condición regulatoria determinada.');
      }
      await db.query(`UPDATE compliance_regulatory_profiles SET status = 'SUPERSEDED' WHERE tenant_id = $1 AND status = 'APPROVED'`, [auth.tenantId]);
      await db.query(`UPDATE compliance_regulatory_profiles SET status = 'APPROVED', decided_by = $3, decision_reason = $4 WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, id, auth.userId, input.reason]);
    } else if (decision === 'REJECTED') {
      await db.query(`UPDATE compliance_regulatory_profiles SET status = 'REJECTED', decided_by = $3, decision_reason = $4 WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, id, auth.userId, input.reason]);
    } else {
      await db.query(`UPDATE compliance_regulatory_profiles SET status = 'WITHDRAWN', decision_reason = $3 WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, id, input.reason]);
    }
    await recordComplianceEvent(db, auth.tenantId, auth.userId, {
      action: `PROFILE_${decision}`, entityType: 'regulatory-profile', entityId: id, detail: { version: profile.version, reason: input.reason }
    });
    return { id, status: decision };
  });
}

// La bitácora C1 no enumera entregas reservadas de AML, investigaciones o C6.
const custodyVisibility = "NOT (e.confidential AND e.entity_type = 'compliance-report-file')";

export async function retentionStatus(db: PoolClient, tenantId: string) {
  const row = (await db.query<{ events: number; brokenAt: string | null; gaps: string; oldest: string | null }>(
    `SELECT count(*) FILTER (WHERE ${custodyVisibility})::int AS events, compliance_audit_chain_break_197($1)::text AS "brokenAt",
            compliance_audit_chain_gaps_197($1)::text AS gaps,
              (min(e.occurred_at) FILTER (WHERE ${custodyVisibility}))::text AS oldest
       FROM compliance_audit_events e WHERE e.tenant_id = $1`, [tenantId])).rows[0]!;
  const records = (await db.query<{ profiles: number; designations: number; policies: number; evidence: number }>(
    `SELECT (SELECT count(*)::int FROM compliance_regulatory_profiles WHERE tenant_id = $1) AS profiles,
            (SELECT count(*)::int FROM compliance_officer_designations WHERE tenant_id = $1) AS designations,
            (SELECT count(*)::int FROM compliance_policy_versions WHERE tenant_id = $1) AS policies,
            (SELECT count(*)::int FROM compliance_evidence WHERE tenant_id = $1) AS evidence`, [tenantId])).rows[0]!;
  return {
    events: row.events,
    chainIntact: row.brokenAt === null,
    brokenAt: row.brokenAt === null ? null : Number(row.brokenAt),
    hiddenOrMissing: Number(row.gaps),
    oldestEventAt: row.oldest,
    records
  };
}

export async function retention(req: Request) {
  const auth = authOf(req);
  return withCompliance(req, async (db) => ({
    status: await retentionStatus(db, auth.tenantId),
    rules: (await db.query(`SELECT record_class AS "recordClass", label, minimum_years AS "minimumYears", starts_at AS "startsAt",
        legal_reference AS "legalReference", verification_status AS "verificationStatus" FROM compliance_retention_rules ORDER BY record_class`)).rows
  }), { readOnlySnapshot: true });
}

export async function events(req: Request) {
  const auth = authOf(req);
  const query = eventsQuerySchema.parse(req.query);
  return withCompliance(req, async (db) => {
    const total = (await db.query<{ total: number }>(`SELECT count(*)::int AS total FROM compliance_audit_events e WHERE e.tenant_id = $1 AND ${custodyVisibility}`, [auth.tenantId])).rows[0]!.total;
    const items = (await db.query(
      `SELECT CASE WHEN e.confidential THEN row_number() OVER (PARTITION BY e.confidential ORDER BY e.seq)
                    ELSE e.seq END AS seq,
              e.confidential, e.occurred_at AS "occurredAt", e.action, e.entity_type AS "entityType", e.entity_id AS "entityId",
              e.detail, e.record_class AS "recordClass", e.hash, u.name AS "actorName"
         FROM compliance_audit_events e LEFT JOIN users u ON u.id = e.actor_id
        WHERE e.tenant_id = $1 AND ${custodyVisibility}
        ORDER BY e.occurred_at DESC, e.confidential, e.seq DESC LIMIT $2 OFFSET $3`,
      [auth.tenantId, query.pageSize, (query.page - 1) * query.pageSize])).rows;
    return { items, total, page: query.page, pageSize: query.pageSize };
  }, { readOnlySnapshot: true });
}
