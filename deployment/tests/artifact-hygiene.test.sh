#!/usr/bin/env bash
#
# Qué viaja al servidor, qué plantillas existen y qué nombres están escritos a mano.
#
#   P2.6  La copia de fuentes llevaba `.DS_Store` en cada carpeta, `coverage/`,
#         `.git` entero y `archive/` con treinta volcados históricos de la base:
#         9 MB de datos que no forman parte del esquema y no pintan nada en un
#         servidor de producción. Hoy esa copia la hace build-artifact.sh al
#         empaquetar, en el equipo de quien publica; el servidor no recibe
#         fuentes, solo el paquete compilado.
#   P2.7  Dos fuentes aparentemente válidas para la misma configuración.
#   P2.8  Un nombre de instancia escrito a mano rompe APP_SLUG dinámico.
#
# La comprobación de P2.6 no lee la lista de exclusiones: ejecuta el rsync de
# verdad sobre un árbol sembrado con toda la basura, y mira qué llegó al otro
# lado. Una exclusión mal escrita pasa una revisión de texto y falla aquí.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
BUILD="$REPO_ROOT/deployment/scripts/build-artifact.sh"
ROL="$REPO_ROOT/deployment/ansible/roles/algocredito/tasks/main.yml"

fail() { printf 'FALLO higiene del artefacto: %s\n' "$*" >&2; exit 1; }
info() { printf '[higiene] %s\n' "$*"; }

command -v rsync >/dev/null || { info "OMITIDA: falta rsync."; exit 0; }

TRABAJO="$(mktemp -d)"
trap 'rm -rf "$TRABAJO"' EXIT

# ===========================================================================
# P2.6 — el rsync real, sobre un árbol sembrado de basura.
# ===========================================================================
ORIGEN="$TRABAJO/origen"; DESTINO="$TRABAJO/destino"
mkdir -p "$ORIGEN"/{src,node_modules/paquete,dist,coverage,.git/objects,archive,.angular}

# Lo que sí tiene que llegar.
printf 'export const x = 1;\n'    > "$ORIGEN/src/codigo.ts"
printf '{"name":"backend"}\n'     > "$ORIGEN/package.json"
printf '{"lockfileVersion":3}\n'  > "$ORIGEN/package-lock.json"

# Lo que no.
printf 'basura\n'                 > "$ORIGEN/.DS_Store"
printf 'basura\n'                 > "$ORIGEN/src/.DS_Store"
printf 'modulo\n'                 > "$ORIGEN/node_modules/paquete/index.js"
printf 'compilado\n'              > "$ORIGEN/dist/app.js"
printf 'cobertura\n'              > "$ORIGEN/coverage/informe.html"
printf 'objeto git\n'             > "$ORIGEN/.git/objects/abc"
printf 'volcado historico\n'      > "$ORIGEN/archive/algocredito_full_20260101.backup"
printf 'volcado\n'                > "$ORIGEN/algocredito_full.backup"
printf 'volcado\n'                > "$ORIGEN/copia.dump"
printf 'DATABASE_URL=secreto\n'   > "$ORIGEN/.env"
printf 'DATABASE_URL=secreto\n'   > "$ORIGEN/.env.production"
printf -- '-----BEGIN PRIVATE KEY-----\n' > "$ORIGEN/servidor.key"
printf -- '-----BEGIN CERTIFICATE-----\n' > "$ORIGEN/servidor.pem"
printf 'cache angular\n'          > "$ORIGEN/.angular/cache"

# Exactamente las exclusiones con las que build-artifact.sh copia backend y
# frontend antes de compilar, extraídas de la lista compartida. Si allí se
# quita una, aquí deja de excluirse y la prueba lo dice.
RELEASE_LIB="$REPO_ROOT/deployment/scripts/lib/release.sh"
grep -q '"${APP_SOURCE_RSYNC_EXCLUDES\[@\]}"' "$BUILD" \
  || fail "build-artifact.sh no copia la fuente con la lista de exclusiones compartida."
EXCLUSIONES=()
while read -r patron; do
  [[ -n "$patron" ]] && EXCLUSIONES+=("--exclude=$patron")
done < <(
  awk '/^APP_SOURCE_RSYNC_EXCLUDES=\(/,/^\)/' "$RELEASE_LIB" \
    | grep -oE -- "--exclude '[^']+'|--exclude [^ \\\\]+" \
    | sed -E "s/--exclude '?//; s/'$//" \
    | sed 's/[[:space:]]*$//'
)
[[ "${#EXCLUSIONES[@]}" -ge 8 ]] \
  || fail "solo se extrajeron ${#EXCLUSIONES[@]} exclusiones de lib/release.sh; el extractor dejó de servir."

mkdir -p "$DESTINO"
rsync -a --delete "${EXCLUSIONES[@]}" "$ORIGEN/" "$DESTINO/"

PROHIBIDOS=(
  '.DS_Store' 'node_modules' 'dist' 'coverage' '.git' '.angular'
  '*.backup' '*.dump' '.env' '.env.production' '*.key' '*.pem' 'archive'
)
for patron in "${PROHIBIDOS[@]}"; do
  ENCONTRADO="$(find "$DESTINO" -name "$patron" -print -quit 2>/dev/null || true)"
  [[ -z "$ENCONTRADO" ]] \
    || fail "la copia de fuentes recibió $patron: ${ENCONTRADO#$DESTINO/}"
done

# Y lo que sí hace falta tiene que seguir estando: una exclusión demasiado
# amplia rompería el despliegue de una forma mucho peor que la basura.
for necesario in src/codigo.ts package.json package-lock.json; do
  [[ -f "$DESTINO/$necesario" ]] \
    || fail "la copia de fuentes perdió $necesario: alguna exclusión es demasiado amplia."
