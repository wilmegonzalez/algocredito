import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { DATABASE_GUARD_MESSAGES } from '../../core/http/database-guard-catalog.js';
import { repository } from '../../core/database/repository.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { lockedOwnSession } from '../cash/cash-account-session.js';
import { deliverAccountWithdrawal } from '../cash/cash-account-withdrawal.service.js';
import { receiveAccountDeposit } from '../cash/cash-account-deposit.service.js';
import { recordExplicitAccountingEvent, reverseAccountingEvent, type ExplicitLine } from '../accounting/accounting-ledger.service.js';
import { renderDetailedReport } from '../reports/report-export.service.js';
import { interestAccount } from './account-interest.service.js';
import { fingerprint } from './account-interest.rules.js';
import { legalClassAuthorized } from './account-gates.js';
import { ACCOUNT_IN_PORTFOLIO_SQL } from './account-portfolio-scope.js';

type Action = 'rules' | 'propose' | 'decide' | 'activity' | 'reserve' | 'cancel' | 'pay' | 'request-return' | 'approve-return' | 'return';
const configurationActions: Action[] = ['rules', 'propose', 'decide'];
const evidence = z.string().trim().min(5).max(500);
const uuid = z.uuid();
const ruleSchema = z.object({
  id: uuid, currency: z.string().regex(/^[A-Z]{3}$/u), effectiveFrom: z.iso.date(),
  effectiveUntil: z.iso.date().nullable(), enabled: z.boolean(), payableAccountId: uuid, cashAccountId: uuid,
  taxAccountId: uuid.nullable(), taxMode: z.enum(['EXEMPT', 'WITHHOLD']),
  rateBps: z.number().int().min(0).max(9999), exemptThrough: z.string().regex(/^\d{1,16}(?:\.\d{1,2})?$/u), evidence
}).strict();
const tender = z.object({
  id: uuid, cashSessionId: uuid, evidence,
  lines: z.array(z.object({ denominationId: uuid, quantity: z.number().int().min(1).max(2_147_483_647) }).strict()).min(1).max(100)
}).strict();
const paymentSchema = tender.extend({ ruleId: uuid });
const OPERATION = 'SAVINGS_INTEREST_CASH';

interface Posting {
  id: string;
  request_id: string;
  account_id: string;
  branch_id: string;
  rule_id: string;
  kind: 'PAYMENT' | 'RETURN';
  gross: string;
  withheld: string;
  net: string;
  currency: string;
  operational_date: string;
  fingerprint: string;
  original_id: string | null;
}

function failure(status: number, code: string, message: string) {
  return { status, code, message };
}

async function isInstalled(db: PoolClient) {
  return (await db.query<{ ready: boolean }>(
    "SELECT to_regclass('public.external_interest_cash_postings_226') IS NOT NULL AS ready"
  )).rows[0]?.ready === true;
}

