-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

\set ON_ERROR_STOP on
\pset pager off

\echo 'Verificación 047: trigger y función de asignación automática'
SELECT trigger_name, event_manipulation, action_timing
FROM information_schema.triggers
WHERE event_object_schema = 'public'
  AND event_object_table = 'memberships'
  AND trigger_name = 'assign_main_branch_to_member_044';

SELECT position('branch_id' IN pg_get_functiondef(
  'assign_main_branch_to_member_044()'::regprocedure
)) > 0 AS audit_includes_branch;

SELECT version, name, applied_at
FROM schema_migrations
WHERE version = 47;
