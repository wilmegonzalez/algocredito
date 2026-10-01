#!/usr/bin/env bash
set -Eeuo pipefail

# shellcheck source=lib/identity.sh
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/identity.sh"

SOURCE_ROOT="${1:-}"
RELEASE_DIR="${2:-}"
WORK_DIR=""
# Qué partes del release se compilan aquí. Por defecto las tres, que es lo que
# hace la instalación (rol Ansible). deploy.sh pide solo las que despliega; las
# demás las copia él, como root, desde el release activo —esta identidad no
# puede leerlo, y no debe—. Con un subconjunto no se escribe `.ready`: el
# release no está completo hasta que deploy.sh lo compone y lo valida.
BUILD_COMPONENTS="${BUILD_COMPONENTS:-backend frontend database}"
builds() { [[ " $BUILD_COMPONENTS " == *" $1 "* ]]; }
for component in $BUILD_COMPONENTS; do
  case "$component" in
    backend|frontend|database) ;;
    *) echo "Componente desconocido: $component" >&2; exit 64 ;;
  esac
done

cleanup() {
  local status=$?
  if [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]; then
    rm -rf -- "$WORK_DIR"
  fi
  exit "$status"
}
trap cleanup EXIT INT TERM

[[ -n "$SOURCE_ROOT" && -n "$RELEASE_DIR" ]] || {
  echo "Uso: build-release.sh RUTA_FUENTE RUTA_RELEASE" >&2
  exit 64
}
# ---------------------------------------------------------------------------
# Quién puede compilar, y sobre todo quién no.
#
# `npm ci` ejecuta los scripts de ciclo de vida de cada dependencia. Como root
# eso sería arbitrario; como el usuario de la aplicación era casi tan malo, que
# es lo que había: ese usuario lee el entorno con la credencial de PostgreSQL,
# el secreto JWT y los documentos privados de todos los clientes.
#
# Se comprueba aquí y no solo en quien invoca, porque este script también lo
# lanza el playbook y un descuido en cualquiera de los dos sitios pasaría
# inadvertido hasta que hiciera falta.
# ---------------------------------------------------------------------------
QUIEN_COMPILA="$(id -un)"
[[ "$QUIEN_COMPILA" == "$APP_BUILD_USER" ]] || {
  echo "build-release.sh debe ejecutarse como usuario $APP_BUILD_USER." >&2
  if [[ "$QUIEN_COMPILA" == "$APP_USER" ]]; then
    echo "  Se invocó como $APP_USER, que puede leer el entorno de la" >&2
    echo "  aplicación y los documentos privados. Compilar no necesita nada" >&2
    echo "  de eso: usa la identidad de compilación." >&2
  fi
  exit 77
}
# Y que esa identidad esté de verdad fuera del grupo de la aplicación: crearla
# no basta si alguien la añadió al grupo después.
GRUPOS_DE_QUIEN_COMPILA="$(id -nG "$QUIEN_COMPILA" 2>/dev/null || true)"
if grep -qx "$APP_GROUP" <<< "$(tr ' ' '\n' <<< "$GRUPOS_DE_QUIEN_COMPILA")"; then
  echo "$APP_BUILD_USER pertenece al grupo $APP_GROUP." >&2
  echo "  Eso anula la separación: podría leer el entorno de la aplicación." >&2
  exit 77
fi
! builds backend || [[ -f "$SOURCE_ROOT/backend/package-lock.json" ]] || {
  echo "No se encontró el backend en la fuente." >&2
  exit 66
}
! builds frontend || [[ -f "$SOURCE_ROOT/frontend/package-lock.json" ]] || {
  echo "No se encontró el frontend en la fuente." >&2
  exit 66
}
! builds database || [[ -f "$SOURCE_ROOT/database/algocredito_baseline.json" ]] || {
  echo "No se encontró el baseline PostgreSQL." >&2
  exit 66
}
if [[ -f "$RELEASE_DIR/.ready" ]]; then
  echo "Release ya construido: $(basename "$RELEASE_DIR")"
  exit 0
fi

# ---------------------------------------------------------------------------
# La instalación compila con build-artifact.sh, igual que quien prepara
# artifacts en su máquina y que deploy.sh: una sola implementación de npm ci,
# pruebas, build, comprobaciones de CSS y catálogo de permisos. Aquí solo se
# desempaquetan en la release compuesta que la instalación migra y activa, y
# el backend recibe sus dependencias de producción desde el lock.
# ---------------------------------------------------------------------------
WORK_DIR="$(mktemp -d "$APP_BUILD_DIR/tmp/build.XXXXXX")"
SCRIPTS="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/release.sh
source "$SCRIPTS/lib/release.sh"
# shellcheck source=lib/artifact.sh
source "$SCRIPTS/lib/artifact.sh"
mkdir -p "$RELEASE_DIR" "$WORK_DIR/artifacts"
for component in $BUILD_COMPONENTS; do
  build_log="$(mktemp "$APP_BUILD_DIR/tmp/build-${component}.XXXXXX.log")"
  chmod 0600 "$build_log"
  if ! TMPDIR="$WORK_DIR" "$SCRIPTS/build-artifact.sh" "$component" \
      --source "$SOURCE_ROOT" --output "$WORK_DIR/artifacts" >"$build_log" 2>&1; then
    cat "$build_log" >&2
    echo "Falló la compilación de $component; log conservado en $build_log" >&2
    exit 1
  fi
  artifact="$(tail -1 "$build_log")"
  rm -f -- "$build_log"
  app_artifact_verify "$artifact" "$component" >/dev/null
  rm -rf -- "${RELEASE_DIR:?}/$component"
  app_artifact_extract "$artifact" "$component" "$RELEASE_DIR/$component"
  if [[ "$component" == backend ]]; then
    [[ -r "$RELEASE_DIR/backend/package.json" && -r "$RELEASE_DIR/backend/package-lock.json" ]] || {
      echo "$APP_BUILD_USER no puede leer package.json o package-lock.json." >&2
      exit 77
    }
    app_release_install_backend_dependencies "$RELEASE_DIR/backend" || exit 73
    # El catálogo de permisos viaja con el backend; la release compuesta lo
    # lleva también en su raíz, donde lo buscaba el layout anterior.
    [[ ! -f "$RELEASE_DIR/backend/.permissions.json" ]] \
      || cp -p "$RELEASE_DIR/backend/.permissions.json" "$RELEASE_DIR/.permissions.json"
  fi
done

if builds backend && builds frontend && builds database; then
  touch "$RELEASE_DIR/.ready"
  echo "Release construido: $(basename "$RELEASE_DIR")"
else
  echo "Componentes construidos ($BUILD_COMPONENTS): $(basename "$RELEASE_DIR")"
fi
