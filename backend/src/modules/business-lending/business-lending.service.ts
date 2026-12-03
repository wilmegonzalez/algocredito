import { createHash } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { companyClient, fail } from '../customers/client-company.service.js';
import { REPRESENTATION_ACTS, representationFor } from '../customers/client-company-structure.service.js';
import { BUSINESS_LENDING_POLICY_CODE, businessLendingPolicySchema, type BusinessLendingPolicy } from '../compliance/business-lending-policy.js';
import { setComplianceActor, withCompliance } from '../compliance/compliance-context.js';
import { buildDossier } from '../compliance/kyb.service.js';
import { analysisInputSchema, cents, compareWithPolicy, computeIndicators, type Indicators } from './business-financials.js';

/**
 * K4-A · fundamentos del financiamiento a personas jurídicas. Nada de este módulo crea préstamos,
 * contratos, desembolsos ni garantías operativas: el bloqueo financiero de 201 sigue y la respuesta lo
 * declara (`financialOperationsEnabled: false`). Las reglas que no fija la norma las define la política
 * institucional K4 (C1 versionada); sin ella, las validaciones informan y no juzgan.
 */
const uuid = z.string().uuid();
const reason = z.string().trim().min(10).max(1000);
export const respond = (action: (req: Request) => Promise<unknown>, status = 200): RequestHandler =>
  async (req, res, next) => { try { res.status(status).json(await action(req)); } catch (error) { next(error); } };
const idParam = (req: Request, name: string) => {
  const parsed = uuid.safeParse(req.params[name]);
  if (!parsed.success) fail(404, 'NOT_FOUND', 'Registro no encontrado.');
  return parsed.data!;
};
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Política K4 aprobada y vigente en la fecha de la institución. */
export async function approvedPolicy(db: PoolClient, tenantId: string) {
  const row = (await db.query<{ id: string; version: number; content: string }>(`SELECT v.id, v.version, v.content
      FROM compliance_policy_versions v JOIN compliance_policies p ON (p.tenant_id, p.id) = (v.tenant_id, v.policy_id)
      JOIN organizations o ON o.id = v.tenant_id
     WHERE v.tenant_id = $1 AND p.code = $2 AND v.status = 'APPROVED'
       AND v.effective_from <= (statement_timestamp() AT TIME ZONE o.timezone)::date
       AND (v.review_due_on IS NULL OR v.review_due_on >= (statement_timestamp() AT TIME ZONE o.timezone)::date)
     ORDER BY v.effective_from DESC, v.version DESC LIMIT 1`, [tenantId, BUSINESS_LENDING_POLICY_CODE])).rows[0];
  if (!row) return null;
  const parsed = businessLendingPolicySchema.safeParse(JSON.parse(row.content));
  return parsed.success ? { versionId: row.id, version: row.version, policy: parsed.data } : null;
}

// ---------------------------------------------------------------------------
// Elegibilidad de productos por tipo de cliente

const eligibilityInput = z.object({
  partyTypes: z.array(z.enum(['PERSON', 'COMPANY'])).min(1).max(2).refine((a) => new Set(a).size === a.length, 'Repetido.'),
  expectedRevision: z.number().int().min(0),
  reason
}).strict();

async function currentEligibility(db: PoolClient, tenantId: string, productId: string) {
  const row = (await db.query<{ revision: number; partyTypes: string[]; reason: string; changedAt: string; changedByName: string }>(
    `SELECT e.revision, e.party_types AS "partyTypes", e.reason, e.changed_at AS "changedAt", u.name AS "changedByName"
       FROM loan_product_party_eligibility e JOIN users u ON u.id = e.changed_by
      WHERE e.tenant_id = $1 AND e.product_id = $2 ORDER BY e.revision DESC LIMIT 1`, [tenantId, productId])).rows[0];
  // Sin revisión, el producto sigue siendo solo para personas naturales.
  return row ?? { revision: 0, partyTypes: ['PERSON'], reason: null, changedAt: null, changedByName: null };
}

async function product(db: PoolClient, tenantId: string, productId: string) {
  const row = (await db.query<{ id: string; name: string; minimumAmount: string; maximumAmount: string; isActive: boolean }>(
    `SELECT id, name, minimum_amount::text AS "minimumAmount", maximum_amount::text AS "maximumAmount", is_active AS "isActive"
       FROM loan_products WHERE tenant_id = $1 AND id = $2`, [tenantId, productId])).rows[0];
  if (!row) fail(404, 'PRODUCT_NOT_FOUND', 'Producto no encontrado.');
  return row!;
}

