import { clientNameSql } from '../../shared/client-display-name.js';
import { createHash } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { branchContextOf } from '../branches/branch-access.service.js';
import { hasAssignedPortfolioScope } from '../customers/client-workflow.service.js';
import { grantsPermission } from '../../core/security/permissions.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { readStoredFile, removeStoredFile, storeSecureFile, validateSecureUpload } from '../../shared/secure-file-storage.js';
import { reportsRepository } from './reports.repository.js';

const reason = z.string().trim().min(10).max(1000);
const currency = z.string().regex(/^[A-Z]{3}$/);
const amount = z.string().regex(/^(?:0|[1-9][0-9]{0,15})(?:\.[0-9]{1,2})?$/).refine(value => Number(value)>0);
const date = z.iso.date();
const base = { currency, effectiveOn: date, evidenceFileId: uuid, reason };
export const reportRiskProposal = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('OWNERSHIP'), accountId: uuid, expiresOn: date.optional(),
    participants: z.array(z.object({ clientId: uuid, bps: z.number().int().min(1).max(10000) }).strict()).min(1).max(30)
      .refine(values => values.reduce((sum, item) => sum + item.bps, 0) === 10000
        && new Set(values.map(item => item.clientId.toLowerCase())).size === values.length) }).strict(),
  z.object({ ...base, kind: z.literal('COVERAGE'), expiresOn: date.optional(), amount,
    bps: z.number().int().min(0).max(10000), excludedProducts: z.array(z.string().trim().min(1).max(60)).max(100) }).strict(),
  z.object({ ...base, kind: z.literal('RECOVERY'), paymentId: uuid, originInstallmentId: uuid, amount,
    relation: z.enum(['WORKOUT','CHARGE_OFF','SUBSTITUTION']), workoutId: uuid.optional() }).strict(),
  z.object({ ...base, kind: z.literal('REVERSAL'), reversesId: uuid }).strict()
]).superRefine((value, ctx) => {
  if ('expiresOn' in value && value.expiresOn && value.expiresOn<=value.effectiveOn) {
    ctx.addIssue({ code: 'custom', path: ['expiresOn'], message: 'El vencimiento debe ser posterior al inicio.' });
  }
  if (value.kind==='RECOVERY' && ((value.relation==='WORKOUT')!==Boolean(value.workoutId))) {
    ctx.addIssue({ code: 'custom', path: ['workoutId'], message: 'Indica la modificación aplicada para esta relación.' });
  }
});

const optionTypes = {
  accounts: 'OWNERSHIP', participants: 'OWNERSHIP', receipts: 'RECOVERY', obligations: 'RECOVERY',
  workouts: 'RECOVERY', products: 'COVERAGE', allocations: 'REVERSAL'
} as const;

