/**
 * Composición del contrato (`pdfLayoutVersion` 3).
 *
 * El cuerpo es texto libre de una plantilla editable, así que aquí nada se
 * coloca en columnas por el hecho de contener dos puntos: los párrafos fluyen
 * y las medidas salen de las métricas reales de Helvetica. Solo se presenta:
 * ninguna palabra del texto cambia y este módulo no calcula importes.
 *
 * Es determinista a partir del snapshot, porque la descarga reconstruye el PDF
 * y exige su SHA-256. Una vez emitidos contratos con esta versión, cualquier
 * cambio visual necesita una versión nueva.
 */
import {
  BRAND, BRAND_DARK, INK, MARGIN, MUTED, PAGE, RULE, WASH,
  PageCanvas, isSection, makePdf
} from '../../shared/modern-pdf.js';

export interface ContractLayoutInput {
  title: string;
  brand: string;
  contractVersion: number;
  generatedAt: string;
  operationalDate: string;
  renderedText: string;
  schedule: ReadonlyArray<{
    installmentNumber: number;
    dueDate: string;
    principalAmount: number;
    interestAmount: number;
    totalAmount: number;
    balanceAfter: number;
  }>;
}

export type ContractBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'paragraph'; text: string; label?: string }
  | { kind: 'signatures'; labels: string[] };

const CONTENT_WIDTH = PAGE.width - MARGIN * 2;
const BODY_SIZE = 10;
const BODY_LEADING = 14.5;
const PARAGRAPH_GAP = 7;
const PAGE_BOTTOM = 62;
/** Una línea más corta no parece partida a mano: se respeta el salto del autor. */
const HARD_WRAP_MIN_LENGTH = 50;

const widths = (spec: string): number[] => spec.split(' ').map(Number);
// Métricas AFM de Helvetica para ASCII 32–126, en milésimas del tamaño de letra.
const REGULAR = widths('278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584');
const BOLD = widths('278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584');
const SPECIAL: Record<string, number> = { '—': 1000, '–': 556, '•': 350, '…': 1000, '€': 556, '‘': 222, '’': 222, '“': 333, '”': 333, '°': 400, 'º': 365, 'ª': 370 };

/** Ancho real en puntos; las letras acentuadas miden lo mismo que su base. */
export function helveticaWidth(value: string, size: number, bold = false): number {
  const table = bold ? BOLD : REGULAR;
  let total = 0;
  for (const character of value) {
    const special = SPECIAL[character];
    if (special !== undefined) { total += special; continue; }
    const base = character.normalize('NFD').codePointAt(0) ?? 63;
    total += table[base - 32] ?? 556;
  }
  return (total / 1000) * size;
}

function splitLongWord(word: string, maxWidth: number, size: number, bold: boolean): string[] {
  const parts: string[] = [];
  let segment = '';
  for (const character of word) {
    if (segment && helveticaWidth(segment + character, size, bold) > maxWidth) {
      parts.push(segment);
      segment = character;
    } else {
      segment += character;
    }
  }
  if (segment) parts.push(segment);
  return parts;
}

/** `firstLineReserve` deja sitio cuando el inicio de la línea va en negrita. */
function wrapText(
  value: string,
  maxWidth: number,
  size: number,
  bold = false,
  firstLineReserve = 0
): string[] {
  const lines: string[] = [];
  let line = '';
  const limit = (): number => maxWidth - (lines.length === 0 ? firstLineReserve : 0);
  for (const word of value.split(/\s+/).filter(Boolean)) {
    const candidate = line ? `${line} ${word}` : word;
    if (helveticaWidth(candidate, size, bold) <= limit()) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    if (helveticaWidth(word, size, bold) <= limit()) {
      line = word;
      continue;
    }
    const parts = splitLongWord(word, maxWidth - firstLineReserve, size, bold);
    lines.push(...parts.slice(0, -1));
    line = parts.at(-1) ?? '';
  }
  if (line) lines.push(line);
  return lines;
}

const isSignatureRule = (line: string): boolean => /^_{3,}(\s+_{3,})*$/.test(line);
const isListItem = (line: string): boolean => /^([-•*–—]|\d+[.)]|[a-zA-Z][.)])\s/.test(line);

function continuesParagraph(previous: string, next: string): boolean {
  return previous.length >= HARD_WRAP_MIN_LENGTH
    && !/[.:;!?]$/.test(previous)
    && !isListItem(next);
}

function paragraph(text: string): ContractBlock {
  // Sin comas ni puntos: «…, destinado a: X» es una frase, no una etiqueta.
  const match = /^([^:,;.]{2,40}:)\s+\S/.exec(text);
  return match ? { kind: 'paragraph', text, label: match[1]! } : { kind: 'paragraph', text };
}

