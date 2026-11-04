import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { of, throwError } from 'rxjs';
import { HttpErrorResponse } from '@angular/common/http';
import { PaymentsApiService } from '../data-access/payments-api.service';
import type { ReceiptEmailStatus } from '../models/payments.models';
import { PaymentReceiptEmailComponent } from './payment-receipt-email.component';

const base: ReceiptEmailStatus = {
  state: 'NONE', reason: null, recipient: 'a***@correo.do', hasEmail: true, sentAt: null,
  automaticEnabled: false, outboundEmailEnabled: true, canSend: true
};

describe('PaymentReceiptEmailComponent', () => {
  let api: jasmine.SpyObj<PaymentsApiService>;
  let fixture: ComponentFixture<PaymentReceiptEmailComponent>;

  function render(status: Partial<ReceiptEmailStatus>, inputs: { canSend?: boolean; justRegistered?: boolean } = {}) {
    api.receiptEmailStatus.and.returnValue(of({ ...base, ...status }));
    fixture = TestBed.createComponent(PaymentReceiptEmailComponent);
    fixture.componentRef.setInput('paymentId', 'pago-1');
    fixture.componentRef.setInput('canSend', inputs.canSend ?? true);
    fixture.componentRef.setInput('justRegistered', inputs.justRegistered ?? false);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  beforeEach(() => {
    api = jasmine.createSpyObj('PaymentsApiService', ['receiptEmailStatus', 'sendReceiptEmail']);
    TestBed.configureTestingModule({
      imports: [PaymentReceiptEmailComponent],
      providers: [{ provide: PaymentsApiService, useValue: api }]
    });
  });

  afterEach(() => fixture?.destroy());

  it('ofrece enviar con la dirección enmascarada y solo a quien puede', () => {
    const element = render({});
    expect(element.textContent).toContain('sin enviar a a***@correo.do');
    expect(element.querySelector('button')?.textContent).toContain('Enviar por correo');
    fixture.destroy();
    expect(render({}, { canSend: false }).querySelector('button')).toBeNull();
  });

  it('muestra enviado con opción de reenviar', () => {
    const element = render({ state: 'SENT', sentAt: '2026-11-03T12:00:00.000Z' });
    expect(element.textContent).toContain('lo aceptó a a***@correo.do');
    expect(element.querySelector('button')?.textContent).toContain('Reenviar');
  });

  it('sin correo avisa con discreción y no ofrece un botón inútil', () => {
    const element = render({ state: 'NO_RECIPIENT', reason: 'x', recipient: null, hasEmail: false, canSend: false });
    expect(element.textContent).toContain('El cliente no tiene correo registrado; no se enviará notificación.');
    expect(element.querySelector('button')).toBeNull();
    fixture.destroy();
    expect(render({ state: 'NOT_SENT', reason: 'El correo saliente está apagado.', canSend: false }).textContent).toContain('apagado');
    fixture.destroy();
    expect(render({ state: 'OPTED_OUT', canSend: false }).textContent).toContain('pidió no recibir correos');
    fixture.destroy();
    expect(render({ outboundEmailEnabled: false, canSend: false }).textContent).toContain('correo saliente de la empresa está apagado');
  });

  it('un pago recién registrado consulta hasta conocer el resultado y deja de consultar al cerrar', fakeAsync(() => {
    render({ automaticEnabled: true }, { justRegistered: true });
    expect(fixture.nativeElement.textContent).toContain('preparando el envío');
    expect(api.receiptEmailStatus).toHaveBeenCalledTimes(1);
    api.receiptEmailStatus.and.returnValue(of({ ...base, state: 'SENT', automaticEnabled: true }));
    tick(5000);
    expect(api.receiptEmailStatus).toHaveBeenCalledTimes(2);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('aceptó');
    tick(30000);
    expect(api.receiptEmailStatus).toHaveBeenCalledTimes(2);

    render({ state: 'QUEUED', canSend: false });
    const calls = api.receiptEmailStatus.calls.count();
    fixture.destroy();
    tick(30000);
    expect(api.receiptEmailStatus.calls.count()).toBe(calls);
  }));

  it('envía una vez y muestra el motivo del servidor si lo rechaza', () => {
    const element = render({});
    api.sendReceiptEmail.and.returnValue(throwError(() => new HttpErrorResponse({
      status: 409, error: { code: 'CLIENT_EMAIL_IN_PROGRESS', message: 'Este comprobante ya está en camino.' }
    })));
    element.querySelector('button')!.click();
    fixture.detectChanges();
    expect(api.sendReceiptEmail).toHaveBeenCalledOnceWith('pago-1');
    expect(element.querySelector('[role="alert"]')?.textContent).toContain('ya está en camino');
    api.sendReceiptEmail.and.returnValue(of({ ...base, state: 'QUEUED', canSend: false }));
    element.querySelector('button')!.click();
    fixture.detectChanges();
    expect(element.textContent).toContain('en cola');
    expect(element.querySelector('button')).toBeNull();
  });

  it('si la consulta falla no estorba al recibo', () => {
    api.receiptEmailStatus.and.returnValue(throwError(() => new Error('red')));
    fixture = TestBed.createComponent(PaymentReceiptEmailComponent);
    fixture.componentRef.setInput('paymentId', 'pago-1');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="receipt-email"]')).toBeNull();
  });
});
