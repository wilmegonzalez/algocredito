import {
  bracketsAfterAdd,
  bracketsAfterRemove,
  bracketsValidationError,
  bracketsWarnings,
  conceptFormFrom,
  conceptPayload,
  conceptValidationError,
  createEmptyConceptForm,
  createInitialBrackets,
  previewScaleAmount,
  previewScaleForMonthlySalary,
  parseExcludeCodes,
  sortedBrackets,
  suggestedFixedFor,
  usesBaseCap,
  usesBrackets
} from './payroll-brackets.logic';
import type { PayrollConcept, PayrollScaleBracket } from '../models/payroll.models';

/** La escala del ISR dominicano, en la forma que edita la pantalla. */
const ISR: PayrollScaleBracket[] = [
  { from: 0, rate: 0, fixed: 0 },
  { from: 416_220, rate: 15, fixed: 0 },
  { from: 624_329, rate: 20, fixed: 31_216 },
  { from: 867_123, rate: 25, fixed: 79_776 }
];

describe('qué campos muestra cada mecanismo', () => {
  it('solo la escala por tramos edita tramos', () => {
    expect(usesBrackets('PROGRESSIVE_SCALE')).toBe(true);
    for (const otro of ['FIXED', 'PERCENT_OF_BASE', 'PERCENT_OF_GROSS',
      'PER_HOUR', 'MANUAL'] as const) {
      expect(usesBrackets(otro)).toBe(false);
    }
  });

  it('el techo de cotización solo aplica donde hay una base', () => {
    // Un importe fijo no tiene base que topar; una escala sí.
    expect(usesBaseCap('PERCENT_OF_GROSS')).toBe(true);
    expect(usesBaseCap('PROGRESSIVE_SCALE')).toBe(true);
    expect(usesBaseCap('FIXED')).toBe(false);
    expect(usesBaseCap('MANUAL')).toBe(false);
  });
});

describe('validación de los tramos', () => {
  it('la escala del ISR dominicano es válida', () => {
    expect(bracketsValidationError(ISR)).toBe('');
  });

  it('una escala sin tramos no calcula nada', () => {
    expect(bracketsValidationError([])).toContain('al menos un tramo');
  });

  it('dos tramos no pueden empezar en el mismo monto', () => {
    /*
     * Con dos tramos iguales el resultado depende del orden de lectura: el
     * mismo salario retendría distinto según cómo se guardaron.
     */
    const chocan = [...ISR, { from: 624_329, rate: 30, fixed: 99_999 }];
    expect(bracketsValidationError(chocan)).toContain('mismo monto');
  });

  it('falta el tramo que arranca en cero', () => {
    // Sin él, un salario por debajo del primero no cae en ninguno y no
    // retiene nada, sin que nadie lo haya decidido.
    expect(bracketsValidationError(ISR.slice(1))).toContain('empezar en 0');
  });

  it('rechaza porcentajes fuera de rango y montos negativos', () => {
    expect(bracketsValidationError([{ from: 0, rate: 120, fixed: 0 }]))
      .toContain('entre 0 y 100');
    expect(bracketsValidationError([{ from: -1, rate: 10, fixed: 0 }]))
      .toContain('no puede ser negativo');
    expect(bracketsValidationError([{ from: 0, rate: 10, fixed: -5 }]))
      .toContain('no puede ser negativo');
  });
});

describe('avisos que no bloquean', () => {
  it('la escala dominicana no genera avisos', () => {
    expect(bracketsWarnings(ISR)).toEqual([]);
  });

  it('avisa cuando un tramo cobra menos que el anterior', () => {
    const decreciente = [
      { from: 0, rate: 0, fixed: 0 },
      { from: 100_000, rate: 20, fixed: 0 },
      { from: 200_000, rate: 10, fixed: 20_000 }
    ];
    expect(bracketsWarnings(decreciente).join(' ')).toContain('cobra menos');
  });

  it('avisa si el importe fijo no crece', () => {
    const raro = [
      { from: 0, rate: 0, fixed: 0 },
      { from: 100_000, rate: 10, fixed: 5_000 },
      { from: 200_000, rate: 20, fixed: 1_000 }
    ];
    expect(bracketsWarnings(raro).join(' ')).toContain('menor que el del');
  });
});

