import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { resolveClientScope } from '../../core/security/client-access.js';
import { rateLimit } from '../../core/security/http-security.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';
import { clientNameSql } from '../../shared/client-display-name.js';
import { cashModuleEnabled } from '../cash/cash.repository.js';
import { searchRepository as repository } from './search.repository.js';

const types = ['CODE', 'CEDULA', 'RNC', 'LOAN', 'ACCOUNT', 'NAME'] as const;
const purposes = ['FIND', 'OPEN_SAVINGS', 'CREATE_LOAN', 'CASH_PAYMENT', 'COLLECTION_ACTION'] as const;
const querySchema = z.object({
  type: z.enum(types), term: z.string().trim().min(1).max(80),
  purpose: z.enum(purposes).default('FIND'),
  page: z.number().int().min(1).max(3).default(1)
}).strict();
type Lookup = z.infer<typeof querySchema>;

const PERMISSIONS = {
  FIND: [],
  OPEN_SAVINGS: ['clients.view', 'accounts.open'],
  CREATE_LOAN: ['clients.view', 'loans.create'],
  CASH_PAYMENT: ['cash.view', 'loans.view', 'payments.view', 'payments.create'],
  COLLECTION_ACTION: ['collections.view', 'collections.create']
} as const;

export const clientLookupLimiter = rateLimit({
  windowMs: 60_000, max: 12, scope: 'client-lookup',
  key: req => { const auth = authOf(req); return `${auth.tenantId}:${auth.userId}`; }
});

