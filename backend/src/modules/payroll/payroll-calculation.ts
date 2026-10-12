import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';

/**
 * El cálculo de un renglón de nómina, en centavos y sin punto flotante.
 *
 * Todo entra y sale como `bigint` de centavos. Un sueldo de 45 000,00 con un
 * 2,87 % de retención en `double` produce 1 291,4999999999998 y el redondeo
 * de esa cifra puede irse un centavo hacia el lado equivocado; repetido en
 * ochenta empleados, la nómina no cuadra con la transferencia y nadie sabe
 * dónde está el descuadre.
 *
 * Aquí no hay ninguna regla fiscal dominicana. Solo los cuatro mecanismos con
 * los que una empresa expresa las suyas.
 */

export type ConceptKind = 'EARNING' | 'DEDUCTION';

export type ConceptCalculation =
  | 'FIXED'
  | 'PERCENT_OF_BASE'
  | 'PERCENT_OF_GROSS'
  | 'PER_HOUR'
  | 'MANUAL'
  | 'PROGRESSIVE_SCALE';

/**
 * Un tramo de una escala progresiva.
 *
 * Se escribe como lo escribe la ley: «desde este monto, tanto por ciento sobre
 * el excedente, más esta cantidad fija acumulada de los tramos anteriores».
 * Guardar el acumulado en vez de recalcularlo evita que el resultado dependa
 * de haber leído bien todos los tramos previos.
 */
export interface ScaleBracket {
  /*
   * Los tres llegan como texto desde el formulario y como número desde el
   * jsonb de la base. `moneyToMinor` acepta ambos y no pierde precisión con
   * ninguno, así que se admiten los dos en vez de convertir en cada borde.
   */
  /** Desde qué monto aplica, en el período de la escala. */
  from: string | number;
  /** Porcentaje sobre el excedente de `from`. */
  rate: string | number;
  /** Importe fijo que arrastran los tramos anteriores. */
  fixed: string | number;
}

export type BracketPeriod = 'ANNUAL' | 'MONTHLY';

export interface PayrollConcept {
  id: string;
  code: string;
  label: string;
  kind: ConceptKind;
  calculation: ConceptCalculation;
  /** Importe fijo, porcentaje o tarifa por hora, según `calculation`. */
  value: string;
  /** Tope opcional del importe resultante. */
  capAmount?: string | null;
  /**
   * Techo del salario o bruto sobre el que se calcula.
   *
   * Distinto de `capAmount`: aquel limita el resultado, este limita lo que
   * entra al cálculo. Es donde la ley pone el tope de cotización.
   */
  baseCapAmount?: string | null;
  /**
   * Códigos de deducciones que se restan de la base antes de calcular.
   *
   * El impuesto sobre la renta no grava el bruto sino el bruto menos las
   * cotizaciones de seguridad social.
   */
  baseExcludeCodes?: string[] | null;
  /**
   * Opcional: códigos de ingresos que componen la base de esta deducción.
   * `null` conserva el cálculo histórico; `[]` define una base vacía.
   */
  baseIncludeEarningCodes?: string[] | null;
  /** Tramos, solo para PROGRESSIVE_SCALE. */
  brackets?: ScaleBracket[] | null;
  /** En qué período están escritos los tramos. */
  bracketPeriod?: BracketPeriod | null;
  sortOrder: number;
}

export interface ManualLine {
  /** Concepto de ingreso manual configurado en esta empresa, si aplica. */
  conceptId?: string | null;
  code: string;
  label: string;
  kind: ConceptKind;
  amount: string;
}

export interface AdvanceDeduction {
  advanceId: string;
  label: string;
  /** Lo que toca descontar en este período, nunca más que el saldo. */
  amount: string;
  outstanding: string;
}

