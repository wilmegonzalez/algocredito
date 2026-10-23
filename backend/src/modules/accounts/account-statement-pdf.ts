import { ellipsize, textWidth } from '../receipts/receipt-pdf.service.js';
import { formatDate, formatMoney } from './account-statement.rules.js';

/**
 * PDF del estado de cuenta (plantilla ACCOUNT_STATEMENT_V1).
 *
 * Función pura del snapshot: no lee el reloj ni la base, no incluye fecha de
 * creación ni identificadores aleatorios. Con el mismo snapshot produce los
 * mismos bytes, así la reimpresión se demuestra idéntica comparando su SHA-256
 * con el registrado al emitir. Se escribe sin librería, como los recibos y los
 * contratos, y reutiliza las métricas de Helvetica de los recibos para alinear
 * importes a la derecha y recortar sin invadir columnas.
 *
 * Paginación: cada página repite encabezado institucional, encabezado de la
 * tabla y pie con «Página X de Y»; una fila nunca se corta entre páginas.
 */
export interface StatementMovement {
  sequence: string;
  operationalDate: string;
  recordedAt: string | null;
  kind: string;
  concept: string;
  voucher: string | null;
  cashOperation: string | null;
  /** 169: cuenta contraparte enmascarada de una transferencia. */
  counterpart?: string | null;
  /** 170: recibo REC y número del préstamo de un pago desde la cuenta. */
  loanReceipt?: string | null;
  loanNumber?: string | null;
  /** 173: período de intereses acreditado, `AAAA-MM-DD/AAAA-MM-DD`. */
  interestPeriod?: string | null;
  credit: string | null;
  debit: string | null;
  balanceAfter: string;
  original: { voucher: string | null; operationalDate: string } | null;
  reversedBy: { voucher: string | null; operationalDate: string } | null;
}

export interface StatementSnapshot {
  templateVersion: string;
  statementId: string;
  statementNumber: string;
  issuedAt: string;
  issuedAtLocal: string;
  timezone: string;
  company: { name: string; legalName: string | null; taxIdType: string | null; taxId: string | null;
    address: string | null; phone: string | null; email: string | null; logoConfigured: boolean };
  branch: { name: string | null };
  holder: { name: string; documentType: string | null; identification: string | null };
  account: { id: string; number: string; productName: string; productCode: string; productVersion: number;
    currency: string; status: string; statusLabel: string };
  period: { from: string; to: string };
  summary: { openingBalance: string; totalCredits: string; totalDebits: string; closingBalance: string;
    movementCount: number; creditCount: number; debitCount: number };
  movements: StatementMovement[];
  cutoffSequence: string | null;
  notes: string[];
}

type Color = readonly [number, number, number];
const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = 40;
const CONTENT = PAGE.width - MARGIN * 2;
const BRAND: Color = [0.08, 0.42, 0.27];
const BRAND_DARK: Color = [0.07, 0.25, 0.18];
const INK: Color = [0.13, 0.18, 0.16];
const MUTED: Color = [0.39, 0.46, 0.42];
const WASH: Color = [0.94, 0.97, 0.95];
const ZEBRA: Color = [0.975, 0.985, 0.98];
const RULE: Color = [0.84, 0.89, 0.86];
const NEGATIVE: Color = [0.62, 0.16, 0.12];
const FOOTER_TOP = 58;
const ROW_HEIGHT = 25;

const WIN_ANSI: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89,
  'Š': 0x8A, '‹': 0x8B, 'Œ': 0x8C, 'Ž': 0x8E, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95,
  '–': 0x96, '—': 0x97, '˜': 0x98, '™': 0x99, 'š': 0x9A, '›': 0x9B, 'œ': 0x9C, 'ž': 0x9E, 'Ÿ': 0x9F
};

function pdfString(value: string): string {
  let out = '';
  for (const character of String(value ?? '')) {
    const code = character.codePointAt(0) ?? 63;
    const byte = code <= 0x7F || (code >= 0xA0 && code <= 0xFF) ? code : WIN_ANSI[character] ?? 0x3F;
    if (byte === 0x28) out += '\\(';
    else if (byte === 0x29) out += '\\)';
    else if (byte === 0x5C) out += '\\\\';
    else if (byte < 32 || byte > 126) out += `\\${byte.toString(8).padStart(3, '0')}`;
    else out += String.fromCharCode(byte);
  }
  return out;
}
const rgb = (color: Color) => color.map(value => value.toFixed(3)).join(' ');
const n = (value: number) => value.toFixed(2);

