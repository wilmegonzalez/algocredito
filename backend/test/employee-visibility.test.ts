import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SALARY_FIELDS,
  listWithSalaryVisibility,
  withSalaryVisibility
} from '../src/modules/employees/employee-visibility.js';
import { PERMISSION_CATALOG, PERMISSION_DEPENDENCIES } from '../src/core/security/permissions.js';

/**
 * El sueldo se omite, no se enmascara.
 *
 * Enmascararlo en la pantalla dejaría el importe viajando en la respuesta, a
 * un clic de las herramientas del navegador. Estas comprobaciones fijan que
 * los campos **no salen del servidor**.
 */

const employee = {
  id: 'e1',
  firstName: 'Ana',
  lastName: 'Pérez',
  position: 'Cajera',
  baseSalary: 45000,
  currency: 'DOP',
  payFrequency: 'MONTHLY',
  bankName: 'Banco Popular',
  bankAccountType: 'SAVINGS',
  bankAccountNumber: '1234567890'
};

test('sin permiso de salario los campos no viajan en la respuesta', () => {
  const visible = withSalaryVisibility(employee, false) as Record<string, unknown>;
  for (const field of SALARY_FIELDS) {
    assert.equal(field in visible, false, `${field} no puede salir del servidor`);
  }
  assert.equal(visible['firstName'], 'Ana');
  assert.equal(visible['position'], 'Cajera');
});

test('la respuesta avisa de que falta información, no finge que no existe', () => {
  // Sin la marca, la pantalla no distingue «no tiene sueldo registrado» de
  // «no puedes verlo», y acabaría enseñando cero pesos.
  const hidden = withSalaryVisibility(employee, false);
  assert.equal(hidden.salaryHidden, true);
  const full = withSalaryVisibility(employee, true);
  assert.equal('salaryHidden' in full, false);
  assert.equal(full.baseSalary, 45000);
});

test('la frecuencia de pago también se reserva', () => {
  // Junto con el cargo revela el orden de magnitud del sueldo.
  const visible = withSalaryVisibility(employee, false) as Record<string, unknown>;
  assert.equal('payFrequency' in visible, false);
});

test('la decisión es la misma en una lista completa', () => {
  const rows = listWithSalaryVisibility([employee, employee], false);
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal('baseSalary' in row, false);
    assert.equal(row.salaryHidden, true);
  }
});

test('las tres familias de permiso existen y están separadas', () => {
  /*
   * Quien administra el expediente no tiene por qué ver sueldos, y quien
   * prepara la nómina no tiene por qué aprobarla. Un solo permiso de
   * «empleados» obligaría a dar las tres cosas juntas.
   */
  const keys = PERMISSION_CATALOG
    .flatMap((group) => group.permissions.map((permission) => permission.key));
  for (const key of [
    'employees.view', 'employees.salary.view', 'payroll.view',
    'payroll.approve', 'payroll.cancel'
  ]) {
    assert.ok(keys.includes(key as never), `falta el permiso ${key}`);
  }
  // Ver el sueldo exige ver al empleado; cambiarlo exige poder verlo.
  assert.deepEqual(
    PERMISSION_DEPENDENCIES['employees.salary.view'],
    ['employees.view']
  );
  assert.deepEqual(
    PERMISSION_DEPENDENCIES['employees.salary.manage'],
    ['employees.salary.view']
  );
  // Preparar la nómina exige poder ver sueldos: no se calcula a ciegas.
  assert.ok(
    PERMISSION_DEPENDENCIES['payroll.manage']?.includes('employees.salary.view')
  );
});

test('aprobar y anular no dependen de poder calcular', () => {
  // Separación de funciones: quien prepara la nómina no debería ser quien la
  // aprueba, así que aprobar no puede arrastrar el permiso de calcular.
  assert.equal(
    PERMISSION_DEPENDENCIES['payroll.approve']?.includes('payroll.manage'),
    false
  );
  assert.equal(
    PERMISSION_DEPENDENCIES['payroll.cancel']?.includes('payroll.manage'),
    false
  );
});
