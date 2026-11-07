import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { runWithBranchContext } from '../../core/database/branch-request-context.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { operationalDate as tenantOperationalDate } from '../cash/cash.repository.js';
import {
  annotateLateFees,
  lateFeeTermsFromLoan,
  settledLateFeeByInstallment,
  annotatedInstallmentsByLoan
} from '../loans/late-fee.repository.js';
import { recordAllocatedAccountingEvent } from './accounting-ledger.service.js';
import * as accounting from './accounting.repository.js';
import type { AccountingComponent, AccountingOperationType } from './accounting.repository.js';
import * as repository from './loan-accounting.repository.js';
import type { AdjustmentKind, AdjustmentTrigger, LoanAccountingSnapshot, LoanPositions } from './loan-accounting.repository.js';
import {
  FEE_TREATMENT_COMPONENT,
  daysPastDue,
  effectiveInterestFraction,
  feeReceivableTarget,
  fractionOf,
  installmentChargesMinor,
  interestReceivableTarget,
  percentOfMinor,
  provisionRate,
  splitByWeights,
  type FeeRecognitionComponent,
  type LoanAccountingPolicy
} from './loan-accounting.logic.js';
import {
  chargeOffDecisionSchema,
  chargeOffListSchema,
  chargeOffRequestSchema,
  creditLossPolicySchema,
  loanAccountingRunSchema,
  loanPolicySchema,
  portfolioReconciliationLoansSchema,
  portfolioReconciliationSchema
} from './accounting.schemas.js';

/**
 * Motor contable de cartera (140).
 *
 * Préstamos, cuotas y pagos siguen siendo el subledger: dicen lo que el
 * cliente debe y cuándo lo pagó. Este motor solo traduce ese estado al mayor:
 * compara lo que la política de la empresa manda reconocer a una fecha con lo
 * que el mayor ya reconoció para el préstamo (su posición, derivada de los
 * componentes de sus hechos) y asienta la diferencia, con el préstamo como
 * dimensión, idempotencia por ejecución y la verificación de la base.
 *
 *   Devengo de interés   DR Intereses por cobrar    CR Ingresos por intereses
 *   Devengo de mora      DR Mora por cobrar         CR Ingresos por mora
 *   Cargos               DR Cargos por cobrar       CR según su tratamiento
 *   Amortización         DR Comisiones diferidas    CR Ingresos por intereses
 *   Capitalizado         DR Capitalizado por realizar CR Ingresos por intereses
 *   Provisión            DR Gasto por provisión     CR Provisión
 *
 * Una diferencia negativa (una condonación, un reverso, una reestructuración)
 * se asienta con los lados invertidos: nunca se edita un asiento anterior.
 */

function controlled(status: number, code: string, message: string, details?: Record<string, unknown>) {
  return { status, code, message, ...(details ? { details } : {}) };
}

const ON_BOOK_STATUSES = new Set(['DISBURSED', 'ACTIVE', 'DEFAULTED', 'PAID']);
const CLOSED_STATUSES = new Set(['PAID', 'CANCELED']);

const KIND_OPERATION: Record<AdjustmentKind, AccountingOperationType> = {
  INTEREST_ACCRUAL: 'LOAN_INTEREST_ACCRUAL',
  LATE_FEE_ACCRUAL: 'LOAN_LATE_FEE_ACCRUAL',
  FEE_RECOGNITION: 'LOAN_FEE_RECOGNITION',
  FEE_AMORTIZATION: 'LOAN_FEE_AMORTIZATION',
  CAPITALIZATION_REALIZATION: 'LOAN_CAPITALIZATION_REALIZATION',
  CREDIT_LOSS_PROVISION: 'LOAN_CREDIT_LOSS_PROVISION'
};

const KIND_LABEL: Record<AdjustmentKind, string> = {
  INTEREST_ACCRUAL: 'Devengo de interés',
  LATE_FEE_ACCRUAL: 'Devengo de mora',
  FEE_RECOGNITION: 'Reconocimiento de cargos',
  FEE_AMORTIZATION: 'Amortización de comisiones diferidas',
  CAPITALIZATION_REALIZATION: 'Realización de lo capitalizado',
  CREDIT_LOSS_PROVISION: 'Provisión para pérdidas de crédito'
};

/** El lado contrario, para asentar una diferencia negativa. */
const flip = (direction: 'DEBIT' | 'CREDIT') => (direction === 'DEBIT' ? 'CREDIT' : 'DEBIT');

type Component = {
  component: AccountingComponent;
  amount: string;
  branchId?: string | null;
  loanId?: string | null;
  direction?: 'DEBIT' | 'CREDIT';
};

/** Un par recíproco: el primero con su lado natural si la diferencia es positiva. */
function pair(
  delta: bigint,
  loanId: string,
  branchId: string,
  debit: AccountingComponent,
  credit: AccountingComponent
): Component[] {
  const amount = minorToMoneyText(delta < 0n ? -delta : delta);
  const positive = delta > 0n;
  return [
    { component: debit, amount, loanId, branchId, direction: positive ? 'DEBIT' : 'CREDIT' },
    { component: credit, amount, loanId, branchId, direction: positive ? 'CREDIT' : 'DEBIT' }
  ];
}

// --- Objetivos del subledger ---------------------------------------------------

interface LoanTargets {
  onBook: boolean;
  dpd: number;
  suspended: boolean;
  interest: bigint;
  lateFee: bigint;
  fee: bigint;
  principalOutstanding: bigint;
}

async function lateFeeOutstanding(
  client: PoolClient,
  tenantId: string,
  snapshot: LoanAccountingSnapshot,
  asOf: string
): Promise<bigint> {
  const annotated = annotateLateFees(
    snapshot.installments.map((installment) => ({
      id: installment.id,
      installmentNumber: installment.installmentNumber,
      dueDate: installment.dueDate,
      totalAmount: minorToMoneyText(installment.totalMinor),
      paidAmount: minorToMoneyText(installment.paidMinor)
    })),
    {
      terms: lateFeeTermsFromLoan({
        productSnapshot: snapshot.productSnapshot,
        interestRateDayCount: snapshot.interestRateDayCount
      }),
      operationalDate: asOf,
      settled: await settledLateFeeByInstallment(client, tenantId, snapshot.id)
    }
  );
  return annotated.reduce((total, installment) => total + installment.lateFeeDueMinor, 0n);
}

function computeTargets(
  snapshot: LoanAccountingSnapshot,
  policy: LoanAccountingPolicy,
  positions: Pick<LoanPositions, 'interest' | 'lateFee'>,
  asOf: string,
  lateFeeDue: bigint
): LoanTargets {
  const onBook = ON_BOOK_STATUSES.has(snapshot.status);
  const accrual = onBook && policy.recognitionBasis === 'ACCRUAL';
  const dpd = onBook ? daysPastDue(snapshot.installments, asOf) : 0;
  const suspended = accrual && policy.accrualSuspensionDays !== null && dpd > policy.accrualSuspensionDays;
  let interest = accrual
    ? interestReceivableTarget({
      installments: snapshot.installments,
      startDate: snapshot.startDate,
      asOf,
      method: policy.interestAccrualMethod
    })
    : 0n;
  let lateFee = accrual ? lateFeeDue : 0n;
  // Suspendido: deja de reconocer más, pero lo que se cobra o condona baja igual.
  if (suspended) {
    if (interest > positions.interest) interest = positions.interest;
    if (lateFee > positions.lateFee) lateFee = positions.lateFee;
  }
  const principalOutstanding = onBook ? snapshot.principalMinor - snapshot.principalPaidMinor : 0n;
  return {
    onBook,
    dpd,
    suspended,
    interest,
    lateFee,
    fee: accrual ? feeReceivableTarget(snapshot.installments) : 0n,
    principalOutstanding: principalOutstanding > 0n ? principalOutstanding : 0n
  };
}

