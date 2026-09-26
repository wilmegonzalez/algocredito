#!/usr/bin/env bash
#
# Upgrade real 136 -> 137 (precio anual AlgoBack con equivalente redondeado).
#
# Reproduce la ruta de una instalación en producción:
#   1. el release 1.3.0 publicado (schema 136, tomado de Git en la revisión
#      base) instala su baseline v136 con SU migrate.sh;
#   2. se siembran un catálogo y un entitlement con los precios de la 111
#      (12 / 120 / 10);
#   3. el migrate.sh de este árbol aplica la 137 sobre esa base con datos;
#   4. el rol runtime puede guardar 10 / 100 / 8,33 en catálogo y entitlement,
#      y la base sigue rechazando 10 / 100 / 8,32;
#   5. --verify-only (ledger: baseline_v136 y 137) y el verify 111, que la
#      137 adapta, pasan sobre los datos nuevos; una segunda ejecución no
#      cambia nada.
#
# Sin root (APP_MIGRATE_SELFTEST=1), con los roles que crea Ansible y un
# clúster propio. No toca ninguna base existente.
#
# BASE_REV (por defecto v1.3.1^, último commit con schema 136) es la revisión
# con el schema 136. Su baseline binario no está en Git: se usa
# database/algocredito_baseline_v136.backup si coincide con el manifiesto de
# esa revisión y, si no, se regenera desde la historia de esa revisión con su
# propio build-baseline-from-history.sh. El árbol se actualiza hasta su última
# migración; la prueba mira lo que cambia la 137.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
BASE_REV="${BASE_REV:-v1.3.1^}"

fail() { printf 'FALLO upgrade 136->137: %s\n' "$*" >&2; exit 1; }
info() { printf '[upgrade-137] %s\n' "$*"; }

for tool in git initdb pg_ctl psql pg_restore pg_dump sha256sum python3; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool en esta máquina."; exit 0; }
done

manifest_field() {
  python3 - "$1" "$2" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf-8'))[sys.argv[2]])
PY
}

