export type PaymentFrequency = 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY';

export interface ScheduleInput {
  principal: number;
  annualRate: number;
  installments: number;
  frequency: PaymentFrequency;
  firstPaymentDate: string;
  calculationMethod?: 'FRENCH_AMORTIZATION' | 'FLAT_INTEREST';
  chargesAmount?: number;
}

export interface ScheduleItem {
  installmentNumber: number;
  dueDate: string;
  principalAmount: number;
  interestAmount: number;
  totalAmount: number;
  balanceAfter: number;
}

import { addCalendarPeriod, parseIsoDate } from '../../shared/date-time.js';
import { roundMoney, moneyToMinor, minorToMoneyNumber } from '../../shared/money.js';

const periodsPerYear: Record<PaymentFrequency, number> = {
  WEEKLY: 52,
  BIWEEKLY: 26,
  MONTHLY: 12
};

export function scheduledPayment(
  principal: number,
  annualRate: number,
  installments: number,
  frequency: PaymentFrequency
): number {
  const rate = annualRate / 100 / periodsPerYear[frequency];
  const payment = rate === 0
    ? principal / installments
    : principal * (rate * (1 + rate) ** installments)
    / ((1 + rate) ** installments - 1);
  return roundMoney(payment);
}

export function reducedTermInstallments(
  principal: number,
  annualRate: number,
  frequency: PaymentFrequency,
  targetPayment: number,
  maximumInstallments: number,
  calculationMethod: ScheduleInput['calculationMethod'] = 'FRENCH_AMORTIZATION'
): number {
  if (principal <= 0) return 0;
  for (let installments = 1; installments <= maximumInstallments; installments += 1) {
    const payment = calculationMethod === 'FLAT_INTEREST'
      ? generateSchedule({ principal, annualRate, installments, frequency,
        firstPaymentDate: '2000-01-01', calculationMethod })[0]!.totalAmount
      : scheduledPayment(principal, annualRate, installments, frequency);
    if (payment <= targetPayment + 0.01) {
      return installments;
    }
  }
  return maximumInstallments;
}

export function generateSchedule(input: ScheduleInput): ScheduleItem[] {
  if (input.calculationMethod === 'FLAT_INTEREST') {
    const periods = periodsPerYear[input.frequency];
    const totalInterest = roundMoney(
      input.principal * (input.annualRate / 100) * (input.installments / periods)
    );
    const principalPerPeriod = roundMoney(input.principal / input.installments);
    const interestPerPeriod = roundMoney(totalInterest / input.installments);
    let remainingPrincipal = moneyToMinor(input.principal);
    let remainingInterest = moneyToMinor(totalInterest);
    const principalPerPeriodMinor = moneyToMinor(principalPerPeriod);
    const interestPerPeriodMinor = moneyToMinor(interestPerPeriod);
    let date = parseIsoDate(input.firstPaymentDate, 'firstPaymentDate');
    return Array.from({ length: input.installments }, (_, position) => {
      const isLast = position === input.installments - 1;
      // El redondeo por período nunca puede emitir deuda ya amortizada.
      const principalMinor = isLast || principalPerPeriodMinor > remainingPrincipal
        ? remainingPrincipal : principalPerPeriodMinor;
      const interestMinor = isLast || interestPerPeriodMinor > remainingInterest
        ? remainingInterest : interestPerPeriodMinor;
      const principalAmount = minorToMoneyNumber(principalMinor);
      const interestAmount = minorToMoneyNumber(interestMinor);
      remainingPrincipal -= principalMinor;
      remainingInterest -= interestMinor;
      const item = {
        installmentNumber: position + 1,
        dueDate: date,
        principalAmount,
        interestAmount,
        totalAmount: roundMoney(
          principalAmount + interestAmount
          + (position === 0 ? input.chargesAmount ?? 0 : 0)
        ),
        balanceAfter: minorToMoneyNumber(remainingPrincipal)
      };
      date = addCalendarPeriod(date, input.frequency);
      return item;
    });
  }
  const rate = input.annualRate / 100 / periodsPerYear[input.frequency];
  /*
   * La cuota entra sin redondear en la recurrencia.
   *
   * Redondeada, el capital de cada período salía de restar dos cifras ya
   * redondeadas —`cuotaRedondeada - interesRedondeado`— y cada resta se
   * quedaba con hasta medio centavo que no le correspondía. Sobre un plazo
   * largo eso se acumula: en un préstamo de RD$500 al 120% a 96 meses el
   * saldo llegaba a cero en la cuota 84, y las doce restantes seguían
   * emitiendo capital que ya no existía. Sumaban RD$243,69 de capital de más
   * sobre un principal de RD$500, un 48,7%.
   *
   * `scheduledPayment` sigue redondeando porque es lo que se le muestra al
   * cliente como cuota. Lo que no puede redondearse es el valor que alimenta
   * el cálculo del siguiente período.
   */
  const exactPayment = rate === 0
    ? input.principal / input.installments
    : input.principal * (rate * (1 + rate) ** input.installments)
      / ((1 + rate) ** input.installments - 1);

  let balance = input.principal;
  let date = parseIsoDate(input.firstPaymentDate, 'firstPaymentDate');
  const result: ScheduleItem[] = [];

  for (let index = 1; index <= input.installments; index += 1) {
    const exactInterest = balance * rate;
    const interestAmount = roundMoney(exactInterest);
    const isLast = index === input.installments;
    /*
     * El capital nunca puede pasar del saldo vivo. Sin este tope, un
     * redondeo al alza amortiza deuda inexistente, y `Math.max(0, …)` sobre
     * el saldo lo escondía en lugar de impedirlo.
     */
    const principalAmount = isLast
      ? roundMoney(balance)
      : Math.min(
          roundMoney(Math.max(0, exactPayment - exactInterest)),
          roundMoney(balance)
        );
    const totalAmount = roundMoney(
      principalAmount + interestAmount
      + (index === 1 ? input.chargesAmount ?? 0 : 0)
    );
    balance = roundMoney(Math.max(0, balance - principalAmount));
    result.push({
      installmentNumber: index,
      dueDate: date,
      principalAmount,
      interestAmount,
      totalAmount,
      balanceAfter: balance
    });
    date = addCalendarPeriod(date, input.frequency);
  }

  return result;
}

/**
 * Los cargos de un producto solo se cobran con la primera cuota (122). Un
 * cargo con otro modo de cobro (retenido del desembolso, capitalizado) no
 * está modelado: si llegó a un producto por una vía distinta del alta, el
 * préstamo no se crea ni se desembolsa con él. Fail closed.
 */
export function assertSupportedCharges(
  charges: unknown
): asserts charges is Array<{ name?: string; description?: string; kind?: string; value?: number; amount?: number; collection?: string }> {
  const list = Array.isArray(charges) ? charges : [];
  for (const charge of list as Array<{ collection?: string; name?: string; description?: string }>) {
    if (charge.collection && charge.collection !== 'FIRST_INSTALLMENT') {
      const error = new Error(
        `LOAN_CHARGE_COLLECTION_UNSUPPORTED: ${charge.name ?? charge.description ?? 'cargo'} (${charge.collection})`
      ) as Error & { status: number; code: string };
      error.status = 422;
      error.code = 'LOAN_CHARGE_COLLECTION_UNSUPPORTED';
      error.message = 'Un cargo del producto usa un modo de cobro no soportado (retenido del desembolso o '
        + 'capitalizado). Solo se cobran cargos con la primera cuota.';
      throw error;
    }
  }
}
