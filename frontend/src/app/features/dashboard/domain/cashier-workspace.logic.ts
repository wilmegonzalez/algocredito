import type { StatusTone } from '../../../shared/ui/status-badge.component';
import { cashSessionWorkflow } from '../../cash/domain/cash-session-workflow';
import type {
  HomeAction, HomeCashier, HomeCashierActivity, HomeCashierState
} from '../models/dashboard.models';

/**
 * Palabras del puesto de caja: cómo se llama el estado, qué se está
 * esperando y qué toca ahora.
 *
 * No decide nada: el estado y las acciones los manda el servidor a partir
 * de la jornada real. Aquí solo se traducen a lo que el cajero lee al
 * entrar. La regla de negocio (el fondo inicial lo entrega el oficial, la
 * jornada se cierra declarando el efectivo) es la que ya existe.
 */
export interface CashierStateView {
  label: string;
  tone: StatusTone;
  /** Lo que sigue o lo que se espera, en una frase. */
  nextStep: string;
  /** Explicación de por qué no se puede cobrar, si no se puede. */
  blockedReason: string;
}

export function cashierStateView(cashier: HomeCashier): CashierStateView {
  const delivery = cashier.openingDelivery;
  const waitingFund = delivery
    ? `Tu oficial te entregó el fondo inicial (${delivery.reference}). Cuenta el efectivo y confírmalo para abrir la caja.`
    : 'Esperando la entrega del fondo inicial por tu oficial de caja.';
  switch (cashier.state) {
    case 'NO_ASSIGNMENT':
      return {
        label: 'Sin caja asignada', tone: 'NEUTRAL',
        nextStep: 'Pídele a tu oficial de caja que te asigne una caja.',
        blockedReason: 'Sin caja asignada no puedes cobrar.'
      };
    case 'NO_SESSION':
      return { label: 'Sin jornada', tone: 'NEUTRAL', nextStep: waitingFund, blockedReason: 'Necesitas una jornada abierta para cobrar.' };
    case 'PENDING_FUNDING':
      return { label: 'Esperando fondo', tone: 'WARNING', nextStep: waitingFund, blockedReason: 'La jornada abre cuando confirmes el fondo inicial.' };
    case 'OPEN':
      return {
        label: 'Abierta', tone: 'POSITIVE',
        nextStep: cashSessionWorkflow({ status: 'OPEN' }, responsible).nextStep,
        blockedReason: ''
      };
    case 'CLOSURE_OVERDUE':
      return {
        label: 'Jornada anterior sin cerrar', tone: 'NEGATIVE',
        nextStep: 'Cuenta el efectivo y declara el cierre de esa jornada antes de seguir.',
        blockedReason: 'Cierra la jornada pendiente antes de cobrar.'
      };
    case 'IN_REVIEW':
      return {
        label: 'Cierre en revisión', tone: 'WARNING',
        nextStep: cashSessionWorkflow({ status: 'SUBMITTED' }, responsible).waiting,
        blockedReason: 'Con el cierre declarado ya no se cobra en esta jornada.'
      };
    case 'APPROVED':
      return {
        label: 'Cierre aprobado', tone: 'INFO',
        nextStep: cashSessionWorkflow({ status: 'APPROVED' }, responsible).nextStep,
        blockedReason: 'La jornada ya está cerrada para cobros.'
      };
    case 'REJECTED':
      return {
        label: 'Cierre rechazado', tone: 'NEGATIVE',
        nextStep: cashSessionWorkflow({ status: 'REJECTED' }, responsible).nextStep,
        blockedReason: 'Corrige el cierre rechazado antes de cobrar.'
      };
  }
}

const responsible = {
  isResponsible: true, hasApprovePermission: false, hasReviewPermission: false, hasOperatePermission: true
};

/** Estados en los que la gaveta tiene importes que leer. */
export function hasCashToShow(state: HomeCashierState): boolean {
  return state !== 'NO_ASSIGNMENT' && state !== 'NO_SESSION';
}

/** La acción principal es la primera de tono primario; el resto, secundarias. */
export function splitActions(actions: HomeAction[]): { primary: HomeAction | null; secondary: HomeAction[] } {
  const enabled = actions.filter((action) => action.enabled);
  const primary = enabled.find((action) => action.tone === 'primary') ?? null;
  return { primary, secondary: enabled.filter((action) => action !== primary) };
}

const MOVEMENT_LABELS: Record<string, string> = {
  ADDITIONAL_FUND: 'Fondo adicional',
  WITHDRAWAL: 'Retiro',
  AUTHORIZED_EXPENSE: 'Gasto autorizado',
  DEPOSIT: 'Depósito',
  FORMAL_ADJUSTMENT: 'Ajuste',
  CUSTOMER_ACCOUNT_DEPOSIT: 'Depósito a cuenta',
  CUSTOMER_ACCOUNT_WITHDRAWAL: 'Retiro de cuenta',
  OTHER: 'Movimiento'
};

/** «Pago», «Pago anulado», «Fondo recibido»…: lo que fue, sin códigos. */
export function activityLabel(item: HomeCashierActivity): string {
  switch (item.kind) {
    case 'PAYMENT': return 'Pago';
    case 'PAYMENT_VOID': return 'Pago anulado';
    case 'DELIVERY':
      return item.status === 'PENDING_CONFIRMATION' ? 'Entrega por confirmar' : 'Fondo recibido';
    case 'RETURN':
      return item.status === 'PENDING_CONFIRMATION' ? 'Devolución por confirmar' : 'Efectivo entregado';
    case 'TRANSFER':
      if (item.status === 'REJECTED') return 'Traslado rechazado';
      if (item.status === 'REVERSED') return 'Traslado reversado';
      return item.direction === 'IN' ? 'Traslado recibido' : 'Traslado enviado';
    case 'MOVEMENT': {
      const base = MOVEMENT_LABELS[item.detail ?? ''] ?? 'Movimiento';
      return item.status === 'REVERSED' ? `${base} (reversado)` : base;
    }
  }
}

/** Solo los cobros abren un recibo; el resto se consulta en Caja. */
export function activityLink(item: HomeCashierActivity): { label: string; route: string; query: Record<string, string> } | null {
  if (item.kind === 'PAYMENT' || item.kind === 'PAYMENT_VOID') {
    return { label: 'Ver recibo', route: '/pagos', query: { search: item.reference } };
  }
  return null;
}

/** Un hecho que descuenta de la gaveta se lee con signo; el resto, en positivo. */
export function activitySign(item: HomeCashierActivity): '+' | '−' | '' {
  if (item.kind === 'PAYMENT_VOID') return '−';
  if (item.status === 'PENDING_CONFIRMATION' || item.status === 'REJECTED' || item.status === 'REVERSED') return '';
  return item.direction === 'IN' ? '+' : '−';
}
