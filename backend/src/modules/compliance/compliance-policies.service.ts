import { BUSINESS_SAVINGS_POLICY_CODE, businessSavingsPolicy } from './business-savings-policy.js';
import { BUSINESS_LENDING_POLICY_CODE, businessLendingPolicySchema } from './business-lending-policy.js';
import { regulatoryPolicy, regulatoryPolicyCode } from './regulatory-reporting.logic.js';
import { investigationPolicyCode, investigationProcedure } from './investigation-policy.js';
import type { PoolClient } from 'pg';
import type { Request } from 'express';
import { createHash } from 'node:crypto';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { fail, recordComplianceEvent, withCompliance } from './compliance-context.js';
import { createPolicySchema, decisionSchema, draftPolicySchema } from './compliance.schemas.js';

/**
 * Políticas de cumplimiento versionadas (Ley 155-17 art. 34). Una versión la
 * prepara una persona y la aprueba otra; aprobar sustituye la anterior. El
 * contenido no cambia después de creado y nada se borra (art. 43).
 */
const hashOf = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VERSION_COLUMNS = `v.id, v.policy_id AS "policyId", v.version, v.title, v.summary, v.content, v.content_sha256 AS "contentSha256",
  v.effective_from::text AS "effectiveFrom", v.review_due_on::text AS "reviewDueOn", v.status,
  v.prepared_by AS "preparedBy", pu.name AS "preparedByName", v.prepared_at AS "preparedAt",
  v.decided_by AS "decidedBy", du.name AS "decidedByName", v.decided_at AS "decidedAt", v.decision_reason AS "decisionReason",
  v.ended_by AS "endedBy", eu.name AS "endedByName", v.ended_at AS "endedAt", v.end_reason AS "endReason",
  (SELECT count(*)::int FROM compliance_evidence e WHERE e.tenant_id = v.tenant_id AND e.target_type = 'POLICY_VERSION' AND e.target_id = v.id) AS "evidenceCount"`;
const VERSION_FROM = `FROM compliance_policy_versions v
  JOIN users pu ON pu.id = v.prepared_by
  LEFT JOIN users du ON du.id = v.decided_by
  LEFT JOIN users eu ON eu.id = v.ended_by`;

type VersionRow = Record<string, unknown> & { id: string; status: string; preparedBy: string; version: number; policyId: string };

function versionActions(req: Request, row: VersionRow) {
  const auth = authOf(req);
  const approver = hasPermission(auth, 'compliance.policies.approve');
  return {
    canApprove: row.status === 'DRAFT' && approver && row.preparedBy !== auth.userId,
    canReject: row.status === 'DRAFT' && approver && row.preparedBy !== auth.userId,
    canWithdraw: row.status === 'DRAFT' && row.preparedBy === auth.userId,
    canRevoke: row.status === 'APPROVED' && approver
  };
}

export async function listPolicies(req: Request) {
  const auth = authOf(req);
  return withCompliance(req, async (db) => {
    const policies = (await db.query<{ id: string; code: string; category: string; createdAt: string }>(
      `SELECT id, code, category, created_at AS "createdAt" FROM compliance_policies WHERE tenant_id = $1 ORDER BY code`, [auth.tenantId])).rows;
    const versions = (await db.query<VersionRow>(`SELECT ${VERSION_COLUMNS} ${VERSION_FROM}
      WHERE v.tenant_id = $1 ORDER BY v.policy_id, v.version DESC`, [auth.tenantId])).rows;
    return {
      items: policies.map((policy) => {
        const own = versions.filter((version) => version.policyId === policy.id).map((version) => ({ ...version, ...versionActions(req, version) }));
        return {
          ...policy,
          current: own.find((version) => version.status === 'APPROVED') ?? null,
          draft: own.find((version) => version.status === 'DRAFT') ?? null,
          latestVersion: own[0]?.version ?? 0,
          versions: own
        };
      }),
      canPrepare: hasPermission(auth, 'compliance.policies.manage')
    };
  }, { readOnlySnapshot: true });
}

