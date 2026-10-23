/**
 * Definición única del recibo de pago.
 *
 * Este módulo es **la** fuente visual del recibo. Describe qué secciones
 * tiene, en qué orden, con qué etiquetas, qué se enmascara y cómo se
 * formatea cada valor, además de los tokens de diseño (colores, tamaños,
 * márgenes) que dan su aspecto.
 *
 *      receipt-document.ts   <- aquí
 *              |
 *              +--> receipt-html.renderer.ts   (vista previa e impresión)
 *              +--> receipt-pdf.service.ts     (PDF descargable)
 *
 * Antes existían dos diseños independientes: un HTML en el frontend para
 * imprimir y un PDF de texto plano en el backend. Divergían en contenido
 * (el PDF no tenía logo, ni dirección, ni sucursal, y perdía los acentos) y
 * en aspecto. Al vivir la definición en un solo sitio, ninguna de las dos
 * salidas puede volver a desviarse: si aquí se añade una fila, aparece en
 * las tres vistas.
 *
 * Todo es puro y sin dependencias: se prueba sin base de datos ni navegador.
 */

export type ReceiptPaperSize = 'A4' | 'LETTER';

export interface ReceiptSnapshot {
  receiptNumber: string;
  paymentDate: string;
  operationalDate: string;
  status: string;
  classification: string;
  company: {
    name: string;
    legalName?: string | null;
    taxId?: string | null;
    /** RNC, cédula… Solo se muestra si hay identificación fiscal. */
    taxIdType?: string | null;
    phone?: string | null;
    address?: string | null;
    /** URL del logotipo. Opcional: hay empresas que no lo cargan. */
    logoUrl?: string | null;
    /** Texto libre al pie, definido por la empresa. */
    receiptFooter?: string | null;
    paperSize?: ReceiptPaperSize | null;
  };
  client: { name: string; documentNumber?: string | null; };
  loan: { id: string; number: string; };
  /** Sucursal donde se cobró. Ausente en recibos anteriores a sucursales. */
  branch?: { id?: string | null; name?: string | null; } | null;
  /** Caja (terminal) por la que entró el cobro, si hubo jornada. */
  register?: { name?: string | null; code?: string | null; } | null;
  /**
   * Quien atendió: nombre y código humano (CJ-000027) **tal como eran al
   * cobrar**. Se guardan en el comprobante, así que un cambio de sucursal,
   * de función o una baja posterior no alteran quién firmó este recibo.
   */
  cashier?: { name: string; code?: string | null; } | null;
  /**
   * Desde la 158 todo recibo nuevo separa la información de caja: quién
   * (código de cajero), dónde (sucursal y caja física) y qué operación de
   * ingreso (consecutivo CJ, si el cobro la generó). `incomeOperationCode` es
   * nulo cuando el pago no tuvo ingreso de caja: nunca se inventa. Los recibos
   * anteriores no tienen este campo y se imprimen exactamente como antes.
   */
  cashInfo?: { incomeOperationCode: string | null } | null;
  /**
   * 170: un pago con fondos de una cuenta del cliente. La cuenta va enmascarada
   * y con el comprobante MOV de su débito; los recibos sin este campo se
   * imprimen exactamente como antes.
   */
  /** 171: `mandateReference` marca el débito automático por mandato; sin ella, el presencial de 170. */
  accountDebit?: { accountNumber: string; voucherNumber: string; mandateReference?: string } | null;
  currency: string;
  amount: number;
  allocation: { capital: number; interest: number; lateFee: number; charges: number; other: number; };
  balanceBefore: number;
  balanceAfter: number;
  nextPaymentDate?: string | null;
  /** Importe de la próxima cuota, cuando el préstamo sigue vivo. */
  nextPaymentAmount?: number | null;
  overdueInstallmentsAfter: number | null;
  method: string;
  reference?: string | null;
  receivedBy: string;
  notes?: string | null;
  voidedAt?: string | null;
  voidedBy?: string | null;
  voidReason?: string | null;
  legacyReconstructed?: boolean;
  historicalNotice?: string | null;
}