describe('vista previa de la escala', () => {
  it('reproduce los tramos del ISR dominicano', () => {
    // Exento por debajo del mínimo.
    expect(previewScaleAmount(ISR, 338_724)).toBe(0);
    // 15 % de (564 540 − 416 220) = 22 248.
    expect(previewScaleAmount(ISR, 564_540)).toBe(22_248);
    // 79 776 + 25 % de (1 129 080 − 867 123) = 145 265,25.
    expect(previewScaleAmount(ISR, 1_129_080)).toBe(145_265.25);
  });

  it('en el límite exacto todavía no grava: la ley grava el excedente', () => {
    expect(previewScaleAmount(ISR, 416_220)).toBe(0);
  });

  it('el orden en que se guarden los tramos no cambia el resultado', () => {
    const desordenados = [ISR[2]!, ISR[0]!, ISR[3]!, ISR[1]!];
    for (const base of [300_000, 500_000, 700_000, 2_000_000]) {
      expect(previewScaleAmount(desordenados, base))
        .toBe(previewScaleAmount(ISR, base));
    }
  });

  it('una base de cero o negativa no retiene nada', () => {
    expect(previewScaleAmount(ISR, 0)).toBe(0);
    expect(previewScaleAmount(ISR, -100)).toBe(0);
  });
});

describe('sugerencia del importe fijo acumulado', () => {
  it('el primer tramo no arrastra nada', () => {
    expect(suggestedFixedFor(ISR, 0)).toBe(0);
  });

  it('encadena con el tramo anterior tal como está escrito', () => {
    // Ancho del segundo tramo: 624 329 − 416 220 = 208 109, al 15 % = 31 216,35,
    // más el fijo del anterior (0). La tabla oficial redondea a 31 216,00; por
    // eso es sugerencia y no regla.
    expect(suggestedFixedFor(ISR, 2)).toBe(31_216.35);
    // El cuarto arrastra el fijo del tercero tal como se guardó (31 216), no
    // el que saldría de rehacer la escala entera.
    expect(suggestedFixedFor(ISR, 3)).toBe(79_774.80);
  });

  it('no rehace la escala desde cero: respeta el redondeo oficial', () => {
    /*
     * Si se recalculara todo, un tramo nuevo arrastraría los céntimos que la
     * tabla oficial ya había redondeado, y la sugerencia no cuadraría con el
     * número que la propia empresa tecleó justo encima.
     */
    const conQuinto = [...ISR, { from: 2_000_000, rate: 30, fixed: 0 }];
    // 79 776 (el fijo escrito) + 25 % de (2 000 000 − 867 123) = 362 995,25.
    expect(suggestedFixedFor(conQuinto, 4)).toBe(362_995.25);
  });
});

describe('altas y bajas de tramos', () => {
  it('el tramo nuevo arranca donde acababa el anterior', () => {
    const siguiente = bracketsAfterAdd(ISR);
    expect(siguiente.length).toBe(5);
    expect(siguiente[4]).toEqual({ from: 867_123, rate: 0, fixed: 0 });
  });

  it('quitar un tramo no toca los demás', () => {
    const siguiente = bracketsAfterRemove(ISR, 1);
    expect(siguiente.map((tramo) => tramo.from)).toEqual([0, 624_329, 867_123]);
  });

  it('la escala nueva empieza con un tramo exento desde cero', () => {
    expect(createInitialBrackets()).toEqual([{ from: 0, rate: 0, fixed: 0 }]);
    expect(bracketsValidationError(createInitialBrackets())).toBe('');
  });
});

