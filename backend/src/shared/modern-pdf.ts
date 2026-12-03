/**
 * Presentación vectorial para documentos PDF construidos desde líneas.
 *
 * Mantiene intacto el texto recibido; solo añade jerarquía visual,
 * espaciado, color, encabezado y paginación. `createTextPdf` permanece
 * disponible para reconstruir documentos históricos cuya huella SHA-256
 * depende byte por byte del diseño anterior.
 */

export type Color = { r: number; g: number; b: number };

export const PAGE = { width: 595.28, height: 841.89 };
export const MARGIN = 48;
export const BRAND: Color = { r: 0.08, g: 0.42, b: 0.27 };
export const BRAND_DARK: Color = { r: 0.07, g: 0.25, b: 0.18 };
export const INK: Color = { r: 0.13, g: 0.18, b: 0.16 };
export const MUTED: Color = { r: 0.39, g: 0.46, b: 0.42 };
export const WASH: Color = { r: 0.93, g: 0.96, b: 0.94 };
export const RULE: Color = { r: 0.84, g: 0.89, b: 0.86 };

const WIN_ANSI: Record<string, number> = {
  '€': 0x80, '‚': 0x82, 'ƒ': 0x83, '„': 0x84, '…': 0x85,
  '†': 0x86, '‡': 0x87, 'ˆ': 0x88, '‰': 0x89, 'Š': 0x8A,
  '‹': 0x8B, 'Œ': 0x8C, 'Ž': 0x8E, '‘': 0x91, '’': 0x92,
  '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97,
  '˜': 0x98, '™': 0x99, 'š': 0x9A, '›': 0x9B, 'œ': 0x9C,
  'ž': 0x9E, 'Ÿ': 0x9F
};

function pdfText(value: string): string {
  return [...value].map((character) => {
    const code = character.codePointAt(0) ?? 63;
    const byte = code <= 0x7F || (code >= 0xA0 && code <= 0xFF)
      ? code
      : WIN_ANSI[character] ?? 0x3F;
    if (byte === 0x28) return '\\(';
    if (byte === 0x29) return '\\)';
    if (byte === 0x5C) return '\\\\';
    if (byte < 32 || byte > 126) return `\\${byte.toString(8).padStart(3, '0')}`;
    return String.fromCharCode(byte);
  }).join('');
}

function color(color: Color): string {
  return `${color.r} ${color.g} ${color.b}`;
}

function approxWidth(value: string, size: number, bold = false): number {
  return [...value].reduce((sum, character) => {
    const factor = /[ilíÍ.,:;!'|]/.test(character) ? 0.27
      : /[MW@%]/.test(character) ? 0.82
        : character === ' ' ? 0.28 : 0.51;
    return sum + factor * size * (bold ? 1.035 : 1);
  }, 0);
}

function wrap(value: string, maxWidth: number, size: number, bold = false): string[] {
  const words = value.split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (approxWidth(word, size, bold) > maxWidth) {
      if (line) lines.push(line);
      line = '';
      let segment = '';
      for (const character of word) {
        if (segment && approxWidth(segment + character, size, bold) > maxWidth) {
          lines.push(segment);
          segment = character;
        } else {
          segment += character;
        }
      }
      line = segment;
      continue;
    }
    const candidate = line ? `${line} ${word}` : word;
    if (!line || approxWidth(candidate, size, bold) <= maxWidth) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export class PageCanvas {
  readonly operators: string[] = [];

  rect(x: number, y: number, width: number, height: number, fill: Color): void {
    this.operators.push(`${color(fill)} rg ${x.toFixed(2)} ${y.toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)} re f`);
  }

  line(x: number, y: number, width: number, stroke: Color, thickness = 0.7): void {
    this.operators.push(`${color(stroke)} RG ${thickness} w ${x.toFixed(2)} ${y.toFixed(2)} m ${(x + width).toFixed(2)} ${y.toFixed(2)} l S`);
  }

  text(value: string, x: number, y: number, size: number, fill: Color, bold = false): void {
    this.operators.push(
      `BT /${bold ? 'F2' : 'F1'} ${size} Tf ${color(fill)} rg `
      + `${x.toFixed(2)} ${y.toFixed(2)} Td (${pdfText(value)}) Tj ET`
    );
  }
}

export function isSection(line: string): boolean {
  const value = line.trim();
  return value.length >= 3
    && value.length <= 72
    && !value.includes(':')
    && /[A-ZÁÉÍÓÚÜÑ]/.test(value)
    && value === value.toLocaleUpperCase('es');
}

export type PdfJpeg = { bytes: Buffer; width: number; height: number };

export function makePdf(streams: string[], dimensions = PAGE, logo?: PdfJpeg): Buffer {
  const count = streams.length;
  const pageIds = streams.map((_, index) => 3 + index * 2);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${count} >>`
  ];
  streams.forEach((stream, index) => {
    const pageId = pageIds[index]!;
    const contentId = pageId + 1;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${dimensions.width} ${dimensions.height}] `
      + `/Resources << /Font << /F1 ${3 + count * 2} 0 R /F2 ${4 + count * 2} 0 R >> `
      + (logo ? `/XObject << /Logo ${5 + count * 2} 0 R >> ` : '') + '>> '
      + `/Contents ${contentId} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`
    );
  });
  objects.push(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'
  );
  if (logo) objects.push(`<< /Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height}`
    + ` /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${logo.bytes.length} >>\nstream\n`
    + logo.bytes.toString('latin1') + '\nendstream');

  let output = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(output, 'latin1'));
    output += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(output, 'latin1');
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  output += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(output, 'latin1');
}

