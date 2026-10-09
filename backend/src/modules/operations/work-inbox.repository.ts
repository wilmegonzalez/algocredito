import type { PoolClient } from 'pg';
import { loanReviewRestrictionSql } from '../loans/loan-review-restriction.sql.js';
import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';

/**
 * Los expedientes concretos que esperan trabajo, no sus contadores.
 *
 * `pendingWork` responde «hay 12 cuotas vencidas»; esto responde «cuáles»,
 * que es lo que hace falta para actuar sin ir saltando entre pantallas.
 *
 * El alcance se aplica en SQL, no al presentar: sucursales autorizadas y,
 * cuando se pide, solo la cartera del propio usuario. Filtrar después de
 * traer las filas dejaría al servidor calculando cosas que la persona no
 * puede ver.
 */

export type WorkInboxScope = {
  tenantId: string;
  branchId: string | null;
  allowedBranchIds: string[];
  userId: string;
  operationalDate: string;
  /** true = solo lo asignado a este usuario como Oficial de negocios. */
  mineOnly: boolean;
  limitPerGroup: number;
};

export interface WorkInboxItem {
  code: string;
  entityKind: 'CLIENT' | 'LOAN' | 'INSTALLMENT' | 'PROMISE';
  entityId: string;
  clientId: string | null;
  clientName: string;
  loanId: string | null;
  loanNumber: string | null;
  branchId: string;
  branchName: string;
  /** Importe en juego, cuando el trabajo tiene uno. */
  amount: number | null;
  currency: string | null;
  /** Fecha que da urgencia: vencimiento, promesa, solicitud. */
  referenceDate: string | null;
  /** Días de atraso. Negativo significa que todavía no vence. */
  daysOverdue: number | null;
  assignedToUserId: string | null;
  route: string;
  /** Solo solicitudes por aprobar: la creó quien consulta. */
  ownRequest?: boolean;
  /** Solo préstamos por aprobar: por qué quien consulta no los aprobaría. */
  reviewRestriction?: string | null;
}

/*
 * El alcance se escribe como condiciones sueltas, no como una tabla derivada.
 *
 * Antes vivía en un `WITH scope AS (SELECT $1 AS tenant_id, $4 AS
 * operational_date, ...)` del que colgaban dos vistas más con todos los
 * préstamos y todos los clientes visibles. Leía bien, pero escondía las
 * constantes detrás de un `CTE Scan`: el planificador dejaba de ver que
 * `i.due_date < $4` recorta el índice y elegía empezar por los préstamos.
 * Medido sobre 24 185 préstamos vivos y 360 000 cuotas, eso construía
 * 130 234 filas intermedias para devolver 20:
 *
 *   Nested Loop (actual time=1.241..494.264 rows=130234 loops=1)
 *   Execution Time: 517.735 ms
 *
 * Con los parámetros a la vista el mismo resultado sale de un recorrido de
 * índice que se detiene en la fila 22, en 10 ms. La diferencia no es el
 * índice —ya existía— sino que el planificador pueda usarlo.
 *
 * `pg` envía sentencias sin nombre, así que PostgreSQL replanifica con los
 * valores reales en cada ejecución y este plan es el que se usa siempre.
 */

/** Alcance de un préstamo: sucursal pedida, sucursales autorizadas y cartera propia. */
const LOAN_SCOPE = `
       AND ($2::uuid IS NULL OR loan.servicing_branch_id = $2::uuid)
       AND (
         cardinality($3::uuid[]) = 0
         OR loan.servicing_branch_id = ANY($3::uuid[])
       )
       AND ($6::boolean = false OR loan.assigned_to = $5::uuid)`;

/** Mismo alcance, aplicado al cliente. */
const CLIENT_SCOPE = `
       AND ($2::uuid IS NULL OR customer.servicing_branch_id = $2::uuid)
       AND (
         cardinality($3::uuid[]) = 0
         OR customer.servicing_branch_id = ANY($3::uuid[])
       )
       AND ($6::boolean = false OR customer.assigned_to = $5::uuid)`;

/*
 * Solo préstamos vivos.
 *
 * Una reestructuración cancela el préstamo de origen y crea otro en su
 * lugar, pero no desactiva las cuotas del original: siguen activas y sin
 * pagar. Sin este filtro se reclamaba una deuda ya sustituida, contada
 * además dos veces. El análisis de cartera ya filtraba así.
 */
// Sin `::text`: el cast esconde las estadísticas del enum. Ver la nota en
// LIVE_LOAN_STATUSES_SQL.
const LIVE_LOAN = `AND loan.status IN (${LIVE_LOAN_STATUSES_SQL})`;

