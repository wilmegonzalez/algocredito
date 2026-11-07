import { SensitiveBrowserStateService } from '../../core/sensitive-browser-state.service';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { IdempotencyKeysService } from './idempotency-keys.service';
import { UnsavedChangesService } from './unsaved-changes.service';
import { UnsavedChangesDirective } from '../ui/unsaved-changes.directive';
import { FormDraftSession } from './form-draft';
import { DraftStorageService } from './draft-storage.service';
import { SessionService } from '../../core/session.service';
import { ConfirmationService } from '../../core/confirmation.service';
import { LoansApiService } from '../../features/loans/data-access/loans-api.service';
import { ConfirmationOutletComponent } from '../ui/confirmation-outlet.component';
import { DraftBannerComponent } from '../ui/draft-banner.component';

describe('captura: borradores, cambios sin guardar y acciones finales', () => {
  let ask: jasmine.Spy;
  beforeEach(() => {
    ask = jasmine.createSpy('ask').and.resolveTo(true);
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(), provideHttpClientTesting(),
        { provide: ConfirmationService, useValue: { ask } },
        { provide: SessionService, useValue: { session: () => ({ organization: { id: 't1' }, user: { id: 'u1' } }) } }
      ]
    });
    localStorage.clear();
    TestBed.inject(SensitiveBrowserStateService).activate({tenantId:'t1',userId:'u1',sessionId:'session1',expiresAt:'2099-01-01T00:00:00Z'});
  });

  it('una acción final reintentada tras perder la conexión lleva la misma clave; confirmada, la siguiente es otra', () => {
    const keys = TestBed.inject(IdempotencyKeysService);
    const first = keys.keyFor('disburse:l1');
    expect(keys.keyFor('disburse:l1')).toBe(first);
    expect(keys.keyFor('disburse:l2')).not.toBe(first);
    keys.release('disburse:l1');
    expect(keys.keyFor('disburse:l1')).not.toBe(first);
  });

  it('el desembolso manda la clave que se le da, así el servidor no lo hace dos veces', () => {
    const api = TestBed.inject(LoansApiService);
    const http = TestBed.inject(HttpTestingController);
    const keys = TestBed.inject(IdempotencyKeysService);
    const key = keys.keyFor('disburse:l1');
    api.disburseLoan('l1', 'ok', { idempotencyKey: key }).subscribe({ error: () => undefined });
    const failed = http.expectOne((request) => request.url.endsWith('/loans/l1/disburse'));
    expect(failed.request.headers.get('Idempotency-Key')).toBe(key);
    // La conexión se cae: el servidor pudo haberlo hecho o no.
    failed.error(new ProgressEvent('error'), { status: 0 });
    // Reintento: la misma clave, no una nueva.
    api.disburseLoan('l1', 'ok', { idempotencyKey: keys.keyFor('disburse:l1') }).subscribe();
    const retried = http.expectOne((request) => request.url.endsWith('/loans/l1/disburse'));
    expect(retried.request.headers.get('Idempotency-Key')).toBe(key);
    retried.flush({});
    http.verify();
  });

  it('un borrador se recupera al reabrir durante la sesión y desaparece al confirmar', () => {
    const storage = TestBed.inject(DraftStorageService);
    const first = new FormDraftSession<Record<string, unknown>>(storage, 'loan');
    const model = first.open({ productId: '', clientId: '', principal: 0, purpose: '' });
    expect(first.recoveredAge).toBe('');
    first.save({ ...model, clientId: 'c1', principal: 5000, purpose: 'Equipo' });

    // Reabrir el formulario en el mismo documento/sesión, sin recargar.
    const second = new FormDraftSession<Record<string, unknown>>(storage, 'loan');
    const restored = second.open({ productId: '', clientId: '', principal: 0, purpose: '' });
    expect(restored['clientId']).toBe('c1');
    expect(restored['principal']).toBe(5000);
    expect(second.recoveredAge).toContain('hace');

    second.completed();
    const third = new FormDraftSession<Record<string, unknown>>(storage, 'loan');
    expect(third.open({ productId: '', clientId: '', principal: 0, purpose: '' })['clientId']).toBe('');
    expect(third.recoveredAge).toBe('');
  });

  it('empezar de cero descarta el borrador y un formulario casi vacío no se guarda', () => {
    const storage = TestBed.inject(DraftStorageService);
    const session = new FormDraftSession<Record<string, unknown>>(storage, 'employee');
    session.open({ firstName: '', lastName: '' });
    session.save({ firstName: 'A', lastName: '' });
    expect(new FormDraftSession<Record<string, unknown>>(storage, 'employee').open({ firstName: '', lastName: '' })['firstName']).toBe('');
    session.save({ firstName: 'Ana', lastName: 'Reyes' });
    session.discard();
    expect(new FormDraftSession<Record<string, unknown>>(storage, 'employee').open({ firstName: '', lastName: '' })['firstName']).toBe('');
  });

  @Component({
    standalone: true,
    imports: [FormsModule, UnsavedChangesDirective],
    template: `<form appUnsavedChanges><input name="nombre" [(ngModel)]="nombre"></form>`
  })
  class HostComponent { nombre = ''; }

  it('sin cambios no se pregunta; con cambios sí, y guardar los limpia', async () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const registry = TestBed.inject(UnsavedChangesService);
    expect(await registry.confirmDiscard()).toBeTrue();
    expect(ask).not.toHaveBeenCalled();

    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    input.value = 'Ana';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(registry.hasUnsavedChanges()).toBeTrue();

    ask.and.resolveTo(false);
    expect(await registry.confirmDiscard('los datos')).toBeFalse();
    expect(ask).toHaveBeenCalledWith(jasmine.objectContaining({
      title: 'Tienes cambios sin guardar.',
      confirmLabel: 'Salir sin guardar',
      cancelLabel: 'Continuar editando'
    }));

    registry.markAllSaved();
    expect(registry.hasUnsavedChanges()).toBeFalse();
    fixture.destroy();
    expect(registry.hasUnsavedChanges()).toBeFalse();
  });

  it('la confirmación enseña el resumen de impacto y el aviso de borrador es legible en móvil', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({});
    const confirmation = TestBed.inject(ConfirmationService);
    const outlet = TestBed.createComponent(ConfirmationOutletComponent);
    void confirmation.ask({
      title: 'Confirmar desembolso',
      message: 'Se entregará el dinero.',
      summary: [
        { label: 'Cliente', value: 'Juan Pérez' },
        { label: 'Monto a entregar', value: 'RD$ 50,000.00', emphasis: true }
      ]
    });
    outlet.detectChanges();
    const text = outlet.nativeElement.textContent as string;
    expect(text).toContain('Cliente');
    expect(text).toContain('Juan Pérez');
    expect(text).toContain('RD$ 50,000.00');
    expect(outlet.nativeElement.querySelector('.confirm-summary .emphasis')).toBeTruthy();
    confirmation.cancel();

    const banner = TestBed.createComponent(DraftBannerComponent);
    banner.componentRef.setInput('age', 'hace 5 minutos');
    banner.detectChanges();
    expect(banner.nativeElement.textContent).toContain('Borrador');
    expect(getComputedStyle(banner.nativeElement.querySelector('.draft-banner')).flexWrap).toBe('wrap');
  });
});