export async function getProductEligibility(req: Request) {
  const auth = authOf(req);
  const productId = idParam(req, 'id');
  return withCompliance(req, async (db) => {
    await product(db, auth.tenantId, productId);
    const history = (await db.query(`SELECT e.revision, e.party_types AS "partyTypes", e.reason, e.changed_at AS "changedAt",
        u.name AS "changedByName" FROM loan_product_party_eligibility e JOIN users u ON u.id = e.changed_by
       WHERE e.tenant_id = $1 AND e.product_id = $2 ORDER BY e.revision DESC LIMIT 20`, [auth.tenantId, productId])).rows;
    return { current: await currentEligibility(db, auth.tenantId, productId), history,
      canManage: hasPermission(auth, 'loan-products.manage'), companyLoansEnabled: false };
  }, { readOnlySnapshot: true });
}

export async function postProductEligibility(req: Request) {
  const auth = authOf(req);
  const productId = idParam(req, 'id');
  const data = eligibilityInput.parse(req.body);
  return withCompliance(req, async (db) => {
    await product(db, auth.tenantId, productId);
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 208))', [`product-eligibility:${auth.tenantId}:${productId}`]);
    const current = await currentEligibility(db, auth.tenantId, productId);
    if (current.revision !== data.expectedRevision) fail(409, 'PRODUCT_ELIGIBILITY_STALE', 'Otra persona cambió la elegibilidad. Actualiza y revisa.');
    const partyTypes = [...data.partyTypes].sort();
    if ([...current.partyTypes].sort().join() === partyTypes.join()) fail(409, 'PRODUCT_ELIGIBILITY_UNCHANGED', 'La elegibilidad ya es esa.');
    const row = (await db.query<{ revision: number }>(`INSERT INTO loan_product_party_eligibility
        (tenant_id, product_id, revision, party_types, reason, changed_by) VALUES ($1,$2,0,$3,$4,$5) RETURNING revision`,
      [auth.tenantId, productId, partyTypes, data.reason, auth.userId])).rows[0]!;
    await audit(db, auth.tenantId, auth.userId, 'PRODUCT_PARTY_ELIGIBILITY_CHANGED', 'loan-product', productId,
      { revision: row.revision, partyTypes });
    return { revision: row.revision, partyTypes, companyLoansEnabled: false };
  });
}

// ---------------------------------------------------------------------------
// Análisis financiero de la empresa

const ANALYSIS_COLUMNS = `a.id, a.version, a.currency, a.periods, a.cash_flows AS "cashFlows", a.debts, a.proposal, a.indicators,
  a.document_ids AS "documentIds", a.reason, a.content_sha256 AS "contentSha256", a.prepared_by AS "preparedById",
  u.name AS "preparedByName", a.prepared_at AS "preparedAt"`;

export async function listAnalyses(req: Request) {
  const auth = authOf(req);
  const clientId = idParam(req, 'id');
  return withCompliance(req, async (db) => {
    await companyClient(db, req, clientId);
    const versions = (await db.query<{ indicators: Indicators }>(`SELECT ${ANALYSIS_COLUMNS}
        FROM client_business_financial_analyses a JOIN users u ON u.id = a.prepared_by
       WHERE a.tenant_id = $1 AND a.client_id = $2 ORDER BY a.version DESC LIMIT 20`, [auth.tenantId, clientId])).rows;
    const policy = await approvedPolicy(db, auth.tenantId);
    return {
      versions: versions.map((v) => ({ ...v, policyComparison: compareWithPolicy(v.indicators, policy?.policy ?? null) })),
      latestVersion: (versions[0] as { version?: number } | undefined)?.version ?? 0,
      policy: policy ? { versionId: policy.versionId, version: policy.version, indicators: policy.policy.indicators,
        financialStatements: policy.policy.financialStatements } : null,
      canPrepare: hasPermission(auth, 'loans.edit') && hasPermission(auth, 'clients.company.manage')
    };
  }, { readOnlySnapshot: true });
}

