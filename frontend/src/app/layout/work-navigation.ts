import type { LucideIconInput } from '@lucide/angular';
import {
  LucideArrowLeftRight as ArrowLeftRight, LucideCircleCheck as CircleCheck,
  LucideCreditCard as CreditCard, LucideHandCoins as HandCoins, LucideHandshake as Handshake,
  LucideLandmark as Landmark, LucideLayoutDashboard as LayoutDashboard, LucideListChecks as ListChecks,
  LucideLockKeyhole as LockKeyhole, LucidePhoneCall as PhoneCall, LucideReceiptText as ReceiptText,
  LucideUsers as Users, LucideVault as Vault
} from '@lucide/angular';
import type { HomeFunctionCode } from '../features/dashboard/models/dashboard.models';

/**
 * Menú por función operativa: lo que se abre cada día, primero.
 *
 * La función organiza; los permisos deciden. Cada entrada lleva el permiso
 * que la pantalla exige y el armazón la filtra igual que al resto del
 * menú, así que una persona sin `payments.view` no ve «Recibos» aunque sea
 * Cajero. General no tiene grupo propio: ve el menú completo por permisos.
 */
export interface WorkNavItem {
  label: string;
  path: string;
  /** Parámetros que la pantalla de destino interpreta (sección, filtro). */
  query?: Record<string, string>;
  icon: LucideIconInput;
  permission?: string;
  anyPermission?: readonly string[];
}

export const WORK_NAVIGATION: Readonly<Record<HomeFunctionCode, readonly WorkNavItem[]>> = {
  CASHIER: [
    { label: 'Inicio', path: '/inicio', icon: LayoutDashboard, permission: 'dashboard.view' },
    { label: 'Caja', path: '/caja', icon: CreditCard, permission: 'cash.view' },
    { label: 'Cobros', path: '/pagos', query: { accion: 'nuevo' }, icon: HandCoins, permission: 'payments.create' },
    { label: 'Clientes', path: '/clientes', icon: Users, permission: 'clients.view' },
    { label: 'Recibos', path: '/pagos', icon: ReceiptText, permission: 'payments.view' },
    { label: 'Mis tareas', path: '/mis-tareas', icon: ListChecks, permission: 'dashboard.view' }
  ],
  CASH_OFFICER: [
    { label: 'Inicio', path: '/inicio', icon: LayoutDashboard, permission: 'dashboard.view' },
    { label: 'Cajas', path: '/caja', icon: CreditCard, permission: 'cash.view' },
    { label: 'Bóveda', path: '/caja', query: { vista: 'cash' }, icon: Vault, permission: 'cash.view' },
    { label: 'Traspasos', path: '/caja', query: { vista: 'cash', foco: 'traslados' }, icon: ArrowLeftRight, permission: 'cash.view' },
    { label: 'Aprobaciones', path: '/caja', query: { vista: 'reconciliation' }, icon: CircleCheck, anyPermission: ['cash.sessions.review', 'cash.sessions.approve', 'cash.differences.review', 'cash.differences.approve'] },
    { label: 'Cierres', path: '/caja', query: { vista: 'sessions' }, icon: LockKeyhole, permission: 'cash.view' },
    { label: 'Mis tareas', path: '/mis-tareas', icon: ListChecks, permission: 'dashboard.view' }
  ],
  BUSINESS_OFFICER: [
    { label: 'Inicio', path: '/inicio', icon: LayoutDashboard, permission: 'dashboard.view' },
    { label: 'Mis clientes', path: '/clientes', icon: Users, permission: 'clients.view' },
    { label: 'Préstamos', path: '/prestamos', icon: Landmark, permission: 'loans.view' },
    { label: 'Cartera', path: '/cobranza', icon: PhoneCall, permission: 'collections.view' },
    { label: 'Promesas', path: '/cobranza', query: { filtro: 'promesas-proximas' }, icon: Handshake, permission: 'collections.view' },
    { label: 'Mis tareas', path: '/mis-tareas', icon: ListChecks, permission: 'dashboard.view' }
  ],
  GENERAL: []
};

export const WORK_GROUP_LABEL = 'MI TRABAJO';

/** Si un enlace corresponde a la URL abierta: ruta y, si la lleva, su consulta. */
export function workItemMatches(item: Pick<WorkNavItem, 'path' | 'query'>, url: string): boolean {
  const [path, search = ''] = url.split('?');
  if (path !== item.path && !path.startsWith(item.path + '/')) return false;
  const params = new URLSearchParams(search);
  const expected = item.query ?? {};
  // Sin consulta propia, el enlace es el de la pantalla «a secas».
  if (!Object.keys(expected).length) return Array.from(params.keys()).length === 0;
  return Object.entries(expected).every(([key, value]) => params.get(key) === value);
}

/** Etiqueta del cambio de sucursal: «Cambiaste de X a Y.» */
export function branchChangeMessage(previous: string | null, next: string): string {
  return previous ? `Cambiaste de ${previous} a ${next}.` : `Ahora ves ${next}.`;
}


