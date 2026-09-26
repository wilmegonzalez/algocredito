-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
DECLARE
  n integer;
  faltan text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version = 140 OR (version > 140 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN
    RAISE EXCEPTION 'FALLO 140: migración no registrada';
  END IF;

  -- Plantilla 2026.2: las cuentas nuevas y la asignación de roles.
  SELECT count(*) INTO n FROM accounting_chart_template_accounts
   WHERE profile = 'RD_LENDING_SME' AND edition = '2026.2';
  IF n <> 97 THEN
    RAISE EXCEPTION 'FALLO 140: la plantilla RD_LENDING_SME 2026.2 tiene % cuentas (se esperan 97)', n;
  END IF;
  SELECT count(*) INTO n FROM accounting_chart_template_roles WHERE profile = 'RD_LENDING_SME' AND edition = '2026.2';
  IF n < 20 THEN
    RAISE EXCEPTION 'FALLO 140: la plantilla 2026.2 asigna % roles', n;
  END IF;
  SELECT count(*) INTO n
    FROM accounting_chart_template_roles rol
    JOIN accounting_chart_template_accounts cuenta
      ON cuenta.profile = rol.profile AND cuenta.edition = rol.edition AND cuenta.code = rol.account_code
   WHERE NOT accounting_role_account_compatible_140(rol.role_code, cuenta.account_type, cuenta.normal_balance);
  IF n > 0 THEN
    RAISE EXCEPTION 'FALLO 140: la plantilla asigna % roles a cuentas de otra clase', n;
  END IF;

  -- Tablas nuevas, aisladas.
  SELECT string_agg(tabla, ', ') INTO faltan FROM (VALUES
    ('accounting_loan_policies'), ('accounting_fee_treatment_rules'),
    ('accounting_credit_loss_policies'), ('accounting_credit_loss_buckets'),
    ('loan_charge_offs'), ('loan_accounting_adjustments')
  ) AS esperado(tabla)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_class WHERE relname = esperado.tabla AND relrowsecurity AND relforcerowsecurity
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 140: sin FORCE ROW LEVEL SECURITY: %', faltan;
  END IF;

  -- Componentes con préstamo, rol y lado.
  SELECT string_agg(columna, ', ') INTO faltan FROM (VALUES ('loan_id'), ('role_code'), ('direction')) AS esperado(columna)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_name = 'accounting_event_components' AND column_name = esperado.columna
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 140: faltan columnas de componente: %', faltan;
  END IF;
  -- El capital es cartera en todos los componentes que lo mueven.
  IF EXISTS (
    SELECT 1 FROM (VALUES ('PRINCIPAL'), ('PRINCIPAL_INCREASE'), ('PRINCIPAL_DECREASE'), ('CHARGE_OFF_PRINCIPAL')) AS c(component)
     WHERE (SELECT role_code FROM accounting_component_role_140(c.component)) IS DISTINCT FROM 'LOAN_PRINCIPAL_RECEIVABLE'
  ) THEN
    RAISE EXCEPTION 'FALLO 140: un componente de capital no va a cartera';
  END IF;

  -- Guardas.
  SELECT count(*) INTO n FROM pg_trigger
   WHERE NOT tgisinternal AND tgname IN (
     'accounting_role_class_guard_140', 'accounting_mapping_class_guard_140',
     'accounting_component_position_guard_140', 'loan_accounting_adjustment_guard_140',
     'loan_accounting_adjustment_effect_140', 'loan_charge_off_guard_140',
     'accounting_loan_policy_guard_140', 'accounting_credit_loss_policy_guard_140',
     'accounting_fee_rule_guard_140', 'accounting_credit_loss_bucket_guard_140',
     'accounting_chart_template_role_immutable_140'
   );
  IF n <> 11 THEN
    RAISE EXCEPTION 'FALLO 140: faltan guardas de la cartera devengada (% de 11)', n;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'loan_accounting_adjustment_effect_140' AND tgdeferrable AND tginitdeferred
  ) THEN
    RAISE EXCEPTION 'FALLO 140: el efecto de cada ajuste no se comprueba al confirmar';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'loan_charge_off_shape_140'
       AND pg_get_constraintdef(oid) LIKE '%decided_by <> requested_by%'
  ) THEN
    RAISE EXCEPTION 'FALLO 140: el castigo no exige que decida alguien distinto de quien solicita';
  END IF;
  SELECT count(*) INTO n FROM pg_proc
   WHERE proname IN (
     'loan_accounting_position_140', 'loan_accounting_kind_position_140', 'loan_accounting_adjustment_effect_140',
     'accounting_component_role_140', 'accounting_role_account_compatible_140', 'loan_is_charged_off_140'
   ) AND NOT prosecdef AND array_to_string(proconfig, ',') LIKE '%search_path=pg_catalog, public, pg_temp%';
  IF n <> 6 THEN
    RAISE EXCEPTION 'FALLO 140: funciones de posición sin search_path fijo o con SECURITY DEFINER';
  END IF;
