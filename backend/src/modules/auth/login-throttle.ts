import { createHash } from 'node:crypto';

/**
 * Límite de contraseñas fallidas por cuenta.
 *
 * El limitador de autenticación cuenta por dirección, así que una contraseña
 * probada desde muchas direcciones no encontraba freno (el MFA sí tiene el suyo).
 * Cuenta por identificador escrito, exista o no: responder distinto delataría qué
 * cuentas existen. El umbral supera al de una sola dirección para que quien bloquee
 * a otro necesite varias, y el bloqueo no afecta a la recuperación ni a las llaves
 * de acceso. Es por proceso, como el limitador existente: con varias instancias el
 * umbral efectivo se multiplica.
 */
export interface FailedLoginThrottleOptions {
  maxFailures: number;
  windowMs: number;
  maxTrackedKeys: number;
  now: () => number;
}

export class FailedLoginThrottle {
  private readonly entries = new Map<string, { failures: number; resetAt: number }>();

  constructor(private readonly options: FailedLoginThrottleOptions) {}

  /** No se guarda el identificador en claro: suele ser un correo. */
  private key(identifier: string): string {
    return createHash('sha256').update(identifier).digest('base64url');
  }

  retryAfterSeconds(identifier: string): number {
    const entry = this.entries.get(this.key(identifier));
    const now = this.options.now();
    if (!entry || entry.resetAt <= now || entry.failures < this.options.maxFailures) return 0;
    return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
  }

  recordFailure(identifier: string): void {
    const key = this.key(identifier);
    const now = this.options.now();
    const entry = this.entries.get(key);
    if (!entry || entry.resetAt <= now) this.entries.set(key, { failures: 1, resetAt: now + this.options.windowMs });
    else entry.failures += 1;
    if (this.entries.size > this.options.maxTrackedKeys) this.evict(now);
  }

  clear(identifier: string): void {
    this.entries.delete(this.key(identifier));
  }

  /** Primero lo vencido; si no basta, lo más antiguo, para que la memoria no crezca. */
  private evict(now: number): void {
    for (const [key, entry] of this.entries) if (entry.resetAt <= now) this.entries.delete(key);
    for (const key of this.entries.keys()) {
      if (this.entries.size <= this.options.maxTrackedKeys) break;
      this.entries.delete(key);
    }
  }
}

export const failedLoginThrottle = new FailedLoginThrottle({
  maxFailures: 30,
  windowMs: 15 * 60_000,
  maxTrackedKeys: 50_000,
  now: () => Date.now()
});
