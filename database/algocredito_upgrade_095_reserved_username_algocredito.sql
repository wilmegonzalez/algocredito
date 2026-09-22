-- AlgoCredito 095: el nombre actual de la aplicación también es reservado.
--
-- La restricción `users_username_reserved_024` se escribió cuando la
-- aplicación se llamaba PrestaFlow, y reserva ese nombre. No se puede
-- reescribir aquella migración: su texto está sellado por checksum en cada
-- instalación que ya la aplicó, y editarlo detendría el próximo despliegue.
--
-- Se reemplaza la restricción por una que reserve los dos nombres. El
-- anterior se conserva a propósito: sigue habiendo instalaciones que lo usan
-- como identificador de servicio y de rol de base de datos.
\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_username_reserved_024;
ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_username_reserved_095;

/*
 * Si alguien registró uno de los nombres nuevos antes de esta migración, no
 * se le renombra por sorpresa: la migración se detiene y lo dice. Cambiarle
 * el nombre de usuario a alguien es una decisión de quien opera, no de un
 * script que corre de madrugada.
 */
DO $$
DECLARE
  ocupados text;
BEGIN
  SELECT string_agg(DISTINCT lower(btrim(username)), ', ')
    INTO ocupados
  FROM users
  WHERE lower(btrim(username)) = ANY (ARRAY['algocredito']);

  IF ocupados IS NOT NULL THEN
    RAISE EXCEPTION
      '095 bloqueada: ya existen usuarios con nombre reservado (%). Renómbrelos antes de continuar.',
      ocupados;
  END IF;
END $$;

ALTER TABLE users
  ADD CONSTRAINT users_username_reserved_095
    CHECK (
      username <> ALL (
        ARRAY['admin', 'algocredito', 'api', 'postgres', 'prestaflow',
              'root', 'support', 'system', 'www']
      )
    );

INSERT INTO schema_migrations (version, name)
VALUES (95, 'reserved_username_algocredito')
ON CONFLICT (version) DO NOTHING;

COMMIT;
