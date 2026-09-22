-- PrestaFlow 055: separación explícita entre perfil operativo de cajero y
-- permisos (RBAC).
--
-- La condición de cajero nunca se infiere del rol ni de los permisos
-- asignados: es exclusivamente la asignación activa y vigente en
-- cash_register_assignments. Esta migración completa esa asignación con los
-- dos campos que le faltaban para ser un perfil operativo completo:
--
--   vault_id          bóveda de la sucursal a la que queda ligado el cajero
--                      (misma sucursal + moneda de su caja). Se resuelve con
--                      el mismo patrón "obtener o crear" que usa fondeo y
--                      apertura de custodia, así que un cajero puede
--                      asignarse aunque la bóveda de su sucursal nunca se
--                      haya fondeado todavía.
--   effective_from/
--   effective_until   ventana de vigencia. `status` sigue siendo el campo
--                      auditado y explícito de habilitar/deshabilitar; la
--                      vigencia es una ventana adicional de elegibilidad
--                      operativa (por ejemplo, una asignación programada
--                      para la próxima semana) que se evalúa junto al
--                      estado, nunca lo reemplaza ni lo cambia
--                      automáticamente.
BEGIN;

ALTER TABLE cash_register_assignments
  ADD COLUMN IF NOT EXISTS vault_id uuid,
  ADD COLUMN IF NOT EXISTS effective_from date,
  ADD COLUMN IF NOT EXISTS effective_until date;

-- ---------------------------------------------------------------------------
-- Backfill por tenant: cada operación corre bajo su propio contexto porque
-- cash_branch_vaults fuerza RLS y el rol de migración no tiene BYPASSRLS
-- (mismo patrón que las migraciones 049 y 052).
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT id FROM organizations ORDER BY id
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);

    INSERT INTO cash_branch_vaults (tenant_id, branch_id, currency, created_by)
    SELECT DISTINCT
      assignment.tenant_id, assignment.branch_id, assignment.currency,
      assignment.assigned_by
    FROM cash_register_assignments AS assignment
    WHERE assignment.tenant_id = organization_record.id
    ON CONFLICT (tenant_id, branch_id, currency) DO NOTHING;

    UPDATE cash_register_assignments AS assignment
    SET vault_id = vault.id
    FROM cash_branch_vaults AS vault
    WHERE assignment.tenant_id = organization_record.id
      AND vault.tenant_id = assignment.tenant_id
      AND vault.branch_id = assignment.branch_id
      AND vault.currency = assignment.currency
      AND assignment.vault_id IS NULL;

    UPDATE cash_register_assignments
    SET effective_from = assigned_at::date
    WHERE tenant_id = organization_record.id
      AND effective_from IS NULL;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END
$$;

ALTER TABLE cash_register_assignments
  ALTER COLUMN vault_id SET NOT NULL,
  ALTER COLUMN effective_from SET NOT NULL,
  ALTER COLUMN effective_from SET DEFAULT CURRENT_DATE;

ALTER TABLE cash_register_assignments
  DROP CONSTRAINT IF EXISTS cash_register_assignments_vault_fk_055;
ALTER TABLE cash_register_assignments
  ADD CONSTRAINT cash_register_assignments_vault_fk_055
    FOREIGN KEY (tenant_id, vault_id)
    REFERENCES cash_branch_vaults (tenant_id, id)
    ON DELETE RESTRICT;

ALTER TABLE cash_register_assignments
  DROP CONSTRAINT IF EXISTS cash_register_assignments_vigencia_055;
ALTER TABLE cash_register_assignments
  ADD CONSTRAINT cash_register_assignments_vigencia_055 CHECK (
    effective_until IS NULL OR effective_until >= effective_from
  );

CREATE INDEX IF NOT EXISTS cash_register_assignments_vault_055
  ON cash_register_assignments (tenant_id, vault_id, status);

-- ---------------------------------------------------------------------------
-- La secuencia propia del cajero (cash_cashier_sequences, migración 053) ya
-- es un contador único por tenant+cajero protegido con bloqueo de fila; se
-- mantiene deliberadamente a ese alcance (y no por sucursal+caja) para que
-- el historial de jornadas de un cajero sea continuo incluso si se le
-- traslada de caja, en vez de reiniciarse en cada traslado.
-- ---------------------------------------------------------------------------

INSERT INTO schema_migrations (version, name)
VALUES (55, 'cashier_operational_profile')
ON CONFLICT (version) DO NOTHING;

COMMIT;