/** Fracción de las comisiones diferidas reconocida a la fecha (interés efectivo). */
function deferredFraction(snapshot: LoanAccountingSnapshot, deferredBase: bigint, asOf: string): number {
  if (CLOSED_STATUSES.has(snapshot.status)) return 1;
  if (!ON_BOOK_STATUSES.has(snapshot.status) || !snapshot.startDate) return 0;
  const totalCharges = snapshot.installments.reduce((total, installment) => total + installmentChargesMinor(installment), 0n);
  return effectiveInterestFraction({
    principalMinor: snapshot.principalMinor,
    startDate: snapshot.startDate,
    asOf,
    flows: snapshot.installments.map((installment) => ({
      dueDate: installment.dueDate,
      amountMinor: installment.principalMinor + installment.interestMinor
        + (totalCharges > 0n ? (installmentChargesMinor(installment) * deferredBase) / totalCharges : 0n)
    }))
  });
}

/** Lo capitalizado se realiza a medida que el préstamo cobra su capital. */
function capitalizationFraction(snapshot: LoanAccountingSnapshot): number {
  if (CLOSED_STATUSES.has(snapshot.status)) return 1;
  if (snapshot.principalMinor <= 0n) return 1;
  return Math.min(1, Number(snapshot.principalPaidMinor) / Number(snapshot.principalMinor));
}

// --- Asentar un ajuste --------------------------------------------------------

async function postAdjustment(
  client: PoolClient,
  input: {
    tenantId: string;
    snapshot: LoanAccountingSnapshot;
    kind: AdjustmentKind;
    positionBefore: bigint;
    target: bigint;
    trigger: AdjustmentTrigger;
    runKey: string;
    operationalDate: string;
    actorId: string;
    components: Component[];
    detail?: Record<string, unknown>;
  }
) {
  const delta = input.target - input.positionBefore;
  if (delta === 0n) return null;
  const adjustment = await repository.insertAdjustment(client, {
    tenantId: input.tenantId,
    loanId: input.snapshot.id,
    kind: input.kind,
    operationalDate: input.operationalDate,
    positionBefore: minorToMoneyText(input.positionBefore),
    target: minorToMoneyText(input.target),
    amount: minorToMoneyText(delta),
    trigger: input.trigger,
    runKey: input.runKey,
    detail: input.detail ?? {},
    actorId: input.actorId
  });
  // La misma ejecución ya lo asentó: un reintento no duplica.
  if (!adjustment) return null;
  const amount = minorToMoneyText(delta < 0n ? -delta : delta);
  const event = await recordAllocatedAccountingEvent(client, {
    tenantId: input.tenantId,
    operationType: KIND_OPERATION[input.kind],
    controlRole: null,
    sourceType: 'loan_accounting_adjustment',
    sourceId: adjustment.id,
    branchId: input.snapshot.servicingBranchId,
    currency: input.snapshot.currency,
    amount,
    operationalDate: input.operationalDate,
    description: `${KIND_LABEL[input.kind]} ${delta < 0n ? '(reducción) ' : ''}del préstamo ${input.snapshot.loanNumber}.`,
    actorId: input.actorId,
    components: input.components
  });
  return { adjustmentId: adjustment.id, kind: input.kind, amount: minorToMoneyText(delta), eventId: event.eventId };
}

export interface SyncLoanInput {
  tenantId: string;
  loanId: string;
  actorId: string;
  trigger: AdjustmentTrigger;
  runKey: string;
  operationalDate?: string;
}

export type SyncLoanResult = {
  loanId: string;
  skipped?: 'NOT_FOUND' | 'CHARGED_OFF';
  adjustments: Array<{ adjustmentId: string; kind: AdjustmentKind; amount: string; eventId: string }>;
};

/**
 * Lleva la posición contable de un préstamo a lo que su subledger dice hoy:
 * interés y mora devengados, cargos reconocidos, comisiones diferidas
 * amortizadas y capitalizado realizado. Se llama dentro de la transacción del
 * hecho de negocio (cobro, anulación, desembolso, condonación, workout,
 * cambio de tasa) o desde un lote; toma la fila del préstamo, así que dos
 * llamadas concurrentes se ordenan y la segunda no encuentra nada que hacer.
 * La provisión no se toca aquí: es una estimación periódica.
 */
