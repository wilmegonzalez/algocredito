/** Bounded pre-transaction backpressure; no SQL, tenant authority or monetary queue. */
export interface AdmissionOptions {
  active: number;
  perTenant: number;
  queued: number;
  queuedPerTenant: number;
  waitMs: number;
}
export interface AdmissionLease { release(): void }
interface Waiter {
  resolve: (lease: AdmissionLease) => void;
  reject: (error: Error) => void;
  started: number;
  cleanup(): void;
}
interface TenantState { active: number; waiting: Waiter[] }

export function admissionError(code: string): Error {
  return Object.assign(new Error('El servicio está ocupado. Espera un momento e intenta nuevamente.'), {
    status: 503, code
  });
}

export class FairDatabaseAdmission {
  private readonly tenants = new Map<string, TenantState>();
  private readonly ready: string[] = [];
  private active = 0;
  private queued = 0;
  private peakActive = 0;
  private peakQueued = 0;
  private admitted = 0;
  private readonly rejected: Record<string, number> = {};
  private readonly waits: number[] = [];
  private cursor = 0;

  constructor(private readonly limits: AdmissionOptions) {
    for (const [name, value] of Object.entries(limits)) {
      if (!Number.isSafeInteger(value) || value < (name === 'queued' || name === 'queuedPerTenant' ? 0 : 1)) {
        throw new Error('Invalid database admission limits');
      }
    }
    if (limits.perTenant > limits.active) throw new Error('Tenant admission exceeds global admission');
  }

  private fail(code: string) {
    this.rejected[code] = (this.rejected[code] ?? 0) + 1;
    return admissionError(code);
  }

  private prune(key: string, state: TenantState) {
    if (state.waiting.length === 0) {
      const index = this.ready.indexOf(key);
      if (index !== -1) this.ready.splice(index, 1);
      if (state.active === 0) this.tenants.delete(key);
    }
  }

  private grant(key: string, state: TenantState, started: number): AdmissionLease {
    this.active++; state.active++; this.admitted++;
    this.peakActive = Math.max(this.peakActive, this.active);
    const wait = Math.max(0, performance.now() - started);
    if (this.waits.length < 512) this.waits.push(wait);
    else { this.waits[this.cursor] = wait; this.cursor = (this.cursor + 1) % 512; }
    let released = false;
    return { release: () => {
      if (released) return;
      released = true;
      this.active--; state.active--;
      this.prune(key, state);
      this.drain();
    } };
  }

  private drain() {
    while (this.active < this.limits.active) {
      const index = this.ready.findIndex(key => this.tenants.get(key)!.active < this.limits.perTenant);
      if (index === -1) return;
      const key = this.ready.splice(index, 1)[0]!;
      const state = this.tenants.get(key)!;
      const waiter = state.waiting.shift()!;
      this.queued--; waiter.cleanup();
      if (state.waiting.length) this.ready.push(key); // Round robin among eligible tenants.
      waiter.resolve(this.grant(key, state, waiter.started));
    }
  }

  acquire(key: string, signal?: AbortSignal): Promise<AdmissionLease> {
    if (signal?.aborted) return Promise.reject(this.fail('DATABASE_REQUEST_ABORTED'));
    const started = performance.now();
    const state = this.tenants.get(key) ?? { active: 0, waiting: [] };
    if (this.active < this.limits.active && state.active < this.limits.perTenant && !state.waiting.length) {
      this.tenants.set(key, state);
      return Promise.resolve(this.grant(key, state, started));
    }
    if (this.queued >= this.limits.queued) return Promise.reject(this.fail('DATABASE_QUEUE_FULL'));
    if (state.waiting.length >= this.limits.queuedPerTenant) return Promise.reject(this.fail('DATABASE_TENANT_BUSY'));
    this.tenants.set(key, state);
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout;
      const cancel = (code: string) => {
        const index = state.waiting.indexOf(waiter);
        if (index === -1) return; // A leased transaction is never cancelled here.
        state.waiting.splice(index, 1); this.queued--; waiter.cleanup();
        this.prune(key, state); reject(this.fail(code));
      };
      const aborted = () => cancel('DATABASE_REQUEST_ABORTED');
      const waiter: Waiter = { resolve, reject, started, cleanup: () => {
        clearTimeout(timer); signal?.removeEventListener('abort', aborted);
      } };
      timer = setTimeout(() => cancel('DATABASE_QUEUE_TIMEOUT'), this.limits.waitMs);
      signal?.addEventListener('abort', aborted, { once: true });
      state.waiting.push(waiter); this.queued++;
      this.peakQueued = Math.max(this.peakQueued, this.queued);
      if (!this.ready.includes(key)) this.ready.push(key);
    });
  }

  snapshot() {
    const sorted = [...this.waits].sort((a, b) => a - b);
    const p = (q: number) => sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)] ?? 0;
    return {
      limits: { ...this.limits }, active: this.active, queued: this.queued,
      peakActive: this.peakActive, peakQueued: this.peakQueued, trackedTenants: this.tenants.size,
      admitted: this.admitted, rejected: { ...this.rejected },
      recentWaitMs: { p50: p(.5), p95: p(.95), p99: p(.99) }
    };
  }
}
