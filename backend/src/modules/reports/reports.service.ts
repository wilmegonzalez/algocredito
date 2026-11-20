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
  reportClientLookupSchema,
  reportExportQuerySchema,
  reportQuerySchema,
  type DetailedReportFilters,
  type ReportFilters
} from './reports.schemas.js';
import {
  REPORT_BY_CODE,
  REPORT_CATALOG,
  STATUS_FILTER_LABELS,
  type ReportDefinition
} from './report-catalog.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { canReadArchivedClients } from '../customers/client-lifecycle.rules.js';
import { maskSensitive } from '../exports/export-catalog.js';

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

/**
 * Clientes individuales en reportes (política 12.1): los reportes y datos que
 * identifican clientes exigen `clients.view` además de `reports.view`. Lo
 * agregado sigue con `reports.view`. `sensitive.export` y la regla de
 * archivados se aplican aparte.
 */
function canSeeClients(auth: ReturnType<typeof authOf>): boolean {
  return auth.role === 'OWNER' || hasPermission(auth, 'clients.view');
}

function canReadArchived(auth: ReturnType<typeof authOf>): boolean {
  return auth.role === 'OWNER' || canReadArchivedClients(auth.permissions);
}

/** Filtrar por un cliente lo identifica: exige poder ver clientes. */
function assertClientFilterAllowed(auth: ReturnType<typeof authOf>, clientId: string | undefined | null) {
  if (clientId && !canSeeClients(auth)) {
    throw {
      status: 403,
      code: 'REPORT_CLIENT_FILTER_FORBIDDEN',
      message: 'Necesitas permiso para ver clientes para filtrar un reporte por cliente.'
    };
  }
}

function clientOptionScope(req: Parameters<RequestHandler>[0]): repository.ClientOptionScope {
  const auth = authOf(req);
  return {
    readArchivedClients: canReadArchived(auth),
    assignedOnly: assignedPortfolioOnly(req),
    userId: auth.userId
  };
}

