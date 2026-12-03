import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { repository } from '../../core/database/repository.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { renderDetailedReport } from '../reports/report-export.service.js';
import { branchContextOf } from '../branches/branch-access.service.js';

const reference = z.string().trim().min(3).max(300);
const reason = z.string().trim().min(3).max(500);
const identity = { id: z.uuid(), reason };
const policy = z.object({ ...identity, enabled: z.boolean() }).strict();
const product = z.object({ ...identity, parentId: z.uuid(),
  mode: z.enum(['DISABLED','CAPITALIZATION','CASH','BANK_TRANSFER']),
  accountingReference: reference.optional(), fiscalReference: reference.optional() }).strict();
const request = z.object({ ...identity, parentId: z.uuid(), startsOn: z.iso.date(), endsOn: z.iso.date(),
  evidenceReference: reference }).strict();
const decision = z.object({ status: z.enum(['APPROVED','REJECTED']), reason }).strict();
type Kind = 'POLICY' | 'PRODUCT' | 'REQUEST';
type Operation = 'list' | 'propose' | 'decide';

const table = 'external_interest_preparations_224';
const fields = `p.id,p.parent_id AS "parentId",p.enabled,p.mode,p.accounting_reference AS "accountingReference",
  p.fiscal_reference AS "fiscalReference",p.starts_on::text AS "startsOn",p.ends_on::text AS "endsOn",
  p.currency,p.amount::text,p.evidence_reference AS "evidenceReference",p.reason,p.status,
  p.prepared_by AS "preparedBy",p.prepared_at AS "preparedAt",p.decided_at AS "decidedAt",
  p.decided_by AS "decidedBy",p.decision_reason AS "decisionReason"`;
const issue = (status: number, message: string) => ({ status, code: 'INTEREST_PREPARATION', message });

