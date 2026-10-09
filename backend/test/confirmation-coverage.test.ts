import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const raiz = new URL('../', import.meta.url);
const frontend = (ruta: string) =>
  readFileSync(new URL(`../frontend/src/app/features/${ruta}`, raiz), 'utf8');

/*
 * Toda acción importante confirma antes de aplicarse.
 *
 * «Importante» no es «toda». Confirmar cada guardado entrena a la gente a
 * pulsar «Sí» sin leer, y entonces la confirmación deja de proteger nada.
 * Aquí están las que mueven o perdonan dinero, las irreversibles y las que
 * cambian quién puede hacer qué.
 *
 * La lista es explícita a propósito. Una heurística sobre nombres de método
 * marcaba como acción un getter de etiqueta y una previsualización, y a la vez
 * habría dejado pasar cualquier acción nueva con un nombre que no encajara.
 * Una lista se lee, se discute y se amplía a mano cuando nace una acción.
 */
const ACCIONES: ReadonlyArray<readonly [string, string, string]> = [
  ['collections/pages/late-fee-waivers.page.ts', 'confirmar', 'condona mora'],
  ['loans/components/amortization-schedule.component.ts', 'confirmWaiver', 'condona mora'],
  ['loans/pages/loan-detail.page.ts', 'submitAction', 'aprueba, desembolsa, firma o cambia condiciones'],
  ['loans/pages/loan-detail.page.ts', 'archiveDocument', 'archiva un documento del expediente'],
  ['loans/pages/loan-operations.page.ts', 'reverseDisbursement', 'revierte dinero entregado'],
  ['loans/pages/loan-operations.page.ts', 'archiveCollateral', 'archiva una garantía'],
  ['loans/pages/loan-operations.page.ts', 'archiveDocument', 'archiva un documento'],
  ['loans/pages/loan-operations.page.ts', 'archiveGuarantor', 'archiva un garante'],
  ['employees/pages/payroll-detail.page.ts', 'approve', 'autoriza el pago de la nómina'],
  ['employees/pages/payroll-detail.page.ts', 'cancel', 'anula una nómina viva'],
  ['employees/pages/employee-detail.page.ts', 'grantAdvance', 'entrega dinero por adelantado'],
  ['employees/pages/employee-detail.page.ts', 'reactivate', 'devuelve al empleado a la nómina'],
  ['employees/pages/payroll-concepts.page.ts', 'applyPreset', 'cambia el cálculo de toda la nómina'],
  ['accounting/pages/accounting.page.ts', 'submitClosePeriod', 'congela un período contable'],
  ['operations/pages/operations.page.ts', 'closeDay', 'bloquea la fecha operativa'],
  ['operations/pages/operations.page.ts', 'reopenDay', 'reabre una fecha cerrada'],
  ['operations/pages/operations.page.ts', 'decideAlert', 'resuelve una alerta operativa'],
  ['organization/pages/branches.page.ts', 'confirmAction', 'cambia la sucursal principal o su estado'],
  ['customers/pages/clients.page.ts', 'submitReview', 'rechaza, devuelve o reabre un expediente'],
  ['customers/pages/clients.page.ts', 'requestAssignment', 'traslada cartera entre personas'],
  ['collection-goals/pages/collection-goals.page.ts', 'activate', 'congela la cartera inicial de una meta'],
  ['collection-goals/pages/collection-goals.page.ts', 'confirmAction', 'cierra o anula una meta'],
  ['collection-goals/pages/collection-goals.page.ts', 'confirmAttribution', 'reasigna a quién se acredita un cobro'],
  ['documents/pages/document-center.page.ts', 'confirmRejection', 'rechaza un contrato'],
  ['profile/pages/profile.page.ts', 'confirmMfa', 'cambia cómo se entra a la cuenta']
];

/** El cuerpo de un método, desde su firma hasta el siguiente del mismo nivel. */
function cuerpoDe(fuente: string, metodo: string): string | null {
  const firma = new RegExp(`^  (?:async )?${metodo}\\s*\\(`, 'm');
  const inicio = fuente.search(firma);
  if (inicio < 0) return null;
  const resto = fuente.slice(inicio + 4);
  const siguiente = resto.search(/\n  (?:async )?\w+\s*\(/);
  return siguiente < 0 ? resto : resto.slice(0, siguiente);
}

for (const [ruta, metodo, porque] of ACCIONES) {
  test(`${metodo}() confirma antes de aplicar: ${porque}`, () => {
    const fuente = frontend(ruta);
    const cuerpo = cuerpoDe(fuente, metodo);
    assert.ok(cuerpo, `${ruta} ya no tiene ${metodo}(); actualiza la lista`);
    // `askReason` y `askReauthenticated` son la misma confirmación con motivo
    // o reautenticación dentro del diálogo.
    assert.match(
      cuerpo!, /confirmation\.ask(?:Reason|Reauthenticated)?\(/,
      `${ruta}::${metodo}() ${porque} sin pedir confirmación`
    );
  });
}

test('el diálogo de confirmación distingue lo destructivo', () => {
  const servicio = readFileSync(
    new URL('../frontend/src/app/core/confirmation.service.ts', raiz), 'utf8'
  );
  // Sin un tono aparte, anular un pago se vería igual que guardar un filtro.
  assert.match(servicio, /tone\?: 'primary' \| 'danger'/);
  assert.match(servicio, /confirmLabel/);
});

test('condonar mora confirma en sus dos puntos de entrada', () => {
  /*
   * La misma operación se alcanza desde la pantalla de condonaciones y desde
   * la tabla de amortización del préstamo. Proteger solo una deja la otra
   * abierta, que es como se cuelan las regresiones al añadir un atajo.
   */
  for (const ruta of [
    'collections/pages/late-fee-waivers.page.ts',
    'loans/components/amortization-schedule.component.ts'
  ]) {
    const fuente = frontend(ruta);
    assert.match(fuente, /waiveLateFee\(/, `${ruta} dejó de condonar`);
    assert.match(fuente, /confirmation\.ask\(/, `${ruta} condona sin confirmar`);
  }
});
