import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const service = read('src/modules/loans/loans.service.ts');
const routes = read('src/modules/loans/loans.routes.ts');
const schemas = read('src/modules/loans/loans.schemas.ts');

test('loan simulation is tenant scoped and uses official product terms', () => {
  assert.match(service, /WHERE tenant_id = \$1 AND id = \$2 AND is_active = true/);
  /*
   * La tasa nunca entra directa desde la petición.
   *
   * Antes se copiaba siempre la del producto, y esta prueba lo exigía
   * literalmente. Desde la 087 el producto puede declarar un rango y la tasa
   * puede pactarse dentro de él, así que la garantía cambia de forma pero no
   * de fondo: lo que llega del cliente pasa por `resolveInterestRate`, que la
   * contrasta contra el producto y contra el permiso de excepción. Lo que no
   * puede volver a ocurrir es que `data.annualInterestRate` alimente el
   * cálculo sin ese filtro.
   */
  assert.doesNotMatch(service, /annualRate: data\.annualInterestRate/);
  assert.doesNotMatch(service, /annualRate: Number\(data\.annualInterestRate\)/);
  assert.match(service, /annualRate: rateResolution\.rate/);
  assert.match(service, /resolveInterestRate\(\{/);
  assert.match(service, /requested: data\.annualInterestRate/);
  // El permiso es lo único que abre la puerta a salirse del producto.
  assert.match(
    service,
    /canOverride: hasPermission\(auth, 'loans\.interest-rate\.override'\)/
  );
  assert.match(service, /calculationMethod: product\.calculationMethod/);
  assert.match(service, /generateSchedule\(\{/);
  assert.match(service, /policy\.minimumLoanAmount/);
  assert.match(service, /policy\.maximumLoanAmount/);
});

test('loan simulation exposes only validated inputs and backend permissions', () => {
  assert.match(schemas, /export const loanSimulationSchema/);
  for (const field of ['productId', 'principal', 'installmentCount', 'frequency']) {
    assert.match(schemas, new RegExp(`${field}:`));
  }
  assert.match(routes, /'\/loans\/simulate'/);
  assert.match(routes, /allowAnyPermission\('loans\.view', 'loans\.create'\)/);
  assert.match(routes, /allowPermission\('loan-products\.view'\)/);
});
