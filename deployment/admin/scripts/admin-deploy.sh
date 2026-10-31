#!/usr/bin/env bash
set -Eeuo pipefail
# ---------------------------------------------------------------------------
# AlgoCrédito Admin — instalación, actualización y verificación independientes.
#
#   admin-deploy.sh <orden> [opciones]
#
# Órdenes de solo lectura (seguras en cualquier momento):
#   verify-package --package P    integridad, manifiesto, secretos y procedencia
#   preflight [--package P]       servidor, versiones, schemas, entorno, puerto
#   check-schemas [--package P]   principal 180 y Admin3 (ledger y checksums)
#   check-isolation               conexiones reales permitidas/denegadas y roles
#   verify                        release instalado, permisos, servicio y salud
#   status                        release activo/anterior e historial
#   render-network ...            genera vhost Nginx y tabla nftables (no aplica)
#   check-network --dir D         nginx -t / nft -c y contratos del vhost/tabla
#
# Órdenes con efectos (simulación por omisión; exigen root, --apply y
# --confirm <slug>-admin). Nunca se ejecutan al arrancar la aplicación:
#   provision-db                  roles y base Admin (contraseñas solo en /etc)
#   migrate-db                    schema Admin3 + privilegios + aislamiento CONNECT
#   install --package P           primera instalación completa del panel
#   configure-network             completa/actualiza el acceso privado (sin reinstalar DB)
#   update --package P            actualización independiente del panel
#   rollback                      vuelve al release Admin anterior si es compatible
#   backup                        base Admin, roles, configuración y manifiesto
#   restore-rehearsal --from D    restaura un respaldo en un clúster desechable
#   bootstrap-admin --email E --name N   primer SUPERADMIN (interactivo)
#   recover-admin-mfa --email E    reemplaza TOTP y revoca sesiones (local, interactivo)
#   apply-network --dir D --vpn-validated   instala vhost/tabla validados
#   revert-network --from D       restaura vhost/tabla anteriores
#
# La base principal NO se migra aquí: la actualiza update.sh del paquete público
# (179 exigido por el puente). Este script solo la consulta y aplica el GRANT
# del puente con el migrador público (/etc/<slug>/migration.env).
# ---------------------------------------------------------------------------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/admin-common.sh
source "$SCRIPT_DIR/lib/admin-common.sh"

COMMAND="${1:-}"; [[ $# -gt 0 ]] && shift
PACKAGE="" APPLY=false ADMIN_CONFIRM="" FROM_DIR="" OUT_DIR="" NET_DIR="" EMAIL="" FULL_NAME=""
PUBLIC_ORIGIN="" ALLOWED_CIDRS="" PUBLIC_WEB_URL="" SERVER_NAME="" TLS_CERT="" TLS_KEY=""
ROTATE=false SKIP_PROVISION=false VPN_VALIDATED=false POSTGRES_GUARD=true PRINCIPAL_BACKUP=""
LISTEN_ARGS="" EGRESS_ARGS="" SMTP_HOST=""
CONFIGURE_NETWORK=false DEFER_NETWORK=false CREATE_LOCAL_CERT=false
while (($#)); do
  case "$1" in
    --package) PACKAGE="$2"; shift 2 ;;
    --apply) APPLY=true; shift ;;
    --confirm) ADMIN_CONFIRM="$2"; shift 2 ;;
    --from) FROM_DIR="$2"; shift 2 ;;
    --output) OUT_DIR="$2"; shift 2 ;;
    --dir) NET_DIR="$2"; shift 2 ;;
    --email) EMAIL="$2"; shift 2 ;;
    --name) FULL_NAME="$2"; shift 2 ;;
    --public-origin) PUBLIC_ORIGIN="$2"; shift 2 ;;
    --allowed-cidrs) ALLOWED_CIDRS="$2"; shift 2 ;;
    --public-web-url) PUBLIC_WEB_URL="$2"; shift 2 ;;
    --server-name) SERVER_NAME="$2"; shift 2 ;;
    --tls-cert) TLS_CERT="$2"; shift 2 ;;
    --tls-key) TLS_KEY="$2"; shift 2 ;;
    --listen) LISTEN_ARGS="$LISTEN_ARGS $2"; shift 2 ;;
    --egress) EGRESS_ARGS="$EGRESS_ARGS $2"; shift 2 ;;
    --smtp-host) SMTP_HOST="$2"; shift 2 ;;
    --configure-network) CONFIGURE_NETWORK=true; shift ;;
    --defer-network) DEFER_NETWORK=true; shift ;;
    --create-local-cert) CREATE_LOCAL_CERT=true; shift ;;
    --principal-backup) PRINCIPAL_BACKUP="$2"; shift 2 ;;
    --rotate-passwords) ROTATE=true; shift ;;
    --skip-db-provision) SKIP_PROVISION=true; shift ;;
    --vpn-validated) VPN_VALIDATED=true; shift ;;
    --no-postgres-guard) POSTGRES_GUARD=false; shift ;;
    -h|--help) sed -n '3,33p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) admin_fail "Opción desconocida: $1" 64 ;;
  esac
done
export ADMIN_CONFIRM

WORK=""
cleanup() { local status=$?; [[ -n "$WORK" && -d "$WORK" ]] && rm -rf -- "$WORK"; exit "$status"; }
trap cleanup EXIT INT TERM
WORK="$(mktemp -d "${TMPDIR:-/tmp}/$ADMIN_NAME-deploy.XXXXXX")"; chmod 0700 "$WORK"

# Resultados de comprobación ---------------------------------------------------
CHECK_FAILS=0 CHECK_WARNS=0
check() { # check STATUS NOMBRE DETALLE
  printf '  %-4s %-34s %s\n' "$1" "$2" "${3:-}"
  case "$1" in FAIL) CHECK_FAILS=$((CHECK_FAILS + 1)) ;; WARN) CHECK_WARNS=$((CHECK_WARNS + 1)) ;; esac
  return 0
}

# Conexiones: la contraseña nunca va en argv (ps), viaja por PGPASSWORD -------------
psql_url() { # psql_url URL [args...]
  local url="$1"; shift
  local user host port db password
  user="$(admin_url_part "$url" user)"; host="$(admin_url_part "$url" host)"
  port="$(admin_url_part "$url" port)"; db="$(admin_url_part "$url" dbname)"
  password="$(admin_url_part "$url" password)"
  PGPASSWORD="$password" PGCONNECT_TIMEOUT=5 psql -h "$host" -p "$port" -U "$user" -d "$db" \
    -X -v ON_ERROR_STOP=1 -P pager=off "$@"
}
url_with_db() { python3 -c 'import sys,urllib.parse as u;p=u.urlsplit(sys.argv[1]);print(u.urlunsplit(p._replace(path="/"+sys.argv[2])))' "$1" "$2"; }

PUBLIC_ENV_FILE="${ADMIN_PUBLIC_ENV_FILE:-$APP_ENV_FILE}"
PUBLIC_MIGRATION_ENV="${ADMIN_PUBLIC_MIGRATION_ENV:-$APP_MIGRATION_ENV_FILE}"
principal_migration_url() {
  [[ -n "${ADMIN_PRINCIPAL_MIGRATION_URL:-}" ]] && { printf '%s' "$ADMIN_PRINCIPAL_MIGRATION_URL"; return; }
  admin_env_value "$PUBLIC_MIGRATION_ENV" MIGRATION_DATABASE_URL
}
public_runtime_url() {
  [[ -n "${ADMIN_PUBLIC_DATABASE_URL:-}" ]] && { printf '%s' "$ADMIN_PUBLIC_DATABASE_URL"; return; }
  admin_env_value "$PUBLIC_ENV_FILE" DATABASE_URL
}
public_runtime_role() {
  local url; url="$(public_runtime_url)"
  if [[ -n "$url" ]]; then admin_url_part "$url" user; else printf '%s' "$APP_DB_APP_ROLE"; fi
}
principal_db_name() {
  local url; url="$(principal_migration_url)"
  if [[ -n "$url" ]]; then admin_url_part "$url" dbname; else printf '%s' "$APP_DB_NAME"; fi
}
admin_owner_url() { admin_env_value "$ADMIN_DB_ENV_FILE" ADMIN_OWNER_DATABASE_URL; }
admin_runtime_url() { admin_env_value "$ADMIN_ENV_FILE" ADMIN_DATABASE_URL; }
admin_integration_url() { admin_env_value "$ADMIN_ENV_FILE" ADMIN_INTEGRATION_DATABASE_URL; }

# Escribe/actualiza KEY=VALUE de forma atómica, conservando modo y dueño.
env_set() { # env_set FILE KEY VALUE
  python3 - "$1" "$2" "$3" <<'PY'
import os, sys, tempfile
path, key, value = sys.argv[1:4]
lines = open(path, encoding="utf-8").read().splitlines() if os.path.exists(path) else []
out, done = [], False
for line in lines:
    if line.split("=", 1)[0].strip() == key and not line.lstrip().startswith("#"):
        if not done:
            out.append(f"{key}={value}"); done = True
        continue
    out.append(line)
if not done:
    out.append(f"{key}={value}")
directory = os.path.dirname(path) or "."
mode = os.stat(path).st_mode & 0o777 if os.path.exists(path) else 0o600
fd, temporary = tempfile.mkstemp(dir=directory, prefix=".env.")
with os.fdopen(fd, "w", encoding="utf-8") as stream:
    stream.write("\n".join(out) + "\n")
os.chmod(temporary, mode)
if os.path.exists(path):
    st = os.stat(path)
    try:
        os.chown(temporary, st.st_uid, st.st_gid)
    except PermissionError:
        pass
os.replace(temporary, path)
PY
}
role_url() { # role_url ROLE PASSWORD DB  -> postgresql://role:pw@host:port/db (pw codificada)
  python3 - "$1" "$2" "$ADMIN_DB_HOST" "$ADMIN_DB_PORT" "$3" <<'PY'
import sys, urllib.parse
role, password, host, port, database = sys.argv[1:6]
quote = lambda value: urllib.parse.quote(value, safe="")
print("postgresql://%s:%s@%s:%s/%s" % (quote(role), quote(password), host, port, database))
PY
}
new_password() { python3 -c 'import secrets;print(secrets.token_urlsafe(32))'; }

