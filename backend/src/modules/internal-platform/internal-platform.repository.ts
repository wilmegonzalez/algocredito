import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { config } from '../../core/config/environment.js';
import { repository } from '../../core/database/repository.js';
import { InternalPlatformError } from './internal-platform.errors.js';
import type {
  InternalMutationContext,
  InternalMutationResult
} from './internal-platform.types.js';

export interface InternalAuditInput {
  tenantId?: string | null;
  clientId?: string | null;
  keyId?: string | null;
  actorId?: string | null;
  action: string;
  outcome: 'SUCCESS' | 'DENIED' | 'FAILURE';
  reason?: string | null;
  idempotencyKey?: string | null;
  requestId: string;
  correlationId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
}

export async function consumeNonce(input: {
  clientId: string;
  keyId: string;
  nonce: string;
  requestId: string;
  expiresAt: Date;
}): Promise<boolean> {
  const result = await repository.query(
    `WITH expired AS (
       DELETE FROM internal_platform_nonces WHERE expires_at <= CURRENT_TIMESTAMP
     )
     INSERT INTO internal_platform_nonces
       (client_id,key_id,nonce,request_id,expires_at)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (client_id,key_id,nonce) DO NOTHING
     RETURNING nonce`,
    [input.clientId, input.keyId, input.nonce, input.requestId, input.expiresAt]
  );
  return Boolean(result.rowCount);
}

export async function recordInternalAudit(
  input: InternalAuditInput,
  client?: Pick<PoolClient, 'query'>
): Promise<void> {
  const statement =
    `INSERT INTO internal_platform_audit_log
       (tenant_id,client_id,key_id,external_actor_id,action,outcome,reason,
        idempotency_key,request_id,correlation_id,ip_address,user_agent,metadata)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULLIF($11,'')::inet,$12,$13)`;
  const values = [
    input.tenantId ?? null,
    input.clientId ?? null,
    input.keyId ?? null,
    input.actorId ?? null,
    input.action,
    input.outcome,
    input.reason ?? null,
    input.idempotencyKey ?? null,
    input.requestId,
    input.correlationId ?? null,
    input.ipAddress?.replace(/^::ffff:/, '') ?? null,
    input.userAgent?.slice(0, 500) ?? null,
    input.metadata ?? {}
  ];
  if (client) {
    await client.query(statement, values);
  } else {
    await repository.query(statement, values);
  }
}

export async function listTenantIds(input: {
  limit: number; offset: number; search: string; status?: string;
  plan?: string; trial?: string; subscription?: string;
}) {
  const result = await repository.query<{ id: string | null; total: number }>(
    `SELECT tenant_id::text AS id,total_count::int AS total
     FROM internal_platform_tenant_ids_v074($1,$2,$3,$4,$5,$6,$7)`,
    [input.search,input.status ?? null,input.plan ?? null,input.trial ?? null,
      input.subscription ?? null,input.limit,input.offset]
  );
  return {
    ids: result.rows.flatMap((row) => row.id ? [row.id] : []),
    total: result.rows[0]?.total ?? 0
  };
}

export async function listOrganizationIds(input: {
  search: string; limit: number; offset: number;
}) {
  const values=[input.search,input.limit,input.offset];
  const where=`(
    $1=''
    OR strpos(lower(id::text),lower($1))>0
    OR strpos(lower(name),lower($1))>0
    OR strpos(lower(coalesce(legal_name,'')),lower($1))>0
    OR strpos(lower(CASE WHEN tax_id_type='RNC' THEN coalesce(tax_id,'') ELSE '' END),lower($1))>0
  )`;
  const [page,total]=await Promise.all([
    repository.query<{id:string}>(
      `SELECT id FROM organizations WHERE ${where}
       ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3`,values
    ),
    repository.query<{total:number}>(
      `SELECT count(*)::int AS total FROM organizations WHERE ${where}`,[input.search]
    )
  ]);
  return {ids:page.rows.map((row)=>row.id),total:total.rows[0]?.total??0};
}

export async function closeExpiredTrialPeriod(
  client: PoolClient,
  tenantId: string
): Promise<void> {
  await client.query(
    `UPDATE subscription_trial_periods
     SET closed_at = ends_at
     WHERE tenant_id = $1 AND closed_at IS NULL AND ends_at <= CURRENT_TIMESTAMP`,
    [tenantId]
  );
}

