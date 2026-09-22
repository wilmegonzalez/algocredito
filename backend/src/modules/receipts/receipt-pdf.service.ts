import {
  PAPER_SIZES,
  RECEIPT_THEME,
  buildReceiptDocument,
  type ReceiptDocument,
  type ReceiptSnapshot
} from './receipt-document.js';

export type { ReceiptSnapshot } from './receipt-document.js';

/**
 * Renderiza el recibo como PDF vectorial.
 *
 * Es la segunda salida del documento canónico; la primera es el HTML de
 * `receipt-html.renderer.ts`. Ambas leen la misma definición y los mismos
 * tokens de diseño, así que el PDF descargado y la hoja impresa muestran la
 * misma información, en el mismo orden y con el mismo aspecto.
 *
 * Se escribe a mano, sin librería de PDF, para no meter Chromium ni una
 * dependencia pesada en un servicio que también se instala on-premises. Lo
 * que antes era una lista de líneas de texto plano ahora es una composición
 * con bandas, reglas y columnas que reproduce el diseño del HTML.
 *
 * Dos correcciones de fondo respecto de la versión anterior:
 *
 *   * **Acentos.** Antes se normalizaba a ASCII y el recibo decía
 *     `Prestamo` y `Maria Jose Pena`. Ahora el texto se codifica en
 *     WinAnsi, que es lo que las fuentes estándar de PDF entienden, y los
 *     acentos y la eñe salen correctos.
 *   * **Paginación.** Antes el contenido que no cabía se perdía sin aviso.
 *     Ahora se abre una página nueva.
 */

// ---------------------------------------------------------------------------
// Codificación WinAnsi (cp1252), que es la que declaran las fuentes base.
// ---------------------------------------------------------------------------

/** Caracteres de cp1252 que no coinciden con Latin-1 (rango 0x80-0x9F). */
const WIN_ANSI_HIGH: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84,
  '…': 0x85, '†': 0x86, '‡': 0x87, 'ˆ': 0x88,
  '‰': 0x89, 'Š': 0x8A, '‹': 0x8B, 'Œ': 0x8C,
  'Ž': 0x8E, '‘': 0x91, '’': 0x92, '“': 0x93,
  '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97,
  '˜': 0x98, '™': 0x99, 'š': 0x9A, '›': 0x9B,
  'œ': 0x9C, 'ž': 0x9E, 'Ÿ': 0x9F
};

function winAnsiBytes(value: string): number[] {
  const bytes: number[] = [];
  for (const character of String(value ?? '')) {
    const code = character.codePointAt(0) ?? 63;
    if (code <= 0x7F || (code >= 0xA0 && code <= 0xFF)) {
      bytes.push(code);
      continue;
    }
    const mapped = WIN_ANSI_HIGH[character];
    bytes.push(mapped ?? 0x3F);
  }
  return bytes;
}

/** Cadena literal de PDF, con los bytes WinAnsi ya escapados. */
function pdfString(value: string): string {
  return winAnsiBytes(value).map((byte) => {
    if (byte === 0x28) return '\\(';
    if (byte === 0x29) return '\\)';
    if (byte === 0x5C) return '\\\\';
    if (byte < 32 || byte > 126) return `\\${byte.toString(8).padStart(3, '0')}`;
    return String.fromCharCode(byte);
  }).join('');
}

// ---------------------------------------------------------------------------
// Métricas de Helvetica. Permiten alinear cifras a la derecha y recortar
// textos largos sin que se salgan de su columna.
// ---------------------------------------------------------------------------

const HELVETICA = '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584';
const HELVETICA_BOLD = '278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584';

function widthTable(source: string): number[] {
  return source.split(' ').map(Number);
}

const WIDTHS = {
  regular: widthTable(HELVETICA),
  bold: widthTable(HELVETICA_BOLD)
};

/**
 * Los acentos no cambian el avance de la letra base en Helvetica, así que
 * cada carácter acentuado mide lo que su letra sin acento.
 */
