import { quantity } from '../../../shared/format/number-format';
import {
  calendarDateLabel,
  monthlyPeriod
} from '../../../shared/utils/calendar-date';
import { formatMoney } from '../../../shared/utils/currency';
import type {
  CollectionGoal,
  CollectionGoalMetric,
  CollectionGoalScope
} from '../models/collection-goals.models';
import type {
  DetailFilters,
  GoalForm
} from './collection-goals-page.types';

export const METRIC_LABELS: Record<CollectionGoalMetric, string> = {
  TOTAL_COLLECTED: 'Monto total cobrado',
  PRINCIPAL_RECOVERED: 'Capital recuperado',
  INTEREST_COLLECTED: 'Interés cobrado',
  LATE_FEE_RECOVERED: 'Mora recuperada',
  PAYMENT_COUNT: 'Cantidad de pagos',
  LOANS_REGULARIZED: 'Préstamos regularizados',
  CLIENTS_CONTACTED: 'Clientes contactados',
  PROMISES_KEPT: 'Promesas cumplidas',
  OVERDUE_PORTFOLIO_RECOVERED: 'Cartera vencida recuperada',
  AGING_BALANCE_REDUCTION: 'Reducción de saldo por antigüedad'
};

export const SCOPE_LABELS: Record<CollectionGoalScope, string> = {
  ORGANIZATION: 'Toda la organización',
  BRANCH: 'Sucursal',
  TEAM: 'Equipo',
  COLLECTOR: 'Cobrador',
  USER: 'Usuario',
  SEGMENT: 'Segmento guardado',
  PRODUCT: 'Producto',
  GEOGRAPHY: 'Zona geográfica'
};

const STATUS_LABELS: Record<CollectionGoal['status'], string> = {
  DRAFT: 'Borrador',
  ACTIVE: 'Activa',
  CLOSED: 'Cerrada',
  CANCELED: 'Cancelada'
};

const ROLE_LABELS: Record<string, string> = {
  OWNER: 'Propietario',
  PROPIETARIO: 'Propietario',
  ADMINISTRATOR: 'Administrador',
  ADMINISTRADOR: 'Administrador',
  COLLECTOR: 'Cobrador',
  COBRADOR: 'Cobrador',
  VIEWER: 'Consulta',
  CONSULTA: 'Consulta'
};

const CHANNEL_LABELS: Record<string, string> = {
  CASH: 'Efectivo',
  TRANSFER: 'Transferencia',
  CARD: 'Tarjeta',
  OTHER: 'Otro'
};

const COUNT_METRICS: CollectionGoalMetric[] = [
  'PAYMENT_COUNT',
  'LOANS_REGULARIZED',
  'CLIENTS_CONTACTED',
  'PROMISES_KEPT'
];

export function createEmptyDetailFilters(
  goal?: Pick<CollectionGoal, 'startsOn' | 'endsOn'>
): DetailFilters {
  return {
    responsibleUserId: '',
    search: '',
    status: '',
    channel: '',
    paymentType: '',
    from: goal?.startsOn ?? '',
    to: goal?.endsOn ?? '',
    unassignedOnly: false
  };
}

export function createEmptyGoalForm(
  operationalDate: string,
  currency: string
): GoalForm {
  const month = operationalDate ? operationalDate.slice(0, 7) : '';
  const period = month ? monthlyPeriod(month) : null;
  return {
    name: '',
    month,
    currency,
    metricType: 'TOTAL_COLLECTED',
    targetValue: null,
    scopeType: 'ORGANIZATION',
    scopeUserId: '',
    scopeTargetId: '',
    branchIds: [],
    segmentId: '',
    productId: '',
    province: '',
    municipality: '',
    sector: '',
    agingBucketCodes: [],
    startsOn: period?.startsOn ?? '',
    endsOn: period?.endsOn ?? '',
    observations: '',
    status: 'DRAFT'
  };
}

