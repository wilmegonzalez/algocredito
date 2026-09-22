import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  createReceiptPdf,
  type ReceiptSnapshot
} from '../src/modules/receipts/receipt-pdf.service.js';
import {
  renderReceiptHtml,
  safeLogoUrl
} from '../src/modules/receipts/receipt-html.renderer.js';
import {
  buildReceiptDocument,
  formatMoney,
  maskDocument
} from '../src/modules/receipts/receipt-document.js';

/**
 * El recibo tiene una sola definición y dos salidas: el HTML que se ve e
 * imprime, y el PDF que se descarga. Estas pruebas comprueban que las dos
 * dicen lo mismo y que ninguna inventa datos que el comprobante no guardó.
 */

const snapshot: ReceiptSnapshot = {
  receiptNumber: 'REC-2026-ABC123',
  paymentDate: '2026-10-24T18:30:00.000Z',
  operationalDate: '2026-10-24',
  status: 'CONFIRMED',
  classification: 'PRINCIPAL_PREPAYMENT',
  company: { name: 'Finanzas Demo', taxId: '101010101', taxIdType: 'RNC' },
  client: { name: 'Ana Martínez', documentNumber: '00100000001' },
  loan: { id: 'loan-a', number: 'PRE-2026-001' },
  currency: 'DOP',
  amount: 5_000,
  allocation: { capital: 5_000, interest: 0, lateFee: 0, charges: 0, other: 0 },
  balanceBefore: 80_000,
  balanceAfter: 75_000,
  nextPaymentDate: '2026-10-25',
  overdueInstallmentsAfter: 0,
  method: 'CASH',
  receivedBy: 'Usuario Demo'
};

const WIN_ANSI_TO_UNICODE: Record<number, string> = {
  0x91: '\u2018', 0x92: '\u2019', 0x93: '\u201C', 0x94: '\u201D',
  0x95: '\u2022', 0x96: '\u2013', 0x97: '\u2014'
};

/** Texto visible del PDF, ya reunido en una sola cadena. */
function pdfText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  return [...raw.matchAll(/\((.*?)\) Tj/g)]
    .map((match) => match[1] ?? '')
    .join('\n')
    .replace(/\\([()\\])/g, '$1')
    // Los octales del flujo vuelven a su carácter para poder comparar texto.
    // El tramo 0x80-0x9F de WinAnsi no coincide con Latin-1, así que se
    // devuelve a Unicode con su tabla propia.
    .replace(/\\(\d{3})/g, (_, octal: string) => {
      const code = parseInt(octal, 8);
      return code >= 0x80 && code <= 0x9F
        ? (WIN_ANSI_TO_UNICODE[code] ?? String.fromCharCode(code))
        : String.fromCharCode(code);
    });
}

const legacy: ReceiptSnapshot = {
  ...snapshot,
  allocation: { capital: 0, interest: 0, lateFee: 0, charges: 0, other: 0 },
  balanceBefore: 0,
  balanceAfter: 0,
  nextPaymentDate: null,
  overdueInstallmentsAfter: null,
  legacyReconstructed: true,
  historicalNotice: 'Los datos financieros detallados no estaban disponibles.'
};

test('el PDF es un archivo válido y determinista', () => {
  const pdf = createReceiptPdf(snapshot);
  assert.equal(pdf.subarray(0, 8).toString('ascii'), '%PDF-1.4');
  assert.ok(pdf.length > 1_000);
  assert.match(pdf.toString('latin1'), /startxref/);
  // Reimprimir el mismo comprobante da byte a byte el mismo archivo.
  assert.deepEqual(createReceiptPdf(snapshot), createReceiptPdf(snapshot));
});

