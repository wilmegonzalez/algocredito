/**
 * De dónde sale la tasa de un préstamo, y quién puede moverla.
 *
 * Antes la respuesta era única: la del producto. `loanSchema` ya aceptaba
 * `annualInterestRate`, pero el servicio lo descartaba y copiaba
 * `product.annual_interest_rate` sin mirar. Eso hacía imposible dos cosas que
 * el negocio necesita: pactar la tasa dentro de una banda, y autorizar una
 * excepción dejando constancia de quién la autorizó.
 *
 * El resultado se resuelve aquí, en un solo sitio, porque la simulación y el
 * alta tienen que dar exactamente la misma cifra. Si la simulación dijera 24%
 * y el préstamo naciera al 30%, el cliente habría firmado una cosa distinta
 * de la que se le mostró.
 */

/** Lo que el producto dice sobre su tasa. */
export type ProductRateTerms = {
  annualInterestRate: number;
  /** NULL en las dos = tasa fija, sin elección posible. */
  minimumInterestRate: number | null;
  maximumInterestRate: number | null;
};

export type InterestRateSource = 'PRODUCT' | 'RANGE' | 'OVERRIDE';

export type InterestRateResolution =
  | { ok: true; rate: number; source: InterestRateSource }
  | {
      ok: false;
      error: 'RATE_OVERRIDE_FORBIDDEN';
      productRate: number;
      minimumInterestRate: number | null;
      maximumInterestRate: number | null;
    };

/** Céntesimas de punto: 24.0001 y 24 son la misma tasa para esto. */
function mismaTasa(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.00005;
}

export function productHasRateRange(product: ProductRateTerms): boolean {
  return product.minimumInterestRate !== null
    && product.maximumInterestRate !== null;
}

/**
 * Resuelve la tasa de un préstamo nuevo.
 *
 * `requested` es lo que pidió quien registra. Cuando viene indefinida se usa
 * la del producto, que es lo que hacían todas las peticiones antes de existir
 * los rangos.
 *
 * `canOverride` corresponde al permiso `loans.interest-rate.override`. Sin él
 * no se puede salir de lo que el producto admite; con él sí, y entonces el
 * origen queda marcado como OVERRIDE para que la excepción sea visible en el
 * expediente y en la auditoría.
 */
export function resolveInterestRate(input: {
  product: ProductRateTerms;
  requested: number | undefined | null;
  canOverride: boolean;
}): InterestRateResolution {
  const { product, canOverride } = input;
  const productRate = Number(product.annualInterestRate);
  const requested = input.requested === undefined || input.requested === null
    ? productRate
    : Number(input.requested);

  // Pedir exactamente la del producto nunca necesita permiso, haya rango o
  // no. Es el caso de todas las peticiones que existían antes de la 087.
  if (mismaTasa(requested, productRate)) {
    return { ok: true, rate: productRate, source: 'PRODUCT' };
  }

  if (productHasRateRange(product)) {
    const minimo = Number(product.minimumInterestRate);
    const maximo = Number(product.maximumInterestRate);
    if (requested >= minimo && requested <= maximo) {
      return { ok: true, rate: requested, source: 'RANGE' };
    }
  }

  if (!canOverride) {
    return {
      ok: false,
      error: 'RATE_OVERRIDE_FORBIDDEN',
      productRate,
      minimumInterestRate: product.minimumInterestRate,
      maximumInterestRate: product.maximumInterestRate
    };
  }
  return { ok: true, rate: requested, source: 'OVERRIDE' };
}

/** El mensaje que ve quien no puede salirse de lo permitido. */
export function rateOutOfRangeMessage(
  detalle: Extract<InterestRateResolution, { ok: false }>
): string {
  if (
    detalle.minimumInterestRate === null
    || detalle.maximumInterestRate === null
  ) {
    return `Este producto tiene tasa fija de ${detalle.productRate}%. `
      + 'Necesitas autorización para pactar otra.';
  }
  return 'La tasa debe estar entre '
    + `${detalle.minimumInterestRate}% y ${detalle.maximumInterestRate}%. `
    + 'Necesitas autorización para salir de ese rango.';
}
