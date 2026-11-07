import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { contractFrequencyLabel, createLoanContractPdf, type ContractSnapshot } from '../src/modules/contracts/contract-pdf.service.js';
import { helveticaWidth, parseContractBody } from '../src/modules/contracts/contract-pdf-layout.js';
import { MARGIN, PAGE } from '../src/shared/modern-pdf.js';

const BODY = `CONTRATO DE PRÉSTAMO No. CON-2026-000003

Entre Empresa Demo, en adelante EL ACREEDOR, y Ana Martinez, portador
del documento de identidad 402-9999999-9, en adelante EL DEUDOR, se
acuerda lo siguiente:

PRIMERO — OBJETO
EL ACREEDOR entrega a EL DEUDOR la suma de DOP 100000.00
correspondiente al préstamo PRE-2026-000001, destinado a: No indicado.

SEGUNDO — CONDICIONES
Tasa de interés anual: 24.0000%.
Cantidad de cuotas: 12, con frecuencia MONTHLY.
Primera cuota: 2026-12-04.
Total a pagar: DOP 113471.53.

TERCERO — CARGOS
Ninguna

CUARTO — GARANTÍAS
Ninguna

QUINTO — ACEPTACIÓN
EL DEUDOR declara conocer y aceptar las condiciones aquí descritas, y se
obliga a pagar en las fechas acordadas.

Firmado en la fecha de emisión de este documento.


_______________________________     _______________________________
        EL ACREEDOR                            EL DEUDOR
`;

function snapshot(layout: number, count = 12, renderedText = BODY): ContractSnapshot {
  return {
    applicationName: 'AlgoCredito',
    contractNumber: 'CON-2026-000003',
    contractVersion: 1,
    pdfLayoutVersion: layout,
    generatedAt: '2026-11-05T01:17:35.833Z',
    operationalDate: '2026-11-04',
    renderedText,
    company: { name: 'Empresa Demo' },
    client: {},
    loan: { currency: 'DOP' },
    schedule: Array.from({ length: count }, (_, index) => ({
      installmentNumber: index + 1,
      dueDate: `2027-${String((index % 12) + 1).padStart(2, '0')}-04`,
      principalAmount: 7877.17,
      interestAmount: 1578.4,
      totalAmount: 9455.57,
      balanceAfter: 92122.83 - index * 7877.17
    }))
  };
}

interface TextItem { page: number; x: number; y: number; size: number; bold: boolean; text: string }

const WIN_ANSI_BACK: Record<number, string> = { 0x96: '–', 0x97: '—', 0x95: '•', 0x85: '…', 0x80: '€' };

function decode(raw: string): string {
  return raw
    .replace(/\\([0-7]{3})/g, (_, octal: string) => {
      const byte = Number.parseInt(octal, 8);
      return WIN_ANSI_BACK[byte] ?? String.fromCharCode(byte);
    })
    .replace(/\\([()\\])/g, '$1');
}

function textItems(pdf: Buffer): TextItem[] {
  const items: TextItem[] = [];
  const streams = pdf.toString('latin1').match(/stream\n[\s\S]*?\nendstream/g) ?? [];
  streams.forEach((stream, page) => {
    const pattern = /BT \/(F[12]) ([\d.]+) Tf [\d. ]+ rg ([\d.]+) ([\d.]+) Td \(((?:\\.|[^\\)])*)\) Tj ET/g;
    for (const match of stream.matchAll(pattern)) {
      items.push({
        page,
        bold: match[1] === 'F2',
        size: Number(match[2]),
        x: Number(match[3]),
        y: Number(match[4]),
        text: decode(match[5]!)
      });
    }
  });
  return items;
}

/** Pares de textos cuyas cajas se pisan, con las métricas reales de la letra. */
function overlaps(items: TextItem[]): string[] {
  const found: string[] = [];
  items.forEach((a, index) => {
    for (const b of items.slice(index + 1)) {
      if (a.page !== b.page) continue;
      const verticalGap = Math.abs(a.y - b.y);
      if (verticalGap >= Math.min(a.size, b.size) * 0.9) continue;
      const aEnd = a.x + helveticaWidth(a.text, a.size, a.bold);
      const bEnd = b.x + helveticaWidth(b.text, b.size, b.bold);
      if (a.x < bEnd - 0.5 && b.x < aEnd - 0.5) found.push(`«${a.text}» × «${b.text}»`);
    }
  });
  return found;
}

function assertClean(pdf: Buffer): TextItem[] {
  const items = textItems(pdf);
  assert.ok(items.length > 0);
  assert.deepEqual(overlaps(items), []);
  for (const item of items) {
    const end = item.x + helveticaWidth(item.text, item.size, item.bold);
    assert.ok(item.x >= MARGIN - 0.01 && end <= PAGE.width - MARGIN + 0.01, `fuera de margen: ${item.text}`);
  }
  return items;
}

test('el diseño 2 tenía texto encimado y sus contratos conservan la huella byte a byte', () => {
  const pdf = createLoanContractPdf(snapshot(2));
  assert.equal(
    createHash('sha256').update(pdf).digest('hex'),
    '3d4ad2fbffbb0052fe25bdd3e7918dfcfc6077747987fd44ef929e62e572f593'
  );
  assert.ok(overlaps(textItems(pdf)).some((pair) => pair.includes('No indicado.')));
});