function firstDay(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

async function buildReport(req: Parameters<RequestHandler>[0], exportMode = false) {
  const auth = authOf(req);
  const query = exportMode
    ? reportExportQuerySchema.parse(req.query)
    : reportQuerySchema.parse(req.query);
  assertClientFilterAllowed(auth, query.clientId);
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
      currentUserId: auth.userId,
      clientsVisible: canSeeClients(auth),
      readArchivedClients: canReadArchived(auth)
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

/**
 * El estado solo llega a la consulta si el reporte lo filtra de verdad y es
 * uno de sus valores. Un estado que el reporte no admite se ignora, como el
 * resto de los filtros que no declara; uno inventado para un reporte que sí
 * filtra es un error, no un resultado vacío que parezca «no hay datos».
 */
function reportStatus(definition: ReportDefinition, status: string): string {
  if (!status || !definition.statusFilter) return '';
  if (!definition.statusFilter.values.includes(status)) {
    throw {
      status: 400,
      code: 'REPORT_STATUS_INVALID',
      message: 'Ese estado no es válido para este reporte.'
    };
  }
  return status;
}

function detailedFilters(
  query: z.infer<typeof detailedReportQuerySchema> |
    z.infer<typeof detailedReportExportQuerySchema>,
  operationalDate: string,
  req: Parameters<RequestHandler>[0],
  definition: ReportDefinition
): DetailedReportFilters {
  const auth = authOf(req);
  if (query.branchId) assertAuthorizedBranch(req, query.branchId);
  assertClientFilterAllowed(auth, query.clientId);
  if ((query.sortBy && !definition.columns.some(column => column.key === query.sortBy && column.sortable))
    || (query.sortDirection && !query.sortBy)) {
    throw { status: 400, code: 'REPORT_SORT_INVALID', message: 'Ese orden no está disponible para este reporte.' };
  }
  return {
    from: query.from || firstDay(operationalDate),
    to: query.to || operationalDate,
    productId: query.productId,
    status: reportStatus(definition, query.status),
    userId: query.userId,
    clientId: query.clientId,
    branchId: query.branchId || selectedBranchId(req) || '',
    search: query.search,
    sortBy: query.sortBy,
    sortDirection: query.sortDirection,
    operationalDate,
    assignedOnly: assignedPortfolioOnly(req),
    currentUserId: auth.userId,
    readArchivedClients: canReadArchived(auth)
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
  options: Awaited<ReturnType<typeof repository.detailedReportOptions>>,
  definition: ReportDefinition
) {
  const nameOf = (items: Array<{ id: string; name: string }>, id: string) =>
    items.find((item) => item.id === id)?.name ?? id;
  return {
    Sucursal: filters.branchId
      ? nameOf(options.branches, filters.branchId) : null,
    Producto: filters.productId
      ? nameOf(options.products, filters.productId) : null,
    [definition.statusFilter?.label ?? 'Estado']: filters.status
      ? STATUS_FILTER_LABELS[filters.status] ?? filters.status : null,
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

export const getReportClients: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const { search, page } = reportClientLookupSchema.parse(req.query);
    if (!canSeeClients(auth)) {
      throw { status: 403, code: 'REPORT_CLIENTS_FORBIDDEN', message: 'No tienes permiso para consultar clientes.' };
    }
    const response = await repository.reportsRepository.withTenant(auth.tenantId, client =>
      repository.lookupReportClients(client, auth.tenantId, clientOptionScope(req), search, page));
    res.json(response);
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
        const filters = detailedFilters(query, organization.operationalDate, req, definition);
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
            products: (auth.clientType !== 'mobile' && query.clientOptions !== 'selected')
              || definition.supportsProduct,
            users: (auth.clientType !== 'mobile' && query.clientOptions !== 'selected')
              || definition.supportsUser,
            // Mobile usa búsqueda server-side y no construye un dropdown
            // con todos los clientes del tenant. Sin `clients.view` no hay
            // lista de clientes (política 12.1).
            clients: auth.clientType !== 'mobile' && canSeeClients(auth),
            clientId: query.clientOptions === 'selected' ? filters.clientId : undefined,
            // La respuesta usa las sucursales ya autorizadas del request.
            branches: false
          }, clientOptionScope(req))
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
            statuses: [...(definition.statusFilter?.values ?? [])],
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
        const filters = detailedFilters(query, organization.operationalDate, req, definition);
        // La exportación siempre contiene el resultado completo. Una sola consulta
        // conserva el orden y evita repetir filtros y ventanas para cada lote.
        const data = await repository.detailedReportData(
          client, auth.tenantId, filters, reportCode, 1, null
        );
        const options = await repository.detailedReportOptions(
          client, auth.tenantId, {
            products: Boolean(filters.productId),
            users: Boolean(filters.userId),
            clients: canSeeClients(auth),
            clientId: filters.clientId,
            branches: Boolean(filters.branchId)
          }, clientOptionScope(req)
        );
        // Un archivo que sale de la aplicación no lleva datos personales
        // completos sin `sensitive.export`: la misma regla y máscara que el
        // catálogo de exportaciones (la pantalla no cambia).
        const sensitiveIncluded = auth.role === 'OWNER'
          || hasPermission(auth, 'sensitive.export');
        const sensitiveKeys = definition.columns
          .filter((column) => column.sensitive)
          .map((column) => column.key);
        const rows = sensitiveIncluded || !sensitiveKeys.length
          ? data.rows
          : data.rows.map((row) => ({
            ...row,
            ...Object.fromEntries(sensitiveKeys.map((key) => [key, maskSensitive(row[key])]))
          }));
        const report = {
          definition,
          organization,
          period: {
            from: filters.from,
            to: filters.to,
            operationalDate: filters.operationalDate
          },
          filters: exportFilterLabels(filters, options, definition),
          summary: data.summary,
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
            ...(filters.sortBy ? { sortBy: filters.sortBy, sortDirection: filters.sortDirection ?? 'asc' } : {}),
            rowCount: rows.length,
            sensitiveIncluded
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
