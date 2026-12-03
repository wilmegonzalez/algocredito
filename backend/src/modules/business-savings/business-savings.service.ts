import type { Request } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { fail } from '../compliance/compliance-context.js';
import { z } from 'zod';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { clientNameSql } from '../../shared/client-display-name.js';
import { audit } from '../../shared/utils.js';
import { classAuthorized, resolveCommercialAccess } from '../accounts/account-gates.js';
import { buildDossier } from '../compliance/kyb.service.js';
import { assertLoanInScope } from '../customers/client-scope.js';
import { companyClient } from '../customers/client-company.service.js';
import { errors } from './business-savings.errors.js';
import { policy, preparation, product, withCompliance } from './business-savings.repository.js';

const uuid = z.string().uuid();
const kind = z.enum(['CONTRACT', 'SIGNER', 'MANDATE']);
const act = z.enum(['ACCOUNT_OPEN', 'ACCOUNT_WITHDRAW', 'ACCOUNT_TRANSFER', 'AUTODEBIT_AUTHORIZE', 'ACCOUNT_CLOSE']);
const reason = z.string().trim().min(3).max(1000);
const amount = z.string().regex(/^(?!0+(?:\.0{1,2})?$)\d{1,16}(?:\.\d{1,2})?$/);
const version = z.object({ id: uuid });
const get = z.object({ productVersionId: uuid.optional(), page: z.coerce.number().int().min(1).max(10000).default(1) }).strict();
const eligibility = z.object({ partyTypes: z.array(z.enum(['PERSON', 'COMPANY'])).min(1).max(2),
  expectedRevision: z.number().int().min(0), reason }).strict();
const instrument = z.object({
  id: uuid,
  seriesId: uuid,
  expectedRevision: z.number().int().min(0),
  productVersionId: uuid,
  kind,
  title: z.string().trim().min(3).max(180),
  evidenceId: uuid,
  validFrom: z.iso.date(),
  validUntil: z.iso.date().nullable(),
  powerId: uuid.nullable(),
  loanId: uuid.nullable(),
  acts: z.array(act).max(5),
  maxAmount: amount.nullable(),
}).strict().superRefine((item, ctx) => {
  const shapeValid = item.kind === 'CONTRACT' ? !item.powerId && !item.loanId && !item.maxAmount && item.acts.length === 0
    : item.kind === 'SIGNER' ? !!item.powerId && !item.loanId && item.acts.length > 0
    : !item.powerId && !!item.loanId && !!item.maxAmount && !!item.validUntil && item.acts.join() === 'AUTODEBIT_AUTHORIZE';
  if (!shapeValid) ctx.addIssue({ code: 'custom', path: ['kind'], message: 'Completa los campos correspondientes al instrumento.' });
  if (item.validUntil && item.validFrom > item.validUntil) ctx.addIssue({ code: 'custom', path: ['validUntil'], message: 'La fecha final debe ser igual o posterior al inicio.' });
});
const signature = z.object({ powerId: uuid, evidenceId: uuid }).strict();
const decision = z.object({ action: z.enum(['APPROVED', 'REJECTED', 'REVOKED']), reason }).strict();

export const listProducts = (req: Request) => withCompliance(req, async db => ({
  items: (await db.query(`SELECT v.id,v.name,v.version,v.currency,p.status,coalesce(e.party_types,ARRAY['PERSON']) AS "partyTypes",
    coalesce(e.revision,0) AS revision FROM account_products p JOIN account_product_versions v
    ON (v.tenant_id,v.product_id,v.version)=(p.tenant_id,p.id,p.current_version)
    LEFT JOIN LATERAL (SELECT party_types,revision FROM business_savings_product_eligibility
      WHERE tenant_id=v.tenant_id AND product_version_id=v.id ORDER BY revision DESC LIMIT 1) e ON true
    WHERE p.tenant_id=$1 AND p.product_type='SAVINGS_DEMAND' ORDER BY v.name,p.id LIMIT 100`, [authOf(req).tenantId])).rows
}), { readOnlySnapshot: true });

