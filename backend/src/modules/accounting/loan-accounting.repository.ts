import type { PoolClient } from 'pg';
import { moneyToMinor } from '../../shared/money.js';
import {
  DEFAULT_LOAN_ACCOUNTING_POLICY,
  PRODUCT_CHARGE_CATEGORIES,
  type CreditLossBucket,
  type FeeTreatment,
  type LoanAccountingPolicy,
  type ProductChargeCategory,
  type ScheduleInstallment
} from './loan-accounting.logic.js';

/**
 * Lecturas y escrituras del motor contable de cartera (140). La posición de
 * cada préstamo la calcula la base (`loan_accounting_*_140`), la misma que
 * verifica cada ajuste; aquí no hay una segunda fórmula.
 */

export type AdjustmentKind =
  | 'INTEREST_ACCRUAL' | 'LATE_FEE_ACCRUAL' | 'FEE_RECOGNITION' | 'FEE_AMORTIZATION'
  | 'CAPITALIZATION_REALIZATION' | 'CREDIT_LOSS_PROVISION';

export type AdjustmentTrigger =
  | 'BATCH' | 'PAYMENT' | 'PAYMENT_VOID' | 'DISBURSEMENT' | 'DISBURSEMENT_REVERSAL' | 'WAIVER'
  | 'WORKOUT' | 'RATE_CHANGE' | 'CHARGE_OFF' | 'PROVISION' | 'MANUAL';

// --- Políticas ------------------------------------------------------------

export async function loanPolicy(client: PoolClient, tenantId: string): Promise<LoanAccountingPolicy> {
  const policy = await client.query(
    `SELECT id, version, recognition_basis AS "recognitionBasis",
            interest_accrual_method AS "interestAccrualMethod",
            accrual_suspension_days AS "accrualSuspensionDays"
       FROM accounting_loan_policies
      WHERE tenant_id = $1 AND status = 'ACTIVE'`,
    [tenantId]
  );
  const row = policy.rows[0];
  if (!row) return { ...DEFAULT_LOAN_ACCOUNTING_POLICY, feeTreatments: { ...DEFAULT_LOAN_ACCOUNTING_POLICY.feeTreatments } };
  const rules = await client.query(
    `SELECT category, treatment FROM accounting_fee_treatment_rules WHERE tenant_id = $1 AND policy_id = $2`,
    [tenantId, row.id]
  );
  const feeTreatments = { ...DEFAULT_LOAN_ACCOUNTING_POLICY.feeTreatments };
  for (const rule of rules.rows) feeTreatments[rule.category as ProductChargeCategory] = rule.treatment as FeeTreatment;
  return {
    version: Number(row.version),
    recognitionBasis: row.recognitionBasis,
    interestAccrualMethod: row.interestAccrualMethod,
    accrualSuspensionDays: row.accrualSuspensionDays === null ? null : Number(row.accrualSuspensionDays),
    feeTreatments
  };
}

