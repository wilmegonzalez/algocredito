import cors from 'cors';
import { metricsMiddleware, startEventLoopMonitor } from './core/http/metrics.js';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { randomUUID } from 'node:crypto';
import { config } from './core/config/environment.js';
import { APPLICATION_VERSION } from './core/config/runtime-info.js';
import { pool } from './core/database/database.js';
import { errorHandler } from './core/http/error.middleware.js';
import { runWithRequestContext } from './core/http/request-context.js';
import {
  browserOriginAllowed,
  rateLimit
} from './core/security/http-security.middleware.js';
import { apiRouter } from './modules/api.routes.js';
import { authRouter } from './modules/auth.routes.js';
import { internalPlatformRouter } from './modules/internal-platform/internal-platform.routes.js';
import { subscriptionWebhooksRouter } from './modules/subscriptions/subscription-webhooks.routes.js';
import type { InternalPlatformRequest } from './modules/internal-platform/internal-platform.types.js';
import {
  checkClamAvHealth,
  ClamAvScannerError
} from './shared/malware-scanner.js';

export function createApp() {
  const app = express();
  const allowedOrigins = new Set(config.WEB_ORIGINS);
  const apiRateLimiter = rateLimit({
    windowMs: config.API_RATE_LIMIT_WINDOW_MS,
    max: config.API_RATE_LIMIT_MAX,
    scope: 'api'
  });

  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY ? 'loopback' : false);
  startEventLoopMonitor();
  app.use(metricsMiddleware);
  app.use((req, res, next) => {
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.locals.requestStartedAt = performance.now();
    res.setHeader('X-Request-Id', requestId);
    const waiting = new AbortController();
    const abort = () => waiting.abort();
    req.once('aborted', abort);
    res.once('close', () => {
      req.removeListener('aborted', abort);
      if (!res.writableFinished) waiting.abort();
    });
    runWithRequestContext({
      requestId,
      abortSignal: waiting.signal,
      ipAddress: req.ip,
      userAgent: req.get('user-agent')
    }, next);
  });
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'none'"],
        baseUri: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'none'"]
      }
    },
    crossOriginResourcePolicy: { policy: 'same-site' },
    strictTransportSecurity: config.NODE_ENV === 'production'
      ? { maxAge: 31_536_000, includeSubDomains: true }
      : false
  }));
  app.use(
    '/internal/platform',
    morgan(config.NODE_ENV === 'production'
      ? ':method :status :response-time ms :res[content-length]'
      : 'dev'),
    express.raw({
      limit: '100kb',
      type: 'application/json',
      verify: (req, _res, buffer) => {
        (req as InternalPlatformRequest).rawBody = Buffer.from(buffer);
      }
    }),
    internalPlatformRouter
  );
  app.use('/internal/platform', (_req, res) => {
    res.status(404).json({ message: 'Ruta interna no encontrada.' });
  });
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    const fetchSite = req.get('sec-fetch-site');
    if (!browserOriginAllowed(origin, fetchSite, allowedOrigins)) {
      res.status(403).json({ message: 'Origen no permitido.' });
      return;
    }
    // API puede vivir en otro FQDN. CORS mantiene allowlist exacta; CORP
    // `same-site` bloquearía respuestas válidas cuando ambos FQDN no comparten
    // registrable domain.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    next();
  });
  app.use(cors({
    origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type', 'Authorization', 'DPoP', 'Idempotency-Key',
      'X-Branch-Id',
      'X-Original-File-Name', 'X-Document-Type', 'X-Document-Title',
      'X-Signature-Status',
      'X-Requirement-Code', 'X-Guarantee-Target-Type',
      'X-Guarantee-Target-Id',
      'X-Issuing-Country', 'X-Expires-On'
    ],
    exposedHeaders: [
      'DPoP-Nonce', 'X-Request-Id', 'RateLimit-Limit',
      'RateLimit-Remaining', 'RateLimit-Reset', 'Retry-After'
    ],
    maxAge: 600
  }));
  app.post('/api/reports/governance/proposals', express.json({ limit: '600kb', strict: true, type: 'application/json' }));
  app.use(express.json({ limit: '100kb', strict: true, type: 'application/json' }));
  app.use(morgan(config.NODE_ENV === 'production'
    ? ':method :status :response-time ms :res[content-length]'
    : 'dev'));
  app.use('/api', apiRateLimiter);

  // Vivo: el proceso responde. No toca la base: un balanceador que lo use
  // no debe reiniciar el proceso porque la base esté momentáneamente lenta.
  app.get('/api/health/live', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/api/health', async (_req, res, next) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch (error) {
      next(error);
    }
  });
  /**
   * Readiness: ¿puede este proceso atender tráfico real?
   *
   * Público, así que responde solo lo que un balanceador necesita: estado,
   * versión de la aplicación y del esquema. Nunca expone la URL de la base,
   * rutas internas ni el detalle del error.
   */
  app.get('/api/health/readiness', async (_req, res) => {
    const checks: Record<string, 'ok' | 'error'> = {};
    let schemaVersion = 0;
    try {
      await pool.query('SELECT 1');
      checks.database = 'ok';
      /*
       * El máximo no basta: no ve un hueco.
       *
       * Si la 080 se aplica antes que la 079 —cosa que pasa en cuanto dos
       * ramas van en paralelo—, el máximo ya vale 80 y esta comprobación dice
       * «listo» mientras las tablas de la 079 no existen. Ocurrió: entre las
       * 18:07 y las 18:08 del 22 de agosto la base tenía la 80 registrada y
       * la 79 sin aplicar, y nada lo indicaba.
       *
       * `faltantes` cuenta las versiones ausentes entre la primera y la
       * última registrada. Un despliegue completo no tiene ninguna.
       */
      const applied = await pool.query(
        `WITH state AS (
           SELECT coalesce(max(version), 0)::int AS version,
                  count(*) FILTER (
                    WHERE name ~ '^baseline_v[0-9]{3,}$'
                  )::int AS baseline_count,
                  max(version) FILTER (
                    WHERE name ~ '^baseline_v[0-9]{3,}$'
                  )::int AS baseline_version,
                  max(substring(name FROM 'baseline_v([0-9]+)')::int)
                    FILTER (WHERE name ~ '^baseline_v[0-9]{3,}$')::int
                    AS baseline_name_version,
                  min(version)::int AS minimum_version
             FROM schema_migrations
         )
         SELECT state.version,
                (
                  SELECT count(*)::int
                    FROM generate_series(
                      CASE WHEN state.baseline_count = 1
                        THEN state.baseline_version ELSE 1 END,
                      state.version
                    ) AS expected
                   WHERE NOT EXISTS (
                     SELECT 1 FROM schema_migrations gap
                      WHERE gap.version = expected
                   )
                ) AS missing,
                (
                  state.baseline_count > 1
                  OR (
                    state.baseline_count = 1
                    AND (
                      state.baseline_version <> state.baseline_name_version
                      OR state.minimum_version < state.baseline_version
                    )
                  )
                ) AS baseline_invalid
           FROM state`
      );
      schemaVersion = applied.rows[0].version as number;
      const missingMigrations = applied.rows[0].missing as number;
      const baselineInvalid = applied.rows[0].baseline_invalid as boolean;
      checks.schema =
        schemaVersion >= config.EXPECTED_SCHEMA_VERSION
          && missingMigrations === 0
          && !baselineInvalid
          ? 'ok'
          : 'error';
    } catch {
      checks.database = 'error';
      checks.schema = 'error';
    }
    if (config.MALWARE_SCANNER === 'disabled') {
      checks.scanner = 'ok';
    } else {
      try {
        const health = await checkClamAvHealth();
        checks.scanner = health.status === 'ok' ? 'ok' : 'error';
      } catch {
        checks.scanner = 'error';
      }
    }
    const ready = Object.values(checks).every((value) => value === 'ok');
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not-ready',
      version: APPLICATION_VERSION,
      schemaVersion,
      expectedSchemaVersion: config.EXPECTED_SCHEMA_VERSION,
      checks
    });
  });
  app.get('/api/health/scanner', async (_req, res) => {
    try {
      const health = await checkClamAvHealth();
      res.json({
        status: health.status,
        scanner: health.status === 'ok' ? 'available' : 'disabled'
      });
    } catch (error) {
      const message = error instanceof ClamAvScannerError
        ? error.message
        : 'El servicio de análisis de archivos no está disponible.';
      res.status(503).json({
        status: 'unavailable',
        scanner: 'unavailable',
        message,
        requestId: String(res.locals.requestId ?? 'sin-id')
      });
    }
  });
  app.use('/api/subscription-webhooks', subscriptionWebhooksRouter);
  app.use('/api/auth', authRouter);
  app.use('/api', apiRouter);
  app.use((_req, res) => res.status(404).json({ message: 'Ruta no encontrada.' }));
  app.use(errorHandler);

  return app;
}