export const updateProduct = async (req: Request) => {
  const auth = authOf(req), id = version.parse(req.params).id, data = eligibility.parse(req.body);
  return withCompliance(req, async db => {
    const current = await product(db, auth.tenantId, id);
    if (current.revision !== data.expectedRevision) fail(409, 'BUSINESS_SAVINGS_STALE', errors.BUSINESS_SAVINGS_STALE!);
    const types = ['PERSON', 'COMPANY'].filter(type => data.partyTypes.some(value => value === type));
    if (types.length !== data.partyTypes.length) fail(422, 'BUSINESS_SAVINGS_PRODUCT', 'Selecciona tipos de cliente distintos.');
    const row = (await db.query(`INSERT INTO business_savings_product_eligibility(tenant_id,product_version_id,revision,party_types,actor_id,reason)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING revision`, [auth.tenantId,id,current.revision+1,types,auth.userId,data.reason])).rows[0];
    await audit(db,auth.tenantId,auth.userId,'BUSINESS_SAVINGS_PRODUCT_CONFIGURED','account-product',current.productId,{ revision:row.revision });
    return row;
  });
};

type Db = Parameters<Parameters<typeof withCompliance>[1]>[0];

/**
 * Requisitos de admisión de una empresa para una versión de producto (K5-A, reutilizados en K5-B al
 * solicitar y al aprobar la apertura). FINANCIAL_LOCK refleja la habilitación de operaciones de la política.
 */
