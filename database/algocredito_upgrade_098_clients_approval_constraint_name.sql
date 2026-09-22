-- AlgoCredito 098: una sola restricción de «activo exige aprobado» en clients.
--
-- La regla está escrita dos veces y las dos dicen lo mismo:
--
-- 1. `algocredito_install.sql` la creó sin nombre dentro del CREATE TABLE, así
--    que PostgreSQL la llamó `clients_check`.
-- 2. La migración 013 añadió `clients_active_requires_approval`, y su guardia
--    pregunta por el nombre: como ese nombre no existía, la añadió encima.
--
-- El resultado es que una base actualizada lleva las dos y una instalación
-- nueva —que se levanta desde el baseline— lleva solo la segunda. Ninguna de
-- las dos está mal: comprueban lo mismo. Lo que está mal es que dependa del
-- camino, porque entonces «el esquema» deja de ser una sola cosa y la matriz
-- de migraciones no puede comparar los dos caminos.
--
-- Se conserva la nombrada. Un nombre propio es lo que permite hablar de ella
-- en un mensaje de error, en un diagnóstico y en una migración futura;
-- `clients_check` es lo que PostgreSQL escribe cuando nadie eligió nada.
--
-- No cambia ninguna validación: al terminar, la misma regla se sigue
-- aplicando, una sola vez en vez de dos.
\set ON_ERROR_STOP on

BEGIN;

/*
 * Primero se deja la nombrada en un estado conocido.
 *
 * Se retira y se vuelve a poner en la misma transacción en vez de añadirla
 * solo si falta: así la migración se puede reejecutar y el resultado es el
 * mismo, y la definición que queda es la de este archivo y no la que hubiera
 * dejado una versión anterior. Nadie ve la tabla sin restricción: hasta que la
 * transacción confirma, la regla sigue aplicándose.
 */
ALTER TABLE clients DROP CONSTRAINT IF EXISTS clients_active_requires_approval;
ALTER TABLE clients
  ADD CONSTRAINT clients_active_requires_approval
  CHECK (status <> 'ACTIVE' OR approval_status = 'APPROVED');

DO $$
DECLARE
  redundante text;
BEGIN
  /*
   * Y ahora la duplicada, buscándola por definición y no por nombre.
   *
   * Quitar cualquier cosa llamada `clients_check` sería quitar a ciegas: ese
   * nombre lo reparte PostgreSQL entre todas las restricciones anónimas de la
   * tabla, y mañana podría tocarle a otra regla distinta. Solo se retira la
   * que comprueba exactamente lo mismo que la nombrada.
   */
  FOR redundante IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'clients'::regclass
      AND c.contype = 'c'
      AND c.conname <> 'clients_active_requires_approval'
      AND pg_get_constraintdef(c.oid) = (
        SELECT pg_get_constraintdef(n.oid) FROM pg_constraint n
        WHERE n.conrelid = 'clients'::regclass
          AND n.conname = 'clients_active_requires_approval'
      )
  LOOP
    EXECUTE format(
      'ALTER TABLE clients DROP CONSTRAINT %I', redundante
    );
  END LOOP;
END $$;

COMMENT ON CONSTRAINT clients_active_requires_approval ON clients IS
  'Un cliente no puede quedar ACTIVE sin approval_status = APPROVED. '
  'Nombrada a propósito: es la única que expresa esta regla, tanto en una '
  'base actualizada como en una instalación nueva.';

INSERT INTO schema_migrations (version, name)
VALUES (98, 'clients_approval_constraint_single_name')
ON CONFLICT (version) DO NOTHING;

COMMIT;
