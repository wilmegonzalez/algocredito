import { canReadArchivedClients } from '../customers/client-lifecycle.rules.js';
import type { RequestHandler } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
import {
  assignedPortfolioOnly,
  authOf,
  policyFor,
  uuid
} from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { collectionsRepository as repository } from './collections.repository.js';
import {
  captureGeolocationInTransaction,
  GeolocationError,
  redactedRecord
} from '../geolocation/geolocation.service.js';
import { geolocationCaptureSchema } from '../geolocation/geolocation.schemas.js';
import {
  collectionActionSchema,
  delinquencyQuerySchema,
  paymentAgreementSchema,
  paymentPromiseSchema
} from './collections.schemas.js';
import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';
import { outstandingLateFeesByLoan } from '../loans/late-fee.repository.js';
import { clientNameSql } from '../../shared/client-display-name.js';

async function loanForActor(
  client: import('pg').PoolClient,
  tenantId: string,
  loanId: string,
  assignedOnly: boolean,
  userId: string,
  archivedAllowed: boolean
) {
  const result = await client.query(
    `SELECT loan.id, loan.client_id AS "clientId"
     FROM loans loan
     JOIN clients customer ON customer.tenant_id=loan.tenant_id AND customer.id=loan.client_id
     WHERE loan.tenant_id=$1 AND loan.id=$2
       AND ($3::boolean=false OR loan.assigned_to=$4)
       AND ($5::boolean OR (customer.is_archived=false AND customer.is_anonymized=false))`,
    [tenantId, loanId, assignedOnly, userId, archivedAllowed]
  );
  return result.rows[0] ?? null;
}

