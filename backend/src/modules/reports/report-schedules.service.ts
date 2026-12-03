import type { Request, RequestHandler, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { config } from '../../core/config/environment.js';
import { withTenant } from '../../core/database/database.js';
import { grantsPermission } from '../../core/security/permissions.js';
import { authOf, dateText } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { enqueueJob } from '../operations/operations.repository.js';
import { operationalContext } from './reports.repository.js';
import { DETAILED_REPORT_FORMATS, REPORT_BY_CODE, type DetailedReportFormat, type ReportCode } from './report-catalog.js';
import { availableExportSlots, lockReportExports, notifyReport, reportExportsEnabled } from './report-jobs.service.js';
import { detailedReportExportQuerySchema, reportCodeParamSchema, reportPeriod } from './reports.schemas.js';
import { canExportReport, reportIsAvailable } from './reports.service.js';
import { scheduleBranchLimit, scheduleBranches, scheduleIds } from './report-schedule-selection.js';
import {
  assertScheduleDistribution, scheduleDenied, scheduledBranchIdentities, scheduledIdentity, scheduleRecipientSchema, SCHEDULABLE_REPORTS,
  type ScheduleRecipient
} from './report-schedule-access.js';

const uuid = z.string().uuid();
const frequencies = ['DAILY', 'WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUAL'] as const;
const proposal = z.object({
  report: reportCodeParamSchema.shape.reportCode,
  recipientIds: z.array(uuid).min(1).max(5).refine(values => new Set(values).size === values.length),
  formats: z.array(z.enum(DETAILED_REPORT_FORMATS)).min(1).max(3).refine(values => new Set(values).size === values.length),
  frequency: z.enum(frequencies),
  startsOn: dateText,
  localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timezone: z.string().min(1).max(100),
  filters: z.record(z.string(), z.unknown())
}).strict();
const singleProposal = proposal.extend({ branchId: uuid });
const batchProposal = proposal.extend({ branchIds: scheduleBranches.refine(ids => ids.length >= 2) });
const scopeFields = z.object({ branchId: uuid.optional(), branchIds: z.string().max(36 * scheduleBranchLimit + scheduleBranchLimit - 1).optional() });
type ScheduleStatus = 'ACTIVE' | 'SUSPENDED' | 'CANCELED';
type Schedule = {
  id: string;
  ownerId: string;
  ownerMembership: string;
  ownerScope: string;
  branchId: string;
  report: ReportCode;
  filters: Record<string, unknown>;
  recipients: ScheduleRecipient[];
  formats: DetailedReportFormat[];
  frequency: typeof frequencies[number];
  startsOn: string;
  localTime: string;
  timezone: string;
  status: ScheduleStatus;
  nextAt: Date | null;
};
const scheduleFields = `id, owner_id AS "ownerId", owner_membership_id AS "ownerMembership",
  owner_scope AS "ownerScope", branch_id AS "branchId", report, filters, recipients, formats,
  frequency, starts_on::text AS "startsOn", to_char(local_time,'HH24:MI') AS "localTime",
  timezone,status,next_at AS "nextAt"`;

const problem = (status: number, code: string, message: string) => ({ status, code, message });
const missing = () => problem(404, 'REPORT_SCHEDULE_NOT_FOUND', 'No se encontró la programación en este contexto.');
const scopeError = () => problem(409, 'REPORT_SCHEDULE_INACTIVE', 'La programación debe estar activa para ejecutarse.');
const idempotencyConflict = () => problem(409, 'REPORT_SCHEDULE_IDEMPOTENCY', 'Esta solicitud ya fue utilizada.');
const invalid = (error: unknown) => [403, 404].includes((error as { status?: number }).status ?? 0);

async function installed(client: PoolClient): Promise<boolean> {
  const result = await client.query<{ installed: boolean }>(
    "SELECT to_regprocedure('public.next_report_schedule_223(date,time,text,text,timestamptz)') IS NOT NULL AS installed");
  return result.rows[0]!.installed;
}

function endpoint(fn: (req: Request, res: Response, client: PoolClient) => Promise<unknown>): RequestHandler {
  return async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'private, no-store');
      const result = await withTenant(authOf(req).tenantId, async client => {
        reportExportsEnabled();
        if (!await installed(client)) throw problem(503, 'REPORT_SCHEDULE_UNAVAILABLE',
          'La programación de reportes todavía no está disponible en esta instalación.');
        return fn(req, res, client);
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  };
}

function scopedBranches(req: Request) {
  const branch = branchContextOf(req);
  return branch.branchId ? [branch.branchId] : branch.allowedBranchIds;
}

async function visibleScheduleReports(req: Request, client: PoolClient) {
  const actor = authOf(req);
  const { cashModuleEnabled } = await operationalContext(client, actor.tenantId);
  return [...SCHEDULABLE_REPORTS].filter(code => {
    const definition = REPORT_BY_CODE.get(code)!;
    return reportIsAvailable(actor, definition, cashModuleEnabled === true) && canExportReport(actor, definition);
  });
}

async function getOwned(client: PoolClient, req: Request) {
  const auth = authOf(req);
  const result = await client.query<Schedule>(`SELECT ${scheduleFields} FROM report_schedules
    WHERE tenant_id=$1 AND id=$2 AND owner_id=$3 AND owner_membership_id=$4
      AND branch_id=ANY($5::uuid[]) FOR UPDATE`,
  [auth.tenantId, uuid.parse(req.params.scheduleId), auth.userId, auth.membershipId, scopedBranches(req)]);
  if (!result.rows[0]) throw missing();
  return result.rows[0];
}

function publicSchedule(schedule: Schedule) {
  const { ownerId, ownerMembership, ownerScope, recipients, filters, ...data } = schedule;
  return { ...data, recipientCount: recipients.length };
}

async function memberCandidates(client: PoolClient, tenant: string, actor: string, ids: string[] | null, search: string | null) {
  return (await client.query<{ userId: string; membership: string; name: string }>(
    `SELECT u.id AS "userId", m.id AS membership, u.name FROM memberships m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=$1 AND m.is_active AND u.is_active
        AND (($2::uuid[] IS NOT NULL AND u.id=ANY($2)) OR
          ($2::uuid[] IS NULL AND ($3::text IS NULL OR strpos(lower(u.name),lower($3)) > 0 OR u.id=$4)))
      ORDER BY (u.id=$4) DESC,u.name,u.id LIMIT 51`, [tenant, ids, search, actor])).rows;
}

export const scheduleOptions = endpoint(async (req, _res, client) => {
  const auth = authOf(req);
  const { branchId, branchIds, report, search } = scopeFields.extend({
    report: reportCodeParamSchema.shape.reportCode.optional(),
    search: z.string().trim().max(100).optional()
  }).strict().parse(req.query);
  if (branchId && branchIds !== undefined) {
    throw problem(400, 'REPORT_SCHEDULE_BRANCHES', 'Usa un solo selector de sucursales.');
  }
  const reports = await visibleScheduleReports(req, client);
  const selection = branchIds === undefined ? (branchId ? [branchId] : []) : scheduleBranches.parse(branchIds.split(','));
  if (!selection.length || !report) return { reports, recipients: [] };
  if (selection.some(id => !scopedBranches(req).includes(id))) throw scheduleDenied();
  const [owner] = await scheduledBranchIdentities(client, auth.tenantId, auth.userId, auth.membershipId, selection, report, false);
  const canLookUp = Boolean(search && search.length >= 2 && grantsPermission(owner!.identity.permissions, 'users.view'));
  const members = await memberCandidates(client, auth.tenantId, auth.userId, canLookUp ? null : [auth.userId], search ?? null);
  const recipients: { id: string; name: string }[] = [];
  for (const person of members.slice(0, 50)) {
    try {
      if (person.userId !== auth.userId) {
        const [access] = await scheduledBranchIdentities(client, auth.tenantId, person.userId, person.membership, selection, report, false);
        assertScheduleDistribution(owner!.identity, access!.identity);
      }
      recipients.push({ id: person.userId, name: person.name });
    } catch (error) {
      if (!invalid(error)) throw error;
    }
  }
  return { reports, recipients };
});

async function createSchedules(req: Request, client: PoolClient, input: z.infer<typeof proposal>, branchIds: string[]) {
  const auth = authOf(req);
  const key = uuid.parse(req.get('Idempotency-Key')).toLowerCase();
  const selection = scheduleIds(key, scheduleBranches.parse(branchIds));
  const branches = selection.map(item => item.branchId);
  if (branches.some(id => !scopedBranches(req).includes(id))) throw scheduleDenied();
  const { rows: [zone] } = await client.query<{ valid: boolean }>(
    'SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name=$1) AS valid', [input.timezone]);
  if (!zone?.valid || !/^(?:UTC|[A-Za-z_]+\/[A-Za-z_0-9+\-/]+)$/.test(input.timezone)) {
    throw problem(400, 'REPORT_SCHEDULE_TIMEZONE', 'Elige una zona horaria IANA válida.');
  }
  const owners = await scheduledBranchIdentities(client, auth.tenantId, auth.userId, auth.membershipId, branches, input.report, true);
  const owner = owners[0]!;
  const filters = detailedReportExportQuerySchema.parse({ ...input.filters, branchId: branches[0], format: input.formats[0] });
  const operationalDate = (await operationalContext(client, auth.tenantId)).operationalDate;
  if (filters.from && !filters.to && filters.from > operationalDate) {
    throw problem(400, 'REPORT_SCHEDULE_FILTERS', 'Indica una fecha final si la fecha inicial es posterior a la fecha operativa.');
  }
  const definition = owner.definition;
  if ((filters.status && !definition.statusFilter?.values.includes(filters.status))
    || (filters.productId && !definition.supportsProduct) || (filters.userId && !definition.supportsUser)
    || (filters.partyType && !definition.supportsPartyType) || (filters.search && definition.supportsSearch === false)
    || (filters.clientId && (definition.supportsClient === false || !grantsPermission(owner.identity.permissions, 'clients.view')))
    || ((filters.from || filters.to) && !definition.supportsDateRange)
    || Boolean(filters.sortDirection && !filters.sortBy)
    || (filters.sortBy && !definition.columns.some(column => column.key === filters.sortBy && column.sortable))
    || (filters.columns && (new Set(filters.columns.split(',')).size !== filters.columns.split(',').length
      || filters.columns.split(',').some(key => !definition.columns.some(column => column.key === key))))) {
    throw problem(400, 'REPORT_SCHEDULE_FILTERS', 'Uno o más filtros no están disponibles para este reporte.');
  }
  const members = await memberCandidates(client, auth.tenantId, auth.userId, input.recipientIds, null);
  if (members.length !== input.recipientIds.length) throw scheduleDenied();
  const recipientsByBranch: ScheduleRecipient[][] = branches.map(() => []);
  for (const person of members) {
    const access = person.userId === auth.userId ? owners
      : await scheduledBranchIdentities(client, auth.tenantId, person.userId, person.membership, branches, input.report, false);
    assertScheduleDistribution(owner.identity, access[0]!.identity);
    if (filters.clientId && !grantsPermission(access[0]!.identity.permissions, 'clients.view')) throw scheduleDenied();
    access.forEach((item, index) => recipientsByBranch[index]!.push({
      userId: person.userId, membership: person.membership, scope: item.scope
    }));
  }

  await lockReportExports(client, auth.tenantId);
  const previous = await client.query<Schedule>(`SELECT ${scheduleFields} FROM report_schedules
    WHERE tenant_id=$1 AND id=ANY($2::uuid[])`, [auth.tenantId, selection.map(item => item.id)]);
  if (previous.rowCount && previous.rowCount !== selection.length) throw idempotencyConflict();
  if (!previous.rowCount) {
    const total = await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM report_schedules
      WHERE tenant_id=$1 AND status<>'CANCELED'`, [auth.tenantId]);
    if (total.rows[0]!.total + selection.length > scheduleBranchLimit) {
      throw problem(429, 'REPORT_SCHEDULE_LIMIT', 'Se alcanzó el límite de programaciones vigentes.');
    }
  }
  const items: ReturnType<typeof publicSchedule>[] = [];
  for (const [index, { id, branchId }] of selection.entries()) {
    const parameters = [auth.tenantId, id, auth.userId, auth.membershipId, branchId, input.report,
      JSON.stringify({ ...filters, branchId }), JSON.stringify(recipientsByBranch[index]), input.formats,
      input.frequency, input.timezone, input.startsOn, input.localTime, owners[index]!.scope];
    if (previous.rowCount) {
      const result = await client.query<Schedule>(`SELECT ${scheduleFields} FROM report_schedules WHERE tenant_id=$1 AND id=$2
        AND owner_id=$3 AND owner_membership_id=$4 AND branch_id=$5 AND report=$6 AND filters=$7::jsonb
        AND recipients=$8::jsonb AND formats=$9 AND frequency=$10 AND timezone=$11 AND starts_on=$12 AND local_time=$13
        AND owner_scope=$14`, parameters);
      if (!result.rows[0]) throw idempotencyConflict();
      items.push(publicSchedule(result.rows[0]));
      continue;
    }
    const result = await client.query<Schedule>(`INSERT INTO report_schedules
      (tenant_id,id,owner_id,owner_membership_id,branch_id,report,filters,recipients,formats,frequency,timezone,
       starts_on,local_time,owner_scope,next_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,
        next_report_schedule_223($12,$13,$11,$10,clock_timestamp()))
      ON CONFLICT (tenant_id,id) DO NOTHING
      RETURNING ${scheduleFields}`, parameters);
    if (!result.rows[0]) throw idempotencyConflict();
    await audit(client, auth.tenantId, auth.userId, 'REPORT_SCHEDULE_CREATED', 'report-schedule', id,
      { branchId, report: input.report, recipientIds: input.recipientIds, formats: input.formats,
        ...(selection.length > 1 ? { batchId: key } : {}) });
    items.push(publicSchedule(result.rows[0]));
  }
  return items;
}

export const createSchedule = endpoint(async (req, _res, client) => {
  const input = singleProposal.parse(req.body);
  return (await createSchedules(req, client, input, [input.branchId]))[0];
});

export const createScheduleBatch = endpoint(async (req, _res, client) => {
  const input = batchProposal.parse(req.body);
  return { items: await createSchedules(req, client, input, input.branchIds) };
});

export const listSchedules = endpoint(async (req, _res, client) => {
  const auth = authOf(req);
  const { offset } = pageSchema.parse(req.query);
  const reports = await visibleScheduleReports(req, client);
  const result = await client.query<Schedule>(`SELECT ${scheduleFields} FROM report_schedules
    WHERE tenant_id=$1 AND owner_id=$2 AND owner_membership_id=$3 AND branch_id=ANY($4::uuid[])
      AND report=ANY($6::text[])
    ORDER BY created_at DESC,id DESC LIMIT 26 OFFSET $5`,
  [auth.tenantId, auth.userId, auth.membershipId, scopedBranches(req), offset, reports]);
  return { items: result.rows.slice(0, 25).map(publicSchedule), hasMore: result.rows.length > 25 };
});

const pageSchema = z.object({ offset: z.coerce.number().int().min(0).max(25_000).default(0) }).strict();

export const scheduleHistory = endpoint(async (req, _res, client) => {
  const auth = authOf(req);
  const { offset } = pageSchema.parse(req.query);
  const id = req.params.scheduleId ? uuid.parse(req.params.scheduleId) : null;
  const reports = await visibleScheduleReports(req, client);
  if (id && !reports.includes((await getOwned(client, req)).report)) throw missing();
  const rows = await client.query(`SELECT d.id,d.run_key AS "runKey",d.due_at AS "dueAt",d.format,s.report,s.branch_id AS "branchId",
      CASE WHEN j.status='SUCCEEDED' AND j.last_error IS NOT NULL THEN 'WITHDRAWN'
      WHEN j.status='SUCCEEDED' AND (j.result IS NULL OR
        j.created_at + make_interval(mins=>$6::int)<=clock_timestamp()) THEN 'EXPIRED'
      ELSE COALESCE(j.status,CASE WHEN d.status='QUEUED' THEN 'EXPIRED' ELSE d.status END) END AS status,
      CASE WHEN d.recipient_id=$2 AND d.recipient_membership_id=$3 AND s.status<>'CANCELED'
        AND j.status='SUCCEEDED' AND j.result IS NOT NULL
        AND j.created_at + make_interval(mins=>$6::int)>clock_timestamp() THEN j.id END AS "downloadId"
    FROM report_schedule_deliveries d JOIN report_schedules s ON (s.tenant_id,s.id)=(d.tenant_id,d.schedule_id)
    LEFT JOIN background_jobs j ON j.tenant_id=d.tenant_id AND j.id=d.job_id
    WHERE d.tenant_id=$1 AND s.branch_id=ANY($4::uuid[]) AND s.report=ANY($8::text[])
      AND CASE WHEN $5::uuid IS NULL THEN d.recipient_id=$2 AND d.recipient_membership_id=$3
        ELSE d.schedule_id=$5 AND s.owner_id=$2 AND s.owner_membership_id=$3 END
    ORDER BY d.due_at DESC,d.id DESC LIMIT 26 OFFSET $7`,
  [auth.tenantId, auth.userId, auth.membershipId, scopedBranches(req), id, config.REPORT_EXPORT_TTL_MINUTES, offset, reports]);
  const allowed = new Map<string, boolean>();
  const items = [];
  for (const row of rows.rows.slice(0, 25)) {
    const key = row.report + ':' + row.branchId;
    if (!allowed.has(key)) {
      try {
        await scheduledIdentity(client, auth.tenantId, auth.userId, auth.membershipId, row.branchId, row.report, true);
        allowed.set(key, true);
      } catch (error) {
        if (!invalid(error)) throw error;
        allowed.set(key, false);
      }
    }
    if (allowed.get(key)) items.push(row);
  }
  return { items, hasMore: rows.rows.length > 25 };
});

async function assertOwnerScope(client: PoolClient, tenant: string, schedule: Schedule) {
  const owner = await scheduledIdentity(client, tenant, schedule.ownerId, schedule.ownerMembership,
    schedule.branchId, schedule.report, true);
  if (owner.scope !== schedule.ownerScope) throw scheduleDenied();
  return owner;
}

async function recordRun(client: PoolClient, tenant: string, schedule: Schedule, runKey: string, dueAt: Date) {
  const recipients = z.array(scheduleRecipientSchema).min(1).max(5).parse(schedule.recipients);
  const data = recipients.flatMap(recipient => schedule.formats.map(format => ({ ...recipient, format })));
  const operationalDate = (await operationalContext(client, tenant)).operationalDate;
  const filters = detailedReportExportQuerySchema.parse(schedule.filters);
  const { from, to } = reportPeriod(filters, operationalDate);
  const inserted = await client.query(`INSERT INTO report_schedule_deliveries
    (tenant_id,schedule_id,run_key,due_at,filter_from,filter_to,recipient_id,recipient_membership_id,recipient_scope,format)
    SELECT $1,$2,$3,$4,$5,$6,id,membership,scope,format
      FROM jsonb_to_recordset($7::jsonb) AS x(id uuid,membership uuid,scope text,format text)
    ON CONFLICT (tenant_id,schedule_id,run_key,recipient_id,format) DO NOTHING`,
  [tenant, schedule.id, runKey, dueAt, from, to, JSON.stringify(data.map(item => ({ ...item, id: item.userId })))]);
  if (inserted.rowCount) await audit(client, tenant, schedule.ownerId, 'REPORT_SCHEDULE_RUN_REQUESTED', 'report-schedule', schedule.id,
    { runKey, branchId: schedule.branchId, dueAt, deliveries: inserted.rowCount });
}

export const runSchedule = endpoint(async (req, _res, client) => {
  const auth = authOf(req);
  const key = uuid.parse(req.get('Idempotency-Key'));
  await lockReportExports(client, auth.tenantId);
  const schedule = await getOwned(client, req);
  if (schedule.status !== 'ACTIVE') throw scopeError();
  await assertOwnerScope(client, auth.tenantId, schedule);
  const runKey = `manual:${key}`;
  const result = await client.query<{ repeated: boolean; pastLimit: boolean }>(
    `SELECT bool_or(run_key=$3) AS repeated,
      count(DISTINCT run_key) FILTER (WHERE run_key LIKE 'manual:%' AND due_at>clock_timestamp()-interval '1 hour') >= 2 AS "pastLimit"
     FROM report_schedule_deliveries WHERE tenant_id=$1 AND schedule_id=$2`, [auth.tenantId, schedule.id, runKey]);
  if (!result.rows[0]?.repeated && result.rows[0]?.pastLimit) {
    throw problem(429, 'REPORT_SCHEDULE_RUN_LIMIT', 'Ya se solicitaron dos ejecuciones manuales para esta programación en la última hora.');
  }
  if (!result.rows[0]?.repeated) {
    if (await waitingCount(client, auth.tenantId) + schedule.recipients.length * schedule.formats.length > 300) {
      throw problem(429, 'REPORT_SCHEDULE_QUEUE_LIMIT', 'La cola de la institución está llena. Intenta más tarde.');
    }
    await recordRun(client, auth.tenantId, schedule, runKey, new Date());
  }
  return { runKey };
});

export const changeSchedule = endpoint(async (req, _res, client) => {
  const auth = authOf(req);
  const { status } = z.object({ status: z.enum(['ACTIVE','SUSPENDED','CANCELED']) }).strict().parse(req.body);
  const schedule = await getOwned(client, req);
  if (status === schedule.status) return publicSchedule(schedule);
  if (schedule.status === 'CANCELED') throw scopeError();
  if (status === 'ACTIVE') await assertOwnerScope(client, auth.tenantId, schedule);
  const result = await client.query<Schedule>(`UPDATE report_schedules SET status=$3,next_at=CASE WHEN $3='ACTIVE'
     THEN next_report_schedule_223(starts_on,local_time,timezone,frequency,clock_timestamp()) END
    WHERE tenant_id=$1 AND id=$2 RETURNING ${scheduleFields}`, [auth.tenantId, schedule.id, status]);
  if (status === 'CANCELED') {
    const waiting = await client.query<{ id: string; recipient: string }>(
      `UPDATE report_schedule_deliveries SET status='CANCELED' WHERE tenant_id=$1 AND schedule_id=$2 AND status='WAITING'
       RETURNING id,recipient_id AS recipient`, [auth.tenantId, schedule.id]);
    for (const file of waiting.rows) await notifyReport(client, auth.tenantId, file.id, file.recipient, 'CANCELED', true);
    const jobs = await client.query<{ id: string; recipient: string }>(
      `UPDATE background_jobs j
        SET status=CASE WHEN j.status='SUCCEEDED' THEN j.status ELSE 'CANCELED' END,
          result=NULL,finished_at=COALESCE(j.finished_at,clock_timestamp()),
          last_error=CASE WHEN j.status='SUCCEEDED' THEN 'Archivo retirado al cancelar la programación.' END
        FROM report_schedule_deliveries d WHERE j.tenant_id=d.tenant_id AND j.id=d.job_id
          AND d.tenant_id=$1 AND d.schedule_id=$2 AND (j.status IN ('PENDING','RUNNING')
            OR (j.status='SUCCEEDED' AND j.result IS NOT NULL
              AND j.created_at+make_interval(mins=>$3::int)>clock_timestamp()))
        RETURNING j.id,d.recipient_id AS recipient`, [auth.tenantId, schedule.id, config.REPORT_EXPORT_TTL_MINUTES]);
    for (const file of jobs.rows) await notifyReport(client, auth.tenantId, file.id, file.recipient, 'CANCELED', true);
    if (!waiting.rowCount && !jobs.rowCount) await notifyReport(client, auth.tenantId, schedule.id, auth.userId, 'CANCELED', true);
  }
  await audit(client, auth.tenantId, auth.userId, 'REPORT_SCHEDULE_STATUS_CHANGED', 'report-schedule', schedule.id,
    { branchId: schedule.branchId, from: schedule.status, status });
  return publicSchedule(result.rows[0]!);
});

async function waitingCount(client: PoolClient, tenant: string) {
  const { rows: [result] } = await client.query<{ count: number }>(
    "SELECT count(*)::int FROM report_schedule_deliveries WHERE tenant_id=$1 AND status='WAITING'", [tenant]);
  return result!.count;
}

async function queueDueRuns(client: PoolClient, tenant: string) {
  const due = await client.query<Schedule>(`SELECT ${scheduleFields} FROM report_schedules
    WHERE tenant_id=$1 AND status='ACTIVE' AND next_at<=clock_timestamp()
    ORDER BY next_at,id LIMIT 4 FOR UPDATE SKIP LOCKED`, [tenant]);
  if (!due.rowCount) return;
  let available = 300 - await waitingCount(client, tenant);
  for (const schedule of due.rows) {
    const needed = schedule.recipients.length * schedule.formats.length;
    if (available < needed) break;
    available -= needed;
    const slot = schedule.nextAt!;
    await recordRun(client, tenant, schedule, `period:${slot.toISOString()}`, slot);
    await client.query(`UPDATE report_schedules SET next_at=next_report_schedule_223(
      starts_on,local_time,timezone,frequency,clock_timestamp()) WHERE tenant_id=$1 AND id=$2`, [tenant, schedule.id]);
  }
}

export async function processReportSchedules(client: PoolClient, tenant: string) {
  if (!config.REPORT_EXPORT_ASYNC_ENABLED || !await installed(client)) return;
  await lockReportExports(client, tenant);
  await queueDueRuns(client, tenant);
  await client.query(`DELETE FROM report_schedule_deliveries
    WHERE id IN (SELECT id FROM report_schedule_deliveries WHERE tenant_id=$1 AND due_at<clock_timestamp()-interval '90 days'
      ORDER BY due_at LIMIT 100 FOR UPDATE SKIP LOCKED)`, [tenant]);
  const slots = await availableExportSlots(client, tenant);
  if (!slots) return;
  const pending = await client.query<{
    id: string; scheduleId: string; userId: string; membership: string; scope: string; format: DetailedReportFormat; expired: boolean; from: string; to: string;
  }>(`SELECT d.id,d.schedule_id AS "scheduleId",d.recipient_id AS "userId",d.recipient_membership_id AS membership,
       d.recipient_scope AS scope,d.format,d.filter_from::text AS "from",d.filter_to::text AS "to",d.due_at<clock_timestamp()-interval '7 days' AS expired
    FROM report_schedule_deliveries d JOIN report_schedules s ON (s.tenant_id,s.id)=(d.tenant_id,d.schedule_id)
    WHERE d.tenant_id=$1 AND d.status='WAITING' AND s.status<>'CANCELED'
    ORDER BY d.due_at,d.id LIMIT $2 FOR UPDATE OF s,d SKIP LOCKED`, [tenant, slots]);
  if (!pending.rowCount) return;
  for (const delivery of pending.rows) {
    const { rows: [schedule] } = await client.query<Schedule>(`SELECT ${scheduleFields} FROM report_schedules
      WHERE tenant_id=$1 AND id=$2`, [tenant, delivery.scheduleId]);
    if (!schedule) continue;
    try {
      if (delivery.expired) throw scheduleDenied();
      const owner = await assertOwnerScope(client, tenant, schedule);
      const recipient = await scheduledIdentity(client, tenant, delivery.userId, delivery.membership,
        schedule.branchId, schedule.report, true);
      assertScheduleDistribution(owner.identity, recipient.identity);
      if (recipient.scope !== delivery.scope) throw scheduleDenied();
    } catch (error) {
      if (!invalid(error)) throw error;
      await client.query("UPDATE report_schedule_deliveries SET status='FAILED' WHERE tenant_id=$1 AND id=$2", [tenant, delivery.id]);
      await audit(client, tenant, schedule.ownerId, 'REPORT_SCHEDULE_DELIVERY_DENIED', 'report-schedule', schedule.id,
        { branchId: schedule.branchId, deliveryId: delivery.id });
      await notifyReport(client, tenant, delivery.id, delivery.userId, 'FAILED', true);
      continue;
    }
    const filters = detailedReportExportQuerySchema.parse({ ...schedule.filters, format: delivery.format });
    const job = await enqueueJob(client, {
      tenantId: tenant, jobType: 'REPORT_EXPORT', requestedBy: delivery.userId,
      idempotencyKey: `scheduled-report:${delivery.id}`, maxAttempts: 2,
      payload: { delivery: delivery.id, branch: schedule.branchId, report: schedule.report,
        membership: delivery.membership, scope: delivery.scope,
        filters: { ...filters, from: delivery.from, to: delivery.to } }
    });
    await client.query("UPDATE report_schedule_deliveries SET status='QUEUED',job_id=$3 WHERE tenant_id=$1 AND id=$2",
      [tenant, delivery.id, job.id]);
    await audit(client, tenant, schedule.ownerId, 'REPORT_EXPORT_REQUESTED', 'background-job', job.id,
      { reportCode: schedule.report, branchId: schedule.branchId, deliveryId: delivery.id, format: delivery.format });
  }
}
