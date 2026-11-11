import { UnsavedChangesService } from '../../../shared/services/unsaved-changes.service';
import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject } from 'rxjs';
import { EmployeeFormDialogComponent } from './employee-form-dialog.component';
import { EmployeesApiService } from '../data-access/employees-api.service';
import { SessionService } from '../../../core/session.service';
import { createEmptyEmployeeForm } from '../domain/employees-page.logic';
import type { Employee } from '../models/employees.models';

async function mount() {
  const create = jasmine.createSpy('createEmployee').and.returnValue(of({}));
  const update = jasmine.createSpy('updateEmployee').and.returnValue(of({}));
  TestBed.configureTestingModule({ imports: [EmployeeFormDialogComponent], providers: [
    { provide: EmployeesApiService, useValue: { createEmployee: create, updateEmployee: update } },
    { provide: SessionService, useValue: { session: () => ({ organization: { currency: 'DOP' } }),
      hasPermission: () => true, canWriteModule: () => true, moduleWriteMessage: () => '' } }
  ] });
  const fixture = TestBed.createComponent(EmployeeFormDialogComponent);
  fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges();
  return { fixture, create, update };
}
describe('formulario de empleado', () => {
  it('formatea al escribir y envía cédula sin separadores y sueldo numérico', async () => {
    const { fixture: f, create } = await mount();
    f.componentInstance.form = { ...createEmptyEmployeeForm(), firstName: 'Ana', lastName: 'Pérez',
      position: 'Cajera', hiredOn: '2026-01-15' };
    f.detectChanges(); await f.whenStable();
    const document = f.nativeElement.querySelector('[name=documentNumber]') as HTMLInputElement;
    document.value = '00112345678'; document.dispatchEvent(new Event('input', { bubbles: true }));
    const salary = f.nativeElement.querySelector('[name=baseSalary]') as HTMLInputElement;
    salary.value = '100000.25'; salary.dispatchEvent(new Event('input', { bubbles: true }));
    f.detectChanges(); await f.whenStable();
    expect(document.value).toBe('001-1234567-8');
    expect(salary.value).toBe('100,000.25');
    expect(f.componentInstance.form.baseSalary).toBe(100000.25);
    f.componentInstance.save();
    expect(create.calls.mostRecent().args[0]['documentNumber']).toBe('00112345678');
    expect(create.calls.mostRecent().args[0]['baseSalary']).toBe(100000.25);
  });
  it('el formato de cédula no elimina letras de pasaporte', async () => {
    const { fixture: f } = await mount();
    const type = f.nativeElement.querySelector('[name=documentType]') as HTMLSelectElement;
    type.value = 'PASSPORT'; type.dispatchEvent(new Event('change', { bubbles: true }));
    f.detectChanges(); await f.whenStable(); f.detectChanges();
    const input = f.nativeElement.querySelector('[name=documentNumber]') as HTMLInputElement;
    input.value = 'AB-1234567'; input.dispatchEvent(new Event('input', { bubbles: true }));
    await f.whenStable();
    expect(input.value).toBe('AB-1234567');
    expect(f.componentInstance.form.documentNumber).toBe('AB-1234567');
  });
  it('no deja franjas vacías para resumen ni borrador ausentes', async () => {
    const { fixture: f } = await mount();
    expect((f.nativeElement.querySelector('app-form-error-summary') as HTMLElement).style.display).toBe('none');
    expect((f.nativeElement.querySelector('app-draft-banner') as HTMLElement).style.display).toBe('none');
  });
  it('editar otro campo conserva la representación histórica del documento', async () => {
    const { fixture: f, update } = await mount();
    f.componentInstance.employee = {
      id: '11111111-1111-4111-8111-111111111111',
      documentType: 'CEDULA', documentNumber: '001-1234567-8'
    } as Employee;
    f.componentInstance.form = { ...createEmptyEmployeeForm(), firstName: 'Ana', lastName: 'Pérez',
      position: 'Cajera', hiredOn: '2026-01-15', documentNumber: '001-1234567-8' };
    f.componentInstance.save();
    expect(update.calls.mostRecent().args[1]['documentNumber']).toBe('001-1234567-8');
    expect(update.calls.mostRecent().args[1]['baseSalary']).toBeUndefined();
  });
  it('un fallo de API muestra el mensaje y vuelve a permitir guardar', async () => {
    const { fixture: f, create } = await mount();
    const response = new Subject();
    create.and.returnValue(response);
    // Datos válidos completos (incluido el salario base obligatorio en el alta) para que
    // la solicitud llegue realmente a la API y el error simulado del backend se procese.
    f.componentInstance.form = { ...createEmptyEmployeeForm(), firstName: 'Ana', lastName: 'Pérez',
      position: 'Cajera', hiredOn: '2026-01-15', baseSalary: 25000 };
    f.autoDetectChanges(); await f.whenStable();
    f.componentInstance.save();
    expect(create).toHaveBeenCalledTimes(1);
    response.error({ error: { message: 'Revisa los datos enviados.' } });
    await f.whenStable();
    expect(f.nativeElement.querySelector('.form-error')?.textContent).toContain('Revisa los datos enviados.');
    expect((f.nativeElement.querySelector('button[type=submit]') as HTMLButtonElement).disabled).toBeFalse();
  });
  it('el alta exige un salario base mayor que cero antes de llamar a la API', async () => {
    const { fixture: f, create } = await mount();
    const valid = { ...createEmptyEmployeeForm(), firstName: 'Ana', lastName: 'Pérez', position: 'Cajera', hiredOn: '2026-01-15' };
    for (const baseSalary of [null, 0]) {
      f.componentInstance.form = { ...valid, baseSalary };
      f.componentInstance.save();
      expect(f.componentInstance.error).toBe('Ingresa un salario base mayor que cero.');
    }
    expect(create).not.toHaveBeenCalled();
    // Componente OnPush: el envío programático se marca para revisar, como lo haría el evento del formulario.
    f.componentRef.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges(); await f.whenStable();
    expect(f.nativeElement.querySelector('.form-error')?.textContent).toContain('Ingresa un salario base mayor que cero.');
    const salary = f.nativeElement.querySelector('[name=baseSalary]') as HTMLInputElement;
    expect(salary.getAttribute('aria-invalid')).toBe('true');
    f.componentInstance.form = { ...valid, baseSalary: 18000.5 };
    f.componentInstance.save();
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.calls.mostRecent().args[0]['baseSalary']).toBe(18000.5);
  });
});


