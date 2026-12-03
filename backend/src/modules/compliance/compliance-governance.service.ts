import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { createHash } from 'node:crypto';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf } from '../../shared/http/request-helpers.js';
import {
  assertConfidentialAccess, confidentialAccess, fail, recordComplianceEvent, withCompliance
} from './compliance-context.js';
import { decisionSchema, proposeDesignationSchema } from './compliance.schemas.js';

/**
 * Gobierno del oficial de cumplimiento (Ley 155-17 art. 44; Reglamento 408-17 art. 28).
 *
 * El proponente puede confirmar si la designación es para otra persona.
 * Cualquier otro confirmante debe tener el permiso específico.
 */
const RECENT_CONFIRMER_DAYS = 30;

const hashOf = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function activeGovernanceMembers(db: PoolClient, tenantId: string) {
  return (await db.query<{ userId: string; name: string; canConfirm: boolean; canPropose: boolean }>(
    `SELECT e.user_id AS "userId", e.name,
            ('*' = ANY(e.permissions) OR 'compliance.officer.confirm' = ANY(e.permissions)) AS "canConfirm",
            ('*' = ANY(e.permissions) OR 'compliance.officer.manage' = ANY(e.permissions)) AS "canPropose"
       FROM (SELECT m.user_id, u.name, membership_effective_permissions_058(m.tenant_id, m.id) AS permissions
               FROM memberships m JOIN users u ON u.id = m.user_id
              WHERE m.tenant_id = $1 AND m.is_active AND u.is_active) e
      ORDER BY e.name, e.user_id`, [tenantId])).rows;
}

const DESIGNATION_COLUMNS = `d.id, d.user_id AS "userId", du.name AS "userName", d.designation_role AS "designationRole",
  d.basis, d.valid_from::text AS "validFrom", d.valid_until::text AS "validUntil", d.status, d.version,
  d.proposed_by AS "proposedBy", pu.name AS "proposedByName", d.proposed_at AS "proposedAt",
  d.confirmed_by AS "confirmedBy", cu.name AS "confirmedByName", d.confirmed_at AS "confirmedAt",
  d.ended_by AS "endedBy", eu.name AS "endedByName", d.ended_at AS "endedAt", d.end_reason AS "endReason",
  d.replaces_id AS "replacesId",
  (cm.created_at > d.confirmed_at - interval '${RECENT_CONFIRMER_DAYS} days') AS "confirmerRecentlyAdded",
  (SELECT count(*)::int FROM compliance_evidence e WHERE e.tenant_id = d.tenant_id AND e.target_type = 'DESIGNATION' AND e.target_id = d.id) AS "evidenceCount"`;
const DESIGNATION_FROM = `FROM compliance_officer_designations d
  JOIN users du ON du.id = d.user_id
  JOIN users pu ON pu.id = d.proposed_by
  LEFT JOIN users cu ON cu.id = d.confirmed_by
  LEFT JOIN users eu ON eu.id = d.ended_by
  LEFT JOIN memberships cm ON cm.tenant_id = d.tenant_id AND cm.user_id = d.confirmed_by`;

type DesignationRow = Record<string, unknown> & {
  id: string; userId: string; status: string; proposedBy: string; designationRole: string; version: number;
};

function hasConfirmationAuthority(auth: ReturnType<typeof authOf>, proposerId: string): boolean {
  return hasPermission(auth, 'compliance.officer.confirm')
    || (auth.userId === proposerId && hasPermission(auth, 'compliance.officer.manage'));
}

function actionsFor(req: Request, row: DesignationRow) {
  const auth = authOf(req);
  const pending = row.status === 'PROPOSED';
  return {
    canConfirm: pending && auth.userId !== row.userId && hasConfirmationAuthority(auth, row.proposedBy),
    canReject: pending && auth.userId !== row.proposedBy && (hasPermission(auth, 'compliance.officer.confirm') || auth.userId === row.userId),
    canWithdraw: pending && auth.userId === row.proposedBy,
    canRevoke: row.status === 'ACTIVE' && (hasPermission(auth, 'compliance.officer.manage') || auth.userId === row.userId)
  };
}