const ACCENT_BASE: Record<string, string> = {
  á: 'a', à: 'a', â: 'a', ä: 'a', ã: 'a', å: 'a',
  é: 'e', è: 'e', ê: 'e', ë: 'e',
  í: 'i', ì: 'i', î: 'i', ï: 'i',
  ó: 'o', ò: 'o', ô: 'o', ö: 'o', õ: 'o',
  ú: 'u', ù: 'u', û: 'u', ü: 'u',
  ñ: 'n', ç: 'c', ý: 'y', ÿ: 'y',
  Á: 'A', À: 'A', Â: 'A', Ä: 'A', Ã: 'A', Å: 'A',
  É: 'E', È: 'E', Ê: 'E', Ë: 'E',
  Í: 'I', Ì: 'I', Î: 'I', Ï: 'I',
  Ó: 'O', Ò: 'O', Ô: 'O', Ö: 'O', Õ: 'O',
  Ú: 'U', Ù: 'U', Û: 'U', Ü: 'U',
  Ñ: 'N', Ç: 'C',
  '¿': '?', '¡': '!', '·': '.', '•': '.', '–': '-', '—': '-',
  '“': '"', '”': '"', '‘': "'", '’': "'", 'º': 'o', 'ª': 'a'
};

export function textWidth(value: string, size: number, bold = false): number {
  const table = bold ? WIDTHS.bold : WIDTHS.regular;
  let total = 0;
  for (const character of String(value ?? '')) {
    const base = ACCENT_BASE[character] ?? character;
    const code = base.codePointAt(0) ?? 32;
    const width = code >= 32 && code <= 126 ? table[code - 32] : table[0];
    total += (width ?? 556) * size / 1000;
  }
  return total;
}

/** Recorta con puntos suspensivos para que nada invada la columna vecina. */
export function ellipsize(
  value: string,
  maxWidth: number,
  size: number,
  bold = false
): string {
  const text = String(value ?? '');
  if (textWidth(text, size, bold) <= maxWidth) return text;
  let clipped = text;
  while (clipped.length > 1
    && textWidth(`${clipped}...`, size, bold) > maxWidth) {
    clipped = clipped.slice(0, -1);
  }
  return `${clipped.trimEnd()}...`;
}

/** Parte un texto largo en varias líneas dentro de un ancho. */
export function wrapText(
  value: string,
  maxWidth: number,
  size: number,
  bold = false
): string[] {
  const words = String(value ?? '').split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (textWidth(candidate, size, bold) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = textWidth(word, size, bold) > maxWidth
      ? ellipsize(word, maxWidth, size, bold)
      : word;
  }
  if (current) lines.push(current);
  return lines;
}

// ---------------------------------------------------------------------------
// Lienzo mínimo: acumula operadores de contenido y abre páginas nuevas.
// ---------------------------------------------------------------------------

type Rgb = { r: number; g: number; b: number };

class ReceiptCanvas {
  private readonly pages: string[][] = [[]];
  private page = 0;
  y: number;

  constructor(
    readonly width: number,
    readonly height: number,
    readonly margin: { x: number; top: number; bottom: number }
  ) {
    this.y = height - margin.top;
  }

  get contentWidth(): number {
    return this.width - this.margin.x * 2;
  }

  private push(operator: string): void {
    this.pages[this.page]!.push(operator);
  }

  /** Abre página nueva si lo que viene no cabe. */
  ensure(space: number): void {
    if (this.y - space >= this.margin.bottom) return;
    this.pages.push([]);
    this.page += 1;
    this.y = this.height - this.margin.top;
  }

  rect(x: number, y: number, width: number, height: number, color: Rgb): void {
    this.push(
      `${color.r} ${color.g} ${color.b} rg `
      + `${round(x)} ${round(y)} ${round(width)} ${round(height)} re f`
    );
  }

  hairline(y: number, color: Rgb, width = this.contentWidth): void {
    this.rect(this.margin.x, y, width, 0.5, color);
  }

  text(
    value: string,
    x: number,
    y: number,
    options: { size: number; color: Rgb; bold?: boolean; align?: 'left' | 'right' | 'center'; maxWidth?: number }
  ): void {
    const bold = options.bold === true;
    const clipped = options.maxWidth
      ? ellipsize(value, options.maxWidth, options.size, bold)
      : value;
    const measured = textWidth(clipped, options.size, bold);
    const start = options.align === 'right'
      ? x - measured
      : options.align === 'center'
        ? x - measured / 2
        : x;
    const font = bold ? '/F2' : '/F1';
    this.push(
      `BT ${font} ${options.size} Tf `
      + `${options.color.r} ${options.color.g} ${options.color.b} rg `
      + `${round(start)} ${round(y)} Td (${pdfString(clipped)}) Tj ET`
    );
  }

  build(): { streams: string[]; count: number } {
    return {
      streams: this.pages.map((operators) => operators.join('\n')),
      count: this.pages.length
    };
  }
}

