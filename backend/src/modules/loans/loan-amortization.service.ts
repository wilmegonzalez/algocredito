import { createModernPdf } from '../../shared/modern-pdf.js';
import { config } from '../../core/config/environment.js';
import {
  minorToMoneyNumber,
  minorToMoneyText,
  moneyToMinor
} from '../../shared/money.js';
import { audit } from '../../shared/utils.js';
import { daysBetween, lateFeeBreakdown } from './late-fee.js';
import { lateFeeTermsFromLoan } from './late-fee.repository.js';
import type { AmortizationQuery } from './loan-amortization.schemas.js';
import { loanAmortizationRepository as repository } from './loan-amortization.repository.js';
import { settledLateFeeByInstallment } from './late-fee.repository.js';
import type { SettledLateFee } from './late-fee.repository.js';
import { isLiveLoanStatus } from '../../shared/loan-status.js';

type AuthContext = {
  tenantId: string;
  userId: string;
};

type RawInstallment = {
  id?: string;
  installmentNumber: number;
  dueDate: string;
  principalAmount: string | number;
  interestAmount: string | number;
  scheduledChargesAmount?: string | number;
  totalAmount: string | number;
  paidAmount?: string | number;
  remainingAmount?: string | number;
  balanceAfter: string | number;
  status?: string;
  paidAt?: string | null;
  isActive?: boolean;
  deactivatedAt?: string | null;
  deactivationReason?: string | null;
};

type AllocationMovement = {
  id: string;
  installmentId: string | null;
  installmentNumber: number | null;
  amount: string;
  principalAmount: string;
  interestAmount: string;
  lateFeeAmount: string;
  chargesAmount: string;
  otherAmount: string;
  paymentId: string;
  receiptNumber: string;
  paymentDate: string;
  operationalDate: string;
  paymentType: string;
  classification: string;
  status: 'CONFIRMED' | 'VOIDED';
  voidedAt?: string | null;
  voidReason?: string | null;
  receivedBy: string;
};

const moneyFields = [
  'scheduledPrincipal',
  'scheduledInterest',
  'scheduledCharges',
  'lateFeeAccrued',
  'lateFeeWaived',
  'lateFeeOutstanding',
  'scheduledTotal',
  'paidAmount',
  'paidPrincipal',
  'paidInterest',
  'paidLateFee',
  'paidCharges',
  'remainingAmount'
] as const;


function percentUnits(value: unknown): bigint {
  const normalized = String(value ?? 0).trim();
  const match = /^(\d+)(?:\.(\d{1,4}))?$/.exec(normalized);
  if (!match) return 0n;
  return BigInt(match[1]!) * 10_000n
    + BigInt(((match[2] ?? '') + '0000').slice(0, 4));
}

function percentageOf(minor: bigint, percent: unknown): bigint {
  const numerator = minor * percentUnits(percent);
  const denominator = 1_000_000n;
  return (numerator + denominator / 2n) / denominator;
}

function sumMoney<T extends Record<string, any>>(
  items: T[],
  field: keyof T
): bigint {
  return items.reduce(
    (total, item) => total + moneyToMinor(item[field] ?? 0),
    0n
  );
}

function movementPublic(movement: AllocationMovement) {
  return {
    id: movement.id,
    paymentId: movement.paymentId,
    receiptNumber: movement.receiptNumber,
    paymentDate: movement.paymentDate,
    operationalDate: movement.operationalDate,
    paymentType: movement.paymentType,
    classification: movement.classification,
    status: movement.status,
    amount: minorToMoneyNumber(moneyToMinor(movement.amount)),
    principalAmount: minorToMoneyNumber(moneyToMinor(movement.principalAmount)),
    interestAmount: minorToMoneyNumber(moneyToMinor(movement.interestAmount)),
    lateFeeAmount: minorToMoneyNumber(moneyToMinor(movement.lateFeeAmount)),
    chargesAmount: minorToMoneyNumber(moneyToMinor(movement.chargesAmount)),
    otherAmount: minorToMoneyNumber(moneyToMinor(movement.otherAmount)),
    receivedBy: movement.receivedBy,
    voidedAt: movement.voidedAt ?? null,
    voidReason: movement.voidReason ?? null
  };
}

