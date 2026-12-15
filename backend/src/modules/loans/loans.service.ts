import { overdueInstallmentExistsSql } from '../collections/collections.repository.js';
import type { RequestHandler } from 'express';
import { devSimulation } from '../subscriptions/dev-subscription.service.js';
import { z } from 'zod';
import {
  assertSupportedCharges,
  generateSchedule
} from '../../modules/loans/amortization.service.js';
import { addCalendarPeriod, dateInTimeZone, parseIsoDate } from '../../shared/date-time.js';
import * as businessOfficers from '../business-officers/business-officers.repository.js';
import {
  assignedPortfolioOnly,
  authOf,
  clientRequirementErrors,
  policyFor,
  uuid
} from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { nextLoanNumber } from './loan-number.js';
import {
  insertLoanRecord,
  loansRepository as repository,
  type LoanCalculationMethod,
  type LoanInterestRateBasis
} from './loans.repository.js';
import { evaluateLoanCreationLimit } from './loan-limit.service.js';
import {
  clientLoansQuerySchema,
  loanSimulationSchema,
  loanSchema
} from './loans.schemas.js';
import {
  evaluateLoanReadiness,
  refreshLoanReadiness
} from './loan-readiness.service.js';
import { config } from '../../core/config/environment.js';
import { roundMoney } from '../../shared/money.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import {
  rateOutOfRangeMessage,
  resolveInterestRate
} from './interest-rate.service.js';
import { redactedRecord } from '../geolocation/geolocation.service.js';
import { isLiveLoanStatus, LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';
import {
  canAutomaticallyApproveLoan,
  currentTenantPolicy,
  loanApprovalRequirement
} from '../../core/policies/tenant-policy.service.js';
import { operationalBranchId } from '../branches/branch-access.service.js';
import {
  offsetOf,
  pageOf,
  paginationQuerySchema
} from '../../shared/http/pagination.js';
import { ALL_LOAN_STATUSES } from '../../shared/loan-status.js';
export {
  patchLoan,
  postLoanDisbursement,
  postLoanReview
} from './loan-lifecycle.service.js';
import { loanBalanceSql } from './loan-balance.sql.js';
import { loanReviewRestrictionSql } from './loan-review-restriction.sql.js';
import {
  annotateLateFees,
  lateFeeTermsFromLoan,
  settledLateFeeByInstallment,
  withPublicLateFee
} from './late-fee.repository.js';
import { getEffectiveEntitlements } from '../subscriptions/effective-entitlements.service.js';
import { captureCreditScenario, creditAssessmentInput } from './credit-assessment-snapshot.js';
import { recordCreditAssessment } from './credit-assessments.service.js';
import { clientNameSql, clientSearchTextSql } from '../../shared/client-display-name.js';
import { attestLoanGates, precheckOrigination } from '../business-lending/business-lending.service.js';

const loanWithAssessmentSchema = loanSchema.extend({
  creditAssessment: creditAssessmentInput.optional(),
  // K4-B: contrato de capacidad. Una solicitud de empresa reenvía la huella de los requisitos que se le
  // mostraron; un cliente que no la conoce (p. ej. una versión anterior de la app móvil) queda rechazado.
  businessLending: z.object({ checksSha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict().optional()
});

/*
 * Por qué se encuentra un préstamo al cobrar: número, nombre o documento
 * del cliente (sin distinguir acentos), teléfono por sus dígitos cuando el
 * término tiene al menos cuatro, y número de recibo de un pago anterior,
 * que es lo que trae mucha gente en la mano. Misma normalización que la
 * búsqueda global; aquí solo cambia el alcance (préstamos con `$5`).
 */
// Mayúsculas incluidas: con `lc_ctype = C`, `lower('Ú')` sigue siendo «Ú».
const ACCENTED = 'áàäâãéèëêíìïîóòöôõúùüûñçÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇ';
const PLAIN = 'aaaaaeeeeiiiiooooouuuuncaaaaaeeeeiiiiooooouuuunc';
const LOAN_SEARCH_PREDICATE = `
             $5 = ''
             OR upper(l.loan_number) LIKE '%' || upper($5) || '%'
             OR translate(lower(${clientSearchTextSql('c')}), '${ACCENTED}', '${PLAIN}')
                LIKE '%' || translate(lower($5), '${ACCENTED}', '${PLAIN}') || '%'
             OR (
               length(regexp_replace($5, '\\D', '', 'g')) >= 4
               AND regexp_replace(COALESCE(c.phone, ''), '\\D', '', 'g')
                   LIKE '%' || regexp_replace($5, '\\D', '', 'g') || '%'
             )
             OR EXISTS (
               SELECT 1 FROM payments searched_payment
               WHERE searched_payment.tenant_id = l.tenant_id
                 AND searched_payment.loan_id = l.id
                 AND upper(searched_payment.receipt_number) LIKE '%' || upper($5) || '%'
             )`;

const loanClientOptionsQuerySchema = z.object({
  q: z.string().trim().max(80).catch(''),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10_000).catch(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(5).max(25).catch(15),
  selectedId: z.union([uuid, z.literal('')]).optional()
});

export const postLoanSimulation: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const data = loanSimulationSchema.parse(req.body);
    const simulation = await repository.withTenant(auth.tenantId, async (client) => {
      const policyVersion = await currentTenantPolicy(client, auth.tenantId);
      const policy = policyVersion.config;
      const productResult = await client.query(
        `SELECT id, name,
                minimum_amount::float AS "minimumAmount",
                maximum_amount::float AS "maximumAmount",
                annual_interest_rate::float AS "annualInterestRate",
                minimum_interest_rate::float AS "minimumInterestRate",
                maximum_interest_rate::float AS "maximumInterestRate",
                calculation_method AS "calculationMethod",
                minimum_installments AS "minimumInstallments",
                maximum_installments AS "maximumInstallments",
                allowed_frequencies AS "allowedFrequencies",
                grace_period_days AS "gracePeriodDays", charges, version
         FROM loan_products
         WHERE tenant_id = $1 AND id = $2 AND is_active = true
         FOR SHARE`,
        [auth.tenantId, data.productId]
      );
      if (!productResult.rowCount) return { error: 'PRODUCT_NOT_FOUND' } as const;
      const product = productResult.rows[0];
      const minimumAmount = Math.max(
        Number(policy.minimumLoanAmount),
        Number(product.minimumAmount)
      );
      const maximumAmount = Math.min(
        Number(policy.maximumLoanAmount),
        Number(product.maximumAmount)
      );
      if (data.principal < minimumAmount || data.principal > maximumAmount) {
        return { error: 'PRODUCT_AMOUNT', minimumAmount, maximumAmount } as const;
      }
      if (
        data.installmentCount < Number(product.minimumInstallments)
        || data.installmentCount > Number(product.maximumInstallments)
      ) {
        return {
          error: 'PRODUCT_INSTALLMENTS',
          minimumInstallments: Number(product.minimumInstallments),
          maximumInstallments: Number(product.maximumInstallments)
        } as const;
      }
      if (!product.allowedFrequencies.includes(data.frequency)) {
        return { error: 'PRODUCT_FREQUENCY' } as const;
      }
      const dateResult = await client.query(
        `SELECT (CURRENT_TIMESTAMP AT TIME ZONE $1)::date::text AS "operationalDate",
                ((CURRENT_TIMESTAMP AT TIME ZONE $1)::date + $2::integer)::text
                  AS "minimumFirstPaymentDate"`,
        [policy.timezone, product.gracePeriodDays]
      );
      const operationalDate = dateResult.rows[0].operationalDate as string;
      const suggestedDate = addCalendarPeriod(operationalDate, data.frequency);
      const firstPaymentDate = suggestedDate < dateResult.rows[0].minimumFirstPaymentDate
        ? dateResult.rows[0].minimumFirstPaymentDate as string
        : suggestedDate;
      assertSupportedCharges(product.charges);
      const charges = (product.charges as Array<{
        name: string;
        kind: 'FIXED' | 'PERCENT';
        value: number;
        category?: string;
      }>).map((charge) => ({
        description: charge.name,
        category: charge.category ?? 'OTHER',
        amount: roundMoney(
          charge.kind === 'PERCENT'
            ? data.principal * Number(charge.value) / 100
            : Number(charge.value)
        )
      }));
      const chargesAmount = roundMoney(
        charges.reduce((sum, charge) => sum + charge.amount, 0)
      );
      // La simulación resuelve la tasa igual que el alta. Si aquí saliera una
      // cifra y en el alta otra, el cliente firmaría algo distinto de lo que
      // se le enseñó.
      const rateResolution = resolveInterestRate({
        product,
        requested: data.annualInterestRate,
        canOverride: hasPermission(auth, 'loans.interest-rate.override')
      });
      if (!rateResolution.ok) {
        return { error: 'RATE_NOT_ALLOWED', detail: rateResolution } as const;
      }
      const schedule = generateSchedule({
        principal: data.principal,
        annualRate: rateResolution.rate,
        installments: data.installmentCount,
        frequency: data.frequency,
        firstPaymentDate,
        calculationMethod: product.calculationMethod,
        chargesAmount
      });
      return {
        product: {
          id: product.id,
          version: Number(product.version),
          name: product.name,
          annualInterestRate: Number(product.annualInterestRate),
          minimumInterestRate: product.minimumInterestRate === null
            ? null : Number(product.minimumInterestRate),
          maximumInterestRate: product.maximumInterestRate === null
            ? null : Number(product.maximumInterestRate),
          calculationMethod: product.calculationMethod
        },
        policyVersionId: policyVersion.id,
        policyHash: policyVersion.configHash,
        annualInterestRate: rateResolution.rate,
        interestRateSource: rateResolution.source,
        principal: data.principal,
        installmentCount: data.installmentCount,
        frequency: data.frequency,
        currency: policy.currency,
        operationalDate,
        firstPaymentDate,
        charges,
        summary: {
          firstInstallment: schedule[0]?.totalAmount ?? 0,
          regularInstallment: schedule[1]?.totalAmount ?? schedule[0]?.totalAmount ?? 0,
          totalInterest: roundMoney(
            schedule.reduce((sum, item) => sum + item.interestAmount, 0)
          ),
          totalCharges: chargesAmount,
          totalPayable: roundMoney(
            schedule.reduce((sum, item) => sum + item.totalAmount, 0)
          )
        },
        schedule
      } as const;
    });
    if ('error' in simulation) {
      // Cada rechazo con su código: la pantalla de alta enseña el motivo
      // junto al campo. La tasa fuera de rango salía como «frecuencia no
      // permitida».
      const response = simulation.error === 'PRODUCT_NOT_FOUND'
        ? { status: 404, message: 'Producto no encontrado o inactivo.' }
        : simulation.error === 'PRODUCT_AMOUNT'
          ? {
              status: 400,
              message: `El monto debe estar entre ${simulation.minimumAmount} y ${simulation.maximumAmount}.`
            }
          : simulation.error === 'PRODUCT_INSTALLMENTS'
            ? {
                status: 400,
                message: `El plazo debe estar entre ${simulation.minimumInstallments} y ${simulation.maximumInstallments} cuotas.`
              }
            : simulation.error === 'RATE_NOT_ALLOWED'
              ? { status: 400, message: rateOutOfRangeMessage(simulation.detail) }
              : { status: 400, message: 'Frecuencia no permitida para este producto.' };
      res.status(response.status).json({ code: simulation.error, message: response.message });
      return;
    }
    const { policyVersionId: _version, policyHash: _hash, ...publicSimulation } = simulation;
    res.json({ ...publicSimulation, assessmentCapture: captureCreditScenario(simulation, auth) });
  } catch (error) {
    next(error);
  }
};

export const getLoanClientOptions: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    if (assignedPortfolioOnly(req)) {
      res.status(403).json({
        message: 'Los usuarios limitados a cartera asignada no pueden crear préstamos.'
      });
      return;
    }
    const query = loanClientOptionsQuerySchema.parse(req.query);
    const response = await repository.withTenant(auth.tenantId, async (client) => {
      const policy = await policyFor(client, auth.tenantId);
      const context = await client.query(
        `SELECT (CURRENT_TIMESTAMP AT TIME ZONE $1)::date::text AS "operationalDate"`,
        [policy.timezone]
      );
      const operationalDate = context.rows[0].operationalDate as string;
      const values = [
        auth.tenantId,
        query.q.toLocaleLowerCase('es'),
        policy.requireClientDocument,
        policy.requireClientEmail,
        policy.requireClientAddress,
        query.pageSize + 1,
        (query.page - 1) * query.pageSize
      ];
      const matches = await client.query(
        `SELECT c.id, c.client_code AS "clientCode",
                c.first_name AS "firstName", c.last_name AS "lastName", ${clientNameSql('c')} AS name,
                c.legal_name AS "legalName", c.party_type AS "partyType", CASE WHEN (SELECT current_setting('app.client_read_personal', true) IS DISTINCT FROM 'false') THEN c.document_number END AS "documentNumber",
                CASE WHEN (SELECT current_setting('app.client_read_personal', true) IS DISTINCT FROM 'false') THEN c.phone END AS phone
         FROM clients c
         WHERE c.tenant_id = $1
           AND c.status = 'ACTIVE'
           AND c.approval_status = 'APPROVED'
           -- K4-B: una empresa solo se ofrece como solicitante si la política K4 lo habilita.
           AND (c.party_type = 'PERSON' OR business_lending_enabled_209(c.tenant_id))
           AND ($3::boolean = false OR NULLIF(btrim(c.document_number), '') IS NOT NULL)
           AND ($4::boolean = false OR NULLIF(btrim(c.email), '') IS NOT NULL)
           AND ($5::boolean = false OR NULLIF(btrim(c.address), '') IS NOT NULL)
           AND (
             $2 = ''
             OR POSITION($2 IN lower(concat_ws(
               ' ', ${clientNameSql('c')}, c.client_code,
               CASE WHEN (SELECT current_setting('app.client_read_personal', true) IS DISTINCT FROM 'false')
                    THEN concat_ws(' ', c.document_number, c.phone) END
             ))) > 0
           )
         ORDER BY lower(${clientNameSql('c')}), c.id
         LIMIT $6 OFFSET $7`,
        values
      );
      const hasMore = matches.rows.length > query.pageSize;
      const items = matches.rows.slice(0, query.pageSize);
      let selected = null;
      if (query.selectedId) {
        const selectedResult = await client.query(
          `SELECT c.id, c.client_code AS "clientCode",
                  c.first_name AS "firstName", c.last_name AS "lastName", ${clientNameSql('c')} AS name,
                  c.legal_name AS "legalName", c.party_type AS "partyType", CASE WHEN (SELECT current_setting('app.client_read_personal', true) IS DISTINCT FROM 'false') THEN c.document_number END AS "documentNumber",
                CASE WHEN (SELECT current_setting('app.client_read_personal', true) IS DISTINCT FROM 'false') THEN c.phone END AS phone
           FROM clients c
           WHERE c.tenant_id = $1
             AND c.id = $2
             AND c.status = 'ACTIVE'
             AND c.approval_status = 'APPROVED'
             AND ($3::boolean = false OR NULLIF(btrim(c.document_number), '') IS NOT NULL)
             AND ($4::boolean = false OR NULLIF(btrim(c.email), '') IS NOT NULL)
             AND ($5::boolean = false OR NULLIF(btrim(c.address), '') IS NOT NULL)`,
          [
            auth.tenantId,
            query.selectedId,
            policy.requireClientDocument,
            policy.requireClientEmail,
            policy.requireClientAddress
          ]
        );
        selected = selectedResult.rows[0] ?? null;
      }
      return {
        items,
        page: query.page,
        pageSize: query.pageSize,
        hasMore,
        selected,
        operationalDate,
        suggestedFirstPaymentDate: addCalendarPeriod(
          operationalDate,
          policy.defaultPaymentFrequency
        )
      };
    });
    res.json(response);
  } catch (error) {
    next(error);
  }
};