export async function designationSummary(db: PoolClient, req: Request, members?: Awaited<ReturnType<typeof activeGovernanceMembers>>) {
  const auth = authOf(req);
  const rows = (await db.query<DesignationRow>(
    `SELECT ${DESIGNATION_COLUMNS} ${DESIGNATION_FROM}
      WHERE d.tenant_id = $1 AND d.status IN ('ACTIVE','PROPOSED') ORDER BY d.designation_role, d.status`, [auth.tenantId])).rows;
  const eligible = members ?? await activeGovernanceMembers(db, auth.tenantId);
  const confirmers = eligible.filter((member) => member.canConfirm);
  const pending = rows.filter((row) => row.status === 'PROPOSED');
  return {
    principal: rows.find((row) => row.status === 'ACTIVE' && row.designationRole === 'PRINCIPAL') ?? null,
    alternate: rows.find((row) => row.status === 'ACTIVE' && row.designationRole === 'ALTERNATE') ?? null,
    pending: pending.map((row) => ({ ...row, ...actionsFor(req, row) })),
    activeMembers: eligible.length,
    confirmationPossible: pending.length
      ? pending.every(row => eligible.some(member => member.userId !== row.userId
          && (member.canConfirm || (member.userId === row.proposedBy && member.canPropose))))
      : eligible.length > 1 && eligible.some(member => member.canPropose),
    independentConfirmationPossible: pending.length
      ? pending.every((row) => confirmers.some(({ userId }) => userId !== row.proposedBy && userId !== row.userId))
      : eligible.some((member) => member.canPropose && confirmers.some(({ userId }) => userId !== member.userId))
  };
}

export async function listDesignations(req: Request) {
  const auth = authOf(req);
  return withCompliance(req, async (db) => {
    const rows = (await db.query<DesignationRow>(`SELECT ${DESIGNATION_COLUMNS} ${DESIGNATION_FROM}
      WHERE d.tenant_id = $1 ORDER BY d.proposed_at DESC, d.id`, [auth.tenantId])).rows;
    const members = await activeGovernanceMembers(db, auth.tenantId);
    return {
      items: rows.map((row) => ({ ...row, ...actionsFor(req, row) })),
      members: members.map(({ userId, name, canConfirm, canPropose }) => ({ userId, name, canConfirm, canPropose })),
      summary: await designationSummary(db, req, members)
    };
  }, { readOnlySnapshot: true });
}

