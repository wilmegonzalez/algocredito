import type { Request } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { canReadArchivedClients } from '../customers/client-lifecycle.rules.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import * as cash from '../cash/cash.repository.js';
import * as cashiers from '../cash/cash-cashiers.repository.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { dashboardRepository } from './dashboard.repository.js';
import * as home from './home.repository.js';
import type { OperationalFunctionCode } from './home.repository.js';

/**
 * Inicio orientado al trabajo de cada persona.
 *
 * La función operativa —Cajero, Oficial de caja, Oficial de negocios o
 * General— decide qué bloque se arma. Los permisos deciden qué acciones se
 * ofrecen: una acción que el servidor rechazaría no se muestra; una que
 * existe pero hoy no procede se muestra desactivada con su motivo.
 *
 * Nada de lo que hay aquí cambia una regla de negocio: solo lee el estado
 * que las reglas ya produjeron y lo ordena para quien entra.
 */

export interface HomeAction {
  code: string;
  label: string;
  route: string;
  /** Parámetros de consulta que la pantalla de destino ya interpreta. */
  query?: Record<string, string>;
  enabled: boolean;
  /** Por qué no procede ahora. Solo cuando `enabled` es false. */
  reason?: string;
  tone?: 'primary' | 'secondary' | 'danger';
}

export interface HomePending {
  code: string;
  label: string;
  count: number;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  route: string;
  query?: Record<string, string>;
  /** Verbo del botón cuando el pendiente es un hecho concreto: Recibir, Explicar, Cerrar. */
  actionLabel?: string;
  /** Código humano del hecho (entrega, jornada), nunca el UUID. */
  reference?: string;
  amount?: string | null;
  currency?: string | null;
}

function can(req: Request, permission: string): boolean {
  const auth = authOf(req);
  return auth.isTenantOwner === true || hasPermission(auth, permission);
}

function plural(count: number, singular: string, pluralForm: string): string {
  return count === 1 ? `1 ${singular}` : `${count} ${pluralForm}`;
}

const LIVE_SESSION = new Set(['OPEN', 'REOPENED']);

export async function getHome(req: Request) {
  const auth = authOf(req);
  const context = branchContextOf(req);
  return dashboardRepository.withTenant(auth.tenantId, async (client) => {
    const today = await cash.operationalDate(client, auth.tenantId);
    const cashEnabled = await cash.cashModuleEnabled(client, auth.tenantId);
    const identity = await home.operationalFunction(client, auth.tenantId, auth.userId);

    /*
     * Una función de Caja sin módulo de Caja activo no puede operar: se
     * presenta como General para no prometer una caja que no existe.
     */
    const functionCode: OperationalFunctionCode =
      (!cashEnabled || !can(req, 'cash.view')) && (identity.functionCode === 'CASHIER' || identity.functionCode === 'CASH_OFFICER')
        ? 'GENERAL'
        : identity.functionCode;

    const base = {
      operationalDate: today,
      functionCode,
      identity: {
        cashierCode: identity.cashierCode,
        branchName: context.branches.find((branch) => branch.isPrimary)?.name
          ?? context.branches.find((branch) => branch.isMain)?.name
          ?? null
      }
    };

    switch (functionCode) {
      case 'CASHIER':
        return { ...base, ...(await cashierHome(req, client, auth.tenantId, auth.userId, today)) };
      case 'CASH_OFFICER':
        return { ...base, ...(await cashOfficerHome(req, client, auth.tenantId, auth.userId, today)) };
      case 'BUSINESS_OFFICER':
        return { ...base, ...(await businessOfficerHome(req, client, auth.tenantId, auth.userId, today)) };
      default:
        return { ...base, ...generalHome(req) };
    }
  });
}

// ---------------------------------------------------------------------------
// Cajero
// ---------------------------------------------------------------------------

/**
 * Punto en que está la jornada del cajero, con una sola palabra por caso.
 *
 * Se deriva del estado real de `cash_sessions` y de la fecha operativa; no
 * es un estado nuevo ni se guarda. La pantalla lo usa para decidir qué
 * acción va primero y qué se explica.
 */
