import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { HttpErrorResponse } from '@angular/common/http';
import { ApiErrorComponent } from './api-error.component';
import { BlockedActionComponent } from './blocked-action.component';
import { WorkflowStatusComponent } from './workflow-status.component';
import { FormErrorSummaryComponent } from './form-error-summary.component';
import { ValidationFocusDirective } from './validation-focus.directive';
import { SessionService } from '../../core/session.service';
import { apiErrorMessage, presentHttpError } from '../utils/ui-error';
import { collectFormErrors, focusFirstInvalid, shouldShowSummary } from '../utils/form-validation';
import { FormsModule } from '@angular/forms';

describe('estado, bloqueos y errores', () => {
  let role = 'CUSTOM';
  let permissions: string[] = [];
  beforeEach(() => {
    role = 'CUSTOM'; permissions = [];
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: SessionService, useValue: { session: () => ({ role, isTenantOwner: role === 'OWNER' }), hasPermission: (p: string) => permissions.includes(p) } }
      ]
    });
  });

  it('el bloque de error enseña título, pendientes y acción; el permiso solo a quien administra', () => {
    const error = presentHttpError(new HttpErrorResponse({
      status: 409,
      error: { code: 'CASH_CUSTODY_CASHIERS_PENDING', message: 'x', details: { openSessions: 2, pendingDeliveries: 1 } }
    }));
    const fixture = TestBed.createComponent(ApiErrorComponent);
    fixture.componentRef.setInput('error', error);
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('No se puede cerrar la custodia');
    expect(text).toContain('2 jornadas de caja sin cerrar');
    expect(text).toContain('1 entrega de efectivo sin confirmar');
    expect(fixture.nativeElement.querySelector('a.button')?.getAttribute('href')).toBe('/caja?vista=sessions');

    const denied = presentHttpError(new HttpErrorResponse({
      status: 403, error: { code: 'PERMISSION_DENIED', message: 'No tienes permiso para realizar esta acción.', details: { permissions: ['cash.transfers.approve'] } }
    }));
    const normal = TestBed.createComponent(ApiErrorComponent);
    normal.componentRef.setInput('error', denied);
    normal.detectChanges();
    expect(normal.nativeElement.textContent).toContain('No tienes permiso');
    expect(normal.nativeElement.textContent).not.toContain('cash.transfers.approve');

    role = 'OWNER';
    const admin = TestBed.createComponent(ApiErrorComponent);
    admin.componentRef.setInput('error', denied);
    admin.detectChanges();
    expect(admin.nativeElement.textContent).toContain('Permiso requerido: cash.transfers.approve');
  });

  it('un error guardado como texto conserva su acción', () => {
    const error = presentHttpError(new HttpErrorResponse({
      status: 409, error: { code: 'CASH_DIFFERENCES_PENDING', message: 'x', details: { openDifferences: 1 } }
    }));
    const message = apiErrorMessage(error, 'x');
    const fixture = TestBed.createComponent(ApiErrorComponent);
    fixture.componentRef.setInput('error', message);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No se puede aprobar el cierre');
    expect(fixture.nativeElement.querySelector('a.button')?.textContent?.trim()).toBe('Revisar diferencias');
  });

  it('el estado del flujo muestra motivo, espera, siguiente paso y una acción bloqueada con su porqué', () => {
    const fixture = TestBed.createComponent(WorkflowStatusComponent);
    fixture.componentRef.setInput('status', 'DISPATCHED');
    fixture.componentRef.setInput('waiting', 'Confirmación de recepción de Sucursal Norte.');
    fixture.componentRef.setInput('nextStep', 'Cuando llegue, cuenta el efectivo y confirma la recepción.');
    fixture.componentRef.setInput('action', { label: 'Confirmar recepción', blockedReason: 'Solo la sucursal de destino puede confirmarla.' });
    fixture.detectChanges();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Estado');
    expect(text).toContain('Esperando');
    expect(text).toContain('Sucursal Norte');
    expect(text).toContain('Siguiente paso');
    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    expect(button.disabled).toBeTrue();
    expect(button.textContent).toContain('No disponible');
    expect(text).toContain('Solo la sucursal de destino puede confirmarla.');
  });

  it('una acción bloqueada se ve, no se pulsa y explica', () => {
    const fixture = TestBed.createComponent(BlockedActionComponent);
    fixture.componentRef.setInput('label', 'Aprobar');
    fixture.componentRef.setInput('reason', 'Esta operación fue registrada por ti y requiere aprobación por otra persona.');
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    expect(button.disabled).toBeTrue();
    expect(fixture.nativeElement.textContent).toContain('No disponible');
    expect(fixture.nativeElement.textContent).toContain('requiere aprobación por otra persona');
  });

  @Component({
    standalone: true,
    imports: [FormsModule, ValidationFocusDirective, FormErrorSummaryComponent],
    template: `
      <form #v="validationFocus" appValidationFocus (ngSubmit)="submitted = true">
        <app-form-error-summary [items]="v.errors" [root]="v.root" />
        <label>Nombre *<input name="nombre" [(ngModel)]="nombre" required><small class="field-error">El nombre es obligatorio.</small></label>
        <label>Teléfono *<input name="telefono" [(ngModel)]="telefono" required></label>
        <label>Notas<input name="notas" [(ngModel)]="notas"></label>
        <button type="submit">Guardar</button>
      </form>`
  })
  class HostComponent { nombre = ''; telefono = ''; notas = ''; submitted = false; }

  it('al enviar con errores, enfoca el primero y resume solo si hay varios', async () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const form = fixture.nativeElement.querySelector('form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    fixture.detectChanges();
    expect(document.activeElement).toBe(form.querySelector('[name="nombre"]'));
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Hay 2 campos por corregir');
    expect(text).toContain('Nombre: El nombre es obligatorio.');
    expect(text).toContain('Teléfono: Revisa este campo.');
    expect(text).not.toContain('notas');

    // Con un solo error el resumen desaparece: el campo ya lo dice.
    const nombre = form.querySelector('[name="nombre"]') as HTMLInputElement;
    nombre.value = 'Ana';
    nombre.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    form.dispatchEvent(new Event('submit', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('campos por corregir');
    expect(document.activeElement).toBe(form.querySelector('[name="telefono"]'));
  });

  it('las utilidades de validación leen etiquetas, no claves técnicas', () => {
    const root = document.createElement('div');
    root.innerHTML = '<label>Monto *<input name="amount" required aria-invalid="true"></label><label>Fecha<input name="date" value="x"></label>';
    const items = collectFormErrors(root);
    expect(items).toEqual([{ name: 'amount', label: 'Monto', message: 'Revisa este campo.' }]);
    expect(shouldShowSummary(items)).toBeFalse();
    document.body.appendChild(root);
    expect(focusFirstInvalid(root)).toBeTrue();
    expect(document.activeElement?.getAttribute('name')).toBe('amount');
    root.remove();
  });
});
