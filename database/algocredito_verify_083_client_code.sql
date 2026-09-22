-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Comprueba que el código visible del cliente quedó aplicado y relleno.
\set ON_ERROR_STOP on

DO $$
DECLARE sin_codigo bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 83) THEN
    RAISE EXCEPTION 'Falta migración 083';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'clients'
      AND column_name = 'client_code'
  ) THEN
    RAISE EXCEPTION 'clients.client_code no existe';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND indexname = 'clients_tenant_client_code_083'
  ) THEN
    RAISE EXCEPTION 'Falta la unicidad por empresa del código de cliente';
  END IF;
END $$;

/*
 * El relleno se comprueba empresa por empresa.
 *
 * `clients` fuerza RLS y eso alcanza al dueño de la tabla: un conteo global
 * sin `app.tenant_id` devuelve cero y parecería que está todo bien. Es el
 * mismo motivo por el que el relleno de la migración recorre las empresas.
 *
 * Solo se exige código a los clientes **anteriores** a la migración, que son
 * los que el relleno tenía que cubrir. Un cliente creado después puede no
 * tenerlo si la API todavía no se ha desplegado: el orden correcto es migrar
 * primero y desplegar después, así que esa ventana existe y es normal. Se
 * informa, no se falla.
 */
DO $$
DECLARE
  organization_record record;
  migrated_at timestamptz;
  previos bigint := 0;
  posteriores bigint := 0;
  parcial bigint;
BEGIN
  SELECT applied_at INTO migrated_at FROM schema_migrations WHERE version = 83;
  FOR organization_record IN SELECT id FROM organizations LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    SELECT count(*) INTO parcial
      FROM clients
     WHERE tenant_id = organization_record.id
       AND client_code IS NULL
       AND created_at < migrated_at;
    previos := previos + parcial;
    SELECT count(*) INTO parcial
      FROM clients
     WHERE tenant_id = organization_record.id
       AND client_code IS NULL
       AND created_at >= migrated_at;
    posteriores := posteriores + parcial;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  IF previos > 0 THEN
    RAISE EXCEPTION
      '% clientes anteriores a la migración quedaron sin código: el relleno no corrió',
      previos;
  END IF;
  IF posteriores > 0 THEN
    RAISE NOTICE
      'Aviso: % clientes creados después de la migración no tienen código. '
      'Ocurre si la API que lo genera aún no está desplegada.', posteriores;
  END IF;
  RAISE NOTICE 'OK: el relleno cubrió todos los clientes anteriores.';
END $$;