const round = (value: number) => Math.round(value * 100) / 100;

// ---------------------------------------------------------------------------
// Composición: misma estructura que el HTML.
// ---------------------------------------------------------------------------

function drawHeader(canvas: ReceiptCanvas, document: ReceiptDocument): void {
  const theme = RECEIPT_THEME;
  const header = document.header;
  const left = canvas.margin.x;
  const right = canvas.width - canvas.margin.x;
  const startY = canvas.y;

  // Bloque derecho: identifica el documento.
  canvas.text(header.title, right, startY - 9, {
    size: theme.size.title, color: theme.brand, bold: true, align: 'right'
  });
  canvas.text(header.receiptNumber, right, startY - 24, {
    size: 12, color: theme.ink, bold: true, align: 'right', maxWidth: 200
  });
  canvas.text(header.issuedAt, right, startY - 35, {
    size: theme.size.label, color: theme.muted, align: 'right', maxWidth: 220
  });
  const statusWidth = textWidth(header.status, theme.size.label, true) + 16;
  canvas.rect(
    right - statusWidth, startY - 51, statusWidth, 14,
    header.isVoided ? { r: 0.99, g: 0.93, b: 0.93 } : theme.wash
  );
  canvas.text(header.status, right - statusWidth / 2, startY - 47, {
    size: theme.size.label,
    color: header.isVoided ? theme.danger : theme.brand,
    bold: true,
    align: 'center'
  });

  // Bloque izquierdo: quién emite.
  const identityWidth = canvas.contentWidth - 240;
  let y = startY - 10;
  canvas.text(header.companyName, left, y, {
    size: theme.size.company, color: theme.ink, bold: true, maxWidth: identityWidth
  });
  y -= 13;
  for (const line of [header.taxLine, header.addressLine, header.phoneLine]) {
    if (!line) continue;
    canvas.text(line, left, y, {
      size: theme.size.label, color: theme.muted, maxWidth: identityWidth
    });
    y -= 10;
  }

  const ruleY = Math.min(y, startY - 58) - 4;
  canvas.rect(left, ruleY, canvas.contentWidth, 1.6, theme.brand);
  canvas.y = ruleY - 18;
}

function drawHero(canvas: ReceiptCanvas, document: ReceiptDocument): void {
  const theme = RECEIPT_THEME;
  const left = canvas.margin.x;
  const right = canvas.width - canvas.margin.x;
  const height = 46;
  canvas.ensure(height + 10);
  const top = canvas.y;
  canvas.rect(left, top - height, canvas.contentWidth, height, theme.wash);
  canvas.text(document.hero.label, left + 14, top - 18, {
    size: theme.size.label, color: theme.muted, bold: true
  });
  canvas.text(document.hero.caption, left + 14, top - 31, {
    size: theme.size.label, color: theme.muted, maxWidth: canvas.contentWidth - 220
  });
  canvas.text(document.hero.amount, right - 14, top - 30, {
    size: theme.size.heroAmount, color: theme.brand, bold: true, align: 'right'
  });
  canvas.y = top - height - 16;
}

function toneColors(tone: ReceiptDocument['sections'][number]['tone']) {
  const theme = RECEIPT_THEME;
  if (tone === 'danger') {
    return { title: theme.danger, rule: { r: 0.96, g: 0.83, b: 0.83 }, value: theme.danger };
  }
  if (tone === 'warning') {
    return { title: { r: 0.54, g: 0.39, b: 0.13 }, rule: { r: 0.94, g: 0.88, b: 0.76 }, value: theme.ink };
  }
  return { title: theme.muted, rule: theme.hairline, value: theme.ink };
}