export async function tenantSnapshot(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT organization.id AS "tenantId",
            organization.name,
            organization.legal_name AS "legalName",
            CASE WHEN organization.tax_id_type = 'RNC' THEN organization.tax_id ELSE NULL END AS rnc,
            CASE
              WHEN organization.platform_suspended_at IS NOT NULL THEN 'SUSPENDED'
              WHEN NOT organization.is_active OR subscription.id IS NULL THEN 'INACTIVE'
              WHEN subscription.billing_authority='ALGOBACK' AND entitlement.id IS NULL THEN 'INACTIVE'
              WHEN subscription.billing_authority='ALGOBACK'
                AND entitlement.external_status='suspendida' THEN 'SUSPENDED'
              WHEN subscription.billing_authority='ALGOBACK'
                AND entitlement.external_status IN ('cancelada','expirada','vencida') THEN 'EXPIRED'
              WHEN subscription.billing_authority='ALGOBACK' THEN 'ACTIVE'
              WHEN subscription.status IN ('PAST_DUE','CANCELED') THEN 'EXPIRED'
              WHEN subscription.status='ACTIVE' AND plan.price_monthly <= 0 THEN 'EXPIRED'
              ELSE 'ACTIVE'
            END AS status,
            organization.is_active AS "isActive",
            organization.platform_suspended_at AS "suspendedAt",
            organization.platform_suspension_reason AS "suspensionReason",
            organization.created_at AS "createdAt",
            subscription.id AS "subscriptionId",
            subscription.status::text AS "subscriptionStatus",
            subscription.billing_authority AS "billingAuthority",
            subscription.created_at AS "subscriptionCreatedAt",
            subscription.trial_ends_at AS "trialEndsAt",
            subscription.current_period_ends_at AS "currentPeriodEndsAt",
            subscription.trial_loan_limit AS "trialLoanLimit",
            CASE WHEN subscription.billing_authority='ALGOBACK'
              THEN entitlement.external_plan_code ELSE plan.code END AS "planCode",
            CASE WHEN subscription.billing_authority='ALGOBACK'
              THEN entitlement.plan_name ELSE plan.name END AS "planName",
            (CASE WHEN subscription.billing_authority='ALGOBACK'
              THEN entitlement.price_monthly ELSE plan.price_monthly END)::float
              AS "planPriceMonthly",
            (CASE WHEN subscription.billing_authority='ALGOBACK'
              THEN entitlement.price_yearly ELSE plan.price_yearly END)::float
              AS "planPriceYearly",
            CASE WHEN subscription.billing_authority='ALGOBACK'
              THEN entitlement.currency ELSE plan.currency END AS "planCurrency",
            CASE WHEN subscription.billing_authority='ALGOBACK'
              THEN entitlement.max_users ELSE plan.max_users END AS "maxUsers",
            CASE WHEN subscription.billing_authority='ALGOBACK'
              THEN entitlement.max_active_loans ELSE plan.max_active_loans END AS "maxActiveLoans",
            CASE WHEN subscription.billing_authority='ALGOBACK'
              THEN entitlement.max_clients ELSE plan.max_clients END AS "maxClients",
            CASE WHEN subscription.billing_authority='ALGOBACK'
              THEN entitlement.max_branches ELSE plan.max_branches END AS "maxBranches",
            CASE WHEN subscription.billing_authority='ALGOBACK'
              THEN entitlement.max_loan_products ELSE plan.max_loan_products END AS "maxLoanProducts",
            CASE WHEN subscription.billing_authority='ALGOBACK'
              THEN entitlement.enabled_modules ELSE plan.included_modules END AS "includedModules",
            CASE
              WHEN subscription.id IS NULL THEN false
              WHEN subscription.billing_authority='ALGOBACK' THEN entitlement.id IS NOT NULL
              ELSE true
            END AS "entitlementAvailable",
            period.id AS "trialPeriodId",
            period.starts_at AS "trialStartsAt",
            period.ends_at AS "trialPeriodEndsAt",
            period.grant_type AS "trialGrantType",
            period.closed_at AS "trialClosedAt",
            CASE
              WHEN period.closed_at IS NULL AND period.ends_at > CURRENT_TIMESTAMP
                THEN CEIL(EXTRACT(EPOCH FROM (period.ends_at-CURRENT_TIMESTAMP))/86400)::int
              ELSE 0
            END AS "trialDaysRemaining",
            CASE
              WHEN subscription.status='TRIALING' AND subscription.trial_ends_at > CURRENT_TIMESTAMP
                THEN CEIL(EXTRACT(EPOCH FROM (subscription.trial_ends_at-CURRENT_TIMESTAMP))/86400)::int
              WHEN subscription.status='ACTIVE' AND subscription.current_period_ends_at > CURRENT_TIMESTAMP
                THEN CEIL(EXTRACT(EPOCH FROM (subscription.current_period_ends_at-CURRENT_TIMESTAMP))/86400)::int
              ELSE 0
            END AS "subscriptionDaysRemaining",
            (SELECT count(*)::int FROM memberships membership
              WHERE membership.tenant_id = organization.id
                AND membership.is_active = true) AS "userCount",
            (SELECT count(*)::int FROM branches branch
              WHERE branch.tenant_id = organization.id
                AND branch.status = 'ACTIVE') AS "branchCount",
            CURRENT_TIMESTAMP AS "serverNow"
     FROM organizations organization
     LEFT JOIN subscriptions subscription ON subscription.tenant_id = organization.id
     LEFT JOIN plans plan ON plan.id = subscription.plan_id
     LEFT JOIN LATERAL (
       SELECT snapshot.id,snapshot.external_plan_code,snapshot.plan_name,snapshot.external_status,
              snapshot.price_monthly,snapshot.price_yearly,snapshot.currency,
              snapshot.max_users,snapshot.max_active_loans,snapshot.max_clients,
              snapshot.max_branches,snapshot.max_loan_products,snapshot.enabled_modules
       FROM subscription_entitlement_snapshots snapshot
       WHERE snapshot.tenant_id=organization.id
         AND snapshot.subscription_id=subscription.id
         AND snapshot.superseded_at IS NULL
         AND snapshot.confirmed_at >= CURRENT_TIMESTAMP
             - ($2::bigint * interval '1 millisecond')
       ORDER BY snapshot.confirmed_at DESC
       LIMIT 1
     ) entitlement ON subscription.billing_authority='ALGOBACK'
     LEFT JOIN LATERAL (
       SELECT trial.id,trial.starts_at,trial.ends_at,trial.grant_type,trial.closed_at
       FROM subscription_trial_periods trial
       WHERE trial.tenant_id = organization.id
       ORDER BY trial.starts_at DESC,trial.id DESC
       LIMIT 1
     ) period ON true
     WHERE organization.id = $1`,
    [tenantId, config.ALGOBACK_ENTITLEMENT_MAX_AGE_MS]
  );
  const row = result.rows[0];
  if (!row) throw new InternalPlatformError(404, 'TENANT_NOT_FOUND', 'Tenant no encontrado.');
  const trial = row.trialPeriodId ? {
    id: row.trialPeriodId,
    startsAt: row.trialStartsAt,
    endsAt: row.trialPeriodEndsAt,
    grantType: row.trialGrantType,
    daysRemaining: row.trialDaysRemaining,
    active: row.trialClosedAt === null
      && row.subscriptionStatus === 'TRIALING'
      && new Date(row.trialPeriodEndsAt).getTime() > new Date(row.serverNow).getTime()
  } : null;
  return {
    tenantId: row.tenantId,
    name: row.name,
    legalName: row.legalName,
    rnc: row.rnc,
    status: row.status,
    asOf: row.serverNow,
    createdAt: row.createdAt,
    suspendedAt: row.suspendedAt,
    suspensionReason: row.suspensionReason,
    userCount: row.userCount,
    branchCount: row.branchCount,
    trial,
    subscription: row.subscriptionId ? {
      id: row.subscriptionId,
      status: row.subscriptionStatus,
      createdAt: row.subscriptionCreatedAt,
      trialEndsAt: row.trialEndsAt,
      currentPeriodEndsAt: row.currentPeriodEndsAt,
      trialLoanLimit: row.trialLoanLimit,
      daysRemaining: row.subscriptionDaysRemaining,
      billingAuthority: row.billingAuthority,
      entitlementState: row.entitlementAvailable
        ? 'AVAILABLE'
        : 'ENTITLEMENT_UNAVAILABLE',
      extension: {
        allowed: ['ACTIVE', 'PAST_DUE'].includes(row.subscriptionStatus)
          && Number(row.planPriceMonthly) > 0
          && row.currentPeriodEndsAt !== null,
        baseEndsAt: row.currentPeriodEndsAt,
        blockedReason: Number(row.planPriceMonthly) <= 0
          ? 'PAID_SUBSCRIPTION_REQUIRED'
          : !['ACTIVE', 'PAST_DUE'].includes(row.subscriptionStatus)
            ? 'SUBSCRIPTION_STATUS_NOT_EXTENDABLE'
            : row.currentPeriodEndsAt === null
              ? 'CURRENT_PERIOD_END_REQUIRED'
              : null
      },
      plan: row.planCode ? {
        code: row.planCode,
        name: row.planName,
        priceMonthly: row.planPriceMonthly,
        priceYearly: row.planPriceYearly,
        currency: row.planCurrency,
        maxUsers: row.maxUsers,
        maxActiveLoans: row.maxActiveLoans,
        maxClients: row.maxClients,
        maxBranches: row.maxBranches,
        maxLoanProducts: row.maxLoanProducts,
        includedModules: row.includedModules ?? []
      } : null
    } : null
  };
}

export async function trialHistory(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT id,starts_at AS "startsAt",ends_at AS "endsAt",
            grant_type AS "grantType",granted_by_external_actor AS "grantedByActorId",
            reason,closed_at AS "closedAt",created_at AS "createdAt",
            (closed_at IS NULL AND ends_at > CURRENT_TIMESTAMP) AS active,
            CASE WHEN closed_at IS NULL AND ends_at > CURRENT_TIMESTAMP
              THEN CEIL(EXTRACT(EPOCH FROM (ends_at-CURRENT_TIMESTAMP))/86400)::int
              ELSE 0 END AS "daysRemaining"
     FROM subscription_trial_periods
     WHERE tenant_id=$1
     ORDER BY starts_at DESC,id DESC`,
    [tenantId]
  );
  return result.rows;
}