export async function loanPolicyHistory(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT politica.version, politica.status, politica.recognition_basis AS "recognitionBasis",
            politica.interest_accrual_method AS "interestAccrualMethod",
            politica.accrual_suspension_days AS "accrualSuspensionDays",
            politica.change_reason AS "changeReason", autor.name AS "createdBy",
            politica.created_at AS "createdAt", politica.superseded_at AS "supersededAt"
       FROM accounting_loan_policies politica
       JOIN users autor ON autor.id = politica.created_by
      WHERE politica.tenant_id = $1
      ORDER BY politica.version DESC
      LIMIT 50`,
    [tenantId]
  );
  return result.rows;
}

/** Publica la versión siguiente; la vigente queda SUPERSEDED. */
export async function publishLoanPolicy(
  client: PoolClient,
  input: {
    tenantId: string;
    actorId: string;
    recognitionBasis: string;
    interestAccrualMethod: string;
    accrualSuspensionDays: number | null;
    feeTreatments: Array<{ category: string; treatment: string }>;
    changeReason: string;
  }
) {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`loan-policy:${input.tenantId}`]);
  const next = await client.query(
    `SELECT coalesce(max(version), 0) + 1 AS version FROM accounting_loan_policies WHERE tenant_id = $1`,
    [input.tenantId]
  );
  await client.query(
    `UPDATE accounting_loan_policies SET status = 'SUPERSEDED', superseded_at = CURRENT_TIMESTAMP
      WHERE tenant_id = $1 AND status = 'ACTIVE'`,
    [input.tenantId]
  );
  const created = await client.query(
    `INSERT INTO accounting_loan_policies (
       tenant_id, version, recognition_basis, interest_accrual_method, accrual_suspension_days,
       change_reason, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING id, version`,
    [
      input.tenantId, next.rows[0].version, input.recognitionBasis, input.interestAccrualMethod,
      input.accrualSuspensionDays, input.changeReason, input.actorId
    ]
  );
  const policyId = created.rows[0].id as string;
  const byCategory = new Map(input.feeTreatments.map((rule) => [rule.category, rule.treatment]));
  for (const category of PRODUCT_CHARGE_CATEGORIES) {
    const treatment = byCategory.get(category) ?? DEFAULT_LOAN_ACCOUNTING_POLICY.feeTreatments[category];
    await client.query(
      `INSERT INTO accounting_fee_treatment_rules (tenant_id, policy_id, category, treatment)
       VALUES ($1,$2,$3,$4)`,
      [input.tenantId, policyId, category, treatment]
    );
  }
  return { id: policyId, version: Number(created.rows[0].version) };
}

export interface CreditLossPolicy {
  id: string;
  version: number;
  exposureBase: 'PRINCIPAL' | 'PRINCIPAL_AND_ACCRUED';
  buckets: CreditLossBucket[];
  changeReason: string;
  createdAt: string;
}

export async function creditLossPolicy(client: PoolClient, tenantId: string): Promise<CreditLossPolicy | null> {
  const policy = await client.query(
    `SELECT id, version, exposure_base AS "exposureBase", change_reason AS "changeReason",
            created_at AS "createdAt"
       FROM accounting_credit_loss_policies WHERE tenant_id = $1 AND status = 'ACTIVE'`,
    [tenantId]
  );
  const row = policy.rows[0];
  if (!row) return null;
  const buckets = await client.query(
    `SELECT min_days_past_due AS "minDaysPastDue", rate_percent::text AS "ratePercent"
       FROM accounting_credit_loss_buckets WHERE tenant_id = $1 AND policy_id = $2
      ORDER BY min_days_past_due`,
    [tenantId, row.id]
  );
  return { ...row, version: Number(row.version), buckets: buckets.rows };
}

export async function publishCreditLossPolicy(
  client: PoolClient,
  input: {
    tenantId: string;
    actorId: string;
    exposureBase: string;
    buckets: Array<{ minDaysPastDue: number; ratePercent: number }>;
    changeReason: string;
  }
) {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`credit-loss-policy:${input.tenantId}`]);
  const next = await client.query(
    `SELECT coalesce(max(version), 0) + 1 AS version FROM accounting_credit_loss_policies WHERE tenant_id = $1`,
    [input.tenantId]
  );
  await client.query(
    `UPDATE accounting_credit_loss_policies SET status = 'SUPERSEDED', superseded_at = CURRENT_TIMESTAMP
      WHERE tenant_id = $1 AND status = 'ACTIVE'`,
    [input.tenantId]
  );
  const created = await client.query(
    `INSERT INTO accounting_credit_loss_policies (tenant_id, version, exposure_base, change_reason, created_by)
     VALUES ($1,$2,$3,$4,$5) RETURNING id, version`,
    [input.tenantId, next.rows[0].version, input.exposureBase, input.changeReason, input.actorId]
  );
  for (const bucket of input.buckets) {
    await client.query(
      `INSERT INTO accounting_credit_loss_buckets (tenant_id, policy_id, min_days_past_due, rate_percent)
       VALUES ($1,$2,$3,$4)`,
      [input.tenantId, created.rows[0].id, bucket.minDaysPastDue, bucket.ratePercent]
    );
  }
  return { id: created.rows[0].id as string, version: Number(created.rows[0].version) };
}

// --- Subledger de un préstamo ----------------------------------------------

export interface LoanChargeSnapshot {
  description: string;
  amountMinor: bigint;
  category: ProductChargeCategory;
}

export interface LoanAccountingSnapshot {
  id: string;
  loanNumber: string;
  status: string;
  currency: string;
  principalMinor: bigint;
  startDate: string | null;
  servicingBranchId: string;
  productSnapshot: Record<string, unknown> | null;
  interestRateDayCount: string | null;
  charges: LoanChargeSnapshot[];
  installments: Array<ScheduleInstallment & { id: string; paidMinor: bigint; status: string }>;
  principalPaidMinor: bigint;
  chargedOff: boolean;
}

/** Préstamo y calendario vivo, con lo que los cobros confirmados aplicaron a cada cuota. */
export async function loanSnapshot(
  client: PoolClient,
  tenantId: string,
  loanId: string,
  lock: boolean
): Promise<LoanAccountingSnapshot | undefined> {
  const loan = await client.query(
    `SELECT prestamo.id, prestamo.loan_number AS "loanNumber", prestamo.status::text AS status,
            prestamo.currency, prestamo.principal::text AS principal,
            coalesce(prestamo.disbursement_date, prestamo.interest_rate_effective_from)::text AS "startDate",
            prestamo.servicing_branch_id AS "servicingBranchId",
            prestamo.product_snapshot AS "productSnapshot",
            prestamo.interest_rate_day_count AS "interestRateDayCount",
            prestamo.charges,
            loan_is_charged_off_140(prestamo.tenant_id, prestamo.id) AS "chargedOff"
       FROM loans prestamo
      WHERE prestamo.tenant_id = $1 AND prestamo.id = $2
      ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, loanId]
  );
  const row = loan.rows[0];
  if (!row) return undefined;
  const installments = await client.query(
    `SELECT cuota.id, cuota.installment_number AS "installmentNumber", cuota.due_date::text AS "dueDate",
            cuota.principal_amount::text AS principal, cuota.interest_amount::text AS interest,
            cuota.total_amount::text AS total, cuota.paid_amount::text AS paid, cuota.status::text AS status,
            coalesce(aplicado.interest, 0)::text AS "interestPaid",
            coalesce(aplicado.charges, 0)::text AS "chargesPaid"
       FROM installments cuota
       LEFT JOIN LATERAL (
         SELECT sum(reparto.interest_amount) AS interest, sum(reparto.charges_amount) AS charges
           FROM payment_allocations reparto
           JOIN payments pago ON pago.tenant_id = reparto.tenant_id AND pago.id = reparto.payment_id
          WHERE reparto.tenant_id = cuota.tenant_id AND reparto.installment_id = cuota.id
            AND pago.status = 'CONFIRMED'
       ) aplicado ON true
      WHERE cuota.tenant_id = $1 AND cuota.loan_id = $2 AND cuota.is_active = true
      ORDER BY cuota.installment_number`,
    [tenantId, loanId]
  );
  const principalPaid = await client.query(
    `SELECT coalesce(sum(reparto.principal_amount), 0)::text AS amount
       FROM payment_allocations reparto
       JOIN payments pago ON pago.tenant_id = reparto.tenant_id AND pago.id = reparto.payment_id
      WHERE pago.tenant_id = $1 AND pago.loan_id = $2 AND pago.status = 'CONFIRMED'`,
    [tenantId, loanId]
  );
  const rawCharges = Array.isArray(row.charges) ? row.charges as Array<Record<string, unknown>> : [];
  return {
    id: row.id,
    loanNumber: row.loanNumber,
    status: row.status,
    currency: row.currency,
    principalMinor: moneyToMinor(row.principal),
    startDate: row.startDate,
    servicingBranchId: row.servicingBranchId,
    productSnapshot: row.productSnapshot,
    interestRateDayCount: row.interestRateDayCount,
    charges: rawCharges.map((charge) => ({
      description: String(charge['description'] ?? charge['name'] ?? 'Cargo'),
      amountMinor: moneyToMinor(String(charge['amount'] ?? 0)),
      category: (PRODUCT_CHARGE_CATEGORIES as string[]).includes(String(charge['category']))
        ? charge['category'] as ProductChargeCategory
        : 'OTHER'
    })),
    installments: installments.rows.map((cuota) => ({
      id: cuota.id,
      installmentNumber: Number(cuota.installmentNumber),
      dueDate: cuota.dueDate,
      principalMinor: moneyToMinor(cuota.principal),
      interestMinor: moneyToMinor(cuota.interest),
      totalMinor: moneyToMinor(cuota.total),
      paidMinor: moneyToMinor(cuota.paid),
      status: cuota.status,
      interestPaidMinor: moneyToMinor(cuota.interestPaid),
      chargesPaidMinor: moneyToMinor(cuota.chargesPaid)
    })),
    principalPaidMinor: moneyToMinor(principalPaid.rows[0].amount),
    chargedOff: Boolean(row.chargedOff)
  };
}

