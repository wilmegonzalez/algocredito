import { loanReviewRestrictionSql } from './loan-review-restriction.sql.js';
import { attestLoanGates } from '../business-lending/business-lending.service.js';
import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import { assertSupportedCharges, generateSchedule } from './amortization.service.js';
import { addCalendarPeriod } from '../../shared/date-time.js';
import {
  assignedPortfolioOnly,
  authOf,
  policyFor,
  uuid
} from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { roundMoney } from '../../shared/money.js';
import { disbursementOperationType, recordAccountingEvent } from '../accounting/accounting-ledger.service.js';
import { syncLoanAccounting } from '../accounting/loan-accounting.service.js';
import { disburseCash } from '../cash/cash-disbursement.service.js';
import { loansRepository as repository } from './loans.repository.js';
import {
  loanDisbursementSchema,
  loanReviewSchema,
  loanSchema,
  loanUpdateSchema
} from './loans.schemas.js';
import {
  evaluateLoanReadiness,
  refreshLoanReadiness
} from './loan-readiness.service.js';
import {
  loanApprovalRequirement,
  type TenantPolicyConfig
} from '../../core/policies/tenant-policy.service.js';

const editableStatuses = new Set([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED_PENDING_DOCUMENTS',
  'READY_FOR_DISBURSEMENT'
]);

function disbursementFingerprint(
  tenantId: string,
  loanId: string,
  idempotencyKey: string
): string {
  return createHash('sha256')
    .update(JSON.stringify({ tenantId, loanId, idempotencyKey }))
    .digest('hex');
}

type DisbursementRequest = ReturnType<typeof loanDisbursementSchema.parse>;
type DenominationLine = { denominationId: string; quantity: number };