# Paquete --------------------------------------------------------------------
# Deja en PKG la carpeta del paquete (extraída en WORK si es .tar.gz) ya verificada.
PKG=""
load_package() {
  local source="${1:-$PACKAGE}"
  [[ -n "$source" ]] || admin_fail "Indica --package <carpeta o .tar.gz>." 64
  if [[ -f "$source" ]]; then
    [[ -f "$source.sha256" ]] || admin_fail "Falta el checksum externo $source.sha256."
    PKG="$(python3 - "$source" "$(mktemp -d "$WORK/package.XXXXXX")/x" <<'PY'
import hashlib, os, re, sys, tarfile
archive, destination = sys.argv[1], sys.argv[2]
line = open(archive + ".sha256", encoding="ascii").read().strip()
match = re.fullmatch(r"([0-9a-f]{64})  (.+)", line)
if not match or match.group(2) != os.path.basename(archive):
    raise SystemExit("Checksum externo con formato o nombre inesperado.")
digest = hashlib.sha256(open(archive, "rb").read()).hexdigest()
if digest != match.group(1):
    raise SystemExit("El archivo no coincide con su checksum externo.")
with tarfile.open(archive, "r:gz") as tar:
    members = tar.getmembers()
    tops, total = set(), 0
    for member in members:
        parts = member.name.rstrip("/").split("/")
        if member.name.startswith("/") or any(p in ("", ".", "..") for p in parts) or not (member.isfile() or member.isdir()):
            raise SystemExit(f"Entrada insegura: {member.name}")
        tops.add(parts[0]); total += member.size
    if len(tops) != 1 or total > 2 * 1024**3:
        raise SystemExit("Paquete con varias raíces o demasiado grande.")
    top = tops.pop()
    if not re.fullmatch(r"[a-z][a-z0-9]{1,30}-admin-\d+\.\d+\.\d+(?:-admin-[0-9a-f]{12})?", top):
        raise SystemExit(f"Carpeta raíz inesperada: {top}")
    os.makedirs(destination, mode=0o700)
    try:
        tar.extractall(destination, filter="data")
    except TypeError:  # Python sin filtros de tarfile: los miembros ya se validaron arriba
        tar.extractall(destination)
print(os.path.join(destination, top))
PY
)" || admin_fail "Paquete rechazado."
  elif [[ -d "$source" ]]; then
    PKG="$(cd -- "$source" && pwd)"
  else
    admin_fail "No existe el paquete $source."
  fi
  verify_package_dir "$PKG" || admin_fail "El paquete no supera la verificación."
}

verify_package_dir() {
  local accept_dirty=0
  if admin_selftest && [[ "${ADMIN_DEPLOY_ACCEPT_DIRTY_PACKAGE:-0}" == 1 ]];then accept_dirty=1;fi
  python3 - "$1" "$accept_dirty" <<'PY'
import hashlib, json, os, re, sys
package, accept_dirty = sys.argv[1], sys.argv[2] == "1"
def fail(message):
    print(f"  FAIL paquete: {message}", file=sys.stderr); sys.exit(1)
try:
    release = json.load(open(os.path.join(package, "ADMIN-RELEASE.json"), encoding="utf-8"))
    sums = open(os.path.join(package, "SHA256SUMS"), "rb").read()
except OSError as error:
    fail(f"falta ADMIN-RELEASE.json o SHA256SUMS ({error.strerror})")
if release.get("format") != 1 or release.get("kind") != "algocredito-admin":
    fail("formato o tipo de paquete desconocido")
sha = hashlib.sha256(sums).hexdigest()
if release.get("contentSha256") != sha or not str(release.get("releaseId", "")).endswith(sha[:12]):
    fail("releaseId/contentSha256 no corresponden a SHA256SUMS")
expected = {}
for line in sums.decode("utf-8").splitlines():
    match = re.fullmatch(r"([0-9a-f]{64})  (.+)", line)
    if not match:
        fail("línea inválida en SHA256SUMS")
    expected[match.group(2)] = match.group(1)
present = set()
for directory, _, files in os.walk(package):
    for name in files:
        path = os.path.join(directory, name)
        rel = os.path.relpath(path, package)
        if os.path.islink(path):
            fail(f"enlace simbólico {rel}")
        if rel in ("ADMIN-RELEASE.json", "SHA256SUMS", ".ready"):
            continue
        present.add(rel)
missing, extra = set(expected) - present, present - set(expected)
if missing or extra:
    fail(f"archivos que faltan {sorted(missing)[:3]} o sobran {sorted(extra)[:3]}")
for rel, digest in expected.items():
    h = hashlib.sha256()
    with open(os.path.join(package, rel), "rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            h.update(block)
    if h.hexdigest() != digest:
        fail(f"archivo alterado {rel}")
for name in present:
    base = os.path.basename(name)
    if re.search(r"(^\.env($|\.)|\.pem$|\.key$|\.backup$|\.dump$)", base) and not base.endswith(".example"):
        fail(f"archivo prohibido en el paquete: {name}")
if release.get("containsSecrets") is not False:
    fail("el manifiesto no declara ausencia de secretos")
if release.get("gitDirty") is not False and not accept_dirty:
    fail("paquete construido desde un árbol con cambios sin commit (solo válido en ensayos desechables)")
print(f"  PASS paquete {release['releaseId']}: {len(expected)} archivos íntegros, Admin schema{release['adminSchemaVersion']}, "
      f"principal {release['requiredPrincipalSchema']['minimum']}–{release['requiredPrincipalSchema']['maximum']}, gitDirty={release['gitDirty']}")
PY
}

# Schemas ---------------------------------------------------------------------
principal_schema() { # imprime max(version) o vacío
  local url; url="$(principal_migration_url)"
  [[ -n "$url" ]] || return 0
  psql_url "$url" -Atqc 'SELECT max(version) FROM schema_migrations' 2>/dev/null || true
}
admin_schema() {
  local url; url="$(admin_owner_url)"
  [[ -n "$url" ]] || url="$(admin_runtime_url)"
  [[ -n "$url" ]] || return 0
  psql_url "$url" -Atqc "SELECT coalesce(max(version),0)||' '||coalesce((SELECT checksum FROM admin_schema_migrations WHERE version=1),'') FROM admin_schema_migrations" 2>/dev/null || true
}

check_schemas() {
  local schema pending admin package_schema="" package_checksum=""
  schema="$(principal_schema)"
  if [[ -z "$schema" ]]; then
    check FAIL "principal: schema" "sin conexión del migrador público (/etc/$APP_SLUG/migration.env)"
  elif [[ "$schema" == "$ADMIN_REQUIRED_PRINCIPAL_SCHEMA" ]]; then
    check PASS "principal: schema" "$schema (exigido $ADMIN_REQUIRED_PRINCIPAL_SCHEMA)"
    pending="$(psql_url "$(principal_migration_url)" -Atqc "SELECT to_regclass('public.platform_admin_users') IS NULL AND to_regclass('public.admin_integration_receipts') IS NOT NULL" 2>/dev/null || true)"
    [[ "$pending" == t ]] && check PASS "principal: estructura puente" "puente presente; sin tablas del panel 178" \
      || check FAIL "principal: estructura puente" "tablas del puente ausentes o panel 178 presente"
  else
    check FAIL "principal: schema" "$schema; el panel exige $ADMIN_REQUIRED_PRINCIPAL_SCHEMA. Actualiza primero el paquete público (update.sh)."
  fi
  if [[ -n "$PKG" ]]; then
    package_schema="$(admin_json_field "$PKG/ADMIN-RELEASE.json" adminSchemaVersion)"
    package_checksum="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["files"]["001_independent_admin_database.sql"])' "$PKG/database-admin/manifest.json")"
  fi
  admin="$(admin_schema)"
  if [[ -z "$admin" ]]; then
    check INFO "admin: schema" "base $ADMIN_DB_NAME sin credenciales o aún no provisionada"
  else
    local version="${admin%% *}" checksum="${admin#* }"
    local expected="${package_schema:-$ADMIN_SCHEMA_TARGET}"
    if [[ "$version" == "$expected" ]]; then check PASS "admin: schema" "$version";
    elif [[ "$version" =~ ^[0-9]+$ && "$version" -lt "$expected" && ( "$COMMAND" == update || "$COMMAND" == migrate-db ) ]]; then check INFO "admin: schema" "$version; se actualizará a $expected";
    else check FAIL "admin: schema" "$version (se espera $expected)"; fi
    if [[ -n "$package_checksum" ]]; then
      [[ "$checksum" == "$package_checksum" ]] && check PASS "admin: checksum ledger" "coincide con el paquete" \
        || check FAIL "admin: checksum ledger" "difiere del paquete: no se reescribe un ledger registrado"
    fi
    if [[ "$version" =~ ^[0-9]+$ && "$version" -ge 2 && -n "$PKG" ]]; then
      local n recorded file_expected
      for ((n=2;n<=version;n++)); do
        recorded="$(psql_url "$(admin_owner_url)" -Atqc "SELECT checksum FROM admin_schema_migrations WHERE version=$n" 2>/dev/null || true)"
        file_expected="$(python3 -c 'import json,sys;f=json.load(open(sys.argv[1]))["files"];print(next((v for k,v in f.items() if k.startswith("%03d_"%int(sys.argv[2])) and not k.endswith(("_preflight.sql","_verify.sql"))),""))' "$PKG/database-admin/manifest.json" "$n")"
        [[ -n "$file_expected" && "$recorded" == "$file_expected" ]] && check PASS "admin: checksum migración $n" "coincide con el paquete" \
          || check FAIL "admin: checksum migración $n" "no coincide con el paquete"
      done
    fi
    if [[ -n "$package_schema" && "$package_schema" -lt "$version" ]]; then
      check FAIL "admin: compatibilidad" "el paquete (schema$package_schema) es anterior a la base (schema$version)"
    fi
  fi
}

# Preflight -------------------------------------------------------------------
env_problems() { # imprime problemas del entorno Admin (vacío si está bien)
  python3 - "$1" "$(admin_selftest && echo 1 || echo 0)" <<'PY'
import ipaddress, os, stat, sys, urllib.parse
path, selftest = sys.argv[1], sys.argv[2] == "1"
env = {}
for line in open(path, encoding="utf-8"):
    line = line.strip()
    if line and not line.startswith("#") and "=" in line:
        k, v = line.split("=", 1); env[k.strip()] = v.strip().strip("'\"")
problems = []
for forbidden in ("JWT_SECRET", "JWT_SECRET_PREVIOUS", "MFA_ENCRYPTION_KEY", "MFA_ENCRYPTION_KEY_PREVIOUS",
                  "REFRESH_TOKEN_PEPPER", "REFRESH_TOKEN_PEPPER_PREVIOUS", "ALGOBACK_BILLING_API_KEY", "ALGOBACK_BILLING_HMAC_SECRET", "INTERNAL_PLATFORM_CURRENT_SECRET", "INTERNAL_PLATFORM_PREVIOUS_SECRET", "DATABASE_URL", "REGULATORY_DATABASE_URL", "MIGRATION_DATABASE_URL", "ADMIN_MIGRATION_DATABASE_URL"):
    if env.get(forbidden):
        problems.append(f"{forbidden} pertenece al API público")
for required in ("ADMIN_DATABASE_URL", "ADMIN_INTEGRATION_DATABASE_URL", "ADMIN_MFA_ENCRYPTION_KEY",
                 "ADMIN_ALLOWED_CIDRS", "ADMIN_PUBLIC_ORIGIN", "ADMIN_PUBLIC_WEB_URL"):
    if not env.get(required):
        problems.append(f"falta {required}")
if any("CAMBIAR" in v for v in env.values()):
    problems.append("quedan valores CAMBIAR de la plantilla")
if env.get("NODE_ENV") != "production" or env.get("ADMIN_DEPLOYMENT_MODE") != "private":
    problems.append("NODE_ENV=production y ADMIN_DEPLOYMENT_MODE=private son obligatorios")
if env.get("ADMIN_BIND_HOST", "127.0.0.1") not in ("127.0.0.1", "::1"):
    problems.append("ADMIN_BIND_HOST debe ser loopback")
if env.get("ADMIN_TRUSTED_PROXY", "127.0.0.1") not in ("127.0.0.1", "::1"):
    problems.append("ADMIN_TRUSTED_PROXY debe ser el Nginx local")
if not env.get("ADMIN_PUBLIC_ORIGIN", "").startswith("https://"):
    problems.append("ADMIN_PUBLIC_ORIGIN debe ser HTTPS")
for cidr in env.get("ADMIN_ALLOWED_CIDRS", "").replace(",", " ").split():
    try:
        net = ipaddress.ip_network(cidr, strict=True)
        if net.prefixlen == 0:
            problems.append(f"red universal {cidr}")
        elif net.is_global:
            problems.append(f"{cidr} es una red pública: el panel solo admite redes privadas (VPN)")
    except ValueError:
        problems.append(f"CIDR inválido {cidr}")
own, bridge = env.get("ADMIN_DATABASE_URL", ""), env.get("ADMIN_INTEGRATION_DATABASE_URL", "")
if own and bridge:
    a, b = urllib.parse.urlsplit(own), urllib.parse.urlsplit(bridge)
    if a.path == b.path or a.username == b.username:
        problems.append("ADMIN_DATABASE_URL y ADMIN_INTEGRATION_DATABASE_URL deben usar base y rol distintos")
if env.get("PLATFORM_MAIL_MODE") == "spool":
    problems.append("PLATFORM_MAIL_MODE=spool no está permitido en producción")
if not selftest:
    st = os.stat(path)
    if st.st_mode & 0o027 or st.st_uid != 0:
        problems.append(f"permisos {oct(st.st_mode & 0o777)} dueño uid {st.st_uid}: se espera 0640 root:<grupo admin>")
for p in problems:
    print(p)
PY
}

preflight() {
  echo "Preflight $ADMIN_NAME (solo lectura)"
  local node_major pg_client release_node
  if [[ -n "$PACKAGE" ]]; then [[ -n "$PKG" ]] || load_package; check PASS "paquete" "$(admin_json_field "$PKG/ADMIN-RELEASE.json" releaseId)"; fi
  if admin_selftest; then check INFO "sistema" "modo de prueba (APP_DEPLOY_SELFTEST=1): sin root/Debian/systemd"
  else
    [[ -r /etc/debian_version ]] && check PASS "sistema" "Debian $(cat /etc/debian_version)" || check FAIL "sistema" "no es Debian"
    command -v systemctl >/dev/null && check PASS "systemd" "presente" || check FAIL "systemd" "ausente"
    command -v runuser >/dev/null && check PASS "runuser" "presente" || check FAIL "runuser" "ausente"
  fi
  node_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || true)"
  if [[ -n "$PKG" ]]; then
    release_node="$(admin_json_field "$PKG/ADMIN-RELEASE.json" nodeMajor)"
    [[ "$node_major" == "$release_node" ]] && check PASS "node" "$node_major (paquete $release_node)" \
      || check FAIL "node" "${node_major:-ausente}; el paquete se construyó con Node $release_node"
  else
    [[ -n "$node_major" ]] && check INFO "node" "$node_major" || check FAIL "node" "ausente"
  fi
  pg_client="$(psql --version 2>/dev/null | sed -nE 's/.* ([0-9]+)(\.[0-9]+)*.*/\1/p' | head -1)"
  [[ "$pg_client" == 17 ]] && check PASS "psql" "17" || check FAIL "psql" "${pg_client:-ausente}; se exige PostgreSQL 17"
  python3 -c 'import jinja2' 2>/dev/null && check PASS "python3-jinja2" "presente" || check FAIL "python3-jinja2" "ausente (plantillas systemd/Nginx)"
  command -v nginx >/dev/null && check PASS "nginx" "presente" || check WARN "nginx" "ausente: necesario para el vhost privado"
  command -v nft >/dev/null && check PASS "nftables" "presente" || check WARN "nftables" "ausente: el filtro privado no puede validarse"
  check_schemas
  # Roles de la base principal que hoy dependen del CONNECT de PUBLIC y lo perderían.
  local principal; principal="$(principal_migration_url)"
  if [[ -n "$principal" ]]; then
    local losing
    losing="$(psql_url "$principal" -Atqc "SELECT string_agg(rolname,',' ORDER BY rolname) FROM pg_roles r WHERE rolcanlogin AND NOT rolsuper
      AND rolname NOT IN ('$(public_runtime_role)','$ADMIN_DB_INTEGRATION','$ADMIN_DB_OWNER','$ADMIN_DB_RUNTIME') AND rolname !~ '^pg_'
      AND NOT pg_has_role(rolname,(SELECT datdba FROM pg_database WHERE datname=current_database()),'MEMBER')
      AND NOT EXISTS(SELECT 1 FROM pg_database d, aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a
                     WHERE d.datname=current_database() AND a.grantee=r.oid AND a.privilege_type='CONNECT')" 2>/dev/null || true)"
    [[ -z "$losing" ]] && check PASS "principal: CONNECT explícitos" "ningún rol depende de PUBLIC" \
      || check WARN "principal: CONNECT de PUBLIC" "perderían CONNECT: $losing (migrate-db concede CONNECT explícito a ${APP_SLUG}_backup si existe)"
  fi
  if [[ -f "$ADMIN_ENV_FILE" ]]; then
    local problems; problems="$(env_problems "$ADMIN_ENV_FILE")"
    if [[ -z "$(printf '%s\n' "$problems" | grep -v '^WARN:' | grep -v '^$' || true)" ]]; then check PASS "entorno Admin" "$ADMIN_ENV_FILE"
    else check FAIL "entorno Admin" "$(printf '%s' "$problems" | grep -v '^WARN:' | tr '\n' ';')"; fi
    local warning
    while IFS= read -r warning; do [[ -n "$warning" ]] && check WARN "entorno Admin" "$warning"; done <<< "$(printf '%s\n' "$problems" | grep '^WARN:' | sed 's/^WARN://' || true)"
  else
    check INFO "entorno Admin" "no existe aún ($ADMIN_ENV_FILE): lo crea install"
  fi
  if ! admin_selftest; then
    if id -u "$ADMIN_USER" >/dev/null 2>&1; then
      if id -nG "$ADMIN_USER" | tr ' ' '\n' | grep -qx "$APP_GROUP"; then check FAIL "usuario Linux" "$ADMIN_USER pertenece al grupo público $APP_GROUP"
      else check PASS "usuario Linux" "$ADMIN_USER sin grupo público"; fi
    else check INFO "usuario Linux" "$ADMIN_USER no existe aún"; fi
  fi
  if python3 -c 'import socket,sys;s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(("127.0.0.1",int(sys.argv[1])))' "$ADMIN_API_PORT" 2>/dev/null; then
    check PASS "puerto $ADMIN_API_PORT" "libre en loopback"
  elif ! admin_selftest && systemctl is-active --quiet "$ADMIN_UNIT" 2>/dev/null; then
    check PASS "puerto $ADMIN_API_PORT" "en uso por $ADMIN_UNIT"
  else
    check WARN "puerto $ADMIN_API_PORT" "ocupado por otro proceso"
  fi
  local free_kb probe="$ADMIN_OPT_DIR"
  while [[ ! -d "$probe" && "$probe" != / ]]; do probe="$(dirname "$probe")"; done
  free_kb="$(df -Pk "$probe" 2>/dev/null | awk 'NR==2{print $4}' || true)"
  [[ -n "$free_kb" && "$free_kb" -gt 1048576 ]] && check PASS "espacio" "$((free_kb / 1024)) MiB libres" || check WARN "espacio" "menos de 1 GiB libre"
  echo "Resultado: $CHECK_FAILS FAIL, $CHECK_WARNS WARN"
  [[ "$CHECK_FAILS" -eq 0 ]]
}

