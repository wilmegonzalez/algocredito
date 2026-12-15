import type { RequestHandler } from 'express';
import { createHash } from 'node:crypto';
import { assertSupportedCharges, generateSchedule } from '../loans/amortization.service.js';
import {
  assignedPortfolioOnly,
  authOf,
  policyFor,
  uuid
} from '../../shared/http/request-helpers.js';
import { audit, referenceNumber } from '../../shared/utils.js';
import { createTextPdf } from '../../shared/simple-pdf.js';
import { createModernPdf } from '../../shared/modern-pdf.js';
import { roundMoney } from '../../shared/money.js';
import { config } from '../../core/config/environment.js';
import { nextLoanNumber } from '../loans/loan-number.js';
import { workoutsRepository as repository } from './workouts.repository.js';
import {
  workoutApplySchema,
  workoutRequestSchema,
  workoutReviewSchema
} from './workouts.schemas.js';
import { isLiveLoanStatus } from '../../shared/loan-status.js';
import { minorToMoneyNumber, minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { loanBalanceSql } from '../loans/loan-balance.sql.js';
import { recordAllocatedAccountingEvent } from '../accounting/accounting-ledger.service.js';
import {
  isChargedOff,
  syncLoanAccounting,
  workoutAccountingComponents
} from '../accounting/loan-accounting.service.js';
import { clientNameSql } from '../../shared/client-display-name.js';

const sourceLoanQuery = `
  SELECT loan.id, loan.client_id, loan.product_id, loan.product_snapshot,
         loan.calculation_method, loan.loan_number, loan.currency,
         loan.principal::float, loan.annual_interest_rate::float,
         loan.installment_count, loan.frequency,
         loan.total_interest::float, loan.total_payable::float,
         loan.purpose, loan.guarantees, loan.charges,
         loan.assigned_to, loan.status::text AS status,
         loan.disbursement_date::text,
         ${loanBalanceSql('loan')}::float AS outstanding
  FROM loans loan`;

export const getLoanWorkouts: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const assignedOnly = assignedPortfolioOnly(req);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const loan = await client.query(
        `SELECT id FROM loans
         WHERE tenant_id=$1 AND id=$2
           AND ($3::boolean=false OR assigned_to=$4)`,
        [auth.tenantId, loanId, assignedOnly, auth.userId]
      );
      if (!loan.rowCount) return null;
      const workouts = await client.query(
        `SELECT workout.id, workout.workout_type AS "workoutType",
                workout.status, workout.reason,
                workout.previous_snapshot AS "previousSnapshot",
                workout.proposed_snapshot AS "proposedSnapshot",
                workout.proposed_schedule AS "proposedSchedule",
                workout.signed_document_id AS "signedDocumentId",
                workout.document_number AS "documentNumber",
                workout.document_version AS "documentVersion",
                workout.document_sha256 AS "documentSha256",
                workout.document_generated_at AS "documentGeneratedAt",
                workout.resulting_loan_id AS "resultingLoanId",
                requester.name AS "requestedBy",
                workout.requested_by AS "requestedById",
                workout.requested_at AS "requestedAt",
                reviewer.name AS "reviewedBy",
                workout.reviewed_at AS "reviewedAt",
                workout.review_reason AS "reviewReason",
                workout.applied_at AS "appliedAt"
         FROM loan_workouts workout
         JOIN users requester ON requester.id=workout.requested_by
         LEFT JOIN users reviewer ON reviewer.id=workout.reviewed_by
         WHERE workout.tenant_id=$1 AND workout.source_loan_id=$2
         ORDER BY workout.requested_at DESC`,
        [auth.tenantId, loanId]
      );
      return workouts.rows;
    });
    if (!result) {
      res.status(404).json({ message: 'Préstamo no encontrado.' });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

function workoutDocumentPdf(snapshot: Record<string, any>): Buffer {
  const schedule = Array.isArray(snapshot.proposedSchedule)
    ? snapshot.proposedSchedule
    : [];
  const title = `${config.APP_DISPLAY_NAME.toUpperCase()} - ${snapshot.documentType} ${snapshot.documentNumber}`;
  const lines = [
    `Version: ${snapshot.documentVersion}`,
    `Generado: ${snapshot.generatedAt}`,
    `Empresa: ${snapshot.companyName}`,
    `Cliente: ${snapshot.clientName}`,
    `Prestamo original: ${snapshot.sourceLoanNumber}`,
    `Tipo: ${snapshot.workoutType}`,
    `Motivo: ${snapshot.reason}`,
    '',
    'CONDICIONES PROPUESTAS',
    JSON.stringify(snapshot.proposedTerms),
    '',
    'NUEVO CRONOGRAMA',
    ...schedule.map((item: Record<string, any>) =>
      `Cuota ${item.installmentNumber}: ${item.dueDate}; `
      + `capital ${item.principalAmount}; interes ${item.interestAmount}; `
      + `total ${item.totalAmount}; saldo ${item.balanceAfter}.`
    )
  ];
  // Los documentos ya emitidos conservan la composición ligada a su hash.
  return snapshot.pdfLayoutVersion === 2
    ? createModernPdf(title, lines, String(snapshot.companyName ?? 'AlgoCrédito'))
    : createTextPdf(title, lines);
}

export const postWorkoutDocument: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const workoutId = uuid.parse(req.params.id);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT workout.id, workout.source_loan_id AS "sourceLoanId",
                workout.workout_type AS "workoutType", workout.status,
                workout.reason, workout.proposed_snapshot AS "proposedTerms",
                workout.proposed_schedule AS "proposedSchedule",
                workout.document_number AS "documentNumber",
                workout.document_version AS "documentVersion",
                workout.document_sha256 AS "documentSha256",
                workout.document_generated_at AS "documentGeneratedAt",
                loan.loan_number AS "sourceLoanNumber",
                ${clientNameSql('customer')} AS "clientName",
                organization.name AS "companyName"
         FROM loan_workouts workout
         JOIN loans loan
           ON loan.tenant_id=workout.tenant_id
          AND loan.id=workout.source_loan_id
         JOIN clients customer
           ON customer.tenant_id=loan.tenant_id
          AND customer.id=loan.client_id
         JOIN financial_organizations_177 organization ON organization.id=workout.tenant_id
         WHERE workout.tenant_id=$1 AND workout.id=$2
           AND ($3::boolean=false OR loan.assigned_to=$4)
         FOR UPDATE OF workout`,
        [auth.tenantId, workoutId, assignedPortfolioOnly(req), auth.userId]
      );
      if (!current.rowCount) return null;
      const workout = current.rows[0];
      if (workout.documentNumber) return { ...workout, replayed: true };
      if (['REJECTED', 'CANCELED'].includes(workout.status)) {
        return { error: 'STATUS' } as const;
      }
      const documentNumber = referenceNumber(
        workout.workoutType === 'REFINANCING' ? 'REF' : 'ADD'
      );
      const generatedAt = new Date().toISOString();
      const snapshot = {
        documentNumber,
        documentVersion: 1,
        pdfLayoutVersion: 2,
        documentType: workout.workoutType === 'REFINANCING'
          ? 'CONTRATO_DE_REFINANCIAMIENTO'
          : 'ADENDA_DE_REESTRUCTURACION',
        generatedAt,
        companyName: workout.companyName,
        clientName: workout.clientName,
        sourceLoanNumber: workout.sourceLoanNumber,
        workoutType: workout.workoutType,
        reason: workout.reason,
        proposedTerms: workout.proposedTerms,
        proposedSchedule: workout.proposedSchedule
      };
      const updated = await client.query(
        `UPDATE loan_workouts
         SET document_number=$3, document_version=1,
             document_snapshot=$4::jsonb,
             document_generated_at=CURRENT_TIMESTAMP
         WHERE tenant_id=$1 AND id=$2
         RETURNING document_number AS "documentNumber",
                   document_version AS "documentVersion",
                   document_snapshot AS snapshot,
                   document_generated_at AS "documentGeneratedAt"`,
        [auth.tenantId, workoutId, documentNumber, JSON.stringify(snapshot)]
      );
      const sha256 = createHash('sha256')
        .update(workoutDocumentPdf(updated.rows[0].snapshot))
        .digest('hex');
      await client.query(
        `UPDATE loan_workouts
         SET document_sha256=$3
         WHERE tenant_id=$1 AND id=$2`,
        [auth.tenantId, workoutId, sha256]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'LOAN_WORKOUT_DOCUMENT_GENERATED', 'loan', workout.sourceLoanId,
        { workoutId, documentNumber, sha256, snapshot }
      );
      return {
        documentNumber: updated.rows[0].documentNumber,
        documentVersion: updated.rows[0].documentVersion,
        documentSha256: sha256,
        documentGeneratedAt: updated.rows[0].documentGeneratedAt,
        replayed: false
      };
    });
    if (!result) {
      res.status(404).json({ message: 'Operación no encontrada.' });
      return;
    }
    if ('error' in result) {
      res.status(409).json({ message: 'No se genera documento para una operación cerrada.' });
      return;
    }
    res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) {
    next(error);
  }
};

export const getWorkoutDocumentPdf: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const workoutId = uuid.parse(req.params.id);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const stored = await client.query(
        `SELECT workout.document_number AS "documentNumber",
                workout.document_snapshot AS snapshot,
                workout.document_sha256 AS sha256,
                workout.source_loan_id AS "sourceLoanId"
         FROM loan_workouts workout
         JOIN loans loan
           ON loan.tenant_id=workout.tenant_id
          AND loan.id=workout.source_loan_id
         WHERE workout.tenant_id=$1 AND workout.id=$2
           AND ($3::boolean=false OR loan.assigned_to=$4)`,
        [auth.tenantId, workoutId, assignedPortfolioOnly(req), auth.userId]
      );
      if (!stored.rowCount) return null;
      if (!stored.rows[0].snapshot) return { error: 'NOT_GENERATED' } as const;
      const pdf = workoutDocumentPdf(stored.rows[0].snapshot);
      const sha256 = createHash('sha256').update(pdf).digest('hex');
      if (sha256 !== stored.rows[0].sha256) {
        throw new Error('El documento de la operación no pasó verificación de integridad.');
      }
      await audit(
        client, auth.tenantId, auth.userId,
        'LOAN_WORKOUT_DOCUMENT_DOWNLOADED', 'loan',
        stored.rows[0].sourceLoanId,
        { workoutId, documentNumber: stored.rows[0].documentNumber }
      );
      return { ...stored.rows[0], pdf };
    });
    if (!result) {
      res.status(404).json({ message: 'Operación no encontrada.' });
      return;
    }
    if ('error' in result) {
      res.status(409).json({ message: 'Genera primero el documento de la operación.' });
      return;
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${result.documentNumber}.pdf"`
    );
    res.send(result.pdf);
  } catch (error) {
    next(error);
  }
};

