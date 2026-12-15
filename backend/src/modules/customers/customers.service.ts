import { randomUUID } from 'node:crypto';
import { CLIENT_PERSONAL_FIELDS, canReadClientPersonalData, clientDirectoryProjection, resolveClientScope } from '../../core/security/client-access.js';
import { loanBalanceSql } from '../loans/loan-balance.sql.js';
import { canReadArchivedClients } from './client-lifecycle.rules.js';
import type { RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  offsetOf,
  pageOf,
  paginationQuerySchema
} from '../../shared/http/pagination.js';
import {
  hasPermission
} from '../../core/security/auth.middleware.js';
import {
  canReviewClient,
  initialClientApproval,
  nextClientApprovalStatus,
  reopenedClientStatus,
  type ClientApprovalStatus
} from '../../modules/customers/client-workflow.service.js';
import {
  assignedPortfolioOnly,
  authOf,
  clientRequirementErrors,
  policyFor,
  uuid
} from '../../shared/http/request-helpers.js';
import {
  currentTenantPolicy
} from '../../core/policies/tenant-policy.service.js';
import { assertAuthorizedBranch, operationalBranchId, selectedBranchId } from '../branches/branch-access.service.js';
import { audit, referenceNumber } from '../../shared/utils.js';
import { dateInTimeZone } from '../../shared/date-time.js';
import * as businessOfficers from '../business-officers/business-officers.repository.js';
import { customersRepository as repository } from './customers.repository.js';
import {
  clientAssignmentSchema,
  clientDocumentLookupSchema,
  clientPatchSchema,
  clientReopenSchema,
  clientReviewSchema,
  clientSchema,
  companyClientPatchSchema,
  companyClientSchema
} from './customers.schemas.js';
import { evaluatePlanResource } from '../subscriptions/plan-limits.repository.js';
import { resourceLimitError } from '../subscriptions/plan-limits.service.js';
import { clientNameSql } from '../../shared/client-display-name.js';
import type { CompanyClientInput } from '../../shared/http/request-helpers.js';

/**
 * Fecha operativa de la empresa. La decide el backend con la zona horaria
 * del tenant, nunca el reloj del navegador.
 */
async function operationalDateForTenant(
  client: PoolClient,
  tenantId: string
): Promise<string> {
  return dateInTimeZone(
    new Date(),
    await businessOfficers.tenantTimeZone(client, tenantId)
  );
}