export function externalInterestPreparation(kind: Kind, operation: Operation): RequestHandler {
  return async (req: Request, res, next) => {
    const auth = authOf(req);
    try {
      if (kind !== 'REQUEST' && (branchContextOf(req).mode !== 'ALL' || !branchContextOf(req).canViewAll)) {
        throw issue(403, 'La configuración exige acceso institucional.');
      }
      const scopeId = kind === 'POLICY' ? null : z.uuid().parse(req.params[kind === 'PRODUCT' ? 'productId' : 'accountId']);
      const data = await repository.withTenant(auth.tenantId, async db => {
        const installed = (await db.query<{ installed: boolean }>(
          "SELECT to_regclass('public.external_interest_preparations_224') IS NOT NULL AS installed")).rows[0]?.installed;
        if (!installed) {
          if (operation === 'list') return { available: false, selected: null, rows: [] };
          throw issue(409, 'La preparación requiere el esquema 224.');
        }
        const base = [auth.tenantId, kind, scopeId];
        const scope = `p.tenant_id=$1 AND p.kind=$2 AND
          ($3::uuid IS NULL OR CASE WHEN p.kind='PRODUCT' THEN p.product_id ELSE p.account_id END=$3)`;
        if (operation === 'list') {
          const reservationsInstalled = kind === 'REQUEST' && (await db.query<{ installed: boolean }>(
            "SELECT to_regclass('public.external_interest_reservations_225') IS NOT NULL AS installed"
          )).rows[0]?.installed;
          const cashInstalled = reservationsInstalled && (await db.query<{ installed: boolean }>(
            "SELECT to_regclass('public.external_interest_cash_postings_226') IS NOT NULL AS installed"
          )).rows[0]?.installed;
          const bankInstalled = cashInstalled && (await db.query<{installed:boolean}>(
            "SELECT to_regclass('public.interest_bank_orders_227') IS NOT NULL AS installed"
          )).rows[0]?.installed;
          const reservationProjection = reservationsInstalled ? `
            CASE ${cashInstalled ? "WHEN returned.id IS NOT NULL THEN 'RETURNED' WHEN paid.id IS NOT NULL THEN 'PAID'" : ''}
              ${bankInstalled ? `WHEN bank.state='REVERSED' THEN 'BANK_RETURNED' WHEN bank.state='CONFIRMED' THEN 'BANK_PAID'
                WHEN bank.state IN ('SENT','PROCESSING','UNCERTAIN') THEN 'BANK_PENDING'
                WHEN bank.state IN ('CANCELLED','REJECTED') THEN 'CANCELLED'` : ''}
              WHEN r.release_kind IS NOT NULL THEN r.release_kind
              WHEN r.expires_at<=statement_timestamp() THEN 'EXPIRED'
              WHEN r.request_id IS NOT NULL THEN 'RESERVED' END AS "reservationStatus"` : 'NULL AS "reservationStatus"';
          const reservationJoin = reservationsInstalled ? `LEFT JOIN public.external_interest_reservations_225 r
            ON (r.tenant_id,r.request_id)=(p.tenant_id,p.id)` : '';
          const settlementJoin = cashInstalled ? `LEFT JOIN public.external_interest_cash_postings_226 paid
            ON (paid.tenant_id,paid.request_id,paid.kind)=(p.tenant_id,p.id,'PAYMENT')
            LEFT JOIN public.external_interest_cash_postings_226 returned ON (returned.tenant_id,returned.original_id)=(paid.tenant_id,paid.id)` : '';
          const bankJoin = bankInstalled ? `LEFT JOIN public.interest_bank_orders_227 bank
            ON (bank.tenant_id,bank.request_id)=(p.tenant_id,p.id)` : '';
          const rows = (await db.query(`SELECT ${fields},${reservationProjection},
            (p.kind='REQUEST' ${cashInstalled ? 'AND paid.id IS NULL' : ''}
             ${bankInstalled ? "AND bank.state IS DISTINCT FROM 'CONFIRMED'" : ''} AND jsonb_array_length(p.accruals)=(
              SELECT count(*) FROM customer_account_interest_accruals a
              WHERE (a.tenant_id,a.account_id)=(p.tenant_id,p.account_id) AND p.accruals ? a.id::text
                AND a.status='ACCRUED' AND a.posting_id IS NULL
            )) AS "observedPending"
            FROM ${table} p ${reservationJoin} ${settlementJoin} ${bankJoin} WHERE ${scope} ORDER BY p.prepared_at DESC,p.id DESC LIMIT 30`, base)).rows;
          const selected = (await db.query(`SELECT p.id,p.enabled,p.mode FROM ${table} p
            WHERE p.tenant_id=$1 AND p.status='APPROVED' AND (
              ($2 IN ('POLICY','PRODUCT') AND p.kind='POLICY') OR ($2='REQUEST' AND p.kind='PRODUCT'
                AND p.product_id=(SELECT product_id FROM customer_accounts WHERE tenant_id=$1 AND id=$3)
                AND p.parent_id=(SELECT id FROM ${table} WHERE tenant_id=$1 AND kind='POLICY' AND status='APPROVED'
                  AND enabled AND id=(SELECT id FROM ${table} WHERE tenant_id=$1 AND kind='POLICY' AND status='APPROVED'
                    ORDER BY decided_at DESC,id DESC LIMIT 1))))
            ORDER BY p.decided_at DESC,p.id DESC LIMIT 1`, base)).rows[0] ?? null;
          return { available: true, selected, rows, actor: auth.userId,
            canPrepare: hasPermission(auth, 'accounts.interest.manage'), canDecide: hasPermission(auth, 'accounts.interest.approve') };
        }
        await db.query(`SELECT set_config('app.external_interest_actor',$1,true),
          pg_advisory_xact_lock(hashtextextended('external-interest-preparation:'||$2,0))`, [auth.userId,auth.tenantId]);
        const change = operation === 'decide' ? decision.parse(req.body) : null;
        const draft = operation === 'propose' ? (kind === 'POLICY' ? policy : kind === 'PRODUCT' ? product : request).parse(req.body) : null;
        const id = draft?.id ?? z.uuid().parse(req.params.preparationId);
        if (draft) {
          const candidate = {
            parentId: 'parentId' in draft ? draft.parentId : null, enabled: 'enabled' in draft ? draft.enabled : null,
            mode: 'mode' in draft ? draft.mode : null, accountingReference: 'accountingReference' in draft ? draft.accountingReference ?? null : null,
            fiscalReference: 'fiscalReference' in draft ? draft.fiscalReference ?? null : null,
            startsOn: 'startsOn' in draft ? draft.startsOn : null, endsOn: 'endsOn' in draft ? draft.endsOn : null,
            evidenceReference: 'evidenceReference' in draft ? draft.evidenceReference : null
          };
          const values = [...base,id,auth.userId,candidate.parentId,candidate.enabled,candidate.mode,candidate.accountingReference,
            candidate.fiscalReference,candidate.startsOn,candidate.endsOn,candidate.evidenceReference,draft.reason];
          const previous = (await db.query(`SELECT p.id FROM ${table} p WHERE p.tenant_id=$1 AND p.id=$4
            AND ${scope} AND p.prepared_by=$5 AND p.parent_id IS NOT DISTINCT FROM $6
            AND p.enabled IS NOT DISTINCT FROM $7 AND ($2='REQUEST' OR p.mode IS NOT DISTINCT FROM $8)
            AND p.accounting_reference IS NOT DISTINCT FROM $9 AND p.fiscal_reference IS NOT DISTINCT FROM $10
            AND p.starts_on IS NOT DISTINCT FROM $11 AND p.ends_on IS NOT DISTINCT FROM $12
            AND p.evidence_reference IS NOT DISTINCT FROM $13 AND p.reason=$14`, values)).rowCount;
          if (previous) return { id };
          const made = await db.query(`INSERT INTO ${table}
            (tenant_id,kind,product_id,account_id,branch_id,id,prepared_by,parent_id,enabled,mode,accounting_reference,
              fiscal_reference,starts_on,ends_on,evidence_reference,reason,currency)
            SELECT $1,$2,CASE WHEN $2='PRODUCT' THEN $3::uuid ELSE a.product_id END,
              a.id,a.branch_id,$4,$5,$6,$7,CASE WHEN $2='REQUEST' THEN p.mode ELSE $8 END,
              $9,$10,$11,$12,$13,$14,a.currency
            FROM (SELECT 1) q LEFT JOIN customer_accounts a ON $2='REQUEST' AND (a.tenant_id,a.id)=($1,$3)
            LEFT JOIN ${table} p ON (p.tenant_id,p.id)=($1,$6)
            WHERE $2<>'REQUEST' OR a.id IS NOT NULL RETURNING id`, values);
          if (!made.rowCount) throw issue(404, 'Cuenta no encontrada.');
        } else if (change) {
          const changed = await db.query(`UPDATE ${table} p SET status=$5,decided_by=$6,decision_reason=$7
            WHERE ${scope} AND p.id=$4 AND p.status='PROPOSED' AND p.prepared_by<>$6 RETURNING p.id`,
          [...base,id,change.status,auth.userId,change.reason]);
          if (!changed.rowCount) throw issue(409, 'La propuesta requiere una decisión independiente y vigente.');
        }
        await audit(db, auth.tenantId, auth.userId, draft ? 'EXTERNAL_INTEREST_PREPARED' : 'EXTERNAL_INTEREST_DECIDED',
          'external-interest-preparation', id, { kind, status: change?.status ?? 'PROPOSED' });
        return { id };
      });
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(data);
    } catch (error) {
      const err = error as { message?: string; code?: string };
      if (err.message === 'INTEREST_PREPARATION_FORBIDDEN') return next(issue(403, 'No tienes autorización para esta operación.'));
      if (err.message === 'INTEREST_PREPARATION_INVALID' || ['23505','23514','23503'].includes(err.code ?? '')) {
        return next(issue(409, 'La propuesta, configuración o período ya no es válido.'));
      }
      next(error);
    }
  };
}


