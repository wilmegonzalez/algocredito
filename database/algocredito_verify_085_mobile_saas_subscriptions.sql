-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

\set ON_ERROR_STOP on

DO $$
DECLARE protected_table text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 85) THEN
    RAISE EXCEPTION 'Falta migración 085';
  END IF;
  IF to_regclass('public.plan_store_products') IS NULL
     OR to_regclass('public.subscription_purchase_intents') IS NULL
     OR to_regclass('public.subscription_purchase_events') IS NULL
     OR to_regclass('public.subscription_webhook_routes') IS NULL THEN
    RAISE EXCEPTION 'Faltan tablas de suscripción móvil';
  END IF;
  FOREACH protected_table IN ARRAY ARRAY[
    'subscription_purchase_intents', 'subscription_purchase_events'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_class
      WHERE relname = protected_table AND relrowsecurity AND relforcerowsecurity
    ) OR NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE tablename = protected_table AND policyname = 'tenant_isolation'
    ) THEN
      RAISE EXCEPTION 'RLS incompleta en %', protected_table;
    END IF;
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'subscription_event_external_tx_085'
  ) THEN
    RAISE EXCEPTION 'Falta idempotencia global por transacción de tienda';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'subscription_webhook_routes_hash_085'
  ) THEN
    RAISE EXCEPTION 'Falta enrutamiento opaco de notificaciones de tienda';
  END IF;
  RAISE NOTICE 'OK: suscripciones móviles verificables e idempotentes.';
END $$;