# El árbol llega hasta su última migración; la 137 es la que esta prueba mira.
LATEST="$(ls "$REPO_ROOT"/database/algocredito_upgrade_[0-9][0-9][0-9]_*.sql | sed -E 's/.*upgrade_0*([0-9]+)_.*/\1/' | sort -n | tail -1)"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-upgrade-137.XXXXXX")"
CLUSTER="$WORK_DIR/pg"
PORT="$((57000 + RANDOM % 900))"
cleanup() {
  pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT INT TERM

# --- Release anterior (schema 136) tal como está publicado en Git. ----------
OLD="$WORK_DIR/old"
mkdir -p "$OLD"
git -C "$REPO_ROOT" archive "$BASE_REV" database deployment | tar -x -C "$OLD"
[[ "$(manifest_field "$OLD/database/algocredito_baseline.json" baselineVersion)" == 136 ]] \
  || fail "$BASE_REV no es el release con schema 136."
[[ ! -e "$OLD/database/algocredito_upgrade_137_algoback_annual_price_rounding.sql" ]] \
  || fail "$BASE_REV ya contiene la 137."
OLD_ARTIFACT="$(manifest_field "$OLD/database/algocredito_baseline.json" artifact)"
OLD_SHA="$(manifest_field "$OLD/database/algocredito_baseline.json" sha256)"
if [[ -s "$REPO_ROOT/database/$OLD_ARTIFACT" ]] \
   && [[ "$(sha256sum "$REPO_ROOT/database/$OLD_ARTIFACT" | cut -d' ' -f1)" == "$OLD_SHA" ]]; then
  cp "$REPO_ROOT/database/$OLD_ARTIFACT" "$OLD/database/$OLD_ARTIFACT"
  info "baseline v136 publicado ($OLD_SHA)."
else
  info "baseline v136 no disponible; se regenera desde la historia de $BASE_REV."
  CLEAN_INSTALL_ARCHIVE_DIR="$WORK_DIR/archive" \
    bash "$OLD/deployment/scripts/build-baseline-from-history.sh" >"$WORK_DIR/old-baseline.log" 2>&1 \
    || { tail -20 "$WORK_DIR/old-baseline.log" >&2; fail "no se pudo regenerar el baseline v136."; }
fi

# --- Clúster y roles como los deja Ansible. ---------------------------------
initdb -D "$CLUSTER" -U postgres --auth=trust --no-locale -E UTF8 >/dev/null 2>&1 \
  || fail "no se pudo inicializar el clúster."
pg_ctl -D "$CLUSTER" -w -l "$WORK_DIR/pg.log" \
  -o "-F -p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" \
  start >/dev/null || fail "PostgreSQL no arrancó."
admin() {
  PGOPTIONS='-c client_min_messages=warning' \
    psql -h 127.0.0.1 -p "$PORT" -U postgres -d "${DB:-postgres}" -X -v ON_ERROR_STOP=1 -Atq "$@"
}
admin -c "CREATE ROLE algocredito_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS" \
      -c "CREATE ROLE algocredito LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS" \
      -c "CREATE DATABASE algocredito OWNER algocredito_migrator ENCODING 'UTF8'"
MIGRATION_URL="postgresql://algocredito_migrator@127.0.0.1:$PORT/algocredito"
RUNTIME_URL="postgresql://algocredito@127.0.0.1:$PORT/algocredito"
runtime() { PGOPTIONS='-c client_min_messages=warning' psql "$RUNTIME_URL" -X -v ON_ERROR_STOP=1 -Atq "$@"; }
migrator() { PGOPTIONS='-c client_min_messages=warning' psql "$MIGRATION_URL" -X -v ON_ERROR_STOP=1 -Atq "$@"; }

ETC="$WORK_DIR/etc"; LOGS="$WORK_DIR/log"
mkdir -p "$ETC"
printf 'MIGRATION_DATABASE_URL=%s\n' "$MIGRATION_URL" > "$ETC/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=algocredito\n' "$RUNTIME_URL" > "$ETC/app.env"
run_migrate() {
  local tree="$1"; shift
  env -u DATABASE_URL -u MIGRATION_DATABASE_URL \
    APP_MIGRATE_SELFTEST=1 APP_SLUG=algocredito \
    APP_INSTANCE_ANCHOR="$WORK_DIR/no-anchor" \
    MIGRATION_ENV="$ETC/migration.env" APP_ENV="$ETC/app.env" \
    MIGRATION_LOG_DIR="$LOGS" \
    bash "$tree/deployment/scripts/migrate.sh" "$@" "$tree/database"
}
summary() {
  python3 - "$LOGS/latest.json" <<'PY'
import json, sys
value = json.load(open(sys.argv[1], encoding='utf-8'))
print('|'.join(str(value.get(key)) for key in ('beforeVersion', 'afterVersion', 'outcome', 'failedStage')))
PY
}

# --- 1. Instalación con el release 136. -------------------------------------
run_migrate "$OLD" > "$WORK_DIR/install-136.out" 2>&1 \
  || { cat "$WORK_DIR/install-136.out" >&2; fail "el release 136 no instaló su baseline."; }
[[ "$(summary)" == "0|136|migration_committed|None" ]] || fail "instalación 136: $(summary)"
info "release 136 instalado con su migrate.sh."

# --- 2. Datos de producción con la regla de la 111. -------------------------
TENANT=11111111-1111-4111-8111-111111111137
runtime >/dev/null <<SQL
BEGIN;
SELECT set_config('app.tenant_id', '$TENANT', true);
INSERT INTO algoback_plan_catalog(external_plan_code,name,currency,price_monthly,price_yearly,
  price_yearly_per_month,included_features,enabled_modules,catalog_fingerprint,fetched_at)
SELECT code,initcap(code),'USD',m,y,e,ARRAY['Texto'],'{}',repeat('a',64),now()
  FROM (VALUES ('esencial',12,120,10),('profesional',24,240,20),
               ('avanzado',39,390,32.50),('empresarial',69,690,57.50)) v(code,m,y,e);
INSERT INTO organizations(id,name,slug,currency,timezone)
VALUES ('$TENANT','Upgrade 137','upgrade-137','DOP','America/Santo_Domingo');
INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority)
SELECT '$TENANT',id,'ACTIVE','ALGOBACK' FROM plans WHERE code='ESSENTIAL';
INSERT INTO algoback_tenant_links(tenant_id,algoback_tenant_id,external_reference,provisioning_status)
VALUES ('$TENANT',913701,gen_random_uuid(),'LINKED');
INSERT INTO algoback_subscription_links(tenant_id,tenant_link_id,subscription_id,algoback_subscription_id,external_reference)
SELECT '$TENANT',t.id,s.id,913702,gen_random_uuid()
  FROM algoback_tenant_links t JOIN subscriptions s ON s.tenant_id=t.tenant_id WHERE t.tenant_id='$TENANT';
COMMIT;
SQL
snapshot() {
  # $1 mensual, $2 anual, $3 equivalente
  runtime <<SQL
BEGIN;
SELECT set_config('app.tenant_id', '$TENANT', true);
UPDATE subscription_entitlement_snapshots SET superseded_at=CURRENT_TIMESTAMP
 WHERE tenant_id='$TENANT' AND superseded_at IS NULL;
INSERT INTO subscription_entitlement_snapshots(
  tenant_id,subscription_id,subscription_link_id,local_plan_id,external_plan_code,plan_name,currency,
  price_monthly,price_yearly,price_yearly_per_month,billing_cycle,external_status,next_billing_on,
  max_users,max_clients,max_active_loans,max_branches,max_loan_products,
  included_features,enabled_modules,catalog_fingerprint,confirmed_at)
SELECT '$TENANT',s.id,l.id,s.plan_id,'esencial','Esencial','USD',$1,$2,$3,'anual','activa','2099-01-01',
       2,500,500,1,3,ARRAY['Texto'],'{}',repeat('a',64),CURRENT_TIMESTAMP
  FROM subscriptions s JOIN algoback_subscription_links l ON l.subscription_id=s.id
 WHERE s.tenant_id='$TENANT';
COMMIT;
SQL
}
snapshot 12 120 10 >/dev/null
if snapshot 10 100 8.33 >/dev/null 2>"$WORK_DIR/strict.err"; then
  fail "la base 136 aceptó 10/100/8,33: la prueba ya no reproduce el problema."
