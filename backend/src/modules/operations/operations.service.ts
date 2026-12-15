import type { Request } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import {
  assertAuthorizedBranch,
  branchContextOf
} from '../branches/branch-access.service.js';
import { operationalDate } from '../cash/cash.repository.js';
import { config } from '../../core/config/environment.js';
import * as repository from './operations.repository.js';
import {
  alertDecisionSchema,
  alertListSchema,
  jobListSchema,
  workQuerySchema
} from './operations.schemas.js';

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

function can(req: Request, permission: string): boolean {
  const auth = authOf(req);
  return auth.isTenantOwner === true || hasPermission(auth, permission);
}

/**
 * Catálogo de tareas.
 *
 * Cada entrada dice de qué contador sale, qué permiso hace falta para verla y
 * a dónde lleva. Tenerlo declarado en un solo sitio evita que la pantalla y
 * el backend discrepen sobre qué se muestra a quién.
 */
const WORK_ITEMS: {
  code: string;
  source: string;
  label: (count: number) => string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  permission: string;
  route: string;
  /** Solo aplica cuando la empresa usa el módulo de Caja. */
  requiresCash?: boolean;
}[] = [
  {
    code: 'CLIENTS_PENDING_APPROVAL',
    source: 'clientsPendingApproval',
    label: (count) =>
      count === 1
        ? 'Un cliente espera aprobación'
        : `${count} clientes esperan aprobación`,
    severity: 'WARNING',
    permission: 'clients.approve',
    // Sin filtro: el listado de clientes todavía no sabe filtrar por estado
    // de aprobación —no existe ni en su esquema ni en su repositorio—, y
    // mandar «?estado=» prometería un filtro que la pantalla ignora. Cuando
    // se añada ese filtro, aquí vuelve el parámetro y la prueba de rutas lo
    // exigirá leído.
    route: '/clientes'
  },
  {
    code: 'LOANS_PENDING_APPROVAL',
    source: 'loansPendingApproval',
    label: (count) =>
      count === 1
        ? 'Un préstamo espera aprobación'
        : `${count} préstamos esperan aprobación`,
    severity: 'WARNING',
    permission: 'loans.approve',
    route: '/prestamos?estado=PENDING_APPROVAL'
  },
  {
    code: 'LOANS_PENDING_DOCUMENTS',
    source: 'loansPendingDocuments',
    label: (count) =>
      count === 1
        ? 'Un préstamo aprobado espera documentos'
        : `${count} préstamos aprobados esperan documentos`,
    severity: 'WARNING',
    permission: 'loans.view',
    route: '/prestamos?estado=APPROVED_PENDING_DOCUMENTS'
  },
  {
    code: 'LOANS_PENDING_DISBURSEMENT',
    source: 'loansPendingDisbursement',
    label: (count) =>
      count === 1
        ? 'Un préstamo está listo para desembolsar'
        : `${count} préstamos están listos para desembolsar`,
    severity: 'WARNING',
    permission: 'loans.disburse',
    route: '/prestamos?estado=READY_FOR_DISBURSEMENT'
  },
  {
    code: 'OVERDUE_INSTALLMENTS',
    source: 'overdueInstallments',
    label: (count) =>
      count === 1 ? 'Una cuota está vencida' : `${count} cuotas están vencidas`,
    severity: 'CRITICAL',
    permission: 'collections.view',
    route: '/cobranza?filtro=vencidas'
  },
  {
    code: 'UPCOMING_INSTALLMENTS',
    source: 'upcomingInstallments',
    label: (count) =>
      count === 1
        ? 'Una cuota vence esta semana'
        : `${count} cuotas vencen esta semana`,
    severity: 'INFO',
    permission: 'collections.view',
    route: '/cobranza?filtro=proximas'
  },
  {
    code: 'BROKEN_PROMISES',
    source: 'brokenPromises',
    label: (count) =>
      count === 1
        ? 'Una promesa de pago se incumplió'
        : `${count} promesas de pago se incumplieron`,
    severity: 'CRITICAL',
    permission: 'collections.view',
    route: '/cobranza?filtro=promesas-incumplidas'
  },
  {
    code: 'UPCOMING_PROMISES',
    source: 'upcomingPromises',
    label: (count) =>
      count === 1
        ? 'Una promesa de pago vence pronto'
        : `${count} promesas de pago vencen pronto`,
    severity: 'INFO',
    permission: 'collections.view',
    route: '/cobranza?filtro=promesas-proximas'
  },
  {
    code: 'MY_OPEN_CASH_SESSION',
    source: 'myOpenCashSessions',
    label: () => 'Tienes una jornada de caja abierta',
    severity: 'WARNING',
    permission: 'cash.sessions.operate',
    route: '/caja',
    requiresCash: true
  },
  {
    code: 'CASH_SESSIONS_TO_REVIEW',
    source: 'cashSessionsToReview',
    label: (count) =>
      count === 1
        ? 'Un cuadre espera tu revisión'
        : `${count} cuadres esperan revisión`,
    severity: 'WARNING',
    permission: 'cash.sessions.review',
    route: '/caja?vista=sessions',
    requiresCash: true
  },
  {
    code: 'UNRESOLVED_DIFFERENCES',
    source: 'unresolvedDifferences',
    label: (count) =>
      count === 1
        ? 'Una diferencia de caja sigue sin resolver'
        : `${count} diferencias de caja siguen sin resolver`,
    severity: 'CRITICAL',
    permission: 'cash.differences.view',
    route: '/caja?vista=reconciliation',
    requiresCash: true
  },
  {
    code: 'CRITICAL_FINDINGS',
    source: 'criticalFindings',
    label: (count) =>
      count === 1
        ? 'Una inconsistencia financiera crítica espera revisión'
        : `${count} inconsistencias financieras críticas esperan revisión`,
    severity: 'CRITICAL',
    permission: 'reconciliation.view',
    route: '/operaciones?vista=reconciliation&severidad=CRITICAL'
  },
  {
    code: 'FAILED_JOBS',
    source: 'failedJobs',
    label: (count) =>
      count === 1
        ? 'Un trabajo en segundo plano falló'
        : `${count} trabajos en segundo plano fallaron`,
    severity: 'WARNING',
    permission: 'organization.view',
    // Sin «estado»: la sección de supervisión no tiene todavía filtro por
    // estado de trabajo, y mandarlo prometería algo que la pantalla ignora.
    // La sección sí abre donde toca, que es lo que resuelve el aviso.
    route: '/operaciones?vista=supervision'
  },
  {
    code: 'USERS_WITHOUT_BRANCH',
    source: 'usersWithoutBranch',
    label: (count) =>
      count === 1
        ? 'Un usuario no tiene sucursal asignada y no puede operar'
        : `${count} usuarios no tienen sucursal asignada`,
    severity: 'WARNING',
    permission: 'team.view',
    route: '/usuarios'
  },
  {
    code: 'CRITICAL_ALERTS',
    source: 'criticalAlerts',
    label: (count) =>
      count === 1
        ? 'Hay una alerta operativa crítica'
        : `Hay ${count} alertas operativas críticas`,
    severity: 'CRITICAL',
    permission: 'organization.view',
    route: '/operaciones?vista=supervision&severidad=CRITICAL'
  }
];

