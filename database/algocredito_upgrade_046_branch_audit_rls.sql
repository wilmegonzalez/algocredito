\set ON_ERROR_STOP on

BEGIN;

-- La auditoría conserva eventos globales de seguridad sin sucursal. Los
-- recursos operativos solo son visibles cuando su sucursal está autorizada.
DROP POLICY IF EXISTS branch_scope_select_046 ON audit_logs;
CREATE POLICY branch_scope_select_046 ON audit_logs
AS RESTRICTIVE
FOR SELECT
USING (
  branch_scope_allows_043(branch_id)
  OR (
    branch_id IS NULL
    AND entity_type NOT IN (
      'client', 'loan', 'payment', 'receipt', 'contract',
      'document', 'guarantee', 'collection'
    )
  )
);

INSERT INTO schema_migrations (version, name)
VALUES (46, 'branch_audit_restrictive_rls')
ON CONFLICT (version) DO NOTHING;

COMMIT;
