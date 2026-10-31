import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { PoolClient } from 'pg';
import { ZodError } from 'zod';
import { isAdminClient, adminQuery } from './db.js';
import type { AdminPermission, AdminRole } from './rbac.js';

export class AdminError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}

export interface AdminPrincipal {
  adminId: string;
  sessionId: string;
  email: string;
  displayName: string;
  roles: AdminRole[];
  permissions: AdminPermission[];
  reauthenticatedAt: Date | null;
}

export interface AdminRequestContext {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
  principal?: AdminPrincipal;
  sessionToken?: string;
}

declare module 'express-serve-static-core' {
  interface Request { admin?: AdminRequestContext }
}

export function ctx(req: Request): AdminRequestContext {
  if (!req.admin) throw new AdminError(500, 'ADMIN_CONTEXT_MISSING', 'Contexto administrativo no inicializado.');
  return req.admin;
}

export function principal(req: Request): AdminPrincipal {
  const context = ctx(req);
  if (!context.principal) throw new AdminError(401, 'ADMIN_AUTH_REQUIRED', 'Inicia sesión en el panel.');
  return context.principal;
}

export function handler(fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler {
  return (req, res, next) => {
    fn(req, res).then((body) => {
      if (!res.headersSent) {
        if (body === undefined) res.status(204).end();
        else res.json(body);
      }
    }).catch(next);
  };
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) {
      const value = part.slice(index + 1).trim();
      return /^[A-Za-z0-9_-]{20,100}$/.test(value) ? value : null;
    }
  }
  return null;
}

export interface AuditEntry {
  action: string;
  outcome: 'SUCCESS' | 'DENIED' | 'FAILURE';
  adminId?: string | null;
  sessionId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  tenantId?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

/** Bitácora del panel. Con `client` se escribe en la misma transacción que la acción. */
export async function writeAudit(req: Request, entry: AuditEntry, client?: Pick<PoolClient, 'query'>) {
  if(client && !isAdminClient(client as PoolClient)) throw new Error('ADMIN_AUDIT_REQUIRES_ADMIN_DATABASE');
  const context = req.admin;
  const statement = `INSERT INTO platform_admin_audit_log(admin_user_id,session_id,action,outcome,target_type,target_id,
      subject_tenant_id,reason,request_id,ip_address,user_agent,metadata)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,NULLIF($10,'')::inet,$11,$12) RETURNING id::text`;
  const values = [
    entry.adminId ?? context?.principal?.adminId ?? null,
    entry.sessionId ?? context?.principal?.sessionId ?? null,
    entry.action, entry.outcome, entry.targetType ?? null, entry.targetId ?? null, entry.tenantId ?? null,
    entry.reason?.slice(0, 1000) ?? null, context?.requestId ?? randomUUID(),
    (context?.ip ?? '').replace(/^::ffff:/, ''), context?.userAgent?.slice(0, 300) ?? null, entry.metadata ?? {}
  ];
  const result = client ? await client.query(statement, values) : await adminQuery(statement, values);
  return result.rows[0].id as string;
}

const POSTGRES_MESSAGES: Record<string, [number, string]> = {
  ADMIN_EFFECT_RECONCILIATION_REQUIRED: [409, 'La acción ya pudo producir efecto. Confirma su resultado antes de cancelarla.'],
  PLATFORM_ADMIN_SELF_APPROVAL: [409, 'Quien solicitó no puede aprobar ni rechazar la misma solicitud.'],
  PLATFORM_ADMIN_SELF_EXECUTION: [409, 'Quien solicitó no puede ejecutar la misma solicitud.'],
  PLATFORM_ADMIN_REQUEST_TRANSITION_INVALID: [409, 'La solicitud no admite esa transición.'],
  PLATFORM_ADMIN_REQUEST_STALE: [409, 'La solicitud cambió. Vuelve a consultarla.'],
  PLATFORM_ADMIN_REQUEST_REQUESTER_ONLY: [409, 'Solo quien la solicitó puede hacer ese cambio.'],
  PLATFORM_ADMIN_IDENTITY_VERIFICATION_REQUIRED: [409, 'El reset de MFA exige una verificación de identidad independiente.'],
  PLATFORM_ADMIN_IDENTITY_VERIFICATION_INVALID: [409, 'La verificación de identidad debe hacerla otra persona, con método y referencia.'],
  PLATFORM_ADMIN_ROLE_GRANT_IMMUTABLE: [409, 'La concesión de rol no admite ese cambio.']
};

export function errorHandler(error: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = req.admin?.requestId ?? randomUUID();
  res.setHeader('X-Request-Id', requestId);
  if (error instanceof AdminError) {
    res.status(error.status).json({ code: error.code, message: error.message, ...(error.details ?? {}), requestId });
    return;
  }
  const parserType = (error as { type?: string }).type;
  if (parserType === 'entity.parse.failed' || parserType === 'entity.too.large' || parserType === 'encoding.unsupported') {
    res.status(parserType === 'entity.too.large' ? 413 : 400).json({ code: 'INVALID_BODY', message: 'El cuerpo de la solicitud no es válido.', requestId });
    return;
  }
  if (error instanceof ZodError) {
    res.status(400).json({ code: 'VALIDATION_FAILED', message: 'Datos inválidos.',
      issues: error.issues.slice(0, 10).map((issue) => ({ path: issue.path.join('.'), message: issue.message })), requestId });
    return;
  }
  const status = (error as { status?: number; statusCode?: number }).status ?? (error as { statusCode?: number }).statusCode;
  const code = (error as { code?: string }).code;
  if (typeof status === 'number' && status >= 400 && status < 500 && typeof code === 'string' && /^[A-Z_]+$/.test(code)) {
    res.status(status).json({ code, message: (error as Error).message, requestId });
    return;
  }
  const message = (error as { message?: string }).message ?? '';
  const known = POSTGRES_MESSAGES[message];
  if (known) {
    res.status(known[0]).json({ code: message, message: known[1], requestId });
    return;
  }
  if (code === '23505') {
    res.status(409).json({ code: 'CONFLICT', message: 'El registro ya existe o hay una operación equivalente en curso.', requestId });
    return;
  }
  if (code === '40001' || code === '40P01' || code === '55P03') {
    res.status(409).json({ code: 'CONCURRENT_UPDATE', message: 'Otra operación modificó el registro. Intenta de nuevo.', requestId });
    return;
  }
  // Nunca se devuelven mensajes de PostgreSQL ni trazas.
  console.error(JSON.stringify({ level: 'error', event: 'admin.unhandled', requestId, code: code ?? null,
    message: message.slice(0, 200) }));
  res.status(500).json({ code: 'INTERNAL_ERROR', message: 'Error interno del panel.', requestId });
}