export type CashierWorkspaceState =
  | 'NO_ASSIGNMENT'
  | 'NO_SESSION'
  | 'PENDING_FUNDING'
  | 'OPEN'
  | 'CLOSURE_OVERDUE'
  | 'IN_REVIEW'
  | 'APPROVED'
  | 'REJECTED';

export interface CashierCashFlows {
  opening: string;
  cashPayments: string;
  cashPaymentCount: number;
  otherPayments: string;
  otherPaymentCount: number;
  /** Fondos adicionales, traslados recibidos y otros ingresos a la gaveta. */
  inflows: string;
  /** Devoluciones al oficial, traslados enviados, retiros y gastos. */
  outflows: string;
  /** Apertura + cobros en efectivo + entradas − salidas. */
  expected: string;
}

async function cashierHome(
  req: Request,
  client: Parameters<typeof home.cashierAssignment>[0],
  tenantId: string,
  userId: string,
  today: string
) {
  // Una sola conexión: las lecturas van en orden, no en paralelo.
  const assignment = await home.cashierAssignment(client, tenantId, userId);
  const session = await home.cashierLiveSession(client, tenantId, userId);
  const deliveries = await home.cashierDeliveriesToConfirm(client, tenantId, userId);
  const transfers = await home.cashierTransfersToReceive(client, tenantId, userId);
  const differences = await home.cashierDifferencesToExplain(client, tenantId, userId);
  const differencesInReview = Math.max(
    0, (await cashiers.unresolvedDifferencesForCashier(client, tenantId, userId)) - differences.length
  );

  let expectedCash: string | null = null;
  let cashFlows: CashierCashFlows | null = null;
  let recentActivity: home.CashierActivityRow[] = [];
  if (session) {
    const summary = await cash.sessionSummary(client, tenantId, session.id);
    const flows = await home.cashierSessionFlows(client, tenantId, session.id);
    const activity = await home.cashierRecentActivity(client, tenantId, session.id, 8, {
      clientsVisible: can(req, 'clients.view'),
      readArchivedClients: canReadArchivedClients(authOf(req).permissions),
      assignedOnly: assignedPortfolioOnly(req), userId
    });
    expectedCash = summary.find((line) => line.code === 'CASH')?.expectedAmount ?? null;
    recentActivity = activity;
    const inflows = moneyToMinor(flows.movementsIn) + moneyToMinor(flows.custodyIn);
    const outflows = moneyToMinor(flows.movementsOut) + moneyToMinor(flows.custodyOut);
    cashFlows = {
      opening: flows.openingAmount,
      cashPayments: flows.cashPayments,
      cashPaymentCount: flows.cashPaymentCount,
      otherPayments: flows.otherPayments,
      otherPaymentCount: flows.otherPaymentCount,
      inflows: minorToMoneyText(inflows),
      outflows: minorToMoneyText(outflows),
      expected: minorToMoneyText(
        moneyToMinor(flows.openingAmount) + moneyToMinor(flows.cashPayments) + inflows - outflows
      )
    };
  }

  const sessionOpen = session !== null && LIVE_SESSION.has(session.status);
  // Una jornada de un día anterior que sigue viva ya debió cerrarse.
  const closurePending = session !== null && (
    (sessionOpen && session.operationalDate < today)
    || session.status === 'REJECTED'
  );

  const state: CashierWorkspaceState = !session
    ? (assignment ? 'NO_SESSION' : 'NO_ASSIGNMENT')
    : session.status === 'PENDING_FUNDING' ? 'PENDING_FUNDING'
      : session.status === 'REJECTED' ? 'REJECTED'
        : sessionOpen ? (session.operationalDate < today ? 'CLOSURE_OVERDUE' : 'OPEN')
          : session.status === 'APPROVED' ? 'APPROVED'
            : 'IN_REVIEW';

  const operate = can(req, 'cash.sessions.operate');

  /*
   * Pendientes: solo hechos que esperan una acción del cajero, uno por
   * hecho y con su acción. Lo que espera a otra persona (cierre en revisión,
   * fondo que aún no llega) se cuenta en el estado, no aquí.
   */
  const pending: HomePending[] = [];
  if (operate) {
    for (const delivery of deliveries) {
      pending.push({
        code: 'DELIVERY_TO_CONFIRM', count: 1, severity: 'WARNING',
        label: `Entrega de efectivo de ${delivery.actorName ?? 'tu oficial'}`,
        reference: delivery.reference, amount: delivery.amount, currency: delivery.currency,
        actionLabel: 'Recibir', route: '/caja', query: { entrega: delivery.id }
      });
    }
    for (const transfer of transfers) {
      pending.push({
        code: 'TRANSFER_TO_RECEIVE', count: 1, severity: 'WARNING',
        label: `Traslado en camino de ${transfer.actorName ?? 'tu oficial'}`,
        reference: transfer.reference, amount: transfer.amount, currency: transfer.currency,
        actionLabel: 'Recibir', route: '/caja', query: { vista: 'cash', foco: 'traslados' }
      });
    }
    for (const difference of differences) {
      pending.push({
        code: 'DIFFERENCE_TO_EXPLAIN', count: 1, severity: 'CRITICAL',
        label: `Diferencia de caja por explicar · ${difference.reference}`,
        amount: difference.amount, currency: difference.currency,
        actionLabel: 'Explicar', route: '/caja', query: { vista: 'reconciliation', diferencia: difference.id }
      });
    }
    if (session && state === 'REJECTED') {
      pending.push({
        code: 'CLOSURE_REJECTED', count: 1, severity: 'CRITICAL',
        label: 'Tu cierre fue rechazado: cuenta de nuevo y vuelve a declararlo',
        reference: session.sessionCode,
        actionLabel: 'Corregir', route: '/caja', query: { sesion: session.id }
      });
    }
    if (session && state === 'CLOSURE_OVERDUE') {
      pending.push({
        code: 'CLOSURE_OVERDUE', count: 1, severity: 'CRITICAL',
        label: `Jornada del ${session.operationalDate} sin cerrar`,
        reference: session.sessionCode,
        actionLabel: 'Cerrar', route: '/caja', query: { sesion: session.id }
      });
    }
  }

  /*
   * Acciones: solo las que proceden ahora. Una acción imposible en este
   * estado no se ofrece; el estado ya dice qué se está esperando.
   */
  const actions: HomeAction[] = [];
  const openingDelivery = deliveries[0] ?? null;
  if (state === 'OPEN' && can(req, 'payments.create')) {
    actions.push({ code: 'REGISTER_PAYMENT', label: 'Registrar pago', route: '/pagos', query: { accion: 'nuevo' }, enabled: true, tone: 'primary' });
  }
  if ((state === 'NO_SESSION' || state === 'PENDING_FUNDING') && openingDelivery && operate) {
    actions.push({ code: 'CONFIRM_OPENING', label: 'Abrir caja: confirmar fondo', route: '/caja', query: { entrega: openingDelivery.id }, enabled: true, tone: 'primary' });
  } else if (state === 'NO_SESSION' && !openingDelivery && can(req, 'cash.sessions.open') && !assignment) {
    actions.push({ code: 'OPEN_SESSION', label: 'Abrir caja', route: '/caja', enabled: true, tone: 'primary' });
  }
  if ((state === 'CLOSURE_OVERDUE' || state === 'REJECTED') && session && operate) {
    actions.push({ code: 'CLOSE_SESSION', label: state === 'REJECTED' ? 'Corregir cierre' : 'Cerrar caja', route: '/caja', query: { sesion: session.id }, enabled: true, tone: 'primary' });
  }
  if (can(req, 'clients.view')) {
    actions.push({ code: 'FIND_CLIENT', label: 'Buscar cliente', route: '/clientes', enabled: true, tone: 'secondary' });
  }
  if (can(req, 'payments.view')) {
    actions.push({ code: 'VIEW_RECEIPTS', label: 'Ver recibos', route: '/pagos', enabled: true, tone: 'secondary' });
  }
  if (state === 'OPEN' && operate) {
    actions.push({ code: 'CASH_HANDOVER', label: 'Entregar/recibir efectivo', route: '/caja', enabled: true, tone: 'secondary' });
  }
  if (pending.length && can(req, 'dashboard.view')) {
    actions.push({ code: 'VIEW_PENDING', label: 'Ver pendientes', route: '/mis-tareas', enabled: true, tone: 'secondary' });
  }
  if (state === 'OPEN' && session && operate) {
    actions.push({ code: 'CLOSE_SESSION', label: 'Cerrar caja', route: '/caja', query: { sesion: session.id }, enabled: true, tone: 'secondary' });
  }

  return {
    cashier: {
      assignment,
      session: session ? { ...session, expectedCash, cashFlows } : null,
      state,
      /** Fondo inicial que espera el recuento del cajero, si lo hay. */
      openingDelivery: openingDelivery
        ? { id: openingDelivery.id, reference: openingDelivery.reference, amount: openingDelivery.amount, currency: openingDelivery.currency, officerName: openingDelivery.actorName }
        : null,
      recentActivity,
      closurePending,
      differences: differences.length,
      differencesInReview
    },
    pending,
    actions
  };
}