export interface PayrollBasisSnapshot {
  version: 1;
  mode: 'CUSTOM_EARNING_CODES' | 'LEGACY';
  calculation: ConceptCalculation;
  includedEarningCodes: string[];
  includedEarnings: Array<{ code: string; label: string; amount: string }>;
  excludedDeductionCodes: string[];
  excludedDeductions: Array<{ code: string; label: string; amount: string }>;
  baseBeforeDeductions: string;
  excludedDeductionsAmount: string;
  baseAfterDeductions: string;
  baseCapAmount: string | null;
  baseAfterCap: string;
}

export interface PayrollInput {
  /** Salario correspondiente a un período de esta nómina, ya convertido desde la frecuencia del empleado. */
  baseSalary: string;
  /** Días trabajados sobre los del período. Ausente = período completo. */
  workedDays?: { worked: string; total: string } | null;
  overtimeHours?: string;
  /**
   * Períodos al año: 12 mensual, 24 quincenal, 26 catorcenal, 52 semanal.
   * Se usa en topes mensuales y escalas progresivas.
   */
  periodsPerYear?: number;
  concepts: PayrollConcept[];
  manualLines?: ManualLine[];
  advances?: AdvanceDeduction[];
}

export type PayFrequency = 'MONTHLY' | 'BIWEEKLY' | 'FORTNIGHTLY' | 'WEEKLY';

const PERIODS_PER_YEAR: Readonly<Record<PayFrequency, bigint>> = {
  MONTHLY: 12n,
  BIWEEKLY: 24n,
  FORTNIGHTLY: 26n,
  WEEKLY: 52n
};

export function periodsPerYear(frequency: PayFrequency): number {
  return Number(PERIODS_PER_YEAR[frequency]);
}

/** Convierte el salario pactado por frecuencia al importe de un período de nómina. */
export function salaryForPeriodMinor(
  baseSalary: string,
  employeeFrequency: PayFrequency,
  periodFrequency: PayFrequency
): bigint {
  const annualPeriods = PERIODS_PER_YEAR[employeeFrequency];
  const payrollPeriods = PERIODS_PER_YEAR[periodFrequency];
  if (!annualPeriods || !payrollPeriods) throw new Error('Frecuencia de nómina no válida');
  const annualized = moneyToMinor(baseSalary) * annualPeriods;
  return (annualized + payrollPeriods / 2n) / payrollPeriods;
}

export interface CalculatedLine {
  conceptId: string | null;
  advanceId: string | null;
  code: string;
  label: string;
  kind: ConceptKind;
  calculation: ConceptCalculation;
  rate: string | null;
  amountMinor: bigint;
  source: 'BASE' | 'RULE' | 'MANUAL' | 'ADVANCE' | 'OVERTIME';
  sortOrder: number;
  /** Evidencia de qué ingresos/deducciones formaron la base del cálculo. */
  basisSnapshot?: PayrollBasisSnapshot | null;
}

export interface CalculatedItem {
  lines: CalculatedLine[];
  grossMinor: bigint;
  deductionsMinor: bigint;
  netMinor: bigint;
}

/** Porcentajes con cuatro decimales: `2.8700` se guarda como 28700 diezmilésimas. */
const PERCENT_SCALE = 10_000n;

function percentOf(baseMinor: bigint, percent: string): bigint {
  const scaled = BigInt(Math.round(Number(percent) * 10_000));
  // Redondeo al centavo más cercano, media hacia arriba en valor absoluto.
  const numerator = baseMinor * scaled;
  const denominator = PERCENT_SCALE * 100n;
  const negative = numerator < 0n;
  const absolute = negative ? -numerator : numerator;
  const rounded = (absolute + denominator / 2n) / denominator;
  return negative ? -rounded : rounded;
}

/**
 * Aplica una escala progresiva a una base ya anualizada o mensualizada.
 *
 * Recorre los tramos de mayor a menor y se queda con el primero cuyo `from`
 * no supera la base. Es la forma en que están redactadas estas escalas: cada
 * tramo dice «tanto fijo más tanto por ciento sobre el excedente».
 *
 * Los tramos llegan en el orden en que los guardó la empresa; aquí se ordenan
 * antes de recorrerlos para que un orden descuidado no cambie el impuesto.
 */
