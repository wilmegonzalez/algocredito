import {
  frequencyLabel,
  statusLabel
} from '../../../shared/utils/ui-language';
import type {
  Loan,
  LoanClientOption,
  LoanClientOptionsResponse,
  LoanProduct,
  LoanSimulationRequest
} from '../models/loans.models';
import type {
  LoanClientOptionsProjection,
  LoanCreatePayload,
  LoanForm,
  LoanFormPolicies,
  LoanFormSeed,
  LoanStatusFilter
} from './loans-page.types';

export const LOAN_STATUS_FILTERS: readonly LoanStatusFilter[] = [
  { label: 'Todos', value: '' },
  { label: 'En aprobación', value: 'PENDING_APPROVAL' },
  { label: 'Documentos', value: 'APPROVED_PENDING_DOCUMENTS' },
  { label: 'Listos', value: 'READY_FOR_DISBURSEMENT' },
  { label: 'Desembolsados', value: 'DISBURSED' },
  { label: 'Pagados', value: 'PAID' },
  { label: 'En mora', value: 'OVERDUE' }
];

export function minimumLoanAmount(
  product: LoanProduct | null,
  policies: LoanFormPolicies | undefined
): number {
  return product?.minimumAmount ?? policies?.minimumLoanAmount ?? 100;
}

export function maximumLoanAmount(
  product: LoanProduct | null,
  policies: LoanFormPolicies | undefined
): number {
  return product?.maximumAmount
    ?? policies?.maximumLoanAmount
    ?? 999_999_999;
}

export function createEmptyLoanForm(seed: LoanFormSeed): LoanForm {
  return {
    productId: '',
    clientId: '',
    principal: Math.max(
      seed.minimumAmount,
      Math.min(100_000, seed.maximumAmount)
    ),
    annualInterestRate: seed.defaultInterestRate ?? 24,
    interestRateReason: '',
    installmentCount: 12,
    frequency: seed.defaultFrequency ?? 'MONTHLY',
    firstPaymentDate: '',
    purpose: ''
  };
}

export function loanProductById(
  products: readonly LoanProduct[],
  productId: string
): LoanProduct | null {
  return products.find((product) => product.id === productId) ?? null;
}

export function loanFormForProduct(
  form: LoanForm,
  product: LoanProduct | null,
  operationalDate: string
): LoanForm {
  const next = { ...form, productId: product?.id ?? '' };
  if (!product) return next;

  /*
   * Al elegir producto se propone su tasa. Con rango es solo la sugerencia:
   * el campo queda editable y quien registra puede moverla dentro de los
   * límites. Sin rango es la única posible y el campo se bloquea, que es lo
   * que ocurría con todos los productos antes de existir los rangos.
   */
  next.annualInterestRate = product.annualInterestRate;
  next.interestRateReason = '';
  next.principal = Math.max(
    product.minimumAmount,
    Math.min(
      Number(form.principal) || product.minimumAmount,
      product.maximumAmount
    )
  );
  next.installmentCount = Math.max(
    product.minimumInstallments,
    Math.min(
      Number(form.installmentCount) || product.minimumInstallments,
      product.maximumInstallments
    )
  );
  if (!product.allowedFrequencies.includes(form.frequency)) {
    next.frequency = product.allowedFrequencies[0];
  }
  if (operationalDate && product.gracePeriodDays > 0) {
    const minimumDate = addLoanCalendarDays(
      operationalDate,
      product.gracePeriodDays
    );
    if (!form.firstPaymentDate || form.firstPaymentDate < minimumDate) {
      next.firstPaymentDate = minimumDate;
    }
  }
  return next;
}

export function projectLoanClientOptions(
  currentOptions: readonly LoanClientOption[],
  currentFirstPaymentDate: string,
  response: LoanClientOptionsResponse,
  append: boolean,
  gracePeriodDays: number | undefined
): LoanClientOptionsProjection {
  let firstPaymentDate = currentFirstPaymentDate
    || response.suggestedFirstPaymentDate;
  if (gracePeriodDays) {
    const minimumDate = addLoanCalendarDays(
      response.operationalDate,
      gracePeriodDays
    );
    if (firstPaymentDate < minimumDate) firstPaymentDate = minimumDate;
  }
  return {
    clientOptions: append
      ? [...currentOptions, ...response.items]
      : response.items,
    page: response.page,
    hasMore: response.hasMore,
    operationalDate: response.operationalDate,
    firstPaymentDate
  };
}

