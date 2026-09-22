import type { RequestHandler } from 'express';
import * as service from './operations.service.js';
import * as tasks from './tasks.service.js';
import * as agenda from './agenda.service.js';
import * as approvals from './approvals.service.js';
import * as documents from './document-center.service.js';

export const getPendingWork: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.pendingWork(req));
  } catch (error) {
    next(error);
  }
};

export const getWorkInbox: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.workInbox(req));
  } catch (error) {
    next(error);
  }
};

export const getAgenda: RequestHandler = async (req, res, next) => {
  try { res.json(await agenda.listAgenda(req)); } catch (error) { next(error); }
};
export const getAgendaTask: RequestHandler = async (req, res, next) => {
  try { res.json(await agenda.getTask(req)); } catch (error) { next(error); }
};
export const postAgendaTask: RequestHandler = async (req, res, next) => {
  try { res.status(201).json(await agenda.createTask(req)); } catch (error) { next(error); }
};
export const patchAgendaTask: RequestHandler = async (req, res, next) => {
  try { res.json(await agenda.updateTask(req)); } catch (error) { next(error); }
};
export const postAgendaTaskComplete: RequestHandler = async (req, res, next) => {
  try { res.json(await agenda.completeTask(req)); } catch (error) { next(error); }
};
export const postAgendaTaskReschedule: RequestHandler = async (req, res, next) => {
  try { res.json(await agenda.rescheduleTask(req)); } catch (error) { next(error); }
};
export const getAgendaAssignees: RequestHandler = async (req, res, next) => {
  try { res.json({ items: await agenda.listAssignees(req) }); } catch (error) { next(error); }
};

export const getApprovals: RequestHandler = async (req, res, next) => {
  try { res.json(await approvals.listApprovals(req)); } catch (error) { next(error); }
};
export const getApproval: RequestHandler = async (req, res, next) => {
  try { res.json(await approvals.getApproval(req)); } catch (error) { next(error); }
};
export const getDocumentCenter: RequestHandler = async (req, res, next) => {
  try { res.json(await documents.listDocuments(req)); } catch (error) { next(error); }
};

export const getJobs: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.listJobs(req));
  } catch (error) {
    next(error);
  }
};

export const postJobCancel: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.cancelJob(req));
  } catch (error) {
    next(error);
  }
};

export const getAlerts: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.listAlerts(req));
  } catch (error) {
    next(error);
  }
};

export const postAlertDecision: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.decideAlert(req));
  } catch (error) {
    next(error);
  }
};

// «Mis tareas» unificado y su contador global.
export const getTasks: RequestHandler = (req, res, next) => {
  // El controlador lee la consulta; el servicio recibe filtros ya validados.
  let query: tasks.TasksQuery;
  try { query = tasks.parseTasksQuery(req.query); } catch (error) { next(error); return; }
  tasks.listTasks(req, query).then((data) => res.json(data)).catch(next);
};
export const getTasksSummary: RequestHandler = (req, res, next) =>
  tasks.tasksSummary(req).then((data) => res.json(data)).catch(next);
