import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const cashDifferencesRepository = repository;

export type CashDifferenceOrigin =
  | 'CASHIER_CLOSURE'
  | 'OFFICER_CLOSURE'
  | 'VAULT_CLOSURE'
  | 'SURPRISE_AUDIT'
  | 'CASH_TRANSFER'
  | 'DENOMINATION_COUNT'
  | 'FUND_DELIVERY';

/**
 * En qué manos ocurrió la diferencia; decide qué libro la compensa.
 *
 *   VAULT    la bóveda: compensatorio en su libro con billetes y asiento de
 *            sobrante/faltante de bóveda.
 *   CASHIER  la gaveta: ajuste en la propia jornada con billetes y asiento
 *            contra la cuenta del cajero.
 *   OFFICER  la custodia del oficial: solo asiento contra su cuenta; lo
 *            físico ya lo devolvió al cerrar.
 *   TRANSIT  recepción rechazada de un traspaso: se resuelve devolviendo el
 *            traspaso a quien lo despachó.
 *   HANDOFF  entrega rechazada entre oficial y cajero: nada cambió de manos.
 */
export type CashCustodyKind = 'VAULT' | 'CASHIER' | 'OFFICER' | 'TRANSIT' | 'HANDOFF';

/**
 * Estados que dejan la diferencia resuelta. Es la única lista: el cierre
 * operativo y los bloqueos de bóveda la consultan aquí en vez de repetirla.
 * RESOLVED y ACCEPTED son estados de expedientes anteriores a la 062 que
 * pueden seguir existiendo en bases antiguas.
 */
export const CLOSED_DIFFERENCE_STATUSES = ['CLOSED', 'RESOLVED', 'ACCEPTED'] as const;

export type CashDifferenceStatus =
  | 'PENDING_EXPLANATION'
  | 'UNDER_REVIEW'
  | 'JUSTIFIED'
  | 'APPROVED'
  | 'REJECTED'
  | 'ESCALATED'
  | 'CLOSED';

/**
 * Estados en los que la incidencia sigue abierta. Incluye los históricos para
 * que los guardas de retiro de perfil operativo, que ya consultaban 'PENDING',
 * sigan bloqueando exactamente igual.
 */
export const OPEN_DIFFERENCE_STATUSES = [
  'PENDING_EXPLANATION', 'UNDER_REVIEW', 'JUSTIFIED', 'APPROVED',
  'ESCALATED', 'PENDING'
] as const;

const DIFFERENCE_COLUMNS = `
       difference.id,
       difference.origin,
       difference.branch_id AS "branchId",
       branch.name AS "branchName",
       difference.vault_id AS "vaultId",
       difference.cash_register_id AS "cashRegisterId",
       difference.cash_session_id AS "cashSessionId",
       difference.closure_id AS "closureId",
       difference.audit_id AS "auditId",
       difference.transfer_id AS "transferId",
       difference.currency,
       difference.method,
       difference.difference_type AS "differenceType",
       difference.amount::text AS "amount",
       difference.expected_amount::text AS "expectedAmount",
       difference.declared_amount::text AS "declaredAmount",
       difference.classification,
       difference.explanation,
       difference.evidence_urls AS "evidenceUrls",
       difference.status,
       difference.operational_date::text AS "operationalDate",
       difference.responsible_user_id AS "responsibleUserId",
       responsible.name AS "responsibleName",
       difference.reviewer_user_id AS "reviewerUserId",
       reviewer.name AS "reviewerName",
       difference.review_started_at AS "reviewStartedAt",
       difference.decision,
       difference.decided_at AS "decidedAt",
       difference.decision_notes AS "decisionNotes",
       difference.escalated_at AS "escalatedAt",
       difference.closed_at AS "closedAt",
       difference.requires_additional_approval AS "requiresAdditionalApproval",
       difference.additional_approved_by AS "additionalApprovedByUserId",
       difference.additional_approved_at AS "additionalApprovedAt",
       difference.within_tolerance AS "withinTolerance",
       difference.tolerance_policy_id AS "tolerancePolicyId",
       difference.compensation_movement_id AS "compensationMovementId",
       difference.compensation_vault_movement_id AS "compensationVaultMovementId",
       difference.accounting_account_code AS "accountingAccountCode",
       difference.resolution,
       difference.created_at AS "createdAt"`;

