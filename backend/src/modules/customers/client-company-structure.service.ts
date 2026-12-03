import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { clientNameSql } from '../../shared/client-display-name.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { companyWideRead } from '../../core/database/company-wide-read.js';
import { maskDocument } from '../identity/identity.rules.js';
import {
  BENEFICIAL_OWNER_RULE,
  determineBeneficialOwners,
  normalizePercent,
  structureFingerprint,
  type BeneficialOwnerResult,
  type StructureParty,
  type StructureRelationship
} from './beneficial-ownership.js';
import { clientIdOf, companyClient, fail, isoDate, optionalDate, optionalText, text } from './client-company.service.js';
import { customersRepository as repository } from './customers.repository.js';

/**
 * K2 — estructura societaria, representación y beneficiarios finales de un cliente empresa.
 *
 * Las relaciones se declaran y se terminan, nunca se editan. Las personas y entidades relacionadas
 * son de la empresa usuaria y se reutilizan entre expedientes; si alguien ya es cliente, se
 * relaciona el cliente. Poderes y determinaciones los prepara una persona y los decide otra.
 * Nada de esto habilita operaciones financieras: el bloqueo de 201 sigue en la base.
 */
export const RELATIONSHIP_TYPES = ['LEGAL_REPRESENTATIVE', 'ATTORNEY_IN_FACT', 'SHAREHOLDER', 'PARTNER',
  'DIRECTOR', 'SENIOR_MANAGER', 'CONTROLLER_OTHER_MEANS'] as const;
export const REPRESENTATION_ACTS = ['LOAN_REQUEST', 'CONTRACT_SIGN', 'ACCOUNT_OPEN', 'ACCOUNT_WITHDRAW',
  'ACCOUNT_TRANSFER', 'AUTODEBIT_AUTHORIZE', 'GUARANTEE_GRANT', 'ACCOUNT_CLOSE'] as const;
const OWNERSHIP_TYPES = new Set(['SHAREHOLDER', 'PARTNER']);
const MAX_FILES = 50;
const EXPIRY_NOTICE_DAYS = 30;

const country = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Indica el país con su código de dos letras.');
const optionalCountry = z.union([country, z.literal(''), z.null()]).optional().transform((v) => (v ? v : null));
const percent = z.string().trim().regex(/^(?:100(?:\.0{1,6})?|\d{1,2}(?:\.\d{1,6})?)$/, 'Indica un porcentaje entre 0 y 100 con hasta seis decimales.')
  .refine((v) => Number(v) > 0, 'El porcentaje debe ser mayor que cero.');

const newPerson = z.object({
  fullName: text(3, 200),
  documentType: z.enum(['CEDULA', 'PASSPORT', 'FOREIGN_ID']),
  documentNumber: text(4, 40),
  documentCountry: country,
  taxId: optionalText(40),
  taxResidenceCountry: optionalCountry,
  nationality: optionalCountry,
  address: optionalText(500)
}).strict().superRefine((data, ctx) => {
  if (data.documentType === 'CEDULA' && (data.documentCountry !== 'DO' || !/^\d{11}$/.test(data.documentNumber.replace(/\D/g, '')))) {
    ctx.addIssue({ code: 'custom', path: ['documentNumber'], message: 'La cédula dominicana tiene 11 dígitos.' });
  }
});
const newEntity = z.object({
  legalName: text(2, 200),
  taxId: text(4, 40),
  taxCountry: country,
  address: optionalText(500)
}).strict();

export const relationshipSchema = z.object({
  type: z.enum(RELATIONSHIP_TYPES),
  holderEntityId: z.string().uuid().nullable().optional().transform((v) => v ?? null),
  counterpart: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('CLIENT'), clientId: z.string().uuid() }).strict(),
    // K3: un cliente de otra sucursal se relaciona por su documento, sin ver sus datos.
    z.object({ kind: z.literal('CLIENT_BY_DOCUMENT'), documentType: z.enum(['CEDULA', 'PASSPORT', 'RNC']), country, number: text(4, 40) }).strict(),
    z.object({ kind: z.literal('PERSON'), personId: z.string().uuid().optional(), person: newPerson.optional() }).strict(),
    z.object({ kind: z.literal('ENTITY'), entityId: z.string().uuid().optional(), entity: newEntity.optional() }).strict()
  ]),
  ownershipPercent: percent.nullable().optional().transform((v) => v ?? null),
  controlBasis: optionalText(1000),
  positionTitle: optionalText(160),
  managementRank: z.number().int().min(1).max(99).nullable().optional().transform((v) => v ?? null),
  validFrom: optionalDate,
  validUntil: optionalDate,
  evidenceDocumentId: z.string().uuid().nullable().optional().transform((v) => v ?? null),
  notes: optionalText(1000),
  idempotencyKey: z.string().uuid()
}).strict().superRefine((data, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  const ownership = OWNERSHIP_TYPES.has(data.type);
  if (ownership && !data.ownershipPercent) issue('ownershipPercent', 'Indica el porcentaje de participación.');
  if (!ownership && data.ownershipPercent) issue('ownershipPercent', 'Solo accionistas y socios tienen participación.');
  if (data.holderEntityId && !ownership) issue('type', 'En la cadena de una entidad solo se declaran socios y accionistas.');
  if (!ownership && data.counterpart.kind === 'ENTITY') issue('counterpart', 'Esta relación es de una persona natural.');
  if (data.type === 'CONTROLLER_OTHER_MEANS' && (data.controlBasis?.length ?? 0) < 10) {
    issue('controlBasis', 'Describe en qué consiste el control (al menos 10 caracteres).');
  }
  if (data.managementRank !== null && data.type !== 'SENIOR_MANAGER' && data.type !== 'DIRECTOR') {
    issue('managementRank', 'El rango solo aplica a directivos y gerentes.');
  }
  if (data.validFrom && data.validUntil && data.validUntil < data.validFrom) issue('validUntil', 'La vigencia termina antes de empezar.');
  const c = data.counterpart;
  if (c.kind === 'PERSON' && Number(!!c.personId) + Number(!!c.person) !== 1) issue('counterpart', 'Elige una persona registrada o registra una nueva.');
  if (c.kind === 'ENTITY' && Number(!!c.entityId) + Number(!!c.entity) !== 1) issue('counterpart', 'Elige una entidad registrada o registra una nueva.');
});