// ---------------------------------------------------------------------------
// Oficial de caja
// ---------------------------------------------------------------------------

async function cashOfficerHome(
  req: Request,
  client: Parameters<typeof home.officerCounts>[0],
  tenantId: string,
  userId: string,
  today: string
) {
  const context = branchContextOf(req);
  const officerBranch = await home.officerBranch(client, tenantId, userId);
  /*
   * Alcance: la sucursal de su habilitación. Sin habilitación vigente cae al
   * alcance de sucursal de la sesión, que nunca supera lo autorizado.
   */
  const branchIds = officerBranch
    ? [officerBranch.branchId]
    : context.branchId
      ? [context.branchId]
      : context.canViewAll ? [] : context.allowedBranchIds;

  const [registers, counts, custody] = await Promise.all([
    home.registerStates(client, { tenantId, branchIds, operationalDate: today }),
    home.officerCounts(client, { tenantId, userId, branchIds }),
    home.officerLiveCustody(client, tenantId, userId)
  ]);

  const pending: HomePending[] = [];
  const push = (
    code: string, count: number, severity: HomePending['severity'],
    singular: string, pluralForm: string, route: string, query?: Record<string, string>
  ) => {
    if (count > 0) pending.push({ code, count, severity, label: plural(count, singular, pluralForm), route, query });
  };
  push('SESSIONS_TO_REVIEW', counts.sessionsToReview, 'WARNING', 'cierre por revisar', 'cierres por revisar', '/caja', { vista: 'sessions' });
  push('SESSIONS_TO_CLOSE', counts.sessionsToClose, 'WARNING', 'jornada aprobada por cerrar', 'jornadas aprobadas por cerrar', '/caja', { vista: 'sessions' });
  push('DIFFERENCES_TO_DECIDE', counts.differencesToDecide, 'CRITICAL', 'diferencia de caja sin resolver', 'diferencias de caja sin resolver', '/caja', { vista: 'reconciliation' });
  push('TRANSFERS_TO_APPROVE', counts.transfersToApprove, 'WARNING', 'traslado por aprobar', 'traslados por aprobar', '/caja', { vista: 'cash' });
  push('TRANSFERS_TO_DISPATCH', counts.transfersToDispatch, 'INFO', 'traslado por despachar', 'traslados por despachar', '/caja', { vista: 'cash' });
  push('TRANSFERS_TO_RECEIVE', counts.transfersToReceive, 'WARNING', 'traslado en tránsito por recibir', 'traslados en tránsito por recibir', '/caja', { vista: 'cash' });
  push('DELIVERIES_AWAITING_CASHIER', counts.deliveriesAwaitingCashier, 'INFO', 'entrega esperando confirmación del cajero', 'entregas esperando confirmación del cajero', '/caja');
  push('RETURNS_TO_CONFIRM', counts.returnsToConfirm, 'WARNING', 'devolución de efectivo por confirmar', 'devoluciones de efectivo por confirmar', '/caja');
  push('LIMIT_EXCEPTIONS', counts.limitExceptionsPending, 'WARNING', 'excepción de límite por decidir', 'excepciones de límite por decidir', '/caja', { vista: 'administration' });
  push('AUDITS_OPEN', counts.auditsOpen, 'INFO', 'arqueo en curso', 'arqueos en curso', '/caja', { vista: 'reconciliation' });

  const custodyOpen = custody !== null && LIVE_SESSION.has(custody.status);
  const actions: HomeAction[] = [];
  if (can(req, 'cash.custody.open')) {
    actions.push({
      code: 'OPEN_CUSTODY', label: 'Abrir custodia', route: '/caja', tone: 'primary',
      enabled: custody === null,
      reason: custody === null ? undefined : `Ya tienes la custodia ${custody.custodyCode} ${custodyOpen ? 'abierta' : 'en cierre'}.`
    });
  }
  if (can(req, 'cash.sessions.fund')) {
    actions.push({
      code: 'FUND_CASHIER', label: 'Entregar fondo a cajero', route: '/caja', tone: custody === null ? 'secondary' : 'primary',
      enabled: custodyOpen,
      reason: custodyOpen ? undefined : 'Abre tu custodia del día antes de entregar fondos.'
    });
  }
  if (can(req, 'cash.sessions.review')) {
    actions.push({
      code: 'REVIEW_CLOSURES', label: 'Revisar cierres', route: '/caja', query: { vista: 'sessions' }, tone: 'secondary',
      enabled: counts.sessionsToReview > 0,
      reason: counts.sessionsToReview > 0 ? undefined : 'No hay cierres esperando revisión.'
    });
  }
  if (can(req, 'cash.differences.review') || can(req, 'cash.differences.approve')) {
    actions.push({
      code: 'DECIDE_DIFFERENCES', label: 'Resolver diferencias', route: '/caja', query: { vista: 'reconciliation' }, tone: 'secondary',
      enabled: counts.differencesToDecide > 0,
      reason: counts.differencesToDecide > 0 ? undefined : 'No hay diferencias sin resolver.'
    });
  }
  if (can(req, 'cash.view')) {
    actions.push({ code: 'TRANSFERS', label: 'Traslados y bóveda', route: '/caja', query: { vista: 'cash' }, enabled: true, tone: 'secondary' });
  }
  if (can(req, 'cash.reports.view')) {
    actions.push({ code: 'CASH_REPORT', label: 'Reporte del día', route: '/caja', query: { vista: 'sessions' }, enabled: true, tone: 'secondary' });
  }

  return {
    cashOfficer: {
      branchName: officerBranch?.branchName ?? null,
      custody,
      registers: registers.map((register) => ({
        ...register,
        state: registerState(register.sessionStatus)
      })),
      counts
    },
    pending,
    actions
  };
}