export async function syncLoanAccounting(client: PoolClient, input: SyncLoanInput): Promise<SyncLoanResult> {
  const snapshot = await repository.loanSnapshot(client, input.tenantId, input.loanId, true);
  if (!snapshot) return { loanId: input.loanId, skipped: 'NOT_FOUND', adjustments: [] };
  if (snapshot.chargedOff) return { loanId: input.loanId, skipped: 'CHARGED_OFF', adjustments: [] };
  const asOf = input.operationalDate ?? await tenantOperationalDate(client, input.tenantId);
  const policy = await repository.loanPolicy(client, input.tenantId);
  const positions = await repository.loanPositions(client, input.tenantId, input.loanId);
  const lateFeeDue = ON_BOOK_STATUSES.has(snapshot.status)
    ? await lateFeeOutstanding(client, input.tenantId, snapshot, asOf)
    : 0n;
  const targets = computeTargets(snapshot, policy, positions, asOf, lateFeeDue);
  const branchId = snapshot.servicingBranchId;
  const common = {
    tenantId: input.tenantId,
    snapshot,
    trigger: input.trigger,
    runKey: input.runKey,
    operationalDate: asOf,
    actorId: input.actorId
  };
  const posted: SyncLoanResult['adjustments'] = [];
  const keep = (result: Awaited<ReturnType<typeof postAdjustment>>) => {
    if (result) posted.push(result);
  };

  keep(await postAdjustment(client, {
    ...common,
    kind: 'INTEREST_ACCRUAL',
    positionBefore: positions.interest,
    target: targets.interest,
    components: pair(targets.interest - positions.interest, snapshot.id, branchId, 'INTEREST_ACCRUED', 'INTEREST_ACCRUED_INCOME'),
    detail: { method: policy.interestAccrualMethod, basis: policy.recognitionBasis, dpd: targets.dpd, suspended: targets.suspended }
  }));
  keep(await postAdjustment(client, {
    ...common,
    kind: 'LATE_FEE_ACCRUAL',
    positionBefore: positions.lateFee,
    target: targets.lateFee,
    components: pair(targets.lateFee - positions.lateFee, snapshot.id, branchId, 'LATE_FEE_ACCRUED', 'LATE_FEE_ACCRUED_INCOME'),
    detail: { basis: policy.recognitionBasis, dpd: targets.dpd, suspended: targets.suspended }
  }));

  /*
   * Cargos. Una diferencia positiva se reconoce según el tratamiento de cada
   * clase de cargo del préstamo; una negativa deshace en la misma proporción
   * en que se reconoció. La amortización de lo diferido se ordena para que la
   * base nunca vea comisiones diferidas negativas: al reconocer, primero se
   * reconoce y luego se amortiza; al deshacer, primero se desamortiza.
   */
  const feeDelta = targets.fee - positions.fee;
  let feeSplit = new Map<FeeRecognitionComponent, bigint>();
  if (feeDelta > 0n) {
    const weights = new Map<FeeRecognitionComponent, bigint>();
    for (const charge of snapshot.charges) {
      const component = FEE_TREATMENT_COMPONENT[policy.feeTreatments[charge.category]];
      weights.set(component, (weights.get(component) ?? 0n) + charge.amountMinor);
    }
    if (![...weights.values()].some((weight) => weight > 0n)) weights.set('FEE_RECOGNIZED_INCOME', 1n);
    feeSplit = splitByWeights(feeDelta, [...weights.entries()].map(([key, weight]) => ({ key, weight })));
  } else if (feeDelta < 0n) {
    const weights = [...positions.feeRecognitionByComponent.entries()]
      .map(([key, weight]) => ({ key: key as FeeRecognitionComponent, weight }))
      .filter((item) => item.weight > 0n);
    feeSplit = splitByWeights(feeDelta, weights.length ? weights : [{ key: 'FEE_RECOGNIZED_INCOME', weight: 1n }]);
  }
  const deferredDelta = feeSplit.get('FEE_RECOGNIZED_DEFERRED') ?? 0n;
  const deferredBase = positions.deferredRecognized + deferredDelta;
  const feeComponents: Component[] = feeDelta === 0n ? [] : [
    {
      component: 'FEE_RECOGNIZED', amount: minorToMoneyText(feeDelta < 0n ? -feeDelta : feeDelta),
      loanId: snapshot.id, branchId, direction: feeDelta > 0n ? 'DEBIT' : 'CREDIT'
    },
    ...[...feeSplit.entries()].map(([component, amount]) => ({
      component: component as AccountingComponent,
      amount: minorToMoneyText(amount < 0n ? -amount : amount),
      loanId: snapshot.id,
      branchId,
      direction: (amount > 0n ? 'CREDIT' : 'DEBIT') as 'DEBIT' | 'CREDIT'
    }))
  ];
  const recognizeFees = async () => keep(await postAdjustment(client, {
    ...common,
    kind: 'FEE_RECOGNITION',
    positionBefore: positions.fee,
    target: targets.fee,
    components: feeComponents,
    detail: { split: Object.fromEntries([...feeSplit.entries()].map(([key, value]) => [key, minorToMoneyText(value)])) }
  }));
  const amortizationTarget = deferredBase > 0n ? fractionOf(deferredBase, deferredFraction(snapshot, deferredBase, asOf)) : 0n;
  const amortize = async () => keep(await postAdjustment(client, {
    ...common,
    kind: 'FEE_AMORTIZATION',
    positionBefore: positions.deferredAmortized,
    target: amortizationTarget,
    components: pair(amortizationTarget - positions.deferredAmortized, snapshot.id, branchId, 'FEE_AMORTIZED_DEFERRED', 'FEE_AMORTIZED_INCOME'),
    detail: { deferredBase: minorToMoneyText(deferredBase) }
  }));
  if (deferredDelta < 0n) {
    await amortize();
    await recognizeFees();
  } else {
    await recognizeFees();
    await amortize();
  }

  const realizationTarget = positions.capitalizationRecognized > 0n
    ? fractionOf(positions.capitalizationRecognized, capitalizationFraction(snapshot))
    : 0n;
  keep(await postAdjustment(client, {
    ...common,
    kind: 'CAPITALIZATION_REALIZATION',
    positionBefore: positions.capitalizationRealized,
    target: realizationTarget,
    components: pair(realizationTarget - positions.capitalizationRealized, snapshot.id, branchId, 'CAPITALIZATION_REALIZED', 'CAPITALIZATION_REALIZED_INCOME'),
    detail: { capitalized: minorToMoneyText(positions.capitalizationRecognized) }
  }));
  return { loanId: snapshot.id, adjustments: posted };
}

/**
 * Provisión de un préstamo según la política vigente: exposición por la tasa
 * del tramo de atraso. Lleva la provisión del mayor a ese objetivo (sube como
 * gasto, baja como liberación). Sin política publicada no hay provisión: la
 * base no impone tramos.
 */
async function provisionLoan(
  client: PoolClient,
  input: {
    tenantId: string; loanId: string; actorId: string; trigger: AdjustmentTrigger; runKey: string;
    operationalDate: string; policy: repository.CreditLossPolicy; capAt?: bigint;
  }
) {
  const snapshot = await repository.loanSnapshot(client, input.tenantId, input.loanId, true);
  if (!snapshot || snapshot.chargedOff) return null;
  const positions = await repository.loanPositions(client, input.tenantId, input.loanId);
  const onBook = ON_BOOK_STATUSES.has(snapshot.status);
  const dpd = onBook ? daysPastDue(snapshot.installments, input.operationalDate) : 0;
  let exposure = onBook ? snapshot.principalMinor - snapshot.principalPaidMinor : 0n;
  if (input.policy.exposureBase === 'PRINCIPAL_AND_ACCRUED') {
    exposure += positions.interest + positions.lateFee + positions.fee;
  }
  if (exposure < 0n) exposure = 0n;
  const rate = provisionRate(input.policy.buckets, dpd);
  let target = percentOfMinor(exposure, rate);
  if (input.capAt !== undefined && target > input.capAt) target = input.capAt;
  return postAdjustment(client, {
    tenantId: input.tenantId,
    snapshot,
    kind: 'CREDIT_LOSS_PROVISION',
    positionBefore: positions.allowance,
    target,
    trigger: input.trigger,
    runKey: input.runKey,
    operationalDate: input.operationalDate,
    actorId: input.actorId,
    components: pair(target - positions.allowance, snapshot.id, snapshot.servicingBranchId, 'PROVISION_EXPENSE', 'PROVISION_ALLOWANCE'),
    detail: {
      policyVersion: input.policy.version, exposureBase: input.policy.exposureBase,
      exposure: minorToMoneyText(exposure), dpd, ratePercent: rate
    }
  });
}

// --- Componentes de los hechos del dominio ---------------------------------------

/**
 * El reparto contable de un cobro. Lo que el cobro aplicó a interés, mora y
 * cargos liquida primero lo que el mayor tenía reconocido por cobrar del
 * préstamo; lo que nunca se reconoció (un cobro adelantado, una empresa con
 * base de efectivo) va a ingreso. El capital va siempre a cartera. Un
 * préstamo castigado solo recibe recuperaciones.
 */
