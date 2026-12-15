import type { Request } from 'express';
import type { PoolClient } from 'pg';
import {
  assertAuthorizedBranch,
  branchContextOf
} from '../branches/branch-access.service.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { audit } from '../../shared/utils.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { reauthenticateForSensitiveAction } from '../mfa/mfa.service.js';
import * as cashRepository from './cash.repository.js';
import * as repository from './cash-limits.repository.js';
import type {
  CashLimitKind,
  CashOperationType
} from './cash-limits.repository.js';
import {
  cashLimitExceptionDecisionSchema,
  cashLimitExceptionListSchema,
  cashLimitExceptionSchema,
  cashLimitPolicyListSchema,
  cashLimitPolicyRetireSchema,
  cashLimitPolicySchema
} from './cash.schemas.js';

function controlled(
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>
) {
  return { status, code, message, ...(details ? { details } : {}) };
}

function isOwner(req: Request): boolean {
  return authOf(req).isTenantOwner === true;
}

function can(req: Request, permission: string): boolean {
  return isOwner(req) || hasPermission(authOf(req), permission);
}

const LIMIT_KIND_LABEL: Record<CashLimitKind, string> = {
  SINGLE: 'por operación individual',
  DAILY: 'de total diario',
  CUSTODY_CASH: 'de efectivo máximo bajo custodia'
};

/**
 * Verifica los límites configurados dentro de la transacción financiera en
 * curso. Si la operación excede un tope y no trae una excepción autorizada,
 * lanza un error controlado que informa límite configurado, monto solicitado
 * y diferencia: nunca aprueba automáticamente.
 *
 * Devuelve el identificador de la excepción que quedó validada, para que la
 * operación la consuma una vez creada su fila (y así el consumo apunte a un
 * hecho económico real y quede trazado).
 */
export async function assertWithinLimits(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    vaultId: string | null;
    subjectUserId: string;
    currency: string;
    operationType: CashOperationType;
    amount: string;
    operationalDate: string;
    exceptionRequestId?: string | null;
    /**
     * Total ya bajo custodia con el que debe compararse el tope de efectivo
     * en custodia. Solo lo envían las operaciones de custodia/bóveda.
     */
    custodyCashAfter?: string | null;
  }
): Promise<{ approvedExceptionId: string | null }> {
  const amountMinor = moneyToMinor(input.amount);

  const checks: Array<{ kind: CashLimitKind; valueMinor: bigint }> = [
    { kind: 'SINGLE', valueMinor: amountMinor }
  ];

  const dailyTotal = await repository.dailyOperationTotal(client, {
    tenantId: input.tenantId,
    branchId: input.branchId,
    subjectUserId: input.subjectUserId,
    currency: input.currency,
    operationType: input.operationType,
    operationalDate: input.operationalDate
  });
  checks.push({
    kind: 'DAILY',
    valueMinor: moneyToMinor(dailyTotal) + amountMinor
  });

  if (input.custodyCashAfter !== undefined && input.custodyCashAfter !== null) {
    checks.push({
      kind: 'CUSTODY_CASH',
      valueMinor: moneyToMinor(input.custodyCashAfter)
    });
  }

  for (const check of checks) {
    const limit = await repository.effectiveLimit(client, {
      tenantId: input.tenantId,
      branchId: input.branchId,
      vaultId: input.vaultId,
      subjectUserId: input.subjectUserId,
      currency: input.currency,
      operationType: input.operationType,
      limitKind: check.kind,
      operationalDate: input.operationalDate
    });
    if (!limit) continue;

    const limitMinor = moneyToMinor(limit.limitAmount);
    if (check.valueMinor <= limitMinor) continue;

    const differenceMinor = check.valueMinor - limitMinor;
    const exception = input.exceptionRequestId
      ? await repository.exceptionRequestById(
        client, input.tenantId, input.exceptionRequestId, true
      )
      : undefined;

    if (!exception) {
      throw controlled(
        409,
        'CASH_LIMIT_EXCEEDED',
        `Esta operación excede el límite ${LIMIT_KIND_LABEL[check.kind]} configurado. `
        + 'Solicita una excepción para que otro usuario autorizado la apruebe.',
        {
          limitKind: check.kind,
          policyId: limit.policyId,
          operationType: input.operationType,
          currency: input.currency,
          limitAmount: limit.limitAmount,
          requestedAmount: minorToMoneyText(check.valueMinor),
          differenceAmount: minorToMoneyText(differenceMinor)
        }
      );
    }

    // Una excepción solo sirve para el tope, la operación, la moneda, el
    // responsable, la sucursal y la fecha operativa exactos para los que se
    // autorizó, y nunca por debajo del monto que ahora se intenta.
    const mismatched = exception.status !== 'APPROVED'
      || exception.limit_kind !== check.kind
      || exception.operation_type !== input.operationType
      || exception.currency !== input.currency
      || exception.subject_user_id !== input.subjectUserId
      || exception.branch_id !== input.branchId
      || String(exception.operational_date).slice(0, 10) !== input.operationalDate
      || moneyToMinor(String(exception.requested_amount)) < check.valueMinor;
    if (mismatched) {
      throw controlled(
        409,
        'CASH_LIMIT_EXCEPTION_INVALID',
        'La excepción indicada no está aprobada o no corresponde exactamente a esta operación.',
        {
          limitKind: check.kind,
          limitAmount: limit.limitAmount,
          requestedAmount: minorToMoneyText(check.valueMinor),
          differenceAmount: minorToMoneyText(differenceMinor)
        }
      );
    }
    return { approvedExceptionId: exception.id as string };
  }

  return { approvedExceptionId: null };
}