describe('cuerpo que se envía al servidor', () => {
  it('un concepto que no es escala no manda tramos', () => {
    /*
     * Unos tramos colgando de un concepto que no es escala son cifras que
     * alguien acabará leyendo como vigentes, y el servidor los rechaza.
     */
    const form = { ...createEmptyConceptForm(), code: 'SFS', name: 'Salud',
      calculation: 'PERCENT_OF_GROSS' as const, value: 3.04, brackets: ISR };
    expect(conceptPayload(form)['brackets']).toEqual([]);
  });

  it('los tramos viajan ordenados por monto', () => {
    const form = { ...createEmptyConceptForm(), code: 'ISR', name: 'ISR',
      calculation: 'PROGRESSIVE_SCALE' as const,
      brackets: [ISR[3]!, ISR[1]!, ISR[0]!, ISR[2]!] };
    expect((conceptPayload(form)['brackets'] as PayrollScaleBracket[])
      .map((tramo) => tramo.from)).toEqual([0, 416_220, 624_329, 867_123]);
  });

  it('los códigos excluidos se normalizan a mayúsculas', () => {
    expect(parseExcludeCodes(' afp , sfs ,, ')).toEqual(['AFP', 'SFS']);
  });

  it('un concepto sin base no manda ni tope ni exclusiones', () => {
    const form = { ...createEmptyConceptForm(), code: 'BONO', name: 'Bono',
      calculation: 'FIXED' as const, value: 5000,
      baseCapAmount: 100, baseExcludeCodesText: 'AFP' };
    const payload = conceptPayload(form);
    expect(payload['baseCapAmount']).toBe('');
    expect(payload['baseExcludeCodes']).toEqual([]);
  });
});

describe('ida y vuelta del formulario', () => {
  it('un concepto con escala se lee y se vuelve a enviar igual', () => {
    const concepto = {
      id: 'c1', code: 'ISR', name: 'Impuesto sobre la renta',
      kind: 'DEDUCTION', calculation: 'PROGRESSIVE_SCALE',
      value: 0, capAmount: null, baseCapAmount: null,
      baseExcludeCodes: ['AFP', 'SFS'], brackets: ISR, bracketPeriod: 'ANNUAL',
      appliesByDefault: true, isActive: true, sortOrder: 30,
      notes: 'Escala DGII', createdAt: '2026-01-01'
    } as PayrollConcept;
    const form = conceptFormFrom(concepto);
    expect(form.baseExcludeCodesText).toBe('AFP, SFS');
    expect(form.brackets).toEqual(ISR);
    const payload = conceptPayload(form);
    expect(payload['baseExcludeCodes']).toEqual(['AFP', 'SFS']);
    expect(payload['brackets']).toEqual(sortedBrackets(ISR));
  });

  it('un concepto sin las columnas nuevas se lee como escala vacía', () => {
    // Puede pasar con una respuesta cacheada de antes de la 088.
    const antiguo = {
      id: 'c2', code: 'SFS', name: 'Salud', kind: 'DEDUCTION',
      calculation: 'PERCENT_OF_GROSS', value: 3.04, capAmount: null,
      appliesByDefault: true, isActive: true, sortOrder: 20,
      notes: null, createdAt: '2026-01-01'
    } as PayrollConcept;
    const form = conceptFormFrom(antiguo);
    expect(form.brackets).toEqual([]);
    expect(form.baseCapAmount).toBeNull();
    expect(form.baseExcludeCodesText).toBe('');
    expect(form.bracketPeriod).toBe('ANNUAL');
  });
});

