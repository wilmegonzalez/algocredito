import type { Request } from 'express';
import { createHash } from 'node:crypto';
import { hasPermission } from '../../core/security/auth.middleware.js';
import {
  assertAuthorizedBranch,
  branchContextOf,
  operationalBranchId
} from '../branches/branch-access.service.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import {
  minorToMoneyNumber,
  minorToMoneyText,
  moneyToMinor
} from '../../shared/money.js';
import { audit, referenceNumber } from '../../shared/utils.js';
import * as repository from './cash.repository.js';
import { assertBusinessDayOpen, assertCashModuleEnabled } from './cash-guards.js';
export { assertBusinessDayOpen, assertCashModuleEnabled };
import * as evidenceRepository from './cash-evidence.repository.js';
import { cashHandoffRemaining, returnCustodyForSession, sessionHandoffState } from './cash-handoff.js';
import * as cashiersRepository from './cash-cashiers.repository.js';
import * as denominationRepository from './cash-denomination.repository.js';
import * as limitsService from './cash-limits.service.js';
import * as auditsService from './cash-audits.service.js';
import * as differencesRepository from './cash-differences.repository.js';
import * as accountingLedger from '../accounting/accounting-ledger.service.js';
import { csvReportCell } from '../exports/export-catalog.js';
import * as operationalAccounting from '../accounting/operational-accounting.service.js';
import {
  cashCloseSchema,
  cashConfigurationSchema,
  cashDailySummarySchema,
  cashDecisionSchema,
  cashListSchema,
  cashMovementReverseSchema,
  cashMovementSchema,
  cashPaymentMethodUpdateSchema,
  cashRegisterSchema,
  cashRegisterStatusSchema,
  cashRegisterUpdateSchema,
  cashReopenSchema,
  cashReviewSchema,
  cashSettingsSchema,
  eligibleCashSessionQuerySchema,
  openCashSessionSchema,
  submitCashSessionSchema
} from './cash.schemas.js';

function controlled(status: number, code: string, message: string, details?: Record<string, unknown>) {
  return { status, code, message, ...(details ? { details } : {}) };
}

function money(value: unknown): number {
  return minorToMoneyNumber(moneyToMinor(String(value ?? '0')));
}

function sortedDenominations(lines: Array<{ denominationId: string; quantity: number }>) {
  return lines.map(line => ({ denominationId: line.denominationId, quantity: line.quantity }))
    .sort((a, b) => a.denominationId.localeCompare(b.denominationId));
}

function movementRequest(row: {
  movementType: string; direction: string; category: string; amount: string | number;
  reason: string; evidenceUrls: string[]; bankAccountId?: string | null; expenseId?: string | null;
  denominationLines: Array<{ denominationId: string; quantity: number }>;
}) {
  return JSON.stringify([row.movementType, row.direction, row.category, moneyToMinor(row.amount).toString(),
    row.reason, [...row.evidenceUrls].sort(), row.bankAccountId ?? null, row.expenseId ?? null,
    sortedDenominations(row.denominationLines)]);
}

function closureFingerprint(data: ReturnType<typeof submitCashSessionSchema.parse>): string {
  const declarations = data.declarations.map(line => ({
    method: line.method, amount: moneyToMinor(line.declaredAmount).toString(),
    reference: line.reference ?? null, evidence: [...line.evidenceUrls].sort(),
    denominations: sortedDenominations(line.denominationLines)
  })).sort((a, b) => a.method.localeCompare(b.method));
  return createHash('sha256').update(JSON.stringify([declarations, data.observations ?? null])).digest('hex');
}

function isOwner(req: Request): boolean {
  return authOf(req).isTenantOwner === true;
}

function can(req: Request, permission: string): boolean {
  return isOwner(req) || hasPermission(authOf(req), permission);
}

function assertSessionVisible(req: Request, session: any): void {
  if (!session) {
    throw controlled(404, 'CASH_SESSION_NOT_FOUND', 'Jornada de caja no encontrada.');
  }
  assertAuthorizedBranch(req, session.branch_id);
  if (
    !isOwner(req)
    && !can(req, 'cash.sessions.review')
    && !can(req, 'cash.reports.view')
    && session.responsible_user_id !== authOf(req).userId
  ) {
    throw controlled(
      403,
      'CASH_SESSION_ACCESS_DENIED',
      'No tienes permiso para consultar esta jornada.'
    );
  }
}

function assertOperator(req: Request, session: any): void {
  assertSessionVisible(req, session);
  if (
    !isOwner(req)
    && session.responsible_user_id !== authOf(req).userId
    && !can(req, 'cash.sessions.review')
  ) {
    throw controlled(
      403,
      'CASH_SESSION_OPERATION_DENIED',
      'Solo el responsable o un revisor autorizado puede operar esta jornada.'
    );
  }
}

function publicSession(row: any) {
  if (!row) return row;
  return {
    id: row.id,
    sessionCode: row.session_code,
    branchId: row.branch_id,
    branchName: row.branch_name,
    cashRegisterId: row.cash_register_id,
    cashRegisterName: row.register_name,
    registerType: row.register_type,
    openedByUserId: row.opened_by,
    openedBy: row.opened_by_name,
    responsibleUserId: row.responsible_user_id,
    responsibleUser: row.responsible_name,
    currency: row.currency,
    operationalDate: String(row.operational_date).slice(0, 10),
    openingAmount: money(row.opening_amount),
    openedAt: row.opened_at,
    status: row.status,
    submittedAt: row.submitted_at,
    reviewedByUserId: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    closedAt: row.closed_at,
    closingReason: row.closing_reason,
    rejectionReason: row.rejection_reason,
    reopenedAt: row.reopened_at,
    reopenReason: row.reopen_reason,
    lastActivityAt: row.last_activity_at
  };
}

export async function getSettings(req: Request) {
  const auth = authOf(req);
  return repository.cashRepository.withTenant(
    auth.tenantId,
    (client) => repository.settings(client, auth.tenantId)
  );
}

export async function patchSettings(req: Request) {
  const auth = authOf(req);
  const data = cashSettingsSchema.parse(req.body);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    const previous = await repository.settings(client, auth.tenantId);
    const current = await repository.updateSettings(client, {
      tenantId: auth.tenantId,
      actorId: auth.userId,
      ...data
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_SETTINGS_UPDATED',
      'cash-settings', auth.tenantId, { previous, current, reason: data.reason }
    );
    return current;
  });
}

export async function getPaymentMethods(req: Request) {
  const auth = authOf(req);
  return repository.cashRepository.withTenant(
    auth.tenantId,
    (client) => repository.paymentMethods(client, auth.tenantId)
  );
}

export async function patchPaymentMethod(req: Request) {
  const auth = authOf(req);
  const code = String(req.params.code ?? '').toUpperCase();
  const data = cashPaymentMethodUpdateSchema.parse(req.body);
  if (code === 'CASH' && !data.isActive) {
    throw controlled(
      422,
      'CASH_METHOD_REQUIRED',
      'El método Efectivo debe permanecer activo para declarar fondos y cierres.'
    );
  }
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    const previous = await repository.paymentMethod(
      client, auth.tenantId, code
    );
    if (!previous) {
      throw controlled(
        404,
        'PAYMENT_METHOD_NOT_FOUND',
        'Método de pago no encontrado.'
      );
    }
    const current = await repository.updatePaymentMethod(client, {
      tenantId: auth.tenantId,
      code,
      ...data
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_PAYMENT_METHOD_UPDATED',
      'cash-payment-method', code,
      { previous, current, reason: data.reason }
    );
    return current;
  });
}

export async function patchConfiguration(req: Request) {
  const auth = authOf(req);
  const data = cashConfigurationSchema.parse(req.body);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    const previousSettings = await repository.settings(client, auth.tenantId);
    const previousMethods = await repository.paymentMethods(
      client, auth.tenantId
    );
    const currentSettings = await repository.updateSettings(client, {
      tenantId: auth.tenantId,
      actorId: auth.userId,
      ...data.settings
    });
    const currentMethods = [];
    for (const method of data.paymentMethods) {
      currentMethods.push(await repository.updatePaymentMethod(client, {
        tenantId: auth.tenantId,
        ...method
      }));
    }
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_CONFIGURATION_UPDATED',
      'cash-settings', auth.tenantId,
      {
        previous: {
          settings: previousSettings,
          paymentMethods: previousMethods
        },
        current: {
          settings: currentSettings,
          paymentMethods: currentMethods
        },
        reason: data.reason
      }
    );
    return {
      settings: currentSettings,
      paymentMethods: currentMethods
    };
  });
}

export async function listRegisters(req: Request) {
  const auth = authOf(req);
  const branch = branchContextOf(req);
  return repository.cashRepository.withTenant(auth.tenantId, (client) =>
    repository.registers(client, {
      tenantId: auth.tenantId,
      branchId: branch.branchId,
      includeArchived: can(req, 'cash.registers.manage')
        && req.query.includeArchived === 'true'
    })
  );
}

