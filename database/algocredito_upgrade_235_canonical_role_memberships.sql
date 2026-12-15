-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=235) AS apply_235 \gset
\if :apply_235
DO $$
DECLARE entity record;
BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 234 THEN
    RAISE EXCEPTION 'ROLE_MEMBERSHIPS_REQUIRE_234';
  END IF;
  FOR entity IN SELECT id FROM public.organizations LOOP
    PERFORM set_config('app.tenant_id',entity.id::text,true);
    -- Preserve the exact union produced by the historical resolver, including
    -- legacy grants whose corresponding record was absent.
    INSERT INTO public.membership_roles(tenant_id,membership_id,user_id,role_id,is_primary)
    SELECT m.tenant_id,m.id,m.user_id,m.role_id,NOT EXISTS (
      SELECT 1 FROM public.membership_roles a WHERE a.tenant_id=m.tenant_id AND a.membership_id=m.id AND a.is_primary
    )
    FROM public.memberships m WHERE m.tenant_id=entity.id AND m.role_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.membership_roles a
        WHERE (a.tenant_id,a.membership_id,a.role_id)=(m.tenant_id,m.id,m.role_id));
  END LOOP;
  PERFORM set_config('app.tenant_id','',true);
END $$;

CREATE OR REPLACE FUNCTION public.membership_effective_permissions_058(p_tenant_id uuid,p_membership_id uuid)
RETURNS text[] LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT coalesce(array_agg(DISTINCT grant_key ORDER BY grant_key),ARRAY[]::text[])
  FROM public.membership_roles a
  JOIN public.roles r ON (r.tenant_id,r.id)=(a.tenant_id,a.role_id)
  CROSS JOIN LATERAL unnest(r.permissions) AS grants(grant_key)
  WHERE a.tenant_id=p_tenant_id AND a.membership_id=p_membership_id
$$;
INSERT INTO public.schema_migrations(version,name) VALUES (235,'canonical_role_memberships');
\endif
COMMIT;
