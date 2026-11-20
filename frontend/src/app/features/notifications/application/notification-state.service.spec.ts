import { signal } from '@angular/core';
import { fakeAsync, TestBed, tick, discardPeriodicTasks } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { NotificationsApiService } from '../data-access/notifications-api.service';
import { NotificationStateService } from './notification-state.service';

describe('NotificationStateService: consultas visibles y ciclo de vida', () => {
  let state: NotificationStateService;
  let unread: jasmine.Spy;
  const session = signal<unknown>(null);
  let visible = true, allowed = true;
  const originalDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  const identity = (tenant = 'resource-a') => ({ organization: { id: tenant }, user: { id: 'resource-user' } });
  function visibility(value: boolean) { visible = value; document.dispatchEvent(new Event('visibilitychange')); }
  function start() { state = TestBed.inject(NotificationStateService); TestBed.tick(); tick(251); }
  function stop() { TestBed.resetTestingModule(); discardPeriodicTasks(); }
  beforeEach(() => {
    visible = true; allowed = true; session.set(identity());
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visible ? 'visible' : 'hidden' });
    unread = jasmine.createSpy('unread').and.returnValue(of({ unreadCount: 4, actionCount: 2 }));
    TestBed.configureTestingModule({ providers: [
      { provide: SessionService, useValue: { session, hasPermission: () => allowed } },
      { provide: NotificationsApiService, useValue: { unreadNotificationCount: unread } }
    ] });
  });
  afterEach(() => {
    if (originalDescriptor) Object.defineProperty(document, 'visibilityState', originalDescriptor);
    else Reflect.deleteProperty(document, 'visibilityState');
    for (const key of Object.keys(localStorage)) if (key.startsWith('algocredito-notification-poll:resource-')) localStorage.removeItem(key);
  });
  it('consulta visible, pausa diez minutos oculta y actualiza al regresar', fakeAsync(() => {
    start(); expect(unread).toHaveBeenCalledTimes(1);
    expect(state.actionCount()).toBe(2);
    visibility(false); tick(600_000);
    expect(unread).toHaveBeenCalledTimes(1);
    visibility(true); tick(251);
    expect(unread).toHaveBeenCalledTimes(2); stop();
  }));
  it('no inicia consultas con la pestaña oculta ni por refresh explícito', fakeAsync(() => {
    visible = false; start(); state.refreshNow(); tick(251);
    expect(unread).not.toHaveBeenCalled(); stop();
  }));
  it('libera su coordinación al ocultarse y respeta otra pestaña visible', fakeAsync(() => {
    start(); const key = 'algocredito-notification-poll:resource-a:resource-user';
    expect(localStorage.getItem(key)).not.toBeNull();
    visibility(false); expect(localStorage.getItem(key)).toBeNull();
    localStorage.setItem(key, JSON.stringify({ tabId: 'other-visible', expiresAt: Date.now() + 45000 }));
    visibility(true); tick(251); expect(unread).toHaveBeenCalledTimes(1); stop();
  }));
  it('no consulta sin sesión ni permiso', fakeAsync(() => {
    session.set(null); start(); expect(unread).not.toHaveBeenCalled();
    allowed = false; session.set(identity()); TestBed.tick(); tick(251);
    expect(unread).not.toHaveBeenCalled(); stop();
  }));
  it('cancela la petición anterior y limpia contadores al cambiar de empresa', fakeAsync(() => {
    const pending = new Subject<{ unreadCount: number; actionCount: number }>();
    unread.and.returnValue(pending); start(); expect(pending.observed).toBeTrue();
    session.set(identity('resource-b')); TestBed.tick(); tick(251);
    expect(unread).toHaveBeenCalledTimes(2);
    session.set(null); TestBed.tick(); expect(pending.observed).toBeFalse();
    expect(state.unreadCount()).toBe(0); expect(state.actionCount()).toBe(0); stop();
  }));
  it('no superpone peticiones; se recupera de errores y cancela al destruir', fakeAsync(() => {
    const pending = new Subject<{ unreadCount: number; actionCount: number }>();
    unread.and.returnValue(pending); start(); tick(60000); expect(unread).toHaveBeenCalledTimes(1);
    pending.complete(); unread.and.returnValue(throwError(() => new Error('offline')));
    window.dispatchEvent(new Event('online')); tick(251); expect(state.connected()).toBeFalse();
    unread.and.returnValue(of({ unreadCount: 3, actionCount: 1 }));
    window.dispatchEvent(new Event('online')); tick(251); expect(state.connected()).toBeTrue();
    const count = unread.calls.count(); TestBed.resetTestingModule(); tick(60000);
    expect(unread.calls.count()).toBe(count); discardPeriodicTasks();
  }));
  it('comparte con las otras pestañas ambos contadores, también lo que pide acción', fakeAsync(() => {
    const posted = spyOn(BroadcastChannel.prototype, 'postMessage').and.callThrough();
    start(); expect(state.actionCount()).toBe(2);
    state.markOneRead(true, true);
    expect(posted.calls.mostRecent().args[0]).toEqual({ type: 'COUNT', count: 3, action: 1 });
    const channel = (state as unknown as { channel: BroadcastChannel }).channel;
    channel.onmessage!(new MessageEvent('message', { data: { type: 'COUNT', count: 1, action: 0 } }));
    expect(state.unreadCount()).toBe(1); expect(state.actionCount()).toBe(0);
    // Un mensaje sin el dato de acción no deja más acciones que avisos sin leer.
    state.setFromServer(5, 4);
    channel.onmessage!(new MessageEvent('message', { data: { type: 'COUNT', count: 2 } }));
    expect(state.actionCount()).toBe(2); stop();
  }));
});