export async function tenantOverview(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT organization.id AS "tenantId",
            organization.currency,
            organization.timezone,
            organization.require_client_document AS "requireClientDocument",
            organization.require_client_email AS "requireClientEmail",
            organization.require_identity_document_for_disbursement AS "requireIdentityDocumentForDisbursement",
            organization.require_signed_contract_for_disbursement AS "requireSignedContractForDisbursement",
            organization.access_schedule_enabled AS "accessScheduleEnabled",
            organization.max_session_duration_minutes AS "maxSessionDurationMinutes",
            subscription.billing_authority AS "billingAuthority",
            CASE WHEN subscription.billing_authority='ALGOBACK'
              THEN entitlement.max_users ELSE plan.max_users END AS "maxUsers",
            CASE WHEN subscription.billing_authority='ALGOBACK'
              THEN entitlement.max_active_loans ELSE plan.max_active_loans END AS "maxActiveLoans",
            CASE
              WHEN subscription.id IS NULL THEN false
              WHEN subscription.billing_authority='ALGOBACK' THEN entitlement.id IS NOT NULL
              ELSE true
            END AS "entitlementAvailable",
            (SELECT count(*)::int FROM memberships membership
              WHERE membership.tenant_id=$1 AND membership.is_active=true) AS "activeUsers",
            (SELECT count(*)::int FROM auth_sessions session
              WHERE session.tenant_id=$1 AND session.revoked_at IS NULL
                AND session.expires_at > CURRENT_TIMESTAMP) AS "activeSessions",
            (SELECT max(session.last_seen_at) FROM auth_sessions session
              WHERE session.tenant_id=$1) AS "lastUserActivityAt",
            (SELECT max(log.created_at) FROM audit_logs log
              WHERE log.tenant_id=$1) AS "lastOperationalActivityAt",
            (SELECT count(*)::int FROM clients client
              WHERE client.tenant_id=$1) AS "clientCount",
            (SELECT count(*)::int FROM clients client
              WHERE client.tenant_id=$1 AND client.status='ACTIVE') AS "activeClientCount",
            (SELECT count(*)::int FROM loans loan
              WHERE loan.tenant_id=$1) AS "loanCount",
            (SELECT count(*)::int FROM loans loan
              WHERE loan.tenant_id=$1
                AND loan.status::text IN ('DISBURSED','ACTIVE','DEFAULTED')) AS "activeLoanCount",
            (SELECT count(*)::int FROM loans loan
              WHERE loan.tenant_id=$1 AND loan.status::text='PAID') AS "paidLoanCount",
            (SELECT count(*)::int FROM loans loan
              WHERE loan.tenant_id=$1 AND loan.status::text='DEFAULTED') AS "defaultedLoanCount",
            (SELECT count(*)::int FROM stored_files file
              WHERE file.tenant_id=$1) AS "storedFileCount",
            (SELECT COALESCE(sum(file.byte_size),0)::bigint FROM stored_files file
              WHERE file.tenant_id=$1) AS "storageBytesUsed",
            COALESCE(geolocation.is_enabled,false) AS "geolocationEnabled",
            COALESCE(cash.require_session_for_non_privileged,false) AS "cashSessionRequired",
            (SELECT count(*)::int FROM notification_event_settings setting
              WHERE setting.tenant_id=$1) AS "notificationEventsTotal",
            (SELECT count(*)::int FROM notification_event_settings setting
              WHERE setting.tenant_id=$1 AND setting.enabled=true) AS "notificationEventsEnabled",
            CURRENT_TIMESTAMP AS "serverNow"
     FROM organizations organization
     LEFT JOIN subscriptions subscription ON subscription.tenant_id=organization.id
     LEFT JOIN plans plan ON plan.id=subscription.plan_id
     LEFT JOIN LATERAL (
       SELECT snapshot.id,snapshot.max_users,snapshot.max_active_loans
       FROM subscription_entitlement_snapshots snapshot
       WHERE snapshot.tenant_id=organization.id
         AND snapshot.subscription_id=subscription.id
         AND snapshot.superseded_at IS NULL
         AND snapshot.confirmed_at >= CURRENT_TIMESTAMP
             - ($2::bigint * interval '1 millisecond')
       ORDER BY snapshot.confirmed_at DESC
       LIMIT 1
     ) entitlement ON subscription.billing_authority='ALGOBACK'
     LEFT JOIN tenant_geolocation_settings geolocation ON geolocation.tenant_id=organization.id
     LEFT JOIN cash_settings cash ON cash.tenant_id=organization.id
     WHERE organization.id=$1`,
    [tenantId, config.ALGOBACK_ENTITLEMENT_MAX_AGE_MS]
  );
  const row = result.rows[0];
  if (!row) throw new InternalPlatformError(404, 'TENANT_NOT_FOUND', 'Tenant no encontrado.');

  const alerts = await client.query(
    `SELECT 'OPERATIONAL_ALERT' AS source,alert_code AS code,severity,title,status,
            occurrences,last_seen_at AS "lastSeenAt"
     FROM operational_alerts
     WHERE tenant_id=$1 AND status <> 'RESOLVED'
     UNION ALL
     SELECT 'BACKGROUND_JOB' AS source,job_type AS code,'WARNING' AS severity,
            'Trabajo en segundo plano fallido' AS title,status,attempts AS occurrences,
            COALESCE(finished_at,updated_at) AS "lastSeenAt"
     FROM background_jobs
     WHERE tenant_id=$1 AND status='FAILED' AND job_type <> 'REPORT_EXPORT'
       AND COALESCE(finished_at,updated_at) >= CURRENT_TIMESTAMP - interval '30 days'
     ORDER BY "lastSeenAt" DESC
     LIMIT 8`,
    [tenantId]
  );

  const number = (value: unknown): number => {
    const parsed = Number(value ?? 0);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new InternalPlatformError(
        500,
        'TENANT_OVERVIEW_VALUE_OUT_OF_RANGE',
        'Metadata agregada fuera de rango seguro.'
      );
    }
    return parsed;
  };
  const percentage = (used: number, limit: number | null): number | null => (
    limit && limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : null
  );
  const activeUsers = number(row.activeUsers);
  const activeLoans = number(row.activeLoanCount);
  const maxUsers = row.maxUsers === null ? null : number(row.maxUsers);
  const maxActiveLoans = row.maxActiveLoans === null ? null : number(row.maxActiveLoans);
  const lastActivityAt = [row.lastUserActivityAt, row.lastOperationalActivityAt]
    .filter(Boolean)
    .sort((left, right) => new Date(right).getTime() - new Date(left).getTime())[0] ?? null;

  return {
    tenantId: row.tenantId,
    asOf: row.serverNow,
    activity: {
      lastActivityAt,
      lastUserActivityAt: row.lastUserActivityAt,
      lastOperationalActivityAt: row.lastOperationalActivityAt,
      activeSessions: number(row.activeSessions)
    },
    usage: {
      entitlementState: row.entitlementAvailable
        ? 'AVAILABLE'
        : 'ENTITLEMENT_UNAVAILABLE',
      users: { used: activeUsers, limit: maxUsers, percentage: percentage(activeUsers, maxUsers) },
      activeLoans: {
        used: activeLoans,
        limit: maxActiveLoans,
        percentage: percentage(activeLoans, maxActiveLoans)
      },
      clients: { total: number(row.clientCount), active: number(row.activeClientCount) },
      loans: {
        total: number(row.loanCount),
        active: activeLoans,
        paid: number(row.paidLoanCount),
        defaulted: number(row.defaultedLoanCount)
      }
    },
    storage: {
      bytesUsed: number(row.storageBytesUsed),
      fileCount: number(row.storedFileCount),
      limitBytes: null,
      percentage: null
    },
    configuration: {
      currency: row.currency,
      timezone: row.timezone,
      requireClientDocument: row.requireClientDocument,
      requireClientEmail: row.requireClientEmail,
      requireIdentityDocumentForDisbursement: row.requireIdentityDocumentForDisbursement,
      requireSignedContractForDisbursement: row.requireSignedContractForDisbursement,
      accessScheduleEnabled: row.accessScheduleEnabled,
      maxSessionDurationMinutes: row.maxSessionDurationMinutes,
      geolocationEnabled: row.geolocationEnabled,
      cashSessionRequired: row.cashSessionRequired,
      notificationEventsEnabled: number(row.notificationEventsEnabled),
      notificationEventsTotal: number(row.notificationEventsTotal)
    },
    recentErrors: alerts.rows
  };
}

export async function executeIdempotent<T>(
  client: PoolClient,
  tenantId: string,
  operation: string,
  context: InternalMutationContext,
  work: () => Promise<T>
): Promise<InternalMutationResult<T>> {
  const requestHash = createHash('sha256')
    .update(`${operation}\n${context.actorId}\n${context.bodyHash}`)
    .digest('hex');
  await client.query(
    `DELETE FROM internal_platform_idempotency
     WHERE tenant_id=$1 AND expires_at <= CURRENT_TIMESTAMP`,
    [tenantId]
  );
  await client.query(
    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
    [`${context.clientId}:${tenantId}:${context.idempotencyKey}`]
  );
  const existing = await client.query(
    `SELECT tenant_id,operation,request_hash,external_actor_id,
            status,response_status,response_body
     FROM internal_platform_idempotency
     WHERE client_id=$1 AND idempotency_key=$2 AND tenant_id=$3
     FOR UPDATE`,
    [context.clientId, context.idempotencyKey, tenantId]
  );
  const prior = existing.rows[0];
  if (prior) {
    if (
      prior.tenant_id !== tenantId
      || prior.operation !== operation
      || prior.external_actor_id !== context.actorId
      || prior.request_hash !== requestHash
    ) {
      throw new InternalPlatformError(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'Idempotency-Key ya fue usada con otra solicitud.'
      );
    }
    if (prior.status === 'COMPLETED') {
      return {
        status: prior.response_status,
        body: prior.response_body as T,
        replayed: true
      };
    }
    throw new InternalPlatformError(409, 'IDEMPOTENCY_IN_PROGRESS', 'Operación en progreso.');
  }

  await client.query(
    `INSERT INTO internal_platform_idempotency
       (client_id,idempotency_key,tenant_id,operation,request_hash,external_actor_id)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [
      context.clientId,
      context.idempotencyKey,
      tenantId,
      operation,
      requestHash,
      context.actorId
    ]
  );
  const body = await work();
  await client.query(
    `UPDATE internal_platform_idempotency
     SET status='COMPLETED',response_status=200,response_body=$4,
         completed_at=CURRENT_TIMESTAMP
     WHERE client_id=$1 AND idempotency_key=$2 AND tenant_id=$3`,
    [context.clientId, context.idempotencyKey, tenantId, body]
  );
  return { status: 200, body, replayed: false };
}

