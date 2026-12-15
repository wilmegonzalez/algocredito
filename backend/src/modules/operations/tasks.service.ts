import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { assertAuthorizedBranch, branchContextOf } from '../branches/branch-access.service.js';
import { cashModuleEnabled, operationalDate as tenantOperationalDate } from '../cash/cash.repository.js';
import { booleanQueryFlag } from '../../shared/http/query-flags.js';
import { hasCollateralRenewalTasks } from '../guarantees/collateral-valuation.service.js';
import { complianceReminders } from '../compliance/compliance-reminders.service.js';
import { operationsRepository } from './operations.repository.js';
import * as inbox from './work-inbox.repository.js';
import * as approvals from './approvals.repository.js';
import * as tasksRepository from './tasks.repository.js';

/**
 * «Mis tareas»: un solo centro para todo lo que espera acción.
 *
 * No hay tabla de tareas. Cada fila se deriva de un hecho del sistema —una
 * cuota vencida, un cierre sin revisar, una entrega sin confirmar, una
 * solicitud sin aprobar— y desaparece cuando el hecho se resuelve. La única
 * fuente con «completado» propio es la agenda, porque una visita o una
 * llamada no dejan otra huella.
 *
 * Tres filtros gobiernan, todos en el servidor: el **permiso** decide qué
 * fuentes se consultan; la **sucursal** acota cada consulta; la **función
 * operativa** no se consulta como tal —lo que el cajero ve es lo que le
 * está asignado (sus entregas, su jornada, sus diferencias), y lo que ve el
 * oficial es lo que sus permisos le dejan revisar—.
 *
 * Cada tarea lleva a la pantalla donde se actúa, con el expediente ya
 * abierto o ya filtrado. Nunca a una lista para volver a buscar.
 */

export type TaskStatus = 'PENDING' | 'URGENT' | 'OVERDUE' | 'COMPLETED';
export type TaskPriority = 'LOW' | 'NORMAL' | 'HIGH' | 'CRITICAL';

export interface UnifiedTask {
  /** Estable entre cargas: `código:entidad`. */
  id: string;
  code: string;
  kindLabel: string;
  title: string;
  subtitle: string | null;
  entityKind: string;
  entityId: string;
  clientName: string | null;
  loanNumber: string | null;
  branchName: string | null;
  priority: TaskPriority;
  dueDate: string | null;
  /** Días de atraso respecto a la fecha operativa; negativo = aún no vence. */
  daysOverdue: number | null;
  status: TaskStatus;
  amount: number | null;
  currency: string | null;
  action: { label: string; route: string; query?: Record<string, string> };
  /** Solo la agenda: se completa desde aquí mismo. */
  completable?: boolean;
  completedAt?: string | null;
  /** Cuenta para el contador global. Lo puramente informativo no. */
  requiresAction: boolean;
}

export const tasksQuerySchema = z.object({
  filter: z.enum(['ALL', 'PENDING', 'URGENT', 'OVERDUE', 'COMPLETED']).default('ALL'),
  branchId: z.string().guid('Invalid uuid').optional(),
  mine: booleanQueryFlag(false),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(200).default(100)
}).strict();

function can(req: Request, permission: string): boolean {
  const auth = authOf(req);
  return auth.isTenantOwner === true || hasPermission(auth, permission);
}

