import type { RequestHandler } from 'express';
import { z } from 'zod';
import {
  offsetOf,
  pageOf,
  paginationQuerySchema
} from '../../shared/http/pagination.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import {
  assignedPortfolioOnly,
  authOf
} from '../../shared/http/request-helpers.js';
import { paymentsRepository as repository } from './payments.repository.js';
import { redactedRecord } from '../geolocation/geolocation.service.js';
import { clientNameSql, clientSearchTextSql } from '../../shared/client-display-name.js';

export const getPayments: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const assignedOnly = assignedPortfolioOnly(req);
    const query = paginationQuerySchema.parse(req.query);
    const search = z.string().trim().max(80).catch('').parse(req.query.q ?? '');
    const clientId = z.string().guid('Invalid uuid').optional().parse(req.query.clientId);
    const loanId = z.string().guid('Invalid uuid').optional().parse(req.query.loanId);
    /*
     * Confirmados o anulados. La pantalla ya distingue ambos por fila, pero el
     * historial se pagina: filtrar en el navegador solo acotaría la página
     * descargada, y «qué se anuló este mes» es una pregunta sobre todo el
     * historial, no sobre las últimas veinticinco filas.
     */
    const status = z.enum(['', 'CONFIRMED', 'VOIDED'])
      .catch('')
      .parse(req.query.status ?? '');
    /*
     * «Mis recibos»: lo que atendió quien pregunta (registró, cobró o fue el
     * responsable de la jornada). Y un día operativo concreto. Los dos son
     * filtros de lectura; el alcance de cartera y sucursal sigue igual.
     */
    const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).or(z.literal('')).catch('').parse(req.query.date ?? '');
    const mine = z.enum(['', 'true', 'false']).catch('').parse(req.query.mine ?? '') === 'true';
    const response = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT p.id, p.receipt_number AS "receiptNumber", p.amount::float, p.currency,
                p.payment_date AS "paymentDate", p.method,
                p.payment_type AS "paymentType",
                p.principal_strategy AS "principalStrategy",
                p.status, p.classification,
                (
                  p.operational_date = (
                    CURRENT_TIMESTAMP AT TIME ZONE o.timezone
                  )::date
                ) AS "isOperationalToday",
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
                l.id AS "loanId", l.loan_number AS "loanNumber",
                ${clientNameSql('c')} AS "clientName",
                recorder.name AS "receivedBy",
                recorder.name AS "recordedBy",
                collector.name AS "collectedBy",
                responsible.name AS "responsibleUser",
                branch.name AS "collectionBranchName",
                p.collection_branch_id AS "collectionBranchId",
                p.cash_session_id AS "cashSessionId",
                p.cash_register_id AS "cashRegisterId",
                p.payment_channel AS "paymentChannel",
                p.cash_link_status AS "cashLinkStatus",
                p.attribution_source AS "attributionSource",
                EXISTS (
                  SELECT 1 FROM payment_receipts receipt
                  WHERE receipt.tenant_id = p.tenant_id
                    AND receipt.payment_id = p.id
                ) AS "hasReceipt"
         FROM payments p
         JOIN loans l ON l.id = p.loan_id AND l.tenant_id = p.tenant_id
         JOIN clients c ON c.id = l.client_id AND c.tenant_id = l.tenant_id
         JOIN organizations o ON o.id = p.tenant_id
         JOIN users recorder ON recorder.id = p.recorded_by
         LEFT JOIN users collector ON collector.id = p.collected_by
         LEFT JOIN users responsible ON responsible.id = p.responsible_user_id
         LEFT JOIN branches branch
           ON branch.tenant_id = p.tenant_id
          AND branch.id = p.collection_branch_id
         LEFT JOIN users voider ON voider.id = p.voided_by
         WHERE p.tenant_id = $1
           AND ($2::boolean = false OR l.assigned_to = $3)
           AND ($5::uuid IS NULL OR c.id = $5)
           AND ($6::uuid IS NULL OR l.id = $6)
           AND (
             $4 = ''
             OR p.receipt_number ILIKE '%' || $4 || '%'
             OR l.loan_number ILIKE '%' || $4 || '%'
             OR ${clientSearchTextSql('c')}
                ILIKE '%' || $4 || '%'
           )
           AND ($9 = '' OR p.status::text = $9)
           AND ($10 = '' OR p.operational_date = $10::date)
           AND ($11::boolean = false OR p.recorded_by = $3 OR p.collected_by = $3 OR p.responsible_user_id = $3)
         ORDER BY p.payment_date DESC, p.id DESC
         LIMIT $7 OFFSET $8`,
        [
          auth.tenantId,
          assignedOnly,
          auth.userId,
          search,
          clientId ?? null,
          loanId ?? null,
          query.limit,
          offsetOf(query),
          status,
          date,
          mine
        ]
      );
      /*
       * El conteo no une, comprueba.
       *
       * Con `JOIN loans JOIN clients`, contar los pagos de la empresa
       * obligaba a recorrer los 120 000 y traerse su préstamo y su cliente
       * enteros: 666 ms para devolver un número. Con `EXISTS` basta con
       * saber que existen, y el del cliente ni se evalúa cuando no hay
       * búsqueda. El mismo conteo sale en 39 ms.
       */
      const count = await client.query(
        `SELECT COUNT(*)::int AS total
         FROM payments p
         WHERE p.tenant_id = $1
           -- El préstamo tiene que existir y ser visible, igual que en el
           -- listado: allí se une con la tabla de préstamos para sacar su
           -- número, así que un pago cuyo préstamo queda fuera del alcance no
           -- aparece. Si el conteo no exigiera lo mismo, anunciaría filas que
           -- no se ven.
           AND EXISTS (
             SELECT 1 FROM loans l
             WHERE l.tenant_id = p.tenant_id AND l.id = p.loan_id
               AND ($2::boolean = false OR l.assigned_to = $3)
               AND ($6::uuid IS NULL OR l.id = $6)
               AND ($5::uuid IS NULL OR l.client_id = $5)
           )
           AND (
             $4 = ''
             OR p.receipt_number ILIKE '%' || $4 || '%'
             OR EXISTS (
               SELECT 1 FROM loans l
               JOIN clients c ON c.id = l.client_id AND c.tenant_id = l.tenant_id
               WHERE l.tenant_id = p.tenant_id AND l.id = p.loan_id
                 AND (
                   l.loan_number ILIKE '%' || $4 || '%'
                   OR ${clientSearchTextSql('c')}
                      ILIKE '%' || $4 || '%'
                 )
             )
           )
           AND ($7 = '' OR p.status::text = $7)
           AND ($8 = '' OR p.operational_date = $8::date)
           AND ($9::boolean = false OR p.recorded_by = $3 OR p.collected_by = $3 OR p.responsible_user_id = $3)`,
        [
          auth.tenantId,
          assignedOnly,
          auth.userId,
          search,
          clientId ?? null,
          loanId ?? null,
          status,
          date,
          mine
        ]
      );
      /*
       * La ubicación se difumina antes de salir, como en el listado anterior.
       * Paginar no cambia quién puede ver coordenadas exactas.
       */
      const exact = hasPermission(auth, 'geolocation.exact.view');
      return pageOf(
        result.rows.map((payment) => redactedRecord(payment, exact)),
        Number(count.rows[0].total),
        query
      );
    });
    res.json(response);
  } catch (error) {
    next(error);
  }
};

export const getPaymentCollectors: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const users = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT
           user_account.id,
           user_account.name,
           role.name AS "roleName",
           role.code AS "roleCode"
         FROM memberships AS membership
         JOIN users AS user_account
           ON user_account.id = membership.user_id
          AND user_account.is_active = true
         JOIN roles AS role
           ON role.tenant_id = membership.tenant_id
          AND role.id = membership.role_id
         WHERE membership.tenant_id = $1
           AND membership.is_active = true
         ORDER BY
           CASE
             WHEN membership_is_owner_237(membership.tenant_id,membership.id) THEN 0
             WHEN membership.assigned_portfolio_scope THEN 1
             ELSE 2
           END,
           user_account.name`,
        [auth.tenantId]
      );
      return result.rows;
    });
    res.json(users);
  } catch (error) {
    next(error);
  }
};
