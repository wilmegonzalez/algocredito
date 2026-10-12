import type {
  PayrollCalculation,
  PayrollConcept,
  PayrollConceptForm,
  PayrollScaleBracket
} from '../models/payroll.models';

/**
 * Lo que la pantalla de conceptos necesita saber sobre escalas progresivas.
 *
 * Vive aparte del componente porque decide sobre un impuesto: un tramo mal
 * escrito no da un error visible, da una retención equivocada que nadie nota
 * hasta que alguien reclama. Todo lo que se puede probar sin navegador está
 * aquí.
 *
 * El servidor valida lo mismo. Esto no lo sustituye: evita el viaje y explica
 * el problema junto al campo.
 */

export const CALCULATION_LABELS: Readonly<Record<PayrollCalculation, string>> = {
  FIXED: 'Importe fijo',
  PERCENT_OF_BASE: '% del salario base',
  PERCENT_OF_GROSS: '% del bruto',
  PER_HOUR: 'Por hora',
  MANUAL: 'Se escribe al calcular',
  PROGRESSIVE_SCALE: 'Escala por tramos'
};

export function usesBrackets(calculation: PayrollCalculation): boolean {
  return calculation === 'PROGRESSIVE_SCALE';
}

/** Un porcentaje sobre una base: es donde tiene sentido un techo de cotización. */
export function usesBaseCap(calculation: PayrollCalculation): boolean {
  return calculation === 'PERCENT_OF_BASE'
    || calculation === 'PERCENT_OF_GROSS'
    || calculation === 'PROGRESSIVE_SCALE';
}

export function createEmptyBracket(): PayrollScaleBracket {
  return { from: 0, rate: 0, fixed: 0 };
}

/**
 * Los tramos que se proponen al elegir «escala por tramos».
 *
 * Un solo tramo exento desde cero. Es el mínimo que la validación acepta, y
 * deja claro que hay que escribir los demás en vez de dejar una tabla vacía
 * que el servidor rechazaría.
 */
export function createInitialBrackets(): PayrollScaleBracket[] {
  return [{ from: 0, rate: 0, fixed: 0 }];
}

export function bracketsAfterAdd(
  brackets: readonly PayrollScaleBracket[]
): PayrollScaleBracket[] {
  const ultimo = brackets[brackets.length - 1];
  // El tramo nuevo empieza donde acabaría el anterior si nadie lo mueve: es
  // más fácil corregir un número que escribirlo desde cero.
  return [
    ...brackets,
    { from: ultimo ? Number(ultimo.from) : 0, rate: 0, fixed: 0 }
  ];
}

export function bracketsAfterRemove(
  brackets: readonly PayrollScaleBracket[],
  indice: number
): PayrollScaleBracket[] {
  return brackets.filter((_, posicion) => posicion !== indice);
}

/** Ordena por monto de inicio, que es como se lee una escala. */
export function sortedBrackets(
  brackets: readonly PayrollScaleBracket[]
): PayrollScaleBracket[] {
  return [...brackets].sort((a, b) => Number(a.from) - Number(b.from));
}

/**
 * Qué le impide a esta escala ser una escala.
 *
 * Devuelve cadena vacía cuando está bien. El orden de las comprobaciones va
 * de lo más grave a lo más sutil: sin tramos no hay nada que revisar, y con
 * dos tramos que empiezan igual el resultado depende del orden de lectura.
 */
export function bracketsValidationError(
  brackets: readonly PayrollScaleBracket[]
): string {
  if (brackets.length === 0) {
    return 'Una escala por tramos necesita al menos un tramo.';
  }
  for (const [posicion, tramo] of brackets.entries()) {
    const numero = posicion + 1;
    if (!Number.isFinite(Number(tramo.from)) || Number(tramo.from) < 0) {
      return `Tramo ${numero}: el monto desde el que aplica no puede ser negativo.`;
    }
    if (!Number.isFinite(Number(tramo.rate))
      || Number(tramo.rate) < 0 || Number(tramo.rate) > 100) {
      return `Tramo ${numero}: el porcentaje va entre 0 y 100.`;
    }
    if (!Number.isFinite(Number(tramo.fixed)) || Number(tramo.fixed) < 0) {
      return `Tramo ${numero}: el importe fijo no puede ser negativo.`;
    }
  }
  const inicios = brackets.map((tramo) => Number(tramo.from));
  if (new Set(inicios).size !== inicios.length) {
    return 'Dos tramos no pueden empezar en el mismo monto.';
  }
  if (!inicios.includes(0)) {
    // Sin un tramo que arranque en cero, un salario por debajo del primero
    // no cae en ninguno y no retiene nada, sin que nadie lo haya decidido.
    return 'Falta el primer tramo: la escala tiene que empezar en 0.';
  }
  return '';
}

/**
 * Avisos que no impiden guardar pero casi siempre señalan un error.
 *
 * Se separan de los errores a propósito: una escala rara puede ser correcta
 * —hay impuestos con tramos decrecientes— y bloquear el guardado obligaría a
 * pelearse con la pantalla en vez de con la ley.
 */
