import type { Request } from 'express';
import type { PoolClient } from 'pg';
import {
  assignedPortfolioOnly,
  authOf,
  uuid
} from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { resolvePortfolioLoanIds } from '../portfolio-management/portfolio-management.service.js';
import * as repository from './collection-goals.repository.js';
import {
  cancelGoalSchema,
  closeGoalSchema,
  createGoalSchema,
  goalDetailQuerySchema,
  listGoalsQuerySchema,
  regularizePaymentAttributionSchema,
  updateGoalSchema,
  type GoalInput,
  type GoalMetric
} from './collection-goals.schemas.js';

function error(status: number, code: string, message: string) {
  return { status, code, message };
}

const METRIC_FIELD: Record<GoalMetric, string> = {
  TOTAL_COLLECTED: 'totalCollected',
  PRINCIPAL_RECOVERED: 'principalRecovered',
  INTEREST_COLLECTED: 'interestCollected',
  LATE_FEE_RECOVERED: 'lateFeeRecovered',
  PAYMENT_COUNT: 'paymentCount',
  LOANS_REGULARIZED: 'loansRegularized',
  CLIENTS_CONTACTED: 'clientsContacted',
  PROMISES_KEPT: 'promisesKept',
  OVERDUE_PORTFOLIO_RECOVERED: 'overduePortfolioRecovered',
  AGING_BALANCE_REDUCTION: 'agingBalanceReduction'
};

const COUNT_METRICS = new Set<GoalMetric>([
  'PAYMENT_COUNT',
  'LOANS_REGULARIZED',
  'CLIENTS_CONTACTED',
  'PROMISES_KEPT'
]);

const BALANCE_METRICS = new Set<GoalMetric>([
  'LOANS_REGULARIZED',
  'OVERDUE_PORTFOLIO_RECOVERED',
  'AGING_BALANCE_REDUCTION'
]);

function round(value: number, digits = 2) {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function collectionGoalPercentage(
  actualValue: number,
  targetValue: number
) {
  return targetValue > 0
    ? round(actualValue / targetValue * 100)
    : 0;
}

function dayNumber(date: string) {
  return Date.parse(`${date}T00:00:00Z`) / 86_400_000;
}

function inclusiveDays(from: string, to: string) {
  return Math.max(0, dayNumber(to) - dayNumber(from) + 1);
}

function minDate(left: string, right: string) {
  return left < right ? left : right;
}

function numericObject<Row extends Record<string, unknown>>(row: Row) {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      [
        'targetValue', 'finalValue', 'actualValue', 'totalCollected',
        'principalRecovered', 'interestCollected', 'lateFeeRecovered',
        'overduePortfolioRecovered', 'agingBalanceReduction',
        'latePostedAmount', 'postCloseReversedAmount',
        'postCloseReversedPrincipal', 'postCloseReversedInterest',
        'postCloseReversedLateFee', 'outsidePeriodAmount'
      ].includes(key) && value !== null
        ? Number(value)
        : value
    ])
  );
}

