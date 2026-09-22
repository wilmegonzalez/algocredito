-- PrestaFlow 067: conciliación financiera y cierre de la fecha operativa.
--
-- Dos piezas que faltaban para operar de verdad:
--
--   1. Un detector de inconsistencias entre módulos. Hasta ahora cada módulo
--      calculaba bien lo suyo, pero nadie comprobaba que la amortización, los
--      pagos, su distribución, los recibos y los desembolsos contaran la
--      misma historia. Una diferencia solo aparecía cuando alguien la veía.
--
--   2. El cierre de la fecha operativa. Sin él, cualquier operación podía
--      fecharse en un día ya reportado.
--
-- Ninguna de las dos corrige dinero por su cuenta: detectan, registran y
-- bloquean. Una cifra confirmada solo se arregla con un reverso o un
-- movimiento compensatorio, que es lo que ya hace el resto del sistema.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Hallazgos de conciliación.
--
-- Append-only en lo esencial: un hallazgo no se edita ni se borra, solo
-- cambia su estado de revisión. Así el histórico de lo que se detectó y
-- cuándo permanece aunque el dato de origen ya se haya compensado.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS financial_reconciliation_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  branch_id uuid,
  client_id uuid,
  loan_id uuid,
  payment_id uuid,
  finding_type varchar(60) NOT NULL,
  severity varchar(20) NOT NULL,
  expected_amount numeric(18,2),
  found_amount numeric(18,2),
  difference_amount numeric(18,2),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  detected_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  operational_date date NOT NULL,
  review_status varchar(30) NOT NULL DEFAULT 'PENDING_REVIEW',
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_notes text,
  resolution_reference uuid,
  /**
   * Identifica el hallazgo por su causa, no por el momento en que se
   * detectó: volver a pasar el detector actualiza el mismo registro en vez
   * de acumular duplicados del mismo problema.
   */
  fingerprint varchar(200) NOT NULL,
  CONSTRAINT financial_finding_severity_valid_067 CHECK (
    severity IN ('INFO', 'WARNING', 'CRITICAL')
  ),
  CONSTRAINT financial_finding_review_status_valid_067 CHECK (
    review_status IN (
      'PENDING_REVIEW', 'UNDER_REVIEW', 'RESOLVED', 'ACCEPTED', 'FALSE_POSITIVE'
    )
  ),
  CONSTRAINT financial_finding_reviewed_state_067 CHECK (
    (
      review_status IN ('PENDING_REVIEW', 'UNDER_REVIEW')
      AND reviewed_at IS NULL AND reviewed_by IS NULL
    )
    OR (
      review_status IN ('RESOLVED', 'ACCEPTED', 'FALSE_POSITIVE')
      AND reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL
      AND length(btrim(COALESCE(review_notes, ''))) >= 5
    )
  ),
  CONSTRAINT financial_finding_tenant_fingerprint_key_067
    UNIQUE (tenant_id, fingerprint)
);

CREATE INDEX IF NOT EXISTS financial_finding_pending_067
  ON financial_reconciliation_findings (tenant_id, severity, detected_at DESC)
  WHERE review_status IN ('PENDING_REVIEW', 'UNDER_REVIEW');

CREATE INDEX IF NOT EXISTS financial_finding_loan_067
  ON financial_reconciliation_findings (tenant_id, loan_id)
  WHERE loan_id IS NOT NULL;

ALTER TABLE financial_reconciliation_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE financial_reconciliation_findings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON financial_reconciliation_findings;
CREATE POLICY tenant_isolation ON financial_reconciliation_findings
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Un hallazgo nunca se borra: es la prueba de que algo se detectó.
CREATE OR REPLACE FUNCTION financial_finding_no_delete_067()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION USING
    ERRCODE = 'P0001',
    MESSAGE = 'Un hallazgo de conciliación no se elimina: '
      || 'se revisa y se resuelve dejando constancia.';
END
$$;

DROP TRIGGER IF EXISTS financial_finding_no_delete_067
  ON financial_reconciliation_findings;
CREATE TRIGGER financial_finding_no_delete_067
BEFORE DELETE ON financial_reconciliation_findings
FOR EACH ROW
EXECUTE FUNCTION financial_finding_no_delete_067();

