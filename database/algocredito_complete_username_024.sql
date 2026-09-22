\if :{?user_id}
\else
  \echo 'Falta -v user_id=UUID'
  \quit
\endif
\if :{?username}
\else
  \echo 'Falta -v username=nombre'
  \quit
\endif

BEGIN;

UPDATE users
SET username = lower(btrim(:'username')),
    updated_at = CURRENT_TIMESTAMP,
    auth_version = auth_version + 1
WHERE id = :'user_id'::uuid;

\if :ROW_COUNT
\else
  \echo 'No existe el usuario indicado.'
  ROLLBACK;
  \quit
\endif

COMMIT;
