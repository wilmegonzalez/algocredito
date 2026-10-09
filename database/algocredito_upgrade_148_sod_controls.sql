-- Segregación de funciones duradera (SOD-02 y SOD-03). Aditiva: dos tablas
-- nuevas, sin cambiar tablas, columnas, asientos, saldos ni reversos.
--
-- 1. `loan_term_edits`: quién produjo cada revisión de términos de un préstamo
--    y si fue un cambio material. Es la evidencia con la que el backend impide
--    que alguien apruebe condiciones que él mismo modificó. Antes vivía solo
--    en `audit_logs`, cuya bitácora no contable se purga a los 24 meses (147):
--    una solicitud pendiente más tiempo perdía la evidencia. Se escribe en la
--    misma transacción que la edición y es de solo añadir (guarda y, en
--    producción, sin UPDATE/DELETE para el runtime). Se rellena desde las
--    ediciones auditadas que existan; lo que no conste se trata como evidencia
--    incompleta (falla cerrado), nunca como «nadie editó». El ciclo de
--    aprobación vigente empieza en la última edición material que invalidó
--    una aprobación completa (`invalidated_approval`).
--
-- 2. `accounting_manual_reversal_requests`: el reverso de un asiento manual lo
--    solicita una persona y lo aprueba otra (también el propietario). La
--    solicitud no tiene efecto contable; al aprobar, el backend invoca el
--    reverso canónico (`reverseAccountingEvent`) en la misma transacción. Una
--    solicitud pendiente y un solo reverso aprobado por asiento; quien decide
--    nunca es quien solicitó.
\set ON_ERROR_STOP on
BEGIN;

CREATE TABLE IF NOT EXISTS loan_term_edits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  loan_id uuid NOT NULL,
  terms_revision integer NOT NULL,
  edited_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  material boolean NOT NULL,
  invalidated_approval boolean NOT NULL DEFAULT false,
  source varchar(20) NOT NULL DEFAULT 'EDIT',
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT loan_term_edits_loan_fk_148 FOREIGN KEY (tenant_id, loan_id)
    REFERENCES loans(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT loan_term_edits_revision_key_148 UNIQUE (tenant_id, loan_id, terms_revision),
  CONSTRAINT loan_term_edits_revision_valid_148 CHECK (terms_revision >= 2),
  CONSTRAINT loan_term_edits_source_valid_148 CHECK (source IN ('EDIT', 'AUDIT_BACKFILL')),
  CONSTRAINT loan_term_edits_invalidation_material_148 CHECK (NOT invalidated_approval OR material)
);
CREATE INDEX IF NOT EXISTS loan_term_edits_editor_148
  ON loan_term_edits (tenant_id, loan_id, edited_by);