const DIFFERENCE_JOINS = `
     FROM cash_reconciliation_differences AS difference
     JOIN branches AS branch
       ON branch.tenant_id = difference.tenant_id
      AND branch.id = difference.branch_id
     JOIN users AS responsible ON responsible.id = difference.responsible_user_id
     LEFT JOIN users AS reviewer ON reviewer.id = difference.reviewer_user_id`;

export async function differences(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    status?: string;
    origin?: string;
    responsibleUserId?: string;
    differenceType?: string;
    from?: string;
    to?: string;
    /** Sin página se conserva la lista completa de siempre. */
    limit?: number;
    offset?: number;
  }
) {
  const result = await client.query(
    `SELECT ${DIFFERENCE_COLUMNS}, count(*) OVER()::int AS "totalCount"
     ${DIFFERENCE_JOINS}
     WHERE difference.tenant_id = $1
       AND ($2::uuid IS NULL OR difference.branch_id = $2)
       AND ($3::varchar IS NULL OR difference.status = $3)
       AND ($4::varchar IS NULL OR difference.origin = $4)
       AND ($5::uuid IS NULL OR difference.responsible_user_id = $5)
       AND ($6::varchar IS NULL OR difference.difference_type = $6)
       AND ($7::date IS NULL OR difference.operational_date >= $7::date)
       AND ($8::date IS NULL OR difference.operational_date <= $8::date)
     ORDER BY difference.operational_date DESC, difference.created_at DESC, difference.id
     LIMIT $9 OFFSET $10`,
    [
      input.tenantId, input.branchId, input.status ?? null, input.origin ?? null,
      input.responsibleUserId ?? null, input.differenceType ?? null,
      input.from ?? null, input.to ?? null, input.limit ?? null, input.offset ?? 0
    ]
  );
  return result.rows;
}