export const getDelinquencyPortfolio: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const query = delinquencyQuerySchema.parse(req.query);
    const assignedOnly = assignedPortfolioOnly(req);
    const response = await repository.withTenant(auth.tenantId, async (client) => {
      const policy = await policyFor(client, auth.tenantId);
      const offset = (query.page - 1) * query.limit;
      /*
       * Dos fases, a propósito.
       *
       * La primera ordena y pagina con lo barato: por préstamo, su cuota
       * pendiente más antigua, lo vencido y lo próximo, leyendo solo cuotas
       * sin saldar (índice parcial). La segunda reparte capital, interés y
       * cargos —que necesita las asignaciones de cada cobro— únicamente para
       * los préstamos de la página. Hacerlo todo en una sola pasada agregaba
       * las 288.000 cuotas y las 168.000 asignaciones de una cartera de 30.000
       * préstamos para devolver 25 filas: 1,5 s y 42 MB de ordenación en
       * disco por página.
       */
      const portfolioSql = `WITH context AS (
           SELECT (CURRENT_TIMESTAMP AT TIME ZONE $2)::date AS operational_date
         ),
         ranking AS (
           SELECT loan.id, loan.loan_number AS "loanNumber",
                  client.id AS "clientId",
                  ${clientNameSql('client')} AS "clientName",
                  client.phone,
                  loan.currency,
                  context.operational_date::text AS "operationalDate",
                  pending.next_due_date::text AS "nextDueDate",
                  pending.next_installment_number AS "nextInstallmentNumber",
                  COALESCE(pending.has_due_today, false) AS "hasDueToday",
                  GREATEST(context.operational_date - pending.oldest_overdue_date, 0)::int AS "daysOverdue",
                  COALESCE(pending.overdue_amount, 0)::float AS "overdueAmount",
                  COALESCE(pending.upcoming_amount, 0)::float AS "upcomingAmount",
                  COALESCE(
                    (loan.product_snapshot->>'lateFeePercent')::numeric, 0
                  )::float AS "lateFeePercent"
           FROM loans loan
           JOIN clients client
             ON client.tenant_id=loan.tenant_id AND client.id=loan.client_id
           CROSS JOIN context
           LEFT JOIN LATERAL (
             SELECT BOOL_OR(installment.due_date = context.operational_date
                      AND installment.total_amount > installment.paid_amount) AS has_due_today,
                    MIN(installment.due_date) FILTER (
                      WHERE installment.total_amount > installment.paid_amount
                    ) AS next_due_date,
                    MIN(installment.installment_number) FILTER (
                      WHERE installment.total_amount > installment.paid_amount
                    )::int AS next_installment_number,
                    MIN(installment.due_date) FILTER (
                      WHERE installment.due_date < context.operational_date
                        AND installment.total_amount > installment.paid_amount
                    ) AS oldest_overdue_date,
                    SUM(GREATEST(installment.total_amount - installment.paid_amount, 0)) FILTER (
                      WHERE installment.due_date < context.operational_date
                    ) AS overdue_amount,
                    SUM(GREATEST(installment.total_amount - installment.paid_amount, 0)) FILTER (
                      WHERE installment.due_date >= context.operational_date
                        AND installment.due_date <= context.operational_date + 7
                    ) AS upcoming_amount
               FROM installments installment
              WHERE installment.tenant_id = loan.tenant_id
                AND installment.loan_id = loan.id
                AND installment.is_active = true
                AND installment.status <> 'PAID'
           ) pending ON true
           WHERE loan.tenant_id=$1
             AND loan.status::text IN ('DISBURSED','ACTIVE','DEFAULTED')
             AND ($3::boolean=false OR loan.assigned_to=$4)
             AND ($8::uuid IS NULL OR loan.id = $8)
             AND ($10::boolean OR (client.is_archived=false AND client.is_anonymized=false))
         ),
         page AS (
           SELECT *,
                  CASE
                    WHEN "daysOverdue" >= 91 THEN 'CRITICAL'
                    WHEN "daysOverdue" >= 61 THEN 'HIGH'
                    WHEN "daysOverdue" >= 31 THEN 'MEDIUM'
                    WHEN "daysOverdue" >= 1 THEN 'LOW'
                    ELSE 'CURRENT'
                  END AS "riskLevel",
                  COUNT(*) OVER()::int AS total
           FROM ranking
           WHERE (
             $5=''
             OR ($5='OVERDUE' AND "overdueAmount">0)
             OR ($5='TODAY' AND "hasDueToday")
             OR ($5='UPCOMING' AND "overdueAmount"=0 AND "upcomingAmount">0)
           )
             AND (
               $9 = ''
               OR "clientName" ILIKE '%' || $9 || '%'
               OR "loanNumber" ILIKE '%' || $9 || '%'
               OR COALESCE(phone, '') ILIKE '%' || $9 || '%'
             )
           ORDER BY "daysOverdue" DESC, "nextDueDate", "loanNumber"
           LIMIT $6 OFFSET $7
         )
         SELECT page.*,
                /*
                 * Capital, interés y cargos vencidos: lo programado menos lo
                 * que el cobro asignó a cada componente (payment_allocations
                 * de pagos confirmados), el mismo reparto que usa el análisis
                 * de cartera. Solo para la página: es la parte cara.
                 */
                COALESCE(components.principal_overdue, 0)::float AS "principalOverdue",
                COALESCE(components.interest_overdue, 0)::float AS "interestOverdue",
                COALESCE(components.charges_overdue, 0)::float AS "contractualChargesOverdue"
         FROM page
         CROSS JOIN context
         LEFT JOIN LATERAL (
           SELECT SUM(GREATEST(installment.principal_amount - COALESCE(paid.principal_paid, 0), 0)) AS principal_overdue,
                  SUM(GREATEST(installment.interest_amount - COALESCE(paid.interest_paid, 0), 0)) AS interest_overdue,
                  SUM(GREATEST(
                    installment.total_amount - installment.principal_amount - installment.interest_amount
                    - COALESCE(paid.charges_paid, 0), 0
                  )) AS charges_overdue
             FROM installments installment
             LEFT JOIN LATERAL (
               SELECT SUM(allocation.principal_amount) AS principal_paid,
                      SUM(allocation.interest_amount) AS interest_paid,
                      SUM(allocation.charges_amount) AS charges_paid
                 FROM payment_allocations allocation
                 JOIN payments payment
                   ON payment.tenant_id = allocation.tenant_id
                  AND payment.id = allocation.payment_id
                  AND payment.status = 'CONFIRMED'
                WHERE allocation.tenant_id = installment.tenant_id
                  AND allocation.installment_id = installment.id
             ) paid ON true
            WHERE installment.tenant_id = $1
              AND installment.loan_id = page.id
              AND installment.is_active = true
              AND installment.status <> 'PAID'
              AND installment.due_date < context.operational_date
         ) components ON true
         ORDER BY page."daysOverdue" DESC, page."nextDueDate", page."loanNumber"`;
      const portfolioParameters = [
          auth.tenantId, policy.timezone, assignedOnly, auth.userId,
          query.status, query.limit, offset, query.loanId ?? null,
          query.search, canReadArchivedClients(auth.permissions)
        ];
      const result = await client.query(portfolioSql, portfolioParameters);
      let total = Number(result.rows[0]?.total ?? 0);
      if (!result.rows.length && offset > 0) {
        // Reuse the exact scoped/filter query with one row, not a second debt reader.
        // COUNT OVER has no row to carry its value on an empty requested page.
        const firstPageParameters = [...portfolioParameters];
        firstPageParameters[5] = 1;
        firstPageParameters[6] = 0;
        const firstPage = await client.query(portfolioSql, firstPageParameters);
        total = Number(firstPage.rows[0]?.total ?? 0);
      }
      const operationalDate = result.rows[0]?.operationalDate as string | undefined;
      const lateFees = operationalDate
        ? await outstandingLateFeesByLoan(
            client,
            auth.tenantId,
            result.rows.map((item) => item.id as string),
            operationalDate
          )
        : new Map<string, number>();
      return {
        items: result.rows.map(({ total: _total, hasDueToday: _hasDueToday, ...item }) => {
          const lateCharges = lateFees.get(item.id as string) ?? 0;
          return {
            ...item,
            // Campos separados se conservan por compatibilidad. El motor
            // liquida mora y penalidad como un único saldo auditable.
            lateFeeAmount: lateCharges,
            fixedPenaltyAmount: 0,
            lateCharges
          };
        }),
        pagination: {
          page: query.page,
          limit: query.limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / query.limit))
        }
      };
    });
    res.json(response);
  } catch (error) {
    next(error);
  }
};