export interface LoanPositions {
  interest: bigint;
  lateFee: bigint;
  fee: bigint;
  /** Provisión (saldo acreedor, positivo). */
  allowance: bigint;
  /** Comisiones diferidas reconocidas y amortizadas (positivas). */
  deferredRecognized: bigint;
  deferredAmortized: bigint;
  /** Lo capitalizado por realizar reconocido y lo realizado. */
  capitalizationRecognized: bigint;
  capitalizationRealized: bigint;
  /** Lo reconocido de cargos por componente de reconocimiento (acreedor, positivo). */
  feeRecognitionByComponent: Map<string, bigint>;
}

/** Posiciones del préstamo, derivadas de los componentes de sus hechos vivos. */
export async function loanPositions(client: PoolClient, tenantId: string, loanId: string): Promise<LoanPositions> {
  const result = await client.query(
    `SELECT componente.component, componente.role_code AS "roleCode",
            sum(CASE WHEN componente.direction = 'DEBIT' THEN componente.amount ELSE -componente.amount END)::text AS net
       FROM accounting_event_components componente
       JOIN accounting_events evento
         ON evento.tenant_id = componente.tenant_id AND evento.id = componente.event_id
      WHERE componente.tenant_id = $1 AND componente.loan_id = $2
        AND evento.status IN ('PENDING', 'UNMAPPED', 'READY', 'POSTED')
      GROUP BY componente.component, componente.role_code`,
    [tenantId, loanId]
  );
  const byRole = new Map<string, bigint>();
  const byComponent = new Map<string, bigint>();
  for (const row of result.rows) {
    const net = moneyToMinor(row.net);
    byRole.set(row.roleCode, (byRole.get(row.roleCode) ?? 0n) + net);
    byComponent.set(row.component, (byComponent.get(row.component) ?? 0n) + net);
  }
  const component = (name: string) => byComponent.get(name) ?? 0n;
  const feeRecognitionByComponent = new Map<string, bigint>();
  for (const name of [
    'FEE_RECOGNIZED_INCOME', 'FEE_RECOGNIZED_DEFERRED', 'FEE_RECOGNIZED_PASS_THROUGH',
    'FEE_RECOGNIZED_TAX', 'FEE_RECOGNIZED_COST_RECOVERY'
  ]) {
    feeRecognitionByComponent.set(name, -component(name));
  }
  // Lo que salió de un saldo acreedor es su saldo más lo que se reconoció en él
  // (la misma cuenta que hace la base en `loan_accounting_kind_position_140`).
  const deferredRecognized = -component('FEE_RECOGNIZED_DEFERRED');
  const capitalizationRecognized = -component('CAPITALIZATION');
  return {
    interest: byRole.get('INTEREST_RECEIVABLE') ?? 0n,
    lateFee: byRole.get('LATE_FEE_RECEIVABLE') ?? 0n,
    fee: byRole.get('LOAN_FEE_RECEIVABLE') ?? 0n,
    allowance: -(byRole.get('CREDIT_LOSS_ALLOWANCE') ?? 0n),
    deferredRecognized,
    deferredAmortized: (byRole.get('LOAN_FEE_DEFERRED_INCOME') ?? 0n) + deferredRecognized,
    capitalizationRecognized,
    capitalizationRealized: (byRole.get('WORKOUT_CAPITALIZATION') ?? 0n) + capitalizationRecognized,
    feeRecognitionByComponent
  };
}

