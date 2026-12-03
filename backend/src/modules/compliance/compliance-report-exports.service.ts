import type { Request } from 'express';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assertClientInScope } from '../customers/client-scope.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { complianceProfile } from '../customers/client-compliance.service.js';
import { fail, withCompliance } from './compliance-context.js';
import { makeComplianceFile } from './compliance-report-files.js';
import { riskDossier } from './compliance-risk.service.js';
import * as kyb from './kyb.service.js';
import * as screening from './screening.service.js';
import * as aml from './aml.service.js';
import * as cases from './investigations.service.js';

const id = z.uuid();

function assertExport(req: Request, permissions: string[]) {
  const auth = authOf(req);
  if (!['reports.export', ...permissions].every(permission => hasPermission(auth, permission))) {
    fail(403, 'COMPLIANCE_FILE_SCOPE', 'La sesión requiere permiso de consulta del módulo y exportación.');
  }
}

function nativeRequest(req: Request, query: Record<string, unknown>): Request {
  return Object.create(req, { query: { value: query } }) as Request;
}

function fields(row: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(keys.map(key => [key, row[key] ?? null]));
}

const profileFields = ['id', 'version', 'pepStatus', 'riskRating', 'dueDiligenceLevel', 'economicActivity',
  'sourceOfFunds', 'nextReviewOn', 'preparedAt', 'preparedByName', 'decision', 'reviewedAt', 'reviewedByName', 'reviewReason'];

