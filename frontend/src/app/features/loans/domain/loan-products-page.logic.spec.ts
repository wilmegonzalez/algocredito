import type { LoanProduct } from '../models/loans.models';
import {
  LOAN_PRODUCT_CHARGES_ERROR,
  LOAN_PRODUCT_DEACTIVATION_REASON,
  LOAN_PRODUCT_FORM_ERROR,
  LOAN_PRODUCT_FREQUENCIES,
  createEmptyLoanProductForm,
  createLoanProductForm,
  loanProductApiErrorMessage,
  loanProductChargesValidationError,
  loanProductFormValidationError,
  loanProductFrequenciesAfterToggle,
  loanProductFrequencyLabel,
  loanProductPayload,
  loanProductsAfterDeactivate,
  loanProductsAfterSave,
  parseLoanProductCharges,
  loanProductRequirements,
  requirementCodeFromLabel
} from './loan-products-page.logic';
import type { LoanProductForm } from './loan-products-page.types';

describe('loan products page domain', () => {
  it('conserva frecuencias y crea formularios independientes', () => {
    expect(LOAN_PRODUCT_FREQUENCIES).toEqual([
      { value: 'WEEKLY', label: 'Semanal' },
      { value: 'BIWEEKLY', label: 'Quincenal' },
      { value: 'MONTHLY', label: 'Mensual' }
    ]);
    const first = createEmptyLoanProductForm();
    const second = createEmptyLoanProductForm();

    expect(first).toEqual({
      name: '',
      description: '',
      minimumAmount: 1_000,
      maximumAmount: 500_000,
      annualInterestRate: 24,
      // Sin rango: el formulario los deja vacíos y viajan como null.
      minimumInterestRate: null,
      maximumInterestRate: null,
      calculationMethod: 'FRENCH_AMORTIZATION',
      minimumInstallments: 1,
      maximumInstallments: 60,
      allowedFrequencies: ['MONTHLY'],
      gracePeriodDays: 0,
      lateFeePercent: 0,
      lateFeeMode: 'FLAT',
      fixedPenalty: 0,
      minimumApprovals: 1,
      charges: [],
      guarantees: [],
      documents: [],
      reason: ''
    });
    first.allowedFrequencies.push('WEEKLY');
    expect(second.allowedFrequencies).toEqual(['MONTHLY']);
  });

  it('mapea el producto editable y no comparte sus frecuencias', () => {
    const product = buildProduct({
      description: undefined,
      allowedFrequencies: ['WEEKLY', 'MONTHLY'],
      charges: [
        { name: 'Apertura', kind: 'FIXED', value: 500 },
        { name: 'Seguro', kind: 'PERCENT', value: 2 }
      ],
      requiredGuarantees: [{
        code: 'PERSONAL_GUARANTOR',
        label: 'Garante personal',
        minimum: 2,
        required: false
      }],
      requiredDocuments: [{
        code: 'PROOF_OF_INCOME',
        label: 'Ingresos',
        minimum: 1,
        required: true
      }]
    });
    const form = createLoanProductForm(product);

    expect(form).toEqual(jasmine.objectContaining({
      name: product.name,
      description: '',
      allowedFrequencies: ['WEEKLY', 'MONTHLY'],
      // 140: un cargo guardado sin clase contable se lee como «otro cargo».
      charges: [
        { name: 'Apertura', kind: 'FIXED', value: 500, category: 'OTHER' },
        { name: 'Seguro', kind: 'PERCENT', value: 2, category: 'OTHER' }
      ],
      // Al editar se traen el código, el nombre y el mínimo tal como están
      // guardados: derivarlos otra vez rompería los documentos que ya los
      // referencian.
      guarantees: [{ code: 'PERSONAL_GUARANTOR', label: 'Garante personal', minimum: 2 }],
      documents: [{ code: 'PROOF_OF_INCOME', label: 'Ingresos', minimum: 1 }],
      reason: ''
    }));
    expect(form.allowedFrequencies).not.toBe(product.allowedFrequencies);
  });

  it('agrega sin duplicar y elimina únicamente la frecuencia indicada', () => {
    const frequencies = ['MONTHLY'] as const;
    expect(loanProductFrequenciesAfterToggle(frequencies, 'WEEKLY', true))
      .toEqual(['MONTHLY', 'WEEKLY']);
    expect(loanProductFrequenciesAfterToggle(
      ['MONTHLY', 'WEEKLY'],
      'WEEKLY',
      true
    )).toEqual(['MONTHLY', 'WEEKLY']);
    expect(loanProductFrequenciesAfterToggle(
      ['MONTHLY', 'WEEKLY'],
      'MONTHLY',
      false
    )).toEqual(['WEEKLY']);
    expect(frequencies).toEqual(['MONTHLY']);
  });

  it('deriva el código interno del nombre en español', () => {
    // El servidor exige `^[A-Z0-9_]{2,60}$`, así que los acentos se quitan:
    // una `Ó` haría fallar el guardado con un mensaje incomprensible.
    expect(requirementCodeFromLabel('Comprobante de ingresos'))
      .toBe('COMPROBANTE_DE_INGRESOS');
    expect(requirementCodeFromLabel('Título de propiedad'))
      .toBe('TITULO_DE_PROPIEDAD');
    expect(requirementCodeFromLabel('  Fiador  personal  '))
      .toBe('FIADOR_PERSONAL');
    // Un nombre que no deja ningún carácter válido no puede inventar un código.
    expect(requirementCodeFromLabel('¿?')).toBe('');
  });

  it('conserva el código guardado y solo deriva uno nuevo', () => {
    const filas = [
      // Fila existente: su código viene del servidor y no se toca, porque los
      // documentos ya cargados lo referencian.
      { code: 'PROOF_OF_INCOME', label: 'Comprobante de ingresos', minimum: 2 },
      // Fila nueva: nace con el código derivado del nombre.
      { code: '', label: 'Título de propiedad', minimum: 1 },
      // Fila vacía: no viaja.
      { code: '', label: '   ', minimum: 1 }
    ];
    expect(loanProductRequirements(filas)).toEqual([
      {
        code: 'PROOF_OF_INCOME',
        label: 'Comprobante de ingresos',
        minimum: 2,
        required: true
      },
      {
        code: 'TITULO_DE_PROPIEDAD',
        label: 'Título de propiedad',
        minimum: 1,
        required: true
      }
    ]);
    expect(loanProductRequirements([])).toEqual([]);
  });

  it('valida cargos escritos en filas', () => {
    const charges = [
      { name: 'Apertura', kind: 'FIXED' as const, value: 500 },
      { name: 'Seguro', kind: 'PERCENT' as const, value: 2.5 }
    ];
    expect(loanProductChargesValidationError(charges)).toBe('');
  });

  it('rechaza cargos sin nombre, clase válida, número finito o valor positivo', () => {
    expect(loanProductChargesValidationError(
      parseLoanProductCharges('|FIXED|500')
    )).toBe(LOAN_PRODUCT_CHARGES_ERROR);
    expect(loanProductChargesValidationError(
      parseLoanProductCharges('Apertura|VARIABLE|500')
    )).toBe(LOAN_PRODUCT_CHARGES_ERROR);
    expect(loanProductChargesValidationError(
      parseLoanProductCharges('Apertura|FIXED|abc')
    )).toBe(LOAN_PRODUCT_CHARGES_ERROR);
    expect(loanProductChargesValidationError(
      parseLoanProductCharges('Apertura|FIXED|-1')
    )).toBe(LOAN_PRODUCT_CHARGES_ERROR);
  });

  it('conserva la validación visible de formulario y frecuencias', () => {
    const form = createEmptyLoanProductForm();
    expect(loanProductFormValidationError(true, form, false))
      .toBe(LOAN_PRODUCT_FORM_ERROR);
    expect(loanProductFormValidationError(null, form, false)).toBe('');
    expect(loanProductFormValidationError(false, {
      ...form,
      allowedFrequencies: []
    }, false)).toBe(LOAN_PRODUCT_FORM_ERROR);
    expect(loanProductFormValidationError(false, form, true))
      .toBe(LOAN_PRODUCT_FORM_ERROR);
    expect(loanProductFormValidationError(false, form, false)).toBe('');
  });

  it('construye creación con conversiones y sin motivo', () => {
    const form = buildForm();
    const charges = form.charges;
    const payload = loanProductPayload(form, null, charges);

    expect(payload).toEqual({
      name: 'Producto comercial',
      description: 'Capital de trabajo',
      minimumAmount: 1_000,
      maximumAmount: 500_000,
      annualInterestRate: 24,
      minimumInterestRate: null,
      maximumInterestRate: null,
      calculationMethod: 'FRENCH_AMORTIZATION',
      minimumInstallments: 1,
      maximumInstallments: 60,
      allowedFrequencies: ['MONTHLY'],
      gracePeriodDays: 5,
      lateFeePercent: 2,
      lateFeeMode: 'FLAT',
      fixedPenalty: 500,
      // 140: la clase contable del cargo viaja con él.
      charges: [{ name: 'Apertura', kind: 'FIXED', value: 500, category: 'ORIGINATION_FEE' }],
      // La etiqueta es lo que leerá quien tramite el préstamo, y va en
      // español. Antes se derivaba del código —`PROOF_OF_INCOME` se
      // convertía en `PROOF OF INCOME`— y acababa en pantalla en inglés.
      requiredGuarantees: [{
        code: 'FIADOR_PERSONAL',
        label: 'Fiador personal',
        minimum: 1,
        required: true
      }],
      requiredDocuments: [{
        code: 'COMPROBANTE_DE_INGRESOS',
        label: 'Comprobante de ingresos',
        minimum: 1,
        required: true
      }],
      approvalRules: { minimumApprovals: 2 },
      isActive: true
    });
    expect('reason' in payload).toBeFalse();
    expect(form.reason).toBe('Cambio solicitado');
  });

  it('construye edición conservando estado y motivo sin transformación', () => {
    const form = buildForm({ reason: '  Cambio solicitado  ' });
    const editing = buildProduct({ isActive: false });
    const payload = loanProductPayload(
      form,
      editing,
      form.charges
    );

    expect(payload.isActive).toBeFalse();
    expect(payload.reason).toBe('  Cambio solicitado  ');
  });

  it('inserta, reemplaza y desactiva sin alterar otros productos', () => {
    const first = buildProduct({ id: 'product-1', name: 'Uno' });
    const second = buildProduct({ id: 'product-2', name: 'Dos' });
    const created = buildProduct({ id: 'product-3', name: 'Tres' });
    const updated = buildProduct({ id: 'product-2', name: 'Dos actualizado' });

    expect(loanProductsAfterSave([first, second], created, null))
      .toEqual([created, first, second]);
    expect(loanProductsAfterSave([first, second], updated, second))
      .toEqual([first, updated]);

    const deactivated = loanProductsAfterDeactivate([first, second], first.id);
    expect(deactivated[0]).toEqual({ ...first, isActive: false });
    expect(deactivated[1]).toBe(second);
    expect(first.isActive).toBeTrue();
  });

  it('conserva etiquetas, motivo de desactivación y errores', () => {
    expect(LOAN_PRODUCT_DEACTIVATION_REASON)
      .toBe('Producto desactivado desde configuración.');
    expect(loanProductFrequencyLabel('WEEKLY')).toBe('Semanal');
    expect(loanProductFrequencyLabel('BIWEEKLY')).toBe('Quincenal');
    expect(loanProductFrequencyLabel('MONTHLY')).toBe('Mensual');
    expect(loanProductFrequencyLabel('DAILY')).toBe('DAILY');
    expect(loanProductApiErrorMessage(
      { error: { message: 'Producto inválido.' } },
      'Error alterno.'
    )).toBe('Producto inválido.');
    expect(loanProductApiErrorMessage({}, 'Error alterno.'))
      .toBe('Error alterno.');
  });
});

