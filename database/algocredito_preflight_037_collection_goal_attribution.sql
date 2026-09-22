\set ON_ERROR_STOP on
\pset pager off

\echo 'AlgoCredito 037 - diagnóstico de atribución histórica de cobros'
\echo 'Este archivo no modifica datos.'

BEGIN;

CREATE TEMP TABLE app_037_attribution_report (
  tenant_id uuid,
  classification text,
  payment_count integer,
  reason text
) ON COMMIT DROP;

DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT organization.id
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config(
      'app.tenant_id',
      organization_record.id::text,
      true
    );

    INSERT INTO app_037_attribution_report (
      tenant_id,
      classification,
      payment_count,
      reason
    )
    WITH payment_evidence AS (
      SELECT
        payment.id,
        payment.received_by,
        historical_assignment.responsible_user_id
      FROM payments AS payment
      LEFT JOIN LATERAL (
        SELECT assignment.responsible_user_id
        FROM loan_portfolio_assignments AS assignment
        WHERE assignment.tenant_id = payment.tenant_id
          AND assignment.loan_id = payment.loan_id
          AND assignment.status <> 'CANCELED'
          AND assignment.starts_on <= payment.operational_date
          AND (
            assignment.ends_on IS NULL
            OR assignment.ends_on >= payment.operational_date
          )
        ORDER BY assignment.assigned_at DESC, assignment.id DESC
        LIMIT 1
      ) AS historical_assignment ON true
    )
    SELECT
      organization_record.id,
      classification,
      COUNT(*)::integer,
      reason
    FROM (
      SELECT
        CASE
          WHEN payment_evidence.responsible_user_id IS NOT NULL
            THEN 'RESPONSABLE_HISTORICO'
          WHEN payment_evidence.received_by IS NOT NULL
            THEN 'SOLO_REGISTRADOR_HEREDADO'
          ELSE 'SIN_EVIDENCIA'
        END AS classification,
        CASE
          WHEN payment_evidence.responsible_user_id IS NOT NULL
            THEN 'Responsable vigente en la fecha operativa.'
          WHEN payment_evidence.received_by IS NOT NULL
            THEN 'Existe registrador, pero no evidencia de quién recibió el cobro.'
          ELSE 'No existe cobrador explícito, registrador ni responsable histórico.'
        END AS reason
      FROM payment_evidence
    ) AS classified
    GROUP BY classification, reason;
  END LOOP;

  PERFORM set_config('app.tenant_id', '', true);
END
$$;

SELECT
  report.tenant_id,
  organization.name AS tenant_name,
  report.classification,
  report.payment_count,
  report.reason
FROM app_037_attribution_report AS report
JOIN organizations AS organization ON organization.id = report.tenant_id
ORDER BY organization.name, report.classification;

\echo ''
\echo 'La migración conserva received_by como dato heredado de registro.'
\echo 'No lo convierte automáticamente en cobrador cuando no existe evidencia.'

ROLLBACK;