describe('validación completa del concepto', () => {
  it('una escala válida pasa sin exigir valor', () => {
    // El campo «valor» no se muestra en una escala: el importe sale de los
    // tramos, no de un número suelto.
    const form = { ...createEmptyConceptForm(), code: 'ISR', name: 'ISR',
      calculation: 'PROGRESSIVE_SCALE' as const, value: null, brackets: ISR };
    expect(conceptValidationError(form)).toBe('');
  });

  it('una escala con tramos mal escritos no pasa', () => {
    const form = { ...createEmptyConceptForm(), code: 'ISR', name: 'ISR',
      calculation: 'PROGRESSIVE_SCALE' as const, value: null, brackets: [] };
    expect(conceptValidationError(form)).toContain('al menos un tramo');
  });

  it('sigue exigiendo lo de siempre a los demás mecanismos', () => {
    const base = { ...createEmptyConceptForm(), code: 'SFS', name: 'Salud',
      calculation: 'PERCENT_OF_GROSS' as const };
    expect(conceptValidationError({ ...base, value: null }))
      .toContain('Indica el valor');
    expect(conceptValidationError({ ...base, value: 120 }))
      .toContain('no puede superar 100');
    expect(conceptValidationError({ ...base, code: 'x', value: 3 }))
      .toContain('código');
  });
});

describe('comprobación de la escala sobre un sueldo mensual', () => {
  /**
   * La escala anual del ISR dominicano, tal como la publica la DGII: exento
   * hasta 416,220.00 y luego 15 %, 20 % y 25 % sobre el excedente de cada
   * tramo, con el acumulado que arrastra el anterior.
   */
  const ISR = [
    { from: 0, rate: 0, fixed: 0 },
    { from: 416_220, rate: 15, fixed: 0 },
    { from: 624_329, rate: 20, fixed: 31_216 },
    { from: 867_123, rate: 25, fixed: 79_776 }
  ];

  it('anualiza el sueldo antes de aplicar una escala anual', () => {
    const resultado = previewScaleForMonthlySalary(ISR, 'ANNUAL', 110_000);
    expect(resultado.base).toBe(1_320_000);
    // 79,776 + 25 % de (1,320,000 − 867,123) = 79,776 + 113,219.25
    expect(resultado.amount).toBe(192_995.25);
    expect(resultado.monthlyAmount).toBe(16_082.94);
    expect(resultado.bracket?.from).toBe(867_123);
  });

  // Este es el caso que confundía: 110,000 leído como cifra anual da cero, y
  // quien hablaba de su sueldo mensual concluía que el ISR no le aplica.
  it('distingue el sueldo mensual de la cifra anual', () => {
    const mensual = previewScaleForMonthlySalary(ISR, 'ANNUAL', 110_000);
    const anual = previewScaleAmount(ISR, 110_000);
    expect(anual).toBe(0);
    expect(mensual.amount).toBeGreaterThan(0);
  });

  it('no anualiza cuando la escala ya es mensual', () => {
    const resultado = previewScaleForMonthlySalary(ISR, 'MONTHLY', 700_000);
    expect(resultado.base).toBe(700_000);
    // 31,216 + 20 % de (700,000 − 624,329)
    expect(resultado.amount).toBe(46_350.20);
  });

  it('señala el tramo aplicable para poder explicarlo', () => {
    // El exento anual son 416,220, o sea 34,685 al mes: 30,000 queda debajo.
    const bajo = previewScaleForMonthlySalary(ISR, 'ANNUAL', 30_000);
    expect(bajo.bracket?.from).toBe(0);
    expect(bajo.amount).toBe(0);

    const medio = previewScaleForMonthlySalary(ISR, 'ANNUAL', 50_000);
    expect(medio.bracket?.rate).toBe(15);
    expect(medio.amount).toBe(27_567);
  });

  it('no calcula nada con un sueldo vacío o negativo', () => {
    for (const sueldo of [0, -1, Number.NaN]) {
      const resultado = previewScaleForMonthlySalary(ISR, 'ANNUAL', sueldo);
      expect(resultado.amount).toBe(0);
      expect(resultado.bracket).toBeNull();
    }
  });

  it('devuelve importes con dos decimales exactos', () => {
    const resultado = previewScaleForMonthlySalary(ISR, 'ANNUAL', 83_333.33);
    for (const valor of [resultado.amount, resultado.monthlyAmount]) {
      expect(Math.round(valor * 100)).toBe(valor * 100);
    }
  });
});
