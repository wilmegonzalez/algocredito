-- Solo lectura.178 es inmutable; no limpiar datos para superar este control.
\set ON_ERROR_STOP on

DO $transition$
DECLARE tab text; n bigint; h text; certificate jsonb; token text:=nullif(current_setting('app.admin_transition_receipt',true),'');
BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version>=179) THEN RETURN;END IF;
 IF (SELECT max(version) FROM schema_migrations)<>178 THEN RAISE EXCEPTION 'ADMIN_SEPARATION_REQUIRES178';END IF;
 IF token IS NOT NULL THEN
  certificate:=convert_from(decode(token,'base64'),'UTF8')::jsonb;
  IF certificate->>'sourceDatabase'<>current_database() OR certificate->>'targetDatabase' !~ '^algocredito_admin($|_)'
   OR nullif(certificate->>'targetIdentity','') IS NULL OR certificate->>'verified' IS DISTINCT FROM 'true'
  THEN RAISE EXCEPTION 'ADMIN_TRANSITION_RECEIPT_INVALID';END IF;
 END IF;
 FOREACH tab IN ARRAY ARRAY['platform_admin_users','platform_admin_role_grants','platform_admin_sessions','platform_admin_audit_log','platform_admin_requests','platform_admin_request_events'] LOOP
  EXECUTE format('SELECT count(*),md5(coalesce(string_agg(to_jsonb(t)::text,E''\n'' ORDER BY to_jsonb(t)::text COLLATE "C"),'''')) FROM public.%I t',tab) INTO n,h;
  IF n>0 AND (certificate IS NULL OR (certificate->'tables'->tab->>'count')::bigint IS DISTINCT FROM n
   OR certificate->'tables'->tab->>'hash' IS DISTINCT FROM h)
  THEN RAISE EXCEPTION 'ADMIN_TRANSITION_REQUIRED: %; stop both applications, backup, import and verify first',tab;END IF;
 END LOOP;
END $transition$;
