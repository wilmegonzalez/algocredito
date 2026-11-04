import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { ConfirmationService } from '../../core/confirmation.service';
import { ToastService } from '../../core/toast.service';
import { AccountsApi } from './accounts-api.service';
import type { AutoDebitAlert, AutoDebitAlertDetail, AutoDebitAlertPage } from './accounts.models';
import { AutoDebitAlertsComponent } from './components/autodebit-alerts.component';

/**
 * Cierre 2H-03 (172): bandeja de alertas de débitos automáticos. La pantalla
 * consulta, filtra, reconoce y marca atendidas; nunca reintenta ni cobra. El
 * servidor decide permisos, alcance y transiciones.
 */
function alert(overrides: Partial<AutoDebitAlert> = {}): AutoDebitAlert {
  return { id: 'al-1', kind: 'RETRIES_EXHAUSTED', category: 'BUSINESS', priority: 'MEDIUM', status: 'OPEN', resolution: null,
    outcome: 'INSUFFICIENT_FUNDS', attempts: 3, maxAttempts: 3, occurrences: 1, raisedAt: '2026-10-22T13:00:00Z',
    lastRaisedAt: '2026-10-22T13:00:00Z', updatedAt: '2026-10-22T13:00:00Z', version: 1, acknowledgedAt: null,
    acknowledgedByName: null, resolvedAt: null, resolvedByName: null, resolutionNote: null, executionId: 'x-1',
    obligationDueDate: '2026-10-22', scheduledFor: '2026-10-22', executionStatus: 'FAILED', nextAttemptAt: null, lastDetail: null,
    mandateId: 'm-1', loanId: 'loan-1', loanNumber: 'PRE-2026-000010', accountId: 'acc-1', accountNumber: 'AHO-2026-000001',
    branchId: 'b-1', branchName: 'Principal', holderName: 'Ana Díaz',
    recommendedAction: 'Contactar al titular: la cuenta no tuvo fondos para la cuota.',
    capabilities: { canAcknowledge: true, canResolve: true }, ...overrides };
}
const summary = { pending: 3, critical: 1, failed: 0, exhausted: 2, technical: 1, overdue: 0, attended: 4 };
const page = (items: AutoDebitAlert[]): AutoDebitAlertPage => ({ items, total: items.length, page: 1, pageSize: 20, summary });

