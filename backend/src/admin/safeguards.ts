import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { integrationTx } from './db.js';
import { AdminError, principal } from './http.js';
import type { AdminRole } from './rbac.js';

/**
 * Controles transversales de la recuperación de cuentas (auditoría de seguridad
 * 2026-10-31). Ninguno concede acceso: solo deniegan cuando la autoridad, la
 * independencia o la vigencia de una decisión no se pueden demostrar.
 */

const normalize = (email: string) => email.trim().toLowerCase();

/** Una persona del panel nunca usa sus privilegios sobre una cuenta pública con su propio correo. */
export function assertNotSelfTarget(req: Request, userEmail: string | null | undefined) {
  if (userEmail && normalize(userEmail) === normalize(principal(req).email)) {
    throw new AdminError(409, 'ADMIN_SELF_TARGET', 'No puedes usar el panel sobre tu propia cuenta de empresa: otra persona debe atenderla.');
  }
}

/**
 * Un cambio reciente del correo o usuario de acceso (lo registra el API público con
 * MEMBER_LOGIN_IDENTITY_CHANGED) abre un período de enfriamiento: soporte no envía
 * enlaces ni restablece factores mientras el titular anterior puede advertir el cambio.
 */
export async function identityChangedWithin(userId: string, hours: number): Promise<boolean> {
  return integrationTx(async (client) => {
    const memberships = (await client.query<{ id: string; tenant_id: string }>(
      'SELECT id,tenant_id FROM admin_integration_memberships_179() WHERE user_id=$1', [userId])).rows;
    for (const membership of memberships) {
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [membership.tenant_id]);
      const found = await client.query(`SELECT 1 FROM audit_logs WHERE tenant_id=$1 AND action='MEMBER_LOGIN_IDENTITY_CHANGED'
          AND entity_type='membership' AND entity_id=$2 AND created_at>now()-make_interval(hours=>$3::int) LIMIT 1`,
        [membership.tenant_id, membership.id, hours]);
      if (found.rowCount) return true;
    }
    return false;
  });
}

export async function assertIdentityStable(userId: string, hours: number) {
  if (await identityChangedWithin(userId, hours)) {
    throw new AdminError(409, 'IDENTITY_RECENTLY_CHANGED',
      `El correo o usuario de acceso cambió hace menos de ${hours} horas. Espera el período de enfriamiento o verifica con la empresa.`);
  }
}

/**
 * Independencia de la autoridad: el rol que habilita a una persona para revisar,
 * verificar o ejecutar no puede haberlo concedido otro participante de la misma
 * solicitud. Así un superadministrador no crea un cómplice para aprobar lo suyo.
 */
export async function assertIndependentGrant(client: Pick<PoolClient, 'query'>, actorId: string,
  roles: readonly AdminRole[], participants: Array<string | null | undefined>) {
  const others = [...new Set(participants.filter((id): id is string => Boolean(id) && id !== actorId))];
  const result = await client.query(`SELECT 1 FROM platform_admin_role_grants WHERE admin_user_id=$1 AND revoked_at IS NULL
      AND role=ANY($2::text[]) AND (granted_by IS NULL OR NOT granted_by=ANY($3::uuid[])) LIMIT 1`, [actorId, [...roles], others]);
  if (!result.rowCount) {
    throw new AdminError(409, 'ADMIN_GRANT_SEGREGATION',
      'Tu rol para esta acción lo concedió otro participante de la solicitud: debe atenderla otra persona.');
  }
}

/** Quien revisó o verificó la identidad debe seguir activo con un rol vigente al ejecutarse. */
export async function assertDecisionStillValid(client: Pick<PoolClient, 'query'>, input: {
  reviewerId: string | null; reviewedAt: Date | string | null; verifierId?: string | null; verifiedAt?: string | null;
  approveRoles: readonly AdminRole[]; verifyRoles?: readonly AdminRole[]; ttlHours: number }) {
  const limit = Date.now() - input.ttlHours * 3_600_000;
  if (!input.reviewedAt || new Date(input.reviewedAt).getTime() < limit
    || (input.verifierId && (!input.verifiedAt || new Date(input.verifiedAt).getTime() < limit))) {
    throw new AdminError(409, 'REQUEST_APPROVAL_EXPIRED',
      `La aprobación tiene más de ${input.ttlHours} horas. Cancélala y crea una solicitud nueva con la información actual.`);
  }
  const checks: Array<[string | null | undefined, readonly AdminRole[] | undefined]> = [[input.reviewerId, input.approveRoles], [input.verifierId, input.verifyRoles]];
  for (const [actorId, roles] of checks) {
    if (!actorId || !roles) continue;
    const active = await client.query(`SELECT 1 FROM platform_admin_users u JOIN platform_admin_role_grants g ON g.admin_user_id=u.id
        WHERE u.id=$1 AND u.status='ACTIVE' AND g.revoked_at IS NULL AND g.role=ANY($2::text[]) LIMIT 1`, [actorId, [...roles]]);
    if (!active.rowCount) {
      throw new AdminError(409, 'REQUEST_APPROVER_INACTIVE',
        'Quien aprobó o verificó la identidad ya no está activo con ese rol. La solicitud debe revisarse de nuevo.');
    }
  }
}
