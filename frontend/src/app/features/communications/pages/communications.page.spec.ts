import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { OrganizationApiService } from '../../organization/data-access/organization-api.service';
import { CommunicationsApiService } from '../communications-api.service';
import type { CommunicationEvent, CommunicationHistory, CommunicationSettings } from '../communications.models';
import { CommunicationsPage } from './communications.page';

const event = (overrides: Partial<CommunicationEvent> = {}): CommunicationEvent => ({
  code: 'PAYMENT_RECEIPT', group: 'LOANS', label: 'Pago de cuota', description: 'Comprobante.', variables: ['clientName', 'amount'],
  attachesReceipt: true, supportsReminderDays: false, defaultSubject: 'Recibo', defaultBody: 'Hola {{clientName}}', enabled: false,
  reminderDays: null, subjectTemplate: null, bodyTemplate: null, version: 0, updatedAt: null, ...overrides
});
const settings = (overrides: Partial<CommunicationSettings> = {}): CommunicationSettings => ({
  outbound: { enabled: true, configured: true, lastTestOk: true, ready: true },
  variables: { clientName: 'Nombre del cliente', amount: 'Importe' },
  events: [event(), event({ code: 'INSTALLMENT_REMINDER', group: 'REMINDERS', label: 'Recordatorio', supportsReminderDays: true, enabled: true, reminderDays: 3 })],
  ...overrides
});
const history: CommunicationHistory = {
  items: [{ id: 'c1', eventCode: 'PAYMENT_RECEIPT', label: 'Pago de cuota', status: 'NO_RECIPIENT', attempts: 1,
    reason: 'El cliente no tiene correo registrado; no se enviará notificación.', recipient: null, trigger: 'AUTOMATIC',
    clientId: 'x', clientName: 'Ana', createdAt: '2026-11-03T12:00:00.000Z', acceptedAt: null, canResend: true }],
  summary: { NO_RECIPIENT: 1 }, pagination: { page: 1, limit: 25, total: 1 }
};

