import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const timelineRepository = repository;

/**
 * Historia de un expediente, reunida desde donde ya vive.
 *
 * **No hay tabla de timeline.** Cada suceso se lee de la tabla que lo
 * registró —pagos de `payments`, promesas de `payment_promises`, gestiones
 * de `collection_actions`— y se presentan juntos. Duplicarlos en una tabla
 * aparte crearía una segunda versión de la verdad que se desincronizaría a
 * la primera corrección o anulación.
 *
 * Solo se recurre a `audit_logs` para lo que no deja rastro propio, como un
 * cambio de condiciones.
 */

export interface TimelineEntry {
  id: string;
  kind: string;
  occurredAt: string;
  title: string;
  detail: string | null;
  amount: number | null;
  currency: string | null;
  actorName: string | null;
  /** A dónde ir para ver el suceso completo. */
  route: string | null;
  /** Un pago anulado o un desembolso revertido se marcan, no se ocultan. */
  reverted: boolean;
}

type Scope = {
  tenantId: string;
  clientId: string;
  /** Nulo para la ficha del cliente: reúne solo sus préstamos autorizados. */
  loanId: string | null;
  limit: number;
  assignedOnly?: boolean;
  userId?: string;
  canViewLoans?: boolean;
  canViewClientDocuments?: boolean;
  canViewCollections?: boolean;
};

/**
 * Consulta única con `UNION ALL`: una sola ida a la base en vez de siete.
 *
 * Cada rama nombra sus columnas igual, así que el orden por fecha es global
 * y la paginación no se rompe entre tipos de suceso.
 */