/*
 * La sucursal se une por la izquierda a propósito.
 *
 * `servicing_branch_id` admite nulos desde la migración 041, así que un
 * préstamo sin sucursal existe y es trabajo real. Con un `JOIN` interno esas
 * filas desaparecían de la bandeja mientras el panel de inicio sí las
 * contaba —el panel no une con `branches`—, y la pantalla decía «nada
 * pendiente» sobre tareas que existían.
 */
const LOAN_JOINS = `
      JOIN clients AS customer
        ON customer.id = loan.client_id AND customer.tenant_id = loan.tenant_id
      LEFT JOIN branches AS branch
        ON branch.id = loan.servicing_branch_id AND branch.tenant_id = loan.tenant_id`;

async function run(
  client: PoolClient,
  scope: WorkInboxScope,
  sql: string
): Promise<WorkInboxItem[]> {
  const result = await client.query<WorkInboxItem>(sql, [
    scope.tenantId,
    scope.branchId,
    scope.allowedBranchIds,
    scope.operationalDate,
    scope.userId,
    scope.mineOnly,
    scope.limitPerGroup
  ]);
  return result.rows;
}

/** Columnas comunes a los grupos que parten de una cuota. */
const INSTALLMENT_COLUMNS = (code: string) => `
    SELECT '${code}' AS code,
           'INSTALLMENT' AS "entityKind",
           i.id AS "entityId",
           loan.client_id AS "clientId",
           btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
           loan.id AS "loanId",
           loan.loan_number AS "loanNumber",
           loan.servicing_branch_id AS "branchId",
           COALESCE(branch.name, 'Sin sucursal') AS "branchName",
           (i.total_amount - i.paid_amount)::float AS amount,
           loan.currency,
           i.due_date::text AS "referenceDate",
           ($4::date - i.due_date)::int AS "daysOverdue",
           loan.assigned_to AS "assignedToUserId",
           '/prestamos/' || loan.id AS route
      FROM installments i
      JOIN loans AS loan
        ON loan.tenant_id = i.tenant_id AND loan.id = i.loan_id
       ${LIVE_LOAN}${LOAN_SCOPE}
      ${LOAN_JOINS}`;

/** Cuotas vencidas, de la más atrasada a la más reciente. */
export function overdueInstallments(
  client: PoolClient,
  scope: WorkInboxScope
): Promise<WorkInboxItem[]> {
  return run(client, scope, `${INSTALLMENT_COLUMNS('OVERDUE_INSTALLMENTS')}
     WHERE i.tenant_id = $1::uuid
       AND i.is_active = true
       AND i.status <> 'PAID'
       AND i.total_amount > i.paid_amount
       AND i.due_date < $4::date
     ORDER BY i.due_date
     LIMIT $7`);
}

/**
 * Cuotas que vencen dentro de los próximos siete días.
 *
 * El panel de inicio ya las contaba, pero la bandeja no tenía dónde
 * enseñarlas: quien pulsaba «Ver mis tareas» encontraba menos trabajo del
 * que el panel acababa de anunciarle. La ventana de siete días es la misma
 * que usa el contador para que las dos cifras coincidan.
 */
export function upcomingInstallments(
  client: PoolClient,
  scope: WorkInboxScope
): Promise<WorkInboxItem[]> {
  return run(client, scope, `${INSTALLMENT_COLUMNS('UPCOMING_INSTALLMENTS')}
     WHERE i.tenant_id = $1::uuid
       AND i.is_active = true
       AND i.status <> 'PAID'
       AND i.total_amount > i.paid_amount
       AND i.due_date BETWEEN $4::date AND ($4::date + 7)
     ORDER BY i.due_date
     LIMIT $7`);
}

/** Promesas de pago que ya se incumplieron. */
export function brokenPromises(
  client: PoolClient,
  scope: WorkInboxScope
): Promise<WorkInboxItem[]> {
  return run(client, scope, `
    SELECT 'BROKEN_PROMISES' AS code,
           'PROMISE' AS "entityKind",
           promise.id AS "entityId",
           promise.client_id AS "clientId",
           btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
           loan.id AS "loanId",
           loan.loan_number AS "loanNumber",
           loan.servicing_branch_id AS "branchId",
           COALESCE(branch.name, 'Sin sucursal') AS "branchName",
           promise.promised_amount::float AS amount,
           loan.currency,
           promise.promised_date::text AS "referenceDate",
           ($4::date - promise.promised_date)::int AS "daysOverdue",
           loan.assigned_to AS "assignedToUserId",
           '/cobranza?prestamo=' || loan.id AS route
      FROM payment_promises AS promise
      JOIN loans AS loan
        ON loan.tenant_id = promise.tenant_id AND loan.id = promise.loan_id
       -- Tampoco se persigue una promesa sobre un préstamo ya sustituido.
       ${LIVE_LOAN}${LOAN_SCOPE}
      JOIN clients AS customer
        ON customer.id = promise.client_id AND customer.tenant_id = promise.tenant_id
      LEFT JOIN branches AS branch
        ON branch.id = loan.servicing_branch_id AND branch.tenant_id = loan.tenant_id
     WHERE promise.tenant_id = $1::uuid
       AND promise.status = 'OPEN'
       AND promise.promised_date < $4::date
     ORDER BY promise.promised_date
     LIMIT $7`);
}