export async function prepareAnalysis(req: Request) {
  const auth = authOf(req);
  const clientId = idParam(req, 'id');
  const data = analysisInputSchema.parse(req.body);
  const content = { currency: data.currency, periods: data.periods, cashFlows: data.cashFlows, debts: data.debts,
    proposal: data.proposal, documentIds: [...data.documentIds].sort(), reason: data.reason };
  const requestHash = sha256({ clientId, ...content, expectedVersion: data.expectedVersion, actor: auth.userId });
  return withCompliance(req, async (db) => {
    await companyClient(db, req, clientId);
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 208))', [`business-analysis-key:${auth.tenantId}:${data.idempotencyKey}`]);
    const previous = (await db.query<{ id: string; version: number; request_hash: string }>(
      'SELECT id, version, request_hash FROM client_business_financial_analyses WHERE tenant_id = $1 AND idempotency_key = $2',
      [auth.tenantId, data.idempotencyKey])).rows[0];
    if (previous) {
      if (previous.request_hash !== requestHash) fail(409, 'IDEMPOTENCY_CONFLICT', 'La clave ya corresponde a otro análisis.');
      return { id: previous.id, version: previous.version, replayed: true };
    }
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 208))', [`business-analysis:${auth.tenantId}:${clientId}`]);
    const latest = Number((await db.query<{ v: number }>(
      'SELECT coalesce(max(version), 0) AS v FROM client_business_financial_analyses WHERE tenant_id = $1 AND client_id = $2',
      [auth.tenantId, clientId])).rows[0]!.v);
    if (latest !== data.expectedVersion) fail(409, 'BUSINESS_ANALYSIS_STALE', 'Otra persona registró un análisis más reciente. Actualiza y revisa.');
    const indicators = computeIndicators(data);
    const row = (await db.query<{ id: string; version: number }>(`INSERT INTO client_business_financial_analyses
        (tenant_id, client_id, version, currency, periods, cash_flows, debts, proposal, indicators, document_ids, reason,
         content_sha256, prepared_by, idempotency_key, request_hash)
      VALUES ($1,$2,0,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id, version`,
    [auth.tenantId, clientId, data.currency, JSON.stringify(data.periods), JSON.stringify(data.cashFlows), JSON.stringify(data.debts),
      data.proposal ? JSON.stringify(data.proposal) : null, JSON.stringify(indicators), content.documentIds, data.reason,
      sha256({ ...content, indicators }), auth.userId, data.idempotencyKey, requestHash])).rows[0]!;
    await audit(db, auth.tenantId, auth.userId, 'BUSINESS_FINANCIAL_ANALYSIS_PREPARED', 'client', clientId, { version: row.version });
    return { id: row.id, version: row.version, replayed: false, indicators };
  });
}

// ---------------------------------------------------------------------------
// Límites estructurados de los poderes

const limitInput = z.object({
  acts: z.array(z.enum(REPRESENTATION_ACTS)).min(1).max(REPRESENTATION_ACTS.length).refine((a) => new Set(a).size === a.length, 'Un acto aparece dos veces.'),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  maxAmount: z.string().trim().regex(/^\d{1,16}(\.\d{1,2})?$/).nullable().optional().transform((v) => v ?? null),
  maxTermMonths: z.number().int().min(1).max(600).nullable().optional().transform((v) => v ?? null),
  notes: z.union([z.string().trim().max(1000), z.null()]).optional().transform((v) => v || null),
  idempotencyKey: uuid
}).strict().refine((d) => d.maxAmount !== null || d.maxTermMonths !== null, 'Indica un monto máximo, un plazo máximo o ambos.')
  .refine((d) => d.maxAmount === null || cents(d.maxAmount) > 0n, 'El monto debe ser mayor que cero.');

const LIMIT_COLUMNS = `l.id, l.power_id AS "powerId", l.version, l.acts, l.currency, l.max_amount::text AS "maxAmount",
  l.max_term_months AS "maxTermMonths", l.notes, l.status, l.prepared_by AS "preparedById", p.name AS "preparedByName",
  l.prepared_at AS "preparedAt", r.name AS "reviewedByName", l.reviewed_at AS "reviewedAt", l.review_notes AS "reviewNotes",
  l.revoked_at AS "revokedAt", l.revoke_reason AS "revokeReason"`;

export async function listPowerLimits(req: Request) {
  const auth = authOf(req);
  const clientId = idParam(req, 'id');
  return withCompliance(req, async (db) => {
    await companyClient(db, req, clientId);
    const items = (await db.query(`SELECT ${LIMIT_COLUMNS} FROM client_representation_power_limits l
        JOIN users p ON p.id = l.prepared_by LEFT JOIN users r ON r.id = l.reviewed_by
       WHERE l.tenant_id = $1 AND l.company_client_id = $2 ORDER BY l.power_id, l.version DESC`, [auth.tenantId, clientId])).rows;
    return { items, canPrepare: hasPermission(auth, 'clients.company.manage'), canReview: hasPermission(auth, 'clients.company.review'),
      actorId: auth.userId };
  }, { readOnlySnapshot: true });
}