export async function suspendTenant(
  client: PoolClient,
  tenantId: string,
  actorId: string,
  reason: string
): Promise<void> {
  const result = await client.query(
    `SELECT is_active,platform_suspended_at
     FROM organizations WHERE id=$1 FOR UPDATE`,
    [tenantId]
  );
  const tenant = result.rows[0];
  if (!tenant) throw new InternalPlatformError(404, 'TENANT_NOT_FOUND', 'Tenant no encontrado.');
  if (tenant.platform_suspended_at) {
    throw new InternalPlatformError(409, 'TENANT_ALREADY_SUSPENDED', 'Tenant ya está suspendido administrativamente.');
  }
  if (!tenant.is_active) {
    throw new InternalPlatformError(409, 'TENANT_NOT_ACTIVE', 'Tenant ya estaba inactivo por otra causa.');
  }
  await client.query(
    `UPDATE organizations
     SET is_active=false,platform_suspended_at=CURRENT_TIMESTAMP,
         platform_suspended_by=$2,platform_suspension_reason=$3
     WHERE id=$1`,
    [tenantId, actorId, reason]
  );
}

export async function reactivateTenant(
  client: PoolClient,
  tenantId: string
): Promise<void> {
  const result = await client.query(
    'SELECT platform_suspended_at FROM organizations WHERE id=$1 FOR UPDATE',
    [tenantId]
  );
  if (!result.rowCount) throw new InternalPlatformError(404, 'TENANT_NOT_FOUND', 'Tenant no encontrado.');
  if (!result.rows[0].platform_suspended_at) {
    throw new InternalPlatformError(
      409,
      'PLATFORM_SUSPENSION_NOT_FOUND',
      'Tenant no tiene suspensión administrativa reversible.'
    );
  }
  await client.query(
    `UPDATE organizations
     SET is_active=true,platform_suspended_at=NULL,
         platform_suspended_by=NULL,platform_suspension_reason=NULL
     WHERE id=$1`,
    [tenantId]
  );
}