describe('CommunicationsPage', () => {
  let api: jasmine.SpyObj<CommunicationsApiService>;
  let organization: jasmine.SpyObj<OrganizationApiService>;
  let fixture: ComponentFixture<CommunicationsPage>;
  let permissions: string[];
  const route = { snapshot: { queryParamMap: new Map<string, string>() } };

  function render(section: string | null = null) {
    route.snapshot.queryParamMap = new Map(section ? [['seccion', section]] : []);
    fixture = TestBed.createComponent(CommunicationsPage);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  beforeEach(() => {
    permissions = ['notifications.view', 'notifications.manage', 'organization.view', 'organization.manage'];
    api = jasmine.createSpyObj('CommunicationsApiService', ['settings', 'saveRule', 'preview', 'history', 'resend']);
    organization = jasmine.createSpyObj('OrganizationApiService', ['emailSettings', 'saveEmailSettings', 'verifyEmailSettings', 'testEmailSettings', 'setEmailEnabled']);
    api.settings.and.returnValue(of(settings()));
    api.history.and.returnValue(of(history));
    organization.emailSettings.and.returnValue(of({ enabled: true, settings: null }) as never);
    TestBed.configureTestingModule({
      imports: [CommunicationsPage],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: route },
        { provide: CommunicationsApiService, useValue: api },
        { provide: OrganizationApiService, useValue: organization },
        { provide: SessionService, useValue: { hasPermission: (key: string) => permissions.includes(key) } }
      ]
    });
    spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
  });

  it('muestra los avisos apagados por defecto y activa con la versión que leyó', () => {
    const element = render();
    const row = element.querySelector('[data-event="PAYMENT_RECEIPT"] input') as HTMLInputElement;
    expect(row).not.toBeNull();
    api.saveRule.and.returnValue(of({ eventCode: 'PAYMENT_RECEIPT', enabled: true, version: 1 }));
    fixture.componentInstance.setEnabled(fixture.componentInstance.settings!.events[0]!, true);
    expect(api.saveRule.calls.mostRecent().args[1].expectedVersion).toBe(0);
    expect(fixture.componentInstance.settings!.events[0]!.enabled).toBeTrue();
    expect(fixture.componentInstance.settings!.events[0]!.version).toBe(1);
  });

  it('avisa si el correo saliente no está listo y explica el error de carga', () => {
    api.settings.and.returnValue(of(settings({ outbound: { enabled: false, configured: true, lastTestOk: null, ready: false } })));
    expect(render().querySelector('[data-testid="outbound-warning"]')?.textContent).toContain('está apagado');
  });

  it('un error al cargar no se muestra como lista vacía', () => {
    api.settings.and.returnValue(throwError(() => new HttpErrorResponse({ status: 500 })));
    const element = render();
    expect(element.querySelector('[role="alert"]')).not.toBeNull();
    expect(element.querySelector('.communications-events')).toBeNull();
  });

  it('plantilla: muestra el problema del servidor y restaura el texto predeterminado', () => {
    render('templates');
    const page = fixture.componentInstance;
    expect(page.subject).toBe('Recibo');
    api.preview.and.returnValue(of({ problems: [{ field: 'body', message: '{{x}} no está disponible para este aviso.' }], subject: null, text: null }));
    page.body = 'Hola {{x}}';
    page.preview();
    expect(page.templateError).toContain('no está disponible');
    page.restoreDefault();
    expect(page.body).toBe('Hola {{clientName}}');
    page.insertVariable('amount');
    expect(page.body).toContain('{{amount}}');
  });

  it('guardar el texto predeterminado no lo marca como personalizado', () => {
    render('templates');
    api.saveRule.and.returnValue(of({ eventCode: 'PAYMENT_RECEIPT', enabled: false, version: 1 }));
    fixture.componentInstance.saveTemplate();
    expect(api.saveRule.calls.mostRecent().args[1].subjectTemplate).toBeNull();
    expect(api.saveRule.calls.mostRecent().args[1].bodyTemplate).toBeNull();
  });

  it('historial: estado real, motivo y aviso de que aceptar no es entregar', () => {
    const element = render('history');
    expect(element.textContent).toContain('no confirma que llegó al buzón');
    expect(element.querySelector('[data-status="NO_RECIPIENT"]')?.textContent).toContain('Sin destinatario');
    expect(element.textContent).toContain('El cliente no tiene correo registrado');
    fixture.componentInstance.historyStatus = 'FAILED';
    fixture.componentInstance.applyFilters();
    expect(api.history.calls.mostRecent().args[0]).toEqual(jasmine.objectContaining({ page: 1, status: 'FAILED' }));
  });

  it('historial vacío y error son cosas distintas', () => {
    api.history.and.returnValue(of({ ...history, items: [], pagination: { page: 1, limit: 25, total: 0 } }));
    expect(render('history').textContent).toContain('No hay correos con estos filtros');
    fixture.destroy();
  });

  it('sin permiso de reglas abre el servicio de correo y no consulta avisos', () => {
    permissions = ['notifications.view', 'organization.view'];
    const element = render();
    expect(fixture.componentInstance.section).toBe('service');
    expect(api.settings).not.toHaveBeenCalled();
    expect(element.textContent).not.toContain('Avisos automáticos');
  });

  it('el proveedor rellena servidor y puerto; la contraseña no se precarga', () => {
    organization.emailSettings.and.returnValue(of({ enabled: true, settings: { host: 'smtp.x.do', port: 587, secure: false, username: 'u', hasPassword: true, fromName: 'E', fromEmail: 'a@x.do' } }) as never);
    render('service');
    const page = fixture.componentInstance;
    expect(page.emailForm.password).toBe('');
    page.applyPreset('google');
    expect(page.emailForm.host).toBe('smtp.gmail.com');
    organization.verifyEmailSettings.and.returnValue(throwError(() => new HttpErrorResponse({ status: 502, error: { message: 'No se pudo conectar.' } })));
    page.verifyEmail();
    expect(page.emailError).toContain('No se pudo conectar');
  });
});