export async function preparePowerLimit(req: Request) {
  const auth = authOf(req);
  const clientId = idParam(req, 'id');
  const powerId = idParam(req, 'powerId');
  const data = limitInput.parse(req.body);
  return withCompliance(req, async (db) => {
    await companyClient(db, req, clientId);
    const previous = (await db.query<{ id: string; power_id: string; acts: string[]; currency: string; max_amount: string | null;
      max_term_months: number | null; prepared_by: string }>(
      `SELECT id, power_id, acts, currency, max_amount::text AS max_amount, max_term_months, prepared_by
         FROM client_representation_power_limits WHERE tenant_id = $1 AND idempotency_key = $2`, [auth.tenantId, data.idempotencyKey])).rows[0];
    if (previous) {
      const same = previous.power_id === powerId && previous.prepared_by === auth.userId && previous.currency === data.currency
        && [...previous.acts].sort().join() === [...data.acts].sort().join() && previous.max_term_months === data.maxTermMonths
        && (previous.max_amount === null ? data.maxAmount === null : data.maxAmount !== null && cents(previous.max_amount) === cents(data.maxAmount));
      if (!same) fail(409, 'IDEMPOTENCY_CONFLICT', 'La clave ya corresponde a otro límite.');
      return { id: previous.id, replayed: true };
    }
    if ((await db.query('SELECT 1 FROM client_representation_power_limits WHERE tenant_id = $1 AND power_id = $2 AND status = $3',
      [auth.tenantId, powerId, 'PENDING_REVIEW'])).rowCount) {
      fail(409, 'BUSINESS_POWER_LIMIT_PENDING', 'Ya hay límites de este poder pendientes de revisión.');
    }
    const row = (await db.query<{ id: string; version: number }>(`INSERT INTO client_representation_power_limits
        (tenant_id, company_client_id, power_id, version, acts, currency, max_amount, max_term_months, notes, prepared_by, idempotency_key)
      VALUES ($1,$2,$3,0,$4,$5,$6,$7,$8,$9,$10) RETURNING id, version`,
    [auth.tenantId, clientId, powerId, data.acts, data.currency, data.maxAmount, data.maxTermMonths, data.notes, auth.userId, data.idempotencyKey])).rows[0]!;
    await audit(db, auth.tenantId, auth.userId, 'BUSINESS_POWER_LIMIT_PREPARED', 'client', clientId, { powerId, version: row.version });
    return { id: row.id, version: row.version, replayed: false };
  });
}

const limitReview = z.object({ action: z.enum(['APPROVE', 'REJECT']), notes: z.union([z.string().trim().min(3).max(1000), z.literal(''), z.null()]).optional() })
  .strict().refine((d) => d.action === 'APPROVE' || !!d.notes, 'Explica el motivo del rechazo.');

export async function reviewPowerLimit(req: Request) {
  const auth = authOf(req);
  const clientId = idParam(req, 'id');
  const limitId = idParam(req, 'limitId');
  const data = limitReview.parse(req.body);
  return withCompliance(req, async (db) => {
    await companyClient(db, req, clientId);
    const row = (await db.query<{ status: string; prepared_by: string; power_id: string }>(
      `SELECT status, prepared_by, power_id FROM client_representation_power_limits WHERE tenant_id = $1 AND id = $2
         AND company_client_id = $3 FOR UPDATE`, [auth.tenantId, limitId, clientId])).rows[0];
    if (!row) fail(404, 'BUSINESS_POWER_LIMIT_NOT_FOUND', 'Límite no encontrado.');
    if (row!.status !== 'PENDING_REVIEW') fail(409, 'BUSINESS_POWER_LIMIT_ALREADY_REVIEWED', 'Estos límites ya fueron decididos.');
    if (row!.prepared_by === auth.userId) fail(409, 'BUSINESS_POWER_LIMIT_SELF_REVIEW', 'Otra persona debe revisar los límites.');
    await db.query(`UPDATE client_representation_power_limits SET status = $3, reviewed_by = $4, reviewed_at = statement_timestamp(),
        review_notes = $5 WHERE tenant_id = $1 AND id = $2`,
    [auth.tenantId, limitId, data.action === 'APPROVE' ? 'APPROVED' : 'REJECTED', auth.userId, data.notes || null]);
    await audit(db, auth.tenantId, auth.userId, 'BUSINESS_POWER_LIMIT_REVIEWED', 'client', clientId,
      { powerId: row!.power_id, decision: data.action });
    return { status: data.action === 'APPROVE' ? 'APPROVED' : 'REJECTED' };
  });
}

