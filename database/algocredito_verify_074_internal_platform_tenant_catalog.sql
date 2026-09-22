-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

\set ON_ERROR_STOP on

DO $verify$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version=74) THEN
    RAISE EXCEPTION 'Falta schema_migrations versión 74';
  END IF;
  IF to_regprocedure('internal_platform_tenant_ids_v074(text,text,text,text,text,integer,integer)') IS NULL THEN
    RAISE EXCEPTION 'Falta función de catálogo interno v074';
  END IF;
END
$verify$;

SELECT count(*) >= 0 AS catalog_available
FROM internal_platform_tenant_ids_v074('',NULL,NULL,NULL,NULL,1,0);