async function admissionChecks(db: Db, req: Request, clientId: string, productVersionId: string | null,
  commercialAccess?: Awaited<ReturnType<typeof resolveCommercialAccess>>) {
  const auth = authOf(req);
  // Alcance primero: empresa de otra institución, fuera de cartera o inexistente responde 404 antes de leer nada.
  await companyClient(db, req, clientId);
  const institution = commercialAccess ?? await resolveCommercialAccess(db, auth.tenantId);
  const config = await policy(db, auth.tenantId);
  const selected = productVersionId ? await product(db, auth.tenantId, productVersionId) : null;
  const dossier = await buildDossier(db, req, clientId);
  const holder = (await db.query(`SELECT approval_status='APPROVED' AND status='ACTIVE'
    AND NOT is_archived AND NOT is_anonymized AS eligible FROM clients WHERE tenant_id=$1 AND id=$2`,[auth.tenantId,clientId])).rows[0];
  const approved = dossier.kybProfile;
  const risk = dossier.risk;
  const owners = dossier.beneficialOwners;
  const screening = [{ visible: true, screening: dossier.screening }, ...dossier.counterparts];
  const documents = (await db.query(`SELECT id,category,title FROM client_company_documents
    WHERE tenant_id=$1 AND client_id=$2 ORDER BY created_at DESC,id`,[auth.tenantId,clientId])).rows;
  const powers = (await db.query(`SELECT p.id,p.acts,p.signature_mode AS "signatureMode",p.required_signatures AS "requiredSignatures",
     p.valid_until::text AS "validUntil", coalesce(rp.full_name,${clientNameSql('c')}) AS name
     FROM client_representation_powers p
     JOIN client_company_relationships r ON (r.tenant_id,r.id)=(p.tenant_id,p.relationship_id)
     LEFT JOIN client_related_persons rp ON (rp.tenant_id,rp.id)=(r.tenant_id,r.counterpart_person_id)
     LEFT JOIN clients c ON (c.tenant_id,c.id)=(r.tenant_id,r.counterpart_client_id)
     CROSS JOIN LATERAL business_savings_power_210(p.tenant_id,p.company_client_id,p.id,'{}')
     WHERE p.tenant_id=$1 AND p.company_client_id=$2 ORDER BY name,p.id`,[auth.tenantId,clientId])).rows;
  const representative = powers.some(p => p.acts.includes('ACCOUNT_OPEN') && p.acts.includes('CONTRACT_SIGN'));
  const today = dossier.company.today as string;
  const regulated = await classAuthorized(db, auth.tenantId, 'DEPOSIT_TAKING');
  const cooperative = (await db.query(`SELECT EXISTS(SELECT 1 FROM account_current_declaration_174($1,'DEPOSIT_TAKING')
    WHERE action='ENABLED' AND institution_kind='COOPERATIVE') AS required`,[auth.tenantId])).rows[0].required;
  const checks = [
    { code:'POLICY', ok:!!config?.preparationEnabled, label:'Política institucional aprobada para preparar expedientes' },
    { code:'INSTITUTION', ok:institution.available && regulated, label:'Habilitación comercial y autorización institucional' },
    { code:'HOLDER', ok:holder?.eligible === true, label:'Empresa aprobada y vigente' },
    { code:'PRODUCT', ok:!!selected?.current && selected?.status === 'ACTIVE' && selected.partyTypes.includes('COMPANY'), label:'Versión activa del producto con elegibilidad empresarial' },
    { code:'AFFILIATION', ok:!cooperative && !selected?.requiresAffiliation, label:'Producto sin afiliación empresarial obligatoria' },
    { code:'KYB', ok:dossier.company.profileStatus === 'APPROVED' && approved?.decision === 'APPROVED' && approved.nextReviewOn >= today, label:'Expediente societario y KYB aprobados y vigentes' },
    { code:'BENEFICIAL', ok:!!owners.approvedVersion && !owners.stale && !owners.blocking, label:'Determinación vigente de beneficiarios finales' },
    { code:'RISK', ok:risk?.decision === 'APPROVED' && risk.profileId === approved?.id && !!risk.nextReviewOn &&
      risk.nextReviewOn > today && (!dossier.companyPep || risk.procedure === 'ENHANCED'), label:'Evaluación KYB de riesgo vigente' },
    { code:'SCREENING', ok:screening.every(item => item.visible && item.screening && item.screening.pending === 0) &&
      (!!config?.allowPartialScreeningCoverage || screening.every(item => !item.screening?.incomplete)), label:'Screening revisado con la cobertura exigida' },
    { code:'DOCUMENTS', ok:!!config && config.requiredDocumentCategories.every(category => documents.some(doc => doc.category === category)), label:'Documentos de la política disponibles' },
    { code:'REPRESENTATION', ok:representative, label:'Poder vigente que cubre apertura y firma' },
    { code:'FINANCIAL_LOCK', ok:!!config?.operationsEnabled, label: config?.operationsEnabled
      ? 'Operaciones empresariales habilitadas por la política' : 'Apertura y operaciones empresariales deshabilitadas por la política' }
  ];
  return { checks, documents, powers, config, today };
}

/** K5-B: la apertura de una empresa solo continúa si todos los requisitos se cumplen. */
export async function assertAdmission(db: Db, req: Request, clientId: string, productVersionId: string) {
  const { checks } = await admissionChecks(db, req, clientId, productVersionId);
  const failed = checks.filter(c => !c.ok);
  if (failed.length) {
    throw { status: 409, code: 'BUSINESS_SAVINGS_ADMISSION', message: 'La empresa no cumple los requisitos para abrir esta cuenta.',
      details: { checks: failed.map(({ code, label }) => ({ code, label })) } };
  }
}

