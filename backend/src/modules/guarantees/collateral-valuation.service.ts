import { createHash } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { readStoredFile } from '../../shared/secure-file-storage.js';
import { audit } from '../../shared/utils.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { fail, text } from '../customers/client-company.service.js';
import { guaranteesRepository as repo } from './guarantees.repository.js';
import { collateralValues, readCollateralCoverage } from './collateral-coverage.repository.js';

const id = z.string().uuid().transform(value => value.toLowerCase());
const reason = text(10, 1000);
const amount = z.string().regex(/^\d{1,12}(?:\.\d{1,2})?$/);
const percent = z.string().regex(/^\d{1,3}(?:\.\d{1,6})?$/).refine(value => Number(value)<=100);
const version = z.number().int().min(0).max(2147483646);
const currency = z.string().regex(/^[A-Z]{3}$/);
const method = z.object({ expectedVersion: version, name: text(3,160), commercialPercent: percent, realizationPercent: percent, basis: reason }).strict();
const valuation = z.object({
  expectedVersion: version, methodId: id, evidenceId: id, kind: z.enum(['INITIAL','PERIODIC','EXTRAORDINARY']),
  currency, commercial: amount, realization: amount, ownership: percent, appraisedOn: z.iso.date(),
  remindOn: z.iso.date(), validUntil: z.iso.date(), appraiser: text(3,160), basis: reason, restriction: text(3,500).nullable(),
  liens: z.array(z.object({ reference: text(3,160), priority: z.number().int().positive().max(2147483647),
    amount, currency }).strict()).max(50),
  allocations: z.array(z.object({ linkId: id, percent }).strict()).max(100)
}).strict().refine(data => data.appraisedOn<=data.remindOn && data.remindOn<=data.validUntil &&
  data.appraisedOn<data.validUntil && Number(data.commercial)>=Number(data.realization) && Number(data.ownership)>0,
{ message: 'Revisa las fechas, los valores y la participación de propiedad.' });
const review = z.object({ action: z.enum(['APPROVE','REJECT']), reason }).strict();
const pageNumber = z.coerce.number().int().min(1).max(100000).default(1);
const coverageQuery = z.object({ loanId: id.optional(), clientId: id.optional(), page: pageNumber }).strict();
const assetQuery = z.object({ collateralId: id.optional(), clientId: id.optional(), loanId: id.optional(), dueOnly: z.literal('1').optional(), mineOnly: z.literal('1').optional(), page: pageNumber, methodPage: pageNumber }).strict();

const messages: Record<string, string> = {
  COLLATERAL_219_VERSION: 'El expediente cambió. Actualiza la consulta.',
  COLLATERAL_219_IMMUTABLE: 'La versión ya fue decidida.',
  COLLATERAL_219_FORBIDDEN: 'La decisión requiere otra persona autorizada.',
  COLLATERAL_219_DATES: 'La tasación debe estar vigente y su fecha no puede preceder la última aprobada.',
  COLLATERAL_219_EVIDENCE: 'La evidencia activa debe pertenecer al bien y pasar la comprobación de integridad.',
  COLLATERAL_219_METHOD: 'Usa la última metodología aprobada.',
  COLLATERAL_219_KIND: 'Selecciona la clase de valoración que corresponde al historial del bien.',
  COLLATERAL_219_LIEN: 'Revisa los gravámenes, referencias, prioridad, importes y moneda.',
  COLLATERAL_219_ALLOCATION: 'La distribución exige vínculos activos de la misma moneda, sin duplicados y hasta 100 %. '
};
export function canReadValuations(req: Request) {
  const auth = authOf(req), branch = branchContextOf(req);
  return branch?.mode === 'ALL' && branch.canViewAll && !assignedPortfolioOnly(req)
    && ['guarantees.view','loans.view','clients.view','branches.view-all'].every(key => hasPermission(auth,key));
}
function handle(work: RequestHandler): RequestHandler {
  return async (req,res,next) => {
    try {
      if (!canReadValuations(req)) fail(403,'COLLATERAL_INSTITUTIONAL_SCOPE','Selecciona Todas las sucursales y verifica tus permisos sobre las garantías.');
      await work(req,res,next);
    } catch (error) {
      const value = error as { message?: string; constraint?: string };
      const code = value.constraint?.startsWith('collateral_one_proposed_') ? 'COLLATERAL_219_VERSION' : value.message ?? '';
      next(messages[code] ? { status: code.endsWith('FORBIDDEN') ? 403 : 409, code, message: messages[code] } : error);
    }
  };
}
const renewalRequirements = `v.valuation_id IS NOT NULL AND v.remind_on<=$2::date
  AND NOT EXISTS (SELECT 1 FROM collateral_valuations pending
    WHERE (pending.tenant_id,pending.collateral_id)=(a.tenant_id,a.id) AND pending.status='PROPOSED')
  AND EXISTS (SELECT 1 FROM loan_collateral g JOIN loans l ON (l.tenant_id,l.id)=(g.tenant_id,g.loan_id)
    JOIN clients c ON (c.tenant_id,c.id)=(l.tenant_id,l.client_id)
    WHERE (g.tenant_id,g.collateral_id)=(a.tenant_id,a.id) AND g.is_active AND NOT c.is_archived AND NOT c.is_anonymized
      AND l.status::text IN ('ACTIVE','DEFAULTED','DISBURSED'))`;

