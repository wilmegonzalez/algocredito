import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { canReadArchivedClients } from './client-lifecycle.rules.js';

/**
 * Alcance de un usuario sobre un cliente o préstamo concretos, para las rutas que
 * no pasan por la ficha. RLS ya separa empresa y sucursal; la cartera asignada se
 * decide en la aplicación y estas rutas la omitían. Misma regla que la ficha: un
 * cliente es de la cartera si está asignado a la persona o tiene un préstamo suyo.
 * Fuera de alcance responde 404, igual que un identificador inexistente.
 */
const notFound = (code: string, message: string) => ({ status: 404, code, message });

export const CLIENT_IN_PORTFOLIO_SQL = (alias: string, user: string) => `(${alias}.assigned_to = ${user} OR EXISTS (
  SELECT 1 FROM loans assigned_loan WHERE assigned_loan.tenant_id = ${alias}.tenant_id
    AND assigned_loan.client_id = ${alias}.id AND assigned_loan.assigned_to = ${user}))`;

export async function assertClientInScope(
  client: PoolClient,
  req: Request,
  clientId: string,
  options: { hideArchived?: boolean } = {}
): Promise<void> {
  const auth = authOf(req);
  const hideArchived = options.hideArchived === true && !canReadArchivedClients(auth.permissions);
  const assignedOnly = assignedPortfolioOnly(req);
  if (!hideArchived && !assignedOnly) return;
  const visible = await client.query(
    `SELECT 1 FROM clients c
      WHERE c.tenant_id = $1 AND c.id = $2
        AND ($3::boolean = false OR (NOT c.is_archived AND NOT c.is_anonymized))
        AND ($4::boolean = false OR ${CLIENT_IN_PORTFOLIO_SQL('c', '$5')})`,
    [auth.tenantId, clientId, hideArchived, assignedOnly, auth.userId]
  );
  if (!visible.rowCount) throw notFound('CLIENT_NOT_FOUND', 'Cliente no encontrado.');
}

export async function assertLoanInScope(client: PoolClient, req: Request, loanId: string): Promise<void> {
  if (!assignedPortfolioOnly(req)) return;
  const auth = authOf(req);
  const visible = await client.query(
    'SELECT 1 FROM loans WHERE tenant_id = $1 AND id = $2 AND assigned_to = $3',
    [auth.tenantId, loanId, auth.userId]
  );
  if (!visible.rowCount) throw notFound('LOAN_NOT_FOUND', 'Préstamo no encontrado.');
}
