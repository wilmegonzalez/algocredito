-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 238) AS apply_238 \gset
\if :apply_238
DO $migration$
DECLARE
  guard regprocedure;
  definition text;
  old_predicate constant text := 'p.regulatory_class=''DEPOSIT_TAKING''';
  new_predicate constant text := $predicate$EXISTS (
         SELECT 1 FROM public.account_product_types product_type
         WHERE product_type.code = p.product_type AND product_type.regulatory_class = 'DEPOSIT_TAKING'
       )$predicate$;
  withholding_guard constant text := $tax$OR (rule.tax_mode='WITHHOLD' AND NOT EXISTS (SELECT 1 FROM public.accounting_chart_of_accounts a WHERE
          (a.tenant_id,a.id)=(NEW.tenant_id,rule.tax_account_id) AND a.is_active AND a.allows_posting
          AND a.account_type='LIABILITY' AND a.controlled_by IS NULL AND NOT public.account_liability_controlled_165(a.tenant_id,a.id)
          AND NOT public.account_interest_payable_controlled_173(a.tenant_id,a.id)))$tax$;
  bank_check constant text := 'OR NOT EXISTS (SELECT 1 FROM public.accounting_bank_accounts b JOIN public.accounting_chart_of_accounts a';
  old_reservation constant text := $reservation$FROM public.external_interest_reservations_225 r WHERE
    (r.tenant_id,r.request_id)=(NEW.tenant_id,NEW.request_id) AND r.released_at IS NULL AND r.expires_at>clock_timestamp()$reservation$;
  new_reservation constant text := $reservation$FROM public.external_interest_reservations_225 active_reservation WHERE
    (active_reservation.tenant_id,active_reservation.request_id)=(NEW.tenant_id,NEW.request_id)
    AND active_reservation.released_at IS NULL AND active_reservation.expires_at>clock_timestamp()$reservation$;
  signing_select constant text := 'SELECT secret INTO STRICT signing FROM public.interest_bank_sim_key_227 WHERE singleton;';
  signing_installation constant text := $signing$SELECT secret INTO signing FROM public.interest_bank_sim_key_227 WHERE singleton;
  IF signing IS NULL THEN
    INSERT INTO public.interest_bank_sim_key_227 (singleton,secret)
    VALUES (true,public.gen_random_bytes(32)) ON CONFLICT (singleton) DO NOTHING;
    SELECT secret INTO STRICT signing FROM public.interest_bank_sim_key_227 WHERE singleton;
  END IF;$signing$;
BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 237 THEN
    RAISE EXCEPTION 'MIGRATION_238_REQUIRES_237_EXTERNAL_INTEREST';
  END IF;
  -- Mantiene permisos, políticas, guardas y disparadores vigentes. La clase
  -- del producto procede del catálogo inmutable, no de account_products.
  FOREACH guard IN ARRAY ARRAY[
    'public.external_interest_preparations_guard_224()'::regprocedure,
    'public.external_interest_reservation_guard_225()'::regprocedure,
    'public.external_interest_rule_guard_226()'::regprocedure
  ] LOOP
    definition := pg_get_functiondef(guard);
    IF (length(definition) - length(replace(definition, old_predicate, ''))) <> length(old_predicate) THEN
      RAISE EXCEPTION 'MIGRATION_238_UNEXPECTED_GUARD: %', guard;
    END IF;
    EXECUTE replace(definition, old_predicate, new_predicate);
  END LOOP;

  -- El beneficiario no conoce ninguna regla tributaria. Mantener la misma
  -- validación cuando la orden identifica la regla, al prepararla y enviarla.
  definition := pg_get_functiondef('public.interest_bank_beneficiary_guard_227()'::regprocedure);
  IF (length(definition) - length(replace(definition, withholding_guard, ''))) <> length(withholding_guard) THEN
    RAISE EXCEPTION 'MIGRATION_238_UNEXPECTED_BENEFICIARY_GUARD';
  END IF;
  EXECUTE replace(definition, withholding_guard, '');

  definition := pg_get_functiondef('public.interest_bank_order_guard_227()'::regprocedure);
  IF (length(definition) - length(replace(definition, bank_check, ''))) <> length(bank_check)
    OR (length(definition) - length(replace(definition, old_reservation, ''))) <> length(old_reservation)
    OR position(withholding_guard IN definition) > 0
  THEN RAISE EXCEPTION 'MIGRATION_238_UNEXPECTED_ORDER_GUARD'; END IF;
  definition := replace(definition, old_reservation, new_reservation);
  EXECUTE replace(definition, bank_check, withholding_guard || E'\n      ' || bank_check);

  -- El baseline excluye secretos. Solo la simulación autorizada inicializa
  -- su clave local, sin copiarla entre instalaciones ni sustituir una existente.
  definition := pg_get_functiondef('public.interest_bank_simulate_227(uuid,uuid,uuid,uuid,text)'::regprocedure);
  IF (length(definition) - length(replace(definition, signing_select, ''))) <> length(signing_select) THEN
    RAISE EXCEPTION 'MIGRATION_238_UNEXPECTED_SIMULATOR_GUARD';
  END IF;
  EXECUTE replace(definition, signing_select, signing_installation);
END
$migration$;
INSERT INTO public.schema_migrations(version, name) VALUES (238, 'external_interest_product_type');
\endif
COMMIT;