export const getLoans: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const assignedOnly = assignedPortfolioOnly(req);
    // El filtro acepta cualquier estado del ciclo de vida, escrito una vez.
    const status = z.union([
      z.enum(ALL_LOAN_STATUSES),
      z.literal('')
    ]).parse(req.query.status ?? '');
    const overdueOnly = z.enum(['', 'OVERDUE']).parse(req.query.delinquency ?? '') === 'OVERDUE';
    const search = z.string().trim().max(80).catch('').parse(req.query.q ?? '');
    const query = paginationQuerySchema.parse(req.query);
    const response = await repository.withTenant(auth.tenantId, async (client) => {
      const timezone = overdueOnly ? (await policyFor(client, auth.tenantId)).timezone : 'UTC';
      const overdueFilter = (flag: string, zone: string) => `AND (${flag}::boolean = false OR (l.status IN (${LIVE_LOAN_STATUSES_SQL}) AND ${overdueInstallmentExistsSql('l', `(CURRENT_TIMESTAMP AT TIME ZONE ${zone})::date`)}))`;
      /*
       * El saldo se calcula por préstamo, correlacionado.
       *
       * Antes esta consulta unía `payments` por la izquierda y agrupaba:
       * para pintar la pantalla recorría los 120 000 pagos de la empresa,
       * los volcaba en una tabla hash de 10 MB y agrupaba 30 000 préstamos
       * —todos, no los de la página, porque no había página—.
       *
       *   Parallel Seq Scan on payments (rows=60000 loops=2)
       *   Execution Time: 1091.884 ms
       *
       * Correlacionada, cada subconsulta entra por
       * `idx_payments_confirmed_loan_created` y solo lee los pagos de los 25
       * préstamos que se muestran. La aritmética es la misma: total pactado
       * menos lo confirmado, con suelo en cero.
       */
      const items = await client.query(
        `SELECT l.id, l.loan_number AS "loanNumber", l.client_id AS "clientId",
                l.product_id AS "productId",
                l.product_snapshot->>'name' AS "productName",
                ${clientNameSql('c')} AS "clientName",
                l.principal::float, l.annual_interest_rate::float AS "annualInterestRate",
                l.installment_count AS "installmentCount", l.frequency,
                l.currency,
                l.total_payable::float AS "totalPayable", l.total_interest::float AS "totalInterest",
                l.status, l.assigned_to AS "assignedToId",
                l.disbursement_date::text AS "disbursementDate",
                l.planned_first_payment_date::text AS "plannedFirstPaymentDate",
                COALESCE((
                  SELECT SUM(p.amount) FROM payments p
                   WHERE p.tenant_id = l.tenant_id
                     AND p.loan_id = l.id
                     AND p.status = 'CONFIRMED'
                ), 0)::float AS "amountPaid",
                CASE
                  WHEN l.status::text IN ('DISBURSED', 'ACTIVE', 'PAID', 'DEFAULTED')
                    THEN ${loanBalanceSql('l')}::float
                  ELSE 0::float
                END AS balance
         FROM loans l
         JOIN clients c ON c.id = l.client_id AND c.tenant_id = l.tenant_id
         WHERE l.tenant_id = $1 AND ($2 = '' OR l.status::text = $2)
           AND ($3::boolean = false OR l.assigned_to = $4)
           ${overdueFilter('$8', '$9')}
           AND (${LOAN_SEARCH_PREDICATE})
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT $6 OFFSET $7`,
        [
          auth.tenantId,
          status,
          assignedOnly,
          auth.userId,
          search,
          query.limit,
          offsetOf(query),
          overdueOnly, timezone
        ]
      );
      /*
       * El conteo no se trae el cliente, solo comprueba que existe y que
       * coincide. `EXISTS` deja que PostgreSQL pare en la primera fila en
       * lugar de materializar la unión de las 30 000.
       */
      const count = await client.query(
        `SELECT COUNT(*)::int AS total
         FROM loans l
         WHERE l.tenant_id = $1 AND ($2 = '' OR l.status::text = $2)
           AND ($3::boolean = false OR l.assigned_to = $4)
           ${overdueFilter('$6', '$7')}
           -- El cliente tiene que ser visible, igual que en el listado, que
           -- se une con la tabla de clientes para enseñar su nombre.
           AND EXISTS (
             SELECT 1 FROM clients c
             WHERE c.tenant_id = l.tenant_id AND c.id = l.client_id
               AND (${LOAN_SEARCH_PREDICATE})
           )
`,
        [auth.tenantId, status, assignedOnly, auth.userId, search, overdueOnly, timezone]
      );
      return pageOf(items.rows, Number(count.rows[0].total), query);
    });
    res.json(response);
  } catch (error) {
    next(error);
  }
};

