\set ON_ERROR_STOP on

BEGIN;

CREATE OR REPLACE FUNCTION create_main_branch_for_tenant_044()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM set_config('app.tenant_id', NEW.id::text, true);
  INSERT INTO branches (
    tenant_id, code, name, description, is_main, status,
    phone, email, address, timezone, created_by
  )
  VALUES (
    NEW.id,
    'PRINCIPAL',
    'Sucursal principal',
    'Sucursal creada automáticamente para la empresa.',
    true,
    'ACTIVE',
    NEW.contact_phone,
    NEW.contact_email,
    NEW.address,
    NEW.timezone,
    NULL
  )
  ON CONFLICT (tenant_id, code) DO NOTHING;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS create_main_branch_for_tenant_044 ON organizations;
CREATE TRIGGER create_main_branch_for_tenant_044
AFTER INSERT ON organizations
FOR EACH ROW
EXECUTE FUNCTION create_main_branch_for_tenant_044();

CREATE OR REPLACE FUNCTION assign_main_branch_to_member_044()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  main_branch_id uuid;
  assignment_id uuid;
BEGIN
  SELECT branch.id
    INTO main_branch_id
  FROM branches AS branch
  WHERE branch.tenant_id = NEW.tenant_id
    AND branch.is_main = true
    AND branch.status = 'ACTIVE'
    AND branch.archived_at IS NULL
  LIMIT 1;

  IF main_branch_id IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '23514',
      CONSTRAINT = 'membership_main_branch_required_044',
      MESSAGE = 'The tenant has no active main branch';
  END IF;

  UPDATE branches
  SET created_by = COALESCE(created_by, NEW.user_id)
  WHERE tenant_id = NEW.tenant_id
    AND id = main_branch_id;

  INSERT INTO user_branch_assignments (
    tenant_id, user_id, branch_id, is_primary, assigned_by
  )
  VALUES (
    NEW.tenant_id,
    NEW.user_id,
    main_branch_id,
    true,
    NEW.user_id
  )
  ON CONFLICT (tenant_id, user_id, branch_id)
    WHERE revoked_at IS NULL
  DO NOTHING
  RETURNING id INTO assignment_id;

  IF assignment_id IS NOT NULL THEN
    INSERT INTO audit_logs (
      tenant_id, user_id, action, entity_type, entity_id, metadata
    )
    VALUES (
      NEW.tenant_id,
      NEW.user_id,
      'USER_BRANCH_AUTO_ASSIGNED',
      'membership',
      NEW.id,
      jsonb_build_object(
        'branchId', main_branch_id,
        'isPrimary', true,
        'source', 'NEW_MEMBERSHIP_DEFAULT'
      )
    );
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS assign_main_branch_to_member_044 ON memberships;
CREATE TRIGGER assign_main_branch_to_member_044
AFTER INSERT ON memberships
FOR EACH ROW
EXECUTE FUNCTION assign_main_branch_to_member_044();

INSERT INTO schema_migrations (version, name)
VALUES (44, 'default_branch_for_new_tenants_and_members')
ON CONFLICT (version) DO NOTHING;

COMMIT;