export function createGoalForm(goal: CollectionGoal): GoalForm {
  return {
    name: goal.name,
    month: goal.month.slice(0, 7),
    currency: goal.currency,
    metricType: goal.metricType,
    targetValue: Number(goal.targetValue),
    scopeType: goal.scopeType,
    scopeUserId: goal.scopeUserId || '',
    scopeTargetId: goal.scopeTargetId || '',
    branchIds: [...(goal.branchIds || [])],
    segmentId: goal.segmentId || '',
    productId: goal.productId || '',
    province: goal.geography?.province || '',
    municipality: goal.geography?.municipality || '',
    sector: goal.geography?.sector || '',
    agingBucketCodes: [...(goal.metricConfig?.agingBucketCodes || [])],
    startsOn: goal.startsOn,
    endsOn: goal.endsOn,
    observations: goal.observations || '',
    status: 'DRAFT'
  };
}

export function invalidGoalScope(form: GoalForm): boolean {
  if (['COLLECTOR', 'USER'].includes(form.scopeType)) {
    return !form.scopeUserId;
  }
  if (form.scopeType === 'TEAM') {
    return !form.scopeTargetId;
  }
  if (form.scopeType === 'BRANCH') return form.branchIds.length === 0;
  if (form.scopeType === 'SEGMENT') return !form.segmentId;
  if (form.scopeType === 'PRODUCT') return !form.productId;
  if (form.scopeType === 'GEOGRAPHY') {
    return ![
      form.province,
      form.municipality,
      form.sector
    ].some((value) => value.trim());
  }
  if (
    form.metricType === 'AGING_BALANCE_REDUCTION'
    && !form.agingBucketCodes.length
  ) return true;
  return false;
}

export function goalFormRequirementMessage(
  form: GoalForm,
  operationalDate: string
): string {
  if (!form.name.trim()) return 'Debes indicar un nombre para la meta.';
  if (!form.month) return 'Debes seleccionar el mes y el año.';
  if (!form.currency) return 'Debes seleccionar la moneda.';
  if (!form.targetValue || form.targetValue <= 0) {
    return 'El objetivo debe ser mayor que cero.';
  }
  if (invalidGoalScope(form)) {
    return 'Completa la información requerida para el alcance seleccionado.';
  }
  if (
    form.status === 'ACTIVE'
    && operationalDate
    && (
      operationalDate < form.startsOn
      || operationalDate > form.endsOn
    )
  ) {
    return operationalDate < form.startsOn
      ? 'Esta meta no puede activarse porque su período aún no ha comenzado.'
      : 'Esta meta no puede activarse porque su período ya finalizó.';
  }
  return '';
}

export function detailFiltersValidation(
  filters: DetailFilters,
  goal: Pick<CollectionGoal, 'startsOn' | 'endsOn'> | null
): string {
  if (!goal) return '';
  const { from, to } = filters;
  if (!from || !to) {
    return 'Debes indicar el período completo que deseas consultar.';
  }
  if (from > to) {
    return 'La fecha inicial no puede ser posterior a la fecha final.';
  }
  if (from < goal.startsOn || to > goal.endsOn) {
    return `El rango debe estar entre ${goalDateLabel(goal.startsOn)} y ${goalDateLabel(goal.endsOn)}.`;
  }
  return '';
}

export function metricLabel(metric: CollectionGoalMetric): string {
  return METRIC_LABELS[metric];
}

export function scopeName(scope: CollectionGoalScope): string {
  return SCOPE_LABELS[scope];
}

export function statusLabel(status: CollectionGoal['status']): string {
  return STATUS_LABELS[status];
}

export function scopeLabel(
  goal: Pick<
    CollectionGoal,
    | 'scopeUserName'
    | 'scopeTargetName'
    | 'scopeType'
    | 'branchNames'
    | 'segmentName'
    | 'productName'
    | 'geography'
  >
): string {
  return goal.scopeUserName
    || goal.scopeTargetName
    || (goal.scopeType === 'BRANCH' && goal.branchNames?.length
      ? goal.branchNames.join(' · ')
      : '')
    || goal.segmentName
    || goal.productName
    || (goal.scopeType === 'GEOGRAPHY'
      ? [
          goal.geography?.province,
          goal.geography?.municipality,
          goal.geography?.sector
        ].filter(Boolean).join(' · ')
      : SCOPE_LABELS[goal.scopeType]);
}

