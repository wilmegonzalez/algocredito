import express, { Router } from 'express';
import { config } from '../../core/config/environment.js';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './employees.controller.js';

export const employeesRouter = Router();

/*
 * Cada operación con su permiso, no uno solo para todo el módulo.
 *
 * Cambiar el salario exige `employees.salary.manage`, que es distinto de
 * editar la ficha: quien lleva el expediente de personal no mueve sueldos.
 *
 * El orden importa: las rutas con segmento fijo van antes que las que llevan
 * parámetro, o `:id` se comería `historial`.
 */
employeesRouter.get(
  '/employees',
  allowPermission('employees.view'),
  controller.getEmployees
);
employeesRouter.post(
  '/employees',
  allowPermission('employees.create'),
  controller.postEmployees
);
employeesRouter.get(
  '/employees/:id/history',
  allowPermission('employees.view'),
  controller.getEmployeeHistory
);
employeesRouter.put(
  '/employees/:id/salary',
  allowPermission('employees.salary.manage'),
  controller.putEmployeeSalary
);
employeesRouter.post(
  '/employees/:id/termination',
  allowPermission('employees.terminate'),
  controller.postEmployeeTermination
);
employeesRouter.post(
  '/employees/:id/reactivation',
  allowPermission('employees.terminate'),
  controller.postEmployeeReactivation
);
employeesRouter.get(
  '/employees/:id/documents',
  allowPermission('employees.documents.view'),
  controller.getEmployeeDocuments
);
employeesRouter.get(
  '/employees/:id/documents/:documentId/content',
  allowPermission('employees.documents.view'),
  controller.getEmployeeDocumentContent
);
/*
 * La subida recibe bytes crudos, no un formulario: el archivo se valida por
 * su contenido real y los metadatos viajan en cabeceras.
 */
employeesRouter.post(
  '/employees/:id/documents',
  allowPermission('employees.documents.upload'),
  express.raw({
    type: ['application/pdf', 'image/jpeg', 'image/png'],
    limit: config.MAX_UPLOAD_BYTES
  }),
  controller.postEmployeeDocuments
);
employeesRouter.post(
  '/employees/:id/documents/:documentId/archive',
  allowPermission('employees.documents.upload'),
  controller.postEmployeeDocumentArchive
);
employeesRouter.get(
  '/employees/:id',
  allowPermission('employees.view'),
  controller.getEmployeeById
);
employeesRouter.patch(
  '/employees/:id',
  allowPermission('employees.edit'),
  controller.patchEmployee
);