export async function createRegister(req: Request) {
  const auth = authOf(req);
  const data = cashRegisterSchema.parse(req.body);
  assertAuthorizedBranch(req, data.branchId);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const created = await repository.createRegister(client, {
      tenantId: auth.tenantId,
      actorId: auth.userId,
      branchId: data.branchId,
      code: data.code,
      name: data.name,
      registerType: data.registerType,
      currency: data.currency,
      isDefault: data.isDefault
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_REGISTER_CREATED',
      'cash-register', created.id, { branchId: data.branchId, current: created }
    );
    return created;
  });
}

export async function updateRegister(req: Request) {
  const auth = authOf(req);
  const registerId = uuid.parse(req.params.registerId);
  const data = cashRegisterUpdateSchema.parse(req.body);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const previous = await repository.registerById(
      client, auth.tenantId, registerId, true
    );
    if (!previous) {
      throw controlled(404, 'CASH_REGISTER_NOT_FOUND', 'Caja no encontrada.');
    }
    assertAuthorizedBranch(req, previous.branch_id);
    if (previous.status === 'ARCHIVED') {
      throw controlled(409, 'CASH_REGISTER_ARCHIVED', 'Una caja archivada no puede modificarse.');
    }
    if (
      data.currency
      && data.currency !== previous.currency
      && await repository.activeRegisterSessions(client, auth.tenantId, registerId) > 0
    ) {
      throw controlled(
        409,
        'CASH_REGISTER_HAS_SESSIONS',
        'No puedes cambiar la moneda mientras la caja tenga jornadas pendientes.'
      );
    }
    const current = await repository.updateRegister(client, {
      tenantId: auth.tenantId,
      registerId,
      code: data.code,
      name: data.name,
      registerType: data.registerType,
      currency: data.currency,
      isDefault: data.isDefault
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_REGISTER_UPDATED',
      'cash-register', registerId,
      { branchId: previous.branch_id, previous, current, reason: data.reason }
    );
    return current;
  });
}

export async function changeRegisterStatus(req: Request) {
  const auth = authOf(req);
  const registerId = uuid.parse(req.params.registerId);
  const data = cashRegisterStatusSchema.parse(req.body);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const previous = await repository.registerById(
      client, auth.tenantId, registerId, true
    );
    if (!previous) {
      throw controlled(404, 'CASH_REGISTER_NOT_FOUND', 'Caja no encontrada.');
    }
    assertAuthorizedBranch(req, previous.branch_id);
    if (
      data.action !== 'ACTIVATE'
      && await repository.activeRegisterSessions(client, auth.tenantId, registerId) > 0
    ) {
      throw controlled(
        409,
        'CASH_REGISTER_HAS_ACTIVE_SESSIONS',
        'Finaliza o resuelve las jornadas pendientes antes de desactivar esta caja.'
      );
    }
    const status = {
      ACTIVATE: 'ACTIVE',
      DEACTIVATE: 'INACTIVE',
      ARCHIVE: 'ARCHIVED'
    }[data.action] as 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
    const current = await repository.setRegisterStatus(
      client, auth.tenantId, registerId, status
    );
    await audit(
      client, auth.tenantId, auth.userId,
      status === 'ARCHIVED' ? 'CASH_REGISTER_ARCHIVED' : 'CASH_REGISTER_STATUS_CHANGED',
      'cash-register', registerId,
      { branchId: previous.branch_id, previous, current, reason: data.reason }
    );
    return current;
  });
}

export async function listSessions(req: Request) {
  const auth = authOf(req);
  const data = cashListSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  const rows = await repository.cashRepository.withTenant(
    auth.tenantId,
    (client) => repository.sessions(client, {
      tenantId: auth.tenantId,
      ...data,
      branchId: data.branchId ?? context.branchId ?? undefined,
      visibleUserId: can(req, 'cash.sessions.review')
        || can(req, 'cash.reports.view')
        ? null
        : auth.userId
    })
  );
  const total = Number(rows[0]?.total ?? 0);
  return {
    items: rows.map(({ total: _total, ...row }) => ({
      ...row,
      openingAmount: money(row.openingAmount)
    })),
    pagination: {
      page: data.page,
      limit: data.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / data.limit))
    }
  };
}

/**
 * Guarda del interruptor de módulo. Abrir una jornada, entregar un fondo o
 * cuadrar una caja solo tiene sentido si la empresa habilitó el módulo de
 * Caja; en modalidad sencilla esos caminos no existen.
 */
export async function openSession(req: Request) {
  const auth = authOf(req);
  const data = openCashSessionSchema.parse(req.body);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    let registerId = data.cashRegisterId;
    if (!registerId) {
      assertAuthorizedBranch(req, data.branchId!);
      registerId = await repository.ensureDefaultRegister(client, {
        tenantId: auth.tenantId,
        branchId: data.branchId!,
        actorId: auth.userId
      });
    }
    const register = await repository.registerById(
      client, auth.tenantId, registerId, true
    );
    if (!register) {
      throw controlled(404, 'CASH_REGISTER_NOT_FOUND', 'Caja no encontrada.');
    }
    assertAuthorizedBranch(req, register.branch_id);
    if (data.branchId && data.branchId !== register.branch_id) {
      throw controlled(
        422,
        'CASH_REGISTER_BRANCH_MISMATCH',
        'La caja indicada pertenece a otra sucursal.'
      );
    }
    if (
      register.status !== 'ACTIVE'
      || register.branch_status !== 'ACTIVE'
      || register.branch_archived_at
    ) {
      throw controlled(422, 'CASH_REGISTER_NOT_ACTIVE', 'La caja o su sucursal no está activa.');
    }
    const operationalDate = await repository.operationalDate(client, auth.tenantId);
    // Un cajero asignado estructuralmente a esta caja "es dueño" de su propia
    // caja: el fondo inicial siempre pasa por una entrega con denominaciones
    // y doble confirmación (POST /cash/fund-deliveries), nunca por esta
    // apertura directa con un monto global.
    const assignedCashierId = await cashiersRepository.assignedCashierForRegister(
      client, auth.tenantId, register.id, operationalDate
    );
    let responsibleUserId = data.responsibleUserId ?? auth.userId;
    if (assignedCashierId) {
      throw controlled(
        409,
        'CASH_REGISTER_REQUIRES_FUND_DELIVERY',
        'Esta caja está asignada a un cajero. Registra primero la entrega del fondo inicial y sus denominaciones para que el cajero confirme la recepción.'
      );
    } else if (
      responsibleUserId !== auth.userId
      && !isOwner(req)
      && !can(req, 'cash.registers.manage')
      && !can(req, 'cash.sessions.fund')
    ) {
      throw controlled(
        403,
        'CASH_RESPONSIBLE_ASSIGNMENT_DENIED',
        'No tienes permiso para abrir una jornada a nombre de otra persona.'
      );
    }
    if (!await repository.activeMember(client, auth.tenantId, responsibleUserId)) {
      throw controlled(422, 'CASH_RESPONSIBLE_INVALID', 'El responsable seleccionado no está activo.');
    }
    /*
     * La jornada abre en cero.
     *
     * Hasta aquí una caja sin cajero asignado aceptaba un fondo inicial que
     * escribía el cliente: dinero que aparecía en el esperado sin movimiento,
     * sin billetes y sin asiento. Ahora todo el efectivo que entra a una
     * gaveta lo hace por un hecho registrado: la entrega del oficial cuando
     * hay cajero, o un movimiento de fondo con sus denominaciones y su
     * asiento cuando la caja la opera el propietario.
     */
    if (moneyToMinor(String(data.openingAmount ?? 0)) !== 0n) {
      throw controlled(
        422,
        'CASH_OPENING_AMOUNT_NOT_ALLOWED',
        'La jornada abre sin fondo. Registra el efectivo con el que arrancas '
          + 'como movimiento de fondo con sus denominaciones.'
      );
    }
    const sessionCode = referenceNumber('CAJ');
    const created = await repository.openSession(client, {
      tenantId: auth.tenantId,
      branchId: register.branch_id,
      registerId: register.id,
      actorId: auth.userId,
      responsibleUserId,
      currency: register.currency,
      operationalDate,
      openingAmount: 0,
      idempotencyKey: data.idempotencyKey,
      sessionCode
    });
    if (!created.inserted) {
      if (created.cashRegisterId !== register.id || created.currency !== register.currency) {
        throw controlled(409, 'IDEMPOTENCY_CONFLICT', 'La clave de apertura ya pertenece a otra caja.');
      }
      return { ...created, openingAmount: money(created.openingAmount), idempotentReplay: true };
    }
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_SESSION_OPENED',
      'cash-session', created.id,
      {
        branchId: register.branch_id,
        cashRegisterId: register.id,
        responsibleUserId,
        currency: register.currency,
        operationalDate,
        openingAmount: 0
      }
    );
    return { ...created, openingAmount: money(created.openingAmount) };
  });
}