test('el contrato por defecto no encima texto ni se sale de los márgenes', () => {
  const pdf = createLoanContractPdf(snapshot(3));
  assertClean(pdf);
  assert.deepEqual(pdf, createLoanContractPdf(snapshot(3)));
});

test('el cuerpo conserva todas sus palabras y en su orden', () => {
  const items = textItems(createLoanContractPdf(snapshot(3)));
  const first = items.findIndex((item) => item.text.startsWith('CONTRATO DE PRÉSTAMO'));
  // El cuerpo cabe en la primera página; las siguientes solo traen el calendario.
  const rendered = items.slice(first)
    .filter((item) => item.page === 0 && item.size !== 7.5)
    .map((item) => item.text).join(' ');
  const expected = BODY.replace(/_+/g, ' ').split(/\s+/).filter(Boolean).join(' ');
  assert.equal(rendered.split(/\s+/).join(' '), expected);
});

test('solo las etiquetas cortas se resaltan; una frase con dos puntos sigue siendo frase', () => {
  const blocks = parseContractBody(BODY);
  const paragraphs = blocks.flatMap((block) => (block.kind === 'paragraph' ? [block] : []));
  const object = paragraphs.find((block) => block.text.includes('destinado a:'))!;
  assert.equal(object.label, undefined);
  assert.match(object.text, /100000\.00 correspondiente al préstamo/);
  assert.equal(paragraphs.find((block) => block.text.startsWith('Tasa'))!.label, 'Tasa de interés anual:');
  assert.equal(paragraphs.find((block) => block.text.startsWith('Entre'))!.label, undefined);
});

test('las firmas son columnas y nunca un encabezado de sección', () => {
  const blocks = parseContractBody(BODY);
  assert.deepEqual(blocks.at(-1), { kind: 'signatures', labels: ['EL ACREEDOR', 'EL DEUDOR'] });
  assert.equal(blocks.some((block) => block.kind === 'heading' && block.text.includes('ACREEDOR')), false);
  assert.deepEqual(parseContractBody('_____\nEL TESTIGO'), [{ kind: 'signatures', labels: ['EL TESTIGO'] }]);
  assert.deepEqual(parseContractBody('_____   _____\nSOLO UNA'), [
    { kind: 'signatures', labels: ['', ''] },
    { kind: 'heading', text: 'SOLO UNA' }
  ]);
});

test('una plantilla propia conserva sus saltos cortos y sus listas', () => {
  const blocks = parseContractBody('Condiciones\nSin recargos\n\nEsta es una línea bastante larga que el autor partió a mano\n1. Primer punto de una lista propia del contrato sin punto\n2. Segundo punto');
  assert.deepEqual(blocks.map((block) => (block.kind === 'paragraph' ? block.text : block.kind)), [
    'Condiciones', 'Sin recargos',
    'Esta es una línea bastante larga que el autor partió a mano',
    '1. Primer punto de una lista propia del contrato sin punto', '2. Segundo punto'
  ]);
});

test('textos largos y calendarios de varias páginas se mantienen legibles', () => {
  const long = [
    'NOMBRE DE UNA SECCIÓN MUY LARGA QUE LA EMPRESA ESCRIBIÓ EN SU PROPIA PLANTILLA DE CONTRATO',
    `Destino del préstamo: ${'capital de trabajo y compra de inventario '.repeat(12)}`,
    `Referencia: ${'X'.repeat(300)}`,
    '_____ _____ _____',
    'REPRESENTANTE LEGAL DE LA EMPRESA ACREEDORA    DEUDOR PRINCIPAL DEL PRÉSTAMO    FIADOR SOLIDARIO'
  ].join('\n');
  const items = assertClean(createLoanContractPdf(snapshot(3, 60, long)));
  const headers = items.filter((item) => item.text === 'Saldo');
  assert.ok(headers.length >= 2, 'el encabezado de la tabla se repite en cada página');
  assert.equal(new Set(headers.map((item) => item.page)).size, headers.length);
  assert.equal(items.filter((item) => /^\d+$/.test(item.text) && item.x < MARGIN + 10).length, 60);
  assert.ok(items.some((item) => item.text === '-199,332.46'));
  assert.ok(items.every((item) => item.y >= 24));
});

test('la frecuencia del contrato se imprime en español, también la de un valor desconocido sin inventar', () => {
  assert.equal(contractFrequencyLabel('WEEKLY'), 'SEMANAL');
  assert.equal(contractFrequencyLabel('BIWEEKLY'), 'QUINCENAL');
  assert.equal(contractFrequencyLabel('MONTHLY'), 'MENSUAL');
  assert.equal(contractFrequencyLabel('OTRA'), 'OTRA');
  assert.equal(contractFrequencyLabel('constructor'), 'constructor');
});

test('los contratos nuevos nacen con el diseño 3', () => {
  const service = readFileSync(new URL('../src/modules/contracts/contracts.service.ts', import.meta.url), 'utf8');
  assert.match(service, /pdfLayoutVersion: 3,/);
});