/** Vista diaria móvil. Montos y alcance se calculan en backend. */
export const getDailyCollectionSummary: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const assignedOnly = assignedPortfolioOnly(req);
    const response = await repository.withTenant(auth.tenantId, async (client) => {
      const policy = await policyFor(client, auth.tenantId);
      const result = await client.query(
        `WITH context AS (
           SELECT (CURRENT_TIMESTAMP AT TIME ZONE $2)::date AS operational_date
         ),
         scoped_loans AS (
           SELECT loan.id, loan.client_id, loan.currency
           FROM loans loan
           JOIN clients customer ON customer.tenant_id=loan.tenant_id AND customer.id=loan.client_id
           WHERE loan.tenant_id = $1
             AND loan.status::text IN (${LIVE_LOAN_STATUSES_SQL})
             AND ($3::boolean = false OR loan.assigned_to = $4)
             AND ($5::boolean OR (customer.is_archived=false AND customer.is_anonymized=false))
         ),
         expected AS (
           -- Se parte de las cuotas sin saldar vencidas o de hoy (índice
           -- parcial por fecha) y se acota a los préstamos del alcance, no
           -- al revés: recorrer préstamo a préstamo sus cuotas multiplicaba
           -- las lecturas por el número de préstamos vivos.
           SELECT loan.id AS loan_id, loan.currency,
                  SUM(GREATEST(installment.total_amount - installment.paid_amount, 0))::float AS amount
           FROM installments installment
           CROSS JOIN context
           JOIN scoped_loans loan ON loan.id = installment.loan_id
           WHERE installment.tenant_id = $1
             AND installment.is_active = true
             AND installment.status <> 'PAID'
             AND installment.due_date <= context.operational_date
             AND installment.total_amount > installment.paid_amount
           GROUP BY loan.id, loan.currency
         ),
         collected_today AS (
           SELECT payment.loan_id, payment.currency,
                  SUM(payment.amount)::float AS amount
           FROM payments payment
           JOIN scoped_loans loan ON loan.id = payment.loan_id
           CROSS JOIN context
           WHERE payment.tenant_id = $1
             AND payment.status = 'CONFIRMED'
             AND payment.operational_date = context.operational_date
           GROUP BY payment.loan_id, payment.currency
         ),
         currencies AS (
           SELECT currency FROM expected
           UNION
           SELECT currency FROM collected_today
         )
         SELECT context.operational_date::text AS "operationalDate",
                (SELECT COUNT(*)::int FROM expected WHERE amount > 0) AS "toCollect",
                (SELECT COUNT(*)::int
                 FROM scoped_loans loan
                 JOIN installments installment
                   ON installment.tenant_id = $1
                  AND installment.loan_id = loan.id
                  AND installment.is_active = true
                 WHERE installment.due_date = context.operational_date
                   AND installment.total_amount > installment.paid_amount) AS "dueToday",
                (SELECT COUNT(DISTINCT loan.client_id)::int
                 FROM installments installment
                 JOIN scoped_loans loan ON loan.id = installment.loan_id
                 WHERE installment.tenant_id = $1
                   AND installment.is_active = true
                   AND installment.status <> 'PAID'
                   AND installment.due_date < context.operational_date
                   AND installment.total_amount > installment.paid_amount) AS "clientsInArrears",
                (SELECT COUNT(*)::int FROM collected_today WHERE amount > 0) AS collected,
                (SELECT COUNT(*)::int FROM expected
                  WHERE amount > 0 AND NOT EXISTS (
                    SELECT 1 FROM collected_today
                    WHERE collected_today.loan_id = expected.loan_id
                  )) AS pending,
                (SELECT COUNT(*)::int
                 FROM payment_promises promise
                 JOIN scoped_loans loan ON loan.id = promise.loan_id
                 WHERE promise.tenant_id = $1
                   AND promise.status = 'OPEN'
                   AND promise.promised_date <= context.operational_date) AS promises,
                COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'currency', currency.currency,
                    'expected', COALESCE((SELECT SUM(amount) FROM expected WHERE expected.currency = currency.currency), 0),
                    'collected', COALESCE((SELECT SUM(amount) FROM collected_today WHERE collected_today.currency = currency.currency), 0)
                  ) ORDER BY currency.currency)
                  FROM currencies currency
                ), '[]'::jsonb) AS amounts
         FROM context`,
        [auth.tenantId, policy.timezone, assignedOnly, auth.userId, canReadArchivedClients(auth.permissions)]
      );
      return result.rows[0];
    });
    res.json(response);
  } catch (error) {
    next(error);
  }
};