export function bracketsWarnings(
  brackets: readonly PayrollScaleBracket[]
): string[] {
  const avisos: string[] = [];
  const ordenados = sortedBrackets(brackets);
  for (let i = 1; i < ordenados.length; i += 1) {
    const previo = ordenados[i - 1]!;
    const actual = ordenados[i]!;
    if (Number(actual.rate) < Number(previo.rate)) {
      avisos.push(
        `El tramo desde ${actual.from} cobra menos que el anterior `
        + `(${actual.rate}% frente a ${previo.rate}%).`
      );
    }
    if (Number(actual.fixed) < Number(previo.fixed)) {
      avisos.push(
        `El importe fijo del tramo desde ${actual.from} es menor que el del `
        + 'anterior; suele ser acumulado y por tanto creciente.'
      );
    }
  }
  return avisos;
}

/**
 * Lo que un tramo debería arrastrar como importe fijo.
 *
 * Se encadena con el tramo anterior tal como está escrito: su importe fijo
 * más su porcentaje aplicado a todo su ancho. No se recalcula la escala
 * entera desde cero a propósito — las tablas oficiales redondean, y rehacer
 * la suma devolvería un número que no cuadra con lo que la propia empresa
 * tecleó en el tramo de arriba.
 *
 * Es una sugerencia, no una regla: el valor que manda es el que se guarde.
 */
export function suggestedFixedFor(
  brackets: readonly PayrollScaleBracket[],
  indice: number
): number | null {
  const objetivo = brackets[indice];
  if (!objetivo) return null;
  const ordenados = sortedBrackets(brackets);
  const posicion = ordenados.findIndex(
    (tramo) => Number(tramo.from) === Number(objetivo.from)
  );
  // El primero no arrastra nada: no hay tramo antes que él.
  if (posicion <= 0) return 0;
  const previo = ordenados[posicion - 1]!;
  const ancho = Number(objetivo.from) - Number(previo.from);
  const acumulado = Number(previo.fixed) + ancho * Number(previo.rate) / 100;
  return Math.round(acumulado * 100) / 100;
}

/**
 * Aplica la escala a una base, igual que lo hace el servidor.
 *
 * Existe para la vista previa: escribir cuatro tramos sin poder comprobar qué
 * retienen es escribir a ciegas. No sustituye al cálculo del backend, que es
 * el que manda; sirve para ver si los números tienen sentido antes de
 * guardarlos.
 */
export function previewScaleAmount(
  brackets: readonly PayrollScaleBracket[],
  base: number
): number {
  if (base <= 0 || brackets.length === 0) return 0;
  const ordenados = sortedBrackets(brackets);
  let aplicable: PayrollScaleBracket | null = null;
  for (const tramo of ordenados) {
    if (base > Number(tramo.from)) aplicable = tramo;
    else break;
  }
  if (!aplicable) return 0;
  const excedente = base - Number(aplicable.from);
  const importe = Number(aplicable.fixed) + excedente * Number(aplicable.rate) / 100;
  return Math.round(importe * 100) / 100;
}

/** Los códigos de deducción que la base excluye, leídos del texto del campo. */
export function parseExcludeCodes(texto: string): string[] {
  return texto
    .split(',')
    .map((codigo) => codigo.trim().toUpperCase())
    .filter((codigo) => codigo.length > 0);
}

export function createEmptyConceptForm(): PayrollConceptForm {
  return {
    code: '',
    name: '',
    kind: 'DEDUCTION',
    calculation: 'PERCENT_OF_BASE',
    value: null,
    capAmount: null,
    baseCapAmount: null,
    baseExcludeCodesText: '',
    customBaseEnabled: false,
    baseIncludeEarningCodes: [],
    brackets: [],
    bracketPeriod: 'ANNUAL',
    appliesByDefault: true,
    isActive: true,
    sortOrder: 100,
    notes: ''
  };
}

export function conceptFormFrom(concept: PayrollConcept): PayrollConceptForm {
  return {
    code: concept.code,
    name: concept.name,
    kind: concept.kind,
    calculation: concept.calculation,
    value: concept.value,
    capAmount: concept.capAmount,
    baseCapAmount: concept.baseCapAmount ?? null,
    baseExcludeCodesText: (concept.baseExcludeCodes ?? []).join(', '),
    customBaseEnabled: concept.baseIncludeEarningCodes !== null
      && concept.baseIncludeEarningCodes !== undefined,
    baseIncludeEarningCodes: [...(concept.baseIncludeEarningCodes ?? [])],
    brackets: (concept.brackets ?? []).map((tramo) => ({
      from: Number(tramo.from),
      rate: Number(tramo.rate),
      fixed: Number(tramo.fixed)
    })),
    bracketPeriod: concept.bracketPeriod ?? 'ANNUAL',
    appliesByDefault: concept.appliesByDefault,
    isActive: concept.isActive,
    sortOrder: concept.sortOrder,
    notes: concept.notes ?? ''
  };
}

