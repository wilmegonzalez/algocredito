import assert from 'node:assert/strict';
import test from 'node:test';
import { employeeCreateSchema, employeeUpdateSchema } from '../src/modules/employees/employees.schemas.js';

const record = { firstName: 'Ana', lastName: 'Pérez', position: 'Cajera', hiredOn: '2026-01-15' };

test('editar el expediente no exige ni permite modificar remuneración', () => {
  assert.equal(employeeUpdateSchema.parse(record).firstName, 'Ana');
  for (const field of ['baseSalary', 'currency', 'payFrequency']) {
    assert.equal(employeeUpdateSchema.safeParse({ ...record, [field]: field === 'baseSalary' ? 100000 : field === 'currency' ? 'DOP' : 'MONTHLY' }).success, false);
  }
});

test('el alta sigue exigiendo un salario válido y la edición valida el contrato', () => {
  assert.equal(employeeCreateSchema.safeParse(record).success, false);
  assert.equal(employeeCreateSchema.safeParse({ ...record, baseSalary: 45000 }).success, true);
  assert.equal(employeeUpdateSchema.safeParse({ ...record, contractType: 'FIXED_TERM' }).success, false);
  assert.equal(employeeUpdateSchema.safeParse({ ...record, contractType: 'FIXED_TERM', contractEndsOn: '2027-01-15' }).success, true);
});
