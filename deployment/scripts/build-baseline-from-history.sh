#!/usr/bin/env bash
# Genera el baseline desde un estado canónico, no desde una base de trabajo.
#
# El baseline v112 y el v116 salieron de la base de desarrollo, y esa base
# llevaba el rastro de sus borradores: tablas creadas por versiones previas de
# una migración, columnas añadidas después con ALTER, dos CHECK que nunca
# llegaron. `migration-matrix.test.sh` lo detectó comparando el baseline con la
# historia reconstruida, pero el generador no tenía forma de saberlo: valida
# el ledger de la fuente, no su estructura.
#
# Aquí la fuente se construye en un PostgreSQL efímero a partir del repositorio
# y de nada más: `algocredito_install.sql` y cada `algocredito_upgrade_NNN`, en
# orden. Es la misma reconstrucción que hace la matriz de migraciones, así que
# lo que sale de aquí es, por construcción, lo que esa prueba compara.
#
# Sobre el ledger de la base canónica: las versiones 1 a 20 las registra
# `algocredito_install.sql` sin huella, porque las consolida y no las ejecuta.
# El generador exige una huella por versión con archivo, así que se sellan con
# la del archivo, como hace la matriz. Esa huella no viaja al baseline —el
# artefacto lleva una sola fila `baseline_vNNN`—; solo satisface la puerta del
# generador. La equivalencia estructural entre la consolidación y la historia
# real la garantiza la migración 117 y la comprueba la matriz, no este sello.
#
# Uso:
#   ./deployment/scripts/build-baseline-from-history.sh
#
# BASELINE_TARGET_VERSION=NNN reconstruye un baseline histórico: aplica solo
# las migraciones hasta NNN y sus verificaciones (DEPLOY-02). Sin ella, la
# última versión del repositorio, como siempre.
#
# Admite las mismas variables que build-clean-install-backup.sh
# (CLEAN_INSTALL_BACKUP_PATH, CLEAN_INSTALL_ARCHIVE_DIR).
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATABASE_DIR="$ROOT/database"
# shellcheck source=lib/migration-policy.sh
source "$ROOT/deployment/scripts/lib/migration-policy.sh"

log() { printf '[baseline-history] %s\n' "$*" >&2; }
TARGET="${BASELINE_TARGET_VERSION:-}"
[[ -z "$TARGET" || "$TARGET" =~ ^[0-9]+$ ]] || { printf '[baseline-history] ERROR: BASELINE_TARGET_VERSION inválida.\n' >&2; exit 1; }
fail() { log "ERROR: $*"; exit 1; }

for tool in initdb pg_ctl createdb psql sha256sum; do
  command -v "$tool" >/dev/null || fail "Falta $tool."
done

