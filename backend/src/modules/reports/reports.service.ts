import type { RequestHandler } from 'express';
import { config } from '../../core/config/environment.js';
import type { z } from 'zod';
import {
  assignedPortfolioOnly,
  authOf
} from '../../shared/http/request-helpers.js';
import {
  assertAuthorizedBranch,
  branchContextOf,
  selectedBranchId
} from '../branches/branch-access.service.js';
import { audit } from '../../shared/utils.js';
import {
  createReportCsv,
  createReportPdf,
  createDetailedReportPdf,
  createDetailedReportXlsx
} from './report-export.service.js';
import * as repository from './reports.repository.js';
import {
  detailedReportExportQuerySchema,
  detailedReportQuerySchema,
  reportCodeParamSchema,
  reportExportQuerySchema,
  reportQuerySchema,
  type DetailedReportFilters,
  type ReportFilters
} from './reports.schemas.js';
import {
  REPORT_BY_CODE,
  REPORT_CATALOG,
  type ReportDefinition
} from './report-catalog.js';
import { hasPermission } from '../../core/security/auth.middleware.js';

const DATE_BASIS = [
  { metric: 'Cartera actual', basis: 'Snapshot al cierre de la fecha operativa actual de la empresa.' },
  { metric: 'Cobros e intereses cobrados', basis: 'payments.operational_date de pagos CONFIRMED.' },
  { metric: 'Cuotas vencidas y próximas', basis: 'installments.due_date comparada con la fecha operativa.' },
  { metric: 'Flujo de caja', basis: 'payment.operational_date para entradas y disbursement.operational_date para salidas.' },
  { metric: 'Anulaciones', basis: 'voided_at o reversed_at convertido a la zona horaria de la empresa.' },
  { metric: 'Desembolsos', basis: 'loan_disbursements.operational_date con estado CONFIRMED.' }
];

const REPORT_CATEGORIES = [
  { code: 'LOANS', name: 'Préstamos' },
  { code: 'COLLECTIONS', name: 'Cobranza' },
  { code: 'PAYMENTS', name: 'Pagos' },
  { code: 'CLIENTS', name: 'Clientes' },
  { code: 'OPERATIONS', name: 'Operaciones y general' },
  { code: 'CASH', name: 'Cajas' },
  { code: 'PAYROLL', name: 'Personal y nómina' }
] as const;

export function reportIsAvailable(
  auth: ReturnType<typeof authOf>,
  report: ReportDefinition,
  cashModuleEnabled: boolean
) {
  return (!report.requiredPermission || hasPermission(auth, report.requiredPermission))
    && (!report.requiresCashModule || cashModuleEnabled);
}

function assertReportAvailable(
  auth: ReturnType<typeof authOf>,
  report: ReportDefinition,
  cashModuleEnabled: boolean
) {
  if (!reportIsAvailable(auth, report, cashModuleEnabled)) {
    throw {
      status: 404,
      code: 'REPORT_NOT_AVAILABLE',
      message: 'Este reporte no está disponible para tu acceso o configuración.'
    };
  }
}

function canExportReport(
  auth: ReturnType<typeof authOf>,
  report: ReportDefinition
) {
  return hasPermission(auth, 'reports.export')
    && (!report.requiredExportPermission
      || hasPermission(auth, report.requiredExportPermission));
}