test('el PDF conserva los acentos y la eñe', () => {
  // La versión anterior normalizaba a ASCII y el recibo decía
  // "Ana Martinez" y "Prestamo". Un recibo con el nombre mal escrito no
  // sirve como comprobante.
  const text = pdfText(createReceiptPdf(snapshot));
  assert.match(text, /Ana Martínez/);
  assert.match(text, /INFORMACIÓN FINANCIERA/);
  assert.match(text, /TRANSACCIÓN/);
  assert.doesNotMatch(text, /Martinez/);
  const raw = createReceiptPdf(snapshot).toString('latin1');
  assert.match(raw, /WinAnsiEncoding/);
});

test('el PDF traduce los códigos internos al lenguaje del negocio', () => {
  const text = pdfText(createReceiptPdf(snapshot));
  assert.match(text, /Abono a capital/);
  assert.match(text, /Efectivo/);
  assert.match(text, /CONFIRMADO/);
  // Nada de enums crudos en un documento que recibe el cliente.
  assert.doesNotMatch(text, /PRINCIPAL_PREPAYMENT|CASH\b|CONFIRMED/);
});

test('PDF e impresión muestran exactamente la misma información', () => {
  const document = buildReceiptDocument(snapshot);
  const text = pdfText(createReceiptPdf(snapshot));
  const html = renderReceiptHtml(snapshot);

  const values = document.sections.flatMap((section) =>
    section.rows.map((row) => row.value));
  for (const value of [...values, document.hero.amount, document.header.receiptNumber]) {
    assert.ok(text.includes(value), `falta en el PDF: ${value}`);
    assert.ok(
      html.includes(value.replaceAll('&', '&amp;')),
      `falta en la impresión: ${value}`
    );
  }
  for (const section of document.sections) {
    assert.ok(html.includes(section.title), `falta la sección ${section.title}`);
  }
});

test('el recibo histórico avisa y no inventa saldos', () => {
  const text = pdfText(createReceiptPdf(legacy));
  const html = renderReceiptHtml(legacy);
  for (const output of [text, html]) {
    assert.match(output, /Recibo histórico reconstruido/i);
    assert.match(output, /No disponible/);
    // Cero no es lo mismo que "no se guardó".
    assert.doesNotMatch(output, /DOP 0\.00/);
  }
});

test('un pago con mora desglosa cada concepto', () => {
  const withLateFee: ReceiptSnapshot = {
    ...snapshot,
    classification: 'INSTALLMENT_REGULAR',
    amount: 12_400.5,
    allocation: {
      capital: 9_000.25, interest: 2_400.25, lateFee: 750, charges: 250, other: 0
    }
  };
  const text = pdfText(createReceiptPdf(withLateFee));
  assert.match(text, /Capital aplicado/);
  assert.match(text, /DOP 9,000\.25/);
  assert.match(text, /DOP 2,400\.25/);
  assert.match(text, /DOP 750\.00/);
  // Cargos y otros se suman en una sola fila.
  assert.match(text, /DOP 250\.00/);
  assert.match(text, /Total pagado/);
  assert.match(text, /DOP 12,400\.50/);
});

test('un pago parcial muestra el saldo que queda', () => {
  const partial: ReceiptSnapshot = {
    ...snapshot,
    classification: 'INSTALLMENT_PARTIAL',
    amount: 500,
    allocation: { capital: 300, interest: 200, lateFee: 0, charges: 0, other: 0 },
    balanceBefore: 80_000,
    balanceAfter: 79_500,
    nextPaymentAmount: 1_240
  };
  const text = pdfText(createReceiptPdf(partial));
  assert.match(text, /Abono parcial a cuota/);
  assert.match(text, /DOP 79,500\.00/);
  assert.match(text, /Próxima cuota/);
  assert.match(text, /DOP 1,240\.00/);
});

test('la identificación del cliente se entrega enmascarada', () => {
  // El recibo se entrega en mano y se fotografía: el documento completo no
  // tiene por qué viajar en él.
  assert.equal(maskDocument('00100000001'), '•••••••0001');
  assert.equal(maskDocument('001-1234567-8'), '•••-•••••67-8');
  assert.equal(maskDocument(''), 'No indicado');
  assert.equal(maskDocument(null), 'No indicado');

  const text = pdfText(createReceiptPdf(snapshot));
  assert.doesNotMatch(text, /00100000001/);
  assert.doesNotMatch(renderReceiptHtml(snapshot), /00100000001/);
});

