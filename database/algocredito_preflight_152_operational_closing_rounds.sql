-- preflight-mode: read-only
\set ON_ERROR_STOP on
DO $$ DECLARE tenant uuid; previous text := current_setting('app.tenant_id',true); BEGIN
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version>=151)
  OR to_regclass('public.operational_day_closures') IS NULL
  OR to_regprocedure('public.operational_day_lock_149(uuid,date,boolean)') IS NULL THEN
  RAISE EXCEPTION 'Operational closing rounds require schema 151 and the existing daily barrier';
 END IF;
 IF EXISTS(SELECT 1 FROM pg_class WHERE oid='operational_day_closures'::regclass AND (NOT relrowsecurity OR NOT relforcerowsecurity)) THEN
  RAISE EXCEPTION 'Operational closing tenant RLS must remain forced';
 END IF;
 IF to_regclass('public.operational_day_closing_rounds') IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version>=152) THEN
  RAISE EXCEPTION 'Unregistered operational closing history requires review before upgrade';
 END IF;
 FOR tenant IN SELECT id FROM organizations LOOP
  PERFORM set_config('app.tenant_id',tenant::text,true);
  IF EXISTS(SELECT 1 FROM operational_day_closures WHERE tenant_id=tenant AND jsonb_typeof(summary)<>'object') THEN
   RAISE EXCEPTION 'An existing closing snapshot is not an object; review without recalculating or replacing it';
  END IF;
 END LOOP;
 PERFORM set_config('app.tenant_id',coalesce(previous,''),true);
END $$;
