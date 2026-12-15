import { runWithClientActor } from '../../core/security/client-access.js';
import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { config } from '../../core/config/environment.js';
import { withTenant } from '../../core/database/database.js';
import { runWithBranchContext } from '../../core/database/branch-request-context.js';
import { grantsPermission } from '../../core/security/permissions.js';
import { authOf } from '../../shared/http/request-helpers.js';
import type { BranchContext } from '../../shared/types.js';
import { audit } from '../../shared/utils.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { activeAuthorizedBranchContext } from '../branches/branches.repository.js';
import { enqueueJob, type JobStatus } from '../operations/operations.repository.js';
import { resolveMembershipAccessPolicy } from '../schedules/access-policy.service.js';
import { enqueueNotificationEvent, REPORT_EXPORT_NOTICE } from '../notifications/notification-events.js';
import { REPORT_BY_CODE } from './report-catalog.js';
import { operationalContext } from './reports.repository.js';
import { detailedReportExportQuerySchema, reportCodeParamSchema } from './reports.schemas.js';
import { assertReportAvailable, canExportReport, readDetailedExport,
  type DetailedExportQuery, type ReportActor } from './reports.service.js';
import { checkedScheduledExport, scheduleDenied } from './report-schedule-access.js';
import { renderDetailedReport, type DetailedExportReport } from './report-export.service.js';

const jobType = 'REPORT_EXPORT';
const uuid = z.string().uuid();
const basePayloadSchema = z.object({
  report: reportCodeParamSchema.shape.reportCode,
  filters: detailedReportExportQuerySchema,
  membership: uuid,
  branch: uuid.nullable(),
  scope: z.string().length(64)
});
const payloadSchema = z.union([
  basePayloadSchema.extend({ session: uuid }).strict(),
  basePayloadSchema.extend({ branch: uuid, delivery: uuid }).strict()
]);
type Payload = z.infer<typeof payloadSchema>;

type Identity = ReportActor & { authVersion: number };
type Job = { id: string; status: JobStatus; requester: string; payload: Payload; attempts: number;
  expiresAt: string; message: string | null };

export async function notifyReport(client: PoolClient, tenantId: string, id: string, userId: string | null,
  status: 'SUCCEEDED' | 'FAILED' | 'CANCELED', scheduled = false) {
  if (!userId) return;
  const titles = { SUCCEEDED: 'Exportación disponible', FAILED: 'Exportación sin archivo', CANCELED: 'Exportación cancelada' };
  await enqueueNotificationEvent(client, { tenantId, eventType: 'OPERATIONAL_ALERT', aggregateType: REPORT_EXPORT_NOTICE,
    aggregateId: id, affectedUserId: userId, resourceType: 'report_export', actionUrl: scheduled ? '/reportes/programados' : '/reportes',
    title: titles[status], body: 'Consulta el estado de tu solicitud en el Centro de reportes.',
    deduplicationKey: `report-export:${id}:${status}` });
}

function problem(status: number, code: string, message: string) {
  return { status, code, message };
}

const inaccessible = () => problem(403, 'REPORT_EXPORT_SCOPE_CHANGED',
  'Esta exportación requiere el mismo alcance autorizado y la misma sesión con que se solicitó.');
const missing = () => problem(404, 'REPORT_EXPORT_NOT_FOUND', 'No se encontró la exportación.');