async function recordApprovalEvent(
  client: PoolClient,
  input: {
    tenantId: string;
    clientId: string;
    previousStatus: ClientApprovalStatus | null;
    newStatus: ClientApprovalStatus;
    action: string;
    reason?: string | null;
    actorId: string;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO client_approval_events (
       tenant_id, client_id, previous_status, new_status,
       action, reason, actor_id
     )
     VALUES ($1, $2, $3::client_approval_status, $4::client_approval_status,
             $5, NULLIF($6, ''), $7)`,
    [
      input.tenantId,
      input.clientId,
      input.previousStatus,
      input.newStatus,
      input.action,
      input.reason ?? '',
      input.actorId
    ]
  );
}

/** K1: valores de `clients` para una empresa ya validada. */
function companyRecord(data: CompanyClientInput) {
  return {
    documentNumber: data.documentNumber, documentType: 'RNC' as string, issuingCountry: null as string | null,
    firstName: data.legalName, lastName: '', phone: data.phone, email: data.email,
    address: data.address, province: data.province, municipality: data.municipality,
    sector: data.sector, occupation: null as string | null, notes: data.notes,
    legalName: data.legalName as string | null, tradeName: (data.tradeName || null) as string | null
  };
}

export const getClients: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const assignedOnly = assignedPortfolioOnly(req);
    /*
     * `q` es el nombre que usan préstamos y pagos; `search` es el que esta
     * pantalla ya usaba y el que envía la aplicación móvil instalada. Se
     * aceptan los dos para no romper una versión que ya está en manos de
     * la gente por un cambio de nombre.
     */
    const search = z.string().trim().max(120)
      .parse(req.query.q ?? req.query.search ?? '');
    const includeArchived = z.enum(['true', 'false'])
      .catch('false')
      .transform((value) => value === 'true')
      .parse(req.query.includeArchived);
    const canManageLifecycle = canReadArchivedClients(auth.permissions);
    if (includeArchived && !canManageLifecycle) {
      res.status(403).json({
        message: 'No tienes permiso para consultar clientes archivados.'
      });
      return;
    }
    /*
     * Estado de aprobación. La pantalla ya lo enseña por fila; filtrarlo en el
     * navegador solo acotaría la página que se bajó, y «pendientes de
     * aprobación» es justo la pregunta que se hace sobre la cartera entera.
     */
    const approval = z.enum([
      '', 'PENDING_APPROVAL', 'APPROVED', 'RETURNED_FOR_CORRECTION', 'REJECTED'
    ]).catch('').parse(req.query.approval ?? '');
    // K1: filtro por naturaleza; sin filtro se listan personas y empresas como siempre.
    const partyType = z.enum(['', 'PERSON', 'COMPANY']).catch('').parse(req.query.partyType ?? '');
    const query = paginationQuerySchema.parse(req.query);
    const response = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
      `SELECT c.id, c.client_code AS "clientCode",
              c.party_type AS "partyType", c.legal_name AS "legalName",
              c.trade_name AS "tradeName",
              c.document_type AS "documentType",
              c.document_number AS "documentNumber",
              c.issuing_country AS "issuingCountry",
              c.first_name AS "firstName",
                c.last_name AS "lastName", c.phone, c.email, c.address,
                c.province, c.municipality, c.sector, c.occupation,
                c.notes, c.status, c.created_at AS "createdAt",
                c.is_archived AS "isArchived",
                c.is_anonymized AS "isAnonymized",
                c.archived_at AS "archivedAt",
                c.archive_reason AS "archiveReason",
                c.approval_status AS "approvalStatus",
                c.created_by AS "createdById", creator.name AS "createdByName",
                c.reviewed_by AS "reviewedById", reviewer.name AS "reviewedByName",
                c.reviewed_at AS "reviewedAt", c.review_notes AS "reviewNotes",
                c.assigned_to AS "assignedToId", assignee.name AS "assignedToName",
                c.origin_branch_id AS "originBranchId",
                origin_branch.name AS "originBranchName",
                c.servicing_branch_id AS "servicingBranchId",
                servicing_branch.name AS "servicingBranchName",
                CASE WHEN $11::boolean THEN (SELECT COUNT(*)::int FROM loans l
                 WHERE l.tenant_id = c.tenant_id AND l.client_id = c.id
                   AND ($3::boolean = false OR l.assigned_to = $4)) ELSE 0 END AS "loanCount",
                CASE WHEN $11::boolean THEN COALESCE((
                  SELECT jsonb_agg(
                    jsonb_build_object('currency', balances.currency, 'amount', balances.amount)
                    ORDER BY balances.currency
                  )
                  FROM (
                    /*
                     * Lo cobrado se suma **por préstamo**, correlacionado.
                     *
                     * Antes esta subconsulta agregaba todos los pagos de la
                     * empresa y después unía por préstamo. Como vive dentro
                     * de una subconsulta que corre por cada cliente, el plan
                     * la reejecutaba una vez por fila: con 120 000 pagos eran
                     * 156 pasadas completas, con volcado a disco en cada una.
                     * Medido: 22 454 ms para una sola página.
                     *
                     * La aritmética no cambia —total pactado menos lo
                     * confirmado de ese préstamo, con suelo en cero, agrupado
                     * por moneda—; lo único que cambia es que ya no recorre
                     * pagos que no son de este cliente. Comprobado sobre 300
                     * clientes con préstamos vivos: cero discrepancias.
                     */
                    SELECT l.currency,
                           SUM(${loanBalanceSql('l')})::float AS amount
                    FROM loans l
                    WHERE l.tenant_id = c.tenant_id AND l.client_id = c.id
                      AND l.status::text IN ('DISBURSED', 'ACTIVE')
                      AND ($3::boolean = false OR l.assigned_to = $4)
                    GROUP BY l.currency
                  ) balances
                ), '[]'::jsonb) ELSE '[]'::jsonb END AS "activeCreditByCurrency"
         FROM clients c
         JOIN users creator ON creator.id = c.created_by
         LEFT JOIN users reviewer ON reviewer.id = c.reviewed_by
         LEFT JOIN users assignee ON assignee.id = c.assigned_to
         JOIN branches origin_branch
           ON origin_branch.id = c.origin_branch_id
          AND origin_branch.tenant_id = c.tenant_id
         JOIN branches servicing_branch
           ON servicing_branch.id = c.servicing_branch_id
          AND servicing_branch.tenant_id = c.tenant_id
         WHERE c.tenant_id = $1
           AND ($2 = '' OR concat_ws(
             ' ', ${clientNameSql('c')}, c.trade_name,
             CASE WHEN $10::boolean THEN c.document_number END,
             CASE WHEN $10::boolean THEN c.phone END, c.client_code
           ) ILIKE '%' || $2 || '%'
           OR EXISTS (
             SELECT 1 FROM loans searched_loan
             WHERE searched_loan.tenant_id = c.tenant_id
               AND searched_loan.client_id = c.id
               AND ($3::boolean = false OR searched_loan.assigned_to = $4)
               AND searched_loan.loan_number ILIKE '%' || $2 || '%'
           ))
           AND ($5::boolean = true OR (c.is_archived=false AND c.is_anonymized=false))
           AND ($8 = '' OR c.approval_status::text = $8)
           AND ($9 = '' OR c.party_type = $9)
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT $6 OFFSET $7`,
        [
          auth.tenantId,
          search,
          assignedOnly,
          auth.userId,
          includeArchived,
          query.limit,
          offsetOf(query),
          approval,
          partyType,
          canReadClientPersonalData(auth.permissions),
          hasPermission(auth, 'loans.view')
        ]
      );
      /*
       * El conteo repite el filtro, no las columnas.
       *
       * Solo necesita saber cuántos clientes cumplen; traerse además el
       * saldo por moneda de cada uno para descartarlo después costaría más
       * que la propia página.
       */
      const count = await client.query(
        `SELECT COUNT(*)::int AS total
         FROM clients c
         WHERE c.tenant_id = $1
           AND ($2 = '' OR concat_ws(
             ' ', ${clientNameSql('c')}, c.trade_name,
             CASE WHEN $8::boolean THEN c.document_number END,
             CASE WHEN $8::boolean THEN c.phone END, c.client_code
           ) ILIKE '%' || $2 || '%'
           OR EXISTS (
             SELECT 1 FROM loans searched_loan
             WHERE searched_loan.tenant_id = c.tenant_id
               AND searched_loan.client_id = c.id
               AND ($3::boolean = false OR searched_loan.assigned_to = $4)
               AND searched_loan.loan_number ILIKE '%' || $2 || '%'
           ))
           AND ($5::boolean = true OR (c.is_archived=false AND c.is_anonymized=false))
           AND ($6 = '' OR c.approval_status::text = $6)
           AND ($7 = '' OR c.party_type = $7)`,
        [auth.tenantId, search, assignedOnly, auth.userId, includeArchived, approval, partyType, canReadClientPersonalData(auth.permissions)]
      );
      return pageOf(result.rows.map(row => clientDirectoryProjection(row, auth.permissions)), Number(count.rows[0].total), query);
    });
    res.json(response);
  } catch (error) {
    next(error);
  }
};

export const getClientById: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.id);
    const assignedOnly = assignedPortfolioOnly(req);
    const canManageLifecycle = canReadArchivedClients(auth.permissions);
    const customer = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT customer.id,
                customer.party_type AS "partyType",
                customer.legal_name AS "legalName",
                customer.trade_name AS "tradeName",
                customer.document_type AS "documentType",
                customer.document_number AS "documentNumber",
                customer.issuing_country AS "issuingCountry",
                customer.first_name AS "firstName",
                customer.last_name AS "lastName",
                customer.phone, customer.email, customer.address,
                customer.province, customer.municipality, customer.sector,
                customer.occupation, customer.notes,
                customer.status,
                customer.is_archived AS "isArchived",
                customer.is_anonymized AS "isAnonymized",
                customer.archived_at AS "archivedAt",
                customer.archive_reason AS "archiveReason",
                customer.approval_status AS "approvalStatus",
                customer.created_at AS "createdAt",
                customer.reviewed_at AS "reviewedAt",
                customer.review_notes AS "reviewNotes",
                customer.assigned_to AS "assignedToId",
                assignee.name AS "assignedToName",
                customer.origin_branch_id AS "originBranchId",
                origin_branch.name AS "originBranchName",
                customer.servicing_branch_id AS "servicingBranchId",
                servicing_branch.name AS "servicingBranchName",
                creator.name AS "createdByName",
                reviewer.name AS "reviewedByName",
                CASE WHEN $6::boolean THEN (
                  SELECT COUNT(*)::int
                  FROM loans loan
                  WHERE loan.tenant_id = customer.tenant_id
                    AND loan.client_id = customer.id
                    AND ($3::boolean = false OR loan.assigned_to = $4)
                ) ELSE 0 END AS "loanCount",
                CASE WHEN $6::boolean THEN COALESCE((
                  SELECT jsonb_agg(
                    jsonb_build_object(
                      'currency', balances.currency,
                      'amount', balances.amount
                    ) ORDER BY balances.currency
                  )
                  FROM (
                    SELECT loan.currency,
                           SUM(${loanBalanceSql('loan')})::float AS amount
                    FROM loans loan
                    WHERE loan.tenant_id = customer.tenant_id
                      AND loan.client_id = customer.id
                      AND loan.status::text IN ('DISBURSED', 'ACTIVE', 'DEFAULTED')
                      AND ($3::boolean = false OR loan.assigned_to = $4)
                    GROUP BY loan.currency
                  ) balances
                ), '[]'::jsonb) ELSE '[]'::jsonb END AS "activeCreditByCurrency",
                CASE WHEN $6::boolean THEN (
                  SELECT COUNT(*)::int FROM loans loan
                  WHERE loan.tenant_id = customer.tenant_id
                    AND loan.client_id = customer.id
                    AND loan.status::text IN ('DISBURSED', 'ACTIVE', 'DEFAULTED')
                    AND ($3::boolean = false OR loan.assigned_to = $4)
                ) ELSE 0 END AS "activeLoanCount",
                CASE WHEN $6::boolean THEN (
                  SELECT COUNT(*)::int FROM loans loan
                  WHERE loan.tenant_id = customer.tenant_id
                    AND loan.client_id = customer.id
                    AND loan.status::text IN ('PAID', 'CANCELED', 'REJECTED')
                    AND ($3::boolean = false OR loan.assigned_to = $4)
                ) ELSE 0 END AS "closedLoanCount",
                CASE WHEN $6::boolean THEN (
                  SELECT COUNT(*)::int FROM loans loan
                  WHERE loan.tenant_id = customer.tenant_id
                    AND loan.client_id = customer.id
                    AND loan.status::text IN (
                      'DRAFT', 'PENDING_APPROVAL',
                      'APPROVED_PENDING_DOCUMENTS', 'READY_FOR_DISBURSEMENT'
                    )
                    AND ($3::boolean = false OR loan.assigned_to = $4)
                ) ELSE 0 END AS "applicationCount",
                CASE WHEN $6::boolean THEN (
                  SELECT COUNT(*)::int
                  FROM installments installment
                  JOIN loans loan
                    ON loan.tenant_id = installment.tenant_id
                   AND loan.id = installment.loan_id
                  WHERE loan.tenant_id = customer.tenant_id
                    AND loan.client_id = customer.id
                    AND installment.is_active = true
                    AND installment.total_amount > installment.paid_amount
                    AND ($3::boolean = false OR loan.assigned_to = $4)
                ) ELSE 0 END AS "pendingInstallmentCount",
                CASE WHEN $6::boolean THEN (
                  SELECT COUNT(*)::int
                  FROM installments installment
                  JOIN loans loan
                    ON loan.tenant_id = installment.tenant_id
                   AND loan.id = installment.loan_id
                  JOIN organizations organization
                    ON organization.id = loan.tenant_id
                  WHERE loan.tenant_id = customer.tenant_id
                    AND loan.client_id = customer.id
                    AND installment.is_active = true
                    AND installment.total_amount > installment.paid_amount
                    AND installment.due_date <
                      (CURRENT_TIMESTAMP AT TIME ZONE organization.timezone)::date
                    AND ($3::boolean = false OR loan.assigned_to = $4)
                ) ELSE 0 END AS "overdueInstallmentCount",
                CASE WHEN $7::boolean THEN (
                  SELECT COUNT(*)::int
                  FROM payment_promises promise
                  JOIN loans loan
                    ON loan.tenant_id = promise.tenant_id
                   AND loan.id = promise.loan_id
                  WHERE loan.tenant_id = customer.tenant_id
                    AND loan.client_id = customer.id
                    AND promise.status = 'PENDING'
                    AND ($3::boolean = false OR loan.assigned_to = $4)
                ) ELSE 0 END AS "openPromiseCount"
         FROM clients customer
         JOIN users creator ON creator.id = customer.created_by
         LEFT JOIN users reviewer ON reviewer.id = customer.reviewed_by
         LEFT JOIN users assignee ON assignee.id = customer.assigned_to
         JOIN branches origin_branch
           ON origin_branch.id = customer.origin_branch_id
          AND origin_branch.tenant_id = customer.tenant_id
         JOIN branches servicing_branch
           ON servicing_branch.id = customer.servicing_branch_id
          AND servicing_branch.tenant_id = customer.tenant_id
         WHERE customer.tenant_id = $1
           AND customer.id = $2
           AND (
             $5::boolean = true
             OR (customer.is_archived=false AND customer.is_anonymized=false)
           )`,
        [
          auth.tenantId,
          clientId,
          assignedOnly,
          auth.userId,
          canManageLifecycle,
          hasPermission(auth, 'loans.view'),
          hasPermission(auth, 'loans.view') && hasPermission(auth, 'collections.view')
        ]
      );
      return result.rows[0] ?? null;
    });
    if (!customer) {
      res.status(404).json({ message: 'Cliente no encontrado.' });
      return;
    }
    res.json(clientDirectoryProjection(customer, auth.permissions));
  } catch (error) {
    next(error);
  }
};