describe('Cuentas de Clientes — alertas de débitos automáticos', () => {
  let api: jasmine.SpyObj<AccountsApi>;
  const toast = { success: jasmine.createSpy('success'), error: jasmine.createSpy('error'), info: jasmine.createSpy('info') };
  const confirmation = { askReason: jasmine.createSpy('askReason') };

  beforeEach(() => {
    api = jasmine.createSpyObj<AccountsApi>('AccountsApi', ['autoDebitAlerts', 'autoDebitAlert', 'decideAutoDebitAlert']);
    api.autoDebitAlerts.and.returnValue(of(page([alert(), alert({ id: 'al-2', kind: 'TECHNICAL_REPEATED', category: 'TECHNICAL',
      priority: 'CRITICAL', status: 'ACKNOWLEDGED', executionStatus: 'RETRY_PENDING', outcome: 'TECHNICAL_ERROR', attempts: 2,
      acknowledgedByName: 'Gestor', capabilities: { canAcknowledge: false, canResolve: true } })])));
    confirmation.askReason.calls.reset(); toast.success.calls.reset();
    TestBed.configureTestingModule({ imports: [AutoDebitAlertsComponent], providers: [provideRouter([]),
      { provide: AccountsApi, useValue: api }, { provide: ToastService, useValue: toast },
      { provide: ConfirmationService, useValue: confirmation }] });
  });
  function mount() {
    const f = TestBed.createComponent(AutoDebitAlertsComponent);
    f.detectChanges();
    return f;
  }
  const refresh = (f: { componentRef: { injector: { get(token: unknown): unknown } }; detectChanges(): void }) => {
    (f.componentRef.injector.get(ChangeDetectorRef) as ChangeDetectorRef).markForCheck(); f.detectChanges();
  };

  it('lista pendientes con prioridad, motivo, acción recomendada e informa el contador', () => {
    const f = TestBed.createComponent(AutoDebitAlertsComponent);
    const counts: number[] = [];
    f.componentInstance.pendingChange.subscribe(value => counts.push(value));
    f.detectChanges();
    expect(api.autoDebitAlerts).toHaveBeenCalledWith({ view: 'PENDING', page: 1, pageSize: 20 });
    expect(counts).toEqual([3]);
    const text = f.nativeElement.textContent as string;
    expect(text).toContain('Reintentos agotados');
    expect(text).toContain('Fondos insuficientes');
    expect(text).toContain('Contactar al titular');
    expect(text).toContain('Fallo técnico repetido');
    expect(text).toContain('Crítica');
    expect(text).toContain('Revisa Gestor');
    expect(f.nativeElement.querySelector('[data-testid="alerts-critical"]')).not.toBeNull();
    // Contadores por vista.
    expect((f.nativeElement.querySelector('[data-testid="alerts-view-EXHAUSTED"]') as HTMLElement).textContent).toContain('2');
    // La pantalla no ofrece reintentar ni cobrar.
    expect(text).not.toMatch(/Reintentar|Cobrar ahora|Debitar/);
  });

  it('cambiar de vista consulta el servidor con el filtro, desde la primera página', () => {
    const f = mount();
    (f.nativeElement.querySelector('[data-testid="alerts-view-ATTENDED"]') as HTMLButtonElement).click();
    expect(api.autoDebitAlerts).toHaveBeenCalledWith({ view: 'ATTENDED', page: 1, pageSize: 20 });
  });

  it('solo ofrece las acciones que el servidor permite', () => {
    api.autoDebitAlerts.and.returnValue(of(page([alert({ capabilities: { canAcknowledge: false, canResolve: false } })])));
    const f = mount();
    expect(f.nativeElement.querySelector('[data-testid="alert-acknowledge"]')).toBeNull();
    expect(f.nativeElement.querySelector('[data-testid="alert-resolve"]')).toBeNull();
    expect(f.nativeElement.querySelector('[data-testid="alert-open"]')).not.toBeNull();
  });

  it('marcar atendida exige nota, envía la versión vista y recarga; cancelar no envía nada', async () => {
    const f = mount();
    api.decideAutoDebitAlert.and.returnValue(of(alert({ status: 'RESOLVED', resolution: 'ATTENDED', version: 2 })));
    confirmation.askReason.and.resolveTo(null);
    await f.componentInstance.decide(f.componentInstance.items[0]!, 'resolve');
    expect(api.decideAutoDebitAlert).not.toHaveBeenCalled();
    confirmation.askReason.and.resolveTo('  El titular pagó en caja  ');
    await f.componentInstance.decide(f.componentInstance.items[0]!, 'resolve');
    const options = confirmation.askReason.calls.mostRecent().args[0];
    expect(options.reason.minLength).toBe(3);
    expect(options.message).toContain('No se reintenta el débito ni se cobra nada');
    expect(api.decideAutoDebitAlert).toHaveBeenCalledWith('al-1', 'resolve', 1, 'El titular pagó en caja');
    expect(toast.success).toHaveBeenCalledWith('Alerta marcada como atendida.');
    expect(api.autoDebitAlerts).toHaveBeenCalledTimes(2);
  });

  it('reconocer admite nota vacía; un conflicto de versión se muestra y recarga', async () => {
    const f = mount();
    confirmation.askReason.and.resolveTo('');
    api.decideAutoDebitAlert.and.returnValue(throwError(() => ({ status: 409, error: {
      code: 'ACCOUNT_AUTODEBIT_ALERT_VERSION_CONFLICT', message: 'La alerta cambió mientras la revisabas: vuelve a cargarla.' } })));
    await f.componentInstance.decide(f.componentInstance.items[0]!, 'acknowledge');
    expect(confirmation.askReason.calls.mostRecent().args[0].reason.minLength).toBe(0);
    expect(api.decideAutoDebitAlert).toHaveBeenCalledWith('al-1', 'acknowledge', 1, null);
    refresh(f);
    expect(f.componentInstance.error).toContain('La alerta cambió');
    expect(api.autoDebitAlerts).toHaveBeenCalledTimes(2);
  });

  it('el detalle muestra intentos e historia con actor o «Sistema»', () => {
    const detail: AutoDebitAlertDetail = { ...alert(),
      history: [{ version: 1, event: 'RAISED', fromStatus: null, toStatus: 'OPEN', actorName: null, note: null, recordedAt: '2026-10-22T13:00:00Z' },
        { version: 2, event: 'ACKNOWLEDGED', fromStatus: 'OPEN', toStatus: 'ACKNOWLEDGED', actorName: 'Gestor', note: 'Revisando',
          recordedAt: '2026-10-22T13:10:00Z' }],
      attemptHistory: [1, 2, 3].map(attemptNo => ({ attemptNo, outcome: 'INSUFFICIENT_FUNDS', amountDue: '6000.00', available: '0.00',
        detail: null, attemptedAt: '2026-10-22T12:00:00Z' })) };
    api.autoDebitAlert.and.returnValue(of(detail));
    const f = mount();
    (f.nativeElement.querySelector('[data-testid="alert-open"]') as HTMLButtonElement).click();
    refresh(f);
    const dialog = f.nativeElement.querySelector('[data-testid="alert-detail"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expect(dialog.querySelectorAll('[data-testid="alert-attempts"] li').length).toBe(3);
    const history = (dialog.querySelector('[data-testid="alert-history"]') as HTMLElement).textContent!;
    expect(history).toContain('Alerta creada');
    expect(history).toContain('Sistema');
    expect(history).toContain('Gestor');
    expect(history).toContain('Revisando');
    // El detalle lleva al seguimiento del débito, sin reintentar ni cobrar.
    const followed: string[] = [];
    f.componentInstance.followUp.subscribe(id => followed.push(id));
    (dialog.querySelector('[data-testid="alert-follow-up"]') as HTMLButtonElement).click();
    expect(followed).toEqual(['x-1']);
    expect(f.componentInstance.detail).toBeNull();
  });

  it('un error de consulta se informa sin inventar alertas', () => {
    api.autoDebitAlerts.and.returnValue(throwError(() => ({ status: 503, error: { code: 'ACCOUNTS_UPGRADE_REQUIRED',
      message: 'Cuentas de Clientes requiere actualizar la base de datos.' } })));
    const f = mount();
    refresh(f);
    expect(f.componentInstance.items).toEqual([]);
    expect(f.nativeElement.textContent).toContain('requiere actualizar la base de datos');
    expect(f.nativeElement.querySelector('[data-testid="alerts-empty"]')).toBeNull();
  });
});
