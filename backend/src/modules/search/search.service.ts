import { lookupClients, normalizedLookupTerm } from './client-lookup.service.js';
import { canReadClientPersonalData } from '../../core/security/client-access.js';
import type { PoolClient } from 'pg';
import type { Request, RequestHandler } from 'express';
import { grantsPermission } from '../../core/security/permissions.js';
import {
  assignedPortfolioOnly,
  authOf
} from '../../shared/http/request-helpers.js';
import { cashModuleEnabled } from '../cash/cash.repository.js';
import { searchRepository as repository } from './search.repository.js';
import { globalSearchSchema } from './search.schemas.js';
import { clientNameSql, clientSortSql } from '../../shared/client-display-name.js';

/**
 * Búsqueda global: el punto rápido para llegar a cualquier expediente.
 *
 * Cada grupo se consulta solo si la persona tiene permiso para verlo, y
 * dentro de la consulta rigen las mismas reglas que en su pantalla: tenant
 * y sucursal por RLS (`withTenant` fija `app.tenant_id` y el alcance de
 * sucursal de la petición), cartera propia cuando el rol la exige. La
 * búsqueda nunca es un atajo a lo que la pantalla no enseñaría.
 *
 * Lo que se escribe se interpreta de tres formas a la vez:
 *   * texto — nombres, plegando acentos y mayúsculas en ambos lados;
 *   * dígitos — teléfono y cédula/RNC, comparando solo los números;
 *   * código — números de préstamo, recibo, jornada, traslado y cajero,
 *     por prefijo (usa los índices únicos existentes).
 *
 * Las acciones de cada resultado también se deciden aquí, con permisos:
 * un botón que devolvería 403 no se manda.
 */

export type SearchType = 'CLIENT' | 'LOAN' | 'PAYMENT' | 'USER' | 'OPERATION';

export interface SearchAction {
  code: string;
  label: string;
  url: string;
}

export interface SearchItem {
  id: string;
  type: SearchType;
  title: string;
  subtitle: string;
  status?: string | null;
  /** Etiqueta corta del subtipo: «Solicitud», «Jornada», «Traslado»… */
  kind?: string | null;
  url: string;
  actions: SearchAction[];
  totalCount?: number;
  limited?: boolean;
}

const LABELS: Record<SearchType, string> = {
  CLIENT: 'Clientes',
  LOAN: 'Préstamos',
  PAYMENT: 'Recibos',
  USER: 'Usuarios',
  OPERATION: 'Operaciones'
};

/** Pliega acentos y mayúsculas, en SQL y en JS con la misma tabla. */
const ACCENTED = 'áàäâãéèëêíìïîóòöôõúùüûñç';
const PLAIN = 'aaaaaeeeeiiiiooooouuuunc';
const fold = (column: string) => `translate(lower(${column}), '${ACCENTED}', '${PLAIN}')`;
export function foldText(value: string): string {
  const lower = value.toLowerCase();
  let out = '';
  for (const char of lower) {
    const index = ACCENTED.indexOf(char);
    out += index >= 0 ? PLAIN[index] : char;
  }
  return out;
}

/** Solicitudes: préstamos que todavía no son crédito vivo. */
const APPLICATION_STATUSES = new Set([
  'DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'APPROVED_PENDING_DOCUMENTS',
  'READY_FOR_DISBURSEMENT', 'RETURNED_FOR_CORRECTION', 'REJECTED'
]);
const PAYABLE_STATUSES = new Set(['DISBURSED', 'ACTIVE']);

type Terms = {
  /** `%texto plegado%` para nombres. */
  text: string;
  /** `%dígitos%` o null si no hay al menos 4 dígitos. */
  digits: string | null;
  /** `CÓDIGO%` en mayúsculas para números de expediente. */
  code: string;
};

function termsOf(q: string): Terms {
  const digits = q.replace(/\D/g, '');
  return {
    text: `%${foldText(q).replace(/\s+/g, ' ')}%`,
    digits: digits.length >= 4 ? `%${digits}%` : null,
    code: `${q.toUpperCase().replace(/\s+/g, '')}%`
  };
}