# Base de datos ---------------------------------------------------------------
provision_db() {
  echo "Provisión de la base Admin ($ADMIN_DB_NAME) y sus roles"
  echo "  dueño $ADMIN_DB_OWNER · runtime $ADMIN_DB_RUNTIME · puente $ADMIN_DB_INTEGRATION (LOGIN, NOINHERIT, sin elevación)"
  if [[ "$APPLY" != true ]]; then echo "  Simulación: nada cambió (añade --apply --confirm $ADMIN_NAME)."; return 0; fi
  admin_require_root; admin_require_confirmation
  install -d -m 0750 "$ADMIN_ETC_DIR"; admin_chown "root:$ADMIN_GROUP" "$ADMIN_ETC_DIR"
  [[ -f "$ADMIN_DB_ENV_FILE" ]] || { install -m 0600 /dev/null "$ADMIN_DB_ENV_FILE"; }
  [[ -f "$ADMIN_ENV_FILE" ]] || admin_fail "Falta $ADMIN_ENV_FILE: créalo con install o desde admin.env.example."
  local principal_db; principal_db="$(principal_db_name)"
  local role key db password current
  for spec in "$ADMIN_DB_OWNER|ADMIN_OWNER_DATABASE_URL|$ADMIN_DB_NAME|$ADMIN_DB_ENV_FILE" \
              "$ADMIN_DB_RUNTIME|ADMIN_DATABASE_URL|$ADMIN_DB_NAME|$ADMIN_ENV_FILE" \
              "$ADMIN_DB_INTEGRATION|ADMIN_INTEGRATION_DATABASE_URL|$principal_db|$ADMIN_ENV_FILE"; do
    IFS='|' read -r role key db file <<< "$spec"
    current="$(admin_env_value "$file" "$key")"
    exists="$(admin_superuser_psql postgres -Atqc "SELECT 1 FROM pg_roles WHERE rolname='$role'")"
    password=""
    if [[ "$exists" != 1 || "$ROTATE" == true || -z "$current" || "$current" == *CAMBIAR* ]]; then password="$(new_password)"; fi
    python3 - "$role" "$password" "$exists" <<'PY' | admin_superuser_psql postgres -q >/dev/null
import sys
role, password, exists = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
ident = '"' + role.replace('"', '""') + '"'
attrs = "LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION NOINHERIT CONNECTION LIMIT 20"
literal = "'" + password.replace("'", "''") + "'"
if not exists:
    print(f"CREATE ROLE {ident} {attrs} PASSWORD {literal};")
else:
    print(f"ALTER ROLE {ident} {attrs};")
    if password:
        print(f"ALTER ROLE {ident} PASSWORD {literal};")
PY
    if [[ -n "$password" ]]; then
      local url; url="$(role_url "$role" "$password" "$db")"; [[ "$url" == postgresql://* ]] || admin_fail "No se pudo componer la URL de $role."
      env_set "$file" "$key" "$url"; echo "  rol $role: credencial nueva guardada en $(basename "$file")"
    else echo "  rol $role: existente, atributos reafirmados, credencial conservada"; fi
  done
  if [[ "$(admin_superuser_psql postgres -Atqc "SELECT 1 FROM pg_database WHERE datname='$ADMIN_DB_NAME'")" != 1 ]]; then
    admin_superuser_psql postgres -qc "CREATE DATABASE \"$ADMIN_DB_NAME\" OWNER \"$ADMIN_DB_OWNER\" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'" >/dev/null
    echo "  base $ADMIN_DB_NAME creada (dueño $ADMIN_DB_OWNER, UTF8, C)"
  else
    owner="$(admin_superuser_psql postgres -Atqc "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname='$ADMIN_DB_NAME'")"
    [[ "$owner" == "$ADMIN_DB_OWNER" ]] || admin_fail "La base $ADMIN_DB_NAME existe con dueño $owner; no se adopta."
    echo "  base $ADMIN_DB_NAME existente (dueño correcto)"
  fi
  chmod 0600 "$ADMIN_DB_ENV_FILE"; admin_chown root:root "$ADMIN_DB_ENV_FILE"
  chmod 0640 "$ADMIN_ENV_FILE"; admin_chown "root:$ADMIN_GROUP" "$ADMIN_ENV_FILE"
}

migrate_db() {
  local source="${1:-}" principal_url principal_db app_role
  [[ -n "$source" ]] || { [[ -n "$PKG" ]] && source="$PKG"; }
  [[ -n "$source" ]] || source="$(admin_current_release)"
  [[ -n "$source" ]] || admin_fail "Sin paquete ni release instalado del que tomar el schema Admin."
  principal_url="$(principal_migration_url)"; principal_db="$(principal_db_name)"; app_role="$(public_runtime_role)"
  echo "Schema Admin1, privilegios y aislamiento ($ADMIN_DB_NAME ↔ $principal_db)"
  echo "  runtime público $app_role · runtime Admin $ADMIN_DB_RUNTIME · puente $ADMIN_DB_INTEGRATION"
  if [[ "$APPLY" != true ]]; then echo "  Simulación: nada cambió (añade --apply --confirm $ADMIN_NAME)."; return 0; fi
  admin_require_root; admin_require_confirmation
  [[ -n "$principal_url" ]] || admin_fail "Sin MIGRATION_DATABASE_URL de la base principal."
  [[ "$(principal_schema)" == "$ADMIN_REQUIRED_PRINCIPAL_SCHEMA" ]] || admin_fail "La base principal no está en $ADMIN_REQUIRED_PRINCIPAL_SCHEMA; actualiza primero el paquete público."
  local owner_url; owner_url="$(admin_owner_url)"; [[ -n "$owner_url" ]] || admin_fail "Falta ADMIN_OWNER_DATABASE_URL (provision-db)."
  local password; password="$(admin_url_part "$owner_url" password)"
  PGPASSWORD="$password" ADMIN_SQL_DIR="$source/database-admin" \
    ADMIN_MIGRATION_DATABASE_URL="postgresql://$(admin_url_part "$owner_url" user)@$(admin_url_part "$owner_url" host):$(admin_url_part "$owner_url" port)/$ADMIN_DB_NAME" \
    bash "$source/deployment/admin/scripts/migrate-admin.sh"
  psql_url "$owner_url" -q -v admin_role="$ADMIN_DB_RUNTIME" -v app_role="$app_role" \
    -f "$source/deployment/scripts/lib/admin-privileges.sql" >/dev/null
  echo "  admin-privileges.sql aplicado (runtime $ADMIN_DB_RUNTIME)"
  psql_url "$principal_url" -q -v integration_role="$ADMIN_DB_INTEGRATION" -v admin_role="$ADMIN_DB_RUNTIME" -v app_role="$app_role" \
    -f "$source/deployment/scripts/lib/admin-integration-privileges.sql" >/dev/null
  echo "  admin-integration-privileges.sql aplicado en $principal_db (puente limitado)"
  # Root abre el SQL: postgres no puede atravesar el temporal0700 del paquete.
  admin_superuser_psql postgres -q -v main_database="$principal_db" -v admin_database="$ADMIN_DB_NAME" \
    -v app_role="$app_role" -v admin_role="$ADMIN_DB_RUNTIME" -v integration_role="$ADMIN_DB_INTEGRATION" \
    < "$source/deployment/admin/scripts/database-connect-isolation.sql" >/dev/null
  # El migrador/dueño conserva CONNECT por ser dueño; el rol de respaldo público lo recibe explícito.
  if [[ "$(admin_superuser_psql postgres -Atqc "SELECT 1 FROM pg_roles WHERE rolname='${APP_SLUG}_backup'")" == 1 ]]; then
    admin_superuser_psql postgres -qc "GRANT CONNECT ON DATABASE \"$principal_db\" TO \"${APP_SLUG}_backup\"" >/dev/null
  fi
  echo "  aislamiento CONNECT/TEMP aplicado (PUBLIC sin CONNECT en ambas bases)"
}

# Releases --------------------------------------------------------------------
install_release_files() { # copia PKG a releases/<id> y deja la ruta en RELEASE_DIR
  local id; id="$(admin_json_field "$PKG/ADMIN-RELEASE.json" releaseId)"
  RELEASE_DIR="$ADMIN_RELEASES_DIR/$id"
  install -d -m 0755 "$ADMIN_OPT_DIR" "$ADMIN_RELEASES_DIR"
  if admin_release_complete "$RELEASE_DIR"; then echo "  release $id ya presente"; return 0; fi
  rm -rf -- "$RELEASE_DIR.partial"
  cp -R "$PKG" "$RELEASE_DIR.partial"
  find "$RELEASE_DIR.partial" -type d -exec chmod 0755 {} +
  find "$RELEASE_DIR.partial" -type f -exec chmod 0644 {} +
  find "$RELEASE_DIR.partial/deployment" -type f \( -name '*.sh' -o -name '*.py' -o -name '*.mjs' \) -exec chmod 0755 {} +
  chmod 0755 "$RELEASE_DIR.partial/admin-deploy.sh"
  admin_chown -R root:root "$RELEASE_DIR.partial"
  verify_package_dir "$RELEASE_DIR.partial" >/dev/null || admin_fail "La copia del release no coincide con el paquete."
  touch "$RELEASE_DIR.partial/.ready"
  mv -- "$RELEASE_DIR.partial" "$RELEASE_DIR"
  echo "  release $id instalado en $RELEASE_DIR"
}

render_unit() { # render_unit RELEASE
  local template="$1/deployment/admin/systemd/algocredito-admin.service.j2" target="$ADMIN_SYSTEMD_DIR/$ADMIN_UNIT"
  install -d -m 0755 "$ADMIN_SYSTEMD_DIR"
  python3 - "$template" "$target.partial" "$APP_DISPLAY_NAME Admin" "$ADMIN_OPT_DIR" "$ADMIN_ENV_FILE" "$ADMIN_USER" "$ADMIN_GROUP" \
    "$ADMIN_NAME" "$APP_STATE_DIR" "$ADMIN_UNIT" "${ADMIN_MEMORY_MAX:-384M}" "$EGRESS_ARGS" <<'PY'
import ipaddress, sys, jinja2
template, target, display, opt, envfile, user, group, state, storage, unit, memory, egress = sys.argv[1:13]
networks = []
for item in egress.split():
    networks.append(str(ipaddress.ip_network(item, strict=False)))
text = jinja2.Environment(undefined=jinja2.StrictUndefined, keep_trailing_newline=True).from_string(open(template).read()).render(
    admin_display_name=display, admin_opt_root=opt, admin_env_file=envfile, admin_user=user, admin_group=group,
    admin_state_name=state, app_storage_root=storage, admin_unit_name=unit, admin_memory_max=memory, admin_egress_allow=networks)
open(target, "w").write(text)
PY
  chmod 0644 "$target.partial"
  if command -v systemd-analyze >/dev/null 2>&1 && ! admin_selftest; then
    systemd-analyze verify "$target.partial" 2>&1 | grep -v 'Unit .* not found\|Failed to prepare filename' || true
  fi
  mv -f -- "$target.partial" "$target"
  admin_selftest || systemctl daemon-reload
  echo "  unidad $ADMIN_UNIT escrita"
}

service() { # service restart|stop|enable
  admin_selftest && [[ -n "${ADMIN_SELFTEST_SERVICE:-}" ]] && { "$ADMIN_SELFTEST_SERVICE" "$1"; return; }
  admin_selftest && return 0
  case "$1" in
    restart) systemctl restart "$ADMIN_UNIT" ;;
    stop) systemctl stop "$ADMIN_UNIT" ;;
    enable) systemctl enable "$ADMIN_UNIT" >/dev/null ;;
  esac
}
# Directorio de trabajo del proceso principal del servicio (vacío si no corre).
service_cwd() {
  if admin_selftest; then [[ -n "${ADMIN_SELFTEST_SERVICE:-}" ]] && "$ADMIN_SELFTEST_SERVICE" cwd; return 0; fi
  local pid; pid="$(systemctl show -p MainPID --value "$ADMIN_UNIT" 2>/dev/null || echo 0)"
  [[ "$pid" =~ ^[1-9][0-9]*$ ]] && readlink -f "/proc/$pid/cwd" 2>/dev/null || true
}
# Salud = HTTP 200 por loopback Y el proceso que responde es el del release activo:
# un proceso anterior que tarde en salir no puede hacer pasar por sano un release roto.
health() {
  node "$SCRIPT_DIR/admin-health.mjs" "$ADMIN_ENV_FILE" --wait "${1:-40}" || return 1
  local expected actual
  expected="$(python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$ADMIN_CURRENT_LINK/backend")"
  actual="$(service_cwd)"
  if [[ -n "$actual" && "$(python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$actual")" != "$expected" ]]; then
    echo "El proceso que responde no es el del release activo ($actual)." >&2; return 1
  fi
  if [[ -z "$actual" ]] && { ! admin_selftest || [[ -n "${ADMIN_SELFTEST_SERVICE:-}" ]]; }; then
    echo "El servicio no tiene proceso principal en ejecución." >&2; return 1
  fi
}