/** Texto libre normalizado: sin espacios de borde; vacío equivale a ausente. */
function normalizedReason(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Billetes por denominación, sumados y ordenados: el orden o el reparto en líneas no cambian la entrega. */
function denominationKey(lines: ReadonlyArray<DenominationLine>): string {
  const totals = new Map<string, number>();
  for (const line of lines) {
    totals.set(line.denominationId, (totals.get(line.denominationId) ?? 0) + Number(line.quantity));
  }
  return JSON.stringify([...totals].sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * DIS-01: una clave idempotente identifica una operación, no solo un préstamo.
 *
 * El reintento se compara contra los hechos que el desembolso original dejó
 * persistidos —como hace Caja con sus movimientos—, sobre la solicitud ya
 * validada y con sus valores por defecto: quién lo hizo, método, motivo,
 * caja elegida y billetes entregados. La caja solo se compara si el reintento
 * la nombra (omitirla pide la jornada propia, que el servidor resolvió). Un
 * desembolso histórico en efectivo sin billetes registrados no se compara por
 * billetes: no se inventa un hecho que la base no conserva.
 */
function sameDisbursementRequest(
  stored: {
    disbursedBy: string;
    method: string;
    reason: string | null;
    cashSessionId: string | null;
    denominationLines: DenominationLine[];
  },
  request: DisbursementRequest,
  actorId: string
): boolean {
  if (stored.disbursedBy !== actorId) return false;
  if (stored.method !== request.method) return false;
  if (normalizedReason(stored.reason) !== normalizedReason(request.reason)) return false;
  if (request.cashSessionId && request.cashSessionId !== stored.cashSessionId) return false;
  if (
    stored.method === 'CASH'
    && stored.denominationLines.length
    && denominationKey(stored.denominationLines) !== denominationKey(request.denominationLines)
  ) {
    return false;
  }
  return true;
}

export const postLoanReview: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.id);
    const data = loanReviewSchema.parse(req.body);
    const assignedOnly = assignedPortfolioOnly(req);
    const reviewed = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT id, status::text AS status, approved_at, approved_by,
                created_by AS "createdBy",
                principal::float AS principal,
                product_snapshot AS "productSnapshot",
                policy_snapshot AS "policySnapshot",
                policy_version_id AS "policyVersionId",
                terms_revision AS "termsRevision"
         FROM loans
         WHERE tenant_id = $1
           AND id = $2
           AND ($3::boolean = false OR assigned_to = $4)
         FOR UPDATE`,
        [auth.tenantId, loanId, assignedOnly, auth.userId]
      );
      if (!current.rowCount) return { error: 'NOT_FOUND' } as const;
      const row = current.rows[0];
      if (![
        'DRAFT',
        'PENDING_APPROVAL',
        'APPROVED_PENDING_DOCUMENTS',
        'READY_FOR_DISBURSEMENT'
      ].includes(row.status)) {
        return { error: 'INVALID_STATUS', status: row.status } as const;
      }
      if (
        data.action === 'APPROVE'
        && ['APPROVED_PENDING_DOCUMENTS', 'READY_FOR_DISBURSEMENT'].includes(
          row.status
        )
      ) {
        return { error: 'ALREADY_APPROVED', status: row.status } as const;
      }
      /*
       * Segregación de funciones: quien creó la solicitud no la revisa. Es la
       * misma regla de clientes (`canReviewClient`) y workouts: el propietario
       * queda fuera porque su autoaprobación es una política explícita de la
       * empresa (`ownerAutoApproveLoans`). Se comprueba antes de registrar
       * ninguna decisión, así que un intento rechazado no deja rastro en
       * `loan_approval_decisions`.
       */
      if (auth.isTenantOwner !== true && row.createdBy === auth.userId) {
        return { error: 'SELF_REVIEW_FORBIDDEN', status: row.status } as const;
      }
      /*
       * La misma regla para quien cambió condiciones materiales en el ciclo
       * vigente: no aprueba lo que él mismo modificó, aunque no lo haya
       * creado y aunque su rol combine editar y aprobar. Si falta constancia
       * de quién editó alguna revisión, no se puede descartar: solo el
       * propietario aprueba. Rechazar sigue permitido. La evidencia está en
       * `loan_term_edits`, no en la bitácora, que se purga.
       */
      if (data.action === 'APPROVE') {
        const restriction = await client.query<{ restriction: string | null }>(
          `SELECT ${loanReviewRestrictionSql('loan', '$3', '$4')} AS restriction
             FROM loans loan WHERE loan.tenant_id = $1 AND loan.id = $2`,
          [auth.tenantId, loanId, auth.userId, auth.isTenantOwner === true]
        );
        const reason = restriction.rows[0]?.restriction;
        if (reason === 'MATERIAL_EDITOR') {
          return { error: 'EDITOR_REVIEW_FORBIDDEN', status: row.status } as const;
        }
        if (reason === 'EVIDENCE_INCOMPLETE') {
          return { error: 'REVIEW_EVIDENCE_INCOMPLETE', status: row.status } as const;
        }
      }
      const requirement = loanApprovalRequirement({
        policy: row.policySnapshot as TenantPolicyConfig,
        productApprovalRules: row.productSnapshot?.approvalRules,
        principal: Number(row.principal)
      });
      const decision = await client.query(
        `INSERT INTO loan_approval_decisions (
           tenant_id, loan_id, terms_revision, policy_version_id,
           decision, approver_user_id, approver_role_code, approver_is_tenant_owner, reason
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (
           tenant_id, loan_id, terms_revision, approver_user_id
         ) DO NOTHING
         RETURNING id`,
        [
          auth.tenantId,
          loanId,
          row.termsRevision,
          row.policyVersionId,
          data.action,
          auth.userId,
          auth.roleCode,
          auth.isTenantOwner === true,
          data.reason
        ]
      );
      if (!decision.rowCount) {
        return { error: 'DUPLICATE_DECISION', status: row.status } as const;
      }
      if (data.action === 'REJECT') {
        await client.query(
          `UPDATE loans
           SET status = 'REJECTED',
               status_reason = $3,
               approved_at = NULL,
               approved_by = NULL,
               approval_reason = NULL
           WHERE tenant_id = $1 AND id = $2`,
          [auth.tenantId, loanId, data.reason]
        );
        await client.query(
          `UPDATE loan_contracts
           SET status = 'SUPERSEDED',
               superseded_at = CURRENT_TIMESTAMP
           WHERE tenant_id = $1
             AND loan_id = $2
             AND status IN ('GENERATED', 'SIGNED')`,
          [auth.tenantId, loanId]
        );
        await audit(
          client,
          auth.tenantId,
          auth.userId,
          'LOAN_REJECTED',
          'loan',
          loanId,
          {
            previousStatus: row.status,
            newStatus: 'REJECTED',
            reason: data.reason
          }
        );
        return { id: loanId, status: 'REJECTED', reason: data.reason };
      }
      const approvals = await client.query(
        `SELECT COUNT(*)::int AS count,
                COALESCE(
                  bool_or(approver_is_tenant_owner),
                  false
                ) AS "hasOwnerApproval"
         FROM loan_approval_decisions
         WHERE tenant_id = $1
           AND loan_id = $2
           AND terms_revision = $3
           AND decision = 'APPROVE'`,
        [auth.tenantId, loanId, row.termsRevision]
      );
      const approvalCount = Number(approvals.rows[0]?.count ?? 0);
      const hasOwnerApproval = Boolean(
        approvals.rows[0]?.hasOwnerApproval
      );
      const approvalsComplete = (
        approvalCount >= requirement.minimumApprovals
        && (
          !requirement.ownerApprovalRequired
          || hasOwnerApproval
        )
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOAN_APPROVAL_RECORDED',
        'loan',
        loanId,
        {
          termsRevision: row.termsRevision,
          approvalCount,
          minimumApprovals: requirement.minimumApprovals,
          ownerApprovalRequired: requirement.ownerApprovalRequired,
          hasOwnerApproval,
          completed: approvalsComplete,
          reason: data.reason
        }
      );
      if (!approvalsComplete) {
        return {
          id: loanId,
          status: 'PENDING_APPROVAL',
          approvalProgress: {
            approvals: approvalCount,
            required: requirement.minimumApprovals,
            ownerApprovalRequired: requirement.ownerApprovalRequired,
            hasOwnerApproval
          }
        };
      }
      await client.query(
        `UPDATE loans
         SET status = 'APPROVED_PENDING_DOCUMENTS',
             approved_at = CURRENT_TIMESTAMP,
             approved_by = $3,
             approval_reason = $4,
             status_reason = 'Crédito aprobado; validando documentos.'
         WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, loanId, auth.userId, data.reason]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOAN_APPROVED',
        'loan',
        loanId,
        {
          previousStatus: row.status,
          newStatus: 'APPROVED_PENDING_DOCUMENTS',
          reason: data.reason,
          approvalCount,
          minimumApprovals: requirement.minimumApprovals,
          ownerApprovalRequired: requirement.ownerApprovalRequired
        }
      );
      const readiness = await refreshLoanReadiness(
        client,
        auth.tenantId,
        loanId,
        auth.userId
      );
      const updated = await client.query(
        `SELECT id, status::text AS status,
                approved_at AS "approvedAt",
                approved_by AS "approvedBy"
         FROM loans WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, loanId]
      );
      return { ...updated.rows[0], readiness };
    });
    if ('error' in reviewed) {
      const messages = {
        NOT_FOUND: 'Préstamo no encontrado.',
        INVALID_STATUS:
          `No se puede revisar un préstamo en estado ${reviewed.status}.`,
        ALREADY_APPROVED: 'El préstamo ya completó su aprobación.',
        DUPLICATE_DECISION:
          'Este usuario ya registró una decisión para esta revisión.',
        SELF_REVIEW_FORBIDDEN:
          'No puedes revisar un préstamo que tú mismo creaste. Debe hacerlo otra persona con permiso de aprobación.',
        EDITOR_REVIEW_FORBIDDEN:
          'No puedes aprobar este préstamo porque modificaste sus condiciones. Debe hacerlo otra persona con permiso de aprobación.',
        REVIEW_EVIDENCE_INCOMPLETE:
          'No consta quién modificó las condiciones de este préstamo. Debe aprobarlo el propietario.'
      };
      const forbiddenCodes: Record<string, string> = {
        SELF_REVIEW_FORBIDDEN: 'LOAN_SELF_REVIEW_FORBIDDEN',
        EDITOR_REVIEW_FORBIDDEN: 'LOAN_EDITOR_REVIEW_FORBIDDEN',
        REVIEW_EVIDENCE_INCOMPLETE: 'LOAN_REVIEW_EVIDENCE_INCOMPLETE'
      };
      res.status(
        reviewed.error === 'NOT_FOUND' ? 404
          : forbiddenCodes[reviewed.error] ? 403 : 409
      ).json({
        code: forbiddenCodes[reviewed.error],
        message: messages[reviewed.error as keyof typeof messages]
      });
      return;
    }
    res.json(reviewed);
  } catch (error) {
    next(error);
  }
};

export const patchLoan: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const assignedOnly = assignedPortfolioOnly(req);
    const loanId = uuid.parse(req.params.id);
    const patch = loanUpdateSchema.parse(req.body);
    const updated = await repository.withTenant(auth.tenantId, async (client) => {
      const currentResult = await client.query(
        `SELECT id, product_id, product_snapshot, calculation_method,
                client_id, principal::float,
                annual_interest_rate::float AS annual_interest_rate,
                installment_count, frequency,
                planned_first_payment_date::text AS planned_first_payment_date,
                purpose, guarantees, charges, status::text AS status,
                terms_revision, currency, assigned_to
         FROM loans
         WHERE tenant_id = $1
           AND id = $2
           AND ($3::boolean = false OR assigned_to = $4)
         FOR UPDATE`,
        [auth.tenantId, loanId, assignedOnly, auth.userId]
      );
      if (!currentResult.rowCount) return { error: 'NOT_FOUND' } as const;
      const current = currentResult.rows[0];
      if (!editableStatuses.has(current.status)) {
        return { error: 'LOCKED', status: current.status } as const;
      }
      const selectedProductId = patch.productId ?? current.product_id;
      if (!selectedProductId) return { error: 'PRODUCT' } as const;
      let product = current.product_snapshot as Record<string, unknown>;
      if (selectedProductId !== current.product_id) {
        const productResult = await client.query(
          `SELECT id, name, description, version,
                  minimum_amount::float AS "minimumAmount",
                  maximum_amount::float AS "maximumAmount",
                  annual_interest_rate::float AS "annualInterestRate",
                  calculation_method AS "calculationMethod",
                  minimum_installments AS "minimumInstallments",
                  maximum_installments AS "maximumInstallments",
                  allowed_frequencies AS "allowedFrequencies",
                  grace_period_days AS "gracePeriodDays",
                  late_fee_percent::float AS "lateFeePercent",
                  fixed_penalty::float AS "fixedPenalty", charges,
                  required_guarantees AS "requiredGuarantees",
                  required_documents AS "requiredDocuments",
                  approval_rules AS "approvalRules"
           FROM loan_products
           WHERE tenant_id=$1 AND id=$2 AND is_active=true
           FOR SHARE`,
          [auth.tenantId, selectedProductId]
        );
        if (!productResult.rowCount) return { error: 'PRODUCT' } as const;
        product = {
          ...productResult.rows[0],
          capturedAt: new Date().toISOString()
        };
      }
      const merged = loanSchema.parse({
        productId: selectedProductId,
        clientId: patch.clientId ?? current.client_id,
        principal: patch.principal ?? current.principal,
        annualInterestRate: Number(
          product.annualInterestRate ?? current.annual_interest_rate
        ),
        installmentCount: patch.installmentCount ?? current.installment_count,
        frequency: patch.frequency ?? current.frequency,
        firstPaymentDate:
          patch.firstPaymentDate ?? current.planned_first_payment_date,
        purpose: patch.purpose !== undefined ? patch.purpose : current.purpose,
        guarantees: patch.guarantees ?? current.guarantees,
        charges: (
          Array.isArray(product.charges)
            ? (product.charges as Array<{
                name: string;
                kind: 'FIXED' | 'PERCENT';
                value: number;
                category?: string;
              }>).map((charge) => ({
                description: charge.name,
                category: charge.category ?? 'OTHER',
                amount: roundMoney(
                  charge.kind === 'PERCENT'
                    ? Number(patch.principal ?? current.principal)
                      * Number(charge.value) / 100
                    : Number(charge.value)
                )
              }))
            : current.charges
        )
      });
      const policy = await policyFor(client, auth.tenantId);
      if (
        merged.principal < Number(product.minimumAmount ?? policy.minimumLoanAmount)
        || merged.principal > Number(product.maximumAmount ?? policy.maximumLoanAmount)
      ) {
        return { error: 'AMOUNT_POLICY' } as const;
      }
      if (
        merged.installmentCount < Number(product.minimumInstallments ?? 1)
        || merged.installmentCount > Number(product.maximumInstallments ?? 520)
      ) {
        return { error: 'INSTALLMENT_POLICY' } as const;
      }
      if (
        !Array.isArray(product.allowedFrequencies)
        || !product.allowedFrequencies.includes(merged.frequency)
      ) {
        return { error: 'FREQUENCY_POLICY' } as const;
      }
      const customer = await client.query(
        `SELECT id, assigned_to
         FROM clients
         WHERE tenant_id = $1
           AND id = $2
           AND status = 'ACTIVE'
           AND approval_status = 'APPROVED'
           AND ($3::boolean = false OR assigned_to = $4)`,
        [auth.tenantId, merged.clientId, assignedOnly, auth.userId]
      );
      if (!customer.rowCount) return { error: 'CLIENT' } as const;
      // El préstamo conserva su propio responsable. Solo hereda el del
      // cliente cuando todavía no tiene ninguno o cuando se le cambió de
      // cliente: editar las condiciones de un préstamo no es motivo para
      // devolvérselo a otro oficial.
      const clientChanged = merged.clientId !== current.client_id;
      const responsibleOfficerId = clientChanged || !current.assigned_to
        ? customer.rows[0].assigned_to
        : current.assigned_to;
      const schedule = generateSchedule({
        principal: merged.principal,
        annualRate: merged.annualInterestRate,
        installments: merged.installmentCount,
        frequency: merged.frequency,
        firstPaymentDate: merged.firstPaymentDate,
        calculationMethod: (
          product.calculationMethod ?? current.calculation_method
        ) as 'FRENCH_AMORTIZATION' | 'FLAT_INTEREST',
        chargesAmount: roundMoney(
          merged.charges.reduce((sum, charge) => sum + charge.amount, 0)
        )
      });
      const totalInterest = schedule.reduce(
        (sum, installment) => sum + installment.interestAmount,
        0
      );
      const totalPayable = schedule.reduce(
        (sum, installment) => sum + installment.totalAmount,
        0
      );
      const sensitiveChanged = [
        current.product_id !== selectedProductId,
        current.client_id !== merged.clientId,
        Number(current.principal) !== merged.principal,
        Number(current.annual_interest_rate) !== merged.annualInterestRate,
        Number(current.installment_count) !== merged.installmentCount,
        current.frequency !== merged.frequency,
        current.planned_first_payment_date !== merged.firstPaymentDate,
        current.purpose !== merged.purpose,
        JSON.stringify(current.guarantees) !== JSON.stringify(merged.guarantees),
        JSON.stringify(current.charges) !== JSON.stringify(merged.charges)
      ].some(Boolean);
      const nextStatus = sensitiveChanged && [
        'APPROVED_PENDING_DOCUMENTS',
        'READY_FOR_DISBURSEMENT'
      ].includes(current.status)
        ? 'PENDING_APPROVAL'
        : current.status;
      await client.query(
        `UPDATE loans
         SET product_id = $3,
             product_snapshot = $4::jsonb,
             calculation_method = $5,
             client_id = $6,
             principal = $7,
             annual_interest_rate = $8,
             installment_count = $9,
             frequency = $10,
             planned_first_payment_date = $11,
             total_interest = $12,
             total_payable = $13,
             purpose = $14,
             guarantees = $15::jsonb,
             charges = $16::jsonb,
             assigned_to = $17,
             terms_revision = terms_revision + 1,
             status = $18::loan_status,
             approved_at = CASE WHEN $19 THEN NULL ELSE approved_at END,
             approved_by = CASE WHEN $19 THEN NULL ELSE approved_by END,
             approval_reason = CASE WHEN $19 THEN NULL ELSE approval_reason END,
             status_reason = CASE
               WHEN $19 THEN 'Términos modificados; requiere nueva aprobación.'
               ELSE status_reason
             END
         WHERE tenant_id = $1 AND id = $2`,
        [
          auth.tenantId,
          loanId,
          selectedProductId,
          JSON.stringify(product),
          product.calculationMethod ?? current.calculation_method,
          merged.clientId,
          merged.principal,
          merged.annualInterestRate,
          merged.installmentCount,
          merged.frequency,
          merged.firstPaymentDate,
          totalInterest,
          totalPayable,
          merged.purpose,
          JSON.stringify(merged.guarantees),
          JSON.stringify(merged.charges),
          responsibleOfficerId,
          nextStatus,
          sensitiveChanged && nextStatus === 'PENDING_APPROVAL'
        ]
      );
      if (sensitiveChanged) {
        await client.query(
          `UPDATE loan_contracts
           SET status = 'SUPERSEDED',
               superseded_at = CURRENT_TIMESTAMP
           WHERE tenant_id = $1
             AND loan_id = $2
             AND status IN ('GENERATED', 'SIGNED')`,
          [auth.tenantId, loanId]
        );
      }
      // Quién produjo esta revisión y si cambió condiciones materiales: la
      // evidencia de segregación vive aquí, en la misma transacción, y no en
      // la bitácora, que se purga. Invalida una aprobación completa solo si
      // el préstamo ya estaba aprobado.
      await client.query(
        `INSERT INTO loan_term_edits
           (tenant_id, loan_id, terms_revision, edited_by, material, invalidated_approval)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          auth.tenantId, loanId, Number(current.terms_revision) + 1, auth.userId,
          sensitiveChanged,
          sensitiveChanged && ['APPROVED_PENDING_DOCUMENTS', 'READY_FOR_DISBURSEMENT'].includes(current.status)
        ]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'LOAN_UPDATED',
        'loan',
        loanId,
        {
          reason: patch.reason,
          previous: current,
          next: {
            ...merged,
            totalInterest,
            totalPayable,
            status: nextStatus,
            termsRevision: Number(current.terms_revision) + 1
          },
          approvalInvalidated:
            sensitiveChanged && nextStatus === 'PENDING_APPROVAL',
          // Si la edición cambió condiciones materiales (la autoridad para
          // aprobar es `loan_term_edits`; esto es la huella en la bitácora).
          sensitiveChanged
        }
      );
      return {
        id: loanId,
        status: nextStatus,
        termsRevision: Number(current.terms_revision) + 1,
        approvalInvalidated:
          sensitiveChanged && nextStatus === 'PENDING_APPROVAL'
      };
    });
    if ('error' in updated) {
      const status = updated.error === 'NOT_FOUND' ? 404 : 409;
      const messages = {
        NOT_FOUND: 'Préstamo no encontrado.',
        LOCKED:
          'Los términos de un préstamo desembolsado no pueden modificarse directamente. Usa reestructuración, refinanciamiento o adenda.',
        PRODUCT: 'Selecciona un producto activo perteneciente a esta empresa.',
        AMOUNT_POLICY: 'El monto no cumple los límites definidos por la empresa.',
        INSTALLMENT_POLICY: 'La cantidad de cuotas no cumple los límites del producto.',
        FREQUENCY_POLICY: 'La frecuencia no está permitida por el producto.',
        CLIENT: 'El cliente no existe, no está aprobado o está inactivo.'
      };
      res.status(status).json({
        message: messages[updated.error as keyof typeof messages]
      });
      return;
    }
    res.json(updated);
  } catch (error) {
    next(error);
  }
};

