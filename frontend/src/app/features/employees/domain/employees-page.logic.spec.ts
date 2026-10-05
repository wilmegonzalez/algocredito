import {
  contractTone,
  createEmptyEmployeeForm,
  employeeFormError,
  employeePayload,
  employeeToForm,
  payrollStatusLabel
} from './employees-page.logic';
import type { Employee } from '../models/employees.models';

function buildEmployee(overrides: Partial<Employee> = {}): Employee {
  return {
    id: 'e1', employeeCode: 'EMP-2026-AAAA', userId: null, userName: null,
    firstName: 'Ana', lastName: 'Pérez', fullName: 'Ana Pérez',
    documentType: 'CEDULA', documentNumber: '001', issuingCountry: null,
    email: null, phone: null, address: null, branchId: null, branchName: null,
    department: null, position: 'Cajera', hiredOn: '2026-01-15',
    status: 'ACTIVE', terminatedOn: null, terminationReason: null,
    contractType: 'INDEFINITE', contractStartsOn: null, contractEndsOn: null,
    notes: null, createdAt: '2026-01-15T00:00:00Z',
    contractDaysRemaining: null,
    ...overrides
  };
}

describe('empleados', () => {
  it('presenta documentos con guiones sin cambiarlos en la API ni recortar pasaportes', () => {
    const form = employeeToForm(buildEmployee({ documentNumber: '00112345678' }));
    expect(form.documentNumber).toBe('001-1234567-8');
    expect(employeePayload(form, 'edit')['documentNumber']).toBe('00112345678');
    const passport = employeeToForm(buildEmployee({ documentType: 'PASSPORT', documentNumber: 'AB-1234567' }));
    expect(passport.documentNumber).toBe('AB-1234567');
    expect(employeePayload(passport, 'create')['documentNumber']).toBe('AB-1234567');
  });
  it('al editar no envía el salario', () => {
    /*
     * Mover un sueldo tiene ruta y permiso propios. Si viajara con el resto
     * de la ficha, quien solo puede editar datos de contacto cambiaría
     * sueldos sin dejar constancia en el historial.
     */
    const form = { ...createEmptyEmployeeForm(), baseSalary: 99999 };
    const edit = employeePayload(form, 'edit');
    expect('baseSalary' in edit).toBeFalse();
    expect('payFrequency' in edit).toBeFalse();
    // En el alta sí: es el sueldo con el que entra.
    const create = employeePayload(form, 'create');
    expect(create['baseSalary']).toBe(99999);
  });

  it('deja el salario vacío cuando el servidor no lo envió', () => {
    // Sin permiso salarial la ficha llega sin importes. Un cero devuelto al
    // guardar borraría el sueldo real.
    const hidden = buildEmployee({ salaryHidden: true });
    expect(employeeToForm(hidden).baseSalary).toBeNull();
    const visible = buildEmployee({ baseSalary: 45000, currency: 'DOP' });
    expect(employeeToForm(visible).baseSalary).toBe(45000);
  });

  it('exige fecha de fin en un contrato a plazo fijo', () => {
    const form = {
      ...createEmptyEmployeeForm(),
      firstName: 'Ana', lastName: 'Pérez', position: 'Cajera',
      hiredOn: '2026-01-15', contractType: 'FIXED_TERM' as const
    };
    expect(employeeFormError(form)).toContain('plazo fijo');
    expect(employeeFormError({ ...form, contractEndsOn: '2026-12-31' })).toBe('');
  });

  it('rechaza un contrato que termina antes de empezar', () => {
    const form = {
      ...createEmptyEmployeeForm(),
      firstName: 'Ana', lastName: 'Pérez', position: 'Cajera',
      hiredOn: '2026-01-15',
      contractStartsOn: '2026-06-01', contractEndsOn: '2026-03-01'
    };
    expect(employeeFormError(form)).toContain('anterior al inicio');
  });

  it('el conteo de días lo trae el servidor, no el navegador', () => {
    /*
     * La fecha del dispositivo no es autoridad: un teléfono con el reloj
     * corrido diría que un contrato vigente ya venció. La base lo calcula
     * con su fecha operativa y aquí solo se pinta.
     */
    const soon = buildEmployee({
      contractEndsOn: '2026-09-01', contractDaysRemaining: 10
    });
    expect(contractTone(soon.contractDaysRemaining)).toBe('WARNING');
    const expired = buildEmployee({
      contractEndsOn: '2026-07-01', contractDaysRemaining: -10
    });
    expect(contractTone(expired.contractDaysRemaining)).toBe('DANGER');
  });

  it('un contrato indefinido no genera aviso', () => {
    // Sin fecha no hay nada que avisar: no es un dato que falte.
    expect(buildEmployee().contractDaysRemaining).toBeNull();
    expect(contractTone(null)).toBe('NEUTRAL');
  });

  it('distingue el contrato vencido del que está por vencer', () => {
    expect(contractTone(-1)).toBe('DANGER');
    expect(contractTone(30)).toBe('WARNING');
    expect(contractTone(31)).toBe('NEUTRAL');
  });

  it('traduce los estados de nómina', () => {
    expect(payrollStatusLabel('IN_REVIEW')).toBe('En revisión');
    expect(payrollStatusLabel('CLOSED')).toBe('Cerrada');
    // Un estado desconocido se muestra tal cual antes que en blanco.
    expect(payrollStatusLabel('NUEVO')).toBe('NUEVO');
  });
});