const reasonSchema = z.object({ reason: text(3, 1000) }).strict();
const reviewSchema = z.object({
  action: z.enum(['APPROVE', 'REJECT']),
  notes: z.union([text(3, 1000), z.literal(''), z.null()]).optional()
}).strict().superRefine((data, ctx) => {
  if (data.action === 'REJECT' && !data.notes) ctx.addIssue({ code: 'custom', path: ['notes'], message: 'Explica el motivo del rechazo.' });
});

export const powerSchema = z.object({
  relationshipId: z.string().uuid(),
  acts: z.array(z.enum(REPRESENTATION_ACTS)).min(1).max(REPRESENTATION_ACTS.length)
    .refine((acts) => new Set(acts).size === acts.length, 'Un acto aparece dos veces.'),
  limits: optionalText(1000),
  signatureMode: z.enum(['INDIVIDUAL', 'JOINT']),
  requiredSignatures: z.number().int().min(1).max(20),
  validFrom: isoDate,
  validUntil: optionalDate,
  documentId: z.string().uuid(),
  idempotencyKey: z.string().uuid()
}).strict().superRefine((data, ctx) => {
  if (data.signatureMode === 'INDIVIDUAL' && data.requiredSignatures !== 1) {
    ctx.addIssue({ code: 'custom', path: ['requiredSignatures'], message: 'La firma individual requiere una sola firma.' });
  }
  if (data.signatureMode === 'JOINT' && data.requiredSignatures < 2) {
    ctx.addIssue({ code: 'custom', path: ['requiredSignatures'], message: 'La firma conjunta requiere al menos dos firmas.' });
  }
  if (data.validUntil && data.validUntil < data.validFrom) {
    ctx.addIssue({ code: 'custom', path: ['validUntil'], message: 'La vigencia termina antes de empezar.' });
  }
});

export const determinationSchema = z.object({
  noShareCapitalDeclared: z.boolean().default(false),
  justification: text(10, 2000),
  expectedVersion: z.number().int().min(0),
  expectedFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  idempotencyKey: z.string().uuid()
}).strict();

const idOf = (req: Request, param: string, code: string, message: string) => {
  const parsed = z.string().uuid().safeParse(req.params[param]);
  if (!parsed.success) fail(404, code, message);
  return parsed.data!;
};

// ---------------------------------------------------------------------------
// Lectura de la estructura

type RelationshipRow = {
  id: string; fileId: string; holderEntityId: string | null; holderName: string | null; type: StructureRelationship['type'];
  counterpartClientId: string | null; counterpartPersonId: string | null; counterpartEntityId: string | null;
  clientPartyType: string | null; clientName: string | null; clientDocumentType: string | null; clientDocument: string | null;
  personName: string | null; personDocumentType: string | null; personDocument: string | null; personDocumentCountry: string | null;
  personTaxId: string | null; personTaxCountry: string | null; personNationality: string | null; personAddress: string | null;
  entityName: string | null; entityTaxId: string | null; entityTaxCountry: string | null; entityAddress: string | null;
  ownershipPercent: string | null; controlBasis: string | null; positionTitle: string | null; managementRank: number | null;
  validFrom: string | null; validUntil: string | null; evidenceDocumentId: string | null; evidenceTitle: string | null;
  notes: string | null; status: 'ACTIVE' | 'ENDED'; createdAt: string; createdByName: string;
  endedAt: string | null; endedByName: string | null; endReason: string | null;
};

const RELATIONSHIP_SELECT = `
  SELECT r.id, r.company_client_id AS "fileId", r.holder_entity_id AS "holderEntityId", h.legal_name AS "holderName",
         r.relationship_type AS type, r.counterpart_client_id AS "counterpartClientId",
         r.counterpart_person_id AS "counterpartPersonId", r.counterpart_entity_id AS "counterpartEntityId",
         c.party_type AS "clientPartyType", ${clientNameSql('c')} AS "clientName",
         c.document_type AS "clientDocumentType", c.document_number AS "clientDocument",
         p.full_name AS "personName", p.document_type AS "personDocumentType", p.document_number AS "personDocument",
         p.document_country AS "personDocumentCountry", p.tax_id AS "personTaxId",
         p.tax_residence_country AS "personTaxCountry", p.nationality AS "personNationality", p.address AS "personAddress",
         e.legal_name AS "entityName", e.tax_id AS "entityTaxId", e.tax_country AS "entityTaxCountry", e.address AS "entityAddress",
         r.ownership_percent::text AS "ownershipPercent", r.control_basis AS "controlBasis",
         r.position_title AS "positionTitle", r.management_rank AS "managementRank",
         r.valid_from::text AS "validFrom", r.valid_until::text AS "validUntil",
         r.evidence_document_id AS "evidenceDocumentId", d.title AS "evidenceTitle", r.notes, r.status,
         r.created_at AS "createdAt", creator.name AS "createdByName",
         r.ended_at AS "endedAt", ender.name AS "endedByName", r.end_reason AS "endReason"
    FROM client_company_relationships r
    LEFT JOIN clients c ON c.tenant_id = r.tenant_id AND c.id = r.counterpart_client_id
    LEFT JOIN client_related_persons p ON p.tenant_id = r.tenant_id AND p.id = r.counterpart_person_id
    LEFT JOIN client_related_entities e ON e.tenant_id = r.tenant_id AND e.id = r.counterpart_entity_id
    LEFT JOIN client_related_entities h ON h.tenant_id = r.tenant_id AND h.id = r.holder_entity_id
    LEFT JOIN client_company_documents d ON d.tenant_id = r.tenant_id AND d.id = r.evidence_document_id
    JOIN users creator ON creator.id = r.created_by
    LEFT JOIN users ender ON ender.id = r.ended_by`;

function partyOf(row: RelationshipRow): StructureParty {
  if (row.counterpartPersonId) return { kind: 'RELATED_PERSON', id: row.counterpartPersonId, name: row.personName ?? 'Persona relacionada' };
  if (row.counterpartEntityId) return { kind: 'RELATED_ENTITY', id: row.counterpartEntityId, name: row.entityName ?? 'Entidad relacionada' };
  // Un cliente que no se ve desde la sucursal de quien consulta se trata como empresa sin expediente
  // visible: la cadena queda incompleta y bloquea, en lugar de perder a un posible beneficiario.
  if (row.clientPartyType === 'PERSON') return { kind: 'PERSON_CLIENT', id: row.counterpartClientId!, name: row.clientName ?? 'Cliente de otra sucursal' };
  return { kind: 'COMPANY_CLIENT', id: row.counterpartClientId!, name: row.clientName ?? 'Cliente no visible desde tu acceso' };
}