/** Columnas comunes a los grupos que parten de un préstamo. */
const LOAN_COLUMNS = (code: string, referenceColumn: string, extraColumns = '') => `
    SELECT '${code}' AS code,
           'LOAN' AS "entityKind",
           loan.id AS "entityId",
           loan.client_id AS "clientId",
           btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
           loan.id AS "loanId",
           loan.loan_number AS "loanNumber",
           loan.servicing_branch_id AS "branchId",
           COALESCE(branch.name, 'Sin sucursal') AS "branchName",
           loan.principal::float AS amount,
           loan.currency,
           loan.${referenceColumn}::date::text AS "referenceDate",
           ($4::date - loan.${referenceColumn}::date)::int AS "daysOverdue",
           loan.assigned_to AS "assignedToUserId",${extraColumns}
           '/prestamos/' || loan.id AS route
      FROM loans AS loan
      ${LOAN_JOINS}`;

/** Préstamos listos para desembolsar. */
export function loansPendingDisbursement(
  client: PoolClient,
  scope: WorkInboxScope
): Promise<WorkInboxItem[]> {
  return run(client, scope, `${LOAN_COLUMNS('LOANS_PENDING_DISBURSEMENT', 'approved_at')}
     WHERE loan.tenant_id = $1::uuid
       AND loan.status = 'READY_FOR_DISBURSEMENT'${LOAN_SCOPE}
     ORDER BY loan.approved_at
     LIMIT $7`);
}

/** Solicitudes de préstamo esperando aprobación. */
export function loansPendingApproval(
  client: PoolClient,
  scope: WorkInboxScope
): Promise<WorkInboxItem[]> {
  return run(client, scope, `${LOAN_COLUMNS('LOANS_PENDING_APPROVAL', 'created_at',
    `
           loan.created_by = $5::uuid AS "ownRequest",
           ${loanReviewRestrictionSql('loan', '$5', 'false')} AS "reviewRestriction",`)}
     WHERE loan.tenant_id = $1::uuid
       AND loan.status = 'PENDING_APPROVAL'${LOAN_SCOPE}
     ORDER BY loan.created_at
     LIMIT $7`);
}

/** Clientes esperando aprobación. */
export function clientsPendingApproval(
  client: PoolClient,
  scope: WorkInboxScope
): Promise<WorkInboxItem[]> {
  return run(client, scope, `
    SELECT 'CLIENTS_PENDING_APPROVAL' AS code,
           'CLIENT' AS "entityKind",
           customer.id AS "entityId",
           customer.id AS "clientId",
           btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
           NULL::uuid AS "loanId",
           NULL::varchar AS "loanNumber",
           customer.servicing_branch_id AS "branchId",
           COALESCE(branch.name, 'Sin sucursal') AS "branchName",
           NULL::float AS amount,
           NULL::varchar AS currency,
           customer.created_at::date::text AS "referenceDate",
           ($4::date - customer.created_at::date)::int AS "daysOverdue",
           customer.assigned_to AS "assignedToUserId",
           customer.created_by = $5::uuid AS "ownRequest",
           '/clientes/' || customer.id AS route
      FROM clients AS customer
      LEFT JOIN branches AS branch
        ON branch.id = customer.servicing_branch_id
       AND branch.tenant_id = customer.tenant_id
     WHERE customer.tenant_id = $1::uuid
       AND customer.approval_status = 'PENDING_APPROVAL'
       AND customer.is_archived = false${CLIENT_SCOPE}
     ORDER BY customer.created_at
     LIMIT $7`);
}

/**
 * Préstamos aprobados que siguen sin sus documentos.
 *
 * Es el trabajo que más se olvida: el préstamo está aprobado, el cliente
 * espera su dinero y falta un papel que nadie ve porque no aparece en
 * ninguna lista.
 */
export function loansPendingDocuments(
  client: PoolClient,
  scope: WorkInboxScope
): Promise<WorkInboxItem[]> {
  return run(client, scope, `${LOAN_COLUMNS('LOANS_PENDING_DOCUMENTS', 'approved_at')}
     WHERE loan.tenant_id = $1::uuid
       AND loan.status = 'APPROVED_PENDING_DOCUMENTS'${LOAN_SCOPE}
     ORDER BY loan.approved_at
     LIMIT $7`);
}