export async function differenceById(
  client: PoolClient,
  tenantId: string,
  differenceId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT difference.* FROM cash_reconciliation_differences AS difference
     WHERE difference.tenant_id = $1 AND difference.id = $2
     ${lock ? 'FOR UPDATE OF difference' : ''}`,
    [tenantId, differenceId]
  );
  return result.rows[0];
}

export async function differenceDetail(
  client: PoolClient,
  tenantId: string,
  differenceId: string
) {
  const result = await client.query(
    `SELECT ${DIFFERENCE_COLUMNS}
     ${DIFFERENCE_JOINS}
     WHERE difference.tenant_id = $1 AND difference.id = $2`,
    [tenantId, differenceId]
  );
  return result.rows[0];
}

/**
 * Abre el expediente. La diferencia nace pendiente de explicación y solo se
 * cierra recorriendo el circuito: nunca editando el movimiento que la originó.
 */
/**
 * Deltas por denominación de una diferencia: lo contado menos lo esperado.
 *
 * Es la explicación física del descuadre, y por tanto la composición natural
 * del movimiento compensatorio.
 */
export async function differenceDenominationDeltas(
  client: PoolClient,
  tenantId: string,
  differenceId: string
) {
  const result = await client.query(
    `SELECT denomination_id AS "denominationId",
            (declared_quantity - expected_quantity) AS delta
       FROM cash_difference_denomination_lines
      WHERE tenant_id = $1 AND difference_id = $2
        AND declared_quantity <> expected_quantity
      ORDER BY denomination_id`,
    [tenantId, differenceId]
  );
  return result.rows as Array<{ denominationId: string; delta: number }>;
}

export async function openDifference(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    origin: CashDifferenceOrigin;
    vaultId: string | null;
    cashRegisterId: string | null;
    cashSessionId: string | null;
    closureId: string | null;
    closureLineId: string | null;
    auditId: string | null;
    transferId: string | null;
    deliveryId?: string | null;
    /** 124: la custodia del oficial cuyo cuadre abrió el expediente. */
    custodyId?: string | null;
    custodyKind: CashCustodyKind;
    currency: string;
    method: string;
    differenceType: 'SHORTAGE' | 'OVERAGE';
    amount: string;
    expectedAmount: string | null;
    declaredAmount: string | null;
    operationalDate: string;
    explanation: string;
    evidenceUrls: string[];
    responsibleUserId: string;
    withinTolerance: boolean;
    tolerancePolicyId: string | null;
    requiresAdditionalApproval: boolean;
    accountingAccountCode: string | null;
  }
) {
  const result = await client.query(
    `INSERT INTO cash_reconciliation_differences (
       tenant_id, branch_id, origin, vault_id, cash_register_id,
       cash_session_id, closure_id, closure_line_id, audit_id, transfer_id,
       currency, method, difference_type, amount, expected_amount,
       declared_amount, operational_date, explanation, evidence_urls,
       responsible_user_id, status, within_tolerance, tolerance_policy_id,
       requires_additional_approval, accounting_account_code,
       custody_kind, delivery_id, custody_id
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::date,$18,
       $19::text[],$20,'PENDING_EXPLANATION',$21,$22,$23,$24,$25,$26,$27
     )
     RETURNING id, origin, status, amount::text AS "amount",
               custody_kind AS "custodyKind",
               difference_type AS "differenceType",
               within_tolerance AS "withinTolerance",
               requires_additional_approval AS "requiresAdditionalApproval",
               accounting_account_code AS "accountingAccountCode"`,
    [
      input.tenantId, input.branchId, input.origin, input.vaultId,
      input.cashRegisterId, input.cashSessionId, input.closureId,
      input.closureLineId, input.auditId, input.transferId, input.currency,
      input.method, input.differenceType, input.amount, input.expectedAmount,
      input.declaredAmount, input.operationalDate, input.explanation,
      input.evidenceUrls, input.responsibleUserId, input.withinTolerance,
      input.tolerancePolicyId, input.requiresAdditionalApproval,
      input.accountingAccountCode, input.custodyKind, input.deliveryId ?? null,
      input.custodyId ?? null
    ]
  );
  return result.rows[0];
}

export async function insertLines(
  client: PoolClient,
  input: {
    tenantId: string;
    differenceId: string;
    currency: string;
    lines: Array<{
      denominationId: string;
      expectedQuantity: number;
      declaredQuantity: number;
    }>;
  }
) {
  for (const line of input.lines) {
    await client.query(
      `INSERT INTO cash_difference_denomination_lines (
         tenant_id, difference_id, denomination_id, currency,
         expected_quantity, declared_quantity, difference_quantity
       ) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (tenant_id, difference_id, denomination_id) DO NOTHING`,
      [
        input.tenantId, input.differenceId, line.denominationId, input.currency,
        line.expectedQuantity, line.declaredQuantity,
        line.declaredQuantity - line.expectedQuantity
      ]
    );
  }
}

export async function lines(
  client: PoolClient,
  tenantId: string,
  differenceId: string
) {
  const result = await client.query(
    `SELECT line.denomination_id AS "denominationId",
            denomination.face_value::text AS "faceValue",
            line.currency, line.expected_quantity AS "expectedQuantity",
            line.declared_quantity AS "declaredQuantity",
            line.difference_quantity AS "differenceQuantity"
     FROM cash_difference_denomination_lines AS line
     JOIN currency_denominations AS denomination
       ON denomination.id = line.denomination_id
     WHERE line.tenant_id = $1 AND line.difference_id = $2
     ORDER BY denomination.face_value DESC`,
    [tenantId, differenceId]
  );
  return result.rows;
}

export async function recordEvent(
  client: PoolClient,
  input: {
    tenantId: string;
    differenceId: string;
    eventType: string;
    previousStatus: string | null;
    nextStatus: string | null;
    notes: string | null;
    actorId: string;
  }
) {
  await client.query(
    `INSERT INTO cash_difference_events (
       tenant_id, difference_id, event_type, previous_status, next_status,
       notes, actor_user_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      input.tenantId, input.differenceId, input.eventType,
      input.previousStatus, input.nextStatus, input.notes, input.actorId
    ]
  );
}

