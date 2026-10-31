import { downloadInstitutionEvidence, reviewInstitutionEvidence, evidenceVersionSchema, evidenceReviewSchema } from './services/institution-evidence.service.js';
import { adminPasskeyLoginRouter, adminPasskeySessionRouter } from './passkeys.js';
import { randomUUID } from 'node:crypto';
import express, { Router, type Express, type Request, type RequestHandler, type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import { rateLimit } from '../core/security/http-security.middleware.js';
import { adminAuthRouter, adminSessionRouter, authenticate, requireCsrf, requirePermission, requireRecentReauth } from './auth.js';
import type { AdminConfig } from './config.js';
import { AdminError, errorHandler, handler, writeAudit } from './http.js';
import { addressAllowed, clientAddress } from './network.js';
import * as institutions from './services/institutions.service.js';
import * as platform from './services/platform.service.js';
import * as requests from './services/requests.service.js';
import * as savings from './services/savings.service.js';
import * as tenants from './services/tenants.service.js';
import * as users from './services/users.service.js';

/** Denegación por red antes de cualquier otra cosa (también /auth). */
function networkGate(config: AdminConfig): RequestHandler {
  return (req, res, next) => {
    const ip = clientAddress(req.socket.remoteAddress, req.get('X-Real-IP') ?? undefined, config.ADMIN_TRUSTED_PROXY ?? null);
    req.admin = { requestId: randomUUID(), ip, userAgent: req.get('user-agent') ?? null };
    res.setHeader('X-Request-Id', req.admin.requestId);
    if (!addressAllowed(ip, config.allowedCidrs)) {
      writeAudit(req, { action: 'ADMIN_NETWORK_DENIED', outcome: 'DENIED', metadata: { path: req.path.slice(0, 120) } })
        .catch(() => undefined);
      res.status(403).json({ code: 'ADMIN_NETWORK_DENIED', message: 'Acceso no permitido desde esta red.' });
      return;
    }
    next();
  };
}

/** Las mutaciones solo llegan desde el origen del panel (además del CSRF de sesión). */
function sameOrigin(config: AdminConfig): RequestHandler {
  return (req, _res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) { next(); return; }
    const origin = req.get('Origin');
    const site = req.get('Sec-Fetch-Site');
    if ((origin && origin !== config.ADMIN_PUBLIC_ORIGIN) || (!origin && site && site !== 'same-origin')) {
      next(new AdminError(403, 'ADMIN_ORIGIN_REJECTED', 'Origen no permitido para el panel.'));
      return;
    }
    next();
  };
}

function reauth(config: AdminConfig): RequestHandler {
  return (req, _res, next) => {
    try { requireRecentReauth(config, req); next(); } catch (error) { next(error); }
  };
}

function idOf(req: Request, name: string): string {
  const value = req.params[name];
  return typeof value === 'string' ? value : '';
}