END $$;

-- Datos, empresa por empresa.
DO $$
DECLARE
  empresa record;
  n integer;
BEGIN
  FOR empresa IN SELECT id FROM organizations ORDER BY created_at LOOP
    PERFORM set_config('app.tenant_id', empresa.id::text, true);
    PERFORM set_config('app.branch_scope_enabled', 'false', true);
    -- Todo componente tiene el rol y un lado admitido por su catálogo.
    SELECT count(*) INTO n
      FROM accounting_event_components componente
      CROSS JOIN LATERAL accounting_component_role_140(componente.component) catalogo
     WHERE componente.role_code <> catalogo.role_code
        OR (componente.direction <> catalogo.direction AND NOT catalogo.reversible);
    IF n > 0 THEN
      RAISE EXCEPTION 'FALLO 140: empresa % con % componentes fuera de su catálogo', empresa.id, n;
    END IF;
    -- Ninguna posición reconocida negativa.
    SELECT count(*) INTO n FROM (
      SELECT componente.loan_id, componente.role_code,
             sum(CASE WHEN componente.direction = 'DEBIT' THEN componente.amount ELSE -componente.amount END)
               * CASE WHEN componente.role_code IN ('CREDIT_LOSS_ALLOWANCE', 'LOAN_FEE_DEFERRED_INCOME', 'WORKOUT_CAPITALIZATION') THEN -1 ELSE 1 END AS saldo
        FROM accounting_event_components componente
        JOIN accounting_events evento ON evento.tenant_id = componente.tenant_id AND evento.id = componente.event_id
       WHERE componente.loan_id IS NOT NULL
         AND componente.role_code IN ('INTEREST_RECEIVABLE', 'LATE_FEE_RECEIVABLE', 'LOAN_FEE_RECEIVABLE',
                                      'CREDIT_LOSS_ALLOWANCE', 'LOAN_FEE_DEFERRED_INCOME', 'WORKOUT_CAPITALIZATION')
         AND evento.status IN ('PENDING', 'UNMAPPED', 'READY', 'POSTED')
       GROUP BY componente.loan_id, componente.role_code
    ) posiciones WHERE saldo < 0;
    IF n > 0 THEN
      RAISE EXCEPTION 'FALLO 140: empresa % con % posiciones de cartera negativas', empresa.id, n;
    END IF;
    -- Cada ajuste mueve exactamente su importe.
    SELECT count(*) INTO n FROM loan_accounting_adjustments ajuste
     WHERE loan_accounting_adjustment_effect_140(ajuste.tenant_id, ajuste.id) <> ajuste.amount;
    IF n > 0 THEN
      RAISE EXCEPTION 'FALLO 140: empresa % con % ajustes sin su hecho o con otro importe', empresa.id, n;
    END IF;
    -- Un castigo aplicado tiene su hecho.
    SELECT count(*) INTO n FROM loan_charge_offs castigo
     WHERE castigo.status = 'APPLIED' AND NOT EXISTS (
       SELECT 1 FROM accounting_events evento
        WHERE evento.tenant_id = castigo.tenant_id AND evento.id = castigo.event_id
          AND evento.source_type = 'loan_charge_off' AND evento.source_id = castigo.id
     );
    IF n > 0 THEN
      RAISE EXCEPTION 'FALLO 140: empresa % con % castigos aplicados sin su hecho', empresa.id, n;
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);
  PERFORM set_config('app.branch_scope_enabled', '', true);
END $$;
SELECT 'VERIFY 140 OK' AS resultado;