function scheduledChargesMinor(installment: RawInstallment): bigint {
  if (installment.scheduledChargesAmount !== undefined) {
    const explicit = moneyToMinor(installment.scheduledChargesAmount);
    return explicit > 0n ? explicit : 0n;
  }
  const derived = moneyToMinor(installment.totalAmount)
    - moneyToMinor(installment.principalAmount)
    - moneyToMinor(installment.interestAmount);
  return derived > 0n ? derived : 0n;
}

function normalizeSnapshotInstallment(value: Record<string, any>): RawInstallment {
  const installment: RawInstallment = {
    id: value.id,
    installmentNumber: Number(value.installmentNumber),
    dueDate: String(value.dueDate).slice(0, 10),
    principalAmount: value.principalAmount ?? 0,
    interestAmount: value.interestAmount ?? 0,
    totalAmount: value.totalAmount ?? 0,
    paidAmount: value.paidAmount ?? 0,
    balanceAfter: value.balanceAfter ?? 0,
    status: value.status,
    paidAt: value.paidAt
  };
  installment.scheduledChargesAmount = minorToMoneyText(
    scheduledChargesMinor(installment)
  );
  return installment;
}

function statusFor(
  input: {
    loanStatus: string;
    operationalDate: string;
    installment: RawInstallment;
    paidMinor: bigint;
    remainingMinor: bigint;
    movements: AllocationMovement[];
    sourceWasRestructured: boolean;
  }
) {
  if (input.sourceWasRestructured) return 'RESTRUCTURED';
  if (input.loanStatus === 'CANCELED') return 'CANCELED';
  if (
    input.paidMinor === 0n
    && input.movements.some((movement) => movement.status === 'VOIDED')
  ) return 'REVERSED';
  if (input.remainingMinor === 0n) return 'PAID';
  if (input.installment.dueDate < input.operationalDate) return 'OVERDUE';
  if (input.paidMinor > 0n) return 'PARTIAL';
  if (input.installment.dueDate === input.operationalDate) return 'DUE_TODAY';
  const daysUntil = daysBetween(
    input.operationalDate,
    input.installment.dueDate
  );
  if (daysUntil > 0 && daysUntil <= 3) return 'UPCOMING';
  return 'PENDING';
}