function hash(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function scope(identity: Identity, branch: BranchContext): string {
  return hash([identity.authVersion, identity.isTenantOwner === true,
    identity.assignedPortfolioScope === true, branch.mode, branch.canViewAll, branch.branchId,
    [...identity.permissions].sort(), [...branch.allowedBranchIds].sort()]);
}

function projectedDigest(report: DetailedExportReport): string {
  // Equal authorized rows, preserving multiplicity without depending on ties in SQL sort order.
  const { rows, ...context } = report;
  const rowDigests = rows.map(row => hash(Object.entries(row).sort(([a], [b]) => a.localeCompare(b)))).sort();
  return hash([context, rowDigests]);
}

async function checkedContext(client: PoolClient, tenantId: string, userId: string, payload: Payload, jobId?: string) {
  if ('delivery' in payload) {
    if (!jobId || payload.filters.branchId !== payload.branch) throw scheduleDenied();
    return checkedScheduledExport(client, tenantId, userId, payload.membership, payload.branch,
      payload.report, payload.scope, payload.delivery, jobId, payload.filters);
  }
  const session = await client.query<Identity & { issuedAt: Date }>(
    `SELECT m.user_id AS "userId", m.tenant_id AS "tenantId",
              m.assigned_portfolio_scope AS "assignedPortfolioScope",
              membership_is_owner_237(m.tenant_id,m.id) AS "isTenantOwner",
            u.auth_version AS "authVersion", s.issued_at AS "issuedAt",
            membership_effective_permissions_058(m.tenant_id,m.id) AS permissions
       FROM auth_sessions s
       JOIN memberships m ON m.tenant_id=s.tenant_id AND m.id=s.membership_id AND m.user_id=s.user_id
       JOIN users u ON u.id=m.user_id
       JOIN organizations o ON o.id=m.tenant_id
      WHERE s.tenant_id=$1 AND s.user_id=$2 AND s.membership_id=$3 AND s.id=$4
        AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
        AND s.auth_version=u.auth_version AND m.is_active AND u.is_active AND o.is_active
        AND (NOT (o.require_mfa_for_all_users OR m.mfa_enabled) OR s.mfa_verified_at IS NOT NULL)`,
    [tenantId, userId, payload.membership, payload.session]);
  const identity = session.rows[0];
  if (!identity) throw inaccessible();
  const policy = await resolveMembershipAccessPolicy(client, { tenantId, userId, membershipId: payload.membership });
  if (!policy?.evaluation.allowed
      || Date.now() >= new Date(identity.issuedAt).getTime() + policy.evaluation.effectiveDurationMinutes * 60_000) throw inaccessible();
  const canViewAll = grantsPermission(identity.permissions, 'branches.view-all');
  const branches = await activeAuthorizedBranchContext(client, { tenantId, userId, viewAll: canViewAll });
  const branchIds = branches.map(branch => branch.id);
  const branch: BranchContext = { mode: payload.branch ? 'BRANCH' : 'ALL', branchId: payload.branch,
    canViewAll, allowedBranchIds: branchIds, branches };
  if (scope(identity, branch) !== payload.scope || !branchIds.length
    || (!payload.branch && !canViewAll)
    || (payload.branch && !branchIds.includes(payload.branch))
    || (payload.filters.branchId && !branchIds.includes(payload.filters.branchId))) throw inaccessible();
  const definition = REPORT_BY_CODE.get(payload.report)!;
  const organization = await operationalContext(client, tenantId);
  assertReportAvailable(identity, definition, organization.cashModuleEnabled === true);
  if (!canExportReport(identity, definition)) throw inaccessible();
  return { identity, branch, definition };
}

function statusResponse(job: Pick<Job, 'id' | 'status' | 'expiresAt' | 'message'>) {
  return { id: job.id, status: job.status, expiresAt: job.expiresAt, message: job.message };
}

async function loadJob(client: PoolClient, tenantId: string, id: string, requester?: string) {
  return (await client.query<Job>(
    `SELECT id,status,requested_by AS requester,payload,attempts,last_error AS message,
            created_at + make_interval(mins => $4::int) AS "expiresAt"
       FROM background_jobs
      WHERE tenant_id=$1 AND id=$2 AND job_type='REPORT_EXPORT'
        AND ($3::uuid IS NULL OR requested_by=$3)
        AND created_at + make_interval(mins => $4::int) > clock_timestamp()`,
    [tenantId, id, requester ?? null, config.REPORT_EXPORT_TTL_MINUTES])).rows[0];
}

export function reportExportsEnabled() {
  if (!config.REPORT_EXPORT_ASYNC_ENABLED) throw problem(503, 'REPORT_EXPORT_UNAVAILABLE',
    'La exportación en segundo plano no está disponible.');
}

export async function lockReportExports(client: PoolClient, tenant: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('report-export:' || $1, 0))", [tenant]);
}

export async function availableExportSlots(client: PoolClient, tenant: string) {
  const { rows: [limits] } = await client.query<{ active: number; recent: number }>(
    `SELECT count(*) FILTER (WHERE status IN ('PENDING','RUNNING'))::int AS active,
            count(*)::int AS recent
       FROM background_jobs WHERE tenant_id=$1 AND job_type='REPORT_EXPORT'
        AND created_at > clock_timestamp() - make_interval(mins => $2::int)`,
    [tenant, config.REPORT_EXPORT_TTL_MINUTES]);
  return Math.max(0, Math.min(config.REPORT_EXPORT_TENANT_ACTIVE - limits!.active,
    config.REPORT_EXPORT_TENANT_ACTIVE * 4 - limits!.recent));
}