export function applyProgressiveScale(
  baseMinor: bigint,
  brackets: readonly ScaleBracket[]
): bigint {
  if (baseMinor <= 0n || brackets.length === 0) return 0n;
  const ordenados = [...brackets]
    .map((tramo) => ({
      fromMinor: moneyToMinor(tramo.from),
      rate: String(tramo.rate),
      fixedMinor: moneyToMinor(tramo.fixed)
    }))
    .sort((a, b) => (a.fromMinor < b.fromMinor ? -1 : a.fromMinor > b.fromMinor ? 1 : 0));

  let aplicable: (typeof ordenados)[number] | null = null;
  for (const tramo of ordenados) {
    if (baseMinor > tramo.fromMinor) aplicable = tramo;
    else break;
  }
  if (!aplicable) return 0n;
  const excedente = baseMinor - aplicable.fromMinor;
  return aplicable.fixedMinor + percentOf(excedente, aplicable.rate);
}

/** Aplica el tope del concepto, si lo tiene. */
function capped(amountMinor: bigint, capAmount?: string | null): bigint {
  if (!capAmount) return amountMinor;
  const capMinor = moneyToMinor(capAmount);
  return amountMinor > capMinor ? capMinor : amountMinor;
}

/**
 * Aplica el techo de cotización a lo que entra al cálculo.
 *
 * El tope se escribe **al mes**, que es como lo publican las leyes de
 * seguridad social, y aquí se lleva al período que se paga. Sin ese ajuste,
 * una nómina quincenal no topaba nunca: la mitad de un sueldo alto sigue por
 * debajo de un tope pensado para el sueldo entero, y quien gana por encima
 * del techo terminaba cotizando el doble de lo que le corresponde.
 */
function baseCapped(
  baseMinor: bigint,
  baseCapAmount: string | null | undefined,
  periodsPerYear: number
): bigint {
  if (!baseCapAmount) return baseMinor;
  const periodos = BigInt(Math.max(1, Math.round(periodsPerYear)));
  const topeMensualMinor = moneyToMinor(baseCapAmount);
  const topeDelPeriodoMinor = (topeMensualMinor * 12n + periodos / 2n) / periodos;
  return baseMinor > topeDelPeriodoMinor ? topeDelPeriodoMinor : baseMinor;
}

/**
 * Salario ordinario del período.
 *
 * Con días trabajados se prorratea. El prorrateo usa división entera sobre
 * centavos: quien entra a mitad de mes cobra la parte exacta, no un número
 * con cola decimal que luego no cuadra con la transferencia.
 */
export function ordinarySalaryMinor(input: PayrollInput): bigint {
  const baseMinor = moneyToMinor(input.baseSalary);
  if (!input.workedDays) return baseMinor;
  const worked = BigInt(Math.round(Number(input.workedDays.worked) * 100));
  const total = BigInt(Math.round(Number(input.workedDays.total) * 100));
  if (total <= 0n) return baseMinor;
  if (worked >= total) return baseMinor;
  return (baseMinor * worked + total / 2n) / total;
}

/**
 * Calcula el renglón completo.
 *
 * El orden importa y no es casual:
 *
 *   1. Salario ordinario, prorrateado si aplica.
 *   2. Horas extras, si el concepto por hora existe.
 *   3. Ingresos adicionales —bonos, comisiones— fijos o sobre la base.
 *   4. Bruto = la suma de todo lo anterior.
 *   5. Deducciones, que ya pueden mirar el bruto.
 *   6. Adelantos, que nunca descuentan más que su saldo.
 *
 * Los porcentajes sobre el bruto se calculan **después** de cerrar el bruto:
 * si se calcularan sobre la marcha, el resultado dependería del orden en que
 * la empresa hubiera creado sus conceptos.
 */