async function applyCash(req: Request, db: PoolClient, accountId: string, id: string, returning: boolean) {
  const { tenantId, userId } = authOf(req);
  const data = returning ? tender.parse(req.body) : paymentSchema.parse(req.body);
  const lines = [...data.lines].sort((left, right) => left.denominationId.localeCompare(right.denominationId));
  const kind = returning ? 'RETURN' : 'PAYMENT';
  const ruleId = 'ruleId' in data ? String(data.ruleId) : null;
  const print = fingerprint([kind, accountId, id, ruleId, userId, data.cashSessionId, data.evidence, lines]);
  // A retry reads an immutable result. It must also work after the original session closes.
  const previous = async () => (await db.query<Posting>(`SELECT p.*, gross::text, withheld::text, net::text,
    operational_date::text FROM external_interest_cash_postings_226 p WHERE (tenant_id,id)=($1,$2)`,
  [tenantId, data.id])).rows[0];
  const replay = (post: Posting) => {
    if (post.fingerprint !== print || post.account_id !== accountId) throw failure(409, 'IDEMPOTENCY_CONFLICT', 'La clave ya pertenece a otra operación.');
    return { id: post.id, requestId: post.request_id, gross: post.gross, withheld: post.withheld, net: post.net,
      currency: post.currency, kind: post.kind, replayed: true };
  };
  const existing = await previous();
  if (existing) return replay(existing);

  const account = await interestAccount(db, tenantId, accountId);
  if (!account) throw failure(404, 'ACCOUNT_NOT_FOUND', 'No se encontró la cuenta.');
  const session = await lockedOwnSession(db, { tenantId, actorId: userId, currency: account.currency,
    cashSessionId: data.cashSessionId }, returning ? 'DEPOSIT' : 'WITHDRAWAL');
  if (session.branch_id !== account.branch_id) throw failure(422, 'ACCOUNT_BRANCH_MISMATCH', 'La jornada debe corresponder a la sucursal de la cuenta.');
  const retry = await previous();
  if (retry) return replay(retry);
  if (!returning && !await legalClassAuthorized(db, tenantId, account.regulatory_class)) {
    throw failure(409, 'ACCOUNT_AUTHORIZATION_REQUIRED', 'La institución debe tener autorización vigente para el producto.');
  }
  const opDate = String(session.operational_date).slice(0, 10);
  const post = (await db.query<Posting>(`INSERT INTO external_interest_cash_postings_226
    (tenant_id,id,request_id,account_id,original_id,rule_id,kind,operational_date,actor_id,evidence,fingerprint)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    RETURNING *, gross::text, withheld::text, net::text, operational_date::text`,
  [tenantId,data.id,returning ? null : id,accountId,returning ? id : null,ruleId,kind,opDate,userId,data.evidence,print])).rows[0]!;
  const cashScope = { tenantId, actorId: userId, amount: post.net, currency: post.currency,
    accountNumber: account.account_number, cashSessionId: session.id };
  if (returning) {
    const original = (await db.query<{ id: string }>(`SELECT id FROM cash_movements
      WHERE (tenant_id,source_type,source_id)=($1,'savings_interest_cash',$2)`, [tenantId,id])).rows[0];
    if (!original) throw failure(409, 'EXTERNAL_INTEREST_CONFLICT_226', 'Falta el egreso original de Caja.');
    await receiveAccountDeposit(db, { ...cashScope, depositId: post.id, savingsInterestReturn: true,
      receivedLines: lines, changeLines: [] });
    const reverse = await reverseAccountingEvent(db, { tenantId, operationType: OPERATION, sourceType: 'cash_movement',
      sourceId: original.id, actorId: userId, operationalDate: post.operational_date, reason: 'Restitución de intereses en efectivo' });
    if (!reverse.reversed) throw failure(409, 'EXTERNAL_INTEREST_INCOMPLETE_226', 'No fue posible compensar el asiento original.');
  } else {
    const rule = (await db.query<{ payable_account_id: string; cash_account_id: string; tax_account_id: string | null }>(
      'SELECT payable_account_id,cash_account_id,tax_account_id FROM external_interest_cash_rules_226 WHERE (tenant_id,id)=($1,$2)',
      [tenantId,post.rule_id])).rows[0]!;
    const cash = await deliverAccountWithdrawal(db, { ...cashScope, withdrawalId: post.id, savingsInterest: true, deliveredLines: lines });
    const journal: ExplicitLine[] = [
      { accountId: rule.payable_account_id, direction: 'DEBIT', amount: post.gross },
      { accountId: rule.cash_account_id, direction: 'CREDIT', amount: post.net }
    ];
    if (rule.tax_account_id && post.withheld !== '0.00') journal.push({
      accountId: rule.tax_account_id, direction: 'CREDIT', amount: post.withheld
    });
    const settled = await recordExplicitAccountingEvent(db, { tenantId, operationType: OPERATION, sourceType: 'cash_movement',
      sourceId: cash.cashMovementId, currency: post.currency, branchId: post.branch_id, amount: post.gross,
      actorId: userId, operationalDate: post.operational_date, description: 'Liquidación de intereses de ahorro en efectivo', lines: journal });
    if (!settled.posted) throw failure(409, 'EXTERNAL_INTEREST_INCOMPLETE_226', 'El pago requiere un asiento contabilizado.');
  }
  await audit(db, tenantId, userId, returning ? 'EXTERNAL_INTEREST_RETURNED' : 'EXTERNAL_INTEREST_PAID',
    'external-interest-cash', post.id, { accountId, requestId: post.request_id, ruleId: post.rule_id,
      gross: post.gross, withheld: post.withheld, net: post.net, currency: post.currency });
  return { id: post.id, requestId: post.request_id, gross: post.gross, withheld: post.withheld, net: post.net,
    currency: post.currency, kind: post.kind, replayed: false };
}