export function goalDateLabel(date: string): string {
  return date ? calendarDateLabel(date) : 'Pendiente de seleccionar mes';
}

export function goalsFoundLabel(total: number): string {
  return `${total} ${total === 1 ? 'meta encontrada' : 'metas encontradas'}`;
}

export function paymentsLabel(count: number): string {
  return `${count} ${count === 1 ? 'pago' : 'pagos'}`;
}

export function loansLabel(count: unknown): string {
  if (typeof count === 'number') {
    return `${count} ${count === 1 ? 'préstamo' : 'préstamos'}`;
  }
  return `${String(count)} préstamos`;
}

export function friendlyRole(role: string): string {
  return ROLE_LABELS[role.toUpperCase()] || role;
}

export function breakdownPercentage(value: number, total: number): number {
  return Number(total) > 0 ? Number(value) / Number(total) * 100 : 0;
}

export function moneyText(value: string | number, currency: string): string {
  return formatMoney(Number(value), currency, 2);
}

export function channelLabel(channel: string): string {
  return CHANNEL_LABELS[channel] || channel;
}

export function goalValue(
  value: number | string,
  goal: Pick<CollectionGoal, 'metricType' | 'currency'>
): string {
  // Una meta de cantidad cuenta clientes o gestiones: no lleva centavos.
  return isCountMetric(goal.metricType)
    ? quantity(Number(value) || 0)
    : formatMoney(Number(value), goal.currency);
}

export function isCountMetric(metric: CollectionGoalMetric): boolean {
  return COUNT_METRICS.includes(metric);
}

export function progressWidth(value: number): number {
  return Math.max(0, Math.min(Number(value) || 0, 100));
}

export function progressAriaMaximum(value: number): number {
  return Math.max(100, Number(value) || 0);
}

export function goalExceeded(
  goal: Pick<CollectionGoal, 'progress'>
): boolean {
  return Number(goal.progress.percentage) > 100;
}

export function exceededValue(
  goal: Pick<CollectionGoal, 'progress'>
): number {
  return Math.max(
    0,
    Number(goal.progress.actualValue) - Number(goal.progress.targetValue)
  );
}

export function paymentStatusLabel(status: string): string {
  return status === 'CONFIRMED' ? 'Confirmado' : 'Anulado o revertido';
}

export function hasAdjustments(
  goal: Pick<CollectionGoal, 'progress'>
): boolean {
  return Object.values(goal.progress.adjustments || {})
    .some((value) => Number(value) !== 0);
}

export function canActivateGoal(
  goal: Pick<CollectionGoal, 'startsOn' | 'endsOn'>,
  operationalDate: string
): boolean {
  return Boolean(
    operationalDate
    && operationalDate >= goal.startsOn
    && operationalDate <= goal.endsOn
  );
}

export function activationReason(
  goal: Pick<CollectionGoal, 'startsOn' | 'endsOn'>,
  operationalDate: string
): string {
  return canActivateGoal(goal, operationalDate)
    ? 'Congelar la cartera inicial y comenzar el seguimiento.'
    : 'La meta solo puede activarse durante su período configurado.';
}

export function canCloseGoal(
  goal: Pick<CollectionGoal, 'endsOn'>,
  operationalDate: string
): boolean {
  return Boolean(operationalDate && operationalDate > goal.endsOn);
}

export function closeReason(
  goal: Pick<CollectionGoal, 'endsOn'>,
  operationalDate: string
): string {
  return canCloseGoal(goal, operationalDate)
    ? 'Congelar el resultado final del período.'
    : `La meta podrá cerrarse al finalizar el ${goalDateLabel(goal.endsOn)}.`;
}

export function apiErrorMessage(response: unknown, fallback: string): string {
  if (!isRecord(response)) return fallback;
  const error = response['error'];
  if (!isRecord(error)) return fallback;
  const message = error['message'];
  return typeof message === 'string' && message ? message : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
