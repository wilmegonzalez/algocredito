-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Comprueba que ya no queda ningún motivo con el umbral antiguo.
--
-- `extraordinary_reason` es la única excepción y se conserva a propósito: no
-- es un motivo, es la justificación de romper el circuito de custodia.
\set ON_ERROR_STOP on

SELECT CASE
         WHEN COUNT(*) = 0 THEN 'OK: ningún motivo pide más de 3 caracteres'
         ELSE 'FALTA: ' || string_agg(conname, ', ')
       END AS motivos
FROM pg_constraint
WHERE contype = 'c'
  AND pg_get_constraintdef(oid) ~ 'reason'
  AND pg_get_constraintdef(oid) ~ '>= 5'
  AND conname <> 'cash_transfers_extraordinary_shape_060';

SELECT CASE
         WHEN EXISTS (SELECT 1 FROM schema_migrations WHERE version = 81)
           THEN 'OK: migración 81 registrada'
         ELSE 'FALTA: migración 81 sin registrar'
       END AS registro;