/** Estado legible de una caja a partir de su jornada viva. */
export function registerState(sessionStatus: string | null):
  'NOT_OPENED' | 'PENDING_FUNDING' | 'OPEN' | 'CLOSURE_PENDING' | 'APPROVED' | 'REJECTED' | 'CLOSED' {
  switch (sessionStatus) {
    case null: return 'NOT_OPENED';
    case 'PENDING_FUNDING': return 'PENDING_FUNDING';
    case 'OPEN':
    case 'REOPENED': return 'OPEN';
    case 'SUBMITTED':
    case 'UNDER_REVIEW': return 'CLOSURE_PENDING';
    case 'APPROVED': return 'APPROVED';
    case 'REJECTED': return 'REJECTED';
    default: return 'CLOSED';
  }
}

// ---------------------------------------------------------------------------
// Oficial de negocios
// ---------------------------------------------------------------------------

async function businessOfficerHome(
  req: Request,
  client: Parameters<typeof home.officerPortfolio>[0],
  tenantId: string,
  userId: string,
  today: string
) {
  const detailScope = {
    clientsVisible: can(req, 'clients.view'),
    loansVisible: can(req, 'loans.view') || can(req, 'collections.view'),
    readArchivedClients: canReadArchivedClients(authOf(req).permissions),
    assignedOnly: assignedPortfolioOnly(req)
  };
  const [portfolio, tasks, promises] = await Promise.all([
    home.officerPortfolio(client, { tenantId, userId, operationalDate: today }),
    can(req, 'agenda.view')
      ? home.todayTasks(client, { tenantId, userId, operationalDate: today, ...detailScope })
      : Promise.resolve({ items: [], overdueCount: 0, todayCount: 0 }),
    detailScope.clientsVisible && can(req, 'collections.view')
      ? home.promisesDueToday(client, { tenantId, userId, operationalDate: today, readArchivedClients: detailScope.readArchivedClients })
      : Promise.resolve([])
  ]);

  const pending: HomePending[] = [];
  const push = (
    code: string, count: number, severity: HomePending['severity'],
    singular: string, pluralForm: string, route: string, query?: Record<string, string>
  ) => {
    if (count > 0) pending.push({ code, count, severity, label: plural(count, singular, pluralForm), route, query });
  };
  push('OVERDUE_LOANS', portfolio.overdueLoans, 'CRITICAL', 'préstamo en mora en tu cartera', 'préstamos en mora en tu cartera', '/cobranza', { filtro: 'vencidas' });
  push('DUE_TODAY', portfolio.dueToday, 'WARNING', 'cuota vence hoy', 'cuotas vencen hoy', '/cobranza', { filtro: 'proximas' });
  push('PROMISES_TODAY', portfolio.promisesToday, 'WARNING', 'promesa de pago para hoy', 'promesas de pago para hoy', '/cobranza', { filtro: 'promesas-proximas' });
  push('BROKEN_PROMISES', portfolio.brokenPromises, 'CRITICAL', 'promesa incumplida', 'promesas incumplidas', '/cobranza', { filtro: 'promesas-incumplidas' });
  push('PENDING_APPROVAL', portfolio.pendingApproval, 'INFO', 'solicitud esperando aprobación', 'solicitudes esperando aprobación', '/prestamos', { estado: 'PENDING_APPROVAL' });
  push('PENDING_DOCUMENTS', portfolio.pendingDocuments, 'WARNING', 'préstamo aprobado con documentos faltantes', 'préstamos aprobados con documentos faltantes', '/prestamos', { estado: 'APPROVED_PENDING_DOCUMENTS' });
  push('READY_FOR_DISBURSEMENT', portfolio.readyForDisbursement, 'INFO', 'préstamo listo para desembolsar', 'préstamos listos para desembolsar', '/prestamos', { estado: 'READY_FOR_DISBURSEMENT' });
  push('TASKS_OVERDUE', tasks.overdueCount, 'WARNING', 'tarea atrasada', 'tareas atrasadas', '/mis-tareas');

  const actions: HomeAction[] = [];
  if (can(req, 'clients.create')) {
    actions.push({ code: 'NEW_CLIENT', label: 'Nuevo cliente', route: '/clientes', query: { accion: 'nuevo' }, enabled: true, tone: 'primary' });
  }
  if (can(req, 'loans.create')) {
    actions.push({ code: 'NEW_LOAN', label: 'Nuevo préstamo', route: '/prestamos', query: { accion: 'nuevo' }, enabled: true, tone: actions.length ? 'secondary' : 'primary' });
  }
  if (can(req, 'payments.create')) {
    actions.push({ code: 'REGISTER_PAYMENT', label: 'Registrar pago', route: '/pagos', query: { accion: 'nuevo' }, enabled: true, tone: 'secondary' });
  }
  if (can(req, 'collections.view')) {
    actions.push({ code: 'COLLECTIONS', label: 'Cobranza', route: '/cobranza', enabled: true, tone: 'secondary' });
  }
  if (can(req, 'agenda.view')) {
    actions.push({ code: 'AGENDA', label: 'Mis tareas', route: '/mis-tareas', enabled: true, tone: 'secondary' });
  }

  return {
    businessOfficer: { portfolio, tasks, promises },
    pending,
    actions
  };
}