/**
 * Marca la excepción como consumida una vez que la operación autorizada ya
 * existe. Se llama siempre dentro de la misma transacción financiera.
 */
export async function consumeException(
  client: PoolClient,
  input: {
    tenantId: string;
    exceptionRequestId: string | null;
    operationType: CashOperationType;
    operationId: string;
    actorId: string;
    branchId: string;
  }
): Promise<void> {
  if (!input.exceptionRequestId) return;
  const consumed = await repository.consumeExceptionRequest(client, {
    tenantId: input.tenantId,
    requestId: input.exceptionRequestId,
    operationType: input.operationType,
    operationId: input.operationId
  });
  if (!consumed) {
    throw controlled(
      409,
      'CASH_LIMIT_EXCEPTION_ALREADY_USED',
      'Esta excepción ya fue utilizada por otra operación.'
    );
  }
  await audit(
    client, input.tenantId, input.actorId, 'CASH_LIMIT_EXCEPTION_CONSUMED',
    'cash-limit-exception', input.exceptionRequestId,
    {
      branchId: input.branchId,
      operationType: input.operationType,
      operationId: input.operationId
    }
  );
}

function publicPolicy(row: any) {
  if (!row) return row;
  return {
    id: row.id,
    scopeType: row.scopeType,
    branchId: row.branchId,
    branchName: row.branchName,
    vaultId: row.vaultId,
    subjectUserId: row.subjectUserId,
    subjectName: row.subjectName,
    currency: row.currency,
    operationType: row.operationType,
    maxSingleAmount: row.maxSingleAmount,
    maxDailyTotal: row.maxDailyTotal,
    maxCustodyCash: row.maxCustodyCash,
    status: row.status,
    version: row.version,
    previousVersionId: row.previousVersionId,
    effectiveFrom: row.effectiveFrom,
    effectiveUntil: row.effectiveUntil,
    changeReason: row.changeReason,
    createdByUserId: row.createdByUserId,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    disabledByUserId: row.disabledByUserId,
    disabledBy: row.disabledBy,
    disabledAt: row.disabledAt,
    disabledReason: row.disabledReason
  };
}