export const postClients: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const isCompany = (req.body as { partyType?: unknown } | null)?.partyType === 'COMPANY';
    const data = isCompany ? companyClientSchema.parse(req.body) : clientSchema.parse(req.body);
    // Lo que se guarda: una empresa no tiene nombre de persona ni ocupación; su razón social
    // se copia a first_name (la base lo hace también) para las lecturas antiguas.
    const record = 'legalName' in data
      ? {
          documentNumber: data.documentNumber, documentType: 'RNC', issuingCountry: null,
          firstName: data.legalName, lastName: '', occupation: null,
          partyType: 'COMPANY', legalName: data.legalName, tradeName: data.tradeName || null
        }
      : {
          documentNumber: data.documentNumber, documentType: data.documentType,
          issuingCountry: data.documentType === 'PASSPORT' ? data.issuingCountry : null,
          firstName: data.firstName, lastName: data.lastName, occupation: data.occupation,
          partyType: 'PERSON', legalName: null, tradeName: null
        };
    const branchId = operationalBranchId(req);
    const created = await repository.withTenant(auth.tenantId, async (client) => {
      /*
       * El cupo de la prueba se comprueba antes de trabajar: valida, resuelve
       * la política y genera el código para nada si no cabe uno más.
       */
      const clientScope = resolveClientScope(auth.permissions, auth.assignedPortfolioScope);
      await client.query("SELECT set_config('app.client_scope', 'legacy', true)");
      const cupo = await evaluatePlanResource(client, auth.tenantId, 'CLIENTS');
      await client.query("SELECT set_config('app.client_scope', $1, true)", [clientScope]);
      if (!cupo.allowed) throw resourceLimitError('CLIENTS', cupo, cupo.upgradeTo);
      // Quien crea el cliente se queda con él **solo si es Oficial de
      // negocios elegible en esa sucursal**. Antes bastaba con tener el
      // permiso `portfolio.assigned`, que dice qué puede ver, no de quién es
      // responsable.
      const assignedTo = assignedPortfolioOnly(req)
        && await businessOfficers.isEligible(client, auth.tenantId, auth.userId, branchId)
        ? auth.userId
        : null;
      const policyVersion = await currentTenantPolicy(client, auth.tenantId);
      const policy = policyVersion.config;
      const workflow = initialClientApproval(auth.permissions.includes('*'), policy);
      const policyErrors = clientRequirementErrors(policy, data);
      if (Object.keys(policyErrors).length) return { policyErrors };
      const actorResult = await client.query(
        'SELECT name FROM users WHERE id = $1',
        [auth.userId]
      );
      const actorName = actorResult.rows[0]?.name ?? auth.email;
      const newClientId = randomUUID();
      await client.query(
        "SELECT set_config('app.client_scope', 'created', true), set_config('app.client_actor', $1, true)",
        [newClientId]
      );
      const result = await client.query(
        /*
         * El código visible se genera aquí, como el número de préstamo.
         *
         * Desde que la identificación fiscal es opcional, un cliente puede
         * no tener cédula ni RNC: sin código no queda ningún dato corto con
         * el que nombrarlo por teléfono o en una hoja impresa.
         *
         * No es correlativo a propósito: un correlativo obliga a serializar
         * las altas y revela cuántos clientes tiene la empresa. La unicidad
         * la garantiza `clients_tenant_client_code_083`, por empresa.
         */
        `INSERT INTO clients
          (tenant_id, document_number, document_type, issuing_country,
           first_name, last_name, phone, email, address,
           province, municipality, sector, occupation, notes,
           status, approval_status, created_by, reviewed_by,
           reviewed_at, assigned_to, policy_version_id, policy_snapshot,
           origin_branch_id, servicing_branch_id, client_code,
           party_type, legal_name, trade_name, id)
         VALUES ($1, NULLIF($2, ''), $3, NULLIF($4, ''), $5, $6, $7,
                 NULLIF($8, ''), $9, $10, $11, $12, $13, $14,
                 $15::client_status, $16::client_approval_status, $17::uuid,
                 CASE
                   WHEN $16::client_approval_status = 'APPROVED'
                   THEN $17::uuid
                   ELSE NULL::uuid
                 END,
                 CASE WHEN $16::client_approval_status = 'APPROVED' THEN CURRENT_TIMESTAMP ELSE NULL END,
                 $18::uuid, $19::uuid, $20::jsonb, $21::uuid, $21::uuid, $22,
                 $23, $24, $25, $26)
         RETURNING id, client_code AS "clientCode",
                   party_type AS "partyType", legal_name AS "legalName",
                   trade_name AS "tradeName",
                   document_type AS "documentType",
                   document_number AS "documentNumber",
                   issuing_country AS "issuingCountry", first_name AS "firstName",
                   last_name AS "lastName", phone, email, address,
                   province, municipality, sector, occupation, notes,
                   status, approval_status AS "approvalStatus",
                   created_by AS "createdById", reviewed_by AS "reviewedById",
                   reviewed_at AS "reviewedAt", review_notes AS "reviewNotes",
                   assigned_to AS "assignedToId",
                   created_at AS "createdAt", 0::int AS "loanCount",
                   '[]'::jsonb AS "activeCreditByCurrency"`,
        [
          auth.tenantId, record.documentNumber, record.documentType,
          record.issuingCountry,
          record.firstName, record.lastName, data.phone,
          data.email, data.address, data.province, data.municipality,
          data.sector, record.occupation, data.notes,
          workflow.operationalStatus, workflow.approvalStatus, auth.userId,
          assignedTo, policyVersion.id, JSON.stringify(policy), branchId,
          referenceNumber('CLI'),
          record.partyType, record.legalName, record.tradeName, newClientId
        ]
      );
      await client.query(
        "SELECT set_config('app.client_scope', $1, true), set_config('app.client_actor', $2, true)",
        [clientScope, auth.userId]
      );
      const newClient = result.rows[0];
      await recordApprovalEvent(client, {
        tenantId: auth.tenantId,
        clientId: newClient.id,
        previousStatus: null,
        newStatus: workflow.approvalStatus,
        action: workflow.approvalStatus === 'APPROVED' ? 'AUTO_APPROVED' : 'SUBMITTED',
        actorId: auth.userId
      });
      if (assignedTo) {
        await businessOfficers.recordOfficerChange(client, {
          tenantId: auth.tenantId,
          entityKind: 'CLIENT',
          clientId: newClient.id,
          loanId: null,
          branchId,
          previousOfficerUserId: null,
          officerUserId: assignedTo,
          transferId: null,
          reason: 'Cliente creado por su Oficial de negocios.',
          changedBy: auth.userId,
          operationalDate: await operationalDateForTenant(client, auth.tenantId)
        });
      }
      await audit(client, auth.tenantId, auth.userId, 'CLIENT_CREATED', 'client', newClient.id, {
        partyType: record.partyType,
        approvalStatus: workflow.approvalStatus,
        assignedTo,
        originBranchId: branchId,
        servicingBranchId: branchId,
        policyVersionId: policyVersion.id,
        policyVersion: policyVersion.version,
        policyHash: policyVersion.configHash
      });
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        workflow.auditAction,
        'client',
        newClient.id,
        {
          approvalStatus: workflow.approvalStatus,
          automatic: workflow.approvalStatus === 'APPROVED',
          automaticByOwner: auth.permissions.includes('*'),
          policyVersion: policyVersion.version
        }
      );
      return {
        ...newClient,
        createdByName: actorName,
        reviewedByName: workflow.approvalStatus === 'APPROVED' ? actorName : null,
        assignedToName: assignedTo ? actorName : null
      };
    });
    if ('policyErrors' in created) {
      res.status(400).json({
        message: 'Completa los requisitos de clientes definidos por la empresa.',
        errors: created.policyErrors
      });
      return;
    }
    res.status(201).json(clientDirectoryProjection(created, auth.permissions));
  } catch (error) {
    next(error);
  }
};

