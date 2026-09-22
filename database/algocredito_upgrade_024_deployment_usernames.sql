BEGIN;

DO $$
DECLARE
  missing_count integer;
  duplicate_username_count integer;
  duplicate_email_count integer;
  invalid_count integer;
BEGIN
  SELECT count(*) INTO missing_count
  FROM users
  WHERE username IS NULL OR btrim(username) = '';

  SELECT count(*) INTO duplicate_username_count
  FROM (
    SELECT lower(btrim(username))
    FROM users
    WHERE NULLIF(btrim(username), '') IS NOT NULL
    GROUP BY lower(btrim(username))
    HAVING count(*) > 1
  ) conflicts;

  SELECT count(*) INTO duplicate_email_count
  FROM (
    SELECT lower(btrim(email))
    FROM users
    GROUP BY lower(btrim(email))
    HAVING count(*) > 1
  ) conflicts;

  SELECT count(*) INTO invalid_count
  FROM users
  WHERE lower(btrim(username)) = ANY (
          ARRAY['admin', 'api', 'postgres', 'prestaflow', 'root', 'support', 'system', 'www']
        )
     OR username <> lower(btrim(username))
     OR username !~ '^[a-z0-9._-]{3,64}$';

  IF missing_count > 0
     OR duplicate_username_count > 0
     OR duplicate_email_count > 0
     OR invalid_count > 0 THEN
    RAISE EXCEPTION
      'Conflictos de identidad: sin_username=%, username_duplicado=%, correo_duplicado=%, username_invalido_o_reservado=%. Ejecuta el preflight 024.',
      missing_count,
      duplicate_username_count,
      duplicate_email_count,
      invalid_count;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS users_normalized_email_key
  ON users (lower(btrim(email)));

CREATE UNIQUE INDEX IF NOT EXISTS users_normalized_username_key
  ON users (lower(btrim(username)));

ALTER TABLE users
  ALTER COLUMN username SET NOT NULL,
  DROP CONSTRAINT IF EXISTS users_username_normalized_024,
  DROP CONSTRAINT IF EXISTS users_username_format_024,
  DROP CONSTRAINT IF EXISTS users_username_reserved_024;

ALTER TABLE users
  ADD CONSTRAINT users_username_normalized_024
    CHECK (username = lower(btrim(username))),
  ADD CONSTRAINT users_username_format_024
    CHECK (username ~ '^[a-z0-9._-]{3,64}$'),
  ADD CONSTRAINT users_username_reserved_024
    CHECK (
      username <> ALL (
        ARRAY['admin', 'api', 'postgres', 'prestaflow', 'root', 'support', 'system', 'www']
      )
    );

INSERT INTO schema_migrations (version, name)
VALUES (24, 'deployment_modes_and_mandatory_usernames')
ON CONFLICT (version) DO NOTHING;

COMMIT;
