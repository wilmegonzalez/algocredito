\pset pager off
\echo 'AlgoCredito 024 - reporte previo de identidades'
\echo 'Este archivo no modifica datos.'

\echo ''
\echo 'Usuarios sin username'
SELECT id, name, email, username
FROM users
WHERE username IS NULL OR btrim(username) = ''
ORDER BY created_at, id;

\echo ''
\echo 'Username duplicado después de normalizar'
SELECT lower(btrim(username)) AS normalized_username,
       count(*) AS occurrences,
       array_agg(id ORDER BY id) AS user_ids
FROM users
WHERE NULLIF(btrim(username), '') IS NOT NULL
GROUP BY lower(btrim(username))
HAVING count(*) > 1
ORDER BY normalized_username;

\echo ''
\echo 'Correo duplicado después de normalizar'
SELECT lower(btrim(email)) AS normalized_email,
       count(*) AS occurrences,
       array_agg(id ORDER BY id) AS user_ids
FROM users
GROUP BY lower(btrim(email))
HAVING count(*) > 1
ORDER BY normalized_email;

\echo ''
\echo 'Username reservado o fuera del formato definitivo'
SELECT id, name, email, username
FROM users
WHERE lower(btrim(username)) = ANY (
        ARRAY['admin', 'api', 'postgres', 'algocredito', 'root', 'support', 'system', 'www']
      )
   OR username <> lower(btrim(username))
   OR username !~ '^[a-z0-9._-]{3,64}$'
ORDER BY username, id;

\echo ''
\echo 'Candidatos heredados para revisión opcional (esta sección no bloquea)'
SELECT id, name, email, username
FROM users
WHERE lower(btrim(username)) = split_part(lower(btrim(email)), '@', 1)
ORDER BY created_at, id;

\echo ''
\echo 'Solo las primeras cuatro secciones bloquean el upgrade 024.'
\echo 'La sección de candidatos heredados es informativa y no requiere cambios.'
