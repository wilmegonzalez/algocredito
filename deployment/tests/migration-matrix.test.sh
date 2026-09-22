#!/usr/bin/env bash
# Matriz real del ledger: baseline para bases vacías; historia real para
# updates. Usa PostgreSQL efímero y la misma política destructiva de migrate.sh.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
DATABASE_DIR="$ROOT/outputs/algocredito-database"
# shellcheck source=../scripts/lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"

fail() { printf 'FALLO matriz migraciones: %s\n' "$*" >&2; exit 1; }
info() { printf '[migration-matrix] %s\n' "$*"; }

for tool in initdb pg_ctl createdb psql pg_dump pg_restore sha256sum python3; do
  command -v "$tool" >/dev/null || {
    info "OMITIDA: falta $tool."
    exit 0
  }
done

WORK="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-migrations.XXXXXX")"
CLUSTER="$WORK/pg"
SOCKET="$WORK/socket"
PORT="$((56000 + RANDOM % 700))"
mkdir -p "$SOCKET"
cleanup() {
  pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

initdb -D "$CLUSTER" --auth=trust --no-locale >/dev/null
pg_ctl -D "$CLUSTER" -o "-F -p $PORT -k $SOCKET" \
  -l "$WORK/postgres.log" -w start >/dev/null
export PGOPTIONS='-c client_min_messages=warning'

db_url() { printf 'postgresql://%s@localhost:%s/%s?host=%s' "$(id -un)" "$PORT" "$1" "$SOCKET"; }
db_psql() { psql "$(db_url "$1")" -X -v ON_ERROR_STOP=1 -P pager=off "${@:2}"; }

LATEST=0
shopt -s nullglob
for migration in "$DATABASE_DIR"/algocredito_upgrade_*.sql; do
  name="$(basename "$migration")"
  [[ "$name" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
  version=$((10#${BASH_REMATCH[1]}))
  ((version > LATEST)) && LATEST=$version
done

create_history() {
  local database="$1" target="$2" migration name version
  createdb -h "$SOCKET" -p "$PORT" "$database"
  (cd "$DATABASE_DIR" && db_psql "$database" -q -f algocredito_install.sql >/dev/null)
  for migration in "$DATABASE_DIR"/algocredito_upgrade_*.sql; do
    name="$(basename "$migration")"
    [[ "$name" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
    version=$((10#${BASH_REMATCH[1]}))
    ((version <= target)) || continue
    [[ "$(db_psql "$database" -Atqc "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=$version)")" == t ]] \
      && continue
    db_psql "$database" -q -f "$migration" >"$WORK/migration.log" 2>&1 \
      || { tail -5 "$WORK/migration.log" >&2; fail "$name falló creando fixture v$target"; }
    if [[ "$(db_psql "$database" -Atqc \
      "SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='schema_migrations' AND column_name='checksum')")" == t ]]; then
      sum="$(sha256sum "$migration" | cut -d' ' -f1)"
      db_psql "$database" -q -c \
        "UPDATE schema_migrations SET checksum='$sum', checksum_recorded_at=now() WHERE version=$version" >/dev/null
    fi
  done
}

assert_ledger() {
  local database="$1" state
  state="$(db_psql "$database" -Atqc \
    "WITH s AS (
       SELECT count(*) FILTER (WHERE name ~ '^baseline_v[0-9]{3,}$')::int bc,
              max(version) FILTER (WHERE name ~ '^baseline_v[0-9]{3,}$')::int bv,
              max(substring(name FROM 'baseline_v([0-9]+)')::int)
                FILTER (WHERE name ~ '^baseline_v[0-9]{3,}$')::int bnv,
              min(version)::int mn, max(version)::int mx
         FROM schema_migrations)
     SELECT (bc <= 1 AND (bc=0 OR bv=bnv) AND (bc=1 OR mn=1)
             AND NOT EXISTS (
               SELECT 1 FROM schema_migrations m
                WHERE m.name ~ '^baseline_v[0-9]{3,}$'
                  AND (m.checksum IS NULL OR m.checksum !~ '^[a-f0-9]{64}$'
                       OR m.applied_at IS NULL)
             ))::int || '|' ||
            coalesce((SELECT string_agg(g::text,',') FROM generate_series(
              CASE WHEN bc=1 THEN bv ELSE 1 END,mx) g
              WHERE NOT EXISTS(SELECT 1 FROM schema_migrations m WHERE m.version=g)),'')
       FROM s")"
  [[ "$state" == "1|" ]]
}

apply_updates() {
  local database="$1" mode="$2" migration name version applied findings sum count=0
  for migration in "$DATABASE_DIR"/algocredito_upgrade_*.sql; do
    name="$(basename "$migration")"
    [[ "$name" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
    version=$((10#${BASH_REMATCH[1]}))
    applied="$(db_psql "$database" -Atqc \
      "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=$version OR (name ~ '^baseline_v[0-9]{3,}$' AND version >= $version))")"
    [[ "$applied" != t ]] || continue
    findings="$(app_migration_destructive_findings "$migration")"
    [[ -z "$findings" || "$mode" == maintenance ]] || return 65
    db_psql "$database" -q -f "$migration" >"$WORK/migration.log" 2>&1 || {
      printf 'Falló %s sobre %s:\n' "$name" "$database" >&2
      tail -12 "$WORK/migration.log" >&2
      return 70
    }
    if [[ "$(db_psql "$database" -Atqc \
      "SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='schema_migrations' AND column_name='checksum')")" == t ]]; then
      sum="$(sha256sum "$migration" | cut -d' ' -f1)"
      db_psql "$database" -q -c \
        "UPDATE schema_migrations SET checksum='$sum', checksum_recorded_at=now() WHERE version=$version" >/dev/null
    fi
    count=$((count + 1))
  done
  assert_ledger "$database" || return 65
  printf '%s' "$count"
}

restore_baseline() {
  local database="$1" manifest artifact checksum
  createdb -h "$SOCKET" -p "$PORT" "$database"
  IFS='|' read -r _ artifact checksum _ < <(python3 - "$DATABASE_DIR/algocredito_baseline.json" <<'PY'
import json, sys
with open(sys.argv[1], encoding='utf-8') as stream: value=json.load(stream)
print(f"{value['baselineVersion']}|{value['artifact']}|{value['sha256']}|{value['schemaSha256']}")
PY
)
  [[ "$(sha256sum "$DATABASE_DIR/$artifact" | cut -d' ' -f1)" == "$checksum" ]] || return 65
  pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
    --dbname="$(db_url "$database")" "$DATABASE_DIR/$artifact" >/dev/null
}

info "base vacía: baseline directo"
restore_baseline fresh
[[ "$(db_psql fresh -Atqc 'SELECT max(version) FROM schema_migrations')" == "$LATEST" ]] || fail "fresh no llegó a current"
[[ "$(db_psql fresh -Atqc 'SELECT count(*) FROM schema_migrations')" == 1 ]] || fail "fresh fingió historia"
assert_ledger fresh || fail "ledger fresh inválido"
[[ "$(db_psql fresh -Atqc \
  "SELECT (NOT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='cash_cashier_sequences' AND column_name IN ('prefix','next_value')) AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='cash_cashier_sequences' AND column_name='prefix_income'))")" == t ]] \
  || fail "baseline no contiene resultado final de 056"

info "v55: rolling bloquea 056; maintenance la aplica"
create_history from55 55
if apply_updates from55 rolling >/dev/null 2>&1; then fail "rolling permitió 056"; fi
[[ "$(db_psql from55 -Atqc 'SELECT max(version) FROM schema_migrations')" == 55 ]] || fail "rolling alteró v55"
apply_updates from55 maintenance >/dev/null || fail "maintenance v55 falló"
[[ "$(db_psql from55 -Atqc 'SELECT max(version) FROM schema_migrations')" == "$LATEST" ]] || fail "v55 no llegó a current"

info "v56, v81, v91 y v92: 109 exige maintenance"
create_history from56 56
if apply_updates from56 rolling >/dev/null 2>&1; then fail "rolling permitió 109 desde v56"; fi
apply_updates from56 maintenance >/dev/null || fail "maintenance v56 falló"
create_history from81 81
if apply_updates from81 rolling >/dev/null 2>&1; then fail "rolling permitió 109 desde v81"; fi
apply_updates from81 maintenance >/dev/null || fail "maintenance v81 falló"
create_history from91 91
if apply_updates from91 rolling >/dev/null 2>&1; then fail "rolling permitió 109 desde v91"; fi
apply_updates from91 maintenance >/dev/null || fail "maintenance v91 falló"
create_history from92 92
if apply_updates from92 rolling >/dev/null 2>&1; then fail "rolling permitió 109 desde v92"; fi
apply_updates from92 maintenance >/dev/null || fail "maintenance v92 falló"
[[ "$(db_psql from92 -Atqc 'SELECT max(version) FROM schema_migrations')" == "$LATEST" ]] \
  || fail "v92 no llegó a current"

# El no-op se comprueba contra la última versión, no contra un número escrito
# a mano.
#
# Estaba fijado en 92, así que la primera migración posterior lo rompía: la
# prueba decía «v92 no fue no-op» cuando lo que pasaba era que 92 había dejado
# de ser la última. Con $LATEST la afirmación sigue siendo la misma —una base
# al día no recibe nada— y no caduca.
info "una base al día no recibe migraciones"
create_history alDia "$LATEST"
before="$(db_psql alDia -Atqc 'SELECT count(*) FROM schema_migrations')"
[[ "$(apply_updates alDia rolling)" == 0 ]] || fail "v$LATEST no fue no-op"
[[ "$(db_psql alDia -Atqc 'SELECT count(*) FROM schema_migrations')" == "$before" ]] || fail "no-op modificó ledger"

info "equivalencia estructural baseline/historia"
# pg_dump/restore normaliza expresiones equivalentes (paréntesis y casts). Se
# aplica el mismo round-trip a ambos lados antes de comparar texto canónico.
pg_dump "$(db_url from91)" --format=custom --no-owner --no-privileges \
  --file="$WORK/history.backup"
createdb -h "$SOCKET" -p "$PORT" history_canonical
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
  --dbname="$(db_url history_canonical)" "$WORK/history.backup" >/dev/null
#
# `\restrict` / `\unrestrict` llevan un testigo aleatorio distinto en cada
# volcado: pg_dump 17 los emite para que el archivo no pueda ejecutar
# metacomandos si alguien lo manipula. No describen el esquema, así que
# compararlos hacía fallar la prueba siempre bajo PostgreSQL 17, dijeran lo que
# dijeran las dos bases. Se quitan solo esas dos líneas; el resto del volcado
# se compara entero.
dump_canonico() {
  pg_dump "$1" --schema-only --no-owner --no-privileges \
    | grep -vE '^\\(un)?restrict [A-Za-z0-9]+$'
}
dump_canonico "$(db_url fresh)" >"$WORK/fresh.sql"
dump_canonico "$(db_url history_canonical)" >"$WORK/history.sql"
cmp -s "$WORK/fresh.sql" "$WORK/history.sql" || {
  diff -u "$WORK/history.sql" "$WORK/fresh.sql" | head -80 >&2 || true
  fail "baseline no equivale al esquema construido por upgrades"
}

info "linaje real: v1 y cada upgrade convergen al mismo esquema"
# `algocredito_install.sql` consolida la v1–v20 a mano y durante meses produjo
# un esquema distinto del que dejaban las migraciones 002–020 de verdad: otros
# nombres de restricción, NOT NULL donde la 016 dejó nulos, índices y FOREIGN
# KEY que no reprodujo. La base de desarrollo —y cualquier base anterior a los
# baselines— vivió la historia real, así que el baseline tiene que equivaler a
# las dos. La 117 converge ambos linajes; esto comprueba que lo consiguió.
#
# `algocredito_full.sql` es el volcado de la v1 con datos de muestra y un
# encadenado \ir hasta la 038. Se toma solo su DDL: los datos incluyen una
# suscripción a un plan retirado que la 112 rechaza a propósito, y el
# encadenado lo sustituye el mismo bucle que aplica el resto.
awk '/^COPY .* FROM stdin;$/{skip=1; next} skip && /^\\\.$/{skip=0; next} !skip && !/^\\/' \
  "$DATABASE_DIR/algocredito_full.sql" >"$WORK/v1.sql"
createdb -h "$SOCKET" -p "$PORT" lineage
db_psql lineage -q -f "$WORK/v1.sql" >"$WORK/lineage.log" 2>&1 \
  || { tail -5 "$WORK/lineage.log" >&2; fail "la v1 no se pudo instalar"; }
for migration in "$DATABASE_DIR"/algocredito_upgrade_*.sql; do
  name="$(basename "$migration")"
  [[ "$name" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
  db_psql lineage -q -f "$migration" >"$WORK/migration.log" 2>&1 \
    || { tail -5 "$WORK/migration.log" >&2; fail "$name falló sobre el linaje v1"; }
done
[[ "$(db_psql lineage -Atqc 'SELECT max(version) FROM schema_migrations')" == "$LATEST" ]] \
  || fail "el linaje v1 no llegó a current"
pg_dump "$(db_url lineage)" --format=custom --no-owner --no-privileges \
  --file="$WORK/lineage.backup"
createdb -h "$SOCKET" -p "$PORT" lineage_canonical
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
  --dbname="$(db_url lineage_canonical)" "$WORK/lineage.backup" >/dev/null
# Las columnas que una migración añade con ALTER quedan al final de la tabla y
# las que la consolidación escribió en línea, en medio: el orden difiere y no
# es estructura. Se compara el catálogo sin posición de columna: tipos,
# nulabilidad, defaults, restricciones con su definición, índices, triggers,
# funciones, políticas, RLS, enumerados, secuencias y vistas.
catalogo() {
  db_psql "$1" -Atq <<'SQL'
SELECT 'COL|'||c.relname||'|'||a.attname||'|'||format_type(a.atttypid,a.atttypmod)
       ||'|'||a.attnotnull||'|'||coalesce(pg_get_expr(d.adbin,d.adrelid),'')||'|'||a.attgenerated::text
  FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace
  LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
 WHERE n.nspname='public' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped
UNION ALL
SELECT 'CON|'||c.relname||'|'||k.conname||'|'||k.contype::text||'|'||pg_get_constraintdef(k.oid)
  FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
UNION ALL
SELECT 'IDX|'||tablename||'|'||indexname||'|'||indexdef FROM pg_indexes WHERE schemaname='public'
UNION ALL
SELECT 'TRG|'||c.relname||'|'||t.tgname||'|'||pg_get_triggerdef(t.oid)
  FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
  JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal
UNION ALL
SELECT 'FN|'||p.proname||'|'||pg_get_function_identity_arguments(p.oid)||'|'||md5(pg_get_functiondef(p.oid))
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
UNION ALL
SELECT 'POL|'||tablename||'|'||policyname||'|'||coalesce(permissive,'')||'|'||coalesce(roles::text,'')
       ||'|'||cmd||'|'||coalesce(qual,'')||'|'||coalesce(with_check,'')
  FROM pg_policies WHERE schemaname='public'
UNION ALL
SELECT 'RLS|'||relname||'|'||relrowsecurity||'|'||relforcerowsecurity
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND relkind='r'
UNION ALL
SELECT 'TYP|'||t.typname||'|'||string_agg(e.enumlabel,',' ORDER BY e.enumsortorder)
  FROM pg_type t JOIN pg_enum e ON e.enumtypid=t.oid
  JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' GROUP BY t.typname
UNION ALL
SELECT 'SEQ|'||sequencename||'|'||data_type||'|'||start_value||'|'||increment_by
  FROM pg_sequences WHERE schemaname='public'
UNION ALL
SELECT 'VIEW|'||viewname||'|'||md5(definition) FROM pg_views WHERE schemaname='public'
ORDER BY 1
SQL
}
catalogo fresh >"$WORK/fresh.catalog"
catalogo lineage_canonical >"$WORK/lineage.catalog"
[[ -s "$WORK/fresh.catalog" ]] || fail "el catálogo del baseline salió vacío"
cmp -s "$WORK/fresh.catalog" "$WORK/lineage.catalog" || {
  diff "$WORK/lineage.catalog" "$WORK/fresh.catalog" | head -40 >&2 || true
  fail "el linaje real (v1 + upgrades) no equivale al baseline"
}

info "generador rechaza MAX aislado y publica desde ledger sellado"
# Las migraciones anteriores a la 082 no podían conocer su huella original.
# Para esta fixture se registran como observadas, igual que hace migrate.sh en
# el recorrido siguiente; el generador exige que no quede ninguna ambigua.
for migration in "$DATABASE_DIR"/algocredito_upgrade_*.sql; do
  name="$(basename "$migration")"
  [[ "$name" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
  version=$((10#${BASH_REMATCH[1]}))
  sum="$(app_migration_file_checksum "$migration")"
  db_psql from91 -q -c \
    "UPDATE schema_migrations
        SET checksum=coalesce(checksum,'$sum'),
            checksum_recorded_at=coalesce(checksum_recorded_at,now())
      WHERE version=$version" >/dev/null
done
mkdir -p "$WORK/generated/archive"
SOURCE_DATABASE_URL="$(db_url from91)" \
CLEAN_INSTALL_BACKUP_PATH="$WORK/generated/algocredito_baseline_v$(printf '%03d' "$LATEST").backup" \
CLEAN_INSTALL_ARCHIVE_DIR="$WORK/generated/archive" \
  "$ROOT/deployment/scripts/build-clean-install-backup.sh" >/dev/null \
  || fail "generador rechazó un ledger completo y sellado"
[[ "$(python3 -c "import json; print(json.load(open('$WORK/generated/algocredito_baseline.json'))['baselineVersion'])")" == "$LATEST" ]] \
  || fail "generador publicó un baseline con versión incorrecta"

info "hueco y checksum modificado"
db_psql from91 -q -c 'DELETE FROM schema_migrations WHERE version=80' >/dev/null
assert_ledger from91 && fail "hueco 80 no detectado"
if SOURCE_DATABASE_URL="$(db_url from91)" \
   CLEAN_INSTALL_BACKUP_PATH="$WORK/generated/invalid.backup" \
   CLEAN_INSTALL_ARCHIVE_DIR="$WORK/generated/archive" \
   "$ROOT/deployment/scripts/build-clean-install-backup.sh" >/dev/null 2>&1; then
  fail "el generador aceptó MAX(version)=91 pese al hueco 80"
fi
stored="$(db_psql from81 -Atqc 'SELECT checksum FROM schema_migrations WHERE version=91')"
modified="$WORK/modified-091.sql"
cp "$DATABASE_DIR/algocredito_upgrade_091_document_signature_lifecycle.sql" "$modified"
printf '\n-- cambio posterior inválido\n' >>"$modified"
app_migration_checksum_matches "$stored" "$modified" \
  && fail "checksum modificado no detectado"

info "fallo SQL atómico"
cat >"$WORK/failing.sql" <<'SQL'
BEGIN;
CREATE TABLE migration_should_rollback(id integer);
SELECT 1 / 0;
INSERT INTO schema_migrations(version,name) VALUES (999,'must_not_exist');
COMMIT;
SQL
db_psql fresh -f "$WORK/failing.sql" >/dev/null 2>&1 && fail "SQL inválido devolvió éxito"
[[ "$(db_psql fresh -Atqc "SELECT to_regclass('public.migration_should_rollback') IS NULL")" == t ]] \
  || fail "fallo intermedio dejó estructura parcial"
[[ "$(db_psql fresh -Atqc 'SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=999)')" == f ]] \
  || fail "fallo intermedio registró versión falsa"

printf 'OK: fresh, v55, v56, v81, v91, v92, al día, rolling, maintenance, huecos, checksums, equivalencia, linaje v1 y rollback SQL.\n'