export async function revokePowerLimit(req: Request) {
  const auth = authOf(req);
  const clientId = idParam(req, 'id');
  const limitId = idParam(req, 'limitId');
  const data = z.object({ reason: z.string().trim().min(3).max(1000) }).strict().parse(req.body);
  return withCompliance(req, async (db) => {
    await companyClient(db, req, clientId);
    const changed = await db.query(`UPDATE client_representation_power_limits SET status = 'REVOKED', revoked_by = $4,
        revoked_at = statement_timestamp(), revoke_reason = $5
      WHERE tenant_id = $1 AND id = $2 AND company_client_id = $3 AND status IN ('PENDING_REVIEW','APPROVED')`,
    [auth.tenantId, limitId, clientId, auth.userId, data.reason]);
    if (!changed.rowCount) fail(409, 'BUSINESS_POWER_LIMIT_NOT_REVOCABLE', 'Estos límites no están vigentes.');
    await audit(db, auth.tenantId, auth.userId, 'BUSINESS_POWER_LIMIT_REVOKED', 'client', clientId, { limitId });
    return { status: 'REVOKED' };
  });
}

// ---------------------------------------------------------------------------
// Validaciones preparatorias

type CheckStatus = 'PASS' | 'WARN' | 'FAIL' | 'NOT_APPLICABLE';
type Check = { code: string; status: CheckStatus; detail: string };

const readinessQuery = z.object({
  productId: uuid.optional(),
  amount: z.string().trim().regex(/^\d{1,16}(\.\d{1,2})?$/).optional(),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
  termMonths: z.coerce.number().int().min(1).max(600).optional()
}).strict();

const monthsBetween = (from: string, to: string) => {
  const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = to.split('-').map(Number) as [number, number, number];
  return (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0);
};

/**
 * ¿Qué falta para financiar a esta empresa? Evalúa política, producto, KYB, beneficiarios, riesgo,
 * screening, poderes y sus límites, documentos y análisis financiero. Se usa al consultar, al originar y
 * al desembolsar (K4-B), siempre dentro de la transacción de quien opera y con su alcance.
 */