prune_releases() {
  local current previous kept=0
  current="$(admin_current_release)"; previous="$(admin_previous_release)"
  for release in $(ls -1t "$ADMIN_RELEASES_DIR" 2>/dev/null); do
    path="$ADMIN_RELEASES_DIR/$release"
    [[ -d "$path" && "$path" != "$current" && "$path" != "$previous" && "$release" != *.partial ]] || continue
    kept=$((kept + 1)); [[ "$kept" -le "$ADMIN_KEEP_RELEASES" ]] && continue
    echo "  retención: se elimina $release"; rm -rf -- "$path"
  done
}

record() { admin_history "$(python3 -c 'import json,sys,datetime;print(json.dumps({"at":datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),"action":sys.argv[1],"result":sys.argv[2],"release":sys.argv[3],"previous":sys.argv[4]}))' "$1" "$2" "$3" "${4:-}")"; }

create_env_file() {
  [[ -f "$ADMIN_ENV_FILE" ]] && { echo "  entorno $ADMIN_ENV_FILE existente: se conserva"; return 0; }
  [[ -n "$PUBLIC_ORIGIN" && -n "$ALLOWED_CIDRS" && -n "$PUBLIC_WEB_URL" ]] \
    || admin_fail "Primera instalación: indica --public-origin https://..., --allowed-cidrs (VPN) y --public-web-url."
  local storage key mail_mode
  storage="$(admin_env_value "$PUBLIC_ENV_FILE" FILE_STORAGE_ROOT)"; [[ -n "$storage" ]] || storage="$APP_STATE_DIR/private-files"
  key="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")"
  # En producción el panel rechaza spool: sin SMTP real el correo queda deshabilitado (pendiente).
  mail_mode=disabled; [[ -n "$SMTP_HOST" ]] && mail_mode=smtp
  install -d -m 0750 "$ADMIN_ETC_DIR"; admin_chown "root:$ADMIN_GROUP" "$ADMIN_ETC_DIR"
  umask 077
  cat > "$ADMIN_ENV_FILE" <<EOF