export const getLoanCollectionHistory: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const assignedOnly = assignedPortfolioOnly(req);
    const response = await repository.withTenant(auth.tenantId, async (client) => {
      const loan = await loanForActor(
        client, auth.tenantId, loanId, assignedOnly, auth.userId, canReadArchivedClients(auth.permissions)
      );
      if (!loan) return null;
      const actions = await client.query(
        `SELECT action.id, action.action_type AS "actionType",
                action.outcome, action.notes,
                action.operational_date::text AS "operationalDate",
                action.occurred_at AS "occurredAt",
                action.next_follow_up_date::text AS "nextFollowUpDate",
                action.latitude, action.longitude, action.evidence,
                action.device_id AS "deviceId", user_account.name AS "recordedBy"
         FROM collection_actions action
         JOIN users user_account ON user_account.id=action.recorded_by
         WHERE action.tenant_id=$1 AND action.loan_id=$2
         ORDER BY action.occurred_at DESC`,
        [auth.tenantId, loanId]
      );
      const promises = await client.query(
        `SELECT promise.id, promise.promised_amount::float AS "promisedAmount",
                promise.promised_date::text AS "promisedDate",
                promise.status, promise.notes,
                promise.created_at AS "createdAt", user_account.name AS "recordedBy"
         FROM payment_promises promise
         JOIN users user_account ON user_account.id=promise.recorded_by
         WHERE promise.tenant_id=$1 AND promise.loan_id=$2
         ORDER BY promise.created_at DESC`,
        [auth.tenantId, loanId]
      );
      const agreements = await client.query(
        `SELECT agreement.id, agreement.terms_snapshot AS terms,
                agreement.status, agreement.signed_document_id AS "signedDocumentId",
                agreement.created_at AS "createdAt",
                user_account.name AS "recordedBy"
         FROM payment_agreements agreement
         JOIN users user_account ON user_account.id=agreement.recorded_by
         WHERE agreement.tenant_id=$1 AND agreement.loan_id=$2
         ORDER BY agreement.created_at DESC`,
        [auth.tenantId, loanId]
      );
      return {
        actions: actions.rows.map((action) => redactedRecord(
          action,
          hasPermission(auth, 'geolocation.exact.view')
        )),
        promises: promises.rows,
        agreements: agreements.rows
      };
    });
    if (!response) {
      res.status(404).json({ message: 'Préstamo no encontrado.' });
      return;
    }
    res.json(response);
  } catch (error) {
    next(error);
  }
};