/** La misma posición que la base usa para verificar un ajuste. */
export async function kindPosition(client: PoolClient, tenantId: string, loanId: string, kind: AdjustmentKind) {
  const result = await client.query(
    `SELECT loan_accounting_kind_position_140($1, $2, $3)::text AS position`,
    [tenantId, loanId, kind]
  );
  return moneyToMinor(result.rows[0].position);
}

export async function insertAdjustment(
  client: PoolClient,
  input: {
    tenantId: string;
    loanId: string;
    kind: AdjustmentKind;
    operationalDate: string;
    positionBefore: string;
    target: string;
    amount: string;
    trigger: AdjustmentTrigger;
    runKey: string;
    detail: Record<string, unknown>;
    actorId: string;
  }
) {
  const result = await client.query(
    `INSERT INTO loan_accounting_adjustments (
       tenant_id, loan_id, kind, operational_date, position_before, target, amount,
       trigger_type, run_key, detail, created_by
     ) VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10::jsonb,$11)
     ON CONFLICT (tenant_id, loan_id, kind, run_key) DO NOTHING
     RETURNING id`,
    [
      input.tenantId, input.loanId, input.kind, input.operationalDate, input.positionBefore,
      input.target, input.amount, input.trigger, input.runKey, JSON.stringify(input.detail), input.actorId
    ]
  );
  return result.rows[0] as { id: string } | undefined;
}