export function externalCashInterest(action: Action, mode: 'CASH' | 'BANK_TRANSFER' = 'CASH'): RequestHandler {
  return async (req, res, next) => {
    try {
      const { tenantId, userId } = authOf(req);
      const configuration = configurationActions.includes(action);
      if (configuration && (branchContextOf(req).mode !== 'ALL' || !branchContextOf(req).canViewAll)) {
        throw failure(403, 'EXTERNAL_INTEREST_FORBIDDEN_226', 'Se requiere acceso institucional.');
      }
      const subject = uuid.parse(req.params[configuration ? 'productId' : 'accountId']);
      const data = await repository.withTenant(tenantId, async db => {
        if (!await isInstalled(db)) {
          if (action === 'rules' || action === 'activity') return { available: false, rows: [] };
          throw failure(409, 'EXTERNAL_INTEREST_SCHEMA_REQUIRED', 'La liquidación requiere el candidato 226.');
        }
        if (mode==='BANK_TRANSFER' && !(await db.query<{ ready:boolean }>(
          "SELECT to_regclass('public.interest_bank_orders_227') IS NOT NULL AS ready")).rows[0]?.ready) {
          if (action==='rules') return {available:false,rows:[]};
          throw failure(409,'EXTERNAL_INTEREST_SCHEMA_REQUIRED','La liquidación bancaria requiere el candidato 227.');
        }
        await db.query("SELECT set_config('app.external_interest_actor',$1,true)", [userId]);
        if (action === 'rules') return { available: true, actorId: userId, rows: (await db.query(`SELECT rule.*,
          rule.effective_from::text,rule.effective_until::text FROM external_interest_cash_rules_226 rule
          WHERE (rule.tenant_id,rule.product_id,rule.mode)=($1,$2,$3)
          ORDER BY rule.effective_from DESC,rule.proposed_at DESC LIMIT 100`,[tenantId,subject,mode])).rows };
        if (action === 'propose') {
          const body = ruleSchema.parse(req.body);
          await db.query(`INSERT INTO external_interest_cash_rules_226
            (tenant_id,id,product_id,currency,mode,effective_from,effective_until,enabled,payable_account_id,cash_account_id,
             tax_account_id,tax_mode,rate_bps,exempt_through,evidence,proposed_by)
            VALUES($1,$2,$3,$4,$16,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [tenantId,body.id,subject,body.currency,body.effectiveFrom,body.effectiveUntil,body.enabled,body.payableAccountId,
            body.cashAccountId,body.taxAccountId,body.taxMode,body.rateBps,body.exemptThrough,body.evidence,userId,mode]);
          await audit(db,tenantId,userId,'EXTERNAL_INTEREST_RULE_PROPOSED','external-interest-rule',body.id,{ productId: subject });
          return { id: body.id };
        }
        if (action === 'decide') {
          const id = uuid.parse(req.params.operationId);
          const { decision } = z.object({ decision: z.enum(['APPROVED','REJECTED']) }).strict().parse(req.body);
          const changed = await db.query(`UPDATE external_interest_cash_rules_226 SET decision=$4,decided_by=$5
            WHERE (tenant_id,product_id,id,mode)=($1,$2,$3,$6) AND decision IS NULL`,[tenantId,subject,id,decision,userId,mode]);
          if (!changed.rowCount) throw failure(409,'EXTERNAL_INTEREST_CONFLICT_226','La política no está pendiente.');
          await audit(db,tenantId,userId,'EXTERNAL_INTEREST_RULE_DECIDED','external-interest-rule',id,{ productId: subject, decision });
          return { id, decision };
        }
        if (action === 'activity') {
          const rows = (await db.query(`
            SELECT p.id,p.request_id,p.kind,p.original_id,p.gross::text,p.withheld::text,p.net::text,p.currency,
             p.operational_date::text,m.sequence_code,r.requested_by,r.approved_by
            FROM external_interest_cash_postings_226 p LEFT JOIN external_interest_return_requests_226 r
              ON (r.tenant_id,r.payment_id)=(p.tenant_id,p.id)
            JOIN cash_movements m ON (m.tenant_id,m.source_id)=(p.tenant_id,p.id)
               AND m.source_type IN ('savings_interest_cash','savings_interest_return')
            WHERE (p.tenant_id,p.account_id)=($1,$2) ORDER BY p.recorded_at DESC,p.id LIMIT 100`, [tenantId,subject])).rows;
          const approvals = (await db.query(`
            SELECT p.id,p.amount::text,p.currency,p.starts_on::text,p.ends_on::text,p.prepared_by,p.decided_by,
              r.reserved_at IS NOT NULL AS reserved,r.released_at IS NOT NULL AS released,
              r.expires_at>statement_timestamp() AND r.released_at IS NULL AS active,
              CASE WHEN r.request_id IS NULL OR r.approved_cash_rule_226=x.id THEN x.id END AS rule_id,
              (CASE WHEN x.tax_mode='EXEMPT' OR p.amount<=x.exempt_through THEN 0
                ELSE round(p.amount*x.rate_bps/10000,2) END)::text AS estimated_tax,
              r.expires_at::text
            FROM external_interest_preparations_224 p
            LEFT JOIN external_interest_reservations_225 r ON (r.tenant_id,r.request_id)=(p.tenant_id,p.id)
            JOIN LATERAL (SELECT account_interest_today_173(p.tenant_id) AS day) d ON true
            LEFT JOIN LATERAL (
              SELECT * FROM external_interest_cash_rules_226 v
              WHERE (v.tenant_id,v.product_id,v.currency)=(p.tenant_id,p.product_id,p.currency)
                AND v.decision='APPROVED' AND v.effective_from<=d.day ORDER BY v.effective_from DESC LIMIT 1
            ) x ON x.enabled AND (x.effective_until IS NULL OR x.effective_until>=d.day)
            WHERE (p.tenant_id,p.account_id,p.kind,p.mode,p.status)=($1,$2,'REQUEST','CASH','APPROVED')
             AND NOT EXISTS (SELECT 1 FROM external_interest_cash_postings_226 a
                WHERE (a.tenant_id,a.request_id,a.kind)=(p.tenant_id,p.id,'PAYMENT'))
            ORDER BY p.decided_at DESC,p.id LIMIT 50`,[tenantId,subject])).rows;
          const sessions = (await db.query(`
            SELECT s.id,s.currency,r.name,s.operational_date::text FROM cash_sessions s
            JOIN cash_registers r ON (r.tenant_id,r.id)=(s.tenant_id,s.cash_register_id)
            JOIN customer_accounts a ON (a.tenant_id,a.branch_id,a.currency)=(s.tenant_id,s.branch_id,s.currency)
            WHERE (s.tenant_id,a.id,s.responsible_user_id)=($1,$2,$3)
              AND s.status IN ('OPEN','REOPENED') AND r.status='ACTIVE' AND r.register_type='PHYSICAL'
            ORDER BY r.name,s.id LIMIT 25`,[tenantId,subject,userId])).rows;
          return { available: true, actorId:userId, rows, approvals, sessions };
        }
        const id = uuid.parse(req.params.operationId);
        if (action === 'reserve' || action === 'cancel') {
          const expires = action === 'reserve' ? z.object({ expiresAt: z.iso.datetime({ offset: true }) }).strict().parse(req.body).expiresAt : null;
          const reason = action === 'cancel' ? z.object({ reason: evidence }).strict().parse(req.body).reason : null;
          const result = await db.query<{ state: string }>(
            'SELECT public.external_interest_reservation_command_226($1,$2,$3,$4,$5,$6) AS state',
            [tenantId,subject,id,userId,expires,reason]);
          await audit(db,tenantId,userId,'EXTERNAL_INTEREST_RESERVATION_COMMAND','external-interest-preparation',id,
            { accountId: subject, state: result.rows[0]?.state });
          return result.rows[0];
        }
        if (action === 'pay' || action === 'return') return applyCash(req,db,subject,id,action === 'return');
        if (action === 'request-return') {
          const body = z.object({ reason: evidence, evidence }).strict().parse(req.body);
          const inserted = await db.query(`INSERT INTO external_interest_return_requests_226
            (tenant_id,payment_id,branch_id,reason,evidence,requested_by)
            SELECT tenant_id,id,branch_id,$4,$5,$6 FROM external_interest_cash_postings_226
            WHERE (tenant_id,account_id,id,kind)=($1,$2,$3,'PAYMENT')`,[tenantId,subject,id,body.reason,body.evidence,userId]);
          if (!inserted.rowCount) throw failure(404,'EXTERNAL_INTEREST_CONFLICT_226','No se encontró el pago.');
        } else {
          z.object({ withholdingUnremitted: z.literal(true) }).strict().parse(req.body);
          const changed = await db.query(`UPDATE external_interest_return_requests_226 r
            SET approved_by=$4,withholding_unremitted=true
            FROM external_interest_cash_postings_226 p
            WHERE (r.tenant_id,r.payment_id)=(p.tenant_id,p.id) AND (p.tenant_id,p.account_id,p.id)=($1,$2,$3)
              AND r.approved_by IS NULL`,[tenantId,subject,id,userId]);
          if (!changed.rowCount) throw failure(409,'EXTERNAL_INTEREST_CONFLICT_226','El reverso no está pendiente.');
        }
        await audit(db,tenantId,userId,action === 'request-return' ? 'EXTERNAL_INTEREST_RETURN_REQUESTED' : 'EXTERNAL_INTEREST_RETURN_APPROVED',
          'external-interest-cash',id,{ accountId: subject });
        return { id };
      });
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(data);
    } catch (error) {
      const pg = error as { code?: string; message?: string };
      if (pg.message?.startsWith('EXTERNAL_INTEREST_') && pg.code === 'P0001') {
        const forbidden = pg.message === 'EXTERNAL_INTEREST_FORBIDDEN_226';
        next(failure(forbidden ? 403 : 409, pg.message, DATABASE_GUARD_MESSAGES[pg.message]
          ?? 'Revisa la vigencia de la reserva, la configuración y la jornada.'));
      } else if (pg.code === '23505') {
        next(failure(409,'EXTERNAL_INTEREST_CONFLICT_226','El ciclo, la versión o la operación ya están registrados.'));
      } else next(error);
    }
  };
}

export const externalCashQueue: RequestHandler = async (req, res, next) => {
  try {
    const { tenantId, userId } = authOf(req);
    const data = await repository.withTenant(tenantId, async db => {
      if (!await isInstalled(db)) return { available: false, rows: [] };
      const rows = (await db.query(`SELECT a.id,a.account_number AS "accountNumber",a.currency
        FROM customer_accounts a
        WHERE a.tenant_id=$1 AND (NOT $3 OR ${ACCOUNT_IN_PORTFOLIO_SQL('a', '$2')})
          AND EXISTS (SELECT 1 FROM cash_sessions s WHERE (s.tenant_id,s.branch_id,s.currency,s.responsible_user_id)=
            (a.tenant_id,a.branch_id,a.currency,$2) AND s.status IN ('OPEN','REOPENED'))
          AND (
            EXISTS (SELECT 1 FROM external_interest_reservations_225 r
              JOIN external_interest_preparations_224 q ON (q.tenant_id,q.id)=(r.tenant_id,r.request_id)
              WHERE (r.tenant_id,r.account_id)=(a.tenant_id,a.id) AND r.approved_cash_rule_226 IS NOT NULL
                AND r.released_at IS NULL AND r.expires_at>statement_timestamp()
                AND $2 NOT IN (q.prepared_by,q.decided_by)
                AND NOT EXISTS (SELECT 1 FROM external_interest_cash_postings_226 p
                  WHERE (p.tenant_id,p.request_id,p.kind)=(r.tenant_id,r.request_id,'PAYMENT')))
            OR EXISTS (SELECT 1 FROM external_interest_cash_postings_226 p
              JOIN external_interest_return_requests_226 r ON (r.tenant_id,r.payment_id)=(p.tenant_id,p.id)
              WHERE (p.tenant_id,p.account_id)=(a.tenant_id,a.id) AND r.approved_by IS NOT NULL
                AND $2 NOT IN (r.requested_by,r.approved_by)
                AND NOT EXISTS (SELECT 1 FROM external_interest_cash_postings_226 x
                  WHERE (x.tenant_id,x.original_id)=(p.tenant_id,p.id)))
          ) ORDER BY a.account_number,a.id LIMIT 100`,[tenantId,userId,assignedPortfolioOnly(req)])).rows;
      return { available: true, rows };
    });
    res.setHeader('Cache-Control','private, no-store');
    res.json(data);
  } catch (error) { next(error); }
};

export async function externalCashReceipt(req: Request) {
  const { tenantId, userId } = authOf(req);
  const accountId = uuid.parse(req.params.accountId);
  const id = uuid.parse(req.params.operationId);
  return repository.withTenant(tenantId, async db => {
    if (!await isInstalled(db)) throw failure(404,'EXTERNAL_INTEREST_NOT_FOUND','No se encontró el comprobante.');
    const row = (await db.query(`SELECT p.id,p.kind,p.original_id,p.gross::text,p.withheld::text,p.net::text,p.currency,
      p.operational_date::text,p.starts_on::text,p.ends_on::text,p.rule_id,p.recorded_at::text,
      m.sequence_code,p.institution_name AS name,p.institution_timezone AS timezone,p.actor_id
      FROM external_interest_cash_postings_226 p
      JOIN cash_movements m ON (m.tenant_id,m.source_id)=(p.tenant_id,p.id)
        AND m.source_type IN ('savings_interest_cash','savings_interest_return')
      WHERE (p.tenant_id,p.account_id,p.id)=($1,$2,$3)`,[tenantId,accountId,id])).rows[0];
    if (!row) throw failure(404,'EXTERNAL_INTEREST_NOT_FOUND','No se encontró el comprobante.');
    const file = await renderDetailedReport({
      definition: { title: row.kind === 'PAYMENT' ? 'Liquidación de intereses en efectivo' : 'Restitución de intereses en efectivo',
        description: 'Comprobante interno de Caja.', supportsDateRange: true, columns: [] },
      organization: { name: row.name, currency: row.currency, timezone: row.timezone },
      period: { from: row.starts_on, to: row.ends_on, operationalDate: row.operational_date },
      filters: {}, rows: [],
      summary: [
        { label:'Comprobante',value:row.sequence_code,type:'text' },
        { label:'Bruto',value:row.gross,type:'money',currency:row.currency },
        { label:'Retención',value:row.withheld,type:'money',currency:row.currency },
        { label:'Neto',value:row.net,type:'money',currency:row.currency },
        { label:'Identificador de operación',value:row.id,type:'text' },
        { label:'Versión de regla',value:row.rule_id,type:'text' },
        ...(row.original_id ? [{ label:'Operación original',value:row.original_id,type:'text' as const }] : [])
      ]
    },'pdf');
    await audit(db,tenantId,userId,'EXTERNAL_INTEREST_CASH_RECEIPT_DOWNLOADED','external-interest-cash',id,{ accountId });
    return { ...file, fileName: `intereses-${row.sequence_code}.pdf` };
  });
}
