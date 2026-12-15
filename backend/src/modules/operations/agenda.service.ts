import type { PoolClient } from 'pg';
import type { Request } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf, assignedPortfolioOnly, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { assertAuthorizedBranch, branchContextOf, operationalBranchId } from '../branches/branch-access.service.js';
import { operationalDate } from '../cash/cash.repository.js';
import { operationsRepository } from './operations.repository.js';
import * as agenda from './agenda.repository.js';
import {
  agendaQuerySchema,
  agendaTaskCreateSchema,
  agendaTaskRescheduleSchema,
  agendaTaskUpdateSchema
} from './operations.schemas.js';

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

function can(req: Request, permission: string): boolean {
  const auth = authOf(req);
  return auth.isTenantOwner === true || hasPermission(auth, permission);
}

function addDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function range(view: 'TODAY' | 'WEEK' | 'MONTH' | 'PENDING', anchor: string) {
  if (view === 'PENDING') return { startDate: '1900-01-01', endDate: anchor, pending: true };
  if (view === 'TODAY') return { startDate: anchor, endDate: anchor, pending: false };
  const date = new Date(`${anchor}T00:00:00Z`);
  if (view === 'WEEK') {
    const mondayOffset = (date.getUTCDay() + 6) % 7;
    const startDate = addDays(anchor, -mondayOffset);
    return { startDate, endDate: addDays(startDate, 6), pending: false };
  }
  const startDate = `${anchor.slice(0, 7)}-01`;
  const next = new Date(`${startDate}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  next.setUTCDate(0);
  return { startDate, endDate: next.toISOString().slice(0, 10), pending: false };
}

async function validateRelations(
  client: PoolClient,
  req: Request,
  data: Record<string, unknown>,
  existing?: Record<string, unknown>
) {
  const auth = authOf(req);
  const clientId = data.clientId === undefined ? existing?.clientId : data.clientId;
  const loanId = data.loanId === undefined ? existing?.loanId : data.loanId;
  const applicationId = data.applicationId === undefined ? existing?.applicationId : data.applicationId;
  const employeeId = data.employeeId === undefined ? existing?.employeeId : data.employeeId;
  const branchId = data.branchId === undefined ? existing?.branchId : data.branchId;
  const assigneeId = data.assignedToUserId === undefined
    ? existing?.assignedToUserId : data.assignedToUserId;

  if (branchId) assertAuthorizedBranch(req, String(branchId));
  if (assigneeId) {
    const member = await client.query(
      `SELECT 1 FROM memberships WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`,
      [auth.tenantId, assigneeId]
    );
    if (!member.rowCount) throw controlled(422, 'INVALID_ASSIGNEE', 'El usuario asignado no pertenece a la empresa.');
  }
  if (!can(req, 'agenda.assign') && assigneeId !== auth.userId) {
    throw controlled(403, 'AGENDA_ASSIGN_FORBIDDEN', 'No puedes asignar tareas a otro usuario.');
  }
  if (employeeId) {
    const employee = await client.query('SELECT 1 FROM employees WHERE tenant_id = $1 AND id = $2', [auth.tenantId, employeeId]);
    if (!employee.rowCount) throw controlled(422, 'INVALID_EMPLOYEE', 'El empleado relacionado no existe.');
  }
  if (clientId) {
    const customer = await client.query(
      `SELECT 1 FROM clients WHERE tenant_id = $1 AND id = $2
       AND ($3::boolean = false OR assigned_to = $4)`,
      [auth.tenantId, clientId, assignedPortfolioOnly(req), auth.userId]
    );
    if (!customer.rowCount) throw controlled(404, 'CLIENT_NOT_FOUND', 'El cliente no existe o no está en tu alcance.');
  }
  for (const [field, value] of [['loanId', loanId], ['applicationId', applicationId]] as const) {
    if (!value) continue;
    const loan = await client.query<{ clientId: string }>(
      `SELECT client_id AS "clientId" FROM loans WHERE tenant_id = $1 AND id = $2
       AND ($3::boolean = false OR assigned_to = $4)`,
      [auth.tenantId, value, assignedPortfolioOnly(req), auth.userId]
    );
    if (!loan.rowCount) throw controlled(404, 'LOAN_NOT_FOUND', 'El préstamo o solicitud no existe o no está en tu alcance.');
    if (clientId && loan.rows[0]!.clientId !== clientId) {
      throw controlled(422, 'RELATION_MISMATCH', `${field} no pertenece al cliente seleccionado.`);
    }
  }
}

function assertTaskControl(req: Request, task: Record<string, unknown>) {
  const auth = authOf(req);
  if (!can(req, 'agenda.assign')
      && task.assignedToUserId !== auth.userId
      && task.createdBy !== auth.userId) {
    throw controlled(403, 'AGENDA_TASK_FORBIDDEN', 'No puedes modificar esta tarea.');
  }
  if (task.status !== 'PENDING') {
    throw controlled(409, 'AGENDA_TASK_CLOSED', 'La tarea ya no está pendiente.');
  }
}

function assertTaskVisible(req: Request, task: Record<string, unknown>) {
  const auth = authOf(req);
  if (assignedPortfolioOnly(req) && task.assignedToUserId !== auth.userId) {
    throw controlled(404, 'AGENDA_TASK_NOT_FOUND', 'La tarea no existe.');
  }
}

export async function listAgenda(req: Request) {
  const auth = authOf(req);
  const query = agendaQuerySchema.parse(req.query);
  if (query.branchId) assertAuthorizedBranch(req, query.branchId);
  const context = branchContextOf(req);
  return operationsRepository.withTenant(auth.tenantId, async (client) => {
    const today = await operationalDate(client, auth.tenantId);
    const dates = range(query.view, query.anchorDate ?? today);
    const scope: agenda.AgendaRange = {
      tenantId: auth.tenantId,
      branchId: query.branchId ?? context.branchId ?? null,
      allowedBranchIds: context.canViewAll ? [] : context.allowedBranchIds,
      userId: auth.userId,
      ...dates,
      mine: query.mine || assignedPortfolioOnly(req),
      limit: query.limit
    };
    const loaders: Promise<Record<string, unknown>[]>[] = [agenda.tasks(client, scope)];
    if (can(req, 'collections.view')) {
      loaders.push(agenda.installments(client, scope), agenda.promises(client, scope), agenda.collectionEvents(client, scope));
    }
    if (can(req, 'loans.approve')) loaders.push(agenda.pendingApplications(client, scope));
    const items = (await Promise.all(loaders)).flat().map((item) => {
      if (item.source !== 'TASK') return item;
      const own = item.assignedToUserId === auth.userId || item.createdBy === auth.userId;
      return {
        ...item,
        editable: can(req, 'agenda.edit') && (can(req, 'agenda.assign') || own),
        completable: item.status === 'PENDING' && can(req, 'agenda.complete')
          && (can(req, 'agenda.assign') || own)
      };
    }).sort((left, right) =>
      String(left.localDate ?? left.startsAt).localeCompare(String(right.localDate ?? right.startsAt))
      || String(left.priority).localeCompare(String(right.priority))
    ).slice(0, query.limit);
    return {
      operationalDate: today,
      view: query.view,
      anchorDate: query.anchorDate ?? today,
      range: dates,
      items,
      total: items.length,
      truncated: items.length >= query.limit
    };
  });
}

export async function createTask(req: Request) {
  const auth = authOf(req);
  const data = agendaTaskCreateSchema.parse(req.body);
  return operationsRepository.withTenant(auth.tenantId, async (client) => {
    const branchId = data.branchId ?? operationalBranchId(req);
    const normalized = { ...data, branchId, assignedToUserId: data.assignedToUserId ?? auth.userId };
    await validateRelations(client, req, normalized);
    const id = await agenda.createTask(client, { ...normalized, tenantId: auth.tenantId, createdBy: auth.userId });
    await audit(client, auth.tenantId, auth.userId, 'AGENDA_TASK_CREATED', 'agenda-task', id, { branchId, taskType: data.taskType });
    return agenda.taskById(client, auth.tenantId, id);
  });
}

export async function getTask(req: Request) {
  const auth = authOf(req);
  const taskId = uuid.parse(req.params.taskId);
  return operationsRepository.withTenant(auth.tenantId, async (client) => {
    const task = await agenda.taskById(client, auth.tenantId, taskId);
    if (!task) throw controlled(404, 'AGENDA_TASK_NOT_FOUND', 'La tarea no existe.');
    assertAuthorizedBranch(req, String(task.branchId));
    assertTaskVisible(req, task);
    return task;
  });
}

export async function updateTask(req: Request) {
  const auth = authOf(req);
  const taskId = uuid.parse(req.params.taskId);
  const data = agendaTaskUpdateSchema.parse(req.body);
  return operationsRepository.withTenant(auth.tenantId, async (client) => {
    const current = await agenda.taskById(client, auth.tenantId, taskId, true);
    if (!current) throw controlled(404, 'AGENDA_TASK_NOT_FOUND', 'La tarea no existe.');
    assertAuthorizedBranch(req, String(current.branchId));
    assertTaskVisible(req, current);
    assertTaskControl(req, current);
    await validateRelations(client, req, data, current);
    const updated = await agenda.updateTask(client, auth.tenantId, taskId, data);
    await audit(client, auth.tenantId, auth.userId, 'AGENDA_TASK_UPDATED', 'agenda-task', taskId, { branchId: updated?.branchId });
    return updated;
  });
}

export async function completeTask(req: Request) {
  const auth = authOf(req);
  const taskId = uuid.parse(req.params.taskId);
  return operationsRepository.withTenant(auth.tenantId, async (client) => {
    const current = await agenda.taskById(client, auth.tenantId, taskId, true);
    if (!current) throw controlled(404, 'AGENDA_TASK_NOT_FOUND', 'La tarea no existe.');
    assertAuthorizedBranch(req, String(current.branchId));
    assertTaskVisible(req, current);
    assertTaskControl(req, current);
    const completed = await agenda.completeTask(client, auth.tenantId, taskId, auth.userId);
    await audit(client, auth.tenantId, auth.userId, 'AGENDA_TASK_COMPLETED', 'agenda-task', taskId, { branchId: completed?.branchId });
    return completed;
  });
}

export async function rescheduleTask(req: Request) {
  const auth = authOf(req);
  const taskId = uuid.parse(req.params.taskId);
  const data = agendaTaskRescheduleSchema.parse(req.body);
  return operationsRepository.withTenant(auth.tenantId, async (client) => {
    const current = await agenda.taskById(client, auth.tenantId, taskId, true);
    if (!current) throw controlled(404, 'AGENDA_TASK_NOT_FOUND', 'La tarea no existe.');
    assertAuthorizedBranch(req, String(current.branchId));
    assertTaskVisible(req, current);
    assertTaskControl(req, current);
    const updated = await agenda.updateTask(client, auth.tenantId, taskId, data);
    await audit(client, auth.tenantId, auth.userId, 'AGENDA_TASK_RESCHEDULED', 'agenda-task', taskId, { branchId: updated?.branchId, scheduledFor: data.scheduledFor });
    return updated;
  });
}

export async function listAssignees(req: Request) {
  const auth = authOf(req);
  return operationsRepository.withTenant(auth.tenantId, (client) => agenda.assignees(client, auth.tenantId));
}
