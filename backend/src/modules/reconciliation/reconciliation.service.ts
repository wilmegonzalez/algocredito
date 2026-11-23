import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { runWithBranchContext } from '../../core/database/branch-request-context.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { assertAuthorizedBranch, branchContextOf } from '../branches/branch-access.service.js';
import { operationalDate } from '../cash/cash.repository.js';
import * as repository from './reconciliation.repository.js';
import {
  dayCloseSchema,
  dayHistorySchema,
  dayQuerySchema,
  dayReopenSchema,
  duplicatePaymentsSchema,
  findingListSchema,
  findingNoteSchema,
  findingReviewSchema
} from './reconciliation.schemas.js';

function controlled(
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>
) {
  return { status, code, message, ...(details ? { details } : {}) };
}

/**
 * Pasa el detector y guarda lo hallado.
 *
 * Detectar es de solo lectura sobre los datos financieros: aquí no se corrige
 * ni un céntimo. Lo que se corrige, se corrige con un reverso.
 */
export async function detect(req: Request) {
  const auth = authOf(req);
  return repository.reconciliationRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const today = await operationalDate(client, auth.tenantId);
      const result = await repository.runDetection(client, {
        tenantId: auth.tenantId,
        operationalDate: today
      });
      await audit(
        client, auth.tenantId, auth.userId, 'RECONCILIATION_DETECTION_RUN',
        'reconciliation', auth.tenantId,
        { detected: result.detected, created: result.created, operationalDate: today }
      );
      return { ...result, operationalDate: today };
    }
  );
}

/**
 * Alcance del usuario sobre los hallazgos: sus sucursales (sin acceso a todas)
 * y su cartera asignada. La tabla solo tiene RLS de empresa, así que el filtro
 * vive aquí, igual que en aprobaciones y exportaciones.
 */
function findingScope(req: Request): repository.FindingScope {
  const context = branchContextOf(req);
  return {
    allowedBranchIds: context.canViewAll ? [] : context.allowedBranchIds,
    assignedOnly: assignedPortfolioOnly(req),
    userId: authOf(req).userId
  };
}

export async function listFindings(req: Request) {
  const auth = authOf(req);
  const query = findingListSchema.parse(req.query);
  if (query.branchId) assertAuthorizedBranch(req, query.branchId);
  const context = branchContextOf(req);
  const scope = findingScope(req);
  return repository.reconciliationRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const [page, totals] = [
        await repository.findings(client, {
          tenantId: auth.tenantId,
          // Sin sucursal explícita se respeta el alcance del usuario: quien
          // solo ve una sucursal no descubre hallazgos de otra.
          branchId: query.branchId ?? context.branchId ?? null,
          severity: query.severity,
          reviewStatus: query.reviewStatus,
          findingType: query.findingType,
          search: query.q,
          canSeeClients: canSeeClients(req),
          page: query.page,
          limit: query.limit,
          ...scope
        }),
        await repository.summary(client, auth.tenantId, scope)
      ];
      return {
        items: page.items,
        summary: totals,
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

export async function reviewFinding(req: Request) {
  const auth = authOf(req);
  const findingId = uuid.parse(req.params.findingId);
  const data = findingReviewSchema.parse(req.body);
  return repository.reconciliationRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const finding = await repository.findingById(
        client, auth.tenantId, findingId, true, findingScope(req)
      );
      if (!finding) {
        throw controlled(
          404, 'FINDING_NOT_FOUND', 'El hallazgo no existe en esta empresa.'
        );
      }
      assertExpectedStatus(finding.reviewStatus, data.expectedStatus);
      if (finding.reviewStatus === data.reviewStatus) {
        throw controlled(
          409,
          'FINDING_ALREADY_IN_STATE',
          'El hallazgo ya se encuentra en ese estado de revisión.'
        );
      }
      if (data.resolutionReference) {
        const reference = await repository.resolutionReference(
          client, auth.tenantId, data.resolutionReference
        );
        if (!reference) {
          throw controlled(
            422,
            'FINDING_RESOLUTION_REFERENCE_NOT_FOUND',
            'La referencia indicada no es un reverso ni un asiento de esta empresa.'
          );
        }
      }
      const updated = await repository.reviewFinding(client, {
        tenantId: auth.tenantId,
        findingId,
        reviewStatus: data.reviewStatus,
        notes: data.notes,
        actorId: auth.userId,
        resolutionReference: data.resolutionReference ?? null
      });
      await audit(
        client, auth.tenantId, auth.userId, 'RECONCILIATION_FINDING_REVIEWED',
        'reconciliation-finding', findingId,
        {
          from: finding.reviewStatus,
          to: data.reviewStatus,
          findingType: finding.findingType,
          resolutionReference: data.resolutionReference ?? null,
          notes: data.notes
        }
      );
      return updated;
    }
  );
}