async function buildScopeSnapshot(
  client: PoolClient,
  tenantId: string,
  data: GoalInput
) {
  const options = await repository.goalOptions(client, tenantId);
  const snapshot: Record<string, unknown> = {
    scopeType: data.scopeType,
    capturedAt: null
  };
  if (['COLLECTOR', 'USER'].includes(data.scopeType)) {
    const user = options.users.find(
      (item: any) => item.id === data.scopeUserId
    );
    if (!user || (data.scopeType === 'COLLECTOR' && user.roleCode !== 'COLLECTOR')) {
      throw error(
        400,
        'INVALID_GOAL_SCOPE_USER',
        data.scopeType === 'COLLECTOR'
          ? 'Selecciona un cobrador activo de esta empresa.'
          : 'Selecciona un usuario activo de esta empresa.'
      );
    }
    Object.assign(snapshot, {
      userId: user.id,
      userName: user.name,
      roleName: user.roleName
    });
  }
  if (data.scopeType === 'TEAM') {
    const target = options.targets.find(
      (item: any) => item.id === data.scopeTargetId
    );
    if (!target || target.targetType !== data.scopeType) {
      throw error(
        400,
        'INVALID_GOAL_SCOPE_TARGET',
        'El equipo no pertenece a esta empresa o no está activo.'
      );
    }
    Object.assign(snapshot, {
      targetId: target.id,
      targetName: target.name,
      targetType: target.targetType
    });
  }
  if (data.scopeType === 'BRANCH') {
    const validBranches = options.branches.filter(
      (branch: any) => data.branchIds.includes(branch.id)
    );
    if (validBranches.length !== data.branchIds.length) {
      throw error(
        400,
        'INVALID_GOAL_SCOPE_BRANCH',
        'Una de las sucursales no pertenece a esta empresa o no está activa.'
      );
    }
    Object.assign(snapshot, {
      branchIds: validBranches.map((branch: any) => branch.id),
      branchNames: validBranches.map((branch: any) => branch.name)
    });
  }
  if (data.scopeType === 'SEGMENT') {
    const segment = options.segments.find(
      (item: any) => item.id === data.segmentId
    );
    if (!segment) {
      throw error(
        400,
        'INVALID_GOAL_SEGMENT',
        'El segmento no pertenece a esta empresa o está archivado.'
      );
    }
    Object.assign(snapshot, {
      segmentId: segment.id,
      segmentName: segment.name,
      segmentCriteria: segment.criteria
    });
  }
  if (data.scopeType === 'PRODUCT') {
    const product = options.products.find(
      (item: any) => item.id === data.productId
    );
    if (!product) {
      throw error(
        400,
        'INVALID_GOAL_PRODUCT',
        'El producto no pertenece a esta empresa o está inactivo.'
      );
    }
    Object.assign(snapshot, {
      productId: product.id,
      productName: product.name
    });
  }
  if (data.scopeType === 'GEOGRAPHY') {
    snapshot.geography = data.geography;
  }
  if (data.metricType === 'AGING_BALANCE_REDUCTION') {
    const valid = new Set(options.agingBuckets.map((item: any) => item.code));
    if (
      data.metricConfig.agingBucketCodes.some(
        (code) => !valid.has(code)
      )
    ) {
      throw error(
        400,
        'INVALID_GOAL_AGING_BUCKET',
        'Uno de los rangos de antigüedad no existe o está inactivo.'
      );
    }
  }
  if (!options.currencies.includes(data.currency)) {
    throw error(
      400,
      'INVALID_GOAL_CURRENCY',
      'La moneda no está disponible en esta empresa.'
    );
  }
  return snapshot;
}

async function captureInitialPortfolio(
  client: PoolClient,
  tenantId: string,
  actorId: string,
  goalId: string,
  scopeType: GoalInput['scopeType'],
  scopeSnapshot: Record<string, any>,
  organization: Record<string, any>,
  resetDraft = false
) {
  if (resetDraft) {
    await repository.resetDraftPortfolioSnapshot(client, tenantId, goalId);
  }
  let selectedLoanIds: string[] = [];
  if (scopeType === 'SEGMENT') {
    selectedLoanIds = await resolvePortfolioLoanIds(
      client,
      {
        tenantId,
        operationalDate: organization.operationalDate,
        userId: actorId
      },
      scopeSnapshot.segmentCriteria
    );
  }
  await repository.materializePortfolio(
    client,
    tenantId,
    goalId,
    organization.operationalDate,
    actorId,
    selectedLoanIds
  );
  const loanCount = await repository.portfolioSnapshotCount(
    client,
    tenantId,
    goalId
  );
  const capturedSnapshot = {
    ...scopeSnapshot,
    baselineDate: organization.operationalDate,
    baselineLoanCount: loanCount,
    dateBasis: 'CREATION_OR_LAST_DRAFT_CHANGE',
    assignmentBasis:
      'Responsable y destino vigentes en la fecha del corte inicial.',
    capturedAt: organization.serverTimestamp
  };
  await repository.updateScopeSnapshot(
    client,
    tenantId,
    goalId,
    actorId,
    capturedSnapshot
  );
  return { loanCount, scopeSnapshot: capturedSnapshot };
}