export async function listPolicies(req: Request) {
  const auth = authOf(req);
  const data = cashLimitPolicyListSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  const rows = await repository.cashLimitsRepository.withTenant(
    auth.tenantId,
    (client) => repository.policies(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId ?? context.branchId ?? null,
      scopeType: data.scopeType,
      currency: data.currency,
      operationType: data.operationType,
      status: data.status,
      subjectUserId: data.subjectUserId
    })
  );
  return rows.map(publicPolicy);
}

/**
 * Cambiar un límite nunca edita la versión vigente: la retira y crea la
 * versión siguiente, encadenada por previous_version_id, con su propio motivo
 * y vigencia. El historial completo queda disponible.
 */
export async function savePolicy(req: Request) {
  const auth = authOf(req);
  const data = cashLimitPolicySchema.parse(req.body);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  return repository.cashLimitsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
      if (data.effectiveFrom && data.effectiveFrom < operationalDate) {
        throw controlled(
          422,
          'CASH_LIMIT_EFFECTIVE_FROM_PAST',
          'La vigencia desde no puede ser anterior a la fecha operativa actual.'
        );
      }
      if (data.subjectUserId) {
        const member = await cashRepository.activeMember(
          client, auth.tenantId, data.subjectUserId
        );
        if (!member) {
          throw controlled(
            422,
            'CASH_LIMIT_SUBJECT_INVALID',
            'El usuario indicado para este límite no está activo.'
          );
        }
      }
      const previous = await repository.activePolicyForScope(
        client,
        {
          tenantId: auth.tenantId,
          scopeType: data.scopeType,
          branchId: data.branchId ?? null,
          vaultId: data.vaultId ?? null,
          subjectUserId: data.subjectUserId ?? null,
          currency: data.currency,
          operationType: data.operationType
        },
        true
      );
      if (previous) {
        await repository.disablePolicy(client, {
          tenantId: auth.tenantId,
          policyId: previous.id,
          actorId: auth.userId,
          reason: data.changeReason
        });
      }
      const created = await repository.createPolicy(client, {
        tenantId: auth.tenantId,
        scopeType: data.scopeType,
        branchId: data.branchId ?? null,
        vaultId: data.vaultId ?? null,
        subjectUserId: data.subjectUserId ?? null,
        currency: data.currency,
        operationType: data.operationType,
        maxSingleAmount: data.maxSingleAmount ?? null,
        maxDailyTotal: data.maxDailyTotal ?? null,
        maxCustodyCash: data.maxCustodyCash ?? null,
        version: previous ? Number(previous.version) + 1 : 1,
        previousVersionId: previous?.id ?? null,
        effectiveFrom: data.effectiveFrom ?? operationalDate,
        effectiveUntil: data.effectiveUntil ?? null,
        changeReason: data.changeReason,
        actorId: auth.userId
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_LIMIT_POLICY_SAVED',
        'cash-limit-policy', created.id,
        {
          branchId: data.branchId ?? null,
          previousPolicyId: previous?.id ?? null,
          current: created,
          reason: data.changeReason
        }
      );
      return created;
    }
  );
}

export async function retirePolicy(req: Request) {
  const auth = authOf(req);
  const policyId = uuid.parse(req.params.policyId);
  const data = cashLimitPolicyRetireSchema.parse(req.body);
  return repository.cashLimitsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const previous = await repository.policyById(client, auth.tenantId, policyId, true);
      if (!previous) {
        throw controlled(404, 'CASH_LIMIT_POLICY_NOT_FOUND', 'Política de límite no encontrada.');
      }
      if (previous.branch_id) assertAuthorizedBranch(req, previous.branch_id);
      if (previous.status !== 'ACTIVE') {
        throw controlled(
          409,
          'CASH_LIMIT_POLICY_ALREADY_INACTIVE',
          'Esta política ya está retirada.'
        );
      }
      const current = await repository.disablePolicy(client, {
        tenantId: auth.tenantId,
        policyId,
        actorId: auth.userId,
        reason: data.reason
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_LIMIT_POLICY_RETIRED',
        'cash-limit-policy', policyId,
        { branchId: previous.branch_id, previous, current, reason: data.reason }
      );
      return current;
    }
  );
}