const options = {
  accounts: `SELECT a.id,concat(a.account_number,' · ',a.currency) label,a.currency
    FROM customer_accounts a JOIN account_product_types t ON t.code=a.product_type
    WHERE a.tenant_id=$1 AND t.regulatory_class='DEPOSIT_TAKING' AND a.account_number ILIKE '%'||$2||'%'`,
  participants: `SELECT c.id, ${clientNameSql('c')} AS label FROM clients c
    WHERE c.tenant_id=$1 AND NOT c.is_archived AND NOT c.is_anonymized AND ${clientNameSql('c')} ILIKE '%'||$2||'%'`,
  receipts: `SELECT p.id,p.currency,concat(p.receipt_number,' · ',l.loan_number,' · ',p.operational_date) AS label
    FROM payments p JOIN loans l ON (l.tenant_id,l.id)=(p.tenant_id,p.loan_id)
    JOIN clients c ON (c.tenant_id,c.id)=(l.tenant_id,l.client_id)
    WHERE p.tenant_id=$1 AND p.status='CONFIRMED' AND NOT c.is_archived AND NOT c.is_anonymized
      AND (p.receipt_number ILIKE '%'||$2||'%' OR l.loan_number ILIKE '%'||$2||'%')`,
  obligations: `SELECT i.id,l.currency,concat(l.loan_number,' · Cuota ',i.installment_number,' · ',i.due_date) AS label
    FROM payments p JOIN loans d ON (d.tenant_id,d.id)=(p.tenant_id,p.loan_id)
    JOIN loans l ON (l.tenant_id,l.client_id,l.currency)=(d.tenant_id,d.client_id,d.currency) AND l.id<>d.id
    JOIN installments i ON (i.tenant_id,i.loan_id)=(l.tenant_id,l.id)
    WHERE p.tenant_id=$1 AND p.id=$3 AND p.status='CONFIRMED' AND i.principal_amount>0 AND l.loan_number ILIKE '%'||$2||'%'`,
  workouts: `SELECT w.id,concat(l.loan_number,' · ',w.applied_at::date) AS label
    FROM payments p JOIN loan_workouts w ON (w.tenant_id,w.resulting_loan_id)=(p.tenant_id,p.loan_id)
    JOIN loans l ON (l.tenant_id,l.id)=(w.tenant_id,w.source_loan_id)
    WHERE p.tenant_id=$1 AND p.id=$3 AND w.status='APPLIED' AND w.applied_at<=p.created_at
      AND l.loan_number ILIKE '%'||$2||'%'`,
  products: `SELECT code AS id,code AS label FROM account_product_types
    WHERE $1::uuid IS NOT NULL AND regulatory_class='DEPOSIT_TAKING' AND code ILIKE '%'||$2||'%'`,
  allocations: `SELECT e.id,e.currency,concat(p.receipt_number,' · ',i.installment_number,' · ',e.amount,' ',e.currency) AS label
    FROM report_risk_evidence_229 e
    JOIN payments p ON (p.tenant_id,p.id)=(e.tenant_id,e.payment_id)
    JOIN installments i ON (i.tenant_id,i.id)=(e.tenant_id,e.origin_installment_id)
    WHERE e.tenant_id=$1 AND e.kind='RECOVERY' AND e.status='APPROVED' AND p.receipt_number ILIKE '%'||$2||'%'
      AND NOT EXISTS (SELECT 1 FROM report_risk_evidence_229 x WHERE (x.tenant_id,x.reverses_id)=(e.tenant_id,e.id)
        AND x.kind='REVERSAL' AND x.status='APPROVED')`
} as const;

const kinds = z.enum(['OWNERSHIP','COVERAGE','RECOVERY','REVERSAL']);
type Kind = z.infer<typeof kinds>;
const permissions: Record<Kind, { view: string[]; propose: string }> = {
  OWNERSHIP: { view: ['accounts.view','clients.view'], propose: 'accounts.manage' },
  COVERAGE: { view: ['accounts.view','accounting.view','clients.view'], propose: 'accounting.settings.manage' },
  RECOVERY: { view: ['collections.view','payments.view','loans.view'], propose: 'collection-goals.manage' },
  REVERSAL: { view: ['collections.view','payments.view','loans.view'], propose: 'collection-goals.manage' }
};
const columns = `id,kind,currency,effective_on::text AS "effectiveOn",expires_on::text AS "expiresOn",account_id AS "accountId",
  payment_id AS "paymentId",origin_installment_id AS "originInstallmentId",workout_id AS "workoutId",reverses_id AS "reversesId",
  amount::text,details,reason,evidence_file_id AS "evidenceFileId",evidence_sha256 AS "evidenceSha256",status,
  prepared_by AS "preparedBy",prepared_at AS "preparedAt",decided_by AS "decidedBy",decided_at AS "decidedAt",decision_reason AS "decisionReason"`;

export async function reportRiskAvailable(db: PoolClient) {
  const { rows: [contract] } = await db.query<{ available: boolean }>("SELECT to_regclass('public.report_risk_evidence_229') IS NOT NULL AS available");
  return contract?.available === true;
}

function problem(status: number, code: string, message: string) { return { status, code, message }; }
function actor(req: Request, kind: Kind, operation: 'view'|'propose'|'review') {
  const auth = authOf(req), branch = branchContextOf(req);
  const required = ['reports.view', ...permissions[kind].view,
    ...(operation==='propose' ? [permissions[kind].propose] : operation==='review' ? ['accounting.period.manage'] : [])];
  if (!branch.canViewAll || branch.mode!=='ALL' || hasAssignedPortfolioScope(auth.permissions, auth.assignedPortfolioScope)
    || !required.every(key => grantsPermission(auth.permissions,key))) {
    throw problem(403,'REPORT_RISK_ACTOR_FORBIDDEN','Se requiere acceso institucional vigente para esta evidencia.');
  }
  return auth;
}