export async function adjustments(client: PoolClient, tenantId: string, loanId: string) {
  const result = await client.query(
    `SELECT ajuste.id, ajuste.kind, ajuste.operational_date::text AS "operationalDate",
            ajuste.position_before::text AS "positionBefore", ajuste.target::text AS target,
            ajuste.amount::text AS amount, ajuste.trigger_type AS "trigger", ajuste.run_key AS "runKey",
            ajuste.detail, ajuste.created_at AS "createdAt",
            evento.id AS "eventId", evento.status AS "eventStatus",
            evento.journal_entry_id AS "journalEntryId", asiento.entry_number::text AS "entryNumber"
       FROM loan_accounting_adjustments ajuste
       LEFT JOIN accounting_events evento
         ON evento.tenant_id = ajuste.tenant_id AND evento.source_type = 'loan_accounting_adjustment'
        AND evento.source_id = ajuste.id AND evento.reversal_of_event_id IS NULL
       LEFT JOIN accounting_journal_entries asiento
         ON asiento.tenant_id = evento.tenant_id AND asiento.id = evento.journal_entry_id
      WHERE ajuste.tenant_id = $1 AND ajuste.loan_id = $2
      ORDER BY ajuste.created_at DESC, ajuste.kind
      LIMIT 500`,
    [tenantId, loanId]
  );
  return result.rows;
}

// --- Lotes -------------------------------------------------------------------

/**
 * Los préstamos que un lote tiene que mirar: los que están en libros y los
 * que, sin estarlo ya, conservan alguna posición que deshacer (un préstamo
 * pagado con mora reconocida, uno sustituido por un workout).
 */
export async function loansForBatch(client: PoolClient, tenantId: string, kind: 'ACCRUAL' | 'PROVISION') {
  const result = await client.query(
    `SELECT prestamo.id
       FROM loans prestamo
      WHERE prestamo.tenant_id = $1
        AND NOT loan_is_charged_off_140(prestamo.tenant_id, prestamo.id)
        AND (
          prestamo.status IN ('DISBURSED', 'ACTIVE', 'DEFAULTED')
          OR EXISTS (
            SELECT 1 FROM accounting_event_components componente
              JOIN accounting_events evento
                ON evento.tenant_id = componente.tenant_id AND evento.id = componente.event_id
             WHERE componente.tenant_id = prestamo.tenant_id AND componente.loan_id = prestamo.id
               AND evento.status IN ('PENDING', 'UNMAPPED', 'READY', 'POSTED')
               AND componente.role_code = ANY($2::text[])
             GROUP BY componente.role_code
            HAVING sum(CASE WHEN componente.direction = 'DEBIT' THEN componente.amount ELSE -componente.amount END) <> 0
          )
        )
      ORDER BY prestamo.id`,
    [
      tenantId,
      kind === 'PROVISION'
        ? ['CREDIT_LOSS_ALLOWANCE']
        : ['INTEREST_RECEIVABLE', 'LATE_FEE_RECEIVABLE', 'LOAN_FEE_RECEIVABLE', 'LOAN_FEE_DEFERRED_INCOME', 'WORKOUT_CAPITALIZATION']
    ]
  );
  return result.rows.map((row) => row.id as string);
}

export async function enqueueRun(
  client: PoolClient,
  input: { tenantId: string; actorId: string; kind: 'ACCRUAL' | 'PROVISION'; operationalDate: string; runId: string }
) {
  const result = await client.query(
    `INSERT INTO background_jobs (tenant_id, job_type, payload, idempotency_key, requested_by, max_attempts)
     VALUES ($1, 'LOAN_ACCOUNTING_RUN', $2::jsonb, $3, $4, 1)
     ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
     RETURNING id, status, created_at AS "createdAt"`,
    [
      input.tenantId,
      JSON.stringify({ kind: input.kind, operationalDate: input.operationalDate, runId: input.runId, actorId: input.actorId }),
      `loan-accounting:${input.kind}:${input.operationalDate}:${input.runId}`,
      input.actorId
    ]
  );
  return result.rows[0];
}

