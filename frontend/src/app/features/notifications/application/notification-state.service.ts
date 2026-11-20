import {
  DestroyRef,
  Injectable,
  NgZone,
  effect,
  inject,
  signal
} from '@angular/core';
import {
  EMPTY,
  Subject,
  Subscription,
  auditTime,
  catchError,
  exhaustMap,
  filter,
  fromEvent,
  merge,
  startWith,
  switchMap,
  timer
} from 'rxjs';
import { SessionService } from '../../../core/session.service';
import { NotificationsApiService } from '../data-access/notifications-api.service';

type NotificationSyncMessage =
  | { type: 'COUNT'; count: number; action?: number }
  | { type: 'REFRESH' };

@Injectable({ providedIn: 'root' })
export class NotificationStateService {
  private readonly notificationsApi = inject(NotificationsApiService);
  private readonly session = inject(SessionService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly zone = inject(NgZone);
  private readonly refreshRequests = new Subject<void>();
  private readonly tabId = crypto.randomUUID();
  private polling?: Subscription;
  private channel?: BroadcastChannel;
  private identity = '';
  private leaseKey = '';
  private readonly unreadState = signal(0);
  /** Solo las que piden algo: es lo que merece un número en el icono. */
  private readonly actionState = signal(0);
  private readonly onlineState = signal(true);

  readonly unreadCount = this.unreadState.asReadonly();
  readonly actionCount = this.actionState.asReadonly();
  readonly connected = this.onlineState.asReadonly();

  constructor() {
    this.destroyRef.onDestroy(() => {
      this.stopPolling();
      this.identity = '';
      this.refreshRequests.complete();
    });
    effect(() => {
      const current = this.session.session();
      const identity = current
        && this.session.hasPermission('notifications.view')
        ? `${current.organization.id}:${current.user.id}`
        : '';
      if (identity !== this.identity) this.restart(identity);
    });
  }

  refreshNow(): void {
    if (!this.identity || document.visibilityState !== 'visible') return;
    if (this.isPollingLeader()) {
      this.refreshRequests.next();
    } else {
      this.channel?.postMessage({ type: 'REFRESH' } satisfies NotificationSyncMessage);
    }
  }

  setFromServer(count: number, actionCount?: number): void {
    this.setCount(count, true, actionCount);
  }

  markOneRead(wasUnread: boolean, requiredAction = false): void {
    if (!wasUnread) return;
    this.setCount(
      Math.max(0, this.unreadState() - 1),
      true,
      requiredAction ? this.actionState() - 1 : undefined
    );
  }

  markAllRead(): void {
    this.setCount(0, true, 0);
  }

  private restart(identity: string): void {
    this.stopPolling();
    this.identity = identity;
    this.unreadState.set(0);
    this.actionState.set(0);
    if (!identity) return;

    this.leaseKey = `algocredito-notification-poll:${identity}`;
    if ('BroadcastChannel' in window) {
      this.channel = new BroadcastChannel(
        `algocredito-notifications:${identity}`
      );
      this.channel.onmessage = (
        event: MessageEvent<NotificationSyncMessage>
      ) => {
        if (event.data?.type === 'COUNT') {
          this.setCount(event.data.count, false, event.data.action);
        } else if (event.data?.type === 'REFRESH' && document.visibilityState === 'visible' && this.isPollingLeader()) {
          this.refreshRequests.next();
        }
      };
    }

    const visibility = fromEvent(document, 'visibilitychange');
    const online = fromEvent(window, 'online');
    this.polling = new Subscription();
    // Polling is advisory UI work, independent of session/security/worker jobs.
    // Hidden tabs release leadership and have no polling timer. Re-enter Angular
    // only for a server result, not for ticks or another tab's live lease.
    this.zone.runOutsideAngular(() => {
      this.polling!.add(visibility.pipe(
        startWith(null),
        switchMap(() => {
          if (document.visibilityState !== 'visible') {
            this.releaseLease();
            return EMPTY;
          }
          return merge(timer(0, 30_000), online);
        })
      ).subscribe(() => this.refreshNow()));
      this.polling!.add(this.refreshRequests.pipe(
        auditTime(250),
        filter(() => document.visibilityState === 'visible'),
        exhaustMap(() => this.notificationsApi.unreadNotificationCount().pipe(
          catchError(() => {
            this.zone.run(() => this.onlineState.set(false));
            return EMPTY;
          })
        ))
      ).subscribe((response) => {
        this.zone.run(() => {
          this.onlineState.set(true);
          this.setCount(response.unreadCount, true, response.actionCount ?? 0);
        });
      }));
    });
  }

  private stopPolling(): void {
    this.polling?.unsubscribe();
    this.polling = undefined;
    this.channel?.close();
    this.channel = undefined;
    this.releaseLease();
    this.leaseKey = '';
  }

  private releaseLease(): void {
    if (!this.leaseKey) return;
    try {
      const current = JSON.parse(
        localStorage.getItem(this.leaseKey) ?? 'null'
      ) as { tabId?: string } | null;
      if (current?.tabId === this.tabId) {
        localStorage.removeItem(this.leaseKey);
      }
    } catch {
      // El almacenamiento puede estar deshabilitado; el lease expirará solo.
    }
  }

  /**
   * Ambos contadores viajan juntos a las demás pestañas: si solo viajara el de
   * no leídas, otra pestaña seguiría pidiendo acción por algo ya atendido.
   */
  private setCount(count: number, broadcast: boolean, action?: number): void {
    const normalized = Math.max(0, Math.trunc(Number(count) || 0));
    this.unreadState.set(normalized);
    if (typeof action === 'number') {
      this.actionState.set(Math.min(normalized, Math.max(0, Math.trunc(action) || 0)));
    } else if (this.actionState() > normalized) {
      this.actionState.set(normalized);
    }
    if (broadcast) {
      this.channel?.postMessage({
        type: 'COUNT',
        count: normalized,
        action: this.actionState()
      } satisfies NotificationSyncMessage);
    }
  }

  private isPollingLeader(): boolean {
    const now = Date.now();
    try {
      const current = JSON.parse(
        localStorage.getItem(this.leaseKey) ?? 'null'
      ) as { tabId?: string; expiresAt?: number } | null;
      if (
        current?.tabId !== this.tabId
        && Number(current?.expiresAt ?? 0) > now
      ) {
        return false;
      }
      localStorage.setItem(this.leaseKey, JSON.stringify({
        tabId: this.tabId,
        expiresAt: now + 45_000
      }));
      return true;
    } catch {
      return true;
    }
  }
}