export function dueDiligenceFile(req: Request) {
  assertExport(req, ['clients.compliance.view']);
  const { clientId, ...filter } = z.object({ clientId: id,
    beforeVersion: z.number().int().positive().max(2147483647).optional() }).strict().parse(req.body);
  const request = Object.create(nativeRequest(req, filter), { params: { value: { clientId } } }) as Request;
  return makeComplianceFile(req, 'C2_K3_DUE_DILIGENCE', false, async () => {
    const risk = await riskDossier(request);
    const profile = await complianceProfile(request);
    const business = risk.partyType === 'COMPANY' ? await kyb.dossier(request) : null;
    const sections = [
      { label: 'Expediente', records: [{ referencia: clientId, tipo: risk.partyType, cliente: business?.company.name ?? profile.clientName,
        estado: profile.state, matriz: risk.matrixCode, versionMatriz: risk.matrix?.version }] },
      { label: 'Perfil y revisiones', records: profile.history.map(item => fields(item, profileFields)) },
      { label: 'Documentos autorizados', records: risk.partyType === 'PERSON' ? profile.documents : risk.documents },
      { label: 'Evaluaciones de riesgo', records: risk.history.map(item => fields(item,
        ['id', 'version', 'matrixVersion', 'result', 'preparedAt', 'preparedByName', 'decision', 'reviewReason',
          'reviewedByName', 'reviewedAt', 'nextReviewOn'])) },
      { label: 'Alcance', records: [{ masEvaluaciones: risk.hasMore, anteriorA: filter.beforeVersion,
        permisoDocumental: risk.canViewDocuments }] }
    ];
    if (business) {
      const visible = new Set(business.counterparts.filter(item => item.visible).map(item => `${item.kind}:${item.id}`));
      sections.push(
        { label: 'Perfil empresarial', records: [fields(business.company,
          ['profileVersion', 'profileStatus', 'legalForm', 'economicActivity', 'relationshipPurpose', 'registryValidUntil']),
        { avisos: business.flags, determinacion: fields(business.beneficialOwners,
          ['approvedVersion', 'pending', 'stale', 'method', 'blocking', 'issues']) }] },
        { label: 'Beneficiarios finales visibles', records: business.beneficialOwners.owners
          .filter(owner => visible.has(`${owner.kind}:${owner.id}`)) },
        { label: 'Contrapartes visibles', records: business.counterparts.filter(item => item.visible)
          .map(item => fields(item, ['kind', 'id', 'name', 'relationships'])) },
        { label: 'Poderes', records: business.powers }
      );
    }
    return { title: 'Debida diligencia KYC / KYB', revision: profile.current?.version, sections };
  }, async db => {
    await assertClientInScope(db, req, clientId, { hideArchived: true });
    if (!(await db.query('SELECT 1 FROM clients WHERE tenant_id=$1 AND id=$2 AND NOT is_archived AND NOT is_anonymized',
      [authOf(req).tenantId, clientId])).rowCount) fail(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
  });
}

export function screeningFile(req: Request) {
  assertExport(req, ['compliance.screening.view', 'clients.compliance.view']);
  const filter = z.object({ clientId: id, before: id.optional(), pending: z.enum(['true', 'false']).optional(),
    pepBefore: id.optional() }).strict().parse(req.body);
  return makeComplianceFile(req, 'C3_SCREENING_PEP', false, async () => {
    const data = await screening.dashboard(nativeRequest(req, filter));
    return { title: 'Screening y PEP · expediente interno', sections: [
      { label: 'Alcance', records: [{ expediente: filter.clientId, soloPendientes: filter.pending === 'true',
        estadoPEP: data.pepStatus, siguientesVerificaciones: Boolean(data.next), siguientesObservacionesPEP: Boolean(data.nextPep),
        coberturaIncompleta: data.coverage.some(source => source.status !== 'READY') }] },
      { label: 'Cobertura vigente', records: data.coverage },
      { label: 'Verificaciones, coincidencias y resoluciones', records: data.items },
      { label: 'Observaciones y revisiones PEP', records: data.pep }
    ] };
  }, async db => { await screening.subject(db, req, filter.clientId); });
}

export function monitoringFile(req: Request) {
  assertExport(req, ['compliance.view']);
  const { section, ...filter } = z.object({ section: z.enum(['rules', 'runs', 'findings']),
    runId: id.optional(), before: id.optional(), page: z.number().int().min(1).max(10000).optional() }).strict().parse(req.body);
  return makeComplianceFile(req, 'C4_AML', true, async () => {
    const data = await aml.dashboard(nativeRequest(req, filter));
    return { title: 'Monitoreo AML · expediente interno', sections: [
      { label: 'Alcance', records: [{ seccion: section, pagina: filter.page ?? 1, ejecucion: filter.runId, siguiente: section === 'findings' ? Boolean(data.next) : data.hasNext }] },
      { label: section === 'rules' ? 'Reglas' : section === 'runs' ? 'Ejecuciones' : 'Hallazgos y decisiones',
        records: section === 'rules' ? data.rules : section === 'runs' ? data.runs : data.items }
    ] };
  }, async db => { await aml.monitoringAccess(db, req); });
}

export function investigationFile(req: Request) {
  assertExport(req, ['compliance.investigations.view']);
  const { investigationId, alertBefore, ...filter } = z.object({ investigationId: id,
    before: z.string().max(400).optional(), alertBefore: z.string().max(400).optional() }).strict().parse(req.body);
  const request = Object.create(nativeRequest(req, filter), { params: { value: { investigationId } } }) as Request;
  return makeComplianceFile(req, 'C5_INVESTIGATION', true, async () => {
    const detail = await cases.details(request);
    const history = await cases.history(request);
    const alerts = await cases.alerts(nativeRequest(req, { investigationId, before: alertBefore }));
    return { title: 'Investigación · expediente interno', entityId: investigationId, revision: detail.revision, sections: [
      { label: 'Expediente', records: [detail] },
      { label: 'Alertas vinculadas y asignaciones', records: alerts.items },
      { label: 'Decisiones y seguimiento', records: history.items },
      { label: 'Alcance', records: [{ masHistorial: Boolean(history.next), masAlertas: Boolean(alerts.next) }] }
    ] };
  }, async db => {
    const auth = await cases.investigationAccess(db, req);
    if (!(await db.query('SELECT 1 FROM compliance_investigations WHERE (tenant_id,id)=($1,$2)',
      [auth.tenantId, investigationId])).rowCount) {
      fail(404, 'C5_NOT_FOUND', 'No se encontró el registro autorizado.');
    }
  });
}

export function investigationQueueFile(req: Request) {
  assertExport(req, ['compliance.investigations.view']);
  const { section, ...filter } = z.discriminatedUnion('section', [
    z.object({ section: z.literal('alerts'), source: z.enum(['SCREENING', 'AML']).optional(),
      state: z.enum(['PENDING', 'REFERRED', 'LINKED', 'FALSE_POSITIVE']).optional(),
      severity: z.string().max(32).optional(), assigneeId: id.optional(), before: z.string().max(400).optional() }).strict(),
    z.object({ section: z.literal('cases'), status: z.enum(['INVESTIGATING', 'ESCALATED', 'DISMISSED', 'CLOSED']).optional(),
      assigneeId: id.optional(), before: z.string().max(400).optional() }).strict()
  ]).parse(req.body);
  const request = nativeRequest(req, filter);
  return makeComplianceFile(req, 'C5_QUEUE', true, async () => {
    const data = await (section === 'alerts' ? cases.alerts(request) : cases.cases(request));
    return { title: 'Bandeja de investigaciones · uso interno', sections: [
      { label: 'Alcance', records: [{ seccion: section, hayMas: Boolean(data.next) }] },
      { label: section === 'alerts' ? 'Alertas y asignaciones' : 'Expedientes', records: data.items }
    ] };
  }, async db => { await cases.investigationAccess(db, req); });
}