function group(type: SearchType, rows: SearchItem[], page: number, limit: number) {
  const total = Number(rows[0]?.totalCount ?? 0);
  return {
    type,
    label: LABELS[type],
    items: rows.map(({ totalCount: _totalCount, ...item }) => item),
    total,
    hasMore: page * limit < total
  };
}

type Scope = {
  tenantId: string;
  userId: string;
  assignedOnly: boolean;
  clientPersonalData: boolean;
  terms: Terms;
  limit: number;
  offset: number;
};

const params = (scope: Scope) => [
  scope.tenantId, scope.assignedOnly, scope.userId,
  scope.terms.text, scope.terms.digits, scope.terms.code, scope.limit, scope.offset
];

async function clients(client: PoolClient, scope: Scope, can: (p: string) => boolean): Promise<SearchItem[]> {
  const result = await client.query(
    `SELECT customer.id,
            'CLIENT'::text AS type,
            ${clientNameSql('customer')} AS title,
            concat_ws(' · ',
              NULLIF(customer.client_code, ''),
              customer.trade_name,
              CASE WHEN $7::boolean THEN NULLIF(customer.document_number, '') END,
              CASE WHEN $7::boolean THEN NULLIF(customer.phone, '') END
            ) AS subtitle,
            customer.approval_status::text AS status,
            customer.status::text AS "lifecycle",
            '/clientes/' || customer.id::text AS url,
            count(*) OVER()::int AS "totalCount"
     FROM clients customer
     WHERE customer.tenant_id = $1
       AND customer.is_archived = false
       AND customer.is_anonymized = false
       AND (
         ${fold(clientNameSql('customer'))} LIKE $2
         OR ${fold("COALESCE(customer.trade_name, '')")} LIKE $2
         OR ($7::boolean AND $3::text IS NOT NULL AND (
           customer.normalized_document_number LIKE $3
           OR regexp_replace(COALESCE(customer.phone, ''), '\\D', '', 'g') LIKE $3
         ))
         OR upper(COALESCE(customer.client_code, '')) LIKE $4
         OR ($7::boolean AND upper(COALESCE(customer.document_number, '')) LIKE $4)
       )
     ORDER BY ${clientSortSql('customer')}, customer.id
     LIMIT $5 OFFSET $6`,
    [scope.tenantId, scope.terms.text, scope.terms.digits, scope.terms.code,
      scope.limit, scope.offset, scope.clientPersonalData]
  );
  return result.rows.map((row) => {
    const actions: SearchAction[] = [];
    if (can('loans.create') && row.lifecycle === 'ACTIVE' && row.status === 'APPROVED') {
      actions.push({ code: 'NEW_LOAN', label: 'Nuevo préstamo', url: `/prestamos?clientId=${row.id}&returnTo=/clientes/${row.id}` });
    }
    if (can('loans.view')) {
      actions.push({ code: 'PORTFOLIO', label: 'Ver cartera', url: `/clientes/${row.id}` });
    }
    const { lifecycle: _lifecycle, ...item } = row;
    return { ...item, actions };
  });
}

async function loans(client: PoolClient, scope: Scope, can: (p: string) => boolean): Promise<SearchItem[]> {
  const result = await client.query(
    `SELECT loan.id,
            'LOAN'::text AS type,
            loan.loan_number AS title,
            ${clientNameSql('customer')}
              || ' · ' || loan.currency || ' ' || loan.principal::text AS subtitle,
            loan.status::text AS status,
            '/prestamos/' || loan.id::text AS url,
            count(*) OVER()::int AS "totalCount"
     FROM loans loan
     JOIN clients customer
       ON customer.tenant_id = loan.tenant_id AND customer.id = loan.client_id
     WHERE loan.tenant_id = $1
       AND ($2::boolean = false OR loan.assigned_to = $3)
       AND (
         upper(loan.loan_number) LIKE $6
         OR ${fold(clientNameSql('customer'))} LIKE $4
         OR ($9::boolean AND $5::text IS NOT NULL AND customer.normalized_document_number LIKE $5)
       )
     ORDER BY loan.created_at DESC, loan.id
     LIMIT $7 OFFSET $8`,
    [...params(scope), scope.clientPersonalData]
  );
  return result.rows.map((row) => {
    const actions: SearchAction[] = [];
    if (can('payments.create') && PAYABLE_STATUSES.has(row.status)) {
      actions.push({ code: 'REGISTER_PAYMENT', label: 'Registrar pago', url: `/pagos?loanId=${row.id}` });
    }
    actions.push({ code: 'STATEMENT', label: 'Estado de cuenta', url: `/prestamos/${row.id}` });
    return { ...row, kind: APPLICATION_STATUSES.has(row.status) ? 'Solicitud' : 'Préstamo', actions };
  });
}