export async function paymentAccountingComponents(
  client: PoolClient,
  input: {
    tenantId: string;
    loanId: string;
    loanBranchId: string;
    principal: string;
    interest: string;
    lateFee: string;
    charges: string;
    other: string;
  }
): Promise<Component[]> {
  const snapshot = await repository.loanSnapshot(client, input.tenantId, input.loanId, true);
  const loanId = input.loanId;
  const branchId = input.loanBranchId;
  const total = [input.principal, input.interest, input.lateFee, input.charges, input.other]
    .reduce((sum, value) => sum + moneyToMinor(value), 0n);
  if (snapshot?.chargedOff) {
    return [{ component: 'RECOVERY', amount: minorToMoneyText(total), loanId, branchId }];
  }
  const positions = await repository.loanPositions(client, input.tenantId, loanId);
  const split = (paid: string, recognized: bigint) => {
    const paidMinor = moneyToMinor(paid);
    const settled = paidMinor < recognized ? paidMinor : (recognized > 0n ? recognized : 0n);
    return { settled, rest: paidMinor - settled };
  };
  const interest = split(input.interest, positions.interest);
  const lateFee = split(input.lateFee, positions.lateFee);
  const charges = split(input.charges, positions.fee);
  const line = (component: AccountingComponent, amount: bigint): Component => ({
    component, amount: minorToMoneyText(amount), loanId, branchId
  });
  return [
    line('PRINCIPAL', moneyToMinor(input.principal)),
    line('INTEREST_SETTLED', interest.settled),
    line('INTEREST', interest.rest),
    line('LATE_FEE_SETTLED', lateFee.settled),
    line('LATE_FEE', lateFee.rest),
    line('FEE_SETTLED', charges.settled),
    line('CHARGES', charges.rest),
    line('OTHER', moneyToMinor(input.other))
  ];
}

/**
 * El reparto de una reestructuración o refinanciamiento. El capital vivo sale
 * del préstamo sustituido y el nuevo capital entra en el resultante. Si el
 * nuevo capital es mayor, la diferencia se cubre primero con lo que el mayor
 * ya tenía reconocido por cobrar del sustituido (interés, luego cargos) y lo
 * que nunca se reconoció queda como capitalizado por realizar: no se inventa
 * ingreso. Si es menor, la diferencia es condonación de capital; lo que el
 * sustituido tenía capitalizado sin realizar la absorbe primero (nunca fue
 * ingreso, así que tampoco es pérdida). Lo capitalizado que quede pasa al
 * resultante, que lo realizará al cobrar su capital.
 */
export async function workoutAccountingComponents(
  client: PoolClient,
  input: {
    tenantId: string;
    sourceLoanId: string;
    resultingLoanId: string;
    branchId: string;
    previousOutstanding: string;
    newPrincipal: string;
  }
): Promise<{ amount: string; components: Component[] }> {
  const previous = moneyToMinor(input.previousOutstanding);
  const next = moneyToMinor(input.newPrincipal);
  const delta = next - previous;
  const positions = await repository.loanPositions(client, input.tenantId, input.sourceLoanId);
  const unrealized = positions.capitalizationRecognized - positions.capitalizationRealized > 0n
    ? positions.capitalizationRecognized - positions.capitalizationRealized
    : 0n;
  const source = (component: AccountingComponent, amount: bigint): Component => ({
    component, amount: minorToMoneyText(amount), loanId: input.sourceLoanId, branchId: input.branchId
  });
  const resulting = (component: AccountingComponent, amount: bigint): Component => ({
    component, amount: minorToMoneyText(amount), loanId: input.resultingLoanId, branchId: input.branchId
  });
  const components: Component[] = [
    source('PRINCIPAL_DECREASE', previous),
    resulting('PRINCIPAL_INCREASE', next),
    source('CAPITALIZATION_TRANSFERRED', unrealized)
  ];
  let capitalizedOnResulting = unrealized;
  let debits = next + unrealized;
  if (delta > 0n) {
    let rest = delta;
    const fromInterest = rest < positions.interest ? rest : (positions.interest > 0n ? positions.interest : 0n);
    rest -= fromInterest;
    const fromFees = rest < positions.fee ? rest : (positions.fee > 0n ? positions.fee : 0n);
    rest -= fromFees;
    components.push(source('WORKOUT_INTEREST_CAPITALIZED', fromInterest), source('WORKOUT_FEE_CAPITALIZED', fromFees));
    capitalizedOnResulting += rest;
  } else if (delta < 0n) {
    const forgiven = -delta;
    const absorbed = forgiven < unrealized ? forgiven : unrealized;
    capitalizedOnResulting -= absorbed;
    components.push(source('WRITEDOWN', forgiven - absorbed));
    debits += forgiven - absorbed;
  }
  components.push(resulting('CAPITALIZATION', capitalizedOnResulting));
  return { amount: minorToMoneyText(debits), components };
}

export async function isChargedOff(client: PoolClient, tenantId: string, loanId: string) {
  const result = await client.query(`SELECT loan_is_charged_off_140($1, $2) AS "chargedOff"`, [tenantId, loanId]);
  return Boolean(result.rows[0]?.chargedOff);
}

// --- Políticas (HTTP) ----------------------------------------------------------

export async function getLoanPolicy(req: Request) {
  const auth = authOf(req);
  return accounting.accountingRepository.withTenant(auth.tenantId, async (client) => ({
    policy: await repository.loanPolicy(client, auth.tenantId),
    history: await repository.loanPolicyHistory(client, auth.tenantId),
    creditLoss: await repository.creditLossPolicy(client, auth.tenantId)
  }));
}

export async function putLoanPolicy(req: Request) {
  const auth = authOf(req);
  const data = loanPolicySchema.parse(req.body);
  return accounting.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const published = await repository.publishLoanPolicy(client, {
      tenantId: auth.tenantId,
      actorId: auth.userId,
      recognitionBasis: data.recognitionBasis,
      interestAccrualMethod: data.interestAccrualMethod,
      accrualSuspensionDays: data.accrualSuspensionDays ?? null,
      feeTreatments: data.feeTreatments,
      changeReason: data.changeReason
    });
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_LOAN_POLICY_PUBLISHED',
      'accounting-loan-policy', published.id,
      { version: published.version, ...data }
    );
    return { ...published, policy: await repository.loanPolicy(client, auth.tenantId) };
  });
}

export async function putCreditLossPolicy(req: Request) {
  const auth = authOf(req);
  const data = creditLossPolicySchema.parse(req.body);
  return accounting.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const published = await repository.publishCreditLossPolicy(client, {
      tenantId: auth.tenantId,
      actorId: auth.userId,
      exposureBase: data.exposureBase,
      buckets: data.buckets,
      changeReason: data.changeReason
    });
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_CREDIT_LOSS_POLICY_PUBLISHED',
      'accounting-credit-loss-policy', published.id,
      { version: published.version, ...data }
    );
    return { ...published, policy: await repository.creditLossPolicy(client, auth.tenantId) };
  });
}

// --- Lotes -------------------------------------------------------------------------

export interface LoanAccountingRunInput {
  tenantId: string;
  actorId: string;
  kind: 'ACCRUAL' | 'PROVISION';
  runId: string;
  operationalDate?: string;
}

/**
 * Recorre la cartera de una empresa, un préstamo por transacción: un préstamo
 * que falla (un período cerrado, una cuenta inactiva) no deshace a los demás
 * y queda contado. Repetir el lote con el mismo `runId` no asienta nada dos
 * veces; con otro, solo asienta lo que cambió desde entonces.
 */