async function validatePolicyContent(db: PoolClient, code: string, category: string, content: string) {
  if (code === regulatoryPolicyCode) {
    let parsed: unknown;
    try { parsed = JSON.parse(content); } catch { /* Parsed below. */ }
    if (category !== 'REPORTING' || !regulatoryPolicy.safeParse(parsed).success) {
      fail(422,'C6_POLICY_INVALID','Selecciona Reportería y valida la aplicabilidad, el calendario y los tipos de cambio del procedimiento.');
    }
    return;
  }
  if (code === investigationPolicyCode) {
    let parsed: unknown;
    try { parsed = JSON.parse(content); } catch { /* Parsed below. */ }
    if (category !== 'GOVERNANCE' || !investigationProcedure.safeParse(parsed).success) {
      fail(422,'C5_POLICY_INVALID','Selecciona Gobernanza y define las acciones, severidades y autorización de plazos del procedimiento.');
    }
    return;
  }
  if (code === BUSINESS_SAVINGS_POLICY_CODE) {
    let parsed: unknown;
    try { parsed = JSON.parse(content); } catch { /* Validated below. */ }
    if (category !== 'GOVERNANCE' || !businessSavingsPolicy.safeParse(parsed).success) {
      fail(422, 'BUSINESS_SAVINGS_POLICY_INVALID', 'Selecciona Gobernanza y completa la política de preparación de Ahorros.');
    }
    return;
  }
  // K4-A: política de financiamiento empresarial; todos sus valores los define la institución.
  if (code === BUSINESS_LENDING_POLICY_CODE) {
    let parsed: unknown;
    try { parsed = JSON.parse(content); } catch { /* Se valida abajo. */ }
    if (category !== 'GOVERNANCE' || !businessLendingPolicySchema.safeParse(parsed).success) {
      fail(422, 'BUSINESS_LENDING_POLICY_INVALID', 'Selecciona Gobernanza y completa actos, documentos, estados financieros e indicadores de la política (los indicadores pueden quedar sin valor).');
    }
    return;
  }
  // K3: la matriz KYB de clientes empresa usa el mismo circuito, con los factores que defina la institución.
  if (code !== 'C2-RISK-MATRIX' && code !== 'K3-KYB-RISK-MATRIX') return;
  if (category !== 'RISK') fail(422, 'COMPLIANCE_MATRIX_INVALID', 'La metodología debe pertenecer a la categoría Riesgo.');
  let definition: { bands?: Array<{ rating?: string; procedure?: string } | null> } | null;
  try { definition = JSON.parse(content) as typeof definition; }
  catch { fail(422, 'COMPLIANCE_MATRIX_INVALID', 'Completa la metodología de la matriz de riesgos.'); }
  if (Array.isArray(definition?.bands) && definition.bands.some(band => band && (
    (band.rating === 'HIGH' && band.procedure !== 'ENHANCED') ||
    (band.procedure === 'SIMPLIFIED' && band.rating !== 'LOW')
  ))) {
    fail(422, 'COMPLIANCE_MATRIX_INVALID', 'El riesgo alto requiere diligencia reforzada. La simplificada solo corresponde al riesgo bajo.');
  }
  try {
    await db.query(code === 'C2-RISK-MATRIX' ? 'SELECT compliance_risk_result_198($1::jsonb)'
      : 'SELECT compliance_kyb_risk_result_207($1::jsonb)', [content]);
  } catch (error) {
    const sqlState = (error as { code?: string }).code;
    if (sqlState?.startsWith('22')) fail(422, 'COMPLIANCE_MATRIX_INVALID', 'Comprueba el formato de opciones, puntuaciones y bandas.');
    throw error;
  }
}