export function normalizedLookupTerm(type: Lookup['type'], term: string): string | null {
  if (type === 'NAME') {
    const name = term.normalize('NFC').trim().replace(/\s+/g, ' ');
    return /^[\p{L}\p{M} .’'-]+$/u.test(name) && (name.match(/\p{L}/gu)?.length ?? 0) >= 4
      ? name.toLowerCase() : null;
  }
  if (type === 'CEDULA' || type === 'RNC') {
    if (!/^[0-9 -]+$/.test(term)) return null;
    const document = term.replace(/[ -]/g, '');
    return document.length === (type === 'CEDULA' ? 11 : 9) ? document : null;
  }
  const reference = term.toUpperCase();
  if (type === 'CODE') return /^CLI-[0-9]{4}-[0-9A-F]{10}$/.test(reference) ? reference : null;
  return /^[A-Z0-9][A-Z0-9/-]{2,31}$/.test(reference) ? reference : null;
}

function allowed(req: Request, lookup: Lookup): boolean {
  const auth = authOf(req);
  const permission = lookup.type === 'NAME' ? 'clients.lookup.name'
    : lookup.type === 'CODE' ? 'clients.lookup' : 'clients.lookup.identifiers';
  const lookupPermission = hasPermission(auth, permission);
  if (!lookupPermission || !PERMISSIONS[lookup.purpose].every(permission => hasPermission(auth, permission))) return false;
  if (lookup.purpose === 'FIND') return true;
  return resolveClientScope(auth.permissions, auth.assignedPortfolioScope) !== 'none'
    && (lookup.purpose !== 'CREATE_LOAN' || !assignedPortfolioOnly(req));
}

async function consumeLookup(client: PoolClient, tenant: string, actor: string): Promise<boolean> {
  const result = await client.query(`
    INSERT INTO client_lookup_budgets AS budget (tenant_id, user_id, day_utc, attempts)
    VALUES ($1, $2, timezone('UTC', statement_timestamp())::date, 1)
    ON CONFLICT (tenant_id, user_id) DO UPDATE
    SET day_utc = EXCLUDED.day_utc,
        attempts = CASE WHEN budget.day_utc = EXCLUDED.day_utc THEN budget.attempts + 1 ELSE 1 END
    WHERE budget.day_utc < EXCLUDED.day_utc OR (budget.day_utc = EXCLUDED.day_utc AND budget.attempts < 120)
    RETURNING 1`, [tenant, actor]);
  return result.rowCount === 1;
}

type LookupRow = { id: string; name: string; code: string | null; loanId?: string; loanNumber?: string };

async function findMatches(client: PoolClient, tenant: string, actor: string, assigned: boolean, lookup: Lookup, term: string) {
  const loanOperation = lookup.purpose === 'CASH_PAYMENT' || lookup.purpose === 'COLLECTION_ACTION';
  const loanStatuses = lookup.purpose === 'COLLECTION_ACTION' ? LIVE_LOAN_STATUSES_SQL : "'DISBURSED','ACTIVE'";
  const requestedLoan = lookup.type === 'LOAN';
  const joinLoans = loanOperation || requestedLoan;
  const predicates = {
    CODE: 'c.client_code = $2',
    CEDULA: "c.document_type = 'CEDULA' AND c.normalized_document_number = $2",
    RNC: "c.document_type = 'RNC' AND c.normalized_document_number = $2",
    LOAN: 'l.loan_number = $2',
    ACCOUNT: `EXISTS (SELECT 1 FROM customer_account_parties holder
      JOIN customer_accounts a ON a.tenant_id = holder.tenant_id AND a.id = holder.account_id
      WHERE holder.tenant_id = c.tenant_id AND holder.client_id = c.id
        AND holder.role = 'PRIMARY_HOLDER' AND holder.valid_until IS NULL
        AND a.status IN ('ACTIVE', 'SUSPENDED') AND a.account_number = $2)`,
    NAME: `strpos(lower(${clientNameSql('c')}), $2) = 1
      OR strpos(lower(concat_ws(' ', c.last_name, c.first_name)), $2) = 1`
  };
  // The purpose-bound selectors keep the 232 client policy and the existing
  // loan assignment boundary. FIND only receives the redacted projection.
  const result = await client.query<LookupRow>(`
    SELECT c.id, ${clientNameSql('c')} AS name, c.client_code AS code
           ${loanOperation ? ', l.id AS "loanId", l.loan_number AS "loanNumber"' : ''}
    FROM clients c ${joinLoans ? 'JOIN loans l ON l.tenant_id = c.tenant_id AND l.client_id = c.id' : ''}
    WHERE c.tenant_id = $1 AND NOT c.is_archived AND NOT c.is_anonymized
      AND c.status = 'ACTIVE' AND c.approval_status = 'APPROVED'
      AND (${predicates[lookup.type]})
      ${joinLoans ? "AND (NOT $5::boolean OR l.assigned_to = $6::uuid)" : ''}
      ${loanOperation ? `AND l.status::text IN (${loanStatuses})` : ''}
      ${lookup.purpose === 'CREATE_LOAN' ? "AND (c.party_type = 'PERSON' OR business_lending_enabled_209(c.tenant_id))" : ''}
    ORDER BY name, c.id ${loanOperation ? ', l.id' : ''} LIMIT $3 OFFSET $4`,
  [tenant, term, 6, (lookup.page - 1) * 5, ...(joinLoans ? [assigned, actor] : [])]);
  return result.rows;
}

export async function lookupClients(req: Request, lookup: Lookup) {
  const auth = authOf(req);
  if (!allowed(req, lookup)) throw { status: 403, message: 'No tienes autorización para esta búsqueda.' };
  const term = normalizedLookupTerm(lookup.type, lookup.term);
  if (!term || (lookup.page !== 1 && lookup.type !== 'NAME')) {
    throw { status: 400, message: 'Introduce un identificador completo o al menos cuatro letras para buscar por nombre.' };
  }

  // Commit the quota even when the search returns no rows or later times out.
  const admitted = await repository.withTenant(auth.tenantId, client => consumeLookup(client, auth.tenantId, auth.userId));
  if (!admitted) throw { status: 429, message: 'Alcanzaste el límite diario de búsquedas operativas.' };
  const rows = await repository.withTenant(auth.tenantId, async client => {
    await client.query("SET LOCAL statement_timeout = '2000ms'");
    if (lookup.purpose === 'FIND') await client.query("SELECT set_config('app.client_scope', 'lookup', true)");
    if (lookup.purpose === 'CASH_PAYMENT' && !await cashModuleEnabled(client, auth.tenantId)) return [];
    return findMatches(client, auth.tenantId, auth.userId, assignedPortfolioOnly(req), lookup, term);
  }, { readOnlySnapshot: true });

  return {
    items: rows.slice(0, 5).map(({ name, code, id, loanId, loanNumber }) => lookup.purpose === 'FIND'
      ? { name, code }
      : { name, code, id, ...(loanId ? { loanId, loanNumber } : {}) }),
    hasMore: lookup.type === 'NAME' && lookup.page < 3 && rows.length > 5
  };
}

export const postClientLookup: RequestHandler = async (req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await lookupClients(req, querySchema.parse(req.body)));
  } catch (error) {
    next(error);
  }
};
