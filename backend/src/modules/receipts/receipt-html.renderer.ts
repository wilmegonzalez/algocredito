import {
  PAPER_SIZES,
  RECEIPT_THEME,
  buildReceiptDocument,
  cssColor,
  type ReceiptDocument,
  type ReceiptSnapshot
} from './receipt-document.js';

/**
 * Renderiza el recibo como HTML, para la vista previa y para la impresión.
 *
 * Es una de las dos salidas del documento canónico; la otra es el PDF. Las
 * dos leen la misma definición y los mismos tokens de diseño, así que no
 * pueden divergir en contenido ni en aspecto.
 *
 * El HTML se genera en el backend, no en Angular, por dos motivos: el
 * comprobante inmutable ya vive aquí y así el navegador nunca compone datos
 * financieros por su cuenta; y evita mantener una segunda plantilla en el
 * frontend, que era justo el origen de la inconsistencia.
 */

/**
 * Escape para texto que se incrusta en HTML.
 *
 * Todo dato del recibo pasa por aquí: nombres de cliente, comentarios y
 * referencias son texto que escribió una persona y nunca se interpreta como
 * marcado.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * El logotipo solo se acepta como `https:` o como `data:` de imagen.
 *
 * `logo_url` lo escribe la empresa, así que podría traer `javascript:` u
 * otro esquema. Un recibo se abre en una ventana nueva y se imprime: no hay
 * ninguna razón para permitir ahí un esquema ejecutable.
 */