// ---------------------------------------------------------------------------
// General / administrativo
// ---------------------------------------------------------------------------

/**
 * Sin función especializada solo hay acciones por permiso. Los pendientes
 * los aporta el centro de tareas (`/operations/pending-work`), que ya filtra
 * por permiso y por módulo de Caja; el resumen numérico sigue en `/dashboard`.
 */
function generalHome(req: Request) {
  const actions: HomeAction[] = [];
  if (can(req, 'loans.create')) {
    actions.push({ code: 'NEW_LOAN', label: 'Nuevo préstamo', route: '/prestamos', query: { accion: 'nuevo' }, enabled: true, tone: 'primary' });
  }
  if (can(req, 'clients.create')) {
    actions.push({ code: 'NEW_CLIENT', label: 'Nuevo cliente', route: '/clientes', query: { accion: 'nuevo' }, enabled: true, tone: actions.length ? 'secondary' : 'primary' });
  }
  if (can(req, 'payments.create')) {
    actions.push({ code: 'REGISTER_PAYMENT', label: 'Registrar pago', route: '/pagos', query: { accion: 'nuevo' }, enabled: true, tone: actions.length ? 'secondary' : 'primary' });
  }
  if (can(req, 'collections.view')) {
    actions.push({ code: 'COLLECTIONS', label: 'Cobranza', route: '/cobranza', enabled: true, tone: 'secondary' });
  }
  if (can(req, 'reports.view')) {
    actions.push({ code: 'REPORTS', label: 'Reportes', route: '/reportes', enabled: true, tone: 'secondary' });
  }
  if (can(req, 'team.view')) {
    actions.push({ code: 'TEAM', label: 'Usuarios', route: '/usuarios', enabled: true, tone: 'secondary' });
  }
  return { pending: [] as HomePending[], actions };
}