/**
 * El cuerpo que se envía al servidor.
 *
 * Los tramos viajan ordenados: el servidor los ordena igual antes de aplicar,
 * pero guardarlos desordenados hace que la próxima edición se lea mal.
 */
export function conceptPayload(form: PayrollConceptForm): Record<string, unknown> {
  const esEscala = usesBrackets(form.calculation);
  return {
    code: form.code.trim().toUpperCase(),
    name: form.name.trim(),
    kind: form.kind,
    calculation: form.calculation,
    value: form.value ?? 0,
    capAmount: form.capAmount === null ? '' : form.capAmount,
    baseCapAmount: usesBaseCap(form.calculation) && form.baseCapAmount !== null
      ? form.baseCapAmount
      : '',
    baseExcludeCodes: usesBaseCap(form.calculation)
      ? parseExcludeCodes(form.baseExcludeCodesText)
      : [],
    baseIncludeEarningCodes:
      form.kind === 'DEDUCTION' && usesBaseCap(form.calculation)
        && form.customBaseEnabled
        ? [...new Set(form.baseIncludeEarningCodes)]
        : null,
    // Unos tramos colgando de un concepto que no es escala son cifras que
    // alguien leerá como vigentes.
    brackets: esEscala ? sortedBrackets(form.brackets) : [],
    bracketPeriod: form.bracketPeriod,
    appliesByDefault: form.calculation === 'MANUAL' ? false : form.appliesByDefault,
    isActive: form.isActive,
    sortOrder: form.sortOrder,
    notes: form.notes.trim()
  };
}

/** Toda la validación del formulario, escalas incluidas. */
export function conceptValidationError(form: PayrollConceptForm): string {
  if (!/^[A-Za-z0-9_]{2,40}$/.test(form.code.trim())) {
    return 'El código usa letras, números y guion bajo.';
  }
  if (form.name.trim().length < 2) return 'Ponle nombre al concepto.';

  if (usesBrackets(form.calculation)) {
    return bracketsValidationError(form.brackets);
  }
  if (form.value === null || form.value < 0) {
    return 'Indica el valor del concepto.';
  }
  const esPorcentaje = form.calculation === 'PERCENT_OF_BASE'
    || form.calculation === 'PERCENT_OF_GROSS';
  // Un porcentaje mayor que 100 casi siempre es un cero de más.
  if (esPorcentaje && form.value > 100) {
    return 'Un porcentaje no puede superar 100.';
  }
  return '';
}

/**
 * Qué retendría esta escala a un sueldo mensual concreto.
 *
 * La calculadora anterior pedía «una base» sin decir de qué período. Con una
 * escala anual, quien escribía 110,000 —pensando en su sueldo del mes— veía
 * «Retendría RD$ 0.00 por año», porque 110,000 al año no llega ni al primer
 * tramo. El número era correcto y la conclusión, falsa.
 *
 * Aquí se pide siempre el **sueldo mensual**, que es como se piensa un
 * sueldo, y se hace la conversión a la vista: se anualiza si la escala es
 * anual, se aplica, y se devuelve también lo que toca cada mes.
 *
 * Es una comprobación de la tabla, no la retención real: la real la calcula el
 * servidor sobre la renta gravable —el bruto menos AFP y SFS— y esta pantalla
 * no conoce esos conceptos.
 */
export interface ScalePreview {
  /** Base sobre la que se aplicó la escala, ya en el período de la tabla. */
  base: number;
  /** Retención en el período de la tabla. */
  amount: number;
  /** La misma retención repartida por mes. */
  monthlyAmount: number;
  /** Tramo que resultó aplicable, para poder señalarlo. */
  bracket: PayrollScaleBracket | null;
  /** Cuánto del sueldo se queda sin gravar por estar bajo el tramo. */
  exemptPortion: number;
}

export function previewScaleForMonthlySalary(
  brackets: readonly PayrollScaleBracket[],
  bracketPeriod: 'ANNUAL' | 'MONTHLY',
  monthlySalary: number
): ScalePreview {
  const mensual = Number(monthlySalary);
  const vacio: ScalePreview = {
    base: 0, amount: 0, monthlyAmount: 0, bracket: null, exemptPortion: 0
  };
  if (!Number.isFinite(mensual) || mensual <= 0) return vacio;

  const base = bracketPeriod === 'ANNUAL' ? mensual * 12 : mensual;
  const ordenados = sortedBrackets(brackets);
  let aplicable: PayrollScaleBracket | null = null;
  for (const tramo of ordenados) {
    if (base > Number(tramo.from)) aplicable = tramo;
    else break;
  }
  if (!aplicable) return { ...vacio, base };

  const amount = previewScaleAmount(brackets, base);
  return {
    base,
    amount,
    monthlyAmount: Math.round((amount / 12) * 100) / 100,
    bracket: aplicable,
    exemptPortion: Number(aplicable.from)
  };
}