export async function extendTrial(
  client: PoolClient,
  tenantId: string,
  days: number
): Promise<void> {
  const subscription = await client.query(
    `SELECT id,status::text,trial_ends_at,
            (status='TRIALING' AND trial_ends_at > CURRENT_TIMESTAMP) AS active_trial
     FROM subscriptions WHERE tenant_id=$1 FOR UPDATE`,
    [tenantId]
  );
  const row = subscription.rows[0];
  if (!row) throw new InternalPlatformError(404, 'SUBSCRIPTION_NOT_FOUND', 'Suscripción no encontrada.');
  if (!row.active_trial) {
    throw new InternalPlatformError(409, 'ACTIVE_TRIAL_REQUIRED', 'Tenant no tiene trial activo para extender.');
  }
  const period = await client.query(
    `UPDATE subscription_trial_periods
     SET ends_at=ends_at + make_interval(days => $2::int)
     WHERE tenant_id=$1 AND closed_at IS NULL AND ends_at > CURRENT_TIMESTAMP
     RETURNING ends_at`,
    [tenantId, days]
  );
  if (!period.rowCount) {
    throw new InternalPlatformError(409, 'TRIAL_HISTORY_INCONSISTENT', 'Trial activo no tiene período histórico abierto.');
  }
  await client.query(
    `UPDATE subscriptions SET trial_ends_at=$2 WHERE tenant_id=$1`,
    [tenantId, period.rows[0].ends_at]
  );
}