function publicException(row: any) {
  if (!row) return row;
  return {
    id: row.id,
    branchId: row.branchId,
    branchName: row.branchName,
    vaultId: row.vaultId,
    policyId: row.policyId,
    currency: row.currency,
    operationType: row.operationType,
    limitKind: row.limitKind,
    limitAmount: row.limitAmount,
    requestedAmount: row.requestedAmount,
    differenceAmount: row.differenceAmount,
    subjectUserId: row.subjectUserId,
    subjectName: row.subjectName,
    operationalDate: row.operationalDate,
    status: row.status,
    requestReason: row.requestReason,
    requestedByUserId: row.requestedByUserId,
    requestedBy: row.requestedBy,
    requestedAt: row.requestedAt,
    decidedByUserId: row.decidedByUserId,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt,
    decisionReason: row.decisionReason,
    reauthenticatedAt: row.reauthenticatedAt,
    consumedAt: row.consumedAt,
    consumedOperationType: row.consumedOperationType,
    consumedOperationId: row.consumedOperationId
  };
}

export async function listExceptionRequests(req: Request) {
  const auth = authOf(req);
  const data = cashLimitExceptionListSchema.parse(req.query);
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  // Quien no puede aprobar excepciones solo ve las suyas.
  const onlyMine = !can(req, 'cash.limits.approve-exception');
  const rows = await repository.cashLimitsRepository.withTenant(
    auth.tenantId,
    (client) => repository.exceptionRequests(client, {
      tenantId: auth.tenantId,
      branchId: data.branchId ?? context.branchId ?? null,
      status: data.status,
      subjectUserId: onlyMine ? auth.userId : data.subjectUserId,
      operationalDate: data.operationalDate
    })
  );
  return rows.map(publicException);
}

/**
 * Crea la solicitud dejando explícitos límite configurado, monto solicitado y
 * diferencia, recalculados aquí contra la política vigente: los montos nunca
 * se aceptan tal como los envía Angular.
 */
export async function requestException(req: Request) {
  const auth = authOf(req);
  const data = cashLimitExceptionSchema.parse(req.body);
  assertAuthorizedBranch(req, data.branchId);
  return repository.cashLimitsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
      const subjectUserId = data.subjectUserId ?? auth.userId;
      const limit = await repository.effectiveLimit(client, {
        tenantId: auth.tenantId,
        branchId: data.branchId,
        vaultId: data.vaultId ?? null,
        subjectUserId,
        currency: data.currency,
        operationType: data.operationType,
        limitKind: data.limitKind,
        operationalDate
      });
      if (!limit) {
        throw controlled(
          422,
          'CASH_LIMIT_NOT_CONFIGURED',
          'No hay un límite configurado para esta operación: no requiere excepción.'
        );
      }
      const limitMinor = moneyToMinor(limit.limitAmount);
      const requestedMinor = moneyToMinor(String(data.requestedAmount));
      if (requestedMinor <= limitMinor) {
        throw controlled(
          422,
          'CASH_LIMIT_NOT_EXCEEDED',
          'El monto solicitado no excede el límite configurado: no requiere excepción.'
        );
      }
      const created = await repository.createExceptionRequest(client, {
        tenantId: auth.tenantId,
        branchId: data.branchId,
        vaultId: data.vaultId ?? null,
        policyId: limit.policyId,
        currency: data.currency,
        operationType: data.operationType,
        limitKind: data.limitKind,
        limitAmount: minorToMoneyText(limitMinor),
        requestedAmount: minorToMoneyText(requestedMinor),
        differenceAmount: minorToMoneyText(requestedMinor - limitMinor),
        subjectUserId,
        operationalDate,
        requestReason: data.reason,
        actorId: auth.userId,
        idempotencyKey: data.idempotencyKey
      });
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_LIMIT_EXCEPTION_REQUESTED',
        'cash-limit-exception', created.id,
        {
          branchId: data.branchId,
          policyId: limit.policyId,
          limitKind: data.limitKind,
          limitAmount: created.limitAmount,
          requestedAmount: created.requestedAmount,
          differenceAmount: created.differenceAmount,
          subjectUserId,
          reason: data.reason
        }
      );
      return created;
    }
  );
}

