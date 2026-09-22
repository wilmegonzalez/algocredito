\set ON_ERROR_STOP on
BEGIN;

DO $test$
DECLARE
  tenant_a uuid := gen_random_uuid();
  tenant_b uuid := gen_random_uuid();
  organization_id uuid;
  permissions_a text[];
  permissions_b text[];
BEGIN
  INSERT INTO organizations (id, name, slug)
  VALUES
    (tenant_a, 'Permiso void A', 'void-a-' || tenant_a),
    (tenant_b, 'Permiso void B', 'void-b-' || tenant_b);

  PERFORM set_config('app.tenant_id', tenant_a::text, true);
  INSERT INTO roles (
    tenant_id, code, name, permissions, is_system
  )
  VALUES (
    tenant_a, 'ADMIN', 'Administrador',
    ARRAY['payments.view', 'payments.create']::text[], true
  );

  PERFORM set_config('app.tenant_id', tenant_b::text, true);
  INSERT INTO roles (
    tenant_id, code, name, permissions, is_system
  )
  VALUES (
    tenant_b, 'ADMIN', 'Administrador',
    ARRAY['payments.view', 'payments.void']::text[], true
  );

  -- Misma operación del upgrade 020, ejecutada dos veces para probar
  -- aislamiento e idempotencia.
  FOR pass IN 1..2 LOOP
    FOR organization_id IN
      SELECT id FROM organizations
      WHERE id IN (tenant_a, tenant_b)
      ORDER BY id
    LOOP
      PERFORM set_config('app.tenant_id', organization_id::text, true);
      UPDATE roles
      SET permissions = ARRAY(
            SELECT DISTINCT permission
            FROM unnest(
              permissions || ARRAY['payments.void']::text[]
            ) AS permission
            ORDER BY permission
          )
      WHERE tenant_id = organization_id
        AND code = 'ADMIN'
        AND is_system = true
        AND NOT permissions @> ARRAY['payments.void']::text[];
    END LOOP;
  END LOOP;

  PERFORM set_config('app.tenant_id', tenant_a::text, true);
  SELECT permissions INTO permissions_a
  FROM roles WHERE tenant_id = tenant_a AND code = 'ADMIN';
  PERFORM set_config('app.tenant_id', tenant_b::text, true);
  SELECT permissions INTO permissions_b
  FROM roles WHERE tenant_id = tenant_b AND code = 'ADMIN';

  IF NOT permissions_a @> ARRAY['payments.void']::text[]
     OR NOT permissions_a @> ARRAY['payments.create']::text[] THEN
    RAISE EXCEPTION 'No se reparó el administrador A: %', permissions_a;
  END IF;
  IF NOT permissions_b @> ARRAY['payments.void']::text[]
     OR cardinality(permissions_b) <> cardinality(
       ARRAY(SELECT DISTINCT permission FROM unnest(permissions_b) permission)
     ) THEN
    RAISE EXCEPTION 'La reparación no fue idempotente en B: %', permissions_b;
  END IF;

  RAISE NOTICE 'OK: upgrade 020 aislado e idempotente';
END
$test$;

ROLLBACK;