async function activateWithinTransaction(
  client: PoolClient,
  tenantId: string,
  actorId: string,
  goalId: string,
  organization: Record<string, any>
) {
  const goal = await repository.goalById(
    client,
    tenantId,
    goalId,
    false,
    actorId,
    true
  );
  if (!goal) {
    throw error(404, 'COLLECTION_GOAL_NOT_FOUND', 'Meta no encontrada.');
  }
  if (goal.status !== 'DRAFT') {
    throw error(
      409,
      'COLLECTION_GOAL_NOT_DRAFT',
      'Solo una meta en borrador puede activarse.'
    );
  }
  if (
    organization.operationalDate < goal.startsOn
    || organization.operationalDate > goal.endsOn
  ) {
    throw error(
      409,
      'COLLECTION_GOAL_OUTSIDE_ACTIVATION_PERIOD',
      'Activa la meta durante su período configurado.'
    );
  }
  let loanCount = await repository.portfolioSnapshotCount(
    client,
    tenantId,
    goalId
  );
  let existingScopeSnapshot = goal.scopeSnapshot;
  if (loanCount === 0) {
    const captured = await captureInitialPortfolio(
      client,
      tenantId,
      actorId,
      goalId,
      goal.scopeType,
      goal.scopeSnapshot,
      organization
    );
    loanCount = captured.loanCount;
    existingScopeSnapshot = captured.scopeSnapshot;
  }
  const scopeSnapshot = {
    ...existingScopeSnapshot,
    baselineLoanCount: loanCount,
    activatedAt: organization.serverTimestamp
  };
  await repository.updateScopeSnapshot(
    client,
    tenantId,
    goalId,
    actorId,
    scopeSnapshot
  );
  if (!await repository.activateGoal(
    client,
    tenantId,
    goalId,
    actorId,
    organization.serverTimestamp
  )) {
    throw error(
      409,
      'COLLECTION_GOAL_ACTIVATION_CONFLICT',
      'La meta cambió mientras se intentaba activar.'
    );
  }
  await audit(
    client,
    tenantId,
    actorId,
    'COLLECTION_GOAL_ACTIVATED',
    'collection_goal',
    goalId,
    {
      month: goal.month,
      currency: goal.currency,
      metricType: goal.metricType,
      scopeType: goal.scopeType,
      baselineDate: organization.operationalDate,
      loanCount
    }
  );
  const activatedGoal = await repository.goalById(
    client,
    tenantId,
    goalId,
    false,
    actorId
  );
  const progress = await calculateActiveGoal(
    client,
    tenantId,
    actorId,
    numericObject(activatedGoal),
    organization
  );
  await repository.upsertProgressSnapshot(
    client,
    tenantId,
    goalId,
    organization.operationalDate,
    Number(activatedGoal.targetValue),
    progress.actualValue,
    progress.breakdown,
    progress.adjustments,
    {
      dateBasis: progress.dateBasis,
      baseline: activatedGoal.scopeSnapshot,
      retroactivePaymentsIncluded: true
    },
    false
  );
  return progress;
}

function mergeBreakdowns(
  metric: GoalMetric,
  activityRows: Array<Record<string, any>>,
  balanceRows: Array<Record<string, any>>
) {
  const field = METRIC_FIELD[metric];
  const values = new Map<string, Record<string, any>>();
  for (const source of [...activityRows, ...balanceRows]) {
    const key = source.responsibleUserId || 'UNASSIGNED';
    const current = values.get(key) || {
      responsibleUserId: source.responsibleUserId || null,
      responsibleName: source.responsibleName || 'Sin asignar',
      responsibleRoleName: source.responsibleRoleName || null,
      paymentCount: 0,
      loanCount: 0,
      actualValue: 0
    };
    current.actualValue += Number(source[field] ?? 0);
    current.paymentCount += Number(source.paymentCount ?? 0);
    current.loanCount += Number(source.loanCount ?? 0);
    if (!current.responsibleRoleName && source.responsibleRoleName) {
      current.responsibleRoleName = source.responsibleRoleName;
    }
    values.set(key, current);
  }
  return [...values.values()]
    .map((item) => ({
      ...item,
      actualValue: COUNT_METRICS.has(metric)
        ? Math.trunc(item.actualValue)
        : round(item.actualValue)
    }))
    .filter((item) => item.actualValue !== 0)
    .sort((left, right) => right.actualValue - left.actualValue);
}