export async function proposeDesignation(req: Request) {
  const auth = authOf(req);
  const input = proposeDesignationSchema.parse(req.body);
  if (input.validUntil && input.validUntil < input.validFrom) fail(400, 'COMPLIANCE_DATES_INVALID', 'La vigencia termina antes de empezar.');
  const { idempotencyKey, ...content } = input;
  const hash = hashOf(content);
  return withCompliance(req, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 197))', [`compliance-officer:${auth.tenantId}`]);
    const replay = (await db.query(`SELECT id, request_hash, proposed_by FROM compliance_officer_designations WHERE tenant_id = $1 AND idempotency_key = $2`,
      [auth.tenantId, idempotencyKey])).rows[0];
    if (replay) {
      if (replay.request_hash !== hash || replay.proposed_by !== auth.userId) fail(409, 'COMPLIANCE_KEY_REUSED', 'La solicitud corresponde a otra designación.');
      return { id: replay.id, replayed: true };
    }
    const designee = (await db.query(`SELECT is_active FROM memberships WHERE tenant_id = $1 AND user_id = $2`, [auth.tenantId, content.userId])).rows[0];
    if (!designee) fail(404, 'COMPLIANCE_DESIGNEE_NOT_FOUND', 'La persona no pertenece a la empresa.');
    if (!designee.is_active) fail(409, 'COMPLIANCE_DESIGNEE_INACTIVE', 'La persona designada no tiene un acceso activo en la empresa.');
    const pending = (await db.query(`SELECT 1 FROM compliance_officer_designations WHERE tenant_id = $1 AND designation_role = $2 AND status = 'PROPOSED'`,
      [auth.tenantId, content.designationRole])).rows[0];
    if (pending) fail(409, 'COMPLIANCE_DESIGNATION_PENDING', 'Ya hay una designación pendiente para ese cargo. Confírmala, recházala o retírala primero.');
    const active = (await db.query<{ id: string; user_id: string; designation_role: string }>(
      `SELECT id, user_id, designation_role FROM compliance_officer_designations WHERE tenant_id = $1 AND status = 'ACTIVE'`, [auth.tenantId])).rows;
    if (active.some((row) => row.user_id === content.userId)) {
      fail(409, 'COMPLIANCE_DESIGNEE_ALREADY_ACTIVE', 'Esa persona ya tiene una designación vigente. Revócala antes de asignarle otro cargo.');
    }
    const replaces = active.find((row) => row.designation_role === content.designationRole)?.id ?? null;
    const row = (await db.query<{ id: string }>(
      `INSERT INTO compliance_officer_designations (tenant_id, user_id, designation_role, basis, valid_from, valid_until,
         proposed_by, replaces_id, idempotency_key, request_hash)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [auth.tenantId, content.userId, content.designationRole, content.basis, content.validFrom, content.validUntil ?? null,
        auth.userId, replaces, idempotencyKey, hash])).rows[0]!;
    await recordComplianceEvent(db, auth.tenantId, auth.userId, {
      action: 'OFFICER_PROPOSED', entityType: 'officer-designation', entityId: row.id,
      detail: { designeeId: content.userId, designationRole: content.designationRole, replacesId: replaces }
    });
    return { id: row.id, replayed: false };
  });
}

type Transition = 'CONFIRM' | 'REJECT' | 'WITHDRAW' | 'REVOKE';

export async function transitionDesignation(req: Request, transition: Transition) {
  const auth = authOf(req);
  const input = decisionSchema.parse(req.body);
  const id = String(req.params.designationId ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) fail(404, 'COMPLIANCE_DESIGNATION_NOT_FOUND', 'No se encontró la designación.');
  return withCompliance(req, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 197))', [`compliance-officer:${auth.tenantId}`]);
    const row = (await db.query(`SELECT * FROM compliance_officer_designations WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [auth.tenantId, id])).rows[0];
    if (!row) fail(404, 'COMPLIANCE_DESIGNATION_NOT_FOUND', 'No se encontró la designación.');
    if (input.expectedVersion !== undefined && input.expectedVersion !== row.version) fail(409, 'COMPLIANCE_STALE', 'La designación cambió. Vuelve a consultarla.');
    const expected = transition === 'REVOKE' ? 'ACTIVE' : 'PROPOSED';
    if (row.status !== expected) fail(409, 'COMPLIANCE_TRANSITION_INVALID', 'La designación ya no está en un estado que admita ese paso.');

    if (transition === 'CONFIRM') {
      if (auth.userId === row.user_id) {
        fail(403, 'COMPLIANCE_SELF_CONFIRMATION_FORBIDDEN', 'La persona designada debe ser distinta de quien confirma.');
      }
      if (!hasConfirmationAuthority(auth, row.proposed_by)) {
        fail(403, 'PERMISSION_DENIED', 'Solo puedes confirmar tus propuestas para otra persona o contar con el permiso específico de confirmación.');
      }
      const current = (await db.query<{ id: string }>(`SELECT id FROM compliance_officer_designations
        WHERE tenant_id = $1 AND designation_role = $2 AND status = 'ACTIVE'`, [auth.tenantId, row.designation_role])).rows[0];
      if ((current?.id ?? null) !== row.replaces_id) fail(409, 'COMPLIANCE_STALE', 'La designación vigente cambió desde la propuesta. Retírala y propón de nuevo.');
      if (current) {
        await db.query(`UPDATE compliance_officer_designations SET status = 'REPLACED', ended_by = $3, end_reason = $4 WHERE tenant_id = $1 AND id = $2`,
          [auth.tenantId, current.id, auth.userId, `Sustituida por la designación confirmada ${id}.`]);
        await recordComplianceEvent(db, auth.tenantId, auth.userId, {
          action: 'OFFICER_REPLACED', entityType: 'officer-designation', entityId: current.id, detail: { replacedBy: id }
        });
      }
      await db.query(`UPDATE compliance_officer_designations SET status = 'ACTIVE', confirmed_by = $3 WHERE tenant_id = $1 AND id = $2`, [auth.tenantId, id, auth.userId]);
      const recent = (await db.query<{ recent: boolean }>(`SELECT created_at > now() - interval '${RECENT_CONFIRMER_DAYS} days' AS recent
        FROM memberships WHERE tenant_id = $1 AND user_id = $2`, [auth.tenantId, auth.userId])).rows[0]?.recent ?? false;
      await recordComplianceEvent(db, auth.tenantId, auth.userId, {
        action: 'OFFICER_CONFIRMED', entityType: 'officer-designation', entityId: id,
        detail: { designeeId: row.user_id, designationRole: row.designation_role, reason: input.reason, confirmerRecentlyAdded: recent, confirmedOwnProposal: auth.userId === row.proposed_by }
      });
      return { id, status: 'ACTIVE', confirmerRecentlyAdded: recent };
    }

    if (transition === 'WITHDRAW' && auth.userId !== row.proposed_by) fail(403, 'COMPLIANCE_WITHDRAW_FORBIDDEN', 'Solo quien propuso la designación puede retirarla.');
    if (transition === 'REJECT') {
      if (auth.userId === row.proposed_by) fail(403, 'COMPLIANCE_SELF_DECISION_FORBIDDEN', 'Quien propuso la designación la retira; no la rechaza.');
      if (!hasPermission(auth, 'compliance.officer.confirm') && auth.userId !== row.user_id) {
        fail(403, 'PERMISSION_DENIED', 'No tienes permiso para rechazar designaciones.', { permissions: ['compliance.officer.confirm'] });
      }
    }
    if (transition === 'REVOKE' && !hasPermission(auth, 'compliance.officer.manage') && auth.userId !== row.user_id) {
      fail(403, 'PERMISSION_DENIED', 'No tienes permiso para revocar designaciones.', { permissions: ['compliance.officer.manage'] });
    }
    const status = { REJECT: 'REJECTED', WITHDRAW: 'WITHDRAWN', REVOKE: 'REVOKED' }[transition];
    await db.query(`UPDATE compliance_officer_designations SET status = $3, ended_by = $4, end_reason = $5 WHERE tenant_id = $1 AND id = $2`,
      [auth.tenantId, id, status, auth.userId, input.reason]);
    await recordComplianceEvent(db, auth.tenantId, auth.userId, {
      action: `OFFICER_${status}`, entityType: 'officer-designation', entityId: id,
      detail: { designeeId: row.user_id, designationRole: row.designation_role, reason: input.reason, selfInitiated: auth.userId === row.user_id }
    });
    return { id, status };
  });
}

/**
 * Área confidencial (C5/C6). En C1 solo confirma el acceso: casos y ROS
 * llegarán con sus fases y sus tablas usarán la política confidencial de 197.
 */
export async function confidentialWorkspace(req: Request) {
  const access = await assertConfidentialAccess(req);
  return { ...access, cases: [], reports: [], availableFrom: { cases: 'C5', reports: 'C6' } };
}

export async function confidentialStatus(req: Request) {
  const auth = authOf(req);
  return withCompliance(req, (db) => confidentialAccess(db, auth.tenantId, auth.userId), { readOnlySnapshot: true });
}
