import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import type { SodClassification, SodControl } from './sod-supervision.schemas.js';

export const sodSupervisionRepository = repository;

/**
 * Motivos que el alta de préstamos escribe al aprobar automáticamente (loans.service). Son constantes del código: una
 * aprobación con estos motivos no es una decisión de otra persona sino de la política, y se trata aparte.
 * Una prueba comprueba que siguen escritos así en el servicio.
 */
export const AUTOMATIC_LOAN_APPROVAL_REASONS = [
  'Aprobación automática del propietario según la política empresarial.',
  'La política empresarial no requiere aprobación de préstamos.'
] as const;

/**
 * Cada fuente devuelve las mismas columnas. `steps` es una lista de pasos, cada uno con sus actores y su fecha.
 * La clasificación es un hecho, no un juicio: SAME_PERSON si la misma persona hizo dos pasos incompatibles,
 * SEPARATED si fueron personas distintas (o un actor técnico del sistema), INSUFFICIENT si falta el actor de algún paso.
 * $1 empresa, $2 actores técnicos; `b.lo`/`b.hi` son los límites del período en la zona de la empresa.
 */
const step = (label: string, actors: string, at: string) =>
  `jsonb_build_object('step', '${label}', 'actorIds', ${actors}, 'at', ${at})`;
const one = (actor: string) => `CASE WHEN ${actor} IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(${actor}) END`;
const pair = (first: string, second: string) => `CASE
  WHEN ${first} IS NULL OR ${second} IS NULL THEN 'INSUFFICIENT'
  WHEN ${first} = ${second} AND NOT (${second} = ANY($2::uuid[])) THEN 'SAME_PERSON'
  ELSE 'SEPARATED' END`;