async function calculateActiveGoal(
  client: PoolClient,
  tenantId: string,
  actorId: string,
  goal: Record<string, any>,
  organization: Record<string, any>,
  cutoff: string | null = null
) {
  const metric = goal.metricType as GoalMetric;
  const targetValue = Number(goal.targetValue);
  const beforeStart = organization.operationalDate < goal.startsOn;
  const effectiveTo = minDate(organization.operationalDate, goal.endsOn);
  const activityRows = beforeStart
    ? []
    : (await repository.activityMetrics(
      client,
      tenantId,
      goal.id,
      goal.startsOn,
      effectiveTo,
      cutoff,
      organization.timezone
    )).map(numericObject);
  let balanceRows: Array<Record<string, any>> = [];
  if (!beforeStart && BALANCE_METRICS.has(metric)) {
    const bucketCodes = goal.metricConfig.agingBucketCodes || [];
    if (effectiveTo === organization.operationalDate) {
      balanceRows = (
        await repository.currentBalanceMetrics(
          client,
          tenantId,
          organization.operationalDate,
          actorId,
          goal.id,
          bucketCodes
        )
      ).map(numericObject);
    } else {
      if (!await repository.hasAgingSnapshot(client, tenantId, effectiveTo)) {
        throw error(
          409,
          'COLLECTION_GOAL_END_SNAPSHOT_REQUIRED',
          `Falta el snapshot de cartera del ${effectiveTo}; no se puede cerrar esta meta sin alterar el resultado histórico.`
        );
      }
      balanceRows = (
        await repository.historicalBalanceMetrics(
          client,
          tenantId,
          effectiveTo,
          actorId,
          goal.id,
          bucketCodes
        )
      ).map(numericObject);
    }
  }
  const breakdown = mergeBreakdowns(metric, activityRows, balanceRows);
  let actualValue = round(
    breakdown.reduce((sum, item) => sum + item.actualValue, 0)
  );
  if (metric === 'CLIENTS_CONTACTED' && !beforeStart) {
    actualValue = await repository.contactedClientCount(
      client,
      tenantId,
      goal.id,
      goal.startsOn,
      effectiveTo
    );
  }
  if (COUNT_METRICS.has(metric)) actualValue = Math.trunc(actualValue);
  const previousRaw = await repository.previousGoalValue(
    client,
    tenantId,
    goal
  );
  const previousValue = previousRaw === null ? null : Number(previousRaw);
  const totalDays = inclusiveDays(goal.startsOn, goal.endsOn);
  const elapsedDays = beforeStart
    ? 0
    : inclusiveDays(goal.startsOn, effectiveTo);
  const daysRemaining = Math.max(
    0,
    dayNumber(goal.endsOn) - dayNumber(organization.operationalDate)
  );
  const remainingValue = Math.max(round(targetValue - actualValue), 0);
  const dailyRequired = remainingValue === 0 || daysRemaining === 0
    ? 0
    : round(remainingValue / daysRemaining);
  const dailyAchieved = elapsedDays > 0
    ? round(actualValue / elapsedDays)
    : 0;
  const projectedValue = elapsedDays > 0
    ? round(actualValue / elapsedDays * totalDays)
    : 0;
  const adjustments = numericObject(await repository.goalAdjustments(
    client,
    tenantId,
    goal.id,
    goal.startsOn,
    goal.endsOn,
    goal.closedAt || cutoff,
    organization.timezone
  ));
  return {
    goalId: goal.id,
    operationalDate: organization.operationalDate,
    dateBasis:
      'Pagos por fecha operativa; cobrador explícito o responsable histórico vigente en la fecha del pago.',
    metricType: metric,
    currency: goal.currency,
    targetValue,
    actualValue,
    percentage: collectionGoalPercentage(actualValue, targetValue),
    remainingValue,
    totalDays,
    elapsedDays,
    daysRemaining,
    dailyRequired,
    dailyAchieved,
    projectedValue,
    paymentCount: Math.max(
      0,
      ...activityRows.map((row) => Number(row.overallPaymentCount ?? 0))
    ),
    loanCount: Math.max(
      0,
      ...activityRows.map((row) => Number(row.overallLoanCount ?? 0))
    ),
    previousMonthValue: previousValue,
    previousMonthChangePercent:
      previousValue && previousValue !== 0
        ? round((actualValue - previousValue) / previousValue * 100)
        : null,
    trend: previousValue === null
      ? 'NO_COMPARISON'
      : actualValue > previousValue
        ? 'UP'
        : actualValue < previousValue
          ? 'DOWN'
          : 'STABLE',
    breakdown,
    adjustments,
    baseline: goal.scopeSnapshot,
    cutoff: cutoff || null,
    lastUpdatedAt: organization.serverTimestamp,
    formulaBasis: {
      elapsedDays: 'Incluye el día operativo actual cuando pertenece al período.',
      remainingDays: 'Cuenta los días posteriores al día operativo hasta el cierre.',
      dailyRequired: 'Monto restante dividido entre los días posteriores disponibles.',
      projection: 'Promedio diario alcanzado multiplicado por los días totales del mes.'
    }
  };
}

