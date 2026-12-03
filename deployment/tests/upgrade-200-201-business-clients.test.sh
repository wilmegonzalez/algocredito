#!/usr/bin/env bash
# K1 (201) sobre v200 en un clúster desechable: preflight, upgrade y verify; los clientes existentes
# conservan sus columnas anteriores byte a byte y quedan PERSON. No lee .env ni toca bases persistentes.
set -Eeuo pipefail
DB="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../database" && pwd)"
export PGGSSENCMODE=disable
W="$(mktemp -d /tmp/k1-up.XXXXXX)"; P=$((58500 + RANDOM % 400))
trap 'pg_ctl -D "$W/pg" stop -m immediate >/dev/null 2>&1; rm -rf "$W"' EXIT
initdb -D "$W/pg" --auth=trust --no-locale -E UTF8 >/dev/null
pg_ctl -D "$W/pg" -o "-F -p $P -h 127.0.0.1 -k $W" -l "$W/log" -w start >/dev/null
U="postgresql://$(id -un)@127.0.0.1:$P/k1"; createdb -h 127.0.0.1 -p $P k1
pg_restore --exit-on-error --no-owner --no-privileges -d "$U" "$DB/algocredito_baseline_v200.backup"
psql "$U" -Xq -v ON_ERROR_STOP=1 <<'SQL'
DO $$ DECLARE t uuid := gen_random_uuid(); u uuid := gen_random_uuid(); r uuid := gen_random_uuid(); p uuid := gen_random_uuid(); b uuid; i int;
BEGIN
  PERFORM set_config('app.tenant_id', t::text, false);
  INSERT INTO organizations (id, name, slug, currency, timezone) VALUES (t, 'Huella', 'huella-k1', 'DOP', 'America/Santo_Domingo');
  INSERT INTO users (id, name, username, email, password_hash) VALUES (u, 'Dueña', 'huella-k1', 'huella-k1@example.test', 'x');
  INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES (r, t, 'OWNER', 'P', ARRAY['*'], true, true);
  INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES (t, u, 'OWNER', r);
  SELECT id INTO b FROM branches WHERE tenant_id = t AND is_main;
  INSERT INTO tenant_policy_versions (id, tenant_id, version, config, config_hash, change_reason) VALUES (p, t, 1, '{}', repeat('0', 64), 'x');
  FOR i IN 1..200 LOOP
    INSERT INTO clients (tenant_id, first_name, last_name, document_type, document_number, issuing_country, phone, created_by,
      approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
    VALUES (t, 'Nombre' || i, 'Apellido ' || i, CASE WHEN i % 5 = 0 THEN 'PASSPORT' ELSE 'CEDULA' END,
      lpad(i::text, 11, '0'), CASE WHEN i % 5 = 0 THEN 'US' END, '8095550100', u, 'APPROVED', 'ACTIVE', p, '{}', b, b);
  END LOOP;
END $$;
SQL
FP="SELECT md5(string_agg(row_to_json(x)::text, '' ORDER BY x.id)) FROM (SELECT id, tenant_id, document_number, first_name, last_name, phone, email, document_type, issuing_country, status, approval_status, created_at, updated_at, client_code FROM clients) x"
# FORCE RLS: se lee como superusuario del clúster desechable.
before=$(psql "$U" -XAtqc "SET row_security = off; $FP")
for step in preflight upgrade verify; do psql "$U" -Xq -v ON_ERROR_STOP=1 -f "$DB/algocredito_${step}_201_business_clients.sql" >/dev/null 2>&1; done
after=$(psql "$U" -XAtqc "SET row_security = off; $FP")
persons=$(psql "$U" -XAtqc "SET row_security = off; SELECT count(*) FILTER (WHERE party_type = 'PERSON' AND legal_name IS NULL) || '/' || count(*) FROM clients")
echo "before=$before after=$after persons=$persons"
[[ "$before" == "$after" && "$persons" == "200/200" ]] && echo UPGRADE-INTACT-PASS || { echo UPGRADE-INTACT-FAIL; exit 1; }
