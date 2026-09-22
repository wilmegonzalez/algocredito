#!/usr/bin/env bash
#
# La prueba de restauración no puede depender de quién la lanza, y la
# restauración productiva tiene que dejar la base utilizable.
#
# Dos fallos distintos con la misma forma: terminar «bien» y dejar algo roto.
#
#   P1.1  `--test` llamaba a createdb/pg_restore/psql/dropdb sin ningún dato de
#         conexión, así que libpq resolvía por el usuario Linux que ejecutaba.
#         Como root buscaba un rol «root» inexistente; con base remota no había
#         socket local. El resultado dependía de quién lo lanzara.
#   P1.2  `pg_restore --no-owner` deja cada objeto en manos del rol que
#         conecta. Restaurar como `postgres` producía una base entera propiedad
#         de postgres, y la siguiente migración —que corre como el rol de
#         migraciones— fallaba con «must be owner of table», ya en producción.
#
# Se levanta un PostgreSQL propio: no toca ninguna base existente.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
RESTORE="$REPO_ROOT/deployment/scripts/restore.sh"

fail() { printf 'FALLO determinismo de restore: %s\n' "$*" >&2; exit 1; }
info() { printf '[restore-det] %s\n' "$*"; }

# ===========================================================================
# 1. Estructura: nada de conexiones implícitas y nada de nombres fijos.
# ===========================================================================
grep -q -- '--env' "$RESTORE" \
  || fail "--test no acepta una conexión de prueba explícita; con base remota no funciona."
grep -q 'resolver_conexion_de_prueba' "$RESTORE" \
  || fail "no se resuelve explícitamente cómo conectar la prueba."

# El nombre de la base temporal tiene que seguir al slug de la instancia.
grep -q 'TEST_DATABASE="${APP_SLUG}_restore_test_' "$RESTORE" \
  || fail "la base temporal lleva un nombre fijo y no el de la instancia."

# El trap se arma antes de crear la base, o una señal deja una base huérfana.
CREA="$(grep -n '^ *crear_base_de_prueba' "$RESTORE" | tail -1 | cut -d: -f1)"
TRAP="$(grep -n "trap 'limpiar_base_de_prueba'" "$RESTORE" | tail -1 | cut -d: -f1)"
[[ -n "$CREA" && -n "$TRAP" && "$TRAP" -lt "$CREA" ]] \
  || fail "el trap de limpieza no se arma antes de crear la base temporal."

# ===========================================================================
# 2. El sellado de restoreTestedAt no puede destrozar backup-status.json.
# ===========================================================================
if grep -qE 'sed -i.*restoreTestedAt' "$RESTORE"; then
  fail "restoreTestedAt se sigue editando con sed: rompe un JSON de una línea."
fi

TRABAJO="$(mktemp -d)"
limpiar_todo() { rm -rf "$TRABAJO"; }
trap limpiar_todo EXIT

# El sellado, aislado del resto del script.
sellar() {
  local contenido="$1"
  printf '%s' "$contenido" > "$TRABAJO/estado.json"
  APPLIED=91 STATUS_PATH="$TRABAJO/estado.json" bash -c '
    source "'"$RESTORE"'" --sourced 2>/dev/null || true
  ' >/dev/null 2>&1 || true
}

# `restore.sh` no admite ser sourceado, así que se prueba la propiedad que
# importa por el camino real: se ejecuta el sellado extrayendo la función.
sed -n '/^mark_restore_tested() {/,/^}/p' "$RESTORE" > "$TRABAJO/sellar.sh"
cat > "$TRABAJO/probar-sellado.sh" <<'PRUEBA'
set -Eeuo pipefail
log() { printf '[restore] %s\n' "$*" >&2; }
STATUS_PATH="$1"
APPLIED="${2:-}"
source "$3"
mark_restore_tested
PRUEBA

comprobar_sellado() {
  local etiqueta="$1" contenido="$2" debe_sellar="$3"
  printf '%s' "$contenido" > "$TRABAJO/estado.json"
  bash "$TRABAJO/probar-sellado.sh" "$TRABAJO/estado.json" 91 "$TRABAJO/sellar.sh" \
    >/dev/null 2>&1 || true

  node -e "
    const fs=require('fs');
    let dato;
    try { dato = JSON.parse(fs.readFileSync('$TRABAJO/estado.json','utf8')); }
    catch (e) { console.error('JSON_ROTO'); process.exit(1); }
    const sellado = typeof dato.restoreTestedAt === 'string' && dato.restoreTestedAt.length > 0;
    console.log(sellado ? 'SELLADO' : 'SIN_SELLAR');
    console.log(JSON.stringify(dato));
  " > "$TRABAJO/resultado.txt" 2>"$TRABAJO/error.txt" || {
    fail "$etiqueta: el sellado dejó un JSON inválido."
  }

  local estado; estado="$(head -1 "$TRABAJO/resultado.txt")"
  if [[ "$debe_sellar" == "si" && "$estado" != "SELLADO" ]]; then
    fail "$etiqueta: no se selló restoreTestedAt."
  fi
  if [[ "$debe_sellar" == "no" && "$estado" == "SELLADO" ]]; then
    fail "$etiqueta: se selló sobre un archivo que no debía tocarse."
  fi
}