export async function eligibleSessions(req: Request) {
  const auth = authOf(req);
  const data = eligibleCashSessionQuerySchema.parse(req.query);
  const branchId = operationalBranchId(req);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    const settings = await repository.settings(client, auth.tenantId);
    const method = await repository.paymentMethod(
      client, auth.tenantId, data.method
    );
    const direct = isOwner(req) || can(req, 'cash.reconciliation.bypass');
    const sessionRequired = Boolean(
      (data.method === 'CASH' && settings.cashModuleEnabled)
      || (settings.requireSessionForNonPrivileged && !direct)
    );
    const items = await repository.eligibleSessions(client, {
      tenantId: auth.tenantId,
      userId: auth.userId,
      branchId,
      currency: data.currency
    });
    return {
      items,
      sessionRequired,
      canOperateDirect: direct && !sessionRequired,
      method
    };
  });
}

export async function detail(req: Request) {
  const auth = authOf(req);
  const sessionId = uuid.parse(req.params.sessionId);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    const session = await repository.sessionById(
      client, auth.tenantId, sessionId
    );
    assertSessionVisible(req, session);
    // Un PoolClient procesa una consulta a la vez. Mantener la secuencia evita
    // pg#deprecated-concurrent-query y conserva el mismo contexto RLS.
    const summary = await repository.sessionSummary(
      client, auth.tenantId, sessionId
    );
    const payments = await repository.sessionPayments(
      client, auth.tenantId, sessionId
    );
    const movements = await repository.sessionMovements(
      client, auth.tenantId, sessionId
    );
    const closures = await repository.sessionClosures(
      client, auth.tenantId, sessionId
    );
    const evidence = await evidenceRepository.sessionEvidence(
      client, auth.tenantId, sessionId
    );
    const denominationInventory = await denominationRepository.expectedInventoryBySession(
      client, auth.tenantId, sessionId
    );
    // El detalle expone el paso pendiente del mismo control de cierre.
    const assignedCashier = await cashiersRepository.assignedCashierForRegister(
      client, auth.tenantId, session.cash_register_id, String(session.operational_date).slice(0, 10));
    let handoff = null;
    if (['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED'].includes(session.status)) {
      const custody = await returnCustodyForSession(client, auth.tenantId, session);
      if (assignedCashier || custody?.status === 'CLOSED' || custody?.status === 'CANCELLED') {
        const remaining = await cashHandoffRemaining(client, auth.tenantId,
          String(summary.find(line => line.code === 'CASH')?.expectedAmount ?? '0'), closures[0]?.id);
        const handoffState = await sessionHandoffState(client, auth.tenantId, sessionId);
        handoff = {
          amountDue: minorToMoneyNumber(remaining),
          officerName: custody?.officer_name ?? null,
          custodyId: custody?.id ?? null,
          custodyOfficerUserId: custody?.officer_user_id ?? null,
          custodyStatus: custody?.status ?? null,
          ...handoffState
        };
      }
    }
    return {
      session: publicSession(session),
      handoff,
      summary: summary.map((line) => ({
        ...line,
        expectedAmount: money(line.expectedAmount),
        paymentAmount: money(line.paymentAmount),
        openingAmount: money(line.openingAmount),
        movementAmount: money(line.movementAmount),
        // Entregas y devoluciones de custodia confirmadas durante la jornada.
        custodyAmount: money(line.custodyAmount)
      })),
      payments: payments.map((payment) => ({
        ...payment,
        amount: money(payment.amount)
      })),
      movements: movements.map((movement) => ({
        ...movement,
        amount: money(movement.amount)
      })),
      closures: closures.map((closure) => ({
        ...closure,
        expectedTotal: money(closure.expectedTotal),
        declaredTotal: money(closure.declaredTotal),
        differenceTotal: money(closure.differenceTotal),
        lines: closure.lines.map((line: any) => ({
          ...line,
          expectedAmount: money(line.expectedAmount),
          declaredAmount: money(line.declaredAmount),
          differenceAmount: money(line.differenceAmount)
        }))
      })),
      denominationInventory: denominationInventory.map((line) => ({
        ...line,
        faceValue: money(line.faceValue)
      })),
      evidence
    };
  });
}