export async function createPolicy(req: Request) {
  const auth = authOf(req);
  const input = createPolicySchema.parse(req.body);
  if (input.reviewDueOn && input.reviewDueOn < input.effectiveFrom) fail(400, 'COMPLIANCE_DATES_INVALID', 'La revisión no puede ser anterior a la vigencia.');
  const { idempotencyKey, code, category, ...content } = input;
  const hash = hashOf({ code, category, ...content });
  return withCompliance(req, async (db) => {
    await validatePolicyContent(db, code, category, content.content);
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 197))', [`compliance-policy:${auth.tenantId}:${code}`]);
    const replay = (await db.query(`SELECT policy_id, request_hash, prepared_by FROM compliance_policy_versions WHERE tenant_id = $1 AND idempotency_key = $2`,
      [auth.tenantId, idempotencyKey])).rows[0];
    if (replay) {
      if (replay.request_hash !== hash || replay.prepared_by !== auth.userId) fail(409, 'COMPLIANCE_KEY_REUSED', 'La solicitud corresponde a otra política.');
      return { id: replay.policy_id, replayed: true };
    }
    const exists = (await db.query(`SELECT 1 FROM compliance_policies WHERE tenant_id = $1 AND code = $2`, [auth.tenantId, code])).rows[0];
    if (exists) fail(409, 'COMPLIANCE_POLICY_CODE_EXISTS', 'Ya existe una política con ese código.');
    const policy = (await db.query<{ id: string }>(`INSERT INTO compliance_policies (tenant_id, code, category, created_by) VALUES ($1, $2, $3, $4) RETURNING id`,
      [auth.tenantId, code, category, auth.userId])).rows[0]!;
    const version = (await db.query<{ id: string }>(
      `INSERT INTO compliance_policy_versions (tenant_id, policy_id, version, title, summary, content, effective_from, review_due_on,
         prepared_by, idempotency_key, request_hash)
       VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [auth.tenantId, policy.id, content.title, content.summary, content.content, content.effectiveFrom, content.reviewDueOn ?? null,
        auth.userId, idempotencyKey, hash])).rows[0]!;
    await recordComplianceEvent(db, auth.tenantId, auth.userId, {
      action: 'POLICY_DRAFTED', entityType: 'policy-version', entityId: version.id, detail: { policyId: policy.id, code, version: 1 }
    });
    return { id: policy.id, versionId: version.id, replayed: false };
  });
}

export async function draftPolicyVersion(req: Request) {
  const auth = authOf(req);
  const input = draftPolicySchema.parse(req.body);
  const policyId = String(req.params.policyId ?? '');
  if (!uuidPattern.test(policyId)) fail(404, 'COMPLIANCE_POLICY_NOT_FOUND', 'No se encontró la política.');
  if (input.reviewDueOn && input.reviewDueOn < input.effectiveFrom) fail(400, 'COMPLIANCE_DATES_INVALID', 'La revisión no puede ser anterior a la vigencia.');
  const { idempotencyKey, expectedVersion, ...content } = input;
  const hash = hashOf({ policyId, ...content });
  return withCompliance(req, async (db) => {
    const policy = (await db.query(`SELECT id, code, category FROM compliance_policies WHERE tenant_id = $1 AND id = $2 FOR SHARE`, [auth.tenantId, policyId])).rows[0];
    if (!policy) fail(404, 'COMPLIANCE_POLICY_NOT_FOUND', 'No se encontró la política.');
    await validatePolicyContent(db, policy.code, policy.category, content.content);
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 197))', [`compliance-policy:${auth.tenantId}:${policy.code}`]);
    const replay = (await db.query(`SELECT id, request_hash, prepared_by FROM compliance_policy_versions WHERE tenant_id = $1 AND idempotency_key = $2`,
      [auth.tenantId, idempotencyKey])).rows[0];
    if (replay) {
      if (replay.request_hash !== hash || replay.prepared_by !== auth.userId) fail(409, 'COMPLIANCE_KEY_REUSED', 'La solicitud corresponde a otra versión.');
      return { id: replay.id, replayed: true };
    }
    const latest = (await db.query<{ version: number }>(`SELECT coalesce(max(version), 0)::int AS version FROM compliance_policy_versions WHERE tenant_id = $1 AND policy_id = $2`,
      [auth.tenantId, policyId])).rows[0]!.version;
    if (latest !== expectedVersion) fail(409, 'COMPLIANCE_STALE', 'La política cambió. Vuelve a consultarla.');
    const draft = (await db.query(`SELECT 1 FROM compliance_policy_versions WHERE tenant_id = $1 AND policy_id = $2 AND status = 'DRAFT'`, [auth.tenantId, policyId])).rows[0];
    if (draft) fail(409, 'COMPLIANCE_POLICY_DRAFT_EXISTS', 'La política ya tiene un borrador pendiente.');
    const row = (await db.query<{ id: string }>(
      `INSERT INTO compliance_policy_versions (tenant_id, policy_id, version, title, summary, content, effective_from, review_due_on,
         prepared_by, idempotency_key, request_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [auth.tenantId, policyId, latest + 1, content.title, content.summary, content.content, content.effectiveFrom, content.reviewDueOn ?? null,
        auth.userId, idempotencyKey, hash])).rows[0]!;
    await recordComplianceEvent(db, auth.tenantId, auth.userId, {
      action: 'POLICY_DRAFTED', entityType: 'policy-version', entityId: row.id, detail: { policyId, code: policy.code, version: latest + 1 }
    });
    return { id: row.id, replayed: false };
  });
}

