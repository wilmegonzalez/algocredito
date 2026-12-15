-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=236) AS apply_236 \gset
\if :apply_236
DO $$
DECLARE entity record;
BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 235 THEN
    RAISE EXCEPTION 'OWNERSHIP_REVOCATION_REQUIRES_235';
  END IF;
  FOR entity IN SELECT id FROM public.organizations LOOP
    PERFORM set_config('app.tenant_id',entity.id::text,true);
    -- The old transfer demoted the former primary and kept its row in the
    -- junction. Only the legal owner survives. Ordinary grants stay intact.
    WITH stale AS (
      DELETE FROM public.membership_roles a USING public.memberships m, public.roles r
      WHERE (a.tenant_id,a.membership_id)=(m.tenant_id,m.id)
        AND (a.tenant_id,a.role_id)=(r.tenant_id,r.id)
        AND a.tenant_id=entity.id AND r.is_owner AND m.role_id IS DISTINCT FROM a.role_id
      RETURNING a.tenant_id,a.membership_id,a.role_id
    ), revoked AS (
      UPDATE public.auth_sessions s SET revoked_at=statement_timestamp(),revoked_reason='OWNERSHIP_LINK_RECONCILED'
      FROM stale WHERE (s.tenant_id,s.membership_id)=(stale.tenant_id,stale.membership_id) AND s.revoked_at IS NULL
      RETURNING s.id
    )
    INSERT INTO public.audit_logs(tenant_id,action,entity_type,entity_id,metadata)
    SELECT tenant_id,'OWNERSHIP_LINK_RECONCILED','membership',membership_id,jsonb_build_object('removedRoleId',role_id,'schema',236)
    FROM stale;
  END LOOP;
  PERFORM set_config('app.tenant_id','',true);
END $$;

CREATE FUNCTION public.retire_ownership_role_236() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW.role_id IS DISTINCT FROM OLD.role_id THEN
    DELETE FROM public.membership_roles a USING public.roles r
    WHERE (r.tenant_id,r.id)=(a.tenant_id,a.role_id) AND r.is_owner
      AND (a.tenant_id,a.membership_id,a.role_id)=(OLD.tenant_id,OLD.id,OLD.role_id);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER retire_ownership_role_236 AFTER UPDATE OF role_id ON public.memberships
  FOR EACH ROW EXECUTE FUNCTION public.retire_ownership_role_236();

INSERT INTO public.schema_migrations(version,name) VALUES (236,'ownership_membership_revocation');
\endif
COMMIT;