const toStructure = (row: RelationshipRow): StructureRelationship => ({
  id: row.id, fileId: row.fileId, holderEntityId: row.holderEntityId, type: row.type, counterpart: partyOf(row),
  ownershipPercent: normalizePercent(row.ownershipPercent), controlBasis: row.controlBasis, positionTitle: row.positionTitle,
  managementRank: row.managementRank
});

async function fileRelationships(db: PoolClient, tenantId: string, fileId: string, activeOnly: boolean) {
  return (await db.query<RelationshipRow>(
    `${RELATIONSHIP_SELECT}
      WHERE r.tenant_id = $1 AND r.company_client_id = $2 ${activeOnly ? `AND r.status = 'ACTIVE'` : ''}
      ORDER BY r.status, r.holder_entity_id NULLS FIRST, r.relationship_type, r.created_at, r.id`,
    [tenantId, fileId])).rows;
}

/** Estructura vigente de la empresa y de cada cliente empresa socio, recorrida en anchura. */
async function liveStructure(db: PoolClient, tenantId: string, rootId: string) {
  const all: StructureRelationship[] = [];
  const pending = [rootId];
  const seen = new Set<string>();
  while (pending.length && seen.size < MAX_FILES) {
    const fileId = pending.shift()!;
    if (seen.has(fileId)) continue;
    seen.add(fileId);
    const rows = await fileRelationships(db, tenantId, fileId, true);
    // K3: la naturaleza de un cliente que no se ve desde la sucursal se consulta en toda la empresa, sin su nombre:
    // así un socio persona de otra sucursal cuenta como persona y no deja la cadena incompleta.
    const hidden = rows.filter((row) => row.counterpartClientId && !row.clientPartyType).map((row) => row.counterpartClientId!);
    if (hidden.length) {
      const types = new Map((await companyWideRead(db, () => db.query<{ id: string; partyType: string }>(
        `SELECT id, party_type AS "partyType" FROM clients WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
        [tenantId, hidden]))).rows.map((row) => [row.id, row.partyType]));
      for (const row of rows) if (row.counterpartClientId && !row.clientPartyType) row.clientPartyType = types.get(row.counterpartClientId) ?? null;
    }
    for (const row of rows) {
      const rel = toStructure(row);
      all.push(rel);
      if (OWNERSHIP_TYPES.has(rel.type) && rel.counterpart.kind === 'COMPANY_CLIENT' && !seen.has(rel.counterpart.id)) {
        pending.push(rel.counterpart.id);
      }
    }
  }
  return all;
}

async function rootName(db: PoolClient, tenantId: string, clientId: string) {
  return (await db.query<{ name: string }>(`SELECT ${clientNameSql('c')} AS name FROM clients c WHERE c.tenant_id = $1 AND c.id = $2`,
    [tenantId, clientId])).rows[0]?.name ?? 'Empresa';
}

export async function computeDetermination(db: PoolClient, tenantId: string, clientId: string, noShareCapital = false) {
  const structure = await liveStructure(db, tenantId, clientId);
  const result = determineBeneficialOwners(clientId, await rootName(db, tenantId, clientId), structure, { noShareCapital });
  return { structure, result, fingerprint: structureFingerprint(structure) };
}

function presentRelationship(row: RelationshipRow, canViewDocuments: boolean) {
  const doc = (value: string | null) => (canViewDocuments ? value : maskDocument(value));
  const party = partyOf(row);
  return {
    id: row.id, type: row.type, status: row.status, holderEntityId: row.holderEntityId, holderName: row.holderName,
    counterpart: {
      kind: party.kind, id: party.id, name: party.name,
      document: row.counterpartPersonId
        ? { type: row.personDocumentType, number: doc(row.personDocument), country: row.personDocumentCountry }
        : row.counterpartEntityId
          ? { type: 'TAX_ID', number: row.entityTaxId, country: row.entityTaxCountry }
          : { type: row.clientDocumentType, number: doc(row.clientDocument), country: null },
      taxId: row.counterpartPersonId ? doc(row.personTaxId) : null,
      taxResidenceCountry: row.personTaxCountry, nationality: row.personNationality,
      address: canViewDocuments ? (row.personAddress ?? row.entityAddress) : null
    },
    ownershipPercent: normalizePercent(row.ownershipPercent), controlBasis: row.controlBasis, positionTitle: row.positionTitle,
    managementRank: row.managementRank, validFrom: row.validFrom, validUntil: row.validUntil,
    evidenceDocumentId: row.evidenceDocumentId, evidenceTitle: row.evidenceTitle, notes: row.notes,
    createdAt: row.createdAt, createdByName: row.createdByName,
    endedAt: row.endedAt, endedByName: row.endedByName, endReason: row.endReason
  };
}

export const getCompanyStructure: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId);
      const canViewDocuments = hasPermission(auth, 'clients.related.view');
      const rows = await fileRelationships(db, auth.tenantId, clientId, false);
      return {
        relationships: rows.map((row) => presentRelationship(row, canViewDocuments)),
        canManage: hasPermission(auth, 'clients.company.manage'),
        canViewDocuments
      };
    }, { readOnlySnapshot: true });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

/**
 * K3: ¿hay un cliente con ese documento en otra sucursal de la empresa? Solo devuelve su identificador y
 * naturaleza, nunca su nombre ni datos: sirve para no duplicarlo y para relacionarlo sin verlo.
 */
async function clientByDocumentAnywhere(db: PoolClient, tenantId: string, documentType: string, country: string,
  normalized: string, excludeId: string) {
  return companyWideRead(db, async () => (await db.query<{ id: string; partyType: string }>(
    `SELECT id, party_type AS "partyType" FROM clients
      WHERE tenant_id = $1 AND document_type = $2 AND normalized_document_number = $3
        AND ($2 <> 'PASSPORT' OR issuing_country = $4) AND id <> $5 LIMIT 1`,
    [tenantId, documentType, normalized, country, excludeId])).rows[0] ?? null);
}

const normalizedDocument = async (db: PoolClient, value: string) =>
  (await db.query<{ n: string | null }>('SELECT public.client_document_normalized_206($1) AS n', [value])).rows[0]!.n;

/** Busca por documento antes de registrar: primero clientes visibles, luego personas o entidades ya registradas. */
export const getCompanyPartyLookup: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const query = z.object({
      kind: z.enum(['PERSON', 'ENTITY']),
      documentType: z.enum(['CEDULA', 'PASSPORT', 'FOREIGN_ID', 'TAX_ID']).optional(),
      country: country,
      number: text(4, 40)
    }).strict().parse(req.query);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId);
      const normalized = (await db.query<{ n: string | null }>('SELECT public.client_document_normalized_206($1) AS n', [query.number])).rows[0]!.n;
      if (!normalized) fail(400, 'CLIENT_RELATED_PARTY_INVALID_DOCUMENT', 'El documento no es válido.');
      const clientType = query.kind === 'ENTITY' ? (query.country === 'DO' ? 'RNC' : null) : query.documentType === 'FOREIGN_ID' ? null : query.documentType;
      const client = clientType ? (await db.query<{ id: string; name: string; partyType: string }>(
        `SELECT c.id, ${clientNameSql('c')} AS name, c.party_type AS "partyType" FROM clients c
          WHERE c.tenant_id = $1 AND c.document_type = $2 AND c.normalized_document_number = $3
            AND ($2 <> 'PASSPORT' OR c.issuing_country = $4) AND c.id <> $5 LIMIT 1`,
        [auth.tenantId, clientType, normalized, query.country, clientId])).rows[0] ?? null : null;
      const related = query.kind === 'PERSON'
        ? (await db.query<{ id: string; name: string }>(
          `SELECT id, full_name AS name FROM client_related_persons
            WHERE tenant_id = $1 AND document_type = $2 AND document_country = $3 AND normalized_document = $4`,
          [auth.tenantId, query.documentType ?? 'CEDULA', query.country, normalized])).rows[0] ?? null
        : (await db.query<{ id: string; name: string }>(
          `SELECT id, legal_name AS name FROM client_related_entities
            WHERE tenant_id = $1 AND tax_country = $2 AND normalized_tax_id = $3`,
          [auth.tenantId, query.country, normalized])).rows[0] ?? null;
      // Un cliente de otra sucursal no se muestra: solo se sabe que existe, para relacionarlo sin duplicarlo.
      const clientElsewhere = !client && clientType
        ? !!(await clientByDocumentAnywhere(db, auth.tenantId, clientType, query.country, normalized!, clientId)) : false;
      return { client, related, clientElsewhere };
    }, { readOnlySnapshot: true });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

async function counterpartRef(db: PoolClient, tenantId: string, userId: string, data: z.infer<typeof relationshipSchema>,
  companyId: string): Promise<{ clientId: string | null; personId: string | null; entityId: string | null;
    created: 'PERSON' | 'ENTITY' | null; companyWide?: boolean }> {
  const c = data.counterpart;
  if (c.kind === 'CLIENT_BY_DOCUMENT') {
    const normalized = await normalizedDocument(db, c.number);
    if (!normalized) fail(400, 'CLIENT_RELATED_PARTY_INVALID_DOCUMENT', 'El documento no es válido.');
    const found = await clientByDocumentAnywhere(db, tenantId, c.documentType, c.country, normalized!, companyId);
    if (!found) fail(404, 'CLIENT_NOT_FOUND', 'No hay ningún cliente con ese documento en la empresa.');
    return { clientId: found!.id, personId: null, entityId: null, created: null, companyWide: true };
  }
  // Registrar como persona o entidad a alguien que ya es cliente en otra sucursal lo duplicaría.
  const assertNotClientElsewhere = async (documentType: string, country: string, number: string) => {
    const normalized = await normalizedDocument(db, number);
    if (!normalized) return;
    // Si el cliente se ve, la guarda de la base lo rechaza con su propio mensaje (relacionar el cliente).
    const visible = await db.query(`SELECT 1 FROM clients WHERE tenant_id = $1 AND document_type = $2
        AND normalized_document_number = $3 AND ($2 <> 'PASSPORT' OR issuing_country = $4)`, [tenantId, documentType, normalized, country]);
    if (!visible.rowCount && await clientByDocumentAnywhere(db, tenantId, documentType, country, normalized, companyId)) {
      fail(409, 'CLIENT_RELATED_PARTY_IS_CLIENT_ELSEWHERE',
        'Ya es cliente de la empresa. Relaciónalo como cliente existente; sus datos no se muestran desde tu acceso.');
    }
  };
  if (c.kind === 'CLIENT') {
    const row = (await db.query<{ partyType: string }>(`SELECT party_type AS "partyType" FROM clients WHERE tenant_id = $1 AND id = $2`,
      [tenantId, c.clientId])).rows[0];
    if (!row) fail(404, 'CLIENT_NOT_FOUND', 'El cliente relacionado no existe o no lo ves desde tu acceso.');
    return { clientId: c.clientId, personId: null, entityId: null, created: null };
  }
  if (c.kind === 'PERSON') {
    if (c.personId) {
      const exists = await db.query(`SELECT 1 FROM client_related_persons WHERE tenant_id = $1 AND id = $2`, [tenantId, c.personId]);
      if (!exists.rowCount) fail(404, 'CLIENT_RELATED_PARTY_NOT_FOUND', 'La persona relacionada no existe.');
      return { clientId: null, personId: c.personId, entityId: null, created: null };
    }
    const p = c.person!;
    if (p.documentType !== 'FOREIGN_ID') await assertNotClientElsewhere(p.documentType, p.documentCountry, p.documentNumber);
    const existing = (await db.query<{ id: string }>(
      `SELECT id FROM client_related_persons WHERE tenant_id = $1 AND document_type = $2 AND document_country = $3
          AND normalized_document = public.client_document_normalized_206($4)`,
      [tenantId, p.documentType, p.documentCountry, p.documentNumber])).rows[0];
    if (existing) return { clientId: null, personId: existing.id, entityId: null, created: null };
    const id = randomUUID();
    await db.query(
      `INSERT INTO client_related_persons (id, tenant_id, full_name, document_type, document_number, document_country,
         normalized_document, tax_id, tax_residence_country, nationality, address, created_by)
       VALUES ($1, $2, $3, $4, $5::text, $6, public.client_document_normalized_206($5::text), $7, $8, $9, $10, $11)`,
      [id, tenantId, p.fullName, p.documentType, p.documentNumber, p.documentCountry, p.taxId, p.taxResidenceCountry,
        p.nationality, p.address, userId]);
    return { clientId: null, personId: id, entityId: null, created: 'PERSON' as const };
  }
  if (c.entityId) {
    const exists = await db.query(`SELECT 1 FROM client_related_entities WHERE tenant_id = $1 AND id = $2`, [tenantId, c.entityId]);
    if (!exists.rowCount) fail(404, 'CLIENT_RELATED_PARTY_NOT_FOUND', 'La entidad relacionada no existe.');
    return { clientId: null, personId: null, entityId: c.entityId, created: null };
  }
  const e = c.entity!;
  if (e.taxCountry === 'DO') await assertNotClientElsewhere('RNC', 'DO', e.taxId);
  const existing = (await db.query<{ id: string }>(
    `SELECT id FROM client_related_entities WHERE tenant_id = $1 AND tax_country = $2
        AND normalized_tax_id = public.client_document_normalized_206($3)`,
    [tenantId, e.taxCountry, e.taxId])).rows[0];
  if (existing) return { clientId: null, personId: null, entityId: existing.id, created: null };
  const id = randomUUID();
  await db.query(
    `INSERT INTO client_related_entities (id, tenant_id, legal_name, tax_id, tax_country, normalized_tax_id, address, created_by)
     VALUES ($1, $2, $3, $4::text, $5, public.client_document_normalized_206($4::text), $6, $7)`,
    [id, tenantId, e.legalName, e.taxId, e.taxCountry, e.address, userId]);
  return { clientId: null, personId: null, entityId: id, created: 'ENTITY' as const };
}

export const postCompanyRelationship: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const data = relationshipSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId, true);
      const replay = (await db.query<{ id: string; companyClientId: string; createdBy: string }>(
        `SELECT id, company_client_id AS "companyClientId", created_by AS "createdBy" FROM client_company_relationships
          WHERE tenant_id = $1 AND idempotency_key = $2`, [auth.tenantId, data.idempotencyKey])).rows[0];
      if (replay) {
        if (replay.companyClientId !== clientId || replay.createdBy !== auth.userId) {
          fail(409, 'IDEMPOTENCY_CONFLICT', 'La clave de la solicitud ya se usó para otra operación.');
        }
        return { id: replay.id, replayed: true };
      }
      const ref = await counterpartRef(db, auth.tenantId, auth.userId, data, clientId);
      const id = randomUUID();
      // Con un cliente de otra sucursal, la guarda de la base necesita verlo para comprobar su naturaleza.
      const insert = (sql: string, params: unknown[]) => ref.companyWide
        ? companyWideRead(db, () => db.query(sql, params)) : db.query(sql, params);
      await insert(
        `INSERT INTO client_company_relationships (id, tenant_id, company_client_id, holder_entity_id, relationship_type,
           counterpart_client_id, counterpart_person_id, counterpart_entity_id, ownership_percent, control_basis,
           position_title, management_rank, valid_from, valid_until, evidence_document_id, notes, created_by, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
        [id, auth.tenantId, clientId, data.holderEntityId, data.type, ref.clientId, ref.personId, ref.entityId,
          data.ownershipPercent, data.controlBasis, data.positionTitle, data.managementRank, data.validFrom, data.validUntil,
          data.evidenceDocumentId, data.notes, auth.userId, data.idempotencyKey]);
      await audit(db, auth.tenantId, auth.userId, 'CLIENT_COMPANY_RELATIONSHIP_ADDED', 'client', clientId, {
        relationshipId: id, type: data.type, counterpartKind: data.counterpart.kind,
        registeredParty: ref.created, ownershipPercent: data.ownershipPercent
      });
      return { id, replayed: false };
    });
    res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) {
    next(error);
  }
};

export const postCompanyRelationshipEnd: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const relationshipId = idOf(req, 'relationshipId', 'CLIENT_COMPANY_RELATIONSHIP_NOT_FOUND', 'Relación no encontrada.');
    const data = reasonSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId, true);
      const row = (await db.query<{ status: string; type: string }>(
        `SELECT status, relationship_type AS type FROM client_company_relationships
          WHERE tenant_id = $1 AND company_client_id = $2 AND id = $3 FOR UPDATE`,
        [auth.tenantId, clientId, relationshipId])).rows[0];
      if (!row) fail(404, 'CLIENT_COMPANY_RELATIONSHIP_NOT_FOUND', 'Relación no encontrada.');
      if (row!.status !== 'ACTIVE') fail(409, 'CLIENT_COMPANY_RELATIONSHIP_ENDED', 'La relación ya terminó.');
      // Terminar a un socio intermedio deja a sus socios fuera de la estructura vigente: se terminan con él.
      const ended: Array<{ id: string }> = [];
      let batch = [relationshipId];
      while (batch.length) {
        const rows = (await db.query<{ id: string; entityId: string | null }>(
          `UPDATE client_company_relationships SET status = 'ENDED', ended_by = $3, ended_at = CURRENT_TIMESTAMP, end_reason = $4
            WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND status = 'ACTIVE'
            RETURNING id, counterpart_entity_id AS "entityId"`,
          [auth.tenantId, batch, auth.userId, data.reason])).rows;
        ended.push(...rows);
        const entities = rows.map((r) => r.entityId).filter((id): id is string => !!id);
        if (!entities.length) break;
        // Los socios de una entidad que deja la estructura salen con ella, salvo que otra relación vigente la mantenga.
        batch = (await db.query<{ id: string }>(
          `SELECT r.id FROM client_company_relationships r
            WHERE r.tenant_id = $1 AND r.company_client_id = $2 AND r.status = 'ACTIVE' AND r.holder_entity_id = ANY($3::uuid[])
              AND NOT EXISTS (SELECT 1 FROM client_company_relationships kept
                               WHERE kept.tenant_id = r.tenant_id AND kept.company_client_id = r.company_client_id
                                 AND kept.status = 'ACTIVE' AND kept.counterpart_entity_id = r.holder_entity_id)
            FOR UPDATE`, [auth.tenantId, clientId, entities])).rows.map((r) => r.id);
      }
      // Un poder sin relación vigente no representa a nadie: se revoca con la relación.
      const revoked = (await db.query<{ id: string }>(
        `UPDATE client_representation_powers SET status = 'REVOKED', revoked_by = $3, revoked_at = CURRENT_TIMESTAMP,
                revoke_reason = $4
          WHERE tenant_id = $1 AND relationship_id = ANY($2::uuid[]) AND status IN ('PENDING_REVIEW','APPROVED')
          RETURNING id`, [auth.tenantId, ended.map((r) => r.id), auth.userId, `Relación terminada: ${data.reason}`.slice(0, 1000)])).rows;
      await audit(db, auth.tenantId, auth.userId, 'CLIENT_COMPANY_RELATIONSHIP_ENDED', 'client', clientId, {
        relationshipId, endedRelationships: ended.map((r) => r.id), revokedPowers: revoked.map((r) => r.id)
      });
      return { id: relationshipId, endedRelationships: ended.length, revokedPowers: revoked.length };
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

// ---------------------------------------------------------------------------
// Poderes de representación

type PowerRow = {
  id: string; relationshipId: string; relationshipType: string; relationshipStatus: string; representativeName: string;
  acts: string[]; limits: string | null; signatureMode: string; requiredSignatures: number;
  validFrom: string; validUntil: string | null; documentId: string; documentTitle: string; status: string;
  preparedById: string; preparedByName: string; preparedAt: string; reviewedByName: string | null; reviewedAt: string | null;
  reviewNotes: string | null; revokedByName: string | null; revokedAt: string | null; revokeReason: string | null; today: string;
};

const POWER_SELECT = `
  SELECT w.id, w.relationship_id AS "relationshipId", r.relationship_type AS "relationshipType", r.status AS "relationshipStatus",
         coalesce(${clientNameSql('c')}, p.full_name, 'Representante') AS "representativeName",
         w.acts, w.limits, w.signature_mode AS "signatureMode", w.required_signatures AS "requiredSignatures",
         w.valid_from::text AS "validFrom", w.valid_until::text AS "validUntil", w.document_id AS "documentId",
         d.title AS "documentTitle", w.status, w.prepared_by AS "preparedById", preparer.name AS "preparedByName",
         w.prepared_at AS "preparedAt", reviewer.name AS "reviewedByName", w.reviewed_at AS "reviewedAt",
         w.review_notes AS "reviewNotes", revoker.name AS "revokedByName", w.revoked_at AS "revokedAt",
         w.revoke_reason AS "revokeReason", (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date::text AS today
    FROM client_representation_powers w
    JOIN organizations o ON o.id = w.tenant_id
    JOIN client_company_relationships r ON r.tenant_id = w.tenant_id AND r.id = w.relationship_id
    LEFT JOIN clients c ON c.tenant_id = r.tenant_id AND c.id = r.counterpart_client_id
    LEFT JOIN client_related_persons p ON p.tenant_id = r.tenant_id AND p.id = r.counterpart_person_id
    JOIN client_company_documents d ON d.tenant_id = w.tenant_id AND d.id = w.document_id
    JOIN users preparer ON preparer.id = w.prepared_by
    LEFT JOIN users reviewer ON reviewer.id = w.reviewed_by
    LEFT JOIN users revoker ON revoker.id = w.revoked_by`;

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Estado efectivo de un poder en la fecha de la empresa: lo decide el backend, no la pantalla. */
export function powerEffect(row: Pick<PowerRow, 'status' | 'relationshipStatus' | 'validFrom' | 'validUntil' | 'today' | 'representativeName'>) {
  if (row.status === 'PENDING_REVIEW') return { effect: 'PENDING_REVIEW', reason: 'Pendiente de aprobación por otra persona.' };
  if (row.status === 'REJECTED') return { effect: 'REJECTED', reason: 'El poder fue rechazado.' };
  if (row.status === 'REVOKED') return { effect: 'REVOKED', reason: `El poder de ${row.representativeName} fue revocado.` };
  if (row.relationshipStatus !== 'ACTIVE') return { effect: 'RELATIONSHIP_ENDED', reason: `${row.representativeName} ya no representa a la empresa.` };
  if (row.validFrom > row.today) return { effect: 'NOT_YET_VALID', reason: `El poder de ${row.representativeName} rige desde el ${row.validFrom}.` };
  if (row.validUntil && row.validUntil < row.today) return { effect: 'EXPIRED', reason: `El poder de ${row.representativeName} venció el ${row.validUntil}.` };
  return { effect: 'EFFECTIVE', reason: null };
}

function presentPower(row: PowerRow, userId: string, canReview: boolean) {
  const { today, ...rest } = row;
  const effect = powerEffect(row);
  return {
    ...rest, ...effect,
    expiresInDays: effect.effect === 'EFFECTIVE' && row.validUntil ? daysBetween(today, row.validUntil) : null,
    expiresSoon: effect.effect === 'EFFECTIVE' && !!row.validUntil && daysBetween(today, row.validUntil) <= EXPIRY_NOTICE_DAYS,
    canReview: canReview && row.status === 'PENDING_REVIEW' && row.preparedById !== userId
  };
}

export const getRepresentationPowers: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId);
      const rows = (await db.query<PowerRow>(`${POWER_SELECT} WHERE w.tenant_id = $1 AND w.company_client_id = $2
        ORDER BY (w.status = 'PENDING_REVIEW') DESC, w.prepared_at DESC, w.id`, [auth.tenantId, clientId])).rows;
      const canReview = hasPermission(auth, 'clients.company.review');
      return { items: rows.map((row) => presentPower(row, auth.userId, canReview)), canManage: hasPermission(auth, 'clients.company.manage') };
    }, { readOnlySnapshot: true });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const postRepresentationPower: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const data = powerSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId, true);
      const replay = (await db.query<{ id: string; companyClientId: string; preparedBy: string }>(
        `SELECT id, company_client_id AS "companyClientId", prepared_by AS "preparedBy" FROM client_representation_powers
          WHERE tenant_id = $1 AND idempotency_key = $2`, [auth.tenantId, data.idempotencyKey])).rows[0];
      if (replay) {
        if (replay.companyClientId !== clientId || replay.preparedBy !== auth.userId) {
          fail(409, 'IDEMPOTENCY_CONFLICT', 'La clave de la solicitud ya se usó para otra operación.');
        }
        return { id: replay.id, replayed: true };
      }
      const id = randomUUID();
      await db.query(
        `INSERT INTO client_representation_powers (id, tenant_id, company_client_id, relationship_id, acts, limits,
           signature_mode, required_signatures, valid_from, valid_until, document_id, prepared_by, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [id, auth.tenantId, clientId, data.relationshipId, data.acts, data.limits, data.signatureMode, data.requiredSignatures,
          data.validFrom, data.validUntil, data.documentId, auth.userId, data.idempotencyKey]);
      await audit(db, auth.tenantId, auth.userId, 'CLIENT_REPRESENTATION_POWER_PREPARED', 'client', clientId, {
        powerId: id, relationshipId: data.relationshipId, acts: data.acts, signatureMode: data.signatureMode
      });
      return { id, replayed: false };
    });
    res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) {
    next(error);
  }
};

export const postRepresentationPowerReview: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const powerId = idOf(req, 'powerId', 'CLIENT_REPRESENTATION_POWER_NOT_FOUND', 'Poder no encontrado.');
    const data = reviewSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId, true);
      const power = (await db.query<{ status: string; preparedBy: string; relationshipStatus: string }>(
        `SELECT w.status, w.prepared_by AS "preparedBy", r.status AS "relationshipStatus"
           FROM client_representation_powers w JOIN client_company_relationships r ON r.tenant_id = w.tenant_id AND r.id = w.relationship_id
          WHERE w.tenant_id = $1 AND w.company_client_id = $2 AND w.id = $3 FOR UPDATE OF w`,
        [auth.tenantId, clientId, powerId])).rows[0];
      if (!power) fail(404, 'CLIENT_REPRESENTATION_POWER_NOT_FOUND', 'Poder no encontrado.');
      if (power!.status !== 'PENDING_REVIEW') fail(409, 'CLIENT_REPRESENTATION_POWER_DECIDED', 'Este poder ya fue decidido.');
      if (power!.preparedBy === auth.userId) fail(403, 'CLIENT_REPRESENTATION_POWER_SELF_REVIEW', 'Otra persona debe revisar el poder que preparaste.');
      if (data.action === 'APPROVE' && power!.relationshipStatus !== 'ACTIVE') {
        fail(409, 'CLIENT_COMPANY_RELATIONSHIP_ENDED', 'La relación del representante ya terminó.');
      }
      const status = data.action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      await db.query(
        `UPDATE client_representation_powers SET status = $4, reviewed_by = $5, reviewed_at = CURRENT_TIMESTAMP, review_notes = $6
          WHERE tenant_id = $1 AND company_client_id = $2 AND id = $3`,
        [auth.tenantId, clientId, powerId, status, auth.userId, data.notes || null]);
      await audit(db, auth.tenantId, auth.userId,
        status === 'APPROVED' ? 'CLIENT_REPRESENTATION_POWER_APPROVED' : 'CLIENT_REPRESENTATION_POWER_REJECTED',
        'client', clientId, { powerId });
      return { id: powerId, status };
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const postRepresentationPowerRevoke: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const powerId = idOf(req, 'powerId', 'CLIENT_REPRESENTATION_POWER_NOT_FOUND', 'Poder no encontrado.');
    const data = reasonSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId, true);
      const power = (await db.query<{ status: string }>(
        `SELECT status FROM client_representation_powers WHERE tenant_id = $1 AND company_client_id = $2 AND id = $3 FOR UPDATE`,
        [auth.tenantId, clientId, powerId])).rows[0];
      if (!power) fail(404, 'CLIENT_REPRESENTATION_POWER_NOT_FOUND', 'Poder no encontrado.');
      if (power!.status !== 'PENDING_REVIEW' && power!.status !== 'APPROVED') {
        fail(409, 'CLIENT_REPRESENTATION_POWER_DECIDED', 'Este poder ya no está vigente.');
      }
      await db.query(
        `UPDATE client_representation_powers SET status = 'REVOKED', revoked_by = $4, revoked_at = CURRENT_TIMESTAMP, revoke_reason = $5
          WHERE tenant_id = $1 AND company_client_id = $2 AND id = $3`,
        [auth.tenantId, clientId, powerId, auth.userId, data.reason]);
      await audit(db, auth.tenantId, auth.userId, 'CLIENT_REPRESENTATION_POWER_REVOKED', 'client', clientId, { powerId });
      return { id: powerId, status: 'REVOKED' };
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

/**
 * Quién puede representar a la empresa para un acto, en la fecha de la empresa. K4/K5 lo usarán en el
 * momento del acto; hoy las operaciones financieras de empresas siguen cerradas y así se informa.
 */
export async function representationFor(db: PoolClient, tenantId: string, clientId: string, act: (typeof REPRESENTATION_ACTS)[number]) {
  const rows = (await db.query<PowerRow>(`${POWER_SELECT} WHERE w.tenant_id = $1 AND w.company_client_id = $2 AND $3 = ANY(w.acts)
     AND w.status IN ('APPROVED','REVOKED') ORDER BY w.valid_from, w.id`, [tenantId, clientId, act])).rows;
  const evaluated = rows.map((row) => ({ row, ...powerEffect(row) }));
  const effective = evaluated.filter((p) => p.effect === 'EFFECTIVE');
  return {
    act,
    financialOperationsEnabled: false,
    representationAvailable: effective.length > 0,
    representatives: effective.map(({ row }) => ({
      powerId: row.id, name: row.representativeName, signatureMode: row.signatureMode,
      requiredSignatures: row.requiredSignatures, validUntil: row.validUntil, limits: row.limits
    })),
    blockedReasons: [
      'Las operaciones financieras para empresas todavía no están disponibles.',
      ...(effective.length ? [] : evaluated.map((p) => p.reason).filter((r): r is string => !!r)),
      ...(effective.length || evaluated.length ? [] : ['Ningún poder aprobado cubre este acto.'])
    ]
  };
}

export const getRepresentationCheck: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const { act } = z.object({ act: z.enum(REPRESENTATION_ACTS) }).strict().parse(req.query);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId);
      return representationFor(db, auth.tenantId, clientId, act);
    }, { readOnlySnapshot: true });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

// ---------------------------------------------------------------------------
// Beneficiarios finales

type DeterminationRow = {
  id: string; version: number; status: string; ruleCode: string; thresholdPercent: string; method: string;
  owners: BeneficialOwnerResult['owners']; issues: BeneficialOwnerResult['issues']; blocking: boolean;
  structureFingerprint: string; justification: string; preparedById: string; preparedByName: string; preparedAt: string;
  reviewedByName: string | null; reviewedAt: string | null; reviewNotes: string | null;
};

export const getBeneficialOwners: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const { noShareCapital } = z.object({ noShareCapital: z.enum(['true', 'false']).optional() }).strict().parse(req.query);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId);
      const live = await computeDetermination(db, auth.tenantId, clientId, noShareCapital === 'true');
      const versions = (await db.query<DeterminationRow>(
        `SELECT b.id, b.version, b.status, b.rule_code AS "ruleCode", b.threshold_percent::text AS "thresholdPercent",
                b.method, b.owners, b.issues, b.blocking, b.structure_fingerprint AS "structureFingerprint",
                b.justification, b.no_share_capital_declared AS "noShareCapitalDeclared", b.prepared_by AS "preparedById", preparer.name AS "preparedByName", b.prepared_at AS "preparedAt",
                reviewer.name AS "reviewedByName", b.reviewed_at AS "reviewedAt", b.review_notes AS "reviewNotes"
           FROM client_beneficial_owner_determinations b
           JOIN users preparer ON preparer.id = b.prepared_by
           LEFT JOIN users reviewer ON reviewer.id = b.reviewed_by
          WHERE b.tenant_id = $1 AND b.company_client_id = $2 ORDER BY b.version DESC`, [auth.tenantId, clientId])).rows
        .map((row) => ({ ...row, stale: row.structureFingerprint !== live.fingerprint }));
      const pending = versions.find((v) => v.status === 'PENDING_REVIEW') ?? null;
      return {
        preview: { ...live.result, fingerprint: live.fingerprint },
        current: versions.find((v) => v.status === 'APPROVED') ?? null,
        pending,
        versions,
        latestVersion: versions[0]?.version ?? 0,
        canPrepare: hasPermission(auth, 'clients.company.manage') && !pending,
        canReview: hasPermission(auth, 'clients.company.review') && !!pending && pending.preparedById !== auth.userId
      };
    }, { readOnlySnapshot: true });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const postBeneficialOwnerDetermination: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const data = determinationSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId, true);
      const replay = (await db.query<{ id: string; companyClientId: string; preparedBy: string; version: number }>(
        `SELECT id, company_client_id AS "companyClientId", prepared_by AS "preparedBy", version
           FROM client_beneficial_owner_determinations WHERE tenant_id = $1 AND idempotency_key = $2`,
        [auth.tenantId, data.idempotencyKey])).rows[0];
      if (replay) {
        if (replay.companyClientId !== clientId || replay.preparedBy !== auth.userId) {
          fail(409, 'IDEMPOTENCY_CONFLICT', 'La clave de la solicitud ya se usó para otra operación.');
        }
        return { id: replay.id, version: replay.version, replayed: true };
      }
      const latest = (await db.query<{ version: number; status: string }>(
        `SELECT version, status FROM client_beneficial_owner_determinations WHERE tenant_id = $1 AND company_client_id = $2
          ORDER BY version DESC LIMIT 1`, [auth.tenantId, clientId])).rows[0];
      if ((latest?.version ?? 0) !== data.expectedVersion) {
        fail(409, 'BENEFICIAL_OWNERS_VERSION_STALE', 'Otra persona preparó una determinación. Revisa la vigente.');
      }
      if (latest?.status === 'PENDING_REVIEW') fail(409, 'BENEFICIAL_OWNERS_PENDING', 'Ya hay una determinación pendiente de revisión.');
      const live = await computeDetermination(db, auth.tenantId, clientId, data.noShareCapitalDeclared);
      if (live.fingerprint !== data.expectedFingerprint) {
        fail(409, 'BENEFICIAL_OWNERS_STRUCTURE_CHANGED', 'La estructura cambió mientras la revisabas. Vuelve a calcular.');
      }
      const id = randomUUID();
      const version = (latest?.version ?? 0) + 1;
      await db.query(
        `INSERT INTO client_beneficial_owner_determinations (id, tenant_id, company_client_id, version, rule_code,
           threshold_percent, method, owners, issues, blocking, structure_snapshot, structure_fingerprint, justification,
           prepared_by, idempotency_key, no_share_capital_declared)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [id, auth.tenantId, clientId, version, BENEFICIAL_OWNER_RULE.code, BENEFICIAL_OWNER_RULE.thresholdPercent,
          live.result.method, JSON.stringify(live.result.owners), JSON.stringify(live.result.issues), live.result.blocking,
          JSON.stringify({ relationships: live.structure, ownership: live.result.ownership }), live.fingerprint,
          data.justification, auth.userId, data.idempotencyKey, data.noShareCapitalDeclared]);
      await audit(db, auth.tenantId, auth.userId, 'CLIENT_BENEFICIAL_OWNERS_PREPARED', 'client', clientId, {
        determinationId: id, version, method: live.result.method, owners: live.result.owners.length, blocking: live.result.blocking
      });
      return { id, version, replayed: false };
    });
    res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) {
    next(error);
  }
};

