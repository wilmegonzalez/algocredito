import type { TablePageFormat } from '../../shared/modern-pdf.js';
import { createModernPdf, createModernTablePdf, type PdfJpeg } from '../../shared/modern-pdf.js';
import { strToU8, zipSync } from 'fflate';
import { config } from '../../core/config/environment.js';
import type { DetailedReportFormat, ReportDefinition } from './report-catalog.js';
import { csvCell, csvReportCell } from '../exports/export-catalog.js';

type Report = Record<string, any>;

/*
 * El formateador canónico de exportaciones neutraliza fórmulas (=, +, -, @)
 * en los textos que escribe la gente (nombres de clientes y cobradores). Los
 * importes del reporte son cifras: un neto negativo se escribe tal cual
 * (`csvReportCell`).
 */

export function createReportCsv(report: Report): Buffer {
  const rows: unknown[][] = [
    [`REPORTE ${config.APP_DISPLAY_NAME.toUpperCase()}`],
    ['Empresa', report.organization.name],
    ['Zona horaria', report.organization.timezone],
    ['Período', report.period.from, report.period.to],
    ['Fecha operativa', report.period.operationalDate],
    [],
    ['CARTERA'],
    ['Moneda', 'Cartera total', 'Cartera activa', 'Cartera pagada', 'Vencida', 'Capital pendiente', 'Interés generado']
  ];
  for (const item of report.portfolio) {
    rows.push([
      item.currency, item.totalPortfolio, item.activePortfolio, item.paidPortfolio,
      item.overduePortfolio, item.principalPending, item.interestGenerated
    ]);
  }
  rows.push([], ['COBROS'], ['Moneda', 'Cobrado', 'Capital', 'Interés', 'Mora y cargos']);
  for (const item of report.collections) {
    rows.push([
      item.currency, item.collections, item.capitalCollected,
      item.interestCollected, item.lateFeesAndCharges
    ]);
  }
  rows.push([], ['FLUJO DE CAJA'], ['Fecha', 'Moneda', 'Entradas', 'Salidas', 'Neto']);
  for (const item of report.cashFlow) {
    rows.push([item.date, item.currency, item.inflow, item.outflow, item.net]);
  }
  rows.push([], ['PRÉSTAMOS POR ESTADO'], ['Estado', 'Moneda', 'Cantidad', 'Monto']);
  for (const item of report.loansByStatus) {
    rows.push([item.status, item.currency, item.count, item.amount]);
  }
  rows.push([], ['DESEMPEÑO POR COBRADOR'], ['Nombre', 'Moneda', 'Préstamos', 'Clientes', 'Pagos', 'Cobrado', 'Vencido']);
  for (const item of report.collectors) {
    rows.push([
      item.name, item.currency, item.assignedLoans, item.assignedClients,
      item.payments, item.collected, item.overdue
    ]);
  }
  rows.push([], ['CLIENTES CON MAYOR ATRASO'], ['Cliente', 'Préstamo', 'Moneda', 'Días', 'Monto']);
  for (const item of report.delinquentClients) {
    rows.push([item.name, item.loanNumber, item.currency, item.daysOverdue, item.overdue]);
  }
  rows.push([], ['ANULACIONES'], ['Tipo', 'Moneda', 'Cantidad', 'Monto']);
  for (const item of report.reversals) {
    rows.push([item.type, item.currency, item.count, item.amount]);
  }
  return Buffer.from(
    `\uFEFF${rows.map((row) => row.map(csvReportCell).join(';')).join('\n')}`,
    'utf8'
  );
}

