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
  | { type: 'COUNT'; count: number }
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
    this.setCount(count, true);
    if (typeof actionCount === 'number') this.actionState.set(Math.max(0, Math.trunc(actionCount)));
  }

  markOneRead(wasUnread: boolean, requiredAction = false): void {
    if (!wasUnread) return;
    this.setCount(Math.max(0, this.unreadState() - 1), true);
    if (requiredAction) this.actionState.set(Math.max(0, this.actionState() - 1));
  }

  markAllRead(): void {
    this.setCount(0, true);
    this.actionState.set(0);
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
          this.setCount(event.data.count, false);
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
          this.setCount(response.unreadCount, true);
          this.actionState.set(Math.max(0, Math.trunc(response.actionCount ?? 0)));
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

  private setCount(count: number, broadcast: boolean): void {
    const normalized = Math.max(0, Math.trunc(Number(count) || 0));
    this.unreadState.set(normalized);
    if (broadcast) {
      this.channel?.postMessage({
        type: 'COUNT',
        count: normalized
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