export async function runLoanAccountingBatch(input: LoanAccountingRunInput) {
  const withTenant = <T>(work: (client: PoolClient) => Promise<T>) => runWithBranchContext(
    { mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] },
    () => accounting.accountingRepository.withTenant(input.tenantId, work)
  );
  const context = await withTenant(async (client) => ({
    loans: await repository.loansForBatch(client, input.tenantId, input.kind),
    date: input.operationalDate ?? await tenantOperationalDate(client, input.tenantId),
    creditLoss: input.kind === 'PROVISION' ? await repository.creditLossPolicy(client, input.tenantId) : null
  }));
  if (input.kind === 'PROVISION' && !context.creditLoss) {
    throw controlled(409, 'ACCOUNTING_CREDIT_LOSS_POLICY_REQUIRED', 'Publica la política de provisión antes de provisionar.');
  }
  const summary = { kind: input.kind, runId: input.runId, operationalDate: context.date, loans: context.loans.length, adjusted: 0, adjustments: 0, failed: 0, failures: [] as Array<{ loanId: string; error: string }> };
  const runKey = `batch:${input.runId}`;
  for (const loanId of context.loans) {
    try {
      const adjusted = await withTenant(async (client) => {
        if (input.kind === 'PROVISION') {
          const result = await provisionLoan(client, {
            tenantId: input.tenantId, loanId, actorId: input.actorId, trigger: 'PROVISION', runKey,
            operationalDate: context.date, policy: context.creditLoss!
          });
          return result ? 1 : 0;
        }
        const result = await syncLoanAccounting(client, {
          tenantId: input.tenantId, loanId, actorId: input.actorId, trigger: 'BATCH', runKey,
          operationalDate: context.date
        });
        return result.adjustments.length;
      });
      if (adjusted) {
        summary.adjusted += 1;
        summary.adjustments += adjusted;
      }
    } catch (error) {
      summary.failed += 1;
      if (summary.failures.length < 20) {
        summary.failures.push({ loanId, error: error instanceof Error ? error.message.slice(0, 200) : 'Error desconocido' });
      }
    }
  }
  await withTenant((client) => audit(
    client, input.tenantId, input.actorId,
    input.kind === 'PROVISION' ? 'ACCOUNTING_PROVISION_RUN' : 'ACCOUNTING_ACCRUAL_RUN',
    'accounting-loan-run', input.runId,
    { ...summary, failures: summary.failures.slice(0, 5) }
  ));
  return summary;
}

export async function postLoanAccountingRun(req: Request) {
  const auth = authOf(req);
  const data = loanAccountingRunSchema.parse(req.body);
  return accounting.accountingRepository.withTenant(auth.tenantId, async (client) => {
    if (data.kind === 'PROVISION' && !await repository.creditLossPolicy(client, auth.tenantId)) {
      throw controlled(409, 'ACCOUNTING_CREDIT_LOSS_POLICY_REQUIRED', 'Publica la política de provisión antes de provisionar.');
    }
    const date = await tenantOperationalDate(client, auth.tenantId);
    const job = await repository.enqueueRun(client, {
      tenantId: auth.tenantId, actorId: auth.userId, kind: data.kind, operationalDate: date, runId: randomUUID()
    });
    return { ...job, kind: data.kind, operationalDate: date };
  });
}

export async function listLoanAccountingRuns(req: Request) {
  const auth = authOf(req);
  return accounting.accountingRepository.withTenant(auth.tenantId, (client) => repository.runs(client, auth.tenantId));
}

/** Recalcula un préstamo ahora (desde la conciliación). */
export async function postLoanSync(req: Request) {
  const auth = authOf(req);
  const loanId = uuid.parse(req.params.loanId);
  return accounting.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const result = await syncLoanAccounting(client, {
      tenantId: auth.tenantId, loanId, actorId: auth.userId, trigger: 'MANUAL', runKey: `manual:${randomUUID()}`
    });
    if (result.skipped === 'NOT_FOUND') throw controlled(404, 'LOAN_NOT_FOUND', 'Préstamo no encontrado.');
    return result;
  });
}

// --- Castigos ------------------------------------------------------------------------

export async function listChargeOffs(req: Request) {
  const auth = authOf(req);
  const data = chargeOffListSchema.parse(req.query);
  return accounting.accountingRepository.withTenant(auth.tenantId, (client) => repository.chargeOffs(client, {
    tenantId: auth.tenantId, status: data.status, loanId: data.loanId
  }));
}

export async function requestChargeOff(req: Request) {
  const auth = authOf(req);
  const data = chargeOffRequestSchema.parse(req.body);
  return accounting.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const loan = await repository.loanSnapshot(client, auth.tenantId, data.loanId, true);
    if (!loan) throw controlled(404, 'LOAN_NOT_FOUND', 'Préstamo no encontrado.');
    if (loan.chargedOff) throw controlled(409, 'LOAN_CHARGED_OFF', 'Este préstamo ya está castigado.');
    if (!['DISBURSED', 'ACTIVE', 'DEFAULTED'].includes(loan.status)) {
      throw controlled(409, 'LOAN_CHARGE_OFF_NOT_ALLOWED', 'Solo se castiga un préstamo desembolsado con saldo.');
    }
    const existing = await repository.chargeOffs(client, { tenantId: auth.tenantId, status: 'REQUESTED', loanId: data.loanId });
    if (existing.length) throw controlled(409, 'LOAN_CHARGE_OFF_PENDING', 'Este préstamo ya tiene una solicitud de castigo pendiente.');
    const id = await repository.insertChargeOffRequest(client, {
      tenantId: auth.tenantId, loanId: data.loanId, reason: data.reason, actorId: auth.userId
    });
    await audit(
      client, auth.tenantId, auth.userId, 'LOAN_CHARGE_OFF_REQUESTED', 'loan', data.loanId,
      { chargeOffId: id, reason: data.reason }
    );
    return repository.chargeOffById(client, auth.tenantId, id);
  });
}

async function decidable(client: PoolClient, tenantId: string, chargeOffId: string, actorId: string) {
  const current = await repository.chargeOffById(client, tenantId, chargeOffId, true);
  if (!current) throw controlled(404, 'LOAN_CHARGE_OFF_NOT_FOUND', 'Solicitud de castigo no encontrada.');
  if (current.status !== 'REQUESTED') throw controlled(409, 'LOAN_CHARGE_OFF_ALREADY_DECIDED', 'Esta solicitud ya fue decidida.');
  if (current.requestedByUserId === actorId) {
    throw controlled(403, 'LOAN_CHARGE_OFF_SELF_APPROVAL', 'Quien solicita el castigo no lo aplica ni lo rechaza.');
  }
  return current;
}

/**
 * Aplica el castigo. Primero lleva el préstamo a hoy (devengo, cargos,
 * amortización); luego el castigo da de baja la cartera y lo reconocido por
 * cobrar contra la provisión y, lo que no alcance, contra el gasto por
 * castigo. Las comisiones diferidas y lo capitalizado por realizar que
 * queden salen con él. Una provisión mayor que lo castigado se libera antes.
 */
