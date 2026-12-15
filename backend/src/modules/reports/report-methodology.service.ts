import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { branchContextOf } from '../branches/branch-access.service.js';
import { hasAssignedPortfolioScope } from '../customers/client-workflow.service.js';
import { reportsRepository } from './reports.repository.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';

const classes = z.enum(['INTEREST_INCOME', 'OTHER_GROSS_INCOME', 'INTEREST_EXPENSE', 'OPERATING_EXPENSE', 'EXCLUDED']);
const note = z.string().trim().min(10).max(1000);
const proposalSchema = z.object({
  effectiveOn: z.iso.date(), basis: note, classifications: z.record(uuid, classes)
    .refine(values => Object.keys(values).length >= 1 && Object.keys(values).length <= 3000)
}).strict();
const decisionSchema = z.object({ status: z.enum(['APPROVED', 'REJECTED']), reason: note }).strict();
export type Classification = z.infer<typeof classes>;
export type ProfitabilityMethodology = { version: number; effectiveOn: string; classifications: Record<string, Classification> };

const columns = `id,version,effective_on::text AS "effectiveOn",classifications,basis,status,
  prepared_by AS "preparedBy",prepared_at AS "preparedAt",decided_by AS "decidedBy",decided_at AS "decidedAt",
  decision_reason AS "decisionReason"`;

async function methodologyAvailable(client: PoolClient) {
  const result = await client.query<{ available: boolean }>(
    "SELECT to_regclass('public.report_profitability_methodologies') IS NOT NULL AS available"
  );
  return result.rows[0]?.available === true;
}

export async function approvedProfitabilityMethodologies(
  client: PoolClient, tenantId: string, from: string, to: string
) {
  if (!await methodologyAvailable(client)) return [];
  const result = await client.query<ProfitabilityMethodology>(`
    SELECT version,effective_on::text AS "effectiveOn",classifications
    FROM report_profitability_methodologies m
    WHERE tenant_id=$1 AND status='APPROVED' AND effective_on<=$3::date
      AND effective_on>=COALESCE((
        SELECT max(effective_on) FROM report_profitability_methodologies
        WHERE tenant_id=$1 AND status='APPROVED' AND effective_on<=$2::date
      ),$2::date)
    ORDER BY effective_on DESC`, [tenantId, from, to]);
  return result.rows;
}

function institutionActor(req: Request) {
  const auth = authOf(req);
  const branch = branchContextOf(req);
  if (!branch.canViewAll || branch.mode !== 'ALL' || hasAssignedPortfolioScope(auth.permissions, auth.assignedPortfolioScope)) {
    throw { status: 403, code: 'REPORT_INSTITUTIONAL_SCOPE_REQUIRED',
      message: 'Selecciona Todas las sucursales con acceso institucional.' };
  }
  return auth;
}