export function createAdminApp(config: AdminConfig): Express {
  const app = express();
  app.disable('x-powered-by');
  // Nunca se confía en X-Forwarded-*: la dirección del cliente la resuelve networkGate.
  app.set('trust proxy', false);
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    referrerPolicy: { policy: 'no-referrer' },
    strictTransportSecurity: config.cookieSecure ? { maxAge: 31_536_000, includeSubDomains: true } : false
  }));
  app.use(networkGate(config));
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  });
  app.use(rateLimit({ windowMs: 60_000, max: config.ADMIN_RATE_LIMIT_MAX, scope: 'admin-api',
    key: (req) => req.admin?.ip ?? 'unknown' }));
  app.use(express.json({ limit: '32kb', strict: true }));

  app.get('/admin-api/health', (_req, res) => { res.json({ status: 'ok', service: 'algocredito-admin' }); });

  const authLimiter = rateLimit({ windowMs: 15 * 60_000, max: config.ADMIN_AUTH_RATE_LIMIT_MAX, scope: 'admin-auth',
    key: (req) => `${req.path}:${req.admin?.ip ?? 'unknown'}` });
  const api = Router();
  api.use(sameOrigin(config));
  api.use(adminAuthRouter(config, authLimiter));
  api.use(adminPasskeyLoginRouter(config, authLimiter));

  const secured = Router();
  secured.use(authenticate(config));
  secured.use(requireCsrf());
  secured.use(adminSessionRouter(config, authLimiter));
  secured.use(adminPasskeySessionRouter(config, authLimiter));

  secured.get('/dashboard', requirePermission('dashboard.view'), handler(() => platform.dashboard()));
  secured.get('/platform/status', requirePermission('platform.status.view'), handler(() => platform.platformStatus()));
  secured.get('/settings', requirePermission('settings.view'), handler(async () => platform.settingsView(config)));

  secured.get('/tenants', requirePermission('tenants.view'), handler((req) => tenants.listTenants(tenants.tenantListSchema.parse(req.query))));
  secured.get('/tenants/:tenantId', requirePermission('tenants.view'), handler(async (req) => ({
    ...await tenants.tenantDetail(idOf(req, 'tenantId')),
    sharedTaxId: await tenants.tenantsSharingTaxId(idOf(req, 'tenantId'))
  })));
  secured.get('/tenants/:tenantId/subscription', requirePermission('subscriptions.view'),
    handler((req) => platform.subscriptionView(idOf(req, 'tenantId'))));

  secured.get('/users', requirePermission('users.view'), handler((req) => users.searchUsers(users.userSearchSchema.parse(req.query))));
  secured.get('/users/:userId', requirePermission('users.view'), handler((req) => users.userDetail(idOf(req, 'userId'))));
  secured.post('/users/:userId/sessions/revoke', requirePermission('users.sessions.revoke'), reauth(config),
    handler((req) => users.revokeUserSessions(req, idOf(req, 'userId'), users.reasonBody.parse(req.body).reason)));
  secured.post('/users/:userId/password-recovery', requirePermission('users.recovery.initiate'),
    handler((req) => users.initiatePasswordRecovery(req, config, idOf(req, 'userId'), users.reasonBody.parse(req.body).reason)));

  secured.get('/requests', requirePermission('requests.view'),
    handler((req) => requests.listRequests(req, requests.listRequestsSchema.parse(req.query))));
  secured.get('/requests/:requestId', requirePermission('requests.view'), handler((req) => requests.requestDetail(req, idOf(req, 'requestId'))));
  secured.post('/requests', requirePermission('requests.view'),
    handler((req) => requests.createRequest(req, config, requests.createRequestSchema.parse(req.body))));
  secured.post('/requests/:requestId/transition', requirePermission('requests.view'),
    handler((req) => requests.transitionRequest(req, idOf(req, 'requestId'), requests.transitionSchema.parse(req.body))));
  secured.post('/requests/:requestId/execute', requirePermission('requests.view'),
    handler((req) => requests.executeRequest(req, config, idOf(req, 'requestId'), requests.executeSchema.parse(req.body).expectedVersion)));

  secured.get('/savings', requirePermission('savings.view'),
    handler((req) => savings.savingsQueue(tenants.pageSchema.strict().parse(req.query))));
  secured.get('/savings/:tenantId', requirePermission('savings.view'), handler((req) => savings.savingsTenant(idOf(req, 'tenantId'))));
  secured.get('/institutions/pending', requirePermission('institutions.view'),
    handler((req) => institutions.pendingLinks(tenants.pageSchema.strict().parse(req.query))));
  secured.get('/institutions/:tenantId', requirePermission('institutions.view'), handler((req) => institutions.tenantLinks(idOf(req, 'tenantId'))));
  secured.get('/institutions/:tenantId/documents/:documentId', requirePermission('institutions.view'),
    handler((req) => institutions.linkDocument(req, idOf(req, 'tenantId'), idOf(req, 'documentId'))));
  secured.post('/institutions/:tenantId/links/:linkId/documents/:documentId/download', requirePermission('institutions.view'), reauth(config), handler(async(req,res)=>{
    const data=evidenceVersionSchema.parse(req.body);
    const result=await downloadInstitutionEvidence(req,idOf(req,'tenantId'),idOf(req,'linkId'),idOf(req,'documentId'),data.expectedVersion);
    res.set({'Content-Type':result.mimeType,'Content-Disposition':`attachment; filename="evidencia.${result.extension}"`,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"sandbox; default-src 'none'",'Referrer-Policy':'no-referrer'});
    res.send(result.bytes);
  }));
  secured.post('/institutions/:tenantId/links/:linkId/review', requirePermission('institutions.decide'), reauth(config), handler(req=>reviewInstitutionEvidence(req,idOf(req,'tenantId'),idOf(req,'linkId'),evidenceReviewSchema.parse(req.body))));
  secured.post('/institutions/:tenantId/links/:linkId/decision', requirePermission('institutions.decide'), reauth(config),
    handler((req) => institutions.decide(req, idOf(req, 'tenantId'), idOf(req, 'linkId'), institutions.decisionSchema.parse(req.body))));

  secured.get('/audit', requirePermission('audit.view'), handler((req) => platform.auditLog(platform.auditQuerySchema.parse(req.query))));

  secured.get('/security/admins', requirePermission('security.view'), handler(() => platform.listAdmins()));
  secured.get('/security/sessions', requirePermission('security.view'), handler(() => platform.adminSessions()));
  secured.post('/security/sessions/:sessionId/revoke', requirePermission('security.view'), reauth(config),
    handler((req) => platform.revokeAdminSession(req, idOf(req, 'sessionId'), users.reasonBody.parse(req.body).reason)));
  secured.post('/security/admins', requirePermission('security.admins.manage'), reauth(config),
    handler((req) => platform.createAdmin(req, config, platform.createAdminSchema.parse(req.body))));
  secured.post('/security/admins/:adminId/roles/grant', requirePermission('security.admins.manage'), reauth(config),
    handler((req) => platform.grantRole(req, idOf(req, 'adminId'), platform.roleChangeSchema.parse(req.body))));
  secured.post('/security/admins/:adminId/roles/revoke', requirePermission('security.admins.manage'), reauth(config),
    handler((req) => platform.revokeRole(req, idOf(req, 'adminId'), platform.roleChangeSchema.parse(req.body))));
  secured.post('/security/admins/:adminId/status', requirePermission('security.admins.manage'), reauth(config),
    handler((req) => platform.setAdminStatus(req, idOf(req, 'adminId'), platform.statusChangeSchema.parse(req.body))));

  api.use(secured);
  app.use('/admin-api', api);
  app.use((_req, res) => { res.status(404).json({ code: 'NOT_FOUND', message: 'Ruta no encontrada.' }); });
  // Includes denials in session/CSRF/RBAC/reauth middleware, before the service runs.
  const evidenceDenial:ErrorRequestHandler=(error,req,res,next)=>{
    const match=/^\/admin-api\/institutions\/([0-9a-f-]{36})\/links\/([0-9a-f-]{36})(?:\/documents\/([0-9a-f-]{36})\/download|\/(review|decision))$/.exec(req.path);
    if(!match){next(error);return;}
    const valid=(v:string|undefined)=>v&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v)?v:null;
    writeAudit(req,{action:'INSTITUTION_OPERATION_DENIED',outcome:'DENIED',tenantId:valid(match[1]),targetType:'institution_link',targetId:valid(match[2]),metadata:{documentId:valid(match[3]),operation:match[4]??'download',code:error instanceof AdminError?error.code:'OPERATION_FAILED'}})
      .then(()=>next(error),()=>errorHandler(new AdminError(503,'INSTITUTION_AUDIT_UNAVAILABLE','No se pudo registrar la auditoría obligatoria. La operación permanece bloqueada.'),req,res,next));
  };
  app.use(evidenceDenial);
  app.use(errorHandler);
  return app;
}