async function progressForGoal(
  client: PoolClient,
  tenantId: string,
  actorId: string,
  goal: Record<string, any>,
  organization: Record<string, any>
) {
  if (goal.status === 'CLOSED') {
    const adjustments = numericObject(await repository.goalAdjustments(
      client,
      tenantId,
      goal.id,
      goal.startsOn,
      goal.endsOn,
      goal.closedAt,
      organization.timezone
    ));
    return {
      ...goal.finalResult,
      adjustments,
      history: await repository.progressHistory(client, tenantId, goal.id)
    };
  }
  if (goal.status === 'DRAFT') {
    const progress = await calculateActiveGoal(
      client,
      tenantId,
      actorId,
      goal,
      organization
    );
    return {
      ...progress,
      preview: true,
      history: await repository.progressHistory(client, tenantId, goal.id)
    };
  }
  if (goal.status === 'CANCELED') {
    const last = await repository.latestProgressSnapshot(
      client,
      tenantId,
      goal.id
    );
    return {
      goalId: goal.id,
      operationalDate: organization.operationalDate,
      metricType: goal.metricType,
      currency: goal.currency,
      targetValue: Number(goal.targetValue),
      actualValue: Number(last?.actualValue ?? 0),
      percentage: collectionGoalPercentage(
        Number(last?.actualValue ?? 0),
        Number(goal.targetValue)
      ),
      remainingValue: Math.max(
        Number(goal.targetValue) - Number(last?.actualValue ?? 0),
        0
      ),
      breakdown: last?.breakdown ?? [],
      adjustments: last?.adjustments ?? {},
      baseline: goal.scopeSnapshot,
      history: await repository.progressHistory(client, tenantId, goal.id)
    };
  }
  const progress = await calculateActiveGoal(
    client,
    tenantId,
    actorId,
    goal,
    organization
  );
  return {
    ...progress,
    history: await repository.progressHistory(client, tenantId, goal.id)
  };
}

export async function options(req: Request) {
  const auth = authOf(req);
  return repository.collectionGoalsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      return {
        operationalDate: organization.operationalDate,
        ...(await repository.goalOptions(client, auth.tenantId))
      };
    }
  );
}

export async function list(req: Request) {
  const auth = authOf(req);
  const query = listGoalsQuerySchema.parse(req.query);
  return repository.collectionGoalsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      const result = await repository.listGoals(
        client,
        auth.tenantId,
        {
          ...query,
          assignedOnly: assignedPortfolioOnly(req),
          userId: auth.userId
        }
      );
      const items = [];
      for (const row of result.rows) {
        const goal = numericObject(row);
        items.push({
          ...goal,
          progress: await progressForGoal(
            client,
            auth.tenantId,
            auth.userId,
            goal,
            organization
          )
        });
      }
      return {
        operationalDate: organization.operationalDate,
        items,
        pagination: {
          page: query.page,
          limit: query.limit,
          total: result.total,
          totalPages: Math.max(1, Math.ceil(result.total / query.limit))
        }
      };
    }
  );
}

export async function getProgress(req: Request) {
  const auth = authOf(req);
  const goalId = uuid.parse(req.params.goalId);
  return repository.collectionGoalsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const goal = await repository.goalById(
        client,
        auth.tenantId,
        goalId,
        assignedPortfolioOnly(req),
        auth.userId
      );
      if (!goal) {
        throw error(404, 'COLLECTION_GOAL_NOT_FOUND', 'Meta no encontrada.');
      }
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      return progressForGoal(
        client,
        auth.tenantId,
        auth.userId,
        numericObject(goal),
        organization
      );
    }
  );
}

export async function details(req: Request) {
  const auth = authOf(req);
  const goalId = uuid.parse(req.params.goalId);
  const query = goalDetailQuerySchema.parse(req.query);
  return repository.collectionGoalsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const goal = await repository.goalById(
        client,
        auth.tenantId,
        goalId,
        assignedPortfolioOnly(req),
        auth.userId
      );
      if (!goal) {
        throw error(404, 'COLLECTION_GOAL_NOT_FOUND', 'Meta no encontrada.');
      }
      const from = query.from || goal.startsOn;
      const to = query.to || goal.endsOn;
      if (from < goal.startsOn || to > goal.endsOn) {
        throw error(
          400,
          'COLLECTION_GOAL_DETAIL_DATE_OUTSIDE_PERIOD',
          'El rango del detalle debe pertenecer al período de la meta.'
        );
      }
      const result = await repository.goalPaymentDetails(
        client,
        auth.tenantId,
        goalId,
        from,
        to,
        query
      );
      return {
        goal: {
          id: goal.id,
          name: goal.name,
          metricType: goal.metricType,
          currency: goal.currency,
          startsOn: goal.startsOn,
          endsOn: goal.endsOn
        },
        items: result.rows,
        summary: result.summary,
        pagination: {
          page: query.page,
          limit: query.limit,
          total: result.total,
          totalPages: Math.max(1, Math.ceil(result.total / query.limit))
        }
      };
    }
  );
}