/**
 * Tareas pendientes del usuario autenticado.
 *
 * Solo devuelve lo que puede ver: se descarta cada grupo cuyo permiso no
 * tiene, y los de Caja desaparecen si la empresa no usa el módulo. Una
 * empresa que solo registra pagos manuales nunca ve tareas de cuadre.
 */
export async function pendingWork(req: Request) {
  const auth = authOf(req);
  const query = workQuerySchema.parse(req.query);
  if (query.branchId) assertAuthorizedBranch(req, query.branchId);
  const context = branchContextOf(req);
  return repository.operationsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const today = await operationalDate(client, auth.tenantId);
      const counts = await repository.pendingWork(client, {
        tenantId: auth.tenantId,
        branchId: query.branchId ?? context.branchId ?? null,
        // Sin sucursal concreta, el alcance son las suyas: quien no ve todas
        // no puede descubrir trabajo de una sucursal ajena.
        allowedBranchIds: context.canViewAll ? [] : context.allowedBranchIds,
        userId: auth.userId,
        assignedOnly: assignedPortfolioOnly(req),
        operationalDate: today,
        includePlatformAlerts: platformAlertsBelongToTenant()
      });
      // Viene en la misma consulta de contadores; evitamos un round-trip al
      // abrir Inicio y se mantiene la autorización por permiso abajo.
      const cashEnabled = counts.cashModuleEnabled === true;
      const items = WORK_ITEMS.filter(
        (item) => !item.requiresCash || cashEnabled
      )
        .filter((item) => can(req, item.permission))
        .map((item) => ({
          code: item.code,
          count: Number(counts[item.source] ?? 0),
          severity: item.severity,
          route: item.route,
          label: item.label(Number(counts[item.source] ?? 0))
        }))
        .filter((item) => item.count > 0);
      return {
        operationalDate: today,
        items,
        total: items.reduce((sum, item) => sum + item.count, 0),
        critical: items
          .filter((item) => item.severity === 'CRITICAL')
          .reduce((sum, item) => sum + item.count, 0)
      };
    }
  );
}