export async function externalInterestPreparationReceipt(req: Request) {
  const { tenantId, userId } = authOf(req);
  const accountId = z.uuid().parse(req.params.accountId);
  const id = z.uuid().parse(req.params.preparationId);
  return repository.withTenant(tenantId, async db => {
    if (!(await db.query("SELECT to_regclass('public.external_interest_preparations_224') IS NOT NULL AS installed")).rows[0]?.installed) {
      throw issue(404, 'No se encontró la preparación.');
    }
    const row = (await db.query(`SELECT p.id,p.starts_on::text AS "startsOn",p.ends_on::text AS "endsOn",
      p.amount::text,p.currency,p.mode,p.decided_at::text AS "approvedAt",p.decided_by AS "approvedBy",
      o.name,o.timezone,(statement_timestamp() AT TIME ZONE o.timezone)::date::text AS today
      FROM ${table} p JOIN financial_organizations_177 o ON o.id=p.tenant_id
      WHERE p.tenant_id=$1 AND p.account_id=$2 AND p.id=$3 AND p.kind='REQUEST' AND p.status='APPROVED'`,
    [tenantId,accountId,id])).rows[0];
    if (!row) throw issue(404, 'No se encontró la preparación aprobada.');
    const file = await renderDetailedReport({
      definition: { title: 'Constancia de preparación de intereses', supportsDateRange: true,
        description: 'Preparación administrativa. Esta constancia no acredita un pago ni una reserva financiera.',
        columns: [
          { key: 'id', label: 'Identificador', type: 'text' },
          { key: 'mode', label: 'Modalidad propuesta', type: 'text' },
          { key: 'currency', label: 'Moneda', type: 'text' },
          { key: 'amount', label: 'Importe de referencia', type: 'money' },
          { key: 'approvedAt', label: 'Fecha de aprobación', type: 'text' },
          { key: 'approvedBy', label: 'Identificador del revisor', type: 'text' }
        ] },
      organization: { name: row.name, timezone: row.timezone, currency: row.currency },
      period: { from: row.startsOn, to: row.endsOn, operationalDate: row.today },
      rows: [{ ...row, mode: row.mode === 'CASH' ? 'Efectivo (preparación)' : 'Transferencia (preparación)' }],
      filters: {}, summary: []
    }, 'pdf');
    await audit(db,tenantId,userId,'EXTERNAL_INTEREST_PREPARATION_DOWNLOADED',
      'external-interest-preparation',id,{ accountId });
    return { ...file, fileName: `preparacion-intereses-${id}.pdf` };
  });
}