async function payments(client: PoolClient, scope: Scope): Promise<SearchItem[]> {
  const result = await client.query(
    `SELECT payment.id,
            'PAYMENT'::text AS type,
            payment.receipt_number AS title,
            ${clientNameSql('customer')}
              || ' · ' || payment.currency || ' ' || payment.amount::text AS subtitle,
            payment.status::text AS status,
            '/pagos?search=' || payment.receipt_number AS url,
            count(*) OVER()::int AS "totalCount"
     FROM payments payment
     JOIN loans loan
       ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
     JOIN clients customer
       ON customer.tenant_id = loan.tenant_id AND customer.id = loan.client_id
     WHERE payment.tenant_id = $1
       AND ($2::boolean = false OR loan.assigned_to = $3)
       AND (
         upper(payment.receipt_number) LIKE $6
         OR upper(COALESCE(payment.reference, '')) LIKE $6
         OR upper(COALESCE(payment.cash_sequence_code, '')) LIKE $6
         OR upper(loan.loan_number) LIKE $6
         OR ${fold(clientNameSql('customer'))} LIKE $4
       )
       AND $5::text IS NOT DISTINCT FROM $5::text
     ORDER BY payment.payment_date DESC, payment.id
     LIMIT $7 OFFSET $8`,
    params(scope)
  );
  return result.rows.map((row) => ({
    ...row,
    kind: 'Recibo',
    actions: [{ code: 'VIEW_RECEIPT', label: 'Ver recibo', url: row.url }]
  }));
}

async function users(client: PoolClient, scope: Scope): Promise<SearchItem[]> {
  const result = await client.query(
    `SELECT user_account.id,
            'USER'::text AS type,
            user_account.name AS title,
            concat_ws(' · ', identity.cashier_code, user_account.username, user_account.email) AS subtitle,
            CASE WHEN membership.is_active THEN 'ACTIVE' ELSE 'INACTIVE' END AS status,
            CASE WHEN identity.cashier_code IS NOT NULL THEN 'Cajero' ELSE NULL END AS kind,
            '/usuarios?member=' || user_account.id::text AS url,
            count(*) OVER()::int AS "totalCount"
     FROM memberships membership
     JOIN users user_account ON user_account.id = membership.user_id
     LEFT JOIN cashier_identities_132 identity
       ON identity.tenant_id = membership.tenant_id AND identity.user_id = membership.user_id
     WHERE membership.tenant_id = $1
       AND (
         ${fold('user_account.name')} LIKE $4
         OR lower(user_account.username) LIKE lower($4)
         OR lower(user_account.email) LIKE lower($4)
         OR upper(COALESCE(identity.cashier_code, '')) LIKE $6
       )
       AND $2::boolean IS NOT DISTINCT FROM $2::boolean
       AND $3::uuid IS NOT DISTINCT FROM $3::uuid
       AND $5::text IS NOT DISTINCT FROM $5::text
     ORDER BY user_account.name, user_account.id
     LIMIT $7 OFFSET $8`,
    params(scope)
  );
  return result.rows.map((row) => ({
    ...row,
    actions: [{ code: 'VIEW_USER', label: 'Ver usuario', url: row.url }]
  }));
}

