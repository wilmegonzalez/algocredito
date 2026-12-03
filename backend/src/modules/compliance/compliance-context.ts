import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { authOf } from '../../shared/http/request-helpers.js';
import { complianceRepository as repository, confidentialAccess, recordComplianceEvent, type ConfidentialAccess } from './compliance.repository.js';

export { confidentialAccess, recordComplianceEvent } from './compliance.repository.js';
export type { ComplianceEvent, ConfidentialAccess } from './compliance.repository.js';

/**
 * Contexto compartido de Cumplimiento (197).
 *
 * - `app.compliance_actor` identifica a la persona autenticada ante las guardas
 *   y las políticas confidenciales de PostgreSQL. Solo se fija desde la sesión.
 * - Los eventos van a `compliance_audit_events`: de solo añadir, encadenados y
 *   fuera de la depuración de 24 meses de la bitácora general (Ley 155-17 art. 43).
 * - El acceso confidencial (casos y ROS, desde C5/C6) no depende de permisos ni
 *   del comodín del propietario: solo de una designación de oficial vigente.
 */
export class ComplianceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
  }
}

export function fail(status: number, code: string, message: string, details?: unknown): never {
  throw new ComplianceError(status, code, message, details);
}

export async function setComplianceActor(db: PoolClient, userId: string): Promise<void> {
  await db.query(`SELECT set_config('app.compliance_actor', $1, true)`, [userId]);
}

/** Transacción de empresa con la identidad de cumplimiento fijada. */
export function withCompliance<T>(req: Request, work: (db: PoolClient) => Promise<T>, options?: { readOnlySnapshot?: boolean }) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async (db) => {
    await setComplianceActor(db, auth.userId);
    return work(db);
  }, options);
}

/**
 * Puerta del área confidencial. Un intento sin designación vigente queda en la
 * bitácora de cumplimiento (en su propia transacción, para que no se pierda con
 * el rechazo) y responde 403 sin revelar contenido.
 */
export async function assertConfidentialAccess(req: Request): Promise<ConfidentialAccess> {
  const auth = authOf(req);
  const access = await withCompliance(req, (db) => confidentialAccess(db, auth.tenantId, auth.userId));
  if (access.hasAccess) return access;
  await withCompliance(req, (db) => recordComplianceEvent(db, auth.tenantId, auth.userId, {
    action: 'CONFIDENTIAL_ACCESS_DENIED', entityType: 'confidential-area', recordClass: 'COMPLIANCE_AUDIT'
  }));
  return fail(403, 'COMPLIANCE_CONFIDENTIAL_ACCESS_REQUIRED',
    'El área confidencial solo está disponible para el oficial de cumplimiento designado y confirmado. Los permisos generales no la habilitan.');
}