export const enqueueReportExport: RequestHandler = async (req, res, next) => {
  try {
    reportExportsEnabled();
    const auth = authOf(req);
    const branch = branchContextOf(req);
    const { reportCode } = reportCodeParamSchema.parse(req.params);
    const query = detailedReportExportQuerySchema.parse(req.body);
    const key = uuid.parse(req.get('Idempotency-Key'));
    const result = await withTenant(auth.tenantId, async client => {
      const organization = await operationalContext(client, auth.tenantId);
      const filters: DetailedExportQuery = { ...query, from: query.from || organization.operationalDate.slice(0, 7) + '-01',
        to: query.to || organization.operationalDate };
      const payload = { report: reportCode, filters, membership: auth.membershipId, session: auth.sessionId,
        branch: branch.branchId, scope: scope(auth, branch) };
      await checkedContext(client, auth.tenantId, auth.userId, payload);
      const idempotencyKey = 'report:' + hash([auth.userId, auth.sessionId, key]);
      await lockReportExports(client, auth.tenantId);
      const previous = await client.query<{ id: string; payload: Payload }>(
        `SELECT id,payload FROM background_jobs WHERE tenant_id=$1 AND idempotency_key=$2`,
        [auth.tenantId, idempotencyKey]);
      if (previous.rows[0]) {
        // JSONB can reorder keys, so compare in PostgreSQL rather than via JSON serialization.
        const same = await client.query('SELECT $1::jsonb = $2::jsonb AS yes', [previous.rows[0].payload, payload]);
        if (!same.rows[0].yes) throw problem(409, 'REPORT_EXPORT_IDEMPOTENCY_CONFLICT', 'Esta solicitud ya se utilizó con otros filtros.');
        const existing = await loadJob(client, auth.tenantId, previous.rows[0].id, auth.userId);
        if (!existing) throw missing();
        return statusResponse(existing);
      }
      if (!await availableExportSlots(client, auth.tenantId)) {
        throw problem(429, 'REPORT_EXPORT_BUSY', 'Ya hay exportaciones recientes en esta institución. Espera antes de solicitar otra.');
      }
      const job = await enqueueJob(client, { tenantId: auth.tenantId, jobType, payload, requestedBy: auth.userId, idempotencyKey, maxAttempts: 2 });
      await audit(client, auth.tenantId, auth.userId, 'REPORT_EXPORT_REQUESTED', 'background-job', job.id,
        { reportCode, format: filters.format });
      return statusResponse((await loadJob(client, auth.tenantId, job.id, auth.userId))!);
    });
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(202).json(result);
  } catch (error) {
    next(error);
  }
};

export async function maintainReportExports(client: PoolClient, tenant: string) {
  await client.query(
    `DELETE FROM background_jobs WHERE id IN (
       SELECT id FROM background_jobs WHERE tenant_id=$1 AND job_type='REPORT_EXPORT'
         AND CASE WHEN payload ? 'delivery' THEN created_at <= clock_timestamp()-interval '90 days'
                   ELSE created_at + make_interval(mins => $2::int) <= clock_timestamp() END
       ORDER BY created_at LIMIT 25 FOR UPDATE SKIP LOCKED
     )`, [tenant, config.REPORT_EXPORT_TTL_MINUTES]);
  await client.query(
    `UPDATE background_jobs SET result=NULL WHERE id IN (
       SELECT id FROM background_jobs WHERE tenant_id=$1 AND job_type='REPORT_EXPORT'
         AND payload ? 'delivery' AND result IS NOT NULL
         AND created_at + make_interval(mins => $2::int) <= clock_timestamp()
       ORDER BY created_at LIMIT 25 FOR UPDATE SKIP LOCKED
     )`, [tenant, config.REPORT_EXPORT_TTL_MINUTES]);
  const expired = await client.query<{ id: string; requester: string }>(
    `UPDATE background_jobs SET status='FAILED', finished_at=clock_timestamp(),
       last_error='La exportación venció antes de completarse.'
     WHERE id IN (SELECT id FROM background_jobs WHERE tenant_id=$1 AND job_type='REPORT_EXPORT'
       AND payload ? 'delivery' AND status IN ('PENDING','RUNNING')
       AND created_at + make_interval(mins => $2::int) <= clock_timestamp()
       ORDER BY created_at LIMIT 25 FOR UPDATE SKIP LOCKED)
     RETURNING id, requested_by AS requester`, [tenant, config.REPORT_EXPORT_TTL_MINUTES]);
  for (const job of expired.rows) await notifyReport(client, tenant, job.id, job.requester, 'FAILED', true);
  const recovered = await client.query<{ id: string; requester: string | null; status: JobStatus; scheduled: boolean }>(
    `UPDATE background_jobs SET status=CASE WHEN attempts<max_attempts THEN 'PENDING' ELSE 'FAILED' END,
        started_at=NULL, last_error='La exportación fue interrumpida.'
      WHERE tenant_id=$1 AND job_type='REPORT_EXPORT' AND status='RUNNING'
        AND started_at < clock_timestamp() - interval '3 minutes'
      RETURNING id, requested_by AS requester, status, payload ? 'delivery' AS scheduled`, [tenant]);
  for (const job of recovered.rows) {
    if (job.status === 'FAILED') await notifyReport(client, tenant, job.id, job.requester, 'FAILED', job.scheduled);
  }
}