export async function addMovement(req: Request) {
  const auth = authOf(req);
  const sessionId = uuid.parse(req.params.sessionId);
  const data = cashMovementSchema.parse(req.body);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const session = await repository.sessionById(
      client, auth.tenantId, sessionId, true
    );
    assertOperator(req, session);
    // Mover efectivo es de quien responde por la gaveta (D-6). El ajuste formal
    // queda aparte: es una corrección y exige su propio permiso, justo debajo.
    if (data.movementType !== 'FORMAL_ADJUSTMENT' && session.responsible_user_id !== auth.userId) {
      throw controlled(403, 'CASH_MOVEMENT_NOT_RESPONSIBLE', 'Solo quien responde por esta caja puede registrar movimientos en ella.');
    }
    if (data.expenseId && !can(req, 'accounting.journal.post')) {
      throw controlled(403,'ACCOUNTING_EXPENSE_PAYMENT_DENIED',
        'No tienes permiso para pagar cuentas por pagar.');
    }
    if (
      data.movementType === 'FORMAL_ADJUSTMENT'
      && !can(req, 'cash.reconciliation.approve-exception')
    ) {
      throw controlled(403, 'CASH_ADJUSTMENT_DENIED', 'No tienes permiso para registrar ajustes formales.');
    }
    // C-07 / F2: ajustar la propia gaveta es decidir el propio faltante, que el responsable no puede revisar
    // (CASH_DIFFERENCE_SELF_REVIEW_DENIED). Restricción de identidad: combinar roles no la relaja. El propietario
    // queda fuera, como en la revisión de su cierre, porque cierra su propia jornada sin revisión.
    if (data.movementType === 'FORMAL_ADJUSTMENT' && session.responsible_user_id === auth.userId && !isOwner(req)) {
      throw controlled(403, 'CASH_ADJUSTMENT_SELF_DENIED', 'No puedes ajustar formalmente la caja de la que eres responsable: lo hace otra persona con permiso.');
    }
    /*
     * Reintento con la misma clave: se devuelve lo que ya existe.
     *
     * Antes el movimiento no se duplicaba, pero todo lo demás sí se volvía a
     * ejecutar: los límites se reevaluaban, la secuencia avanzaba, los
     * billetes se reinsertaban —y chocaban con su índice único, así que el
     * cliente recibía un error por una operación que ya había funcionado—.
     */
    const previo = await repository.movementByIdempotencyKey(
      client, auth.tenantId, sessionId, data.idempotencyKey
    );
    if (previo) {
      if (movementRequest(previo) !== movementRequest(data)) {
        throw controlled(409, 'IDEMPOTENCY_CONFLICT', 'La clave del movimiento ya pertenece a una operación distinta.');
      }
      return { ...previo, amount: money(previo.amount), idempotentReplay: true };
    }
    if (!['OPEN', 'REOPENED'].includes(session.status)) {
      throw controlled(409, 'CASH_SESSION_NOT_OPERABLE', 'Esta jornada ya no admite operaciones.');
    }
    await assertBusinessDayOpen(client, {
      tenantId: auth.tenantId, branchId: session.branch_id, currency: session.currency,
      operationalDate: String(session.operational_date).slice(0, 10)
    });
    let bankGlAccountId: string | null = null;
    let cashGlAccountId: string | null = null;
    if (data.bankAccountId) {
      const selectedBank = await client.query(
        `SELECT gl_account_id FROM accounting_bank_accounts
          WHERE tenant_id=$1 AND id=$2 AND branch_id=$3 AND currency=$4 AND is_active`,
        [auth.tenantId,data.bankAccountId,session.branch_id,session.currency]
      );
      if (!selectedBank.rowCount) throw controlled(422,'ACCOUNTING_BANK_ACCOUNT_INVALID',
        'El banco no corresponde a la sucursal y moneda de esta caja.');
      bankGlAccountId=selectedBank.rows[0].gl_account_id;
      const role=await client.query(
        `SELECT account_id FROM accounting_account_roles
          WHERE tenant_id=$1 AND role_code='CASHIER_CASH_CONTROL' AND currency=$2
            AND status='ACTIVE' AND (branch_id=$3 OR branch_id IS NULL)
          ORDER BY branch_id NULLS LAST LIMIT 1`,
        [auth.tenantId,session.currency,session.branch_id]
      );
      if (!role.rowCount) throw controlled(409,'ACCOUNTING_CASH_ROLE_UNMAPPED',
        'Falta cuenta contable de caja.');
      cashGlAccountId=role.rows[0].account_id;
    }

    const assignedCashierId = await cashiersRepository.assignedCashierForRegister(
      client, auth.tenantId, session.cash_register_id,
      String(session.operational_date).slice(0, 10)
    );
    // El fondo adicional de una caja con cajero habilitado siempre pasa por
    // una entrega con denominaciones y doble confirmación
    // (POST /cash/fund-deliveries), nunca por un movimiento suelto.
    if (data.movementType === 'ADDITIONAL_FUND') {
      if (assignedCashierId) {
        throw controlled(
          409,
          'CASH_ADDITIONAL_FUND_REQUIRES_DELIVERY',
          'Esta caja está asignada a un cajero. El oficial debe registrar una entrega de fondo con sus denominaciones para que el cajero confirme la recepción.'
        );
      }
      if (!isOwner(req) && !can(req, 'cash.sessions.fund')) {
        throw controlled(
          403,
          'CASH_ADDITIONAL_FUND_REQUIRES_OFFICER',
          'Solo el oficial de caja puede entregar fondos adicionales durante la jornada.'
        );
      }
    }
    // Todo movimiento físico lleva billetes reales del responsable de la gaveta.
    if (!data.denominationLines.length) {
      throw controlled(
        422,
        'CASH_DENOMINATION_REQUIRED',
        'Indica las denominaciones físicas de este movimiento.'
      );
    }
    const validEvidence = await evidenceRepository.validSessionEvidenceCount(
      client,
      {
        tenantId: auth.tenantId,
        sessionId,
        method: null,
        purpose: 'MOVEMENT',
        evidenceIds: data.evidenceUrls
      }
    );
    if (validEvidence !== data.evidenceUrls.length) {
      throw controlled(
        409,
        'CASH_MOVEMENT_EVIDENCE_INVALID',
        'Una evidencia del movimiento no existe o pertenece a otra jornada.'
      );
    }
    // Un arqueo en curso congela la caja: no se admiten operaciones nuevas
    // mientras se cuenta el efectivo.
    await auditsService.assertNoOpenAudit(client, {
      tenantId: auth.tenantId,
      cashRegisterId: session.cash_register_id,
      custodianUserId: session.responsible_user_id
    });
    // Los límites operativos se resuelven y verifican aquí, dentro de la
    // misma transacción financiera que crea el movimiento: exceder un tope
    // sin excepción autorizada aborta la operación completa.
    const operationalDateText = String(session.operational_date).slice(0, 10);
    const { approvedExceptionId } = await limitsService.assertWithinLimits(client, {
      tenantId: auth.tenantId,
      branchId: session.branch_id,
      vaultId: null,
      subjectUserId: session.responsible_user_id,
      currency: session.currency,
      operationType: data.direction === 'INFLOW' ? 'CASH_INFLOW' : 'CASH_OUTFLOW',
      amount: String(data.amount),
      operationalDate: operationalDateText,
      exceptionRequestId: data.limitExceptionId ?? null
    });
    const current = await repository.createMovement(client, {
      tenantId: auth.tenantId,
      branchId: session.branch_id,
      sessionId,
      movementType: data.movementType,
      direction: data.direction,
      category: data.category,
      amount: data.amount,
      currency: session.currency,
      operationalDate: session.operational_date,
      reason: data.reason,
      evidenceUrls: data.evidenceUrls,
      actorId: auth.userId,
      idempotencyKey: data.idempotencyKey,
      bankAccountId: data.bankAccountId ?? null,
      sequenceCode: null
    });
    // Dos peticiones simultáneas con la misma clave: la segunda espera a que
    // la primera confirme y recibe su fila, no una segunda. Nada de lo que
    // sigue se repite.
    if (!current.inserted) {
      return { ...current, amount: money(current.amount), idempotentReplay: true };
    }
    // Entrada de efectivo usa la serie global de ingresos (CJ), salida la de
    // egresos (EG); solo cajas con cajero habilitado sellan número.
    // Se toma después del insert para que un reintento no consuma número.
    if (assignedCashierId) {
      current.sequenceCode = await denominationRepository.nextCashOperationCode(
        client, {
          tenantId: auth.tenantId,
          kind: data.direction === 'INFLOW' ? 'INCOME' : 'EGRESS',
          operationalDate: String(session.operational_date).slice(0, 10)
        }
      );
      await repository.setMovementSequenceCode(client, {
        tenantId: auth.tenantId, movementId: current.id, sequenceCode: current.sequenceCode
      });
    }
    await limitsService.consumeException(client, {
      tenantId: auth.tenantId,
      exceptionRequestId: approvedExceptionId,
      operationType: data.direction === 'INFLOW' ? 'CASH_INFLOW' : 'CASH_OUTFLOW',
      operationId: current.id,
      actorId: auth.userId,
      branchId: session.branch_id
    });
    // Depósito bancario (sale de caja hacia el banco) y retiro bancario
    // (entra a caja desde el banco) son movimientos genéricos con un
    // significado contable propio; el resto se contabiliza como entrada o
    // salida de efectivo simple.
    const movementOperationType = data.movementType === 'DEPOSIT' && data.direction === 'OUTFLOW'
      ? 'BANK_DEPOSIT'
      : data.movementType === 'WITHDRAWAL' && data.direction === 'INFLOW'
        ? 'BANK_WITHDRAWAL'
        : data.direction === 'INFLOW' ? 'CASH_INFLOW' : 'CASH_OUTFLOW';
    if (data.expenseId) {
      await operationalAccounting.settleExpenseWithCashMovement(client, {
        tenantId: auth.tenantId, actorId: auth.userId, expenseId: data.expenseId,
        cashMovementId: current.id,
        businessDate: String(session.operational_date).slice(0, 10),
        idempotencyKey: data.idempotencyKey, branchId: session.branch_id
      });
    } else if (bankGlAccountId && cashGlAccountId) {
      await accountingLedger.recordExplicitAccountingEvent(client, {
        tenantId:auth.tenantId,operationType:movementOperationType,
        sourceType:'cash_movement',sourceId:current.id,branchId:session.branch_id,
        currency:session.currency,amount:String(data.amount),
        operationalDate:String(session.operational_date).slice(0,10),
        description:`${data.category}: ${data.reason}`,actorId:auth.userId,
        lines:movementOperationType==='BANK_DEPOSIT'
          ? [{accountId:bankGlAccountId,direction:'DEBIT',amount:String(data.amount)},
             {accountId:cashGlAccountId,direction:'CREDIT',amount:String(data.amount)}]
          : [{accountId:cashGlAccountId,direction:'DEBIT',amount:String(data.amount)},
             {accountId:bankGlAccountId,direction:'CREDIT',amount:String(data.amount)}]
      });
    } else await accountingLedger.recordAccountingEvent(client, {
      tenantId: auth.tenantId,
      operationType: movementOperationType,
      sourceType: 'cash_movement',
      sourceId: current.id,
      branchId: session.branch_id,
      currency: session.currency,
      amount: String(data.amount),
      operationalDate: String(session.operational_date).slice(0, 10),
      description: `${data.category}: ${data.reason}`,
      actorId: auth.userId
    });
    if (data.denominationLines.length) {
      const denominations = await denominationRepository.denominationsByIds(
        client, data.denominationLines.map((line) => line.denominationId)
      );
      let totalMinor = 0n;
      const resolvedLines: Array<{ denominationId: string; currency: string; quantity: number }> = [];
      for (const line of data.denominationLines) {
        const denomination = denominations.find((row) => row.id === line.denominationId);
        if (!denomination || denomination.currency !== session.currency) {
          throw controlled(422, 'CASH_DENOMINATION_INVALID', 'Una denominación indicada no corresponde a la moneda de la caja.');
        }
        if (data.direction === 'OUTFLOW') {
          const expected = await denominationRepository.expectedQuantityForDenomination(
            client, auth.tenantId, sessionId, line.denominationId
          );
          if (line.quantity > expected) {
            throw controlled(422, 'CASH_DENOMINATION_INSUFFICIENT_INVENTORY', 'No hay suficientes unidades de una denominación en caja para este movimiento.');
          }
        }
        totalMinor += BigInt(line.quantity) * moneyToMinor(denomination.faceValue);
        resolvedLines.push({
          denominationId: line.denominationId,
          currency: denomination.currency,
          quantity: line.quantity
        });
      }
      if (totalMinor !== moneyToMinor(String(data.amount))) {
        throw controlled(422, 'CASH_DENOMINATION_SUM_MISMATCH', 'La suma de las denominaciones no coincide con el monto del movimiento.');
      }
      await denominationRepository.recordDenominationMovements(client, {
        tenantId: auth.tenantId,
        branchId: session.branch_id,
        cashRegisterId: session.cash_register_id,
        cashSessionId: sessionId,
        cashierUserId: session.responsible_user_id,
        currency: session.currency,
        direction: data.direction === 'INFLOW' ? 'IN' : 'OUT',
        sourceType: 'CASH_MOVEMENT',
        sourceId: current.id,
        operationalDate: String(session.operational_date).slice(0, 10),
        actorId: auth.userId,
        lines: resolvedLines
      });
      for (const line of resolvedLines) {
        await client.query(
          `INSERT INTO cash_movement_denomination_lines (
             tenant_id, branch_id, movement_id, denomination_id, currency, quantity
           ) VALUES ($1,$2,$3,$4,$5,$6)`,
          [auth.tenantId, session.branch_id, current.id, line.denominationId, line.currency, line.quantity]
        );
      }
    }
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_MOVEMENT_POSTED',
      'cash-movement', current.id,
      { branchId: session.branch_id, cashSessionId: sessionId, current }
    );
    return { ...current, amount: money(current.amount) };
  });
}

