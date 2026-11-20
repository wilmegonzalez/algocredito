import { z } from 'zod';
import { dateText } from '../../shared/http/request-helpers.js';
import { REPORT_CODES } from './report-catalog.js';

const reportQueryObject = {
  from: z.union([dateText, z.literal('')]).default(''),
  to: z.union([dateText, z.literal('')]).default(''),
  productId: z.union([z.string().guid('Invalid uuid'), z.literal('')]).default(''),
  status: z.string().trim().max(40).default(''),
  userId: z.union([z.string().guid('Invalid uuid'), z.literal('')]).default(''),
  clientId: z.union([z.string().guid('Invalid uuid'), z.literal('')]).default('')
};

function validateDates(
  data: { from: string; to: string },
  context: z.RefinementCtx
) {
  if (data.from && data.to && data.from > data.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'La fecha final debe ser igual o posterior a la fecha inicial.'
    });
  }
}

export const reportQuerySchema = z.object(reportQueryObject)
  .strict()
  .superRefine(validateDates);

export const reportExportQuerySchema = z.object({
  ...reportQueryObject,
  format: z.enum(['pdf', 'csv'])
}).strict().superRefine(validateDates);

export const reportCodeParamSchema = z.object({
  reportCode: z.enum(REPORT_CODES)
}).strict();

const detailedReportQueryObject = {
  ...reportQueryObject,
  branchId: z.union([z.string().guid('Invalid uuid'), z.literal('')]).default(''),
  search: z.string().trim().max(120).default(''),
  sortBy: z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,39}$/).optional(),
  sortDirection: z.enum(['asc', 'desc']).optional()
};

export const detailedReportQuerySchema = z.object({
  ...detailedReportQueryObject,
  clientOptions: z.literal('selected').optional(),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(100).default(25)
}).strict().superRefine(validateDates);

export const detailedReportExportQuerySchema = z.object({
  ...detailedReportQueryObject,
  format: z.enum(['pdf', 'xlsx'])
}).strict().superRefine(validateDates);

export type ReportFilters = z.infer<typeof reportQuerySchema> & {
  operationalDate: string;
  assignedOnly: boolean;
  currentUserId: string;
  /**
   * Quien consulta puede ver clientes individuales (`clients.view`). Sin él,
   * el resumen no lleva el ranking de morosos ni la lista de clientes del
   * filtro. Ausente equivale a no.
   */
  clientsVisible?: boolean;
  /**
   * Quien consulta puede ver clientes archivados o anonimizados (la regla de
   * la ficha: `canReadArchivedClients`). Sin él no salen en los reportes de
   * clientes ni en la lista de clientes del filtro. Ausente equivale a no.
   */
  readArchivedClients?: boolean;
};

export type DetailedReportFilters = Omit<ReportFilters, 'productId' | 'userId' |
  'clientId'> & {
  productId: string;
  userId: string;
  clientId: string;
  branchId: string;
  search: string;
  sortBy?: string;
  sortDirection?: 'asc' | 'desc';
};

export const reportClientLookupSchema = z.object({
  search: z.string().trim().min(2).max(120),
  page: z.coerce.number().int().min(1).max(100000).default(1)
}).strict();
