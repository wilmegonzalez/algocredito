import { canReadClientPersonalData, resolveClientScope } from '../../core/security/client-access.js';
import type { RequestHandler } from 'express';
import { config } from '../../core/config/environment.js';
import type { z } from 'zod';
import {
  assignedPortfolioOnly,
  authOf
} from '../../shared/http/request-helpers.js';
import {
  branchContextOf
} from '../branches/branch-access.service.js';
import { audit } from '../../shared/utils.js';
import {
  createReportCsv,
  createReportPdf,
  renderDetailedReport
} from './report-export.service.js';
import { moduleReportsFor } from './r3-module-catalog.js';
import * as repository from './reports.repository.js';
import {
  detailedReportExportQuerySchema,
  detailedReportQuerySchema,
  reportCodeParamSchema,
  reportClientLookupSchema,
  reportExportQuerySchema,
  reportPeriod,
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
import { grantsPermission } from '../../core/security/permissions.js';
import { hasAssignedPortfolioScope } from '../customers/client-workflow.service.js';
import type { BranchContext, SessionUser } from '../../shared/types.js';
import type { PoolClient } from 'pg';
import { readReportData } from './report-native-sources.js';
import { loadCustodiedReportLogo } from '../companies/report-logo.service.js';
import { canReadArchivedClients } from '../customers/client-lifecycle.rules.js';
import { maskSensitive } from '../exports/export-catalog.js';

export type ReportActor = Pick<SessionUser, 'tenantId' | 'userId' | 'permissions' | 'isTenantOwner' | 'assignedPortfolioScope'>;
const SNAPSHOT_REPORTS = new Set(['OPERATIONAL_SUMMARY', 'SAVINGS_INTEREST_ACTIVITY', 'SAVINGS_CONCENTRATION', 'SAVINGS_GROUP_CONCENTRATION', 'SAVINGS_INSURED_COVERAGE', 'CROSS_LOAN_RECOVERY', 'BRANCH_INSTITUTIONAL_GOALS']);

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
  { code: 'SAVINGS', name: 'Ahorros' },
  { code: 'RECONCILIATION', name: 'Conciliación' },
  { code: 'PAYROLL', name: 'Personal y nómina' }
] as const;

export function reportIsAvailable(
  auth: ReportActor,
  report: ReportDefinition,
  cashModuleEnabled: boolean
) {
  return (report.category !== 'CLIENTS' || canSeeClients(auth))
    && (!report.requiredPermission || grantsPermission(auth.permissions, report.requiredPermission))
    && (!report.additionalReadPermission || grantsPermission(auth.permissions, report.additionalReadPermission))
    && (!report.excludesAssignedPortfolio || !hasAssignedPortfolioScope(auth.permissions, auth.assignedPortfolioScope))
    && (report.code !== 'ECONOMIC_GROUP_EXPOSURE' || (grantsPermission(auth.permissions, 'clients.view')
      && grantsPermission(auth.permissions, 'branches.view-all')))
    && (report.code !== 'SAVINGS_GROUP_CONCENTRATION' || (grantsPermission(auth.permissions, 'clients.view')
      && grantsPermission(auth.permissions, 'branches.view-all')))
    && (report.code !== 'SAVINGS_INSURED_COVERAGE' || (grantsPermission(auth.permissions, 'clients.view')
      && grantsPermission(auth.permissions, 'branches.view-all')))
    && (report.code !== 'CROSS_LOAN_RECOVERY' || grantsPermission(auth.permissions, 'loans.view'))
    && (report.code !== 'COLLATERAL_COVERAGE' || (grantsPermission(auth.permissions, 'clients.view')
      && grantsPermission(auth.permissions, 'loans.view')))
    && (!report.requiresCashModule || cashModuleEnabled);
}