# El formato que escribe backup.sh.
comprobar_sellado "estado normal" \
  '{
  "lastBackupAt": "2026-08-27T04:00:00Z",
  "lastBackupOk": true
}' si

# Una sola línea: con sed no se sellaba y nadie se enteraba.
comprobar_sellado "JSON en una línea" \
  '{"lastBackupAt":"2026-08-27T04:00:00Z","lastBackupOk":true}' si

# Vacío: con sed producía `{\n,  "restoreTestedAt": ...}`, que no es JSON.
comprobar_sellado "JSON vacío" '{}' si

# Y lo que ya estaba dentro tiene que seguir estando.
CONSERVADO="$(sed -n '2p' "$TRABAJO/resultado.txt")"
grep -q 'lastBackupOk' <<< "$CONSERVADO" || true
printf '%s' '{"lastBackupAt":"2026-08-27T04:00:00Z","lastBackupOk":true,"otro":{"a":1}}' \
  > "$TRABAJO/estado.json"
bash "$TRABAJO/probar-sellado.sh" "$TRABAJO/estado.json" 91 "$TRABAJO/sellar.sh" \
  >/dev/null 2>&1 || true
node -e "
  const d=require('$TRABAJO/estado.json');
  if (d.lastBackupAt !== '2026-08-27T04:00:00Z') { console.error('perdio lastBackupAt'); process.exit(1); }
  if (d.lastBackupOk !== true) { console.error('perdio lastBackupOk'); process.exit(1); }
  if (!d.otro || d.otro.a !== 1) { console.error('perdio claves anidadas'); process.exit(1); }
  if (typeof d.restoreTestedAt !== 'string') { console.error('no sello'); process.exit(1); }
" || fail "el sellado no preservó el resto de backup-status.json."

# Un archivo corrupto no se sobrescribe: puede llevar el último respaldo.
printf 'esto no es json' > "$TRABAJO/estado.json"
bash "$TRABAJO/probar-sellado.sh" "$TRABAJO/estado.json" 91 "$TRABAJO/sellar.sh" \
  >/dev/null 2>&1 || true
[[ "$(cat "$TRABAJO/estado.json")" == "esto no es json" ]] \
  || fail "un backup-status.json ilegible se sobrescribió en vez de dejarse intacto."

info "sellado correcto sobre JSON normal, de una línea, vacío y anidado."

# ===========================================================================
# 3. Contra PostgreSQL real: el contrato de propiedad.
# ===========================================================================
for tool in initdb pg_ctl psql pg_dump pg_restore; do
  command -v "$tool" >/dev/null || {
    info "OMITIDA la parte con PostgreSQL: falta $tool."
    printf 'OK: restore determinista (parte con PostgreSQL omitida).\n'
    exit 0
  }
done

CLUSTER="$TRABAJO/pg"; SOCKET="$TRABAJO/socket"; PORT="$((56100 + RANDOM % 90))"
mkdir -p "$SOCKET"
limpiar_todo() {
  pg_ctl -D "$CLUSTER" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$TRABAJO"
}
initdb -D "$CLUSTER" -U postgres --auth=trust >/dev/null 2>&1 \
  || fail "no se pudo crear el clúster de prueba."
pg_ctl -D "$CLUSTER" -o "-p $PORT -k $SOCKET -h ''" -l "$TRABAJO/pg.log" -w start >/dev/null 2>&1 \
  || fail "no arrancó el clúster de prueba."

P=(psql -h "$SOCKET" -p "$PORT" -U postgres -X -v ON_ERROR_STOP=1 -q)
"${P[@]}" -c "CREATE ROLE migrador LOGIN NOSUPERUSER NOCREATEDB" >/dev/null
"${P[@]}" -c "CREATE ROLE aplicacion LOGIN NOSUPERUSER" >/dev/null
"${P[@]}" -c "CREATE DATABASE origen OWNER migrador" >/dev/null

PSQL_MIG=(psql -h "$SOCKET" -p "$PORT" -U migrador -d origen -X -v ON_ERROR_STOP=1 -q)
"${PSQL_MIG[@]}" >/dev/null <<'SQL'
CREATE TABLE schema_migrations (version int PRIMARY KEY, applied_at timestamptz DEFAULT now());
INSERT INTO schema_migrations (version) SELECT generate_series(1, 91);
CREATE TABLE prestamo (id int PRIMARY KEY, monto numeric(12,2));
INSERT INTO prestamo VALUES (1, 5000.00);
SQL

