import type {
  LoanFrequency,
  LoanProduct,
  LoanProductRequirement
} from '../models/loans.models';
import type {
  LoanProductForm,
  LoanProductFrequencyOption,
  LoanProductParsedCharge,
  LoanProductPayload,
  LoanProductRequirementRow,
  LoanProductChargeCategory
} from './loan-products-page.types';

/**
 * Clase de cada cargo del producto (140). Interés y mora no son cargos: los
 * calcula el motor del préstamo. Cada clase se contabiliza según la política
 * de la empresa (Contabilidad → Cartera → Políticas).
 */
export const LOAN_PRODUCT_CHARGE_CATEGORIES: ReadonlyArray<{ value: LoanProductChargeCategory; label: string }> = [
  { value: 'ORIGINATION_FEE', label: 'Comisión de originación' },
  { value: 'SERVICE_FEE', label: 'Comisión de servicio' },
  { value: 'LEGAL_FEE', label: 'Gastos legales' },
  { value: 'INSURANCE', label: 'Seguro' },
  { value: 'TAX', label: 'Impuesto' },
  { value: 'OTHER', label: 'Otro cargo' }
];

const FREQUENCY_LABELS = {
  WEEKLY: 'Semanal',
  BIWEEKLY: 'Quincenal',
  MONTHLY: 'Mensual'
} satisfies Record<LoanFrequency, string>;

export const LOAN_PRODUCT_FREQUENCIES: readonly LoanProductFrequencyOption[] = [
  { value: 'WEEKLY', label: 'Semanal' },
  { value: 'BIWEEKLY', label: 'Quincenal' },
  { value: 'MONTHLY', label: 'Mensual' }
];

export const LOAN_PRODUCT_FORM_ERROR =
  'Completa campos obligatorios y selecciona una frecuencia.';

export const LOAN_PRODUCT_CHARGES_ERROR =
  'Revisa cargos. Usa Nombre|FIXED|500 o Nombre|PERCENT|2.';

export const LOAN_PRODUCT_DEACTIVATION_REASON =
  'Producto desactivado desde configuración.';

export function createEmptyLoanProductForm(): LoanProductForm {
  return {
    name: '',
    description: '',
    minimumAmount: 1_000,
    maximumAmount: 500_000,
    annualInterestRate: 24,
    // Un producto nuevo nace con tasa fija, igual que todos los existentes.
    // El rango es algo que se activa a propósito, no por descuido.
    minimumInterestRate: null,
    maximumInterestRate: null,
    calculationMethod: 'FRENCH_AMORTIZATION',
    minimumInstallments: 1,
    maximumInstallments: 60,
    allowedFrequencies: ['MONTHLY'],
    gracePeriodDays: 0,
    lateFeePercent: 0,
    // Un producto nuevo nace con mora plana, igual que todos los existentes.
    lateFeeMode: 'FLAT',
    fixedPenalty: 0,
    minimumApprovals: 1,
    charges: [],
    guarantees: [],
    documents: [],
    reason: ''
  };
}

export function createLoanProductForm(
  product: LoanProduct
): LoanProductForm {
  return {
    ...createEmptyLoanProductForm(),
    name: product.name,
    description: product.description ?? '',
    minimumAmount: product.minimumAmount,
    maximumAmount: product.maximumAmount,
    annualInterestRate: product.annualInterestRate,
    minimumInterestRate: product.minimumInterestRate ?? null,
    maximumInterestRate: product.maximumInterestRate ?? null,
    calculationMethod: product.calculationMethod,
    minimumInstallments: product.minimumInstallments,
    maximumInstallments: product.maximumInstallments,
    allowedFrequencies: [...product.allowedFrequencies],
    gracePeriodDays: product.gracePeriodDays,
    lateFeePercent: product.lateFeePercent,
    lateFeeMode: product.lateFeeMode ?? 'FLAT',
    fixedPenalty: product.fixedPenalty,
    minimumApprovals: product.approvalRules.minimumApprovals,
    charges: product.charges.map((charge) => ({
      name: charge.name,
      kind: charge.kind === 'PERCENT' ? 'PERCENT' : 'FIXED',
      value: charge.value,
      category: LOAN_PRODUCT_CHARGE_CATEGORIES.some((option) => option.value === charge.category)
        ? charge.category as LoanProductChargeCategory
        : 'OTHER'
    })),
    // Se conserva el código guardado: los documentos ya cargados lo
    // referencian y volver a derivarlo del nombre los dejaría sin dueño.
    guarantees: product.requiredGuarantees.map(requirementRow),
    documents: product.requiredDocuments.map(requirementRow),
    reason: ''
  };
}

export function loanProductFrequenciesAfterToggle(
  frequencies: readonly LoanFrequency[],
  value: LoanFrequency,
  checked: boolean
): LoanFrequency[] {
  return checked
    ? [...new Set([...frequencies, value])]
    : frequencies.filter((item) => item !== value);
}

function requirementRow(
  requirement: LoanProductRequirement
): LoanProductRequirementRow {
  return {
    code: requirement.code,
    label: requirement.label || requirement.code,
    minimum: requirement.minimum ?? 1
  };
}

/**
 * Deriva el código interno a partir del nombre que escribió la persona.
 *
 * `Comprobante de ingresos` pasa a `COMPROBANTE_DE_INGRESOS`. Se quitan los
 * acentos porque el código debe cumplir `^[A-Z0-9_]{2,60}$` en el servidor, y
 * una `Ó` lo haría fallar con un mensaje que nadie sabría interpretar.
 *
 * Nunca se usa para reemplazar un código existente: solo para nacer uno.
 */