export function createReportPdf(report: Report): Buffer {
  const lines: string[] = [
    `Empresa: ${report.organization.name}`,
    `Zona horaria: ${report.organization.timezone}`,
    `Periodo: ${report.period.from} al ${report.period.to}`,
    `Fecha operativa: ${report.period.operationalDate}`,
    '',
    'CARTERA'
  ];
  for (const item of report.portfolio) {
    lines.push(
      `${item.currency}: total ${item.totalPortfolio}; activa ${item.activePortfolio}; pagada ${item.paidPortfolio}; vencida ${item.overduePortfolio}; capital pendiente ${item.principalPending}; interes generado ${item.interestGenerated}`
    );
  }
  lines.push('', 'COBROS');
  for (const item of report.collections) {
    lines.push(
      `${item.currency}: cobrado ${item.collections}; capital ${item.capitalCollected}; interes ${item.interestCollected}; mora y cargos ${item.lateFeesAndCharges}`
    );
  }
  lines.push('', 'PRESTAMOS POR ESTADO');
  for (const item of report.loansByStatus) {
    lines.push(`${item.status} - ${item.currency}: ${item.count}; ${item.amount}`);
  }
  lines.push('', 'DESEMPENO POR COBRADOR');
  for (const item of report.collectors.slice(0, 30)) {
    lines.push(
      `${item.name} - ${item.currency ?? '-'}: cobrado ${item.collected}; vencido ${item.overdue}; pagos ${item.payments}`
    );
  }
  lines.push('', 'MAYOR ATRASO');
  for (const item of report.delinquentClients.slice(0, 20)) {
    lines.push(
      `${item.name} - ${item.loanNumber}: ${item.daysOverdue} dias; ${item.currency} ${item.overdue}`
    );
  }
  lines.push('', 'BASES DE FECHA');
  for (const basis of report.dateBasis) {
    lines.push(`${basis.metric}: ${basis.basis}`);
  }
  return createModernPdf(
    `${config.APP_DISPLAY_NAME.toUpperCase()} - REPORTE OPERATIVO Y FINANCIERO`,
    lines,
    report.organization.name
  );
}

export interface DetailedExportReport {
  logo?: PdfJpeg;
  pdfPageFormat?: TablePageFormat;
  definition: Partial<ReportDefinition> & Pick<ReportDefinition, 'title' | 'description' | 'columns' | 'supportsDateRange'>;
  organization: {
    name: string;
    currency: string;
    timezone: string;
  };
  period: { from: string; to: string; operationalDate: string };
  filters: Record<string, string | null>;
  summary: Array<{
    label: string;
    value: string | number;
    type: 'money' | 'integer' | 'text';
    currency?: string;
  }>;
  rows: Record<string, unknown>[];
  selectedColumns?: readonly string[];
}

function exportValue(value: unknown): string {
  if (value == null || value === '') return '-';
  return String(value);
}

function filterDescription(filters: Record<string, string | null>): string {
  const active = Object.entries(filters)
    .filter(([, value]) => Boolean(value))
    .map(([key, value]) => `${key}: ${value}`);
  return active.length ? active.join(' | ') : 'Sin filtros adicionales';
}

/*
 * Columnas exportadas: las del catálogo y, cuando los importes no son todos de
 * la moneda de la empresa, la moneda de cada fila. La pantalla ya formatea
 * cada importe con la moneda de su fila; sin esta columna un PDF o Excel de
 * una cartera en DOP y USD mostraría cifras indistinguibles.
 */
export function exportColumns(
  report: Pick<DetailedExportReport, 'definition' | 'rows' | 'selectedColumns'> & {
    organization?: { currency?: string };
  }
) {
  const { selectedColumns } = report;
  const columns = selectedColumns
    ? report.definition.columns.filter((column) => selectedColumns.includes(column.key))
    : report.definition.columns;
  const hasMoney = columns.some((column) => column.type === 'money');
  const currencies = new Set(report.rows
    .map((row) => row.currency)
    .filter((value): value is string => typeof value === 'string' && value !== ''));
  const foreign = [...currencies].some((value) => value !== report.organization?.currency);
  if (!hasMoney || columns.some((column) => column.key === 'currency')
    || (currencies.size < 2 && !foreign)) {
    return columns;
  }
  return [...columns, { key: 'currency', label: 'Moneda', type: 'text' as const }];
}

export function createDetailedReportCsv(report: DetailedExportReport): Buffer {
  const columns = exportColumns(report);
  // Conservar las cifras de control y el alcance del reparto en las tres salidas.
  // Las columnas dedicadas conservan el ancho de todas las filas del archivo.
  const includeCutoffSummary = ['SAVINGS_INTEREST_ACTIVITY','SAVINGS_CONCENTRATION','SAVINGS_GROUP_CONCENTRATION',
    'SAVINGS_INSURED_COVERAGE','CROSS_LOAN_RECOVERY'].includes(report.definition.code ?? '');
  const headers = columns.map((column) => csvCell(column.label));
  if (includeCutoffSummary) headers.push(csvCell('Indicador'), csvCell('Valor del indicador'), csvCell('Moneda del indicador'));
  const rows = report.rows.map((row) => {
    const cells = columns.map((column) => {
      const cell = ['money', 'integer', 'number', 'percent'].includes(column.type) ? csvReportCell : csvCell;
      return cell(row[column.key]);
    });
    if (includeCutoffSummary) cells.push(csvCell(''), csvCell(''), csvCell(''));
    return cells.join(';');
  });
  if (includeCutoffSummary) {
    const blanks = columns.map(() => csvCell(''));
    for (const item of report.summary) {
      const value = item.type === 'text' ? csvCell(item.value) : csvReportCell(item.value);
      rows.push([...blanks, csvCell(item.label), value, csvCell(item.currency ?? '')].join(';'));
    }
  }
  return Buffer.from(`\uFEFF${[headers.join(';'), ...rows].join('\r\n')}\r\n`, 'utf8');
}