async function mutationContext(client: PoolClient, tenant: string, actor: string) {
  if (!await methodologyAvailable(client)) {
    throw { status: 409, code: 'REPORT_METHODOLOGY_SCHEMA_REQUIRED',
      message: 'La gestión de metodologías requiere el esquema 214.' };
  }
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('report-profitability:'||$1,0)),
    set_config('app.report_methodology_actor',$2,true)`, [tenant, actor]);
}

function handleMethodologyError(error: unknown, next: Parameters<RequestHandler>[2]) {
  const message = (error as { message?: string }).message;
  const messages: Record<string, string> = {
    REPORT_METHODOLOGY_EFFECTIVE_DATE_INVALID: 'Elige una vigencia futura posterior a la última metodología aprobada.',
    REPORT_METHODOLOGY_INVALID_CLASSIFICATION: 'Revisa que las cuentas pertenezcan al plan de la empresa y que sus clasificaciones sean compatibles.',
    REPORT_METHODOLOGY_INCOMPLETE: 'Clasifica todas las cuentas contabilizables de ingresos y gastos antes de aprobar.',
    REPORT_METHODOLOGY_ACTOR_FORBIDDEN: 'Tu acceso actual no permite realizar esta acción.'
  };
  if (message && messages[message]) {
    next({ status: message.endsWith('_FORBIDDEN') ? 403 : 409, code: message, message: messages[message] });
  } else next(error);
}

export const listProfitabilityMethodologies: RequestHandler = async (req, res, next) => {
  try {
    const auth = institutionActor(req);
    const output = await reportsRepository.withTenant(auth.tenantId, async client => {
      const available = await methodologyAvailable(client);
      if (!available) return { available, items: [] };
      const before = z.coerce.number().int().positive().max(2147483647).optional().parse(req.query.before);
      const result = await client.query(`SELECT ${columns} FROM report_profitability_methodologies
        WHERE tenant_id=$1 AND ($2::int IS NULL OR version<$2) ORDER BY version DESC LIMIT 21`,
      [auth.tenantId, before ?? null]);
      const items = result.rows.slice(0, 20);
      return { available, items, nextBefore: result.rows.length > 20 ? items.at(-1).version : null };
    }, { readOnlySnapshot: true });
    res.set('Cache-Control', 'private, no-store').json(output);
  } catch (error) { next(error); }
};

export const proposeProfitabilityMethodology: RequestHandler = async (req, res, next) => {
  try {
    const auth = institutionActor(req);
    const data = proposalSchema.parse(req.body);
    const item = await reportsRepository.withTenant(auth.tenantId, async client => {
      await mutationContext(client, auth.tenantId, auth.userId);
      const result = await client.query(`
        INSERT INTO report_profitability_methodologies (tenant_id,version,effective_on,classifications,basis,prepared_by)
        SELECT $1,COALESCE(max(version),0)+1,$2,$3::jsonb,$4,$5 FROM report_profitability_methodologies
        WHERE tenant_id=$1 RETURNING ${columns}`,
      [auth.tenantId, data.effectiveOn, JSON.stringify(data.classifications), data.basis, auth.userId]);
      const row = result.rows[0];
      await audit(client, auth.tenantId, auth.userId, 'REPORT_METHODOLOGY_PROPOSED', 'report-methodology', row.id,
        { version: row.version, effectiveOn: row.effectiveOn });
      return row;
    });
    res.status(201).json(item);
  } catch (error) { handleMethodologyError(error, next); }
};

export const decideProfitabilityMethodology: RequestHandler = async (req, res, next) => {
  try {
    const auth = institutionActor(req);
    const id = uuid.parse(req.params.methodologyId);
    const data = decisionSchema.parse(req.body);
    const item = await reportsRepository.withTenant(auth.tenantId, async client => {
      await mutationContext(client, auth.tenantId, auth.userId);
      const { rows: [current] } = await client.query(
        'SELECT prepared_by,status FROM report_profitability_methodologies WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [auth.tenantId, id]
      );
      if (!current) throw { status: 404, code: 'REPORT_METHODOLOGY_NOT_FOUND', message: 'No se encontró la versión solicitada.' };
      if (current.prepared_by === auth.userId) {
        throw { status: 403, code: 'REPORT_METHODOLOGY_INDEPENDENT_REVIEW',
          message: 'La decisión corresponde a una persona autorizada distinta de quien preparó la propuesta.' };
      }
      if (current.status !== 'PROPOSED') {
        throw { status: 409, code: 'REPORT_METHODOLOGY_ALREADY_DECIDED', message: 'La versión ya tiene una decisión registrada.' };
      }
      const result = await client.query(`UPDATE report_profitability_methodologies SET status=$3,decided_by=$4,
        decision_reason=$5 WHERE tenant_id=$1 AND id=$2 RETURNING ${columns}`,
      [auth.tenantId, id, data.status, auth.userId, data.reason]);
      const row = result.rows[0];
      await audit(client, auth.tenantId, auth.userId, 'REPORT_METHODOLOGY_DECIDED', 'report-methodology', id,
        { version: row.version, status: row.status, effectiveOn: row.effectiveOn, reason: data.reason });
      return row;
    });
    res.json(item);
  } catch (error) { handleMethodologyError(error, next); }
};