export async function timelineFor(
  client: PoolClient,
  scope: Scope
): Promise<TimelineEntry[]> {
  const result = await client.query<TimelineEntry>(
    `WITH scope AS (
       SELECT $1::uuid AS tenant_id, $2::uuid AS client_id, $3::uuid AS loan_id
     ),
     loans_in_scope AS (
       SELECT loan.id, loan.loan_number, loan.currency
       FROM loans AS loan, scope
       WHERE loan.tenant_id = scope.tenant_id
         AND loan.client_id = scope.client_id
         AND (scope.loan_id IS NULL OR loan.id = scope.loan_id)
         AND $7::boolean
         AND ($5::boolean = false OR loan.assigned_to = $6)
     )

     -- Pagos: el suceso más frecuente y el que más se consulta.
     SELECT payment.id::text AS id,
            'PAYMENT' AS kind,
            payment.payment_date AS "occurredAt",
            'Pago recibido' AS title,
            loan.loan_number AS detail,
            payment.amount::float AS amount,
            payment.currency,
            actor.name AS "actorName",
            '/pagos/' || payment.id AS route,
            (payment.status = 'VOIDED') AS reverted
       FROM payments AS payment
       JOIN loans_in_scope AS loan ON loan.id = payment.loan_id
       LEFT JOIN users AS actor ON actor.id = payment.received_by, scope
      WHERE payment.tenant_id = scope.tenant_id

     UNION ALL

     -- Documento de identidad del cliente. Vive en su tabla documental;
     -- no se reconstruye desde auditoría y solo aparece en Cliente 360°.
     SELECT document.id::text,
            'DOCUMENT',
            document.created_at,
            CASE WHEN document.is_active
                 THEN 'Documento del cliente cargado'
                 ELSE 'Documento del cliente reemplazado' END,
            document.document_type || ' · ' || document.side,
            NULL::float,
            NULL::varchar,
            actor.name,
            '/clientes/' || scope.client_id,
            NOT document.is_active
       FROM client_identity_documents AS document
       LEFT JOIN users AS actor ON actor.id = document.created_by, scope
      WHERE document.tenant_id = scope.tenant_id
        AND document.client_id = scope.client_id
        AND scope.loan_id IS NULL
        AND $8::boolean

     UNION ALL

     -- Promesas de pago, con su desenlace.
     SELECT promise.id::text,
            'PROMISE',
            promise.created_at,
            CASE promise.status
              WHEN 'KEPT' THEN 'Promesa cumplida'
              WHEN 'BROKEN' THEN 'Promesa incumplida'
              WHEN 'CANCELED' THEN 'Promesa cancelada'
              ELSE 'Promesa de pago'
            END,
            'Prometido para ' || promise.promised_date::text,
            promise.promised_amount::float,
            loan.currency,
            actor.name,
            '/cobranza?prestamo=' || loan.id,
            (promise.status = 'CANCELED')
       FROM payment_promises AS promise
       JOIN loans_in_scope AS loan ON loan.id = promise.loan_id
       LEFT JOIN users AS actor ON actor.id = promise.recorded_by, scope
      WHERE promise.tenant_id = scope.tenant_id AND $9::boolean

     UNION ALL

     -- Acuerdos formales de pago. Se leen de su tabla canónica; el snapshot
     -- de términos no se expone completo en el timeline.
     SELECT agreement.id::text,
            'PAYMENT_AGREEMENT',
            agreement.created_at,
            'Acuerdo de pago',
            CASE agreement.status
              WHEN 'ACTIVE' THEN 'Activo'
              WHEN 'COMPLETED' THEN 'Cumplido'
              WHEN 'CANCELED' THEN 'Cancelado'
              ELSE agreement.status::text
            END,
            NULL::float,
            loan.currency,
            actor.name,
            '/cobranza?prestamo=' || loan.id,
            (agreement.status::text IN ('CANCELED', 'REJECTED'))
       FROM payment_agreements AS agreement
       JOIN loans_in_scope AS loan ON loan.id = agreement.loan_id
       LEFT JOIN users AS actor ON actor.id = agreement.recorded_by, scope
      WHERE agreement.tenant_id = scope.tenant_id AND $9::boolean

     UNION ALL

     -- Gestiones de cobranza: llamadas, visitas, mensajes.
     SELECT action.id::text,
            'COLLECTION_ACTION',
            action.occurred_at,
            'Gestión de cobranza',
            action.action_type || COALESCE(' · ' || action.outcome, ''),
            NULL::float,
            NULL::varchar,
            actor.name,
            '/cobranza?prestamo=' || loan.id,
            false
       FROM collection_actions AS action
       JOIN loans_in_scope AS loan ON loan.id = action.loan_id
       LEFT JOIN users AS actor ON actor.id = action.recorded_by, scope
      WHERE action.tenant_id = scope.tenant_id AND $9::boolean

     UNION ALL

     -- Decisiones de aprobación del préstamo.
     SELECT decision.id::text,
            'LOAN_DECISION',
            decision.created_at,
            CASE decision.decision
              WHEN 'APPROVE' THEN 'Préstamo aprobado'
              WHEN 'REJECT' THEN 'Préstamo rechazado'
              ELSE 'Decisión sobre el préstamo'
            END,
            decision.reason,
            NULL::float,
            NULL::varchar,
            actor.name,
            '/prestamos/' || loan.id,
            false
       FROM loan_approval_decisions AS decision
       JOIN loans_in_scope AS loan ON loan.id = decision.loan_id
       LEFT JOIN users AS actor ON actor.id = decision.approver_user_id, scope
      WHERE decision.tenant_id = scope.tenant_id

     UNION ALL

     -- Desembolsos, con la reversión marcada si la hubo.
     SELECT disbursement.id::text,
            'DISBURSEMENT',
            disbursement.disbursed_at,
            'Desembolso',
            loan.loan_number,
            NULL::float,
            loan.currency,
            actor.name,
            '/prestamos/' || loan.id,
            (disbursement.status = 'REVERSED')
       FROM loan_disbursements AS disbursement
       JOIN loans_in_scope AS loan ON loan.id = disbursement.loan_id
       LEFT JOIN users AS actor ON actor.id = disbursement.disbursed_by, scope
      WHERE disbursement.tenant_id = scope.tenant_id

     UNION ALL

     -- Documentos de respaldo.
     SELECT document.id::text,
            'DOCUMENT',
            document.created_at,
            CASE WHEN document.is_archived
                 THEN 'Documento archivado'
                 ELSE 'Documento cargado' END,
            document.title,
            NULL::float,
            NULL::varchar,
            actor.name,
            '/prestamos/' || loan.id,
            document.is_archived
       FROM loan_supporting_documents AS document
       JOIN loans_in_scope AS loan ON loan.id = document.loan_id
       LEFT JOIN users AS actor ON actor.id = document.uploaded_by, scope
      WHERE document.tenant_id = scope.tenant_id

     UNION ALL

     -- Cambios de responsable, desde el historial de oficiales.
     SELECT history.id::text,
            'OFFICER_CHANGE',
            history.changed_at,
            'Cambio de Oficial de negocios',
            COALESCE(previous_officer.name || ' → ', '') || COALESCE(officer.name, 'sin responsable'),
            NULL::float,
            NULL::varchar,
            author.name,
            NULL,
            false
       FROM portfolio_officer_history AS history
       LEFT JOIN users AS officer ON officer.id = history.officer_user_id
       LEFT JOIN users AS previous_officer
         ON previous_officer.id = history.previous_officer_user_id
       LEFT JOIN users AS author ON author.id = history.changed_by, scope
      WHERE history.tenant_id = scope.tenant_id
        AND history.client_id = scope.client_id
        AND (scope.loan_id IS NULL OR history.loan_id = scope.loan_id)
        AND (history.loan_id IS NULL OR history.loan_id IN (SELECT id FROM loans_in_scope))

     UNION ALL

     -- Aprobación del cliente. Solo en su ficha, no en la del préstamo.
     SELECT event.id::text,
            'CLIENT_DECISION',
            event.created_at,
            'Cliente: ' || lower(replace(event.action, '_', ' ')),
            event.reason,
            NULL::float,
            NULL::varchar,
            actor.name,
            NULL,
            false
       FROM client_approval_events AS event
       LEFT JOIN users AS actor ON actor.id = event.actor_id, scope
      WHERE event.tenant_id = scope.tenant_id
        AND event.client_id = scope.client_id
        AND scope.loan_id IS NULL

     UNION ALL

     -- Cambios relevantes que no tienen tabla histórica propia. La lista es
     -- deliberadamente cerrada: evita duplicar pagos, gestiones, promesas,
     -- documentos, aprobaciones y desembolsos ya incluidos arriba, y evita
     -- exponer metadata sensible de auditoría en la respuesta móvil.
     SELECT log.id::text,
            'AUDIT_CHANGE',
            log.created_at,
            CASE log.action
              WHEN 'CLIENT_CREATED' THEN 'Cliente creado'
              WHEN 'CLIENT_UPDATED' THEN 'Datos del cliente actualizados'
              WHEN 'CLIENT_ARCHIVED' THEN 'Cliente archivado'
              WHEN 'CLIENT_RESTORED' THEN 'Cliente restaurado'
              WHEN 'CLIENT_ASSIGNMENT_UPDATED' THEN 'Asignación del cliente actualizada'
              WHEN 'LOAN_CREATED' THEN 'Préstamo creado'
              WHEN 'LOAN_UPDATED' THEN 'Condiciones del préstamo actualizadas'
              WHEN 'LOAN_INTEREST_RATE_CHANGED' THEN 'Tasa de interés actualizada'
              WHEN 'LOAN_STATUS_CHANGED' THEN 'Estado del préstamo actualizado'
              WHEN 'LOAN_AUTO_APPROVED' THEN 'Préstamo aprobado automáticamente'
              WHEN 'LOAN_WORKOUT_REQUESTED' THEN 'Reestructuración solicitada'
              WHEN 'LOAN_WORKOUT_APPROVED' THEN 'Reestructuración aprobada'
              WHEN 'LOAN_WORKOUT_REJECTED' THEN 'Reestructuración rechazada'
              WHEN 'LOAN_WORKOUT_APPLIED' THEN 'Reestructuración aplicada'
              WHEN 'LOAN_GUARANTOR_LINKED' THEN 'Garante vinculado'
              WHEN 'LOAN_COLLATERAL_LINKED' THEN 'Garantía vinculada'
              WHEN 'LOAN_GUARANTOR_ARCHIVED' THEN 'Garante archivado'
              WHEN 'LOAN_COLLATERAL_ARCHIVED' THEN 'Garantía archivada'
              ELSE 'Cambio relevante'
            END,
            CASE
              WHEN log.action = 'CLIENT_UPDATED'
                AND jsonb_typeof(log.metadata->'changedFields') = 'array'
                THEN 'Campos: ' || array_to_string(
                  ARRAY(SELECT jsonb_array_elements_text(log.metadata->'changedFields')),
                  ', '
                )
              WHEN log.action = 'LOAN_STATUS_CHANGED'
                THEN COALESCE(log.metadata->>'previousStatus', '—') || ' → '
                  || COALESCE(log.metadata->>'newStatus', '—')
              WHEN log.action LIKE 'LOAN_WORKOUT_%'
                THEN COALESCE(log.metadata->>'workoutType', log.metadata->>'reason')
              WHEN log.action = 'LOAN_UPDATED'
                THEN log.metadata->>'reason'
              WHEN log.action = 'LOAN_INTEREST_RATE_CHANGED'
                THEN COALESCE(log.metadata->>'previousRate', '—')
                  || '% → '
                  || COALESCE(log.metadata->>'newRate', '—') || '%'
              ELSE NULL
            END,
            NULL::float,
            NULL::varchar,
            actor.name,
            CASE WHEN log.entity_type = 'loan'
                 THEN '/prestamos/' || log.entity_id
                 ELSE '/clientes/' || scope.client_id END,
            log.action IN (
              'CLIENT_ARCHIVED', 'LOAN_WORKOUT_REJECTED',
              'LOAN_GUARANTOR_ARCHIVED', 'LOAN_COLLATERAL_ARCHIVED'
            )
       FROM audit_logs AS log
       LEFT JOIN users AS actor ON actor.id = log.user_id, scope
      WHERE log.tenant_id = scope.tenant_id
        AND log.action = ANY(ARRAY[
          'CLIENT_CREATED', 'CLIENT_UPDATED', 'CLIENT_ARCHIVED',
          'CLIENT_RESTORED', 'CLIENT_ASSIGNMENT_UPDATED',
          'LOAN_CREATED', 'LOAN_UPDATED', 'LOAN_STATUS_CHANGED',
          'LOAN_INTEREST_RATE_CHANGED',
          'LOAN_AUTO_APPROVED', 'LOAN_WORKOUT_REQUESTED',
          'LOAN_WORKOUT_APPROVED', 'LOAN_WORKOUT_REJECTED',
          'LOAN_WORKOUT_APPLIED', 'LOAN_GUARANTOR_LINKED',
          'LOAN_COLLATERAL_LINKED', 'LOAN_GUARANTOR_ARCHIVED',
          'LOAN_COLLATERAL_ARCHIVED'
        ]::varchar[])
        AND (
          (scope.loan_id IS NULL
            AND log.entity_type = 'client'
            AND log.entity_id = scope.client_id)
          OR
          (log.entity_type = 'loan'
            AND log.entity_id IN (SELECT id FROM loans_in_scope))
        )

     UNION ALL

     -- La anulación tiene una fecha distinta al pago original. El pago sigue
     -- visible arriba como anulado; este evento explica cuándo ocurrió.
     SELECT log.id::text,
            'PAYMENT_REVERSAL',
            log.created_at,
            'Pago revertido',
            payment.receipt_number,
            payment.amount::float,
            payment.currency,
            actor.name,
            '/pagos/' || payment.id,
            true
       FROM audit_logs AS log
       JOIN payments AS payment
         ON payment.tenant_id = log.tenant_id
        AND payment.id = log.entity_id
       JOIN loans_in_scope AS loan ON loan.id = payment.loan_id
       LEFT JOIN users AS actor ON actor.id = log.user_id, scope
      WHERE log.tenant_id = scope.tenant_id
        AND log.entity_type = 'payment'
        AND log.action = 'PAYMENT_VOIDED'

     ORDER BY "occurredAt" DESC
     LIMIT $4`,
    [scope.tenantId, scope.clientId, scope.loanId, scope.limit,
      scope.assignedOnly ?? false, scope.userId ?? null,
      scope.canViewLoans ?? true, scope.canViewClientDocuments ?? true, scope.canViewCollections ?? true]
  );
  return result.rows;
}