type PolicyTransition = 'APPROVE' | 'REJECT' | 'WITHDRAW' | 'REVOKE';

export async function transitionPolicyVersion(req: Request, transition: PolicyTransition) {
  const auth = authOf(req);
  const input = decisionSchema.parse(req.body);
  const versionId = String(req.params.versionId ?? '');
  if (!uuidPattern.test(versionId)) fail(404, 'COMPLIANCE_POLICY_NOT_FOUND', 'No se encontró la versión de la política.');
  if (transition !== 'WITHDRAW' && !hasPermission(auth, 'compliance.policies.approve')) {
    fail(403, 'PERMISSION_DENIED', 'No tienes permiso para decidir políticas.', { permissions: ['compliance.policies.approve'] });
  }
  return withCompliance(req, async (db) => {
    const row = (await db.query(`SELECT v.*, p.code, p.category FROM compliance_policy_versions v JOIN compliance_policies p ON p.tenant_id = v.tenant_id AND p.id = v.policy_id
      WHERE v.tenant_id = $1 AND v.id = $2`, [auth.tenantId, versionId])).rows[0];
    if (!row) fail(404, 'COMPLIANCE_POLICY_NOT_FOUND', 'No se encontró la versión de la política.');
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 197))', [`compliance-policy:${auth.tenantId}:${row.code}`]);
    const current = (await db.query(`SELECT * FROM compliance_policy_versions WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [auth.tenantId, versionId])).rows[0];
    if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) fail(409, 'COMPLIANCE_STALE', 'La política cambió. Vuelve a consultarla.');
    const expected = transition === 'REVOKE' ? 'APPROVED' : 'DRAFT';
    if (current.status !== expected) fail(409, 'COMPLIANCE_TRANSITION_INVALID', 'La versión ya no está en un estado que admita ese paso.');
    if ((transition === 'APPROVE' || transition === 'REJECT') && current.prepared_by === auth.userId) {
      fail(403, 'COMPLIANCE_SELF_DECISION_FORBIDDEN', 'Quien prepara una política no la aprueba ni la rechaza. La decide otra persona.');
    }
    if (transition === 'WITHDRAW' && current.prepared_by !== auth.userId) fail(403, 'COMPLIANCE_WITHDRAW_FORBIDDEN', 'Solo quien preparó el borrador puede retirarlo.');
    if (transition === 'APPROVE') {
      await validatePolicyContent(db, row.code, row.category, current.content);
      await db.query(`UPDATE compliance_policy_versions SET status = 'SUPERSEDED' WHERE tenant_id = $1 AND policy_id = $2 AND status = 'APPROVED'`,
        [auth.tenantId, current.policy_id]);
      await db.query(`UPDATE compliance_policy_versions SET status = 'APPROVED', decided_by = $3, decision_reason = $4 WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, versionId, auth.userId, input.reason]);
    } else if (transition === 'REJECT') {
      await db.query(`UPDATE compliance_policy_versions SET status = 'REJECTED', decided_by = $3, decision_reason = $4 WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, versionId, auth.userId, input.reason]);
    } else {
      await db.query(`UPDATE compliance_policy_versions SET status = $3, ended_by = $4, end_reason = $5 WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, versionId, transition === 'WITHDRAW' ? 'WITHDRAWN' : 'REVOKED', auth.userId, input.reason]);
    }
    const status = { APPROVE: 'APPROVED', REJECT: 'REJECTED', WITHDRAW: 'WITHDRAWN', REVOKE: 'REVOKED' }[transition];
    await recordComplianceEvent(db, auth.tenantId, auth.userId, {
      action: `POLICY_${status}`, entityType: 'policy-version', entityId: versionId,
      detail: { policyId: current.policy_id, code: row.code, version: current.version, reason: input.reason }
    });
    return { id: versionId, status };
  });
}
