import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { assignedPortfolioOnly, authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { assertAuthorizedBranch, branchContextOf } from '../branches/branch-access.service.js';
import { accountingRepository } from './accounting.repository.js';

import { exactBankSuggestions } from './integral-bank-matches.rules.js';

const proposal = z.object({
  id: uuid,
  action: z.enum(['MANUAL', 'AUTO']),
  bankIds: z.array(z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/)).min(1).max(50),
  ledgerIds: z.array(uuid).min(1).max(50),
  reason: z.string().trim().min(1).max(500)
}).strict().refine(input => (input.bankIds.length === 1 || input.ledgerIds.length === 1)
  && new Set(input.bankIds).size === input.bankIds.length && new Set(input.ledgerIds).size === input.ledgerIds.length);
const decision = z.object({
  id: uuid,
  action: z.enum(['APPROVE', 'REJECT', 'REVERSE']),
  proposalId: uuid,
  reason: z.string().trim().min(1).max(500)
}).strict();

function fail(status: number, code: string, message: string): never {
  throw { status, code, message };
}

async function statementScope(client: PoolClient, req: Request, lock: boolean) {
  const { tenantId } = authOf(req);
  const importId = uuid.parse(req.params.statementId);
  if (assignedPortfolioOnly(req)) fail(403, 'STATEMENT_SCOPE', 'Se requiere alcance contable sobre la sucursal.');
  const { rows: [schema] } = await client.query("SELECT to_regclass('public.bank_statement_matches_221') IS NOT NULL AS available, to_regclass('public.bank_statement_details_221') IS NOT NULL AS details");
  if (!schema.available || !schema.details) fail(409, 'STATEMENT_SCHEMA', 'La conciliación de extractos requiere el esquema 221.');
  const scope = branchContextOf(req);
  const { rows: [statement] } = await client.query(`
    SELECT d.import_id,d.branch_id,d.period_start::text,d.period_end::text,d.movements,
      d.opening_balance::text,d.closing_balance::text,b.gl_account_id,b.currency
    FROM bank_statement_details_221 d
    JOIN accounting_bank_accounts b ON b.tenant_id=d.tenant_id AND b.id=d.bank_account_id
    WHERE d.tenant_id=$1 AND d.import_id=$2 AND ($3::boolean OR d.branch_id=ANY($4::uuid[]))
    ${lock ? 'FOR UPDATE OF b' : ''}`,
  [tenantId, importId, scope.canViewAll && !scope.branchId, scope.branchId ? [scope.branchId] : scope.allowedBranchIds]);
  if (!statement) fail(404, 'STATEMENT_IMPORT_SCOPE', 'Extracto no encontrado en la sucursal autorizada.');
  assertAuthorizedBranch(req, statement.branch_id);
  return statement;
}

export async function getIntegralStatementMatches(req: Request) {
  const { tenantId, userId } = authOf(req);
  return accountingRepository.withTenant(tenantId, async client => {
    const s = await statementScope(client, req, false);
    const { rows: ledger } = await client.query(`
      SELECT l.id,e.entry_number::text AS reference,e.operational_date::text AS date,
        (l.debit-l.credit)::text AS amount,e.source_type AS source,
        EXISTS(SELECT 1 FROM accounting_bank_reconciliation_lines m
          WHERE m.tenant_id=l.tenant_id AND m.journal_line_id=l.id) AS "legacyMatched"
      FROM accounting_journal_lines l
      JOIN accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
      WHERE l.tenant_id=$1 AND l.account_id=$2 AND l.branch_id=$3 AND l.currency=$4 AND e.currency=$4
        AND e.entry_kind='POSTING' AND e.operational_date BETWEEN $5 AND $6
      ORDER BY e.operational_date,e.entry_number,l.id LIMIT 5001`,
    [tenantId, s.gl_account_id, s.branch_id, s.currency, s.period_start, s.period_end]);
    const { rows: history } = await client.query(`
      SELECT id, proposal_id AS "proposalId", action, actor_id AS actor,
        bank_ids AS "bankIds", ledger_ids AS "ledgerIds", reason, created_at AS "createdAt"
      FROM bank_statement_matches_221 WHERE tenant_id=$1 AND import_id=$2 ORDER BY created_at,id`, [tenantId, s.import_id]);
    return { userId, currency: s.currency, movements: s.movements, ledger: ledger.slice(0,5000),
      ledgerTruncated: ledger.length > 5000, history,
      suggestions: ledger.length <= 5000 ? exactBankSuggestions(s.movements, ledger, history) : [] };
  }, { readOnlySnapshot: true });
}

async function record(req: Request, command: z.infer<typeof proposal> | z.infer<typeof decision>) {
  const { tenantId, userId } = authOf(req);
  return accountingRepository.withTenant(tenantId, async client => {
    const s = await statementScope(client,req,true);
    const bankIds = 'bankIds' in command ? [...command.bankIds].sort() : [];
    const ledgerIds = 'ledgerIds' in command ? [...command.ledgerIds].sort() : [];
    const proposalId = 'proposalId' in command ? command.proposalId : null;
    const { rows: [prior] } = await client.query(`
      SELECT import_id=$3 AND actor_id=$4 AND action=$5 AND
        proposal_id IS NOT DISTINCT FROM $6::uuid AND bank_ids=$7::text[] AND ledger_ids=$8::uuid[]
        AND reason=$9 AS same
      FROM bank_statement_matches_221 WHERE tenant_id=$1 AND id=$2`,
    [tenantId, command.id, s.import_id, userId, command.action, proposalId, bankIds, ledgerIds, command.reason]);
    if (prior?.same) return { id: command.id, replayed: true };
    if (prior) fail(409, 'STATEMENT_MATCH_IDEMPOTENCY', 'La solicitud ya existe con otros datos.');
    const result = await client.query(`
      INSERT INTO bank_statement_matches_221(tenant_id,id,import_id,actor_id,action,proposal_id,bank_ids,ledger_ids,reason,branch_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      ON CONFLICT DO NOTHING RETURNING id`,
    [tenantId, command.id, s.import_id, userId, command.action, proposalId, bankIds, ledgerIds, command.reason, s.branch_id]);
    if (!result.rowCount) fail(409, 'STATEMENT_MATCH_STATE', 'El vínculo ya fue decidido o esta solicitud ya se registró.');
    await audit(client, tenantId, userId, 'BANK_STATEMENT_MATCH_RECORDED', 'bank-statement', s.import_id,
      { branchId: s.branch_id, action: command.action, eventId: command.id, proposalId });
    return { id: command.id, replayed: false };
  });
}

export function proposeIntegralStatementMatch(req: Request) {
  return record(req, proposal.parse(req.body));
}

export function decideIntegralStatementMatch(req: Request) {
  return record(req, decision.parse(req.body));
}
