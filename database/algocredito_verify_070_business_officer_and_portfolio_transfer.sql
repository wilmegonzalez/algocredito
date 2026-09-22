-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Verificación del upgrade 070: Oficial de negocios, historial y traspasos.
\set ON_ERROR_STOP on

SELECT 'migracion_070' AS check, count(*) AS found, 1 AS expected
FROM schema_migrations WHERE version = 70;

SELECT 'tablas_070' AS check, count(*) AS found, 4 AS expected
FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN (
    'business_officer_assignments',
    'portfolio_officer_history',
    'portfolio_transfers',
    'business_officer_backfill_review'
  );

-- Las cuatro fuerzan RLS: el aislamiento no depende de quién sea el dueño.
SELECT 'rls_forzado_070' AS check, count(*) AS found, 4 AS expected
FROM pg_class
WHERE relname IN (
    'business_officer_assignments',
    'portfolio_officer_history',
    'portfolio_transfers',
    'business_officer_backfill_review'
  )
  AND relrowsecurity = true AND relforcerowsecurity = true;

-- Un perfil activo por usuario y un tramo vigente por expediente.
SELECT 'unicidad_070' AS check, count(*) AS found, 3 AS expected
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN (
    'business_officer_assignments_one_active_070',
    'portfolio_officer_history_one_active_client_070',
    'portfolio_officer_history_one_active_loan_070'
  );

-- La transferencia es idempotente por construcción, no por convención.
SELECT 'idempotencia_070' AS check, count(*) AS found, 1 AS expected
FROM pg_constraint
WHERE conrelid = 'portfolio_transfers'::regclass
  AND contype = 'u'
  AND pg_get_constraintdef(oid) LIKE '%idempotency_key%';

-- La elegibilidad no es SECURITY DEFINER: FORCE RLS no se salta ni siendo
-- dueño, así que serlo solo daría una falsa sensación de privilegio.
SELECT 'elegibilidad_no_definer_070' AS check, count(*) AS found, 1 AS expected
FROM pg_proc
WHERE proname = 'business_officer_is_eligible_070' AND prosecdef = false;

-- La función no puede mirar roles ni permisos: eso es el error que corrige.
SELECT 'elegibilidad_sin_rbac_070' AS check, count(*) AS found, 1 AS expected
FROM pg_proc
WHERE proname = 'business_officer_is_eligible_070'
  AND prosrc NOT LIKE '%roles%'
  AND prosrc NOT LIKE '%permissions%'
  AND prosrc LIKE '%business_officer_assignments%';

-- Barrera en base de datos, además de la de la aplicación.
SELECT 'triggers_elegibilidad_070' AS check, count(*) AS found, 2 AS expected
FROM pg_trigger
WHERE tgname IN (
  'clients_portfolio_officer_eligibility_070',
  'loans_portfolio_officer_eligibility_070'
) AND NOT tgisinternal;

-- Nadie recibió el perfil por el nombre de su rol: los anotados para
-- revisión siguen sin asignación.
SELECT 'backfill_sin_invencion_070' AS check, count(*) AS found, 0 AS expected
FROM business_officer_backfill_review AS review
WHERE EXISTS (
  SELECT 1 FROM business_officer_assignments AS assignment
  WHERE assignment.tenant_id = review.tenant_id
    AND assignment.officer_user_id = review.user_id
);
