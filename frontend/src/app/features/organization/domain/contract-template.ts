/**
 * Plantilla de contrato de préstamo.
 *
 * El contrato se genera sustituyendo marcadores `{{campo}}` por los datos
 * reales del crédito. La lista de marcadores no es libre: la fija el backend
 * al generar el contrato, y un marcador que no exista se sustituye por
 * cadena vacía en silencio. Por eso se enumeran aquí, para poder ofrecerlos
 * y avisar cuando el texto usa uno que no se va a rellenar nunca.
 */

export interface TemplatePlaceholder {
  key: string;
  label: string;
}

/** Los quince campos que el backend sustituye al generar un contrato. */
export const CONTRACT_PLACEHOLDERS: readonly TemplatePlaceholder[] = [
  { key: 'contractNumber', label: 'Número de contrato' },
  { key: 'companyName', label: 'Nombre legal de la empresa' },
  { key: 'clientName', label: 'Nombre del cliente' },
  { key: 'clientDocument', label: 'Documento del cliente' },
  { key: 'loanNumber', label: 'Número de préstamo' },
  { key: 'currency', label: 'Moneda' },
  { key: 'principal', label: 'Capital' },
  { key: 'annualInterestRate', label: 'Tasa anual' },
  { key: 'installmentCount', label: 'Cantidad de cuotas' },
  { key: 'frequency', label: 'Frecuencia de pago' },
  { key: 'plannedFirstPaymentDate', label: 'Fecha de la primera cuota' },
  { key: 'totalPayable', label: 'Total a pagar' },
  { key: 'purpose', label: 'Destino del crédito' },
  { key: 'guarantees', label: 'Garantías' },
  { key: 'charges', label: 'Cargos' }
];

/** Longitud mínima que exige el backend para el cuerpo de la plantilla. */
export const TEMPLATE_MINIMUM_LENGTH = 20;

/**
 * Marcadores escritos en el texto que no existen.
 *
 * Se sustituirían por nada sin avisar, así que un contrato saldría con un
 * hueco en mitad de una cláusula. Mejor decirlo antes de publicar.
 */
export function unknownPlaceholders(templateBody: string): string[] {
  const known = new Set(CONTRACT_PLACEHOLDERS.map((item) => item.key));
  const used = [...templateBody.matchAll(/\{\{([A-Za-z0-9]+)\}\}/g)]
    .map((match) => match[1]);
  return [...new Set(used.filter((key) => !known.has(key)))];
}

/** Marcadores efectivamente usados, para confirmar qué se va a rellenar. */
export function usedPlaceholders(templateBody: string): string[] {
  const used = new Set(
    [...templateBody.matchAll(/\{\{([A-Za-z0-9]+)\}\}/g)].map((m) => m[1])
  );
  return CONTRACT_PLACEHOLDERS
    .filter((item) => used.has(item.key))
    .map((item) => item.key);
}

/**
 * Texto de partida.
 *
 * No pretende ser un contrato válido para ninguna jurisdicción —eso lo
 * decide el asesor legal de cada empresa— pero sí un punto de partida
 * completo, con todos los datos del crédito ya colocados, para no empezar
 * ante una caja de texto vacía.
 */
export const STARTER_TEMPLATE = `CONTRATO DE PRÉSTAMO No. {{contractNumber}}

Entre {{companyName}}, en adelante EL ACREEDOR, y {{clientName}}, portador
del documento de identidad {{clientDocument}}, en adelante EL DEUDOR, se
acuerda lo siguiente:

PRIMERO — OBJETO
EL ACREEDOR entrega a EL DEUDOR la suma de {{currency}} {{principal}}
correspondiente al préstamo {{loanNumber}}, destinado a: {{purpose}}.

SEGUNDO — CONDICIONES
Tasa de interés anual: {{annualInterestRate}}%.
Cantidad de cuotas: {{installmentCount}}, con frecuencia {{frequency}}.
Primera cuota: {{plannedFirstPaymentDate}}.
Total a pagar: {{currency}} {{totalPayable}}.

TERCERO — CARGOS
{{charges}}

CUARTO — GARANTÍAS
{{guarantees}}

QUINTO — ACEPTACIÓN
EL DEUDOR declara conocer y aceptar las condiciones aquí descritas, y se
obliga a pagar en las fechas acordadas.

Firmado en la fecha de emisión de este documento.


_______________________________     _______________________________
        EL ACREEDOR                            EL DEUDOR
`;

/**
 * Datos de ejemplo para la vista previa.
 *
 * Cifras redondas y reconocibles: la vista previa sirve para juzgar el texto,
 * no para comprobar cálculos. Los importes reales los pone el backend al
 * generar cada contrato.
 */
export const PREVIEW_VALUES: Readonly<Record<string, string>> = {
  contractNumber: 'CON-2026-EJEMPLO',
  companyName: 'Tu empresa, SRL',
  clientName: 'Ana Martínez Peralta',
  clientDocument: '402-1234567-8',
  loanNumber: 'PRE-2026-EJEMPLO',
  currency: 'DOP',
  principal: '50000.00',
  annualInterestRate: '24',
  installmentCount: '12',
  frequency: 'MENSUAL',
  plannedFirstPaymentDate: '2026-09-15',
  totalPayable: '56500.00',
  purpose: 'Capital de trabajo',
  guarantees: 'Pagaré notarial',
  charges: 'Cargo por desembolso: DOP 500.00'
};

/**
 * Aplica los marcadores igual que el backend al generar el contrato.
 *
 * La expresión es deliberadamente la misma que usa `renderTemplate` en el
 * servidor —`{{campo}}` con letras y dígitos— y un marcador desconocido se
 * sustituye por cadena vacía, no por un aviso. Si la vista previa usara otra
 * regla, enseñaría un contrato que nadie va a firmar.
 */
export function renderTemplatePreview(
  templateBody: string,
  values: Readonly<Record<string, string>> = PREVIEW_VALUES
): string {
  return templateBody.replace(
    /\{\{([A-Za-z0-9]+)\}\}/g,
    (_match, key: string) => values[key] ?? ''
  );
}