fi
grep -q 'subscription_entitlement_price_yearly_111' "$WORK_DIR/strict.err" \
  || fail "10/100/8,33 falló en 136 por otra causa: $(cat "$WORK_DIR/strict.err")"
info "schema 136 con datos: 10/100/8,33 rechazado por la regla de la 111."

# --- 3. Upgrade con el migrate.sh de este árbol. ----------------------------
run_migrate "$REPO_ROOT" > "$WORK_DIR/upgrade.out" 2>&1 \
  || { cat "$WORK_DIR/upgrade.out" >&2; fail "el upgrade a 137 falló."; }
[[ "$(summary)" == "136|$LATEST|migration_committed|None" ]] || fail "upgrade: $(summary)"
grep -Fq 'Aplicando algocredito_upgrade_137_algoback_annual_price_rounding.sql' "$WORK_DIR/upgrade.out" \
  || fail "no se aplicó la 137."
grep -Fq 'OK algocredito_verify_137_' "$WORK_DIR/upgrade.out" || fail "no se verificó la 137."
[[ "$(migrator -c "SELECT string_agg(version::text||':'||name, ',' ORDER BY version) FROM schema_migrations WHERE version <= 137")" \
   == '136:baseline_v136,137:algoback_annual_price_rounding' ]] || fail "ledger inesperado tras el upgrade."
[[ "$(migrator -c "SELECT count(*) FROM pg_constraint WHERE conname LIKE '%price_yearly_111'")" == 0 ]] \
  || fail "siguen las restricciones de la 111."
[[ "$(runtime -c "SELECT string_agg(external_plan_code||'='||price_yearly, ',' ORDER BY external_plan_code) FROM algoback_plan_catalog")" \
   == 'avanzado=390.00,empresarial=690.00,esencial=120.00,profesional=240.00' ]] \
  || fail "el upgrade alteró el catálogo."
info "upgrade 136 -> 137 aplicado sobre datos; catálogo intacto."

# --- 4. Lo que la 137 permite y lo que sigue rechazando. --------------------
runtime -c "UPDATE algoback_plan_catalog SET price_monthly=10,price_yearly=100,price_yearly_per_month=8.33
             WHERE external_plan_code='esencial'" >/dev/null \
  || fail "catálogo 10/100/8,33 rechazado tras la 137."
snapshot 10 100 8.33 >/dev/null || fail "entitlement 10/100/8,33 rechazado tras la 137."
if runtime -c "UPDATE algoback_plan_catalog SET price_yearly_per_month=8.32
                WHERE external_plan_code='esencial'" >/dev/null 2>&1; then
  fail "catálogo 10/100/8,32 aceptado."
fi
if snapshot 10 100 8.32 >/dev/null 2>&1; then fail "entitlement 10/100/8,32 aceptado."; fi
if runtime -c "UPDATE algoback_plan_catalog SET price_yearly_per_month=10.5,price_yearly=126
                WHERE external_plan_code='esencial'" >/dev/null 2>&1; then
  fail "equivalente mayor que el mensual aceptado."
fi
info "137: 10/100/8,33 aceptado; 8,32 y equivalente > mensual rechazados."

# --- 5. Verificación completa y repetición sin cambios. ---------------------
run_migrate "$REPO_ROOT" --verify-only > "$WORK_DIR/verify.out" 2>&1 \
  || { cat "$WORK_DIR/verify.out" >&2; fail "--verify-only falló con los precios nuevos."; }
grep -Fq 'OK algocredito_verify_137_' "$WORK_DIR/verify.out" || fail "verify 137 no pasó."
# --verify-only recorre el ledger (baseline_v136 y 137); el verify 111, que la
# 137 adapta, se ejecuta aparte en solo lectura sobre los precios nuevos.
migrator -c 'SET default_transaction_read_only = on' \
  -f "$REPO_ROOT/database/algocredito_verify_111_algoback_annual_price.sql" >/dev/null 2>"$WORK_DIR/v111.err" \
  || fail "verify 111 no pasó tras la 137: $(cat "$WORK_DIR/v111.err")"
run_migrate "$REPO_ROOT" > "$WORK_DIR/again.out" 2>&1 \
  || { cat "$WORK_DIR/again.out" >&2; fail "la segunda ejecución falló."; }
[[ "$(summary)" == "$LATEST|$LATEST|no_change|None" ]] || fail "segunda ejecución: $(summary)"
info "--verify-only y verify 111 correctos con 10/100/8,33; segunda ejecución sin cambios."

echo "OK: upgrade real 136 -> 137 con datos; 10/100/8,33 aceptado y 8,32 rechazado."