export function addLoanCalendarDays(date: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return '';
  let year = Number(match[1]);
  let month = Number(match[2]);
  let day = Number(match[3]);
  const daysInMonth = (targetYear: number, targetMonth: number): number => {
    if (targetMonth === 2) {
      const leap = targetYear % 4 === 0
        && (targetYear % 100 !== 0 || targetYear % 400 === 0);
      return leap ? 29 : 28;
    }
    return [4, 6, 9, 11].includes(targetMonth) ? 30 : 31;
  };
  for (
    let remaining = Math.max(0, Math.trunc(days));
    remaining > 0;
    remaining -= 1
  ) {
    day += 1;
    if (day > daysInMonth(year, month)) {
      day = 1;
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
  }
  return `${year.toString().padStart(4, '0')}-${month
    .toString()
    .padStart(2, '0')}-${day.toString().padStart(2, '0')}`;
}

/**
 * Lo que se pide al servidor para simular el alta, o `null` si todavía no
 * hay con qué: sin producto, capital o plazo no hay simulación.
 *
 * Si el producto admite elección o el actor puede pactar una excepción,
 * se envía la tasa capturada para que el servidor la valide.
 */
export function loanSimulationRequest(
  form: LoanForm,
  product: Pick<LoanProduct, 'id' | 'minimumInterestRate' | 'maximumInterestRate'> | null,
  canOverrideRate = false
): LoanSimulationRequest | null {
  const principal = Number(form.principal);
  const installmentCount = Number(form.installmentCount);
  if (!product || form.productId !== product.id || !Number.isFinite(principal) || principal <= 0
      || !Number.isInteger(installmentCount) || installmentCount < 1) return null;
  const rate = Number(form.annualInterestRate);
  const chooseRate = product.minimumInterestRate !== null && product.minimumInterestRate !== undefined
    && product.maximumInterestRate !== null && product.maximumInterestRate !== undefined;
  const sendRate = chooseRate || canOverrideRate;
  if (sendRate && (!Number.isFinite(rate) || form.annualInterestRate == null || rate < 0 || rate > 500)) return null;
  return {
    productId: form.productId,
    principal,
    ...(sendRate ? { annualInterestRate: rate } : {}),
    installmentCount,
    frequency: form.frequency
  };
}

export function loanCreatePayload(form: LoanForm): LoanCreatePayload {
  return { ...form };
}

export function loansAfterCreate(
  loans: readonly Loan[],
  created: Loan
): Loan[] {
  return [created, ...loans];
}

export function loanProgress(loan: Loan): number {
  return loan.totalPayable
    ? Math.min(100, loan.amountPaid / loan.totalPayable * 100)
    : 0;
}

export function allowedLoanReturnPath(
  requestedClientId: string,
  requestedReturn: string
): string {
  return requestedClientId && (
    requestedReturn === '/clientes'
    || /^\/clientes\/[0-9a-f-]{36}$/i.test(requestedReturn)
  ) ? requestedReturn : '';
}

export function loanStatusLabel(value: string): string {
  return statusLabel(value);
}

export function loanFrequencyLabel(value: string): string {
  return frequencyLabel(value);
}

export function loanBorrowerInitials(name: string): string {
  return name.split(' ').slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
}

export function loanClientInitials(client: LoanClientOption): string {
  return `${client.firstName[0] ?? ''}${client.lastName[0] ?? ''}`
    .toUpperCase();
}

export function loanApiErrorMessage(
  errorResponse: unknown,
  fallback: string
): string {
  const response = errorResponse as { error?: { message?: string } };
  return response?.error?.message ?? fallback;
}

/**
 * Estados en los que el préstamo ya entregó dinero.
 *
 * Antes de desembolsar no hay saldo que seguir ni avance que medir: la
 * tarjeta enseñaba «SALDO PENDIENTE» con el total planificado y una barra de
 * progreso clavada en cero, dos datos que no significan nada todavía y que
 * tapan lo único que importa en ese momento —en qué punto de la aprobación
 * está—.
 */
const LIVE_LOAN_STATUSES = new Set([
  'DISBURSED',
  'ACTIVE',
  'PAID',
  'DEFAULTED'
]);

/** Si el préstamo ya desembolsó y por tanto tiene saldo y avance reales. */
export function loanHasMoneyOut(status: string | null | undefined): boolean {
  return Boolean(status && LIVE_LOAN_STATUSES.has(status));
}

/**
 * Qué falta para que el préstamo avance, en una línea.
 *
 * Sustituye al saldo y al avance mientras el crédito todavía no entregó
 * dinero: dice qué se espera, que es la pregunta real en ese momento.
 */
export function pendingLoanStepLabel(
  status: string | null | undefined
): string {
  switch (status) {
    case 'DRAFT': return 'Borrador · falta enviarlo a aprobación';
    case 'PENDING_APPROVAL': return 'Esperando aprobación';
    case 'APPROVED_PENDING_DOCUMENTS': return 'Aprobado · faltan documentos';
    case 'READY_FOR_DISBURSEMENT': return 'Listo para desembolsar';
    case 'REJECTED': return 'Rechazado';
    case 'CANCELED': return 'Cancelado';
    default: return 'Sin desembolsar';
  }
}

/*
 * Formas de listar la cartera.
 *
 * Las fichas enseñan mucho de cada préstamo y pocos préstamos a la vez; la
 * tabla enseña lo contrario. Quien revisa una cartera de cientos necesita
 * comparar filas, y quien atiende a un cliente concreto necesita el detalle.
 * Ninguna de las dos sirve para las dos cosas, así que se eligen.
 */
export type LoanListView = 'CARDS' | 'TABLE' | 'COMPACT';

export const LOAN_LIST_VIEWS: readonly {
  value: LoanListView; label: string; hint: string;
}[] = [
  { value: 'CARDS', label: 'Fichas', hint: 'Ver la cartera en fichas con saldo y avance' },
  { value: 'TABLE', label: 'Tabla', hint: 'Ver la cartera en tabla comparable' },
  { value: 'COMPACT', label: 'Lista', hint: 'Ver la cartera en lista compacta' }
];

/**
 * Dónde se recuerda la vista elegida.
 *
 * Es una preferencia de quien mira, no un dato de la empresa: no viaja al
 * servidor ni se comparte entre usuarios.
 */
export const LOAN_LIST_VIEW_STORAGE_KEY = 'algocredito.loans.view';

/**
 * Interpreta la vista guardada.
 *
 * Lo que hay en el almacenamiento del navegador lo puede editar cualquiera;
 * un valor que no sea de la lista vuelve a fichas en vez de dejar la pantalla
 * sin ninguna vista dibujada.
 */
export function readLoanListView(raw: string | null | undefined): LoanListView {
  return LOAN_LIST_VIEWS.some((view) => view.value === raw)
    ? raw as LoanListView
    : 'CARDS';
}

/**
 * El importe que encabeza el préstamo, con su rótulo.
 *
 * Vive aquí y no en cada plantilla para que las tres vistas digan lo mismo:
 * antes de desembolsar es el monto solicitado, después es el saldo pendiente.
 * Repetir la condición en tres sitios acaba con una vista enseñando «saldo»
 * donde otra enseña «solicitado» para el mismo crédito.
 */
export function loanHeadlineAmount(loan: Loan): {
  label: string; amount: number; isBalance: boolean;
} {
  return loanHasMoneyOut(loan.status)
    ? { label: 'Saldo pendiente', amount: loan.balance, isBalance: true }
    : { label: 'Monto solicitado', amount: loan.principal, isBalance: false };
}

/**
 * Texto de apoyo bajo el nombre en la lista compacta.
 *
 * Un préstamo desembolsado se identifica por lo que falta cobrar; uno que
 * todavía no salió, por el paso en el que está parado.
 */
export function loanSecondaryLine(loan: Loan): string {
  return loanHasMoneyOut(loan.status)
    ? `${loan.installmentCount} cuotas · ${frequencyLabel(loan.frequency)}`
    : pendingLoanStepLabel(loan.status);
}

/** true cuando el producto deja elegir la tasa. */
export function loanProductAllowsRateChoice(product: LoanProduct | null): boolean {
  return rateRangeOf(product) !== null;
}

/** El rango del producto, o null si tiene tasa fija. */
function rateRangeOf(
  product: LoanProduct | null
): { minimo: number; maximo: number } | null {
  const minimo = product?.minimumInterestRate ?? null;
  const maximo = product?.maximumInterestRate ?? null;
  return minimo === null || maximo === null ? null : { minimo, maximo };
}

/**
 * Qué pasa con la tasa escrita respecto a lo que admite el producto.
 *
 * `OUTSIDE` no es necesariamente un error: quien tenga el permiso de
 * excepción puede pactarla, pero entonces hace falta explicar por qué. Quien
 * no lo tenga verá el aviso y el backend la rechazará igual.
 */
export type LoanRateStanding = 'PRODUCT' | 'IN_RANGE' | 'OUTSIDE';

export function loanRateStanding(
  product: LoanProduct | null,
  rate: number
): LoanRateStanding {
  if (!product) return 'PRODUCT';
  if (Math.abs(Number(rate) - product.annualInterestRate) < 0.00005) {
    return 'PRODUCT';
  }
  const rango = rateRangeOf(product);
  if (rango && Number(rate) >= rango.minimo && Number(rate) <= rango.maximo) {
    return 'IN_RANGE';
  }
  return 'OUTSIDE';
}
