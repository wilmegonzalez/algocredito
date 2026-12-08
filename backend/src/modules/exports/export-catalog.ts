/**
 * Catálogo de exportaciones.
 *
 * Declara qué se puede exportar, con qué permiso, qué columnas salen y cuáles
 * son sensibles. Tenerlo en un solo sitio evita que una consulta nueva
 * arrastre una cédula completa a un CSV sin que nadie lo note.
 *
 * Las consultas viven en el repositorio; aquí solo está la declaración, para
 * poder probarla sin base de datos.
 */

export type ExportColumn = {
  key: string;
  label: string;
  /**
   * Datos personales o financieros que no salen sin permiso explícito.
   * Sin `sensitive.export`, la columna se enmascara en vez de omitirse: quien
   * lee el archivo ve que el dato existe pero no puede leerlo.
   */
  sensitive?: boolean;
};

export type ExportDefinition = {
  code: string;
  label: string;
  permission: string;
  /** Formatos que tienen sentido para este conjunto. */
  formats: ('csv' | 'pdf')[];
  columns: ExportColumn[];
  /**
   * A partir de este número de filas la exportación se encola en vez de
   * generarse en la propia petición. Evita peticiones web eternas y picos de
   * memoria con carteras grandes.
   */
  inlineRowLimit: number;
};

export const EXPORT_CATALOG: ExportDefinition[] = [
  {
    code: 'CLIENTS',
    label: 'Clientes',
    permission: 'clients.export',
    formats: ['csv'],
    inlineRowLimit: 5_000,
    columns: [
      { key: 'code', label: 'Código' },
      { key: 'firstName', label: 'Nombres' },
      { key: 'lastName', label: 'Apellidos' },
      { key: 'documentNumber', label: 'Documento', sensitive: true },
      { key: 'phone', label: 'Teléfono', sensitive: true },
      { key: 'email', label: 'Correo', sensitive: true },
      { key: 'branchName', label: 'Sucursal' },
      { key: 'status', label: 'Estado' },
      { key: 'approvalStatus', label: 'Aprobación' },
      { key: 'createdAt', label: 'Alta' }
    ]
  },
  {
    code: 'LOANS',
    label: 'Préstamos',
    permission: 'loans.view',
    formats: ['csv'],
    inlineRowLimit: 5_000,
    columns: [
      { key: 'loanNumber', label: 'Número' },
      { key: 'clientName', label: 'Cliente' },
      { key: 'branchName', label: 'Sucursal' },
      { key: 'currency', label: 'Moneda' },
      { key: 'principal', label: 'Capital' },
      { key: 'totalPayable', label: 'Total a pagar' },
      { key: 'annualInterestRate', label: 'Tasa anual' },
      { key: 'installmentCount', label: 'Cuotas' },
      { key: 'status', label: 'Estado' },
      { key: 'disbursementDate', label: 'Desembolso' }
    ]
  },
  {
    code: 'PAYMENTS',
    label: 'Pagos',
    permission: 'payments.view',
    formats: ['csv'],
    inlineRowLimit: 10_000,
    columns: [
      { key: 'receiptNumber', label: 'Recibo' },
      { key: 'operationalDate', label: 'Fecha operativa' },
      { key: 'loanNumber', label: 'Préstamo' },
      { key: 'clientName', label: 'Cliente' },
      { key: 'branchName', label: 'Sucursal' },
      { key: 'currency', label: 'Moneda' },
      { key: 'amount', label: 'Monto' },
      { key: 'method', label: 'Método' },
      { key: 'status', label: 'Estado' },
      { key: 'recordedByName', label: 'Registrado por' }
    ]
  },
  {
    code: 'OVERDUE_INSTALLMENTS',
    label: 'Cuotas vencidas',
    permission: 'collections.view',
    formats: ['csv'],
    inlineRowLimit: 10_000,
    columns: [
      { key: 'loanNumber', label: 'Préstamo' },
      { key: 'clientName', label: 'Cliente' },
      { key: 'phone', label: 'Teléfono', sensitive: true },
      { key: 'branchName', label: 'Sucursal' },
      { key: 'installmentNumber', label: 'Cuota' },
      { key: 'dueDate', label: 'Vencimiento' },
      { key: 'daysOverdue', label: 'Días de mora' },
      { key: 'currency', label: 'Moneda' },
      { key: 'totalAmount', label: 'Importe' },
      { key: 'paidAmount', label: 'Pagado' },
      { key: 'pendingAmount', label: 'Pendiente' }
    ]
  },
  {
    code: 'PAYMENT_PROMISES',
    label: 'Promesas de pago',
    permission: 'collections.view',
    formats: ['csv'],
    inlineRowLimit: 10_000,
    columns: [
      { key: 'loanNumber', label: 'Préstamo' },
      { key: 'clientName', label: 'Cliente' },
      { key: 'branchName', label: 'Sucursal' },
      { key: 'currency', label: 'Moneda' },
      { key: 'promisedAmount', label: 'Monto prometido' },
      { key: 'promisedDate', label: 'Fecha prometida' },
      { key: 'status', label: 'Estado' },
      { key: 'recordedByName', label: 'Registrada por' }
    ]
  },
  {
    code: 'DISBURSEMENTS',
    label: 'Desembolsos',
    permission: 'loans.view',
    formats: ['csv'],
    inlineRowLimit: 5_000,
    columns: [
      { key: 'loanNumber', label: 'Préstamo' },
      { key: 'clientName', label: 'Cliente' },
      { key: 'branchName', label: 'Sucursal' },
      { key: 'operationalDate', label: 'Fecha operativa' },
      { key: 'currency', label: 'Moneda' },
      { key: 'principal', label: 'Capital' },
      { key: 'status', label: 'Estado' },
      { key: 'method', label: 'Método' },
      { key: 'origin', label: 'Origen' },
      { key: 'disbursedByName', label: 'Desembolsado por' }
    ]
  },
  {
    code: 'USERS',
    label: 'Usuarios',
    permission: 'team.view',
    formats: ['csv'],
    inlineRowLimit: 2_000,
    columns: [
      { key: 'name', label: 'Nombre' },
      { key: 'username', label: 'Usuario' },
      { key: 'email', label: 'Correo', sensitive: true },
      { key: 'operationalType', label: 'Perfil operativo' },
      { key: 'roleName', label: 'Rol principal' },
      { key: 'primaryBranchName', label: 'Sucursal principal' },
      { key: 'isActive', label: 'Activo' },
      { key: 'mfaEnabled', label: 'MFA' }
    ]
  },
  {
    code: 'RECONCILIATION_FINDINGS',
    label: 'Inconsistencias financieras',
    permission: 'reconciliation.view',
    formats: ['csv'],
    inlineRowLimit: 10_000,
    columns: [
      { key: 'findingType', label: 'Tipo' },
      { key: 'severity', label: 'Severidad' },
      { key: 'loanNumber', label: 'Préstamo' },
      { key: 'clientName', label: 'Cliente' },
      { key: 'currency', label: 'Moneda' },
      { key: 'expectedAmount', label: 'Esperado' },
      { key: 'foundAmount', label: 'Encontrado' },
      { key: 'differenceAmount', label: 'Diferencia' },
      { key: 'reviewStatus', label: 'Revisión' },
      { key: 'detectedAt', label: 'Detectada' }
    ]
  }
];