export async function runs(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT trabajo.id, trabajo.status, trabajo.payload, trabajo.result, trabajo.last_error AS "lastError",
            trabajo.created_at AS "createdAt", trabajo.finished_at AS "finishedAt",
            autor.name AS "requestedBy"
       FROM background_jobs trabajo
       LEFT JOIN users autor ON autor.id = trabajo.requested_by
      WHERE trabajo.tenant_id = $1 AND trabajo.job_type = 'LOAN_ACCOUNTING_RUN'
      ORDER BY trabajo.created_at DESC
      LIMIT 30`,
    [tenantId]
  );
  return result.rows;
}

// --- Castigos --------------------------------------------------------------

const CHARGE_OFF_COLUMNS = `
  castigo.id, castigo.loan_id AS "loanId", prestamo.loan_number AS "loanNumber",
  prestamo.currency, castigo.status, castigo.request_reason AS "requestReason",
  castigo.requested_by AS "requestedByUserId", solicitante.name AS "requestedBy",
  castigo.requested_at AS "requestedAt", castigo.decided_by AS "decidedByUserId",
  decisor.name AS "decidedBy", castigo.decided_at AS "decidedAt",
  castigo.decision_reason AS "decisionReason", castigo.operational_date::text AS "operationalDate",
  castigo.principal_amount::text AS "principalAmount", castigo.interest_amount::text AS "interestAmount",
  castigo.late_fee_amount::text AS "lateFeeAmount", castigo.fee_amount::text AS "feeAmount",
  castigo.deferred_fee_amount::text AS "deferredFeeAmount",
  castigo.capitalization_amount::text AS "capitalizationAmount",
  castigo.allowance_used::text AS "allowanceUsed", castigo.loss_amount::text AS "lossAmount",
  castigo.event_id AS "eventId", evento.journal_entry_id AS "journalEntryId",
  asiento.entry_number::text AS "entryNumber", evento.status AS "eventStatus"`;

const CHARGE_OFF_JOINS = `
  FROM loan_charge_offs castigo
  JOIN loans prestamo ON prestamo.tenant_id = castigo.tenant_id AND prestamo.id = castigo.loan_id
  JOIN users solicitante ON solicitante.id = castigo.requested_by
  LEFT JOIN users decisor ON decisor.id = castigo.decided_by
  LEFT JOIN accounting_events evento ON evento.tenant_id = castigo.tenant_id AND evento.id = castigo.event_id
  LEFT JOIN accounting_journal_entries asiento
    ON asiento.tenant_id = evento.tenant_id AND asiento.id = evento.journal_entry_id`;

export async function chargeOffs(
  client: PoolClient,
  input: { tenantId: string; status?: string; loanId?: string }
) {
  const result = await client.query(
    `SELECT ${CHARGE_OFF_COLUMNS} ${CHARGE_OFF_JOINS}
      WHERE castigo.tenant_id = $1
        AND ($2::varchar IS NULL OR castigo.status = $2)
        AND ($3::uuid IS NULL OR castigo.loan_id = $3)
      ORDER BY castigo.requested_at DESC
      LIMIT 500`,
    [input.tenantId, input.status ?? null, input.loanId ?? null]
  );
  return result.rows;
}

export async function chargeOffById(client: PoolClient, tenantId: string, chargeOffId: string, lock = false) {
  if (lock) {
    await client.query(`SELECT id FROM loan_charge_offs WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, chargeOffId]);
  }
  const result = await client.query(
    `SELECT ${CHARGE_OFF_COLUMNS} ${CHARGE_OFF_JOINS} WHERE castigo.tenant_id = $1 AND castigo.id = $2`,
    [tenantId, chargeOffId]
  );
  return result.rows[0];
}

export async function insertChargeOffRequest(
  client: PoolClient,
  input: { tenantId: string; loanId: string; reason: string; actorId: string }
) {
  const result = await client.query(
    `INSERT INTO loan_charge_offs (tenant_id, loan_id, request_reason, requested_by)
     VALUES ($1,$2,$3,$4) RETURNING id`,
    [input.tenantId, input.loanId, input.reason, input.actorId]
  );
  return result.rows[0].id as string;
}