export const patchClientsById: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.id);
    /*
     * K1: el cuerpo se valida con el esquema de la naturaleza del cliente, que se conoce al leerlo.
     * Si no encaja con ninguna, responde con los errores de persona, como antes de K1.
     */
    const statusField = { status: z.enum(['ACTIVE', 'INACTIVE']).optional() };
    const personPatch = clientPatchSchema.extend(statusField).strict().safeParse(req.body);
    const companyPatch = companyClientPatchSchema.extend(statusField).strict().safeParse(req.body);
    if (!personPatch.success && !companyPatch.success) throw personPatch.error;
    if (!canReadClientPersonalData(auth.permissions)
        && CLIENT_PERSONAL_FIELDS.some(field => Object.hasOwn(req.body, field))) {
      res.status(403).json({ message: 'No tienes permiso para modificar los datos personales de este cliente.' });
      return;
    }
    const restrictedByLegacyPortfolio = auth.permissions.includes('portfolio.assigned');
    const updated = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT * FROM clients WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [auth.tenantId, clientId]
      );
      if (!current.rowCount) return null;
      const row = current.rows[0];
      const isCompanyRow = row.party_type === 'COMPANY';
      if (isCompanyRow && !companyPatch.success) throw companyPatch.error;
      if (!isCompanyRow && !personPatch.success) throw personPatch.error;
      const data = (isCompanyRow ? companyPatch.data : personPatch.data) as
        NonNullable<typeof personPatch.data> & NonNullable<typeof companyPatch.data>;
      if (restrictedByLegacyPortfolio && row.approval_status === 'APPROVED') {
        return { error: 'ASSIGNED_PORTFOLIO_READ_ONLY' } as const;
      }
      if (data.status === 'ACTIVE' && row.approval_status !== 'APPROVED') {
        return { error: 'APPROVAL_REQUIRED' } as const;
      }
      const resubmitted = row.approval_status === 'RETURNED_FOR_CORRECTION';
      const nextApprovalStatus = resubmitted
        ? 'PENDING_APPROVAL'
        : row.approval_status;
      const merged = isCompanyRow ? companyRecord(companyClientSchema.parse({
        partyType: 'COMPANY',
        documentNumber: data.documentNumber ?? row.document_number,
        legalName: data.legalName ?? row.legal_name,
        tradeName: data.tradeName !== undefined ? data.tradeName : row.trade_name,
        phone: data.phone ?? row.phone,
        email: data.email !== undefined ? data.email : row.email,
        address: data.address !== undefined ? data.address : row.address,
        province: data.province !== undefined ? data.province : row.province,
        municipality: data.municipality !== undefined ? data.municipality : row.municipality,
        sector: data.sector !== undefined ? data.sector : row.sector,
        notes: data.notes !== undefined ? data.notes : row.notes
      })) : { ...clientSchema.parse({
        documentType: data.documentType ?? row.document_type,
        documentNumber: data.documentNumber !== undefined
          ? data.documentNumber
          : row.document_number,
        issuingCountry: data.documentType === 'CEDULA'
          ? null
          : data.issuingCountry !== undefined
            ? data.issuingCountry
            : row.issuing_country,
        firstName: data.firstName ?? row.first_name,
        lastName: data.lastName ?? row.last_name,
        phone: data.phone ?? row.phone,
        email: data.email !== undefined ? data.email : row.email,
        address: data.address !== undefined ? data.address : row.address,
        province: data.province !== undefined ? data.province : row.province,
        municipality: data.municipality !== undefined
          ? data.municipality
          : row.municipality,
        sector: data.sector !== undefined ? data.sector : row.sector,
        occupation: data.occupation !== undefined ? data.occupation : row.occupation,
        notes: data.notes !== undefined ? data.notes : row.notes
      }), legalName: null, tradeName: null };
      const policy = await policyFor(client, auth.tenantId);
      const policyErrors = clientRequirementErrors(policy, merged);
      if (Object.keys(policyErrors).length) return { policyErrors };
      await client.query(
        `UPDATE clients SET
          document_number = NULLIF($3, ''),
          document_type = $4,
          issuing_country = NULLIF($5, ''),
          first_name = $6, last_name = $7, phone = $8,
          email = NULLIF($9, ''), address = NULLIF($10, ''),
          province = NULLIF($11, ''), municipality = NULLIF($12, ''),
          sector = NULLIF($13, ''), occupation = NULLIF($14, ''),
          notes = NULLIF($15, ''), status = $16::client_status,
          approval_status = $17::client_approval_status,
          reviewed_by = CASE WHEN $18 THEN NULL ELSE reviewed_by END,
          reviewed_at = CASE WHEN $18 THEN NULL ELSE reviewed_at END,
          review_notes = CASE WHEN $18 THEN NULL ELSE review_notes END,
          legal_name = $19, trade_name = $20
         WHERE tenant_id = $1 AND id = $2`,
        [
          auth.tenantId, clientId,
          merged.documentNumber,
          merged.documentType,
          merged.documentType === 'PASSPORT' ? merged.issuingCountry : null,
          merged.firstName,
          merged.lastName,
          merged.phone,
          merged.email,
          merged.address,
          merged.province,
          merged.municipality,
          merged.sector,
          merged.occupation,
          merged.notes,
          resubmitted ? 'INACTIVE' : (data.status ?? row.status),
          nextApprovalStatus,
          resubmitted,
          merged.legalName,
          merged.tradeName
        ]
      );
      const changedFields = [
        ...(data.documentType !== undefined
          && data.documentType !== row.document_type ? ['documentType'] : []),
        ...(data.documentNumber !== undefined
          && data.documentNumber !== row.document_number ? ['documentNumber'] : []),
        ...(data.issuingCountry !== undefined
          && data.issuingCountry !== row.issuing_country ? ['issuingCountry'] : []),
        ...(data.firstName !== undefined
          && data.firstName !== row.first_name ? ['firstName'] : []),
        ...(data.lastName !== undefined
          && data.lastName !== row.last_name ? ['lastName'] : []),
        ...(data.phone !== undefined && data.phone !== row.phone ? ['phone'] : []),
        ...(data.email !== undefined && data.email !== row.email ? ['email'] : []),
        ...(data.address !== undefined && data.address !== row.address ? ['address'] : []),
        ...(data.province !== undefined
          && data.province !== row.province ? ['province'] : []),
        ...(data.municipality !== undefined
          && data.municipality !== row.municipality ? ['municipality'] : []),
        ...(data.sector !== undefined
          && data.sector !== row.sector ? ['sector'] : []),
        ...(data.occupation !== undefined
          && data.occupation !== row.occupation ? ['occupation'] : []),
        ...(data.notes !== undefined && data.notes !== row.notes ? ['notes'] : []),
        ...(data.legalName !== undefined
          && data.legalName !== row.legal_name ? ['legalName'] : []),
        ...(data.tradeName !== undefined
          && (data.tradeName || null) !== row.trade_name ? ['tradeName'] : []),
        ...(data.status !== undefined && data.status !== row.status ? ['status'] : [])
      ];
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'CLIENT_UPDATED',
        'client',
        clientId,
        { changedFields, approvalStatus: nextApprovalStatus }
      );
      if (resubmitted) {
        await recordApprovalEvent(client, {
          tenantId: auth.tenantId,
          clientId,
          previousStatus: row.approval_status,
          newStatus: nextApprovalStatus,
          action: 'RESUBMITTED',
          reason: 'Datos corregidos después de una devolución.',
          actorId: auth.userId
        });
        await audit(
          client,
          auth.tenantId,
          auth.userId,
          'CLIENT_RESUBMITTED',
          'client',
          clientId,
          {
            previousStatus: row.approval_status,
            approvalStatus: nextApprovalStatus
          }
        );
      }
      const complete = await client.query(
        `SELECT c.id, c.party_type AS "partyType", c.legal_name AS "legalName",
                c.trade_name AS "tradeName", c.document_type AS "documentType",
                c.document_number AS "documentNumber",
                c.issuing_country AS "issuingCountry",
                c.first_name AS "firstName",
                c.last_name AS "lastName", c.phone, c.email, c.address, c.occupation,
                c.notes, c.status, c.created_at AS "createdAt",
                c.approval_status AS "approvalStatus",
                c.created_by AS "createdById", creator.name AS "createdByName",
                c.reviewed_by AS "reviewedById", reviewer.name AS "reviewedByName",
                c.reviewed_at AS "reviewedAt", c.review_notes AS "reviewNotes",
                c.assigned_to AS "assignedToId", assignee.name AS "assignedToName",
                (SELECT COUNT(*)::int FROM loans l
                 WHERE l.tenant_id = c.tenant_id AND l.client_id = c.id) AS "loanCount",
                COALESCE((
                  SELECT jsonb_agg(
                    jsonb_build_object('currency', balances.currency, 'amount', balances.amount)
                    ORDER BY balances.currency
                  )
                  FROM (
                    SELECT l.currency,
                           SUM(${loanBalanceSql('l')})::float AS amount
                    FROM loans l
                    WHERE l.tenant_id = c.tenant_id AND l.client_id = c.id
                      AND l.status::text IN ('DISBURSED', 'ACTIVE')
                    GROUP BY l.currency
                  ) balances
                ), '[]'::jsonb) AS "activeCreditByCurrency"
         FROM clients c
         JOIN users creator ON creator.id = c.created_by
         LEFT JOIN users reviewer ON reviewer.id = c.reviewed_by
         LEFT JOIN users assignee ON assignee.id = c.assigned_to
         WHERE c.tenant_id = $1 AND c.id = $2
         `,
        [auth.tenantId, clientId]
      );
      return complete.rows[0];
    });
    if (!updated) {
      res.status(404).json({ message: 'Cliente no encontrado.' });
      return;
    }
    if ('policyErrors' in updated) {
      res.status(400).json({
        message: 'Completa los requisitos de clientes definidos por la empresa.',
        errors: updated.policyErrors
      });
      return;
    }
    if ('error' in updated && updated.error === 'APPROVAL_REQUIRED') {
      res.status(409).json({
        message: 'El cliente debe aprobarse antes de poder activarlo.'
      });
      return;
    }
    if ('error' in updated && updated.error === 'ASSIGNED_PORTFOLIO_READ_ONLY') {
      res.status(403).json({
        message: 'Con la restricción de cartera asignada solo puedes corregir clientes pendientes o devueltos.'
      });
      return;
    }
    res.json(clientDirectoryProjection(updated, auth.permissions));
  } catch (error) {
    next(error);
  }
};

