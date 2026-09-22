BEGIN;

DO $$
DECLARE
  organization_row record;
BEGIN
  FOR organization_row IN
    SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', organization_row.id::text, true);

    INSERT INTO payment_receipts (
      tenant_id,
      payment_id,
      receipt_number,
      snapshot,
      generated_at
    )
    SELECT
      p.tenant_id,
      p.id,
      p.receipt_number,
      jsonb_build_object(
        'receiptNumber', p.receipt_number,
        'paymentDate', p.payment_date,
        'operationalDate', p.operational_date,
        'status', p.status,
        'classification', p.classification,
        'company', jsonb_build_object(
          'name', o.name,
          'legalName', o.legal_name,
          'taxId', o.tax_id,
          'phone', o.contact_phone,
          'address', o.address
        ),
        'client', jsonb_build_object(
          'name', c.first_name || ' ' || c.last_name,
          'documentNumber', c.document_number
        ),
        'loan', jsonb_build_object(
          'id', l.id,
          'number', l.loan_number
        ),
        'currency', p.currency,
        'amount', p.amount,
        'allocation', jsonb_build_object(
          'capital', 0,
          'interest', 0,
          'lateFee', 0,
          'charges', 0,
          'other', 0
        ),
        'balanceBefore', 0,
        'balanceAfter', 0,
        'nextPaymentDate', NULL,
        'overdueInstallmentsAfter', NULL,
        'method', p.method,
        'reference', p.reference,
        'receivedBy', u.name,
        'notes', p.notes,
        'legacyReconstructed', true,
        'historicalNotice',
          'Recibo reconstruido desde los datos persistidos del pago. La distribución, los saldos y el estado histórico de cuotas no estaban disponibles.'
      ),
      CURRENT_TIMESTAMP
    FROM payments p
    JOIN loans l
      ON l.tenant_id = p.tenant_id
     AND l.id = p.loan_id
    JOIN clients c
      ON c.tenant_id = l.tenant_id
     AND c.id = l.client_id
    JOIN organizations o
      ON o.id = p.tenant_id
    JOIN users u
      ON u.id = p.received_by
    WHERE p.tenant_id = organization_row.id
      AND NOT EXISTS (
        SELECT 1
        FROM payment_receipts receipt
        WHERE receipt.tenant_id = p.tenant_id
          AND receipt.payment_id = p.id
      )
    ON CONFLICT (tenant_id, payment_id) DO NOTHING;
  END LOOP;
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (17, 'reconstructed_receipts_for_legacy_payments')
ON CONFLICT (version) DO NOTHING;

COMMIT;