# $APP_DISPLAY_NAME Admin — entorno privado del panel (generado por admin-deploy.sh install).
# Sin secretos del API público. Credenciales de base gestionadas por provision-db.
NODE_ENV=production
ADMIN_DEPLOYMENT_MODE=private
ADMIN_BIND_HOST=127.0.0.1
ADMIN_PORT=$ADMIN_API_PORT
ADMIN_TRUSTED_PROXY=127.0.0.1
ADMIN_PUBLIC_ORIGIN=$PUBLIC_ORIGIN
ADMIN_ALLOWED_CIDRS=$ALLOWED_CIDRS
ADMIN_PUBLIC_WEB_URL=$PUBLIC_WEB_URL
ADMIN_DB_POOL_MAX=4
ADMIN_MFA_ENCRYPTION_KEY=$key
ADMIN_SESSION_IDLE_MINUTES=20
ADMIN_SESSION_ABSOLUTE_HOURS=8
ADMIN_REAUTH_MINUTES=5
FILE_STORAGE_ROOT=$storage
PLATFORM_MAIL_MODE=$mail_mode
EOF
  if [[ "$mail_mode" == smtp ]]; then
    printf 'PLATFORM_SMTP_HOST=%s\nPLATFORM_SMTP_PORT=587\nPLATFORM_SMTP_SECURE=false\nPLATFORM_SMTP_USERNAME=\nPLATFORM_SMTP_PASSWORD=\nPLATFORM_SMTP_FROM_EMAIL=\n' "$SMTP_HOST" >> "$ADMIN_ENV_FILE"
  fi
  umask 022
  chmod 0640 "$ADMIN_ENV_FILE"; admin_chown "root:$ADMIN_GROUP" "$ADMIN_ENV_FILE"
  echo "  entorno $ADMIN_ENV_FILE creado (clave MFA nueva; correo: $mail_mode)"
  [[ "$mail_mode" == smtp ]] || admin_warn "Sin SMTP real: PLATFORM_MAIL_MODE=disabled; la recuperación por correo queda bloqueada en API e interfaz."
}

ensure_user() {
  admin_selftest && { echo "  usuario Linux $ADMIN_USER (omitido en modo de prueba)"; return 0; }
  getent group "$ADMIN_GROUP" >/dev/null || groupadd --system "$ADMIN_GROUP"
  if ! id -u "$ADMIN_USER" >/dev/null 2>&1; then
    useradd --system --gid "$ADMIN_GROUP" --home-dir "$ADMIN_STATE_DIR" --no-create-home --shell /usr/sbin/nologin \
      --comment "$APP_DISPLAY_NAME Admin" "$ADMIN_USER"
  fi
  if id -nG "$ADMIN_USER" | tr ' ' '\n' | grep -qx "$APP_GROUP"; then admin_fail "$ADMIN_USER no puede pertenecer a $APP_GROUP."; fi
  install -d -o "$ADMIN_USER" -g "$ADMIN_GROUP" -m 0700 "$ADMIN_STATE_DIR"
  install -d -o root -g root -m 0700 "$ADMIN_BACKUP_DIR"
  echo "  usuario Linux $ADMIN_USER (sistema, sin shell, sin grupo público)"
}

cmd_install() {
  load_package
  if [[ "$APPLY" == true ]]; then admin_require_root; admin_require_confirmation; fi
  if [[ "$APPLY" == true && "$DEFER_NETWORK" != true && -t 0 ]] && ! admin_network_requested; then
    local choice
    read -r -p '¿Completar ahora HTTPS y acceso por VPN? [S/n]: ' choice
    case "$choice" in n|N|no|NO) DEFER_NETWORK=true ;; *) CONFIGURE_NETWORK=true ;; esac
  fi
  echo "Instalación inicial de $ADMIN_NAME con $(admin_json_field "$PKG/ADMIN-RELEASE.json" releaseId)"
  local current; current="$(admin_current_release)"
  if [[ -n "$current" ]]; then
    [[ "$(basename "$current")" == "$(admin_json_field "$PKG/ADMIN-RELEASE.json" releaseId)" ]] \
      || admin_fail "Ya hay otro release Admin activo: usa update."
    if admin_network_requested; then
      echo "Release ya instalado: se retoma solo el acceso privado, sin provisión ni migración."
      cmd_configure_network; return
    fi
    echo "NO_CHANGE: API ya instalado. Para completar acceso privado: admin-deploy.sh configure-network --listen <IP VPN> --vpn-validated --apply --confirm $ADMIN_NAME."
    return
  fi
  if [[ "$DEFER_NETWORK" == true ]] && admin_network_requested; then admin_fail "No combines --defer-network con opciones de red."; fi
  if admin_network_requested; then
    admin_network_options
    [[ -n "$PUBLIC_WEB_URL" ]] || PUBLIC_WEB_URL="$(admin_env_value "$ADMIN_ENV_FILE" ADMIN_PUBLIC_WEB_URL)"
    [[ -n "$PUBLIC_WEB_URL" ]] || admin_network_prompt PUBLIC_WEB_URL 'URL HTTPS de AlgoCredito público'
    python3 - "$PUBLIC_WEB_URL" <<'PYWEB' || admin_fail "La URL pública debe ser HTTPS y no contener credenciales."
import sys,urllib.parse
u=urllib.parse.urlsplit(sys.argv[1])
if u.scheme!='https' or not u.hostname or u.username or u.password: raise SystemExit(1)
PYWEB
  fi
  if [[ "$APPLY" != true ]]; then
    preflight || true
    cat <<EOF
Plan (simulación; nada cambió):
  1. usuario/grupo $ADMIN_USER, directorios $ADMIN_OPT_DIR $ADMIN_ETC_DIR $ADMIN_STATE_DIR
  2. entorno $ADMIN_ENV_FILE (si no existe) con clave MFA nueva
  3. provision-db: roles $ADMIN_DB_OWNER/$ADMIN_DB_RUNTIME/$ADMIN_DB_INTEGRATION y base $ADMIN_DB_NAME
  4. migrate-db: schema Admin1, privilegios, puente y aislamiento CONNECT
  5. release en $ADMIN_RELEASES_DIR, unidad $ADMIN_UNIT, arranque y salud HTTP 200
  6. habilitar inicio automático solo si la salud pasa
  Acceso privado solicitado: $CONFIGURE_NETWORK. Sin red: API local y pendiente explícito.
Repite con --apply --confirm $ADMIN_NAME.
EOF
    return 0
  fi
  admin_require_root; admin_require_confirmation
  preflight || admin_fail "Preflight con FAIL: no se instala."
  ensure_user
  create_env_file
  if [[ "$SKIP_PROVISION" != true ]]; then provision_db; else echo "  provisión omitida (--skip-db-provision): se usan credenciales existentes"; fi
  migrate_db "$PKG"
  install_release_files
  render_unit "$RELEASE_DIR"
  admin_swap_link "$ADMIN_CURRENT_LINK" "$RELEASE_DIR"
  service restart || true
  if health 40; then
    service enable
    if admin_network_requested; then
      record install API_READY "$(basename "$RELEASE_DIR")"
      echo "API instalado. Completando certificado, Nginx y firewall privados..."
      cmd_configure_network
      record install PASS "$(basename "$RELEASE_DIR")"
      echo "INSTALADO: API y acceso privado configurados. Comprueba confianza TLS y acceso desde la VPN."
    else
      record install NETWORK_PENDING "$(basename "$RELEASE_DIR")"
      echo "INSTALADO: API local activo y sano. ACCESO PRIVADO PENDIENTE (no se publicó el panel)."
      echo "Continúa con: admin-deploy.sh configure-network --listen <IP VPN> --vpn-validated --apply --confirm $ADMIN_NAME"
    fi
  else
    service stop || true
    record install FAIL "$(basename "$RELEASE_DIR")"
    admin_fail "El API Admin no quedó sano: servicio detenido (journalctl -u $ADMIN_UNIT). La base Admin conserva el schema alcanzado; verifica el respaldo antes de recuperar."
  fi
}

cmd_update() {
  if admin_network_requested || [[ "$DEFER_NETWORK" == true || "$VPN_VALIDATED" == true || -n "$ALLOWED_CIDRS$PUBLIC_ORIGIN$PUBLIC_WEB_URL$SERVER_NAME" ]]; then
    admin_fail "update conserva la configuración existente. Cambia redes/dominio/certificados mediante configure-network."
  fi
  load_package
  local current id target db_before package_schema
  current="$(admin_current_release)"; [[ -n "$current" ]] || admin_fail "No hay release Admin activo: usa install."
  id="$(admin_json_field "$PKG/ADMIN-RELEASE.json" releaseId)"; target="$ADMIN_RELEASES_DIR/$id"
  echo "Actualización de $ADMIN_NAME: $(basename "$current") → $id"
  if [[ "$current" == "$target" ]]; then echo "NO_CHANGE: el release ya está activo."; return 0; fi
  if ! preflight && [[ "$APPLY" == true ]]; then admin_fail "Preflight con FAIL: no se actualiza."; fi
  db_before="$(admin_schema)"; db_before="${db_before%% *}"
  package_schema="$(admin_json_field "$PKG/ADMIN-RELEASE.json" adminSchemaVersion)"
  if [[ "$APPLY" != true ]]; then
    echo "Plan (simulación): respaldo Admin, release nuevo, migración Admin solo si schema$package_schema > schema${db_before:-?},"
    echo "  privilegios idempotentes, reinicio, salud; si falla y no hubo migración, vuelve solo al release anterior."
    echo "Repite con --apply --confirm $ADMIN_NAME."; return 0
  fi
  admin_require_root; admin_require_confirmation
  cmd_backup_inner "pre-update-$id"
  install_release_files
  local migrated=false
  if [[ -n "$db_before" && "$package_schema" -gt "$db_before" ]]; then migrate_db "$RELEASE_DIR"; migrated=true
  else migrate_db "$RELEASE_DIR" >/dev/null; fi
  render_unit "$RELEASE_DIR"
  local old_previous; old_previous="$(admin_previous_release)"
  admin_swap_link "$ADMIN_PREVIOUS_LINK" "$current"
  admin_swap_link "$ADMIN_CURRENT_LINK" "$RELEASE_DIR"
  service restart || true
  if health 40; then
    record update PASS "$id" "$(basename "$current")"; prune_releases
    echo "ACTUALIZADO: $id activo y sano (anterior: $(basename "$current"))."
    return 0
  fi
  if [[ "$migrated" == false ]]; then
    # Todo queda exactamente como antes del intento: current y previous originales.
    admin_swap_link "$ADMIN_CURRENT_LINK" "$current"
    if [[ -n "$old_previous" ]]; then admin_swap_link "$ADMIN_PREVIOUS_LINK" "$old_previous"; else rm -f -- "$ADMIN_PREVIOUS_LINK"; fi
    render_unit "$current"
    service restart || true
    if health 40; then record update ROLLED_BACK "$id" "$(basename "$current")"; admin_fail "El release nuevo no quedó sano; se volvió a $(basename "$current") (sano)." 2; fi
    record update FAIL "$id" "$(basename "$current")"
    admin_fail "Ni el release nuevo ni el anterior quedaron sanos: revisar journalctl -u $ADMIN_UNIT." 3
  fi
  record update FAIL "$id" "$(basename "$current")"
  admin_fail "Falló tras migrar la base Admin: no se vuelve a un release incompatible. Corrige hacia delante o restaura el respaldo pre-update." 3
}