export async function applyChargeOff(
  client: PoolClient,
  input: {
    tenantId: string; chargeOffId: string; actorId: string; reason: string; operationalDate: string;
    principal: string; interest: string; lateFee: string; fee: string; deferredFee: string;
    capitalization: string; allowanceUsed: string; loss: string; eventId: string;
  }
) {
  await client.query(
    `UPDATE loan_charge_offs
        SET status = 'APPLIED', decided_by = $3, decided_at = clock_timestamp(), decision_reason = $4,
            operational_date = $5::date, principal_amount = $6, interest_amount = $7, late_fee_amount = $8,
            fee_amount = $9, deferred_fee_amount = $10, capitalization_amount = $11,
            allowance_used = $12, loss_amount = $13, event_id = $14
      WHERE tenant_id = $1 AND id = $2`,
    [
      input.tenantId, input.chargeOffId, input.actorId, input.reason, input.operationalDate,
      input.principal, input.interest, input.lateFee, input.fee, input.deferredFee,
      input.capitalization, input.allowanceUsed, input.loss, input.eventId
    ]
  );
}

export async function rejectChargeOff(
  client: PoolClient,
  input: { tenantId: string; chargeOffId: string; actorId: string; reason: string }
) {
  await client.query(
    `UPDATE loan_charge_offs
        SET status = 'REJECTED', decided_by = $3, decided_at = CURRENT_TIMESTAMP, decision_reason = $4
      WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.chargeOffId, input.actorId, input.reason]
  );
}

// --- Conciliación cartera ↔ mayor ------------------------------------------

/** Cuentas que representan o representaron cada rol (vigentes o retiradas). */
export async function roleAccounts(client: PoolClient, tenantId: string, currency: string) {
  const result = await client.query(
    `SELECT DISTINCT role_code AS "roleCode", account_id AS "accountId"
       FROM accounting_account_roles
      WHERE tenant_id = $1 AND currency = $2
        AND role_code IN ('LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_RECEIVABLE', 'LATE_FEE_RECEIVABLE', 'LOAN_FEE_RECEIVABLE')`,
    [tenantId, currency]
  );
  const byRole = new Map<string, string[]>();
  for (const row of result.rows) {
    const list = byRole.get(row.roleCode) ?? [];
    list.push(row.accountId);
    byRole.set(row.roleCode, list);
  }
  return byRole;
}

/** Saldo del mayor por préstamo en las cuentas de un rol (y lo que no tiene préstamo). */
export async function ledgerByLoan(
  client: PoolClient,
  input: { tenantId: string; currency: string; accountIds: string[]; loanIds?: string[] | null }
) {
  if (!input.accountIds.length) return new Map<string | null, bigint>();
  const result = await client.query(
    `SELECT linea.loan_id AS "loanId",
            sum(CASE WHEN linea.direction = 'DEBIT' THEN linea.amount ELSE -linea.amount END)::text AS balance
       FROM accounting_journal_lines linea
       JOIN accounting_journal_entries asiento
         ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
      WHERE linea.tenant_id = $1 AND asiento.currency = $2 AND asiento.entry_kind = 'POSTING'
        AND linea.account_id = ANY($3::uuid[])
        AND ($4::uuid[] IS NULL OR linea.loan_id = ANY($4::uuid[]))
      GROUP BY linea.loan_id`,
    [input.tenantId, input.currency, input.accountIds, input.loanIds ?? null]
  );
  return new Map(result.rows.map((row) => [row.loanId as string | null, moneyToMinor(row.balance)]));
}

/** Posiciones de todos los préstamos en los roles de cartera devengada. */
export async function positionsByLoan(client: PoolClient, tenantId: string, loanIds: string[] | null) {
  const result = await client.query(
    `SELECT componente.loan_id AS "loanId", componente.role_code AS "roleCode",
            sum(CASE WHEN componente.direction = 'DEBIT' THEN componente.amount ELSE -componente.amount END)::text AS net,
            bool_or(evento.status <> 'POSTED') AS unposted
       FROM accounting_event_components componente
       JOIN accounting_events evento
         ON evento.tenant_id = componente.tenant_id AND evento.id = componente.event_id
      WHERE componente.tenant_id = $1 AND componente.loan_id IS NOT NULL
        AND ($2::uuid[] IS NULL OR componente.loan_id = ANY($2::uuid[]))
        AND componente.role_code IN ('INTEREST_RECEIVABLE', 'LATE_FEE_RECEIVABLE', 'LOAN_FEE_RECEIVABLE')
        AND evento.status IN ('PENDING', 'UNMAPPED', 'READY', 'POSTED')
      GROUP BY componente.loan_id, componente.role_code`,
    [tenantId, loanIds]
  );
  return result.rows.map((row) => ({
    loanId: row.loanId as string,
    roleCode: row.roleCode as string,
    net: moneyToMinor(row.net),
    unposted: Boolean(row.unposted)
  }));
}

/** Préstamos que la conciliación mira: en libros, castigados o con saldo en el mayor. */
export async function reconciliationLoans(client: PoolClient, tenantId: string, currency: string | null) {
  const result = await client.query(
    `SELECT prestamo.id FROM loans prestamo
      WHERE prestamo.tenant_id = $1 AND ($2::text IS NULL OR prestamo.currency = $2)
        AND (prestamo.status IN ('DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID', 'CANCELED')
             AND EXISTS (SELECT 1 FROM loan_disbursements d WHERE d.tenant_id = prestamo.tenant_id AND d.loan_id = prestamo.id))
      ORDER BY prestamo.loan_number`,
    [tenantId, currency]
  );
  return result.rows.map((row) => row.id as string);
}

/** Capital vivo operacional por préstamo: capital menos capital aplicado por cobros confirmados. */
export async function principalOutstandingByLoan(client: PoolClient, tenantId: string, loanIds: string[]) {
  const result = await client.query(
    `SELECT prestamo.id, prestamo.loan_number AS "loanNumber", prestamo.status::text AS status,
            prestamo.currency, prestamo.servicing_branch_id AS "branchId",
            loan_is_charged_off_140(prestamo.tenant_id, prestamo.id) AS "chargedOff",
            CASE WHEN prestamo.status IN ('DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID')
                 THEN prestamo.principal - coalesce((
                   SELECT sum(reparto.principal_amount) FROM payment_allocations reparto
                     JOIN payments pago ON pago.tenant_id = reparto.tenant_id AND pago.id = reparto.payment_id
                    WHERE pago.tenant_id = prestamo.tenant_id AND pago.loan_id = prestamo.id
                      AND pago.status = 'CONFIRMED'), 0)
                 ELSE 0 END::numeric(18,2)::text AS principal
       FROM loans prestamo
      WHERE prestamo.tenant_id = $1 AND prestamo.id = ANY($2::uuid[])`,
    [tenantId, loanIds]
  );
  return result.rows as Array<{
    id: string; loanNumber: string; status: string; currency: string; branchId: string;
    chargedOff: boolean; principal: string;
  }>;
}

/** Líneas del mayor de un préstamo en las cuentas de cartera, para bajar al asiento. */
export async function loanLedgerLines(
  client: PoolClient,
  input: { tenantId: string; loanId: string; accountIds: string[] }
) {
  if (!input.accountIds.length) return [];
  const result = await client.query(
    `SELECT linea.id AS "lineId", asiento.id AS "entryId", asiento.entry_number::text AS "entryNumber",
            asiento.operational_date::text AS "accountingDate", asiento.operation_type AS "operationType",
            asiento.entry_type AS "entryType", asiento.status AS "entryStatus", asiento.description,
            cuenta.id AS "accountId", cuenta.code AS "accountCode", cuenta.name AS "accountName",
            linea.debit::text AS debit, linea.credit::text AS credit
       FROM accounting_journal_lines linea
       JOIN accounting_journal_entries asiento
         ON asiento.tenant_id = linea.tenant_id AND asiento.id = linea.entry_id
       JOIN accounting_chart_of_accounts cuenta
         ON cuenta.tenant_id = linea.tenant_id AND cuenta.id = linea.account_id
      WHERE linea.tenant_id = $1 AND linea.loan_id = $2 AND linea.account_id = ANY($3::uuid[])
      ORDER BY asiento.operational_date, asiento.entry_number, linea.id`,
    [input.tenantId, input.loanId, input.accountIds]
  );
  return result.rows;
}

/** Hechos del préstamo que todavía no llegaron al mayor. */
export async function loanUnpostedEvents(client: PoolClient, tenantId: string, loanId: string) {
  const result = await client.query(
    `SELECT evento.id, evento.operation_type AS "operationType", evento.status,
            evento.business_date::text AS "businessDate", evento.amount::text AS amount,
            evento.source_type AS "sourceType", evento.source_id AS "sourceId"
       FROM accounting_events evento
      WHERE evento.tenant_id = $1
        AND evento.status IN ('PENDING', 'UNMAPPED', 'READY')
        AND EXISTS (
          SELECT 1 FROM accounting_event_components componente
           WHERE componente.tenant_id = evento.tenant_id AND componente.event_id = evento.id
             AND componente.loan_id = $2
        )
      ORDER BY evento.business_date, evento.created_at`,
    [tenantId, loanId]
  );
  return result.rows;
}
