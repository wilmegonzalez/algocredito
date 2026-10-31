-- Inventario de SOLO LECTURA para la transición180 (elegibilidad de ahorro decidida
-- por AlgoCrédito Admin). Ejecutar ANTES del upgrade, en la ventana de mantenimiento,
-- con el rol migrador/dueño (tiene SELECT; FORCE RLS exige el contexto por empresa
-- que fija este script). No escribe nada: la transacción es READ ONLY y termina en
-- ROLLBACK. Anticipa qué empresas recibirán LEGACY_TRANSITION y cuáles quedarán
-- pendientes de revisión, para que el propietario decida antes de aplicar 180.
--
--   psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f savings-eligibility-inventory.sql
--
-- Una línea NOTICE por empresa y clase que requiere autorización:
--   tenant | clase | base_juridica | base | cuentas_vivas | con_saldo | prevision
\set ON_ERROR_STOP on
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL client_min_messages=notice;
DO $inventory$
DECLARE org record; cls record; legal boolean; live int; funded int; basis text; forecast text; current_state text; bucket text;
 legal_fn regprocedure:=coalesce(to_regprocedure('public.account_legal_class_authorized_180(uuid,character varying)'),
  'public.account_class_authorized_161(uuid,character varying)'::regprocedure);
 applied int:=(SELECT max(version) FROM schema_migrations);
 totals jsonb:='{}'::jsonb;
BEGIN
 RAISE NOTICE 'schema % · función jurídica %',applied,legal_fn;
 FOR org IN SELECT o.id,o.slug FROM organizations o ORDER BY o.id LOOP
  PERFORM set_config('app.tenant_id',org.id::text,true);
  PERFORM set_config('app.branch_all','true',true);
  FOR cls IN SELECT code FROM account_regulatory_classes WHERE requires_authorization ORDER BY code LOOP
   EXECUTE format('SELECT %s($1,$2)',legal_fn::regproc) INTO legal USING org.id,cls.code;
   IF applied>=180 THEN EXECUTE 'SELECT account_platform_eligibility_state_180($1,$2)' INTO current_state USING org.id,cls.code;END IF;
   SELECT count(*) FILTER (WHERE a.status IN ('PENDING_APPROVAL','ACTIVE','SUSPENDED')),
          count(*) FILTER (WHERE coalesce((SELECT sum(CASE m.direction WHEN 'CREDIT' THEN m.amount ELSE -m.amount END)
            FROM customer_account_movements m WHERE m.tenant_id=a.tenant_id AND m.account_id=a.id),0)<>0)
     INTO live,funded
     FROM customer_accounts a JOIN account_product_types t ON t.code=a.product_type
    WHERE a.tenant_id=org.id AND t.regulatory_class=cls.code;
   basis:=CASE WHEN EXISTS(SELECT 1 FROM account_current_declaration_174(org.id,cls.code)) THEN 'DECLARATION'
    WHEN EXISTS(SELECT 1 FROM account_signed_authorizations s WHERE s.tenant_id=org.id AND s.regulatory_class=cls.code) THEN 'SIGNED'
    ELSE 'NONE' END;
   forecast:=CASE
    WHEN applied>=180 THEN 'APLICADA_180:'||current_state
    WHEN legal AND live>0 AND basis<>'NONE' THEN 'LEGACY_TRANSITION'
    WHEN legal THEN 'PENDING_REVIEW (sin cuentas vivas: solicitar a Admin)'
    WHEN live>0 THEN 'SIN_BASE_VIGENTE (cuentas existentes: solo devoluciones)'
    ELSE 'NOT_REQUESTED' END;
   CONTINUE WHEN NOT legal AND live=0 AND funded=0 AND basis='NONE';
   RAISE NOTICE '% | % | % | % | % | % | %',org.id,cls.code,legal,basis,live,funded,forecast;
   bucket:=CASE WHEN applied>=180 THEN current_state ELSE split_part(forecast,' ',1) END;
   totals:=jsonb_set(totals,ARRAY[bucket],to_jsonb(coalesce((totals->>bucket)::int,0)+1));
  END LOOP;
 END LOOP;
 RAISE NOTICE 'totales %',totals;
END $inventory$;
ROLLBACK;