export async function processReportExport(tenant: string, id: string, attempt: number) {
  try {
    const job = await withTenant(tenant, client => loadJob(client, tenant, id));
    if (!job || job.status !== 'RUNNING' || job.attempts !== attempt) return;
    const payload = payloadSchema.parse(job.payload);
    const context = await withTenant(tenant, client => checkedContext(client, tenant, job.requester, payload, id));
    const data = await runWithClientActor(context.identity, () => runWithBranchContext(context.branch, () => withTenant(tenant, async client => {
      await client.query("SELECT set_config('statement_timeout',$1,true)", [String(config.REPORT_EXPORT_SQL_TIMEOUT_MS)]);
      return readDetailedExport(client, context.identity, context.branch, context.definition, payload.filters, config.REPORT_EXPORT_MAX_ROWS);
    }, { readOnlySnapshot: true })));
    const artifact = await renderDetailedReport(data.report, payload.filters.format);
    const digest = projectedDigest(data.report);
    if (artifact.buffer.length > config.REPORT_EXPORT_MAX_BYTES) throw problem(413, 'REPORT_EXPORT_BYTES', 'El archivo supera el tamaño permitido. Acota los filtros.');
    await runWithClientActor(context.identity, () => runWithBranchContext(context.branch, () => withTenant(tenant, async client => {
      const latest = await checkedContext(client, tenant, job.requester, payload, id);
      await client.query("SELECT set_config('statement_timeout',$1,true)", [String(config.REPORT_EXPORT_SQL_TIMEOUT_MS)]);
      const authorized = await readDetailedExport(client, latest.identity, latest.branch, latest.definition, payload.filters,
        config.REPORT_EXPORT_MAX_ROWS);
      if (projectedDigest(authorized.report) !== digest) {
        throw problem(409, 'REPORT_EXPORT_RESULT_CHANGED', 'El resultado cambió durante la generación. Solicita un archivo actualizado.');
      }
      await checkedContext(client, tenant, job.requester, payload, id);
      const saved = await client.query(
        `UPDATE background_jobs SET status='SUCCEEDED', result=$4::jsonb, progress=100,
           finished_at=clock_timestamp(), last_error=NULL
         WHERE tenant_id=$1 AND id=$2 AND job_type='REPORT_EXPORT' AND attempts=$3 AND status='RUNNING'
           AND created_at + make_interval(mins => $5::int) > clock_timestamp()`,
        [tenant, id, attempt, JSON.stringify({ data: artifact.buffer.toString('base64'), digest }), config.REPORT_EXPORT_TTL_MINUTES]);
      if (saved.rowCount) {
        await audit(client, tenant, job.requester, 'REPORT_EXPORT_GENERATED', 'background-job', id, data.auditData);
        await notifyReport(client, tenant, id, job.requester, 'SUCCEEDED', 'delivery' in payload);
      }
    })));
  } catch (error) {
    const status = (error as { status?: number }).status;
    await withTenant(tenant, async client => {
      const record = await client.query<{ requester: string | null; scheduled: boolean }>(
        `SELECT requested_by AS requester, payload ? 'delivery' AS scheduled FROM background_jobs WHERE tenant_id=$1 AND id=$2 AND attempts=$3
            AND job_type='REPORT_EXPORT' AND status='RUNNING' FOR UPDATE`, [tenant, id, attempt]);
      if (!record.rowCount) return;
      let terminal = true;
      if (status && status >= 400 && status < 500) {
        await client.query(`UPDATE background_jobs SET status='FAILED', finished_at=clock_timestamp(), last_error=$3
          WHERE tenant_id=$1 AND id=$2`, [tenant, id, (error as { message: string }).message]);
      } else {
        const finished = await client.query<{ status: string }>('SELECT finish_background_job_068($1,false,NULL,$2) AS status',
          [id, 'No se pudo generar el archivo.']);
        terminal = finished.rows[0]?.status === 'FAILED';
      }
      if (terminal) {
        const requester = record.rows[0]?.requester;
        if (requester) await audit(client, tenant, requester, 'REPORT_EXPORT_FAILED', 'background-job', id);
        await notifyReport(client, tenant, id, record.rows[0]?.requester ?? null, 'FAILED', record.rows[0]?.scheduled);
      }
    });
  }
}

