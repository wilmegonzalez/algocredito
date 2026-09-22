\pset pager off
\echo 'AlgoCredito 022 - reporte previo no destructivo'
\echo '1. Correos globales duplicados entre cuentas'
SELECT lower(btrim(email)) AS normalized_email,
       COUNT(*)::int AS occurrences,
       array_agg(id ORDER BY created_at) AS user_ids
FROM users
GROUP BY lower(btrim(email))
HAVING COUNT(*) > 1
ORDER BY normalized_email;

\echo '2. Cuentas que requerirán un username manual'
\echo 'No se inventan ni modifican usernames automáticamente.'
WITH candidates AS (
  SELECT id,
         regexp_replace(
           lower(split_part(btrim(email), '@', 1)),
           '[^a-z0-9._-]',
           '',
           'g'
       ) AS possible_username
  FROM users
)
SELECT possible_username,
       COUNT(*)::int AS occurrences,
       array_agg(id ORDER BY id) AS user_ids
FROM candidates
GROUP BY possible_username
HAVING COUNT(*) > 1 OR length(possible_username) NOT BETWEEN 3 AND 64
ORDER BY possible_username;

\echo '3. Correos de clientes duplicados dentro del mismo tenant'
SELECT tenant_id,
       lower(btrim(email)) AS normalized_email,
       COUNT(*)::int AS occurrences,
       array_agg(id ORDER BY created_at) AS client_ids
FROM clients
WHERE NULLIF(btrim(email), '') IS NOT NULL
GROUP BY tenant_id, lower(btrim(email))
HAVING COUNT(*) > 1
ORDER BY tenant_id, normalized_email;

\echo '4. Documentos actuales duplicados dentro del mismo tenant'
\echo 'Los documentos existentes se migrarán como CEDULA.'
SELECT tenant_id,
       upper(regexp_replace(btrim(document_number), '[^A-Za-z0-9]', '', 'g'))
         AS normalized_document_number,
       COUNT(*)::int AS occurrences,
       array_agg(id ORDER BY created_at) AS client_ids
FROM clients
WHERE NULLIF(btrim(document_number), '') IS NOT NULL
GROUP BY tenant_id,
         upper(regexp_replace(btrim(document_number), '[^A-Za-z0-9]', '', 'g'))
HAVING COUNT(*) > 1
ORDER BY tenant_id, normalized_document_number;

\echo '5. Tenants con más de 100 préstamos creados durante su prueba'
SELECT s.tenant_id,
       o.name AS organization_name,
       COUNT(l.id)::int AS trial_loans_created,
       s.created_at AS trial_started_at,
       s.trial_ends_at
FROM subscriptions s
JOIN organizations o ON o.id = s.tenant_id
JOIN loans l
  ON l.tenant_id = s.tenant_id
 AND l.created_at >= s.created_at
 AND (s.trial_ends_at IS NULL OR l.created_at <= s.trial_ends_at)
GROUP BY s.tenant_id, o.name, s.created_at, s.trial_ends_at
HAVING COUNT(l.id) > 100
ORDER BY trial_loans_created DESC, s.tenant_id;

\echo 'Fin del reporte. Este archivo no modifica información.'
