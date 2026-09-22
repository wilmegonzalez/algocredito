-- verify-mode: read-only
\set ON_ERROR_STOP on
DO $$
BEGIN
  IF (SELECT included_modules FROM plans WHERE code='STARTER') <> '{}'::text[] THEN
    RAISE EXCEPTION 'FALLO 096: el plan gratuito no puede incluir módulos de pago';
  END IF;
  IF NOT (SELECT 'collections' = ANY(included_modules) FROM plans WHERE code='PRO') THEN
    RAISE EXCEPTION 'FALLO 096: Profesional no incluye mora y cobranza';
  END IF;
  -- La 096 asumía que «de pago» equivalía a «lo lleva todo», porque el único
  -- plan sin módulos era el gratuito. La 097 rompe esa equivalencia: crea un
  -- primer plan de pago (Emprendedor) que a propósito no incluye ninguno. Lo
  -- que la 096 sí estableció, y sigue siendo cierto, es que los dos planes
  -- superiores los llevan.
  IF EXISTS (
    SELECT 1 FROM plans
    WHERE code IN ('PRO', 'BUSINESS')
      AND NOT (included_modules @> ARRAY[
        'accounting', 'payroll', 'employees', 'collections'
      ]::text[])
  ) THEN
    RAISE EXCEPTION 'FALLO 096: un plan superior perdió alguno de los cuatro módulos';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version=96) THEN
    RAISE EXCEPTION 'FALLO 096: la migración no quedó registrada';
  END IF;
END $$;
SELECT 'OK: catálogo de módulos por plan' AS resultado;