test('el pago anulado se identifica en las dos salidas', () => {
  const voided: ReceiptSnapshot = {
    ...snapshot,
    status: 'VOIDED',
    voidedAt: '2026-10-25T15:00:00.000Z',
    voidedBy: 'Supervisor Demo',
    voidReason: 'Cobro duplicado en la misma jornada.'
  };
  const text = pdfText(createReceiptPdf(voided));
  const html = renderReceiptHtml(voided);
  for (const output of [text, html]) {
    assert.match(output, /ANULADO/);
    assert.match(output, /Supervisor Demo/);
    assert.match(output, /Cobro duplicado/);
  }
});

test('la empresa sin logotipo produce un recibo igual de válido', () => {
  const withoutLogo = renderReceiptHtml(snapshot);
  assert.doesNotMatch(withoutLogo, /<img/);
  assert.match(withoutLogo, /Finanzas Demo/);

  const withLogo = renderReceiptHtml({
    ...snapshot,
    company: { ...snapshot.company, logoUrl: 'https://cdn.example.test/logo.png' }
  });
  assert.match(withLogo, /<img src="https:\/\/cdn\.example\.test\/logo\.png"/);
});

test('el logotipo solo se acepta con un esquema seguro', () => {
  // `logo_url` lo escribe la empresa. Un recibo se abre en una ventana
  // aparte: no hay motivo para permitir ahí un esquema ejecutable.
  assert.equal(safeLogoUrl('https://cdn.example.test/a.png'), 'https://cdn.example.test/a.png');
  assert.equal(safeLogoUrl('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
  assert.equal(safeLogoUrl('javascript:alert(1)'), null);
  assert.equal(safeLogoUrl('http://cdn.example.test/a.png'), null);
  assert.equal(safeLogoUrl('data:text/html;base64,AAAA'), null);
  assert.equal(safeLogoUrl(null), null);

  const html = renderReceiptHtml({
    ...snapshot,
    company: { ...snapshot.company, logoUrl: 'javascript:alert(1)' }
  });
  assert.doesNotMatch(html, /javascript:/);
  assert.doesNotMatch(html, /<img/);
});

test('el texto que escribe una persona nunca se interpreta como marcado', () => {
  const hostile: ReceiptSnapshot = {
    ...snapshot,
    client: { name: '<script>alert(1)</script>', documentNumber: '001' },
    notes: '"><img src=x onerror=alert(1)>'
  };
  const html = renderReceiptHtml(hostile);
  // El texto se ve tal cual lo escribieron, pero como texto: ninguna de sus
  // etiquetas llega a existir en el documento.
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&quot;&gt;&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('los datos largos se recortan en vez de desbordar la página', () => {
  const long: ReceiptSnapshot = {
    ...snapshot,
    client: {
      name: 'María de los Ángeles Guadalupe Hernández Santana de la Cruz Peña',
      documentNumber: '001-1234567-8'
    },
    notes: 'Pago recibido en la sucursal principal después de una gestión de '
      + 'cobranza extensa que requirió varias visitas y una promesa previa '
      + 'incumplida por el cliente durante el mes anterior.',
    loan: { id: 'loan-a', number: 'PRE-2026-000000000000000000001' }
  };
  const pdf = createReceiptPdf(long);
  assert.equal(pdf.subarray(0, 8).toString('ascii'), '%PDF-1.4');
  const text = pdfText(pdf);
  // El nombre se conserva y el comentario largo se reparte en líneas.
  assert.match(text, /María de los Ángeles/);
  assert.match(text, /Pago recibido en la sucursal/);
});

test('cada empresa imprime en su propio tamaño de papel', () => {
  const letter: ReceiptSnapshot = {
    ...snapshot,
    company: { ...snapshot.company, paperSize: 'LETTER' }
  };
  assert.match(createReceiptPdf(snapshot).toString('latin1'), /MediaBox \[0 0 595\.28 841\.89\]/);
  assert.match(createReceiptPdf(letter).toString('latin1'), /MediaBox \[0 0 612 792\]/);
  assert.match(renderReceiptHtml(snapshot), /size: A4/);
  assert.match(renderReceiptHtml(letter), /size: Letter/);
  // Un recibo antiguo, sin la preferencia guardada, sigue saliendo en A4.
  assert.equal(buildReceiptDocument(snapshot).paper, 'A4');
});

test('la impresión no lleva controles de la aplicación', () => {
  const html = renderReceiptHtml(snapshot);
  assert.doesNotMatch(html, /<button|<a\s|lucide-icon|modal-actions|_ngcontent|\sng-[a-z]/);
  assert.doesNotMatch(html, /<script/);
  assert.match(html, /@page/);
  assert.match(html, /@media print/);
});

test('el dinero se formatea igual en las dos salidas', () => {
  assert.equal(formatMoney(1234567.891, 'DOP'), 'DOP 1,234,567.89');
  assert.equal(formatMoney(0, 'DOP'), 'DOP 0.00');
  assert.equal(formatMoney(-50.5, 'USD'), '-USD 50.50');
  assert.equal(formatMoney(Number.NaN, 'DOP'), 'DOP 0.00');
});

test('la sucursal aparece solo cuando el recibo la guardó', () => {
  assert.doesNotMatch(renderReceiptHtml(snapshot), /Sucursal/);
  const withBranch = renderReceiptHtml({
    ...snapshot,
    branch: { id: 'b1', name: 'Sucursal Central' }
  });
  assert.match(withBranch, /Sucursal Central/);
});

/**
 * Un prestamista particular no tiene RNC.
 *
 * El recibo no puede imprimir una etiqueta fiscal vacía ni inventar un tipo:
 * o hay identificación y se muestra, o no aparece la línea.
 */
test('el recibo omite la identificación fiscal cuando la empresa no la tiene', () => {
  const particular: ReceiptSnapshot = {
    ...snapshot,
    company: { name: 'Juan Pérez Préstamos' }
  };
  const document = buildReceiptDocument(particular);
  const serialized = JSON.stringify(document);
  assert.ok(
    !serialized.includes('RNC'),
    'no debe aparecer ninguna etiqueta de RNC sin identificación registrada'
  );
  assert.ok(
    !/"(RNC|CEDULA)"?\s*:\s*""/.test(serialized),
    'no debe imprimirse una línea fiscal vacía'
  );
  // El nombre sí se conserva: el recibo sigue identificando a quien cobra.
  assert.ok(serialized.includes('Juan Pérez Préstamos'));
});

test('con identificación registrada el recibo sí la muestra', () => {
  const conRnc = buildReceiptDocument({
    ...snapshot,
    company: { name: 'Finanzas Demo', taxId: '130-86234-6', taxIdType: 'RNC' }
  });
  assert.ok(JSON.stringify(conRnc).includes('130-86234-6'));
});

test('una cédula se etiqueta como cédula, no como RNC', () => {
  const conCedula = buildReceiptDocument({
    ...snapshot,
    company: { name: 'Juan Pérez', taxId: '001-0000000-1', taxIdType: 'CEDULA' }
  });
  const serialized = JSON.stringify(conCedula);
  assert.ok(serialized.includes('CEDULA'));
  assert.ok(!serialized.includes('RNC'));
});

/**
 * La vista previa del recibo debe verse, no solo imprimirse.
 *
 * El documento se carga en un `iframe` desde un `blob:`. Un `blob:` pertenece
 * al origen que lo creó, y un `sandbox` vacío asigna al marco un origen opaco
 * que no puede leerlo: el recibo salía en blanco mientras imprimir y
 * descargar sí funcionaban, porque esos dos no pasan por el iframe.
 *
 * Comprobado en el navegador: con `sandbox` vacío el documento queda vacío;
 * con `allow-same-origin` se ve. Y un guion dentro del marco **no** se
 * ejecuta, porque `allow-scripts` sigue fuera.
 */
test('la vista previa del recibo puede leer su propio documento', () => {
  const dialog = readFileSync(
    new URL(
      '../../algocredito-frontend/src/app/features/payments/components/'
      + 'payment-receipt-dialog.component.html',
      import.meta.url
    ),
    'utf8'
  );
  // Se mira el valor del atributo, no el texto del archivo: el comentario
  // que hay junto al marco menciona `allow-scripts` justo para explicar por
  // qué se queda fuera.
  const sandbox = dialog.match(/<iframe[^>]*\ssandbox(?:="([^"]*)")?/);
  assert.ok(sandbox, 'el recibo debe cargarse en un iframe con sandbox');
  const permisos = (sandbox![1] ?? '').split(/\s+/).filter(Boolean);
  assert.deepEqual(
    permisos,
    ['allow-same-origin'],
    'sin este permiso el marco tiene origen opaco y no puede leer el blob'
  );
  // Lo peligroso sería combinarlo con `allow-scripts`: un documento podría
  // salirse de su propio aislamiento. Por separado solo permite leer el blob.
  assert.ok(
    !permisos.includes('allow-scripts'),
    'el marco del recibo nunca debe poder ejecutar guiones'
  );
});

/*
 * Quien atendió va con su código humano, la caja aparte, y el recibo
 * histórico sin cajero guardado sigue diciendo quién recibió el dinero.
 */
test('el recibo identifica al cajero con su código y la caja por separado', () => {
  const withCashier: ReceiptSnapshot = {
    ...snapshot,
    branch: { id: 'b1', name: 'Sucursal Principal' },
    register: { name: 'Caja 02', code: 'CAJA-02' },
    cashier: { name: 'María Pérez', code: 'CJ-000027' },
    receivedBy: 'María Pérez'
  };
  const document = buildReceiptDocument(withCashier);
  const rows = Object.fromEntries(
    document.sections.find((section) => section.title === 'Transacción')!.rows.map((row) => [row.label, row.value])
  );
  assert.equal(rows['Atendido por'], 'María Pérez · CJ-000027');
  assert.equal(rows['Caja'], 'Caja 02');
  assert.equal(rows['Sucursal'], 'Sucursal Principal');
  assert.equal(rows['Recibido por'], undefined, 'no se repite a la misma persona');
  assert.equal(rows['Concepto'], 'Abono a capital');
  assert.equal(rows['Forma de pago'], 'Efectivo');

  // Quien recibió el dinero no es quien atendió: se dicen los dos.
  const split = buildReceiptDocument({ ...withCashier, receivedBy: 'Pedro Cobrador' });
  const splitRows = Object.fromEntries(
    split.sections.find((section) => section.title === 'Transacción')!.rows.map((row) => [row.label, row.value])
  );
  assert.equal(splitRows['Atendido por'], 'María Pérez · CJ-000027');
  assert.equal(splitRows['Recibido por'], 'Pedro Cobrador');

  // Recibo anterior a la identidad de cajero: quien recibió, sin código ni caja.
  const legacyRows = Object.fromEntries(
    buildReceiptDocument(snapshot).sections.find((section) => section.title === 'Transacción')!.rows.map((row) => [row.label, row.value])
  );
  assert.equal(legacyRows['Atendido por'], 'Usuario Demo');
  assert.equal(legacyRows['Caja'], undefined);

  // Las tres salidas dicen lo mismo y ninguna enseña identificadores técnicos.
  const html = renderReceiptHtml(withCashier);
  const pdf = pdfText(createReceiptPdf(withCashier));
  for (const output of [html, pdf]) {
    assert.match(output, /Atendido por/);
    assert.match(output, /María Pérez · CJ-000027/);
    assert.match(output, /Caja 02/);
    assert.doesNotMatch(output, /loan-a/, 'el id del préstamo no se imprime');
  }
});
