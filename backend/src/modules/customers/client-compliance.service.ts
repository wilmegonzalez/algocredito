import type { Request } from 'express';
import { repository } from '../../core/database/repository.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { dateInTimeZone } from '../../shared/date-time.js';
import { audit } from '../../shared/utils.js';
import { fail } from '../accounts/account-gates.js';
import { complianceProfileSchema, complianceReviewSchema } from '../accounts/accounts.rules.js';

/**
 * Perfil de cumplimiento del cliente (schema 160).
 *
 * Reutiliza el expediente existente (`clients`, `client_identity_documents`):
 * no es otra persona. Cada versión es inmutable; quien la prepara no la
 * revisa. Solo la última versión revisada como APPROVED y no vencida cuenta
 * como vigente. La auditoría registra quién y cuándo, no los valores.
 */
const profileColumns = `p.id, p.version, p.nationality, p.residence_country AS "residenceCountry",
  p.pep_status AS "pepStatus", p.economic_activity AS "economicActivity", p.source_of_funds AS "sourceOfFunds",
  p.source_of_funds_detail AS "sourceOfFundsDetail", p.expected_monthly_band AS "expectedMonthlyBand",
  p.risk_rating AS "riskRating", p.due_diligence_level AS "dueDiligenceLevel",
  p.identity_document_id AS "identityDocumentId", p.notes, p.next_review_on::text AS "nextReviewOn",
  p.prepared_by AS "preparedBy", preparer.name AS "preparedByName", p.prepared_at AS "preparedAt",
  r.decision, r.reason AS "reviewReason", r.reviewed_by AS "reviewedBy", reviewer.name AS "reviewedByName",
  r.reviewed_at AS "reviewedAt"`;

function stateOf(row: { decision: string | null; nextReviewOn: string } | undefined, today: string) {
  if (!row) return 'MISSING';
  if (!row.decision) return 'PENDING_REVIEW';
  if (row.decision === 'RETURNED') return 'RETURNED';
  return row.nextReviewOn < today ? 'EXPIRED' : 'CURRENT';
}

export async function complianceProfile(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    const owner = await client.query<{ id: string; timezone: string }>(`SELECT c.id, o.timezone FROM clients c
        JOIN organizations o ON o.id=c.tenant_id WHERE c.tenant_id=$1 AND c.id=$2`, [auth.tenantId, String(req.params.clientId)]);
    if (!owner.rows[0]) fail(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
    const today = dateInTimeZone(new Date(), owner.rows[0].timezone);
    const history = await client.query(`SELECT ${profileColumns}
        FROM client_compliance_profiles p
        LEFT JOIN client_compliance_reviews r ON r.tenant_id=p.tenant_id AND r.profile_id=p.id
        LEFT JOIN users preparer ON preparer.id=p.prepared_by
        LEFT JOIN users reviewer ON reviewer.id=r.reviewed_by
       WHERE p.tenant_id=$1 AND p.client_id=$2 ORDER BY p.version DESC`, [auth.tenantId, owner.rows[0].id]);
    const latest = history.rows[0];
    return {
      clientId: owner.rows[0].id,
      state: stateOf(latest, today),
      current: latest ?? null,
      history: history.rows,
      canReviewLatest: Boolean(latest && !latest.decision && latest.preparedBy !== auth.userId)
    };
  });
}

/** 161: nadie prepara ni revisa el perfil de un cliente con quien tiene relación. */
async function assertNoClientConflict(client: import('pg').PoolClient, tenantId: string, userId: string, clientId: string) {
  const conflicted = await client.query<{ conflicted: boolean }>(
    'SELECT user_client_conflicted_161($1,$2,$3) AS conflicted', [tenantId, userId, clientId]);
  if (conflicted.rows[0]?.conflicted) {
    fail(403, 'CLIENT_COMPLIANCE_CONFLICT_OF_INTEREST', 'No puedes preparar ni revisar el perfil de un cliente con quien tienes relación.');
  }
}