cmd_rollback() {
  local current previous db prev_schema schema
  current="$(admin_current_release)"; previous="$(admin_previous_release)"
  [[ -n "$current" && -n "$previous" ]] || admin_fail "No hay release anterior registrado."
  admin_release_complete "$previous" || admin_fail "El release anterior está incompleto."
  verify_package_dir "$previous" >/dev/null || admin_fail "El release anterior no supera su verificación de integridad."
  db="$(admin_schema)"; db="${db%% *}"; prev_schema="$(admin_json_field "$previous/ADMIN-RELEASE.json" adminSchemaVersion)"
  schema="$(principal_schema)"
  [[ "$prev_schema" == "$db" ]] || admin_fail "El release anterior espera Admin schema$prev_schema y la base está en ${db:-?}: no se revierte (sin DOWN)."
  [[ "$schema" -ge "$(admin_json_field "$previous/ADMIN-RELEASE.json" requiredPrincipalSchema.minimum)" && \
     "$schema" -le "$(admin_json_field "$previous/ADMIN-RELEASE.json" requiredPrincipalSchema.maximum)" ]] \
    || admin_fail "El release anterior no admite el schema principal $schema."
  echo "Rollback de artefactos Admin: $(basename "$current") → $(basename "$previous") (compatible: Admin$db, principal$schema)"
  if [[ "$APPLY" != true ]]; then echo "Simulación: repite con --apply --confirm $ADMIN_NAME."; return 0; fi
  admin_require_root; admin_require_confirmation
  admin_swap_link "$ADMIN_CURRENT_LINK" "$previous"; admin_swap_link "$ADMIN_PREVIOUS_LINK" "$current"
  render_unit "$previous"; service restart || true
  if health 40; then record rollback PASS "$(basename "$previous")" "$(basename "$current")"; echo "REVERTIDO: $(basename "$previous") activo y sano."; return 0; fi
  admin_swap_link "$ADMIN_CURRENT_LINK" "$current"; admin_swap_link "$ADMIN_PREVIOUS_LINK" "$previous"
  render_unit "$current"; service restart || true
  record rollback FAIL "$(basename "$previous")" "$(basename "$current")"
  admin_fail "El release anterior no quedó sano; se restauró $(basename "$current")." 2
}

# Verificación ----------------------------------------------------------------
can_connect() { psql_url "$1" -Atqc 'SELECT 1' >/dev/null 2>&1; }
check_isolation() {
  echo "Aislamiento de bases y roles (conexiones reales)"
  local own bridge owner public principal_db
  own="$(admin_runtime_url)"; bridge="$(admin_integration_url)"; owner="$(admin_owner_url)"; public="$(public_runtime_url)"
  principal_db="$(principal_db_name)"
  [[ -n "$own" && -n "$bridge" ]] || { check FAIL "credenciales Admin" "faltan URLs en $ADMIN_ENV_FILE"; return; }
  can_connect "$own" && check PASS "runtime Admin → $ADMIN_DB_NAME" "permitido" || check FAIL "runtime Admin → $ADMIN_DB_NAME" "rechazado"
  can_connect "$(url_with_db "$own" "$principal_db")" && check FAIL "runtime Admin → $principal_db" "PERMITIDO" || check PASS "runtime Admin → $principal_db" "rechazado"
  can_connect "$bridge" && check PASS "puente → $principal_db" "permitido" || check FAIL "puente → $principal_db" "rechazado"
  can_connect "$(url_with_db "$bridge" "$ADMIN_DB_NAME")" && check FAIL "puente → $ADMIN_DB_NAME" "PERMITIDO" || check PASS "puente → $ADMIN_DB_NAME" "rechazado"
  if [[ -n "$owner" ]]; then
    can_connect "$(url_with_db "$owner" "$principal_db")" && check FAIL "dueño Admin → $principal_db" "PERMITIDO" || check PASS "dueño Admin → $principal_db" "rechazado"
  fi
  if [[ -n "$public" ]]; then
    can_connect "$(url_with_db "$public" "$ADMIN_DB_NAME")" && check FAIL "runtime público → $ADMIN_DB_NAME" "PERMITIDO" || check PASS "runtime público → $ADMIN_DB_NAME" "rechazado"
  else check WARN "runtime público" "sin DATABASE_URL pública para probar el rechazo"; fi
  local bridge_ok
  bridge_ok="$(psql_url "$bridge" -Atqc "SELECT (SELECT max(version) FROM schema_migrations)::text||':'||(SELECT count(*) FROM admin_integration_receipts)::text" 2>/dev/null || true)"
  [[ "$bridge_ok" == "$ADMIN_REQUIRED_PRINCIPAL_SCHEMA:"* ]] && check PASS "puente con sus privilegios" "lee el ledger ($ADMIN_REQUIRED_PRINCIPAL_SCHEMA) y sus recibos" \
    || check FAIL "puente con sus privilegios" "no puede leer ledger/recibos: reaplicar migrate-db"
  local attrs
  attrs="$(psql_url "$own" -Atqc "SELECT string_agg(rolname||':'||(rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)::text,',' ORDER BY rolname) FROM pg_roles WHERE rolname IN ('$ADMIN_DB_OWNER','$ADMIN_DB_RUNTIME','$ADMIN_DB_INTEGRATION')" 2>/dev/null || true)"
  [[ -n "$attrs" && "$attrs" != *true* ]] && check PASS "roles Admin sin elevación" "$attrs" || check FAIL "roles Admin sin elevación" "${attrs:-sin datos}"
  local owns
  owns="$(psql_url "$own" -Atqc "SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace AND pg_has_role(current_user,relowner,'MEMBER')" 2>/dev/null || echo '?')"
  [[ "$owns" == 0 ]] && check PASS "runtime Admin sin propiedad" "0 objetos" || check FAIL "runtime Admin sin propiedad" "$owns objetos"
  local financial
  financial="$(psql_url "$bridge" -Atqc "SELECT coalesce(string_agg(t,','),'') FROM unnest(ARRAY['loans','loan_installments','payments','payment_allocations','accounting_journal_entries','accounting_journal_lines','cash_sessions','cash_movements','customer_accounts','customer_account_movements','clients']) t WHERE to_regclass('public.'||t) IS NOT NULL AND (has_table_privilege(current_user,'public.'||t,'SELECT') OR has_table_privilege(current_user,'public.'||t,'INSERT') OR has_table_privilege(current_user,'public.'||t,'UPDATE') OR has_table_privilege(current_user,'public.'||t,'DELETE'))" 2>/dev/null || echo '?')"
  [[ -z "$financial" ]] && check PASS "puente sin datos financieros" "sin privilegios en tablas financieras/clientes" || check FAIL "puente sin datos financieros" "$financial"
  local public_acl
  public_acl="$(psql_url "$bridge" -Atqc "SELECT string_agg(datname,',') FROM pg_database d WHERE datname IN ('$principal_db','$ADMIN_DB_NAME') AND EXISTS(SELECT 1 FROM aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a WHERE a.grantee=0 AND a.privilege_type IN ('CONNECT','TEMPORARY'))" 2>/dev/null || echo '?')"
  [[ -z "$public_acl" ]] && check PASS "PUBLIC sin CONNECT/TEMP" "$principal_db y $ADMIN_DB_NAME" || check FAIL "PUBLIC sin CONNECT/TEMP" "aún en: $public_acl"
}

cmd_verify() {
  echo "Verificación de $ADMIN_NAME"
  local current; current="$(admin_current_release)"
  if [[ -n "$current" ]] && admin_release_complete "$current"; then
    verify_package_dir "$current" >/dev/null 2>&1 && check PASS "release activo" "$(basename "$current") íntegro" || check FAIL "release activo" "alterado o incompleto"
  else check FAIL "release activo" "ninguno"; fi
  if [[ -f "$ADMIN_ENV_FILE" ]]; then
    local problems; problems="$(env_problems "$ADMIN_ENV_FILE" | grep -v '^WARN:' || true)"
    [[ -z "$problems" ]] && check PASS "entorno Admin" "válido y sin secretos públicos" || check FAIL "entorno Admin" "$(printf '%s' "$problems" | tr '\n' ';')"
  else check FAIL "entorno Admin" "falta $ADMIN_ENV_FILE"; fi
  if [[ -f "$ADMIN_DB_ENV_FILE" ]] && ! admin_selftest; then
    [[ "$(stat -c '%a %U' "$ADMIN_DB_ENV_FILE")" == "600 root" ]] && check PASS "admin-db.env" "0600 root" || check FAIL "admin-db.env" "$(stat -c '%a %U' "$ADMIN_DB_ENV_FILE")"
  fi
  if ! admin_selftest; then
    systemctl is-active --quiet "$ADMIN_UNIT" && check PASS "servicio" "$ADMIN_UNIT activo" || check FAIL "servicio" "$ADMIN_UNIT inactivo"
    systemctl is-enabled --quiet "$ADMIN_UNIT" && check PASS "inicio automático" "habilitado" || check WARN "inicio automático" "no habilitado"
    local listen; listen="$(ss -Htlnp 2>/dev/null | awk -v p=":$ADMIN_API_PORT" '$4 ~ p"$" {print $4}' | tr '\n' ' ')"
    [[ -n "$listen" && "$listen" != *0.0.0.0* && "$listen" != *'[::]'* && "$listen" != *'*:'* ]] && check PASS "escucha API" "$listen" || check FAIL "escucha API" "${listen:-ninguna}"
  fi
  health 5 >/dev/null 2>&1 && check PASS "salud HTTP" "/admin-api/health 200" || check FAIL "salud HTTP" "no responde 200"
  check_schemas
  check_isolation
  echo "Resultado: $CHECK_FAILS FAIL, $CHECK_WARNS WARN"
  [[ "$CHECK_FAILS" -eq 0 ]]
}

cmd_status() {
  echo "$ADMIN_NAME"
  echo "  activo:   $(basename "$(admin_current_release)" 2>/dev/null)"
  echo "  anterior: $(basename "$(admin_previous_release)" 2>/dev/null)"
  if [[ -f "$ADMIN_ETC_DIR/network-settings.json" ]]; then
    echo "  acceso privado configurado: https://$(admin_json_field "$ADMIN_ETC_DIR/network-settings.json" serverName)"
    echo "  redes autorizadas: $(admin_env_value "$ADMIN_ENV_FILE" ADMIN_ALLOWED_CIDRS)"
    echo "  verificar desde clientes: confianza TLS, acceso VPN y denegación exterior"
  else
    echo "  acceso privado: sin registro del flujo integrado; usa configure-network para completarlo o registrar tu configuración manual"
  fi
  [[ -f "$ADMIN_OPT_DIR/history.jsonl" ]] && { echo "  historial:"; tail -5 "$ADMIN_OPT_DIR/history.jsonl" | sed 's/^/    /'; }
  admin_selftest || systemctl --no-pager --lines=0 status "$ADMIN_UNIT" 2>/dev/null | sed -n '1,3p' | sed 's/^/  /' || true
}

