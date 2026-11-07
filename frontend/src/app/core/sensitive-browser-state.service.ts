import { DestroyRef, Injectable, inject, signal } from '@angular/core';
export interface SensitiveIdentity {
    userId: string;
    tenantId: string;
    sessionId: string;
    expiresAt: string;
}
export interface SensitiveLease {
    scope: string;
    generation: number;
}
const EPOCH_KEY = 'algocredito.privacy.epoch';
const LEGACY_PREFIXES = ['algocredito.draft.', 'algocredito.recent.', 'algocredito.favorite.'];
/** Sensitive data lives only in this document's RAM. The cross-tab marker contains no identity/data. */
@Injectable({ providedIn: 'root' })
export class SensitiveBrowserStateService {
    private readonly destroy = inject(DestroyRef);
    private readonly data = new Map<string, unknown>();
    private readonly cleaners = new Set<() => void>();
    private readonly denied = new Set<string>();
    private identity: SensitiveIdentity | null = null;
    private scope = '';
    private generation = 0;
    private expiryTimer: ReturnType<typeof setTimeout> | null = null;
    private epoch = this.readEpoch() ?? '';
    private readonly channel = this.openChannel();
    private readonly blockedState = signal(false);
    readonly blocked = this.blockedState.asReadonly();
    readonly revision = signal(0);
    private readonly boundaryState = signal(0);
    readonly contextVersion = this.boundaryState.asReadonly();
    constructor() {
        this.cleanLegacy();
        this.cleanHistory(true);
        const storage = (event: StorageEvent) => { if (event.key === EPOCH_KEY)
            this.checkEpoch(); };
        const resume = () => { this.cleanHistory(); this.checkEpoch(); this.valid(); };
        window.addEventListener('storage', storage);
        window.addEventListener('pageshow', resume);
        window.addEventListener('popstate', resume);
        window.addEventListener('focus', resume);
        document.addEventListener('visibilitychange', resume);
        this.channel?.addEventListener('message', (event: MessageEvent<unknown>) => { const data = event.data as {
            epoch?: unknown;
            scope?: unknown;
        }; if (typeof data?.scope === 'string' && this.scope && data.scope !== this.scope) {
            this.end(false);
            return;
        } if (typeof data?.epoch === 'string' && data.epoch !== this.epoch) {
            const latest = this.readEpoch();
            if (latest && latest === this.epoch)
                return;
            this.epoch = latest || data.epoch;
            this.end(false);
        } });
        this.destroy.onDestroy(() => { window.removeEventListener('storage', storage); window.removeEventListener('pageshow', resume); window.removeEventListener('popstate', resume); window.removeEventListener('focus', resume); document.removeEventListener('visibilitychange', resume); this.channel?.close(); if (this.expiryTimer)
            clearTimeout(this.expiryTimer); this.data.clear(); });
    }
    private openChannel(): BroadcastChannel | null { try {
        return typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('algocredito.privacy');
    }
    catch {
        return null;
    } }
    private readEpoch(): string | null { try {
        return localStorage.getItem(EPOCH_KEY) ?? '';
    }
    catch {
        return null;
    } }
    private cleanHistory(clearPointer = false): void {
        try {
            const current: unknown = history.state;
            if (!current || typeof current !== 'object') return;
            const next = {...current as Record<string, unknown>};
            const keys = ['accountOpening', 'complianceReturn', ...(clearPointer ? ['accountOpeningToken'] : [])];
            let changed = false;
            for (const key of keys) if (Object.prototype.hasOwnProperty.call(next, key)) { delete next[key]; changed = true; }
            if (changed) history.replaceState(next, '');
        } catch { /* History may be unavailable; old payloads are never consumed. */ }
    }
    private cleanLegacy() { for (const storage of [() => localStorage, () => sessionStorage])
        try {
            const s = storage();
            for (let i = s.length - 1; i >= 0; i--) {
                const key = s.key(i);
                if (key && LEGACY_PREFIXES.some(p => key.startsWith(p)))
                    s.removeItem(key);
            }
        }
        catch { /* Storage denied: no sensitive data is written there. */ } }
    private wipe() { this.data.clear(); this.generation++; this.boundaryState.update(v => v + 1); this.revision.update(v => v + 1); this.cleanLegacy();
        this.cleanHistory(true); for (const clean of this.cleaners)
        try {
            clean();
        }
        catch { /* Other registered cleanup must still run. */ } }
    private checkEpoch() { const epoch = this.readEpoch(); if (epoch !== null && epoch !== this.epoch) {
        this.epoch = epoch;
        this.end(false);
    } }
    activate(identity: SensitiveIdentity) {
        this.checkEpoch();
        const scope = JSON.stringify([identity.userId, identity.tenantId, identity.sessionId]);
        if (!identity.userId || !identity.tenantId || !identity.sessionId || !Number.isFinite(Date.parse(identity.expiresAt)) || Date.parse(identity.expiresAt) <= Date.now()) {
            this.end();
            return;
        }
        if (this.denied.has(scope)) {
            this.end(false);
            return;
        }
        if (this.scope && this.scope !== scope)
            this.end();
        // Solo identificadores y por un canal en memoria: las demás pestañas comparan y no guardan nada.
        if (this.scope !== scope)
            this.channel?.postMessage({ scope });
        this.scope = scope;
        this.identity = identity;
        this.blockedState.set(false);
        if (this.expiryTimer)
            clearTimeout(this.expiryTimer);
        this.expiryTimer = setTimeout(() => { if (Date.parse(identity.expiresAt) <= Date.now())
            this.end();
        else if (this.identity === identity)
            this.activate(identity); }, Math.min(2147483647, Math.max(0, Date.parse(identity.expiresAt) - Date.now())));
    }
    end(broadcast = true) {
        const hadScope = Boolean(this.scope);
        if (this.scope)
            this.denied.add(this.scope);
        this.scope = '';
        this.identity = null;
        this.blockedState.set(true);
        if (this.expiryTimer)
            clearTimeout(this.expiryTimer);
        this.expiryTimer = null;
        this.wipe();
        if (broadcast && hadScope) {
            this.epoch = crypto.randomUUID();
            try {
                localStorage.setItem(EPOCH_KEY, this.epoch);
            }
            catch { }
            this.channel?.postMessage({ epoch: this.epoch });
        }
    }
    private valid() { if (this.identity && Date.parse(this.identity.expiresAt) <= Date.now())
        this.end(); return Boolean(this.identity && this.scope && !this.blockedState()); }
    capture(): SensitiveLease | null { this.checkEpoch(); return this.valid() ? { scope: this.scope, generation: this.generation } : null; }
    matches(lease: SensitiveLease | null): boolean { const active = this.capture(); return Boolean(active && lease && active.scope === lease.scope && active.generation === lease.generation); }
    read<T>(key: string): T | null { if (!this.capture())
        return null; const value = this.data.get(key); try {
        return value === undefined ? null : structuredClone(value) as T;
    }
    catch {
        return null;
    } }
    write(key: string, value: unknown, lease: SensitiveLease | null, notify = true): boolean { if (!this.matches(lease))
        return false; try {
        this.data.set(key, structuredClone(value));
    }
    catch {
        return false;
    } if (notify) this.revision.update(v => v + 1); return true; }
    remove(key: string, lease: SensitiveLease | null) { if (!this.matches(lease))
        return; this.data.delete(key); this.revision.update(v => v + 1); }
    onClear(clean: () => void): () => void { this.cleaners.add(clean); return () => this.cleaners.delete(clean); }
}
