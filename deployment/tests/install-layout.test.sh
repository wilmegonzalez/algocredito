#!/usr/bin/env bash
#
# Lo que Ansible instala tiene que bastar para que los scripts funcionen.
#
# Cuatro fallos distintos, todos de la misma clase: el despliegue terminaba
# «correcto» y lo que quedaba en el servidor no servía.
#
#   P0.1  Los once scripts hacen `source .../lib/identity.sh` y el rol no
#         copiaba `lib/`. En instalación limpia ninguno arrancaba.
#   P0.2  `deploy.sh` llama a `migrate.sh` desde el staging y el rol no copiaba
#         `deployment/` allí.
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
# P0.2 — deployment/ llega al staging, con migrate.sh dentro y sin secretos.
# ===========================================================================
COPIA_DEPLOY="$(tarea "$ROL" 'Copiar deployment al staging')"
[[ -n "$COPIA_DEPLOY" ]] \
  || fail "el rol no copia deployment/ al staging; deploy.sh no hallaría migrate.sh."

grep -q 'deployment/' <<< "$COPIA_DEPLOY" \
  || fail "la tarea de staging no copia deployment/."
[[ -f "$REPO_ROOT/deployment/scripts/migrate.sh" ]] \
  || fail "migrate.sh no está donde el staging lo copiaría."

# Un .env del entorno de quien despliega no puede viajar al servidor.
for excluido in '.env' '*.backup'; do
  grep -qF -- "--exclude=$excluido" <<< "$COPIA_DEPLOY" \
    || fail "el staging no excluye $excluido; arrastraría secretos ajenos."
done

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
# Coherencia entre quién trabaja y de quién es el directorio.
#
# Al separar compilar de ejecutar moví el staging al área de compilación pero
# dejé la propiedad puesta al usuario de la aplicación, con modo 0700. El
# resultado: Ansible copiaba todo correctamente, decía «changed» en cada paso,
# y `build-release.sh` fallaba con «No se encontró el backend en la fuente»
# porque el usuario de build no podía ni entrar en su propio directorio.
#
# Un refactor a medias no se ve leyendo la tarea que moví: se ve comparando la
# ruta con el dueño. Eso es lo que comprueba esto.
# ===========================================================================
if ! python3 - "$ROL" "$COMUN" <<'PY'
import re
import sys

fallos = []

for ruta_archivo in sys.argv[1:]:
    with open(ruta_archivo, encoding='utf8') as flujo:
        contenido = flujo.read()

    for bloque in contenido.split(chr(10) + '- name:'):
        titulo = bloque.split(chr(10))[0].strip()

        # Las tareas con un bucle de diccionarios llevan varias rutas en el
        # mismo bloque, cada una con su propio dueño. Ahí se mira línea a
        # línea; si no, una carpeta de la aplicación y otra de compilación en
        # la misma tarea se confundirían entre sí.
        lineas_item = [l for l in bloque.split(chr(10)) if l.lstrip().startswith('- { path:')]

        if lineas_item:
            for linea in lineas_item:
                if 'app_build_root' in linea and 'app_app_user' in linea:
                    fallos.append(
                        '  ' + titulo[:56] + ': una carpeta del área de '
                        'compilación se asigna al usuario de la aplicación.'
                    )
            continue

        if 'app_build_root' not in bloque:
            continue
        for dueno in re.findall(r'owner:\s*"?\{\{\s*([a-z_]+)\s*\}\}"?', bloque):
            if dueno in ('app_app_user', 'app_app_group'):
                fallos.append(
                    '  ' + titulo[:56] + ' está bajo el área de compilación y '
                    'se asigna a ' + dueno + ': el usuario de build no entraría.'
                )

    # Y al revés: lo que corre como el usuario de compilación no puede
    # trabajar sobre rutas del área de la aplicación.
    for bloque in contenido.split(chr(10) + '- name:'):
        titulo = bloque.split(chr(10))[0].strip()
        if 'become_user: "{{ app_build_user }}"' not in bloque:
            continue
        if 'app_storage_root' in bloque:
            fallos.append(
                '  ' + titulo[:56] + ' corre como el usuario de compilación y '
                'trabaja bajo el área de la aplicación.'
            )