/** Nombres de clientes solo con permiso de clientes (política 12.1). */
function canSeeClients(req: Request): boolean {
  return hasPermission(authOf(req), 'clients.view');
}

/**
 * Concurrencia optimista: quien decide lo hace sobre el estado que vio. Si
 * otra persona lo movió entre tanto, se rechaza sin escribir.
 */
function assertExpectedStatus(current: string, expected: string | undefined) {
  if (expected && expected !== current) {
    throw controlled(
      409,
      'FINDING_STALE',
      'Otra persona cambió esta excepción mientras la revisabas. Vuelve a abrirla para ver su estado actual.',
      { currentStatus: current }
    );
  }
}

async function scopedFinding(req: Request, client: PoolClient, lock: boolean) {
  const auth = authOf(req);
  const findingId = uuid.parse(req.params.findingId);
  const finding = await repository.findingById(client, auth.tenantId, findingId, lock, findingScope(req));
  if (!finding) {
    throw controlled(404, 'FINDING_NOT_FOUND', 'El hallazgo no existe en esta empresa.');
  }
  return { finding, findingId };
}

/**
 * Detalle de una excepción: el hallazgo, el cobro y su recibo, los reversos
 * que podrían resolverla y su historial completo. Solo lectura.
 */
export async function getFinding(req: Request) {
  const auth = authOf(req);
  return repository.reconciliationRepository.withTenant(auth.tenantId, async (client) => {
    const { findingId } = await scopedFinding(req, client, false);
    const item = await repository.findingDetail(client, {
      tenantId: auth.tenantId, findingId, canSeeClients: canSeeClients(req)
    });
    const [payment, history, candidates, reference] = await Promise.all([
      item.paymentId && hasPermission(auth, 'payments.view')
        ? repository.findingPayment(client, auth.tenantId, item.paymentId) : null,
      repository.findingHistory(client, auth.tenantId, findingId),
      repository.resolutionCandidates(client, auth.tenantId, { paymentId: item.paymentId, loanId: item.loanId }),
      item.resolutionReference
        ? repository.resolutionReference(client, auth.tenantId, item.resolutionReference) : null
    ]);
    return { ...item, payment, history, resolutionCandidates: candidates, resolution: reference };
  });
}

/**
 * Nota de investigación: quién investigó y qué encontró, sin cambiar el
 * estado ni ningún importe. Queda en el historial de la excepción.
 */
export async function addFindingNote(req: Request) {
  const auth = authOf(req);
  const data = findingNoteSchema.parse(req.body);
  return repository.reconciliationRepository.withTenant(auth.tenantId, async (client) => {
    const { finding, findingId } = await scopedFinding(req, client, true);
    assertExpectedStatus(finding.reviewStatus, data.expectedStatus);
    await audit(
      client, auth.tenantId, auth.userId, 'RECONCILIATION_FINDING_NOTED',
      'reconciliation-finding', findingId,
      { status: finding.reviewStatus, findingType: finding.findingType, notes: data.notes,
        ...(finding.branchId ? { branchId: finding.branchId } : {}) }
    );
    return { id: findingId, reviewStatus: finding.reviewStatus };
  });
}

/** Cobros que parecen duplicados, para investigarlos. Solo lectura. */
export async function listDuplicatePayments(req: Request) {
  const auth = authOf(req);
  if (!hasPermission(auth, 'payments.view')) {
    throw controlled(403, 'PERMISSION_DENIED', 'No tienes permiso para realizar esta acción.', { permissions: ['payments.view'] });
  }
  const query = duplicatePaymentsSchema.parse(req.query);
  return repository.reconciliationRepository.withTenant(auth.tenantId, async (client) => {
    const page = await repository.duplicatePaymentCandidates(client, {
      tenantId: auth.tenantId, windowMinutes: query.windowMinutes,
      from: query.from ?? null, to: query.to ?? null, canSeeClients: canSeeClients(req),
      page: query.page, limit: query.limit, ...findingScope(req)
    });
    return {
      items: page.items,
      windowMinutes: query.windowMinutes,
      pagination: {
        page: query.page, limit: query.limit, total: page.total,
        totalPages: Math.max(1, Math.ceil(page.total / query.limit))
      }
    };
  });
}