// ---------------------------------------------------------------------------
// Trabajos en segundo plano
// ---------------------------------------------------------------------------

export async function listJobs(req: Request) {
  const auth = authOf(req);
  const query = jobListSchema.parse(req.query);
  return repository.operationsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const page = await repository.jobs(client, {
        tenantId: auth.tenantId,
        status: query.status,
        jobType: query.jobType,
        page: query.page,
        limit: query.limit
      });
      return {
        items: page.items,
        summary: await repository.jobSummary(client, auth.tenantId),
        pagination: {
          page: query.page,
          limit: query.limit,
          total: page.total,
          totalPages: Math.max(1, Math.ceil(page.total / query.limit))
        }
      };
    }
  );
}

export async function cancelJob(req: Request) {
  const auth = authOf(req);
  const jobId = uuid.parse(req.params.jobId);
  return repository.operationsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const job = await repository.jobById(client, auth.tenantId, jobId, true);
      if (!job) {
        throw controlled(404, 'JOB_NOT_FOUND', 'El trabajo no existe.');
      }
      if (job.status !== 'PENDING') {
        throw controlled(
          409,
          'JOB_NOT_CANCELABLE',
          job.status === 'RUNNING'
            ? 'El trabajo ya está en ejecución y no puede cancelarse.'
            : 'El trabajo ya terminó.'
        );
      }
      const canceled = await repository.cancelJob(client, auth.tenantId, jobId);
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'BACKGROUND_JOB_CANCELED',
        'background-job',
        jobId,
        { jobType: job.jobType }
      );
      return canceled;
    }
  );
}

// ---------------------------------------------------------------------------
// Alertas operativas
// ---------------------------------------------------------------------------

/**
 * Si las alertas de plataforma (`tenant_id` nulo) le corresponden a la empresa
 * que consulta.
 *
 * En on-premises la empresa es dueña del servidor: los respaldos, las
 * migraciones y la prueba de restauración son suyos y tiene que verlos. En la
 * nube esa infraestructura la administra el proveedor, así que mostrárselas al
 * cliente solo produce ruido que no puede atender, y dejarle «Resolver» las
 * esconde de quien sí debe actuar.
 */
export function platformAlertsBelongToTenant(
  mode: string = config.DEPLOYMENT.deploymentMode
): boolean {
  return mode === 'ON_PREMISES';
}

export async function listAlerts(req: Request) {
  const auth = authOf(req);
  const query = alertListSchema.parse(req.query);
  return repository.operationsRepository.withTenant(auth.tenantId, (client) =>
    repository.alerts(client, {
      tenantId: auth.tenantId,
      severity: query.severity,
      status: query.status,
      limit: query.limit,
      includePlatformAlerts: platformAlertsBelongToTenant()
    })
  );
}

export async function decideAlert(req: Request) {
  const auth = authOf(req);
  const alertId = uuid.parse(req.params.alertId);
  const data = alertDecisionSchema.parse(req.body);
  return repository.operationsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const updated = await repository.acknowledgeAlert(client, {
        tenantId: auth.tenantId,
        alertId,
        actorId: auth.userId,
        resolve: data.resolve,
        includePlatformAlerts: platformAlertsBelongToTenant()
      });
      if (!updated) {
        throw controlled(
          404,
          'ALERT_NOT_FOUND',
          'La alerta no existe o ya fue resuelta.'
        );
      }
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        data.resolve
          ? 'OPERATIONAL_ALERT_RESOLVED'
          : 'OPERATIONAL_ALERT_ACKNOWLEDGED',
        'operational-alert',
        alertId,
        { resolve: data.resolve }
      );
      return updated;
    }
  );
}

export { workInbox } from './work-inbox.service.js';