export type GateQuery = { productId?: string; amount?: string; currency?: string; termMonths?: number };
export async function evaluateBusinessGates(db: PoolClient, req: Request, clientId: string, query: GateQuery) {
  const auth = authOf(req);
  await setComplianceActor(db, auth.userId);
  {
    const dossier = await buildDossier(db, req, clientId);
    const today = dossier.company.today as string;
    const checks: Check[] = [];
    const add = (code: string, status: CheckStatus, detail: string) => checks.push({ code, status, detail });
    const policyRow = await approvedPolicy(db, auth.tenantId);
    const policy: BusinessLendingPolicy | null = policyRow?.policy ?? null;
    add('POLICY', policy ? 'PASS' : 'FAIL', policy ? `Política de financiamiento empresarial versión ${policyRow!.version} vigente.`
      : 'Falta una política de financiamiento empresarial aprobada y vigente.');

    if (query.productId) {
      const item = await product(db, auth.tenantId, query.productId);
      const eligibility = await currentEligibility(db, auth.tenantId, query.productId);
      add('PRODUCT_ELIGIBLE', eligibility.partyTypes.includes('COMPANY') && item.isActive ? 'PASS' : 'FAIL',
        eligibility.partyTypes.includes('COMPANY') ? `${item.name} admite empresas.` : `${item.name} es solo para personas naturales.`);
      if (query.amount) {
        const amount = cents(query.amount);
        add('PRODUCT_AMOUNT', amount >= cents(item.minimumAmount) && amount <= cents(item.maximumAmount) ? 'PASS' : 'FAIL',
          `Rango del producto: ${item.minimumAmount} a ${item.maximumAmount}.`);
      }
    } else add('PRODUCT_ELIGIBLE', 'NOT_APPLICABLE', 'Elige un producto para comprobar su elegibilidad.');

    const kyb = dossier.kybProfile;
    add('KYB_PROFILE', kyb?.decision === 'APPROVED' && kyb.nextReviewOn >= today ? 'PASS' : 'FAIL',
      !kyb ? 'Falta el perfil de debida diligencia de la empresa.' : kyb.decision !== 'APPROVED' ? 'El perfil KYB no está aprobado.'
        : kyb.nextReviewOn < today ? 'La revisión del perfil KYB está vencida.' : 'Perfil KYB aprobado y vigente.');
    const risk = dossier.risk;
    const riskOk = risk?.decision === 'APPROVED' && risk.profileId === kyb?.id && (!risk.nextReviewOn || risk.nextReviewOn > today);
    add('RISK', riskOk && (!dossier.companyPep || risk!.procedure === 'ENHANCED') ? 'PASS' : 'FAIL',
      !risk ? 'Falta la evaluación de riesgo KYB.' : !riskOk ? 'La evaluación de riesgo no está aprobada, vencida o es de un perfil anterior.'
        : dossier.companyPep && risk.procedure !== 'ENHANCED' ? 'Hay una PEP en la estructura y la evaluación no es reforzada.'
          : 'Evaluación de riesgo aprobada y vigente.');
    const owners = dossier.beneficialOwners;
    add('BENEFICIAL_OWNERS', owners.approvedVersion && !owners.stale && !owners.blocking ? 'PASS' : 'FAIL',
      !owners.approvedVersion ? 'Falta una determinación de beneficiarios aprobada.' : owners.stale
        ? 'La estructura cambió después de la determinación aprobada.' : owners.blocking ? 'La estructura vigente tiene bloqueos.'
          : `Determinación versión ${owners.approvedVersion} vigente.`);

    const subjects = [{ screening: dossier.screening, visible: true }, ...dossier.counterparts.map((c) => ({ screening: c.screening, visible: c.visible }))];
    const hidden = subjects.filter((s) => !s.visible).length;
    const missing = subjects.filter((s) => s.visible && !s.screening).length;
    const pending = subjects.reduce((sum, s) => sum + (s.screening?.pending ?? 0), 0);
    const incomplete = subjects.some((s) => s.screening?.incomplete);
    add('SCREENING', hidden || missing || pending ? 'FAIL' : incomplete ? (policy?.allowPartialScreeningCoverage ? 'WARN' : 'FAIL') : 'PASS',
      hidden ? `${hidden} contraparte(s) fuera de tu alcance sin verificar.` : missing ? `${missing} sujeto(s) sin verificar en listas.`
        : pending ? `${pending} coincidencia(s) pendientes de revisión.`
          : incomplete ? 'La cobertura de fuentes está incompleta; la política decide si basta.' : 'Empresa y estructura verificadas.');

    const acts = (policy?.requiredActs ?? ['LOAN_REQUEST', 'CONTRACT_SIGN']) as (typeof REPRESENTATION_ACTS)[number][];
    for (const act of acts) {
      const representation = await representationFor(db, auth.tenantId, clientId, act);
      if (!representation.representationAvailable) {
        add(`POWER_${act}`, 'FAIL', representation.blockedReasons.filter((r) => !r.startsWith('Las operaciones financieras')).join(' ')
          || 'Ningún poder aprobado cubre este acto.');
        continue;
      }
      const joint = representation.representatives.filter((r) => r.signatureMode === 'JOINT');
      add(`POWER_${act}`, 'PASS', `${representation.representatives.length} representante(s) con poder vigente`
        + (joint.length ? `; ${joint.length} con firma mancomunada (${Math.max(...joint.map((r) => r.requiredSignatures))} firmas).` : '.'));
      const limits = (await db.query<{ powerId: string; currency: string; maxAmount: string | null; maxTermMonths: number | null }>(
        `SELECT power_id AS "powerId", currency, max_amount::text AS "maxAmount", max_term_months AS "maxTermMonths"
           FROM client_representation_power_limits WHERE tenant_id = $1 AND status = 'APPROVED' AND $2 = ANY(acts)
            AND power_id = ANY($3::uuid[])`, [auth.tenantId, act, representation.representatives.map((r) => r.powerId)])).rows;
      const structured = representation.representatives.filter((r) => limits.some((l) => l.powerId === r.powerId));
      if (!structured.length) {
        add(`LIMITS_${act}`, policy?.requireStructuredLimits ? 'FAIL' : 'WARN',
          'Sin límites estructurados: los límites del poder están solo en texto y una persona deberá revisarlos.');
        continue;
      }
      const covering = structured.filter((r) => limits.some((l) => l.powerId === r.powerId
        && (!query.currency || l.currency === query.currency)
        && (!query.amount || l.maxAmount === null || cents(query.amount) <= cents(l.maxAmount))
        && (!query.termMonths || l.maxTermMonths === null || query.termMonths <= l.maxTermMonths)));
      add(`LIMITS_${act}`, query.amount || query.termMonths ? (covering.length ? 'PASS' : 'FAIL') : 'NOT_APPLICABLE',
        covering.length ? `${covering.length} representante(s) con límites que cubren la operación.`
          : query.amount || query.termMonths ? 'Ningún representante tiene límites que cubran el monto, la moneda o el plazo.'
            : 'Indica monto y plazo para comparar con los límites.');
    }

    const categories = (await db.query<{ category: string }>('SELECT DISTINCT category FROM client_company_documents WHERE tenant_id = $1 AND client_id = $2',
      [auth.tenantId, clientId])).rows.map((r) => r.category);
    const required = policy?.requiredDocumentCategories ?? [];
    const absent = required.filter((c) => !categories.includes(c));
    add('DOCUMENTS', !policy ? 'NOT_APPLICABLE' : absent.length ? 'FAIL' : 'PASS',
      !policy ? 'La política define los documentos exigidos.' : absent.length ? `Faltan documentos: ${absent.join(', ')}.`
        : 'Documentos exigidos por la política en el expediente.');

    const analysis = (await db.query<{ id: string; version: number; currency: string; periods: { endDate: string; audited: boolean }[]; indicators: Indicators }>(
      `SELECT id, version, currency, periods, indicators FROM client_business_financial_analyses WHERE tenant_id = $1 AND client_id = $2
        ORDER BY version DESC LIMIT 1`, [auth.tenantId, clientId])).rows[0];
    if (!analysis) add('FINANCIALS', 'FAIL', 'Falta el análisis financiero de la empresa.');
    else {
      const latest = [...analysis.periods].sort((a, b) => a.endDate.localeCompare(b.endDate)).at(-1)!;
      const problems: string[] = [];
      if (query.currency && analysis.currency !== query.currency) problems.push(`el análisis está en ${analysis.currency}`);
      if (policy) {
        const fs = policy.financialStatements;
        if (analysis.periods.length < fs.minimumPeriods) problems.push(`la política pide ${fs.minimumPeriods} período(s)`);
        if (monthsBetween(latest.endDate, today) > fs.maximumAgeMonths) problems.push(`el último corte tiene más de ${fs.maximumAgeMonths} meses`);
        if (fs.auditedRequired && !latest.audited) problems.push('el último período no está auditado');
        const comparison = compareWithPolicy(analysis.indicators, policy);
        for (const [key, value] of Object.entries(comparison)) if (value === 'DOES_NOT_MEET' || value === 'NOT_COMPUTABLE') problems.push(`indicador ${key}: ${value}`);
      }
      add('FINANCIALS', problems.length ? 'FAIL' : policy ? 'PASS' : 'WARN', problems.length ? `Análisis versión ${analysis.version}: ${problems.join('; ')}.`
        : policy ? `Análisis versión ${analysis.version} conforme a la política.` : `Análisis versión ${analysis.version}; sin política no se juzgan sus indicadores.`);
    }

    const analysisRef = analysis ?? null;
    const enabled = !!policy?.companyLendingEnabled;
    add('FINANCIAL_LOCK', enabled ? 'PASS' : 'FAIL', enabled
      ? `La política versión ${policyRow!.version} habilita el financiamiento a empresas.`
      : 'El financiamiento a empresas está apagado: lo habilita una política K4 aprobada con esa opción.');
    const ready = checks.every((c) => c.status !== 'FAIL');
    const prepared = checks.filter((c) => c.code !== 'FINANCIAL_LOCK').every((c) => c.status !== 'FAIL');
    return { checks, policyRow, enabled, ready, prepared, analysisId: analysisRef?.id ?? null,
      checksSha256: sha256(checks.map(({ code, status }) => ({ code, status }))) };
  }
}