// ---------------------------------------------------------------------------
// Cierre de la fecha operativa
// ---------------------------------------------------------------------------

/** Igual que el cierre contable existente: permiso y alcance son independientes. */
function companyDay<T>(req: Request, permission: string, work: (client: PoolClient) => Promise<T>) {
  const auth = authOf(req);
  if (!hasPermission(auth, permission)) {
    throw controlled(403, 'PERMISSION_DENIED', 'No tienes permiso para realizar esta acción.', { permissions: [permission] });
  }
  const context = branchContextOf(req);
  if (!context.canViewAll) {
    throw controlled(403, 'OPERATIONAL_DAY_COMPANY_SCOPE_REQUIRED',
      'El cierre operativo es de toda la empresa: requiere acceso a todas las sucursales.');
  }
  // Contexto validado por el backend. La selección visual no limita un corte
  // tenant/fecha; withTenant conserva tenant/RLS y restaura el contexto al salir.
  return runWithBranchContext({ ...context, mode: 'ALL', branchId: null }, () =>
    repository.reconciliationRepository.withTenant(auth.tenantId, work));
}

/**
 * Lo ocurrido en un día y lo que impediría cerrarlo.
 *
 * Una empresa que solo registra pagos manuales ve sus bloqueos de Caja en
 * cero y puede cerrar con normalidad: el cierre operativo no obliga a usar
 * el módulo de Caja.
 */
export async function dayStatus(req: Request) {
  const auth = authOf(req);
  const query = dayQuerySchema.parse(req.query);
  return companyDay(req, 'reconciliation.view',
    async (client) => {
      const target = query.operationalDate
        ?? await operationalDate(client, auth.tenantId);
      const activity = await repository.dayActivity(client, {
        tenantId: auth.tenantId,
        operationalDate: target
      });
      const closure = await repository.dayClosure(client, auth.tenantId, target);
      return {
        operationalDate: target,
        activity,
        closure,
        blockers: pendingBlockers(activity),
        capabilities: {
          canClose: hasPermission(auth, 'operational-day.close'),
          canReopen: hasPermission(auth, 'operational-day.reopen')
        }
      };
    }
  );
}

/**
 * Lo que impide cerrar el día, en lenguaje del negocio.
 *
 * Devolver la lista —y no un booleano— permite que la pantalla enseñe
 * exactamente qué falta y lleve a resolverlo.
 */
function pendingBlockers(activity: Record<string, unknown>) {
  const blockers: { code: string; message: string; count: number }[] = [];
  const openSessions = Number(activity.openCashSessions ?? 0);
  const pendingReview = Number(activity.pendingReviewSessions ?? 0);
  const differences = Number(activity.unresolvedDifferences ?? 0);
  const critical = Number(activity.criticalFindings ?? 0);
  if (openSessions > 0) {
    blockers.push({
      code: 'OPEN_CASH_SESSIONS',
      message: openSessions === 1
        ? 'Hay una jornada de cajero abierta en esta fecha.'
        : `Hay ${openSessions} jornadas de cajero abiertas en esta fecha.`,
      count: openSessions
    });
  }
  if (pendingReview > 0) {
    blockers.push({
      code: 'PENDING_CASH_REVIEW',
      message: pendingReview === 1
        ? 'Un cuadre de cajero espera revisión del oficial.'
        : `${pendingReview} cuadres de cajero esperan revisión del oficial.`,
      count: pendingReview
    });
  }
  if (differences > 0) {
    blockers.push({
      code: 'UNRESOLVED_DIFFERENCES',
      message: differences === 1
        ? 'Queda una diferencia de caja sin resolver.'
        : `Quedan ${differences} diferencias de caja sin resolver.`,
      count: differences
    });
  }
  if (critical > 0) {
    blockers.push({
      code: 'CRITICAL_FINDINGS',
      message: critical === 1
        ? 'Hay una inconsistencia financiera crítica sin revisar.'
        : `Hay ${critical} inconsistencias financieras críticas sin revisar.`,
      count: critical
    });
  }
  return blockers;
}