/**
 * Aprobar o rechazar exige un usuario distinto del solicitante y del
 * responsable de la operación, motivo y reautenticación. La prohibición de
 * autoaprobación se valida aquí y además en un CHECK de PostgreSQL.
 */
export async function decideExceptionRequest(req: Request) {
  const auth = authOf(req);
  const requestId = uuid.parse(req.params.requestId);
  const data = cashLimitExceptionDecisionSchema.parse(req.body);
  return repository.cashLimitsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const previous = await repository.exceptionRequestById(
        client, auth.tenantId, requestId, true
      );
      if (!previous) {
        throw controlled(
          404,
          'CASH_LIMIT_EXCEPTION_NOT_FOUND',
          'Solicitud de excepción no encontrada.'
        );
      }
      assertAuthorizedBranch(req, previous.branch_id);
      if (previous.status !== 'PENDING') {
        throw controlled(
          409,
          'CASH_LIMIT_EXCEPTION_ALREADY_DECIDED',
          'Esta solicitud ya fue resuelta.'
        );
      }
      if (previous.requested_by === auth.userId) {
        throw controlled(
          403,
          'CASH_LIMIT_EXCEPTION_SELF_APPROVAL_DENIED',
          'No puedes aprobar ni rechazar una excepción que tú mismo solicitaste.'
        );
      }
      if (previous.subject_user_id === auth.userId) {
        throw controlled(
          403,
          'CASH_LIMIT_EXCEPTION_SELF_APPROVAL_DENIED',
          'No puedes autorizar una excepción para una operación que tú mismo ejecutarás.'
        );
      }
      await reauthenticateForSensitiveAction(
        client, auth.tenantId, auth.userId, data.password, data.totpCode
      );
      const current = await repository.decideExceptionRequest(client, {
        tenantId: auth.tenantId,
        requestId,
        decision: data.decision,
        actorId: auth.userId,
        reason: data.reason
      });
      if (!current) {
        throw controlled(
          409,
          'CASH_LIMIT_EXCEPTION_ALREADY_DECIDED',
          'Esta solicitud ya fue resuelta.'
        );
      }
      await audit(
        client, auth.tenantId, auth.userId,
        data.decision === 'APPROVED'
          ? 'CASH_LIMIT_EXCEPTION_APPROVED'
          : 'CASH_LIMIT_EXCEPTION_REJECTED',
        'cash-limit-exception', requestId,
        {
          branchId: previous.branch_id,
          requestedByUserId: previous.requested_by,
          subjectUserId: previous.subject_user_id,
          limitAmount: current.limitAmount,
          requestedAmount: current.requestedAmount,
          differenceAmount: current.differenceAmount,
          reason: data.reason
        }
      );
      return current;
    }
  );
}

export async function cancelExceptionRequest(req: Request) {
  const auth = authOf(req);
  const requestId = uuid.parse(req.params.requestId);
  return repository.cashLimitsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const previous = await repository.exceptionRequestById(
        client, auth.tenantId, requestId, true
      );
      if (!previous) {
        throw controlled(
          404,
          'CASH_LIMIT_EXCEPTION_NOT_FOUND',
          'Solicitud de excepción no encontrada.'
        );
      }
      assertAuthorizedBranch(req, previous.branch_id);
      if (previous.requested_by !== auth.userId && !isOwner(req)) {
        throw controlled(
          403,
          'CASH_LIMIT_EXCEPTION_CANCEL_DENIED',
          'Solo quien solicitó la excepción puede cancelarla.'
        );
      }
      const current = await repository.cancelExceptionRequest(client, {
        tenantId: auth.tenantId, requestId, actorId: auth.userId
      });
      if (!current) {
        throw controlled(
          409,
          'CASH_LIMIT_EXCEPTION_ALREADY_DECIDED',
          'Esta solicitud ya fue resuelta.'
        );
      }
      await audit(
        client, auth.tenantId, auth.userId, 'CASH_LIMIT_EXCEPTION_CANCELLED',
        'cash-limit-exception', requestId,
        { branchId: previous.branch_id, previous, current }
      );
      return current;
    }
  );
}

