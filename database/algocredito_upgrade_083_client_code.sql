-- PrestaFlow 083: código visible del cliente.
--
-- Tres consultas del backend —el listado de clientes, el buscador de
-- clientes al crear un préstamo y la exportación— ya leen `clients.client_code`
-- y la columna no existía. El resultado era un 500 en cada una:
--
--   column c.client_code does not exist   (SQLSTATE 42703)
--
-- Qué resuelve el código: desde que la identificación fiscal es opcional, un
-- cliente puede no tener cédula ni RNC, y entonces no hay ningún dato corto
-- con el que nombrarlo por teléfono o en una hoja impresa. El código lo da
-- siempre.
--
-- Sigue el mismo patrón que `loans.loan_number`: prefijo, año y una parte
-- aleatoria, con unicidad por empresa. No es correlativo a propósito —un
-- correlativo obliga a serializar las altas y revela cuántos clientes tiene
-- la empresa— y `referenceNumber('CLI')` en la API lo genera igual que el
-- número de préstamo.
--
-- Admite nulos porque la aplicación móvil ya lo modela como opcional
-- (`String? clientCode`) y porque un cliente importado puede llegar sin él.
\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE clients
  ADD COLUMN IF NOT EXISTS client_code varchar(32);

-- ---------------------------------------------------------------------------
-- Relleno de los clientes que ya existen.
--
-- Sin esto la columna quedaría vacía para siempre en las empresas activas: la
-- exportación traería su primera columna en blanco y buscar por código no
-- encontraría a nadie. Se genera con la misma forma que usará la API.
--
-- `gen_random_uuid()` da la parte aleatoria; se recortan diez caracteres
-- hexadecimales, igual que los cinco bytes de `randomBytes(5)` de la API.
-- Es idempotente: solo toca las filas que todavía no tienen código.
--
-- **Recorre empresa por empresa a propósito.** `clients` fuerza
-- `ROW LEVEL SECURITY`, y eso alcanza también al dueño de la tabla: un
-- `UPDATE` global sin `app.tenant_id` no falla, simplemente **no toca
-- ninguna fila** y la migración parece haber funcionado. Es el mismo patrón
-- que ya usa la migración 040 por la misma razón.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  organization_record record;
  filled bigint := 0;
  affected bigint;
BEGIN
  FOR organization_record IN
    SELECT organization.id
    FROM organizations AS organization
    ORDER BY organization.id
  LOOP
    PERFORM set_config('app.tenant_id', organization_record.id::text, true);
    UPDATE clients
       SET client_code = 'CLI-'
         || to_char(created_at, 'YYYY') || '-'
         || upper(substring(
              replace(gen_random_uuid()::text, '-', '') from 1 for 10
            ))
     WHERE tenant_id = organization_record.id
       AND client_code IS NULL;
    GET DIAGNOSTICS affected = ROW_COUNT;
    filled := filled + affected;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
  RAISE NOTICE 'Códigos asignados a % clientes.', filled;
END
$$;

-- ---------------------------------------------------------------------------
-- Unicidad por empresa.
--
-- Parcial sobre los no nulos: un cliente importado sin código no puede
-- chocar con otro igual de vacío, pero dos códigos iguales dentro de la
-- misma empresa sí serían un error —el código sirve para nombrar a alguien
-- sin ambigüedad, y repetido no nombra nada—.
--
-- No es índice único global: dos empresas distintas pueden tener el mismo
-- código sin que eso signifique nada, igual que con `loan_number`.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS clients_tenant_client_code_083
  ON clients (tenant_id, client_code)
  WHERE client_code IS NOT NULL;

COMMENT ON COLUMN clients.client_code IS
  'Código visible del cliente (CLI-AAAA-XXXXXXXXXX). Único por empresa. '
  'Nulo admitido: la aplicación móvil lo trata como opcional y una '
  'importación puede llegar sin él.';

INSERT INTO schema_migrations (version, name)
VALUES (83, 'client_code')
ON CONFLICT (version) DO UPDATE SET name = EXCLUDED.name;

COMMIT;
