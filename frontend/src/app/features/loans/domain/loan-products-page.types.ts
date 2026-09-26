import type {
  LoanFrequency,
  LoanProductRequirement
} from '../models/loans.models';

export type LoanProductCalculationMethod =
  | 'FRENCH_AMORTIZATION'
  | 'FLAT_INTEREST';

export type LoanProductForm = {
  name: string;
  description: string;
  minimumAmount: number;
  maximumAmount: number;
  annualInterestRate: number;
  minimumInterestRate: number | null;
  maximumInterestRate: number | null;
  calculationMethod: LoanProductCalculationMethod;
  minimumInstallments: number;
  maximumInstallments: number;
  allowedFrequencies: LoanFrequency[];
  gracePeriodDays: number;
  lateFeePercent: number;
  lateFeeMode: 'FLAT' | 'DAILY';
  fixedPenalty: number;
  minimumApprovals: number;
  charges: LoanProductChargeRow[];
  guarantees: LoanProductRequirementRow[];
  documents: LoanProductRequirementRow[];
  reason: string;
};

/**
 * Un cargo del producto, tal como se edita.
 *
 * Antes se escribía todo en un solo campo de texto con el formato
 * `Apertura|FIXED|500, Seguro|PERCENT|2`. Quien configura un producto no tiene
 * por qué conocer ese formato ni las palabras `FIXED` y `PERCENT`, y una coma
 * de más rompía la línea entera sin decir dónde.
 */
export type LoanProductChargeRow = {
  name: string;
  kind: 'FIXED' | 'PERCENT';
  value: number;
  /** Clase del cargo: decide su tratamiento contable (política de la empresa). */
  category: LoanProductChargeCategory;
};

export type LoanProductChargeCategory =
  | 'ORIGINATION_FEE' | 'SERVICE_FEE' | 'LEGAL_FEE' | 'INSURANCE' | 'TAX' | 'OTHER';

/**
 * Un requisito: una garantía o un documento que el producto exige.
 *
 * El nombre se escribe en español y es lo que verá quien tramite el préstamo.
 * El código es interno —lo usan el expediente y las validaciones— y se deriva
 * del nombre, pero **solo cuando la fila es nueva**: al editar un producto se
 * conserva el que ya tenía, porque los documentos cargados lo referencian y
 * cambiarlo los dejaría huérfanos.
 */
export type LoanProductRequirementRow = {
  code: string;
  label: string;
  minimum: number;
};

export type LoanProductParsedCharge = {
  name: string;
  kind: string;
  value: number;
  category?: LoanProductChargeCategory;
};

export type LoanProductPayload = Record<string, unknown> & {
  name: string;
  description: string;
  minimumAmount: number;
  maximumAmount: number;
  annualInterestRate: number;
  minimumInterestRate: number | null;
  maximumInterestRate: number | null;
  calculationMethod: LoanProductCalculationMethod;
  minimumInstallments: number;
  maximumInstallments: number;
  allowedFrequencies: LoanFrequency[];
  gracePeriodDays: number;
  lateFeePercent: number;
  lateFeeMode: 'FLAT' | 'DAILY';
  fixedPenalty: number;
  charges: LoanProductParsedCharge[];
  requiredGuarantees: LoanProductRequirement[];
  requiredDocuments: LoanProductRequirement[];
  approvalRules: { minimumApprovals: number };
  isActive: boolean;
  reason?: string;
};

export type LoanProductFrequencyOption = Readonly<{
  value: LoanFrequency;
  label: string;
}>;
