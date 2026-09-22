/**
 * Plantillas de conceptos de nómina por país.
 *
 * Esto son **datos**, no reglas del motor. El cálculo no sabe nada de
 * República Dominicana: sabe aplicar porcentajes, topes y escalas. Lo que
 * sigue son los porcentajes, topes y escalas que una empresa dominicana
 * necesitaría, escritos una vez para que nadie tenga que teclear cuatro
 * tramos a mano y equivocarse en un dígito.
 *
 * Se aplican a propósito, sobre una empresa concreta, y quedan como conceptos
 * suyos que puede editar. No se siembran en ninguna migración: las cifras
 * cambian —la DGII reindexa la escala del ISR, la TSS actualiza el salario
 * mínimo cotizable— y una migración las congelaría en la estructura.
 *
 * IMPORTANTE: son valores de partida, no una fuente oficial. Antes de correr
 * la primera nómina hay que confirmarlos contra las tablas vigentes de la
 * DGII y de la TSS para el año que se está liquidando. El campo `notes` de
 * cada concepto deja dicho de dónde salió y qué hay que revisar.
 */

export interface PresetConcept {
  code: string;
  name: string;
  kind: 'EARNING' | 'DEDUCTION';
  calculation:
    | 'FIXED' | 'PERCENT_OF_BASE' | 'PERCENT_OF_GROSS'
    | 'PER_HOUR' | 'MANUAL' | 'PROGRESSIVE_SCALE';
  value: number;
  capAmount: string;
  baseCapAmount: string;
  baseExcludeCodes: string[];
  brackets: Array<{ from: number; rate: number; fixed: number }>;
  bracketPeriod: 'ANNUAL' | 'MONTHLY';
  appliesByDefault: boolean;
  sortOrder: number;
  notes: string;
}

/*
 * Topes de cotización de la TSS.
 *
 * La ley los expresa como múltiplos del salario mínimo nacional cotizable:
 * veinte para pensiones, diez para salud. Aquí van resueltos a un importe
 * porque el salario mínimo lo fija el CNS y cambia por resolución; guardarlo
 * como número obliga a revisarlo, que es justo lo que debe pasar.
 *
 * Los valores de abajo corresponden a un salario mínimo cotizable de
 * RD$21.720,00. Si el vigente es otro, hay que recalcular los dos topes.
 */
const SALARIO_MINIMO_COTIZABLE = 21_720;
const TOPE_PENSIONES = (SALARIO_MINIMO_COTIZABLE * 20).toFixed(2);
const TOPE_SALUD = (SALARIO_MINIMO_COTIZABLE * 10).toFixed(2);

export const DOMINICAN_PAYROLL_PRESET: PresetConcept[] = [
  {
    code: 'AFP',
    name: 'AFP — Seguro de Vejez, Discapacidad y Sobrevivencia',
    kind: 'DEDUCTION',
    calculation: 'PERCENT_OF_GROSS',
    value: 2.87,
    capAmount: '',
    baseCapAmount: TOPE_PENSIONES,
    baseExcludeCodes: [],
    brackets: [],
    bracketPeriod: 'ANNUAL',
    appliesByDefault: true,
    sortOrder: 10,
    notes:
      'Aporte del trabajador al sistema de pensiones: 2,87 % del salario '
      + `cotizable, con tope de veinte salarios mínimos (RD$${TOPE_PENSIONES}). `
      + 'El aporte del empleador (7,10 %) no se descuenta al trabajador y no '
      + 'figura aquí. Confirmar el tope contra la resolución vigente del CNS.'
  },
  {
    code: 'SFS',
    name: 'SFS — Seguro Familiar de Salud',
    kind: 'DEDUCTION',
    calculation: 'PERCENT_OF_GROSS',
    value: 3.04,
    capAmount: '',
    baseCapAmount: TOPE_SALUD,
    baseExcludeCodes: [],
    brackets: [],
    bracketPeriod: 'ANNUAL',
    appliesByDefault: true,
    sortOrder: 20,
    notes:
      'Aporte del trabajador al seguro de salud: 3,04 % del salario '
      + `cotizable, con tope de diez salarios mínimos (RD$${TOPE_SALUD}). `
      + 'El aporte del empleador (7,09 %) y el de riesgos laborales no se '
      + 'descuentan al trabajador. Confirmar el tope contra el CNS.'
  },
  {
    code: 'ISR',
    name: 'ISR — Impuesto Sobre la Renta',
    kind: 'DEDUCTION',
    calculation: 'PROGRESSIVE_SCALE',
    value: 0,
    capAmount: '',
    baseCapAmount: '',
    // La renta gravable es el bruto menos las cotizaciones de la TSS.
    baseExcludeCodes: ['AFP', 'SFS'],
    brackets: [
      { from: 0, rate: 0, fixed: 0 },
      { from: 416_220, rate: 15, fixed: 0 },
      { from: 624_329, rate: 20, fixed: 31_216 },
      { from: 867_123, rate: 25, fixed: 79_776 }
    ],
    bracketPeriod: 'ANNUAL',
    appliesByDefault: true,
    sortOrder: 30,
    notes:
      'Escala anual del ISR sobre rentas del trabajo. La base es el salario '
      + 'bruto menos AFP y SFS, anualizada. Exento hasta RD$416.220,00; luego '
      + '15 %, 20 % y 25 % sobre el excedente de cada tramo. Verificar la '
      + 'escala vigente en la DGII: se reindexa por inflación y estuvo '
      + 'congelada varios años.'
  }
];

export const PAYROLL_PRESETS = {
  DO: DOMINICAN_PAYROLL_PRESET
} as const;

export type PayrollPresetCode = keyof typeof PAYROLL_PRESETS;