export async function events(
  client: PoolClient,
  tenantId: string,
  differenceId: string
) {
  const result = await client.query(
    `SELECT event.event_type AS "eventType",
            event.previous_status AS "previousStatus",
            event.next_status AS "nextStatus",
            event.notes, event.actor_user_id AS "actorUserId",
            actor.name AS "actorName", event.created_at AS "createdAt"
     FROM cash_difference_events AS event
     JOIN users AS actor ON actor.id = event.actor_user_id
     WHERE event.tenant_id = $1 AND event.difference_id = $2
     ORDER BY event.created_at`,
    [tenantId, differenceId]
  );
  return result.rows;
}

export async function explainDifference(
  client: PoolClient,
  input: {
    tenantId: string;
    differenceId: string;
    classification: string;
    explanation: string;
    evidenceUrls: string[];
  }
) {
  const result = await client.query(
    `UPDATE cash_reconciliation_differences
     SET status = 'UNDER_REVIEW', classification = $3, explanation = $4,
         evidence_urls = $5::text[], review_started_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2
       AND status IN ('PENDING_EXPLANATION', 'PENDING')
     RETURNING id, status, classification`,
    [
      input.tenantId, input.differenceId, input.classification,
      input.explanation, input.evidenceUrls
    ]
  );
  return result.rows[0];
}

/**
 * Decisión del revisor. La separación de funciones se valida aquí y además con
 * un CHECK: quien es responsable de la diferencia nunca la revisa.
 */
export async function decideDifference(
  client: PoolClient,
  input: {
    tenantId: string;
    differenceId: string;
    reviewerId: string;
    decision: 'APPROVED' | 'REJECTED' | 'ESCALATED';
    status: CashDifferenceStatus;
    notes: string;
    escalatedTo: string | null;
  }
) {
  const result = await client.query(
    `UPDATE cash_reconciliation_differences
     SET status = $5, decision = $4::varchar, reviewer_user_id = $3,
         decided_at = CURRENT_TIMESTAMP, decision_notes = $6,
         escalated_at = CASE WHEN $4::varchar = 'ESCALATED'
                             THEN CURRENT_TIMESTAMP
                             ELSE escalated_at END,
         escalated_to = COALESCE($7, escalated_to)
     WHERE tenant_id = $1 AND id = $2
       AND status IN ('UNDER_REVIEW', 'JUSTIFIED', 'ESCALATED')
     RETURNING id, status, decision, decided_at AS "decidedAt",
               requires_additional_approval AS "requiresAdditionalApproval"`,
    [
      input.tenantId, input.differenceId, input.reviewerId, input.decision,
      input.status, input.notes, input.escalatedTo
    ]
  );
  return result.rows[0];
}

export async function justifyDifference(
  client: PoolClient,
  input: {
    tenantId: string;
    differenceId: string;
    reviewerId: string;
    notes: string;
  }
) {
  const result = await client.query(
    `UPDATE cash_reconciliation_differences
     SET status = 'JUSTIFIED', reviewer_user_id = $3, decision_notes = $4
     WHERE tenant_id = $1 AND id = $2 AND status = 'UNDER_REVIEW'
     RETURNING id, status`,
    [input.tenantId, input.differenceId, input.reviewerId, input.notes]
  );
  return result.rows[0];
}