/**
 * Límites vigentes para el contexto operativo del usuario, para que Angular
 * los muestre y advierta antes de intentar la operación. Solo informativo: la
 * validación que decide sigue ocurriendo en la transacción financiera.
 */
export async function effectiveLimitsForContext(req: Request) {
  const auth = authOf(req);
  const branchId = typeof req.query.branchId === 'string' && req.query.branchId
    ? uuid.parse(req.query.branchId)
    : branchContextOf(req).branchId;
  if (!branchId) {
    throw controlled(
      422,
      'CASH_LIMIT_BRANCH_REQUIRED',
      'Selecciona una sucursal para consultar sus límites.'
    );
  }
  assertAuthorizedBranch(req, branchId);
  const currency = typeof req.query.currency === 'string' && req.query.currency
    ? req.query.currency.trim().toUpperCase()
    : null;
  if (!currency || !/^[A-Z]{3}$/.test(currency)) {
    throw controlled(
      422,
      'CASH_LIMIT_CURRENCY_REQUIRED',
      'Indica la moneda para consultar sus límites.'
    );
  }
  const subjectUserId = typeof req.query.subjectUserId === 'string' && req.query.subjectUserId
    ? uuid.parse(req.query.subjectUserId)
    : auth.userId;
  if (subjectUserId !== auth.userId && !can(req, 'cash.limits.manage')) {
    throw controlled(
      403,
      'CASH_LIMIT_VIEW_DENIED',
      'No tienes permiso para consultar los límites de otro usuario.'
    );
  }
  const vaultId = typeof req.query.vaultId === 'string' && req.query.vaultId
    ? uuid.parse(req.query.vaultId)
    : null;

  const operationTypes: CashOperationType[] = [
    'PAYMENT', 'CASH_INFLOW', 'CASH_OUTFLOW', 'FUND_DELIVERY',
    'FUND_RETURN', 'VAULT_FUND', 'VAULT_WITHDRAWAL', 'CUSTODY_OPEN'
  ];
  const limitKinds: CashLimitKind[] = ['SINGLE', 'DAILY', 'CUSTODY_CASH'];

  return repository.cashLimitsRepository.withTenant(auth.tenantId, async (client) => {
    const operationalDate = await cashRepository.operationalDate(client, auth.tenantId);
    const results = [];
    for (const operationType of operationTypes) {
      const entry: Record<string, unknown> = { operationType };
      let hasAny = false;
      for (const limitKind of limitKinds) {
        const limit = await repository.effectiveLimit(client, {
          tenantId: auth.tenantId,
          branchId,
          vaultId,
          subjectUserId,
          currency,
          operationType,
          limitKind,
          operationalDate
        });
        if (!limit) continue;
        hasAny = true;
        entry[limitKind === 'SINGLE' ? 'maxSingleAmount'
          : limitKind === 'DAILY' ? 'maxDailyTotal' : 'maxCustodyCash'] = limit.limitAmount;
        entry[limitKind === 'SINGLE' ? 'singlePolicyId'
          : limitKind === 'DAILY' ? 'dailyPolicyId' : 'custodyPolicyId'] = limit.policyId;
      }
      if (!hasAny) continue;
      entry['dailyUsed'] = await repository.dailyOperationTotal(client, {
        tenantId: auth.tenantId,
        branchId,
        subjectUserId,
        currency,
        operationType,
        operationalDate
      });
      results.push(entry);
    }
    return {
      branchId,
      currency,
      subjectUserId,
      operationalDate,
      limits: results
    };
  });
}