export function findExport(code: string): ExportDefinition | undefined {
  return EXPORT_CATALOG.find((item) => item.code === code);
}

/**
 * Columnas que salen para este usuario.
 *
 * Sin `sensitive.export`, las sensibles siguen apareciendo como columna pero
 * su contenido va enmascarado. Quitarlas del todo haría que dos exportaciones
 * del mismo conjunto tuvieran forma distinta según quién la pida, y eso rompe
 * cualquier proceso que consuma el archivo.
 */
export function visibleColumns(
  definition: ExportDefinition,
  canExportSensitive: boolean
): ExportColumn[] {
  return canExportSensitive
    ? definition.columns
    : definition.columns.map((column) => ({ ...column }));
}

/** Enmascara un valor sensible dejando solo lo justo para reconocerlo. */
export function maskSensitive(value: unknown): string {
  const text = String(value ?? '');
  if (!text) return '';
  if (text.length <= 4) return '•'.repeat(text.length);
  return `${'•'.repeat(text.length - 4)}${text.slice(-4)}`;
}

/**
 * Convierte filas en CSV.
 *
 * Separador `;` y BOM inicial, como el resto de exportaciones del sistema:
 * es lo que hace que Excel en español lo abra en columnas sin pedir nada.
 *
 * El escape del `=`, `+`, `-` y `@` iniciales evita que una celda se
 * interprete como fórmula al abrir el archivo — un texto guardado por un
 * usuario no debe poder ejecutar nada en la hoja de quien lo abre. Una cifra
 * (también una diferencia negativa) se escribe tal cual (`csvReportCell`):
 * antes `-50.50` salía como el texto `'-50.50`.
 */
export function toCsv(
  columns: ExportColumn[],
  rows: Record<string, unknown>[],
  canExportSensitive: boolean
): string {
  const header = columns.map((column) => csvCell(column.label)).join(';');
  const body = rows.map((row) => columns.map((column) => {
    const raw = row[column.key];
    return csvReportCell(
      column.sensitive && !canExportSensitive ? maskSensitive(raw) : raw
    );
  }).join(';'));
  return `﻿${[header, ...body].join('\n')}`;
}

export function csvCell(value: unknown): string {
    let text = typeof value === 'object' && value !== null
      ? JSON.stringify(value)
      : String(value ?? '');
    if (/^[\t\r\n]|^[\s\p{Cf}]*[=+\-@＝＋－＠]/u.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
}

/**
 * Celda de un reporte que mezcla textos y cifras.
 *
 * Una cifra (también un neto o faltante negativo) se escribe tal cual; todo lo
 * demás pasa por `csvCell` y su neutralización de fórmulas. Así `-1000.50`
 * sigue siendo un número y `-SUM(A1:A2)` no llega a ejecutarse.
 */
export function csvReportCell(value: unknown): string {
  const text = String(value ?? '');
  if (typeof value === 'number' || /^-?\d+(\.\d+)?$/.test(text)) {
    return `"${text}"`;
  }
  return csvCell(value);
}