function buildForm(overrides: Partial<LoanProductForm> = {}): LoanProductForm {
  return {
    name: 'Producto comercial',
    description: 'Capital de trabajo',
    minimumAmount: 1_000,
    maximumAmount: 500_000,
    annualInterestRate: 24,
    minimumInterestRate: null,
    maximumInterestRate: null,
    calculationMethod: 'FRENCH_AMORTIZATION',
    minimumInstallments: 1,
    maximumInstallments: 60,
    allowedFrequencies: ['MONTHLY'],
    gracePeriodDays: 5,
    lateFeePercent: 2,
    lateFeeMode: 'FLAT',
    fixedPenalty: 500,
    minimumApprovals: 2,
    charges: [{ name: 'Apertura', kind: 'FIXED', value: 500, category: 'ORIGINATION_FEE' }],
    guarantees: [{ code: 'FIADOR_PERSONAL', label: 'Fiador personal', minimum: 1 }],
    documents: [{
      code: 'COMPROBANTE_DE_INGRESOS', label: 'Comprobante de ingresos', minimum: 1
    }],
    reason: 'Cambio solicitado',
    ...overrides
  };
}

function buildProduct(overrides: Partial<LoanProduct> = {}): LoanProduct {
  return {
    id: 'product-1',
    name: 'Producto comercial',
    description: 'Capital de trabajo',
    minimumAmount: 1_000,
    maximumAmount: 500_000,
    annualInterestRate: 24,
    calculationMethod: 'FRENCH_AMORTIZATION',
    minimumInstallments: 1,
    maximumInstallments: 60,
    allowedFrequencies: ['MONTHLY'],
    gracePeriodDays: 5,
    lateFeePercent: 2,
    lateFeeMode: 'FLAT',
    fixedPenalty: 500,
    charges: [],
    requiredGuarantees: [],
    requiredDocuments: [],
    approvalRules: { minimumApprovals: 2 },
    isActive: true,
    version: 1,
    createdAt: '2026-08-01T12:00:00.000Z',
    updatedAt: '2026-08-01T12:00:00.000Z',
    ...overrides
  };
}