CREATE TABLE IF NOT EXISTS accounting_manual_reversal_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  manual_entry_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  requested_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reason varchar(500) NOT NULL,
  accounting_date date,
  status varchar(12) NOT NULL DEFAULT 'PENDING',
  decided_by uuid REFERENCES users(id) ON DELETE RESTRICT,
  decided_at timestamptz,
  decision_reason varchar(500),
  reversal_journal_entry_id uuid,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT accounting_manual_reversal_entry_fk_148 FOREIGN KEY (tenant_id, manual_entry_id)
    REFERENCES accounting_manual_entries(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_manual_reversal_branch_fk_148 FOREIGN KEY (tenant_id, branch_id)
    REFERENCES branches(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_manual_reversal_journal_fk_148 FOREIGN KEY (tenant_id, reversal_journal_entry_id)
    REFERENCES accounting_journal_entries(tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_manual_reversal_reason_valid_148 CHECK (length(btrim(reason)) >= 3),
  CONSTRAINT accounting_manual_reversal_status_valid_148 CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  CONSTRAINT accounting_manual_reversal_two_people_148 CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CONSTRAINT accounting_manual_reversal_shape_148 CHECK (
    (status = 'PENDING' AND decided_by IS NULL AND decided_at IS NULL
      AND decision_reason IS NULL AND reversal_journal_entry_id IS NULL)
    OR (status = 'APPROVED' AND decided_by IS NOT NULL AND decided_at IS NOT NULL
      AND reversal_journal_entry_id IS NOT NULL)
    OR (status = 'REJECTED' AND decided_by IS NOT NULL AND decided_at IS NOT NULL
      AND length(btrim(coalesce(decision_reason, ''))) >= 3 AND reversal_journal_entry_id IS NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS accounting_manual_reversal_one_pending_148
  ON accounting_manual_reversal_requests (tenant_id, manual_entry_id) WHERE status = 'PENDING';
CREATE UNIQUE INDEX IF NOT EXISTS accounting_manual_reversal_one_approved_148
  ON accounting_manual_reversal_requests (tenant_id, manual_entry_id) WHERE status = 'APPROVED';
CREATE INDEX IF NOT EXISTS accounting_manual_reversal_status_148
  ON accounting_manual_reversal_requests (tenant_id, status, created_at DESC);

-- Aislamiento por empresa en ambas; la solicitud además hereda la sucursal de
-- su asiento, como el propio asiento manual (139).
DO $$
DECLARE relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY['loan_term_edits', 'accounting_manual_reversal_requests'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', relation_name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid)) WITH CHECK (tenant_id = (SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))', relation_name);
  END LOOP;
END $$;
DROP POLICY IF EXISTS branch_scope_restriction_148 ON accounting_manual_reversal_requests;
CREATE POLICY branch_scope_restriction_148 ON accounting_manual_reversal_requests
  AS RESTRICTIVE
  USING (
    (SELECT (COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true'))
    OR (SELECT (COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true'))
    OR branch_id = ANY ((SELECT COALESCE((string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ','))::uuid[], '{}'::uuid[]))::uuid[])
  )
  WITH CHECK (
    (SELECT (COALESCE(NULLIF(current_setting('app.branch_scope_enabled', true), ''), 'false') <> 'true'))
    OR (SELECT (COALESCE(NULLIF(current_setting('app.branch_all', true), ''), 'false') = 'true'))
    OR branch_id = ANY ((SELECT COALESCE((string_to_array(NULLIF(current_setting('app.branch_ids', true), ''), ','))::uuid[], '{}'::uuid[]))::uuid[])
  );

-- La evidencia de ediciones no se corrige ni se borra.
CREATE OR REPLACE FUNCTION loan_term_edits_guard_148() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'LOAN_TERM_EDIT_IMMUTABLE' USING ERRCODE = 'P0001';
END $$;
DROP TRIGGER IF EXISTS loan_term_edits_guard_148 ON loan_term_edits;
CREATE TRIGGER loan_term_edits_guard_148
  BEFORE UPDATE OR DELETE ON loan_term_edits
  FOR EACH ROW EXECUTE FUNCTION loan_term_edits_guard_148();

-- Una solicitud nace PENDING con la sucursal de su asiento; solo pasa una vez
-- a APPROVED o REJECTED y no se borra.
CREATE OR REPLACE FUNCTION accounting_manual_reversal_guard_148() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE entry_branch uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING_REVERSAL_REQUEST_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT branch_id INTO entry_branch FROM public.accounting_manual_entries
     WHERE tenant_id = NEW.tenant_id AND id = NEW.manual_entry_id;
    IF NEW.status <> 'PENDING' OR entry_branch IS DISTINCT FROM NEW.branch_id THEN
      RAISE EXCEPTION 'ACCOUNTING_REVERSAL_REQUEST_INVALID' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'PENDING' OR NEW.status = 'PENDING'
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.manual_entry_id IS DISTINCT FROM OLD.manual_entry_id
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.accounting_date IS DISTINCT FROM OLD.accounting_date
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ACCOUNTING_REVERSAL_REQUEST_IMMUTABLE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS accounting_manual_reversal_guard_148 ON accounting_manual_reversal_requests;
CREATE TRIGGER accounting_manual_reversal_guard_148
  BEFORE INSERT OR UPDATE OR DELETE ON accounting_manual_reversal_requests
  FOR EACH ROW EXECUTE FUNCTION accounting_manual_reversal_guard_148();

-- Relleno desde las ediciones auditadas que todavía existan. Sin la marca de
-- cambio material (anterior a esta versión) se toma como material: falla
-- cerrado. Se recorre empresa por empresa con su contexto de RLS: la
-- migración corre sin BYPASSRLS.
DO $$
DECLARE organization_id uuid;
BEGIN
  FOR organization_id IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', organization_id::text, true);
    INSERT INTO loan_term_edits (tenant_id, loan_id, terms_revision, edited_by, material,
                                 invalidated_approval, source, created_at)
    SELECT DISTINCT ON (event.entity_id, (event.metadata->'next'->>'termsRevision')::int)
           event.tenant_id, event.entity_id, (event.metadata->'next'->>'termsRevision')::int,
           event.user_id,
           COALESCE((event.metadata->>'sensitiveChanged')::boolean, true),
           -- Una aprobación completa solo se invalidó si el préstamo ya estaba
           -- aprobado: `approvalInvalidated` de la auditoría también es
           -- verdadero en ediciones de solicitudes todavía pendientes.
           COALESCE((event.metadata->>'sensitiveChanged')::boolean, true)
             AND event.metadata->'previous'->>'status' IN ('APPROVED_PENDING_DOCUMENTS', 'READY_FOR_DISBURSEMENT'),
           'AUDIT_BACKFILL', event.created_at
      FROM audit_logs event
      JOIN loans loan ON loan.tenant_id = event.tenant_id AND loan.id = event.entity_id
     WHERE event.tenant_id = organization_id
       AND event.action = 'LOAN_UPDATED' AND event.entity_type = 'loan'
       AND event.user_id IS NOT NULL
       AND (event.metadata->'next'->>'termsRevision') ~ '^[0-9]+$'
       AND (event.metadata->'next'->>'termsRevision')::int BETWEEN 2 AND loan.terms_revision
     ORDER BY event.entity_id, (event.metadata->'next'->>'termsRevision')::int, event.created_at
    ON CONFLICT (tenant_id, loan_id, terms_revision) DO NOTHING;
  END LOOP;
END $$;

INSERT INTO schema_migrations(version,name) VALUES(148,'sod_controls') ON CONFLICT(version) DO NOTHING;
COMMIT;
