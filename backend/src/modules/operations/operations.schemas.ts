import { z } from 'zod';
import {partialWithoutDefaults} from '../../shared/zod-compat.js';
import { booleanQueryFlag } from '../../shared/http/query-flags.js';
import { dateText, isoInstant } from '../../shared/http/request-helpers.js';

const emptyToUndefined = (value: unknown) => (
  typeof value === 'string' && value.trim() === '' ? undefined : value
);

export const jobListSchema = z.object({
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(100).default(25),
  status: z.enum([
    '', 'PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELED'
  ]).default(''),
  jobType: z.string().trim().max(60).regex(/^[A-Z_]*$/).default('')
}).strict();

export const alertListSchema = z.object({
  severity: z.enum(['', 'INFO', 'WARNING', 'CRITICAL']).default(''),
  status: z.enum(['', 'OPEN', 'ACKNOWLEDGED', 'RESOLVED']).default('OPEN'),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(200).default(50)
}).strict();

export const alertDecisionSchema = z.object({
  /** Reconocer la deja vista; resolver la cierra hasta que reaparezca. */
  resolve: z.boolean().default(false)
}).strict();

export const workQuerySchema = z.object({
  branchId: z.preprocess(emptyToUndefined, z.string().guid('Invalid uuid').optional())
}).strict();

/**
 * Consulta de «Mis tareas».
 *
 * `mine` acota a la cartera del propio usuario; sin él se ve todo lo que
 * sus permisos y sucursales le permiten. `limit` es por grupo, para que un
 * grupo enorme no ahogue a los demás.
 */
export const workInboxQuerySchema = z.object({
  branchId: z.string().guid('Invalid uuid').optional(),
  mine: booleanQueryFlag(false),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(5).max(100).default(25)
}).strict();

export const agendaQuerySchema = z.object({
  view: z.enum(['TODAY', 'WEEK', 'MONTH', 'PENDING']).default('TODAY'),
  anchorDate: dateText.optional(),
  branchId: z.string().guid('Invalid uuid').optional(),
  mine: booleanQueryFlag(true),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(300).default(100)
}).strict();

const nullableUuid = z.preprocess(emptyToUndefined, z.string().guid('Invalid uuid').optional().nullable());

export const agendaTaskCreateSchema = z.object({
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().max(2000).optional().nullable(),
  taskType: z.enum(['TASK', 'CALL', 'VISIT', 'FOLLOW_UP', 'REMINDER']).default('TASK'),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'CRITICAL']).default('NORMAL'),
  scheduledFor: isoInstant,
  clientId: nullableUuid,
  loanId: nullableUuid,
  applicationId: nullableUuid,
  employeeId: nullableUuid,
  assignedToUserId: nullableUuid,
  branchId: nullableUuid
}).strict();

export const agendaTaskUpdateSchema = partialWithoutDefaults(agendaTaskCreateSchema).refine(
  (value) => Object.keys(value).length > 0,
  'Envía al menos un cambio.'
);

export const agendaTaskRescheduleSchema = z.object({
  scheduledFor: isoInstant
}).strict();

export const approvalCenterQuerySchema = z.object({
  kind: z.enum([
    'CLIENT', 'LOAN', 'WORKOUT', 'CASH_EXCEPTION', 'PAYROLL'
  ]).optional(),
  branchId: z.preprocess(emptyToUndefined, z.string().guid('Invalid uuid').optional()),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(100).default(25)
}).strict();

export const documentCenterQuerySchema = z.object({
  q: z.string().trim().max(120).default(''),
  kind: z.enum([
    'CLIENT_DOCUMENT', 'LOAN_CONTRACT', 'LOAN_DOCUMENT',
    'GUARANTEE_DOCUMENT', 'PAYMENT_RECEIPT', 'EMPLOYEE_DOCUMENT', 'PAYSLIP'
  ]).optional(),
  status: z.enum([
    'PENDING_SIGNATURE', 'SIGNED', 'REJECTED', 'EXPIRED', 'NOT_APPLICABLE'
  ]).optional(),
  branchId: z.preprocess(emptyToUndefined, z.string().guid('Invalid uuid').optional()),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(100).default(25)
}).strict();
