import type { Request } from 'express';
import { runWithBranchContext } from '../../core/database/branch-request-context.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { SYSTEM_ACTOR_IDS } from '../../shared/system-actors.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { audit } from '../../shared/utils.js';
import { renderDetailedReport } from '../reports/report-export.service.js';
import { nativeFormat } from '../reports/r31-native-report.js';
import type { ReportColumn } from '../reports/report-catalog.js';
import { toCsv, type ExportColumn } from '../exports/export-catalog.js';
import {
  filterOptions, findSodOperations, namesFor, sodSupervisionRepository, type SodRow
} from './sod-supervision.repository.js';
import {
  SOD_CONTROLS, SOD_EXPORT_MAX_ROWS, sodQuerySchema, type SodControl, type SodQuery
} from './sod-supervision.schemas.js';

/**
 * Supervisión de segregación de funciones (C-07, fase 3): solo observa. No bloquea, no cambia datos ni decide
 * si algo es fraude; dice quién hizo cada paso y si fue la misma persona.
 *
 * Quién lo ve: `audit.view` (ruta) y acceso a toda la empresa, sin límite de cartera, igual que la información de
 * cierres (C-12): una persona con alcance parcial vería operaciones de sucursales o carteras ajenas. Además, cada
 * control exige la consulta de su dominio; los que no se pueden ver no se consultan y se dicen.
 */
const CONTROL_PERMISSION: Record<SodControl, string> = {
  C07A: 'accounting.view', C07B: 'accounting.view', C07C: 'accounting.view', C07D: 'accounting.view',
  C07E: 'payments.view', C07F: 'loans.view', C07H: 'payroll.view', C07I: 'cash.view'
};
const ALL_BRANCHES = { mode: 'ALL' as const, branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] };

function fail(status: number, code: string, message: string): never {
  throw { status, code, message };
}

function authorize(req: Request) {
  if (!branchContextOf(req).canViewAll) {
    fail(403, 'SOD_COMPANY_SCOPE_REQUIRED', 'La supervisión de funciones es de toda la empresa: requiere acceso a todas las sucursales.');
  }
  if (assignedPortfolioOnly(req)) {
    fail(403, 'SOD_PORTFOLIO_SCOPE', 'La supervisión de funciones no está disponible con acceso limitado a una cartera.');
  }
  const auth = authOf(req);
  const allowed = SOD_CONTROLS.filter((control) => hasPermission(auth, CONTROL_PERMISSION[control]));
  return { auth, allowed, omitted: SOD_CONTROLS.filter((control) => !allowed.includes(control)) };
}

async function query(req: Request, data: SodQuery, limit: number, offset: number, withOptions = false) {
  const { auth, allowed, omitted } = authorize(req);
  const controls = (data.controls?.length ? data.controls : [...SOD_CONTROLS]).filter((control) => allowed.includes(control));
  return runWithBranchContext(ALL_BRANCHES as never, () => sodSupervisionRepository.withTenant(auth.tenantId, async (client) => {
    const options = withOptions ? await filterOptions(client, auth.tenantId, [...SYSTEM_ACTOR_IDS]) : undefined;
    if (!controls.length) return { controls, omitted, total: 0, summary: [], rows: [] as Array<ReturnType<typeof present>>, options };
    const result = await findSodOperations(client, {
      tenantId: auth.tenantId, from: data.from, to: data.to, controls, systemActorIds: [...SYSTEM_ACTOR_IDS],
      classification: data.classification, branchId: data.branchId, actorId: data.actorId, search: data.search, limit, offset
    });
    const userIds = [...new Set(result.rows.flatMap((row) => row.steps.flatMap((item) => item.actorIds)))];
    const branchIds = [...new Set(result.rows.map((row) => row.branchId).filter((id): id is string => Boolean(id)))];
    const names = await namesFor(client, auth.tenantId, userIds, branchIds);
    return { controls, omitted, total: result.total, summary: result.summary, rows: result.rows.map((row) => present(row, names)), options };
  }, { readOnlySnapshot: true }));
}

function present(row: SodRow, names: Awaited<ReturnType<typeof namesFor>>) {
  const systemIds = new Set<string>(SYSTEM_ACTOR_IDS);
  return {
    ...row,
    branchName: row.branchId ? names.branches.get(row.branchId) ?? null : null,
    steps: row.steps.map((item) => ({
      ...item,
      actors: item.actorIds.map((id) => ({ id, name: names.users.get(id) ?? null, system: systemIds.has(id) }))
    }))
  };
}

export async function listSodOperations(req: Request) {
  const data = sodQuerySchema.parse(req.query);
  const result = await query(req, data, data.limit, (data.page - 1) * data.limit, true);
  return { ...result, page: data.page, limit: data.limit, from: data.from, to: data.to };
}