function buildItems(input: {
  raw: RawInstallment[];
  movements: AllocationMovement[];
  operationalDate: string;
  loanStatus: string;
  productSnapshot: Record<string, any>;
  /** Base de días del préstamo, la misma que usa su interés. */
  interestRateDayCount?: string | null;
  includeExecution: boolean;
  sourceWasRestructured: boolean;
  /**
   * Mora ya cobrada y ya perdonada, por cuota.
   *
   * La causada sola no dice cuánto queda: la tabla seguía ofreciendo
   * «Condonar» sobre una mora ya condonada desde la otra pantalla, porque
   * nadie le restaba lo perdonado.
   */
  settledLateFee: Map<string, SettledLateFee>;
}) {
  const activeRaw = input.raw.filter((item) => item.isActive !== false);
  const movementsFor = (installment: RawInstallment) => (
    input.movements.filter((movement) => (
      movement.installmentId === installment.id
      || (
        !movement.installmentId
        && movement.installmentNumber === installment.installmentNumber
      )
    ))
  );
  const confirmedPaidFor = (installment: RawInstallment): bigint => {
    const movements = movementsFor(installment);
    if (!movements.length) {
      return moneyToMinor(installment.paidAmount ?? 0);
    }
    return movements
      .filter((movement) => movement.status === 'CONFIRMED')
      .reduce((total, movement) => total + moneyToMinor(movement.amount)
        - moneyToMinor(movement.lateFeeAmount), 0n);
  };
  const overdueNumbers = activeRaw
    .filter((item) => (
      item.dueDate < input.operationalDate
      && (
        moneyToMinor(item.totalAmount)
        - (input.includeExecution ? confirmedPaidFor(item) : 0n)
      ) > 0n
    ))
    .map((item) => item.installmentNumber);
  const firstOverdue = overdueNumbers.length
    ? Math.min(...overdueNumbers)
    : null;

  return activeRaw.map((installment) => {
    const movements = movementsFor(installment);
    const confirmed = movements.filter((movement) => movement.status === 'CONFIRMED');
    const paidPrincipal = input.includeExecution
      ? sumMoney(confirmed, 'principalAmount')
      : 0n;
    const paidInterest = input.includeExecution
      ? sumMoney(confirmed, 'interestAmount')
      : 0n;
    const paidLateFee = input.includeExecution
      ? sumMoney(confirmed, 'lateFeeAmount')
      : 0n;
    const paidCharges = input.includeExecution
      ? sumMoney(confirmed, 'chargesAmount')
      : 0n;
    const paidOther = input.includeExecution
      ? sumMoney(confirmed, 'otherAmount')
      : 0n;
    const paidFromMovements = (
      paidPrincipal + paidInterest + paidCharges + paidOther
    );
    const paidMinor = input.includeExecution
      ? (
          movements.length
            ? paidFromMovements
            : moneyToMinor(installment.paidAmount ?? 0)
        )
      : 0n;
    const totalMinor = moneyToMinor(installment.totalAmount);
    const remainingMinor = totalMinor > paidMinor ? totalMinor - paidMinor : 0n;
    const daysOverdue = (
      installment.dueDate < input.operationalDate && remainingMinor > 0n
    )
      ? daysBetween(installment.dueDate, input.operationalDate)
      : 0;
    /*
     * La mora sale de la misma función que aplica el cobro. Antes se calculaba
     * aquí con su propia fórmula —porcentaje plano, sin gracia— y el cuadro
     * mostraba una cifra que el cobro no aplicaba.
     */
    const liquidado: SettledLateFee = input.settledLateFee.get(installment.id ?? '')
      ?? { paidMinor: 0n, waivedMinor: 0n };
    const computedLateFeeAccrued = lateFeeBreakdown({
      terms: lateFeeTermsFromLoan({
        productSnapshot: input.productSnapshot,
        interestRateDayCount: input.interestRateDayCount ?? null
      }),
      overdueBalanceMinor: remainingMinor,
      daysOverdue,
      isOldestOverdue: installment.installmentNumber === firstOverdue,
      schedulePayments: input.includeExecution
        ? (liquidado.schedulePayments ?? []).map((payment) => ({
          daysAfterDue: daysBetween(installment.dueDate, payment.operationalDate),
          amountMinor: payment.amountMinor
        }))
        : []
    }).accruedMinor;
    // El saldo saldado deja de devengar, pero lo ya cobrado/condonado sigue
    // siendo mora causada histórica. Esto no aumenta la mora exigible.
    const historicalLateFee = input.includeExecution
      ? liquidado.paidMinor + liquidado.waivedMinor : 0n;
    const lateFeeAccrued = computedLateFeeAccrued > historicalLateFee
      ? computedLateFeeAccrued : historicalLateFee;
    const status = statusFor({
      loanStatus: input.loanStatus,
      operationalDate: input.operationalDate,
      installment,
      paidMinor,
      remainingMinor,
      movements,
      sourceWasRestructured: input.sourceWasRestructured
    });
    const confirmedDates = confirmed.map((movement) => movement.paymentDate);
    return {
      id: installment.id ?? `snapshot-${installment.installmentNumber}`,
      installmentNumber: installment.installmentNumber,
      dueDate: installment.dueDate,
      openingPrincipalBalance: minorToMoneyNumber(
        moneyToMinor(installment.principalAmount)
        + moneyToMinor(installment.balanceAfter)
      ),
      scheduledPrincipal: minorToMoneyNumber(
        moneyToMinor(installment.principalAmount)
      ),
      scheduledInterest: minorToMoneyNumber(
        moneyToMinor(installment.interestAmount)
      ),
      scheduledCharges: minorToMoneyNumber(
        scheduledChargesMinor(installment)
      ),
      lateFeeAccrued: minorToMoneyNumber(lateFeeAccrued),
      lateFeeWaived: minorToMoneyNumber(liquidado.waivedMinor),
      /*
       * Lo que de verdad se puede cobrar o condonar hoy: causada menos
       * cobrada menos perdonada, nunca negativa.
       */
      lateFeeOutstanding: minorToMoneyNumber(
        isLiveLoanStatus(input.loanStatus)
          && lateFeeAccrued - liquidado.paidMinor - liquidado.waivedMinor > 0n
          ? lateFeeAccrued - liquidado.paidMinor - liquidado.waivedMinor
          : 0n
      ),
      scheduledTotal: minorToMoneyNumber(totalMinor),
      paidAmount: minorToMoneyNumber(paidMinor),
      paidPrincipal: minorToMoneyNumber(paidPrincipal),
      paidInterest: minorToMoneyNumber(paidInterest),
      paidLateFee: minorToMoneyNumber(paidLateFee),
      paidCharges: minorToMoneyNumber(paidCharges),
      remainingAmount: minorToMoneyNumber(remainingMinor),
      principalBalanceAfter: minorToMoneyNumber(
        moneyToMinor(installment.balanceAfter)
      ),
      lastPaymentAt: confirmedDates.length
        ? confirmedDates.sort().at(-1)!
        : null,
      daysOverdue,
      status,
      isPartial: paidMinor > 0n && remainingMinor > 0n,
      isOverdue: daysOverdue > 0,
      movements: input.includeExecution
        ? movements.map(movementPublic).reverse()
        : []
    };
  });
}

