import { metricsSnapshot } from '../../core/http/metrics.js';
import { workerLoopsHealth } from '../../shared/worker-lifecycle.js';
import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './operations.controller.js';

export const operationsRouter = Router();

// El centro de tareas no lleva permiso propio: cada grupo se filtra por el
// suyo dentro del servicio, así que un usuario sin ningún permiso relevante
// simplemente recibe una lista vacía.
operationsRouter.get('/operations/pending-work', controller.getPendingWork);
// Métricas del proceso (latencia por ruta, errores, pool, bucle de eventos,
// memoria). Solo para quien ya puede ver auditoría: describen el servicio,
// no datos de clientes.
operationsRouter.get('/operations/metrics', allowPermission('audit.view'), (_req, res) => {
  res.json({ ...metricsSnapshot(), workers: workerLoopsHealth() });
});

// «Mis tareas»: los expedientes concretos, no solo cuántos hay. Sin permiso
// propio por el mismo motivo: cada grupo se filtra por el suyo dentro del
// servicio y quien no pueda atender ninguno recibe una lista vacía.
operationsRouter.get('/operations/work-inbox', controller.getWorkInbox);

// Centro único de tareas: cartera, aprobaciones, Caja y agenda en una lista.
// Sin permiso propio: cada fuente se filtra por el suyo dentro del servicio.
// Completar una tarea de agenda usa su endpoint canónico de más abajo.
operationsRouter.get('/operations/tasks', controller.getTasks);
operationsRouter.get('/operations/tasks/summary', controller.getTasksSummary);
operationsRouter.get('/operations/agenda', allowPermission('agenda.view'), controller.getAgenda);
operationsRouter.get('/operations/agenda/assignees', allowPermission('agenda.assign'), controller.getAgendaAssignees);
operationsRouter.get('/operations/agenda/tasks/:taskId', allowPermission('agenda.view'), controller.getAgendaTask);
operationsRouter.post('/operations/agenda/tasks', allowPermission('agenda.create'), controller.postAgendaTask);
operationsRouter.patch('/operations/agenda/tasks/:taskId', allowPermission('agenda.edit'), controller.patchAgendaTask);
operationsRouter.post('/operations/agenda/tasks/:taskId/complete', allowPermission('agenda.complete'), controller.postAgendaTaskComplete);
operationsRouter.post('/operations/agenda/tasks/:taskId/reschedule', allowPermission('agenda.edit'), controller.postAgendaTaskReschedule);

// Centro agregado, solo lectura. Cada grupo se filtra por su permiso real;
// las decisiones siguen en endpoints canónicos de cada dominio.
operationsRouter.get('/operations/approvals', controller.getApprovals);
operationsRouter.get('/operations/approvals/:kind/:id', controller.getApproval);

// Catálogo agregado. Cada fuente conserva permiso, alcance y endpoint canónico.
operationsRouter.get('/operations/documents', controller.getDocumentCenter);

operationsRouter.get(
  '/operations/jobs',
  allowPermission('organization.view'),
  controller.getJobs
);
operationsRouter.post(
  '/operations/jobs/:jobId/cancel',
  allowPermission('organization.manage'),
  controller.postJobCancel
);
operationsRouter.get(
  '/operations/alerts',
  allowPermission('organization.view'),
  controller.getAlerts
);
operationsRouter.post(
  '/operations/alerts/:alertId/decision',
  allowPermission('organization.manage'),
  controller.postAlertDecision
);