// ---------------------------------------------------------------------------
// Tokens de diseño. Los consumen por igual el HTML y el PDF, de modo que el
// color de un título o el tamaño de una cifra se cambian una sola vez.
// ---------------------------------------------------------------------------

export const RECEIPT_THEME = {
  ink: { r: 0.13, g: 0.19, b: 0.16 },
  muted: { r: 0.41, g: 0.47, b: 0.44 },
  brand: { r: 0.12, g: 0.46, b: 0.28 },
  hairline: { r: 0.87, g: 0.90, b: 0.88 },
  wash: { r: 0.94, g: 0.97, b: 0.95 },
  danger: { r: 0.70, g: 0.18, b: 0.18 },
  size: {
    company: 15,
    title: 10,
    heroAmount: 26,
    sectionTitle: 8,
    label: 7.5,
    value: 9.5,
    total: 12,
    footer: 7.5
  },
  /** Márgenes de página en puntos (1pt = 1/72"). */
  margin: { x: 44, top: 44, bottom: 44 }
} as const;

export function cssColor(color: { r: number; g: number; b: number }): string {
  const channel = (value: number) => Math.round(value * 255);
  return `rgb(${channel(color.r)}, ${channel(color.g)}, ${channel(color.b)})`;
}

/** Dimensiones en puntos PostScript, que es como las mide el PDF. */
export const PAPER_SIZES: Record<ReceiptPaperSize, {
  width: number; height: number; cssWidth: string; cssHeight: string;
}> = {
  A4: { width: 595.28, height: 841.89, cssWidth: '210mm', cssHeight: '297mm' },
  LETTER: { width: 612, height: 792, cssWidth: '216mm', cssHeight: '279mm' }
};

export function paperSizeOf(snapshot: ReceiptSnapshot): ReceiptPaperSize {
  return snapshot.company.paperSize === 'LETTER' ? 'LETTER' : 'A4';
}

// ---------------------------------------------------------------------------
// Formato y saneamiento de valores.
// ---------------------------------------------------------------------------

const METHOD_LABELS: Record<string, string> = {
  CASH: 'Efectivo',
  TRANSFER: 'Transferencia',
  BANK_DEPOSIT: 'Depósito bancario',
  CARD: 'Tarjeta',
  CHECK: 'Cheque',
  DIRECT_DEBIT: 'Débito automático',
  CUSTOMER_ACCOUNT: 'Débito a cuenta del cliente',
  OTHER: 'Otro'
};

const CLASSIFICATION_LABELS: Record<string, string> = {
  INSTALLMENT_REGULAR: 'Cuota regular',
  INSTALLMENT_PARTIAL: 'Abono parcial a cuota',
  PRINCIPAL_PREPAYMENT: 'Abono a capital',
  PAYOFF: 'Liquidación del préstamo',
  LATE_FEE_ONLY: 'Pago de mora',
  OTHER: 'Otro concepto'
};

const STATUS_LABELS: Record<string, string> = {
  CONFIRMED: 'CONFIRMADO',
  VOIDED: 'ANULADO'
};

export function methodLabel(value: string): string {
  return METHOD_LABELS[value] ?? humanize(value);
}

export function classificationLabel(value: string): string {
  return CLASSIFICATION_LABELS[value] ?? humanize(value);
}

export function statusLabel(value: string): string {
  return STATUS_LABELS[value] ?? humanize(value);
}

/**
 * Último recurso para un código que no está en el catálogo: se muestra
 * legible en vez de en mayúsculas con guiones bajos, que es como se veía
 * antes en el PDF (`INSTALLMENT_REGULAR`).
 */
function humanize(value: string): string {
  const clean = String(value ?? '').replace(/_/g, ' ').trim().toLowerCase();
  return clean ? clean.charAt(0).toUpperCase() + clean.slice(1) : 'No indicado';
}

export function formatMoney(value: number, currency: string): string {
  const amount = Number.isFinite(Number(value)) ? Number(value) : 0;
  const fixed = Math.abs(amount).toFixed(2);
  const [whole = '0', decimals = '00'] = fixed.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const sign = amount < 0 ? '-' : '';
  return `${sign}${currency} ${grouped}.${decimals}`;
}