/**
 * Aprobación adicional exigida por monto. Es un tercer par de ojos: no la da
 * ni el responsable ni quien revisó.
 */
export async function grantAdditionalApproval(
  client: PoolClient,
  input: { tenantId: string; differenceId: string; approverId: string }
) {
  const result = await client.query(
    `UPDATE cash_reconciliation_differences
     SET additional_approved_by = $3, additional_approved_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2 AND requires_additional_approval = true
       AND additional_approved_by IS NULL
     RETURNING id, additional_approved_by AS "additionalApprovedByUserId"`,
    [input.tenantId, input.differenceId, input.approverId]
  );
  return result.rows[0];
}

/**
 * Prepara el cierre directo de un expediente cuyo responsable es el OWNER.
 *
 * No registra un revisor ficticio: reviewer_user_id queda intacto. Cuando la
 * política exige aprobación adicional, el OWNER asume expresamente esa
 * decisión y queda identificado en additional_approved_by. El servicio añade
 * evento y auditoría antes del cierre definitivo.
 */
export async function prepareOwnerDirectClosure(
  client: PoolClient,
  input: {
    tenantId: string;
    differenceId: string;
    ownerId: string;
    resolution: string;
  }
) {
  const result = await client.query(
    `UPDATE cash_reconciliation_differences
     SET status = CASE
           WHEN status IN ('UNDER_REVIEW', 'ESCALATED') THEN 'APPROVED'
           ELSE status
         END,
         decision = CASE
           WHEN status IN ('UNDER_REVIEW', 'ESCALATED') THEN 'APPROVED'
           ELSE decision
         END,
         decided_at = CASE
           WHEN status IN ('UNDER_REVIEW', 'ESCALATED') THEN CURRENT_TIMESTAMP
           ELSE decided_at
         END,
         decision_notes = CASE
           WHEN status IN ('UNDER_REVIEW', 'ESCALATED') THEN $4
           ELSE decision_notes
         END,
         additional_approved_by = CASE
           WHEN requires_additional_approval AND additional_approved_by IS NULL
             THEN $3
           ELSE additional_approved_by
         END,
         additional_approved_at = CASE
           WHEN requires_additional_approval AND additional_approved_by IS NULL
             THEN CURRENT_TIMESTAMP
           ELSE additional_approved_at
         END
     WHERE tenant_id = $1 AND id = $2
       AND responsible_user_id = $3
       AND status IN ('UNDER_REVIEW', 'JUSTIFIED', 'APPROVED', 'REJECTED', 'ESCALATED')
     RETURNING id, status, decision,
               additional_approved_by AS "additionalApprovedByUserId"`,
    [input.tenantId, input.differenceId, input.ownerId, input.resolution]
  );
  return result.rows[0];
}

/**
 * Cierra el expediente dejando constancia del registro compensatorio. La
 * diferencia no desaparece: queda cerrada, con su compensación referenciada.
 */
export async function closeDifference(
  client: PoolClient,
  input: {
    tenantId: string;
    differenceId: string;
    actorId: string;
    resolution: string;
    compensationMovementId: string | null;
    compensationVaultMovementId: string | null;
  }
) {
  const result = await client.query(
    `UPDATE cash_reconciliation_differences
     SET status = 'CLOSED', closed_by = $3, closed_at = CURRENT_TIMESTAMP,
         resolution = $4, resolved_by = $3, resolved_at = CURRENT_TIMESTAMP,
         compensation_movement_id = $5,
         compensation_vault_movement_id = $6
     WHERE tenant_id = $1 AND id = $2
       AND status IN ('APPROVED', 'REJECTED', 'JUSTIFIED')
     RETURNING id, status, resolution,
               compensation_movement_id AS "compensationMovementId",
               compensation_vault_movement_id AS "compensationVaultMovementId"`,
    [
      input.tenantId, input.differenceId, input.actorId, input.resolution,
      input.compensationMovementId, input.compensationVaultMovementId
    ]
  );
  return result.rows[0];
}

