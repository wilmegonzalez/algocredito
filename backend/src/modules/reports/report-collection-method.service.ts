import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { grantsPermission } from '../../core/security/permissions.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { hasAssignedPortfolioScope } from '../customers/client-workflow.service.js';
import { collectionCohortsAvailable } from './report-collection-cohorts.js';
import { reportsRepository } from './reports.repository.js';

const note = z.string().trim().min(10).max(1000);
const proposal = z.object({ effectiveOn: z.iso.date().refine(date => date.endsWith('-01')), basis: note }).strict();
const decision = z.object({ status: z.enum(['APPROVED','REJECTED']), reason: note }).strict();
const versionSchema = z.coerce.number().int().positive().max(2147483647);
const columns = `version,effective_on::text AS "effectiveOn",basis,prepared_by AS "preparedBy",
  prepared_at AS "preparedAt",status,decided_by AS "decidedBy",decided_at AS "decidedAt",decision_reason AS "decisionReason"`;

function actor(req: Request, permission?: string) {
  const auth = authOf(req);
  const scope = branchContextOf(req);
  if (!scope.canViewAll || scope.mode !== 'ALL' || hasAssignedPortfolioScope(auth.permissions, auth.assignedPortfolioScope)
    || ['reports.view','collections.view','payments.view',...(permission ? [permission] : [])]
      .some(key => !grantsPermission(auth.permissions,key))) {
    throw { status: 403, code: 'COLLECTION_METHOD_FORBIDDEN', message: 'Se requiere acceso institucional autorizado.' };
  }
  return auth;
}

export const listCollectionMethods: RequestHandler = async (req,res,next) => {
  try {
    const auth = actor(req);
    const before = versionSchema.optional().parse(req.query.before);
    const result = await reportsRepository.withTenant(auth.tenantId,async client => {
      if (!await collectionCohortsAvailable(client)) return { available: false, items: [], nextBefore: null };
      const { rows } = await client.query(`SELECT ${columns} FROM report_collection_methods
        WHERE tenant_id=$1 AND ($2::int IS NULL OR version<$2) ORDER BY version DESC LIMIT 21`, [auth.tenantId,before ?? null]);
      return { available: true, items: rows.slice(0,20), nextBefore: rows.length>20 ? rows[19].version : null };
    }, { readOnlySnapshot: true });
    res.set('Cache-Control','private, no-store').json(result);
  } catch (error) { next(error); }
};

export function writeCollectionMethod(review: boolean): RequestHandler {
  return async (req,res,next) => {
    try {
      const auth = actor(req, review ? 'accounting.period.manage' : 'collection-goals.manage');
      const result = await reportsRepository.withTenant(auth.tenantId,async client => {
        if (!await collectionCohortsAvailable(client)) {
          throw { status: 409, code: 'COLLECTION_METHOD_SCHEMA_REQUIRED', message: 'La metodología requiere el esquema 220.' };
        }
        await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('report-collection:'||$1,0)),
          set_config('app.report_collection_actor',$2,true)`,[auth.tenantId,auth.userId]);
        if (!review) {
          const data = proposal.parse(req.body);
          const { rows } = await client.query(`INSERT INTO report_collection_methods(tenant_id,version,effective_on,basis,prepared_by)
            SELECT $1,coalesce(max(version),0)+1,$2,$3,$4 FROM report_collection_methods WHERE tenant_id=$1
            RETURNING ${columns}`,[auth.tenantId,data.effectiveOn,data.basis,auth.userId]);
          await audit(client,auth.tenantId,auth.userId,'COLLECTION_METHOD_PROPOSED','report-collection-method',auth.tenantId,
            { version: rows[0].version, effectiveOn: data.effectiveOn });
          return rows[0];
        }

        const version = versionSchema.parse(req.params.version);
        const data = decision.parse(req.body);
        const { rows: [current] } = await client.query('SELECT prepared_by,status FROM report_collection_methods WHERE tenant_id=$1 AND version=$2',
          [auth.tenantId,version]);
        if (!current) throw { status: 404, code: 'COLLECTION_METHOD_NOT_FOUND', message: 'No se encontró la versión.' };
        if (current.prepared_by===auth.userId) {
          throw { status: 403, code: 'COLLECTION_METHOD_INDEPENDENT_REVIEW', message: 'Otra persona autorizada debe revisar la propuesta.' };
        }
        if (current.status!=='PROPOSED') {
          throw { status: 409, code: 'COLLECTION_METHOD_ALREADY_DECIDED', message: 'La versión ya tiene una decisión.' };
        }
        const { rows } = await client.query(`UPDATE report_collection_methods SET status=$3,decided_by=$4,decision_reason=$5
          WHERE tenant_id=$1 AND version=$2 RETURNING ${columns}`,[auth.tenantId,version,data.status,auth.userId,data.reason]);
        await audit(client,auth.tenantId,auth.userId,'COLLECTION_METHOD_DECIDED','report-collection-method',auth.tenantId,
          { version, status: data.status, reason: data.reason });
        return rows[0];
      });
      res.status(review ? 200 : 201).json(result);
    } catch (error) {
      if ((error as Error)?.message === 'COLLECTION_METHOD_EFFECTIVE_DATE_INVALID') {
        next({ status: 409, code: 'COLLECTION_METHOD_EFFECTIVE_DATE_INVALID',
          message: 'La vigencia debe ser futura y posterior a la última versión aprobada.' });
        return;
      }
      next(error);
    }
  };
}
