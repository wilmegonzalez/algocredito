-- verify-mode: read-only
-- 132 aborta si funciones especializadas activas se solapan para una persona.
\set ON_ERROR_STOP on

WITH funciones AS (
  SELECT tenant_id, cashier_user_id AS user_id, 'CASHIER'::text AS function_code,
         effective_from, effective_until
    FROM cash_register_assignments
   WHERE status = 'ACTIVE'
  UNION ALL
  SELECT tenant_id, officer_user_id, 'CASH_OFFICER', effective_from, effective_until
    FROM cash_officer_assignments
   WHERE status = 'ACTIVE'
  UNION ALL
  SELECT tenant_id, officer_user_id, 'BUSINESS_OFFICER', effective_from, effective_until
    FROM business_officer_assignments
   WHERE status = 'ACTIVE'
), conflictos AS (
  SELECT a.tenant_id, a.user_id, a.function_code AS function_a,
         b.function_code AS function_b
    FROM funciones a
    JOIN funciones b
      ON b.tenant_id = a.tenant_id
     AND b.user_id = a.user_id
     AND a.function_code < b.function_code
     AND daterange(a.effective_from, COALESCE(a.effective_until + 1, 'infinity'::date), '[)')
         && daterange(b.effective_from, COALESCE(b.effective_until + 1, 'infinity'::date), '[)')
)
SELECT CASE WHEN EXISTS (SELECT 1 FROM conflictos)
       THEN 'PREFLIGHT 132 FAIL: funciones operativas solapadas; migration abortará'
       ELSE 'PREFLIGHT 132 OK'
       END AS resultado;

DO $$
DECLARE conflicto record;
BEGIN
  SELECT * INTO conflicto FROM (
    WITH funciones AS (
      SELECT tenant_id, cashier_user_id AS user_id, 'CASHIER'::text AS function_code,
             effective_from, effective_until
        FROM cash_register_assignments WHERE status = 'ACTIVE'
      UNION ALL
      SELECT tenant_id, officer_user_id, 'CASH_OFFICER', effective_from, effective_until
        FROM cash_officer_assignments WHERE status = 'ACTIVE'
      UNION ALL
      SELECT tenant_id, officer_user_id, 'BUSINESS_OFFICER', effective_from, effective_until
        FROM business_officer_assignments WHERE status = 'ACTIVE'
    )
    SELECT a.tenant_id, a.user_id, a.function_code AS function_a,
           b.function_code AS function_b
      FROM funciones a JOIN funciones b
        ON b.tenant_id = a.tenant_id AND b.user_id = a.user_id
       AND a.function_code < b.function_code
       AND daterange(a.effective_from, COALESCE(a.effective_until + 1, 'infinity'::date), '[)')
           && daterange(b.effective_from, COALESCE(b.effective_until + 1, 'infinity'::date), '[)')
    LIMIT 1
  ) detalle;
  IF FOUND THEN
    RAISE EXCEPTION 'PREFLIGHT_132_OPERATIONAL_FUNCTION_CONFLICT'
      USING ERRCODE = 'P0001',
            DETAIL = format('tenant=%s user=%s functions=%s/%s', conflicto.tenant_id,
                            conflicto.user_id, conflicto.function_a, conflicto.function_b),
            HINT = 'Finaliza o corrige funciones mediante trámite de negocio; migration 132 no elige arbitrariamente.';
  END IF;
END
$$;