export function createDetailedReportPdf(report: DetailedExportReport, institutional = false): Buffer {
  const columns = exportColumns(report);
  const details = institutional ? {
    description: report.definition.description,
    generatedAt: `Generado: ${new Intl.DateTimeFormat('es-DO', { dateStyle: 'short', timeStyle: 'short',
      timeZone: report.organization.timezone }).format(new Date())} · ${report.organization.timezone}`,
    adaptiveOrientation: true,
    logo: report.logo
  } : {};
  return createModernTablePdf({
    title: report.definition.title,
    brand: report.organization.name,
    period: !institutional || report.definition.supportsDateRange
      ? `Período solicitado: ${report.period.from} al ${report.period.to}` : 'Consulta de datos vigentes',
    cutoff: `Fecha operativa: ${report.period.operationalDate} · ${report.organization.timezone}`,
    ...details,
    pageFormat: report.pdfPageFormat ?? (report.definition.code==='BRANCH_INSTITUTIONAL_GOALS' && columns.length>12 ? 'A3_LANDSCAPE' : undefined),
    filters: `Filtros: ${filterDescription(report.filters)}`,
    summary: report.summary.map((item) =>
      `${item.label}: ${item.currency ? `${item.currency} ` : ''}${item.value}`),
    columns: columns.map((column) => ({
      label: column.label,
      numeric: ['money', 'integer', 'number', 'percent'].includes(column.type),
      weight: column.type === 'text' ? 1.6 : 1
    })),
    rows: report.rows.map((row) => columns.map((column) => {
      const text = exportValue(row[column.key]);
      return column.type === 'percent' && text ? `${text}%` : text;
    }))
  });
}

const detailedRenderers = {
  pdf: { render: (report: DetailedExportReport) => createDetailedReportPdf(report, true), mime: 'application/pdf' },
  xlsx: { render: createDetailedReportXlsx, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  csv: { render: createDetailedReportCsv, mime: 'text/csv; charset=utf-8' }
} satisfies Record<DetailedReportFormat, {
  render: (report: DetailedExportReport) => Buffer | Promise<Buffer>;
  mime: string;
}>;

export async function renderDetailedReport(report: DetailedExportReport, format: DetailedReportFormat) {
  const { render, mime } = detailedRenderers[format];
  return { buffer: await render(report), mime };
}

export async function createDetailedReportXlsx(
  report: DetailedExportReport
): Promise<Buffer> {
  const exported = exportColumns(report);
  const columnCount = Math.max(exported.length, report.summary.some((item) => item.currency) ? 3 : 2);
  const rows: string[] = [];
  let rowNumber = 1;
  const addRow = (cells: Array<{ value: unknown; style?: number; type?: 'number' | 'date' }>) => {
    const content = cells.map((cell, index) => xlsxCell(
      rowNumber,
      index + 1,
      cell.value,
      cell.style ?? 0,
      cell.type
    )).join('');
    rows.push(`<row r="${rowNumber}">${content}</row>`);
    rowNumber += 1;
  };
  addRow([{ value: report.definition.title, style: 2 }]);
  addRow([{ value: 'Empresa', style: 6 }, { value: report.organization.name }]);
  addRow([{ value: 'Periodo', style: 6 }, { value: report.definition.supportsDateRange === false
    ? 'Datos vigentes' : `${report.period.from} - ${report.period.to}` }]);
  addRow([{ value: 'Fecha operativa', style: 6 }, { value: report.period.operationalDate, style: 5, type: 'date' }]);
  addRow([{ value: 'Zona horaria', style: 6 }, { value: report.organization.timezone }]);
  addRow([{ value: 'Filtros', style: 6 }, { value: filterDescription(report.filters) }]);
  addRow([]);
  for (const item of report.summary) {
    addRow([
      { value: item.label, style: 6 },
      {
        value: item.value,
        style: item.type === 'money' ? 3 : item.type === 'integer' ? 4 : 0,
        type: item.type === 'money' || item.type === 'integer' ? 'number' : undefined
      },
      ...(item.currency ? [{ value: item.currency }] : [])
    ]);
  }
  addRow([]);
  const headerRow = rowNumber;
  addRow(exported.map((column) => ({ value: column.label, style: 1 })));
  for (const source of report.rows) {
    addRow(exported.map((column) => ({
      value: column.type === 'percent' && source[column.key] != null && source[column.key] !== ''
        ? Number(source[column.key]) / 100 : source[column.key],
      style: column.type === 'money' || column.type === 'number' ? 3
        : column.type === 'integer' ? 4
          : column.type === 'date' ? 5 : column.type === 'percent' ? 7 : 0,
      type: ['money', 'integer', 'number', 'percent'].includes(column.type)
        ? 'number'
        : column.type === 'date' ? 'date' : undefined
    })));
  }
  const lastColumn = xlsxColumnName(columnCount);
  const columns = exported.map((column, index) => (
    `<col min="${index + 1}" max="${index + 1}" width="${column.type === 'text' ? 24 : 16}" customWidth="1"/>`
  )).join('');
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${headerRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
      <cols>${columns}</cols><sheetData>${rows.join('')}</sheetData>
      <autoFilter ref="A${headerRow}:${xlsxColumnName(exported.length)}${Math.max(headerRow, rowNumber - 1)}"/>
      <mergeCells count="1"><mergeCell ref="A1:${lastColumn}1"/></mergeCells>
      <pageSetup orientation="${columnCount > 5 ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0" paperSize="9"/>
      <headerFooter><oddHeader>&amp;C&amp;B${xml(report.organization.name.replaceAll('&', '&&'))}</oddHeader><oddFooter>&amp;L${xml(config.APP_DISPLAY_NAME)}&amp;C&amp;P de &amp;N&amp;R&amp;D</oddFooter></headerFooter>
    </worksheet>`;
  const created = new Date().toISOString();
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
        <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
        <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
        <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
        <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
      </Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
        <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
      </Relationships>`),
    'docProps/core.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>${xml(config.APP_DISPLAY_NAME)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created></cp:coreProperties>`),
    'docProps/app.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>${xml(config.APP_DISPLAY_NAME)}</Application></Properties>`),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Reporte" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': strToU8(xlsxStyles()),
    'xl/worksheets/sheet1.xml': strToU8(sheet)
  };
  return Buffer.from(zipSync(files, { level: 6 }));
}