const SOURCES: Record<SodControl, string> = {
  // C-07a: registrar y pagar un gasto. Registrado ya pagado por banco = ambos pasos en uno.
  C07A: `
    SELECT 'C07A'::text AS control, e.id AS operation_id, e.description::text AS reference, e.branch_id, e.currency::text,
           e.amount_due AS amount, e.created_at AS occurred_at,
           CASE WHEN e.created_by IS NULL THEN 'INSUFFICIENT' WHEN e.created_by = ANY($2::uuid[]) THEN 'SEPARATED' ELSE 'SAME_PERSON' END AS classification,
           'DIRECT_BANK_PAYMENT'::text AS note,
           jsonb_build_array(${step('REGISTERED_AND_PAID', one('e.created_by'), 'e.created_at')}) AS steps
      FROM accounting_operational_expenses e, b
     WHERE e.tenant_id = $1 AND e.bank_account_id IS NOT NULL AND e.created_at >= b.lo AND e.created_at < b.hi
    UNION ALL
    SELECT 'C07A', p.id, e.description::text, e.branch_id, e.currency::text, p.amount, p.created_at,
           ${pair('e.created_by', 'p.created_by')},
           (CASE p.method WHEN 'CASH' THEN 'CASH_PAYMENT' ELSE 'BANK_PAYMENT' END)
             || CASE WHEN p.status = 'REVERSED' THEN '_REVERSED' ELSE '' END,
           jsonb_build_array(${step('REGISTERED', one('e.created_by'), 'e.created_at')}, ${step('PAID', one('p.created_by'), 'p.created_at')})
      FROM accounting_operational_expense_payments p
      JOIN accounting_operational_expenses e ON e.tenant_id = p.tenant_id AND e.id = p.expense_id, b
     WHERE p.tenant_id = $1 AND p.created_at >= b.lo AND p.created_at < b.hi`,
  // C-07b: abrir, conciliar y cerrar una conciliación bancaria. Conflicto si quien cerró abrió o concilió partidas.
  C07B: `
    SELECT 'C07B', r.id, ('STATEMENT ' || r.statement_date::text), ba.branch_id, ba.currency::text, r.statement_balance, r.closed_at,
           CASE WHEN r.closed_by IS NULL OR r.created_by IS NULL THEN 'INSUFFICIENT'
                WHEN NOT (r.closed_by = ANY($2::uuid[])) AND (r.closed_by = r.created_by OR r.closed_by = ANY(coalesce(m.matchers, '{}')))
                  THEN 'SAME_PERSON' ELSE 'SEPARATED' END,
           ('MATCHED_LINES:' || coalesce(m.lines, 0))::text,
           jsonb_build_array(${step('OPENED', one('r.created_by'), 'r.created_at')},
             ${step('MATCHED', 'to_jsonb(coalesce(m.matchers, \'{}\'::uuid[]))', 'm.last_at')},
             ${step('CLOSED', one('r.closed_by'), 'r.closed_at')})
      FROM accounting_bank_reconciliations r
      JOIN accounting_bank_accounts ba ON ba.tenant_id = r.tenant_id AND ba.id = r.bank_account_id
      LEFT JOIN LATERAL (
        SELECT array_agg(DISTINCT l.created_by) AS matchers, count(*)::int AS lines, max(l.created_at) AS last_at
          FROM accounting_bank_reconciliation_lines l WHERE l.tenant_id = r.tenant_id AND l.reconciliation_id = r.id
      ) m ON true, b
     WHERE r.tenant_id = $1 AND r.status = 'RECONCILED' AND r.closed_at >= b.lo AND r.closed_at < b.hi`,
  // C-07c: cerrar y reabrir un período (definitivo o blando), según sus transiciones.
  C07C: `
    SELECT 'C07C', t2.id, ('PERIOD ' || p.period_start::text || ' ' || p.period_end::text), NULL::uuid, NULL::text, NULL::numeric, t2.created_at,
           ${pair('t1.actor_id', 't2.actor_id')},
           CASE WHEN t2.previous_status = 'CLOSED' THEN 'HARD_REOPEN' ELSE 'SOFT_REOPEN' END,
           jsonb_build_array(${step('CLOSED', one('t1.actor_id'), 't1.created_at')}, ${step('REOPENED', one('t2.actor_id'), 't2.created_at')})
      FROM accounting_period_transitions t2
      JOIN accounting_periods p ON p.tenant_id = t2.tenant_id AND p.id = t2.period_id
      LEFT JOIN LATERAL (
        SELECT t1.actor_id, t1.created_at FROM accounting_period_transitions t1
         WHERE t1.tenant_id = t2.tenant_id AND t1.period_id = t2.period_id AND t1.next_status = t2.previous_status
           AND t1.id <> t2.id AND t1.created_at <= t2.created_at
         ORDER BY t1.created_at DESC LIMIT 1
      ) t1 ON true, b
     WHERE t2.tenant_id = $1 AND t2.created_at >= b.lo AND t2.created_at < b.hi
       AND ((t2.previous_status = 'CLOSED' AND t2.next_status = 'REOPENED')
         OR (t2.previous_status = 'SOFT_CLOSED' AND t2.next_status = 'OPEN'))`,
  // C-07d: cerrar el ejercicio y revertir el cierre.
  C07D: `
    SELECT 'C07D', y.id, ('FISCAL_YEAR ' || y.fiscal_year::text), NULL::uuid, y.currency::text, y.result_amount, y.reversed_at,
           ${pair('y.closed_by', 'y.reversed_by')}, 'YEAR_CLOSE_REVERSED',
           jsonb_build_array(${step('CLOSED', one('y.closed_by'), 'y.closed_at')}, ${step('REVERSED', one('y.reversed_by'), 'y.reversed_at')})
      FROM accounting_fiscal_year_closes y, b
     WHERE y.tenant_id = $1 AND y.reversed_at >= b.lo AND y.reversed_at < b.hi`,
  // C-07e: cobrar y anular el cobro. Un cobro del débito automático lo registra un actor técnico.
  C07E: `
    SELECT 'C07E', pay.id, pay.receipt_number::text, pay.collection_branch_id, pay.currency::text, pay.amount, pay.voided_at,
           ${pair('pay.recorded_by', 'pay.voided_by')},
           CASE WHEN pay.recorded_by = ANY($2::uuid[]) THEN 'SYSTEM_RECORDED' ELSE 'PAYMENT_VOIDED' END,
           jsonb_build_array(${step('RECORDED', one('pay.recorded_by'), 'pay.created_at')}, ${step('VOIDED', one('pay.voided_by'), 'pay.voided_at')})
      FROM payments pay, b
     WHERE pay.tenant_id = $1 AND pay.voided_at >= b.lo AND pay.voided_at < b.hi`,
  // C-07f: aprobar y desembolsar. Se miran las aprobaciones de los términos vigentes al desembolsar.
  C07F: `
    SELECT 'C07F', d.id, l.loan_number::text, d.branch_id, d.currency::text, d.amount, d.disbursed_at,
           CASE WHEN d.disbursed_by IS NULL OR (a.manual IS NULL AND a.auto IS NULL) THEN 'INSUFFICIENT'
                WHEN d.disbursed_by = ANY(coalesce(a.manual, '{}')) THEN 'SAME_PERSON' ELSE 'SEPARATED' END,
           CASE WHEN d.disbursed_by = ANY(coalesce(a.auto, '{}')) AND NOT d.disbursed_by = ANY(coalesce(a.manual, '{}')) THEN 'AUTOMATIC_APPROVAL'
                WHEN d.status = 'REVERSED' THEN 'DISBURSEMENT_REVERSED' ELSE 'DISBURSED' END,
           jsonb_build_array(
             ${step('APPROVED', `to_jsonb(coalesce(a.manual, '{}'::uuid[]) || coalesce(a.auto, '{}'::uuid[]))`, 'a.last_at')},
             ${step('DISBURSED', one('d.disbursed_by'), 'd.disbursed_at')})
      FROM loan_disbursements d
      JOIN loans l ON l.tenant_id = d.tenant_id AND l.id = d.loan_id
      LEFT JOIN LATERAL (
        SELECT coalesce(array_agg(DISTINCT x.approver_user_id) FILTER (WHERE NOT x.automatic),
                        CASE WHEN count(*) = 0 AND l.approved_by IS NOT NULL THEN ARRAY[l.approved_by] END) AS manual,
               array_agg(DISTINCT x.approver_user_id) FILTER (WHERE x.automatic) AS auto,
               max(x.created_at) AS last_at
          FROM (
            SELECT ad.approver_user_id, ad.created_at, ad.reason = ANY($3::text[]) AS automatic,
                   ad.terms_revision, max(ad.terms_revision) OVER () AS last_revision
              FROM loan_approval_decisions ad
             WHERE ad.tenant_id = d.tenant_id AND ad.loan_id = d.loan_id AND ad.decision = 'APPROVE'
               AND ad.created_at <= d.disbursed_at
          ) x WHERE x.terms_revision = x.last_revision
      ) a ON true, b
     WHERE d.tenant_id = $1 AND d.origin = 'REAL_DISBURSEMENT' AND d.disbursed_at >= b.lo AND d.disbursed_at < b.hi`,
  // C-07h: calcular, aprobar y pagar la nómina.
  C07H: `
    SELECT 'C07H', pp.id, pp.code::text, pp.branch_id, pp.currency::text, pp.total_net, coalesce(pay.created_at, pp.approved_at),
           CASE WHEN pp.calculated_by IS NULL OR pp.approved_by IS NULL THEN 'INSUFFICIENT'
                WHEN pp.approved_by = pp.calculated_by OR pay.created_by IN (pp.approved_by, pp.calculated_by) THEN 'SAME_PERSON'
                ELSE 'SEPARATED' END,
           CASE WHEN pay.created_by IS NULL THEN 'NOT_PAID' ELSE 'PAID' END,
           jsonb_build_array(${step('CALCULATED', one('pp.calculated_by'), 'pp.calculated_at')},
             ${step('APPROVED', one('pp.approved_by'), 'pp.approved_at')}, ${step('PAID', one('pay.created_by'), 'pay.created_at')})
      FROM payroll_periods pp
      LEFT JOIN LATERAL (
        SELECT pmt.created_by, pmt.created_at FROM accounting_payroll_payments pmt
         WHERE pmt.tenant_id = pp.tenant_id AND pmt.payroll_period_id = pp.id ORDER BY pmt.created_at LIMIT 1
      ) pay ON true, b
     WHERE pp.tenant_id = $1 AND pp.approved_at IS NOT NULL
       AND coalesce(pay.created_at, pp.approved_at) >= b.lo AND coalesce(pay.created_at, pp.approved_at) < b.hi`,
  // C-07i: registrar y revertir un movimiento de Caja.
  C07I: `
    SELECT 'C07I', m.id, coalesce(m.sequence_code, m.category)::text, m.branch_id, m.currency::text, m.amount, m.reversed_at,
           ${pair('m.created_by', 'm.reversed_by')}, m.movement_type::text,
           jsonb_build_array(${step('RECORDED', one('m.created_by'), 'm.created_at')}, ${step('REVERSED', one('m.reversed_by'), 'm.reversed_at')})
      FROM cash_movements m, b
     WHERE m.tenant_id = $1 AND m.status = 'REVERSED' AND m.reversed_at >= b.lo AND m.reversed_at < b.hi`
};

