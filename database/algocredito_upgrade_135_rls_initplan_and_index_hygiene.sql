-- AlgoCrédito 135: seguridad por fila evaluada una vez por consulta, índices
-- sin duplicar y mantenimiento proporcional a la escritura.
--
-- Medido sobre 168.000 pagos de una empresa (`algocredito_perf_seed.sql`),
-- un recorrido completo con el rol de la aplicación costaba 83 ms con el
-- alcance «todas las sucursales» y 171 ms con sucursales concretas; el mismo
-- recorrido sin RLS, 13 ms. La diferencia era la política: `current_setting`
-- se llamaba tres o cuatro veces **por fila** y `string_to_array(...)::uuid[]`
-- se volvía a calcular en cada una. Escritas como subconsultas escalares
-- —`tenant_id = (SELECT …)`— PostgreSQL las evalúa una sola vez por consulta
-- (InitPlan) y compara cada fila con un parámetro: 14 ms, el mismo tiempo que
-- sin RLS. La política dice exactamente lo mismo; solo cambia cuántas veces
-- se lee la sesión.
--
-- Lo que NO cambia: qué filas ve cada empresa y cada sucursal, FORCE ROW LEVEL
-- SECURITY, los nombres de las políticas, su tipo (PERMISSIVE/RESTRICTIVE) y
-- el comando al que aplican. Una política de empresa cuya sesión no tiene
-- `app.tenant_id` sigue sin devolver nada.
--
-- La función `branch_scope_allows_043` se conserva —la usan verificaciones
-- anteriores— pero las políticas dejan de llamarla: una función SQL con
-- subconsultas no se integra en el plan y costaba 730 ms en la misma prueba.
-- Cualquier tabla nueva debe escribir sus políticas con la forma de esta
-- migración (ver DISENO_MULTITENANT.md).
\set ON_ERROR_STOP on
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Políticas de empresa: `tenant_id = (SELECT …)`.
--
-- Cubre las dos formas que había: con NULLIF (143 políticas) y sin él (8,
-- anteriores a la 020). La segunda lanzaba «invalid input syntax for type
-- uuid» cuando la sesión no tenía empresa; ahora, como las demás, no devuelve
-- filas. Ningún código dependía de ese error.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  policy record;
  tenant_old_1 constant text := '(NULLIF(current_setting(''app.tenant_id''::text, true), ''''::text))::uuid';
  tenant_old_2 constant text := '(current_setting(''app.tenant_id''::text, true))::uuid';
  tenant_new   constant text := '(SELECT NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid)';
  new_using text;
  new_check text;
  rewritten int := 0;
BEGIN
  FOR policy IN
    SELECT schemaname, tablename, policyname, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND (qual LIKE '%current_setting(''app.tenant_id''%'
           OR with_check LIKE '%current_setting(''app.tenant_id''%')
  LOOP
    new_using := replace(replace(policy.qual, tenant_old_1, tenant_new), tenant_old_2, tenant_new);
    new_check := replace(replace(policy.with_check, tenant_old_1, tenant_new), tenant_old_2, tenant_new);
    IF new_using IS DISTINCT FROM policy.qual OR new_check IS DISTINCT FROM policy.with_check THEN
      IF policy.with_check IS NOT NULL AND policy.qual IS NOT NULL THEN
        EXECUTE format('ALTER POLICY %I ON %I.%I USING (%s) WITH CHECK (%s)',
          policy.policyname, policy.schemaname, policy.tablename, new_using, new_check);
      ELSIF policy.qual IS NOT NULL THEN
        EXECUTE format('ALTER POLICY %I ON %I.%I USING (%s)',
          policy.policyname, policy.schemaname, policy.tablename, new_using);
      ELSE
        EXECUTE format('ALTER POLICY %I ON %I.%I WITH CHECK (%s)',
          policy.policyname, policy.schemaname, policy.tablename, new_check);
      END IF;
      rewritten := rewritten + 1;
    END IF;
  END LOOP;
  RAISE NOTICE 'Migración 135: % políticas de empresa reescritas.', rewritten;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Políticas de sucursal: la misma regla que `branch_scope_allows_043`,
--    con la sesión leída una vez.
--
-- Cada llamada `branch_scope_allows_043(<columna>)` se sustituye por la
-- expresión equivalente; las composiciones (`branch_id IS NULL OR …`,
-- `f(origen) OR f(destino)`, la de auditoría) se conservan tal cual.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  policy record;
  new_using text;
  new_check text;
  rewritten int := 0;
  -- Las políticas se guardan con el nombre calificado o sin él según la
  -- versión que las creó; se cubren las dos escrituras.
  branch_pattern constant text := '(public\.)?branch_scope_allows_043\(([a-z_]+)\)';
  branch_new constant text :=
    '((SELECT COALESCE(NULLIF(current_setting(''app.branch_scope_enabled'', true), ''''), ''false'') <> ''true'')'
    || ' OR (SELECT COALESCE(NULLIF(current_setting(''app.branch_all'', true), ''''), ''false'') = ''true'')'
    || ' OR \2 = ANY(((SELECT COALESCE(string_to_array(NULLIF(current_setting(''app.branch_ids'', true), ''''), '','')::uuid[], ''{}''::uuid[])))::uuid[]))';