export const readDossier = async (req: Request) => {
  const auth = authOf(req), clientId = uuid.parse(req.params.id), query = get.parse(req.query);
  // El contrato comercial puede actualizar una suscripción vencida. Resuelve ese
  // estado antes del snapshot, y comprueba el alcance en ambas transacciones.
  const commercialAccess = await withCompliance(req, async db => {
    await companyClient(db, req, clientId);
    return resolveCommercialAccess(db, auth.tenantId);
  });
  return withCompliance(req, async db => {
    const { checks, documents, powers, config } = await admissionChecks(db, req, clientId, query.productVersionId ?? null, commercialAccess);
    const items = (await db.query(`SELECT i.id,i.series_id AS "seriesId",i.revision,i.title,i.kind,i.status,i.currency,
      i.max_amount::text AS "maxAmount",i.acts,i.evidence_id AS "evidenceId",i.power_id AS "powerId",i.loan_id AS "loanId",
      i.valid_from::text AS "validFrom",i.valid_until::text AS "validUntil",i.product_version_id AS "productVersionId",
      i.prepared_by=$3 AS "preparedByMe",
      CASE WHEN i.kind='SIGNER' THEN business_savings_signer_valid_210(i)
           ELSE business_savings_signatures_ready_210(i) END AS "authorityCurrent",
      i.valid_from<=(statement_timestamp() AT TIME ZONE o.timezone)::date AND
        coalesce(i.valid_until,'infinity')>=(statement_timestamp() AT TIME ZONE o.timezone)::date AS "withinValidity",
      coalesce(s.signatures,'[]'::jsonb) AS signatures,
      (SELECT k.account_id FROM business_savings_account_links k WHERE k.tenant_id=i.tenant_id AND k.instrument_id=i.id) AS "accountId"
      FROM business_savings_instruments i JOIN organizations o ON o.id=i.tenant_id
      LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('id',s.id,'powerId',s.power_id,'evidenceId',s.evidence_id)
        ORDER BY s.captured_at,s.id) AS signatures FROM business_savings_signatures s
        WHERE (s.tenant_id,s.client_id,s.instrument_id)=(i.tenant_id,i.client_id,i.id)) s ON true
      WHERE i.tenant_id=$1 AND i.client_id=$2 ORDER BY i.prepared_at DESC,i.id LIMIT 21 OFFSET $4`,
    [auth.tenantId,clientId,auth.userId,(query.page-1)*20])).rows;
    const loans = hasPermission(auth, 'loans.view') ? (await db.query(`SELECT id,loan_number AS number,currency FROM loans
      WHERE tenant_id=$1 AND client_id=$2 AND status IN ('DISBURSED','DEFAULTED')
      AND (NOT $3::boolean OR assigned_to=$4) ORDER BY created_at DESC,id LIMIT 100`, [auth.tenantId,clientId,assignedPortfolioOnly(req),auth.userId])).rows : [];
    return { checks, documents, powers, loans, items:items.slice(0,20).map(i => ({
      ...i, loanId: hasPermission(auth,'loans.view') && !assignedPortfolioOnly(req) ? i.loanId : null, suspended: i.status === 'APPROVED' && (!i.authorityCurrent || !i.withinValidity || !config?.preparationEnabled)
    })), hasMore:items.length>20, financialOperationsEnabled:!!config?.operationsEnabled,
    canPrepare:!!config?.preparationEnabled && hasPermission(auth,'accounts.open') && hasPermission(auth,'clients.company.manage'),
    canReview:hasPermission(auth,'accounts.approve') && hasPermission(auth,'clients.company.review') };
  }, { readOnlySnapshot: true });
};