export async function approveChargeOff(req: Request) {
  const auth = authOf(req);
  const chargeOffId = uuid.parse(req.params.chargeOffId);
  const data = chargeOffDecisionSchema.parse(req.body);
  return accounting.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const current = await decidable(client, auth.tenantId, chargeOffId, auth.userId);
    const date = await tenantOperationalDate(client, auth.tenantId);
    const runKey = `charge-off:${chargeOffId}`;
    await syncLoanAccounting(client, {
      tenantId: auth.tenantId, loanId: current.loanId, actorId: auth.userId, trigger: 'CHARGE_OFF', runKey,
      operationalDate: date
    });
    const snapshot = (await repository.loanSnapshot(client, auth.tenantId, current.loanId, true))!;
    const positions = await repository.loanPositions(client, auth.tenantId, current.loanId);
    const principal = snapshot.principalMinor - snapshot.principalPaidMinor > 0n
      ? snapshot.principalMinor - snapshot.principalPaidMinor : 0n;
    const nonNegative = (value: bigint) => (value > 0n ? value : 0n);
    const interest = nonNegative(positions.interest);
    const lateFee = nonNegative(positions.lateFee);
    const fee = nonNegative(positions.fee);
    const deferred = nonNegative(positions.deferredRecognized - positions.deferredAmortized);
    const capitalization = nonNegative(positions.capitalizationRecognized - positions.capitalizationRealized);
    const gross = principal + interest + lateFee + fee;
    if (gross <= 0n) throw controlled(409, 'LOAN_CHARGE_OFF_NOTHING', 'El préstamo no tiene saldo que castigar.');
    const net = gross - deferred - capitalization;
    if (net < 0n) throw controlled(409, 'LOAN_CHARGE_OFF_NEGATIVE_EXPOSURE', 'Lo diferido supera la cartera del préstamo: revisa sus asientos.');
    // Una provisión mayor que la pérdida se libera antes de usarse.
    if (positions.allowance > net) {
      const policy = await repository.creditLossPolicy(client, auth.tenantId);
      if (policy) {
        await provisionLoan(client, {
          tenantId: auth.tenantId, loanId: current.loanId, actorId: auth.userId, trigger: 'CHARGE_OFF', runKey,
          operationalDate: date, policy, capAt: net
        });
      } else {
        await postAdjustment(client, {
          tenantId: auth.tenantId, snapshot, kind: 'CREDIT_LOSS_PROVISION', positionBefore: positions.allowance,
          target: net, trigger: 'CHARGE_OFF', runKey, operationalDate: date, actorId: auth.userId,
          components: pair(net - positions.allowance, snapshot.id, snapshot.servicingBranchId, 'PROVISION_EXPENSE', 'PROVISION_ALLOWANCE')
        });
      }
    }
    const allowance = (await repository.loanPositions(client, auth.tenantId, current.loanId)).allowance;
    const allowanceUsed = allowance < net ? allowance : net;
    const loss = net - allowanceUsed;
    const branchId = snapshot.servicingBranchId;
    const component = (name: AccountingComponent, amount: bigint): Component => ({
      component: name, amount: minorToMoneyText(amount), loanId: snapshot.id, branchId
    });
    const event = await recordAllocatedAccountingEvent(client, {
      tenantId: auth.tenantId,
      operationType: 'LOAN_CHARGE_OFF',
      controlRole: null,
      sourceType: 'loan_charge_off',
      sourceId: chargeOffId,
      branchId,
      currency: snapshot.currency,
      amount: minorToMoneyText(gross),
      operationalDate: date,
      description: `Castigo del préstamo ${snapshot.loanNumber}.`,
      actorId: auth.userId,
      components: [
        component('CHARGE_OFF_ALLOWANCE', allowanceUsed),
        component('CHARGE_OFF_LOSS', loss),
        component('CHARGE_OFF_DEFERRED_FEE', deferred),
        component('CHARGE_OFF_CAPITALIZATION', capitalization),
        component('CHARGE_OFF_PRINCIPAL', principal),
        component('CHARGE_OFF_INTEREST', interest),
        component('CHARGE_OFF_LATE_FEE', lateFee),
        component('CHARGE_OFF_FEE', fee)
      ]
    });
    await repository.applyChargeOff(client, {
      tenantId: auth.tenantId, chargeOffId, actorId: auth.userId, reason: data.reason, operationalDate: date,
      principal: minorToMoneyText(principal), interest: minorToMoneyText(interest),
      lateFee: minorToMoneyText(lateFee), fee: minorToMoneyText(fee),
      deferredFee: minorToMoneyText(deferred), capitalization: minorToMoneyText(capitalization),
      allowanceUsed: minorToMoneyText(allowanceUsed), loss: minorToMoneyText(loss), eventId: event.eventId
    });
    await audit(
      client, auth.tenantId, auth.userId, 'LOAN_CHARGE_OFF_APPLIED', 'loan', current.loanId,
      {
        chargeOffId, reason: data.reason, principal: minorToMoneyText(principal), interest: minorToMoneyText(interest),
        lateFee: minorToMoneyText(lateFee), fee: minorToMoneyText(fee), allowanceUsed: minorToMoneyText(allowanceUsed),
        loss: minorToMoneyText(loss), eventId: event.eventId
      }
    );
    return repository.chargeOffById(client, auth.tenantId, chargeOffId);
  });
}

export async function rejectChargeOff(req: Request) {
  const auth = authOf(req);
  const chargeOffId = uuid.parse(req.params.chargeOffId);
  const data = chargeOffDecisionSchema.parse(req.body);
  return accounting.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const current = await decidable(client, auth.tenantId, chargeOffId, auth.userId);
    await repository.rejectChargeOff(client, { tenantId: auth.tenantId, chargeOffId, actorId: auth.userId, reason: data.reason });
    await audit(
      client, auth.tenantId, auth.userId, 'LOAN_CHARGE_OFF_REJECTED', 'loan', current.loanId,
      { chargeOffId, reason: data.reason }
    );
    return repository.chargeOffById(client, auth.tenantId, chargeOffId);
  });
}

// --- Conciliación cartera ↔ mayor -------------------------------------------------

type PortfolioComponent = 'PRINCIPAL' | 'INTEREST' | 'LATE_FEE' | 'FEES';
const COMPONENT_ROLE: Record<PortfolioComponent, string> = {
  PRINCIPAL: 'LOAN_PRINCIPAL_RECEIVABLE',
  INTEREST: 'INTEREST_RECEIVABLE',
  LATE_FEE: 'LATE_FEE_RECEIVABLE',
  FEES: 'LOAN_FEE_RECEIVABLE'
};
const PORTFOLIO_COMPONENTS: PortfolioComponent[] = ['PRINCIPAL', 'INTEREST', 'LATE_FEE', 'FEES'];

interface LoanReconciliationRow {
  loanId: string;
  loanNumber: string;
  status: string;
  chargedOff: boolean;
  branchId: string;
  component: PortfolioComponent;
  /** Lo que el subledger manda tener en el mayor hoy, con la política vigente. */
  expected: bigint;
  /** Lo que los hechos contables del préstamo ya reconocieron (asentados o no). */
  recognized: bigint | null;
  /** Lo que dice el mayor. */
  ledger: bigint;
}

/**
 * Lo que la cartera operacional manda tener en el mayor para cada préstamo:
 * capital vivo (salvo castigado) y, con la política vigente a hoy, interés y
 * mora devengados sin cobrar y cargos sin cobrar. Se calcula en lote: una
 * consulta por concepto, no una por préstamo.
 */
