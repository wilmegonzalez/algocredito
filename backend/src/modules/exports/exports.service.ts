import type { Request, Response } from 'express';
import { dateInTimeZone } from '../../shared/date-time.js';
import { config } from '../../core/config/environment.js';
import { canReadClientPersonalData } from '../../core/security/client-access.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { canReadArchivedClients } from '../customers/client-lifecycle.rules.js';
import { assignedPortfolioOnly, authOf, policyFor } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import {
  assertAuthorizedBranch,
  branchContextOf
} from '../branches/branch-access.service.js';
import {
  EXPORT_CATALOG,
  findExport,
  toCsv,
  visibleColumns
} from './export-catalog.js';
import * as repository from './exports.repository.js';
import { exportRequestSchema } from './exports.schemas.js';

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

function can(req: Request, permission: string): boolean {
  const auth = authOf(req);
  return hasPermission(auth, permission);
}

/**
 * Quién puede llevarse datos personales sin enmascarar.
 *
 * Es un permiso aparte de "ver": mirar una cédula en pantalla y sacarla en un
 * archivo que sale de la aplicación no son el mismo riesgo.
 */
function canExportSensitive(req: Request): boolean {
  return can(req, 'sensitive.export');
}

/** Lo que este usuario puede exportar. Alimenta el menú de exportaciones. */
export async function catalog(req: Request) {
  const sensitive = canExportSensitive(req) && canReadClientPersonalData(authOf(req).permissions);
  return {
    canExportSensitive: sensitive,
    items: EXPORT_CATALOG
      .filter((item) => can(req, item.permission) && (item.code !== 'CLIENTS' || can(req, 'clients.view')))
      .map((item) => ({
        code: item.code,
        label: item.label,
        formats: item.formats,
        columns: item.columns.map((column) => ({
          key: column.key,
          label: column.label,
          masked: Boolean(column.sensitive) && !sensitive
        }))
      }))
  };
}

/**
 * Genera y devuelve la exportación.
 *
 * El tope de filas viene del catálogo y se aplica en la propia consulta: nunca
 * se carga la tabla entera en memoria. Cuando el conjunto llega al tope, el
 * archivo lo dice en su última línea en vez de entregar un recorte silencioso.
 *
 * Toda exportación queda auditada con quién, qué y cuántas filas: es un dato
 * que sale de la aplicación y debe poder rastrearse.
 */
export async function download(req: Request, res: Response): Promise<void> {
  const auth = authOf(req);
  const data = exportRequestSchema.parse({
    ...req.query,
    code: req.params.code
  });
  const definition = findExport(data.code);
  if (!definition || !repository.hasQuery(data.code)) {
    throw controlled(
      404, 'EXPORT_NOT_FOUND', 'Esa exportación no existe.'
    );
  }
  if (!can(req, definition.permission) || (definition.code === 'CLIENTS' && !can(req, 'clients.view'))) {
    throw controlled(
      403,
      'EXPORT_FORBIDDEN',
      `No tienes permiso para exportar ${definition.label.toLowerCase()}.`
    );
  }
  if (!definition.formats.includes(data.format)) {
    throw controlled(
      422,
      'EXPORT_FORMAT_UNSUPPORTED',
      `${definition.label} no se puede exportar en ${data.format.toUpperCase()}.`
    );
  }
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  const context = branchContextOf(req);
  const sensitive = canExportSensitive(req) && canReadClientPersonalData(authOf(req).permissions);

  const rows = await repository.exportsRepository.withTenant(
    auth.tenantId,
    async (client) => repository.exportRows(client, {
      code: data.code,
      tenantId: auth.tenantId,
      branchId: data.branchId ?? context.branchId ?? null,
      // Sin sucursal concreta, el alcance son las suyas: una exportación no
      // puede sacar datos de una sucursal que el usuario no ve.
      allowedBranchIds: context.canViewAll ? [] : context.allowedBranchIds,
      limit: definition.inlineRowLimit,
      assignedOnly: definition.code !== 'CLIENTS' && assignedPortfolioOnly(req),
      userId: auth.userId,
      canReadArchivedClients: canReadArchivedClients(auth.permissions),
      // La misma fecha operativa que usan cobranza y la ficha: antes la
      // exportación de vencidas medía el atraso con la fecha del servidor.
      operationalDate: dateInTimeZone(new Date(), (await policyFor(client, auth.tenantId)).timezone)
    })
  );

  const columns = visibleColumns(definition, sensitive);
  let csv = toCsv(columns, rows, sensitive);
  const truncated = rows.length >= definition.inlineRowLimit;
  if (truncated) {
    csv += `\n"Resultado recortado en ${definition.inlineRowLimit} filas. `
      + 'Acota el filtro o la sucursal para obtener el resto."';
  }

  await repository.exportsRepository.withTenant(
    auth.tenantId,
    (client) => audit(
      client, auth.tenantId, auth.userId, 'DATA_EXPORTED',
      'export', auth.tenantId,
      {
        code: definition.code,
        format: data.format,
        rows: rows.length,
        truncated,
        sensitiveIncluded: sensitive,
        branchId: data.branchId ?? context.branchId ?? null
      }
    )
  );

  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${config.APP_SLUG}-${definition.code.toLowerCase()}-${stamp}.csv"`
  );
  res.send(csv);
}