export async function refresh(req: Request) {
  const auth = authOf(req);
  const goalId = uuid.parse(req.params.goalId);
  return repository.collectionGoalsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const goal = await repository.goalById(
        client,
        auth.tenantId,
        goalId,
        assignedPortfolioOnly(req),
        auth.userId,
        true
      );
      if (!goal) {
        throw error(404, 'COLLECTION_GOAL_NOT_FOUND', 'Meta no encontrada.');
      }
      if (goal.status !== 'ACTIVE') {
        throw error(
          409,
          'COLLECTION_GOAL_NOT_ACTIVE',
          'Solo las metas activas pueden actualizar su resultado.'
        );
      }
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      const progress = await calculateActiveGoal(
        client,
        auth.tenantId,
        auth.userId,
        numericObject(goal),
        organization
      );
      await repository.upsertProgressSnapshot(
        client,
        auth.tenantId,
        goalId,
        minDate(organization.operationalDate, goal.endsOn),
        Number(goal.targetValue),
        progress.actualValue,
        progress.breakdown,
        progress.adjustments,
        {
          dateBasis: progress.dateBasis,
          baseline: goal.scopeSnapshot,
          refreshedBy: auth.userId
        },
        false
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'COLLECTION_GOAL_PROGRESS_REFRESHED',
        'collection_goal',
        goalId,
        {
          operationalDate: organization.operationalDate,
          actualValue: progress.actualValue,
          paymentCount: progress.breakdown.reduce(
            (sum: number, item: Record<string, any>) =>
              sum + Number(item.paymentCount ?? 0),
            0
          )
        }
      );
      return progress;
    }
  );
}

export async function regularizeAttribution(req: Request) {
  const auth = authOf(req);
  const paymentId = uuid.parse(req.params.paymentId);
  const data = regularizePaymentAttributionSchema.parse(req.body);
  return repository.collectionGoalsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const previous = await repository.paymentAttributionForUpdate(
        client,
        auth.tenantId,
        paymentId
      );
      if (!previous) {
        throw error(404, 'PAYMENT_NOT_FOUND', 'Pago no encontrado.');
      }
      const collectedByUserId = data.collectorIsRecorder
        ? previous.recordedBy
        : data.collectedByUserId;
      if (
        collectedByUserId
        && !await repository.activeTenantUser(
          client,
          auth.tenantId,
          collectedByUserId
        )
      ) {
        throw error(
          400,
          'INVALID_COLLECTION_GOAL_COLLECTOR',
          'La persona seleccionada no está activa en esta empresa.'
        );
      }
      await repository.regularizePaymentAttribution(
        client,
        auth.tenantId,
        paymentId,
        auth.userId,
        collectedByUserId,
        data.collectorIsRecorder,
        data.reason
      );
      const current = await repository.paymentAttributionForUpdate(
        client,
        auth.tenantId,
        paymentId
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'PAYMENT_ATTRIBUTION_REGULARIZED',
        'payment',
        paymentId,
        {
          previous,
          current,
          reason: data.reason,
          operationalDate: previous.operationalDate
        }
      );
      return {
        paymentId,
        attribution: current
      };
    }
  );
}

export async function create(req: Request) {
  const auth = authOf(req);
  const data = createGoalSchema.parse(req.body);
  return repository.collectionGoalsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const scopeSnapshot = await buildScopeSnapshot(
        client,
        auth.tenantId,
        data
      );
      const goalId = await repository.createGoal(
        client,
        auth.tenantId,
        auth.userId,
        data,
        scopeSnapshot
      );
      await repository.replaceGoalBranchScopes(
        client,
        auth.tenantId,
        goalId,
        data.scopeType === 'BRANCH' ? data.branchIds : []
      );
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      const initialPortfolio = await captureInitialPortfolio(
        client,
        auth.tenantId,
        auth.userId,
        goalId,
        data.scopeType,
        scopeSnapshot,
        organization
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'COLLECTION_GOAL_CREATED',
        'collection_goal',
        goalId,
        {
          name: data.name,
          month: data.month,
          currency: data.currency,
          metricType: data.metricType,
          targetValue: data.targetValue,
          scopeType: data.scopeType,
          scopeSnapshot: initialPortfolio.scopeSnapshot,
          baselineLoanCount: initialPortfolio.loanCount,
          operationalDate: organization.operationalDate
        }
      );
      if (data.status === 'ACTIVE') {
        const progress = await activateWithinTransaction(
          client,
          auth.tenantId,
          auth.userId,
          goalId,
          organization
        );
        const goal = await repository.goalById(
          client,
          auth.tenantId,
          goalId,
          false,
          auth.userId
        );
        return { ...goal, progress };
      }
      const goal = await repository.goalById(
        client,
        auth.tenantId,
        goalId,
        false,
        auth.userId
      );
      const progress = await progressForGoal(
        client,
        auth.tenantId,
        auth.userId,
        numericObject(goal),
        organization
      );
      await repository.upsertProgressSnapshot(
        client,
        auth.tenantId,
        goalId,
        minDate(organization.operationalDate, goal.endsOn),
        Number(goal.targetValue),
        progress.actualValue,
        progress.breakdown,
        progress.adjustments,
        {
          preview: true,
          dateBasis: progress.dateBasis,
          baseline: goal.scopeSnapshot,
          retroactivePaymentsIncluded: true
        },
        false
      );
      return { ...goal, progress };
    }
  );
}