function handleError(error: unknown, next: Parameters<RequestHandler>[2]) {
  const failure = error as { message?: string; code?: string };
  if (failure.code==='23505') return next(problem(409,'REPORT_RISK_CONFLICT','Ya existe una versión o reverso aprobado para ese alcance.'));
  if (failure.message?.startsWith('REPORT_RISK_')) return next(problem(failure.message.endsWith('FORBIDDEN') ? 403 : 409,
    failure.message, ({
      REPORT_RISK_RECOVERY_DUPLICATE: 'Ya existe una imputación vigente para este recibo y obligación.',
      REPORT_RISK_RECOVERY_LIMIT: 'La imputación excede el capital disponible del recibo o la obligación de origen.',
      REPORT_RISK_INDEPENDENT_DECISION: 'La aprobación corresponde a una persona distinta de quien preparó la propuesta.',
      REPORT_RISK_INVALID_RELATION: 'La relación indicada no está respaldada por los registros seleccionados.'
    } as Record<string,string>)[failure.message] ?? 'No se pudo validar la evidencia o los registros seleccionados.'));
  next(error);
}

async function mutationContext(db: PoolClient, userId: string) {
  if (!await reportRiskAvailable(db)) throw problem(409,'REPORT_RISK_SCHEMA_REQUIRED','La gestión de evidencia requiere el esquema 229.');
  await db.query("SELECT set_config('app.report_risk_actor',$1,true)", [userId]);
}

export const riskEvidenceOptions: RequestHandler = async (req,res,next) => {
  try {
    const type = z.enum(['accounts','participants','receipts','obligations','workouts','products','allocations']).parse(req.params.type);
    const auth = actor(req,optionTypes[type],'propose');
    const { search, receipt } = z.object({ search: z.string().trim().max(100).default(''),receipt: uuid.optional() }).parse(req.query);
    const usesReceipt = type==='obligations' || type==='workouts';
    if ((usesReceipt && !receipt) || (!usesReceipt && type!=='products' && search.length<2)) {
      res.json([]); return;
    }
    const rows = await reportsRepository.withTenant(auth.tenantId,async db => {
      if (!await reportRiskAvailable(db)) return [];
      return (await db.query(`${options[type]} ORDER BY label,id LIMIT 25`,
        usesReceipt ? [auth.tenantId,search,receipt] : [auth.tenantId,search])).rows;
    },{ readOnlySnapshot: true });
    res.set('Cache-Control','private, no-store').json(rows);
  } catch (error) { handleError(error,next); }
};