BEGIN
  FOR policy IN
    SELECT schemaname, tablename, policyname, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND (qual ~ 'branch_scope_allows_043\(' OR with_check ~ 'branch_scope_allows_043\(')
  LOOP
    new_using := regexp_replace(policy.qual, branch_pattern, branch_new, 'g');
    new_check := regexp_replace(policy.with_check, branch_pattern, branch_new, 'g');
    IF policy.with_check IS NOT NULL AND policy.qual IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON %I.%I USING (%s) WITH CHECK (%s)',
        policy.policyname, policy.schemaname, policy.tablename, new_using, new_check);
    ELSIF policy.qual IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON %I.%I USING (%s)',
        policy.policyname, policy.schemaname, policy.tablename, new_using);
    ELSE
      EXECUTE format('ALTER POLICY %I ON %I.%I WITH CHECK (%s)',
        policy.policyname, policy.schemaname, policy.tablename, new_check);
    END IF;
    rewritten := rewritten + 1;
  END LOOP;
  RAISE NOTICE 'Migración 135: % políticas de sucursal reescritas.', rewritten;
END $$;

-- Ninguna política puede quedar leyendo la sesión fila a fila: cada
-- `current_setting` debe estar dentro de su propio `(SELECT …)`.
DO $$
DECLARE
  offenders text;
