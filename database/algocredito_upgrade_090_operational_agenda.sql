-- PrestaFlow 090: agenda operativa.
--
-- La tabla guarda únicamente trabajo manual. Cuotas, promesas, solicitudes y
-- gestiones siguen en sus tablas canónicas y se agregan al consultar Agenda.
-- Así no nace un segundo calendario financiero ni información duplicada.
\set ON_ERROR_STOP on

BEGIN;

-- Necesaria para una FK compuesta que impida relacionar una tarea con un
-- empleado de otra empresa incluso ante un INSERT directo.
CREATE UNIQUE INDEX IF NOT EXISTS employees_tenant_id_090
  ON employees (tenant_id, id);

CREATE TABLE IF NOT EXISTS agenda_tasks (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  title varchar(160) NOT NULL CHECK (length(btrim(title)) >= 3),
  description varchar(2000),
  task_type varchar(20) NOT NULL DEFAULT 'TASK' CHECK (
    task_type IN ('TASK', 'CALL', 'VISIT', 'FOLLOW_UP', 'REMINDER')
  ),
  status varchar(20) NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'COMPLETED', 'CANCELED')
  ),
  priority varchar(20) NOT NULL DEFAULT 'NORMAL' CHECK (
    priority IN ('LOW', 'NORMAL', 'HIGH', 'CRITICAL')
  ),
  scheduled_for timestamptz NOT NULL,
  client_id uuid,
  loan_id uuid,
  application_id uuid,
  employee_id uuid,
  assigned_to_user_id uuid,
  branch_id uuid NOT NULL,
  created_by uuid NOT NULL,
  completed_by uuid,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, client_id) REFERENCES clients(tenant_id, id),
  FOREIGN KEY (tenant_id, loan_id) REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, application_id) REFERENCES loans(tenant_id, id),
  FOREIGN KEY (tenant_id, employee_id) REFERENCES employees(tenant_id, id),
  FOREIGN KEY (tenant_id, assigned_to_user_id)
    REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, completed_by) REFERENCES memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id),
  CONSTRAINT agenda_tasks_completion_090 CHECK (
    (status = 'COMPLETED' AND completed_at IS NOT NULL AND completed_by IS NOT NULL)
    OR (status <> 'COMPLETED' AND completed_at IS NULL AND completed_by IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS agenda_tasks_due_090
  ON agenda_tasks (tenant_id, status, scheduled_for);
CREATE INDEX IF NOT EXISTS agenda_tasks_assignee_090
  ON agenda_tasks (tenant_id, assigned_to_user_id, status, scheduled_for);
CREATE INDEX IF NOT EXISTS agenda_tasks_client_090
  ON agenda_tasks (tenant_id, client_id, scheduled_for DESC)
  WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS agenda_tasks_loan_090
  ON agenda_tasks (tenant_id, loan_id, scheduled_for DESC)
  WHERE loan_id IS NOT NULL;

DROP TRIGGER IF EXISTS agenda_tasks_updated_at ON agenda_tasks;
CREATE TRIGGER agenda_tasks_updated_at
BEFORE UPDATE ON agenda_tasks
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE agenda_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE agenda_tasks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON agenda_tasks;
CREATE POLICY tenant_isolation ON agenda_tasks
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Roles existentes reciben capacidades equivalentes a sus responsabilidades.
-- `roles` fuerza RLS: se entra tenant por tenant; un UPDATE global no vería
-- ninguna fila y dejaría instalaciones existentes sin acceso a Agenda.
DO $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT organization.id FROM organizations AS organization ORDER BY organization.id
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);

    UPDATE roles
    SET permissions = ARRAY(
      SELECT DISTINCT permission
      FROM unnest(permissions || ARRAY[
        'agenda.view', 'agenda.create', 'agenda.edit', 'agenda.complete', 'agenda.assign'
      ]::text[]) AS permission
      ORDER BY permission
    ), updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = organization_record.id AND is_system = true AND code = 'ADMIN';

    UPDATE roles
    SET permissions = ARRAY(
      SELECT DISTINCT permission
      FROM unnest(permissions || ARRAY[
        'agenda.view', 'agenda.create', 'agenda.edit', 'agenda.complete'
      ]::text[]) AS permission
      ORDER BY permission
    ), updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = organization_record.id AND is_system = true AND code = 'COLLECTOR';

    UPDATE roles
    SET permissions = ARRAY(
      SELECT DISTINCT permission
      FROM unnest(permissions || ARRAY['agenda.view']::text[]) AS permission
      ORDER BY permission
    ), updated_at = CURRENT_TIMESTAMP
    WHERE tenant_id = organization_record.id AND is_system = true AND code = 'VIEWER';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

INSERT INTO schema_migrations (version, name)
VALUES (90, 'operational_agenda')
ON CONFLICT (version) DO NOTHING;

COMMIT;