export const postLoanWorkout: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const data = workoutRequestSchema.parse(req.body);
    const assignedOnly = assignedPortfolioOnly(req);
    const requestFingerprint = createHash('sha256').update(JSON.stringify([
      loanId, data.workoutType, data.productId ?? null, data.proposedPrincipal,
      data.annualInterestRate, data.installmentCount, data.frequency,
      data.firstPaymentDate, data.capitalizeOverdue, data.gracePeriodDays, data.reason
    ])).digest('hex');
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`,
        [`loan-workout:${auth.tenantId}:${data.idempotencyKey}`]
      );
      const replay = await client.query(
        `SELECT workout.id, workout.status, workout.source_loan_id,
                workout.proposed_snapshot->>'requestFingerprint' AS fingerprint,
                ($3::boolean=false OR loan.assigned_to=$4) AS accessible
           FROM loan_workouts workout
           JOIN loans loan ON loan.tenant_id=workout.tenant_id AND loan.id=workout.source_loan_id
         WHERE workout.tenant_id=$1 AND workout.idempotency_key=$2`,
        [auth.tenantId, data.idempotencyKey, assignedOnly, auth.userId]
      );
      if (replay.rowCount) {
        const previous = replay.rows[0];
        if (!previous.accessible) return { error: 'NOT_FOUND' } as const;
        // Sin huella histórica no se puede afirmar que el contenido coincide.
        if (previous.source_loan_id !== loanId || previous.fingerprint !== requestFingerprint) {
          return { error: 'IDEMPOTENCY_CONFLICT' } as const;
        }
        return { id: previous.id, status: previous.status, replayed: true };
      }
      const sourceResult = await client.query(
        `${sourceLoanQuery}
         WHERE loan.tenant_id=$1 AND loan.id=$2
           AND ($3::boolean=false OR loan.assigned_to=$4)
         FOR UPDATE OF loan`,
        [auth.tenantId, loanId, assignedOnly, auth.userId]
      );
      if (!sourceResult.rowCount) return { error: 'NOT_FOUND' } as const;
      const source = sourceResult.rows[0];
      if (!isLiveLoanStatus(source.status)) {
        return { error: 'STATUS' } as const;
      }
      const active = await client.query(
        `SELECT id FROM loan_workouts
         WHERE tenant_id=$1 AND source_loan_id=$2
           AND status IN (
             'PENDING_APPROVAL','APPROVED_PENDING_DOCUMENTS','READY_TO_APPLY'
           )
         FOR UPDATE`,
        [auth.tenantId, loanId]
      );
      if (active.rowCount) return { error: 'ACTIVE_WORKOUT' } as const;
      let productSnapshot = source.product_snapshot;
      let productId = source.product_id;
      let calculationMethod = source.calculation_method;
      let productChanged = false;
      if (data.productId && data.productId !== source.product_id) {
        const product = await client.query(
          `SELECT id, name, version,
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
          [auth.tenantId, data.productId]
        );
        if (!product.rowCount) return { error: 'PRODUCT' } as const;
        productSnapshot = {
          ...product.rows[0],
          capturedAt: new Date().toISOString()
        };
        productId = product.rows[0].id;
        calculationMethod = product.rows[0].calculationMethod;
        productChanged = true;
      }
      const minimum = Number(productSnapshot.minimumAmount ?? 0);
      const maximum = Number(productSnapshot.maximumAmount ?? 999_999_999);
      const minimumInstallments = Number(productSnapshot.minimumInstallments ?? 1);
      const maximumInstallments = Number(productSnapshot.maximumInstallments ?? 520);
      const allowedFrequencies = (
        productSnapshot.allowedFrequencies
        ?? ['WEEKLY', 'BIWEEKLY', 'MONTHLY']
      ) as string[];
      if (
        data.installmentCount < minimumInstallments
        || data.installmentCount > maximumInstallments
      ) {
        return { error: 'PRODUCT_INSTALLMENTS' } as const;
      }
      if (!allowedFrequencies.includes(data.frequency)) {
        return { error: 'PRODUCT_FREQUENCY' } as const;
      }
      const minimumGraceDays = Number(productSnapshot.gracePeriodDays ?? 0);
      const effectiveGraceDays = Math.max(data.gracePeriodDays, minimumGraceDays);
      const policy = await policyFor(client, auth.tenantId);
      const dateContext = await client.query(
        `SELECT
           (CURRENT_TIMESTAMP AT TIME ZONE $1)::date::text
             AS "operationalDate",
           (
             (CURRENT_TIMESTAMP AT TIME ZONE $1)::date + $2::integer
           )::text AS "minimumFirstPaymentDate"`,
        [policy.timezone, effectiveGraceDays]
      );
      if (data.firstPaymentDate < dateContext.rows[0].minimumFirstPaymentDate) {
        return { error: 'FIRST_PAYMENT_DATE' } as const;
      }
      /*
       * Saldo vivo real del préstamo (122), con la misma autoridad que usan
       * la contabilidad y la conciliación de cartera: capital menos capital
       * cobrado en pagos confirmados (`payment_allocations`), y lo vencido
       * no capital por separado: interés y cargos vencidos no cobrados. Los
       * cargos no se mezclan con el capital; solo se capitalizan si el
       * analista lo pide (`capitalizeOverdue`), y entonces quedan declarados
       * en el hecho contable como capitalización.
       */
      const outstanding = await client.query(
        `WITH cobrado AS (
           SELECT reparto.installment_id,
                  SUM(reparto.principal_amount) AS principal,
                  SUM(reparto.interest_amount) AS interest,
                  SUM(reparto.charges_amount) AS charges
             FROM payment_allocations reparto
             JOIN payments pago ON pago.tenant_id = reparto.tenant_id AND pago.id = reparto.payment_id
            WHERE pago.tenant_id = $1 AND pago.loan_id = $2 AND pago.status = 'CONFIRMED'
            GROUP BY reparto.installment_id
         )
         SELECT
           (loan.principal - COALESCE((SELECT SUM(principal) FROM cobrado), 0))::text AS "principalOutstanding",
           COALESCE((
             SELECT SUM(
               GREATEST(cuota.interest_amount - COALESCE(cobrado.interest, 0), 0)
               + GREATEST(cuota.total_amount - cuota.principal_amount - cuota.interest_amount - COALESCE(cobrado.charges, 0), 0)
             )
             FROM installments cuota
             LEFT JOIN cobrado ON cobrado.installment_id = cuota.id
             WHERE cuota.tenant_id = loan.tenant_id AND cuota.loan_id = loan.id
               AND cuota.is_active = true AND cuota.due_date < $3::date
           ), 0)::text AS "overdueNonPrincipal"
         FROM loans loan
         WHERE loan.tenant_id = $1 AND loan.id = $2`,
        [auth.tenantId, loanId, dateContext.rows[0].operationalDate]
      );
      const principalOutstandingMinor = moneyToMinor(String(outstanding.rows[0].principalOutstanding));
      const overdueNonPrincipalMinor = moneyToMinor(String(outstanding.rows[0].overdueNonPrincipal));
      let proposedPrincipal = data.proposedPrincipal;
      let capitalizedOverdueAmount = 0;
      if (data.capitalizeOverdue) {
        capitalizedOverdueAmount = minorToMoneyNumber(overdueNonPrincipalMinor);
        proposedPrincipal = minorToMoneyNumber(principalOutstandingMinor + overdueNonPrincipalMinor);
      }
      /*
       * Un workout no entrega dinero: el capital nuevo no puede pasar del
       * saldo vivo más lo capitalizado. Por debajo es una condonación de
       * capital, decisión comercial explícita que la contabilidad asienta
       * como tal (WORKOUT_PRINCIPAL_WRITEDOWN); por encima sería inventar
       * cartera.
       */
      const proposedMinor = moneyToMinor(proposedPrincipal);
      const ceilingMinor = principalOutstandingMinor
        + (data.capitalizeOverdue ? overdueNonPrincipalMinor : 0n);
      if (proposedMinor > ceilingMinor) {
        return {
          error: 'PRINCIPAL_EXCEEDS_OUTSTANDING',
          principalOutstanding: minorToMoneyText(principalOutstandingMinor),
          capitalizable: minorToMoneyText(overdueNonPrincipalMinor)
        } as const;
      }
      if (proposedMinor <= 0n) {
        return { error: 'PRINCIPAL_EXCEEDS_OUTSTANDING', principalOutstanding: minorToMoneyText(principalOutstandingMinor), capitalizable: '0.00' } as const;
      }
      if (proposedPrincipal < minimum || proposedPrincipal > maximum) {
        return { error: 'PRODUCT_LIMIT' } as const;
      }
      if (productChanged) assertSupportedCharges(productSnapshot.charges);
      const appliedCharges = productChanged
        // El mismo contrato de cargos que originación/desembolso.
        ? ((productSnapshot.charges ?? []) as Array<{
          name: string;
          kind: 'FIXED' | 'PERCENT';
          value: number;
          category?: string;
        }>).map((charge) => ({
          description: charge.name,
          category: charge.category ?? 'OTHER',
          amount: roundMoney(
            charge.kind === 'PERCENT'
              ? proposedPrincipal * Number(charge.value) / 100
              : Number(charge.value)
          )
        }))
        : [];
      const chargesAmount = roundMoney(
        appliedCharges.reduce((sum, charge) => sum + charge.amount, 0)
      );
      const schedule = generateSchedule({
        principal: proposedPrincipal,
        annualRate: data.annualInterestRate,
        installments: data.installmentCount,
        frequency: data.frequency,
        firstPaymentDate: data.firstPaymentDate,
        calculationMethod,
        chargesAmount
      });
      const proposedSnapshot = {
        requestFingerprint,
        productId,
        productSnapshot,
        calculationMethod,
        principal: proposedPrincipal,
        requestedPrincipal: data.proposedPrincipal,
        annualInterestRate: data.annualInterestRate,
        installmentCount: data.installmentCount,
        frequency: data.frequency,
        firstPaymentDate: data.firstPaymentDate,
        capitalizeOverdue: data.capitalizeOverdue,
        capitalizedOverdueAmount,
        principalOutstandingAtRequest: minorToMoneyText(principalOutstandingMinor),
        principalWritedown: minorToMoneyText(
          ceilingMinor - proposedMinor > 0n ? ceilingMinor - proposedMinor : 0n
        ),
        gracePeriodDays: effectiveGraceDays,
        appliedCharges,
        totalInterest: schedule.reduce((sum, item) => sum + item.interestAmount, 0),
        totalPayable: schedule.reduce((sum, item) => sum + item.totalAmount, 0)
      };
      const inserted = await client.query(
        `INSERT INTO loan_workouts (
           tenant_id, source_loan_id, workout_type, reason,
           previous_snapshot, proposed_snapshot, proposed_schedule,
           requested_by, idempotency_key
         ) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9)
         RETURNING id, status, requested_at AS "requestedAt"`,
        [
          auth.tenantId, loanId, data.workoutType, data.reason,
          JSON.stringify(source), JSON.stringify(proposedSnapshot),
          JSON.stringify(schedule), auth.userId, data.idempotencyKey
        ]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'LOAN_WORKOUT_REQUESTED', 'loan', loanId,
        {
          workoutId: inserted.rows[0].id,
          workoutType: data.workoutType,
          reason: data.reason,
          previous: source,
          proposed: proposedSnapshot
        }
      );
      return { ...inserted.rows[0], replayed: false };
    });
    if ('error' in result) {
      const messages = {
        IDEMPOTENCY_CONFLICT: 'La clave ya se usó con otro contenido o no tiene una huella histórica verificable.',
        NOT_FOUND: 'Préstamo no encontrado o fuera de tu cartera.',
        STATUS: 'Solo préstamos desembolsados pueden reestructurarse o refinanciarse.',
        ACTIVE_WORKOUT: 'Ya existe una operación pendiente para este préstamo.',
        PRODUCT: 'Producto nuevo no encontrado o inactivo.',
        PRODUCT_LIMIT: 'Monto propuesto fuera de límites del producto.',
        PRODUCT_INSTALLMENTS: 'Cantidad de cuotas fuera de límites del producto.',
        PRODUCT_FREQUENCY: 'Frecuencia no permitida por el producto.',
        FIRST_PAYMENT_DATE: 'La primera cuota no respeta la fecha operativa y la gracia.',
        PRINCIPAL_EXCEEDS_OUTSTANDING:
          'El capital propuesto no puede superar el saldo vivo del préstamo más lo capitalizable, ni ser cero.'
      };
      res.status(result.error === 'NOT_FOUND' ? 404 : 409).json({
        code: result.error,
        message: messages[result.error as keyof typeof messages],
        ...('principalOutstanding' in result
          ? { principalOutstanding: result.principalOutstanding, capitalizable: result.capitalizable }
          : {})
      });
      return;
    }
    res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) {
    next(error);
  }
};