export const createInstrument = async (req: Request) => {
  const auth = authOf(req), clientId = uuid.parse(req.params.id), data = instrument.parse(req.body);
  if (data.kind === 'MANDATE' && !hasPermission(auth, 'loans.view')) fail(403,'BUSINESS_SAVINGS_SCOPE',errors.BUSINESS_SAVINGS_SCOPE!);
  return withCompliance(req, async db => {
    await companyClient(db, req, clientId);
    await preparation(db, auth.tenantId);
    if (data.loanId) await assertLoanInScope(db, req, data.loanId);
    const selected = await product(db,auth.tenantId,data.productVersionId);
    await db.query(`INSERT INTO business_savings_instruments
      (tenant_id,id,client_id,product_version_id,kind,series_id,revision,title,evidence_id,power_id,loan_id,acts,max_amount,currency,valid_from,valid_until,prepared_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
    [auth.tenantId,data.id,clientId,selected.id,data.kind,data.seriesId,data.expectedRevision+1,data.title,data.evidenceId,data.powerId,
      data.loanId,data.acts,data.maxAmount,selected.currency,data.validFrom,data.validUntil,auth.userId]);
    await audit(db,auth.tenantId,auth.userId,'BUSINESS_SAVINGS_DRAFT_CREATED','business-savings',data.id,{ kind:data.kind });
    return { id:data.id };
  });
};

export const captureSignature = async (req: Request) => {
  const auth = authOf(req), clientId = uuid.parse(req.params.id), id = uuid.parse(req.params.instrumentId), data = signature.parse(req.body);
  return withCompliance(req, async db => {
    await companyClient(db, req, clientId);
    await preparation(db,auth.tenantId);
    await db.query(`INSERT INTO business_savings_signatures(tenant_id,client_id,instrument_id,power_id,evidence_id,captured_by)
      VALUES($1,$2,$3,$4,$5,$6)`, [auth.tenantId,clientId,id,data.powerId,data.evidenceId,auth.userId]);
    await audit(db,auth.tenantId,auth.userId,'BUSINESS_SAVINGS_SIGNATURE_CAPTURED','business-savings',id,{});
    return { id };
  });
};

export const reviewInstrument = async (req: Request) => {
  const auth = authOf(req), clientId = uuid.parse(req.params.id), id = uuid.parse(req.params.instrumentId), data = decision.parse(req.body);
  return withCompliance(req, async db => {
    await companyClient(db, req, clientId);
    if (data.action === 'APPROVED') await preparation(db,auth.tenantId);
    if (data.action === 'REVOKED') {
      // K5-B (FC-K5-3): los mandatos que usan el instrumento se suspenden en la misma transacción. Se bloquean
      // antes que el instrumento, en el orden del motor de débitos, para no cruzarse con un cobro en curso.
      const mandates = (await db.query<{ id: string; account_id: string }>(`SELECT id,account_id FROM customer_account_autodebit_mandates
         WHERE tenant_id=$1 AND business_instrument_id=$2 AND status IN ('PENDING_APPROVAL','ACTIVE') ORDER BY id FOR UPDATE`,
      [auth.tenantId,id])).rows;
      for (const mandate of mandates) {
        await db.query(`UPDATE customer_account_autodebit_mandates SET status='SUSPENDED', suspended_by=$3, suspension_reason=$4,
            version=version+1 WHERE tenant_id=$1 AND id=$2`,
        [auth.tenantId,mandate.id,auth.userId,'Instrumento empresarial revocado: '+data.reason]);
        await audit(db,auth.tenantId,auth.userId,'ACCOUNT_AUTODEBIT_MANDATE_SUSPENDED','customer-account',mandate.account_id,
          { mandateId: mandate.id, reason: 'BUSINESS_INSTRUMENT_REVOKED', instrumentId: id });
      }
    }
    const result = await db.query(`UPDATE business_savings_instruments SET status=$4,
      decided_by=CASE WHEN $4='REVOKED' THEN decided_by ELSE $5::uuid END,
      decision_reason=CASE WHEN $4='REVOKED' THEN decision_reason ELSE $6 END,
      revoked_by=CASE WHEN $4='REVOKED' THEN $5::uuid ELSE NULL END,
      revoke_reason=CASE WHEN $4='REVOKED' THEN $6 ELSE NULL END
      WHERE tenant_id=$1 AND client_id=$2 AND id=$3`,[auth.tenantId,clientId,id,data.action,auth.userId,data.reason]);
    if (!result.rowCount) fail(404,'BUSINESS_SAVINGS_NOT_FOUND','Instrumento no encontrado.');
    await audit(db,auth.tenantId,auth.userId,'BUSINESS_SAVINGS_REVIEWED','business-savings',id,{ action:data.action });
    return { id };
  });
};
