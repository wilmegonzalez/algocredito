#!/usr/bin/env bash
#
# Upgrade real 137 -> 140: configuración contable y plan de cuentas jerárquico
# (138), diario general y períodos con cierre blando (139) y cartera devengada
# integrada con el mayor (140), aplicados juntos como lo haría un servidor que
# viene de la 1.3.3.
#
# Reproduce la ruta de una instalación en producción:
#   1. el release publicado con schema 137 (por defecto el tag v1.3.3) instala
#      su baseline v137 con SU migrate.sh;
#   2. se siembran dos empresas con el catálogo plano anterior: una con el
#      plan por defecto, un rol en DOP, un período, un rol de usuario con el
#      permiso de períodos anterior, una cuenta propia y otra propia que ocupa
#      un código hoja de la plantilla con otra clase; la segunda ocupa con una
#      cuenta posteable el código de un GRUPO de la plantilla;
#   3. el migrate.sh de este árbol ABORTA la 138 con diagnóstico por el grupo
#      ocupado, y la base sigue en 137 sin cambios;
#   4. retirada esa cuenta, la 138, la 139 y la 140 se aplican: árbol completo
#      en la edición 2026.2, cuentas del sistema adoptadas, cuentas propias
#      conservadas bajo la raíz de su clase, roles de la plantilla asignados
#      sin tocar los existentes, ejercicio en el período, permiso renombrado y
#      verify 138, 139 y 140 correctos;
#   5. el rol runtime crea subcuentas bajo un grupo, no bajo una hoja, y no
#      escribe las plantillas globales ni su asignación de roles;
#   6. --verify-only pasa y una segunda ejecución no cambia nada.
#
# Sin root (APP_MIGRATE_SELFTEST=1), con los roles que crea Ansible y un
# clúster propio. No toca ninguna base existente.
#
# BASE_REV es la revisión con el schema 137. Su baseline binario no está en
# Git: se usa database/algocredito_baseline_v137.backup si coincide con el
# manifiesto de esa revisión y, si no, se regenera desde su propia historia.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
BASE_REV="${BASE_REV:-v1.3.3}"

fail() { printf 'FALLO upgrade 137->140: %s\n' "$*" >&2; exit 1; }
info() { printf '[upgrade-140] %s\n' "$*"; }
# La última migración del árbol: el upgrade llega hasta ella.
LATEST="$(ls "$REPO_ROOT"/database/algocredito_upgrade_[0-9][0-9][0-9]_*.sql | sed -E 's/.*upgrade_0*([0-9]+)_.*/\1/' | sort -n | tail -1)"
[[ "$LATEST" -ge 140 ]] || fail "el árbol no llega a la 140."

for tool in git initdb pg_ctl psql pg_restore pg_dump sha256sum python3; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool en esta máquina."; exit 0; }
done
git -C "$REPO_ROOT" rev-parse -q --verify "$BASE_REV^{commit}" >/dev/null \
  || { info "OMITIDA: no existe la revisión $BASE_REV (git fetch --tags)."; exit 0; }