/**
 * Fecha y hora en español, sin depender de `Intl` con datos de zona: el
 * recibo guarda el instante y la fecha operativa ya resueltos por el
 * backend, así que aquí solo se presentan.
 */
const MONTHS = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'
];

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return 'No indicada';
  const at = new Date(value);
  if (!Number.isFinite(at.getTime())) return String(value);
  const hours24 = at.getUTCHours();
  const suffix = hours24 >= 12 ? 'p. m.' : 'a. m.';
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  const minutes = String(at.getUTCMinutes()).padStart(2, '0');
  return `${at.getUTCDate()} de ${MONTHS[at.getUTCMonth()]} de ${at.getUTCFullYear()}`
    + `, ${hours12}:${minutes} ${suffix}`;
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return 'No aplica';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  if (!match) return String(value);
  const [, year, month, day] = match;
  return `${Number(day)} de ${MONTHS[Number(month) - 1]} de ${year}`;
}

/**
 * Identificación parcialmente enmascarada.
 *
 * Un recibo se entrega en mano, se fotografía y se archiva; el documento
 * completo del cliente no necesita estar ahí para identificar el pago. Se
 * conservan los últimos cuatro caracteres, que es lo que permite reconocerlo
 * sin exponerlo. Se aplica al presentar, no al guardar, así que los recibos
 * históricos también quedan protegidos.
 */
export function maskDocument(value: string | null | undefined): string {
  const raw = String(value ?? '').trim();
  if (!raw) return 'No indicado';
  const visible = raw.slice(-4);
  const hidden = raw.slice(0, -4).replace(/[^\s-]/g, '•');
  return hidden ? `${hidden}${visible}` : visible;
}

// ---------------------------------------------------------------------------
// Documento canónico: qué se ve y en qué orden.
// ---------------------------------------------------------------------------

export type ReceiptRow = {
  label: string;
  value: string;
  /** Resalta el valor: se usa para los totales. */
  emphasis?: boolean;
  /** Ocupa la fila completa en vez de media. */
  wide?: boolean;
};

export type ReceiptSection = {
  title: string;
  rows: ReceiptRow[];
  /** Sección de aviso (histórico, anulación): se pinta destacada. */
  tone?: 'default' | 'warning' | 'danger';
};

export type ReceiptDocument = {
  paper: ReceiptPaperSize;
  header: {
    logoUrl: string | null;
    companyName: string;
    taxLine: string | null;
    addressLine: string | null;
    phoneLine: string | null;
    title: string;
    receiptNumber: string;
    issuedAt: string;
    status: string;
    isVoided: boolean;
  };
  hero: { label: string; amount: string; caption: string };
  sections: ReceiptSection[];
  footer: {
    thanks: string;
    companyLine: string;
    identifier: string;
    custom: string | null;
  };
};

const UNAVAILABLE = 'No disponible';

/**
 * Filas del bloque «Información de caja» de un recibo 158: cada una solo si
 * el comprobante guardó el dato al emitirse. Nunca se reconstruye un código
 * con el valor administrativo actual del cajero o de la caja.
 */
export function cashInformationRows(snapshot: Pick<ReceiptSnapshot, 'cashier' | 'branch' | 'register' | 'cashInfo'>): ReceiptRow[] {
  const rows: ReceiptRow[] = [];
  if (snapshot.cashier?.name) rows.push({ label: 'Cajero', value: snapshot.cashier.name });
  if (snapshot.cashier?.code) rows.push({ label: 'Código de cajero', value: snapshot.cashier.code });
  if (snapshot.branch?.name) rows.push({ label: 'Sucursal', value: snapshot.branch.name });
  const register = snapshot.register;
  if (register?.code || register?.name) {
    const value = register.code && register.name && register.name !== register.code
      ? `${register.code} · ${register.name}`
      : (register.code || register.name)!;
    rows.push({ label: 'Caja', value });
  }
  if (snapshot.cashInfo?.incomeOperationCode) {
    rows.push({ label: 'Operación de ingreso', value: snapshot.cashInfo.incomeOperationCode });
  }
  return rows;
}