export async function tolerancePolicy(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    currency: string;
    origin: string;
  }
) {
  const result = await client.query(
    `SELECT policy_id AS "policyId",
            tolerance_amount::text AS "toleranceAmount",
            additional_approval_amount::text AS "additionalApprovalAmount",
            recurrence_window_days AS "recurrenceWindowDays",
            recurrence_alert_threshold AS "recurrenceAlertThreshold",
            shortage_account_code AS "shortageAccountCode",
            overage_account_code AS "overageAccountCode"
     FROM cash_difference_tolerance_062($1,$2,$3,$4)`,
    [input.tenantId, input.branchId, input.currency, input.origin]
  );
  return result.rows[0];
}

export async function recurrenceCount(
  client: PoolClient,
  input: {
    tenantId: string;
    responsibleUserId: string;
    windowDays: number;
    referenceDate: string;
  }
): Promise<number> {
  const result = await client.query(
    `SELECT cash_difference_recurrence_062($1,$2,$3,$4::date) AS count`,
    [
      input.tenantId, input.responsibleUserId,
      input.windowDays, input.referenceDate
    ]
  );
  return result.rows[0].count as number;
}

export async function tolerancePolicies(
  client: PoolClient,
  tenantId: string,
  branchId: string | null
) {
  const result = await client.query(
    `SELECT policy.id, policy.branch_id AS "branchId", branch.name AS "branchName",
            policy.currency, policy.origin,
            policy.tolerance_amount::text AS "toleranceAmount",
            policy.additional_approval_amount::text AS "additionalApprovalAmount",
            policy.recurrence_window_days AS "recurrenceWindowDays",
            policy.recurrence_alert_threshold AS "recurrenceAlertThreshold",
            policy.shortage_account_code AS "shortageAccountCode",
            policy.overage_account_code AS "overageAccountCode",
            policy.status, policy.change_reason AS "changeReason",
            policy.created_at AS "createdAt"
     FROM cash_difference_tolerance_policies AS policy
     LEFT JOIN branches AS branch
       ON branch.tenant_id = policy.tenant_id AND branch.id = policy.branch_id
     WHERE policy.tenant_id = $1
       AND ($2::uuid IS NULL OR policy.branch_id = $2 OR policy.branch_id IS NULL)
     ORDER BY policy.status = 'ACTIVE' DESC, policy.created_at DESC`,
    [tenantId, branchId]
  );
  return result.rows;
}

export async function savePolicy(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    currency: string;
    origin: string | null;
    toleranceAmount: string;
    additionalApprovalAmount: string | null;
    recurrenceWindowDays: number;
    recurrenceAlertThreshold: number;
    shortageAccountCode: string | null;
    overageAccountCode: string | null;
    changeReason: string;
    actorId: string;
  }
) {
  await client.query(
    `UPDATE cash_difference_tolerance_policies
     SET status = 'INACTIVE', disabled_by = $6, disabled_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND status = 'ACTIVE' AND currency = $3
       AND branch_id IS NOT DISTINCT FROM $2
       AND origin IS NOT DISTINCT FROM $4
       AND $5::boolean`,
    [input.tenantId, input.branchId, input.currency, input.origin, true, input.actorId]
  );
  const result = await client.query(
    `INSERT INTO cash_difference_tolerance_policies (
       tenant_id, branch_id, currency, origin, tolerance_amount,
       additional_approval_amount, recurrence_window_days,
       recurrence_alert_threshold, shortage_account_code, overage_account_code,
       status, change_reason, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'ACTIVE',$11,$12)
     RETURNING id, currency, origin,
               tolerance_amount::text AS "toleranceAmount",
               additional_approval_amount::text AS "additionalApprovalAmount",
               recurrence_window_days AS "recurrenceWindowDays",
               recurrence_alert_threshold AS "recurrenceAlertThreshold",
               status`,
    [
      input.tenantId, input.branchId, input.currency, input.origin,
      input.toleranceAmount, input.additionalApprovalAmount,
      input.recurrenceWindowDays, input.recurrenceAlertThreshold,
      input.shortageAccountCode, input.overageAccountCode,
      input.changeReason, input.actorId
    ]
  );
  return result.rows[0];
}