export async function update(req: Request) {
  const auth = authOf(req);
  const goalId = uuid.parse(req.params.goalId);
  const data = updateGoalSchema.parse(req.body);
  return repository.collectionGoalsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const previous = await repository.goalById(
        client,
        auth.tenantId,
        goalId,
        false,
        auth.userId,
        true
      );
      if (!previous) {
        throw error(404, 'COLLECTION_GOAL_NOT_FOUND', 'Meta no encontrada.');
      }
      if (previous.status !== 'DRAFT') {
        throw error(
          409,
          'COLLECTION_GOAL_IMMUTABLE',
          'Una meta activa o cerrada no puede modificarse. Cancélala y crea otra.'
        );
      }
      const normalized: GoalInput = { ...data, status: 'DRAFT' };
      const scopeSnapshot = await buildScopeSnapshot(
        client,
        auth.tenantId,
        normalized
      );
      if (!await repository.updateGoal(
        client,
        auth.tenantId,
        goalId,
        auth.userId,
        normalized,
        scopeSnapshot
      )) {
        throw error(
          409,
          'COLLECTION_GOAL_UPDATE_CONFLICT',
          'La meta cambió mientras se intentaba guardar.'
        );
      }
      await repository.replaceGoalBranchScopes(
        client,
        auth.tenantId,
        goalId,
        normalized.scopeType === 'BRANCH' ? normalized.branchIds : []
      );
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      const initialPortfolio = await captureInitialPortfolio(
        client,
        auth.tenantId,
        auth.userId,
        goalId,
        normalized.scopeType,
        scopeSnapshot,
        organization,
        true
      );
      const current = await repository.goalById(
        client,
        auth.tenantId,
        goalId,
        false,
        auth.userId
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'COLLECTION_GOAL_UPDATED',
        'collection_goal',
        goalId,
        {
          previous,
          current,
          baselineLoanCount: initialPortfolio.loanCount,
          operationalDate: organization.operationalDate
        }
      );
      const progress = await progressForGoal(
        client,
        auth.tenantId,
        auth.userId,
        numericObject(current),
        organization
      );
      await repository.upsertProgressSnapshot(
        client,
        auth.tenantId,
        goalId,
        minDate(organization.operationalDate, current.endsOn),
        Number(current.targetValue),
        progress.actualValue,
        progress.breakdown,
        progress.adjustments,
        {
          preview: true,
          dateBasis: progress.dateBasis,
          baseline: current.scopeSnapshot,
          retroactivePaymentsIncluded: true
        },
        false
      );
      return { ...current, progress };
    }
  );
}

export async function activate(req: Request) {
  const auth = authOf(req);
  const goalId = uuid.parse(req.params.goalId);
  return repository.collectionGoalsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      const progress = await activateWithinTransaction(
        client,
        auth.tenantId,
        auth.userId,
        goalId,
        organization
      );
      const goal = await repository.goalById(
        client,
        auth.tenantId,
        goalId,
        false,
        auth.userId
      );
      return { ...goal, progress };
    }
  );
}