export async function readiness(req: Request) {
  const clientId = idParam(req, 'id');
  const query = readinessQuery.parse(req.query);
  return withCompliance(req, async (db) => {
    const gates = await evaluateBusinessGates(db, req, clientId, query);
    return { clientId, financialOperationsEnabled: gates.enabled, ready: gates.ready, preparedForK4B: gates.prepared,
      checks: gates.checks, checksSha256: gates.checksSha256,
      policy: gates.policyRow ? { versionId: gates.policyRow.versionId, version: gates.policyRow.version } : null };
  }, { readOnlySnapshot: true });
}

// ---------------------------------------------------------------------------
// K4-B · constancias de puertas en originación y desembolso

const termMonthsOf = (installments: number, frequency: string) =>
  frequency === 'WEEKLY' ? Math.ceil(installments * 12 / 52) : frequency === 'BIWEEKLY' ? Math.ceil(installments * 12 / 26) : installments;

export type LoanGateSubject = {
  loanId: string; clientId: string; productId: string; principal: string; currency: string; installmentCount: number; frequency: string;
};

/**
 * Revalida las puertas de una empresa dentro de la transacción de la operación y deja la constancia que la
 * base exige (209). Orden de bloqueo: el préstamo ya bloqueado por quien llama → contratos → poderes →
 * cliente empresa. Cualquier control en FAIL detiene la operación con el detalle.
 */