export async function closeDay(req: Request) {
  const auth = authOf(req);
  const data = dayCloseSchema.parse(req.body);
  return companyDay(req, 'operational-day.close',
    async (client) => {
      const today = await operationalDate(client, auth.tenantId);
      if (data.operationalDate > today) {
        throw controlled(
          422,
          'OPERATIONAL_DAY_IN_FUTURE',
          'No se puede cerrar una fecha que todavía no ha ocurrido.'
        );
      }
      await client.query('SELECT operational_day_lock_149($1,$2::date,true)', [auth.tenantId,data.operationalDate]);
      const existing = await repository.dayClosure(
        client, auth.tenantId, data.operationalDate, true
      );
      if (existing?.status === 'CLOSED') {
        throw controlled(
          409,
          'OPERATIONAL_DAY_ALREADY_CLOSED',
          `La fecha ${data.operationalDate} ya está cerrada.`
        );
      }
      const activity = await repository.dayActivity(client, {
        tenantId: auth.tenantId,
        operationalDate: data.operationalDate
      });
      const blockers = pendingBlockers(activity);
      if (blockers.length && !data.acknowledgePending) {
        throw controlled(
          409,
          'OPERATIONAL_DAY_HAS_PENDING_WORK',
          'Quedan pendientes operativos en esta fecha.',
          { blockers }
        );
      }
      const closure = await repository.closeDay(client, {
        tenantId: auth.tenantId,
        operationalDate: data.operationalDate,
        actorId: auth.userId,
        notes: data.notes ?? null,
        // La foto conserva lo que había al cerrar, aunque después se reabra.
        summary: { ...activity, blockers }
      });
      // La primera fecha todavía no tiene una fila que bloquear. El UPSERT
      // solo puede actualizar una reapertura explícita; quien pierde la
      // carrera no sobrescribe el cierre ni audita un segundo éxito.
      if (!closure) {
        throw controlled(
          409,
          'OPERATIONAL_DAY_ALREADY_CLOSED',
          `La fecha ${data.operationalDate} ya está cerrada.`
        );
      }
      await audit(
        client, auth.tenantId, auth.userId, 'OPERATIONAL_DAY_CLOSED',
        'operational-day', closure.id,
        {
          operationalDate: data.operationalDate,
          roundId: closure.roundId,
          roundNumber: closure.roundNumber,
          acknowledgedPending: blockers.length > 0,
          blockers
        }
      );
      return { ...closure, blockers };
    }
  );
}

export async function reopenDay(req: Request) {
  const auth = authOf(req);
  const data = dayReopenSchema.parse(req.body);
  return companyDay(req, 'operational-day.reopen',
    async (client) => {
      await client.query('SELECT operational_day_lock_149($1,$2::date,true)', [auth.tenantId,data.operationalDate]);
      const existing = await repository.dayClosure(
        client, auth.tenantId, data.operationalDate, true
      );
      if (!existing) {
        throw controlled(
          404,
          'OPERATIONAL_DAY_NOT_CLOSED',
          `La fecha ${data.operationalDate} no está cerrada.`
        );
      }
      if (existing.status !== 'CLOSED') {
        throw controlled(
          409,
          'OPERATIONAL_DAY_ALREADY_REOPENED',
          `La fecha ${data.operationalDate} ya fue reabierta.`
        );
      }
      const reopened = await repository.reopenDay(client, {
        tenantId: auth.tenantId,
        operationalDate: data.operationalDate,
        actorId: auth.userId,
        reason: data.reason
      });
      await audit(
        client, auth.tenantId, auth.userId, 'OPERATIONAL_DAY_REOPENED',
        'operational-day', existing.id,
        { operationalDate: data.operationalDate, reason: data.reason,
          roundId: existing.roundId, roundNumber: existing.roundNumber }
      );
      return reopened;
    }
  );
}

export async function dayHistory(req: Request) {
  const auth = authOf(req);
  const query = dayHistorySchema.parse(req.query);
  return companyDay(req, 'reconciliation.view',
    async (client) => {
      const rows = await repository.closedDays(client, { tenantId: auth.tenantId, ...query });
      if (query.roundId && rows.length === 0) {
        throw controlled(404, 'OPERATIONAL_DAY_NOT_CLOSED', 'Cierre histórico no encontrado.');
      }
      return rows;
    }
  );
}