function firstDay(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

async function buildReport(req: Parameters<RequestHandler>[0], exportMode = false) {
  const auth = authOf(req);
  const query = exportMode
    ? reportExportQuerySchema.parse(req.query)
    : reportQuerySchema.parse(req.query);
  return repository.reportsRepository.withTenant(auth.tenantId, async (client) => {
    const organization = await repository.operationalContext(client, auth.tenantId);
    const filters: ReportFilters = {
      from: query.from || firstDay(organization.operationalDate),
      to: query.to || organization.operationalDate,
      productId: query.productId,
      status: query.status,
      userId: query.userId,
      clientId: query.clientId,
      operationalDate: organization.operationalDate,
      assignedOnly: assignedPortfolioOnly(req),
      currentUserId: auth.userId
    };
    const data = await repository.reportData(
      client,
      auth.tenantId,
      filters
    );
    return {
      organization,
      period: {
        from: filters.from,
        to: filters.to,
        operationalDate: filters.operationalDate
      },
      filters: {
        productId: filters.productId || null,
        status: filters.status || null,
        userId: filters.userId || null,
        clientId: filters.clientId || null
      },
      dateBasis: DATE_BASIS,
      ...data
    };
  });
}

export const getReports: RequestHandler = async (req, res, next) => {
  try {
    res.json(await buildReport(req));
  } catch (error) {
    next(error);
  }
};

export const getReportExport: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const query = reportExportQuerySchema.parse(req.query);
    const report = await buildReport(req, true);
    const buffer = query.format === 'pdf'
      ? createReportPdf(report)
      : createReportCsv(report);
    await repository.reportsRepository.withTenant(auth.tenantId, (client) =>
      audit(
        client,
        auth.tenantId,
        auth.userId,
        'REPORT_EXPORTED',
        'organization',
        auth.tenantId,
        {
          format: query.format.toUpperCase(),
          period: report.period,
          filters: report.filters
        }
      )
    );
    res.setHeader(
      'Content-Type',
      query.format === 'pdf' ? 'application/pdf' : 'text/csv; charset=utf-8'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${config.APP_SLUG}-reporte-${report.period.from}-${report.period.to}.${query.format}"`
    );
    res.send(buffer);
  } catch (error) {
    next(error);
  }
};

function detailedFilters(
  query: z.infer<typeof detailedReportQuerySchema> |
    z.infer<typeof detailedReportExportQuerySchema>,
  operationalDate: string,
  req: Parameters<RequestHandler>[0]
): DetailedReportFilters {
  const auth = authOf(req);
  if (query.branchId) assertAuthorizedBranch(req, query.branchId);
  return {
    from: query.from || firstDay(operationalDate),
    to: query.to || operationalDate,
    productId: query.productId,
    status: query.status,
    userId: query.userId,
    clientId: query.clientId,
    branchId: query.branchId || selectedBranchId(req) || '',
    search: query.search,
    operationalDate,
    assignedOnly: assignedPortfolioOnly(req),
    currentUserId: auth.userId
  };
}

function appliedFilters(filters: DetailedReportFilters) {
  return {
    productId: filters.productId || null,
    status: filters.status || null,
    userId: filters.userId || null,
    clientId: filters.clientId || null,
    branchId: filters.branchId || null,
    search: filters.search || null
  };
}

function exportFilterLabels(
  filters: DetailedReportFilters,
  options: Awaited<ReturnType<typeof repository.detailedReportOptions>>
) {
  const nameOf = (items: Array<{ id: string; name: string }>, id: string) =>
    items.find((item) => item.id === id)?.name ?? id;
  return {
    Sucursal: filters.branchId
      ? nameOf(options.branches, filters.branchId) : null,
    Producto: filters.productId
      ? nameOf(options.products, filters.productId) : null,
    Estado: filters.status || null,
    'Cobrador o usuario': filters.userId
      ? nameOf(options.users, filters.userId) : null,
    Cliente: filters.clientId
      ? nameOf(options.clients, filters.clientId) : null,
    Búsqueda: filters.search || null
  };
}

export const getReportCatalog: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const organization = await repository.reportsRepository.withTenant(
      auth.tenantId,
      (client) => repository.operationalContext(client, auth.tenantId)
    );
    const reports = REPORT_CATALOG.filter((report) => reportIsAvailable(
      auth, report, organization.cashModuleEnabled === true
    ));
    const activeCategories = new Set(reports.map((report) => report.category));
    res.json({
      categories: REPORT_CATEGORIES.filter((category) =>
        activeCategories.has(category.code)
      ),
      reports: reports.map((report) => ({
        ...report,
        canExport: canExportReport(auth, report)
      }))
    });
  } catch (error) {
    next(error);
  }
};

