import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { repository } from '../../core/database/repository.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf, dateText, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { assertClientInScope } from './client-scope.js';

const frequencies = ['MONTHLY', 'SEMIMONTHLY', 'BIWEEKLY'] as const;
const input = z.object({
  expectedVersion: z.number().int().min(0).max(2147483646),
  effectiveOn: dateText.refine(value => {
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value && value >= '1900-01-01';
  }),
  salary: z.object({
    amount: z.string().regex(/^(?:0|[1-9][0-9]{0,10})(?:\.[0-9]{1,2})?$/).refine(value => Number(value) > 0),
    currency: z.string().regex(/^[A-Z]{3}$/),
    frequency: z.enum(frequencies)
  }).strict().nullable(),
  reason: z.string().trim().min(3).max(500).refine(value => !value.includes('\0'))
}).strict();
const unavailable = { status: 503, code: 'CLIENT_INCOME_UNAVAILABLE', message: 'El registro de ingresos requiere la actualización de la base de datos.' };
const forbidden = { status: 403, code: 'CLIENT_INCOME_FORBIDDEN', message: 'No tienes permiso para consultar el sueldo del perfil.' };
const conflict = { status: 409, code: 'CLIENT_INCOME_CHANGED', message: 'El sueldo cambió. Actualiza los datos del perfil antes de guardar.' };

type Income = {
  version: number; effectiveOn: string; amount: string | null; currency: string | null;
  frequency: typeof frequencies[number] | null; monthlyAmount: string | null; recordedAt: string;
};

export async function clientIncomeAvailable(db: PoolClient): Promise<boolean> {
  const { rows } = await db.query<{ ready: boolean }>("SELECT to_regclass('public.client_income_versions') IS NOT NULL AS ready");
  return rows[0]!.ready;
}

async function person(db: PoolClient, req: Request, clientId: string, lock?: 'read' | 'write') {
  const { tenantId } = authOf(req);
  await assertClientInScope(db, req, clientId, { hideArchived: true });
  const result = await db.query<{ today: string; branchId: string }>(`
    SELECT (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date::text AS today,
           coalesce(c.servicing_branch_id,c.origin_branch_id) AS "branchId"
    FROM clients c JOIN organizations o ON o.id=c.tenant_id
    WHERE c.tenant_id=$1 AND c.id=$2 AND c.party_type='PERSON' AND NOT c.is_archived AND NOT c.is_anonymized
    ${lock === 'write' ? 'FOR UPDATE OF c' : lock === 'read' ? 'FOR SHARE OF c' : ''}`, [tenantId, clientId]);
  if (!result.rows[0]) throw { status: 404, code: 'CLIENT_INCOME_NOT_FOUND', message: 'El perfil de ingresos no está disponible para este cliente.' };
  if (lock) await assertClientInScope(db, req, clientId, { hideArchived: true });
  return result.rows[0];
}

const incomeColumns = `version, effective_on::text AS "effectiveOn", amount::text AS amount, currency, frequency,
  CASE frequency WHEN 'MONTHLY' THEN amount WHEN 'SEMIMONTHLY' THEN amount*2
    WHEN 'BIWEEKLY' THEN round(amount*26/12,2) END::text AS "monthlyAmount", recorded_at AS "recordedAt"`;

async function latest(db: PoolClient, tenantId: string, clientId: string): Promise<Income | null> {
  const { rows } = await db.query<Income>(`SELECT ${incomeColumns} FROM client_income_versions
    WHERE tenant_id=$1 AND client_id=$2 ORDER BY version DESC LIMIT 1`, [tenantId, clientId]);
  return rows[0] ?? null;
}

export async function canReadAssessmentIncome(db: PoolClient, req: Request, clientId: string): Promise<boolean> {
  if (!hasPermission(authOf(req), 'clients.income.view')) return false;
  try {
    await person(db, req, clientId);
    return true;
  } catch (error) {
    if ((error as { status?: number }).status === 404) return false;
    throw error;
  }
}

export async function assessmentClientIncome(db: PoolClient, req: Request, clientId: string, expectedVersion: number | null) {
  const auth = authOf(req);
  if (!hasPermission(auth, 'clients.income.view')) {
    throw forbidden;
  }
  if (!await clientIncomeAvailable(db)) throw unavailable;
  await person(db, req, clientId, 'read');
  const current = await latest(db, auth.tenantId, clientId);
  if ((current?.version ?? null) !== expectedVersion) throw conflict;
  return current;
}

export const getClientIncome: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const { tenantId } = auth;
    const clientId = uuid.parse(req.params.id);
    const query = z.object({ history: z.enum(['true','false']).optional(),
      assessment: z.enum(['true','false']).optional() }).strict().parse(req.query);
    const canRead = hasPermission(auth, 'clients.income.view');
    if (!canRead && (query.assessment !== 'true' || query.history === 'true')) throw forbidden;
    const result = await repository.withTenant(tenantId, async db => {
      const available = await clientIncomeAvailable(db);
      // The loan worksheet only needs to choose legacy or profile mode here.
      if (!canRead || !available) return { available, canRead, current: null, items: [], today: null };
      const { today } = await person(db, req, clientId);
      const current = await latest(db, tenantId, clientId);
      const items = query.history === 'true' ? (await db.query<Income>(`SELECT ${incomeColumns} FROM client_income_versions
        WHERE tenant_id=$1 AND client_id=$2 ORDER BY version DESC LIMIT 20`, [tenantId, clientId])).rows : [];
      return { available, canRead, current, items, today };
    });
    res.set('Cache-Control', 'no-store').json(result);
  } catch (error) { next(error); }
};

export const postClientIncome: RequestHandler = async (req, res, next) => {
  try {
    const { tenantId, userId } = authOf(req);
    const clientId = uuid.parse(req.params.id);
    const data = input.parse(req.body);
    const result = await repository.withTenant(tenantId, async db => {
      if (!await clientIncomeAvailable(db)) throw unavailable;
      const { today, branchId } = await person(db, req, clientId, 'write');
      const current = await latest(db, tenantId, clientId);
      if ((current?.version ?? 0) !== data.expectedVersion) throw conflict;
      if (data.effectiveOn > today || (current && data.effectiveOn < current.effectiveOn)) {
        throw { status: 422, code: 'CLIENT_INCOME_DATE_INVALID', message: 'Usa una fecha vigente que no sea anterior a la del último registro.' };
      }
      const version = data.expectedVersion + 1;
      await db.query("SELECT set_config('app.client_income_actor',$1,true)", [userId]);
      const { rows } = await db.query<Income>(`INSERT INTO client_income_versions
        (tenant_id,client_id,version,effective_on,amount,currency,frequency,reason,recorded_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${incomeColumns}`, [
        tenantId, clientId, version, data.effectiveOn, data.salary?.amount ?? null,
        data.salary?.currency ?? null, data.salary?.frequency ?? null, data.reason, userId
      ]);
      await audit(db, tenantId, userId, 'CLIENT_INCOME_RECORDED', 'client', clientId, { version, servicingBranchId: branchId });
      return rows[0];
    });
    res.set('Cache-Control', 'no-store').status(201).json(result);
  } catch (error) { next(error); }
};