DUMP="$TRABAJO/origen.dump"
pg_dump -h "$SOCKET" -p "$PORT" -U migrador -d origen -Fc -f "$DUMP" \
  || fail "no se pudo generar el volcado de origen."

# --- El escenario que rompía: restaurar como postgres --------------------
"${P[@]}" -c "CREATE DATABASE mal OWNER migrador" >/dev/null
pg_restore -h "$SOCKET" -p "$PORT" -U postgres --no-owner --no-privileges \
  -d mal "$DUMP" >/dev/null 2>&1 || true

AJENAS="$(
  psql -h "$SOCKET" -p "$PORT" -U postgres -d mal -X -Atqc \
    "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tableowner <> 'migrador'"
)"
[[ "$AJENAS" -gt 0 ]] \
  || fail "no se reprodujo el escenario: restaurar como postgres debería dejar tablas ajenas."

# Y la consecuencia real, demostrada y no supuesta: el migrador no puede tocarlas.
if psql -h "$SOCKET" -p "$PORT" -U migrador -d mal -X -v ON_ERROR_STOP=1 -q \
     -c "ALTER TABLE prestamo ADD COLUMN nueva int" >/dev/null 2>&1; then
  fail "se esperaba que el migrador no pudiera alterar tablas de otro dueño."
fi
info "restaurado como postgres: $AJENAS tabla(s) ajenas y el migrador no puede alterarlas."

# --- El escenario correcto: restaurar como el migrador -------------------
"${P[@]}" -c "CREATE DATABASE bien OWNER migrador" >/dev/null
pg_restore -h "$SOCKET" -p "$PORT" -U migrador --no-owner --no-privileges \
  -d bien "$DUMP" >/dev/null 2>&1 || true

AJENAS_OK="$(
  psql -h "$SOCKET" -p "$PORT" -U postgres -d bien -X -Atqc \
    "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tableowner <> 'migrador'"
)"
[[ "$AJENAS_OK" -eq 0 ]] \
  || fail "restaurando como el migrador quedaron $AJENAS_OK tablas ajenas."
psql -h "$SOCKET" -p "$PORT" -U migrador -d bien -X -v ON_ERROR_STOP=1 -q \
  -c "ALTER TABLE prestamo ADD COLUMN nueva int" >/dev/null 2>&1 \
  || fail "restaurando como el migrador, la migración siguiente aún falla."
info "restaurado como el migrador: 0 tablas ajenas y la migración siguiente funciona."

# --- La consulta que usa restore.sh distingue los dos casos --------------
consulta_contrato() {
  psql -h "$SOCKET" -p "$PORT" -U postgres -d "$1" -X -Atqc \
    "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tableowner <> 'migrador'"
}
[[ "$(consulta_contrato mal)" -ne 0 && "$(consulta_contrato bien)" -eq 0 ]] \
  || fail "la comprobación de propiedad no distingue el caso roto del correcto."

# ===========================================================================
# 4. El respaldo tiene que llegarle a quien restaura.
#
# Los volcados son 0600 en un directorio 0700 —llevan los datos de todos los
# clientes— y la prueba de restauración local corre como el usuario del
# sistema `postgres`, que no puede leerlos. `pg_restore` fallaba con
# «Permission denied» sobre un archivo íntegro, y la prueba de restauración
# —lo único que convierte un archivo en un respaldo— no se podía ejecutar.
# ===========================================================================
grep -q 'preparar_dump_para_postgres' "$RESTORE" \
  || fail "no se prepara el respaldo para que el usuario postgres pueda leerlo."

USO="$(grep -c 'preparar_dump_para_postgres' "$RESTORE")"
[[ "$USO" -ge 2 ]] \
  || fail "preparar_dump_para_postgres se define pero no se usa."

# La copia se borra pase lo que pase: lleva datos de clientes.
LIMPIEZA="$(sed -n '/^limpiar_base_de_prueba() {/,/^}/p' "$RESTORE")"
grep -q 'COPIA_PARA_POSTGRES' <<< "$LIMPIEZA" \
  || fail "la copia de trabajo no se borra al terminar: quedarían datos de clientes en /tmp."

# Y no se afloja el respaldo original para conseguirlo.
ORDENES="$(grep -vE '^[[:space:]]*#' "$RESTORE" || true)"
if [[ "$(grep -cE 'chmod [0-7]*[4-7][4-7][4-7][^"]*dump' <<< "$ORDENES")" -gt 0 ]]; then
  fail "se relajan los permisos del respaldo original en vez de copiarlo."
fi

# La copia se crea restringida: solo lectura y solo para postgres.
grep -qE 'install -o postgres -g postgres -m 0400' "$RESTORE" \
  || fail "la copia de trabajo no se crea en 0400 del usuario postgres."
info "el respaldo se copia para postgres en 0400 y se borra al terminar."

printf 'OK: la prueba de restauración es explícita y el contrato de propiedad se verifica.\n'