export function calculatePayrollItem(input: PayrollInput): CalculatedItem {
  const lines: CalculatedLine[] = [];
  const baseMinor = moneyToMinor(input.baseSalary);
  const ordinaryMinor = ordinarySalaryMinor(input);

  lines.push({
    conceptId: null,
    advanceId: null,
    code: 'BASE_SALARY',
    label: 'Salario ordinario',
    kind: 'EARNING',
    calculation: 'FIXED',
    rate: null,
    amountMinor: ordinaryMinor,
    source: 'BASE',
    sortOrder: 0
  });

  const byKind = (kind: ConceptKind, calculation: ConceptCalculation) =>
    input.concepts
      .filter((concept) => concept.kind === kind && concept.calculation === calculation)
      .sort((first, second) => first.sortOrder - second.sortOrder);

  const overtimeHours = input.overtimeHours ?? '0';
  for (const concept of byKind('EARNING', 'PER_HOUR')) {
    const hours = BigInt(Math.round(Number(overtimeHours) * 100));
    if (hours <= 0n) continue;
    const rateMinor = moneyToMinor(concept.value);
    const amountMinor = capped((rateMinor * hours + 50n) / 100n, concept.capAmount);
    lines.push({
      conceptId: concept.id,
      advanceId: null,
      code: concept.code,
      label: concept.label,
      kind: 'EARNING',
      calculation: 'PER_HOUR',
      rate: concept.value,
      amountMinor,
      source: 'OVERTIME',
      sortOrder: concept.sortOrder
    });
  }

  for (const concept of [
    ...byKind('EARNING', 'FIXED'),
    ...byKind('EARNING', 'PERCENT_OF_BASE')
  ]) {
    const amountMinor = capped(
      concept.calculation === 'FIXED'
        ? moneyToMinor(concept.value)
        : percentOf(baseMinor, concept.value),
      concept.capAmount
    );
    if (amountMinor === 0n) continue;
    lines.push({
      conceptId: concept.id,
      advanceId: null,
      code: concept.code,
      label: concept.label,
      kind: 'EARNING',
      calculation: concept.calculation,
      rate: concept.value,
      amountMinor,
      source: 'RULE',
      sortOrder: concept.sortOrder
    });
  }

  for (const manual of input.manualLines ?? []) {
    if (manual.kind !== 'EARNING') continue;
    lines.push({
      conceptId: manual.conceptId ?? null,
      advanceId: null,
      code: manual.code,
      label: manual.label,
      kind: 'EARNING',
      calculation: 'MANUAL',
      rate: null,
      amountMinor: moneyToMinor(manual.amount),
      source: 'MANUAL',
      sortOrder: 500
    });
  }

  const grossMinor = lines
    .filter((line) => line.kind === 'EARNING')
    .reduce((total, line) => total + line.amountMinor, 0n);

  /*
   * Las escalas progresivas van al final de las deducciones por reglas.
   *
   * El impuesto sobre la renta se calcula sobre el bruto menos las
   * cotizaciones de seguridad social, así que necesita que esas deducciones
   * ya estén resueltas. Si compartiera turno con ellas, el impuesto
   * dependería del orden en que la empresa hubiera creado sus conceptos.
   */
  for (const concept of [
    ...byKind('DEDUCTION', 'FIXED'),
    ...byKind('DEDUCTION', 'PERCENT_OF_BASE'),
    ...byKind('DEDUCTION', 'PERCENT_OF_GROSS'),
    ...byKind('DEDUCTION', 'PROGRESSIVE_SCALE')
  ]) {
    /*
     * De la base se restan los descuentos que el concepto nombre. Solo
     * cuentan los ya calculados: nombrar un concepto que va después no resta
     * nada, en vez de restar un valor a medio hacer.
     */
    const excluidos = new Set(concept.baseExcludeCodes ?? []);
    const restaExcluida = excluidos.size === 0
      ? 0n
      : lines
          .filter((line) => line.kind === 'DEDUCTION' && excluidos.has(line.code))
          .reduce((total, line) => total + line.amountMinor, 0n);

    const periodosPorAno = Math.max(1, Math.round(input.periodsPerYear ?? 12));
    const customEarningCodes = concept.baseIncludeEarningCodes;
    const customBasis = customEarningCodes !== null && customEarningCodes !== undefined;
    const selectedEarningCodes = new Set(customEarningCodes ?? []);
    const earningLines = lines.filter((line) => line.kind === 'EARNING');
    const includedEarningLines = customBasis
      ? earningLines.filter((line) => selectedEarningCodes.has(line.code))
      : earningLines;
    const includedEarningCodes = customBasis
      ? [...selectedEarningCodes].sort()
      : concept.calculation === 'PERCENT_OF_BASE'
        ? ['BASE_SALARY']
        : [...new Set(earningLines.map((line) => line.code))].sort();
    const includedEarnings = includedEarningCodes.map((code) => {
      const linesForCode = (customBasis ? includedEarningLines : earningLines)
        .filter((line) => line.code === code);
      // Keep the established PERCENT_OF_BASE contract and period value;
      // custom bases use the actual ordinary-salary earning line instead.
      const amountMinor = !customBasis && concept.calculation === 'PERCENT_OF_BASE'
        ? baseMinor
        : linesForCode.reduce((total, line) => total + line.amountMinor, 0n);
      const label = linesForCode[0]?.label
        ?? input.concepts.find((candidate) => candidate.code === code)?.label
        ?? (code === 'BASE_SALARY' ? 'Salario ordinario' : code);
      return { code, label, amountMinor };
    });
    const baseBeforeDeductionsMinor = includedEarnings.reduce(
      (total, earning) => total + earning.amountMinor, 0n
    );
    const excludedDeductions = [...excluidos].sort().map((code) => {
      const matchingLines = lines.filter(
        (line) => line.kind === 'DEDUCTION' && line.code === code
      );
      const amountMinor = matchingLines.reduce((total, line) => total + line.amountMinor, 0n);
      const label = matchingLines[0]?.label
        ?? input.concepts.find((candidate) => candidate.code === code)?.label
        ?? code;
      return { code, label, amountMinor };
    });
    const baseAfterDeductionsRaw = baseBeforeDeductionsMinor - restaExcluida;
    // Una selección configurada no debe crear una deducción negativa cuando
    // las exclusiones superen los ingresos elegidos.
    const baseAfterDeductionsMinor = customBasis && baseAfterDeductionsRaw < 0n
      ? 0n
      : baseAfterDeductionsRaw;
    const cappedBaseMinor = baseCapped(
      baseAfterDeductionsMinor, concept.baseCapAmount, periodosPorAno
    );
    let amountMinor: bigint;
    if (concept.calculation === 'FIXED') {
      amountMinor = moneyToMinor(concept.value);
    } else if (concept.calculation === 'PERCENT_OF_BASE') {
      amountMinor = percentOf(cappedBaseMinor, concept.value);
    } else if (concept.calculation === 'PERCENT_OF_GROSS') {
      amountMinor = percentOf(cappedBaseMinor, concept.value);
    } else {
      /*
       * La escala está escrita al año o al mes; la nómina puede ser quincenal.
       * Se lleva la base del renglón al período de la escala, se aplica, y el
       * resultado vuelve al período que se paga. Calcular la quincena con la
       * escala anual sin anualizar dejaría a casi todo el mundo exento.
       */
      const periodosBig = BigInt(periodosPorAno);
      const periodosEscala = concept.bracketPeriod === 'MONTHLY' ? 12n : 1n;
      const baseDelPeriodo = cappedBaseMinor;
      const baseEscalada = (baseDelPeriodo * periodosBig + periodosEscala / 2n)
        / periodosEscala;
      const impuestoEscala = applyProgressiveScale(
        baseEscalada, concept.brackets ?? []
      );
      amountMinor = (impuestoEscala * periodosEscala + periodosBig / 2n)
        / periodosBig;
    }
    amountMinor = capped(amountMinor, concept.capAmount);
    if (amountMinor === 0n) continue;
    lines.push({
      conceptId: concept.id,
      advanceId: null,
      code: concept.code,
      label: concept.label,
      kind: 'DEDUCTION',
      calculation: concept.calculation,
      rate: concept.value,
      amountMinor,
      source: 'RULE',
      sortOrder: concept.sortOrder,
      basisSnapshot: concept.calculation === 'FIXED' ? null : {
        version: 1,
        mode: customBasis ? 'CUSTOM_EARNING_CODES' : 'LEGACY',
        calculation: concept.calculation,
        includedEarningCodes,
        includedEarnings: includedEarnings.map((earning) => ({
          code: earning.code,
          label: earning.label,
          amount: minorToMoneyText(earning.amountMinor)
        })),
        excludedDeductionCodes: [...excluidos].sort(),
        excludedDeductions: excludedDeductions.map((deduction) => ({
          code: deduction.code,
          label: deduction.label,
          amount: minorToMoneyText(deduction.amountMinor)
        })),
        baseBeforeDeductions: minorToMoneyText(baseBeforeDeductionsMinor),
        excludedDeductionsAmount: minorToMoneyText(restaExcluida),
        baseAfterDeductions: minorToMoneyText(baseAfterDeductionsMinor),
        baseCapAmount: concept.baseCapAmount ?? null,
        baseAfterCap: minorToMoneyText(cappedBaseMinor)
      }
    });
  }

  for (const manual of input.manualLines ?? []) {
    if (manual.kind !== 'DEDUCTION') continue;
    lines.push({
      conceptId: null,
      advanceId: null,
      code: manual.code,
      label: manual.label,
      kind: 'DEDUCTION',
      calculation: 'MANUAL',
      rate: null,
      amountMinor: moneyToMinor(manual.amount),
      source: 'MANUAL',
      sortOrder: 600
    });
  }

  /*
   * Los adelantos nunca descuentan más que su saldo.
   *
   * Sin este tope, una cuota mal configurada dejaría el saldo del empleado en
   * negativo y le habríamos cobrado de más un dinero que ya devolvió.
   */
  for (const advance of input.advances ?? []) {
    const outstandingMinor = moneyToMinor(advance.outstanding);
    if (outstandingMinor <= 0n) continue;
    const requested = moneyToMinor(advance.amount);
    const amountMinor = requested > outstandingMinor ? outstandingMinor : requested;
    if (amountMinor <= 0n) continue;
    lines.push({
      conceptId: null,
      advanceId: advance.advanceId,
      code: 'ADVANCE',
      label: advance.label,
      kind: 'DEDUCTION',
      calculation: 'FIXED',
      rate: null,
      amountMinor,
      source: 'ADVANCE',
      sortOrder: 700
    });
  }

  const deductionsMinor = lines
    .filter((line) => line.kind === 'DEDUCTION')
    .reduce((total, line) => total + line.amountMinor, 0n);

  /*
   * El neto no baja de cero.
   *
   * Si las deducciones superan el bruto, el exceso no se paga «en negativo»:
   * queda como deuda del empleado y se resuelve fuera de la nómina. Un neto
   * negativo en una transferencia no significa nada.
   */
  const netMinor = grossMinor > deductionsMinor ? grossMinor - deductionsMinor : 0n;

  return {
    lines,
    grossMinor,
    deductionsMinor: grossMinor > deductionsMinor ? deductionsMinor : grossMinor,
    netMinor
  };
}

/** Los totales, ya listos para escribir en `numeric(14,2)`. */
export function itemAmountsText(item: CalculatedItem): {
  gross: string;
  deductions: string;
  net: string;
} {
  return {
    gross: minorToMoneyText(item.grossMinor),
    deductions: minorToMoneyText(item.deductionsMinor),
    net: minorToMoneyText(item.netMinor)
  };
}