export async function grantTrial14Days(
  client: PoolClient,
  tenantId: string,
  actorId: string,
  reason: string
): Promise<void> {
  const subscription = await client.query(
    `SELECT subscription.id,subscription.status::text,subscription.trial_ends_at,
            subscription.current_period_ends_at,plan.price_monthly,
            (subscription.status='TRIALING'
              AND subscription.trial_ends_at > CURRENT_TIMESTAMP) AS active_trial,
            (subscription.status='ACTIVE' AND plan.price_monthly > 0
              AND (subscription.current_period_ends_at IS NULL
                OR subscription.current_period_ends_at > CURRENT_TIMESTAMP)) AS active_paid
     FROM subscriptions subscription
     JOIN plans plan ON plan.id=subscription.plan_id
     WHERE subscription.tenant_id=$1
     FOR UPDATE OF subscription`,
    [tenantId]
  );
  const row = subscription.rows[0];
  if (!row) throw new InternalPlatformError(404, 'SUBSCRIPTION_NOT_FOUND', 'Suscripción no encontrada.');
  if (row.active_trial) {
    throw new InternalPlatformError(409, 'ACTIVE_TRIAL_EXISTS', 'Tenant ya tiene trial activo.');
  }
  if (row.active_paid) {
    throw new InternalPlatformError(409, 'ACTIVE_SUBSCRIPTION_EXISTS', 'Tenant tiene suscripción pagada activa.');
  }
  await client.query(
    `UPDATE subscription_trial_periods
     SET closed_at=GREATEST(starts_at,LEAST(ends_at,CURRENT_TIMESTAMP))
     WHERE tenant_id=$1 AND closed_at IS NULL`,
    [tenantId]
  );
  const trial = await client.query(
    `SELECT id FROM plans WHERE code='TRIAL' AND is_active=true`
  );
  if (!trial.rowCount) {
    throw new InternalPlatformError(409, 'TRIAL_PLAN_UNAVAILABLE', 'Plan de prueba no está disponible.');
  }
  const updated = await client.query(
    `UPDATE subscriptions
     SET plan_id=$2,status='TRIALING',trial_ends_at=CURRENT_TIMESTAMP + interval '14 days',
         current_period_ends_at=NULL
     WHERE tenant_id=$1
     RETURNING id`,
    [tenantId, trial.rows[0].id]
  );
  await client.query(
    `INSERT INTO subscription_trial_periods
       (tenant_id,subscription_id,starts_at,ends_at,grant_type,
        granted_by_external_actor,reason)
     VALUES (
       $1,$2,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP + interval '14 days',
       'CONTROL_PLANE_REGRANT',$3,$4
     )`,
    [tenantId, updated.rows[0].id, actorId, reason]
  );
}

