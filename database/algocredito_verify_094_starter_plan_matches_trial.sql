-- verify-mode: read-only
--
-- La 094 igualaba el plan gratuito con el período de prueba: mientras
-- «Inicial» costaba cero, anunciar 1 usuario y 20 préstamos y aplicar otra
-- cosa era una contradicción visible en pantalla.
--
-- La 097 disuelve esa igualdad. Ya no hay plan gratuito: la prueba es un
-- estado de la suscripción y es deliberadamente más estrecha que el plan más
-- barato (5 préstamos frente a 100). Lo que sobrevive de la 094, y es lo que
-- se comprueba aquí, es la dirección de la desigualdad: la prueba nunca puede
-- permitir más que el plan sobre el que se apoya, porque entonces contratar
-- sería un castigo.
\set ON_ERROR_STOP on

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM subscriptions s JOIN plans p ON p.id = s.plan_id
    WHERE s.status = 'TRIALING'
      AND (
        (p.max_active_loans IS NOT NULL AND s.trial_loan_limit > p.max_active_loans)
        OR (p.max_users IS NOT NULL AND s.trial_user_limit > p.max_users)
        OR (p.max_clients IS NOT NULL AND s.trial_client_limit > p.max_clients)
      )
  ) THEN
    RAISE EXCEPTION
      'FALLO 094: hay una prueba que permite más que el plan que la contiene';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = 94) THEN
    RAISE EXCEPTION 'FALLO 094: la migración no quedó registrada';
  END IF;
END $$;

SELECT 'OK: la prueba nunca permite más que su plan' AS resultado;