/**
 * Contexto operativo de quien entra, para la barra superior: empresa,
 * sucursal, fecha operativa, caja, código de cajero y función. Ligero a
 * propósito: se pide al entrar y al cambiar de sucursal.
 */
export async function getOperationalContext(req: Request) {
  const auth = authOf(req);
  const context = branchContextOf(req);
  return dashboardRepository.withTenant(auth.tenantId, async (client) => {
    const today = await cash.operationalDate(client, auth.tenantId);
    const cashEnabled = await cash.cashModuleEnabled(client, auth.tenantId);
    const identity = await home.operationalFunction(client, auth.tenantId, auth.userId);
    const functionCode: OperationalFunctionCode =
      !cashEnabled && (identity.functionCode === 'CASHIER' || identity.functionCode === 'CASH_OFFICER')
        ? 'GENERAL'
        : identity.functionCode;
    const selected = context.branchId
      ? context.branches.find((branch) => branch.id === context.branchId) ?? null
      : null;
    const primary = context.branches.find((branch) => branch.isPrimary)
      ?? context.branches.find((branch) => branch.isMain) ?? null;
    let register: { name: string; code: string; branchName: string } | null = null;
    let session: { id: string; status: string; sessionCode: string } | null = null;
    if (functionCode === 'CASHIER') {
      const assignment = await home.cashierAssignment(client, auth.tenantId, auth.userId);
      if (assignment) register = { name: assignment.registerName, code: assignment.registerCode, branchName: assignment.branchName };
      const live = await home.cashierLiveSession(client, auth.tenantId, auth.userId);
      if (live) session = { id: live.id, status: live.status, sessionCode: live.sessionCode };
    }
    return {
      operationalDate: today,
      functionCode,
      cashierCode: identity.cashierCode,
      /** Sucursal elegida en la barra, o null si se miran todas. */
      branch: selected ? { id: selected.id, name: selected.name } : null,
      /** Sucursal propia de la persona, para cuando mira todas. */
      primaryBranch: primary ? { id: primary.id, name: primary.name } : null,
      viewingAllBranches: !context.branchId && context.canViewAll,
      register,
      session
    };
  });
}