export const postWorkoutReview: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const workoutId = uuid.parse(req.params.id);
    const data = workoutReviewSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT workout.id, workout.source_loan_id AS "sourceLoanId",
                workout.status, workout.requested_by AS "requestedById"
         FROM loan_workouts workout
         JOIN loans loan
           ON loan.tenant_id=workout.tenant_id
          AND loan.id=workout.source_loan_id
         WHERE workout.tenant_id=$1 AND workout.id=$2
           AND ($3::boolean=false OR loan.assigned_to=$4)
         FOR UPDATE OF workout`,
        [auth.tenantId, workoutId, assignedPortfolioOnly(req), auth.userId]
      );
      if (!current.rowCount) return { error: 'NOT_FOUND' } as const;
      if (
        !['PENDING_APPROVAL', 'APPROVED_PENDING_DOCUMENTS']
          .includes(current.rows[0].status)
      ) {
        return { error: 'STATUS' } as const;
      }
      if (
        current.rows[0].status === 'APPROVED_PENDING_DOCUMENTS'
        && (data.action !== 'APPROVE' || !data.signedDocumentId)
      ) {
        return { error: 'DOCUMENT_REQUIRED' } as const;
      }
      if (
        current.rows[0].requestedById === auth.userId
        && auth.isTenantOwner !== true
      ) {
        return { error: 'SELF_REVIEW' } as const;
      }
      if (data.signedDocumentId) {
        const document = await client.query(
          `SELECT id FROM loan_supporting_documents
           WHERE tenant_id=$1 AND id=$2
             AND loan_id=$3 AND signature_status='SIGNED'
             AND is_archived=false`,
          [auth.tenantId, data.signedDocumentId, current.rows[0].sourceLoanId]
        );
        if (!document.rowCount) return { error: 'DOCUMENT' } as const;
      }
      const previousStatus = current.rows[0].status;
      const nextStatus = data.action === 'REJECT'
        ? 'REJECTED'
        : data.signedDocumentId
          ? 'READY_TO_APPLY'
          : 'APPROVED_PENDING_DOCUMENTS';
      await client.query(
        `UPDATE loan_workouts
         SET status=$3, reviewed_by=$4, reviewed_at=CURRENT_TIMESTAMP,
             review_reason=$5, signed_document_id=$6
         WHERE tenant_id=$1 AND id=$2`,
        [
          auth.tenantId, workoutId, nextStatus, auth.userId,
          data.reason, data.signedDocumentId
        ]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        data.action === 'REJECT'
          ? 'LOAN_WORKOUT_REJECTED'
          : 'LOAN_WORKOUT_APPROVED',
        'loan', current.rows[0].sourceLoanId,
        {
          workoutId, previousStatus,
          newStatus: nextStatus, reason: data.reason,
          signedDocumentId: data.signedDocumentId ?? null
        }
      );
      return { id: workoutId, status: nextStatus };
    });
    if ('error' in result) {
      res.status(result.error === 'NOT_FOUND' ? 404 : 409).json({
        message: result.error === 'NOT_FOUND'
          ? 'Operación no encontrada.'
          : result.error === 'DOCUMENT'
            ? 'Documento firmado no pertenece al préstamo.'
            : result.error === 'DOCUMENT_REQUIRED'
              ? 'Adjunta un documento firmado para habilitar la aplicación.'
            : result.error === 'SELF_REVIEW'
              ? 'No puedes aprobar tu propia solicitud.'
            : 'Operación ya fue revisada.'
      });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const postWorkoutApply: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const workoutId = uuid.parse(req.params.id);
    const data = workoutApplySchema.parse(req.body);
    if (data.expectedWorkoutId !== workoutId) {
      res.status(400).json({ message: 'Operación esperada no coincide con la ruta.' });
      return;
    }
    const idempotencyKey = uuid.parse(req.get('Idempotency-Key'));
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`,
        [`apply-workout:${auth.tenantId}:${idempotencyKey}`]
      );
      const current = await client.query(
        `SELECT workout.*, source.client_id, source.currency, source.purpose,
                source.guarantees, source.charges, source.assigned_to,
                source.servicing_branch_id, source.origin_branch_id,
                source.policy_version_id, source.policy_snapshot,
                source.status::text AS source_status,
                (source.principal - COALESCE((
                  SELECT SUM(reparto.principal_amount)
                    FROM payment_allocations reparto
                    JOIN payments pago
                      ON pago.tenant_id = reparto.tenant_id AND pago.id = reparto.payment_id
                   WHERE pago.tenant_id = source.tenant_id
                     AND pago.loan_id = source.id
                     AND pago.status = 'CONFIRMED'
                ), 0))::text AS old_outstanding
         FROM loan_workouts workout
         JOIN loans source
           ON source.tenant_id=workout.tenant_id
          AND source.id=workout.source_loan_id
         WHERE workout.tenant_id=$1 AND workout.id=$2
           AND ($3::boolean=false OR source.assigned_to=$4)
         FOR UPDATE OF workout, source`,
        [auth.tenantId, workoutId, assignedPortfolioOnly(req), auth.userId]
      );
      if (!current.rowCount) return { error: 'NOT_FOUND' } as const;
      const workout = current.rows[0];
      if (workout.status === 'APPLIED') {
        return {
          id: workoutId,
          status: 'APPLIED',
          resultingLoanId: workout.resulting_loan_id,
          replayed: true
        };
      }
      if (workout.status !== 'READY_TO_APPLY' || !workout.signed_document_id) {
        return { error: 'NOT_READY' } as const;
      }
      if (!isLiveLoanStatus(workout.source_status)) {
        return { error: 'SOURCE_STATUS' } as const;
      }
      // 140: un préstamo castigado ya salió del mayor; no se reestructura.
      if (await isChargedOff(client, auth.tenantId, workout.source_loan_id)) {
        return { error: 'CHARGED_OFF' } as const;
      }
      // Leer agregados DESPUÉS de adquirir el lock: la instantánea de la
      // consulta que esperó el lock puede preceder a un cobro concurrente.
      const fresh = await client.query(
        `SELECT source.principal::text AS principal,
                source.annual_interest_rate::text AS rate,
                source.total_interest::text AS interest,
                source.total_payable::text AS payable,
                source.installment_count AS count, source.frequency,
                source.calculation_method AS method,
                ${loanBalanceSql('source')}::text AS balance,
                (source.principal-COALESCE((
                  SELECT SUM(allocation.principal_amount) FROM payment_allocations allocation
                  JOIN payments payment ON payment.tenant_id=allocation.tenant_id AND payment.id=allocation.payment_id
                  WHERE payment.tenant_id=source.tenant_id AND payment.loan_id=source.id AND payment.status='CONFIRMED'
                ),0))::text AS principal_outstanding
           FROM loans source WHERE source.tenant_id=$1 AND source.id=$2`,
        [auth.tenantId, workout.source_loan_id]
      );
      const currentSource = fresh.rows[0];
      const approvedSource = workout.previous_snapshot as Record<string, any>;
      const changed = moneyToMinor(currentSource.balance) !== moneyToMinor(approvedSource.outstanding)
        || moneyToMinor(currentSource.principal) !== moneyToMinor(approvedSource.principal)
        || moneyToMinor(currentSource.interest) !== moneyToMinor(approvedSource.total_interest)
        || moneyToMinor(currentSource.payable) !== moneyToMinor(approvedSource.total_payable)
        || Number(currentSource.rate) !== Number(approvedSource.annual_interest_rate)
        || currentSource.count !== approvedSource.installment_count
        || currentSource.frequency !== approvedSource.frequency
        || currentSource.method !== approvedSource.calculation_method;
      if (changed) {
        await client.query(`UPDATE loan_workouts SET status='CANCELED' WHERE tenant_id=$1 AND id=$2`,
          [auth.tenantId, workoutId]);
        await audit(client, auth.tenantId, auth.userId, 'LOAN_WORKOUT_CANCELED', 'loan', workout.source_loan_id,
          { workoutId, previousStatus: workout.status, newStatus: 'CANCELED', reason: 'SOURCE_CHANGED',
            approvedBalance: approvedSource.outstanding, currentBalance: currentSource.balance });
        return { error: 'SOURCE_CHANGED' } as const;
      }
      workout.old_outstanding = currentSource.principal_outstanding;
      const policy = await policyFor(client, auth.tenantId);
      const operational = await client.query(
        `SELECT (CURRENT_TIMESTAMP AT TIME ZONE $1)::date::text AS value`,
        [policy.timezone]
      );
      /*
       * 140: el préstamo sustituido se pone al día antes de reestructurarse:
       * lo que se capitalice sale primero de lo ya reconocido por cobrar.
       */
      await syncLoanAccounting(client, {
        tenantId: auth.tenantId,
        loanId: workout.source_loan_id,
        actorId: auth.userId,
        trigger: 'WORKOUT',
        runKey: `workout:${workoutId}:before`,
        operationalDate: operational.rows[0].value
      });
      const terms = workout.proposed_snapshot as Record<string, any>;
      const schedule = workout.proposed_schedule as Array<Record<string, any>>;
      const interestRateBasis = terms.calculationMethod === 'FLAT_INTEREST'
        ? 'FLAT_ANNUAL'
        : 'NOMINAL_ANNUAL';
      // El préstamo resultante es un préstamo nuevo: recibe el siguiente
      // número comercial de la empresa, como cualquier alta.
      const resultingLoanNumber = await nextLoanNumber(client, auth.tenantId);
      const resultingLoan = await client.query(
        `INSERT INTO loans (
           tenant_id, product_id, product_snapshot, calculation_method,
           client_id, loan_number, currency, principal, annual_interest_rate,
           interest_rate_basis, interest_rate_effective_from,
           installment_count, frequency, planned_first_payment_date,
           disbursement_date, first_payment_date, total_interest, total_payable,
           purpose, guarantees, charges, status, created_by, assigned_to,
           approved_at, approved_by, approval_reason,
           disbursed_at, disbursed_by, status_reason,
           predecessor_loan_id, workout_id,
           policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id
         ) VALUES (
           $1,$2,$3::jsonb,$4,$5,$6,$7,$8,$9,
           $10,$14,$11,$12,$13,
           $14,$13,$15,$16,$17,$18::jsonb,$19::jsonb,'ACTIVE',$20,$21,
           CURRENT_TIMESTAMP,$20,'Aprobado mediante operación formal.',
           CURRENT_TIMESTAMP,$20,$22,$23,$24,
           $25,$26::jsonb,$27,$28
         )
         RETURNING id, loan_number AS "loanNumber", status::text,
                   principal::text AS "principalText"`,
        [
          auth.tenantId, terms.productId, JSON.stringify(terms.productSnapshot),
          terms.calculationMethod, workout.client_id, resultingLoanNumber,
          workout.currency, terms.principal, terms.annualInterestRate,
          interestRateBasis, terms.installmentCount, terms.frequency,
          terms.firstPaymentDate, operational.rows[0].value,
          terms.totalInterest, terms.totalPayable, workout.purpose,
          JSON.stringify(workout.guarantees),
          JSON.stringify(terms.appliedCharges ?? []), auth.userId,
          workout.assigned_to,
          `${workout.workout_type === 'REFINANCING' ? 'Refinanciamiento' : 'Reestructuración'} ${workoutId}.`,
          workout.source_loan_id, workoutId,
          // El préstamo resultante hereda la política y las sucursales del
          // sustituido: es la misma relación con el mismo cliente.
          workout.policy_version_id, JSON.stringify(workout.policy_snapshot ?? {}),
          workout.origin_branch_id, workout.servicing_branch_id
        ]
      );
      const newLoan = resultingLoan.rows[0];
      await client.query(
        `INSERT INTO loan_guarantors (
           tenant_id, loan_id, guarantor_id, relationship_to_client,
           conditions_snapshot, required_by_product, validation_status,
           linked_by
         )
         SELECT tenant_id, $3, guarantor_id, relationship_to_client,
                conditions_snapshot, required_by_product, validation_status,
                $4
         FROM loan_guarantors
         WHERE tenant_id=$1 AND loan_id=$2 AND is_active=true
         ON CONFLICT DO NOTHING`,
        [auth.tenantId, workout.source_loan_id, newLoan.id, auth.userId]
      );
      await client.query(
        `INSERT INTO loan_collateral (
           tenant_id, loan_id, collateral_id, conditions_snapshot,
           required_by_product, linked_by
         )
         SELECT tenant_id, $3, collateral_id, conditions_snapshot,
                required_by_product, $4
         FROM loan_collateral
         WHERE tenant_id=$1 AND loan_id=$2 AND is_active=true
         ON CONFLICT DO NOTHING`,
        [auth.tenantId, workout.source_loan_id, newLoan.id, auth.userId]
      );
      for (const installment of schedule) {
        await client.query(
          `INSERT INTO installments (
             tenant_id, loan_id, installment_number, due_date,
             principal_amount, interest_amount, total_amount,
             balance_after
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            auth.tenantId, newLoan.id, installment.installmentNumber,
            installment.dueDate, installment.principalAmount,
            installment.interestAmount, installment.totalAmount,
            installment.balanceAfter
          ]
        );
      }
      const oldOutstandingMinor = moneyToMinor(String(workout.old_outstanding));
      // El capital del préstamo resultante tal como quedó escrito (texto
      // decimal exacto), no el número del snapshot.
      const newPrincipalMinor = moneyToMinor(String(newLoan.principalText));
      /*
       * El desembolso de un workout es interno: nadie entregó dinero. Queda
       * marcado como tal (origen, método INTERNAL, sin caja) para que ningún
       * reporte ni reverso lo trate como una salida de caja o banco.
       */
      await client.query(
        `INSERT INTO loan_disbursements (
           tenant_id, loan_id, idempotency_key, request_hash,
           operational_date, disbursed_by, metadata,
           origin, method, amount, currency, branch_id
         ) VALUES (
           $1,$2,$3,encode(digest($4,'sha256'),'hex'),$5,$6,$7::jsonb,
           'WORKOUT_RESTRUCTURE_INTERNAL','INTERNAL',$8,$9,$10
         )`,
        [
          auth.tenantId, newLoan.id, idempotencyKey,
          `${auth.tenantId}:${workoutId}:${idempotencyKey}`,
          operational.rows[0].value, auth.userId,
          JSON.stringify({ workoutId, sourceLoanId: workout.source_loan_id }),
          minorToMoneyText(newPrincipalMinor), workout.currency, workout.servicing_branch_id
        ]
      );
      await client.query(
        `UPDATE loans
         SET status='CANCELED',
             status_reason=$3,
             updated_at=CURRENT_TIMESTAMP
         WHERE tenant_id=$1 AND id=$2`,
        [
          auth.tenantId, workout.source_loan_id,
          `Sustituido por ${newLoan.loanNumber} mediante ${workout.workout_type}.`
        ]
      );
      /*
       * El hecho contable del workout: el cambio neto de cartera.
       *
       * El capital vivo del préstamo sustituido es su capital menos el capital
       * cobrado en pagos confirmados (la misma autoridad que usa la
       * conciliación de cartera). El préstamo resultante nace con su capital.
       * La diferencia es lo único que cambia en el libro mayor: si sube, la
       * cartera se debita contra la capitalización (interés y cargos vencidos
       * convertidos en capital, o el importe que el analista propuso por
       * encima del saldo); si baja, se acredita contra la condonación de
       * capital. Si no cambia, el hecho queda documentado sin asiento.
       *
       * Los roles WORKOUT_* no tienen cuenta por defecto: hasta que el
       * contable los asigne, el hecho queda UNMAPPED y visible en su cola.
       */
      /*
       * 140: la cartera sale del préstamo sustituido y entra en el
       * resultante, cada una con su préstamo. Lo capitalizado cubre primero lo
       * ya reconocido por cobrar; el resto queda por realizar (no es ingreso).
       */
      const workoutAccounting = await workoutAccountingComponents(client, {
        tenantId: auth.tenantId,
        sourceLoanId: workout.source_loan_id,
        resultingLoanId: newLoan.id,
        branchId: workout.servicing_branch_id,
        previousOutstanding: minorToMoneyText(oldOutstandingMinor),
        newPrincipal: minorToMoneyText(newPrincipalMinor)
      });
      const accountingEvent = await recordAllocatedAccountingEvent(client, {
        tenantId: auth.tenantId,
        operationType: 'LOAN_WORKOUT',
        sourceType: 'loan_workout',
        sourceId: workoutId,
        branchId: workout.servicing_branch_id,
        currency: workout.currency,
        amount: workoutAccounting.amount,
        operationalDate: operational.rows[0].value,
        description: `${workout.workout_type === 'REFINANCING' ? 'Refinanciamiento' : 'Reestructuración'} `
          + `${workoutId}: cartera ${minorToMoneyText(oldOutstandingMinor)} → ${minorToMoneyText(newPrincipalMinor)}.`,
        actorId: auth.userId,
        controlRole: null,
        components: workoutAccounting.components
      });
      // 140: lo reconocido del sustituido que no se capitalizó se deshace; el
      // resultante reconoce sus cargos.
      for (const loanId of [workout.source_loan_id as string, newLoan.id as string]) {
        await syncLoanAccounting(client, {
          tenantId: auth.tenantId,
          loanId,
          actorId: auth.userId,
          trigger: 'WORKOUT',
          runKey: `workout:${workoutId}:after`,
          operationalDate: operational.rows[0].value
        });
      }
      await client.query(
        `UPDATE loan_workouts
         SET status='APPLIED', resulting_loan_id=$3,
             applied_by=$4, applied_at=clock_timestamp()
         WHERE tenant_id=$1 AND id=$2`,
        [auth.tenantId, workoutId, newLoan.id, auth.userId]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'LOAN_WORKOUT_APPLIED', 'loan', workout.source_loan_id,
        {
          workoutId, resultingLoanId: newLoan.id,
          resultingLoanNumber: newLoan.loanNumber,
          previousStatus: workout.source_status,
          newStatus: 'CANCELED',
          terms, signedDocumentId: workout.signed_document_id,
          accounting: {
            eventId: accountingEvent.eventId,
            previousOutstandingPrincipal: minorToMoneyText(oldOutstandingMinor),
            newPrincipal: minorToMoneyText(newPrincipalMinor),
            capitalizedOverdueAmount: terms.capitalizedOverdueAmount ?? 0
          }
        }
      );
      return {
        id: workoutId,
        status: 'APPLIED',
        resultingLoanId: newLoan.id,
        resultingLoanNumber: newLoan.loanNumber,
        replayed: false
      };
    });
    if ('error' in result) {
      res.status(result.error === 'NOT_FOUND' ? 404 : 409).json({
        code: result.error,
        message: result.error === 'NOT_FOUND'
          ? 'Operación no encontrada.'
          : result.error === 'SOURCE_CHANGED'
            ? 'El préstamo cambió después de la solicitud. La operación se anuló; solicita y aprueba una nueva con el saldo actual.'
          : result.error === 'SOURCE_STATUS'
            ? 'Préstamo original ya no puede sustituirse.'
            : result.error === 'CHARGED_OFF'
              ? 'El préstamo está castigado: ya no se reestructura ni se refinancia.'
              : 'Operación requiere aprobación y documento firmado.'
      });
      return;
    }
    res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) {
    next(error);
  }
};