export const listRiskEvidence: RequestHandler = async (req,res,next) => {
  try {
    const kind = kinds.parse(req.params.kind), auth = actor(req,kind,'view');
    const offset = z.coerce.number().int().min(0).max(25000).default(0).parse(req.query.offset);
    const response = await reportsRepository.withTenant(auth.tenantId, async db => {
      if (!await reportRiskAvailable(db)) return { available: false, items: [], hasMore: false };
      const { rows } = await db.query(`WITH page AS (
        SELECT ${columns} FROM report_risk_evidence_229 WHERE tenant_id=$1 AND kind=$2
        ORDER BY prepared_at DESC,id DESC LIMIT 26 OFFSET $3
      )
      SELECT e.id,e.kind,e.currency,e."effectiveOn",e."expiresOn",e."accountId",e."paymentId",e."originInstallmentId",
        e."workoutId",e."reversesId",e.amount,e.reason,e."evidenceFileId",e."evidenceSha256",e.status,
        e."preparedBy",e."preparedAt",e."decidedBy",e."decidedAt",e."decisionReason",
        maker.name AS "preparedName",checker.name AS "decidedName",
        CASE e.kind
          WHEN 'OWNERSHIP' THEN e.details||jsonb_build_object('labels',
            coalesce((SELECT jsonb_agg(label ORDER BY n) FROM (
              SELECT 0 AS n,concat('Cuenta ',a.account_number) AS label FROM customer_accounts a
              WHERE (a.tenant_id,a.id)=($1,e."accountId")
              UNION ALL SELECT 1,concat(CASE WHEN c.is_anonymized OR c.is_archived THEN 'Titular protegido' ELSE ${clientNameSql('c')} END,
                ' · ',s.bps::numeric/100,'%')
              FROM jsonb_to_recordset(e.details->'participants') s("clientId" uuid,bps integer)
              JOIN clients c ON (c.tenant_id,c.id)=($1,s."clientId")
            ) names),'[]'))
          WHEN 'RECOVERY' THEN e.details||jsonb_build_object('labels',jsonb_build_array(
            concat('Recibo ',p.receipt_number,' · ',d.loan_number),
            concat('Obligación de origen ',o.loan_number,' · cuota ',i.installment_number)))
          WHEN 'REVERSAL' THEN e.details||jsonb_build_object('labels',jsonb_build_array(
            concat('Recibo ',p.receipt_number,' · ',original.amount,' ',original.currency),
            concat('Obligación de origen ',o.loan_number,' · cuota ',i.installment_number)))
          ELSE e.details END AS details
      FROM page e LEFT JOIN users maker ON maker.id=e."preparedBy"
      LEFT JOIN users checker ON checker.id=e."decidedBy"
      LEFT JOIN report_risk_evidence_229 original ON (original.tenant_id,original.id)=($1,e."reversesId")
      LEFT JOIN payments p ON (p.tenant_id,p.id)=($1,coalesce(e."paymentId",original.payment_id))
      LEFT JOIN loans d ON (d.tenant_id,d.id)=($1,p.loan_id)
      LEFT JOIN installments i ON (i.tenant_id,i.id)=($1,coalesce(e."originInstallmentId",original.origin_installment_id))
      LEFT JOIN loans o ON (o.tenant_id,o.id)=($1,i.loan_id)
      ORDER BY e."preparedAt" DESC,e.id`,[auth.tenantId,kind,offset]);
      return { available: true, items: rows.slice(0,25), hasMore: rows.length>25 };
    }, { readOnlySnapshot: true });
    res.set('Cache-Control','private, no-store').json(response);
  } catch (error) { handleError(error,next); }
};

export const proposeRiskEvidence: RequestHandler = async (req,res,next) => {
  try {
    const value = reportRiskProposal.parse(req.body), auth = actor(req,value.kind,'propose');
    const details = value.kind==='OWNERSHIP' ? { participants: value.participants }
      : value.kind==='COVERAGE' ? { bps: value.bps, excludedProducts: value.excludedProducts }
        : value.kind==='RECOVERY' ? { relation: value.relation } : {};
    const item = await reportsRepository.withTenant(auth.tenantId, async db => {
      await mutationContext(db,auth.userId);
      const { rows: [record] } = await db.query(`INSERT INTO report_risk_evidence_229
        (tenant_id,kind,currency,effective_on,expires_on,account_id,payment_id,origin_installment_id,workout_id,reverses_id,
         amount,details,evidence_file_id,evidence_sha256,reason,prepared_by)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,f.id,f.sha256,$14,$15 FROM stored_files f
        WHERE f.tenant_id=$1 AND f.id=$13 AND f.created_by=$15 AND f.storage_key LIKE $1::uuid::text||'/report-risk-evidence/%'
        RETURNING ${columns}`, [auth.tenantId,value.kind,value.currency,value.effectiveOn,
        'expiresOn' in value ? value.expiresOn ?? null : null,value.kind==='OWNERSHIP' ? value.accountId : null,
        value.kind==='RECOVERY' ? value.paymentId : null,value.kind==='RECOVERY' ? value.originInstallmentId : null,
        value.kind==='RECOVERY' ? value.workoutId ?? null : null,value.kind==='REVERSAL' ? value.reversesId : null,
        'amount' in value ? value.amount : null, JSON.stringify(details),value.evidenceFileId,value.reason,auth.userId]);
      if (!record) throw problem(404,'REPORT_RISK_EVIDENCE_NOT_FOUND','No se encontró un archivo de evidencia autorizado.');
      await audit(db,auth.tenantId,auth.userId,'REPORT_RISK_PROPOSED','report-risk-evidence',record.id,{ kind: value.kind });
      return record;
    });
    res.status(201).json(item);
  } catch (error) { handleError(error,next); }
};