# Socket de dominio Unix: la ruta no puede pasar de 103 bytes y el TMPDIR de
# macOS ya gasta más de la mitad. Mismo criterio que el generador.
WORK="$(mktemp -d "${TMPDIR:-/tmp}/baseline-history.XXXXXX")"
if (( ${#WORK} > 40 )); then
  SHORT="$(mktemp -d /tmp/ach.XXXXXX)"
  rm -rf -- "$WORK"
  WORK="$SHORT"
fi
CLUSTER="$WORK/pg"
SOCKET="$WORK/socket"
PORT="$((55000 + RANDOM % 1000))"
mkdir -p "$SOCKET"
cleanup() {
  pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

log "PostgreSQL efímero en $PORT."
initdb -D "$CLUSTER" --auth=trust --no-locale >/dev/null
pg_ctl -D "$CLUSTER" -o "-F -p $PORT -k $SOCKET" \
  -l "$WORK/postgres.log" -w start >/dev/null
export PGOPTIONS='-c client_min_messages=warning'

DATABASE=canonical
URL="postgresql://$(id -un)@localhost:$PORT/$DATABASE?host=$SOCKET"
createdb -h "$SOCKET" -p "$PORT" "$DATABASE"
run_psql() { psql "$URL" -X -v ON_ERROR_STOP=1 -P pager=off "$@"; }

log "Instalando consolidación v1–v20."
(cd "$DATABASE_DIR" && run_psql -q -f algocredito_install.sql >/dev/null)

shopt -s nullglob
LATEST=0
for migration in "$DATABASE_DIR"/algocredito_upgrade_*.sql; do
  name="$(basename "$migration")"
  [[ "$name" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
  version=$((10#${BASH_REMATCH[1]}))
  [[ -z "$TARGET" ]] || ((version <= 10#$TARGET)) || continue
  ((version > LATEST)) && LATEST=$version
  [[ "$(run_psql -Atqc \
    "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version=$version)")" == t ]] \
    && continue
  log "Aplicando $name."
  if ! run_psql -q -f "$migration" >"$WORK/migration.log" 2>&1; then
    # psql may include a multi-line failing statement after the primary error.
    # Preserve the actual diagnostic in the outer log before cleanup.
    cat "$WORK/migration.log" >&2
    fail "$name falló."
  fi
  # Desde v137 cada verificación corre inmediatamente después de su SQL, como
  # en migrate.sh (D-007): describe el esquema de su versión, y una migración
  # posterior autorizada puede cambiar lo que afirma (p. ej. 163 habilita un
  # tipo que 162 dejó RESERVED). La última versión se verifica además al final.
  if ((version >= 137)); then
    for verification in "$DATABASE_DIR"/algocredito_verify_"$(printf '%03d' "$version")"_*.sql; do
      [[ "$(app_verification_mode "$verification" "$DATABASE_DIR/algocredito_verify_legacy_modes.json")" == read-only ]] || continue
      run_psql -q -f "$verification" >"$WORK/verify.log" 2>&1 \
        || { tail -4 "$WORK/verify.log" >&2; fail "$(basename "$verification") no pasó tras su migración."; }
    done
  fi
done

# El sello va después del recorrido: la columna `checksum` la crea la 082, así
# que no existe mientras se aplican las anteriores. Mismo orden que migrate.sh.
for migration in "$DATABASE_DIR"/algocredito_upgrade_*.sql; do
  name="$(basename "$migration")"
  [[ "$name" =~ ^algocredito_upgrade_([0-9]+) ]] || continue
  version=$((10#${BASH_REMATCH[1]}))
  [[ -z "$TARGET" ]] || ((version <= 10#$TARGET)) || continue
  sum="$(app_migration_file_checksum "$migration")"
  run_psql -q -c \
    "UPDATE schema_migrations
        SET checksum=coalesce(checksum,'$sum'),
            checksum_recorded_at=coalesce(checksum_recorded_at,now())
      WHERE version=$version" >/dev/null
done
((LATEST > 0)) || fail "No hay migraciones versionadas."
[[ "$(run_psql -Atqc 'SELECT max(version) FROM schema_migrations')" == "$LATEST" ]] \
  || fail "La base canónica no llegó a la versión $LATEST."

# Sobre el estado canónico final: las verificaciones históricas hasta v136
# (que no comparten contrato temporal) y la de la última versión. Las de
# 137..última-1 ya pasaron inmediatamente después de su migración. Mismo
# criterio que migrate.sh; un baseline que no pase sus verify no sirve.
log "Verificando el esquema canónico."
for verification in "$DATABASE_DIR"/algocredito_verify_*.sql; do
  if [[ "$(basename "$verification")" =~ ^algocredito_verify_([0-9]+) ]]; then
    verify_version=$((10#${BASH_REMATCH[1]}))
    [[ -z "$TARGET" ]] || ((verify_version <= 10#$TARGET)) || continue
    ((verify_version <= 136 || verify_version == LATEST)) || continue
  fi
  [[ "$(app_verification_mode "$verification" "$DATABASE_DIR/algocredito_verify_legacy_modes.json")" == read-only ]] || continue
  run_psql -q -f "$verification" >"$WORK/verify.log" 2>&1 \
    || { tail -4 "$WORK/verify.log" >&2; fail "$(basename "$verification") no pasó."; }
done

log "Generando baseline v$LATEST desde la base canónica."
BASELINE_TARGET_VERSION="$TARGET" SOURCE_DATABASE_URL="$URL" \
  "$ROOT/deployment/scripts/build-clean-install-backup.sh"