BEGIN
  SELECT string_agg(tablename || '.' || policyname, ', ')
    INTO offenders
    FROM pg_policies
   WHERE schemaname = 'public'
     AND (
       COALESCE(qual, '') ~ 'branch_scope_allows_043\('
       OR COALESCE(with_check, '') ~ 'branch_scope_allows_043\('
       -- PostgreSQL almacena las subconsultas como «( SELECT …»: tantas
       -- lecturas de sesión como subconsultas, ni una fuera de ellas.
       OR (length(COALESCE(qual, '')) - length(replace(COALESCE(qual, ''), 'current_setting(''app.', ''))) / 21
          <> (length(COALESCE(qual, '')) - length(replace(COALESCE(qual, ''), '( SELECT ', ''))) / 9
       OR (length(COALESCE(with_check, '')) - length(replace(COALESCE(with_check, ''), 'current_setting(''app.', ''))) / 21
          <> (length(COALESCE(with_check, '')) - length(replace(COALESCE(with_check, ''), '( SELECT ', ''))) / 9
     );
  IF offenders IS NOT NULL THEN
    RAISE EXCEPTION 'MIGRATION_135_POLICY_NOT_REWRITTEN: %', offenders;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Índices duplicados.
--
-- Cada uno de estos está cubierto por otro índice de la misma tabla con las
-- mismas columnas en el mismo orden (o por la clave única equivalente). Un
-- índice duplicado no acelera ninguna lectura y cobra en cada escritura:
-- `payment_allocations` y `payment_receipts` reciben una fila por cobro.
-- Las verificaciones 069 y 075 que los nombran son informativas
-- (cuentan lo encontrado sin detener el despliegue).
-- ---------------------------------------------------------------------------
DROP INDEX IF EXISTS idx_payment_allocations_tenant_payment_069;  -- ⊂ payment_allocations_goal_payment_idx (tenant_id, payment_id) INCLUDE (…)
DROP INDEX IF EXISTS idx_payment_receipts_tenant_payment_069;     -- = payment_receipts_tenant_id_payment_id_key (única)
DROP INDEX IF EXISTS idx_loan_disbursements_confirmed_069;        -- ⊂ loan_disbursements_confirmed_loan_key (única, mismo predicado sin reversed_at)
DROP INDEX IF EXISTS notifications_recipient_feed_idx;            -- = notifications_recipient_recent_075
DROP INDEX IF EXISTS idx_roles_tenant_name;                       -- = roles_tenant_id_name_key (única)
DROP INDEX IF EXISTS idx_client_identity_documents_history;       -- = client_identity_documents_…_key (única; DESC se recorre al revés)
DROP INDEX IF EXISTS accounting_entry_one_per_event_120;          -- = accounting_entry_one_event_131 (única, mismo predicado)

-- ---------------------------------------------------------------------------
-- 4. Índices que faltaban, cada uno con su consulta.
-- ---------------------------------------------------------------------------
-- Saldo del préstamo = pagado − mora cobrada. La mora cobrada vive en las
-- asignaciones y en una cartera normal es una minoría de filas: el índice
-- parcial solo las contiene a ellas, y la resta se resuelve sin tocar las
-- asignaciones sin mora (ficha, listado de préstamos, cartera activa,
-- reportes, panel).
CREATE INDEX IF NOT EXISTS idx_payment_allocations_late_fee_135
  ON payment_allocations (tenant_id, payment_id)
  INCLUDE (late_fee_amount)
  WHERE late_fee_amount > 0;

-- Listado de pagos: `ORDER BY payment_date DESC, id DESC LIMIT 25`. El índice
-- anterior (tenant_id, payment_date DESC) no incluía `id`, así que cada
-- página terminaba en una ordenación incremental sobre los pagos del mismo
-- instante; con `id` el índice entrega el orden completo y la paginación por
-- cursor (payment_date, id) queda cubierta. Sustituye al anterior, que es su
-- prefijo.
CREATE INDEX IF NOT EXISTS idx_payments_tenant_date_id_135
  ON payments (tenant_id, payment_date DESC, id DESC);
DROP INDEX IF EXISTS idx_payments_date;

-- Promesas de un préstamo: historial de cobranza por préstamo y resumen del
-- oficial de negocio (`loan_id = ANY(…)`). No había índice por préstamo: cada
-- ficha recorría todas las promesas de la empresa.
CREATE INDEX IF NOT EXISTS idx_payment_promises_tenant_loan_135
  ON payment_promises (tenant_id, loan_id, promised_date DESC);

-- ---------------------------------------------------------------------------
-- 5. Mantenimiento proporcional a la escritura.
--
-- El umbral por defecto (20 % de la tabla) deja 72.000 tuplas muertas en una
-- tabla de 360.000 cuotas antes de limpiar. Las cuotas cambian en cada cobro
-- (`paid_amount`, `status`), y como esas columnas están indexadas la
-- actualización no es HOT: cada cobro deja una versión muerta en tabla e
-- índices. Los recorridos solo-índice de la cartera vencida dependen del
-- mapa de visibilidad que mantiene VACUUM; con el 5 % la limpieza llega antes
-- de que el índice parcial de cuotas pendientes se llene de versiones viejas.
-- `payments` y `payment_allocations` crecen por inserción y cambian poco:
-- solo se adelanta ANALYZE, para que el planificador vea el día en curso.
-- ---------------------------------------------------------------------------
ALTER TABLE installments SET (
  autovacuum_vacuum_scale_factor = 0.05,
  autovacuum_analyze_scale_factor = 0.02
);
ALTER TABLE payments SET (
  autovacuum_vacuum_scale_factor = 0.10,
  autovacuum_analyze_scale_factor = 0.02
);
ALTER TABLE payment_allocations SET (
  autovacuum_vacuum_scale_factor = 0.10,
  autovacuum_analyze_scale_factor = 0.02
);
ALTER TABLE audit_logs SET (
  autovacuum_vacuum_scale_factor = 0.10,
  autovacuum_analyze_scale_factor = 0.05
);

INSERT INTO schema_migrations(version, name)
VALUES (135, 'rls_initplan_and_index_hygiene') ON CONFLICT (version) DO NOTHING;
COMMIT;