-- ---------------------------------------------------------------------------
-- 2. Cierre de la fecha operativa.
--
-- No exige que la empresa use Caja: una que solo registra pagos manuales
-- cierra su día igual. Reabrir queda registrado con motivo y responsable.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS operational_day_closures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  operational_date date NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'CLOSED',
  closed_by uuid NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closing_notes text,
  /** Foto de lo que había ese día: se conserva aunque luego se reabra. */
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  reopened_by uuid,
  reopened_at timestamptz,
  reopen_reason text,
  CONSTRAINT operational_day_status_valid_067 CHECK (
    status IN ('CLOSED', 'REOPENED')
  ),
  CONSTRAINT operational_day_reopen_state_067 CHECK (
    (status = 'CLOSED' AND reopened_at IS NULL AND reopened_by IS NULL)
    OR (
      status = 'REOPENED'
      AND reopened_at IS NOT NULL AND reopened_by IS NOT NULL
      AND length(btrim(COALESCE(reopen_reason, ''))) >= 10
    )
  ),
  CONSTRAINT operational_day_tenant_date_key_067
    UNIQUE (tenant_id, operational_date)
);

CREATE INDEX IF NOT EXISTS operational_day_closed_067
  ON operational_day_closures (tenant_id, operational_date DESC)
  WHERE status = 'CLOSED';

ALTER TABLE operational_day_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE operational_day_closures FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON operational_day_closures;
CREATE POLICY tenant_isolation ON operational_day_closures
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

/**
 * ¿Está cerrada esta fecha para esta empresa?
 *
 * La consultan los disparadores que bloquean operaciones retroactivas y el
 * backend antes de aceptar una fecha operativa.
 */
CREATE OR REPLACE FUNCTION operational_day_is_closed_067(
  target_tenant_id uuid,
  target_date date
)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM operational_day_closures AS closure
    WHERE closure.tenant_id = target_tenant_id
      AND closure.operational_date = target_date
      AND closure.status = 'CLOSED'
  );
$$;

-- ---------------------------------------------------------------------------
-- 3. Retroactividad: ninguna operación nueva cae en un día cerrado.
--
-- Se aplica en la base, no solo en la aplicación: un camino que no pase por
-- el backend tampoco puede fechar en un día ya reportado. Solo afecta a
-- filas nuevas; lo ya registrado no se toca.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION reject_closed_operational_day_067()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF operational_day_is_closed_067(NEW.tenant_id, NEW.operational_date) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'P0001',
      CONSTRAINT = 'operational_day_closed_067',
      MESSAGE = 'La fecha operativa ' || NEW.operational_date
        || ' está cerrada. Reábrela con motivo antes de registrar '
        || 'operaciones con esa fecha.';
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS payments_reject_closed_day_067 ON payments;
CREATE TRIGGER payments_reject_closed_day_067
BEFORE INSERT ON payments
FOR EACH ROW
EXECUTE FUNCTION reject_closed_operational_day_067();

DROP TRIGGER IF EXISTS disbursements_reject_closed_day_067 ON loan_disbursements;
CREATE TRIGGER disbursements_reject_closed_day_067
BEFORE INSERT ON loan_disbursements
FOR EACH ROW
EXECUTE FUNCTION reject_closed_operational_day_067();

