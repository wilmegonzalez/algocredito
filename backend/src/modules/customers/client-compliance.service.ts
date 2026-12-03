import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import type { Request } from 'express';
import { repository } from '../../core/database/repository.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { dateInTimeZone } from '../../shared/date-time.js';
import { audit } from '../../shared/utils.js';
import { fail } from '../accounts/account-gates.js';
import { complianceProfileSchema, complianceReviewSchema } from '../accounts/accounts.rules.js';
import { assignedPortfolioOnly } from '../../shared/http/request-helpers.js';
import { assertClientInScope, CLIENT_IN_PORTFOLIO_SQL } from './client-scope.js';
import { assertAuthorizedBranch } from '../branches/branch-access.service.js';
import { complianceSelfReviewPolicy } from './client-compliance-self-review.policy.js';

/**
 * Perfil de cumplimiento del cliente (schema 160).
 *
 * Reutiliza el expediente existente (`clients`, `client_identity_documents`):
 * no es otra persona. Cada versión es inmutable; quien la prepara no la
 * revisa. Solo la última versión revisada como APPROVED y no vencida cuenta
 * como vigente. La auditoría registra quién y cuándo, no los valores.
 */
const profileColumns = `p.id, p.version, p.nationality, p.residence_country AS "residenceCountry",
  p.occupation_snapshot AS "occupation", p.relationship_purpose AS "relationshipPurpose",
  p.economic_profile AS "economicProfile", p.expected_activity AS "expectedActivity",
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
    await assertClientInScope(client, req, String(req.params.clientId), { hideArchived: true });
    const owner = await client.query<{ id: string; timezone: string; occupation: string | null; branchId: string; clientName:string }>(`SELECT c.id, o.timezone,c.occupation,concat_ws(' ',c.first_name,c.last_name) AS "clientName",COALESCE(c.servicing_branch_id,c.origin_branch_id) AS "branchId" FROM clients c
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
    const documents=hasPermission(auth,'clients.documents.view') ? await client.query(`SELECT id,document_type AS "documentType",side,version,expires_on::text AS "expiresOn"
      FROM client_identity_documents WHERE tenant_id=$1 AND client_id=$2 AND is_active
      ORDER BY created_at DESC`,[auth.tenantId,owner.rows[0].id]) : {rows:[]};
    const reviewers=await client.query<{id:string;name:string;declarationCurrent:boolean}>(`SELECT u.id,u.name,
      user_conflict_declaration_current_161(m.tenant_id,m.user_id) AS "declarationCurrent"
      FROM memberships m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=$1 AND m.is_active AND u.is_active AND ($2::uuid IS NULL OR m.user_id<>$2)
      AND (ARRAY['*','clients.compliance.review']::text[] && membership_effective_permissions_058(m.tenant_id,m.id))
      AND (m.role='OWNER' OR ARRAY['*','branches.view-all']::text[] && membership_effective_permissions_058(m.tenant_id,m.id)
        OR EXISTS(SELECT 1 FROM user_branch_assignments a WHERE a.tenant_id=m.tenant_id AND a.user_id=m.user_id AND a.branch_id=$4 AND a.revoked_at IS NULL))
      AND NOT user_client_conflicted_161(m.tenant_id,m.user_id,$3) ORDER BY u.name,u.id LIMIT 50`,
      [auth.tenantId,latest?.preparedBy??null,owner.rows[0].id,owner.rows[0].branchId]);
    const ownReview=(await client.query<{conflicted:boolean;declarationCurrent:boolean}>(`SELECT user_client_conflicted_161($1,$2,$3) AS conflicted,user_conflict_declaration_current_161($1,$2) AS "declarationCurrent"`,[auth.tenantId,auth.userId,owner.rows[0].id])).rows[0]!;
    const isPreparer = latest?.preparedBy === auth.userId;
    const reviewBlockReason=!hasPermission(auth,'clients.compliance.review') ? 'PERMISSION' : isPreparer ? 'PREPARER'
      : ownReview.conflicted ? 'CONFLICT_OR_BRANCH' : !ownReview.declarationCurrent ? 'DECLARATION' : null;
    return {
      clientId: owner.rows[0].id,clientName:owner.rows[0].clientName,
      defaults:{economicActivity:owner.rows[0].occupation??'',occupation:owner.rows[0].occupation??null},documents:documents.rows,reviewers:reviewers.rows,reviewBlockReason,
      ...(isPreparer && !latest.decision ? { selfReviewPolicy: complianceSelfReviewPolicy } : {}),
      state: stateOf(latest, today),
      current: latest ?? null,
      history: history.rows,
      canReviewLatest: Boolean(latest && !latest.decision && !reviewBlockReason)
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
    const owner = await client.query<{ is_anonymized: boolean; occupation: string | null }>(
      'SELECT is_anonymized,occupation FROM clients WHERE tenant_id=$1 AND id=$2', [auth.tenantId, clientId]);
    await assertClientInScope(client, req, clientId);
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
        expected_monthly_band,risk_rating,due_diligence_level,identity_document_id,notes,next_review_on,prepared_by,
        occupation_snapshot,relationship_purpose,economic_profile,expected_activity)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id`,
    [auth.tenantId, clientId, version, data.nationality, data.residenceCountry, data.pepStatus, data.economicActivity,
      data.sourceOfFunds, data.sourceOfFundsDetail, data.expectedMonthlyBand, data.riskRating, data.dueDiligenceLevel,
      data.identityDocumentId, data.notes, data.nextReviewOn, auth.userId,
      owner.rows[0].occupation, data.relationshipPurpose, data.economicProfile, data.expectedActivity]);
    await audit(client, auth.tenantId, auth.userId, 'CLIENT_COMPLIANCE_PROFILE_PREPARED', 'client-compliance',
      inserted.rows[0]!.id, { clientId, version });
  });
  return complianceProfile(req);
}

export async function reviewComplianceProfile(req: Request) {
  const auth = authOf(req), data = complianceReviewSchema.parse(req.body);
  const clientId = String(req.params.clientId), profileId = String(req.params.profileId);
  await repository.withTenant(auth.tenantId, async client => {
    await assertClientInScope(client, req, clientId);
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
    // Policy metadata is advisory. Authorization continues to require independent review.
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

const emptyToUndefined=(value:unknown)=>value===''?undefined:value;
/** Campos de orden permitidos: la consulta nunca interpola texto del cliente. */
const QUEUE_SORTS=['preparedAt','client','risk','preparedBy','branch'] as const;
const queueQuery=z.object({
 search:z.string().trim().max(80).default(''),
 page:z.coerce.number().int().min(1).max(10000).default(1),
 pageSize:z.coerce.number().int().min(1).max(50).default(20),
 risk:z.preprocess(emptyToUndefined,z.enum(['LOW','MEDIUM','HIGH']).optional()),
 branchId:z.preprocess(emptyToUndefined,z.string().guid('Invalid uuid').optional()),
 preparedBy:z.preprocess(emptyToUndefined,z.string().guid('Invalid uuid').optional()),
 sort:z.preprocess(emptyToUndefined,z.enum(QUEUE_SORTS).default('preparedAt')),
 order:z.preprocess(emptyToUndefined,z.enum(['asc','desc']).default('asc'))
}).strict();
const QUEUE_BRANCH_SQL='COALESCE(c.servicing_branch_id,c.origin_branch_id)';
const QUEUE_ORDER:Record<(typeof QUEUE_SORTS)[number],(dir:'ASC'|'DESC')=>string>={
 preparedAt:dir=>`p.prepared_at ${dir}, p.id`,
 client:dir=>`lower(concat_ws(' ',c.first_name,c.last_name)) ${dir}, p.prepared_at, p.id`,
 risk:dir=>`CASE p.risk_rating WHEN 'LOW' THEN 1 WHEN 'MEDIUM' THEN 2 ELSE 3 END ${dir}, p.prepared_at, p.id`,
 preparedBy:dir=>`lower(u.name) ${dir}, p.prepared_at, p.id`,
 branch:dir=>`lower(b.name) ${dir} NULLS LAST, p.prepared_at, p.id`
};
/**
 * Bandeja de evaluaciones pendientes de revisión. Búsqueda, filtros, orden y paginación son de PostgreSQL.
 * El alcance (empresa, sucursales por RLS y cartera asignada) se aplica siempre; los filtros solo lo estrechan.
 * «Preparador» es quien registró la versión; el sistema no guarda asignación de revisor, así que no se expone.
 */
export async function complianceReviewQueue(req:Request){
 const auth=authOf(req),query=queueQuery.parse(req.query);
 if(query.branchId)assertAuthorizedBranch(req,query.branchId);
 const limited=assignedPortfolioOnly(req);
 return repository.withTenant(auth.tenantId,async client=>{
   const from=`FROM client_compliance_profiles p JOIN clients c ON c.tenant_id=p.tenant_id AND c.id=p.client_id
     JOIN users u ON u.id=p.prepared_by
     LEFT JOIN branches b ON b.tenant_id=c.tenant_id AND b.id=${QUEUE_BRANCH_SQL}`;
   // Alcance: pendiente (última versión sin revisión), no anonimizado y cartera asignada cuando corresponde.
   const base=`p.tenant_id=$1 AND NOT c.is_anonymized AND NOT EXISTS(SELECT 1 FROM client_compliance_reviews r WHERE r.tenant_id=p.tenant_id AND r.profile_id=p.id)
    AND NOT EXISTS(SELECT 1 FROM client_compliance_profiles n WHERE n.tenant_id=p.tenant_id AND n.client_id=p.client_id AND n.version>p.version)
    AND ($2::boolean=false OR ${CLIENT_IN_PORTFOLIO_SQL('c','$3::uuid')})`;
   const scopeParams:unknown[]=[auth.tenantId,limited,auth.userId];
   const params=[...scopeParams];const where=[base];
   const add=(sql:(n:number)=>string,value:unknown)=>{params.push(value);where.push(sql(params.length));};
   if(query.search)add(n=>`concat_ws(' ',c.first_name,c.last_name) ILIKE '%'||$${n}||'%'`,query.search);
   if(query.risk)add(n=>`p.risk_rating=$${n}`,query.risk);
   if(query.branchId)add(n=>`${QUEUE_BRANCH_SQL}=$${n}::uuid`,query.branchId);
   if(query.preparedBy)add(n=>`p.prepared_by=$${n}::uuid`,query.preparedBy);
   const predicate=where.join(' AND ');
   const dir=query.order==='desc'?'DESC':'ASC';
   const count=await client.query<{total:number}>(`SELECT count(*)::int AS total ${from} WHERE ${predicate}`,params);
   const limit=params.length+1;
   const rows=await client.query(`SELECT p.id,p.client_id AS "clientId",concat_ws(' ',c.first_name,c.last_name) AS "clientName",p.version,p.prepared_at AS "preparedAt",
     u.name AS "preparedByName",p.prepared_by AS "preparedById",p.risk_rating AS "riskRating",p.prepared_by=$3 AS "preparedByMe",
     ${QUEUE_BRANCH_SQL} AS "branchId",b.name AS "branchName"
     ${from} WHERE ${predicate} ORDER BY ${QUEUE_ORDER[query.sort](dir)} LIMIT $${limit} OFFSET $${limit+1}`,
     [...params,query.pageSize,(query.page-1)*query.pageSize]);
   // Opciones de los filtros: sucursales y preparadores de lo pendiente dentro del alcance, sin aplicar los filtros elegidos.
   const preparers=await client.query<{id:string;name:string}>(`SELECT DISTINCT u.id,u.name ${from} WHERE ${base} ORDER BY u.name,u.id LIMIT 200`,scopeParams);
   const branches=await client.query<{id:string;name:string}>(`SELECT DISTINCT ${QUEUE_BRANCH_SQL} AS id,b.name ${from} WHERE ${base} AND ${QUEUE_BRANCH_SQL} IS NOT NULL ORDER BY b.name,${QUEUE_BRANCH_SQL} LIMIT 200`,scopeParams);
   return {items:rows.rows,total:count.rows[0]!.total,page:query.page,pageSize:query.pageSize,sort:query.sort,order:query.order,
     selfReviewPolicy:complianceSelfReviewPolicy,
     filters:{preparers:preparers.rows,branches:branches.rows}};
 },{readOnlySnapshot:true});
}
