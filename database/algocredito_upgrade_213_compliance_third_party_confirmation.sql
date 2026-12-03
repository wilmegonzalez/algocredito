\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 213) AS apply_213 \gset
\if :apply_213
DO $$
DECLARE prior_constraint name;
BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 212 THEN
    RAISE EXCEPTION 'COMPLIANCE_CONFIRM213_REQUIRES212';
  END IF;
  SELECT conname INTO STRICT prior_constraint
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.compliance_officer_designations'::regclass AND contype = 'c'
      AND pg_get_expr(conbin, conrelid) = '((confirmed_by IS NULL) OR ((confirmed_by <> proposed_by) AND (confirmed_by <> user_id)))';
  EXECUTE format('ALTER TABLE public.compliance_officer_designations DROP CONSTRAINT %I', prior_constraint);
END $$;

ALTER TABLE public.compliance_officer_designations
  ADD CONSTRAINT compliance_designation_confirmed_by_other_213 CHECK (confirmed_by IS NULL OR confirmed_by <> user_id);

CREATE OR REPLACE FUNCTION public.compliance_designation_guard_197() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  keys constant text[] := ARRAY['status','confirmed_by','confirmed_at','ended_by','ended_at','end_reason','version'];
  active_member boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PROPOSED' OR NEW.confirmed_by IS NOT NULL OR NEW.ended_by IS NOT NULL OR NEW.version <> 1 THEN
      RAISE EXCEPTION 'COMPLIANCE_TRANSITION_INVALID';
    END IF;
    PERFORM public.compliance_assert_actor_197(NEW.proposed_by);
    SELECT m.is_active INTO active_member FROM public.memberships m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.user_id;
    IF NOT coalesce(active_member, false) THEN RAISE EXCEPTION 'COMPLIANCE_DESIGNEE_INACTIVE'; END IF;
    NEW.proposed_at := statement_timestamp();
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - keys) IS DISTINCT FROM (to_jsonb(OLD) - keys) THEN
    RAISE EXCEPTION 'COMPLIANCE_RECORD_IMMUTABLE';
  END IF;
  IF (OLD.status, NEW.status) NOT IN (('PROPOSED','ACTIVE'),('PROPOSED','REJECTED'),('PROPOSED','WITHDRAWN'),('ACTIVE','REVOKED'),('ACTIVE','REPLACED')) THEN
    RAISE EXCEPTION 'COMPLIANCE_TRANSITION_INVALID';
  END IF;
  IF OLD.status = 'ACTIVE' AND (NEW.confirmed_by, NEW.confirmed_at) IS DISTINCT FROM (OLD.confirmed_by, OLD.confirmed_at) THEN
    RAISE EXCEPTION 'COMPLIANCE_RECORD_IMMUTABLE';
  END IF;
  IF NEW.status = 'ACTIVE' THEN
    PERFORM public.compliance_assert_actor_197(NEW.confirmed_by);
    -- The newly permitted path still requires live authority in this tenant.
    IF NEW.confirmed_by = OLD.proposed_by AND NEW.confirmed_by <> NEW.user_id AND NOT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
      WHERE (m.tenant_id, m.user_id) = (NEW.tenant_id, NEW.confirmed_by)
        AND m.is_active AND u.is_active
        AND public.membership_effective_permissions_058(m.tenant_id, m.id)
            && ARRAY['*', 'compliance.officer.manage', 'compliance.officer.confirm']::text[]
    ) THEN
      RAISE EXCEPTION 'COMPLIANCE_DESIGNATION_CONFIRM_PERMISSION_REQUIRED';
    END IF;
    SELECT m.is_active INTO active_member FROM public.memberships m WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.user_id;
    IF NOT coalesce(active_member, false) THEN RAISE EXCEPTION 'COMPLIANCE_DESIGNEE_INACTIVE'; END IF;
    NEW.confirmed_at := statement_timestamp();
  ELSE
    IF NEW.status = 'WITHDRAWN' AND NEW.ended_by IS DISTINCT FROM OLD.proposed_by THEN
      RAISE EXCEPTION 'COMPLIANCE_TRANSITION_INVALID';
    END IF;
    PERFORM public.compliance_assert_actor_197(NEW.ended_by);
    NEW.ended_at := statement_timestamp();
  END IF;
  NEW.version := OLD.version + 1;
  RETURN NEW;
END $$;

INSERT INTO public.schema_migrations(version, name) VALUES (213, 'compliance_third_party_confirmation');
\endif
COMMIT;
