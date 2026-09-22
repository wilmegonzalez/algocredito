\set ON_ERROR_STOP on

BEGIN;

-- La app móvil Flutter no tiene el cookie jar HttpOnly de un navegador.
-- client_type distingue el canal de entrega del refresh token en
-- sendSession() (auth-flow.service.ts): 'web' sigue usando la cookie
-- prestaflow_refresh; 'mobile' lo devuelve en el cuerpo JSON para que el
-- dispositivo lo guarde en Keychain/Keystore. La prueba DPoP de la clave no
-- exportable del dispositivo sigue siendo obligatoria en ambos canales, así
-- que este cambio no relaja la validación de sesión.
ALTER TABLE auth_sessions
  ADD COLUMN IF NOT EXISTS client_type varchar(16) NOT NULL DEFAULT 'web';

ALTER TABLE auth_sessions
  DROP CONSTRAINT IF EXISTS auth_sessions_client_type_072;
ALTER TABLE auth_sessions
  ADD CONSTRAINT auth_sessions_client_type_072
  CHECK (client_type IN ('web', 'mobile'));

-- El mismo tipo de cliente debe sobrevivir el rodeo por MFA (login ->
-- preauth challenge -> verify -> sesión final), así que el desafío también
-- lo conserva.
ALTER TABLE mfa_preauth_challenges
  ADD COLUMN IF NOT EXISTS client_type varchar(16) NOT NULL DEFAULT 'web';

ALTER TABLE mfa_preauth_challenges
  DROP CONSTRAINT IF EXISTS mfa_preauth_challenges_client_type_072;
ALTER TABLE mfa_preauth_challenges
  ADD CONSTRAINT mfa_preauth_challenges_client_type_072
  CHECK (client_type IN ('web', 'mobile'));

INSERT INTO schema_migrations (version, name)
VALUES (72, 'mobile_client_sessions')
ON CONFLICT (version) DO UPDATE SET name = EXCLUDED.name;

COMMIT;