/** «María Pérez · CJ-000027», o quien recibió el pago si el recibo no guardó cajero. */
export function attendedBy(snapshot: Pick<ReceiptSnapshot, 'cashier' | 'receivedBy'>): string {
  const cashier = snapshot.cashier;
  if (cashier?.name) return cashier.code ? `${cashier.name} · ${cashier.code}` : cashier.name;
  return snapshot.receivedBy || 'No indicado';
}

/**
 * Construye el documento a partir del comprobante inmutable.
 *
 * Las filas se omiten cuando el dato no existe, en vez de imprimir un hueco:
 * una empresa sin RNC o un recibo anterior a las sucursales no deben mostrar
 * una etiqueta vacía.
 */
export function buildReceiptDocument(snapshot: ReceiptSnapshot): ReceiptDocument {
  const currency = snapshot.currency;
  const money = (value: number) => formatMoney(value, currency);
  const legacy = snapshot.legacyReconstructed === true;
  const isVoided = snapshot.status === 'VOIDED';

  const company = snapshot.company;
  const taxLine = company.taxId
    ? `${company.taxIdType || 'RNC'}: ${company.taxId}`
    : null;

  const sections: ReceiptSection[] = [];

  // --- Cliente -------------------------------------------------------------
  const clientRows: ReceiptRow[] = [
    { label: 'Nombre', value: snapshot.client.name || 'No indicado', wide: true },
    { label: 'Identificación', value: maskDocument(snapshot.client.documentNumber) },
    { label: 'Préstamo', value: snapshot.loan.number || 'No indicado' }
  ];
  sections.push({ title: 'Cliente', rows: clientRows });

  // --- Detalle del pago ----------------------------------------------------
  if (legacy) {
    sections.push({
      title: 'Detalle del pago',
      rows: [{
        label: 'Distribución',
        value: UNAVAILABLE,
        wide: true
      }]
    });
  } else {
    const chargesTotal = snapshot.allocation.charges + snapshot.allocation.other;
    const detailRows: ReceiptRow[] = [
      { label: 'Capital aplicado', value: money(snapshot.allocation.capital) },
      { label: 'Intereses', value: money(snapshot.allocation.interest) },
      { label: 'Mora', value: money(snapshot.allocation.lateFee) },
      { label: 'Cargos y otros', value: money(chargesTotal) },
      {
        label: 'Total pagado',
        value: money(snapshot.amount),
        emphasis: true,
        wide: true
      }
    ];
    sections.push({ title: 'Detalle del pago', rows: detailRows });
  }

  // --- Información financiera ---------------------------------------------
  const financialRows: ReceiptRow[] = legacy
    ? [
      { label: 'Saldo antes del pago', value: UNAVAILABLE },
      { label: 'Saldo después del pago', value: UNAVAILABLE }
    ]
    : [
      { label: 'Saldo antes del pago', value: money(snapshot.balanceBefore) },
      { label: 'Saldo después del pago', value: money(snapshot.balanceAfter) }
    ];
  if (!legacy && snapshot.nextPaymentDate) {
    financialRows.push({
      label: 'Fecha de próxima cuota',
      value: formatDate(snapshot.nextPaymentDate)
    });
    if (typeof snapshot.nextPaymentAmount === 'number') {
      financialRows.push({
        label: 'Próxima cuota',
        value: money(snapshot.nextPaymentAmount)
      });
    }
  }
  if (!legacy) {
    financialRows.push({
      label: 'Cuotas vencidas restantes',
      value: String(snapshot.overdueInstallmentsAfter ?? 0)
    });
  }
  sections.push({ title: 'Información financiera', rows: financialRows });

  // --- Transacción ---------------------------------------------------------
  // Un recibo con `cashInfo` (158 en adelante) lleva quién, dónde y qué
  // operación en su propio bloque; uno anterior conserva su presentación
  // original, fila por fila, para que reimprimirlo dé el mismo documento.
  const cashLayout = snapshot.cashInfo != null;
  const transactionRows: ReceiptRow[] = [
    { label: 'Forma de pago', value: methodLabel(snapshot.method) },
    { label: 'Referencia', value: snapshot.reference || 'Sin referencia' },
    { label: 'Concepto', value: classificationLabel(snapshot.classification) }
  ];
  if (!cashLayout || !snapshot.cashier?.name) {
    transactionRows.push({ label: 'Atendido por', value: attendedBy(snapshot) });
  }
  transactionRows.push({ label: 'Fecha operativa', value: formatDate(snapshot.operationalDate) });
  // Si quien recibió el dinero no es quien atendió la caja, se dicen los dos.
  if (snapshot.cashier?.name && snapshot.receivedBy && snapshot.receivedBy !== snapshot.cashier.name) {
    transactionRows.push({ label: 'Recibido por', value: snapshot.receivedBy });
  }
  if (!cashLayout && snapshot.branch?.name) {
    transactionRows.push({ label: 'Sucursal', value: snapshot.branch.name });
  }
  if (!cashLayout && snapshot.register?.name) {
    transactionRows.push({ label: 'Caja', value: snapshot.register.name });
  }
  if (snapshot.notes) {
    transactionRows.push({
      label: 'Comentarios', value: snapshot.notes, wide: true
    });
  }
  sections.push({ title: 'Transacción', rows: transactionRows });

  // --- Cuenta debitada (170) ------------------------------------------------
  if (snapshot.accountDebit) {
    sections.push({ title: 'Cuenta debitada', rows: [
      { label: 'Cuenta', value: snapshot.accountDebit.accountNumber },
      { label: 'Comprobante de cuenta', value: snapshot.accountDebit.voucherNumber },
      ...(snapshot.accountDebit.mandateReference ? [
        { label: 'Origen', value: 'Débito automático' },
        { label: 'Autorización del titular', value: snapshot.accountDebit.mandateReference }
      ] : [])
    ] });
  }

  // --- Información de caja (158) --------------------------------------------
  // Cuatro identificadores independientes: el recibo (encabezado), la persona
  // (código de cajero), la caja física y la operación de ingreso (CJ).
  if (cashLayout) {
    const cashRows = cashInformationRows(snapshot);
    if (cashRows.length) sections.push({ title: 'Información de caja', rows: cashRows });
  }

  // --- Avisos --------------------------------------------------------------
  if (isVoided) {
    sections.push({
      title: 'Pago anulado',
      tone: 'danger',
      rows: [
        { label: 'Anulado por', value: snapshot.voidedBy || 'No indicado' },
        { label: 'Fecha de anulación', value: formatDateTime(snapshot.voidedAt) },
        {
          label: 'Motivo',
          value: snapshot.voidReason || 'No indicado',
          wide: true
        }
      ]
    });
  }
  if (legacy) {
    sections.push({
      title: 'Recibo histórico reconstruido',
      tone: 'warning',
      rows: [{
        label: 'Aviso',
        value: snapshot.historicalNotice
          || 'Algunos datos no estaban disponibles cuando se registró este pago.',
        wide: true
      }]
    });
  }

  return {
    paper: paperSizeOf(snapshot),
    header: {
      logoUrl: company.logoUrl || null,
      companyName: company.legalName || company.name || 'Empresa',
      taxLine,
      addressLine: company.address || null,
      phoneLine: company.phone ? `Tel. ${company.phone}` : null,
      title: 'RECIBO DE PAGO',
      receiptNumber: snapshot.receiptNumber,
      issuedAt: formatDateTime(snapshot.paymentDate),
      status: statusLabel(snapshot.status),
      isVoided
    },
    hero: {
      label: 'MONTO RECIBIDO',
      amount: money(snapshot.amount),
      caption: classificationLabel(snapshot.classification)
    },
    sections,
    footer: {
      thanks: 'Gracias por su pago.',
      companyLine: [company.name, taxLine, company.phone]
        .filter(Boolean).join(' · '),
      identifier: `Recibo ${snapshot.receiptNumber}`,
      custom: company.receiptFooter || null
    }
  };
}