/**
 * Reporte agregado por sucursal, usuario, período y tipo. Siempre derivado de
 * los expedientes reales, nunca de un contador acumulado.
 */
export async function report(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    from: string;
    to: string;
    groupBy: 'BRANCH' | 'USER' | 'ORIGIN' | 'TYPE';
  }
) {
  const dimension = {
    BRANCH: 'branch.name',
    USER: 'responsible.name',
    ORIGIN: 'difference.origin',
    TYPE: 'difference.difference_type'
  }[input.groupBy];
  const result = await client.query(
    `SELECT ${dimension} AS label,
            difference.currency,
            count(*)::int AS incidents,
            count(*) FILTER (
              WHERE difference.difference_type = 'SHORTAGE'
            )::int AS shortages,
            count(*) FILTER (
              WHERE difference.difference_type = 'OVERAGE'
            )::int AS overages,
            count(*) FILTER (
              WHERE difference.status NOT IN ('CLOSED', 'RESOLVED')
            )::int AS open,
            sum(difference.amount) FILTER (
              WHERE difference.difference_type = 'SHORTAGE'
            )::text AS "shortageAmount",
            sum(difference.amount) FILTER (
              WHERE difference.difference_type = 'OVERAGE'
            )::text AS "overageAmount"
     FROM cash_reconciliation_differences AS difference
     JOIN branches AS branch
       ON branch.tenant_id = difference.tenant_id
      AND branch.id = difference.branch_id
     JOIN users AS responsible ON responsible.id = difference.responsible_user_id
     WHERE difference.tenant_id = $1
       AND ($2::uuid IS NULL OR difference.branch_id = $2)
       AND difference.operational_date BETWEEN $3::date AND $4::date
     GROUP BY ${dimension}, difference.currency
     ORDER BY count(*) DESC`,
    [input.tenantId, input.branchId, input.from, input.to]
  );
  return result.rows;
}

/** Deltas por denominación del conteo que abrió la diferencia (124). */
export async function differenceLines(client: PoolClient, tenantId: string, differenceId: string) {
  const result = await client.query(
    `SELECT denomination_id AS "denominationId", expected_quantity AS "expectedQuantity",
            declared_quantity AS "declaredQuantity", difference_quantity AS "differenceQuantity"
       FROM cash_difference_denomination_lines
      WHERE tenant_id = $1 AND difference_id = $2
      ORDER BY denomination_id`,
    [tenantId, differenceId]
  );
  return result.rows as Array<{
    denominationId: string; expectedQuantity: number; declaredQuantity: number; differenceQuantity: number;
  }>;
}

/**
 * La custodia de un expediente de cierre de custodia abierto antes de la 124
 * (sin `custody_id`): la del mismo oficial, bóveda y fecha, si es única.
 */
export async function custodyForDifference(
  client: PoolClient,
  input: { tenantId: string; vaultId: string | null; officerUserId: string | null; operationalDate: string }
) {
  if (!input.vaultId || !input.officerUserId) return null;
  const result = await client.query(
    `SELECT id FROM cash_officer_custodies
      WHERE tenant_id = $1 AND vault_id = $2 AND officer_user_id = $3 AND operational_date = $4::date`,
    [input.tenantId, input.vaultId, input.officerUserId, input.operationalDate]
  );
  return result.rowCount === 1 ? (result.rows[0].id as string) : null;
}