export async function expectedByLoan(client: PoolClient, tenantId: string, loanIds: string[], asOf: string) {
  const policy = await repository.loanPolicy(client, tenantId);
  const principal = await repository.principalOutstandingByLoan(client, tenantId, loanIds);
  const schedule = await client.query(
    `SELECT cuota.loan_id AS "loanId", cuota.installment_number AS "installmentNumber",
            cuota.due_date::text AS "dueDate", cuota.principal_amount::text AS principal,
            cuota.interest_amount::text AS interest, cuota.total_amount::text AS total,
            cuota.paid_amount::text AS paid,
            coalesce(aplicado.interest, 0)::text AS "interestPaid",
            coalesce(aplicado.charges, 0)::text AS "chargesPaid",
            coalesce(prestamo.disbursement_date, prestamo.interest_rate_effective_from)::text AS "startDate"
       FROM installments cuota
       JOIN loans prestamo ON prestamo.tenant_id = cuota.tenant_id AND prestamo.id = cuota.loan_id
       LEFT JOIN LATERAL (
         SELECT sum(reparto.interest_amount) AS interest, sum(reparto.charges_amount) AS charges
           FROM payment_allocations reparto
           JOIN payments pago ON pago.tenant_id = reparto.tenant_id AND pago.id = reparto.payment_id
          WHERE reparto.tenant_id = cuota.tenant_id AND reparto.installment_id = cuota.id
            AND pago.status = 'CONFIRMED'
       ) aplicado ON true
      WHERE cuota.tenant_id = $1 AND cuota.loan_id = ANY($2::uuid[]) AND cuota.is_active = true
      ORDER BY cuota.loan_id, cuota.installment_number`,
    [tenantId, loanIds]
  );
  const lateFees = await annotatedInstallmentsByLoan(client, tenantId, loanIds, asOf);
  const byLoan = new Map<string, typeof schedule.rows>();
  for (const row of schedule.rows) {
    const list = byLoan.get(row.loanId) ?? [];
    list.push(row);
    byLoan.set(row.loanId, list);
  }
  return principal.map((loan) => {
    const onBook = ON_BOOK_STATUSES.has(loan.status) && !loan.chargedOff;
    const rows = byLoan.get(loan.id) ?? [];
    const installments = rows.map((row) => ({
      installmentNumber: Number(row.installmentNumber),
      dueDate: row.dueDate as string,
      principalMinor: moneyToMinor(row.principal),
      interestMinor: moneyToMinor(row.interest),
      totalMinor: moneyToMinor(row.total),
      paidMinor: moneyToMinor(row.paid),
      interestPaidMinor: moneyToMinor(row.interestPaid),
      chargesPaidMinor: moneyToMinor(row.chargesPaid)
    }));
    const accrual = onBook && policy.recognitionBasis === 'ACCRUAL';
    return {
      ...loan,
      expected: {
        PRINCIPAL: loan.chargedOff ? 0n : moneyToMinor(loan.principal),
        INTEREST: accrual
          ? interestReceivableTarget({
            installments, startDate: rows[0]?.startDate ?? null, asOf, method: policy.interestAccrualMethod
          })
          : 0n,
        LATE_FEE: accrual
          ? (lateFees.get(loan.id) ?? []).reduce((total, installment) => total + installment.lateFeeDueMinor, 0n)
          : 0n,
        FEES: accrual ? feeReceivableTarget(installments) : 0n
      } as Record<PortfolioComponent, bigint>,
      suspensionApplies: accrual && policy.accrualSuspensionDays !== null
        && daysPastDue(installments, asOf) > policy.accrualSuspensionDays
    };
  });
}

export async function reconcile(client: PoolClient, tenantId: string, currency: string, loanIds: string[] | null) {
  const asOf = await tenantOperationalDate(client, tenantId);
  const ids = loanIds ?? await repository.reconciliationLoans(client, tenantId, currency);
  const expected = ids.length ? await expectedByLoan(client, tenantId, ids, asOf) : [];
  const accounts = await repository.roleAccounts(client, tenantId, currency);
  const ledger = new Map<PortfolioComponent, Map<string | null, bigint>>();
  for (const component of PORTFOLIO_COMPONENTS) {
    ledger.set(component, await repository.ledgerByLoan(client, {
      tenantId, currency, accountIds: accounts.get(COMPONENT_ROLE[component]) ?? [], loanIds: loanIds
    }));
  }
  const positions = await repository.positionsByLoan(client, tenantId, ids.length ? ids : null);
  const recognized = new Map<string, { net: bigint; unposted: boolean }>();
  for (const row of positions) recognized.set(`${row.loanId}:${row.roleCode}`, { net: row.net, unposted: row.unposted });
  const rows: Array<LoanReconciliationRow & { suspended: boolean; unposted: boolean }> = [];
  for (const loan of expected) {
    for (const component of PORTFOLIO_COMPONENTS) {
      const position = component === 'PRINCIPAL' ? null : recognized.get(`${loan.id}:${COMPONENT_ROLE[component]}`);
      let target = loan.expected[component];
      // Suspendido: la política no reconoce más de lo que ya estaba reconocido.
      if (loan.suspensionApplies && component !== 'PRINCIPAL' && component !== 'FEES' && position && target > position.net) {
        target = position.net;
      }
      rows.push({
        loanId: loan.id,
        loanNumber: loan.loanNumber,
        status: loan.status,
        chargedOff: loan.chargedOff,
        branchId: loan.branchId,
        component,
        expected: target,
        recognized: component === 'PRINCIPAL' ? null : (position?.net ?? 0n),
        ledger: ledger.get(component)!.get(loan.id) ?? 0n,
        suspended: loan.suspensionApplies,
        unposted: Boolean(position?.unposted)
      });
    }
  }
  const withoutLoan = new Map<PortfolioComponent, bigint>(
    PORTFOLIO_COMPONENTS.map((component) => [component, ledger.get(component)!.get(null) ?? 0n])
  );
  return { asOf, rows, withoutLoan, accounts };
}

/**
 * Explica una diferencia: lo que falta devengar (el motor no ha corrido hoy),
 * lo que está reconocido pero sin asentar (hechos sin cuenta) y el resto, que
 * es lo que hay que investigar (asientos manuales sobre la cartera, un mapeo
 * que apunta a otra cuenta).
 */
function explain(row: { expected: bigint; recognized: bigint | null; ledger: bigint }) {
  const difference = row.expected - row.ledger;
  const pendingAccrual = row.recognized === null ? 0n : row.expected - row.recognized;
  const unposted = row.recognized === null ? 0n : row.recognized - row.ledger;
  return { difference, pendingAccrual, unposted, unexplained: difference - pendingAccrual - unposted };
}

const text = (value: bigint) => minorToMoneyText(value);