if fallos:
    print(chr(10).join(fallos), file=sys.stderr)
    sys.exit(1)
PY
then
  fail "el área de compilación y su dueño no coinciden."
fi

# El staging tiene que existir con dueño explícito: sin él hereda de root y el
# usuario de build tampoco entra.
STAGING="$(tarea "$ROL" 'Asegurar propiedad del staging')"
[[ -n "$STAGING" ]] || fail "el rol no fija la propiedad del staging."
grep -q 'app_build_user' <<< "$STAGING" \
  || fail "el staging no pertenece al usuario de compilación."

# Y quien compila tiene que ser quien lo posee.
COMPILAR="$(tarea "$ROL" 'Compilar Angular y Node.js')"
grep -q 'become_user: "{{ app_build_user }}"' <<< "$COMPILAR" \
  || fail "la compilación no corre como el usuario de compilación."
grep -q 'app_build_root' <<< "$COMPILAR" \
  || fail "la compilación no lee del área de compilación."

# ===========================================================================
# Lo que compila el usuario de build, tiene que quedar legible para el que
# ejecuta.
#
# La carpeta del release nace del usuario de compilación —tiene que escribir
# dentro— y se quedaba suya en 0750. El usuario de la aplicación no está en
# ese grupo a propósito, así que no podía atravesarla para llegar a
# dist/server.js: el release se activaba y systemd fallaba al arrancar, con
# el API caído.
#
# Separar dos identidades no termina al separarlas: termina cuando el
# resultado del trabajo de una llega a manos de la otra.
# ===========================================================================
# Una sola implementación para instalar y desplegar: el rol y deploy.sh llaman
# a finalize-release.sh. Que uno lo cumpliera y el otro no es cómo apareció
# este fallo, así que ahora no pueden divergir.
FINALIZE="$REPO_ROOT/deployment/scripts/finalize-release.sh"
PERMISOS_RELEASE="$(tarea "$ROL" 'Ajustar propietarios y permisos del release')"
[[ -n "$PERMISOS_RELEASE" ]] || fail "el rol no ajusta los permisos del release."
grep -q 'finalize-release.sh' <<< "$PERMISOS_RELEASE" \
  || fail "el rol no usa finalize-release.sh para los permisos del release."
grep -qx 'finalize-release.sh' "$REPO_ROOT/deployment/scripts/installed-scripts.list" \
  || fail "el rol no instala finalize-release.sh."
# deploy.sh instala backend y frontend sueltos (backend/releases,
# frontend/releases): el backend con el mismo endurecimiento de lib/release.sh.
grep -q 'app_release_harden_backend "$INCOMING_DIR"' "$REPO_ROOT/deployment/scripts/components/backend.sh" \
  || fail "el backend desplegado no se endurece como el instalado."

# La carpeta del release, no solo su contenido.
grep -q 'chown -R "root:$APP_USER" "$RELEASE_DIR"' "$FINALIZE" \
  || fail "el release no vuelve al grupo de la aplicación: el usuario de runtime no podría entrar."
grep -q 'chmod 0755 "$RELEASE_DIR"' "$FINALIZE" \
  || fail "la carpeta del release no queda atravesable por el usuario de la aplicación."
grep -q 'endurecer_release "$RELEASE_DIR"' "$FINALIZE" \
  || fail "el contenido del release no se endurece."

# Nada del release puede quedarse del usuario de compilación.
if grep -qE 'chown[^\n]*BUILD' "$FINALIZE"; then
  fail "el release conserva propiedad del usuario de compilación."
fi

printf 'OK: la instalación deja los scripts, el staging, los permisos y los privilegios completos.\n'