export interface SodFilters {
  tenantId: string; from: string; to: string; controls: SodControl[]; systemActorIds: string[];
  classification?: SodClassification; branchId?: string; actorId?: string; search?: string;
  limit: number; offset: number;
}
export interface SodRow {
  control: SodControl; operationId: string; reference: string | null; branchId: string | null; currency: string | null;
  amount: string | null; occurredAt: string; classification: SodClassification; note: string;
  steps: Array<{ step: string; actorIds: string[]; at: string | null }>;
}
export interface SodResult {
  total: number; summary: Array<{ control: SodControl; classification: SodClassification; count: number }>; rows: SodRow[];
}

/**
 * Una sola consulta: el conjunto filtrado se calcula una vez (MATERIALIZED) y de él salen el resumen por control y
 * clasificación, el total y la página. Los filtros de sucursal, persona y búsqueda se aplican antes del resumen; el de
 * clasificación solo a la lista, para que el resumen siga mostrando las tres.
 */
export async function findSodOperations(client: PoolClient, filters: SodFilters): Promise<SodResult> {
  const sources = filters.controls.map((control) => SOURCES[control]).join('\n    UNION ALL\n');
  const sql = `
    WITH org AS (
      -- Los arreglos se nombran aquí también: si ningún control los usa, PostgreSQL no podría deducir su tipo.
      SELECT timezone FROM organizations
       WHERE id = $1 AND cardinality($2::uuid[]) >= 0 AND cardinality($3::text[]) >= 0
    ),
    b AS (
      SELECT ($4::date::timestamp AT TIME ZONE org.timezone) AS lo,
             (($5::date + 1)::timestamp AT TIME ZONE org.timezone) AS hi FROM org
    ),
    base AS MATERIALIZED (
      -- Las columnas se nombran aquí: con un solo control, la primera fuente no es siempre la que trae los alias.
      SELECT * FROM (${sources}) s(control, operation_id, reference, branch_id, currency, amount, occurred_at, classification, note, steps)
       WHERE ($6::uuid IS NULL OR s.branch_id = $6)
         AND ($7::uuid IS NULL OR EXISTS (
               SELECT 1 FROM jsonb_array_elements(s.steps) st, jsonb_array_elements_text(st -> 'actorIds') actor
                WHERE actor::uuid = $7))
         AND ($8::text IS NULL OR s.reference ILIKE '%' || $8 || '%')
    ),
    listed AS (SELECT * FROM base WHERE $9::text IS NULL OR classification = $9)
    SELECT
      (SELECT count(*)::int FROM listed) AS total,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('control', control, 'classification', classification, 'count', n)), '[]')
         FROM (SELECT control, classification, count(*)::int AS n FROM base GROUP BY 1, 2) g) AS summary,
      (SELECT coalesce(jsonb_agg(row_to_json(page) ORDER BY page."occurredAt" DESC, page."operationId"), '[]')
         FROM (SELECT control, operation_id AS "operationId", reference, branch_id AS "branchId", currency,
                      amount::text AS amount, occurred_at AS "occurredAt", classification, note, steps
                 FROM listed ORDER BY occurred_at DESC, operation_id LIMIT $10 OFFSET $11) page) AS rows`;
  const search = filters.search?.replace(/[\\%_]/g, (character) => `\\${character}`) || null;
  const result = await client.query(sql, [
    filters.tenantId, filters.systemActorIds, [...AUTOMATIC_LOAN_APPROVAL_REASONS], filters.from, filters.to,
    filters.branchId ?? null, filters.actorId ?? null, search, filters.classification ?? null, filters.limit, filters.offset
  ]);
  const row = result.rows[0] as { total: number; summary: SodResult['summary']; rows: SodRow[] };
  return { total: row.total, summary: row.summary, rows: row.rows };
}

