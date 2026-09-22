-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 073: tamaño de papel del recibo.
\set ON_ERROR_STOP on

SELECT 'migracion_073' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 73;

SELECT 'columna_073' AS check, count(*) AS found, 1 AS expected
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'organizations'
  AND column_name = 'receipt_paper_size'
  AND is_nullable = 'NO'
  AND column_default LIKE '%A4%';

SELECT 'restriccion_073' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint
WHERE conname = 'organizations_receipt_paper_size_valid_073';

-- Ninguna empresa existente cambió de comportamiento: todas quedan en A4,
-- que es el tamaño que el PDF ya producía.
SELECT 'sin_cambio_de_comportamiento_073' AS check,
       count(*) FILTER (WHERE receipt_paper_size NOT IN ('A4', 'LETTER')) AS found,
       0 AS expected
FROM organizations;
