\set ON_ERROR_STOP on
BEGIN;

DO $test$
DECLARE
  tenant_a uuid := gen_random_uuid();
  tenant_b uuid := gen_random_uuid();
  collector_a uuid := gen_random_uuid();
  collector_b uuid := gen_random_uuid();
  visible_count integer;
  modified_count integer;
  permissions_a text[];
  permissions_b text[];
BEGIN
  INSERT INTO organizations (id, name, slug)
  VALUES
    (tenant_a, 'Roles tenant A', 'roles-a-' || tenant_a),
    (tenant_b, 'Roles tenant B', 'roles-b-' || tenant_b);

  PERFORM set_config('app.tenant_id', tenant_a::text, true);
  INSERT INTO roles (
    id, tenant_id, code, name, description, permissions, is_system
  )
  VALUES (
    collector_a, tenant_a, 'COLLECTOR', 'Cobrador',
    'Rol aislado A',
    ARRAY[
      'clients.view', 'loans.view', 'payments.view',
      'payments.create', 'portfolio.assigned'
    ]::text[],
    true
  );

  PERFORM set_config('app.tenant_id', tenant_b::text, true);
  INSERT INTO roles (
    id, tenant_id, code, name, description, permissions, is_system
  )
  VALUES (
    collector_b, tenant_b, 'COLLECTOR', 'Cobrador',
    'Rol aislado B',
    ARRAY[
      'clients.view', 'loans.view', 'payments.view',
      'payments.create', 'portfolio.assigned'
    ]::text[],
    true
  );

  -- El mismo nombre se admite en empresas diferentes, pero no dos veces
  -- dentro de la misma empresa.
  BEGIN
    INSERT INTO roles (tenant_id, code, name, permissions)
    VALUES (tenant_b, 'CUSTOM_DUPLICATE', 'Cobrador', ARRAY[]::text[]);
    RAISE EXCEPTION 'Se permitió un nombre de rol duplicado dentro del tenant';
  EXCEPTION
    WHEN unique_violation THEN NULL;
  END;

  PERFORM set_config('app.tenant_id', tenant_a::text, true);
  UPDATE roles
  SET permissions = array_append(permissions, 'clients.create')
  WHERE tenant_id = tenant_a AND id = collector_a;
  GET DIAGNOSTICS modified_count = ROW_COUNT;
  IF modified_count <> 1 THEN
    RAISE EXCEPTION 'No se pudo modificar el rol del tenant A';
  END IF;

  -- Un ID conocido de otra empresa continúa invisible e inmodificable.
  SELECT count(*) INTO visible_count
  FROM roles WHERE tenant_id = tenant_b AND id = collector_b;
  IF visible_count <> 0 THEN
    RAISE EXCEPTION 'RLS expuso el rol del tenant B al tenant A';
  END IF;
  UPDATE roles
  SET permissions = ARRAY['clients.edit']::text[]
  WHERE tenant_id = tenant_b AND id = collector_b;
  GET DIAGNOSTICS modified_count = ROW_COUNT;
  IF modified_count <> 0 THEN
    RAISE EXCEPTION 'Se modificó un rol de otra empresa mediante IDOR';
  END IF;

  SELECT permissions INTO permissions_a
  FROM roles WHERE tenant_id = tenant_a AND id = collector_a;
  IF NOT permissions_a @> ARRAY['clients.create']::text[]
     OR permissions_a @> ARRAY['clients.edit']::text[] THEN
    RAISE EXCEPTION 'Permisos inesperados en el cobrador del tenant A: %',
      permissions_a;
  END IF;

  PERFORM set_config('app.tenant_id', tenant_b::text, true);
  SELECT permissions INTO permissions_b
  FROM roles WHERE tenant_id = tenant_b AND id = collector_b;
  IF permissions_b @> ARRAY['clients.create']::text[]
     OR permissions_b @> ARRAY['clients.edit']::text[] THEN
    RAISE EXCEPTION 'La modificación del tenant A afectó al tenant B: %',
      permissions_b;
  END IF;

  RAISE NOTICE 'OK: permisos, nombres e IDOR de roles están aislados por tenant';
END
$test$;

ROLLBACK;