function businessDate(db: PoolClient, tenantId: string) {
  return db.query<{ date: string }>(`SELECT (statement_timestamp() AT TIME ZONE timezone)::date::text AS date
    FROM organizations WHERE id=$1`,[tenantId]).then(result => result.rows[0]!.date);
}
async function writeContext(db: PoolClient, tenantId: string, actorId: string) {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('collateral-valuation:'||$1,0)),set_config('app.collateral_actor',$2,true)",[tenantId,actorId]);
}
async function evidence(db: PoolClient, tenantId: string, collateralId: string, evidenceId: string) {
  const { rows: [file] } = await db.query<{ storage_key: string; sha256: string }>(
    `SELECT f.storage_key,f.sha256 FROM guarantee_documents d JOIN stored_files f ON (f.tenant_id,f.id)=(d.tenant_id,d.file_id)
     WHERE d.tenant_id=$1 AND d.collateral_id=$2 AND d.id=$3 AND d.is_active AND f.malware_scan_status IN ('CLEAN','SKIPPED_DEVELOPMENT')`,
    [tenantId,collateralId,evidenceId]);
  if (!file) return fail(409,'COLLATERAL_219_EVIDENCE',messages.COLLATERAL_219_EVIDENCE!);
  const bytes = await readStoredFile(file.storage_key).catch(() => fail(409,'COLLATERAL_219_EVIDENCE',messages.COLLATERAL_219_EVIDENCE!));
  if (createHash('sha256').update(bytes).digest('hex')!==file.sha256) fail(409,'COLLATERAL_219_EVIDENCE',messages.COLLATERAL_219_EVIDENCE!);
  return file.sha256;
}
export const getCollateralValuations = handle(async (req,res) => {
  const auth = authOf(req), query = assetQuery.parse(req.query);
  const data = await repo.withTenant(auth.tenantId, async db => {
    const date = await businessDate(db,auth.tenantId);
    const { rows } = await db.query(`WITH valued AS (${collateralValues})
      SELECT a.id,a.asset_type AS label,a.description,v.appraisal_status AS "appraisalStatus",v.eligible::text,v.currency,v.version AS "approvedVersion",v.valid_until::text AS "validUntil"
      FROM valued v JOIN collateral_assets a ON (a.tenant_id,a.id)=(v.tenant_id,v.id)
      WHERE ($3::uuid IS NULL OR a.id=$3) AND ($4::uuid IS NULL OR a.client_id=$4 OR EXISTS (
        SELECT 1 FROM loan_collateral g JOIN loans l ON (l.tenant_id,l.id)=(g.tenant_id,g.loan_id)
        WHERE (g.tenant_id,g.collateral_id)=(a.tenant_id,a.id) AND g.is_active AND l.client_id=$4))
        AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM loan_collateral g
          WHERE (g.tenant_id,g.collateral_id,g.loan_id)=(a.tenant_id,a.id,$5) AND g.is_active))
        AND (NOT $7::boolean OR (${renewalRequirements} AND (NOT $8::boolean OR v.prepared_by=$9)))
      ORDER BY a.created_at DESC,a.id LIMIT 26 OFFSET $6`,[auth.tenantId,date,query.collateralId??null,query.clientId??null,
      query.loanId??null,query.collateralId?0:(query.page-1)*25,query.dueOnly==='1',query.mineOnly==='1',auth.userId]);
    const { rows: methodRows } = await db.query(`SELECT id,version,name,commercial_pct::text AS "commercialPercent",realization_pct::text AS "realizationPercent",
      basis,status,decided_at AS "decidedAt",decision_reason AS "decisionReason",prepared_by<>$2 AS "otherReviewer",
      (SELECT name FROM users WHERE id=m.prepared_by) AS "preparedBy",
      (SELECT name FROM users WHERE id=m.decided_by) AS "decidedBy"
      FROM collateral_valuation_methods m WHERE tenant_id=$1 ORDER BY version DESC LIMIT 26 OFFSET $3`,
      [auth.tenantId,auth.userId,(query.methodPage-1)*25]);
    const methodHistory = { methods: methodRows.slice(0,25), hasMoreMethods: methodRows.length>25 };
    const { rows: [approvedMethod] } = await db.query(`SELECT id,name,version FROM collateral_valuation_methods
      WHERE tenant_id=$1 AND status='APPROVED' ORDER BY version DESC LIMIT 1`,[auth.tenantId]);
    if (!query.collateralId) return { items: rows.slice(0,25), hasMore: rows.length>25, ...methodHistory, approvedMethod, date };
    if (!rows.length) fail(404,'COLLATERAL_NOT_FOUND','Bien en garantía no encontrado.');
    const { rows: valuations } = await db.query(`SELECT id,version,kind,status,appraiser,basis,restriction,currency,liens,allocations,
      method_id AS "methodId",evidence_id AS "evidenceId",evidence_sha256 AS "evidenceSha256",
      commercial::text,realization::text,ownership_pct::text AS ownership,appraised_on::text AS "appraisedOn",
      remind_on::text AS "remindOn",valid_until::text AS "validUntil",decision_reason AS "decisionReason",
      prepared_at AS "preparedAt",decided_at AS "decidedAt",
      (SELECT name FROM users WHERE id=v.prepared_by) AS "preparedBy",
      (SELECT name FROM users WHERE id=v.decided_by) AS "decidedBy",
      (SELECT name||' · versión '||version FROM collateral_valuation_methods WHERE (tenant_id,id)=(v.tenant_id,v.method_id)) AS "methodLabel",
      prepared_by<>$3 AS "otherReviewer"
      FROM collateral_valuations v WHERE tenant_id=$1 AND collateral_id=$2 ORDER BY version DESC LIMIT 26 OFFSET $4`,
      [auth.tenantId,query.collateralId,auth.userId,(query.page-1)*25]);
    const { rows: documents } = await db.query(`SELECT id,title,is_active AS "isActive" FROM guarantee_documents
      WHERE tenant_id=$1 AND collateral_id=$2 ORDER BY is_active DESC,created_at DESC LIMIT 100`,[auth.tenantId,query.collateralId]);
    const { rows: links } = await db.query(`SELECT g.id,l.loan_number AS "loanNumber",l.currency
      FROM loan_collateral g JOIN loans l ON (l.tenant_id,l.id)=(g.tenant_id,g.loan_id)
      JOIN clients c ON (c.tenant_id,c.id)=(l.tenant_id,l.client_id)
      WHERE g.tenant_id=$1 AND g.collateral_id=$2 AND g.is_active AND NOT c.is_archived AND NOT c.is_anonymized
      ORDER BY l.loan_number`,[auth.tenantId,query.collateralId]);
    return { items:rows, valuations:valuations.slice(0,25), hasMore:valuations.length>25, ...methodHistory, approvedMethod, documents, links,date };
  },{ readOnlySnapshot:true });
  res.json({ ...data, canPrepare:hasPermission(auth,'guarantees.create'), canReview:hasPermission(auth,'guarantees.validate') });
});
export const getCollateralCoverage = handle(async (req,res) => {
  const auth = authOf(req), query = coverageQuery.parse(req.query);
  const data = await repo.withTenant(auth.tenantId, async db => readCollateralCoverage(db, {
    tenantId:auth.tenantId, userId:auth.userId, date:await businessDate(db,auth.tenantId),
    loanId:query.loanId,clientId:query.clientId
  },query.page,25),{readOnlySnapshot:true});
  res.json(data);
});
export const proposeCollateralMethod = handle(async (req,res) => {
  const auth=authOf(req), input=method.parse(req.body);
  const record=await repo.withTenant(auth.tenantId,async db => {
    await writeContext(db,auth.tenantId,auth.userId);
    const {rows:[row]}=await db.query(`INSERT INTO collateral_valuation_methods
      (tenant_id,version,name,commercial_pct,realization_pct,basis,prepared_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
      RETURNING id,version`,[auth.tenantId,input.expectedVersion+1,input.name,input.commercialPercent,input.realizationPercent,input.basis,auth.userId]);
    await audit(db,auth.tenantId,auth.userId,'COLLATERAL_METHOD_PROPOSED','collateral_method',row.id,{ version:row.version });
    return row;
  });
  res.status(201).json(record);
});
export const proposeCollateralValue = handle(async (req,res) => {
  const auth=authOf(req), collateralId=id.parse(req.params.collateralId), input=valuation.parse(req.body);
  const record=await repo.withTenant(auth.tenantId,async db => {
    await writeContext(db,auth.tenantId,auth.userId);
    const sha=await evidence(db,auth.tenantId,collateralId,input.evidenceId);
    const {rows:[row]}=await db.query(`INSERT INTO collateral_valuations
      (tenant_id,collateral_id,version,method_id,evidence_id,evidence_sha256,kind,currency,commercial,realization,ownership_pct,
       appraised_on,remind_on,valid_until,appraiser,basis,restriction,liens,allocations,prepared_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id,version`,
      [auth.tenantId,collateralId,input.expectedVersion+1,input.methodId,input.evidenceId,sha,input.kind,input.currency,
       input.commercial,input.realization,input.ownership,input.appraisedOn,input.remindOn,input.validUntil,input.appraiser,input.basis,
       input.restriction,JSON.stringify(input.liens),JSON.stringify(input.allocations),auth.userId]);
    await audit(db,auth.tenantId,auth.userId,'COLLATERAL_VALUE_PROPOSED','collateral_value',row.id,{collateralId,version:row.version});
    return row;
  });
  res.status(201).json(record);
});

