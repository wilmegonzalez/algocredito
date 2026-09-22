-- AlgoCrédito 125: ciclo de vida histórico de la asignación cajero-caja.
-- Una asignación finalizada queda inmutable como historia; una nueva etapa
-- nace en otra fila. La unicidad del cajero activo aplica a toda la empresa,
-- no por moneda. No toca jornadas, efectivo, movimientos ni contabilidad.
\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  empresa record;
BEGIN
  FOR empresa IN SELECT id FROM organizations ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    IF EXISTS (
      SELECT 1
      FROM cash_register_assignments
      WHERE tenant_id = empresa.id AND status = 'ACTIVE'
      GROUP BY cashier_user_id
      HAVING count(*) > 1
    ) THEN
      RAISE EXCEPTION
        'MIGRATION 125: empresa % tiene cajeros con más de una caja activa',
        empresa.id;
    END IF;
  END LOOP;
END
$$;

DROP INDEX IF EXISTS cash_register_assignments_one_active_cashier_052;
CREATE UNIQUE INDEX IF NOT EXISTS cash_register_assignments_one_active_cashier_125
  ON cash_register_assignments (tenant_id, cashier_user_id)
  WHERE status = 'ACTIVE';

INSERT INTO schema_migrations (version, name)
VALUES (125, 'cashier_assignment_lifecycle')
ON CONFLICT (version) DO NOTHING;

COMMIT;