# Respaldo y recuperación -----------------------------------------------------
fingerprint_admin() { # huella por tabla (filas y md5 ordenado), zona UTC
  psql_url "$1" -Atq <<'SQL'
SET TIME ZONE 'UTC';
SELECT format('SELECT %L||E''\t''||count(*)||E''\t''||md5(coalesce(string_agg(t::text,E''\n'' ORDER BY t::text COLLATE "C"),'''')) FROM %I t', c.relname, c.relname)
FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') ORDER BY c.relname
\gexec
SQL
}

cmd_backup_inner() { # cmd_backup_inner ETIQUETA -> deja BACKUP_PATH
  local label="${1:-manual}" stamp owner dir
  owner="$(admin_owner_url)"; [[ -n "$owner" ]] || admin_fail "Sin credencial del dueño Admin."
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  install -d -m 0700 "$ADMIN_BACKUP_DIR"
  dir="$(mktemp -d "$ADMIN_BACKUP_DIR/$stamp-$label.XXXXXX")"
  local password; password="$(admin_url_part "$owner" password)"
  PGPASSWORD="$password" pg_dump -h "$(admin_url_part "$owner" host)" -p "$(admin_url_part "$owner" port)" \
    -U "$(admin_url_part "$owner" user)" -d "$ADMIN_DB_NAME" -Fc --no-owner --no-privileges -f "$dir/admin.dump"
  PGPASSWORD="$password" pg_restore --list "$dir/admin.dump" >/dev/null
  fingerprint_admin "$owner" > "$dir/admin-fingerprint.tsv"
  admin_superuser_psql postgres -Atqc "SELECT 1" >/dev/null 2>&1 && \
    if [[ -n "${ADMIN_SUPERUSER_URL:-}" ]]; then pg_dumpall -d "${ADMIN_SUPERUSER_URL%/}/postgres" --roles-only --no-role-passwords > "$dir/roles.sql"
    else runuser -u postgres -- pg_dumpall --roles-only --no-role-passwords > "$dir/roles.sql"; fi
  for file in "$ADMIN_ENV_FILE" "$ADMIN_DB_ENV_FILE" "$ADMIN_SYSTEMD_DIR/$ADMIN_UNIT" \
    "$ADMIN_SYSTEMD_DIR/$ADMIN_UNIT.d/institution-evidence.conf" \
    "$ADMIN_ETC_DIR/network-settings.json" "$ADMIN_SYSTEMD_DIR/$ADMIN_NAME-network.service"; do
    [[ -f "$file" ]] && install -m 0600 "$file" "$dir/config-$(basename "$file")"
  done
  local evidence_key
  evidence_key="$(admin_env_value "$ADMIN_ENV_FILE" INSTITUTION_EVIDENCE_KEY_FILE)"
  if [[ -n "$evidence_key" ]]; then
    [[ "$evidence_key" = /* && -f "$evidence_key" && ! -L "$evidence_key" ]] || admin_fail 'Respaldo incompleto: clave del canal documental ausente o insegura.'
    install -m 0600 "$evidence_key" "$dir/institution-evidence.json"
  fi
  local tls_cert='' tls_key='' private_site
  private_site="${ADMIN_NGINX_TARGET:-${APP_ROOT_PREFIX:-}/etc/nginx/sites-available/$ADMIN_NAME.conf}"
  if [[ -f "$ADMIN_ETC_DIR/network-settings.json" ]]; then
    tls_cert="$(admin_json_field "$ADMIN_ETC_DIR/network-settings.json" tlsCert)"
    tls_key="$(admin_json_field "$ADMIN_ETC_DIR/network-settings.json" tlsKey)"
  elif [[ -f "$private_site" ]]; then
    # Compatibilidad con instalaciones manuales anteriores: solo se lee Nginx.
    local legacy_tls
    legacy_tls="$(python3 - "$private_site" <<'PYTLS'
import json,re,sys
text='\n'.join(line.split('#',1)[0] for line in open(sys.argv[1]))
result={}
for directive in ('ssl_certificate','ssl_certificate_key'):
 values=re.findall(r'^\s*'+directive+r'\s+([^;]+);',text,re.M)
 if len(set(values))!=1: raise SystemExit('No se puede respaldar TLS del vhost Admin: rutas no unívocas.')
 path=values[0].strip().strip(chr(34)+chr(39))
 if not path.startswith('/') or '$' in path: raise SystemExit('Ruta TLS dinámica/no absoluta: requiere revisión antes del upgrade.')
 result[directive]=path
print(json.dumps(result))
PYTLS
)" || admin_fail "Respaldo incompleto: no se pudo identificar TLS de la instalación Admin anterior."
    tls_cert="$(python3 -c 'import json,sys;print(json.loads(sys.argv[1])["ssl_certificate"])' "$legacy_tls")"
    tls_key="$(python3 -c 'import json,sys;print(json.loads(sys.argv[1])["ssl_certificate_key"])' "$legacy_tls")"
  fi
  if [[ -f "$ADMIN_ETC_DIR/network-settings.json" || -f "$private_site" ]]; then
    [[ -f "$tls_cert" && -f "$tls_key" ]] || admin_fail "Respaldo incompleto: faltan archivos TLS registrados. No se actualiza."
    install -m 0600 "$tls_cert" "$dir/tls-cert.pem"
    install -m 0600 "$tls_key" "$dir/tls-key.pem"
  fi
  for file in "$private_site" "${ADMIN_NFT_TARGET:-${APP_ROOT_PREFIX:-}/etc/nftables.d/$ADMIN_NAME.nft}"; do
    [[ -f "$file" ]] && install -m 0600 "$file" "$dir/config-$(basename "$file")"
  done
  local principal_schema_now admin_now release
  principal_schema_now="$(principal_schema)"; admin_now="$(admin_schema)"; release="$(basename "$(admin_current_release)" 2>/dev/null)"
  python3 - "$dir" "$ADMIN_DB_NAME" "${principal_schema_now:-}" "${admin_now%% *}" "$release" "$PRINCIPAL_BACKUP" <<'PY'
import datetime, hashlib, json, os, sys
directory, database, principal, admin, release, principal_backup = sys.argv[1:7]
def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()
files = {name: sha(os.path.join(directory, name)) for name in sorted(os.listdir(directory)) if name != "manifest.json"}
manifest = {"kind": "algocredito-admin-backup", "createdAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
            "adminDatabase": database, "adminSchema": int(admin) if admin else None,
            "principalSchema": int(principal) if principal else None, "activeRelease": release or None,
            "files": files, "secretsIncluded": any(n.startswith("config-") and n.endswith(".env") for n in files)}
if principal_backup:
    manifest["principalBackup"] = {"path": os.path.abspath(principal_backup), "sha256": sha(principal_backup)}
json.dump(manifest, open(os.path.join(directory, "manifest.json"), "w"), indent=2)
PY
  chmod 0600 "$dir"/*
  BACKUP_PATH="$dir"
  echo "  respaldo Admin: $dir ($(wc -l < "$dir/admin-fingerprint.tsv" | tr -d ' ') tablas con huella; pg_restore --list válido)"
}

cmd_backup() {
  echo "Respaldo de $ADMIN_NAME (base Admin, roles sin contraseñas, configuración y manifiesto)"
  if [[ "$APPLY" != true ]]; then echo "  Simulación: repite con --apply --confirm $ADMIN_NAME [--principal-backup <respaldo del público>]."; return 0; fi
  admin_require_root; admin_require_confirmation
  [[ -z "$PRINCIPAL_BACKUP" || -f "$PRINCIPAL_BACKUP" ]] || admin_fail "No existe $PRINCIPAL_BACKUP."
  cmd_backup_inner manual
}

pg_bin() { # herramientas de servidor de PostgreSQL 17 (initdb/pg_ctl)
  local candidate
  for candidate in "$(command -v initdb 2>/dev/null | xargs -I{} dirname {} 2>/dev/null)" /usr/lib/postgresql/17/bin /Library/PostgreSQL/17/bin; do
    [[ -n "$candidate" && -x "$candidate/initdb" && -x "$candidate/pg_ctl" ]] && { printf '%s' "$candidate"; return 0; }
  done
  return 1
}

cmd_restore_rehearsal() {
  [[ -n "$FROM_DIR" && -f "$FROM_DIR/manifest.json" && -f "$FROM_DIR/admin.dump" ]] || admin_fail "Indica --from <directorio de respaldo Admin>."
  local bin port cluster runas=() status=0
  bin="$(pg_bin)" || admin_fail "Faltan initdb/pg_ctl de PostgreSQL 17."
  echo "Ensayo de restauración en un clúster desechable (nunca en la base en servicio)"
  python3 - "$FROM_DIR" <<'PY' || admin_fail "El respaldo no coincide con su manifiesto."
import hashlib, json, os, sys
d = sys.argv[1]; m = json.load(open(os.path.join(d, "manifest.json")))
for name, digest in m["files"].items():
    if hashlib.sha256(open(os.path.join(d, name), "rb").read()).hexdigest() != digest:
        raise SystemExit(f"{name} alterado")
if "principalBackup" in m:
    if not os.path.isfile(m["principalBackup"]["path"]):
        raise SystemExit("falta el respaldo principal del par")
    if hashlib.sha256(open(m["principalBackup"]["path"], "rb").read()).hexdigest() != m["principalBackup"]["sha256"]:
        raise SystemExit("respaldo principal alterado")
print("  PASS manifiesto: checksums de todos los archivos")
PY
  # Ruta corta: el socket Unix tiene un límite de longitud (≈104 bytes en macOS, 108 en Linux).
  cluster="$(mktemp -d /tmp/ac-admin-restore.XXXXXX)"; port="$((61000 + RANDOM % 2000))"
  if [[ $EUID -eq 0 ]]; then chown postgres:postgres "$cluster"; runas=(runuser -u postgres --); fi
  ${runas[@]+"${runas[@]}"} "$bin/initdb" -D "$cluster/data" --auth=trust --no-locale -E UTF8 >/dev/null
  ${runas[@]+"${runas[@]}"} "$bin/pg_ctl" -D "$cluster/data" -o "-F -p $port -c listen_addresses='' -k $cluster" -l "$cluster/log" -w start >/dev/null
  local super; super=(-h "$cluster" -p "$port" -U "$(${runas[@]+"${runas[@]}"} id -un)")
  psql "${super[@]}" -d postgres -Xq -v ON_ERROR_STOP=1 -c "CREATE ROLE rehearsal_owner NOLOGIN" \
    -c "CREATE DATABASE \"$ADMIN_DB_NAME\" OWNER rehearsal_owner TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'" || status=1
  pg_restore "${super[@]}" -d "$ADMIN_DB_NAME" --exit-on-error --no-owner --no-privileges --role=rehearsal_owner "$FROM_DIR/admin.dump" || status=1
  if [[ "$status" == 0 ]]; then
    local restored_schema verify_name
    restored_schema="$(psql "${super[@]}" -d "$ADMIN_DB_NAME" -XAtqc 'SELECT max(version) FROM admin_schema_migrations')"
    case "$restored_schema" in 1) verify_name=001_verify.sql;; 2) verify_name=002_verify.sql;; *) admin_fail "Schema Admin del respaldo no admitido: $restored_schema";; esac
    local verify_sql="$SCRIPT_DIR/../../../database-admin/$verify_name"
    [[ -f "$verify_sql" ]] || verify_sql="$ADMIN_SOURCE_ROOT/database/admin/$verify_name"
    if psql "${super[@]}" -d "$ADMIN_DB_NAME" -Xq -v ON_ERROR_STOP=1 -f "$verify_sql" >/dev/null; then
      echo "  PASS $verify_name sobre la copia restaurada"
    else echo "  FAIL $verify_name"; status=1; fi
    psql "${super[@]}" -d "$ADMIN_DB_NAME" -Atq <<'SQL' > "$WORK/restored-fingerprint.tsv"
SET TIME ZONE 'UTC';
SELECT format('SELECT %L||E''\t''||count(*)||E''\t''||md5(coalesce(string_agg(t::text,E''\n'' ORDER BY t::text COLLATE "C"),'''')) FROM %I t', c.relname, c.relname)
FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') ORDER BY c.relname
\gexec
SQL
    if diff -u "$FROM_DIR/admin-fingerprint.tsv" "$WORK/restored-fingerprint.tsv" >/dev/null; then
      echo "  PASS huellas: $(wc -l < "$WORK/restored-fingerprint.tsv" | tr -d ' ') tablas idénticas al respaldo"
    else echo "  FAIL huellas distintas"; status=1; fi
    local principal_dump; principal_dump="$(admin_json_field "$FROM_DIR/manifest.json" principalBackup.path)"
    if [[ -n "$principal_dump" && -f "$principal_dump" ]]; then
      psql "${super[@]}" -d postgres -Xq -v ON_ERROR_STOP=1 -c 'CREATE DATABASE principal_rehearsal OWNER rehearsal_owner' || status=1
      pg_restore "${super[@]}" -d principal_rehearsal --exit-on-error --no-owner --no-privileges --role=rehearsal_owner "$principal_dump" || status=1
      if [[ "$status" == 0 ]];then
        psql "${super[@]}" -d principal_rehearsal -Xq -v ON_ERROR_STOP=1 -c 'SELECT independent_admin_schema_contract_179()' >/dev/null || status=1
        psql "${super[@]}" -d principal_rehearsal -XAtq -v ON_ERROR_STOP=1 -c 'SELECT to_jsonb(r)::text FROM admin_integration_receipts r' > "$WORK/main-receipts.jsonl" || status=1
        psql "${super[@]}" -d "$ADMIN_DB_NAME" -XAtq -v ON_ERROR_STOP=1 -c 'SELECT to_jsonb(c)::text FROM platform_admin_integration_commands c' > "$WORK/admin-commands.jsonl" || status=1
        python3 - "$WORK/main-receipts.jsonl" "$WORK/admin-commands.jsonl" <<'PYPAIR' || status=1
import json,sys
receipts=[json.loads(line) for line in open(sys.argv[1]) if line.strip()]
commands={row['command_key']:row for line in open(sys.argv[2]) if line.strip() for row in [json.loads(line)]}
for receipt in receipts:
    command=commands.get(receipt['command_key'])
    if not command or any(command[k]!=receipt[k] for k in ('request_fingerprint','actor_id')) or receipt['operation'] not in (command['operation'],'CANCELED'):
        raise SystemExit('FAIL: recibo principal sin intención administrativa compatible; no restaurar este par')
print(f'  PASS par restaurado: {len(receipts)} recibos principales corresponden a sus intenciones Admin')
PYPAIR
      fi
    fi
  fi
  ${runas[@]+"${runas[@]}"} "$bin/pg_ctl" -D "$cluster/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf -- "$cluster"
  [[ "$status" == 0 ]] && echo "RESTAURACIÓN ENSAYADA: PASS" || admin_fail "RESTAURACIÓN ENSAYADA: FAIL"
}