function decide(table: 'collateral_valuation_methods'|'collateral_valuations') {
  const isMethod=table==='collateral_valuation_methods';
  const entity=isMethod?'collateral_method':'collateral_value';
  return handle(async (req,res) => {
    const auth=authOf(req), versionId=id.parse(req.params.versionId), input=review.parse(req.body);
    const status=input.action==='APPROVE'?'APPROVED':'REJECTED';
    await repo.withTenant(auth.tenantId,async db => {
      await writeContext(db,auth.tenantId,auth.userId);
      const {rows:[row]}=await db.query(`SELECT * FROM ${table} WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,[auth.tenantId,versionId]);
      if (!row) fail(404,'COLLATERAL_VERSION_NOT_FOUND','Versión no encontrada.');
      if (row.prepared_by===auth.userId) fail(403,'COLLATERAL_219_FORBIDDEN',messages.COLLATERAL_219_FORBIDDEN!);
      if (row.status!=='PROPOSED') fail(409,'COLLATERAL_219_IMMUTABLE',messages.COLLATERAL_219_IMMUTABLE!);
      if (!isMethod && status==='APPROVED' && await evidence(db,auth.tenantId,row.collateral_id,row.evidence_id)!==row.evidence_sha256)
        fail(409,'COLLATERAL_219_EVIDENCE',messages.COLLATERAL_219_EVIDENCE!);
      await db.query(`UPDATE ${table} SET status=$3,decided_by=$4,decision_reason=$5 WHERE tenant_id=$1 AND id=$2`,
        [auth.tenantId,versionId,status,auth.userId,input.reason]);
      await audit(db,auth.tenantId,auth.userId,`${entity.toUpperCase()}_${status}`,entity,versionId,{version:row.version});
    });
    res.json({status});
  });
}
export const decideCollateralMethod = decide('collateral_valuation_methods');
export const decideCollateralValue = decide('collateral_valuations');

export async function hasCollateralRenewalTasks(req: Request, db?: PoolClient, mineOnly = false): Promise<boolean> {
  if (!canReadValuations(req) || !hasPermission(authOf(req),'guarantees.create')) return false;
  const {tenantId}=authOf(req);
  const load=async (client:PoolClient) => {
    const date=await businessDate(client,tenantId);
    const { rows:[row] }=await client.query<{due:boolean}>(`SELECT EXISTS (
      SELECT 1 FROM (${collateralValues}) v JOIN collateral_assets a ON (a.tenant_id,a.id)=(v.tenant_id,v.id)
      WHERE ${renewalRequirements} AND (NOT $3::boolean OR v.prepared_by=$4)
    ) AS due`,[tenantId,date,mineOnly,authOf(req).userId]);
    return row?.due===true;
  };
  return db?load(db):repo.withTenant(tenantId,load,{readOnlySnapshot:true});
}