/** Renderiza un PDF claro y multipágina sin cambiar los datos de entrada. */
export function createModernPdf(
  title: string,
  sourceLines: string[],
  brand = 'AlgoCrédito'
): Buffer {
  const pages: PageCanvas[] = [];
  let page = new PageCanvas();
  let y = PAGE.height - 52;
  const contentWidth = PAGE.width - MARGIN * 2;

  const startPage = (continuation: boolean): void => {
    page = new PageCanvas();
    pages.push(page);
    page.rect(0, PAGE.height - 9, PAGE.width, 9, BRAND);
    page.text(brand.toLocaleUpperCase('es'), MARGIN, PAGE.height - 34, 9, BRAND, true);
    if (continuation) {
      page.text('CONTINUACIÓN', PAGE.width - MARGIN - 74, PAGE.height - 34, 7.5, MUTED, true);
      page.line(MARGIN, PAGE.height - 48, contentWidth, RULE);
      y = PAGE.height - 70;
    } else {
      y = PAGE.height - 66;
      const titleLines = wrap(title, contentWidth, 17, true);
      for (const line of titleLines) {
        page.text(line, MARGIN, y, 17, BRAND_DARK, true);
        y -= 23;
      }
      page.line(MARGIN, y - 2, contentWidth, BRAND, 1.6);
      y -= 24;
    }
  };

  const nextPage = (): void => startPage(true);
  startPage(false);

  for (const source of sourceLines) {
    const line = String(source ?? '');
    if (!line.trim()) {
      y -= 7;
      continue;
    }
    if (isSection(line)) {
      if (y - 30 < 65) nextPage();
      y -= 4;
      page.rect(MARGIN, y - 5, contentWidth, 23, WASH);
      page.rect(MARGIN, y - 5, 3, 23, BRAND);
      page.text(line.trim(), MARGIN + 12, y + 2, 9, BRAND_DARK, true);
      y -= 30;
      continue;
    }

    const keyValue = /^([^:]{2,64}):\s*(.*)$/.exec(line.trim());
    if (keyValue) {
      const label = `${keyValue[1]!.trim()}:`;
      const value = keyValue[2] ?? '';
      const labelWidth = Math.min(150, Math.max(88, approxWidth(label, 8.5, true) + 8));
      const valueWidth = contentWidth - labelWidth - 12;
      const valueLines = wrap(value, valueWidth, 9.5);
      const rowHeight = Math.max(18, valueLines.length * 13 + 7);
      if (valueLines.length === 1 && y - rowHeight < 62) nextPage();
      valueLines.forEach((valueLine, index) => {
        if (y < 68) nextPage();
        if (index === 0) page.text(label, MARGIN + 7, y, 8.5, MUTED, true);
        page.text(
          valueLine,
          MARGIN + (index === 0 ? labelWidth : 12),
          y,
          9.5,
          INK,
          index === 0
        );
        y -= 13;
      });
      page.line(MARGIN, y + 3, contentWidth, RULE, 0.45);
      y -= 5;
      continue;
    }

    const lines = wrap(line.trim(), contentWidth - 12, 9.5);
    lines.forEach((text) => {
      if (y < 68) nextPage();
      page.text(text, MARGIN + 7, y, 9.5, INK);
      y -= 14;
    });
    y -= 7;
  }

  pages.forEach((canvas, index) => {
    canvas.line(MARGIN, 38, contentWidth, RULE);
    canvas.text('Documento generado por AlgoCrédito', MARGIN, 24, 7.5, MUTED);
    const pageLabel = `Página ${index + 1} de ${pages.length}`;
    canvas.text(pageLabel, PAGE.width - MARGIN - approxWidth(pageLabel, 7.5), 24, 7.5, MUTED);
  });

  return makePdf(pages.map((canvas) => canvas.operators.join('\n')));
}

/** Landscape document table using the same vector drawing and PDF serialization as other documents. */
const WIDE_TABLE_PAGES = {
  A3_LANDSCAPE: { width: 1190.55, height: 841.89 },
  A2_LANDSCAPE: { width: 1683.78, height: 1190.55 }
} as const;
export type TablePageFormat = keyof typeof WIDE_TABLE_PAGES;

