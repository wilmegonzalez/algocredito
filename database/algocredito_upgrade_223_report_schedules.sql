-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF COALESCE((SELECT max(version) FROM public.schema_migrations),0) NOT IN (222,223) THEN
    RAISE EXCEPTION 'REPORT_SCHEDULES_223_REQUIRES_222';
  END IF;
END $$;

-- BEGIN CANDIDATE STRUCTURE
CREATE TABLE IF NOT EXISTS public.report_schedules (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.organizations(id),
  owner_id uuid NOT NULL,
  owner_membership_id uuid NOT NULL,
  owner_scope text NOT NULL CHECK (length(owner_scope)=64),
  branch_id uuid NOT NULL,
  report text NOT NULL,
  filters jsonb NOT NULL,
  recipients jsonb NOT NULL CHECK (jsonb_typeof(recipients)='array' AND jsonb_array_length(recipients) BETWEEN 1 AND 5),
  formats text[] NOT NULL CHECK (cardinality(formats) BETWEEN 1 AND 3 AND formats <@ ARRAY['pdf','xlsx','csv']),
  frequency text NOT NULL CHECK (frequency IN ('DAILY','WEEKLY','MONTHLY','QUARTERLY','ANNUAL')),
  timezone text NOT NULL,
  starts_on date NOT NULL,
  local_time time NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED','CANCELED')),
  next_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tenant_id,id),
  FOREIGN KEY (tenant_id,owner_membership_id,owner_id) REFERENCES public.memberships(tenant_id,id,user_id),
  FOREIGN KEY (tenant_id,branch_id) REFERENCES public.branches(tenant_id,id),
  CHECK ((next_at IS NOT NULL) = (status='ACTIVE'))
);

CREATE TABLE IF NOT EXISTS public.report_schedule_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  schedule_id uuid NOT NULL,
  run_key text NOT NULL,
  due_at timestamptz NOT NULL,
  filter_from date NOT NULL,
  filter_to date NOT NULL,
  CHECK (filter_from<=filter_to),
  recipient_id uuid NOT NULL,
  recipient_membership_id uuid NOT NULL,
  recipient_scope text NOT NULL CHECK (length(recipient_scope)=64),
  format text NOT NULL CHECK (format IN ('pdf','xlsx','csv')),
  job_id uuid UNIQUE REFERENCES public.background_jobs(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING','QUEUED','FAILED','CANCELED')),
  UNIQUE (tenant_id,schedule_id,run_key,recipient_id,format),
  FOREIGN KEY (tenant_id,schedule_id) REFERENCES public.report_schedules(tenant_id,id),
  FOREIGN KEY (tenant_id,recipient_membership_id,recipient_id) REFERENCES public.memberships(tenant_id,id,user_id)
);

CREATE INDEX IF NOT EXISTS report_schedules_due_223
  ON public.report_schedules (tenant_id,next_at,id) WHERE status='ACTIVE';
CREATE INDEX IF NOT EXISTS report_schedules_owner_223
  ON public.report_schedules (tenant_id,owner_id,created_at DESC);
CREATE INDEX IF NOT EXISTS report_schedule_deliveries_waiting_223
  ON public.report_schedule_deliveries (tenant_id,due_at,id) WHERE status='WAITING';
CREATE INDEX IF NOT EXISTS report_schedule_deliveries_inbox_223
  ON public.report_schedule_deliveries (tenant_id,recipient_id,due_at DESC,id);
CREATE INDEX IF NOT EXISTS report_schedule_deliveries_history_223
  ON public.report_schedule_deliveries (tenant_id,schedule_id,due_at DESC,id);

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['report_schedules','report_schedule_deliveries'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',name);
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname='public'
      AND tablename=name AND policyname='report_schedule_tenant_223') THEN
      EXECUTE format('CREATE POLICY report_schedule_tenant_223 ON public.%I USING
        (tenant_id=(SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))',name);
    END IF;
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC',name);
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname='public'
      AND tablename='report_schedules' AND policyname='report_schedule_branch_223') THEN
    CREATE POLICY report_schedule_branch_223 ON public.report_schedules AS RESTRICTIVE
      USING ((SELECT current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true')
        OR (SELECT current_setting('app.branch_all',true)='true')
        OR branch_id=ANY(((SELECT string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[]))::uuid[]));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policies WHERE schemaname='public'
      AND tablename='report_schedule_deliveries' AND policyname='report_schedule_branch_223') THEN
    CREATE POLICY report_schedule_branch_223 ON public.report_schedule_deliveries AS RESTRICTIVE
      USING (EXISTS (SELECT 1 FROM public.report_schedules s
        WHERE (s.tenant_id,s.id)=(report_schedule_deliveries.tenant_id,report_schedule_deliveries.schedule_id)));
  END IF;
END $$;

-- PostgreSQL resolves DST on the configured wall clock. Anchor days survive short months.
CREATE OR REPLACE FUNCTION public.next_report_schedule_223(
  anchor date, wall time, zone text, frequency text, after_at timestamptz
) RETURNS timestamptz LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog AS $$
  WITH local_time AS (
    SELECT (after_at AT TIME ZONE zone)::date AS today,
      CASE frequency WHEN 'MONTHLY' THEN 1 WHEN 'QUARTERLY' THEN 3 WHEN 'ANNUAL' THEN 12 END AS months,
      CASE frequency WHEN 'DAILY' THEN 1 WHEN 'WEEKLY' THEN 7 END AS days
  ), periods AS (
    SELECT months,days,GREATEST(0,COALESCE((today-anchor)/days,
      ((extract(year FROM today)::int-extract(year FROM anchor)::int)*12
        +extract(month FROM today)::int-extract(month FROM anchor)::int)/months)) AS slot
    FROM local_time
  ), occurrences AS (
    SELECT ((anchor + make_interval(days => COALESCE(days*(slot+i),0),
      months => COALESCE(months*(slot+i),0)))::date + wall) AT TIME ZONE zone AS occurrence
    FROM periods CROSS JOIN generate_series(0,2) i
    WHERE months IS NOT NULL OR days IS NOT NULL
  )
  SELECT min(occurrence) FROM occurrences WHERE occurrence > after_at
$$;
-- END CANDIDATE STRUCTURE

INSERT INTO public.schema_migrations(version,name)
VALUES (223,'Scheduled report distribution') ON CONFLICT (version) DO NOTHING;
COMMIT;
