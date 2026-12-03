import { z } from 'zod';
import { authOf } from '../../shared/http/request-helpers.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { assertAuthorizedBranch, branchContextOf } from '../branches/branch-access.service.js';
import type { ReportColumn } from './report-catalog.js';
import { nativeReport, reportError } from './r31-native-report.js';

const query = z.object({
  from: z.iso.date().optional(), to: z.iso.date().optional(),
  branchId: z.uuid().optional(),
  direction: z.enum(['ISSUED', 'RECEIVED']).optional(),
  status: z.enum(['VALID', 'VOIDED', 'VOIDED_NUMBER']).optional(),
  documentType: z.string().regex(/^[BE]\d{2}$/).optional(),
  basis: z.enum(['ISSUE', 'VOID']).default('ISSUE')
}).strict();

const amounts = [
  ['subtotal', 'Subtotal'], ['itbis', 'ITBIS'], ['itbisWithheld', 'ITBIS retenido'], ['isrWithheld', 'ISR retenido'],
  ['selectiveTax', 'Selectivo'], ['otherTaxes', 'Otros impuestos'], ['total', 'Total documental']
] as const;
const columns: ReportColumn[] = [
  { key: 'rowType', label: 'Registro', type: 'text' }, { key: 'day', label: 'Fecha', type: 'date' },
  { key: 'ncf', label: 'NCF / e-CF', type: 'text' }, { key: 'type', label: 'Tipo', type: 'text' },
  { key: 'kind', label: 'Naturaleza', type: 'text' }, { key: 'direction', label: 'Sentido', type: 'text' },
  { key: 'status', label: 'Estado', type: 'text' }, { key: 'electronicStatus', label: 'Estado e-CF', type: 'text' },
  { key: 'modifiedNcf', label: 'NCF modificado', type: 'text' },
  { key: 'voidDay', label: 'Fecha anulación', type: 'date' }, { key: 'voidReasonCode', label: 'Código anulación', type: 'text' },
  { key: 'branch', label: 'Sucursal', type: 'text' },
  { key: 'sourceType', label: 'Origen', type: 'text' }, { key: 'entry', label: 'Asiento', type: 'text' },
  { key: 'currency', label: 'Moneda', type: 'text' },
  ...amounts.map(([key, label]) => ({ key, label, type: 'money' as const })),
  { key: 'count', label: 'Cantidad', type: 'integer' }
];

type RegisterRow = Record<string, unknown> & {
  rowType: string; currency: string | null; direction: string; status: string; kind: string; type: string;
} & Record<typeof amounts[number][0], string | null>;

export function fiscalRegisterTotals(rows: RegisterRow[]) {
  const groups = new Map<string, { row: RegisterRow; sums: bigint[]; count: number }>();
  for (const row of rows) {
    const key = JSON.stringify([row.currency, row.direction, row.status, row.kind, row.type]);
    const group = groups.get(key) ?? { row, sums: amounts.map(() => 0n), count: 0 };
    amounts.forEach(([field], i) => { if (row[field] !== null) group.sums[i]! += moneyToMinor(row[field]!); });
    group.count++;
    groups.set(key, group);
  }
  return [...groups.values()].map(({ row, sums, count }) => ({
    rowType: 'Total', currency: row.currency, direction: row.direction, status: row.status, kind: row.kind, type: row.type, count,
    ...Object.fromEntries(amounts.map(([field], i) => [field, row.currency ? minorToMoneyText(sums[i]!) : null]))
  }));
}