export const postBeneficialOwnerReview: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = clientIdOf(req);
    const determinationId = idOf(req, 'determinationId', 'BENEFICIAL_OWNERS_NOT_FOUND', 'Determinación no encontrada.');
    const data = reviewSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (db) => {
      await companyClient(db, req, clientId, true);
      const row = (await db.query<{ status: string; preparedBy: string; version: number; blocking: boolean; fingerprint: string;
        noShareCapital: boolean }>(
        `SELECT status, prepared_by AS "preparedBy", version, blocking, structure_fingerprint AS fingerprint,
                no_share_capital_declared AS "noShareCapital"
           FROM client_beneficial_owner_determinations WHERE tenant_id = $1 AND company_client_id = $2 AND id = $3 FOR UPDATE`,
        [auth.tenantId, clientId, determinationId])).rows[0];
      if (!row) fail(404, 'BENEFICIAL_OWNERS_NOT_FOUND', 'Determinación no encontrada.');
      if (row!.status !== 'PENDING_REVIEW') fail(409, 'BENEFICIAL_OWNERS_DECIDED', 'Esta determinación ya fue decidida.');
      if (row!.preparedBy === auth.userId) fail(403, 'BENEFICIAL_OWNERS_SELF_REVIEW', 'Otra persona debe revisar la determinación que preparaste.');
      if (data.action === 'APPROVE') {
        if (row!.blocking) fail(409, 'BENEFICIAL_OWNERS_BLOCKED', 'La determinación tiene bloqueos: corrige la estructura y vuelve a calcular.');
        const live = await computeDetermination(db, auth.tenantId, clientId, row!.noShareCapital);
        if (live.fingerprint !== row!.fingerprint) {
          fail(409, 'BENEFICIAL_OWNERS_STALE', 'La estructura cambió después de preparar la determinación. Recházala y prepara otra.');
        }
        await db.query(`UPDATE client_beneficial_owner_determinations SET status = 'SUPERSEDED'
          WHERE tenant_id = $1 AND company_client_id = $2 AND status = 'APPROVED'`, [auth.tenantId, clientId]);
      }
      const status = data.action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      await db.query(
        `UPDATE client_beneficial_owner_determinations SET status = $4, reviewed_by = $5, reviewed_at = CURRENT_TIMESTAMP, review_notes = $6
          WHERE tenant_id = $1 AND company_client_id = $2 AND id = $3`,
        [auth.tenantId, clientId, determinationId, status, auth.userId, data.notes || null]);
      await audit(db, auth.tenantId, auth.userId,
        status === 'APPROVED' ? 'CLIENT_BENEFICIAL_OWNERS_APPROVED' : 'CLIENT_BENEFICIAL_OWNERS_REJECTED',
        'client', clientId, { determinationId, version: row!.version });
      return { id: determinationId, status };
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
};
