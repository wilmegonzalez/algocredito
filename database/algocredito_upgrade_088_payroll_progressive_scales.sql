-- PrestaFlow 088: escalas progresivas y topes sobre la base en nómina.
--
-- El motor de nómina sabía expresar cuatro cosas: importe fijo, porcentaje
-- del salario, porcentaje del bruto y tarifa por hora. Con eso no se puede
-- escribir un impuesto sobre la renta, que en República Dominicana —y en casi
-- cualquier país— es una escala por tramos: exento hasta cierto monto, un
-- porcentaje sobre el excedente del primer tramo, otro sobre el segundo.
--
-- Tampoco se podía expresar bien un tope de cotización. `cap_amount` limita el
-- resultado, no la base. Para un porcentaje lineal da lo mismo —el 2,87 % de
-- un salario tope equivale a topar el resultado—, pero obliga a recalcular ese
-- número cada vez que cambia el salario mínimo cotizable, y quien lo lea no
-- sabrá de dónde salió. Con `base_cap_amount` se escribe el tope donde está en
-- la ley: sobre el salario que cotiza.
--
-- Y falta una tercera: el ISR no se calcula sobre el bruto sino sobre el bruto
-- menos las cotizaciones de seguridad social. `base_exclude_codes` nombra qué
-- descuentos se restan antes de aplicar la escala.
--
-- Esta migración no trae ninguna cifra dominicana. Añade la forma; los montos,
-- porcentajes y tramos los escribe cada empresa en sus conceptos, y se
-- ofrecen aparte como plantilla que hay que aplicar a propósito.
--
-- Es aditiva: columnas nuevas con valores por defecto que reproducen la
-- conducta actual, y una restricción ampliada que no rechaza ninguna fila
-- existente.
\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------------------
-- Tope sobre la base y exclusiones
-- ---------------------------------------------------------------------------
ALTER TABLE payroll_concepts
  ADD COLUMN IF NOT EXISTS base_cap_amount numeric(18,2),
  ADD COLUMN IF NOT EXISTS base_exclude_codes text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS brackets jsonb;

COMMENT ON COLUMN payroll_concepts.base_cap_amount IS
  'Techo del salario o bruto sobre el que se calcula. NULL = sin tope. Es el '
  'tope de cotización de la ley, no un tope del resultado.';
COMMENT ON COLUMN payroll_concepts.base_exclude_codes IS
  'Códigos de deducciones que se restan de la base antes de calcular. El ISR '
  'dominicano se aplica sobre el bruto menos AFP y SFS.';
COMMENT ON COLUMN payroll_concepts.brackets IS
  'Tramos de una escala progresiva, solo para calculation = PROGRESSIVE_SCALE. '
  'Arreglo ordenado de {from, rate, fixed}: desde qué monto anualizado aplica, '
  'qué porcentaje sobre el excedente, y qué importe fijo acumulado arrastra.';

ALTER TABLE payroll_concepts
  DROP CONSTRAINT IF EXISTS payroll_concepts_base_cap_088;
ALTER TABLE payroll_concepts
  ADD CONSTRAINT payroll_concepts_base_cap_088 CHECK (
    base_cap_amount IS NULL OR base_cap_amount >= 0
  );

-- ---------------------------------------------------------------------------
-- El nuevo tipo de cálculo
--
-- Se reemplaza la restricción entera porque una CHECK no se amplía: se retira
-- y se vuelve a poner. Los cinco valores anteriores siguen admitiéndose, así
-- que ninguna fila existente la incumple.
-- ---------------------------------------------------------------------------
ALTER TABLE payroll_concepts
  DROP CONSTRAINT IF EXISTS payroll_concepts_calculation_084;
ALTER TABLE payroll_concepts
  ADD CONSTRAINT payroll_concepts_calculation_084 CHECK (
    calculation IN (
      'FIXED', 'PERCENT_OF_BASE', 'PERCENT_OF_GROSS',
      'PER_HOUR', 'MANUAL', 'PROGRESSIVE_SCALE'
    )
  );

-- Una escala sin tramos no calcula nada, y unos tramos sin escala son ruido
-- que alguien acabará interpretando como vigentes.
ALTER TABLE payroll_concepts
  DROP CONSTRAINT IF EXISTS payroll_concepts_brackets_088;
ALTER TABLE payroll_concepts
  ADD CONSTRAINT payroll_concepts_brackets_088 CHECK (
    (calculation = 'PROGRESSIVE_SCALE') = (brackets IS NOT NULL)
  );

ALTER TABLE payroll_concepts
  DROP CONSTRAINT IF EXISTS payroll_concepts_brackets_shape_088;
ALTER TABLE payroll_concepts
  ADD CONSTRAINT payroll_concepts_brackets_shape_088 CHECK (
    brackets IS NULL
    OR (jsonb_typeof(brackets) = 'array' AND jsonb_array_length(brackets) > 0)
  );

-- ---------------------------------------------------------------------------
-- El período de la escala
--
-- Una escala legal viene expresada al año; la nómina se paga al mes o a la
-- quincena. Guardar el período evita que alguien divida por doce a mano y se
-- equivoque en la quincena.
-- ---------------------------------------------------------------------------
ALTER TABLE payroll_concepts
  ADD COLUMN IF NOT EXISTS bracket_period varchar(10);

COMMENT ON COLUMN payroll_concepts.bracket_period IS
  'Período en el que están escritos los tramos: ANNUAL o MONTHLY. El cálculo '
  'lleva la base del renglón a ese período, aplica la escala y devuelve el '
  'resultado al período de la nómina.';

ALTER TABLE payroll_concepts
  DROP CONSTRAINT IF EXISTS payroll_concepts_bracket_period_088;
ALTER TABLE payroll_concepts
  ADD CONSTRAINT payroll_concepts_bracket_period_088 CHECK (
    bracket_period IS NULL OR bracket_period IN ('ANNUAL', 'MONTHLY')
  );

INSERT INTO schema_migrations (version, name)
VALUES (88, 'payroll_progressive_scales')
ON CONFLICT (version) DO NOTHING;

COMMIT;
