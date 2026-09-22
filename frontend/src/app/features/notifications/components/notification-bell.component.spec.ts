import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { of } from 'rxjs';
import { ToastService } from '../../../core/toast.service';
import { NotificationStateService } from '../application/notification-state.service';
import { NotificationsApiService } from '../data-access/notifications-api.service';
import type { AppNotification, NotificationsResponse } from '../models/notifications.models';
import { NotificationBellComponent } from './notification-bell.component';

const unreadNotification: AppNotification = {
  id: 'notification-1',
  eventType: 'PAYMENT_RECEIVED',
  title: 'Pago recibido',
  body: 'Se registró un pago de RD$1,000.',
  metadata: {},
  createdAt: '2026-08-01T14:00:00.000Z'
};

const response: NotificationsResponse = {
  items: [unreadNotification],
  unreadCount: 1,
  pagination: { page: 1, limit: 8, total: 1, totalPages: 1 }
};

describe('NotificationBellComponent', () => {
  let notifications: jasmine.Spy;
  let openNotification: jasmine.Spy;
  let markAllNotificationsRead: jasmine.Spy;
  let unreadCount: jasmine.Spy;
  let setFromServer: jasmine.Spy;
  let markOneRead: jasmine.Spy;
  let markAllRead: jasmine.Spy;
  let toastError: jasmine.Spy;

  beforeEach(async () => {
    notifications = jasmine.createSpy('notifications').and.returnValue(of(response));
    openNotification = jasmine.createSpy('openNotification').and.returnValue(of({ url: '/pagos/payment-1' }));
    markAllNotificationsRead = jasmine.createSpy('markAllNotificationsRead').and.returnValue(of({ updated: 1 }));
    unreadCount = jasmine.createSpy('unreadCount').and.returnValue(1);
    setFromServer = jasmine.createSpy('setFromServer');
    markOneRead = jasmine.createSpy('markOneRead');
    markAllRead = jasmine.createSpy('markAllRead');
    toastError = jasmine.createSpy('error');

    await TestBed.configureTestingModule({
      imports: [NotificationBellComponent],
      providers: [
        provideRouter([]),
        {
          provide: NotificationsApiService,
          useValue: { notifications, openNotification, markAllNotificationsRead }
        },
        {
          provide: NotificationStateService,
          useValue: { unreadCount, actionCount: () => 0, setFromServer, markOneRead, markAllRead }
        },
        { provide: ToastService, useValue: { error: toastError } }
      ]
    }).compileComponents();
  });

  it('carga vista previa y sincroniza contador al abrir', () => {
    const fixture = TestBed.createComponent(NotificationBellComponent);
    fixture.detectChanges();

    fixture.componentInstance.toggle();
    fixture.detectChanges();

    expect(notifications).toHaveBeenCalledOnceWith(1, 8);
    expect(setFromServer).toHaveBeenCalledOnceWith(1);
    expect(fixture.nativeElement.textContent).toContain('Pago recibido');
    expect(fixture.nativeElement.textContent).toContain('1 sin leer');
  });

  it('el número del icono solo cuenta lo que requiere acción', () => {
    const fixture = TestBed.createComponent(NotificationBellComponent);
    fixture.detectChanges();
    // Una no leída informativa: punto discreto, sin número.
    expect(fixture.nativeElement.querySelector('.notification-count')).toBeNull();
    expect(fixture.nativeElement.querySelector('.notification-dot')).toBeTruthy();
  });

  it('marca una notificación nueva y navega a URL autorizada por backend', () => {
    const fixture = TestBed.createComponent(NotificationBellComponent);
    const router = TestBed.inject(Router);
    const navigateByUrl = spyOn(router, 'navigateByUrl').and.resolveTo(true);
    fixture.detectChanges();
    fixture.componentInstance.open = true;

    fixture.componentInstance.select({ ...unreadNotification });

    expect(openNotification).toHaveBeenCalledOnceWith('notification-1');
    // Un pago recibido informa: no descuenta del contador de acción.
    expect(markOneRead).toHaveBeenCalledOnceWith(true, false);
    expect(navigateByUrl).toHaveBeenCalledOnceWith('/pagos/payment-1');
    expect(fixture.componentInstance.open).toBeFalse();
  });

  it('marca todas como leídas sin alterar contenido de notificaciones', () => {
    const fixture = TestBed.createComponent(NotificationBellComponent);
    fixture.detectChanges();
    fixture.componentInstance.items = [{ ...unreadNotification }];

    fixture.componentInstance.markAllRead();

    expect(markAllNotificationsRead).toHaveBeenCalledTimes(1);
    expect(markAllRead).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.items[0].readAt).toBeTruthy();
    expect(fixture.componentInstance.items[0].title).toBe('Pago recibido');
  });

  it('cierra la vista previa con Escape y clic fuera', () => {
    const fixture = TestBed.createComponent(NotificationBellComponent);
    fixture.detectChanges();
    fixture.componentInstance.open = true;

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(fixture.componentInstance.open).toBeFalse();

    fixture.componentInstance.open = true;
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(fixture.componentInstance.open).toBeFalse();
  });
});