const STEP_LABEL: Record<string, string> = {
  REGISTERED_AND_PAID: 'Registró y pagó', REGISTERED: 'Registró', PAID: 'Pagó', OPENED: 'Abrió', MATCHED: 'Concilió',
  CLOSED: 'Cerró', REOPENED: 'Reabrió', REVERSED: 'Revirtió', RECORDED: 'Registró', VOIDED: 'Anuló', APPROVED: 'Aprobó',
  DISBURSED: 'Desembolsó', CALCULATED: 'Calculó'
};
const CLASSIFICATION_LABEL = { SAME_PERSON: 'Misma persona', SEPARATED: 'Funciones separadas', INSUFFICIENT: 'Sin evidencia suficiente' };
const COLUMNS: ExportColumn[] = [
  { key: 'occurredAt', label: 'Fecha' }, { key: 'control', label: 'Control' }, { key: 'classification', label: 'Resultado' },
  { key: 'reference', label: 'Referencia' }, { key: 'branch', label: 'Sucursal' }, { key: 'currency', label: 'Moneda' },
  { key: 'amount', label: 'Importe' }, { key: 'steps', label: 'Pasos' }, { key: 'note', label: 'Detalle' },
  { key: 'operationId', label: 'Identificador' }
];

/** Todo el resultado filtrado; si supera el tope se rechaza para que se acote, no se recorta en silencio. */
async function exportProjection(req: Request, data: SodQuery) {
  const result = await query(req, data, SOD_EXPORT_MAX_ROWS + 1, 0);
  if (result.total > SOD_EXPORT_MAX_ROWS || result.total !== result.rows.length) {
    fail(422, 'SOD_EXPORT_TOO_LARGE', `El resultado supera ${SOD_EXPORT_MAX_ROWS} operaciones: acota el período o los filtros.`);
  }
  const rows = result.rows.map((row) => ({
    occurredAt: row.occurredAt, control: row.control, classification: CLASSIFICATION_LABEL[row.classification],
    reference: row.reference, branch: row.branchName ?? '', currency: row.currency ?? '', amount: row.amount ?? '',
    steps: row.steps.map((item) => `${STEP_LABEL[item.step] ?? item.step}: ${item.actors.map((actor) => actor.name ?? actor.id).join(', ') || 'sin registro'}`).join(' | '),
    note: row.note, operationId: row.operationId
  }));
  return { rows, total: result.total };
}

export async function exportSodOperations(req: Request) {
  const data = sodQuerySchema.parse(req.query);
  const { rows } = await exportProjection(req, data);
  const auth = authOf(req);
  const csv = toCsv(COLUMNS, rows, true);
  await recordExport(auth, 'CSV', rows.length);
  return csv;
}

function recordExport(auth: ReturnType<typeof authOf>, format: string, rowCount: number) {
  return sodSupervisionRepository.withTenant(auth.tenantId, db => audit(db, auth.tenantId, auth.userId,
    'REPORT_EXPORTED', 'organization', auth.tenantId, { reportCode: 'SOD_SUPERVISION', format, rowCount }));
}

export async function exportSodReport(req: Request) {
  const auth = authOf(req);
  if (!hasPermission(auth, 'reports.export')) fail(403, 'REPORT_EXPORT_FORBIDDEN', 'No tienes permiso para exportar reportes.');
  const { format: rawFormat, ...filters } = req.query;
  const format = nativeFormat.parse(rawFormat);
  const data = sodQuerySchema.parse(filters);
  const { rows, total } = await exportProjection(req, data);
  const organization = await sodSupervisionRepository.withTenant(auth.tenantId, async db =>
    (await db.query<{ name: string; timezone: string; currency: string; day: string }>(
      `SELECT name, timezone, currency, (statement_timestamp() AT TIME ZONE timezone)::date::text AS day
       FROM financial_organizations_177 WHERE id=$1`, [auth.tenantId])).rows[0]!);
  const columns: ReportColumn[] = COLUMNS.map(({ key, label }) => ({
    key, label, type: key === 'amount' ? 'money' : 'text'
  }));
  const file = await renderDetailedReport({
    definition: { title: 'Supervisión de funciones', description: 'Pasos documentados de operaciones sensibles.',
      columns, supportsDateRange: true },
    organization,
    period: { from: data.from, to: data.to, operationalDate: organization.day },
    filters: { Controles: data.controls?.join(', ') ?? null, Resultado: data.classification ?? null,
      Sucursal: data.branchId ?? null, Usuario: data.actorId ?? null },
    summary: [{ label: 'Operaciones', value: total, type: 'integer' }],
    rows
  }, format);
  await recordExport(auth, format.toUpperCase(), rows.length);
  return { ...file, fileName: `supervision-funciones-${data.from}-${data.to}.${format}` };
}