export function assertReportAvailable(
  auth: ReportActor,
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

export function canExportReport(
  auth: ReportActor,
  report: ReportDefinition
) {
  return grantsPermission(auth.permissions, 'reports.view') && grantsPermission(auth.permissions, 'reports.export')
    && (report.category !== 'CLIENTS' || (canSeeClients(auth) && grantsPermission(auth.permissions, 'clients.export')))
    && (!report.requiredExportPermission
      || grantsPermission(auth.permissions, report.requiredExportPermission));
}

/**
 * Clientes individuales en reportes (política 12.1): los reportes y datos que
 * identifican clientes exigen `clients.view` además de `reports.view`. Lo
 * agregado sigue con `reports.view`. `sensitive.export` y la regla de
 * archivados se aplican aparte.
 */
function canSeeClients(auth: ReportActor): boolean {
  return grantsPermission(auth.permissions, 'clients.view') && resolveClientScope(auth.permissions, auth.assignedPortfolioScope) !== 'none';
}

export function canReadArchived(auth: ReportActor): boolean {
  return canReadArchivedClients(auth.permissions);
}

/** Filtrar por un cliente lo identifica: exige poder ver clientes. */
function assertClientFilterAllowed(auth: ReportActor, clientId: string | undefined | null) {
  if (clientId && !canSeeClients(auth)) {
    throw {
      status: 403,
      code: 'REPORT_CLIENT_FILTER_FORBIDDEN',
      message: 'Necesitas permiso para ver clientes para filtrar un reporte por cliente.'
    };
  }
}

async function assertVisibleReportClient(client: PoolClient, auth: ReportActor, clientId: string | undefined) {
  if (!clientId) return;
  assertClientFilterAllowed(auth, clientId);
  const visible = await client.query(
    `SELECT 1 FROM clients WHERE tenant_id = $1 AND id = $2
      AND ($3::boolean OR (NOT is_archived AND NOT is_anonymized))`,
    [auth.tenantId, clientId, canReadArchived(auth)]
  );
  if (!visible.rowCount) throw { status: 404, code: 'CLIENT_NOT_FOUND', message: 'Cliente no encontrado.' };
}

function clientOptionScope(req: Parameters<RequestHandler>[0]): repository.ClientOptionScope {
  const auth = authOf(req);
  return {
    readArchivedClients: canReadArchived(auth),
    assignedOnly: false,
    userId: auth.userId
  };
}

async function buildReport(req: Parameters<RequestHandler>[0], exportMode = false) {
  const auth = authOf(req);
  const query = exportMode
    ? reportExportQuerySchema.parse(req.query)
    : reportQuerySchema.parse(req.query);
  assertClientFilterAllowed(auth, query.clientId);
  return repository.reportsRepository.withTenant(auth.tenantId, async (client) => {
    await assertVisibleReportClient(client, auth, query.clientId);
    const organization = await repository.operationalContext(client, auth.tenantId);
    const filters: ReportFilters = {
      ...reportPeriod(query, organization.operationalDate),
      productId: query.productId,
      status: query.status,
      userId: query.userId,
      clientId: query.clientId,
      operationalDate: organization.operationalDate,
      assignedOnly: assignedPortfolioOnly(req),
      currentUserId: auth.userId,
      clientsVisible: canSeeClients(auth) && (!exportMode || grantsPermission(auth.permissions, 'clients.export')),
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
  auth: ReportActor,
  branch: BranchContext,
  definition: ReportDefinition
): DetailedReportFilters {
  if (query.branchId && !branch.allowedBranchIds.includes(query.branchId) && !branch.canViewAll) {
    throw { status: 403, code: 'BRANCH_ACCESS_DENIED', message: 'No tienes acceso a la sucursal seleccionada.' };
  }
  assertClientFilterAllowed(auth, query.clientId);
  if ((query.sortBy && !definition.columns.some(column => column.key === query.sortBy && column.sortable))
    || (query.sortDirection && !query.sortBy)) {
    throw { status: 400, code: 'REPORT_SORT_INVALID', message: 'Ese orden no está disponible para este reporte.' };
  }
  return {
    ...reportPeriod(query, operationalDate),
    productId: definition.supportsProduct ? query.productId : '',
    status: reportStatus(definition, query.status),
    userId: definition.supportsUser ? query.userId : '',
    clientId: definition.supportsClient !== false ? query.clientId : '',
    partyType: definition.supportsPartyType ? query.partyType : undefined,
    branchId: query.branchId || branch.branchId || '',
    search: definition.supportsSearch !== false ? query.search : '',
    sortBy: query.sortBy,
    sortDirection: query.sortDirection,
    operationalDate,
    assignedOnly: hasAssignedPortfolioScope(auth.permissions, auth.assignedPortfolioScope),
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
    ...(filters.partyType ? { partyType: filters.partyType } : {}),
    branchId: filters.branchId || null,
    search: filters.search || null
  };
}

function reportStatusExportLabel(definition: ReportDefinition, selectedStatus: string) {
  const value = selectedStatus || definition.statusFilter?.defaultValue;
  return value ? STATUS_FILTER_LABELS[value] ?? value : null;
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
    [definition.statusFilter?.label ?? 'Estado']: reportStatusExportLabel(definition, filters.status),
    'Cobrador o usuario': filters.userId
      ? nameOf(options.users, filters.userId) : null,
    Cliente: filters.clientId
      ? nameOf(options.clients, filters.clientId) : null,
    Búsqueda: filters.search || null,
    'Tipo de cliente': filters.partyType === 'PERSON' ? 'Persona natural' : filters.partyType === 'COMPANY' ? 'Empresa' : null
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
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      categories: REPORT_CATEGORIES.filter((category) =>
        activeCategories.has(category.code)
      ),
      moduleReports: await moduleReportsFor(req),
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
        const filters = detailedFilters(query, organization.operationalDate, auth, branchContextOf(req), definition);
        await assertVisibleReportClient(client, auth, filters.clientId);
        const [data, options] = await Promise.all([
          readReportData(
            client,
            auth, branchContextOf(req),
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
          report: { ...definition, canExport: canExportReport(auth, definition),
            canExportAsync: config.REPORT_EXPORT_ASYNC_ENABLED && canExportReport(auth, definition) },
          organization,
          period: {
            from: filters.from,
            to: filters.to,
            operationalDate: filters.operationalDate
          },
          filters: appliedFilters(filters),
          summary: data.summary,
          rows: canReadClientPersonalData(auth.permissions) ? data.rows : data.rows.map(row => ({
            ...row,
            ...Object.fromEntries(definition.columns.filter(column => column.sensitive).map(column => [column.key, null]))
          })),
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
      },
      SNAPSHOT_REPORTS.has(reportCode) ? { readOnlySnapshot: true } : undefined
    );
    res.json(response);
  } catch (error) {
    next(error);
  }
};

// One synchronous result for all formats, bounded before rendering or sending it.
export const MAX_SYNCHRONOUS_REPORT_ROWS = 5_000;

export type DetailedExportQuery = z.infer<typeof detailedReportExportQuerySchema>;

export async function readDetailedExport(
  client: PoolClient, auth: ReportActor, branch: BranchContext,
  definition: ReportDefinition, query: DetailedExportQuery, rowLimit: number
) {
  const selectedColumns = query.columns?.split(',');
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
  const filters = detailedFilters(query, organization.operationalDate, auth, branch, definition);
  if (selectedColumns && (new Set(selectedColumns).size !== selectedColumns.length
    || selectedColumns.some((key) => !definition.columns.some((column) => column.key === key)))) {
    throw { status: 400, code: 'REPORT_COLUMNS_INVALID', message: 'Selecciona columnas disponibles para este reporte.' };
  }
  await assertVisibleReportClient(client, auth, filters.clientId);
  const data = await readReportData(
    client, auth, branch, filters, definition.code, 1, rowLimit + 1
  );
  if (data.total > rowLimit || data.rows.length > rowLimit) {
    throw {
      status: 413, code: 'REPORT_EXPORT_LIMIT',
      message: 'El reporte supera el límite de filas para esta exportación. Acota los filtros y vuelve a intentarlo.'
    };
  }
  const options = await repository.detailedReportOptions(
    client, auth.tenantId, {
      products: Boolean(filters.productId),
      users: Boolean(filters.userId),
      clients: canSeeClients(auth),
      clientId: filters.clientId,
      branches: Boolean(filters.branchId)
    }, { readArchivedClients: filters.readArchivedClients ?? false, assignedOnly: false, userId: auth.userId }
  );
  // Un archivo que sale de la aplicación no lleva datos personales
  // completos sin `sensitive.export`: la misma regla y máscara que el
  // catálogo de exportaciones (la pantalla no cambia).
  const sensitiveIncluded = grantsPermission(auth.permissions, 'sensitive.export')
    && canReadClientPersonalData(auth.permissions);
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
    logo: query.format === 'pdf' ? await loadCustodiedReportLogo(client, auth.tenantId) : undefined,
    definition,
    organization,
    period: {
      from: filters.from,
      to: filters.to,
      operationalDate: filters.operationalDate
    },
    filters: exportFilterLabels(filters, options, definition),
    summary: data.summary,
    rows,
    selectedColumns
  };
  return {
    report,
    auditData: {
      reportCode: definition.code,
      format: query.format.toUpperCase(),
      period: report.period,
      filters: appliedFilters(filters),
      ...(filters.sortBy ? { sortBy: filters.sortBy, sortDirection: filters.sortDirection ?? 'asc' } : {}),
      rowCount: rows.length,
      ...(selectedColumns ? { columns: selectedColumns } : {}),
      sensitiveIncluded
    }
  };
}

export async function prepareDetailedExport(
  client: PoolClient, auth: ReportActor, branch: BranchContext,
  definition: ReportDefinition, query: DetailedExportQuery, rowLimit: number
) {
  const { report, auditData } = await readDetailedExport(client, auth, branch, definition, query, rowLimit);
  return { ...await renderDetailedReport(report, query.format), period: report.period, auditData };
}

export const exportDetailedReport: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const { reportCode } = reportCodeParamSchema.parse(req.params);
    const query = detailedReportExportQuerySchema.parse(req.query);
    const definition = REPORT_BY_CODE.get(reportCode)!;
    const branch = branchContextOf(req);
    const exportReport = (client: PoolClient) => prepareDetailedExport(
      client, auth, branch, definition, query, MAX_SYNCHRONOUS_REPORT_ROWS
    );
    const snapshot = SNAPSHOT_REPORTS.has(reportCode);
    const exported = snapshot
      ? await repository.reportsRepository.withTenant(auth.tenantId, exportReport, { readOnlySnapshot: true })
      : await repository.reportsRepository.withTenant(auth.tenantId, async client => {
        const result = await exportReport(client);
        await audit(client, auth.tenantId, auth.userId, 'REPORT_EXPORTED', 'organization', auth.tenantId, result.auditData);
        return result;
      });
    if (snapshot) {
      await repository.reportsRepository.withTenant(auth.tenantId, client =>
        audit(client, auth.tenantId, auth.userId, 'REPORT_EXPORTED', 'organization', auth.tenantId, exported.auditData));
    }
    res.setHeader('Content-Type', exported.mime);
    res.setHeader('Cache-Control', 'private, no-store');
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
