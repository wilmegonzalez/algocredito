import assert from 'node:assert/strict';
import test from 'node:test';
import { generateSchedule } from '../src/modules/loans/amortization.service.js';
import { moneyToMinor } from '../src/shared/money.js';

const centavos = (valor: number) => moneyToMinor(valor);

/**
 * Invariantes del cuadro de amortización, sobre todas las combinaciones.
 *
 * Existen por un fallo concreto: la cuota entraba **redondeada** en la
 * recurrencia, y el capital de cada período salía de restar dos cifras ya
 * redondeadas. Cada resta se quedaba medio centavo de más, y sobre plazos
 * largos eso se acumulaba hasta agotar el saldo antes de tiempo. A partir de
 * ahí las cuotas restantes seguían emitiendo capital inexistente: en un
 * préstamo de RD$500 al 120% a 96 meses, RD$243,69 de capital de más sobre
 * RD$500 de principal.
 *
 * Se prueba por barrido y no con casos sueltos porque el fallo no aparecía en
 * ninguno de los valores típicos: hacían falta plazo largo y tasa alta a la
 * vez.
 */
const PRINCIPALES = [500, 1000, 3333.33, 10000, 100000, 999999.99];
const TASAS = [0, 12, 24, 36, 60, 90, 120, 240];
const PLAZOS = [1, 2, 3, 6, 12, 24, 36, 60, 96, 120];
const FRECUENCIAS = ['WEEKLY', 'BIWEEKLY', 'MONTHLY'] as const;
const METODOS = ['FRENCH_AMORTIZATION', 'FLAT_INTEREST'] as const;

function cadaCuadro(
  comprobar: (
    cuadro: ReturnType<typeof generateSchedule>,
    etiqueta: string,
    principal: number
  ) => void
): void {
  for (const calculationMethod of METODOS) {
    for (const principal of PRINCIPALES) {
      for (const annualRate of TASAS) {
        for (const installments of PLAZOS) {
          for (const frequency of FRECUENCIAS) {
            comprobar(
              generateSchedule({
                principal, annualRate, installments, frequency,
                firstPaymentDate: '2026-09-15', calculationMethod
              }),
              `${calculationMethod} P=${principal} r=${annualRate}% `
                + `n=${installments} ${frequency}`,
              principal
            );
          }
        }
      }
    }
  }
}

test('el capital de las cuotas suma exactamente el principal', () => {
  cadaCuadro((cuadro, etiqueta, principal) => {
    const suma = cuadro.reduce(
      (total, cuota) => total + centavos(cuota.principalAmount), 0n
    );
    assert.equal(
      suma, centavos(principal),
      `${etiqueta}: amortiza ${Number(suma) / 100} sobre un principal de ${principal}`
    );
  });
});

test('cada cuota cuadra: total = capital + interés', () => {
  cadaCuadro((cuadro, etiqueta) => {
    for (const cuota of cuadro) {
      assert.equal(
        centavos(cuota.totalAmount),
        centavos(cuota.principalAmount) + centavos(cuota.interestAmount),
        `${etiqueta}, cuota ${cuota.installmentNumber}`
      );
    }
  });
});

test('el saldo termina en cero y nunca sube', () => {
  cadaCuadro((cuadro, etiqueta) => {
    assert.equal(
      centavos(cuadro[cuadro.length - 1]!.balanceAfter), 0n,
      `${etiqueta}: queda saldo al final`
    );
    for (let i = 1; i < cuadro.length; i += 1) {
      assert.ok(
        centavos(cuadro[i]!.balanceAfter) <= centavos(cuadro[i - 1]!.balanceAfter),
        `${etiqueta}: el saldo sube en la cuota ${i + 1}`
      );
    }
  });
});

test('ningún importe es negativo', () => {
  cadaCuadro((cuadro, etiqueta) => {
    for (const cuota of cuadro) {
      assert.ok(
        cuota.principalAmount >= 0 && cuota.interestAmount >= 0
          && cuota.totalAmount >= 0 && cuota.balanceAfter >= 0,
        `${etiqueta}, cuota ${cuota.installmentNumber}`
      );
    }
  });
});

test('el capital nunca supera el saldo vivo de ese momento', () => {
  // Es la garantía directa contra el fallo: amortizar más de lo que se debe.
  cadaCuadro((cuadro, etiqueta, principal) => {
    let saldo = centavos(principal);
    for (const cuota of cuadro) {
      assert.ok(
        centavos(cuota.principalAmount) <= saldo,
        `${etiqueta}, cuota ${cuota.installmentNumber}: amortiza `
          + `${cuota.principalAmount} con un saldo de ${Number(saldo) / 100}`
      );
      saldo -= centavos(cuota.principalAmount);
    }
  });
});

test('sin tasa no hay interés', () => {
  for (const frequency of FRECUENCIAS) {
    const cuadro = generateSchedule({
      principal: 12000, annualRate: 0, installments: 12, frequency,
      firstPaymentDate: '2026-09-15', calculationMethod: 'FRENCH_AMORTIZATION'
    });
    const interes = cuadro.reduce(
      (total, cuota) => total + centavos(cuota.interestAmount), 0n
    );
    assert.equal(interes, 0n, `${frequency}: cobra interés con tasa cero`);
  }
});