cmd_recover_mfa() (
  [[ -n "$EMAIL" ]] || admin_fail "Indica --email del administrador."
  admin_require_root
  if [[ "$APPLY" != true ]]; then
    echo "Simulación: reemplazar TOTP y revocar sesiones de $EMAIL; exige contraseña actual y código nuevo."
    return 0
  fi
  admin_require_confirmation
  [[ -t 0 && -t 2 ]] || admin_fail "Usa una terminal interactiva sin redirigir ni grabar la salida."
  local current tty_state
  current="$(admin_current_release)"; [[ -n "$current" ]] || admin_fail "Instala primero el panel."
  tty_state="$(stty -g)"
  trap 'stty "$tty_state" 2>/dev/null || true' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  echo "Recuperación LOCAL auditada. No copies ni grabes el nuevo factor. Entrada oculta."
  stty -echo
  local runas=(); admin_selftest || runas=(runuser -u "$ADMIN_USER" --)
  cd "$current/backend"
  ${runas[@]+"${runas[@]}"} env DOTENV_CONFIG_PATH="$ADMIN_ENV_FILE" NODE_ENV=production \
    node dist/admin/cli.js recover-mfa --email "$EMAIL" --confirm-email "$EMAIL"
)

cmd_bootstrap() {
  [[ -n "$EMAIL" && -n "$FULL_NAME" ]] || admin_fail "Indica --email y --name del primer superadministrador."
  local current; current="$(admin_current_release)"; [[ -n "$current" ]] || admin_fail "Instala primero el panel."
  admin_require_root
  echo "Alta del PRIMER superadministrador (una sola vez; contraseña y código no se muestran ni se registran)."
  local runas=(); admin_selftest || runas=(runuser -u "$ADMIN_USER" --)
  local restore_tty=false
  if [[ -t 0 ]]; then stty -echo; restore_tty=true; echo "(La entrada está oculta: escribe y pulsa Enter.)" >&2; fi
  set +e
  (cd "$current/backend" && ${runas[@]+"${runas[@]}"} env DOTENV_CONFIG_PATH="$ADMIN_ENV_FILE" NODE_ENV=production node dist/admin/cli.js bootstrap --email "$EMAIL" --name "$FULL_NAME")
  local status=$?
  set -e
  [[ "$restore_tty" == true ]] && stty echo
  [[ "$status" == 0 ]] || admin_fail "Alta inicial no completada."
}

# Red privada -----------------------------------------------------------------
cmd_render_network() {
  local cidrs listen out
  cidrs="${ALLOWED_CIDRS:-$(admin_env_value "$ADMIN_ENV_FILE" ADMIN_ALLOWED_CIDRS)}"
  [[ -n "$cidrs" ]] || admin_fail "Sin ADMIN_ALLOWED_CIDRS: indica --allowed-cidrs."
  [[ -n "$LISTEN_ARGS" && -n "$SERVER_NAME" && -n "$TLS_CERT" && -n "$TLS_KEY" ]] \
    || admin_fail "Indica --listen <IP privada real del servidor en la VPN>, --server-name, --tls-cert y --tls-key (no se inventan)."
  out="${OUT_DIR:-$ADMIN_STATE_DIR/network/$(date -u +%Y%m%dT%H%M%SZ)}"
  local args=(--cidrs "$cidrs" --server-name "$SERVER_NAME" --tls-cert "$TLS_CERT" --tls-key "$TLS_KEY"
    --static-root "$ADMIN_CURRENT_LINK/frontend-admin" --api-port "$ADMIN_API_PORT" --output-dir "$out")
  for address in $LISTEN_ARGS; do args+=(--listen "$address"); done
  [[ "$POSTGRES_GUARD" == true ]] && args+=(--protect-port 5432)
  python3 "$SCRIPT_DIR/render-admin-network.py" "${args[@]}"
  echo "Siguiente: admin-deploy.sh check-network --dir $out"
}

cmd_check_network() {
  [[ -n "$NET_DIR" && -f "$NET_DIR/nginx-admin.conf" && -f "$NET_DIR/nftables-admin.nft" ]] || admin_fail "Indica --dir con los archivos generados."
  echo "Validación de la red privada ($NET_DIR)"
  local public_site="${ADMIN_PUBLIC_NGINX_SITE:-${APP_ROOT_PREFIX:-}/etc/nginx/sites-available/$APP_NGINX_SITE}"
  python3 "$SCRIPT_DIR/check-admin-network.py" --dir "$NET_DIR" --api-port "$ADMIN_API_PORT" --public-site "$public_site" \
    && check PASS "contratos vhost/tabla" "ver detalle arriba" || check FAIL "contratos vhost/tabla" "ver detalle arriba"
  if command -v nft >/dev/null 2>&1; then
    nft -c -f "$NET_DIR/nftables-admin.nft" && check PASS "nft -c" "sintaxis y semántica aceptadas por el kernel" || check FAIL "nft -c" "rechazada"
  else check WARN "nft -c" "nft no disponible aquí: validar en el servidor"; fi
  if command -v nginx >/dev/null 2>&1 && [[ -r "${ADMIN_NGINX_MAIN_CONF:-/etc/nginx/nginx.conf}" ]]; then
    bash "$ADMIN_SOURCE_ROOT/deployment/scripts/platform/validate-nginx-site.sh" "$NET_DIR/nginx-admin.conf" "$ADMIN_NAME.conf" \
      && check PASS "nginx -t" "vhost aceptado junto a la configuración activa" || check FAIL "nginx -t" "rechazado"
  else check WARN "nginx -t" "Nginx no disponible aquí: validar en el servidor"; fi
  echo "Resultado: $CHECK_FAILS FAIL, $CHECK_WARNS WARN"
  [[ "$CHECK_FAILS" -eq 0 ]]
}

network_env() {
  ADMIN_NGINX_TARGET="${ADMIN_NGINX_TARGET:-${APP_ROOT_PREFIX:-}/etc/nginx/sites-available/$ADMIN_NAME.conf}" \
  ADMIN_NGINX_LINK="${ADMIN_NGINX_LINK:-${APP_ROOT_PREFIX:-}/etc/nginx/sites-enabled/$ADMIN_NAME.conf}" \
  ADMIN_NFT_TARGET="${ADMIN_NFT_TARGET:-${APP_ROOT_PREFIX:-}/etc/nftables.d/$ADMIN_NAME.nft}" \
  ADMIN_NETWORK_UNIT="${ADMIN_NETWORK_UNIT:-$ADMIN_NAME-network.service}" \
  ADMIN_NETWORK_UNIT_FILE="${ADMIN_NETWORK_UNIT_FILE:-$ADMIN_SYSTEMD_DIR/$ADMIN_NAME-network.service}" \
  ADMIN_NETWORK_BACKUP_ROOT="$ADMIN_BACKUP_DIR" "$@"
}

cmd_apply_network() {
  [[ -n "$NET_DIR" ]] || admin_fail "Indica --dir."
  [[ "$VPN_VALIDATED" == true ]] || admin_fail "El acceso administrativo se habilita solo tras validar la VPN (--vpn-validated)."
  cmd_check_network
  if [[ "$APPLY" != true ]]; then echo "Simulación: repite con --apply --confirm $ADMIN_NAME --vpn-validated."; return 0; fi
  admin_require_root; admin_require_confirmation
  network_env bash "$SCRIPT_DIR/apply-admin-network.sh" "$NET_DIR" --apply
}

cmd_revert_network() {
  [[ -n "$FROM_DIR" ]] || admin_fail "Indica --from <directorio de respaldo de red>."
  if [[ "$APPLY" != true ]]; then echo "Simulación: restauraría vhost y tabla desde $FROM_DIR."; return 0; fi
  admin_require_root; admin_require_confirmation
  network_env bash "$SCRIPT_DIR/apply-admin-network.sh" --revert "$FROM_DIR"
}

source "$SCRIPT_DIR/lib/admin-network-install.sh"

case "$COMMAND" in
  verify-package) load_package ;;
  preflight) preflight ;;
  check-schemas) [[ -n "$PACKAGE" ]] && load_package; check_schemas; [[ "$CHECK_FAILS" -eq 0 ]] ;;
  check-isolation) check_isolation; echo "Resultado: $CHECK_FAILS FAIL, $CHECK_WARNS WARN"; [[ "$CHECK_FAILS" -eq 0 ]] ;;
  provision-db) provision_db ;;
  migrate-db) [[ -n "$PACKAGE" ]] && load_package; migrate_db ;;
  install) cmd_install ;;
  configure-network) cmd_configure_network ;;
  update) cmd_update ;;
  rollback) cmd_rollback ;;
  verify) cmd_verify ;;
  status) cmd_status ;;
  backup) cmd_backup ;;
  restore-rehearsal) cmd_restore_rehearsal ;;
  bootstrap-admin) cmd_bootstrap ;;
  recover-admin-mfa) cmd_recover_mfa ;;
  render-network) cmd_render_network ;;
  check-network) cmd_check_network ;;
  apply-network) cmd_apply_network ;;
  revert-network) cmd_revert_network ;;
  *) sed -n '3,33p' "$0" | sed 's/^# \{0,1\}//'; exit 64 ;;
esac
