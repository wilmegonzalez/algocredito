import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './payroll.controller.js';

export const payrollRouter = Router();

/*
 * Separación de funciones en las propias rutas.
 *
 * Calcular exige `payroll.manage`; aprobar y cerrar exigen `payroll.approve`;
 * anular exige `payroll.cancel`. Quien prepara la nómina no la aprueba, y
 * quien la aprueba no necesita poder anularla. En una empresa pequeña se
 * pueden dar los tres al mismo rol —eso es decisión suya—, pero el sistema no
 * los mezcla por defecto.
 *
 * Las rutas con segmento fijo van antes que las de parámetro.
 */
payrollRouter.get(
  '/payroll/periods',
  allowPermission('payroll.view'),
  controller.getPayrollPeriods
);
payrollRouter.post(
  '/payroll/periods',
  allowPermission('payroll.manage'),
  controller.postPayrollPeriods
);
payrollRouter.post(
  '/payroll/periods/:id/calculation',
  allowPermission('payroll.manage'),
  controller.postPayrollCalculation
);
payrollRouter.post(
  '/payroll/periods/:id/review',
  allowPermission('payroll.manage'),
  controller.postPayrollReview
);
payrollRouter.post(
  '/payroll/periods/:id/approval',
  allowPermission('payroll.approve'),
  controller.postPayrollApproval
);
payrollRouter.post(
  '/payroll/periods/:id/closure',
  allowPermission('payroll.approve'),
  controller.postPayrollClosure
);
payrollRouter.post(
  '/payroll/periods/:id/cancellation',
  allowPermission('payroll.cancel'),
  controller.postPayrollCancellation
);
payrollRouter.get(
  '/payroll/periods/:id/export',
  allowPermission('payroll.view'),
  controller.getPayrollPeriodExport
);
payrollRouter.get(
  '/payroll/periods/:id/payslips/:itemId',
  allowPermission('payroll.view'),
  controller.getPayslip
);
payrollRouter.get(
  '/payroll/periods/:id',
  allowPermission('payroll.view'),
  controller.getPayrollPeriodById
);

/*
 * Conceptos y adelantos.
 *
 * Configurar conceptos es un permiso aparte de preparar la nómina: definir
 * cuánto se retiene no es lo mismo que aplicar lo ya definido.
 *
 * Los adelantos exigen ver salarios, porque conceder uno sin saber cuánto
 * gana la persona es conceder a ciegas.
 */
payrollRouter.get(
  '/payroll/concepts',
  allowPermission('payroll.view'),
  controller.getPayrollConcepts
);
payrollRouter.post(
  '/payroll/concepts',
  allowPermission('payroll.concepts.manage'),
  controller.postPayrollConcepts
);
payrollRouter.patch(
  '/payroll/concepts/:id',
  allowPermission('payroll.concepts.manage'),
  controller.patchPayrollConcept
);
/*
 * Sembrar los conceptos de un país es configurar la nómina, no consultarla:
 * exige el mismo permiso que crearlos a mano.
 */
payrollRouter.post(
  '/payroll/concepts/preset',
  allowPermission('payroll.concepts.manage'),
  controller.postPayrollPreset
);
payrollRouter.post(
  '/payroll/advances',
  allowPermission('employees.advances.manage'),
  controller.postEmployeeAdvances
);
payrollRouter.get(
  '/payroll/employees/:id/advances',
  allowPermission('employees.advances.manage'),
  controller.getEmployeeAdvances
);
