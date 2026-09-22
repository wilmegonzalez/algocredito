-- PrestaFlow 077: tipo de entidad de la empresa.
--
-- PrestaFlow sirve por igual a una financiera constituida y a quien presta
-- por su cuenta. La primera tiene RNC; la segunda no tiene por qué tenerlo, y
-- exigírselo la deja fuera sin motivo: prestar dinero no requiere estar
-- inscrito para que el sistema pueda llevar la cuenta.
--
-- `entity_type` declara cuál es cada una:
--
--   * PERSON  — prestamista particular. La identificación fiscal es opcional
--               y, si la pone, suele ser su cédula.
--   * COMPANY — empresa u organización. Puede registrar su RNC.
--
-- La identificación fiscal **no pasa a ser obligatoria en ningún caso**. El
-- tipo de entidad solo decide cómo se nombra el campo y qué recomienda el
-- checklist; nunca bloquea el alta, un préstamo, un recibo ni un contrato.
--
-- Compatibilidad: las empresas existentes que ya declararon una identificación
-- fiscal se marcan como COMPANY, que es lo que venían siendo. Las que nunca
-- la pusieron quedan como PERSON, que describe mejor su situación y les evita
-- un requisito que nunca cumplieron. Ninguna pierde datos: `tax_id` y
-- `tax_id_type` se conservan intactos.
--
-- Migración puramente estructural más un relleno derivado de los datos que ya
-- existen. No borra ni reescribe ninguna identificación.
\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS entity_type varchar(20);

-- El relleno mira lo que cada empresa ya declaró. Se hace antes de fijar el
-- valor por defecto y la restricción para que ninguna fila quede fuera.
UPDATE organizations
   SET entity_type = CASE
     WHEN btrim(COALESCE(tax_id, '')) <> '' THEN 'COMPANY'
     ELSE 'PERSON'
   END
 WHERE entity_type IS NULL;

ALTER TABLE organizations
  ALTER COLUMN entity_type SET DEFAULT 'COMPANY';
ALTER TABLE organizations
  ALTER COLUMN entity_type SET NOT NULL;

ALTER TABLE organizations
  DROP CONSTRAINT IF EXISTS organizations_entity_type_valid_077;
ALTER TABLE organizations
  ADD CONSTRAINT organizations_entity_type_valid_077 CHECK (
    entity_type IN ('PERSON', 'COMPANY')
  );

COMMENT ON COLUMN organizations.entity_type IS
  'Naturaleza de quien opera: PERSON (prestamista particular) o COMPANY '
  '(empresa u organización). Decide cómo se nombra la identificación fiscal '
  'y qué recomienda el checklist. Nunca la vuelve obligatoria.';

-- ---------------------------------------------------------------------------
-- Verificación
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  sin_tipo int;
  con_rnc_mal_marcadas int;
BEGIN
  SELECT count(*) INTO sin_tipo
    FROM organizations WHERE entity_type IS NULL;
  IF sin_tipo > 0 THEN
    RAISE EXCEPTION 'Quedan % empresas sin tipo de entidad.', sin_tipo;
  END IF;

  -- Nadie que ya tuviera identificación fiscal puede haber quedado como
  -- particular: perdería la etiqueta correcta en sus documentos.
  SELECT count(*) INTO con_rnc_mal_marcadas
    FROM organizations
   WHERE btrim(COALESCE(tax_id, '')) <> ''
     AND entity_type <> 'COMPANY';
  IF con_rnc_mal_marcadas > 0 THEN
    RAISE EXCEPTION
      'Hay % empresas con identificación fiscal marcadas como particular.',
      con_rnc_mal_marcadas;
  END IF;

  RAISE NOTICE 'Tipo de entidad asignado a todas las empresas.';
END;
$$;

INSERT INTO schema_migrations (version, name)
VALUES (77, 'tenant_entity_type')
ON CONFLICT (version) DO NOTHING;

COMMIT;