export function safeLogoUrl(value: string | null): string | null {
  if (!value) return null;
  const url = value.trim();
  if (/^https:\/\/[^\s"'<>]+$/i.test(url)) return url;
  if (/^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);base64,[a-z0-9+/=]+$/i.test(url)) {
    return url;
  }
  return null;
}

function renderRows(rows: ReceiptDocument['sections'][number]['rows']): string {
  return rows.map((row) => {
    const classes = [
      'row',
      row.wide ? 'wide' : '',
      row.emphasis ? 'emphasis' : ''
    ].filter(Boolean).join(' ');
    return `<div class="${classes}">`
      + `<dt>${escapeHtml(row.label)}</dt>`
      + `<dd>${escapeHtml(row.value)}</dd>`
      + '</div>';
  }).join('');
}

function renderSections(document: ReceiptDocument): string {
  return document.sections.map((section) => {
    const tone = section.tone && section.tone !== 'default'
      ? ` tone-${section.tone}`
      : '';
    return `<section class="block${tone}">`
      + `<h2>${escapeHtml(section.title)}</h2>`
      + `<dl class="rows">${renderRows(section.rows)}</dl>`
      + '</section>';
  }).join('');
}

function styles(document: ReceiptDocument): string {
  const paper = PAPER_SIZES[document.paper];
  const theme = RECEIPT_THEME;
  const ink = cssColor(theme.ink);
  const muted = cssColor(theme.muted);
  const brand = cssColor(theme.brand);
  const hairline = cssColor(theme.hairline);
  const wash = cssColor(theme.wash);
  const danger = cssColor(theme.danger);
  const marginMm = (theme.margin.x / 72 * 25.4).toFixed(1);

  return `
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #f2f4f3; }
    body {
      font: 13px/1.45 "Helvetica Neue", Helvetica, Arial, sans-serif;
      color: ${ink};
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .sheet {
      width: ${paper.cssWidth};
      min-height: ${paper.cssHeight};
      margin: 16px auto;
      padding: ${marginMm}mm;
      background: #fff;
      box-shadow: 0 2px 14px rgba(20, 40, 30, .12);
    }
    .head {
      display: flex; justify-content: space-between; align-items: flex-start;
      gap: 20px; padding-bottom: 14px; border-bottom: 2px solid ${brand};
    }
    .brand { display: flex; gap: 12px; align-items: flex-start; min-width: 0; }
    .brand img { max-width: 116px; max-height: 58px; object-fit: contain; }
    .brand .who { min-width: 0; }
    .brand h1 {
      margin: 0 0 3px; font-size: ${theme.size.company}pt; line-height: 1.2;
      word-break: break-word;
    }
    .brand p { margin: 1px 0; font-size: ${theme.size.label}pt; color: ${muted}; }
    .doc { text-align: right; flex: 0 0 auto; }
    .doc .title {
      margin: 0; font-size: ${theme.size.title}pt; font-weight: 800;
      letter-spacing: .09em; color: ${brand};
    }
    .doc .number { margin: 4px 0 0; font-size: 12pt; font-weight: 700; }
    .doc .issued { margin: 2px 0 0; font-size: ${theme.size.label}pt; color: ${muted}; }
    .doc .status {
      display: inline-block; margin-top: 6px; padding: 3px 10px;
      border-radius: 999px; font-size: ${theme.size.label}pt; font-weight: 800;
      letter-spacing: .06em; background: ${wash}; color: ${brand};
    }
    .doc .status.voided { background: #fdecec; color: ${danger}; }

    .hero {
      margin: 16px 0; padding: 14px 18px; border-radius: 8px; background: ${wash};
      display: flex; justify-content: space-between; align-items: baseline; gap: 14px;
    }
    .hero .label {
      font-size: ${theme.size.label}pt; font-weight: 800; letter-spacing: .09em;
      color: ${muted};
    }
    .hero .amount {
      font-size: ${theme.size.heroAmount}pt; font-weight: 800; color: ${brand};
      white-space: nowrap;
    }
    .hero .caption { font-size: ${theme.size.label}pt; color: ${muted}; }

    .block { margin-top: 14px; page-break-inside: avoid; break-inside: avoid; }
    .block h2 {
      margin: 0 0 6px; font-size: ${theme.size.sectionTitle}pt; font-weight: 800;
      letter-spacing: .1em; text-transform: uppercase; color: ${muted};
      padding-bottom: 4px; border-bottom: 1px solid ${hairline};
    }
    .rows { display: grid; grid-template-columns: 1fr 1fr; gap: 0 18px; margin: 0; }
    .row {
      display: flex; justify-content: space-between; align-items: baseline;
      gap: 10px; padding: 5px 0; border-bottom: 1px solid ${hairline};
      min-width: 0;
    }
    .row.wide { grid-column: 1 / -1; }
    .row dt {
      font-size: ${theme.size.label}pt; color: ${muted}; flex: 0 0 auto;
    }
    .row dd {
      margin: 0; font-size: ${theme.size.value}pt; font-weight: 600;
      text-align: right; word-break: break-word; min-width: 0;
    }
    .row.emphasis dt { font-weight: 800; color: ${ink}; }
    .row.emphasis dd { font-size: ${theme.size.total}pt; font-weight: 800; color: ${brand}; }

    .block.tone-warning h2 { color: #8a6320; border-bottom-color: #f0e0c2; }
    .block.tone-warning .row { border-bottom-color: #f0e0c2; }
    .block.tone-danger h2 { color: ${danger}; border-bottom-color: #f4d4d4; }
    .block.tone-danger .row { border-bottom-color: #f4d4d4; }
    .block.tone-danger dd { color: ${danger}; }

    .foot {
      margin-top: 20px; padding-top: 12px; border-top: 1px solid ${hairline};
      text-align: center; font-size: ${theme.size.footer}pt; color: ${muted};
    }
    .foot .thanks { font-weight: 700; color: ${ink}; margin: 0 0 3px; }
    .foot p { margin: 2px 0; word-break: break-word; }

    @page { size: ${document.paper === 'LETTER' ? 'Letter' : 'A4'}; margin: 0; }
    @media print {
      html, body { background: #fff; }
      .sheet {
        width: auto; min-height: 0; margin: 0; box-shadow: none;
        padding: ${marginMm}mm;
      }
    }
  `;
}

export function renderReceiptHtml(snapshot: ReceiptSnapshot): string {
  const document = buildReceiptDocument(snapshot);
  const header = document.header;
  const logo = safeLogoUrl(header.logoUrl);

  const identity = [
    header.taxLine ? `<p>${escapeHtml(header.taxLine)}</p>` : '',
    header.addressLine ? `<p>${escapeHtml(header.addressLine)}</p>` : '',
    header.phoneLine ? `<p>${escapeHtml(header.phoneLine)}</p>` : ''
  ].join('');

  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(header.receiptNumber)}</title>
<style>${styles(document)}</style>
</head>
<body>
<main class="sheet">
  <header class="head">
    <div class="brand">
      ${logo ? `<img src="${escapeHtml(logo)}" alt="">` : ''}
      <div class="who">
        <h1>${escapeHtml(header.companyName)}</h1>
        ${identity}
      </div>
    </div>
    <div class="doc">
      <p class="title">${escapeHtml(header.title)}</p>
      <p class="number">${escapeHtml(header.receiptNumber)}</p>
      <p class="issued">${escapeHtml(header.issuedAt)}</p>
      <span class="status${header.isVoided ? ' voided' : ''}">${escapeHtml(header.status)}</span>
    </div>
  </header>

  <div class="hero">
    <div>
      <div class="label">${escapeHtml(document.hero.label)}</div>
      <div class="caption">${escapeHtml(document.hero.caption)}</div>
    </div>
    <div class="amount">${escapeHtml(document.hero.amount)}</div>
  </div>

  ${renderSections(document)}

  <footer class="foot">
    <p class="thanks">${escapeHtml(document.footer.thanks)}</p>
    <p>${escapeHtml(document.footer.companyLine)}</p>
    ${document.footer.custom ? `<p>${escapeHtml(document.footer.custom)}</p>` : ''}
    <p>${escapeHtml(document.footer.identifier)}</p>
  </footer>
</main>
</body>
</html>`;
}
