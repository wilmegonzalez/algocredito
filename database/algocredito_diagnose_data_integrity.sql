-- AlgoCredito: diagnóstico de los datos existentes.
--
-- Se ejecuta ANTES de dar por bueno que una instalación cumple el modelo
-- actual. Es de **solo lectura**: no corrige, no inventa valores y no toca
-- información histórica. Devuelve una fila por problema encontrado, con la
-- empresa, el registro afectado y qué hay que hacer.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
--     -f algocredito_diagnose_data_integrity.sql
--
-- Las filas con `auto_fixable = true` son las que una migración podría
-- resolver sin ambigüedad. El resto exige una decisión humana: se listan
-- para que alguien las revise, nunca para rellenarlas a ciegas.
\set ON_ERROR_STOP on

-- El rol que ejecuta esto normalmente no evita la RLS, así que el
-- diagnóstico recorre empresa por empresa fijando el contexto.
CREATE OR REPLACE FUNCTION pg_temp.diagnose_data_integrity()
RETURNS TABLE (
  tenant_id uuid,
  tenant_name text,
  issue_code text,
  severity text,
  entity text,
  entity_id text,
  description text,
  auto_fixable boolean
)
LANGUAGE plpgsql
AS $$
DECLARE
  organization_record record;
BEGIN
  FOR organization_record IN
    SELECT organization.id, organization.name
    FROM organizations AS organization
    ORDER BY organization.name
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'true', true);
    PERFORM set_config('app.branch_all', 'true', true);
    PERFORM set_config('app.branch_ids', '', true);

    -- 1. Usuario activo sin ninguna sucursal asignada.
    RETURN QUERY
    SELECT organization_record.id, organization_record.name::text,
           'USER_WITHOUT_BRANCH'::text, 'CRITICAL'::text,
           'membership'::text, membership.user_id::text,
           'El usuario no tiene ninguna sucursal asignada y no puede operar.'::text,
           false
    FROM memberships AS membership
    WHERE membership.tenant_id = organization_record.id
      AND membership.is_active = true
      AND NOT EXISTS (
        SELECT 1 FROM user_branch_assignments AS assignment
        WHERE assignment.tenant_id = membership.tenant_id
          AND assignment.user_id = membership.user_id
          AND assignment.revoked_at IS NULL
      );

    -- 2. Usuario con sucursales pero sin principal. Determinable sin
    --    ambigüedad solo cuando tiene exactamente una.
    RETURN QUERY
    SELECT organization_record.id, organization_record.name::text,
           'USER_WITHOUT_PRIMARY_BRANCH'::text, 'WARNING'::text,
           'membership'::text, membership.user_id::text,
           CASE
             WHEN active.count = 1
               THEN 'Sin sucursal principal; tiene una sola asignada y puede marcarse automáticamente.'
             ELSE 'Sin sucursal principal y con varias asignadas: hay que elegir cuál es.'
           END::text,
           active.count = 1
    FROM memberships AS membership
    JOIN LATERAL (
      SELECT COUNT(*)::int AS count,
             COUNT(*) FILTER (WHERE assignment.is_primary)::int AS primary_count
      FROM user_branch_assignments AS assignment
      WHERE assignment.tenant_id = membership.tenant_id
        AND assignment.user_id = membership.user_id
        AND assignment.revoked_at IS NULL
    ) AS active ON true
    WHERE membership.tenant_id = organization_record.id
      AND membership.is_active = true
      AND active.count > 0
      AND active.primary_count = 0;

    -- 3. Sucursal asignada que ya no está activa.
    RETURN QUERY
    SELECT organization_record.id, organization_record.name::text,
           'USER_ON_INACTIVE_BRANCH'::text, 'WARNING'::text,
           'user_branch_assignment'::text, assignment.id::text,
           ('El usuario sigue asignado a la sucursal ' || branch.name
             || ', que está ' || lower(branch.status) || '.')::text,
           false
    FROM user_branch_assignments AS assignment
    JOIN branches AS branch
      ON branch.tenant_id = assignment.tenant_id
     AND branch.id = assignment.branch_id
    WHERE assignment.tenant_id = organization_record.id
      AND assignment.revoked_at IS NULL
      AND (branch.status <> 'ACTIVE' OR branch.archived_at IS NOT NULL);

    -- 4. Perfil operativo que no corresponde con sus asignaciones.
    RETURN QUERY
    SELECT organization_record.id, organization_record.name::text,
           'OPERATIONAL_TYPE_MISMATCH'::text, 'CRITICAL'::text,
           'membership'::text, membership.user_id::text,
           ('Perfil operativo ' || membership.operational_type
             || ' sin la asignación vigente que lo respalde.')::text,
           false
    FROM memberships AS membership
    WHERE membership.tenant_id = organization_record.id
      AND membership.is_active = true
      AND (
        (
          membership.operational_type = 'CASHIER'
          AND NOT EXISTS (
            SELECT 1 FROM cash_register_assignments AS assignment
            WHERE assignment.tenant_id = membership.tenant_id
              AND assignment.cashier_user_id = membership.user_id
              AND assignment.status = 'ACTIVE'
          )
        )
        OR (
          membership.operational_type = 'CASH_OFFICER'
          AND NOT EXISTS (
            SELECT 1 FROM cash_officer_assignments AS assignment
            WHERE assignment.tenant_id = membership.tenant_id
              AND assignment.officer_user_id = membership.user_id
              AND assignment.status = 'ACTIVE'
          )
        )
      );

    -- 5. La misma persona como cajero y oficial a la vez.
    RETURN QUERY
    SELECT organization_record.id, organization_record.name::text,
           'CASHIER_AND_OFFICER'::text, 'CRITICAL'::text,
           'membership'::text, cashier.cashier_user_id::text,
           'La misma persona figura como cajero y como oficial de caja al mismo tiempo.'::text,
           false
    FROM cash_register_assignments AS cashier
    JOIN cash_officer_assignments AS officer
      ON officer.tenant_id = cashier.tenant_id
     AND officer.officer_user_id = cashier.cashier_user_id
     AND officer.status = 'ACTIVE'
    WHERE cashier.tenant_id = organization_record.id
      AND cashier.status = 'ACTIVE'
      AND COALESCE(cashier.dual_profile_exception, false) = false;

    -- 6. Cajero activo sin secuencias: se pueden crear con los valores por
    --    defecto sin riesgo, porque todavía no ha emitido ningún número.
    RETURN QUERY
    SELECT organization_record.id, organization_record.name::text,
           'CASHIER_WITHOUT_SEQUENCE'::text, 'WARNING'::text,
           'membership'::text, assignment.cashier_user_id::text,
           'Cajero activo sin secuencias de ingreso y egreso.'::text,
           true
    FROM cash_register_assignments AS assignment
    WHERE assignment.tenant_id = organization_record.id
      AND assignment.status = 'ACTIVE'
      AND NOT EXISTS (
        SELECT 1 FROM cash_cashier_sequences AS sequence
        WHERE sequence.tenant_id = assignment.tenant_id
          AND sequence.cashier_user_id = assignment.cashier_user_id
      );

    -- 7. Jornada de cajero abierta desde hace más de un día operativo.
    RETURN QUERY
    SELECT organization_record.id, organization_record.name::text,
           'STALE_OPEN_CASH_SESSION'::text, 'CRITICAL'::text,
           'cash_session'::text, session.id::text,
           ('Jornada abierta desde el ' || session.operational_date
             || ' sin cerrar.')::text,
           false
    FROM cash_sessions AS session
    WHERE session.tenant_id = organization_record.id
      AND session.status IN ('OPEN', 'REOPENED')
      AND session.operational_date < (
        (CURRENT_TIMESTAMP AT TIME ZONE (
          SELECT organization.timezone FROM organizations AS organization
          WHERE organization.id = organization_record.id
        ))::date
      );

    -- 8. Más de una caja por sucursal y moneda: son las "Caja-1, Caja-2"
    --    que el modelo actual ya no necesita. No se tocan (guardan
    --    historial), pero conviene saber que están.
    RETURN QUERY
    SELECT organization_record.id, organization_record.name::text,
           'REDUNDANT_CASH_REGISTER'::text, 'INFO'::text,
           'branch'::text, duplicated.branch_id::text,
           ('La sucursal mantiene ' || duplicated.count
             || ' cajas activas en ' || duplicated.currency
             || '; el modelo actual solo necesita una.')::text,
           false
    FROM (
      SELECT register.branch_id, register.currency, COUNT(*)::int AS count
      FROM cash_registers AS register
      WHERE register.tenant_id = organization_record.id
        AND register.status = 'ACTIVE'
        AND register.archived_at IS NULL
      GROUP BY register.branch_id, register.currency
      HAVING COUNT(*) > 1
    ) AS duplicated;

    -- 9. Pago confirmado sin distribución.
    RETURN QUERY
    SELECT organization_record.id, organization_record.name::text,
           'PAYMENT_WITHOUT_ALLOCATION'::text, 'CRITICAL'::text,
           'payment'::text, payment.id::text,
           ('El pago ' || payment.receipt_number
             || ' está confirmado pero no se sabe a qué se aplicó.')::text,
           false
    FROM payments AS payment
    WHERE payment.tenant_id = organization_record.id
      AND payment.status = 'CONFIRMED'
      AND NOT EXISTS (
        SELECT 1 FROM payment_allocations AS allocation
        WHERE allocation.tenant_id = payment.tenant_id
          AND allocation.payment_id = payment.id
      );

    -- 10. Recibo sin pago relacionado.
    RETURN QUERY
    SELECT organization_record.id, organization_record.name::text,
           'RECEIPT_WITHOUT_PAYMENT'::text, 'CRITICAL'::text,
           'payment_receipt'::text, receipt.id::text,
           ('El recibo ' || receipt.receipt_number
             || ' no apunta a ningún pago existente.')::text,
           false
    FROM payment_receipts AS receipt
    WHERE receipt.tenant_id = organization_record.id
      AND NOT EXISTS (
        SELECT 1 FROM payments AS payment
        WHERE payment.tenant_id = receipt.tenant_id
          AND payment.id = receipt.payment_id
      );

    -- 11. Todo lo que ve el detector financiero, con su propia severidad.
    RETURN QUERY
    SELECT organization_record.id, organization_record.name::text,
           detected.finding_type::text, detected.severity::text,
           CASE
             WHEN detected.payment_id IS NOT NULL THEN 'payment'
             WHEN detected.loan_id IS NOT NULL THEN 'loan'
             ELSE 'tenant'
           END::text,
           COALESCE(
             detected.payment_id::text,
             detected.loan_id::text,
             organization_record.id::text
           ),
           ('Inconsistencia financiera detectada'
             || COALESCE(
                  ' por ' || detected.difference_amount::text, ''
                ))::text,
           false
    FROM detect_financial_inconsistencies_067(organization_record.id) AS detected;
  END LOOP;

  PERFORM set_config('app.tenant_id', '', true);
  PERFORM set_config('app.branch_scope_enabled', 'false', true);
  PERFORM set_config('app.branch_all', 'false', true);
END
$$;

\echo ''
\echo '=== Resumen por tipo de problema ==='
SELECT issue_code,
       severity,
       COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE auto_fixable)::int AS "corregible_automaticamente"
FROM pg_temp.diagnose_data_integrity()
GROUP BY issue_code, severity
ORDER BY
  CASE severity WHEN 'CRITICAL' THEN 1 WHEN 'WARNING' THEN 2 ELSE 3 END,
  issue_code;

\echo ''
\echo '=== Detalle (primeras 200 filas) ==='
SELECT tenant_name, issue_code, severity, entity, entity_id, description
FROM pg_temp.diagnose_data_integrity()
ORDER BY
  CASE severity WHEN 'CRITICAL' THEN 1 WHEN 'WARNING' THEN 2 ELSE 3 END,
  tenant_name, issue_code
LIMIT 200;

\echo ''
\echo '=== Migraciones registradas ==='
SELECT COUNT(*)::int AS aplicadas, MAX(version)::int AS ultima
FROM schema_migrations;