export const reviewRiskEvidence: RequestHandler = async (req,res,next) => {
  try {
    const kind = kinds.parse(req.params.kind), id = uuid.parse(req.params.id), auth = actor(req,kind,'review');
    const verdict = z.object({ status: z.enum(['APPROVED','REJECTED']), reason }).strict().parse(req.body);
    const item = await reportsRepository.withTenant(auth.tenantId, async db => {
      await mutationContext(db,auth.userId);
      const { rows: [record] } = await db.query(`UPDATE report_risk_evidence_229 SET status=$4,decided_by=$5,decision_reason=$6
        WHERE tenant_id=$1 AND kind=$2 AND id=$3 AND status='PROPOSED' RETURNING ${columns}`,
      [auth.tenantId,kind,id,verdict.status,auth.userId,verdict.reason]);
      if (!record) throw problem(409,'REPORT_RISK_ALREADY_DECIDED','La propuesta no está disponible para revisión.');
      await audit(db,auth.tenantId,auth.userId,'REPORT_RISK_DECIDED','report-risk-evidence',id,{ kind, status: verdict.status });
      return record;
    });
    res.json(item);
  } catch (error) { handleError(error,next); }
};

export const uploadRiskEvidence: RequestHandler = async (req,res,next) => {
  let staged: string | undefined;
  try {
    const kind = kinds.parse(req.params.kind), auth = actor(req,kind,'propose');
    const file = validateSecureUpload(req.body,req.get('X-File-Name') || 'evidencia.pdf',req.get('content-type') ?? '');
    const stored = await storeSecureFile(auth.tenantId,file,undefined,'report-risk-evidence');
    staged = stored.storageKey;
    const id = await reportsRepository.withTenant(auth.tenantId,async db => {
      await mutationContext(db,auth.userId);
      const { rows: [row] } = await db.query<{ id: string }>(`INSERT INTO stored_files
        (tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,[auth.tenantId,stored.storageKey,file.originalName,file.mimeType,
        file.extension,file.byteSize,file.sha256,stored.malwareScanStatus,auth.userId]);
      await audit(db,auth.tenantId,auth.userId,'REPORT_RISK_FILE_STORED','stored-file',row!.id,{ kind });
      return row!.id;
    });
    staged = undefined;
    res.status(201).json({ id });
  } catch (error) {
    if (staged) await removeStoredFile(staged).catch(() => undefined);
    handleError(error,next);
  }
};

export const downloadRiskEvidence: RequestHandler = async (req,res,next) => {
  try {
    const kind = kinds.parse(req.params.kind), id = uuid.parse(req.params.id), auth = actor(req,kind,'view');
    const evidence = await reportsRepository.withTenant(auth.tenantId, async db => {
      if (!await reportRiskAvailable(db)) throw problem(404,'REPORT_RISK_EVIDENCE_NOT_FOUND','No se encontró la evidencia.');
      const { rows: [file] } = await db.query<{ key: string; sha: string; bytes: number; mime: string; extension: string }>(`SELECT f.storage_key AS key,e.evidence_sha256 AS sha,f.byte_size AS bytes,f.mime_type AS mime,f.extension
        FROM report_risk_evidence_229 e JOIN stored_files f ON (f.tenant_id,f.id)=(e.tenant_id,e.evidence_file_id)
        WHERE e.tenant_id=$1 AND e.id=$2 AND e.kind=$3 AND f.storage_key LIKE $1::uuid::text||'/report-risk-evidence/%'`,[auth.tenantId,id,kind]);
      if (!file) throw problem(404,'REPORT_RISK_EVIDENCE_NOT_FOUND','No se encontró la evidencia.');
      const bytes = await readStoredFile(file.key);
      if (Number(file.bytes)!==bytes.length || createHash('sha256').update(bytes).digest('hex')!==file.sha) {
        throw problem(409,'REPORT_RISK_EVIDENCE_INTEGRITY','La evidencia no corresponde a la huella registrada.');
      }
      await audit(db,auth.tenantId,auth.userId,'REPORT_RISK_FILE_READ','report-risk-evidence',id,{ kind });
      return { bytes,mime:file.mime,extension:file.extension };
    });
    res.set('Cache-Control','private, no-store').set('X-Content-Type-Options','nosniff')
      .attachment(`evidencia-${id}.${evidence.extension}`).type(evidence.mime).send(evidence.bytes);
  } catch (error) { handleError(error,next); }
};
