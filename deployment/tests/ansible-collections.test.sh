#!/usr/bin/env bash
#
# Colecciones Ansible fijadas y compatibles con PostgreSQL 17.
#
# Incidente (Debian 13, PostgreSQL 17.11): «TASK [postgresql : Crear base de
# aplicación] Database query failed: column "daticulocale" does not exist».
# PostgreSQL 17 renombró pg_database.daticulocale a datlocale y
# community.postgresql 3.4.1 lo seguía consultando. Upstream lo corrigió en
# 3.6.0 (issue #729) consultando datlocale cuando el servidor es >= 17.
#
# Tres niveles:
#   1. Contrato, siempre: toda colección con versión exacta, y
#      community.postgresql >= 3.6.0.
#   2. Artefacto, si hay red: se descarga de Galaxy exactamente la versión
#      fijada, se comprueba su SHA-256 y se lee postgresql_db.py: la rama de
#      PostgreSQL >= 17 consulta datlocale y no daticulocale.
#   3. Módulo real, si hay ansible-playbook con psycopg2 e initdb: se crea la
#      base dos veces contra un PostgreSQL local (la segunda pasada es la que
#      fallaba).
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
REQUIREMENTS="$REPO_ROOT/deployment/ansible/requirements.yml"

# Huella del artefacto publicado en Galaxy para la versión fijada. Si se cambia
# la versión, se actualiza aquí a propósito.
PINNED_POSTGRESQL="3.14.3"
PINNED_POSTGRESQL_SHA256="bd1572c33515eb10337e55f76d8600cc742f0d4a87f026abdf9abd311e07de5c"
MIN_POSTGRESQL_COLLECTION="3.6.0"

fail() { printf 'FALLO colecciones Ansible: %s\n' "$*" >&2; exit 1; }
info() { printf '[ansible-collections] %s\n' "$*"; }

# ---------------------------------------------------------------------------
# 1. Contrato de requirements.yml.
# ---------------------------------------------------------------------------
PINS="$(python3 - "$REQUIREMENTS" <<'PY'
import re, sys
text = open(sys.argv[1], encoding='utf-8').read()
entries = re.findall(r'-\s*name:\s*([\w.]+)\s*\n\s*version:\s*"?([^"\n]+)"?', text)
names = re.findall(r'-\s*name:\s*([\w.]+)', text)
if len(entries) != len(names):
    raise SystemExit('hay colecciones sin versión')
for name, version in entries:
    print(f'{name}|{version.strip()}')
PY
)" || fail "requirements.yml tiene colecciones sin versión fijada."
while IFS='|' read -r name version; do
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] \
    || fail "$name no está fijada a una versión exacta: '$version'."
done <<< "$PINS"

POSTGRESQL_PIN="$(awk -F'|' '$1 == "community.postgresql" {print $2}' <<< "$PINS")"
[[ -n "$POSTGRESQL_PIN" ]] || fail "requirements.yml no instala community.postgresql."
[[ "$POSTGRESQL_PIN" == "$PINNED_POSTGRESQL" ]] \
  || fail "community.postgresql fijada a $POSTGRESQL_PIN; esta prueba conoce la huella de $PINNED_POSTGRESQL. Actualiza ambas a la vez."
[[ "$(printf '%s\n%s\n' "$MIN_POSTGRESQL_COLLECTION" "$POSTGRESQL_PIN" | sort -V | head -1)" == "$MIN_POSTGRESQL_COLLECTION" ]] \
  || fail "community.postgresql $POSTGRESQL_PIN no soporta PostgreSQL 17 (mínimo $MIN_POSTGRESQL_COLLECTION)."
info "requirements.yml: versiones exactas; community.postgresql $POSTGRESQL_PIN >= $MIN_POSTGRESQL_COLLECTION."