export const postClientsByIdReview: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.id);
    const data = clientReviewSchema.parse(req.body);
    const reviewed = await repository.withTenant(auth.tenantId, async (client) => {
      const actorResult = await client.query(
        'SELECT name FROM users WHERE id = $1',
        [auth.userId]
      );
      const actorName = actorResult.rows[0]?.name ?? auth.email;
      const currentResult = await client.query(
        `SELECT id, created_by, approval_status
           FROM clients
           WHERE tenant_id = $1 AND id = $2
           FOR UPDATE`,
        [auth.tenantId, clientId]
      );
      if (!currentResult.rowCount) return { error: 'NOT_FOUND' } as const;
      const current = currentResult.rows[0];
      if (!canReviewClient({
        isOwner: auth.permissions.includes('*'),
        hasApprovalPermission: hasPermission(auth, 'clients.approve'),
        actorUserId: auth.userId,
        createdByUserId: current.created_by
      })) {
        return { error: 'SELF_REVIEW_FORBIDDEN' } as const;
      }
      const nextStatus = nextClientApprovalStatus(
        current.approval_status as ClientApprovalStatus,
        data.action
      );
      if (!nextStatus) return { error: 'INVALID_TRANSITION' } as const;
      const operationalStatus = nextStatus === 'APPROVED' ? 'ACTIVE' : 'INACTIVE';
      const result = await client.query(
        `UPDATE clients
           SET approval_status = $3::client_approval_status,
               status = $4::client_status,
               reviewed_by = $5,
               reviewed_at = CURRENT_TIMESTAMP,
               review_notes = NULLIF($6, '')
           WHERE tenant_id = $1 AND id = $2
           RETURNING approval_status AS "approvalStatus", status,
                     reviewed_by AS "reviewedById",
                     reviewed_at AS "reviewedAt",
                     review_notes AS "reviewNotes"`,
        [
          auth.tenantId,
          clientId,
          nextStatus,
          operationalStatus,
          auth.userId,
          data.notes ?? ''
        ]
      );
      const auditAction = {
        APPROVE: 'CLIENT_APPROVED',
        REJECT: 'CLIENT_REJECTED',
        RETURN: 'CLIENT_RETURNED_FOR_CORRECTION'
      } as const;
      await recordApprovalEvent(client, {
        tenantId: auth.tenantId,
        clientId,
        previousStatus: current.approval_status,
        newStatus: nextStatus,
        action: {
          APPROVE: 'APPROVED',
          REJECT: 'REJECTED',
          RETURN: 'RETURNED'
        }[data.action],
        reason: data.notes,
        actorId: auth.userId
      });
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        auditAction[data.action],
        'client',
        clientId,
        {
          previousStatus: current.approval_status,
          approvalStatus: nextStatus,
          notes: data.notes ?? null
        }
      );
      return {
        ...result.rows[0],
        reviewedByName: actorName
      };
    });
    if ('error' in reviewed) {
      if (reviewed.error === 'NOT_FOUND') {
        res.status(404).json({ message: 'Cliente no encontrado.' });
      } else if (reviewed.error === 'SELF_REVIEW_FORBIDDEN') {
        res.status(403).json({
          message: 'No puedes revisar un cliente creado por ti mismo. Debe hacerlo el propietario u otro aprobador.'
        });
      } else {
        res.status(409).json({
          message: 'La transición solicitada no está permitida para el estado actual.'
        });
      }
      return;
    }
    res.json(reviewed);
  } catch (error) {
    next(error);
  }
};