export const getClientLoans: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const clientId = uuid.parse(req.params.clientId);
    const query = clientLoansQuerySchema.parse(req.query);
    const assignedOnly = assignedPortfolioOnly(req);
    const response = await repository.withTenant(auth.tenantId, async (client) => {
      const customer = await client.query(
        `SELECT id
         FROM clients
         WHERE tenant_id = $1
           AND id = $2
           AND (
             $3::boolean = false
             OR assigned_to = $4
             OR EXISTS (
               SELECT 1 FROM loans assigned_loan
               WHERE assigned_loan.tenant_id = clients.tenant_id
                 AND assigned_loan.client_id = clients.id
                 AND assigned_loan.assigned_to = $4
             )
           )`,
        [auth.tenantId, clientId, assignedOnly, auth.userId]
      );
      if (!customer.rowCount) return null;
      const offset = (query.page - 1) * query.limit;
      const items = await client.query(
        `SELECT loan.id, loan.loan_number AS "loanNumber",
                loan.product_id AS "productId",
                loan.product_snapshot->>'name' AS "productName",
                loan.client_id AS "clientId",
                loan.currency, loan.principal::float,
                loan.total_payable::float AS "totalPayable",
                loan.status::text AS status,
                loan.created_at AS "createdAt",
                loan.disbursement_date::text AS "disbursementDate",
                loan.planned_first_payment_date::text AS "plannedFirstPaymentDate",
                (
                  SELECT installment.due_date::text
                  FROM installments installment
                  WHERE installment.tenant_id = loan.tenant_id
                    AND installment.loan_id = loan.id
                    AND installment.is_active = true
                    AND installment.status <> 'PAID'
                  ORDER BY installment.installment_number
                  LIMIT 1
                ) AS "nextPaymentDate",
                CASE
                  WHEN loan.status::text IN ('DISBURSED', 'ACTIVE', 'PAID', 'DEFAULTED')
                    THEN ${loanBalanceSql('loan')}::float
                  ELSE 0::float
                END AS balance
         FROM loans loan
         WHERE loan.tenant_id = $1
           AND loan.client_id = $2
           AND ($3::text = '' OR loan.status::text = $3)
           AND ($6::boolean = false OR loan.assigned_to = $7)
         ORDER BY loan.created_at DESC, loan.id DESC
         LIMIT $4 OFFSET $5`,
        [
          auth.tenantId,
          clientId,
          query.status,
          query.limit,
          offset,
          assignedOnly,
          auth.userId
        ]
      );
      const count = await client.query(
        `SELECT COUNT(*)::int AS total
         FROM loans
         WHERE tenant_id = $1
           AND client_id = $2
           AND ($3::text = '' OR status::text = $3)
           AND ($4::boolean = false OR assigned_to = $5)`,
        [auth.tenantId, clientId, query.status, assignedOnly, auth.userId]
      );
      const total = Number(count.rows[0].total);
      return {
        items: items.rows,
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit))
        }
      };
    });
    if (!response) {
      res.status(404).json({ message: 'Cliente no encontrado.' });
      return;
    }
    res.json(response);
  } catch (error) {
    next(error);
  }
};