function drawSections(canvas: ReceiptCanvas, document: ReceiptDocument): void {
  const theme = RECEIPT_THEME;
  const left = canvas.margin.x;
  const columnGap = 18;
  const columnWidth = (canvas.contentWidth - columnGap) / 2;

  for (const section of document.sections) {
    const colors = toneColors(section.tone);
    canvas.ensure(40);
    canvas.text(section.title.toUpperCase(), left, canvas.y, {
      size: theme.size.sectionTitle, color: colors.title, bold: true
    });
    canvas.hairline(canvas.y - 6, colors.rule);
    canvas.y -= 18;

    let column = 0;
    for (const row of section.rows) {
      const wide = row.wide === true;
      if (wide && column === 1) {
        column = 0;
        canvas.y -= 16;
      }
      const width = wide ? canvas.contentWidth : columnWidth;
      const x = left + (wide ? 0 : column * (columnWidth + columnGap));
      const valueSize = row.emphasis ? theme.size.total : theme.size.value;
      const valueColor = row.emphasis ? theme.brand : colors.value;
      const labelWidth = textWidth(row.label, theme.size.label, row.emphasis === true);

      canvas.ensure(row.wide ? 30 : 18);
      const rowTop = canvas.y;
      canvas.text(row.label, x, rowTop, {
        size: theme.size.label,
        color: row.emphasis ? theme.ink : theme.muted,
        bold: row.emphasis === true,
        maxWidth: width * 0.5
      });

      // Un valor largo (comentarios, nombres extensos) se reparte en varias
      // líneas en vez de recortarse.
      const valueSpace = width - Math.min(labelWidth, width * 0.5) - 10;
      const lines = wide && textWidth(row.value, valueSize, true) > valueSpace
        ? wrapText(row.value, width - 10, valueSize, true)
        : [row.value];

      if (lines.length === 1) {
        canvas.text(lines[0]!, x + width, rowTop, {
          size: valueSize, color: valueColor, bold: true,
          align: 'right', maxWidth: valueSpace
        });
        canvas.hairline(rowTop - 5, colors.rule, width);
        if (wide) {
          canvas.y -= 16;
          column = 0;
        } else {
          column = column === 0 ? 1 : 0;
          if (column === 0) canvas.y -= 16;
        }
        continue;
      }

      let lineY = rowTop;
      for (const line of lines) {
        canvas.text(line, x + width, lineY, {
          size: valueSize, color: valueColor, bold: true, align: 'right'
        });
        lineY -= valueSize + 3;
      }
      canvas.hairline(lineY + valueSize - 2, colors.rule, width);
      canvas.y = lineY - 6;
      column = 0;
    }
    if (column === 1) canvas.y -= 16;
    canvas.y -= 8;
  }
}

function drawFooter(canvas: ReceiptCanvas, document: ReceiptDocument): void {
  const theme = RECEIPT_THEME;
  const center = canvas.width / 2;
  const lines = [
    document.footer.companyLine,
    document.footer.custom,
    document.footer.identifier
  ].filter((line): line is string => Boolean(line));

  canvas.ensure(24 + lines.length * 11);
  canvas.hairline(canvas.y, theme.hairline);
  canvas.y -= 14;
  canvas.text(document.footer.thanks, center, canvas.y, {
    size: theme.size.footer, color: theme.ink, bold: true, align: 'center'
  });
  canvas.y -= 11;
  for (const line of lines) {
    canvas.text(line, center, canvas.y, {
      size: theme.size.footer,
      color: theme.muted,
      align: 'center',
      maxWidth: canvas.contentWidth
    });
    canvas.y -= 10;
  }
}

// ---------------------------------------------------------------------------
// Ensamblado del archivo PDF.
// ---------------------------------------------------------------------------

export function createReceiptPdf(snapshot: ReceiptSnapshot): Buffer {
  const document = buildReceiptDocument(snapshot);
  const paper = PAPER_SIZES[document.paper];
  const canvas = new ReceiptCanvas(
    paper.width, paper.height, RECEIPT_THEME.margin
  );

  drawHeader(canvas, document);
  drawHero(canvas, document);
  drawSections(canvas, document);
  drawFooter(canvas, document);

  const { streams, count } = canvas.build();

  // 1 catálogo, 2 páginas, 3..(2+n) páginas, luego contenidos y fuentes.
  const pageIds = streams.map((_, index) => 3 + index);
  const contentIds = streams.map((_, index) => 3 + count + index);
  const regularFontId = 3 + count * 2;
  const boldFontId = regularFontId + 1;

  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${count} >>`,
    ...pageIds.map((_, index) =>
      '<< /Type /Page /Parent 2 0 R '
      + `/MediaBox [0 0 ${round(paper.width)} ${round(paper.height)}] `
      + `/Resources << /Font << /F1 ${regularFontId} 0 R /F2 ${boldFontId} 0 R >> >> `
      + `/Contents ${contentIds[index]} 0 R >>`),
    ...streams.map((stream) =>
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'
  ];

  let output = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(output, 'latin1'));
    output += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(output, 'latin1');
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  output += offsets
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`
    + `startxref\n${xref}\n%%EOF`;
  return Buffer.from(output, 'latin1');
}
