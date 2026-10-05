import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { EmployeesPage } from './employees.page';
import { EmployeesApiService } from '../data-access/employees-api.service';
import { SessionService } from '../../../core/session.service';
import type { Employee } from '../models/employees.models';

const employee: Employee = {
  id: '11111111-1111-4111-8111-111111111111', employeeCode: 'EMP-2026-0001',
  firstName: 'Ana', lastName: 'Pérez', fullName: 'Ana Pérez', position: 'Cajera',
  status: 'ACTIVE', department: 'Operaciones', hiredOn: '2026-01-15',
  documentType: 'CEDULA', documentNumber: '00112345678', issuingCountry: null,
  userId: null, userName: null, email: null, phone: null, address: null,
  branchId: null, branchName: null, terminatedOn: null, terminationReason: null,
  contractType: 'INDEFINITE', contractStartsOn: null, contractEndsOn: null,
  contractDaysRemaining: null, notes: null, createdAt: '2026-01-15T12:00:00Z',
  baseSalary: 100000, currency: 'DOP', payFrequency: 'MONTHLY'
};
const key = 'algocredito.employees.view';
let salary = true;
let edit = true;
let writable = true;
async function mount(): Promise<ComponentFixture<EmployeesPage>> {
  TestBed.configureTestingModule({ imports: [EmployeesPage], providers: [
    provideRouter([]),
    { provide: EmployeesApiService, useValue: { employees: () => of({ items: [employee], pagination: { total: 1, totalPages: 1 } }) } },
    { provide: SessionService, useValue: {
      session: () => ({ organization: { currency: 'DOP' } }),
      hasRolePermission: (p: string) => p === 'employees.edit' && edit,
      hasPermission: (p: string) => p === 'employees.salary.view' ? salary : edit && writable,
      canWriteModule: () => writable, moduleWriteMessage: () => writable ? '' : 'Solo consulta'
    } }
  ] });
  const fixture = TestBed.createComponent(EmployeesPage);
  fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
  return fixture;
}
describe('listado de empleados', () => {
  beforeEach(() => { localStorage.removeItem(key); salary = true; edit = true; writable = true; });
  afterEach(() => localStorage.removeItem(key));
  for (const [name, selector] of [['Tabla', '.data-table'], ['Tarjetas', '.collection-grid'], ['Lista', '.collection-list']]) {
    it(`${name}: conserva empleado, salario y acciones de ficha/edición`, async () => {
      const f = await mount();
      const root = f.nativeElement as HTMLElement;
      const button = Array.from(root.querySelectorAll<HTMLButtonElement>('app-collection-view button'))
        .find(b => b.textContent?.includes(name))!;
      button.click(); f.detectChanges(); await f.whenStable(); f.detectChanges();
      const view: HTMLElement = f.nativeElement.querySelector(selector);
      expect(view.textContent).toContain('Ana Pérez');
      expect(view.textContent).toContain('100,000.00');
      expect(view.querySelector('a.button')?.textContent).toContain('Ver ficha');
      expect(view.querySelector('[aria-label="Editar a Ana Pérez"]')).not.toBeNull();
      expect(view.textContent).not.toContain('2026-01-15');
    });
  }
  it('recupera la preferencia y cambia sin volver a pedir el listado', async () => {
    localStorage.setItem(key, 'CARDS');
    const f = await mount();
    expect(f.componentInstance.listView).toBe('CARDS');
    f.componentInstance.setListView('LIST');
    expect(localStorage.getItem(key)).toBe('LIST');
  });
  it('un valor de preferencia desconocido conserva tabla', async () => {
    localStorage.setItem(key, 'UNKNOWN');
    expect((await mount()).componentInstance.listView).toBe('TABLE');
  });
  it('sin permisos no revela salarios ni ofrece edición en ninguna vista', async () => {
    salary = false; edit = false;
    const f = await mount();
    for (const view of ['TABLE', 'CARDS', 'LIST'] as const) {
      f.componentInstance.setListView(view); f.detectChanges();
      expect(f.nativeElement.textContent).not.toContain('100,000');
      expect(f.nativeElement.querySelector('[aria-label="Editar a Ana Pérez"]')).toBeNull();
    }
  });
  it('el acceso de consulta deshabilita editar y no abre el formulario', async () => {
    writable = false;
    const f = await mount();
    const button = f.nativeElement.querySelector('[aria-label="Editar a Ana Pérez"]') as HTMLButtonElement;
    expect(button.disabled).toBeTrue();
    f.componentInstance.openEdit(employee);
    expect(f.componentInstance.showForm).toBeFalse();
  });
});
