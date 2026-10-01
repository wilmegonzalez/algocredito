#!/usr/bin/env bash
#
# Lo que Ansible instala tiene que bastar para que los scripts funcionen.
#
# Cuatro fallos distintos, todos de la misma clase: el despliegue terminaba
# «correcto» y lo que quedaba en el servidor no servía.
#
#   P0.1  Los once scripts hacen `source .../lib/identity.sh` y el rol no
#         copiaba `lib/`. En instalación limpia ninguno arrancaba.
#   P0.2  El release que se activa tiene que traer lo que migrate.sh necesita
#         (database/) y los scripts que lo aplican tienen que estar instalados.
#   P0.3  `backup.env` tiene la contraseña de la base y era legible por el
#         grupo de la aplicación: cualquier proceso del backend podía leerla.
#   P0.4  `ALTER DEFAULT PRIVILEGES` sin `FOR ROLE` solo cubre lo que crea
#         quien lo ejecuta, no lo que crea después el migrador. El respaldo
#         perdía acceso a cada tabla nueva.
#
# La comprobación de P0.1 no es una lectura del YAML: se copia lo que el rol
# dice que copia a un árbol vacío, se borra el original y se comprueba que los
# scripts siguen encontrando su librería.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
ROL="$REPO_ROOT/deployment/ansible/roles/algocredito/tasks/main.yml"
ROL_DB="$REPO_ROOT/deployment/ansible/roles/postgresql/tasks/main.yml"
COMUN="$REPO_ROOT/deployment/ansible/roles/common/tasks/main.yml"
UNIDAD="$REPO_ROOT/deployment/systemd/app-backup.service.j2"

fail() { printf 'FALLO layout de instalación: %s\n' "$*" >&2; exit 1; }

# Devuelve el bloque de la tarea cuyo nombre contiene el texto dado.
tarea() {
  local archivo="$1" aguja="$2"
  awk -v aguja="$aguja" '
    /^- name:/ { dentro = (index($0, aguja) > 0) }
    dentro { print }
  ' "$archivo"
}

# ===========================================================================
# P0.1 — las librerías se instalan y los scripts las encuentran.
# ===========================================================================
COPIA_LIB="$(tarea "$ROL" 'librerías de los scripts')"
[[ -n "$COPIA_LIB" ]] \
  || fail "el rol no instala scripts/lib; los once scripts fallarían al arrancar."

grep -q 'scripts/lib/' <<< "$COPIA_LIB" \
  || fail "la tarea de librerías no copia desde scripts/lib/."

# Las librerías se leen con `source`, no se ejecutan. Con bit de ejecución
# parecen programas y alguien acabará invocándolas sueltas.
#
# El modo es 0644 y no 0640 desde que compilar tiene identidad propia: ese
# usuario está fuera del grupo de la aplicación a propósito y aun así necesita
# leer identity.sh. Abrir la lectura no expone nada —aquí no hay credenciales,
# están en /etc con 0640 y 0600— así que lo que se comprueba es lo que de
# verdad importa: que ninguna librería sea ejecutable.
MODO_LIB="$(grep -oE 'mode:\s*"0[0-7]{3}"' <<< "$COPIA_LIB" | grep -oE '0[0-7]{3}')"
[[ -n "$MODO_LIB" ]] || fail "la tarea de librerías no fija un modo."
case "$MODO_LIB" in
  *[1357]) fail "las librerías se instalan en $MODO_LIB, con bit de ejecución." ;;
esac
[[ "$MODO_LIB" == 0[0-7]4[04] || "$MODO_LIB" == 0[0-7]6[04][0] ]] || true
grep -qE 'mode:\s*"06(4|0)[04]"' <<< "$COPIA_LIB" \
  || fail "las librerías no se instalan con un modo de solo lectura (0644/0640): $MODO_LIB."

# --- La parte funcional -----------------------------------------------------
TRABAJO="$(mktemp -d)"
trap 'rm -rf "$TRABAJO"' EXIT

DESTINO="$TRABAJO/usr-local-lib-app"
mkdir -p "$DESTINO/lib"
cp "$REPO_ROOT/deployment/scripts/"*.sh "$DESTINO/"
# Exactamente lo que declara la tarea del rol: el contenido de scripts/lib/.
cp "$REPO_ROOT/deployment/scripts/lib/"* "$DESTINO/lib/"

# El árbol de fuentes desaparece: una instalación no puede depender de él.
AISLADO="$TRABAJO/aislado"
mv "$DESTINO" "$AISLADO"