function filterItems(
  items: ReturnType<typeof buildItems>,
  query: AmortizationQuery
) {
  return items.filter((item) => {
    if (query.from && item.dueDate < query.from) return false;
    if (query.to && item.dueDate > query.to) return false;
    if (!query.status) return true;
    if (query.status === 'PARTIAL') return item.isPartial;
    return item.status === query.status;
  });
}

function totals(items: ReturnType<typeof buildItems>) {
  const result: Record<string, number> = {};
  for (const field of moneyFields) {
    result[field] = minorToMoneyNumber(sumMoney(items, field));
  }
  return result;
}

export async function readLoanAmortization(
  auth: AuthContext,
  loanId: string,
  assignedOnly: boolean,
  query: AmortizationQuery
) {
  return repository.withTenant(auth.tenantId, async (client) => {
    const loanResult = await repository.loanContext(
      client,
      auth.tenantId,
      loanId,
      assignedOnly,
      auth.userId
    );
    if (!loanResult.rowCount) return null;
    const loan = loanResult.rows[0];
    // Un PoolClient procesa una consulta a la vez. Mantener secuencia evita
    // intercalar consultas dentro de la misma transacción tenant/RLS.
    const installmentResult = await repository.installments(
      client, auth.tenantId, loanId
    );
    const movementResult = await repository.allocationMovements(
      client, auth.tenantId, loanId
    );
    const principalMovementResult = await repository.unallocatedPrincipalMovements(
      client, auth.tenantId, loanId
    );
    const snapshotResult = await repository.financialSnapshots(
      client, auth.tenantId, loanId
    );
    const workoutResult = await repository.workouts(
      client, auth.tenantId, loanId
    );
    const currentRaw = installmentResult.rows as RawInstallment[];
    const snapshots = snapshotResult.rows as Array<Record<string, any>>;
    const earliestSnapshot = snapshots[0];
    const originalRaw = Array.isArray(earliestSnapshot?.installmentsState)
      ? earliestSnapshot.installmentsState.map(normalizeSnapshotInstallment)
      : currentRaw;
    const workouts = workoutResult.rows as Array<Record<string, any>>;
    const appliedSourceWorkout = workouts.find((workout) => (
      workout.sourceLoanId === loanId && workout.status === 'APPLIED'
    ));
    const selectedRaw = query.view === 'ORIGINAL' ? originalRaw : currentRaw;
    // La misma lectura que usan el cobro y el banco de condonaciones.
    const settledLateFee = await settledLateFeeByInstallment(
      client, auth.tenantId, loanId
    );
    const allItems = buildItems({
      raw: selectedRaw,
      movements: movementResult.rows as AllocationMovement[],
      operationalDate: loan.closedOperationalDate ?? loan.operationalDate,
      loanStatus: loan.status,
      productSnapshot: loan.productSnapshot ?? {},
      interestRateDayCount: loan.interestRateDayCount ?? null,
      includeExecution: query.view === 'EXECUTION',
      sourceWasRestructured: !!appliedSourceWorkout,
      settledLateFee
    });
    const items = filterItems(allItems, query);
    const principalAdjustments = snapshots
      .filter((snapshot) => snapshot.paymentType === 'PRINCIPAL')
      .map((snapshot, index) => ({
        id: snapshot.paymentId,
        version: index + 2,
        type: 'PRINCIPAL_ADJUSTMENT',
        label: `Ajuste por abono a capital ${snapshot.receiptNumber}`,
        effectiveAt: snapshot.paymentDate,
        status: snapshot.status,
        strategy: snapshot.principalStrategy
      }));
    return {
      loan: {
        id: loan.id,
        loanNumber: loan.loanNumber,
        clientId: loan.clientId,
        clientName: loan.clientName,
        currency: loan.currency,
        status: loan.status,
        operationalDate: loan.operationalDate,
        termsRevision: loan.termsRevision
      },
      view: query.view,
      availableViews: [
        {
          code: 'ORIGINAL',
          label: 'Cronograma contractual original',
          description: earliestSnapshot
            ? 'Preservado antes del primer movimiento financiero.'
            : 'Coincide con el cronograma vigente; aún no existen modificaciones.'
        },
        {
          code: 'CURRENT',
          label: 'Cronograma vigente',
          description: 'Condiciones válidas después de ajustes autorizados.'
        },
        {
          code: 'EXECUTION',
          label: 'Ejecución real',
          description: 'Pagos confirmados, reversos y saldos por cuota.'
        }
      ],
      filters: {
        status: query.status || null,
        from: query.from ?? null,
        to: query.to ?? null
      },
      items,
      totals: totals(items),
      unfilteredTotals: totals(allItems),
      versions: [
        {
          id: `original-${loan.id}`,
          version: 1,
          type: 'ORIGINAL',
          label: 'Cronograma contractual original',
          effectiveAt: loan.disbursedAt ?? loan.createdAt
        },
        ...principalAdjustments,
        ...workouts.map((workout) => ({
          id: workout.id,
          version: null,
          type: workout.workoutType,
          label: workout.workoutType === 'REFINANCING'
            ? 'Refinanciamiento'
            : 'Reestructuración',
          status: workout.status,
          reason: workout.reason,
          effectiveAt: workout.appliedAt ?? workout.requestedAt,
          sourceLoanId: workout.sourceLoanId,
          sourceLoanNumber: workout.sourceLoanNumber,
          resultingLoanId: workout.resultingLoanId,
          resultingLoanNumber: workout.resultingLoanNumber
        }))
      ],
      loanMovements: principalMovementResult.rows.map((movement) => ({
        ...movement,
        amount: minorToMoneyNumber(moneyToMinor(movement.amount))
      }))
    };
  });
}