class Canvas {
  readonly ops: string[] = [];
  rect(x: number, y: number, width: number, height: number, fill: Color) {
    this.ops.push(`${rgb(fill)} rg ${n(x)} ${n(y)} ${n(width)} ${n(height)} re f`);
  }
  frame(x: number, y: number, width: number, height: number, stroke: Color) {
    this.ops.push(`${rgb(stroke)} RG 0.6 w ${n(x)} ${n(y)} ${n(width)} ${n(height)} re S`);
  }
  line(x: number, y: number, width: number, stroke: Color, thickness = 0.6) {
    this.ops.push(`${rgb(stroke)} RG ${thickness} w ${n(x)} ${n(y)} m ${n(x + width)} ${n(y)} l S`);
  }
  text(value: string, x: number, y: number, size: number, fill: Color = INK, bold = false) {
    this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb(fill)} rg ${n(x)} ${n(y)} Td (${pdfString(value)}) Tj ET`);
  }
  /** Texto alineado a la derecha de `right`. */
  right(value: string, right: number, y: number, size: number, fill: Color = INK, bold = false) {
    this.text(value, right - textWidth(value, size, bold), y, size, fill, bold);
  }
  clipped(value: string, x: number, y: number, width: number, size: number, fill: Color = INK, bold = false) {
    this.text(ellipsize(value, width, size, bold), x, y, size, fill, bold);
  }
}

function makePdf(streams: string[]): Buffer {
  const count = streams.length;
  const fontRegular = 3 + count * 2, fontBold = fontRegular + 1;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${streams.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${count} >>`];
  streams.forEach((stream, index) => {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] `
      + `/Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >> >> /Contents ${4 + index * 2} 0 R >>`,
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
  });
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  let output = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(output, 'latin1'));
    output += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(output, 'latin1');
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  output += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(output, 'latin1');
}

// Columnas del detalle (suman el ancho útil).
const COLUMNS = { date: 54, concept: 176, reference: 101, debit: 60, credit: 60, balance: 64.28 };
const X = {
  date: MARGIN,
  concept: MARGIN + COLUMNS.date,
  reference: MARGIN + COLUMNS.date + COLUMNS.concept,
  debitRight: MARGIN + COLUMNS.date + COLUMNS.concept + COLUMNS.reference + COLUMNS.debit,
  creditRight: MARGIN + COLUMNS.date + COLUMNS.concept + COLUMNS.reference + COLUMNS.debit + COLUMNS.credit,
  balanceRight: MARGIN + CONTENT
};
const PAD = 5;

function moneyColor(value: string): Color { return value.startsWith('-') ? NEGATIVE : INK; }

function header(page: Canvas, s: StatementSnapshot, continuation: boolean): number {
  page.rect(0, PAGE.height - 7, PAGE.width, 7, BRAND);
  let y = PAGE.height - 36;
  page.clipped(s.company.name, MARGIN, y, CONTENT - 200, 14, BRAND_DARK, true);
  page.right('ESTADO DE CUENTA', MARGIN + CONTENT, y + 1, 12, BRAND_DARK, true);
  y -= 14;
  const legal = [s.company.legalName && s.company.legalName !== s.company.name ? s.company.legalName : null,
    s.company.taxId ? `${s.company.taxIdType ?? 'RNC'} ${s.company.taxId}` : null].filter(Boolean).join(' · ');
  if (legal) page.clipped(legal, MARGIN, y, CONTENT - 200, 8, MUTED);
  page.right(s.statementNumber, MARGIN + CONTENT, y, 9, INK, true);
  y -= 11;
  const contact = [s.company.address, s.company.phone, s.company.email].filter(Boolean).join(' · ');
  if (contact) page.clipped(contact, MARGIN, y, CONTENT - 200, 8, MUTED);
  page.right(`Emitido ${formatDate(s.issuedAtLocal)} ${s.issuedAtLocal.slice(11, 16)}`, MARGIN + CONTENT, y, 8, MUTED);
  y -= 10;
  page.line(MARGIN, y, CONTENT, BRAND, 1.2);
  y -= 14;
  if (continuation) {
    page.clipped(`${s.holder.name} · Cuenta ${s.account.number} · ${formatDate(s.period.from)} al ${formatDate(s.period.to)}`,
      MARGIN, y, CONTENT - 90, 8.5, INK, true);
    page.right('Continuación', MARGIN + CONTENT, y, 8, MUTED, true);
    y -= 14;
  }
  return y;
}

function card(page: Canvas, x: number, top: number, width: number, title: string, rows: Array<[string, string]>): number {
  const height = 22 + rows.length * 13 + 6;
  page.rect(x, top - height, width, height, WASH);
  page.rect(x, top - height, 2.5, height, BRAND);
  page.text(title.toLocaleUpperCase('es'), x + 10, top - 14, 7.5, BRAND_DARK, true);
  let y = top - 28;
  for (const [label, value] of rows) {
    page.text(label, x + 10, y, 7.5, MUTED);
    page.clipped(value, x + 82, y, width - 92, 8.5, INK, true);
    y -= 13;
  }
  return top - height;
}

function summary(page: Canvas, top: number, s: StatementSnapshot): number {
  const boxes: Array<[string, string, string]> = [
    ['Saldo inicial', s.summary.openingBalance, `Al cierre del ${formatDate(previousDay(s.period.from))}`],
    ['Créditos del período', s.summary.totalCredits, `${s.summary.creditCount} movimiento(s)`],
    ['Débitos del período', s.summary.totalDebits, `${s.summary.debitCount} movimiento(s)`],
    ['Saldo final', s.summary.closingBalance, `Al cierre del ${formatDate(s.period.to)}`]
  ];
  const gap = 8, width = (CONTENT - gap * 3) / 4, height = 50;
  boxes.forEach(([label, value, hint], index) => {
    const x = MARGIN + index * (width + gap);
    const last = index === boxes.length - 1;
    page.rect(x, top - height, width, height, last ? BRAND : WASH);
    page.text(label.toLocaleUpperCase('es'), x + 9, top - 14, 6.8, last ? [1, 1, 1] : MUTED, true);
    const amount = `${formatMoney(value)} ${s.account.currency}`;
    page.right(amount, x + width - 9, top - 31, 11.5, last ? [1, 1, 1] : moneyColor(value), true);
    page.clipped(hint, x + 9, top - 43, width - 18, 6.8, last ? [0.9, 0.96, 0.92] : MUTED);
  });
  return top - height;
}

function tableHeader(page: Canvas, top: number): number {
  page.rect(MARGIN, top - 18, CONTENT, 18, BRAND_DARK);
  const y = top - 12;
  const white: Color = [1, 1, 1];
  page.text('Fecha', X.date + PAD, y, 7.5, white, true);
  page.text('Concepto', X.concept + PAD, y, 7.5, white, true);
  page.text('Referencia', X.reference + PAD, y, 7.5, white, true);
  page.right('Débito', X.debitRight - PAD, y, 7.5, white, true);
  page.right('Crédito', X.creditRight - PAD, y, 7.5, white, true);
  page.right('Saldo', X.balanceRight - PAD, y, 7.5, white, true);
  return top - 18;
}

function previousDay(date: string): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const value = new Date(Date.UTC(year, month - 1, day - 1));
  return value.toISOString().slice(0, 10);
}

function movementRow(page: Canvas, top: number, m: StatementMovement, zebra: boolean) {
  if (zebra) page.rect(MARGIN, top - ROW_HEIGHT, CONTENT, ROW_HEIGHT, ZEBRA);
  const first = top - 10, second = top - 20;
  page.text(formatDate(m.operationalDate), X.date + PAD, first, 8, INK);
  page.clipped(m.concept, X.concept + PAD, first, COLUMNS.concept - PAD * 2, 8, INK, true);
  const detail = m.original ? `Revierte ${m.original.voucher ?? 'movimiento'} del ${formatDate(m.original.operationalDate)}`
    : m.reversedBy ? `Reversado por ${m.reversedBy.voucher ?? 'compensación'} del ${formatDate(m.reversedBy.operationalDate)}`
      : m.recordedAt ? `Registrado ${formatDate(m.recordedAt)} ${m.recordedAt.slice(11, 16)}` : '';
  if (detail) page.clipped(detail, X.concept + PAD, second, COLUMNS.concept - PAD * 2, 6.8, MUTED);
  page.clipped(m.voucher ?? '—', X.reference + PAD, first, COLUMNS.reference - PAD * 2, 8, INK);
  const secondReference = m.cashOperation ?? (m.counterpart ? `Cuenta ${m.counterpart}`
    : m.loanReceipt ? `${m.loanReceipt}${m.loanNumber ? ` · ${m.loanNumber}` : ''}`
      : m.interestPeriod ? `Período ${m.interestPeriod.split('/').map(formatDate).join(' a ')}` : null);
  if (secondReference) page.clipped(secondReference, X.reference + PAD, second, COLUMNS.reference - PAD * 2, 6.8, MUTED);
  if (m.debit) page.right(formatMoney(m.debit), X.debitRight - PAD, first, 8, INK);
  if (m.credit) page.right(formatMoney(m.credit), X.creditRight - PAD, first, 8, INK);
  page.right(formatMoney(m.balanceAfter), X.balanceRight - PAD, first, 8, moneyColor(m.balanceAfter), true);
  page.line(MARGIN, top - ROW_HEIGHT, CONTENT, RULE, 0.35);
}

export interface RenderedStatement { pdf: Buffer; pages: number }

export function renderStatementPdf(s: StatementSnapshot): RenderedStatement {
  const pages: Canvas[] = [];
  let page = new Canvas();
  pages.push(page);
  let y = header(page, s, false);

  // Titular y período.
  const leftWidth = CONTENT * 0.62 - 4, rightWidth = CONTENT - leftWidth - 8;
  const holderRows: Array<[string, string]> = [
    ['Titular', s.holder.name],
    ['Identificación', s.holder.identification ? `${s.holder.documentType ?? 'Documento'} ${s.holder.identification}` : 'No indicada'],
    ['Cuenta', s.account.number],
    ['Producto', `${s.account.productName} (${s.account.productCode} v${s.account.productVersion})`],
    ['Moneda · estado', `${s.account.currency} · ${s.account.statusLabel}`]
  ];
  const periodRows: Array<[string, string]> = [
    ['Desde', formatDate(s.period.from)], ['Hasta', formatDate(s.period.to)],
    ['Movimientos', String(s.summary.movementCount)], ['Sucursal', s.branch.name ?? '—'], ['Zona horaria', s.timezone]
  ];
  const bottomLeft = card(page, MARGIN, y, leftWidth, 'Cliente y cuenta', holderRows);
  const bottomRight = card(page, MARGIN + leftWidth + 8, y, rightWidth, 'Período', periodRows);
  y = Math.min(bottomLeft, bottomRight) - 12;
  y = summary(page, y, s) - 18;
  page.text('DETALLE DE MOVIMIENTOS', MARGIN, y, 8.5, BRAND_DARK, true);
  page.right('Saldo contable posterior a cada movimiento, en orden de fecha operativa', MARGIN + CONTENT, y, 6.8, MUTED);
  y = tableHeader(page, y - 6);

  const newPage = () => {
    page = new Canvas();
    pages.push(page);
    y = tableHeader(page, header(page, s, true) - 2);
  };
  if (!s.movements.length) {
    page.text('Sin movimientos en el período. El saldo final es igual al saldo inicial.', MARGIN + PAD, y - 16, 8.5, MUTED);
    y -= ROW_HEIGHT;
  }
  s.movements.forEach((movement, index) => {
    if (y - ROW_HEIGHT < FOOTER_TOP + 8) newPage();
    movementRow(page, y, movement, index % 2 === 1);
    y -= ROW_HEIGHT;
  });

  // Totales y notas: siempre completos en una página.
  const notesHeight = 30 + s.notes.length * 10;
  if (y - notesHeight < FOOTER_TOP + 8) newPage();
  page.rect(MARGIN, y - 20, CONTENT, 20, WASH);
  page.text('Totales del período', X.concept + PAD, y - 13, 8, BRAND_DARK, true);
  page.right(formatMoney(s.summary.totalDebits), X.debitRight - PAD, y - 13, 8, INK, true);
  page.right(formatMoney(s.summary.totalCredits), X.creditRight - PAD, y - 13, 8, INK, true);
  page.right(formatMoney(s.summary.closingBalance), X.balanceRight - PAD, y - 13, 8, moneyColor(s.summary.closingBalance), true);
  y -= 34;
  for (const note of s.notes) {
    page.clipped(note, MARGIN, y, CONTENT, 7, MUTED);
    y -= 10;
  }

  const total = pages.length;
  pages.forEach((canvas, index) => {
    canvas.line(MARGIN, FOOTER_TOP - 14, CONTENT, RULE);
    canvas.clipped(`${s.statementNumber} · Identificador ${s.statementId} · Plantilla ${s.templateVersion}`,
      MARGIN, FOOTER_TOP - 26, CONTENT - 80, 6.8, MUTED);
    canvas.clipped(`Emitido el ${formatDate(s.issuedAtLocal)} a las ${s.issuedAtLocal.slice(11, 16)} (${s.timezone}) · ${s.company.name} · Generado por AlgoCrédito`,
      MARGIN, FOOTER_TOP - 36, CONTENT - 80, 6.8, MUTED);
    canvas.right(`Página ${index + 1} de ${total}`, MARGIN + CONTENT, FOOTER_TOP - 26, 7.5, INK, true);
  });
  return { pdf: makePdf(pages.map(canvas => canvas.ops.join('\n'))), pages: total };
}