export async function reverseMovement(req: Request) {
  const auth = authOf(req);
  const movementId = uuid.parse(req.params.movementId);
  const data = cashMovementReverseSchema.parse(req.body);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const previous = await repository.movementById(
      client, auth.tenantId, movementId, true
    );
    if (!previous) {
      throw controlled(404, 'CASH_MOVEMENT_NOT_FOUND', 'Movimiento de caja no encontrado.');
    }
    const session = await repository.sessionById(
      client, auth.tenantId, previous.cash_session_id, true
    );
    assertOperator(req, session);
    if (previous.status === 'REVERSED') {
      throw controlled(409, 'CASH_MOVEMENT_ALREADY_REVERSED', 'Este movimiento ya fue revertido.');
    }
    /*
     * El reverso genérico solo alcanza a los movimientos sueltos.
     *
     * Un desembolso, el compensatorio de una diferencia o la devolución de
     * un traspaso rechazado pertenecen a un hecho de negocio con su propio
     * flujo de reverso —el que también deshace el préstamo, el expediente o
     * el traspaso—. Marcarlos REVERSED desde aquí dejaba el préstamo
     * desembolsado con su dinero de vuelta en la gaveta; la base lo rechaza
     * además (118), pero el mensaje tiene que decir a dónde ir.
     */
    if (previous.source_type || previous.movement_type === 'LOAN_DISBURSEMENT') {
      throw controlled(
        409,
        'CASH_MOVEMENT_SOURCE_BOUND',
        'Este movimiento pertenece a una operación financiera. Reviértela '
          + 'desde su propio flujo: el reverso del desembolso o de la diferencia.'
      );
    }
    // Y solo mientras el dinero sigue en la gaveta: cerrada la jornada, el
    // efectivo ya se contó y se entregó; lo que haya que corregir es un
    // ajuste posterior, no una reescritura de lo contado.
    if (!['OPEN', 'REOPENED'].includes(session.status)) {
      throw controlled(
        409,
        'CASH_SESSION_NOT_OPERABLE',
        'La jornada ya no está abierta: sus movimientos no admiten reverso.'
      );
    }
    const denominationLines = await client.query(
      `SELECT denomination_id AS "denominationId", currency, quantity
       FROM cash_movement_denomination_lines
       WHERE tenant_id = $1 AND movement_id = $2`,
      [auth.tenantId, movementId]
    );
    if (previous.direction === 'INFLOW') {
      for (const line of denominationLines.rows) {
        const available = await denominationRepository.expectedQuantityForDenomination(
          client, auth.tenantId, session.id, line.denominationId
        );
        if (line.quantity > available) {
          throw controlled(422, 'CASH_DENOMINATION_INSUFFICIENT_INVENTORY',
            'No hay suficientes unidades en caja para devolver las denominaciones del ingreso.');
        }
      }
    }
    const current = await repository.reverseMovement(client, {
      tenantId: auth.tenantId,
      movementId,
      actorId: auth.userId,
      reason: data.reason
    });
    const reversedOperationType = previous.movement_type === 'DEPOSIT'
      && previous.direction === 'OUTFLOW'
      ? 'BANK_DEPOSIT'
      : previous.movement_type === 'WITHDRAWAL' && previous.direction === 'INFLOW'
        ? 'BANK_WITHDRAWAL'
        : previous.direction === 'INFLOW' ? 'CASH_INFLOW' : 'CASH_OUTFLOW';
    const expenseReversed = await operationalAccounting.reverseCashExpensePayment(client, {
      tenantId: auth.tenantId, actorId: auth.userId, cashMovementId: movementId,
      businessDate: String(session.operational_date).slice(0, 10), reason: data.reason
    });
    if (!expenseReversed) await accountingLedger.reverseAccountingEvent(client, {
      tenantId: auth.tenantId,
      operationType: reversedOperationType,
      sourceType: 'cash_movement',
      sourceId: movementId,
      operationalDate: String(session.operational_date).slice(0, 10),
      reason: data.reason,
      actorId: auth.userId
    });
    if (denominationLines.rowCount) {
      // El reverso compensa el inventario físico exactamente en sentido
      // contrario; el movimiento original nunca se edita ni se borra.
      await denominationRepository.recordDenominationMovements(client, {
        tenantId: auth.tenantId,
        branchId: session.branch_id,
        cashRegisterId: session.cash_register_id,
        cashSessionId: session.id,
        cashierUserId: session.responsible_user_id,
        currency: session.currency,
        direction: previous.direction === 'INFLOW' ? 'OUT' : 'IN',
        sourceType: 'CASH_MOVEMENT_REVERSAL',
        sourceId: movementId,
        operationalDate: String(session.operational_date).slice(0, 10),
        actorId: auth.userId,
        lines: denominationLines.rows
      });
    }
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_MOVEMENT_REVERSED',
      'cash-movement', movementId,
      {
        branchId: session.branch_id,
        cashSessionId: session.id,
        previous,
        current,
        reason: data.reason
      }
    );
    return current;
  });
}