export const postCollectionAction: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const data = collectionActionSchema.parse(req.body);
    if (data.location && !hasPermission(auth, 'geolocation.capture')) {
      throw new GeolocationError(
        403,
        'GEOLOCATION_PERMISSION_REQUIRED',
        'No tienes permiso para registrar ubicaciones.'
      );
    }
    const assignedOnly = assignedPortfolioOnly(req);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const loan = await loanForActor(
        client, auth.tenantId, loanId, assignedOnly, auth.userId, canReadArchivedClients(auth.permissions)
      );
      if (!loan) return { error: 'NOT_FOUND' } as const;
      if (data.evidenceIds.length) {
        const evidence = await client.query(
          `SELECT COUNT(*)::int AS count
           FROM stored_files
           WHERE tenant_id=$1
             AND id = ANY($2::uuid[])
             AND malware_scan_status IN ('CLEAN','SKIPPED_DEVELOPMENT')`,
          [auth.tenantId, data.evidenceIds]
        );
        if (evidence.rows[0].count !== data.evidenceIds.length) {
          return { error: 'INVALID_EVIDENCE' } as const;
        }
      }
      const policy = await policyFor(client, auth.tenantId);
      const inserted = await client.query(
        `INSERT INTO collection_actions (
           tenant_id, loan_id, client_id, action_type, outcome, notes,
           operational_date, next_follow_up_date, latitude, longitude,
           evidence, device_id, offline_id, recorded_by
         ) VALUES (
           $1,$2,$3,$4,$5,$6,
           (CURRENT_TIMESTAMP AT TIME ZONE $7)::date,
           NULLIF($8,'')::date,$9,$10,$11::jsonb,$12,$13,$14
         )
         ON CONFLICT (tenant_id, recorded_by, offline_id)
         DO NOTHING
         RETURNING id, operational_date::text AS "operationalDate",
                   occurred_at AS "occurredAt"`,
        [
          auth.tenantId, loanId, loan.clientId, data.actionType,
          data.outcome, data.notes, policy.timezone,
          data.nextFollowUpDate ?? '',
          data.location?.latitude ?? data.latitude,
          data.location?.longitude ?? data.longitude,
          JSON.stringify(data.evidenceIds), data.deviceId,
          data.offlineId, auth.userId
        ]
      );
      if (!inserted.rowCount && data.offlineId) {
        const replay = await client.query(
          `SELECT id, operational_date::text AS "operationalDate",
                  occurred_at AS "occurredAt"
           FROM collection_actions
           WHERE tenant_id=$1 AND recorded_by=$2 AND offline_id=$3 AND loan_id=$4`,
          [auth.tenantId, auth.userId, data.offlineId, loanId]
        );
        if (!replay.rowCount) return { error: 'OFFLINE_CONFLICT' } as const;
        return { ...replay.rows[0], replayed: true };
      }
      if (data.location) {
        const location = geolocationCaptureSchema.parse({
          ...data.location,
          subjectType: 'COLLECTION_ACTION',
          clientId: loan.clientId,
          loanId,
          collateralId: undefined,
          collectionActionId: inserted.rows[0].id
        });
        await captureGeolocationInTransaction(client, auth, location, {
          assignedOnly
        });
      }
      await audit(
        client, auth.tenantId, auth.userId,
        'COLLECTION_ACTION_RECORDED', 'loan', loanId,
        {
          actionId: inserted.rows[0].id,
          actionType: data.actionType,
          outcome: data.outcome,
          notes: data.notes,
          nextFollowUpDate: data.nextFollowUpDate,
          evidenceIds: data.evidenceIds,
          deviceId: data.deviceId,
          offlineId: data.offlineId,
          geolocationCaptured: Boolean(data.location || data.latitude != null)
        }
      );
      return { ...inserted.rows[0], replayed: false };
    });
    if ('error' in result) {
      if (result.error === 'OFFLINE_CONFLICT') {
        res.status(409).json({ code: 'COLLECTION_ACTION_IDEMPOTENCY_CONFLICT', message: 'Esta referencia ya pertenece a otra gestión. Usa una referencia nueva.' });
        return;
      }
      res.status(result.error === 'INVALID_EVIDENCE' ? 400 : 404).json({
        message: result.error === 'INVALID_EVIDENCE'
          ? 'Una evidencia no pertenece a la empresa o no pasó validación.'
          : 'Préstamo no encontrado o no asignado.'
      });
      return;
    }
    res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) {
    next(error);
  }
};