-- ---------------------------------------------------------------------------
-- 4. Detector de inconsistencias.
--
-- Compara lo que cada módulo afirma. Devuelve filas; **no** modifica ningún
-- importe: corregir dinero confirmado es siempre una decisión humana que se
-- ejecuta con un reverso o un movimiento compensatorio.
--
-- Los importes se comparan en numeric, nunca en punto flotante.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION detect_financial_inconsistencies_067(
  target_tenant_id uuid
)
RETURNS TABLE (
  finding_type varchar(60),
  severity varchar(20),
  branch_id uuid,
  client_id uuid,
  loan_id uuid,
  payment_id uuid,
  expected_amount numeric(18,2),
  found_amount numeric(18,2),
  difference_amount numeric(18,2),
  detail jsonb,
  fingerprint varchar(200)
)
LANGUAGE sql
STABLE
AS $$
  -- a) Un pago confirmado sin distribución: no se sabe a qué se aplicó.
  SELECT
    'PAYMENT_WITHOUT_ALLOCATION'::varchar(60),
    'CRITICAL'::varchar(20),
    payment.collection_branch_id,
    loan.client_id,
    payment.loan_id,
    payment.id,
    payment.amount,
    0::numeric(18,2),
    payment.amount,
    jsonb_build_object(
      'receiptNumber', payment.receipt_number,
      'operationalDate', payment.operational_date
    ),
    ('PAYMENT_WITHOUT_ALLOCATION:' || payment.id)::varchar(200)
  FROM payments AS payment
  JOIN loans AS loan
    ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
  WHERE payment.tenant_id = target_tenant_id
    AND payment.status = 'CONFIRMED'
    AND NOT EXISTS (
      SELECT 1 FROM payment_allocations AS allocation
      WHERE allocation.tenant_id = payment.tenant_id
        AND allocation.payment_id = payment.id
    )

  UNION ALL

  -- b) La distribución no suma el importe del pago.
  SELECT
    'ALLOCATION_SUM_MISMATCH'::varchar(60),
    'CRITICAL'::varchar(20),
    payment.collection_branch_id,
    loan.client_id,
    payment.loan_id,
    payment.id,
    payment.amount,
    allocated.total,
    payment.amount - allocated.total,
    jsonb_build_object(
      'receiptNumber', payment.receipt_number,
      'operationalDate', payment.operational_date
    ),
    ('ALLOCATION_SUM_MISMATCH:' || payment.id)::varchar(200)
  FROM payments AS payment
  JOIN loans AS loan
    ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
  JOIN LATERAL (
    SELECT COALESCE(SUM(allocation.amount), 0)::numeric(18,2) AS total
    FROM payment_allocations AS allocation
    WHERE allocation.tenant_id = payment.tenant_id
      AND allocation.payment_id = payment.id
  ) AS allocated ON true
  WHERE payment.tenant_id = target_tenant_id
    AND payment.status = 'CONFIRMED'
    AND allocated.total <> 0
    AND allocated.total <> payment.amount

  UNION ALL

  -- c) Las partes de una distribución no suman su propio total.
  SELECT
    'ALLOCATION_BREAKDOWN_MISMATCH'::varchar(60),
    'CRITICAL'::varchar(20),
    payment.collection_branch_id,
    loan.client_id,
    payment.loan_id,
    payment.id,
    allocation.amount,
    (
      allocation.principal_amount + allocation.interest_amount
      + allocation.late_fee_amount + allocation.charges_amount
      + allocation.other_amount
    )::numeric(18,2),
    allocation.amount - (
      allocation.principal_amount + allocation.interest_amount
      + allocation.late_fee_amount + allocation.charges_amount
      + allocation.other_amount
    )::numeric(18,2),
    jsonb_build_object(
      'allocationId', allocation.id,
      'installmentNumber', allocation.installment_number_snapshot
    ),
    ('ALLOCATION_BREAKDOWN_MISMATCH:' || allocation.id)::varchar(200)
  FROM payment_allocations AS allocation
  JOIN payments AS payment
    ON payment.tenant_id = allocation.tenant_id
   AND payment.id = allocation.payment_id
  JOIN loans AS loan
    ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
  WHERE allocation.tenant_id = target_tenant_id
    AND payment.status = 'CONFIRMED'
    AND allocation.amount <> (
      allocation.principal_amount + allocation.interest_amount
      + allocation.late_fee_amount + allocation.charges_amount
      + allocation.other_amount
    )

  UNION ALL

  -- d) Un pago confirmado sin recibo emitido.
  SELECT
    'PAYMENT_WITHOUT_RECEIPT'::varchar(60),
    'WARNING'::varchar(20),
    payment.collection_branch_id,
    loan.client_id,
    payment.loan_id,
    payment.id,
    NULL::numeric(18,2),
    NULL::numeric(18,2),
    NULL::numeric(18,2),
    jsonb_build_object(
      'receiptNumber', payment.receipt_number,
      'operationalDate', payment.operational_date
    ),
    ('PAYMENT_WITHOUT_RECEIPT:' || payment.id)::varchar(200)
  FROM payments AS payment
  JOIN loans AS loan
    ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
  WHERE payment.tenant_id = target_tenant_id
    AND payment.status = 'CONFIRMED'
    AND NOT EXISTS (
      SELECT 1 FROM payment_receipts AS receipt
      WHERE receipt.tenant_id = payment.tenant_id
        AND receipt.payment_id = payment.id
    )

  UNION ALL

  -- e) Un recibo cuyo pago dejó de estar confirmado: el recibo se conserva,
  --    pero la anulación debe haber quedado reflejada en algún reverso.
  SELECT
    'RECEIPT_WITHOUT_CONFIRMED_PAYMENT'::varchar(60),
    'WARNING'::varchar(20),
    payment.collection_branch_id,
    loan.client_id,
    payment.loan_id,
    payment.id,
    NULL::numeric(18,2),
    NULL::numeric(18,2),
    NULL::numeric(18,2),
    jsonb_build_object(
      'receiptNumber', receipt.receipt_number,
      'paymentStatus', payment.status
    ),
    ('RECEIPT_WITHOUT_CONFIRMED_PAYMENT:' || receipt.id)::varchar(200)
  FROM payment_receipts AS receipt
  JOIN payments AS payment
    ON payment.tenant_id = receipt.tenant_id AND payment.id = receipt.payment_id
  JOIN loans AS loan
    ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
  WHERE receipt.tenant_id = target_tenant_id
    AND payment.status <> 'CONFIRMED'
    AND payment.voided_at IS NULL

  UNION ALL

  -- f) La amortización no suma el total a pagar del préstamo.
  SELECT
    'SCHEDULE_TOTAL_MISMATCH'::varchar(60),
    'CRITICAL'::varchar(20),
    loan.servicing_branch_id,
    loan.client_id,
    loan.id,
    NULL::uuid,
    loan.total_payable,
    schedule.total,
    loan.total_payable - schedule.total,
    jsonb_build_object(
      'loanNumber', loan.loan_number,
      'installments', schedule.count
    ),
    ('SCHEDULE_TOTAL_MISMATCH:' || loan.id)::varchar(200)
  FROM loans AS loan
  JOIN LATERAL (
    SELECT COALESCE(SUM(installment.total_amount), 0)::numeric(18,2) AS total,
           COUNT(*)::int AS count
    FROM installments AS installment
    WHERE installment.tenant_id = loan.tenant_id
      AND installment.loan_id = loan.id
      AND installment.is_active = true
  ) AS schedule ON true
  WHERE loan.tenant_id = target_tenant_id
    AND schedule.count > 0
    AND loan.status NOT IN ('DRAFT', 'CANCELED', 'REJECTED')
    AND schedule.total <> loan.total_payable

  UNION ALL

  -- g) Una cuota cobrada por encima de su importe.
  SELECT
    'INSTALLMENT_OVERPAID'::varchar(60),
    'CRITICAL'::varchar(20),
    loan.servicing_branch_id,
    loan.client_id,
    loan.id,
    NULL::uuid,
    installment.total_amount,
    installment.paid_amount,
    installment.paid_amount - installment.total_amount,
    jsonb_build_object(
      'loanNumber', loan.loan_number,
      'installmentNumber', installment.installment_number
    ),
    ('INSTALLMENT_OVERPAID:' || installment.id)::varchar(200)
  FROM installments AS installment
  JOIN loans AS loan
    ON loan.tenant_id = installment.tenant_id AND loan.id = installment.loan_id
  WHERE installment.tenant_id = target_tenant_id
    AND installment.is_active = true
    AND installment.paid_amount > installment.total_amount

  UNION ALL

  -- h) Un préstamo marcado como desembolsado sin desembolso confirmado.
  SELECT
    'DISBURSED_WITHOUT_CONFIRMATION'::varchar(60),
    'CRITICAL'::varchar(20),
    loan.servicing_branch_id,
    loan.client_id,
    loan.id,
    NULL::uuid,
    loan.principal,
    NULL::numeric(18,2),
    NULL::numeric(18,2),
    jsonb_build_object('loanNumber', loan.loan_number, 'status', loan.status),
    ('DISBURSED_WITHOUT_CONFIRMATION:' || loan.id)::varchar(200)
  FROM loans AS loan
  WHERE loan.tenant_id = target_tenant_id
    AND loan.status IN ('DISBURSED', 'ACTIVE', 'PAID')
    AND NOT EXISTS (
      SELECT 1 FROM loan_disbursements AS disbursement
      WHERE disbursement.tenant_id = loan.tenant_id
        AND disbursement.loan_id = loan.id
        AND disbursement.status = 'CONFIRMED'
        AND disbursement.reversed_at IS NULL
    );
$$;

INSERT INTO schema_migrations (version, name)
VALUES (67, 'financial_reconciliation_and_operational_day')
ON CONFLICT (version) DO NOTHING;

COMMIT;