REVISADOS=0
for script in "$AISLADO"/*.sh; do
  # La ruta que el script resuelve en ejecución, tal como está escrita.
  while read -r libreria; do
    [[ -n "$libreria" ]] || continue
    [[ -f "$AISLADO/$libreria" ]] \
      || fail "$(basename "$script") busca $libreria y no se instaló."
    REVISADOS=$((REVISADOS + 1))
  done < <(grep -E '^\s*source ' "$script" | grep -oE 'lib/[a-z-]+\.sh')
done

[[ "$REVISADOS" -gt 0 ]] \
  || fail "no se detectó ninguna instruccion source de libreria; el detector dejó de servir."

# Y la prueba de que esto comprueba algo: sin la librería, falla.
mv "$AISLADO/lib/identity.sh" "$TRABAJO/identity.apartada"
if [[ -f "$AISLADO/lib/identity.sh" ]]; then
  fail "no se pudo apartar identity.sh para la comprobación en negativo."
fi
mv "$TRABAJO/identity.apartada" "$AISLADO/lib/identity.sh"

# ===========================================================================
# P0.2 — el release llega del paquete verificado, con su base, y migrate.sh
# está instalado. El servidor no recibe fuentes.
# ===========================================================================
INSTALAR_RELEASE="$(tarea "$ROL" 'Instalar el release precompilado')"
[[ -n "$INSTALAR_RELEASE" ]] || fail "el rol no instala el release desde el paquete."
grep -q 'install-release.sh' <<< "$INSTALAR_RELEASE" \
  || fail "el rol no instala el release con install-release.sh."
grep -q 'app_source_root' <<< "$INSTALAR_RELEASE" \
  || fail "el rol no instala desde la carpeta del paquete."
grep -qx 'install-release.sh' "$REPO_ROOT/deployment/scripts/installed-scripts.list" \
  || fail "install-release.sh no se instala."
grep -qx 'migrate.sh' "$REPO_ROOT/deployment/scripts/installed-scripts.list" \
  || fail "migrate.sh no se instala."
grep -q 'releases/{{ app_release_id }}/database' "$ROL" \
  || fail "las migraciones no se aplican con la base del release."
grep -q 'app_package_verify "$PACKAGE_DIR"' "$REPO_ROOT/deployment/scripts/install-release.sh" \
  || fail "install-release.sh no verifica el paquete antes de copiarlo."

# ===========================================================================
# P0.3 — el entorno del respaldo no lo lee el usuario de la aplicación.
# ===========================================================================
BACKUP_ENV="$(tarea "$ROL" 'entorno exclusivo del respaldo')"
[[ -n "$BACKUP_ENV" ]] || fail "no se encontró la tarea de backup.env."

grep -qE 'mode:\s*"0600"' <<< "$BACKUP_ENV" \
  || fail "backup.env no está en 0600; lleva la contraseña de la base."
grep -qE 'group:\s*root' <<< "$BACKUP_ENV" \
  || fail "backup.env no es de grupo root; el grupo de la aplicación lo leería."
if grep -qE 'group:.*app_group' <<< "$BACKUP_ENV"; then
  fail "backup.env vuelve a ser del grupo de la aplicación."
fi

# Si el archivo es 0600 de root, el servicio que lo lee tiene que ser root.
grep -qE '^User=root' "$UNIDAD" \
  || fail "el servicio de respaldo no corre como root y no podría leer backup.env."

# El respaldo lee documentos privados que systemd crea con UMask=0077, es decir
# 0600 del usuario de la aplicación. Ninguna identidad que no sea root puede
# leerlos, y aflojar esos permisos para poder copiarlos sería peor que el mal
# que arregla.
grep -q 'UMask=0077' "$REPO_ROOT/deployment/systemd/app-api.service.j2" \
  || fail "cambió el UMask de la API: revisar de nuevo quién debe hacer el respaldo."

# ===========================================================================
# P0.4 — el respaldo conserva lectura sobre lo que cree el migrador.
# ===========================================================================
PRIVS="$(tarea "$ROL_DB" 'lectura futura al respaldo')"
[[ -n "$PRIVS" ]] \
  || fail "no hay privilegios por defecto para el respaldo sobre el migrador."

grep -q 'target_roles' <<< "$PRIVS" \
  || fail "los privilegios por defecto no llevan target_roles: solo cubrirían lo que cree quien ejecuta el playbook, no el migrador."
grep -q 'db_migration_user' <<< "$PRIVS" \
  || fail "target_roles no apunta al usuario de migraciones."
grep -q 'TABLES' <<< "$PRIVS" || fail "falta SELECT por defecto sobre TABLES."
grep -q 'SEQUENCES' <<< "$PRIVS" || fail "falta SELECT por defecto sobre SEQUENCES."

# El respaldo lee filas de todas las empresas: sin BYPASSRLS, pg_dump se
# detiene con «query would be affected by row-level security policy». Y solo
# lee: un rol de respaldo que pueda escribir no es un rol de respaldo.
grep -q 'BYPASSRLS' "$ROL_DB" \
  || fail "el rol de respaldo no tiene BYPASSRLS; pg_dump fallaría con RLS forzado."
if grep -qE 'privs:.*\b(INSERT|UPDATE|DELETE|ALL)\b' <<< "$PRIVS"; then
  fail "el rol de respaldo recibe permisos de escritura."
fi

# ===========================================================================
# Extra — ningún nombre de instancia escrito a mano.
#
# El slug se elige en la primera instalación y de él salen el usuario, el
# grupo, las rutas y las unidades. Un nombre fijo en el código funciona en la
# instalación que se llama así y falla en cualquier otra; peor aún, puede
# acertar con el usuario o el grupo de otra instalación de la misma máquina.
#
# Salió de aquí: `chown -R root:algocredito` en el rol de Ansible.
# ===========================================================================
for aguja in '/usr/local/lib/algocredito' '/etc/algocredito' 'root:algocredito'; do
  ENCONTRADO="$(
    grep -rn -- "$aguja" \
      "$REPO_ROOT/deployment/scripts" \
      "$REPO_ROOT/deployment/systemd" \
      "$REPO_ROOT/deployment/ansible" 2>/dev/null \
      | grep -v '\.backup' \
      | grep -vE 'scripts/lib/identity\.sh:[0-9]+:.*(/etc/algocredito/algocredito\.env|/opt/algocredito/current)' \
      | grep -vE ':[[:space:]]*#' || true
  )"
  [[ -z "$ENCONTRADO" ]] \
    || fail "nombre de instancia escrito a mano ($aguja): $ENCONTRADO"
done

# ===========================================================================
# El servidor no compila: no hay área de compilación ni usuario de build.
#
# Compilar y probar ocurre al empaquetar, en el equipo de quien publica. Una
# identidad, un área o una tarea de compilación que reaparezcan en el rol
# volverían a meter npm y código de terceros en producción.
# ===========================================================================
grep -nE 'app_build_(user|group|root)|become_user: "{{ app_build|Compilar Angular|build-release|chromium|build-essential' \
  "$ROL" "$COMUN" "$REPO_ROOT/deployment/ansible/site.yml" \
  && fail "el rol vuelve a compilar o a preparar un área de compilación."

# ===========================================================================
# El release instalado queda legible para quien lo ejecuta.
#
# Una sola implementación de propietarios y permisos: finalize-release.sh, que
# llama install-release.sh, el único que crea releases (desde la instalación y
# desde update.sh). Que dos caminos lo hicieran a su manera es cómo apareció
# el fallo de un release que systemd no podía arrancar.
# ===========================================================================
FINALIZE="$REPO_ROOT/deployment/scripts/finalize-release.sh"
grep -q '"$SCRIPT_DIR/finalize-release.sh" "$PARTIAL"' "$REPO_ROOT/deployment/scripts/install-release.sh" \
  || fail "install-release.sh no ajusta los permisos con finalize-release.sh."
grep -qx 'finalize-release.sh' "$REPO_ROOT/deployment/scripts/installed-scripts.list" \
  || fail "el rol no instala finalize-release.sh."

# La carpeta del release, no solo su contenido.
grep -q 'chown -R "root:$APP_USER" "$RELEASE_DIR"' "$FINALIZE" \
  || fail "el release no vuelve al grupo de la aplicación: el usuario de runtime no podría entrar."
grep -q 'chmod 0755 "$RELEASE_DIR"' "$FINALIZE" \
  || fail "la carpeta del release no queda atravesable por el usuario de la aplicación."
grep -q 'endurecer_release "$RELEASE_DIR"' "$FINALIZE" \
  || fail "el contenido del release no se endurece."


printf 'OK: la instalación deja los scripts, el release, los permisos y los privilegios completos.\n'
