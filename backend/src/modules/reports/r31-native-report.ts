import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { DETAILED_REPORT_FORMATS } from './report-catalog.js';
import { renderDetailedReport, type DetailedExportReport } from './report-export.service.js';
import { z } from 'zod';

export const nativeFormat = z.enum(DETAILED_REPORT_FORMATS);
export type NativeFilters = Record<string, unknown>;
type Projection = Pick<DetailedExportReport, 'definition' | 'period' | 'filters' | 'rows' | 'pdfPageFormat'> & {
  notices?: string[];
};

export function reportError(status: number, code: string, message: string): never {
  throw { status, code, message };
}

export function nativeReport(
  code: string,
  exportPermission: string,
  project: (db: PoolClient, req: Request, filters: NativeFilters, day: string) => Promise<Projection>
) {
  function read(req: Request, filters: NativeFilters) {
    const auth = authOf(req);
    return repository.withTenant(auth.tenantId, async db => {
      const org = (await db.query<{ name: string; timezone: string; currency: string; day: string }>(
        `SELECT name, timezone, currency, (statement_timestamp() AT TIME ZONE timezone)::date::text AS day
           FROM financial_organizations_177 WHERE id = $1`, [auth.tenantId])).rows[0];
      if (!org) reportError(404, 'REPORT_ORGANIZATION_NOT_FOUND', 'No se encontró la institución.');
      const projection = await project(db, req, filters, org.day);
      return { ...projection, organization: org };
    }, { readOnlySnapshot: true });
  }

  return {
    async screen(req: Request) {
      return { ...await read(req, req.query), canExport: hasPermission(authOf(req), exportPermission) };
    },
    async file(req: Request) {
      const auth = authOf(req);
      if (!hasPermission(auth, exportPermission)) {
        reportError(403, 'REPORT_EXPORT_FORBIDDEN', 'No tienes permiso para exportar este reporte.');
      }
      const { format: rawFormat, ...filters } = req.query;
      const format = nativeFormat.parse(rawFormat);
      const result = await read(req, filters);
      const summary = (result.notices ?? []).map(value => ({ label: 'Alcance', value, type: 'text' as const }));
      const file = await renderDetailedReport({ ...result, summary }, format);
      await repository.withTenant(auth.tenantId, db => audit(db, auth.tenantId, auth.userId, 'REPORT_EXPORTED',
        'organization', auth.tenantId, { reportCode: code, format: format.toUpperCase(), rowCount: result.rows.length }));
      return { ...file, fileName: `${code.toLowerCase()}-${result.period.to}.${format}` };
    }
  };
}

export function handleNativeReport(work: (req: Request) => Promise<unknown>): RequestHandler {
  return async (req, res, next) => {
    try {
      res.set('Cache-Control', 'private, no-store').json(await work(req));
    } catch (error) {
      next(error);
    }
  };
}