export const postLoanDisbursement: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.id);
    const data = loanDisbursementSchema.parse(req.body);
    const assignedOnly = assignedPortfolioOnly(req);
    if (data.expectedLoanId && data.expectedLoanId !== loanId) {
      res.status(400).json({ message: 'El préstamo esperado no coincide con la ruta.' });
      return;
    }
    const idempotencyKey = uuid.parse(req.get('Idempotency-Key'));
    const requestHash = disbursementFingerprint(
      auth.tenantId,
      loanId,
      idempotencyKey
    );
    const disbursement = await repository.withTenant(
      auth.tenantId,
      async (client) => {
        await client.query(
          `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
          [`loan-disbursement:${auth.tenantId}:${idempotencyKey}`]
        );
        const replay = await client.query(
          `SELECT disbursement.id,
                  disbursement.loan_id AS "loanId",
                  disbursement.request_hash AS "requestHash",
                  disbursement.operational_date::text AS "operationalDate",
                  disbursement.disbursed_at AS "disbursedAt",
                  loan.status::text AS status,
                  disbursement.disbursed_by AS "disbursedBy",
                  disbursement.method,
                  disbursement.metadata->>'reason' AS reason,
                  disbursement.cash_session_id AS "cashSessionId",
                  COALESCE((
                    SELECT jsonb_agg(jsonb_build_object(
                      'denominationId', line.denomination_id,
                      'quantity', line.quantity
                    ))
                    FROM cash_denomination_movements line
                    WHERE line.tenant_id = disbursement.tenant_id
                      AND line.source_type = 'LOAN_DISBURSEMENT'
                      AND line.source_id = disbursement.id
                      AND line.direction = 'OUT'
                  ), '[]'::jsonb) AS "denominationLines"
           FROM loan_disbursements disbursement
           JOIN loans loan
             ON loan.tenant_id = disbursement.tenant_id
            AND loan.id = disbursement.loan_id
           WHERE disbursement.tenant_id = $1
             AND disbursement.idempotency_key = $2
             AND ($3::boolean = false OR loan.assigned_to = $4)`,
          [auth.tenantId, idempotencyKey, assignedOnly, auth.userId]
        );
        if (replay.rowCount) {
          const {
            disbursedBy, method, reason, cashSessionId, denominationLines,
            ...previous
          } = replay.rows[0];
          if (
            previous.loanId !== loanId
            || previous.requestHash !== requestHash
            || !sameDisbursementRequest(
              { disbursedBy, method, reason, cashSessionId, denominationLines },
              data,
              auth.userId
            )
          ) {
            return { error: 'IDEMPOTENCY_CONFLICT' } as const;
          }
          return { ...previous, idempotentReplay: true };
        }
        const loanResult = await client.query(
          `SELECT loan.id, loan.status::text AS status,
                  loan.principal::float,
                  loan.principal::text AS "principalText",
                  loan.annual_interest_rate::float AS "annualInterestRate",
                  loan.installment_count AS "installmentCount",
                  loan.frequency, loan.calculation_method AS "calculationMethod",
                  loan.charges, loan.currency,
                  loan.origin_branch_id AS "branchId",
                  loan.client_id AS "clientId", loan.product_id AS "productId",
                  customer.party_type AS "partyType",
                  loan.planned_first_payment_date::text
                    AS "plannedFirstPaymentDate",
                  organization.timezone,
                  (CURRENT_TIMESTAMP AT TIME ZONE organization.timezone)::date::text
                    AS "operationalDate"
           FROM loans loan
           JOIN organizations organization ON organization.id = loan.tenant_id
           JOIN clients customer ON customer.tenant_id = loan.tenant_id AND customer.id = loan.client_id
           WHERE loan.tenant_id = $1
             AND loan.id = $2
             AND ($3::boolean = false OR loan.assigned_to = $4)
           FOR UPDATE OF loan`,
          [auth.tenantId, loanId, assignedOnly, auth.userId]
        );
        if (!loanResult.rowCount) return { error: 'NOT_FOUND' } as const;
        const loan = loanResult.rows[0];
        if (loan.status !== 'READY_FOR_DISBURSEMENT') {
          const readiness = await evaluateLoanReadiness(
            client,
            auth.tenantId,
            loanId
          );
          return {
            error: 'NOT_READY',
            status: loan.status,
            missingRequirements: readiness?.missingRequirements ?? []
          } as const;
        }
        const readiness = await evaluateLoanReadiness(
          client,
          auth.tenantId,
          loanId
        );
        if (!readiness?.ready) {
          return {
            error: 'NOT_READY',
            status: loan.status,
            missingRequirements: readiness?.missingRequirements ?? []
          } as const;
        }
        // K4-B (FC-2): una empresa revalida KYB, poderes, firmas y límites aquí, con el préstamo ya
        // bloqueado; la base rechaza el desembolso sin esta constancia de la misma transacción.
        if (loan.partyType === 'COMPANY') {
          await attestLoanGates(client, req, {
            loanId, clientId: loan.clientId, productId: loan.productId, principal: loan.principalText,
            currency: loan.currency, installmentCount: loan.installmentCount, frequency: loan.frequency
          }, 'DISBURSEMENT');
        }
        const existingSchedule = await client.query(
          `SELECT COUNT(*)::int AS count
           FROM installments
           WHERE tenant_id = $1 AND loan_id = $2 AND is_active = true`,
          [auth.tenantId, loanId]
        );
        if (Number(existingSchedule.rows[0].count) > 0) {
          return { error: 'SCHEDULE_EXISTS' } as const;
        }
        const firstPaymentDate =
          loan.plannedFirstPaymentDate >= loan.operationalDate
            ? loan.plannedFirstPaymentDate
            : addCalendarPeriod(loan.operationalDate, loan.frequency);
        assertSupportedCharges(loan.charges);
        const schedule = generateSchedule({
          principal: loan.principal,
          annualRate: loan.annualInterestRate,
          installments: loan.installmentCount,
          frequency: loan.frequency,
          firstPaymentDate,
          calculationMethod: loan.calculationMethod,
          chargesAmount: roundMoney(
            (loan.charges as Array<{ amount: number }>).reduce(
              (sum, charge) => sum + Number(charge.amount), 0
            )
          )
        });
        for (const installment of schedule) {
          await client.query(
            `INSERT INTO installments (
               tenant_id, loan_id, installment_number, due_date,
               principal_amount, interest_amount, total_amount, balance_after
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              auth.tenantId,
              loanId,
              installment.installmentNumber,
              installment.dueDate,
              installment.principalAmount,
              installment.interestAmount,
              installment.totalAmount,
              installment.balanceAfter
            ]
          );
        }
        const inserted = await client.query(
          `INSERT INTO loan_disbursements (
             tenant_id, loan_id, idempotency_key, request_hash,
             operational_date, disbursed_by, metadata,
             method, amount, currency, branch_id
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
           RETURNING id, loan_id AS "loanId",
                     operational_date::text AS "operationalDate",
                     disbursed_at AS "disbursedAt"`,
          [
            auth.tenantId,
            loanId,
            idempotencyKey,
            requestHash,
            loan.operationalDate,
            auth.userId,
            JSON.stringify({ reason: data.reason ?? null }),
            data.method,
            loan.principalText,
            loan.currency,
            loan.branchId
          ]
        );
        /*
         * El efectivo sale ahora, en esta misma transacción.
         *
         * Si la caja no tiene el dinero, no está abierta, no es de esta
         * sucursal o el desglose no cuadra, esto lanza y se deshace todo:
         * el cuadro de cuotas, el desembolso y el préstamo vuelven a como
         * estaban. Un préstamo no puede quedar DISBURSED por un dinero que
         * nadie entregó.
         */
        if (data.method === 'CASH') {
          const salida = await disburseCash(client, {
            tenantId: auth.tenantId,
            actorId: auth.userId,
            loanId,
            disbursementId: inserted.rows[0].id,
            branchId: loan.branchId,
            currency: loan.currency,
            amount: loan.principalText,
            operationalDate: loan.operationalDate,
            cashSessionId: data.cashSessionId ?? null,
            denominationLines: data.denominationLines
          });
          await client.query(
            `UPDATE loan_disbursements
                SET cash_session_id = $3, cash_register_id = $4,
                    cash_movement_id = $5
              WHERE tenant_id = $1 AND id = $2`,
            [
              auth.tenantId, inserted.rows[0].id, salida.cashSessionId,
              salida.cashRegisterId, salida.cashMovementId
            ]
          );
        }
        await client.query(
          `UPDATE loans
           SET status = 'DISBURSED',
               disbursement_date = $3,
               interest_rate_effective_from = $3,
               disbursed_at = $4,
               disbursed_by = $5,
               first_payment_date = $6,
               status_reason = $7
           WHERE tenant_id = $1 AND id = $2`,
          [
            auth.tenantId,
            loanId,
            loan.operationalDate,
            inserted.rows[0].disbursedAt,
            auth.userId,
            firstPaymentDate,
            data.reason ?? 'Desembolso confirmado.'
          ]
        );
        // El método decide la cuenta de salida: un desembolso en billetes
        // acredita la caja de la que salieron, no el banco.
        await recordAccountingEvent(client, {
          tenantId: auth.tenantId,
          operationType: disbursementOperationType(data.method),
          sourceType: 'loan_disbursement',
          sourceId: inserted.rows[0].id,
          branchId: loan.branchId,
          currency: loan.currency,
          amount: loan.principalText,
          operationalDate: loan.operationalDate,
          description: `Desembolso del préstamo ${loanId}.`,
          actorId: auth.userId
        });
        // 140: los cargos del préstamo se reconocen al desembolsar.
        await syncLoanAccounting(client, {
          tenantId: auth.tenantId,
          loanId,
          actorId: auth.userId,
          trigger: 'DISBURSEMENT',
          runKey: `disbursement:${inserted.rows[0].id}`,
          operationalDate: loan.operationalDate
        });
        await audit(
          client,
          auth.tenantId,
          auth.userId,
          'LOAN_DISBURSED',
          'loan',
          loanId,
          {
            previousStatus: 'READY_FOR_DISBURSEMENT',
            newStatus: 'DISBURSED',
            operationalDate: loan.operationalDate,
            technicalDisbursedAt: inserted.rows[0].disbursedAt,
            firstPaymentDate,
            idempotencyKey,
            reason: data.reason ?? null
          }
        );
        return {
          ...inserted.rows[0],
          status: 'DISBURSED',
          firstPaymentDate,
          idempotentReplay: false
        };
      }
    );
    if ('error' in disbursement) {
      const messages = {
        NOT_FOUND: 'Préstamo no encontrado.',
        NOT_READY: 'El préstamo todavía no cumple los requisitos de desembolso.',
        SCHEDULE_EXISTS:
          'El préstamo ya tiene un cronograma; requiere revisión antes de desembolsar.',
        IDEMPOTENCY_CONFLICT:
          'La clave idempotente ya fue utilizada para otra solicitud.'
      };
      res.status(disbursement.error === 'NOT_FOUND' ? 404 : 409).json({
        code: disbursement.error,
        message: messages[disbursement.error as keyof typeof messages],
        ...('missingRequirements' in disbursement
          ? { missingRequirements: disbursement.missingRequirements }
          : {})
      });
      return;
    }
    res.status(disbursement.idempotentReplay ? 200 : 201).json(disbursement);
  } catch (error) {
    next(error);
  }
};