describe('accesibilidad del diálogo laboral',()=>{
 it('enfoca, contiene Tab/Shift+Tab, tramita Escape y restaura el origen',async()=>{
  const opener=document.createElement('button');document.body.appendChild(opener);opener.focus();
  try{
   const {fixture}=await mount();const dialog=fixture.nativeElement.querySelector('[role=dialog]') as HTMLElement;
   const close=dialog.querySelector('[data-dialog-close]') as HTMLButtonElement;const last=dialog.querySelector('button[type=submit]') as HTMLButtonElement;
   expect(document.activeElement).toBe(close);
   close.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true}));expect(document.activeElement).toBe(last);
   last.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));expect(document.activeElement).toBe(close);
   const closed=jasmine.createSpy();fixture.componentInstance.closed.subscribe(closed);
   close.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));await fixture.whenStable();expect(closed).toHaveBeenCalledTimes(1);
   fixture.destroy();expect(document.activeElement).toBe(opener);
  }finally{opener.remove();}
 });
 it('respeta el descarte rechazado y bloquea cierre durante guardado; errores conservan datos',async()=>{
  const {fixture,create}=await mount();const c=fixture.componentInstance;const closed=jasmine.createSpy();c.closed.subscribe(closed);
  const discard=spyOn(TestBed.inject(UnsavedChangesService),'confirmDiscard').and.resolveTo(false);
  c.form={...createEmptyEmployeeForm(),firstName:'Ana',lastName:'Pérez',position:'Gestora',hiredOn:'2026-01-15',baseSalary:25000};
  await c.requestClose();expect(closed).not.toHaveBeenCalled();expect(c.form.firstName).toBe('Ana');discard.calls.reset();
  const pending=new Subject();create.and.returnValue(pending);c.save();fixture.componentRef.injector.get(ChangeDetectorRef).markForCheck();fixture.detectChanges();
  const close=fixture.nativeElement.querySelector('[data-dialog-close]') as HTMLButtonElement;expect(close.disabled).toBeTrue();
  await c.requestClose();expect(discard).not.toHaveBeenCalled();expect(closed).not.toHaveBeenCalled();
  pending.error({error:{message:'Revisa el expediente.'}});fixture.detectChanges();expect(c.form.firstName).toBe('Ana');expect(close.disabled).toBeFalse();
  expect(fixture.nativeElement.querySelector('[role=alert]')?.textContent).toContain('Revisa el expediente.');
  discard.and.resolveTo(true);await c.requestClose();expect(closed).toHaveBeenCalledTimes(1);
 });
});