export const fiscalRegister = nativeReport('FISCAL_REGISTER_INTERNAL', 'fiscal.reports.export', async (db, req, input, day) => {
  const { tenantId } = authOf(req);
  const data = query.parse(input);
  const from = data.from ?? `${day.slice(0, 7)}-01`;
  const to = data.to ?? day;
  if (from > to || to > day) reportError(422, 'REPORT_RANGE_INVALID', 'Indica un período válido hasta el día operativo.');
  const scope = branchContextOf(req);
  const branch = scope.branchId ?? data.branchId;
  if (data.branchId) assertAuthorizedBranch(req, data.branchId);
  if (scope.branchId && data.branchId && scope.branchId !== data.branchId) {
    reportError(403, 'BRANCH_ACCESS_DENIED', 'El filtro debe corresponder al contexto de sucursal activo.');
  }
  const all = scope.mode === 'ALL' && scope.canViewAll && !branch;
  if (!all && !branch) reportError(403, 'BRANCH_ACCESS_DENIED', 'Selecciona una sucursal autorizada.');
  const result = await db.query<RegisterRow>(`
    WITH facts AS (
      SELECT 'Comprobante' AS "rowType", d.id, d.ncf, d.document_type::text AS type, d.document_kind::text AS kind,
        d.direction::text, d.status::text, d.ecf_status::text AS "electronicStatus", d.modified_ncf AS "modifiedNcf",
        d.void_date::text AS "voidDay", d.void_reason_code AS "voidReasonCode",
        CASE WHEN $7 = 'VOID' THEN d.void_date ELSE d.issue_date END AS business_day,
        b.name AS branch, d.source_type::text AS "sourceType", j.entry_number::text AS entry, d.currency::text,
        d.subtotal::text, d.itbis_amount::text AS itbis, d.itbis_withheld::text AS "itbisWithheld",
        d.isr_withheld::text AS "isrWithheld", d.selective_tax::text AS "selectiveTax",
        d.other_taxes::text AS "otherTaxes", d.total_amount::text AS total
      FROM fiscal_documents d
      LEFT JOIN branches b ON (b.tenant_id, b.id) = (d.tenant_id, d.branch_id)
      LEFT JOIN accounting_journal_entries j ON (j.tenant_id, j.id) = (d.tenant_id, d.journal_entry_id)
      WHERE d.tenant_id=$1 AND ($2::uuid IS NULL OR d.branch_id=$2)
      UNION ALL
      SELECT 'Anulación de secuencia', v.id, v.ncf, seq.document_type, 'UNUSED_NUMBER', 'ISSUED', 'VOIDED_NUMBER',
        NULL, NULL, v.void_date::text, v.void_reason_code, v.void_date, NULL, 'fiscal_ncf_void', NULL, NULL,
        NULL, NULL, NULL, NULL, NULL, NULL, NULL
      FROM fiscal_ncf_voids v JOIN fiscal_ncf_sequences seq ON (seq.tenant_id, seq.id)=(v.tenant_id, v.sequence_id)
      WHERE v.tenant_id=$1 AND $8::boolean
    )
    SELECT *, business_day::text AS day FROM facts
    WHERE business_day BETWEEN $3::date AND $4::date AND ($5::text IS NULL OR direction=$5)
      AND ($6::text IS NULL OR status=$6) AND ($9::text IS NULL OR type=$9)
    ORDER BY business_day DESC, ncf, id LIMIT 2001`,
  [tenantId, branch ?? null, from, to, data.direction ?? null, data.status ?? null,
    data.basis, all, data.documentType ?? null]);
  if (result.rows.length > 2000) reportError(422, 'REPORT_LIMIT', 'Acota el período o los filtros a 2.000 registros.');
  return {
    definition: { title: 'Registro fiscal interno', description: 'Comprobantes y anulaciones registrados en el sistema.', columns, supportsDateRange: true },
    pdfPageFormat: 'A2_LANDSCAPE',
    period: { from, to, operationalDate: day },
    filters: { Sucursal: branch ?? null, Sentido: data.direction ?? null, Estado: data.status ?? null,
      Tipo: data.documentType ?? null, Fecha: data.basis },
    notices: ['Uso interno. Los importes son documentales, en moneda original, por tipo, estado y sentido.',
      ...(all ? [] : ['Las anulaciones de secuencias institucionales solo aparecen con todas las sucursales.'])],
    rows: [...result.rows, ...fiscalRegisterTotals(result.rows)]
  };
});