export const getLoansById: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const assignedOnly = assignedPortfolioOnly(req);
    const loanId = uuid.parse(req.params.id);
    const loan = await repository.withTenant(auth.tenantId, async (client) => {
      const summary = await client.query(
        `SELECT l.id, l.loan_number AS "loanNumber", l.client_id AS "clientId",
                l.product_id AS "productId",
                l.product_snapshot->>'name' AS "productName",
                l.product_snapshot AS "productSnapshot",
                ${clientNameSql('c')} AS "clientName", c.party_type AS "clientPartyType", c.phone,
                l.principal::float, l.annual_interest_rate::float AS "annualInterestRate",
                l.installment_count AS "installmentCount", l.frequency,
                l.currency,
                l.disbursement_date::text AS "disbursementDate",
                l.first_payment_date::text AS "firstPaymentDate",
                l.planned_first_payment_date::text AS "plannedFirstPaymentDate",
                l.total_interest::float AS "totalInterest",
                l.total_payable::float AS "totalPayable", l.status, l.purpose,
                l.guarantees, l.charges,
                l.terms_revision AS "termsRevision",
                l.approved_at AS "approvedAt",
                approver.name AS "approvedBy",
                l.approval_reason AS "approvalReason",
                l.disbursed_at AS "disbursedAt",
                disburser.name AS "disbursedBy",
                (
                  SELECT disbursement.id
                  FROM loan_disbursements disbursement
                  WHERE disbursement.tenant_id=l.tenant_id
                    AND disbursement.loan_id=l.id
                    AND disbursement.status='CONFIRMED'
                  ORDER BY disbursement.disbursed_at DESC
                  LIMIT 1
                ) AS "disbursementId",
                l.status_reason AS "statusReason",
                l.assigned_to AS "assignedToId",
                l.created_by AS "createdById",
                -- Por qué quien consulta no podría aprobarlo; lo decide la revisión.
                ${loanReviewRestrictionSql('l', '$4', '$5')} AS "reviewRestriction",
                l.origin_branch_id AS "originBranchId",
                origin_branch.name AS "originBranchName",
                l.servicing_branch_id AS "servicingBranchId",
                servicing_branch.name AS "servicingBranchName",
                l.created_at AS "createdAt",
                (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date::text AS "operationalDate",
                COALESCE((
                  SELECT SUM(p.amount)
                  FROM payments p
                  WHERE p.tenant_id = l.tenant_id
                    AND p.loan_id = l.id
                    AND p.status = 'CONFIRMED'
                ), 0)::float AS "amountPaid",
                CASE
                  WHEN l.status::text IN ('DISBURSED', 'ACTIVE', 'PAID', 'DEFAULTED')
                    THEN ${loanBalanceSql('l')}::float
                  ELSE 0::float
                END AS balance,
                /*
                 * Capital por amortizar: capital programado menos el capital
                 * que los cobros confirmados asignaron de verdad. Inferirlo
                 * desde paid_amount suponía que tras el interés todo iba a
                 * capital, y los cargos pagados restaban capital.
                 */
                COALESCE((
                  SELECT SUM(
                    GREATEST(i.principal_amount - COALESCE(paid.principal_paid, 0), 0)
                  )
                  FROM installments i
                  LEFT JOIN LATERAL (
                    SELECT SUM(allocation.principal_amount) AS principal_paid
                      FROM payment_allocations allocation
                      JOIN payments payment
                        ON payment.tenant_id = allocation.tenant_id
                       AND payment.id = allocation.payment_id
                       AND payment.status = 'CONFIRMED'
                     WHERE allocation.tenant_id = i.tenant_id
                       AND allocation.installment_id = i.id
                  ) paid ON true
                  WHERE i.tenant_id = l.tenant_id
                    AND i.loan_id = l.id
                    AND i.is_active = true
                    AND i.status <> 'PAID'
                ), 0)::float AS "principalRemaining"
         FROM loans l
         JOIN clients c ON c.id = l.client_id AND c.tenant_id = l.tenant_id
         JOIN organizations o ON o.id = l.tenant_id
         JOIN branches origin_branch
           ON origin_branch.id = l.origin_branch_id
          AND origin_branch.tenant_id = l.tenant_id
         JOIN branches servicing_branch
           ON servicing_branch.id = l.servicing_branch_id
          AND servicing_branch.tenant_id = l.tenant_id
         LEFT JOIN users approver ON approver.id = l.approved_by
         LEFT JOIN users disburser ON disburser.id = l.disbursed_by
         WHERE l.tenant_id = $1 AND l.id = $2
           AND ($3::boolean = false OR l.assigned_to = $4)`,
        [auth.tenantId, loanId, assignedOnly, auth.userId, auth.isTenantOwner === true]
      );
      if (!summary.rowCount) return null;
      const installments = await client.query(
        `SELECT id, installment_number AS "installmentNumber", due_date::text AS "dueDate",
                principal_amount::float AS "principalAmount", interest_amount::float AS "interestAmount",
                total_amount::float AS "totalAmount", paid_amount::float AS "paidAmount",
                GREATEST(total_amount - paid_amount, 0)::float AS "remainingAmount",
                balance_after::float AS "balanceAfter", status, paid_at AS "paidAt",
                (
                  status <> 'PAID'
                  AND total_amount > paid_amount
                  AND due_date < $3::date
                ) AS "isOverdue"
         FROM installments
         WHERE tenant_id = $1 AND loan_id = $2 AND is_active = true
         ORDER BY installment_number`,
        [auth.tenantId, loanId, summary.rows[0].operationalDate]
      );
      /*
       * Mora exigible por cuota, con el MISMO motor que la cobra y la que ya
       * usan la tabla de amortización y la cartera vencida.
       *
       * La ficha mostraba el saldo vencido bajo el rótulo «MORA» porque no
       * tenía la mora de verdad: dos cifras distintas con el mismo nombre en
       * la misma pantalla. Aquí se trae la cifra buena.
       */
      const saldadas = await settledLateFeeByInstallment(
        client, auth.tenantId, loanId
      );
      const conMora = annotateLateFees(
        installments.rows.map((cuota) => ({
          ...cuota,
          totalAmount: Number(cuota.totalAmount),
          paidAmount: Number(cuota.paidAmount)
        })),
        {
          terms: lateFeeTermsFromLoan(summary.rows[0]),
          canAccrue: isLiveLoanStatus(summary.rows[0].status),
          operationalDate: summary.rows[0].operationalDate,
          settled: saldadas
        }
      );
      /*
       * Las cifras de mora salen en pesos: los centavos internos son `bigint`
       * y `JSON.stringify` no sabe serializarlos.
       */
      installments.rows = conMora.map(withPublicLateFee);
      const payments = await client.query(
        `SELECT p.id, p.receipt_number AS "receiptNumber", p.amount::float, p.currency,
                p.payment_date AS "paymentDate", p.method,
                p.payment_type AS "paymentType",
                p.principal_strategy AS "principalStrategy",
                p.status, p.classification,
                p.voided_at AS "voidedAt",
                p.void_reason AS "voidReason",
                voider.name AS "voidedBy",
                p.operational_date::text AS "operationalDate",
                p.balance_before::float AS "balanceBefore",
                p.balance_after::float AS "balanceAfter",
                p.reference, p.notes,
                p.idempotency_key AS "idempotencyKey",
                p.device_id AS "deviceId",
                p.latitude::float, p.longitude::float,
                p.evidence_urls AS "evidenceUrls",
                u.name AS "receivedBy",
                COALESCE(
                  jsonb_agg(
                    jsonb_build_object(
                      'installmentId', i.id,
                      'installmentNumber', COALESCE(
                        i.installment_number,
                        pa.installment_number_snapshot
                      ),
                      'amount', pa.amount::float
                    )
                    ORDER BY COALESCE(
                      i.installment_number,
                      pa.installment_number_snapshot
                    )
                  ) FILTER (WHERE pa.id IS NOT NULL),
                  '[]'::jsonb
                ) AS allocations
         FROM payments p
         JOIN users u ON u.id = p.received_by
         LEFT JOIN users voider ON voider.id = p.voided_by
         LEFT JOIN payment_allocations pa
           ON pa.payment_id = p.id AND pa.tenant_id = p.tenant_id
         LEFT JOIN installments i
           ON i.id = pa.installment_id AND i.tenant_id = pa.tenant_id
         WHERE p.tenant_id = $1 AND p.loan_id = $2
         GROUP BY p.id, u.name, voider.name
         ORDER BY p.payment_date DESC, p.created_at DESC`,
        [auth.tenantId, loanId]
      );
      const readiness = await evaluateLoanReadiness(
        client,
        auth.tenantId,
        loanId
      );
      return {
        ...summary.rows[0],
        installments: installments.rows,
        payments: payments.rows.map((payment) => redactedRecord(
          payment,
          hasPermission(auth, 'geolocation.exact.view')
        )),
        readiness
      };
    });
    if (!loan) {
      res.status(404).json({ message: 'Préstamo no encontrado.' });
      return;
    }
    res.json(loan);
  } catch (error) {
    next(error);
  }
};