export async function extendSubscription(
  client: PoolClient,
  tenantId: string,
  days: number
): Promise<void> {
  const result = await client.query(
    `SELECT subscription.status::text,subscription.current_period_ends_at,
            plan.price_monthly
     FROM subscriptions subscription
     JOIN plans plan ON plan.id=subscription.plan_id
     WHERE subscription.tenant_id=$1 FOR UPDATE OF subscription`,
    [tenantId]
  );
  const row = result.rows[0];
  if (!row) throw new InternalPlatformError(404, 'SUBSCRIPTION_NOT_FOUND', 'Suscripción no encontrada.');
  if (!['ACTIVE', 'PAST_DUE'].includes(row.status) || Number(row.price_monthly) <= 0) {
    throw new InternalPlatformError(409, 'PAID_SUBSCRIPTION_REQUIRED', 'Se requiere suscripción pagada activa o vencida.');
  }
  if (row.current_period_ends_at === null) {
    throw new InternalPlatformError(
      409,
      'CURRENT_PERIOD_END_REQUIRED',
      'Suscripción no tiene fecha de vencimiento. Debe establecerse mediante activación o billing antes de extender.'
    );
  }
  await client.query(
    `UPDATE subscriptions
     SET status='ACTIVE',
         current_period_ends_at=current_period_ends_at + make_interval(days => $2::int)
     WHERE tenant_id=$1`,
    [tenantId, days]
  );
}