/** Jornadas, traslados y entregas de efectivo por su código. */
async function operations(client: PoolClient, scope: Scope): Promise<SearchItem[]> {
  const result = await client.query(
    `WITH found AS (
       SELECT session.id, 'Jornada'::text AS kind, session.session_code AS code,
              register.name || ' · ' || responsible.name AS detail,
              session.status::text AS status, session.operational_date AS at,
              '/caja?vista=sessions&sesion=' || session.id::text AS url
       FROM cash_sessions session
       JOIN cash_registers register ON register.tenant_id = session.tenant_id AND register.id = session.cash_register_id
       JOIN users responsible ON responsible.id = session.responsible_user_id
       WHERE session.tenant_id = $1 AND upper(session.session_code) LIKE $2
       UNION ALL
       SELECT transfer.id, 'Traslado', transfer.transfer_code,
              transfer.currency || ' ' || transfer.amount::text,
              transfer.status::text, transfer.operational_date,
              '/caja?vista=cash'
       FROM cash_transfers transfer
       WHERE transfer.tenant_id = $1 AND upper(transfer.transfer_code) LIKE $2
       UNION ALL
       SELECT delivery.id, 'Entrega de efectivo', delivery.delivery_code,
              delivery.currency || ' ' || delivery.amount::text,
              delivery.status::text, delivery.operational_date,
              '/caja'
       FROM cash_fund_deliveries delivery
       WHERE delivery.tenant_id = $1 AND upper(delivery.delivery_code) LIKE $2
     )
     SELECT id, 'OPERATION'::text AS type, code AS title, detail AS subtitle,
            status, kind, url, count(*) OVER()::int AS "totalCount"
     FROM found
     ORDER BY at DESC, code
     LIMIT $3 OFFSET $4`,
    [scope.tenantId, scope.terms.code, scope.limit, scope.offset]
  );
  return result.rows.map((row) => ({
    ...row,
    actions: [{ code: 'VIEW_OPERATION', label: 'Ver', url: row.url }]
  }));
}

export async function globalSearch(req: Request) {
  const auth = authOf(req);
  const { q, page, limit } = globalSearchSchema.parse(req.query);
  const can = (permission: string) =>
    grantsPermission(auth.permissions, permission);
  const scope: Scope = {
    tenantId: auth.tenantId,
    userId: auth.userId,
    assignedOnly: assignedPortfolioOnly(req),
    clientPersonalData: canReadClientPersonalData(auth.permissions),
    terms: termsOf(q),
    limit,
    offset: (page - 1) * limit
  };

  const groups = await repository.withTenant(auth.tenantId, async (client) => {
    const result: ReturnType<typeof group>[] = [];
    if (can('clients.view')) result.push(group('CLIENT', await clients(client, scope, can), page, limit));
    if (can('loans.view')) result.push(group('LOAN', await loans(client, scope, can), page, limit));
    if (can('payments.view')) result.push(group('PAYMENT', await payments(client, scope), page, limit));
    if (can('team.view')) result.push(group('USER', await users(client, scope), page, limit));
    // Operaciones de Caja: solo por código y solo con el módulo activo.
    if (can('cash.view') && /^[A-Z]{2,5}-[A-Z0-9]/i.test(q.trim()) && await cashModuleEnabled(client, auth.tenantId)) {
      result.push(group('OPERATION', await operations(client, scope), page, limit));
    }
    return result;
  });

  const code = normalizedLookupTerm('CODE', q);
  if (page === 1 && can('clients.lookup') && code
      && !groups.some(result => result.type === 'CLIENT' && result.items.length)) {
    const result = await lookupClients(req, { type: 'CODE', purpose: 'FIND', term: code, page: 1 });
    const alias = result.items[0];
    if (alias) groups.push({
      type: 'CLIENT', label: 'Localización de cliente', total: 0, hasMore: false,
      items: [{ id: code, type: 'CLIENT', title: alias.name, subtitle: code, limited: true, url: '', actions: [] }]
    });
  }

  return { query: q, page, limit, groups };
}

export const getGlobalSearch: RequestHandler = (req, res, next) =>
  globalSearch(req).then((data) => res.json(data)).catch(next);
