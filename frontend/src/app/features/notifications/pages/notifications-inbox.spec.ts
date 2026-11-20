import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of, Subject, throwError } from 'rxjs';
import { NotificationsPage } from './notifications.page';
import { NotificationsApiService } from '../data-access/notifications-api.service';
import { NotificationStateService } from '../application/notification-state.service';
import { SessionService } from '../../../core/session.service';
import { ToastService } from '../../../core/toast.service';
import type { AppNotification, NotificationsResponse } from '../models/notifications.models';

/**
 * La bandeja pinta lo que decide el servidor: una respuesta tardía no puede
 * pintar otra bandeja, los dos contadores se alinean con la lista y un aviso
 * sin acceso no promete un destino.
 */
describe('NotificationsPage (bandeja)', () => {
  const item = (overrides: Partial<AppNotification>): AppNotification => ({
    id: 'n1', eventType: 'PAYMENT_RECEIVED', category: 'INFO', title: 'Pago recibido', body: 'RD$1,000',
    metadata: {}, createdAt: '2026-11-19T12:00:00.000Z', ...overrides
  });
  const page = (items: AppNotification[], extra: Partial<NotificationsResponse> = {}): NotificationsResponse => ({
    items, unreadCount: items.filter((one) => !one.readAt).length, actionCount: 0,
    pagination: { page: 1, limit: 20, total: items.length, totalPages: 1 }, ...extra
  });

  let list: jasmine.Spy;
  let openNotification: jasmine.Spy;
  let setFromServer: jasmine.Spy;
  let refreshNow: jasmine.Spy;
  let markOneRead: jasmine.Spy;

  async function mount(first: NotificationsResponse | Subject<NotificationsResponse>): Promise<ComponentFixture<NotificationsPage>> {
    list = jasmine.createSpy('notifications').and.returnValue(first instanceof Subject ? first : of(first));
    openNotification = jasmine.createSpy('openNotification').and.returnValue(of({ url: '/prestamos/l1' }));
    setFromServer = jasmine.createSpy('setFromServer');
    refreshNow = jasmine.createSpy('refreshNow');
    markOneRead = jasmine.createSpy('markOneRead');
    await TestBed.configureTestingModule({
      imports: [NotificationsPage],
      providers: [
        provideRouter([]),
        { provide: SessionService, useValue: { hasPermission: () => true } },
        { provide: NotificationStateService, useValue: { unreadCount: () => 0, setFromServer, refreshNow, markOneRead, markAllRead: () => undefined } },
        { provide: NotificationsApiService, useValue: { notifications: list, openNotification } },
        { provide: ToastService, useValue: { success: () => undefined, error: () => undefined } }
      ]
    }).compileComponents();
    const fixture = TestBed.createComponent(NotificationsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }
  const text = (fixture: ComponentFixture<NotificationsPage>) => fixture.nativeElement.textContent as string;

  it('alinea los dos contadores con la lista', async () => {
    await mount(page([item({})], { unreadCount: 3, actionCount: 2 }));
    expect(setFromServer).toHaveBeenCalledOnceWith(3, 2);
  });

  it('una respuesta tardía de otra bandeja no reemplaza la vigente', async () => {
    const late = new Subject<NotificationsResponse>();
    const fixture = await mount(late);
    list.and.returnValue(of(page([item({ id: 'a', category: 'ACTION', title: 'Préstamo por aprobar' })])));
    fixture.componentInstance.setCategory('ACTION');
    expect(late.observed).toBeFalse();
    late.next(page([item({ title: 'Pago recibido viejo' })]));
    fixture.detectChanges();
    expect(text(fixture)).toContain('Préstamo por aprobar');
    expect(text(fixture)).not.toContain('Pago recibido viejo');
    expect(list.calls.mostRecent().args).toEqual([1, 20, false, 'ACTION']);
  });

  it('nombra lo que requiere acción y no ofrece abrir un aviso sin acceso', async () => {
    const fixture = await mount(page([
      item({ id: 'a', category: 'ACTION', title: 'Préstamo por aprobar' }),
      item({ id: 'b', category: 'ACTION', restricted: true, title: 'Aviso no disponible' })
    ]));
    const rows = Array.from(fixture.nativeElement.querySelectorAll('.notification-item')) as HTMLElement[];
    expect(rows[0].textContent).toContain('Requiere tu acción');
    expect(rows[0].querySelectorAll('lucide-icon').length).toBe(2);
    expect(rows[1].classList).toContain('restricted');
    expect(rows[1].textContent).not.toContain('Requiere tu acción');
    expect(rows[1].querySelectorAll('lucide-icon').length).toBe(1);
  });

  it('el estado vacío dice qué bandeja está vacía', async () => {
    const fixture = await mount(page([]));
    expect(text(fixture)).toContain('Sin notificaciones');
    fixture.componentInstance.setCategory('ACTION');
    fixture.detectChanges();
    expect(text(fixture)).toContain('Nada pendiente de tu parte');
    expect(text(fixture)).toContain('No hay avisos que requieran tu acción.');
  });

  it('abrir un aviso cuyo recurso ya no existe lo deja leído y recalcula el contador', async () => {
    const fixture = await mount(page([item({ category: 'ACTION' })]));
    const navigate = spyOn(TestBed.inject(Router), 'navigateByUrl');
    openNotification.and.returnValue(throwError(() => ({ status: 404 })));
    const target = fixture.componentInstance.items[0];
    fixture.componentInstance.open(target);
    expect(target.readAt).toBeTruthy();
    expect(refreshNow).toHaveBeenCalledTimes(1);
    expect(markOneRead).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
});