export const getDetailedReport: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const { reportCode } = reportCodeParamSchema.parse(req.params);
    const query = detailedReportQuerySchema.parse(req.query);
    const definition = REPORT_BY_CODE.get(reportCode)!;
    const response = await repository.reportsRepository.withTenant(
      auth.tenantId,
      async (client) => {
        const organization = await repository.operationalContext(client, auth.tenantId);
        assertReportAvailable(
          auth, definition, organization.cashModuleEnabled === true
        );
        const filters = detailedFilters(query, organization.operationalDate, req);
        const [data, options] = await Promise.all([
          repository.detailedReportData(
            client,
            auth.tenantId,
            filters,
            reportCode,
            query.page,
            query.pageSize
          ),
          repository.detailedReportOptions(client, auth.tenantId, {
            products: auth.clientType !== 'mobile'
              || definition.supportsProduct,
            users: auth.clientType !== 'mobile'
              || definition.supportsUser,
            // Mobile usa búsqueda server-side y no construye un dropdown
            // con todos los clientes del tenant.
            clients: auth.clientType !== 'mobile',
            // La respuesta usa las sucursales ya autorizadas del request.
            branches: false
          })
        ]);
        return {
          report: { ...definition, canExport: canExportReport(auth, definition) },
          organization,
          period: {
            from: filters.from,
            to: filters.to,
            operationalDate: filters.operationalDate
          },
          filters: appliedFilters(filters),
          summary: data.summary,
          rows: data.rows,
          pagination: {
            page: query.page,
            pageSize: query.pageSize,
            total: data.total,
            totalPages: Math.max(1, Math.ceil(data.total / query.pageSize))
          },
          options: {
            ...options,
            branches: branchContextOf(req).branches.map((branch) => ({
              id: branch.id,
              name: branch.name
            }))
          }
        };
      }
    );
    res.json(response);
  } catch (error) {
    next(error);
  }
};

export const exportDetailedReport: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const { reportCode } = reportCodeParamSchema.parse(req.params);
    const query = detailedReportExportQuerySchema.parse(req.query);
    const definition = REPORT_BY_CODE.get(reportCode)!;
    const exported = await repository.reportsRepository.withTenant(
      auth.tenantId,
      async (client) => {
        const organization = await repository.operationalContext(client, auth.tenantId);
        assertReportAvailable(
          auth, definition, organization.cashModuleEnabled === true
        );
        if (!canExportReport(auth, definition)) {
          throw {
            status: 403,
            code: 'REPORT_EXPORT_FORBIDDEN',
            message: 'No tienes permiso para exportar este reporte.'
          };
        }
        const filters = detailedFilters(query, organization.operationalDate, req);
        const pageSize = 500;
        const first = await repository.detailedReportData(
          client, auth.tenantId, filters, reportCode, 1, pageSize
        );
        const options = await repository.detailedReportOptions(
          client, auth.tenantId
        );
        const rows = [...first.rows];
        for (let page = 2; rows.length < first.total; page += 1) {
          const nextPage = await repository.detailedReportData(
            client, auth.tenantId, filters, reportCode, page, pageSize
          );
          if (!nextPage.rows.length) break;
          rows.push(...nextPage.rows);
        }
        const report = {
          definition,
          organization,
          period: {
            from: filters.from,
            to: filters.to,
            operationalDate: filters.operationalDate
          },
          filters: exportFilterLabels(filters, options),
          summary: first.summary,
          rows
        };
        const buffer = query.format === 'pdf'
          ? createDetailedReportPdf(report)
          : await createDetailedReportXlsx(report);
        await audit(
          client,
          auth.tenantId,
          auth.userId,
          'REPORT_EXPORTED',
          'organization',
          auth.tenantId,
          {
            reportCode,
            format: query.format.toUpperCase(),
            period: report.period,
            filters: appliedFilters(filters),
            rowCount: rows.length
          }
        );
        return { buffer, period: report.period };
      }
    );
    const mime = query.format === 'pdf'
      ? 'application/pdf'
      : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    res.setHeader('Content-Type', mime);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${config.APP_SLUG}-${reportCode.toLowerCase()}-${exported.period.from}-${exported.period.to}.${query.format}"`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(exported.buffer);
  } catch (error) {
    next(error);
  }
};