async function invalidateArtifact(client: PoolClient, tenant: string, user: string, id: string) {
  const invalidated = await client.query<{ scheduled: boolean }>(`UPDATE background_jobs SET status='FAILED', result=NULL,
    last_error='El resultado cambió. Solicita un archivo actualizado.'
    WHERE tenant_id=$1 AND id=$2 AND requested_by=$3 AND job_type='REPORT_EXPORT' AND status='SUCCEEDED' RETURNING payload ? 'delivery' AS scheduled`, [tenant, id, user]);
  if (invalidated.rowCount) {
    await audit(client, tenant, user, 'REPORT_EXPORT_INVALIDATED', 'background-job', id);
    await notifyReport(client, tenant, id, user, 'FAILED', invalidated.rows[0]?.scheduled);
  }
}

// The recent-job cap bounds how many live artifacts can exist for a tenant.
export async function invalidateRevokedScheduledFiles(client: PoolClient, tenant: string) {
  const { rows } = await client.query<{ id: string; requester: string; payload: unknown }>(
    `SELECT id,requested_by AS requester,payload FROM background_jobs
      WHERE tenant_id=$1 AND job_type='REPORT_EXPORT' AND payload ? 'delivery'
        AND status='SUCCEEDED' AND result IS NOT NULL
        AND created_at + make_interval(mins=>$2::int)>clock_timestamp()
      ORDER BY id LIMIT $3`, [tenant, config.REPORT_EXPORT_TTL_MINUTES, config.REPORT_EXPORT_TENANT_ACTIVE * 4]);
  for (const row of rows) {
    const parsed = payloadSchema.safeParse(row.payload);
    if (!parsed.success || !('delivery' in parsed.data)) {
      await invalidateArtifact(client, tenant, row.requester, row.id);
      continue;
    }
    const payload = parsed.data;
    try {
      await checkedScheduledExport(client, tenant, row.requester, payload.membership, payload.branch, payload.report,
        payload.scope, payload.delivery, row.id, payload.filters, false);
    } catch (error) {
      if (![403, 404].includes((error as { status?: number }).status ?? 0)) throw error;
      await invalidateArtifact(client, tenant, row.requester, row.id);
    }
  }
}

