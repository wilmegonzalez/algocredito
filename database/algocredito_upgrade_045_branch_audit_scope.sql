\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS branch_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'audit_logs_branch_fk_045'
  ) THEN
    ALTER TABLE audit_logs
      ADD CONSTRAINT audit_logs_branch_fk_045
      FOREIGN KEY (tenant_id, branch_id)
      REFERENCES branches(tenant_id, id)
      ON DELETE RESTRICT;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS audit_logs_tenant_branch_created_045
  ON audit_logs (tenant_id, branch_id, created_at DESC, id DESC);

-- Solo se completan relaciones históricas determinísticas. No se atribuyen
-- clientes o préstamos usando su sucursal actual porque una transferencia
-- posterior podría falsear el evento original.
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

    UPDATE audit_logs AS audit
    SET branch_id = payment.collection_branch_id
    FROM payments AS payment
    WHERE audit.tenant_id = organization_record.id
      AND payment.tenant_id = organization_record.id
      AND audit.entity_type = 'payment'
      AND audit.entity_id = payment.id
      AND audit.branch_id IS NULL;

    UPDATE audit_logs AS audit
    SET branch_id = branch.id
    FROM branches AS branch
    WHERE audit.tenant_id = organization_record.id
      AND branch.tenant_id = organization_record.id
      AND audit.entity_type = 'branch'
      AND audit.entity_id = branch.id
      AND audit.branch_id IS NULL;

    UPDATE audit_logs AS audit
    SET branch_id = branch.id
    FROM branches AS branch
    WHERE audit.tenant_id = organization_record.id
      AND branch.tenant_id = organization_record.id
      AND audit.branch_id IS NULL
      AND branch.id = CASE
        WHEN COALESCE(
          audit.metadata->>'collectionBranchId',
          audit.metadata->>'newBranchId',
          audit.metadata->>'servicingBranchId',
          audit.metadata->>'originBranchId',
          audit.metadata->>'branchId'
        ) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        THEN COALESCE(
          audit.metadata->>'collectionBranchId',
          audit.metadata->>'newBranchId',
          audit.metadata->>'servicingBranchId',
          audit.metadata->>'originBranchId',
          audit.metadata->>'branchId'
        )::uuid
        ELSE NULL::uuid
      END;
  END LOOP;

  PERFORM set_config('app.tenant_id', '', true);
END
$$;

INSERT INTO schema_migrations (version, name)
VALUES (45, 'branch_audit_scope')
ON CONFLICT (version) DO NOTHING;

COMMIT;