export async function submit(req: Request) {
  const auth = authOf(req);
  const sessionId = uuid.parse(req.params.sessionId);
  const data = submitCashSessionSchema.parse(req.body);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const session = await repository.sessionById(
      client, auth.tenantId, sessionId, true
    );
    assertOperator(req, session);
    const requestFingerprint = closureFingerprint(data);
    const priorClosures = await repository.sessionClosures(client, auth.tenantId, sessionId);
    const prior = priorClosures.find(row => row.snapshot.idempotencyKey === data.idempotencyKey);
    if (prior) {
      if (prior.snapshot.requestFingerprint !== requestFingerprint) {
        throw controlled(409, 'IDEMPOTENCY_CONFLICT', 'La clave del cierre ya pertenece a una declaración distinta.');
      }
      const closedDirectly = prior.status === 'CLOSED_DIRECT';
      return { ...prior, expectedTotal: money(prior.expectedTotal), declaredTotal: money(prior.declaredTotal),
        differenceTotal: money(prior.differenceTotal), closedDirectly,
        ...(closedDirectly ? { closedAt: session.closed_at } : {}), idempotentReplay: true };
    }
    if (!['OPEN', 'REOPENED'].includes(session.status)) {
      throw controlled(409, 'CASH_SESSION_ALREADY_SUBMITTED', 'Esta jornada ya fue enviada.');
    }
    await auditsService.assertNoAuditBlocksClosure(client, {
      tenantId: auth.tenantId, closure: 'SESSION', branchId: session.branch_id,
      cashRegisterId: session.cash_register_id, cashSessionId: sessionId
    });
    const summary = await repository.sessionSummary(
      client, auth.tenantId, sessionId
    );
    const declared = new Map(
      data.declarations.map((line) => [line.method, line])
    );
    for (const declaration of data.declarations) {
      const validEvidence = await evidenceRepository.validSessionEvidenceCount(
        client,
        {
          tenantId: auth.tenantId,
          sessionId,
          method: declaration.method,
          purpose: 'CLOSURE',
          evidenceIds: declaration.evidenceUrls
        }
      );
      if (validEvidence !== declaration.evidenceUrls.length) {
        throw controlled(
          409,
          'CASH_CLOSURE_EVIDENCE_INVALID',
          'Una evidencia del cierre no existe o pertenece a otra jornada.'
        );
      }
    }
    const lines = summary.map((line) => {
      const declaration = declared.get(line.code);
      const expected = moneyToMinor(line.expectedAmount);
      const declaredAmount = moneyToMinor(declaration?.declaredAmount ?? 0);
      const difference = declaredAmount - expected;
      let status = difference < 0n
        ? 'SHORTAGE'
        : difference > 0n
          ? 'OVERAGE'
          : 'BALANCED';
      if (
        expected > 0n
        && line.requiresEvidence
        && !(declaration?.evidenceUrls.length)
      ) status = 'EVIDENCE_PENDING';
      if (
        expected > 0n
        && line.requiresBankReconciliation
        && !declaration?.reference
      ) status = 'DEPOSIT_PENDING';
      const reconciliation = difference === 0n ? expected : (
        difference < 0n ? -difference : difference
      );
      return {
        method: line.code,
        expectedAmount: minorToMoneyText(expected),
        declaredAmount: minorToMoneyText(declaredAmount),
        differenceAmount: minorToMoneyText(difference),
        reconciliationAmount: minorToMoneyText(reconciliation),
        reference: declaration?.reference ?? null,
        evidenceUrls: declaration?.evidenceUrls ?? [],
        status
      };
    });
    const expectedTotal = lines.reduce(
      (total, line) => total + moneyToMinor(line.expectedAmount), 0n
    );
    const declaredTotal = lines.reduce(
      (total, line) => total + moneyToMinor(line.declaredAmount), 0n
    );
    const paymentCount = summary.reduce(
      (count, line) => count + Number(line.paymentCount), 0
    );

    // Una caja con cajero habilitado declara el efectivo contado por
    // denominación; la suma debe coincidir exactamente con lo declarado en
    // el método Efectivo, y toda denominación con movimientos en el
    // inventario esperado queda visible aunque el cajero la haya omitido.
    const denominationLines: Array<{
      denominationId: string;
      currency: string;
      expectedQuantity: number;
      declaredQuantity: number;
      differenceQuantity: number;
    }> = [];
    {
      const cashDeclaration = declared.get('CASH');
      if (!cashDeclaration || (!cashDeclaration.denominationLines.length
        && moneyToMinor(cashDeclaration.declaredAmount) !== 0n)) {
        throw controlled(422, 'CASH_DENOMINATION_REQUIRED', 'Declara las denominaciones físicas del efectivo contado.');
      }
      const expectedRows = await denominationRepository.expectedInventoryBySession(
        client, auth.tenantId, sessionId
      );
      const declaredIds = cashDeclaration.denominationLines.map((line) => line.denominationId);
      const allIds = [...new Set([...declaredIds, ...expectedRows.map((row) => row.denominationId)])];
      const denominations = await denominationRepository.denominationsByIds(client, allIds);
      const expectedMap = new Map(expectedRows.map((row) => [row.denominationId, row.expectedQuantity]));
      const declaredMap = new Map(cashDeclaration.denominationLines.map((line) => [line.denominationId, line.quantity]));
      let declaredMinor = 0n;
      for (const denomination of denominations) {
        if (denomination.currency !== session.currency) {
          throw controlled(422, 'CASH_DENOMINATION_INVALID', 'Una denominación declarada no corresponde a la moneda de la caja.');
        }
        const declaredQuantity = declaredMap.get(denomination.id) ?? 0;
        const expectedQuantity = expectedMap.get(denomination.id) ?? 0;
        declaredMinor += BigInt(declaredQuantity) * moneyToMinor(denomination.faceValue);
        denominationLines.push({
          denominationId: denomination.id,
          currency: denomination.currency,
          expectedQuantity,
          declaredQuantity,
          differenceQuantity: declaredQuantity - expectedQuantity
        });
      }
      if (declaredMinor !== moneyToMinor(cashDeclaration.declaredAmount)) {
        throw controlled(422, 'CASH_DENOMINATION_SUM_MISMATCH', 'La suma de las denominaciones no coincide con el efectivo declarado.');
      }
    }

    const closure = await repository.createClosure(client, {
      tenantId: auth.tenantId,
      branchId: session.branch_id,
      sessionId,
      actorId: auth.userId,
      expectedTotal: minorToMoneyText(expectedTotal),
      declaredTotal: minorToMoneyText(declaredTotal),
      differenceTotal: minorToMoneyText(declaredTotal - expectedTotal),
      paymentCount,
      snapshot: {
        idempotencyKey: data.idempotencyKey,
        requestFingerprint,
        operationalDate: String(session.operational_date).slice(0, 10),
        cashRegisterId: session.cash_register_id,
        responsibleUserId: session.responsible_user_id,
        observations: data.observations ?? null,
        summary
      },
      lines,
      denominationLines
    });
    const directOwnerClose = isOwner(req)
      && session.responsible_user_id === auth.userId;
    if (directOwnerClose) {
      const current = await repository.closeOwnerSession(client, {
        tenantId: auth.tenantId,
        sessionId,
        closureId: closure.id,
        reason: 'Cierre directo del propietario.'
      });
      await accountingLedger.recordAccountingCheckpoint(client, {
        tenantId: auth.tenantId,
        operationType: 'CASHIER_CLOSURE',
        sourceType: 'cash_session_closure',
        sourceId: closure.id,
        branchId: session.branch_id,
        currency: session.currency,
        amount: closure.declaredTotal,
        operationalDate: String(session.operational_date).slice(0, 10),
        description: 'Cierre directo del propietario de la jornada de caja.',
        actorId: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_SESSION_OWNER_DIRECT_CLOSED',
        'cash-session', sessionId,
        {
          branchId: session.branch_id,
          closureId: closure.id,
          expectedTotal: minorToMoneyText(expectedTotal),
          declaredTotal: minorToMoneyText(declaredTotal),
          differenceTotal: minorToMoneyText(declaredTotal - expectedTotal),
          workflow: 'DIRECT_OWNER_CLOSE',
          unresolvedDifferences: lines.filter((line) => line.status !== 'BALANCED').length
        }
      );
      return {
        ...closure,
        status: 'CLOSED_DIRECT',
        closedDirectly: true,
        closedAt: current.closedAt,
        expectedTotal: money(closure.expectedTotal),
        declaredTotal: money(closure.declaredTotal),
        differenceTotal: money(closure.differenceTotal)
      };
    }
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_SESSION_SUBMITTED',
      'cash-session', sessionId,
      {
        branchId: session.branch_id,
        closureId: closure.id,
        expectedTotal: minorToMoneyText(expectedTotal),
        declaredTotal: minorToMoneyText(declaredTotal),
        differenceTotal: minorToMoneyText(declaredTotal - expectedTotal)
      }
    );
    return {
      ...closure,
      expectedTotal: money(closure.expectedTotal),
      declaredTotal: money(closure.declaredTotal),
      differenceTotal: money(closure.differenceTotal)
    };
  });
}

export async function review(req: Request) {
  const auth = authOf(req);
  const sessionId = uuid.parse(req.params.sessionId);
  const data = cashReviewSchema.parse(req.body);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const session = await repository.sessionById(
      client, auth.tenantId, sessionId, true
    );
    assertSessionVisible(req, session);
    if (isOwner(req) && session.responsible_user_id === auth.userId) {
      throw controlled(
        409,
        'CASH_OWNER_DIRECT_CLOSE_REQUIRED',
        'El propietario cierra su propia jornada directamente; no pasa por revisión.'
      );
    }
    if (session.status !== 'SUBMITTED') {
      throw controlled(409, 'CASH_SESSION_NOT_SUBMITTED', 'La jornada no está pendiente de revisión.');
    }
    if (!isOwner(req) && session.responsible_user_id === auth.userId) {
      throw controlled(403, 'CASH_SELF_REVIEW_DENIED', 'No puedes revisar tu propio cierre.');
    }
    const closure = await repository.currentClosureForUpdate(
      client, auth.tenantId, sessionId
    );
    const current = await repository.markUnderReview(client, {
      tenantId: auth.tenantId,
      sessionId,
      closureId: closure.id,
      actorId: auth.userId,
      reason: data.reason
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_SESSION_UNDER_REVIEW',
      'cash-session', sessionId,
      { branchId: session.branch_id, closureId: closure.id, reason: data.reason }
    );
    return current;
  });
}

