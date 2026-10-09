import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { DestroyRef, inject, Injectable } from '@angular/core';
import { environment } from '../../environments/environment';
import type { Session } from '../shared/models/auth-session.models';
import { DpopService } from './dpop.service';
import { SessionService } from './session.service';

@Injectable({ providedIn: 'root' })
export class TokenRefreshService {
  private readonly dpop = inject(DpopService);
  private readonly session = inject(SessionService);
  private readonly destroyRef = inject(DestroyRef);
  private pending: Promise<Session> | null = null;
  private channel = typeof BroadcastChannel === 'undefined'
    ? null
    : new BroadcastChannel('app_auth_session');
  private readonly deliveryWaits = new Map<number, () => void>();
  private destroyed = false;

  constructor() {
    this.channel?.addEventListener('message', (event: MessageEvent<unknown>) => {
      if (this.isSession(event.data)) {
        this.session.save(event.data);
      }
    });
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.channel?.close();
      this.channel = null;
      for (const [timerId, resolve] of this.deliveryWaits) {
        window.clearTimeout(timerId);
        resolve();
      }
      this.deliveryWaits.clear();
    });
  }

  refresh(rejectedAccessToken?: string): Promise<Session> {
    if (this.pending) return this.pending;
    this.pending = this.coordinatedRefresh(rejectedAccessToken)
      .finally(() => { this.pending = null; });
    return this.pending;
  }

  private async coordinatedRefresh(rejectedAccessToken?: string): Promise<Session> {
    if (!navigator.locks) return this.perform();
    return navigator.locks.request(
      'app_refresh_rotation',
      { mode: 'exclusive' },
      async () => {
        const current = this.session.session();
        if (current && !this.session.accessTokenNeedsRefresh() && current.accessToken !== rejectedAccessToken) return current;
        return this.perform();
      }
    );
  }

  private async perform(): Promise<Session> {
    const url = new URL(
      `${environment.apiUrl}/auth/refresh`,
      window.location.origin
    ).toString();
    const proof = await this.dpop.createProof({
      method: 'POST',
      url
    });
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        DPoP: proof
      },
      body: '{}'
    });
    await this.dpop.setNonce(response.headers.get('DPoP-Nonce'));
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => ({}));
      if (response.status === 401) this.session.clear();
      throw new HttpErrorResponse({ status: response.status, url,
        error: body, headers: new HttpHeaders(Object.fromEntries(response.headers.entries())) });
    }
    const refreshed = await response.json() as Session;
    this.session.save(refreshed);
    this.channel?.postMessage(refreshed);
    // Permite que las otras pestañas reciban el access token en memoria antes
    // de que Web Locks entregue el turno a la siguiente renovación pendiente.
    await this.waitForBroadcastDelivery();
    return refreshed;
  }

  private waitForBroadcastDelivery(): Promise<void> {
    if (this.destroyed) return Promise.resolve();
    return new Promise((resolve) => {
      const timerId = window.setTimeout(() => {
        this.deliveryWaits.delete(timerId);
        resolve();
      }, 25);
      this.deliveryWaits.set(timerId, resolve);
    });
  }

  private isSession(value: unknown): value is Session {
    if (!value || typeof value !== 'object') return false;
    const candidate = value as Partial<Session>;
    return typeof candidate.accessToken === 'string'
      && typeof candidate.accessTokenExpiresAt === 'string'
      && typeof candidate.currentSessionId === 'string'
      && typeof candidate.membershipId === 'string';
  }
}