function moneyText(value: number, currency: string): string {
  return new Intl.NumberFormat('es-DO', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2
  }).format(value);
}

function installmentStatusText(value: string): string {
  return ({
    PENDING: 'Pendiente',
    UPCOMING: 'Próxima a vencer',
    DUE_TODAY: 'Vence hoy',
    PAID: 'Pagada',
    PARTIAL: 'Parcialmente pagada',
    OVERDUE: 'Vencida',
    RESTRUCTURED: 'Reestructurada',
    REVERSED: 'Revertida',
    CANCELED: 'Cancelada'
  } as Record<string, string>)[value] ?? value;
}

function principalMovementText(movement: Record<string, any>): string {
  if (movement.classification === 'PAYOFF') return 'Liquidación';
  return movement.principalStrategy === 'REDUCE_TERM'
    ? 'Reducción de plazo'
    : 'Reducción de cuota';
}

export function amortizationPdf(
  data: NonNullable<Awaited<ReturnType<typeof readLoanAmortization>>>
): Buffer {
  const lines = [
    `Prestamo: ${data.loan.loanNumber}`,
    `Cliente: ${data.loan.clientName}`,
    `Moneda: ${data.loan.currency}`,
    `Fecha operativa: ${data.loan.operationalDate}`,
    `Vista: ${
      data.availableViews.find((view) => view.code === data.view)?.label
      ?? data.view
    }`,
    '',
    'CUOTAS',
    ...data.items.flatMap((item) => [
      `#${item.installmentNumber} | vence ${item.dueDate} | ${installmentStatusText(item.status)}`,
      `  Saldo inicial ${moneyText(item.openingPrincipalBalance, data.loan.currency)}`
        + ` | capital ${moneyText(item.scheduledPrincipal, data.loan.currency)}`
        + ` | interes ${moneyText(item.scheduledInterest, data.loan.currency)}`
        + ` | cargos ${moneyText(item.scheduledCharges, data.loan.currency)}`,
      `  Mora ${moneyText(item.lateFeeAccrued, data.loan.currency)}`
        + ` | total ${moneyText(item.scheduledTotal, data.loan.currency)}`
        + ` | pagado ${moneyText(item.paidAmount, data.loan.currency)}`
        + ` | pendiente ${moneyText(item.remainingAmount, data.loan.currency)}`,
      `  Capital pagado ${moneyText(item.paidPrincipal, data.loan.currency)}`
        + ` | interes pagado ${moneyText(item.paidInterest, data.loan.currency)}`
        + ` | mora pagada ${moneyText(item.paidLateFee, data.loan.currency)}`
        + ` | cargos pagados ${moneyText(item.paidCharges, data.loan.currency)}`,
      `  Saldo capital ${moneyText(item.principalBalanceAfter, data.loan.currency)}`
        + ` | ultimo pago ${item.lastPaymentAt ?? '-'}`
        + ` | atraso ${item.daysOverdue} dias`
    ]),
    '',
    'TOTALES',
    `Capital programado: ${moneyText(data.totals.scheduledPrincipal ?? 0, data.loan.currency)}`,
    `Interes programado: ${moneyText(data.totals.scheduledInterest ?? 0, data.loan.currency)}`,
    `Cargos programados: ${moneyText(data.totals.scheduledCharges ?? 0, data.loan.currency)}`,
    `Mora causada: ${moneyText(data.totals.lateFeeAccrued ?? 0, data.loan.currency)}`,
    `Total programado: ${moneyText(data.totals.scheduledTotal ?? 0, data.loan.currency)}`,
    `Monto pagado: ${moneyText(data.totals.paidAmount ?? 0, data.loan.currency)}`,
    `Saldo pendiente: ${moneyText(data.totals.remainingAmount ?? 0, data.loan.currency)}`
  ];
  if (data.loanMovements.length) {
    lines.push(
      '',
      'ABONOS A CAPITAL Y LIQUIDACIONES',
      ...data.loanMovements.map((movement) =>
        `${movement.receiptNumber} | ${movement.paymentDate} | `
        + `${moneyText(movement.amount, data.loan.currency)} | `
        + `${principalMovementText(movement)} | `
        + `${movement.status === 'VOIDED' ? 'Revertido' : 'Confirmado'}`
      )
    );
  }
  return createModernPdf(
    `${config.APP_DISPLAY_NAME.toUpperCase()} - TABLA DE AMORTIZACION ${data.loan.loanNumber}`,
    lines
  );
}

export async function auditAmortizationExport(
  auth: AuthContext,
  loanId: string,
  view: string
): Promise<void> {
  await repository.withTenant(auth.tenantId, async (client) => {
    await audit(
      client,
      auth.tenantId,
      auth.userId,
      'LOAN_AMORTIZATION_EXPORTED',
      'loan',
      loanId,
      { view, format: 'PDF' }
    );
  });
}