done
info "rsync real: ${#PROHIBIDOS[@]} patrones prohibidos, ninguno llegó; lo necesario sí."

# La base viaja como lista cerrada: migraciones, verificaciones, README,
# manifiesto y el baseline que nombra. Ni archive/ ni volcados.
DB_BUILD="$(awk '/^build_database\(\)/,/^}/' "$BUILD")"
grep -qF -- "-name '*.sql' -o -name 'README.md' -o -name 'algocredito_baseline.json'" <<< "$DB_BUILD" \
  || fail "build-artifact.sh no copia la base con una lista cerrada de archivos."
grep -q 'archive\|\.dump' <<< "$(grep -v '^\s*#' <<< "$DB_BUILD")" \
  && fail "build-artifact.sh menciona archive/ o volcados al empaquetar la base."
# Y el servidor no copia fuentes: instala el paquete verificado.
grep -q 'ansible.posix.synchronize' "$ROL" \
  && fail "el playbook vuelve a copiar fuentes al servidor."
grep -q 'install-release.sh' "$ROL" \
  || fail "el playbook no instala el release con install-release.sh."

# ===========================================================================
# P2.7 — una sola fuente por configuración.
# ===========================================================================
# No pueden convivir plantillas con el nombre fijo y las genéricas: serían dos
# orígenes aparentemente válidos para el mismo archivo de producción.
for legado in \
  "$REPO_ROOT/deployment/systemd/algocredito-api.service" \
  "$REPO_ROOT/deployment/systemd/algocredito-backup.service" \
  "$REPO_ROOT/deployment/systemd/algocredito-backup.timer" \
  "$REPO_ROOT/deployment/nginx/algocredito.conf"
do
  [[ ! -e "$legado" ]] \
    || fail "sigue existiendo la plantilla heredada $(basename "$legado")."
done

# Toda plantilla que exista tiene que usarla alguien.
for plantilla in "$REPO_ROOT"/deployment/systemd/*.j2 "$REPO_ROOT"/deployment/nginx/*.j2; do
  nombre="$(basename "$plantilla")"
  # Las de respaldo se instalan por un bucle `app-backup.{{ item }}.j2`.
  case "$nombre" in app-backup.*) continue ;; esac
  grep -rq "$nombre" "$REPO_ROOT/deployment/ansible/" \
    || fail "la plantilla $nombre no la usa nadie: es una segunda fuente para lo mismo."
done

# Y ninguna ruta obsoleta dentro del release.
grep -rn 'current/deployment' \
  "$REPO_ROOT/deployment/scripts" "$REPO_ROOT/deployment/systemd" \
  "$REPO_ROOT/deployment/ansible" 2>/dev/null \
  | grep -v 'not_contains' \
  && fail "hay referencias a deployment/ dentro del release, que no lo contiene."

info "plantillas: una sola fuente por configuración."

# ===========================================================================
# P2.8 — ningún nombre de instancia escrito a mano.
# ===========================================================================
for aguja in \
  '/usr/local/lib/algocredito' '/etc/algocredito' '/opt/algocredito' \
  '/var/lib/algocredito' 'root:algocredito' 'algocredito-api' 'algocredito-backup'
do
  ENCONTRADO="$(
    grep -rn -- "$aguja" \
      "$REPO_ROOT/deployment/scripts" \
      "$REPO_ROOT/deployment/systemd" \
      "$REPO_ROOT/deployment/ansible" 2>/dev/null \
      | grep -vE ':[[:space:]]*#' \
      | grep -v '\.backup' || true
  )"
  [[ -z "$ENCONTRADO" ]] \
    || fail "nombre de instancia escrito a mano ($aguja): $ENCONTRADO"
done

# La identidad, resuelta con un slug distinto de principio a fin.
#
# El slug de prueba tiene que ser uno que no aparezca en ninguna parte del
# repositorio: es la única forma de distinguir «se derivó del slug» de «estaba
# escrito a mano y coincide». Usar el nombre por defecto dejaba la
# comprobación sin poder fallar.
SLUG_ALTERNATIVO=otraempresa
ALTERNATIVO="$(
  APP_SLUG="$SLUG_ALTERNATIVO" bash -c '
    source "'"$REPO_ROOT"'/deployment/scripts/lib/identity.sh"
    printf "%s|%s|%s|%s|%s|%s" \
      "$APP_SLUG" "$APP_ETC_DIR" "$APP_LIB_DIR" "$APP_USER" \
      "$APP_API_UNIT" "$APP_DB_NAME"
  '
)"
ESPERADO="$SLUG_ALTERNATIVO|/etc/$SLUG_ALTERNATIVO|/usr/local/lib/$SLUG_ALTERNATIVO|$SLUG_ALTERNATIVO|$SLUG_ALTERNATIVO-api.service|$SLUG_ALTERNATIVO"
[[ "$ALTERNATIVO" == "$ESPERADO" ]] \
  || fail "con APP_SLUG=$SLUG_ALTERNATIVO la identidad no se resuelve entera: $ALTERNATIVO"

# Y ninguna ruta derivada puede conservar el nombre por defecto.
if grep -q 'algocredito' <<< "$ALTERNATIVO"; then
  fail "con APP_SLUG=$SLUG_ALTERNATIVO queda algo llamado algocredito: $ALTERNATIVO"
fi
info "APP_SLUG alternativo: identidad completa sin restos del nombre por defecto."

printf 'OK: el artefacto viaja limpio, hay una sola fuente por configuración y el slug es dinámico.\n'