/** Resumen de la conciliación cartera ↔ mayor por concepto (140), reutilizable por el tablero (144). */
export async function portfolioReconciliationSummary(client: PoolClient, tenantId: string, currency: string) {
  const result = await reconcile(client, tenantId, currency, null);
  const components = PORTFOLIO_COMPONENTS.map((component) => {
    const rows = result.rows.filter((row) => row.component === component);
    const totals = { expected: 0n, recognized: 0n, ledger: 0n, pendingAccrual: 0n, unposted: 0n, unexplained: 0n };
    let loansWithDifference = 0;
    for (const row of rows) {
      const explained = explain(row);
      totals.expected += row.expected;
      totals.recognized += row.recognized ?? 0n;
      totals.ledger += row.ledger;
      totals.pendingAccrual += explained.pendingAccrual;
      totals.unposted += explained.unposted;
      totals.unexplained += explained.unexplained;
      if (explained.difference !== 0n) loansWithDifference += 1;
    }
    const withoutLoan = result.withoutLoan.get(component) ?? 0n;
    const ledger = totals.ledger + withoutLoan;
    return {
      component,
      roleCode: COMPONENT_ROLE[component],
      roleConfigured: (result.accounts.get(COMPONENT_ROLE[component]) ?? []).length > 0,
      expected: text(totals.expected),
      recognized: component === 'PRINCIPAL' ? null : text(totals.recognized),
      ledger: text(ledger),
      ledgerWithoutLoan: text(withoutLoan),
      difference: text(totals.expected - ledger),
      pendingAccrual: text(totals.pendingAccrual),
      unposted: text(totals.unposted),
      unexplained: text(totals.unexplained - withoutLoan),
      loansWithDifference,
      matches: totals.expected === ledger
    };
  });
  return { result, components };
}

/** La conciliación entra a toda la cartera: un usuario limitado a una sucursal no la consulta. */
function requireCompanyScope(req: Request) {
  if (!branchContextOf(req).canViewAll) {
    throw controlled(403, 'ACCOUNTING_COMPANY_SCOPE_REQUIRED', 'Esta consulta contable es de toda la empresa: requiere acceso a todas las sucursales.');
  }
}

export async function portfolioReconciliation(req: Request) {
  const auth = authOf(req);
  requireCompanyScope(req);
  const data = portfolioReconciliationSchema.parse(req.query);
  return runWithBranchContext(
    { mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] },
    () => accounting.accountingRepository.withTenant(auth.tenantId, async (client) => {
      const currency = data.currency ?? await baseCurrency(client, auth.tenantId);
      const { result, components } = await portfolioReconciliationSummary(client, auth.tenantId, currency);
      const chargedOff = await client.query(
        `SELECT count(*)::int AS loans, coalesce(sum(principal_amount), 0)::numeric(18,2)::text AS principal
           FROM loan_charge_offs castigo
           JOIN loans prestamo ON prestamo.tenant_id = castigo.tenant_id AND prestamo.id = castigo.loan_id
          WHERE castigo.tenant_id = $1 AND castigo.status = 'APPLIED' AND prestamo.currency = $2`,
        [auth.tenantId, currency]
      );
      return {
        currency,
        asOf: result.asOf,
        loans: new Set(result.rows.map((row) => row.loanId)).size,
        components,
        chargedOff: chargedOff.rows[0],
        matches: components.every((component) => component.matches)
      };
    })
  );
}

export async function portfolioReconciliationLoans(req: Request) {
  const auth = authOf(req);
  requireCompanyScope(req);
  const data = portfolioReconciliationLoansSchema.parse(req.query);
  return runWithBranchContext(
    { mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] },
    () => accounting.accountingRepository.withTenant(auth.tenantId, async (client) => {
      const currency = data.currency ?? await baseCurrency(client, auth.tenantId);
      const result = await reconcile(client, auth.tenantId, currency, null);
      const rows = result.rows
        .filter((row) => !data.component || row.component === data.component)
        .map((row) => ({ row, explained: explain(row) }))
        .filter(({ explained }) => !data.onlyDifferences || explained.difference !== 0n)
        .slice(0, data.limit)
        .map(({ row, explained }) => ({
          loanId: row.loanId,
          loanNumber: row.loanNumber,
          status: row.status,
          chargedOff: row.chargedOff,
          suspended: row.suspended,
          component: row.component,
          expected: text(row.expected),
          recognized: row.recognized === null ? null : text(row.recognized),
          ledger: text(row.ledger),
          difference: text(explained.difference),
          pendingAccrual: text(explained.pendingAccrual),
          unposted: text(explained.unposted),
          unexplained: text(explained.unexplained)
        }));
      return { currency, asOf: result.asOf, rows };
    })
  );
}

/** Todo lo de un préstamo: objetivo, reconocido y mayor por concepto, con sus asientos. */
export async function portfolioReconciliationLoan(req: Request) {
  const auth = authOf(req);
  requireCompanyScope(req);
  const loanId = uuid.parse(req.params.loanId);
  return runWithBranchContext(
    { mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] },
    () => accounting.accountingRepository.withTenant(auth.tenantId, async (client) => {
      const snapshot = await repository.loanSnapshot(client, auth.tenantId, loanId, false);
      if (!snapshot) throw controlled(404, 'LOAN_NOT_FOUND', 'Préstamo no encontrado.');
      const result = await reconcile(client, auth.tenantId, snapshot.currency, [loanId]);
      const allAccounts = [...result.accounts.values()].flat();
      const lines = await repository.loanLedgerLines(client, { tenantId: auth.tenantId, loanId, accountIds: allAccounts });
      const roleOf = new Map<string, string>();
      for (const [role, ids] of result.accounts) for (const id of ids) roleOf.set(id, role);
      const positions = await repository.loanPositions(client, auth.tenantId, loanId);
      return {
        loanId,
        loanNumber: snapshot.loanNumber,
        status: snapshot.status,
        chargedOff: snapshot.chargedOff,
        currency: snapshot.currency,
        asOf: result.asOf,
        components: result.rows.map((row) => {
          const explained = explain(row);
          return {
            component: row.component,
            expected: text(row.expected),
            recognized: row.recognized === null ? null : text(row.recognized),
            ledger: text(row.ledger),
            difference: text(explained.difference),
            pendingAccrual: text(explained.pendingAccrual),
            unposted: text(explained.unposted),
            unexplained: text(explained.unexplained),
            lines: lines.filter((line) => roleOf.get(line.accountId) === COMPONENT_ROLE[row.component])
          };
        }),
        deferred: {
          recognized: text(positions.deferredRecognized),
          amortized: text(positions.deferredAmortized),
          capitalizationRecognized: text(positions.capitalizationRecognized),
          capitalizationRealized: text(positions.capitalizationRealized),
          allowance: text(positions.allowance)
        },
        installments: snapshot.installments.map((installment) => ({
          installmentNumber: installment.installmentNumber,
          dueDate: installment.dueDate,
          interest: text(installment.interestMinor),
          interestPaid: text(installment.interestPaidMinor),
          charges: text(installmentChargesMinor(installment)),
          chargesPaid: text(installment.chargesPaidMinor),
          total: text(installment.totalMinor),
          paid: text(installment.paidMinor)
        })),
        adjustments: await repository.adjustments(client, auth.tenantId, loanId),
        unpostedEvents: await repository.loanUnpostedEvents(client, auth.tenantId, loanId),
        chargeOffs: await repository.chargeOffs(client, { tenantId: auth.tenantId, loanId })
      };
    })
  );
}

async function baseCurrency(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT coalesce(
       (SELECT base_currency FROM accounting_settings WHERE tenant_id = $1),
       (SELECT currency FROM organizations WHERE id = $1)
     ) AS currency`,
    [tenantId]
  );
  return String(result.rows[0].currency);
}