export async function decide(req: Request) {
  const auth = authOf(req);
  const sessionId = uuid.parse(req.params.sessionId);
  const data = cashDecisionSchema.parse(req.body);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const session = await repository.sessionById(
      client, auth.tenantId, sessionId, true
    );
    assertSessionVisible(req, session);
    if (isOwner(req) && session.responsible_user_id === auth.userId) {
      throw controlled(
        409,
        'CASH_OWNER_DIRECT_CLOSE_REQUIRED',
        'El propietario cierra su propia jornada directamente; no pasa por aprobación.'
      );
    }
    if (!['SUBMITTED', 'UNDER_REVIEW'].includes(session.status)) {
      throw controlled(409, 'CASH_SESSION_NOT_REVIEWABLE', 'La jornada no está disponible para decisión.');
    }
    if (
      session.responsible_user_id === auth.userId
    ) {
      throw controlled(403, 'CASH_SELF_APPROVAL_DENIED', 'No puedes aprobar tu propio cierre.');
    }
    const closure = await repository.currentClosureForUpdate(
      client, auth.tenantId, sessionId
    );
    const pending = await repository.pendingDifferences(
      client, auth.tenantId, closure.id
    );
    if (
      data.decision === 'APPROVE'
      && pending > 0
      && !data.allowDifferenceException
    ) {
      throw controlled(
        409,
        'CASH_DIFFERENCES_PENDING',
        'Existen diferencias pendientes. Resuélvelas o apruébalas como excepción.',
        { openDifferences: pending }
      );
    }
    if (
      data.allowDifferenceException
      && !can(req, 'cash.reconciliation.approve-exception')
    ) {
      throw controlled(403, 'CASH_EXCEPTION_DENIED', 'No tienes permiso para aprobar diferencias como excepción.');
    }
    if (data.allowDifferenceException && pending > 0) {
      const decided = await repository.resolveDifferencesAsException(client, {
        tenantId: auth.tenantId,
        closureId: closure.id,
        actorId: auth.userId,
        resolution: data.reason
      });
      for (const difference of decided) {
        await differencesRepository.recordEvent(client, {
          tenantId: auth.tenantId,
          differenceId: difference.id,
          eventType: 'APPROVED',
          previousStatus: difference.previousStatus,
          nextStatus: 'APPROVED',
          notes: `Aprobada como excepción al decidir el cierre: ${data.reason}`,
          actorId: auth.userId
        });
      }
    }
    const current = await repository.decideClosure(client, {
      tenantId: auth.tenantId,
      sessionId,
      closureId: closure.id,
      actorId: auth.userId,
      decision: data.decision,
      reason: data.reason
    });
    await audit(
      client, auth.tenantId, auth.userId,
      data.decision === 'APPROVE' ? 'CASH_SESSION_APPROVED' : 'CASH_SESSION_REJECTED',
      'cash-session', sessionId,
      {
        branchId: session.branch_id,
        closureId: closure.id,
        previousStatus: session.status,
        newStatus: current.status,
        differenceException: data.allowDifferenceException,
        reason: data.reason
      }
    );
    return current;
  });
}

export async function close(req: Request) {
  const auth = authOf(req);
  const sessionId = uuid.parse(req.params.sessionId);
  const data = cashCloseSchema.parse(req.body);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const session = await repository.sessionById(
      client, auth.tenantId, sessionId, true
    );
    assertSessionVisible(req, session);
    await auditsService.assertNoAuditBlocksClosure(client, {
      tenantId: auth.tenantId, closure: 'SESSION', branchId: session.branch_id,
      cashRegisterId: session.cash_register_id, cashSessionId: sessionId
    });
    const pendingDelivery = await client.query(
      `SELECT count(*)::int AS count FROM cash_fund_deliveries
       WHERE tenant_id = $1 AND cash_session_id = $2 AND status = 'PENDING_CONFIRMATION'`,
      [auth.tenantId, sessionId]
    );
    if (Number(pendingDelivery.rows[0].count) > 0) {
      throw controlled(
        409,
        'CASH_SESSION_DELIVERY_PENDING',
        'Existe una entrega o devolución sin confirmar. Resuélvela antes de cerrar la caja.'
      );
    }
    const pendingTransfer = await client.query(
      `SELECT id FROM cash_transfers WHERE tenant_id=$1 AND cash_session_id=$2
        AND (status IN ('REQUESTED','APPROVED','DISPATCHED')
          OR (status='REJECTED' AND dispatched_at IS NOT NULL AND reversed_at IS NULL)) LIMIT 1`,
      [auth.tenantId, sessionId]);
    if (pendingTransfer.rows.length) {
      throw controlled(409, 'CASH_SESSION_TRANSFER_PENDING', 'Completa la recepción o resuelve la transferencia pendiente antes de cerrar.');
    }
    /*
     * La gaveta no se cierra con dinero dentro.
     *
     * Cerrar el cuadre es declarar cuánto hay; devolverlo es otra cosa, y
     * hasta ahora nada obligaba a lo segundo. Un cajero podía cuadrar
     * perfectamente y quedarse con el efectivo: la jornada quedaba CLOSED, el
     * oficial cerraba su custodia devolviendo solo lo que él tenía en la mano,
     * y la diferencia aparecía como faltante del oficial —de quien ya no
     * tenía ese dinero—. Al día siguiente esa caja abría con una entrega
     * nueva sobre un efectivo que el libro de la bóveda ya no reconocía.
     *
     * Solo aplica a las cajas con cajero asignado, que son las que tienen
     * oficial y bóveda detrás. Una caja operada por el propietario no tiene a
     * quién entregarle: ahí el fondo se queda y eso es la política.
     *
     * Lo que debe quedar en cero no es el esperado a secas, sino el esperado
     * menos lo ya reconocido como diferencia. Un cajero con un faltante de
     * 500 solo puede devolver lo que tiene: tras la entrega, el libro sigue
     * esperando esos 500 que son exactamente el faltante ya declarado y con
     * su expediente abierto. Exigir cero pelado dejaría esa jornada sin poder
     * cerrarse nunca, y la forma de "arreglarlo" habría sido tocar el
     * expediente.
     */
    const custodyCashier = await cashiersRepository.assignedCashierForRegister(
      client, auth.tenantId, session.cash_register_id,
      String(session.operational_date).slice(0, 10)
    );
    const originalCustody = await returnCustodyForSession(client, auth.tenantId, session);
    const originalCustodyTerminated = originalCustody && ['CLOSED', 'CANCELLED'].includes(originalCustody.status);
    if (custodyCashier || originalCustodyTerminated) {
      const summary = await repository.sessionSummary(
        client, auth.tenantId, sessionId
      );
      const handoffClosure = await repository.currentClosureForUpdate(
        client, auth.tenantId, sessionId
      );
      const remaining = await cashHandoffRemaining(client, auth.tenantId,
        String(summary.find((line) => line.code === 'CASH')?.expectedAmount ?? '0'),
        handoffClosure?.id);
      if (remaining !== 0n) {
        throw controlled(
          409,
          'CASH_SESSION_HANDOFF_PENDING',
          'La caja todavía tiene efectivo sin entregar. Traspásalo al oficial '
            + 'y cierra cuando él haya confirmado el recuento.'
        );
      }
    }
    const { rows: [historic] } = await client.query<{ id: string; status: string; hasEvidence: boolean }>(
      `SELECT t.id, t.status, EXISTS (
         SELECT 1 FROM audit_logs a
          WHERE a.tenant_id=t.tenant_id AND a.entity_id=t.id AND a.entity_type='cash-transfer'
            AND a.action='ACCOUNTING_CASH_HISTORICAL_RECOVERY_REQUESTED'
            AND a.metadata->>'sessionId'=t.cash_session_id::text
            AND a.metadata->>'originalCustodyId'=$3::text
            AND a.metadata->>'destinationCustodyId'=t.custody_id::text
       ) AS "hasEvidence"
       FROM cash_transfers t
       WHERE t.tenant_id=$1 AND t.cash_session_id=$2 AND t.status IN ('RECEIVED','RECONCILED')
         AND t.transfer_type='CASHIER_TO_OFFICER' AND t.is_extraordinary
         AND t.custody_id<>$3::uuid
       ORDER BY "hasEvidence", (t.status='RECEIVED') DESC, t.id LIMIT 1`,
      [auth.tenantId, sessionId, originalCustodyTerminated ? originalCustody.id : null]);
    if (historic && !historic.hasEvidence) {
      throw controlled(409, 'CASH_HISTORICAL_RECOVERY_EVIDENCE_REQUIRED',
        'No se encontró la constancia de origen y destino de esta recuperación.');
    }
    if (historic?.status === 'RECEIVED') {
      throw controlled(409, 'CASH_HISTORICAL_RECOVERY_RECONCILE_REQUIRED',
        'Concilia la recuperación recibida antes de finalizar la jornada.');
    }
    if (historic && !can(req, 'cash.sessions.approve')) {
      throw controlled(403, 'CASH_HISTORICAL_RECOVERY_CLOSE_DENIED',
        'Se requiere permiso de aprobación de jornadas para cerrar esta recuperación.');
    }
    const directOwnerClose = !historic && isOwner(req)
      && session.responsible_user_id === auth.userId
      && ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED'].includes(session.status);
    if (directOwnerClose) {
      const closure = await repository.currentClosureForUpdate(
        client, auth.tenantId, sessionId
      );
      if (!closure) {
        throw controlled(
          409,
          'CASH_CLOSURE_NOT_FOUND',
          'La jornada no tiene una declaración de cierre para cerrar directamente.'
        );
      }
      const current = await repository.closeOwnerSession(client, {
        tenantId: auth.tenantId,
        sessionId,
        closureId: closure.id,
        reason: data.reason
      });
      await accountingLedger.recordAccountingCheckpoint(client, {
        tenantId: auth.tenantId,
        operationType: 'CASHIER_CLOSURE',
        sourceType: 'cash_session_closure',
        sourceId: closure.id,
        branchId: session.branch_id,
        currency: session.currency,
        amount: String(closure.declared_total),
        operationalDate: String(session.operational_date).slice(0, 10),
        description: 'Cierre directo del propietario de la jornada de caja.',
        actorId: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_SESSION_OWNER_DIRECT_CLOSED',
        'cash-session', sessionId,
        {
          branchId: session.branch_id,
          closureId: closure.id,
          previousStatus: session.status,
          newStatus: current.status,
          workflow: 'DIRECT_OWNER_CLOSE',
          reason: data.reason
        }
      );
      return current;
    }
    if (session.status !== 'APPROVED') {
      throw controlled(409, 'CASH_SESSION_NOT_APPROVED', 'La jornada debe estar aprobada antes del cierre definitivo.');
    }
    const finalClosure = await repository.currentClosureForUpdate(
      client, auth.tenantId, sessionId
    );
    const checkpointDate = historic ? await repository.operationalDate(client, auth.tenantId)
      : String(session.operational_date).slice(0, 10);
    if (historic) {
      await assertBusinessDayOpen(client, { tenantId: auth.tenantId, branchId: session.branch_id,
        currency: session.currency, operationalDate: checkpointDate });
    }
    const current = await repository.closeSession(client, {
      tenantId: auth.tenantId,
      sessionId,
      reason: data.reason
    });
    if (finalClosure) {
      await accountingLedger.recordAccountingCheckpoint(client, {
        tenantId: auth.tenantId,
        operationType: 'CASHIER_CLOSURE',
        sourceType: 'cash_session_closure',
        sourceId: finalClosure.id,
        branchId: session.branch_id,
        currency: session.currency,
        amount: String(finalClosure.declared_total),
        operationalDate: checkpointDate,
        description: 'Cierre definitivo de la jornada de caja.',
        actorId: auth.userId
      });
    }
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_SESSION_CLOSED',
      'cash-session', sessionId,
      { branchId: session.branch_id, reason: data.reason,
        ...(historic ? { recoveryTransferId: historic.id, checkpointDate, originalOperationalDate: session.operational_date } : {}) }
    );
    return current;
  });
}