/** Comprueba que el expediente exista y esté dentro del alcance del usuario. */
export async function resolveScope(
  client: PoolClient,
  input: {
    tenantId: string;
    entityKind: 'CLIENT' | 'LOAN';
    entityId: string;
    assignedOnly: boolean;
    userId: string;
    canReadArchivedClients?: boolean;
  }
): Promise<{ clientId: string; loanId: string | null } | null> {
  if (input.entityKind === 'LOAN') {
    const result = await client.query<{ clientId: string }>(
      `SELECT client_id AS "clientId"
         FROM loans
        WHERE tenant_id = $1 AND id = $2
          AND ($3::boolean = false OR assigned_to = $4)`,
      [input.tenantId, input.entityId, input.assignedOnly, input.userId]
    );
    const row = result.rows[0];
    return row ? { clientId: row.clientId, loanId: input.entityId } : null;
  }
  const result = await client.query<{ id: string }>(
    `SELECT id FROM clients
      WHERE tenant_id = $1 AND id = $2
        AND ($5::boolean OR (is_archived = false AND is_anonymized = false))
        AND (
          $3::boolean = false
          OR assigned_to = $4
          OR EXISTS (
            SELECT 1 FROM loans assigned_loan
            WHERE assigned_loan.tenant_id = clients.tenant_id
              AND assigned_loan.client_id = clients.id
              AND assigned_loan.assigned_to = $4
          )
        )`,
    [input.tenantId, input.entityId, input.assignedOnly, input.userId,
      input.canReadArchivedClients ?? true]
  );
  return result.rows[0] ? { clientId: input.entityId, loanId: null } : null;
}