function daysBetween(operationalDate: string, date: string | null): number | null {
  if (!date) return null;
  const today = Date.parse(`${operationalDate}T00:00:00Z`);
  const target = Date.parse(`${date.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(today) || Number.isNaN(target)) return null;
  return Math.round((today - target) / 86_400_000);
}

/** Estado a partir del atraso y de la gravedad. */
function statusOf(daysOverdue: number | null, priority: TaskPriority): TaskStatus {
  if (daysOverdue !== null && daysOverdue > 0) return 'OVERDUE';
  if (daysOverdue === 0 || priority === 'CRITICAL') return 'URGENT';
  return 'PENDING';
}

// ---------------------------------------------------------------------------
// Catálogo de la cartera (reutiliza work-inbox)
// ---------------------------------------------------------------------------

const PORTFOLIO_KINDS: {
  code: string; kindLabel: string; priority: TaskPriority; permission: string;
  requiresAction: boolean; actionLabel: string;
  load: typeof inbox.overdueInstallments;
  route: (item: inbox.WorkInboxItem) => { route: string; query?: Record<string, string> };
}[] = [
  { code: 'OVERDUE_INSTALLMENTS', kindLabel: 'Cuota vencida', priority: 'CRITICAL', permission: 'collections.view', requiresAction: true, actionLabel: 'Gestionar cobro', load: inbox.overdueInstallments, route: (i) => ({ route: `/prestamos/${i.loanId}` }) },
  { code: 'UPCOMING_INSTALLMENTS', kindLabel: 'Cuota próxima', priority: 'NORMAL', permission: 'collections.view', requiresAction: false, actionLabel: 'Ver préstamo', load: inbox.upcomingInstallments, route: (i) => ({ route: `/prestamos/${i.loanId}` }) },
  { code: 'BROKEN_PROMISES', kindLabel: 'Promesa de pago', priority: 'CRITICAL', permission: 'collections.view', requiresAction: true, actionLabel: 'Revisar', load: inbox.brokenPromises, route: (i) => ({ route: '/cobranza', query: { buscar: i.loanNumber ?? i.clientName } }) },
  { code: 'LOANS_PENDING_DISBURSEMENT', kindLabel: 'Desembolso pendiente', priority: 'HIGH', permission: 'loans.disburse', requiresAction: true, actionLabel: 'Desembolsar', load: inbox.loansPendingDisbursement, route: (i) => ({ route: `/prestamos/${i.loanId}` }) },
  { code: 'LOANS_PENDING_APPROVAL', kindLabel: 'Solicitud por aprobar', priority: 'HIGH', permission: 'loans.approve', requiresAction: true, actionLabel: 'Aprobar', load: inbox.loansPendingApproval, route: (i) => ({ route: `/prestamos/${i.loanId}` }) },
  { code: 'LOANS_PENDING_DOCUMENTS', kindLabel: 'Documento faltante', priority: 'HIGH', permission: 'loans.view', requiresAction: true, actionLabel: 'Completar', load: inbox.loansPendingDocuments, route: (i) => ({ route: `/prestamos/${i.loanId}` }) },
  { code: 'CLIENTS_PENDING_APPROVAL', kindLabel: 'Cliente por aprobar', priority: 'HIGH', permission: 'clients.approve', requiresAction: true, actionLabel: 'Revisar cliente', load: inbox.clientsPendingApproval, route: (i) => ({ route: `/clientes/${i.clientId}` }) }
];

// ---------------------------------------------------------------------------
// Catálogo de Caja
// ---------------------------------------------------------------------------

const CASH_KINDS: {
  code: string; kindLabel: string; priority: TaskPriority; actionLabel: string;
  /** Alguno de estos permisos. */
  permissions: string[];
  load: (client: PoolClient, scope: tasksRepository.CashTaskScope) => Promise<tasksRepository.CashTaskRow[]>;
  route: (row: tasksRepository.CashTaskRow) => { route: string; query?: Record<string, string> };
  /** Qué se muestra como título: quién o qué. */
  title: (row: tasksRepository.CashTaskRow) => string;
}[] = [
  { code: 'CASH_DELIVERY_TO_CONFIRM', kindLabel: 'Entrega de efectivo', priority: 'HIGH', actionLabel: 'Confirmar', permissions: ['cash.sessions.operate'], load: tasksRepository.deliveriesToConfirm, route: () => ({ route: '/caja' }), title: (r) => `De ${r.actorName ?? 'oficial'} · ${r.reference}` },
  { code: 'CASH_SESSION_TO_CLOSE', kindLabel: 'Cierre de caja', priority: 'CRITICAL', actionLabel: 'Cerrar', permissions: ['cash.sessions.operate'], load: tasksRepository.ownSessionsToClose, route: (r) => ({ route: '/caja', query: { sesion: r.id } }), title: (r) => `${r.actorName ?? 'Caja'} · ${r.reference}` },
  { code: 'CASH_DIFFERENCE_TO_EXPLAIN', kindLabel: 'Diferencia de caja', priority: 'CRITICAL', actionLabel: 'Explicar', permissions: ['cash.sessions.operate'], load: (c, s) => tasksRepository.differences(c, s, true), route: (r) => ({ route: '/caja', query: { vista: 'reconciliation', diferencia: r.id } }), title: (r) => r.reference },
  { code: 'CASH_SESSION_TO_REVIEW', kindLabel: 'Cierre por revisar', priority: 'HIGH', actionLabel: 'Revisar', permissions: ['cash.sessions.review'], load: tasksRepository.sessionsToReview, route: (r) => ({ route: '/caja', query: { vista: 'sessions', sesion: r.id } }), title: (r) => `${r.reference} · ${r.actorName ?? ''}`.trim() },
  { code: 'CASH_SESSION_APPROVED', kindLabel: 'Jornada por cerrar', priority: 'HIGH', actionLabel: 'Cerrar', permissions: ['cash.sessions.approve'], load: tasksRepository.sessionsToClose, route: (r) => ({ route: '/caja', query: { vista: 'sessions', sesion: r.id } }), title: (r) => `${r.reference} · ${r.actorName ?? ''}`.trim() },
  { code: 'CASH_DIFFERENCE_TO_DECIDE', kindLabel: 'Diferencia por resolver', priority: 'CRITICAL', actionLabel: 'Resolver', permissions: ['cash.differences.review', 'cash.differences.approve'], load: (c, s) => tasksRepository.differences(c, s, false), route: (r) => ({ route: '/caja', query: { vista: 'reconciliation', diferencia: r.id } }), title: (r) => `${r.reference}${r.actorName ? ' · ' + r.actorName : ''}` },
  { code: 'CASH_RETURN_TO_CONFIRM', kindLabel: 'Devolución de efectivo', priority: 'HIGH', actionLabel: 'Confirmar', permissions: ['cash.sessions.fund'], load: tasksRepository.returnsToConfirm, route: () => ({ route: '/caja' }), title: (r) => `De ${r.actorName ?? 'cajero'} · ${r.reference}` },
  { code: 'CASH_TRANSFER_TO_APPROVE', kindLabel: 'Traslado por aprobar', priority: 'HIGH', actionLabel: 'Aprobar', permissions: ['cash.transfers.approve'], load: (c, s) => tasksRepository.transfers(c, s, 'APPROVE'), route: () => ({ route: '/caja', query: { vista: 'cash' } }), title: (r) => r.reference },
  { code: 'CASH_TRANSFER_TO_DISPATCH', kindLabel: 'Traslado por despachar', priority: 'HIGH', actionLabel: 'Despachar', permissions: ['cash.transfers.request', 'cash.sessions.fund', 'cash.sessions.operate'], load: (c, s) => tasksRepository.transfers(c, s, 'DISPATCH'), route: () => ({ route: '/caja', query: { vista: 'cash' } }), title: (r) => r.reference },
  { code: 'CASH_TRANSFER_TO_RECEIVE', kindLabel: 'Traslado en tránsito', priority: 'HIGH', actionLabel: 'Confirmar recepción', permissions: ['cash.transfers.request', 'cash.sessions.operate', 'cash.custody.open'], load: (c, s) => tasksRepository.transfers(c, s, 'RECEIVE'), route: () => ({ route: '/caja', query: { vista: 'cash' } }), title: (r) => r.reference }
];

// ---------------------------------------------------------------------------
// Aprobaciones que la cartera no lista (reutiliza approvals)
// ---------------------------------------------------------------------------

const APPROVAL_KINDS: {
  kind: approvals.ApprovalKind; code: string; kindLabel: string; permission: string; actionLabel: string;
  route: (item: approvals.ApprovalItem) => { route: string; query?: Record<string, string> };
}[] = [
  { kind: 'WORKOUT', code: 'WORKOUT_PENDING_APPROVAL', kindLabel: 'Reestructuración por aprobar', permission: 'workouts.approve', actionLabel: 'Aprobar', route: (i) => ({ route: `/prestamos/${i['loanId']}/operaciones` }) },
  { kind: 'CASH_EXCEPTION', code: 'CASH_EXCEPTION_PENDING', kindLabel: 'Excepción de límite', permission: 'cash.limits.approve-exception', actionLabel: 'Decidir', route: () => ({ route: '/caja', query: { vista: 'administration' } }) },
  { kind: 'PAYROLL', code: 'PAYROLL_PENDING_APPROVAL', kindLabel: 'Nómina por aprobar', permission: 'payroll.approve', actionLabel: 'Aprobar', route: (i) => ({ route: `/nomina/${i.id}` }) }
];

const AGENDA_TYPE_LABELS: Record<string, string> = {
  VISIT: 'Visita', CALL: 'Llamada', FOLLOW_UP: 'Seguimiento', MEETING: 'Reunión', REMINDER: 'Recordatorio'
};

function agendaPriority(value: string): TaskPriority {
  if (value === 'URGENT' || value === 'CRITICAL') return 'CRITICAL';
  if (value === 'HIGH') return 'HIGH';
  if (value === 'LOW') return 'LOW';
  return 'NORMAL';
}

/** Ruta de una tarea de agenda: el expediente al que se refiere. */
function agendaRoute(task: tasksRepository.AgendaTaskRow): { route: string; query?: Record<string, string> } {
  if (task.loanId) return { route: `/prestamos/${task.loanId}` };
  if (task.clientId) return { route: `/clientes/${task.clientId}` };
  return { route: '/mis-tareas' };
}

/**
 * Solicitud que quien consulta no puede aprobar: la creó (clientes,
 * préstamos y workouts) o, en un préstamo, modificó sus condiciones en el
 * ciclo vigente o no consta quién las modificó. El propietario conserva su
 * excepción. Se informa en la bandeja sin pedir una acción que el backend
 * rechazaría; el motivo viene de la misma regla que aplica la revisión.
 */
function awaitingOtherReviewer(
  row: { ownRequest?: boolean; reviewRestriction?: unknown },
  isOwner: boolean
): string | null {
  if (isOwner) return null;
  if (row.ownRequest === true) return AWAITING_OTHER_REVIEWER;
  if (row.reviewRestriction === 'MATERIAL_EDITOR') return 'No puedes aprobarlo: modificaste sus condiciones';
  if (row.reviewRestriction === 'EVIDENCE_INCOMPLETE') return 'Lo aprueba el propietario';
  return null;
}
const AWAITING_OTHER_REVIEWER = 'Requiere revisión por otro usuario';

export type TasksQuery = z.infer<typeof tasksQuerySchema>;

/** Lee y valida los filtros de la petición. Solo lectura: `req.query` no se toca. */
export function parseTasksQuery(query: unknown): TasksQuery {
  return tasksQuerySchema.parse(query);
}

/** Filtros del contador global: todo lo abierto, sin «mío», tope máximo. */
export const SUMMARY_QUERY: TasksQuery = Object.freeze({ filter: 'ALL', mine: false, limit: 100 }) as TasksQuery;

export async function listTasks(req: Request, query: TasksQuery = parseTasksQuery(req.query)) {
  const auth = authOf(req);
  if (query.branchId) assertAuthorizedBranch(req, query.branchId);
  const context = branchContextOf(req);
  const branchIds = query.branchId
    ? [query.branchId]
    : context.branchId
      ? [context.branchId]
      : context.canViewAll ? [] : context.allowedBranchIds;

  const reminders = query.filter !== 'COMPLETED' && (!query.branchId || query.branchId === context.branchId)
    ? await complianceReminders(req) : [];
  return operationsRepository.withTenant(auth.tenantId, async (client) => {
    const operationalDate = await tenantOperationalDate(client, auth.tenantId);
    const cashEnabled = await cashModuleEnabled(client, auth.tenantId);
    const items: UnifiedTask[] = [];
    const seen = new Set<string>();
    const push = (task: UnifiedTask) => {
      if (seen.has(task.id)) return;
      seen.add(task.id);
      items.push(task);
    };

    for (const reminder of reminders) {
      const program = reminder.code === 'COMPLIANCE_PROGRAM_DUE';
      push({
        id: reminder.code, code: reminder.code, entityKind: 'COMPLIANCE', entityId: reminder.code,
        title: program ? 'Actividades del programa por atender' : 'Revisiones de clientes por atender',
        kindLabel: 'Cumplimiento', subtitle: null, clientName: null, loanNumber: null, branchName: null,
        status: reminder.overdue ? 'OVERDUE' : 'PENDING', priority: 'NORMAL',
        dueDate: null, daysOverdue: null, amount: null, currency: null, requiresAction: true,
        action: { label: 'Consultar', route: program ? '/cumplimiento/programa-anual' : '/cumplimiento',
          ...(program ? {} : { query: { seccion: 'resumen' } }) }
      });
    }

    if (query.filter!=='COMPLETED' && !query.branchId && await hasCollateralRenewalTasks(req,client,query.mine)) {
      push({
        id:'COLLATERAL_REAPPRAISAL',code:'COLLATERAL_REAPPRAISAL',entityKind:'COLLATERAL',entityId:'COLLATERAL_REAPPRAISAL',
        kindLabel:'Garantías',title:'Garantías por revalorar',subtitle:null,clientName:null,loanNumber:null,branchName:null,
        status:'PENDING',priority:'NORMAL',dueDate:null,daysOverdue:null,amount:null,currency:null,requiresAction:true,
        action:{label:'Consultar garantías',route:'/valoracion-garantias',query:{revalorar:'1',...(query.mine ? {mias:'1'} : {})}}
      });
    }

    // --- Cartera -------------------------------------------------------
    const inboxScope: inbox.WorkInboxScope = {
      tenantId: auth.tenantId,
      branchId: query.branchId ?? context.branchId ?? null,
      allowedBranchIds: context.canViewAll ? [] : context.allowedBranchIds,
      userId: auth.userId,
      operationalDate,
      mineOnly: query.mine,
      limitPerGroup: query.limit
    };
    for (const kind of PORTFOLIO_KINDS) {
      if (!can(req, kind.permission)) continue;
      for (const row of await kind.load(client, inboxScope)) {
        const daysOverdue = row.daysOverdue ?? daysBetween(operationalDate, row.referenceDate);
        const awaiting = awaitingOtherReviewer(row, auth.isTenantOwner === true);
        push({
          id: `${kind.code}:${row.entityId}`,
          code: kind.code,
          kindLabel: awaiting ?? kind.kindLabel,
          title: row.clientName,
          subtitle: [row.loanNumber, row.branchName].filter(Boolean).join(' · ') || null,
          entityKind: row.entityKind,
          entityId: row.entityId,
          clientName: row.clientName,
          loanNumber: row.loanNumber,
          branchName: row.branchName,
          priority: kind.priority,
          dueDate: row.referenceDate,
          daysOverdue,
          status: statusOf(daysOverdue, kind.priority),
          amount: row.amount,
          currency: row.currency,
          action: { label: awaiting ? 'Ver solicitud' : kind.actionLabel, ...kind.route(row) },
          requiresAction: awaiting ? false : kind.requiresAction
        });
      }
    }

    // --- Aprobaciones sin fila propia en la cartera ---------------------
    const approvalScope: approvals.ApprovalScope = {
      tenantId: auth.tenantId,
      branchId: query.branchId ?? context.branchId ?? null,
      allowedBranchIds: context.canViewAll ? [] : context.allowedBranchIds,
      userId: auth.userId,
      assignedOnly: assignedPortfolioOnly(req),
      fetchLimit: query.limit
    };
    const approvalLoaders: Record<approvals.ApprovalKind, typeof approvals.pendingWorkouts> = {
      CLIENT: approvals.pendingClients, LOAN: approvals.pendingLoans, WORKOUT: approvals.pendingWorkouts,
      CASH_EXCEPTION: approvals.pendingCashExceptions, PAYROLL: approvals.pendingPayroll
    };
    for (const kind of APPROVAL_KINDS) {
      if (!can(req, kind.permission)) continue;
      if (kind.kind === 'CASH_EXCEPTION' && !cashEnabled) continue;
      for (const row of await approvalLoaders[kind.kind](client, approvalScope)) {
        const daysOverdue = daysBetween(operationalDate, String(row.requestedAt));
        const awaiting = awaitingOtherReviewer(row, auth.isTenantOwner === true);
        push({
          id: `${kind.code}:${row.id}`,
          code: kind.code,
          kindLabel: awaiting ?? kind.kindLabel,
          title: String(row['title'] ?? row['clientName'] ?? kind.kindLabel),
          subtitle: [row['subtitle'], row['branchName']].filter(Boolean).join(' · ') || null,
          entityKind: kind.kind,
          entityId: row.id,
          clientName: (row['clientName'] as string | null) ?? null,
          loanNumber: (row['loanNumber'] as string | null) ?? null,
          branchName: (row['branchName'] as string | null) ?? null,
          priority: 'HIGH',
          dueDate: null,
          daysOverdue,
          // Una aprobación no vence: lleva días esperando, y eso se muestra.
          status: 'PENDING',
          amount: typeof row['amount'] === 'number' ? (row['amount'] as number) : null,
          currency: (row['currency'] as string | null) ?? null,
          action: { label: awaiting ? 'Ver solicitud' : kind.actionLabel, ...kind.route(row) },
          requiresAction: !awaiting
        });
      }
    }

    // --- Caja -----------------------------------------------------------
    if (cashEnabled) {
      const cashScope: tasksRepository.CashTaskScope = {
        tenantId: auth.tenantId, branchIds, userId: auth.userId, operationalDate, limit: query.limit
      };
      for (const kind of CASH_KINDS) {
        if (!kind.permissions.some((permission) => can(req, permission))) continue;
        for (const row of await kind.load(client, cashScope)) {
          const daysOverdue = daysBetween(operationalDate, row.referenceDate);
          push({
            id: `${kind.code}:${row.id}`,
            code: kind.code,
            kindLabel: kind.kindLabel,
            title: kind.title(row),
            subtitle: row.branchName,
            entityKind: kind.code.startsWith('CASH_TRANSFER') ? 'CASH_TRANSFER'
              : kind.code.startsWith('CASH_SESSION') ? 'CASH_SESSION'
                : kind.code.startsWith('CASH_DIFFERENCE') ? 'CASH_DIFFERENCE' : 'CASH_DELIVERY',
            entityId: row.id,
            clientName: null,
            loanNumber: null,
            branchName: row.branchName,
            priority: kind.priority,
            dueDate: row.referenceDate,
            daysOverdue,
            status: kind.priority === 'CRITICAL'
              ? (daysOverdue !== null && daysOverdue > 0 ? 'OVERDUE' : 'URGENT')
              : statusOf(daysOverdue, kind.priority),
            amount: row.amount === null ? null : Number(row.amount),
            currency: row.currency,
            action: { label: kind.actionLabel, ...kind.route(row) },
            requiresAction: true
          });
        }
      }
    }

    // --- Agenda ---------------------------------------------------------
    if (can(req, 'agenda.view')) {
      const completed = query.filter === 'COMPLETED';
      const rows = await tasksRepository.agendaTasks(client, {
        tenantId: auth.tenantId, userId: auth.userId, branchIds, completed, sinceDays: 30, limit: query.limit
      });
      for (const task of rows) {
        const daysOverdue = completed ? null : daysBetween(operationalDate, task.localDate);
        const priority = agendaPriority(task.priority);
        push({
          id: `AGENDA_TASK:${task.id}`,
          code: 'AGENDA_TASK',
          kindLabel: AGENDA_TYPE_LABELS[task.taskType] ?? 'Tarea',
          title: task.title,
          subtitle: [task.clientName, task.loanNumber, task.branchName].filter(Boolean).join(' · ') || null,
          entityKind: 'AGENDA_TASK',
          entityId: task.id,
          clientName: task.clientName,
          loanNumber: task.loanNumber,
          branchName: task.branchName,
          priority,
          dueDate: task.localDate,
          daysOverdue,
          status: completed ? 'COMPLETED' : statusOf(daysOverdue, priority),
          amount: null,
          currency: null,
          action: completed
            ? { label: 'Ver', ...agendaRoute(task) }
            : { label: 'Completar', ...agendaRoute(task) },
          completable: !completed && can(req, 'agenda.complete'),
          completedAt: task.completedAt,
          requiresAction: !completed
        });
      }
    }

    // --- Orden y filtro --------------------------------------------------
    const STATUS_ORDER: Record<TaskStatus, number> = { OVERDUE: 0, URGENT: 1, PENDING: 2, COMPLETED: 3 };
    const PRIORITY_ORDER: Record<TaskPriority, number> = { CRITICAL: 0, HIGH: 1, NORMAL: 2, LOW: 3 };
    items.sort((left, right) =>
      STATUS_ORDER[left.status] - STATUS_ORDER[right.status]
      || PRIORITY_ORDER[left.priority] - PRIORITY_ORDER[right.priority]
      || (right.daysOverdue ?? -1) - (left.daysOverdue ?? -1)
    );

    const open = items.filter((task) => task.status !== 'COMPLETED');
    const counts = {
      all: open.length,
      pending: open.filter((task) => task.status === 'PENDING').length,
      urgent: open.filter((task) => task.status === 'URGENT').length,
      overdue: open.filter((task) => task.status === 'OVERDUE').length,
      completed: items.filter((task) => task.status === 'COMPLETED').length
    };
    const filtered = query.filter === 'ALL'
      ? open
      : items.filter((task) => task.status === query.filter);

    return {
      operationalDate,
      filter: query.filter,
      mine: query.mine,
      items: filtered,
      counts,
      /** Lo que de verdad pide acción: alimenta el contador global. */
      actionable: open.filter((task) => task.requiresAction).length,
      urgent: open.filter((task) => task.requiresAction && task.status !== 'PENDING').length
    };
  });
}

/**
 * Contador para la barra lateral. Mismo cálculo que la lista, con filtros
 * fijos pasados como parámetro: la petición HTTP no se modifica (en Express 5
 * `req.query` es de solo lectura y reasignarlo rompía la ruta).
 */
export async function tasksSummary(req: Request) {
  const result = await listTasks(req, SUMMARY_QUERY);
  return { actionable: result.actionable, urgent: result.urgent, operationalDate: result.operationalDate };
}