export function createModernTablePdf(document: {
  title: string;
  brand: string;
  period: string;
  cutoff: string;
  description?: string;
  generatedAt?: string;
  adaptiveOrientation?: boolean;
  pageFormat?: TablePageFormat;
  logo?: PdfJpeg;
  filters: string;
  summary: readonly string[];
  columns: readonly { label: string; numeric: boolean; weight: number }[];
  rows: readonly string[][];
}): Buffer {
  const dimensions = document.pageFormat ? WIDE_TABLE_PAGES[document.pageFormat]
    : document.adaptiveOrientation && document.columns.length <= 5
      ? PAGE : { width: PAGE.height, height: PAGE.width };
  const margin = 34;
  const width = dimensions.width - margin * 2;
  const fontSize = 8;
  const lineHeight = 11;
  const bottom = 48;
  const totalWeight = document.columns.reduce((total, column) => total + column.weight, 0);
  let x = margin;
  const columns = document.columns.map((column) => {
    const cellWidth = width * column.weight / totalWeight;
    const layout = { ...column, left: x, width: cellWidth };
    x += cellWidth;
    return layout;
  });
  const headings = columns.map((column) => wrap(column.label, column.width - 11, fontSize, true));
  const headingHeight = Math.max(1, ...headings.map((lines) => lines.length)) * lineHeight + 10;
  const pages: PageCanvas[] = [];
  let page = new PageCanvas();
  let y = 0;

  function startPage(): void {
    page = new PageCanvas();
    pages.push(page);
    page.rect(0, dimensions.height - 7, dimensions.width, 7, BRAND);
    y = dimensions.height - 27;
    const logo = document.logo;
    const logoScale = logo ? Math.min(68 / logo.width, 30 / logo.height) : 0;
    if (logo) {
      const w = logo.width * logoScale, h = logo.height * logoScale;
      page.operators.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${(dimensions.width - margin - w).toFixed(2)} ${y - 20} cm /Logo Do Q`);
    }
    for (const [label, size] of [[document.brand, 9], [document.title, 16]] as const) {
      for (const line of wrap(label, logo ? width - 80 : width, size, true)) {
        page.text(line, margin, y, size, BRAND_DARK, true);
        y -= size + 4;
      }
    }
    for (const line of wrap(document.cutoff, width, fontSize)) {
      page.text(line, margin, y, fontSize, MUTED);
      y -= lineHeight;
    }
    y -= 7;
  }

  function printHeading(): void {
    page.rect(margin, y - headingHeight, width, headingHeight, BRAND_DARK);
    const white = { r: 1, g: 1, b: 1 };
    columns.forEach((column, index) => {
      headings[index]!.forEach((line, lineIndex) => {
        page.text(line, column.left + 5, y - 12 - lineIndex * lineHeight, fontSize, white, true);
      });
    });
    y -= headingHeight;
  }

  startPage();
  for (const paragraph of [document.description, document.generatedAt, document.period, document.filters, ...document.summary]) {
    if (!paragraph) continue;
    for (const line of wrap(paragraph, width, 9)) {
      if (y - lineHeight < bottom) startPage();
      page.text(line, margin, y, 9, INK);
      y -= lineHeight;
    }
    y -= 4;
  }
  if (y - headingHeight - lineHeight - 8 < bottom) startPage();
  printHeading();

  document.rows.forEach((row, rowIndex) => {
    const lines = columns.map((column, index) => wrap(row[index] ?? '', column.width - 13, fontSize));
    const lineCount = Math.max(1, ...lines.map((cell) => cell.length));
    const rowHeight = lineCount * lineHeight + 8;
    if (y - rowHeight < bottom) {
      startPage();
      printHeading();
    }
    for (let firstLine = 0; firstLine < lineCount;) {
      const available = Math.floor((y - bottom - 8) / lineHeight);
      const count = Math.min(lineCount - firstLine, available);
      const height = count * lineHeight + 8;
      if (rowIndex % 2 === 0) page.rect(margin, y - height, width, height, WASH);
      columns.forEach((column, index) => {
        lines[index]!.slice(firstLine, firstLine + count).forEach((line, lineIndex) => {
          const offset = column.numeric ? column.width - 6 - approxWidth(line, fontSize) : 5;
          page.text(line, column.left + offset, y - 11 - lineIndex * lineHeight, fontSize, INK);
        });
      });
      y -= height;
      page.line(margin, y, width, RULE, 0.4);
      firstLine += count;
      if (firstLine < lineCount) {
        startPage();
        printHeading();
      }
    }
  });

  return makePdf(pages.map((canvas, index) => {
    canvas.line(margin, 32, width, RULE);
    const label = `Página ${index + 1} de ${pages.length}`;
    canvas.text(label, dimensions.width - margin - approxWidth(label, 8), 18, 8, MUTED);
    return canvas.operators.join('\n');
  }), dimensions, document.logo);
}