export async function changeSubscriptionPlan(
  client: PoolClient,
  tenantId: string,
  planCode: string
): Promise<void> {
  const subscription = await client.query(
    'SELECT plan_id FROM subscriptions WHERE tenant_id=$1 FOR UPDATE',
    [tenantId]
  );
  if (!subscription.rowCount) {
    throw new InternalPlatformError(404, 'SUBSCRIPTION_NOT_FOUND', 'Suscripción no encontrada.');
  }
  const plan = await client.query(
    'SELECT id,price_monthly FROM plans WHERE code=$1 AND is_active=true',
    [planCode]
  );
  if (!plan.rowCount) throw new InternalPlatformError(404, 'PLAN_NOT_FOUND', 'Plan activo no encontrado.');
  if (Number(plan.rows[0].price_monthly) <= 0) {
    throw new InternalPlatformError(
      409,
      'PAID_PLAN_REQUIRED',
      'El cambio de suscripción requiere un plan pagado; los trials se conceden por separado.'
    );
  }
  if (subscription.rows[0].plan_id === plan.rows[0].id) {
    throw new InternalPlatformError(409, 'PLAN_UNCHANGED', 'Tenant ya usa ese plan.');
  }
  await client.query('UPDATE subscriptions SET plan_id=$2 WHERE tenant_id=$1', [tenantId, plan.rows[0].id]);
}

export const internalPlatformRepository = {
  withTenant: repository.withTenant.bind(repository),
  consumeNonce,
  recordInternalAudit,
  listTenantIds,
  listOrganizationIds,
  closeExpiredTrialPeriod,
  tenantSnapshot,
  trialHistory,
  tenantOverview,
  executeIdempotent,
  suspendTenant,
  reactivateTenant,
  extendTrial,
  grantTrial14Days,
  extendSubscription,
  changeSubscriptionPlan
};