export const postClientsByIdReopen: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.id);
    const data = clientReopenSchema.parse(req.body);
    const reopened = await repository.withTenant(auth.tenantId, async (client) => {
      const currentResult = await client.query(
        `SELECT id, approval_status, status, review_notes,
                reviewed_by, reviewed_at
         FROM clients
         WHERE tenant_id = $1 AND id = $2
         FOR UPDATE`,
        [auth.tenantId, clientId]
      );
      if (!currentResult.rowCount) return { error: 'NOT_FOUND' } as const;
      const current = currentResult.rows[0];
      const transition = reopenedClientStatus(current.approval_status);
      if (!transition) {
        return { error: 'INVALID_STATUS' } as const;
      }
      await client.query(
        `UPDATE clients
         SET approval_status = $3::client_approval_status,
             status = $4::client_status
         WHERE tenant_id = $1 AND id = $2`,
        [
          auth.tenantId,
          clientId,
          transition.approvalStatus,
          transition.operationalStatus
        ]
      );
      await recordApprovalEvent(client, {
        tenantId: auth.tenantId,
        clientId,
        previousStatus: 'REJECTED',
        newStatus: 'PENDING_APPROVAL',
        action: 'REOPENED',
        reason: data.reason,
        actorId: auth.userId
      });
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'CLIENT_REOPENED',
        'client',
        clientId,
        {
          previousStatus: 'REJECTED',
          approvalStatus: 'PENDING_APPROVAL',
          reason: data.reason,
          preservedRejection: {
            notes: current.review_notes,
            reviewedBy: current.reviewed_by,
            reviewedAt: current.reviewed_at
          }
        }
      );
      return {
        approvalStatus: 'PENDING_APPROVAL' as const,
        status: 'INACTIVE' as const,
        reviewedById: current.reviewed_by,
        reviewedAt: current.reviewed_at,
        reviewNotes: current.review_notes
      };
    });
    if ('error' in reopened) {
      res.status(reopened.error === 'NOT_FOUND' ? 404 : 409).json({
        message: reopened.error === 'NOT_FOUND'
          ? 'Cliente no encontrado.'
          : 'Solo puede reabrirse una solicitud rechazada.'
      });
      return;
    }
    res.json(reopened);
  } catch (error) {
    next(error);
  }
};