/** Separa el cuerpo en bloques sin alterar ninguna palabra. */
export function parseContractBody(renderedText: string): ContractBlock[] {
  const source = renderedText.split(/\r?\n/);
  const blocks: ContractBlock[] = [];
  let current = '';
  let lastLine = '';
  const flush = (): void => {
    if (current) blocks.push(paragraph(current));
    current = '';
    lastLine = '';
  };

  for (let index = 0; index < source.length; index += 1) {
    const line = source[index]!.trim();
    if (!line) { flush(); continue; }
    if (isSignatureRule(line)) {
      flush();
      const columns = line.split(/\s+/).length;
      const labels = (source[index + 1] ?? '').trim().split(/\s{2,}/).filter(Boolean);
      if (labels.length === columns) {
        blocks.push({ kind: 'signatures', labels });
        index += 1;
      } else {
        blocks.push({ kind: 'signatures', labels: Array.from({ length: columns }, () => '') });
      }
      continue;
    }
    if (isSection(line)) {
      flush();
      blocks.push({ kind: 'heading', text: line });
      continue;
    }
    if (current && continuesParagraph(lastLine, line)) {
      current += ` ${line}`;
    } else {
      flush();
      current = line;
    }
    lastLine = line;
  }
  flush();
  return blocks;
}

function displayGeneratedAt(value: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(value);
  return match && value.endsWith('Z') ? `${match[1]} ${match[2]} UTC` : value;
}

function displayAmount(value: number): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return String(value);
  return amount.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

const SCHEDULE_COLUMNS: ReadonlyArray<{ title: string; width: number; align: 'left' | 'right' }> = [
  { title: 'Cuota', width: 44, align: 'left' },
  { title: 'Vence', width: 83, align: 'left' },
  { title: 'Capital', width: 92, align: 'right' },
  { title: 'Interés', width: 92, align: 'right' },
  { title: 'Total', width: 92, align: 'right' },
  { title: 'Saldo', width: CONTENT_WIDTH - 403, align: 'right' }
];

class ContractComposer {
  readonly pages: PageCanvas[] = [];
  private page = new PageCanvas();
  private y = 0;

  constructor(private readonly title: string, private readonly brand: string) {
    this.startPage(false);
  }

  private startPage(continuation: boolean): void {
    this.page = new PageCanvas();
    this.pages.push(this.page);
    this.page.rect(0, PAGE.height - 9, PAGE.width, 9, BRAND);
    this.page.text(this.brand.toLocaleUpperCase('es'), MARGIN, PAGE.height - 34, 9, BRAND, true);
    if (continuation) {
      const label = 'CONTINUACIÓN';
      this.page.text(label, PAGE.width - MARGIN - helveticaWidth(label, 7.5, true), PAGE.height - 34, 7.5, MUTED, true);
      this.page.line(MARGIN, PAGE.height - 44, CONTENT_WIDTH, RULE);
      this.y = PAGE.height - 66;
      return;
    }
    this.y = PAGE.height - 62;
    for (const line of wrapText(this.title, CONTENT_WIDTH, 17, true)) {
      this.page.text(line, MARGIN, this.y, 17, BRAND_DARK, true);
      this.y -= 22;
    }
    this.page.line(MARGIN, this.y + 8, CONTENT_WIDTH, BRAND, 1.6);
    this.y -= 12;
  }

  private ensure(height: number): void {
    if (this.y - height < PAGE_BOTTOM) this.startPage(true);
  }

  meta(items: ReadonlyArray<{ label: string; value: string }>): void {
    const height = 38;
    const columnWidth = CONTENT_WIDTH / items.length;
    this.page.rect(MARGIN, this.y - height, CONTENT_WIDTH, height, WASH);
    items.forEach((item, index) => {
      const x = MARGIN + 12 + columnWidth * index;
      this.page.text(item.label, x, this.y - 15, 7.5, MUTED, true);
      this.page.text(item.value, x, this.y - 29, 9.5, INK, true);
    });
    this.y -= height + 20;
  }

  heading(text: string): void {
    this.ensure(26 + BODY_LEADING * 2);
    this.y -= 6;
    const lines = wrapText(text, CONTENT_WIDTH - 24, 9.5, true);
    const height = 12 + lines.length * 12;
    this.page.rect(MARGIN, this.y - height + 12, CONTENT_WIDTH, height, WASH);
    this.page.rect(MARGIN, this.y - height + 12, 3, height, BRAND);
    lines.forEach((line, index) => {
      this.page.text(line, MARGIN + 12, this.y - 3 - index * 12, 9.5, BRAND_DARK, true);
    });
    this.y -= height + 10;
  }