async function downloadVerifiedReport(tenant: string, user: string, id: string, payload: Payload) {
  const initial = await withTenant(tenant, client => checkedContext(client, tenant, user, payload, id));
  const { branch } = initial;
  const verdict = await runWithClientActor(initial.identity, () => runWithBranchContext(branch, () => withTenant(tenant, async client => {
    const { identity, definition } = await checkedContext(client, tenant, user, payload, id);
    const file = await client.query<{ digest: string | null }>(
      `SELECT result->>'digest' AS digest FROM background_jobs WHERE tenant_id=$1 AND id=$2
        AND requested_by=$3 AND job_type='REPORT_EXPORT' AND status='SUCCEEDED'
        AND created_at + make_interval(mins => $4::int) > clock_timestamp()`,
      [tenant, id, user, config.REPORT_EXPORT_TTL_MINUTES]);
    if (!file.rowCount) throw missing();
    await client.query("SELECT set_config('statement_timeout',$1,true)", [String(config.REPORT_EXPORT_SQL_TIMEOUT_MS)]);
    const current = file.rows[0]?.digest
      ? await readDetailedExport(client, identity, branch, definition, payload.filters, config.REPORT_EXPORT_MAX_ROWS).catch(error => {
        if ((error as { status?: number }).status === 413) return null;
        throw error;
      }) : null;
    if (!current || projectedDigest(current.report) !== file.rows[0]?.digest) {
      await invalidateArtifact(client, tenant, user, id);
      return null;
    }
    await checkedContext(client, tenant, user, payload, id);
    const bytes = await client.query<{ data: string }>(`SELECT result->>'data' AS data FROM background_jobs
      WHERE tenant_id=$1 AND id=$2 AND requested_by=$3 AND job_type='REPORT_EXPORT' AND status='SUCCEEDED'
        AND created_at + make_interval(mins => $4::int) > clock_timestamp()`, [tenant, id, user, config.REPORT_EXPORT_TTL_MINUTES]);
    if (!bytes.rows[0]?.data) throw missing();
    await audit(client, tenant, user, 'REPORT_EXPORT_DOWNLOADED', 'background-job', id, { reportCode: definition.code, format: payload.filters.format });
    return Buffer.from(bytes.rows[0].data, 'base64');
  })));
  if (!verdict) throw problem(409, 'REPORT_EXPORT_RESULT_CHANGED', 'El resultado cambió. Solicita un archivo actualizado.');
  return verdict;
}

export const reportExportJob: RequestHandler = async (req, res, next) => {
  try {
    reportExportsEnabled();
    const auth = authOf(req);
    const id = uuid.parse(req.params.jobId);
    const download = req.path.endsWith('/file');
    const result = await withTenant(auth.tenantId, async client => {
      const job = await loadJob(client, auth.tenantId, id, auth.userId);
      if (!job) throw missing();
      job.payload = payloadSchema.parse(job.payload);
      if ('delivery' in job.payload) {
        const branch = branchContextOf(req);
        if (job.payload.membership !== auth.membershipId
          || (branch.mode === 'BRANCH' && branch.branchId !== job.payload.branch)) throw missing();
        if (req.method === 'DELETE') throw scheduleDenied();
      } else if (job.payload.session !== auth.sessionId) throw missing();
      try {
        await checkedContext(client, auth.tenantId, auth.userId, job.payload, id);
      } catch (error) {
        if (![403, 404].includes((error as { status?: number }).status ?? 0)) throw error;
        await invalidateArtifact(client, auth.tenantId, auth.userId, id);
        return { denied: error };
      }
      if (req.method === 'DELETE') {
        const canceled = await client.query(
          `UPDATE background_jobs SET status='CANCELED', finished_at=clock_timestamp(), last_error=NULL
             WHERE tenant_id=$1 AND id=$2 AND status IN ('PENDING','RUNNING') RETURNING id`, [auth.tenantId, id]);
        if (!canceled.rowCount) throw problem(409, 'REPORT_EXPORT_ALREADY_FINISHED', 'La exportación ya terminó.');
        await audit(client, auth.tenantId, auth.userId, 'REPORT_EXPORT_CANCELED', 'background-job', job.id);
        await notifyReport(client, auth.tenantId, job.id, auth.userId, 'CANCELED');
        return { job: statusResponse({ ...job, status: 'CANCELED', message: null }) };
      }
      if (!download) return { job: statusResponse(job) };
      return { job: statusResponse(job), payload: job.payload };
    });
    if (result.denied) throw result.denied;
    if (result.payload) {
      let artifact: Buffer;
      try {
        artifact = await downloadVerifiedReport(auth.tenantId, auth.userId, id, result.payload);
      } catch (error) {
        if ('delivery' in result.payload && [403, 404].includes((error as { status?: number }).status ?? 0)) {
          await withTenant(auth.tenantId, client => invalidateArtifact(client, auth.tenantId, auth.userId, id));
        }
        throw error;
      }
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.attachment(`${config.APP_SLUG}-${result.payload.report.toLowerCase()}.${result.payload.filters.format}`).send(artifact);
      return;
    }
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(result.job);
  } catch (error) {
    next(error);
  }
};