export function requirementCodeFromLabel(label: string): string {
  const codigo = label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return codigo.length >= 2 ? codigo : '';
}

export function loanProductRequirements(
  rows: readonly LoanProductRequirementRow[]
): LoanProductRequirement[] {
  return rows
    .filter((row) => row.label.trim())
    .map((row) => ({
      code: row.code || requirementCodeFromLabel(row.label),
      label: row.label.trim(),
      minimum: Number(row.minimum) || 1,
      required: true
    }))
    .filter((row) => row.code);
}

export function parseLoanProductCharges(
  value: string
): LoanProductParsedCharge[] {
  return value.trim()
    ? value.split(',').map((entry) => {
      const [name, kind, chargeValue] = entry.split('|')
        .map((part) => part.trim());
      return { name, kind, value: Number(chargeValue) };
    })
    : [];
}

export function serializeLoanProductCharges(
  charges: readonly Pick<LoanProduct['charges'][number],
    'name' | 'kind' | 'value'>[]
): string {
  return charges
    .map((charge) => `${charge.name}|${charge.kind}|${charge.value}`)
    .join(', ');
}

export function loanProductChargesValidationError(
  charges: readonly LoanProductParsedCharge[]
): string {
  return charges.some((charge) => (
    !charge.name
    || !['FIXED', 'PERCENT'].includes(charge.kind)
    || !Number.isFinite(charge.value)
    || charge.value < 0
  )) ? LOAN_PRODUCT_CHARGES_ERROR : '';
}

export function loanProductFormValidationError(
  formInvalid: boolean | null,
  form: LoanProductForm,
  saving: boolean
): string {
  return formInvalid || !form.allowedFrequencies.length || saving
    ? LOAN_PRODUCT_FORM_ERROR
    : '';
}

export function loanProductPayload(
  form: LoanProductForm,
  editing: LoanProduct | null,
  charges: LoanProductParsedCharge[]
): LoanProductPayload {
  return {
    name: form.name,
    description: form.description,
    minimumAmount: Number(form.minimumAmount),
    maximumAmount: Number(form.maximumAmount),
    annualInterestRate: Number(form.annualInterestRate),
    // Vacío en el formulario significa «sin rango», no cero: un cero se
    // interpretaría como una tasa mínima del 0%.
    minimumInterestRate: esNumero(form.minimumInterestRate)
      ? Number(form.minimumInterestRate)
      : null,
    maximumInterestRate: esNumero(form.maximumInterestRate)
      ? Number(form.maximumInterestRate)
      : null,
    calculationMethod: form.calculationMethod,
    minimumInstallments: Number(form.minimumInstallments),
    maximumInstallments: Number(form.maximumInstallments),
    allowedFrequencies: form.allowedFrequencies,
    gracePeriodDays: Number(form.gracePeriodDays),
    lateFeePercent: Number(form.lateFeePercent),
    lateFeeMode: form.lateFeeMode,
    fixedPenalty: Number(form.fixedPenalty),
    charges,
    requiredGuarantees: loanProductRequirements(form.guarantees),
    requiredDocuments: loanProductRequirements(form.documents),
    approvalRules: {
      minimumApprovals: Number(form.minimumApprovals)
    },
    isActive: editing?.isActive ?? true,
    ...(editing ? { reason: form.reason } : {})
  };
}

export function loanProductsAfterSave(
  products: readonly LoanProduct[],
  product: LoanProduct,
  editing: LoanProduct | null
): LoanProduct[] {
  return editing
    ? products.map((item) => item.id === product.id ? product : item)
    : [product, ...products];
}

export function loanProductsAfterDeactivate(
  products: readonly LoanProduct[],
  productId: string
): LoanProduct[] {
  return products.map((item) => item.id === productId
    ? { ...item, isActive: false }
    : item);
}

export function loanProductFrequencyLabel(value: string): string {
  if (value === 'WEEKLY' || value === 'BIWEEKLY' || value === 'MONTHLY') {
    return FREQUENCY_LABELS[value];
  }
  return value;
}

export function loanProductApiErrorMessage(
  errorResponse: unknown,
  fallback: string
): string {
  const response = errorResponse as { error?: { message?: string } };
  return response?.error?.message ?? fallback;
}

/** Distingue un campo vacío de un cero escrito a propósito. */
function esNumero(valor: number | null | undefined | string): boolean {
  return valor !== null && valor !== undefined && `${valor}`.trim() !== ''
    && Number.isFinite(Number(valor));
}

/**
 * Qué le falta al rango de tasa para ser válido.
 *
 * El backend rechaza estos mismos casos; esto solo evita el viaje y explica
 * el problema junto al campo. La validación que manda sigue siendo la del
 * servidor.
 */
export function loanProductRateRangeError(form: {
  annualInterestRate: number;
  minimumInterestRate: number | null;
  maximumInterestRate: number | null;
}): string {
  const tieneMinimo = esNumero(form.minimumInterestRate);
  const tieneMaximo = esNumero(form.maximumInterestRate);
  if (!tieneMinimo && !tieneMaximo) return '';
  if (tieneMinimo !== tieneMaximo) {
    return 'Indica las dos tasas del rango, o deja las dos vacías para tasa fija.';
  }
  const minimo = Number(form.minimumInterestRate);
  const maximo = Number(form.maximumInterestRate);
  const sugerida = Number(form.annualInterestRate);
  if (maximo < minimo) return 'La tasa máxima debe ser mayor o igual a la mínima.';
  if (sugerida < minimo || sugerida > maximo) {
    return `La tasa sugerida (${sugerida}%) debe estar entre ${minimo}% y ${maximo}%.`;
  }
  return '';
}