export async function close(req: Request) {
  const auth = authOf(req);
  const goalId = uuid.parse(req.params.goalId);
  const data = closeGoalSchema.parse(req.body);
  return repository.collectionGoalsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const goal = await repository.goalById(
        client,
        auth.tenantId,
        goalId,
        false,
        auth.userId,
        true
      );
      if (!goal) {
        throw error(404, 'COLLECTION_GOAL_NOT_FOUND', 'Meta no encontrada.');
      }
      if (goal.status !== 'ACTIVE') {
        throw error(
          409,
          'COLLECTION_GOAL_NOT_ACTIVE',
          'Solo una meta activa puede cerrarse.'
        );
      }
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      if (organization.operationalDate <= goal.endsOn) {
        throw error(
          409,
          'COLLECTION_GOAL_PERIOD_NOT_FINISHED',
          `La meta podrá cerrarse después de finalizar el ${goal.endsOn}.`
        );
      }
      const normalizedGoal = numericObject(goal);
      const progress = await calculateActiveGoal(
        client,
        auth.tenantId,
        auth.userId,
        normalizedGoal,
        organization,
        organization.serverTimestamp
      );
      const finalResult = { ...progress, closeReason: data.reason };
      await repository.upsertProgressSnapshot(
        client,
        auth.tenantId,
        goalId,
        goal.endsOn,
        Number(goal.targetValue),
        progress.actualValue,
        progress.breakdown,
        progress.adjustments,
        {
          dateBasis: progress.dateBasis,
          cutoff: organization.serverTimestamp,
          baseline: goal.scopeSnapshot
        },
        true
      );
      if (!await repository.closeGoal(
        client,
        auth.tenantId,
        goalId,
        auth.userId,
        organization.serverTimestamp,
        progress.actualValue,
        finalResult
      )) {
        throw error(
          409,
          'COLLECTION_GOAL_CLOSE_CONFLICT',
          'La meta cambió mientras se intentaba cerrar.'
        );
      }
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'COLLECTION_GOAL_CLOSED',
        'collection_goal',
        goalId,
        {
          reason: data.reason,
          targetValue: Number(goal.targetValue),
          actualValue: progress.actualValue,
          percentage: progress.percentage,
          cutoff: organization.serverTimestamp
        }
      );
      return {
        ...(await repository.goalById(
          client,
          auth.tenantId,
          goalId,
          false,
          auth.userId
        )),
        progress: finalResult
      };
    }
  );
}

export async function cancel(req: Request) {
  const auth = authOf(req);
  const goalId = uuid.parse(req.params.goalId);
  const data = cancelGoalSchema.parse(req.body);
  return repository.collectionGoalsRepository.withTenant(
    auth.tenantId,
    async (client) => {
      const goal = await repository.goalById(
        client,
        auth.tenantId,
        goalId,
        false,
        auth.userId,
        true
      );
      if (!goal) {
        throw error(404, 'COLLECTION_GOAL_NOT_FOUND', 'Meta no encontrada.');
      }
      if (!['DRAFT', 'ACTIVE'].includes(goal.status)) {
        throw error(
          409,
          'COLLECTION_GOAL_NOT_CANCELABLE',
          'La meta cerrada o cancelada no puede cancelarse.'
        );
      }
      const organization = await repository.organizationContext(
        client,
        auth.tenantId
      );
      if (goal.status === 'ACTIVE') {
        const progress = await calculateActiveGoal(
          client,
          auth.tenantId,
          auth.userId,
          numericObject(goal),
          organization
        );
        await repository.upsertProgressSnapshot(
          client,
          auth.tenantId,
          goalId,
          organization.operationalDate,
          Number(goal.targetValue),
          progress.actualValue,
          progress.breakdown,
          progress.adjustments,
          { canceled: true, baseline: goal.scopeSnapshot },
          false
        );
      }
      if (!await repository.cancelGoal(
        client,
        auth.tenantId,
        goalId,
        auth.userId,
        data.reason
      )) {
        throw error(
          409,
          'COLLECTION_GOAL_CANCEL_CONFLICT',
          'La meta cambió mientras se intentaba cancelar.'
        );
      }
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'COLLECTION_GOAL_CANCELED',
        'collection_goal',
        goalId,
        { reason: data.reason, previousStatus: goal.status }
      );
      return repository.goalById(
        client,
        auth.tenantId,
        goalId,
        false,
        auth.userId
      );
    }
  );
}

export async function captureTenantProgress(tenantId: string): Promise<void> {
  await repository.collectionGoalsRepository.withTenant(
    tenantId,
    async (client) => {
      const organization = await repository.organizationContext(client, tenantId);
      const goalIds = await repository.activeGoalIds(
        client,
        tenantId,
        organization.operationalDate
      );
      for (const goalId of goalIds) {
        const goal = await repository.goalById(
          client,
          tenantId,
          goalId,
          false,
          goalId
        );
        if (!goal) continue;
        const progress = await calculateActiveGoal(
          client,
          tenantId,
          goal.createdBy,
          numericObject(goal),
          organization
        );
        await repository.upsertProgressSnapshot(
          client,
          tenantId,
          goal.id,
          minDate(organization.operationalDate, goal.endsOn),
          Number(goal.targetValue),
          progress.actualValue,
          progress.breakdown,
          progress.adjustments,
          {
            dateBasis: progress.dateBasis,
            baseline: goal.scopeSnapshot
          },
          false
        );
      }
    }
  );
}
