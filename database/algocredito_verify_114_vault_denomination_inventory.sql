-- verify-mode: read-only
--
-- Comprueba el resultado: que exista el libro de billetes de la bóveda, que
-- esté aislado por empresa, que no se pueda reescribir y que el importe de un
-- movimiento no pueda separarse de su desglose.
\set ON_ERROR_STOP on
DO $$
DECLARE
  faltan text;
  descuadre numeric;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM schema_migrations
     WHERE version=114 OR (version>114 AND name ~ '^baseline_v[0-9]{3,}$')
  ) THEN RAISE EXCEPTION 'FALLO 114: migración no registrada'; END IF;

  IF to_regclass('public.cash_vault_denomination_movements') IS NULL THEN
    RAISE EXCEPTION 'FALLO 114: falta el libro de denominaciones de bóveda';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='public' AND c.relname='cash_vault_denomination_movements'
       AND c.relrowsecurity AND c.relforcerowsecurity
  ) THEN RAISE EXCEPTION 'FALLO 114: el libro de bóveda no fuerza RLS'; END IF;

  SELECT string_agg(esperado.nombre, ', ') INTO faltan
  FROM (VALUES
    ('cash_vault_denomination_guard_114'),
    ('cash_vault_movement_denomination_sum_114')
  ) AS esperado(nombre)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname=esperado.nombre AND NOT tgisinternal
  );
  IF faltan IS NOT NULL THEN
    RAISE EXCEPTION 'FALLO 114: faltan guardas: %', faltan;
  END IF;

  -- La comprobación de la suma tiene que ser diferida: en el INSERT el
  -- movimiento todavía no tiene líneas y una guarda inmediata haría imposible
  -- escribirlo.
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgname='cash_vault_movement_denomination_sum_114'
       AND tgdeferrable AND tginitdeferred
  ) THEN
    RAISE EXCEPTION 'FALLO 114: la comprobación de la suma no es diferida';
  END IF;

  IF to_regprocedure('public.cash_vault_inventory_114(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'FALLO 114: falta la función de inventario';
  END IF;

  -- Ningún movimiento denominado puede tener un desglose que no lo sume.
  SELECT count(*) INTO descuadre
    FROM cash_vault_movements movement
   WHERE movement.denominated
     AND movement.amount <> (
       SELECT coalesce(sum(denomination.face_value * line.quantity), 0)
         FROM cash_vault_denomination_movements line
         JOIN currency_denominations denomination
           ON denomination.id = line.denomination_id
        WHERE line.tenant_id = movement.tenant_id
          AND line.vault_movement_id = movement.id
     );
  IF descuadre <> 0 THEN
    RAISE EXCEPTION 'FALLO 114: % movimiento(s) de bóveda con desglose que no suma', descuadre;
  END IF;

  -- Y ninguna denominación puede quedar en negativo en ninguna bóveda.
  SELECT count(*) INTO descuadre
    FROM (
      SELECT tenant_id, vault_id, denomination_id,
             sum(CASE WHEN direction='IN' THEN quantity ELSE -quantity END) AS saldo
        FROM cash_vault_denomination_movements
       GROUP BY tenant_id, vault_id, denomination_id
    ) inventario
   WHERE saldo < 0;
  IF descuadre <> 0 THEN
    RAISE EXCEPTION 'FALLO 114: % denominación(es) en negativo en bóveda', descuadre;
  END IF;

  RAISE NOTICE 'VERIFY 114 OK';
END $$;
