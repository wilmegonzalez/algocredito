\pset pager off
\echo 'AlgoCredito 023 - reporte previo no destructivo'
\if :{?tenant_id}
SELECT set_config('app.tenant_id', :'tenant_id', false);
\else
\echo 'AVISO: las tablas usan FORCE RLS.'
\echo 'Ejecuta con -v tenant_id=UUID_DE_LA_EMPRESA para ver un tenant.'
\echo 'Sin tenant_id, un usuario sin BYPASSRLS puede ver cero filas.'
\endif

\echo '1. Préstamos actuales por estado'
SELECT tenant_id, status::text AS status, COUNT(*)::int AS loans
FROM loans
GROUP BY tenant_id, status
ORDER BY tenant_id, status;

\echo '2. Préstamos DRAFT antiguos con cronograma existente'
\echo 'Se conservan para revisión manual; no se eliminan cuotas automáticamente.'
SELECT l.tenant_id, l.id, l.loan_number, COUNT(i.id)::int AS installments
FROM loans l
JOIN installments i
  ON i.tenant_id = l.tenant_id
 AND i.loan_id = l.id
WHERE l.status::text = 'DRAFT'
GROUP BY l.tenant_id, l.id, l.loan_number
ORDER BY l.tenant_id, l.loan_number;

\echo '3. Empresas sin propietario activo'
\echo 'Estas empresas no pueden administrar plantillas hasta corregir su membresía.'
SELECT o.id AS tenant_id, o.name
FROM organizations o
WHERE NOT EXISTS (
  SELECT 1
  FROM memberships m
  LEFT JOIN roles r
    ON r.tenant_id = m.tenant_id
   AND r.id = m.role_id
  WHERE m.tenant_id = o.id
    AND m.is_active = true
    AND (m.role = 'OWNER' OR r.is_owner = true)
)
ORDER BY o.name;

\echo '4. Préstamos cuyo creador ya no tiene membresía'
\echo 'La migración conservará el préstamo y dejará nulo el actor de aprobación/desembolso reconstruido.'
SELECT loan.tenant_id, loan.id, loan.loan_number, loan.created_by
FROM loans loan
WHERE NOT EXISTS (
  SELECT 1
  FROM memberships membership
  WHERE membership.tenant_id = loan.tenant_id
    AND membership.user_id = loan.created_by
)
ORDER BY loan.tenant_id, loan.loan_number;

\echo 'Fin del reporte. Este archivo no modifica información.'