export async function prepareComplianceProfile(req: Request) {
  const auth = authOf(req), data = complianceProfileSchema.parse(req.body);
  const clientId = String(req.params.clientId);
  await repository.withTenant(auth.tenantId, async client => {
    const owner = await client.query<{ is_anonymized: boolean }>(
      'SELECT is_anonymized FROM clients WHERE tenant_id=$1 AND id=$2', [auth.tenantId, clientId]);
    if (!owner.rows[0]) fail(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
    if (owner.rows[0].is_anonymized) fail(422, 'CLIENT_COMPLIANCE_CLIENT_INVALID', 'Un cliente anonimizado no admite perfil de cumplimiento.');
    await assertNoClientConflict(client, auth.tenantId, auth.userId, clientId);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 160))', [`client-compliance:${auth.tenantId}:${clientId}`]);
    const next = await client.query<{ version: number }>(
      'SELECT COALESCE(max(version),0)+1 AS version FROM client_compliance_profiles WHERE tenant_id=$1 AND client_id=$2',
      [auth.tenantId, clientId]);
    const version = next.rows[0]!.version;
    const inserted = await client.query<{ id: string }>(`INSERT INTO client_compliance_profiles(tenant_id,client_id,version,
        nationality,residence_country,pep_status,economic_activity,source_of_funds,source_of_funds_detail,
        expected_monthly_band,risk_rating,due_diligence_level,identity_document_id,notes,next_review_on,prepared_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
    [auth.tenantId, clientId, version, data.nationality, data.residenceCountry, data.pepStatus, data.economicActivity,
      data.sourceOfFunds, data.sourceOfFundsDetail, data.expectedMonthlyBand, data.riskRating, data.dueDiligenceLevel,
      data.identityDocumentId, data.notes, data.nextReviewOn, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'CLIENT_COMPLIANCE_PROFILE_PREPARED', 'client-compliance',
      inserted.rows[0]!.id, { clientId, version });
  });
  return complianceProfile(req);
}

export async function reviewComplianceProfile(req: Request) {
  const auth = authOf(req), data = complianceReviewSchema.parse(req.body);
  const clientId = String(req.params.clientId), profileId = String(req.params.profileId);
  await repository.withTenant(auth.tenantId, async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 160))', [`client-compliance:${auth.tenantId}:${clientId}`]);
    const profile = await client.query<{ prepared_by: string; version: number; latest: number; reviewed: boolean }>(
      `SELECT p.prepared_by, p.version,
              (SELECT max(version) FROM client_compliance_profiles x WHERE x.tenant_id=p.tenant_id AND x.client_id=p.client_id) AS latest,
              EXISTS(SELECT 1 FROM client_compliance_reviews r WHERE r.tenant_id=p.tenant_id AND r.profile_id=p.id) AS reviewed
         FROM client_compliance_profiles p WHERE p.tenant_id=$1 AND p.client_id=$2 AND p.id=$3`,
      [auth.tenantId, clientId, profileId]);
    const row = profile.rows[0];
    if (!row) fail(404, 'CLIENT_COMPLIANCE_NOT_FOUND', 'Perfil de cumplimiento no encontrado.');
    if (row.reviewed) fail(409, 'CLIENT_COMPLIANCE_ALREADY_REVIEWED', 'Este perfil ya fue revisado.');
    if (row.version !== row.latest) fail(409, 'CLIENT_COMPLIANCE_SUPERSEDED', 'Existe una versión más reciente del perfil.');
    if (row.prepared_by === auth.userId) fail(403, 'CLIENT_COMPLIANCE_SELF_REVIEW', 'Quien prepara el perfil no puede revisarlo.');
    const declaration = await client.query<{ current: boolean }>(
      'SELECT user_conflict_declaration_current_161($1,$2) AS current', [auth.tenantId, auth.userId]);
    if (!declaration.rows[0]?.current) {
      fail(409, 'CONFLICT_DECLARATION_REQUIRED', 'Registra o actualiza tu declaración de conflictos de interés antes de revisar perfiles.');
    }
    await assertNoClientConflict(client, auth.tenantId, auth.userId, clientId);
    await client.query(`INSERT INTO client_compliance_reviews(tenant_id,profile_id,decision,reason,reviewed_by)
      VALUES($1,$2,$3,$4,$5)`, [auth.tenantId, profileId, data.decision, data.reason, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'CLIENT_COMPLIANCE_PROFILE_REVIEWED', 'client-compliance', profileId,
      { clientId, version: row.version, decision: data.decision });
  });
  return complianceProfile(req);
}