export async function reopen(req: Request) {
  const auth = authOf(req);
  const sessionId = uuid.parse(req.params.sessionId);
  const data = cashReopenSchema.parse(req.body);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    await assertCashModuleEnabled(client, auth.tenantId);
    const session = await repository.sessionById(
      client, auth.tenantId, sessionId, true
    );
    assertSessionVisible(req, session);
    if (!can(req, 'cash.sessions.reopen')) {
      throw controlled(403, 'CASH_SESSION_REOPEN_DENIED', 'No tienes permiso para reabrir jornadas.');
    }
    /*
     * Se reabre lo que todavía tiene el dinero dentro.
     *
     * Una jornada CLOSED ya contó, entregó y asentó su cierre; volver a
     * abrirla convertiría ese cierre en mentira. Lo mismo si el efectivo ya
     * volvió al oficial —hay una devolución confirmada— o si la fecha de la
     * jornada ya se cerró en la bóveda o en el corte operativo: los
     * movimientos nuevos caerían en un día que ya no existe.
     */
    if (['OPEN', 'REOPENED', 'CANCELLED', 'CLOSED', 'PENDING_FUNDING'].includes(session.status)) {
      throw controlled(409, 'CASH_SESSION_REOPEN_INVALID', 'Esta jornada no puede reabrirse en su estado actual.');
    }
    const handoff = await sessionHandoffState(client, auth.tenantId, sessionId);
    if (handoff.pendingDelivery || handoff.pendingTransfer) {
      throw controlled(409, 'CASH_SESSION_HANDOFF_IN_PROGRESS',
        'Resuelve la entrega o transferencia pendiente antes de reabrir la jornada.');
    }
    if (handoff.confirmedReturn) {
      throw controlled(
        409,
        'CASH_SESSION_HANDED_OFF',
        'El efectivo de esta jornada ya fue devuelto al oficial: no se reabre.'
      );
    }
    await assertBusinessDayOpen(client, {
      tenantId: auth.tenantId,
      branchId: session.branch_id,
      currency: session.currency,
      operationalDate: String(session.operational_date).slice(0, 10)
    });
    const current = await repository.reopenSession(client, {
      tenantId: auth.tenantId,
      sessionId,
      actorId: auth.userId,
      reason: data.reason
    });
    await audit(
      client, auth.tenantId, auth.userId, 'CASH_SESSION_REOPENED',
      'cash-session', sessionId,
      {
        branchId: session.branch_id,
        previousStatus: session.status,
        newStatus: current.status,
        reason: data.reason
      }
    );
    return current;
  });
}

export async function dailySummary(req: Request) {
  const auth = authOf(req);
  const context = branchContextOf(req);
  const query = cashDailySummarySchema.parse(req.query);
  if (query.branchId) assertAuthorizedBranch(req, query.branchId);
  return repository.cashRepository.withTenant(auth.tenantId, async (client) => {
    const currentOperationalDate = await repository.operationalDate(
      client, auth.tenantId
    );
    const operationalDate = query.date ?? currentOperationalDate;
    const branchId = query.branchId ?? context.branchId;
    const rows = await repository.dailySummary(client, {
      tenantId: auth.tenantId,
      branchId,
      operationalDate
    });
    const breakdown = await repository.dailyBreakdown(client, {
      tenantId: auth.tenantId,
      branchId,
      operationalDate
    });
    const publicBreakdown = breakdown.map((row) => ({
      ...row,
      total: money(row.total)
    }));
    return {
      operationalDate,
      currentOperationalDate,
      branchId,
      currencies: rows.map((row) => ({
        ...row,
        total: money(row.total)
      })),
      breakdown: {
        branches: publicBreakdown.filter((row) => row.dimension === 'BRANCH'),
        users: publicBreakdown.filter((row) => row.dimension === 'USER'),
        methods: publicBreakdown.filter((row) => row.dimension === 'METHOD'),
        registers: publicBreakdown.filter((row) => row.dimension === 'REGISTER'),
        channels: publicBreakdown.filter((row) => row.dimension === 'CHANNEL')
      }
    };
  });
}

/*
 * Nombres de sucursal, persona, método, caja y canal vienen de datos de
 * negocio: pasan por la neutralización canónica de fórmulas. Cantidades e
 * importes se escriben como cifras. Solo cambia la codificación de salida.
 */
const csvCell = csvReportCell;

export function dailySummaryCsv(report: Awaited<ReturnType<typeof dailySummary>>) {
  const lines = [
    [
      'Tipo',
      'Nombre',
      'Moneda',
      'Cantidad de pagos',
      'Total',
      'Fecha operativa'
    ].map(csvCell).join(',')
  ];
  for (const item of report.currencies) {
    for (const [name, count, total] of [
      ['Cobrado confirmado', item.paymentCount, item.total],
      ['Jornadas abiertas', item.openSessions, ''],
      ['Jornadas pendientes', item.pendingSessions, ''],
      ['Pagos sin jornada', item.paymentsWithoutSession, ''],
      ['Pagos tardíos', item.latePayments, ''],
      ['Diferencias pendientes', item.pendingDifferences, ''],
      ['Depósitos o evidencias pendientes', item.pendingDeposits, ''],
      ['Reversiones', item.reversals, ''],
      ['Faltantes', '', item.shortages],
      ['Sobrantes', '', item.overages]
    ] as const) {
      lines.push([
        'Resumen',
        name,
        item.currency,
        count,
        total,
        report.operationalDate
      ].map(csvCell).join(','));
    }
  }
  for (const [label, items] of [
    ['Sucursal', report.breakdown.branches],
    ['Persona que cobró', report.breakdown.users],
    ['Método', report.breakdown.methods],
    ['Caja', report.breakdown.registers],
    ['Canal', report.breakdown.channels]
  ] as const) {
    for (const item of items) {
      lines.push([
        label,
        item.name,
        item.currency,
        item.paymentCount,
        item.total,
        report.operationalDate
      ].map(csvCell).join(','));
    }
  }
  return `\uFEFF${lines.join('\n')}\n`;
}

export async function listDenominations(req: Request) {
  const auth = authOf(req);
  const currencyParam = String(req.query.currency ?? '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currencyParam)) {
    throw controlled(400, 'CASH_CURRENCY_REQUIRED', 'Indica una moneda válida de tres letras.');
  }
  return repository.cashRepository.withTenant(auth.tenantId, (client) =>
    denominationRepository.denominationsByCurrency(client, currencyParam)
  ).then((rows) => rows.map((row) => ({ ...row, faceValue: money(row.faceValue) })));
}
