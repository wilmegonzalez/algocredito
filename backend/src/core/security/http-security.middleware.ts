import type { NextFunction, Request, RequestHandler, Response } from 'express';

interface RateLimitOptions {
  windowMs: number;
  max: number;
  scope: string;
  key?: (req: Request) => string;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const MAX_TRACKED_KEYS = 10_000;

export function browserOriginAllowed(
  origin: string | undefined,
  fetchSite: string | undefined,
  allowedOrigins: ReadonlySet<string>
): boolean {
  if (origin) return allowedOrigins.has(origin);
  return fetchSite !== 'cross-site';
}

export function rateLimit(options: RateLimitOptions): RequestHandler {
  const entries = new Map<string, RateLimitEntry>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const key = `${options.scope}:${options.key?.(req) ?? req.ip ?? req.socket.remoteAddress ?? 'unknown'}`;
    let entry = entries.get(key);

    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + options.windowMs };
      entries.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, options.max - entry.count);
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

    res.setHeader('RateLimit-Limit', String(options.max));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(retryAfterSeconds));

    if (entry.count > options.max) {
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        message: 'Demasiadas solicitudes. Espera un momento e intenta nuevamente.'
      });
      return;
    }

    if (entries.size > MAX_TRACKED_KEYS) {
      for (const [storedKey, storedEntry] of entries) {
        if (storedEntry.resetAt <= now || entries.size > MAX_TRACKED_KEYS) {
          entries.delete(storedKey);
        }
      }
    }

    next();
  };
}

export function readCookie(req: Request, name: string): string | undefined {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return undefined;

  for (const pair of cookieHeader.split(';')) {
    const separator = pair.indexOf('=');
    if (separator === -1) continue;
    const key = pair.slice(0, separator).trim();
    if (key !== name) continue;
    try {
      return decodeURIComponent(pair.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}
