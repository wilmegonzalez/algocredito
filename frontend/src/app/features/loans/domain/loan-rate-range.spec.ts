import { loanProductRateRangeError } from './loan-products-page.logic';
import {
  loanProductAllowsRateChoice,
  loanRateStanding
} from './loans-page.logic';
import type { LoanProduct } from '../models/loans.models';

function producto(overrides: Partial<LoanProduct> = {}): LoanProduct {
  return {
    id: 'p1',
    name: 'Comercial',
    minimumAmount: 1_000,
    maximumAmount: 500_000,
    annualInterestRate: 24,
    minimumInterestRate: null,
    maximumInterestRate: null,
    calculationMethod: 'FRENCH_AMORTIZATION',
    minimumInstallments: 1,
    maximumInstallments: 60,
    allowedFrequencies: ['MONTHLY'],
    gracePeriodDays: 0,
    lateFeePercent: 0,
    fixedPenalty: 0,
    charges: [],
    requiredGuarantees: [],
    requiredDocuments: [],
    approvalRules: { minimumApprovals: 1 },
    isActive: true,
    version: 1,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
    ...overrides
  } as unknown as LoanProduct;
}

describe('rango de tasa del producto', () => {
  it('un producto sin rango no deja elegir la tasa', () => {
    expect(loanProductAllowsRateChoice(producto())).toBe(false);
    // Es el estado de todos los productos anteriores a la 087.
    expect(loanRateStanding(producto(), 24)).toBe('PRODUCT');
    expect(loanRateStanding(producto(), 30)).toBe('OUTSIDE');
  });

  it('con rango, la tasa se puede mover dentro de los límites', () => {
    const conRango = producto({
      minimumInterestRate: 18, maximumInterestRate: 36
    });
    expect(loanProductAllowsRateChoice(conRango)).toBe(true);
    expect(loanRateStanding(conRango, 24)).toBe('PRODUCT');
    expect(loanRateStanding(conRango, 18)).toBe('IN_RANGE');
    expect(loanRateStanding(conRango, 36)).toBe('IN_RANGE');
    expect(loanRateStanding(conRango, 17.99)).toBe('OUTSIDE');
    expect(loanRateStanding(conRango, 36.01)).toBe('OUTSIDE');
  });

  it('una respuesta sin las columnas del rango se trata como tasa fija', () => {
    // Puede pasar con una respuesta cacheada de antes de la 087.
    const sinColumnas = { ...producto() } as Partial<LoanProduct>;
    sinColumnas.minimumInterestRate = undefined;
    sinColumnas.maximumInterestRate = undefined;
    expect(loanProductAllowsRateChoice(sinColumnas as LoanProduct)).toBe(false);
  });
});

describe('validación del rango en el formulario de producto', () => {
  it('las dos vacías es tasa fija y no es un error', () => {
    expect(loanProductRateRangeError({
      annualInterestRate: 24,
      minimumInterestRate: null,
      maximumInterestRate: null
    })).toBe('');
  });

  it('media pareja es un error', () => {
    expect(loanProductRateRangeError({
      annualInterestRate: 24,
      minimumInterestRate: 18,
      maximumInterestRate: null
    })).toContain('las dos tasas');
  });

  it('el máximo no puede ser menor que el mínimo', () => {
    expect(loanProductRateRangeError({
      annualInterestRate: 24,
      minimumInterestRate: 36,
      maximumInterestRate: 18
    })).toContain('mayor o igual');
  });

  it('la sugerida tiene que caber dentro del rango', () => {
    expect(loanProductRateRangeError({
      annualInterestRate: 12,
      minimumInterestRate: 18,
      maximumInterestRate: 36
    })).toContain('debe estar entre 18% y 36%');
  });

  it('un rango coherente no da error', () => {
    expect(loanProductRateRangeError({
      annualInterestRate: 24,
      minimumInterestRate: 18,
      maximumInterestRate: 36
    })).toBe('');
  });

  it('cero es una tasa mínima válida, no un campo vacío', () => {
    expect(loanProductRateRangeError({
      annualInterestRate: 24,
      minimumInterestRate: 0,
      maximumInterestRate: 36
    })).toBe('');
  });
});