# ---------------------------------------------------------------------------
# 2. Artefacto publicado.
# ---------------------------------------------------------------------------
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/algocredito-collections.XXXXXX")"
CLUSTER=""
cleanup() {
  [[ -z "$CLUSTER" ]] || pg_ctl -D "$CLUSTER" stop -m immediate >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT INT TERM

ARTIFACT="$WORK_DIR/community-postgresql-$POSTGRESQL_PIN.tar.gz"
URL="https://galaxy.ansible.com/api/v3/plugin/ansible/content/published/collections/artifacts/community-postgresql-$POSTGRESQL_PIN.tar.gz"
if ! command -v curl >/dev/null || ! curl -fsSL --max-time 60 -o "$ARTIFACT" "$URL" 2>/dev/null; then
  info "OMITIDA la inspección del artefacto: Galaxy no está accesible desde esta máquina."
  echo "OK: colecciones fijadas; community.postgresql $POSTGRESQL_PIN >= $MIN_POSTGRESQL_COLLECTION (sin red)."
  exit 0
fi
[[ "$(sha256sum "$ARTIFACT" | cut -d' ' -f1)" == "$PINNED_POSTGRESQL_SHA256" ]] \
  || fail "el artefacto de Galaxy para $POSTGRESQL_PIN no coincide con la huella conocida."
mkdir -p "$WORK_DIR/collection"
tar -xzf "$ARTIFACT" -C "$WORK_DIR/collection"
MODULE="$WORK_DIR/collection/plugins/modules/postgresql_db.py"
[[ -f "$MODULE" ]] || fail "el artefacto no contiene postgresql_db.py."

python3 - "$MODULE" <<'PY' || fail "postgresql_db.py $POSTGRESQL_PIN no es compatible con PostgreSQL 17."
import ast, re, sys
source = open(sys.argv[1], encoding='utf-8').read()
tree = ast.parse(source)
function = next((n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'get_db_info'), None)
if function is None:
    raise SystemExit('no existe get_db_info')

def texts(node):
    return [n.value for n in ast.walk(node) if isinstance(n, ast.Constant) and isinstance(n.value, str)]

def threshold(test):
    # `if server_version >= N:` -> N
    if (isinstance(test, ast.Compare) and isinstance(test.left, ast.Name)
            and test.left.id == 'server_version' and len(test.ops) == 1
            and isinstance(test.ops[0], ast.GtE)
            and isinstance(test.comparators[0], ast.Constant)):
        return test.comparators[0].value
    return None

# La rama que ejecuta un servidor 17: la de mayor umbral que no pase de 170000.
candidates = [(threshold(n.test), n) for n in ast.walk(function)
              if isinstance(n, ast.If) and threshold(n.test) is not None
              and threshold(n.test) <= 170000]
if not candidates:
    raise SystemExit('get_db_info no distingue la versión del servidor')
limit, branch = max(candidates, key=lambda item: item[0])
queries = ' '.join(t for statement in branch.body for t in texts(statement))
if 'daticulocale' in queries:
    raise SystemExit(f'con PostgreSQL 17 se ejecuta la rama >= {limit}, que consulta daticulocale')
if not re.search(r'\bdatlocale\b', queries):
    raise SystemExit(f'con PostgreSQL 17 se ejecuta la rama >= {limit}, que no consulta datlocale')
PY
info "artefacto $POSTGRESQL_PIN: huella correcta; con PostgreSQL >= 17 consulta datlocale, no daticulocale."

# ---------------------------------------------------------------------------
# 3. Módulo real contra PostgreSQL local.
# ---------------------------------------------------------------------------
PYTHON_FOR_ANSIBLE="${ANSIBLE_PYTHON_INTERPRETER:-python3}"
if ! command -v ansible-playbook >/dev/null || ! command -v ansible-galaxy >/dev/null \
   || ! command -v initdb >/dev/null || ! command -v pg_ctl >/dev/null \
   || ! "$PYTHON_FOR_ANSIBLE" -c 'import psycopg2' >/dev/null 2>&1; then
  info "OMITIDA la ejecución real del módulo: falta ansible-playbook, psycopg2 o PostgreSQL local."
  echo "OK: community.postgresql $POSTGRESQL_PIN fijada y compatible con PostgreSQL 17."
  exit 0
fi

COLLECTIONS="$WORK_DIR/installed"
ansible-galaxy collection install -r "$REQUIREMENTS" -p "$COLLECTIONS" </dev/null >/dev/null 2>&1 \
  || fail "ansible-galaxy no pudo instalar requirements.yml."
INSTALLED="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["collection_info"]["version"])' \
  "$COLLECTIONS/ansible_collections/community/postgresql/MANIFEST.json")"
[[ "$INSTALLED" == "$POSTGRESQL_PIN" ]] || fail "ansible-galaxy instaló $INSTALLED, no $POSTGRESQL_PIN."

CLUSTER="$WORK_DIR/pg"
PORT="$((58000 + RANDOM % 900))"
initdb -D "$CLUSTER" -U postgres --auth=trust --no-locale -E UTF8 >/dev/null 2>&1 \
  || fail "no se pudo inicializar el clúster."
pg_ctl -D "$CLUSTER" -w -l "$WORK_DIR/pg.log" \
  -o "-F -p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" \
  start >/dev/null || fail "PostgreSQL no arrancó."
SERVER_VERSION_NUM="$(psql -h 127.0.0.1 -p "$PORT" -U postgres -XAtqc 'SHOW server_version_num')"
SERVER_MAJOR="$((SERVER_VERSION_NUM / 10000))"
(( SERVER_MAJOR >= 17 )) || fail "el PostgreSQL local es $SERVER_MAJOR; la prueba necesita 17 o superior."

cat > "$WORK_DIR/playbook.yml" <<YAML
- hosts: localhost
  connection: local
  gather_facts: false
  tasks:
    - name: Crear base de aplicación
      community.postgresql.postgresql_db:
        name: algocredito
        encoding: UTF8
        state: present
        login_host: 127.0.0.1
        port: $PORT
        login_user: postgres
YAML
for pasada in 1 2; do
  if ! ANSIBLE_COLLECTIONS_PATH="$COLLECTIONS" ANSIBLE_PYTHON_INTERPRETER="$PYTHON_FOR_ANSIBLE" \
      ansible-playbook -i localhost, "$WORK_DIR/playbook.yml" </dev/null > "$WORK_DIR/run-$pasada.log" 2>&1; then
    grep -E 'fatal|msg' "$WORK_DIR/run-$pasada.log" >&2 || true
    fail "postgresql_db falló en la pasada $pasada contra PostgreSQL $SERVER_MAJOR."
  fi
done
grep -q 'daticulocale' "$WORK_DIR/run-2.log" && fail "la segunda pasada mencionó daticulocale."
grep -qE 'changed=0 .*failed=0' "$WORK_DIR/run-2.log" \
  || fail "la segunda pasada no fue idempotente."
info "módulo real: base creada y segunda pasada idempotente contra PostgreSQL $SERVER_MAJOR."

echo "OK: community.postgresql $POSTGRESQL_PIN fijada, íntegra y compatible con PostgreSQL 17."