export const getClientsByIdApprovalHistory: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.id);
    const history = await repository.withTenant(auth.tenantId, async (client) => {
      const customer = await client.query(
        `SELECT 1 FROM clients WHERE tenant_id = $1 AND id = $2
           AND ($3::boolean OR (NOT is_archived AND NOT is_anonymized))`,
        [auth.tenantId, clientId, canReadArchivedClients(auth.permissions)]
      );
      if (!customer.rowCount) return null;
      const result = await client.query(
        `SELECT event.id,
                event.previous_status AS "previousStatus",
                event.new_status AS "newStatus",
                event.action, event.reason,
                event.actor_id AS "actorId",
                actor.name AS "actorName",
                event.created_at AS "createdAt"
         FROM client_approval_events event
         JOIN users actor ON actor.id = event.actor_id
         WHERE event.tenant_id = $1 AND event.client_id = $2
         ORDER BY event.created_at DESC, event.id DESC`,
        [auth.tenantId, clientId]
      );
      return result.rows;
    });
    if (!history) {
      res.status(404).json({ message: 'Cliente no encontrado.' });
      return;
    }
    res.json(history);
  } catch (error) {
    next(error);
  }
};

/**
 * Candidatos a responsable de un cliente.
 *
 * Elegibles son los **Oficiales de negocios** activos y autorizados para la
 * sucursal, nunca los que tengan cierto rol o cierto permiso. Con
 * `?branchId=` se acota a esa sucursal; sin él se listan todos los del
 * tenant.
 */
export const getClientAssignees: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const branchId = req.query.branchId
      ? uuid.parse(req.query.branchId)
      : selectedBranchId(req);
    if (branchId) assertAuthorizedBranch(req, branchId);
    const assignees = await repository.withTenant(auth.tenantId, (client) =>
      businessOfficers.eligibleOfficers(client, auth.tenantId, branchId));
    res.json(assignees);
  } catch (error) {
    next(error);
  }
};

