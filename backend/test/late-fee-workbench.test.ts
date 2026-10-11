import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const leer = (rel: string) => fs.readFileSync(path.join(raiz, rel), 'utf8');
const banco = leer('src/modules/collections/late-fee-workbench.service.ts');
const rutas = leer('src/modules/collections/collections.routes.ts');
const detalle = leer('src/modules/loans/loans.service.ts');

/*
 * La mora sale de un solo motor.
 *
 * Cada pantalla que volviera a implementar la fórmula produciría una cifra
 * distinta, que es exactamente el fallo que originó este trabajo: la ficha
 * decía «MORA RD$ 1,531.32» —el saldo vencido— y la tabla de amortización
 * decía RD$ 4.53 en la misma pantalla.
 */
test('el banco de condonaciones usa el motor de mora, no su propia fórmula', () => {
  // Lectura por lotes del motor: una consulta para todos los préstamos, que
  // por dentro anota con `annotateLateFees`. Una consulta por préstamo
  // costaba 14 s con 24.000 préstamos vencidos.
  assert.match(banco, /annotatedInstallmentsByLoan/);
  assert.doesNotMatch(banco, /settledLateFeeByInstallment\(/);
  const lotes = leer('src/modules/loans/late-fee.repository.ts');
  assert.match(lotes, /export async function annotatedInstallmentsByLoan[\s\S]*annotateLateFees\(/);
  // Ninguna aritmética de mora propia: ni tasa, ni días, ni prorrateo.
  assert.doesNotMatch(banco, /lateFeePercent|365|dayCount/);
});

test('la lectura por lotes agrega pagos y condonaciones una vez por cuota', () => {
  const lotes = leer('src/modules/loans/late-fee.repository.ts').split(
    'export async function annotatedInstallmentsByLoan'
  )[1]?.split('export async function outstandingLateFeesByLoan')[0] ?? '';
  assert.match(lotes, /WITH selected_installments AS/);
  assert.match(lotes, /GROUP BY allocation\.tenant_id, allocation\.installment_id/);
  assert.match(lotes, /GROUP BY item\.tenant_id, item\.installment_id/);
  assert.match(lotes, /payment\.status = 'CONFIRMED'/);
  assert.match(lotes, /jsonb_agg\(jsonb_build_object\([\s\S]*ORDER BY payment\.operational_date, allocation\.created_at\)/);
  assert.doesNotMatch(lotes, /schedulePaymentsJsonSql\('installment'\)/);
});

test('el detalle del préstamo expone la mora por cuota con el mismo motor', () => {
  assert.match(detalle, /annotateLateFees/);
  /*
   * La conversión a pesos vive en el repositorio, no aquí: los centavos son
   * `bigint` y salir con ellos rompe la respuesta entera. El detalle usa esa
   * función en vez de quitar los campos a mano.
   */
  assert.match(detalle, /withPublicLateFee/);
  assert.match(
    leer('src/modules/loans/late-fee.repository.ts'), /lateFeeOutstanding/
  );
});

test('ver la mora y perdonarla son permisos distintos', () => {
  assert.match(
    rutas,
    /'\/collections\/late-fees',\s*\n?\s*allowPermission\('collections\.view'\)/
  );
  assert.match(
    rutas,
    /late-fee-waivers',\s*\n?\s*allowPermission\('collections\.late-fee\.waive'\)/
  );
});

test('el listado respeta el alcance de cartera asignada', () => {
  assert.match(banco, /assignedPortfolioOnly/);
  assert.match(banco, /loan\.assigned_to = \$3/);
});

test('el historial conserva la mora que había al condonar', () => {
  // Sin ese dato no se puede saber si la condonación fue total o parcial:
  // la mora sigue corriendo mientras la cuota siga vencida.
  assert.match(banco, /accrued_at_waiver.*AS "accruedAtWaiver"/);
});

test('el banco solo mira préstamos vivos con algo vencido', () => {
  assert.match(banco, /status::text IN \('DISBURSED', 'ACTIVE'\)/);
  assert.match(banco, /cuota\.due_date < \$5::date/);
});

/*
 * La amortización descuenta lo condonado.
 *
 * Mostraba solo la mora causada, así que una mora ya perdonada desde el banco
 * de condonaciones seguía leyéndose como deuda y la tabla ofrecía «Condonar»
 * otra vez sobre lo mismo.
 */
test('la amortización expone la mora neta, no solo la causada', () => {
  const amortizacion = leer('src/modules/loans/loan-amortization.service.ts');
  assert.match(amortizacion, /settledLateFeeByInstallment/);
  assert.match(amortizacion, /lateFeeWaived/);
  assert.match(amortizacion, /lateFeeOutstanding/);
  // Lo pendiente nunca puede salir negativo.
  assert.match(amortizacion, /lateFeeAccrued - liquidado\.paidMinor - liquidado\.waivedMinor > 0n/);
});

test('la tabla decide el botón por la mora pendiente, no por la causada', () => {
  const base = '../frontend/src/app/features/loans/components/';
  const componente = leer(`${base}amortization-schedule.component.ts`);
  const plantilla = leer(`${base}amortization-schedule.component.html`);
  // Lee lo que calculó el backend en vez de restar por su cuenta: el campo
  // es obligatorio en la respuesta, así que no hay respaldo que reste
  // `lateFeeAccrued - paidLateFee` en la pantalla.
  assert.match(componente, /Number\(item\.lateFeeOutstanding\)/);
  assert.doesNotMatch(componente, /lateFeeAccrued\s*\)\s*-\s*Number\(item\.paidLateFee/);
  assert.match(plantilla, /outstandingLateFee\(item\) > 0/);
  // Y explica por qué el botón no está.
  assert.match(plantilla, /Condonada/);
});