export const postPaymentPromise: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const data = paymentPromiseSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const loan = await loanForActor(
        client, auth.tenantId, loanId, assignedPortfolioOnly(req), auth.userId, canReadArchivedClients(auth.permissions)
      );
      if (!loan) return null;
      const inserted = await client.query(
        `INSERT INTO payment_promises (
           tenant_id, loan_id, client_id, promised_amount,
           promised_date, notes, recorded_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id, promised_amount::float AS "promisedAmount",
                   promised_date::text AS "promisedDate", status`,
        [
          auth.tenantId, loanId, loan.clientId, data.promisedAmount,
          data.promisedDate, data.notes, auth.userId
        ]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'PAYMENT_PROMISE_CREATED', 'loan', loanId,
        { promiseId: inserted.rows[0].id, ...data }
      );
      return inserted.rows[0];
    });
    if (!result) {
      res.status(404).json({ message: 'Préstamo no encontrado o no asignado.' });
      return;
    }
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
};

export const postPaymentAgreement: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.loanId);
    const data = paymentAgreementSchema.parse(req.body);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const loan = await loanForActor(
        client, auth.tenantId, loanId, assignedPortfolioOnly(req), auth.userId, canReadArchivedClients(auth.permissions)
      );
      if (!loan) return null;
      if (data.signedDocumentId) {
        const document = await client.query(
          `SELECT id FROM loan_supporting_documents
           WHERE tenant_id=$1 AND id=$2 AND loan_id=$3
             AND signature_status='SIGNED' AND is_archived=false`,
          [auth.tenantId, data.signedDocumentId, loanId]
        );
        if (!document.rowCount) return { error: 'DOCUMENT' } as const;
      }
      const inserted = await client.query(
        `INSERT INTO payment_agreements (
           tenant_id, loan_id, client_id, terms_snapshot,
           signed_document_id, recorded_by
         ) VALUES ($1,$2,$3,$4::jsonb,$5,$6)
         RETURNING id, terms_snapshot AS terms, status`,
        [
          auth.tenantId, loanId, loan.clientId,
          JSON.stringify(data.terms), data.signedDocumentId, auth.userId
        ]
      );
      await audit(
        client, auth.tenantId, auth.userId,
        'PAYMENT_AGREEMENT_CREATED', 'loan', loanId,
        { agreementId: inserted.rows[0].id, terms: data.terms }
      );
      return inserted.rows[0];
    });
    if (!result) {
      res.status(404).json({ message: 'Préstamo no encontrado o no asignado.' });
      return;
    }
    if ('error' in result) {
      res.status(409).json({ message: 'Documento firmado no válido para este préstamo.' });
      return;
    }
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
};