export const patchClientsByIdAssignment: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.id);
    const data = clientAssignmentSchema.parse(req.body);
    const assignment = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT assigned_to AS "assignedToId",
                servicing_branch_id AS "branchId"
           FROM clients
          WHERE tenant_id = $1 AND id = $2
          FOR UPDATE`,
        [auth.tenantId, clientId]
      );
      if (!current.rowCount) return { error: 'NOT_FOUND' } as const;
      const previousOfficerId: string | null = current.rows[0].assignedToId;
      const branchId: string = current.rows[0].branchId;

      // Elegibilidad por función operativa y sucursal. El rol del usuario no
      // participa en esta decisión: dice qué puede hacer, no de quién es
      // responsable.
      if (
        data.assignedToId
        && !await businessOfficers.isEligible(
          client, auth.tenantId, data.assignedToId, branchId
        )
      ) {
        return { error: 'INVALID_ASSIGNEE' } as const;
      }
      await client.query(
        `UPDATE clients
           SET assigned_to = $3
           WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, clientId, data.assignedToId]
      );
      // Los préstamos vivos siguen a su cliente; los liquidados conservan al
      // oficial que los llevó. Reescribirlos falsearía el historial.
      const movedLoans = await client.query<{ id: string; branchId: string }>(
        `UPDATE loans
           SET assigned_to = $3
           WHERE tenant_id = $1 AND client_id = $2
             AND status::text NOT IN ('PAID', 'REJECTED', 'CANCELED')
           RETURNING id, servicing_branch_id AS "branchId"`,
        [auth.tenantId, clientId, data.assignedToId]
      );
      const operationalDate = await operationalDateForTenant(client, auth.tenantId);
      const reason = data.assignedToId
        ? 'Asignación de responsable desde la ficha del cliente.'
        : 'Retiro del responsable desde la ficha del cliente.';
      await businessOfficers.recordOfficerChange(client, {
        tenantId: auth.tenantId,
        entityKind: 'CLIENT',
        clientId,
        loanId: null,
        branchId,
        previousOfficerUserId: previousOfficerId,
        officerUserId: data.assignedToId ?? null,
        transferId: null,
        reason,
        changedBy: auth.userId,
        operationalDate
      });
      for (const loan of movedLoans.rows) {
        await businessOfficers.recordOfficerChange(client, {
          tenantId: auth.tenantId,
          entityKind: 'LOAN',
          clientId,
          loanId: loan.id,
          branchId: loan.branchId,
          previousOfficerUserId: previousOfficerId,
          officerUserId: data.assignedToId ?? null,
          transferId: null,
          reason,
          changedBy: auth.userId,
          operationalDate
        });
      }
      const assignee = data.assignedToId
        ? await client.query('SELECT name FROM users WHERE id = $1', [data.assignedToId])
        : null;
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'CLIENT_ASSIGNMENT_UPDATED',
        'client',
        clientId,
        {
          assignedToId: data.assignedToId,
          previousAssignedToId: previousOfficerId,
          loansReassigned: movedLoans.rowCount ?? 0,
          servicingBranchId: branchId
        }
      );
      return {
        assignedToId: data.assignedToId,
        assignedToName: assignee?.rows[0]?.name ?? null
      };
    });
    if ('error' in assignment) {
      res.status(assignment.error === 'NOT_FOUND' ? 404 : 400).json({
        code: assignment.error === 'NOT_FOUND'
          ? 'CLIENT_NOT_FOUND'
          : 'PORTFOLIO_OFFICER_NOT_ELIGIBLE',
        message: assignment.error === 'NOT_FOUND'
          ? 'Cliente no encontrado.'
          : 'El usuario seleccionado no es un Oficial de negocios activo y '
            + 'autorizado para la sucursal de este cliente.'
      });
      return;
    }
    res.json(assignment);
  } catch (error) {
    next(error);
  }
};

/**
 * Comprueba si una identificación ya está registrada, antes de enviar.
 *
 * Descubrir el duplicado al pulsar «Crear cliente», después de capturar
 * quince campos, es una pérdida de tiempo evitable: el dato se conoce en
 * cuanto se sale de la casilla del documento.
 *
 * **No sustituye la validación definitiva.** La restricción única de
 * PostgreSQL sigue siendo la que decide, porque entre esta consulta y el
 * alta puede darse de alta el mismo documento desde otra pantalla. Esto
 * solo evita el viaje en balde en el caso normal.
 *
 * Devuelve lo justo para avisar —si existe y con qué nombre— y nunca el
 * expediente completo: sirve para no duplicar, no para consultar clientes
 * saltándose el listado.
 */
export const getClientDocumentAvailability: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const query = clientDocumentLookupSchema.parse(req.query);
    const assignedOnly = assignedPortfolioOnly(req);
    const found = await repository.withTenant(auth.tenantId, async (client) => {
      const documentMatch = `c.tenant_id = $1
        AND c.document_type = $2
        AND c.normalized_document_number = NULLIF(
          upper(regexp_replace(btrim($3), '[^A-Za-z0-9]', '', 'g')), ''
        )
        AND ($4::uuid IS NULL OR c.id <> $4)
        AND ($2 <> 'PASSPORT' OR $5::text IS NULL OR c.issuing_country = $5)`;
      const documentParams = [auth.tenantId, query.documentType, query.documentNumber,
        query.excludeClientId ?? null, query.issuingCountry ?? null];
      const result = await client.query<{
        id: string; name: string; status: string; isArchived: boolean; canRead: boolean;
      }>(
        `SELECT c.id,
                ${clientNameSql('c')} AS name,
                status::text AS status,
                is_archived AS "isArchived",
                ($6::boolean = false OR assigned_to = $7 OR EXISTS (
                  SELECT 1 FROM loans l
                  WHERE l.tenant_id = c.tenant_id AND l.client_id = c.id AND l.assigned_to = $7
                )) AND ($8::boolean OR (is_archived = false AND is_anonymized = false)) AS "canRead"
           FROM clients c
          WHERE ${documentMatch}
          LIMIT 1`,
        [...documentParams, assignedOnly, auth.userId, canReadArchivedClients(auth.permissions)]
      );
      if (result.rows[0]) return { duplicate: true, visible: result.rows[0] };
      // La coincidencia en una sucursal autorizada impide sugerir otro alta,
      // pero el alcance de búsqueda no da acceso al expediente de otra cartera.
      await client.query("SELECT set_config('app.client_scope', 'lookup', true)");
      const { rows: [availability] } = await client.query<{ duplicate: boolean }>(
        `SELECT EXISTS(SELECT 1 FROM clients c WHERE ${documentMatch}) AS duplicate`, documentParams
      );
      return { duplicate: availability?.duplicate !== false, visible: null };
    });
    res.json({
      available: !found.duplicate,
      existing: found.visible?.canRead && canReadClientPersonalData(auth.permissions)
        ? {
            id: found.visible.id,
            name: found.visible.name,
            status: found.visible.status,
            isArchived: found.visible.isArchived
          }
        : null
    });
  } catch (error) {
    next(error);
  }
};