manifest_field() {
  python3 - "$1" "$2" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf-8'))[sys.argv[2]])
PY
}

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-upgrade-140.XXXXXX")"
CLUSTER="$WORK_DIR/pg"
PORT="$((57000 + RANDOM % 900))"
cleanup() {
  pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT INT TERM

# --- Release anterior (schema 137) tal como está publicado en Git. ----------
OLD="$WORK_DIR/old"
mkdir -p "$OLD"
git -C "$REPO_ROOT" archive "$BASE_REV" database deployment | tar -x -C "$OLD"
[[ "$(manifest_field "$OLD/database/algocredito_baseline.json" baselineVersion)" == 137 ]] \
  || fail "$BASE_REV no es el release con schema 137."
[[ ! -e "$OLD/database/algocredito_upgrade_138_accounting_chart_profile.sql" ]] \
  || fail "$BASE_REV ya contiene la 138."
OLD_ARTIFACT="$(manifest_field "$OLD/database/algocredito_baseline.json" artifact)"
OLD_SHA="$(manifest_field "$OLD/database/algocredito_baseline.json" sha256)"
if [[ -s "$REPO_ROOT/database/$OLD_ARTIFACT" ]] \
   && [[ "$(sha256sum "$REPO_ROOT/database/$OLD_ARTIFACT" | cut -d' ' -f1)" == "$OLD_SHA" ]]; then
  cp "$REPO_ROOT/database/$OLD_ARTIFACT" "$OLD/database/$OLD_ARTIFACT"
  info "baseline v137 publicado ($OLD_SHA)."
else
  info "baseline v137 no disponible; se regenera desde la historia de $BASE_REV."
  CLEAN_INSTALL_ARCHIVE_DIR="$WORK_DIR/archive" \
    bash "$OLD/deployment/scripts/build-baseline-from-history.sh" >"$WORK_DIR/old-baseline.log" 2>&1 \
    || { tail -20 "$WORK_DIR/old-baseline.log" >&2; fail "no se pudo regenerar el baseline v137."; }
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
# Consulta como runtime en el contexto de una empresa.
as_tenant() {
  local tenant="$1" sql="$2"
  runtime -c "SET app.tenant_id = '$tenant'" -c "$sql"
}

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

# --- 1. Instalación con el release 137. -------------------------------------
run_migrate "$OLD" > "$WORK_DIR/install-137.out" 2>&1 \
  || { cat "$WORK_DIR/install-137.out" >&2; fail "el release 137 no instaló su baseline."; }
[[ "$(summary)" == "0|137|migration_committed|None" ]] || fail "instalación 137: $(summary)"
info "release 137 instalado con su migrate.sh."

# --- 2. Empresas con el catálogo plano anterior. ----------------------------
LEGACY=11111111-1111-4111-8111-111111111138
CONFLICT=22222222-2222-4222-8222-222222222138
ACTOR=33333333-3333-4333-8333-333333333138
runtime >/dev/null <<SQL
BEGIN;
INSERT INTO organizations(id,name,slug,currency,timezone)
VALUES ('$LEGACY','Legado 138','legado-138','DOP','America/Santo_Domingo'),
       ('$CONFLICT','Conflicto 138','conflicto-138','DOP','America/Santo_Domingo');
SELECT set_config('app.tenant_id', '$LEGACY', true);
INSERT INTO accounting_chart_of_accounts (tenant_id, code, name, account_type, normal_balance, created_by, controlled_by)
VALUES ('$LEGACY','1100','Efectivo en bóveda','ASSET','DEBIT','$ACTOR','CASH'),
       ('$LEGACY','1105','Efectivo en caja (cajero)','ASSET','DEBIT','$ACTOR','CASH'),
       ('$LEGACY','1108','Efectivo bajo custodia (oficial)','ASSET','DEBIT','$ACTOR','CASH'),
       ('$LEGACY','1110','Efectivo en tránsito entre custodias','ASSET','DEBIT','$ACTOR',NULL),
       ('$LEGACY','1195','Efectivo histórico sin respaldo físico','ASSET','DEBIT','$ACTOR',NULL),
       ('$LEGACY','1120','Bancos','ASSET','DEBIT','$ACTOR','BANK'),
       ('$LEGACY','1200','Cartera de préstamos por cobrar','ASSET','DEBIT','$ACTOR','LOANS'),
       ('$LEGACY','4100','Ingresos por intereses','INCOME','CREDIT','$ACTOR',NULL),
       ('$LEGACY','4200','Ingresos por mora','INCOME','CREDIT','$ACTOR',NULL),
       ('$LEGACY','4300','Ingresos por cargos y comisiones','INCOME','CREDIT','$ACTOR',NULL),
       ('$LEGACY','4900','Ingresos por sobrantes de caja','INCOME','CREDIT','$ACTOR',NULL),
       ('$LEGACY','5900','Gastos por faltantes de caja','EXPENSE','DEBIT','$ACTOR',NULL),
       ('$LEGACY','5950','Gasto propio','EXPENSE','DEBIT','$ACTOR',NULL),
       ('$LEGACY','1101','Caja propia de gastos','EXPENSE','DEBIT','$ACTOR',NULL);
INSERT INTO accounting_account_roles (tenant_id, role_code, currency, account_id, change_reason, created_by)
SELECT '$LEGACY','PAYMENT_BANK_CONTROL','DOP',id,'Rol por defecto.','$ACTOR'
  FROM accounting_chart_of_accounts WHERE tenant_id='$LEGACY' AND code='1120';
INSERT INTO accounting_periods (tenant_id, period_start, period_end, status)
VALUES ('$LEGACY','2026-01-01','2026-01-31','OPEN');
INSERT INTO roles (tenant_id, code, name, permissions)
VALUES ('$LEGACY','CONTADOR','Contador',ARRAY['accounting.view','accounting.periods.manage']);
SELECT set_config('app.tenant_id', '$CONFLICT', true);
INSERT INTO accounting_chart_of_accounts (tenant_id, code, name, account_type, normal_balance, created_by)
VALUES ('$CONFLICT','11','Cuenta propia con código de grupo','ASSET','DEBIT','$ACTOR');
COMMIT;
SQL
info "schema 137 con dos empresas y catálogo plano."

# --- 3. La 138 aborta por el grupo ocupado; nada cambia. ---------------------
if run_migrate "$REPO_ROOT" > "$WORK_DIR/conflict.out" 2>&1; then
  fail "la 138 se aplicó con un código de grupo ocupado por una cuenta posteable."
fi
# migrate.sh resume en pantalla y deja el error de PostgreSQL en su log de detalle.
grep -Fq 'ACCOUNTING_TEMPLATE_CODE_CONFLICT' "$WORK_DIR/conflict.out" "$LOGS"/migration-*.log \
  || { tail -20 "$WORK_DIR/conflict.out" >&2; fail "el aborto no dio el diagnóstico del conflicto."; }
grep -Fq "usa el código 11 para una cuenta posteable propia" "$LOGS"/migration-*.log \
  || fail "el diagnóstico no dice qué empresa y qué código."
[[ "$(summary)" == "137|137|migration_sql_started|migration_sql_failed" ]] || fail "aborto: $(summary)"
[[ "$(migrator -c 'SELECT max(version) FROM schema_migrations')" == 137 ]] \
  || fail "tras abortar, la base no quedó en 137."
[[ "$(as_tenant "$LEGACY" "SELECT count(*) FROM accounting_chart_of_accounts")" == 14 ]] \
  || fail "tras abortar, el catálogo de la empresa cambió."
info "138 abortada con ACCOUNTING_TEMPLATE_CODE_CONFLICT; base intacta en 137."

# --- 4. Retirado el conflicto, la 138 se aplica. -----------------------------
as_tenant "$CONFLICT" "DELETE FROM accounting_chart_of_accounts WHERE code='11'" >/dev/null
run_migrate "$REPO_ROOT" > "$WORK_DIR/upgrade.out" 2>&1 \
  || { cat "$WORK_DIR/upgrade.out" >&2; fail "el upgrade a $LATEST falló."; }
[[ "$(summary)" == "137|$LATEST|migration_committed|None" ]] || fail "upgrade: $(summary)"
for step in 138_accounting_chart_profile 139_accounting_journal_periods 140_loan_ledger_integration; do
  grep -Fq "Aplicando algocredito_upgrade_$step.sql" "$WORK_DIR/upgrade.out" || fail "no se aplicó la $step."
  grep -Fq "OK algocredito_verify_${step%%_*}_" "$WORK_DIR/upgrade.out" || fail "no se verificó la ${step%%_*}."
done

[[ "$(as_tenant "$LEGACY" "SELECT count(*) FROM accounting_chart_of_accounts")" == 98 ]] \
  || fail "la empresa no quedó con 98 cuentas (12 del alta, 2 propias, 81 de la 2026.1 y 3 de la 2026.2)."
[[ "$(as_tenant "$LEGACY" "SELECT accounting_profile||'|'||template_edition||'|'||base_currency||'|'||(initialized_at IS NOT NULL) FROM accounting_settings")" \
   == 'RD_LENDING_SME|2026.2|DOP|true' ]] || fail "configuración contable inesperada."
[[ "$(as_tenant "$LEGACY" "SELECT string_agg(code, ',' ORDER BY code) FROM accounting_chart_of_accounts WHERE parent_id IS NULL")" \
   == '1,2,3,4,5' ]] || fail "las raíces de clase no son 1..5."
[[ "$(as_tenant "$LEGACY" "SELECT c.name||'|'||c.currency_restriction||'|'||c.is_system||'|'||p.code FROM accounting_chart_of_accounts c JOIN accounting_chart_of_accounts p ON p.id=c.parent_id WHERE c.code='1120'")" \
   == 'Bancos DOP|DOP|true|11' ]] || fail "1120 no quedó adoptada como Bancos DOP."
[[ "$(as_tenant "$LEGACY" "SELECT c.name||'|'||c.is_system||'|'||c.controlled_by FROM accounting_chart_of_accounts c WHERE c.code='1200'")" \
   == 'Principal de préstamos por cobrar|true|LOANS' ]] || fail "1200 no quedó adoptada."
[[ "$(as_tenant "$LEGACY" "SELECT controlled_by FROM accounting_chart_of_accounts WHERE code='1110'")" == CASH ]] \
  || fail "1110 sin historia no quedó controlada por Caja."
[[ "$(as_tenant "$LEGACY" "SELECT c.account_type||'|'||c.is_system||'|'||c.accounting_profile||'|'||p.code||'|'||c.level FROM accounting_chart_of_accounts c JOIN accounting_chart_of_accounts p ON p.id=c.parent_id WHERE c.code='1101'")" \
   == 'EXPENSE|false|CUSTOM|5|2' ]] || fail "la cuenta propia 1101 no se conservó bajo la raíz de su clase."
[[ "$(as_tenant "$LEGACY" "SELECT p.code||'|'||c.level FROM accounting_chart_of_accounts c JOIN accounting_chart_of_accounts p ON p.id=c.parent_id WHERE c.code='5950'")" \
   == '5|2' ]] || fail "la cuenta propia 5950 no cuelga de su clase."
[[ "$(as_tenant "$CONFLICT" "SELECT count(*) FROM accounting_settings")" == 0 ]] \
  || fail "una empresa sin catálogo no debería quedar inicializada."
# 140: roles de la plantilla asignados; el que la empresa tenía no cambia.
[[ "$(as_tenant "$LEGACY" "SELECT string_agg(r.role_code||'='||c.code, ',' ORDER BY r.role_code) FROM accounting_account_roles r JOIN accounting_chart_of_accounts c ON c.id=r.account_id WHERE r.status='ACTIVE' AND r.role_code IN ('INTEREST_RECEIVABLE','CREDIT_LOSS_ALLOWANCE','LOAN_FEE_DEFERRED_INCOME','PAYMENT_BANK_CONTROL','CHARGED_OFF_RECOVERY_INCOME')")" \
   == 'CHARGED_OFF_RECOVERY_INCOME=4400,CREDIT_LOSS_ALLOWANCE=1290,INTEREST_RECEIVABLE=1210,LOAN_FEE_DEFERRED_INCOME=1295,PAYMENT_BANK_CONTROL=1120' ]] \
  || fail "roles de la plantilla 2026.2 inesperados."
[[ "$(as_tenant "$LEGACY" "SELECT count(*) FROM accounting_account_roles WHERE role_code='PAYMENT_BANK_CONTROL'")" == 1 ]] \
  || fail "se duplicó un rol que la empresa ya tenía."
# 139: el período existente tiene su ejercicio; el permiso de períodos cambió de nombre.
[[ "$(as_tenant "$LEGACY" "SELECT fiscal_year||'|'||status FROM accounting_periods WHERE period_start='2026-01-01'")" == '2026|OPEN' ]] \
  || fail "el período no quedó con su ejercicio."
[[ "$(as_tenant "$LEGACY" "SELECT array_to_string(permissions, ',') FROM roles WHERE code='CONTADOR'")" == 'accounting.view,accounting.period.manage' ]] \
  || fail "el permiso de períodos no se renombró."
info "upgrade 137 -> $LATEST aplicado: árbol 2026.2, adopción, roles, ejercicio, permiso y configuración."

# --- 5. Lo que el rol runtime puede y no puede hacer tras la 138. ------------
as_tenant "$LEGACY" "INSERT INTO accounting_chart_of_accounts (tenant_id, parent_id, code, name, account_type, normal_balance, created_by)
  SELECT '$LEGACY', id, '5320', 'Alquileres', 'EXPENSE', 'DEBIT', '$ACTOR' FROM accounting_chart_of_accounts WHERE code='53'" >/dev/null \
  || fail "no se pudo crear una subcuenta bajo el grupo 53."
[[ "$(as_tenant "$LEGACY" "SELECT level FROM accounting_chart_of_accounts WHERE code='5320'")" == 3 ]] \
  || fail "el nivel de la subcuenta no lo fijó su padre."
if as_tenant "$LEGACY" "INSERT INTO accounting_chart_of_accounts (tenant_id, parent_id, code, name, account_type, normal_balance, created_by)
  SELECT '$LEGACY', id, '53001', 'Bajo hoja', 'EXPENSE', 'DEBIT', '$ACTOR' FROM accounting_chart_of_accounts WHERE code='5300'" >/dev/null 2>"$WORK_DIR/leaf.err"; then
  fail "se creó una subcuenta bajo una cuenta posteable."
fi
grep -Fq 'ACCOUNTING_ACCOUNT_PARENT_POSTABLE' "$WORK_DIR/leaf.err" || fail "rechazo inesperado: $(cat "$WORK_DIR/leaf.err")"
if runtime -c "INSERT INTO accounting_chart_template_accounts (profile, edition, code, parent_code, level, name, account_type, normal_balance, allows_posting, description)
  VALUES ('RD_LENDING_SME','2026.1','1999','1',2,'Inventada','ASSET','DEBIT',true,'x')" >/dev/null 2>"$WORK_DIR/template.err"; then
  fail "el rol runtime escribió la plantilla global."
fi
grep -Fq 'permission denied' "$WORK_DIR/template.err" || fail "rechazo inesperado de la plantilla: $(cat "$WORK_DIR/template.err")"
if runtime -c "INSERT INTO accounting_chart_template_roles (profile, edition, role_code, account_code)
  VALUES ('RD_LENDING_SME','2026.2','PAYMENT_CARD_CONTROL','1120')" >/dev/null 2>"$WORK_DIR/template-role.err"; then
  fail "el rol runtime escribió la asignación de roles de la plantilla."
fi
grep -Fq 'permission denied' "$WORK_DIR/template-role.err" || fail "rechazo inesperado: $(cat "$WORK_DIR/template-role.err")"
info "runtime: subcuenta bajo grupo sí; bajo hoja no; plantilla global y sus roles de solo lectura."

# --- 6. Verificación completa y repetición sin cambios. ---------------------
run_migrate "$REPO_ROOT" --verify-only > "$WORK_DIR/verify.out" 2>&1 \
  || { cat "$WORK_DIR/verify.out" >&2; fail "--verify-only falló."; }
# --verify-only verifica la versión aplicada, que es la última del repositorio.
grep -Fq "OK algocredito_verify_$(printf '%03d' "$LATEST")_" "$WORK_DIR/verify.out" \
  || { cat "$WORK_DIR/verify.out" >&2; fail "verify $LATEST no pasó."; }
run_migrate "$REPO_ROOT" > "$WORK_DIR/again.out" 2>&1 \
  || { cat "$WORK_DIR/again.out" >&2; fail "la segunda ejecución falló."; }
[[ "$(summary)" == "$LATEST|$LATEST|no_change|None" ]] || fail "segunda ejecución: $(summary)"
info "--verify-only correcto; segunda ejecución sin cambios."

echo "OK: upgrade real 137 -> $LATEST con datos; aborto con diagnóstico, adopción, árbol 2026.2, roles, ejercicio y permiso verificados."
