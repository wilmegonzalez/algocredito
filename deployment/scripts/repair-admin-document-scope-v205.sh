#!/usr/bin/env bash
# Maintenance recovery for the Admin provisioning policy that trips verify 205.
set -euo pipefail

if [[ $# -ne 1 || "$EUID" -ne 0 ]]; then
  echo "Uso: sudo bash $0 <directorio database del release pendiente>" >&2
  exit 64
fi
database="$(cd -- "$1" && pwd)"
verify="$database/algocredito_verify_205_rls_policy_functions.sql"
[[ -f "$verify" ]]
[[ "$(systemctl show -p LoadState --value algocredito-api.service)" == loaded ]]
[[ "$(systemctl show -p ActiveState --value algocredito-api.service)" == inactive ]]

# Same connection identity used by migrate.sh. Never print the connection URL.
source /etc/algocredito/migration.env
: "${MIGRATION_DATABASE_URL:?Falta la conexión de migración}"

psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 --single-transaction \
  -f - -f "$verify" <<'SQL'
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.stored_files IN ACCESS EXCLUSIVE MODE;

DO $guard$
BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 205 THEN
    RAISE EXCEPTION 'Esta reparación requiere el esquema aplicado 205';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
     WHERE schemaname = 'public' AND tablename = 'stored_files'
       AND policyname = 'admin_document_scope_07365e446e65254f0304b900d9b3b0d9'
       AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT'
       AND roles = ARRAY['algocredito_admin_integration']::name[]
       AND with_check IS NULL
       AND regexp_replace(qual, '[[:space:]]+', '', 'g') =
         '(EXISTS(SELECT1FROMaccount_enablement_documentsdWHERE((d.tenant_id=stored_files.tenant_id)AND(d.file_id=stored_files.id)AND(d.sha256=stored_files.sha256))))'
  ) THEN
    RAISE EXCEPTION 'La política instalada difiere de la comprobada; intervención cancelada';
  END IF;
END
$guard$;

CREATE FUNCTION public.admin_enablement_document_matches(uuid, uuid, pg_catalog.bpchar)
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $predicate$
  SELECT EXISTS (
    SELECT 1 FROM public.account_enablement_documents AS d
    WHERE d.tenant_id = $1 AND d.file_id = $2 AND d.sha256 = $3
  )
$predicate$;

REVOKE ALL ON FUNCTION public.admin_enablement_document_matches(uuid, uuid, pg_catalog.bpchar) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_enablement_document_matches(uuid, uuid, pg_catalog.bpchar)
  TO algocredito_admin_integration;

ALTER POLICY admin_document_scope_07365e446e65254f0304b900d9b3b0d9 ON public.stored_files
  USING (public.admin_enablement_document_matches(tenant_id, id, sha256));
SQL

echo 'PASS: verify_205 aprobado y política documental de Admin reparada.'