export async function attestLoanGates(db: PoolClient, req: Request, subject: LoanGateSubject, stage: 'ORIGINATION' | 'DISBURSEMENT') {
  const auth = authOf(req);
  if (stage === 'DISBURSEMENT') {
    await db.query('SELECT id FROM loan_contracts WHERE tenant_id = $1 AND loan_id = $2 ORDER BY id FOR SHARE', [auth.tenantId, subject.loanId]);
  }
  await db.query('SELECT id FROM client_representation_powers WHERE tenant_id = $1 AND company_client_id = $2 ORDER BY id FOR SHARE',
    [auth.tenantId, subject.clientId]);
  await db.query('SELECT id FROM clients WHERE tenant_id = $1 AND id = $2 FOR SHARE', [auth.tenantId, subject.clientId]);
  const gates = await evaluateBusinessGates(db, req, subject.clientId, {
    productId: subject.productId, amount: subject.principal, currency: subject.currency,
    termMonths: termMonthsOf(subject.installmentCount, subject.frequency)
  });
  if (stage === 'DISBURSEMENT') {
    const signed = (await db.query<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM loan_contracts c JOIN loans l ON (l.tenant_id, l.id) = (c.tenant_id, c.loan_id)
        WHERE c.tenant_id = $1 AND c.loan_id = $2 AND c.status = 'SIGNED' AND NOT c.is_archived AND c.terms_revision = l.terms_revision
          AND business_contract_signatures_satisfied_209(c.tenant_id, c.id)) AS ok`, [auth.tenantId, subject.loanId])).rows[0]!.ok;
    gates.checks.push({ code: 'CONTRACT_SIGNATURES', status: signed ? 'PASS' : 'FAIL', detail: signed
      ? 'Contrato vigente firmado según el modo de firma de los poderes.'
      : 'Falta el contrato vigente firmado por los representantes que exige el modo de firma.' });
  }
  const failed = gates.checks.filter((c) => c.status === 'FAIL');
  if (failed.length) {
    throw { status: 409, code: 'BUSINESS_GATES_FAILED', message: 'La empresa no cumple los requisitos para esta operación.',
      details: { stage, checks: gates.checks } };
  }
  const checksSha256 = sha256(gates.checks.map(({ code, status }) => ({ code, status })));
  await db.query(`INSERT INTO loan_business_gates (tenant_id, loan_id, client_id, stage, checks, checks_sha256, policy_version_id, analysis_id, created_by)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9)`, [auth.tenantId, subject.loanId, subject.clientId, stage, JSON.stringify(gates.checks),
    checksSha256, gates.policyRow!.versionId, gates.analysisId, auth.userId]);
  await audit(db, auth.tenantId, auth.userId, 'LOAN_BUSINESS_GATES_ATTESTED', 'loan', subject.loanId,
    { stage, checksSha256, policyVersion: gates.policyRow!.version });
  return { checks: gates.checks, checksSha256 };
}

/** Precomprobación de la originación, antes de que exista el préstamo: misma evaluación, sin constancia. */
export async function precheckOrigination(db: PoolClient, req: Request, subject: Omit<LoanGateSubject, 'loanId'>) {
  const gates = await evaluateBusinessGates(db, req, subject.clientId, {
    productId: subject.productId, amount: subject.principal, currency: subject.currency,
    termMonths: termMonthsOf(subject.installmentCount, subject.frequency)
  });
  return gates;
}