/** Nombres de las personas y sucursales de una página, solo de esta empresa. */
export async function namesFor(client: PoolClient, tenantId: string, userIds: string[], branchIds: string[]) {
  const users = userIds.length ? await client.query<{ id: string; name: string }>(
    `SELECT u.id, u.name FROM users u JOIN memberships m ON m.user_id = u.id AND m.tenant_id = $1 WHERE u.id = ANY($2::uuid[])`,
    [tenantId, userIds]) : { rows: [] };
  const branches = branchIds.length ? await client.query<{ id: string; name: string }>(
    `SELECT id, name FROM branches WHERE tenant_id = $1 AND id = ANY($2::uuid[])`, [tenantId, branchIds]) : { rows: [] };
  return {
    users: new Map(users.rows.map((user) => [user.id, user.name])),
    branches: new Map(branches.rows.map((branch) => [branch.id, branch.name]))
  };
}

/** Opciones de filtro: personas y sucursales de esta empresa, como en Auditoría. */
export async function filterOptions(client: PoolClient, tenantId: string, systemActorIds: string[]) {
  const [actors, branches] = await Promise.all([
    client.query<{ id: string; name: string }>(
      `SELECT u.id, u.name FROM users u JOIN memberships m ON m.user_id = u.id AND m.tenant_id = $1
        WHERE NOT u.id = ANY($2::uuid[]) ORDER BY u.name, u.id`, [tenantId, systemActorIds]),
    client.query<{ id: string; name: string }>(`SELECT id, name FROM branches WHERE tenant_id = $1 ORDER BY name, id`, [tenantId])
  ]);
  return { actors: actors.rows, branches: branches.rows };
}