export const postLoans: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    if (assignedPortfolioOnly(req)) {
      res.status(403).json({
        message: 'Los usuarios limitados a cartera asignada no pueden crear préstamos.'
      });
      return;
    }
    const data = loanWithAssessmentSchema.parse(req.body);
    const branchId = operationalBranchId(req);

    const created = await repository.withTenant(auth.tenantId, async (client) => {
      const policyVersion = await currentTenantPolicy(client, auth.tenantId);
      const policy = policyVersion.config;
      const productResult = await client.query(
        `SELECT id, name, description,
                minimum_amount::float AS "minimumAmount",
                maximum_amount::float AS "maximumAmount",
                annual_interest_rate::float AS "annualInterestRate",
                minimum_interest_rate::float AS "minimumInterestRate",
                maximum_interest_rate::float AS "maximumInterestRate",
                calculation_method AS "calculationMethod",
                minimum_installments AS "minimumInstallments",
                maximum_installments AS "maximumInstallments",
                allowed_frequencies AS "allowedFrequencies",
                grace_period_days AS "gracePeriodDays",
                late_fee_percent::float AS "lateFeePercent",
                late_fee_mode AS "lateFeeMode",
                fixed_penalty::float AS "fixedPenalty",
                charges,
                required_guarantees AS "requiredGuarantees",
                required_documents AS "requiredDocuments",
                approval_rules AS "approvalRules",
                is_active AS "isActive", version
         FROM loan_products
         WHERE tenant_id = $1 AND id = $2
         FOR SHARE`,
        [auth.tenantId, data.productId]
      );
      if (!productResult.rowCount) return { error: 'PRODUCT_NOT_FOUND' } as const;
      const product = productResult.rows[0];
      if (!product.isActive) return { error: 'PRODUCT_INACTIVE' } as const;
      const minimumLoanAmount = Math.max(
        Number(policy.minimumLoanAmount),
        Number(product.minimumAmount)
      );
      const maximumLoanAmount = Math.min(
        Number(policy.maximumLoanAmount),
        Number(product.maximumAmount)
      );
      if (
        data.principal < minimumLoanAmount
        || data.principal > maximumLoanAmount
      ) {
        return {
          error: 'PRODUCT_AMOUNT',
          minimumLoanAmount,
          maximumLoanAmount
        } as const;
      }
      if (
        data.installmentCount < Number(product.minimumInstallments)
        || data.installmentCount > Number(product.maximumInstallments)
      ) {
        return {
          error: 'PRODUCT_INSTALLMENTS',
          minimumInstallments: Number(product.minimumInstallments),
          maximumInstallments: Number(product.maximumInstallments)
        } as const;
      }
      if (!product.allowedFrequencies.includes(data.frequency)) {
        return { error: 'PRODUCT_FREQUENCY' } as const;
      }
      const dateContext = await client.query(
        `SELECT (CURRENT_TIMESTAMP AT TIME ZONE $1)::date::text AS "operationalDate",
                (
                  (CURRENT_TIMESTAMP AT TIME ZONE $1)::date + $2::integer
                )::text AS "minimumFirstPaymentDate"`,
        [policy.timezone, product.gracePeriodDays]
      );
      const operationalDate = parseIsoDate(
        dateContext.rows[0].operationalDate,
        'operationalDate'
      );
      const firstPaymentDate = parseIsoDate(data.firstPaymentDate, 'firstPaymentDate');
      if (firstPaymentDate < dateContext.rows[0].minimumFirstPaymentDate) {
        return {
          error: 'FIRST_PAYMENT_BEFORE_DISBURSEMENT',
          operationalDate,
          minimumFirstPaymentDate: dateContext.rows[0].minimumFirstPaymentDate
        } as const;
      }
      assertSupportedCharges(product.charges);
      const appliedCharges = (product.charges as Array<{
        name: string;
        kind: 'FIXED' | 'PERCENT';
        value: number;
        category?: string;
      }>).map((charge) => ({
        description: charge.name,
        category: charge.category ?? 'OTHER',
        amount: roundMoney(
          charge.kind === 'PERCENT'
            ? data.principal * Number(charge.value) / 100
            : Number(charge.value)
        )
      }));
      const chargesAmount = roundMoney(
        appliedCharges.reduce((sum, charge) => sum + charge.amount, 0)
      );
      /*
       * La tasa se resuelve aquí, no se copia del producto.
       *
       * Sin rango y sin permiso el resultado es idéntico al de siempre: la
       * del producto. Con rango, quien registra elige dentro de él. Fuera de
       * lo permitido hace falta `loans.interest-rate.override`, y entonces
       * queda anotado quién autorizó y por qué.
       */
      const rateResolution = resolveInterestRate({
        product,
        requested: data.annualInterestRate,
        canOverride: hasPermission(auth, 'loans.interest-rate.override')
      });
      if (!rateResolution.ok) {
        return { error: 'RATE_NOT_ALLOWED', detail: rateResolution } as const;
      }
      // Una excepción sin motivo no se puede revisar después, y el CHECK de
      // la base la rechaza. Se corta antes para dar un mensaje entendible.
      const overrideReason = (data.interestRateReason ?? '').trim();
      if (rateResolution.source === 'OVERRIDE' && overrideReason.length < 10) {
        return { error: 'RATE_REASON_REQUIRED' } as const;
      }
      const schedule = generateSchedule({
        principal: data.principal,
        annualRate: rateResolution.rate,
        installments: data.installmentCount,
        frequency: data.frequency,
        firstPaymentDate,
        calculationMethod: product.calculationMethod,
        chargesAmount
      });
      const totalPayable = schedule.reduce((sum, item) => sum + item.totalAmount, 0);
      const totalInterest = schedule.reduce((sum, item) => sum + item.interestAmount, 0);
      /*
       * El candado primero y las cuentas después, en dos sentencias.
       *
       * Contarlas dentro de la misma sentencia que toma el candado no
       * protege nada: en READ COMMITTED la sentencia trabaja con la
       * instantánea que tomó al empezar, y esperar el candado no la renueva,
       * así que dos altas simultáneas leen las dos «19 de 20» y crean las
       * dos. La segunda sentencia sí toma instantánea nueva, ya con lo que
       * la otra transacción confirmó.
       */
      // Subscription lock precedes both resolution and the live-loan count.
      if (config.DEPLOYMENT.subscriptionsEnabled) {
        await client.query('SELECT id FROM subscriptions WHERE tenant_id=$1 FOR UPDATE', [auth.tenantId]);
      }
      const effective = await getEffectiveEntitlements(client, auth.tenantId);
      const counted = await client.query<{ active_count: number }>(
        `SELECT COUNT(*)::int AS active_count FROM loans WHERE tenant_id=$1
          AND status IN (${LIVE_LOAN_STATUSES_SQL})`, [auth.tenantId]);
      const simulation = devSimulation(auth.tenantId);
      const allowance = { rows: [{ status: effective.scope === 'TRIAL' ? 'TRIALING' : 'ACTIVE',
        trial_loan_limit: effective.limits.activeLoans ?? 0,
        max_active_loans: effective.limits.activeLoans,
        can_write: effective.canWrite,
        active_count: Math.max(Number(counted.rows[0]?.active_count ?? 0), simulation?.usage.loans ?? 0) }] };
      const entitlement = allowance.rows[0];
      if (!entitlement?.can_write) {
        return { error: 'SUBSCRIPTION_INACTIVE' } as const;
      }
      const limitDecision = evaluateLoanCreationLimit({
        subscriptionStatus: entitlement.status,
        activeLoans: entitlement.active_count,
        trialLoanLimit: entitlement.trial_loan_limit,
        maxActiveLoans: entitlement.max_active_loans
      });
      if (!limitDecision.allowed && limitDecision.reason === 'TRIAL_ACTIVE_LIMIT') {
        return {
          error: 'TRIAL_ACTIVE_LIMIT',
          used: limitDecision.used,
          limit: limitDecision.limit
        } as const;
      }
      if (!limitDecision.allowed) {
        return {
          error: 'PLAN_LIMIT',
          used: limitDecision.used,
          limit: limitDecision.limit
        } as const;
      }
      const validClient = await client.query(
        `SELECT id, document_number AS "documentNumber", email, address,
                assigned_to AS "assignedToId", party_type AS "partyType"
         FROM clients
         WHERE tenant_id = $1 AND id = $2
           AND status = 'ACTIVE'
           AND approval_status = 'APPROVED'`,
        [auth.tenantId, data.clientId]
      );
      if (!validClient.rowCount) return { error: 'CLIENT_NOT_FOUND' } as const;
      const requirementErrors = clientRequirementErrors(policy, validClient.rows[0]);
      if (Object.keys(requirementErrors).length) {
        return { error: 'CLIENT_REQUIREMENTS', requirementErrors } as const;
      }
      const isCompany = validClient.rows[0].partyType === 'COMPANY';
      const gateSubject = { clientId: data.clientId, productId: product.id, principal: data.principal.toFixed(2),
        currency: policy.currency, installmentCount: data.installmentCount, frequency: data.frequency };
      if (isCompany) {
        if (!data.businessLending) {
          throw { status: 409, code: 'BUSINESS_LOAN_CLIENT_UNSUPPORTED',
            message: 'Esta versión de la aplicación no admite solicitudes de empresas. Usa la aplicación web para revisar sus requisitos.' };
        }
        const precheck = await precheckOrigination(client, req, gateSubject);
        if (!precheck.ready) {
          throw { status: 409, code: 'BUSINESS_GATES_FAILED', message: 'La empresa no cumple los requisitos para solicitar.',
            details: { stage: 'ORIGINATION', checks: precheck.checks } };
        }
        if (precheck.checksSha256 !== data.businessLending.checksSha256) {
          throw { status: 409, code: 'BUSINESS_GATES_STALE', message: 'Los requisitos cambiaron desde que los revisaste. Vuelve a comprobarlos.',
            details: { stage: 'ORIGINATION', checks: precheck.checks, checksSha256: precheck.checksSha256 } };
        }
      }
      const approvalRequirement = loanApprovalRequirement({
        policy,
        productApprovalRules: product.approvalRules,
        principal: data.principal
      });
      const automaticallyApproved = canAutomaticallyApproveLoan({
        policy,
        isOwner: auth.isTenantOwner === true,
        requirement: approvalRequirement
      });
      const initialStatus = automaticallyApproved
        ? 'APPROVED_PENDING_DOCUMENTS'
        : 'PENDING_APPROVAL';
      const calculationMethod =
        product.calculationMethod as LoanCalculationMethod;
      const interestRateBasis: LoanInterestRateBasis =
        calculationMethod === 'FLAT_INTEREST'
          ? 'FLAT_ANNUAL'
          : 'NOMINAL_ANNUAL';
      const productSnapshot = {
        id: product.id,
        name: product.name,
        description: product.description,
        version: product.version,
        minimumAmount: product.minimumAmount,
        maximumAmount: product.maximumAmount,
        annualInterestRate: product.annualInterestRate,
        calculationMethod: product.calculationMethod,
        minimumInstallments: product.minimumInstallments,
        maximumInstallments: product.maximumInstallments,
        allowedFrequencies: product.allowedFrequencies,
        gracePeriodDays: product.gracePeriodDays,
        lateFeePercent: product.lateFeePercent,
        // Se congela con el resto: un préstamo no cambia de reglas de mora
        // porque alguien edite el producto después de originarlo.
        lateFeeMode: product.lateFeeMode ?? 'FLAT',
        fixedPenalty: product.fixedPenalty,
        charges: product.charges,
        appliedCharges,
        requiredGuarantees: product.requiredGuarantees,
        requiredDocuments: product.requiredDocuments,
        approvalRules: product.approvalRules,
        capturedAt: new Date().toISOString()
      };
      // El préstamo hereda el Oficial de negocios del cliente y guarda la
      // referencia en su propia columna: consultarla luego a través del
      // cliente haría que reasignar al cliente reescribiera en silencio la
      // responsabilidad de préstamos ya cerrados. Si el oficial del cliente
      // dejó de ser elegible en esta sucursal, el préstamo nace sin
      // responsable en vez de bloquear el desembolso.
      const inheritedOfficerId: string | null =
        validClient.rows[0].assignedToId
        && await businessOfficers.isEligible(
          client, auth.tenantId, validClient.rows[0].assignedToId, branchId
        )
          ? validClient.rows[0].assignedToId
          : null;
      // Número comercial consecutivo de la empresa y el año, tomado justo
      // antes del INSERT: el candado de la serie dura hasta el COMMIT.
      const loanNumber = await nextLoanNumber(client, auth.tenantId);
      const result = await insertLoanRecord(client, {
        tenantId: auth.tenantId,
        productId: product.id,
        productSnapshot,
        calculationMethod,
        policyVersionId: policyVersion.id,
        policySnapshot: policy,
        clientId: data.clientId,
        loanNumber,
        currency: policy.currency,
        principal: data.principal,
        annualInterestRate: rateResolution.rate,
        interestRateBasis,
        interestRateSource: rateResolution.source,
        interestRateAuthorizedBy: rateResolution.source === 'OVERRIDE'
          ? auth.userId
          : null,
        interestRateOverrideReason: rateResolution.source === 'OVERRIDE'
          ? overrideReason
          : null,
        installmentCount: data.installmentCount,
        frequency: data.frequency,
        plannedFirstPaymentDate: firstPaymentDate,
        totalInterest,
        totalPayable,
        purpose: data.purpose,
        guarantees: data.guarantees,
        charges: appliedCharges,
        status: initialStatus,
        createdBy: auth.userId,
        assignedTo: inheritedOfficerId,
        branchId
      });
      const loan = result.rows[0];
      // K4-B: la constancia de puertas acompaña al préstamo de empresa en la misma transacción (209).
      if (isCompany) await attestLoanGates(client, req, { ...gateSubject, loanId: loan.id }, 'ORIGINATION');
      if (inheritedOfficerId) {
        await businessOfficers.recordOfficerChange(client, {
          tenantId: auth.tenantId,
          entityKind: 'LOAN',
          clientId: data.clientId,
          loanId: loan.id,
          branchId,
          previousOfficerUserId: null,
          officerUserId: inheritedOfficerId,
          transferId: null,
          reason: 'Responsable heredado del cliente al crear el préstamo.',
          changedBy: auth.userId,
          operationalDate: dateInTimeZone(
            new Date(),
            await businessOfficers.tenantTimeZone(client, auth.tenantId)
          )
        });
      }
      if (automaticallyApproved) {
        await client.query(
          `INSERT INTO loan_approval_decisions (
             tenant_id, loan_id, terms_revision, policy_version_id,
             decision, approver_user_id, approver_role_code, approver_is_tenant_owner, reason
           )
           VALUES ($1, $2, 1, $3, 'APPROVE', $4, $5, $6, $7)`,
          [
            auth.tenantId,
            loan.id,
            policyVersion.id,
            auth.userId,
            auth.roleCode,
            auth.isTenantOwner === true,
            approvalRequirement.required
              ? 'Aprobación automática del propietario según la política empresarial.'
              : 'La política empresarial no requiere aprobación de préstamos.'
          ]
        );
      }
      if (entitlement.status === 'TRIALING') {
        await client.query(
          `INSERT INTO trial_loan_usage (
             tenant_id, loan_id, loan_number, created_by
           )
           VALUES ($1, $2, $3, $4)`,
          [auth.tenantId, loan.id, loan.loanNumber, auth.userId]
        );
      }
      await audit(client, auth.tenantId, auth.userId, 'LOAN_CREATED', 'loan', loan.id, {
        clientId: data.clientId,
        productId: product.id,
        productVersion: product.version,
        productSnapshot,
        policyVersionId: policyVersion.id,
        policyVersion: policyVersion.version,
        policyHash: policyVersion.configHash,
        approvalRequirement,
        principal: data.principal,
        installments: data.installmentCount,
        currency: policy.currency,
        originBranchId: branchId,
        servicingBranchId: branchId,
        operationalDate,
        firstPaymentDate,
        technicalCreatedAtSource: 'database_current_timestamp',
        ignoredClientDisbursementDate: data.disbursementDate ?? null
      });
      if (initialStatus === 'APPROVED_PENDING_DOCUMENTS') {
        await audit(
          client,
          auth.tenantId,
          auth.userId,
          'LOAN_AUTO_APPROVED',
          'loan',
          loan.id,
          {
            newStatus: initialStatus,
            servicingBranchId: branchId,
            reason: approvalRequirement.required
              ? 'Aprobación automática del propietario.'
              : 'La política empresarial no requiere aprobación.'
          }
        );
        await refreshLoanReadiness(
          client,
          auth.tenantId,
          loan.id,
          auth.userId
        );
      }
      if (data.creditAssessment) {
        await recordCreditAssessment(client, req, loan.id, data.creditAssessment);
      }
      const complete = await client.query(
        `SELECT l.id, l.loan_number AS "loanNumber", l.client_id AS "clientId",
                l.product_id AS "productId",
                l.product_snapshot->>'name' AS "productName",
                ${clientNameSql('c')} AS "clientName",
                l.principal::float, l.annual_interest_rate::float AS "annualInterestRate",
                l.installment_count AS "installmentCount", l.frequency,
                l.currency,
                l.total_payable::float AS "totalPayable",
                l.total_interest::float AS "totalInterest",
                l.status,
                l.disbursement_date::text AS "disbursementDate",
                l.planned_first_payment_date::text AS "plannedFirstPaymentDate",
                l.created_at AS "createdAt",
                0::float AS "amountPaid", 0::float AS balance
         FROM loans l
         JOIN clients c ON c.id = l.client_id AND c.tenant_id = l.tenant_id
         WHERE l.tenant_id = $1 AND l.id = $2`,
        [auth.tenantId, loan.id]
      );
      return {
        ...complete.rows[0],
        schedule,
        schedulePersisted: false
      };
    });
    if ('error' in created) {
      const messages = {
        SUBSCRIPTION_INACTIVE: 'La suscripción debe estar activa para crear préstamos.',
        PLAN_LIMIT: `Tu plan permite ${
          'limit' in created ? created.limit : 0
        } préstamos activos a la vez. Liquida alguno o sube de plan para `
          + 'originar otro.',
        TRIAL_ACTIVE_LIMIT:
          `El período de prueba permite ${
            'limit' in created ? created.limit : 5
          } préstamos activos a la vez. Liquida alguno o contrata un plan `
          + 'para originar otro.',
        CLIENT_NOT_FOUND: 'El cliente seleccionado no existe, no está aprobado o está inactivo.',
        PRODUCT_NOT_FOUND: 'El producto de préstamo seleccionado no existe.',
        PRODUCT_INACTIVE: 'El producto de préstamo seleccionado está inactivo.',
        PRODUCT_AMOUNT: `El monto no cumple los límites del producto (${Number(
          'minimumLoanAmount' in created ? created.minimumLoanAmount : 0
        )} a ${Number(
          'maximumLoanAmount' in created ? created.maximumLoanAmount : 0
        )}).`,
        PRODUCT_INSTALLMENTS: `La cantidad de cuotas no cumple el producto (${Number(
          'minimumInstallments' in created ? created.minimumInstallments : 0
        )} a ${Number(
          'maximumInstallments' in created ? created.maximumInstallments : 0
        )}).`,
        PRODUCT_FREQUENCY: 'La frecuencia no está permitida por el producto.',
        RATE_NOT_ALLOWED: 'detail' in created
          ? rateOutOfRangeMessage(created.detail)
          : 'La tasa no está permitida por el producto.',
        RATE_REASON_REQUIRED:
          'Explica en al menos diez caracteres por qué se pacta esta tasa.',
        CLIENT_REQUIREMENTS: 'El cliente no cumple los requisitos definidos por la empresa.',
        AMOUNT_BELOW_MINIMUM: `El préstamo no puede ser menor de ${'minimumLoanAmount' in created ? created.minimumLoanAmount : 0
          }.`,
        AMOUNT_ABOVE_MAXIMUM: `El préstamo no puede superar ${'maximumLoanAmount' in created ? created.maximumLoanAmount : 0
          }.`,
        FIRST_PAYMENT_BEFORE_DISBURSEMENT:
          `La primera cuota no puede ser anterior a la fecha operativa ${'operationalDate' in created ? created.operationalDate : ''}.`
      };
      const errorCode = created.error as keyof typeof messages;
      const notFound = [
        'CLIENT_NOT_FOUND', 'PRODUCT_NOT_FOUND'
      ].includes(errorCode);
      const isBusinessValidation = [
        'CLIENT_REQUIREMENTS', 'PRODUCT_INACTIVE',
        'PRODUCT_AMOUNT', 'PRODUCT_INSTALLMENTS', 'PRODUCT_FREQUENCY',
        'RATE_REASON_REQUIRED',
        'AMOUNT_BELOW_MINIMUM', 'AMOUNT_ABOVE_MAXIMUM',
        'FIRST_PAYMENT_BEFORE_DISBURSEMENT'
      ].includes(errorCode);
      res.status(notFound ? 404 : isBusinessValidation ? 422 : 403).json({
        message: messages[errorCode],
        ...('used' in created && 'limit' in created
          ? {
            trialLoanUsage: {
              used: created.used,
              limit: created.limit,
              remaining: 0
            }
          }
          : {}),
        ...('requirementErrors' in created ? { errors: created.requirementErrors } : {})
      });
      return;
    }
    res.status(201).json(created);
  } catch (error) {
    next(error);
  }
};