/*
 * XML 1.0 no admite caracteres de control (salvo TAB, LF y CR), U+FFFE/U+FFFF
 * ni sustitutos sueltos: uno solo, pegado en un nombre o una descripción,
 * deja el libro inservible. Se omiten al escribir; el texto legible queda.
 */
const XML_INVALID_CHARACTERS =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

function xml(value: unknown): string {
  return String(value ?? '')
    .replace(XML_INVALID_CHARACTERS, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function xlsxColumnName(index: number): string {
  let value = index;
  let result = '';
  while (value > 0) {
    value -= 1;
    result = String.fromCharCode(65 + (value % 26)) + result;
    value = Math.floor(value / 26);
  }
  return result;
}

function xlsxDateSerial(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  const timestamp = Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(timestamp) ? timestamp / 86_400_000 + 25569 : null;
}

function xlsxCell(
  row: number,
  column: number,
  value: unknown,
  style: number,
  type?: 'number' | 'date'
): string {
  const reference = `${xlsxColumnName(column)}${row}`;
  if (value == null || value === '') return `<c r="${reference}" s="${style}"/>`;
  const number = type === 'date' ? xlsxDateSerial(value)
    : typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : value;
  if ((type === 'number' || type === 'date') && typeof number === 'number' && Number.isFinite(number)) {
    return `<c r="${reference}" s="${style}"><v>${number}</v></c>`;
  }
  return `<c r="${reference}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
}

function xlsxStyles(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
    <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <fonts count="3"><font><sz val="11"/><name val="Arial"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts>
      <fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF287A50"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FF183B2A"/><bgColor indexed="64"/></patternFill></fill></fills>
      <borders count="2"><border/><border><left style="thin"><color rgb="FFE2E7E3"/></left><right style="thin"><color rgb="FFE2E7E3"/></right><top style="thin"><color rgb="FFE2E7E3"/></top><bottom style="thin"><color rgb="FFE2E7E3"/></bottom></border></borders>
      <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
      <cellXfs count="8"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFill="1" applyFont="1"/><xf numFmtId="0" fontId="1" fillId="3" borderId="0" xfId="0" applyFill="1" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="1" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
      <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
    </styleSheet>`;
}