  paragraph(block: Extract<ContractBlock, { kind: 'paragraph' }>): void {
    const label = block.label ?? '';
    const labelWidth = helveticaWidth(label, BODY_SIZE, true);
    const reserve = label ? labelWidth - helveticaWidth(label, BODY_SIZE) : 0;
    wrapText(block.text, CONTENT_WIDTH, BODY_SIZE, false, reserve).forEach((line, index) => {
      this.ensure(BODY_LEADING);
      if (index === 0 && label) {
        this.page.text(label, MARGIN, this.y, BODY_SIZE, INK, true);
        const rest = line.slice(label.length).trim();
        if (rest) {
          this.page.text(rest, MARGIN + labelWidth + helveticaWidth(' ', BODY_SIZE), this.y, BODY_SIZE, INK);
        }
      } else {
        this.page.text(line, MARGIN, this.y, BODY_SIZE, INK);
      }
      this.y -= BODY_LEADING;
    });
    this.y -= PARAGRAPH_GAP;
  }

  signatures(labels: readonly string[]): void {
    const gap = 36;
    const columnWidth = (CONTENT_WIDTH - gap * (labels.length - 1)) / labels.length;
    this.ensure(72);
    this.y -= 42;
    labels.forEach((label, index) => {
      const x = MARGIN + (columnWidth + gap) * index;
      this.page.line(x, this.y, columnWidth, INK, 0.7);
      const lines = wrapText(label, columnWidth, 9, true);
      lines.forEach((text, lineIndex) => {
        const centered = x + (columnWidth - helveticaWidth(text, 9, true)) / 2;
        this.page.text(text, centered, this.y - 14 - lineIndex * 11, 9, INK, true);
      });
    });
    this.y -= 32;
  }

  private scheduleRow(values: readonly string[], y: number, bold: boolean, fill: typeof INK): void {
    let x = MARGIN;
    SCHEDULE_COLUMNS.forEach((column, index) => {
      const value = values[index]!;
      const inner = column.align === 'right'
        ? x + column.width - 8 - helveticaWidth(value, 9, bold)
        : x + 8;
      this.page.text(value, inner, y, 9, fill, bold);
      x += column.width;
    });
  }

  private scheduleHeader(): void {
    this.page.rect(MARGIN, this.y - 7, CONTENT_WIDTH, 20, WASH);
    this.scheduleRow(SCHEDULE_COLUMNS.map((column) => column.title), this.y, true, BRAND_DARK);
    this.y -= 20;
  }

  schedule(rows: ContractLayoutInput['schedule']): void {
    const rowHeight = 17;
    if (!rows.length) return;
    this.ensure(26 + 20 + rowHeight * 2);
    this.heading('CALENDARIO PLANIFICADO');
    this.scheduleHeader();
    for (const row of rows) {
      if (this.y - rowHeight < PAGE_BOTTOM) {
        this.startPage(true);
        this.scheduleHeader();
      }
      this.scheduleRow([
        String(row.installmentNumber),
        String(row.dueDate),
        displayAmount(row.principalAmount),
        displayAmount(row.interestAmount),
        displayAmount(row.totalAmount),
        displayAmount(row.balanceAfter)
      ], this.y, false, INK);
      this.page.line(MARGIN, this.y - 6, CONTENT_WIDTH, RULE, 0.45);
      this.y -= rowHeight;
    }
  }

  finish(): Buffer {
    this.pages.forEach((canvas, index) => {
      canvas.line(MARGIN, 38, CONTENT_WIDTH, RULE);
      canvas.text('Documento generado por AlgoCrédito', MARGIN, 24, 7.5, MUTED);
      const label = `Página ${index + 1} de ${this.pages.length}`;
      canvas.text(label, PAGE.width - MARGIN - helveticaWidth(label, 7.5), 24, 7.5, MUTED);
    });
    return makePdf(this.pages.map((canvas) => canvas.operators.join('\n')));
  }
}

export function createContractLayoutPdf(input: ContractLayoutInput): Buffer {
  const composer = new ContractComposer(input.title, input.brand);
  composer.meta([
    { label: 'VERSIÓN DE CONTRATO', value: String(input.contractVersion) },
    { label: 'GENERADO', value: displayGeneratedAt(input.generatedAt) },
    { label: 'FECHA OPERATIVA', value: input.operationalDate }
  ]);
  for (const block of parseContractBody(input.renderedText)) {
    if (block.kind === 'heading') composer.heading(block.text);
    else if (block.kind === 'signatures') composer.signatures(block.labels);
    else composer.paragraph(block);
  }
  composer.schedule(input.schedule);
  return composer.finish();
}
