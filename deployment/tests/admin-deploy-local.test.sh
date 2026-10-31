#!/usr/bin/env bash
# Ensayo LOCAL y desechable del despliegue independiente de AlgoCrédito Admin.
#
#   ADMIN_DEPLOY_PACKAGE=<algocredito-admin-...tar.gz> bash deployment/tests/admin-deploy-local.test.sh
#
# Clúster PostgreSQL17 nuevo (loopback, contraseñas SCRAM reales para los roles,
# superusuario solo por socket privado) que emula producción con los nombres de
# roles del instalador público (algocredito_migrator / _app / _backup):
#   1. principal desde baseline v177 → 179 con el migrador oficial (huella intacta);
#   2. admin-deploy.sh real (APP_DEPLOY_SELFTEST=1: sin root ni systemd; el
#      "servicio" es el proceso node real del release instalado) en un prefijo;
#   3. verificación del paquete (alterado y gitDirty rechazados), preflight,
#      simulación sin efectos, instalación, aislamiento con conexiones reales,
#      filtro de red, alta del primer SUPERADMIN, login con TOTP y puente;
#   4. backup + ensayo de restauración (y respaldo alterado rechazado);
#   5. update B, update C roto con vuelta automática, rollback y repetición;
#   6. fallos: schema principal antiguo, privilegios indebidos, entorno con secretos;
#   7. API público (mismo build) con readiness 200 sobre 179.
# Nunca lee backend/.env ni toca bases persistentes. Sin root.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PACKAGE="${ADMIN_DEPLOY_PACKAGE:?Indica ADMIN_DEPLOY_PACKAGE con un paquete de package-admin.sh}"
for tool in initdb pg_ctl psql pg_dump pg_restore node python3 curl; do
  command -v "$tool" >/dev/null || { echo "OMITIDA: falta $tool."; exit 0; }
done
python3 -c 'import jinja2' 2>/dev/null || { echo 'OMITIDA: falta Jinja2 en python3 (usa un venv temporal en PATH).'; exit 0; }
[[ $EUID -ne 0 ]] || { echo 'OMITIDA: se ejecuta sin root.'; exit 0; }
source "$ROOT/deployment/scripts/lib/migration-policy.sh"

WORK="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/ac-admin-deploy.XXXXXX")" && pwd -P)"; chmod 700 "$WORK"
PREFIX="$WORK/root"; mkdir -p "$PREFIX"
PORT="$((57000 + RANDOM % 900))"; API_PORT="$((47000 + RANDOM % 900))"; PUBLIC_PORT="$((48000 + RANDOM % 900))"
PASSES=0
pass() { PASSES=$((PASSES + 1)); printf 'PASS %02d: %s\n' "$PASSES" "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; [[ -f "$WORK/admin-api.log" ]] && tail -20 "$WORK/admin-api.log" >&2; exit 1; }
cleanup() {
  for pidfile in "$WORK/admin.pid" "$WORK/public.pid"; do [[ -f "$pidfile" ]] && kill "$(cat "$pidfile")" 2>/dev/null || true; done
  # Red de seguridad: cualquier node cuyo directorio de trabajo esté dentro del ensayo.
  for pid in $(pgrep node 2>/dev/null || true); do
    case "$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')" in "$WORK"/*) kill "$pid" 2>/dev/null || true ;; esac
  done
  pg_ctl -D "$WORK/pg" stop -m immediate >/dev/null 2>&1 || true
  [[ -n "${KEEP:-}" ]] || rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
export PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 PGOPTIONS='-c client_min_messages=warning'
secret() { python3 -c 'import secrets;print(secrets.token_urlsafe(24))'; }

# --- Clúster: superusuario por socket privado (trust local), roles por TCP con SCRAM.
initdb -D "$WORK/pg" --auth-local=trust --auth-host=scram-sha-256 --no-locale -E UTF8 >/dev/null
pg_ctl -D "$WORK/pg" -o "-F -p $PORT -h 127.0.0.1 -k $WORK -c password_encryption=scram-sha-256" -l "$WORK/pg.log" -w start >/dev/null
SOCKET="$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$WORK")"
export ADMIN_SUPERUSER_URL="postgresql://$(id -un)@$SOCKET:$PORT"
super() { psql "$ADMIN_SUPERUSER_URL/${1:-postgres}" -Xq -v ON_ERROR_STOP=1 "${@:2}"; }
MIGRATOR_PW="$(secret)"; APP_PW="$(secret)"; BACKUP_PW="$(secret)"
super postgres <<SQL
CREATE ROLE algocredito_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '$MIGRATOR_PW';
CREATE ROLE algocredito_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '$APP_PW';
CREATE ROLE algocredito_backup LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS PASSWORD '$BACKUP_PW';
CREATE DATABASE algocredito OWNER algocredito_migrator TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C';
SQL
MIGRATOR_URL="postgresql://algocredito_migrator:$MIGRATOR_PW@127.0.0.1:$PORT/algocredito"
APP_URL="postgresql://algocredito_app:$APP_PW@127.0.0.1:$PORT/algocredito"
app_baseline_artifact_verified "$ROOT/database" algocredito_baseline_v177.backup
pg_restore --exit-on-error --no-owner --no-privileges --dbname="$MIGRATOR_URL" "$ROOT/database/algocredito_baseline_v177.backup"
psql "$MIGRATOR_URL" -Xq -v ON_ERROR_STOP=1 -c "INSERT INTO organizations(name,slug,legal_name) VALUES('Ensayo despliegue','ensayo-despliegue','Ensayo despliegue SRL')"
fingerprint() { psql "$ADMIN_SUPERUSER_URL/algocredito" -XAtq -v ON_ERROR_STOP=1 <<'SQL' | python3 -c 'import hashlib,sys;print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest())'
SET TIME ZONE 'UTC';
SELECT format('SELECT %L||'':''||md5(coalesce(string_agg(to_jsonb(t)::text,''|'' ORDER BY to_jsonb(t)::text),'''')) FROM public.%I t',tablename,tablename)
 FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('schema_migrations') AND tablename NOT LIKE 'platform_admin%' AND tablename NOT LIKE 'admin_%' AND tablename<>'password_recovery_tokens' ORDER BY tablename
\gexec
SQL
}
BEFORE="$(fingerprint)"

# --- Principal 177→179 con el migrador oficial (como update.sh en mantenimiento).
mkdir -p "$PREFIX/etc/algocredito" "$PREFIX/var/lib/algocredito/private-files" "$WORK/bin" "$WORK/migrate-log"
printf 'MIGRATION_DATABASE_URL=%s\n' "$MIGRATOR_URL" > "$PREFIX/etc/algocredito/migration.env"
printf 'DATABASE_URL=%s\nAPP_DB_ROLE=algocredito_app\nFILE_STORAGE_ROOT=%s\n' "$APP_URL" "$PREFIX/var/lib/algocredito/private-files" > "$PREFIX/etc/algocredito/algocredito.env"
chmod 600 "$PREFIX"/etc/algocredito/*.env
cat > "$WORK/bin/systemctl" <<'SH'
#!/usr/bin/env bash
[[ "$1" != show ]] || { echo loaded; exit 0; }; [[ "$1" != is-active ]] || exit 3; exit 1
SH
chmod +x "$WORK/bin/systemctl"
env -u DATABASE_URL -u MIGRATION_DATABASE_URL PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" \
  MIGRATION_ENV="$PREFIX/etc/algocredito/migration.env" APP_ENV="$PREFIX/etc/algocredito/algocredito.env" MIGRATION_LOG_DIR="$WORK/migrate-log" \
  bash "$ROOT/deployment/scripts/migrate.sh" --maintenance-window "$ROOT/database" > "$WORK/migrate.log" 2>&1 || { tail -30 "$WORK/migrate.log"; fail "migrate.sh 177→179"; }
[[ "$(psql "$MIGRATOR_URL" -XAtc 'SELECT max(version) FROM schema_migrations')" == 179 ]] || fail "principal no quedó en 179"
[[ "$(fingerprint)" == "$BEFORE" ]] || fail "la huella financiera/comercial cambió con 177→179"
pass "principal 177→179 por el migrador oficial en mantenimiento; huella de datos idéntica"

# --- admin-deploy.sh real, en un prefijo, con el proceso node real como servicio.
export APP_DEPLOY_SELFTEST=1 APP_ROOT_PREFIX="$PREFIX" APP_SLUG=algocredito APP_INSTANCE_ANCHOR="$WORK/none"
export ADMIN_DB_PORT="$PORT" ADMIN_API_PORT="$API_PORT" ADMIN_DEPLOY_ACCEPT_DIRTY_PACKAGE=1 ADMIN_SELFTEST_SERVICE="$WORK/service.sh"
ENVF="$PREFIX/etc/algocredito-admin/admin.env"
cat > "$WORK/service.sh" <<SH
#!/usr/bin/env bash
pidfile="$WORK/admin.pid"
# Como systemd: SIGTERM, espera hasta 20 s y SIGKILL; restart no arranca hasta que el anterior salió.
stop() { if [[ -f "\$pidfile" ]]; then pid="\$(cat "\$pidfile")"; kill "\$pid" 2>/dev/null || true
  for _ in \$(seq 1 200); do kill -0 "\$pid" 2>/dev/null || break; sleep 0.1; done; kill -9 "\$pid" 2>/dev/null || true; rm -f "\$pidfile"; fi; }
case "\$1" in
  restart) stop; release="\$(python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$PREFIX/opt/algocredito-admin/current")"
    cd "\$release/backend"; DOTENV_CONFIG_PATH="$ENVF" NODE_ENV=production nohup node dist/admin/server.js >> "$WORK/admin-api.log" 2>&1 &
    echo \$! > "\$pidfile" ;;
  stop) stop ;;
  enable) echo enabled > "$WORK/enabled" ;;
  cwd) [[ -f "\$pidfile" ]] && kill -0 "\$(cat "\$pidfile")" 2>/dev/null && lsof -a -p "\$(cat "\$pidfile")" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' ;;
esac
SH
chmod +x "$WORK/service.sh"

mkdir -p "$WORK/pkg"; tar -xzf "$PACKAGE" -C "$WORK/pkg"
PKG_A="$(cd "$WORK/pkg"/* && pwd)"
TOOL="$PKG_A/admin-deploy.sh"
deploy() { "$TOOL" "$@"; }

deploy verify-package --package "$PACKAGE" > "$WORK/verify.log" || fail "verify-package del .tar.gz"
grep -q 'PASS paquete' "$WORK/verify.log" && pass "paquete .tar.gz: checksum externo, SHA256SUMS exhaustivo, sin secretos"
cp -R "$PKG_A" "$WORK/tampered"; printf '\n// alterado\n' >> "$WORK/tampered/backend/dist/admin/server.js"
if deploy verify-package --package "$WORK/tampered" >/dev/null 2>&1; then fail "aceptó un paquete alterado"; fi
pass "paquete alterado (un archivo del API) rechazado"
if python3 - "$PKG_A/ADMIN-RELEASE.json" <<'PYCLEAN'
import json,sys
raise SystemExit(0 if json.load(open(sys.argv[1]))['gitDirty'] is False else 1)
PYCLEAN
then
  ADMIN_DEPLOY_ACCEPT_DIRTY_PACKAGE=0 deploy verify-package --package "$PKG_A" >/dev/null || fail "rechazó un paquete limpio sin override"
  APP_DEPLOY_SELFTEST=0 ADMIN_DEPLOY_ACCEPT_DIRTY_PACKAGE=0 deploy verify-package --package "$PKG_A" >/dev/null || fail "rechazó un paquete limpio fuera de selftest"
  pass "paquete limpio aceptado sin excepción dirty, también fuera de selftest"
fi
# El negativo debe probar un input dirty, incluso cuando el paquete real ya es limpio.
# Solo se degrada una copia temporal; nunca se modifica el archivo productivo.
cp -R "$PKG_A" "$WORK/dirty-fixture"
python3 - "$WORK/dirty-fixture/ADMIN-RELEASE.json" <<'PYDIRTY'
import json,sys
path=sys.argv[1];data=json.load(open(path));data['gitDirty']=True
with open(path,'w') as stream:json.dump(data,stream)
PYDIRTY
if ADMIN_DEPLOY_ACCEPT_DIRTY_PACKAGE=0 deploy verify-package --package "$WORK/dirty-fixture" >/dev/null 2>&1; then fail "aceptó gitDirty fuera de ensayo"; fi
if APP_DEPLOY_SELFTEST=0 ADMIN_DEPLOY_ACCEPT_DIRTY_PACKAGE=1 deploy verify-package --package "$WORK/dirty-fixture" >/dev/null 2>&1;then fail "override de paquete dirty fuera de selftest";fi
pass "paquete gitDirty rechazado salvo en ensayo desechable explícito"

deploy preflight --package "$PKG_A" > "$WORK/preflight.log" || { cat "$WORK/preflight.log"; fail "preflight"; }
grep -q 'PASS principal: schema' "$WORK/preflight.log" && pass "preflight: Node, psql17, Jinja2, principal 179, puerto y espacio"

deploy install --package "$PKG_A" --public-origin https://admin.algocredito.internal --allowed-cidrs 10.32.200.0/24 --public-web-url https://credito.example.test > "$WORK/dry.log"
[[ ! -e "$PREFIX/opt/algocredito-admin" && ! -e "$ENVF" ]] || fail "la simulación dejó cambios"
[[ -z "$(super postgres -Atc "SELECT 1 FROM pg_roles WHERE rolname LIKE 'algocredito_admin%'")" ]] || fail "la simulación creó roles"
pass "install sin --apply: plan impreso, ningún archivo, rol ni base creados"
set +e; deploy install --package "$PKG_A" --apply >/dev/null 2>&1; status=$?; set -e
[[ "$status" == 64 ]] || fail "install --apply sin --confirm debía terminar 64 (fue $status)"
pass "install --apply sin --confirm inequívoca rechazado (64)"

deploy install --package "$PKG_A" --apply --confirm algocredito-admin --public-origin https://admin.algocredito.internal \
  --allowed-cidrs 10.32.200.0/24 --public-web-url https://credito.example.test > "$WORK/install.log" 2>&1 || { cat "$WORK/install.log"; fail "install"; }
grep -q 'INSTALADO' "$WORK/install.log" && [[ -f "$WORK/enabled" ]] || fail "install no terminó sano/habilitado"
[[ "$(stat -f '%Lp' "$ENVF" 2>/dev/null || stat -c '%a' "$ENVF")" == 640 && "$(stat -f '%Lp' "$PREFIX/etc/algocredito-admin/admin-db.env" 2>/dev/null || stat -c '%a' "$PREFIX/etc/algocredito-admin/admin-db.env")" == 600 ]] || fail "permisos de entornos"
! grep -qE '^(JWT_SECRET|DATABASE_URL|MFA_ENCRYPTION_KEY|REFRESH_TOKEN_PEPPER|INTERNAL_PLATFORM_[A-Z_]*)=' "$ENVF" || fail "secretos públicos en el entorno Admin"
pass "install: roles/base Admin, schema2, privilegios, aislamiento, release, unidad, salud 200 y habilitado"
super postgres -Atc "SELECT rolname||':'||rolsuper||rolbypassrls||rolcreatedb||rolcreaterole||rolinherit FROM pg_roles WHERE rolname LIKE 'algocredito_admin%' ORDER BY 1" > "$WORK/roles.txt"
grep -q 'algocredito_admin_runtime:falsefalsefalsefalsefalse' "$WORK/roles.txt" && grep -q 'algocredito_admin_integration:falsefalsefalsefalsefalse' "$WORK/roles.txt" \
  && grep -q 'algocredito_admin_owner:falsefalsefalsefalsefalse' "$WORK/roles.txt" || { cat "$WORK/roles.txt"; fail "atributos de roles"; }
pass "roles Admin: LOGIN sin SUPERUSER/BYPASSRLS/CREATEDB/CREATEROLE y NOINHERIT"
for secretword in "$MIGRATOR_PW" "$APP_PW"; do ! grep -rqF "$secretword" "$WORK/install.log" "$WORK/preflight.log" || fail "contraseña en salida"; done
pass "ninguna contraseña aparece en la salida de las herramientas"

deploy verify > "$WORK/verify-install.log" || { cat "$WORK/verify-install.log"; fail "verify"; }
pass "verify: release íntegro, entorno válido, salud, schemas y aislamiento ($(grep -c 'PASS' "$WORK/verify-install.log") comprobaciones)"
grep -q 'PASS runtime público → algocredito_admin' "$WORK/verify-install.log" && grep -q 'PASS puente → algocredito_admin' "$WORK/verify-install.log" \
  && grep -q 'PASS runtime Admin → algocredito ' "$WORK/verify-install.log" && grep -q 'PASS puente sin datos financieros' "$WORK/verify-install.log" \
  || { cat "$WORK/verify-install.log"; fail "matriz de conexiones"; }
pass "conexiones reales: runtime público ↛ Admin, puente ↛ Admin, runtime Admin ↛ principal, puente sin finanzas"

code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
[[ "$(code -H 'X-Real-IP: 10.32.200.7' "http://127.0.0.1:$API_PORT/admin-api/health")" == 200 ]] || fail "VPN permitida"
[[ "$(code -H 'X-Real-IP: 203.0.113.9' "http://127.0.0.1:$API_PORT/admin-api/health")" == 403 ]] || fail "red externa"
[[ "$(code "http://127.0.0.1:$API_PORT/admin-api/health")" == 403 ]] || fail "loopback sin cabecera"
[[ "$(code -H 'X-Forwarded-For: 10.32.200.7' "http://127.0.0.1:$API_PORT/admin-api/health")" == 403 ]] || fail "X-Forwarded-For confiado"
pass "filtro de red del API: VPN 10.32.200.0/24 200; externa, loopback directo y X-Forwarded-For 403"

# --- Primer SUPERADMIN por el CLI del release y login real con TOTP.
TOTP_SECRET="$(python3 -c 'import base64,secrets;print(base64.b32encode(secrets.token_bytes(20)).decode())')"
ADMIN_PW="Ensayo-$(secret)-9a!"
CURRENT="$(python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$PREFIX/opt/algocredito-admin/current")"
FIRST_CODE="$(ADMIN_LOGIN_TOTP_SECRET="$TOTP_SECRET" node -e '
const {createHmac}=require("node:crypto");const a="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";let b="";for(const c of process.env.ADMIN_LOGIN_TOTP_SECRET)b+=a.indexOf(c).toString(2).padStart(5,"0");
const k=Buffer.from(b.match(/.{8}/g).map(x=>parseInt(x,2)));const n=Buffer.alloc(8);n.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
const h=createHmac("sha1",k).update(n).digest();const o=h[19]&15;console.log(String((h.readUInt32BE(o)&0x7fffffff)%1e6).padStart(6,"0"));')"
printf '%s\n%s\n' "$ADMIN_PW" "$FIRST_CODE" | (cd "$CURRENT/backend" && DOTENV_CONFIG_PATH="$ENVF" NODE_ENV=test node dist/admin/cli.js bootstrap \
  --email ensayo@platform.test --name 'Ensayo Superadmin' --totp-secret "$TOTP_SECRET") > "$WORK/bootstrap.log" 2>&1 || { cat "$WORK/bootstrap.log"; fail "bootstrap"; }
grep -q '"role":"SUPERADMIN"' "$WORK/bootstrap.log" || fail "bootstrap sin SUPERADMIN"
if printf 'x\n' | (cd "$CURRENT/backend" && DOTENV_CONFIG_PATH="$ENVF" NODE_ENV=test node dist/admin/cli.js bootstrap --email otro@platform.test --name 'Otro') >/dev/null 2>&1; then fail "segundo bootstrap"; fi
pass "primer SUPERADMIN por el CLI del release (una sola vez; un segundo alta se rechaza)"
LOGIN="$(ADMIN_LOGIN_PASSWORD="$ADMIN_PW" ADMIN_LOGIN_TOTP_SECRET="$TOTP_SECRET" node "$ROOT/deployment/tests/helpers/admin-deploy-login.mjs" \
  "$API_PORT" https://admin.algocredito.internal ensayo@platform.test 10.32.200.7)"
echo "$LOGIN" | python3 -c 'import json,sys;r=json.load(sys.stdin);assert r["login"]==200 and r["mfa"]==200 and r["session"]==200 and r["secureCookie"] and r["tenants"]==200 and r["platformStatus"]==200 and r["mutationWithoutCsrf"]==403 and r["logout"] in (200,204) and r["afterLogout"]==401, r' \
  || fail "login/MFA/puente: $LOGIN"
pass "login contraseña+TOTP, cookie Secure/HttpOnly, sesión, /tenants por el puente, CSRF exigido en mutaciones y logout ($LOGIN)"

# --- Respaldo y ensayo de restauración (incluido uno alterado).
"$WORK/service.sh" stop
PAIR_ACTOR="$(super algocredito_admin -Atqc "SELECT id FROM platform_admin_users WHERE email='ensayo@platform.test'")"
super algocredito_admin -c "INSERT INTO platform_admin_integration_commands(command_key,operation,actor_id,request_fingerprint) VALUES('mvp-pair-proof','REHEARSAL_NO_FINANCIAL_EFFECT','$PAIR_ACTOR',repeat('a',64))"
super algocredito -c "INSERT INTO admin_integration_receipts(command_key,operation,actor_id,request_fingerprint,result) VALUES('mvp-pair-proof','REHEARSAL_NO_FINANCIAL_EFFECT','$PAIR_ACTOR',repeat('a',64),'{}')"
pg_dump -Fc --no-owner --no-privileges --dbname="$ADMIN_SUPERUSER_URL/algocredito" --file="$WORK/principal.dump"
deploy backup --apply --confirm algocredito-admin --principal-backup "$WORK/principal.dump" > "$WORK/backup.log" || { cat "$WORK/backup.log"; fail "backup"; }
BACKUP="$(sed -nE 's/.*respaldo Admin: ([^ ]+) .*/\1/p' "$WORK/backup.log")"
[[ -f "$BACKUP/manifest.json" && -f "$BACKUP/admin.dump" && -f "$BACKUP/roles.sql" ]] || fail "respaldo incompleto"
! grep -q 'PASSWORD' "$BACKUP/roles.sql" || fail "roles.sql con contraseñas"
deploy restore-rehearsal --from "$BACKUP" > "$WORK/restore.log" || { cat "$WORK/restore.log"; fail "restore-rehearsal"; }
grep -q 'RESTAURACIÓN ENSAYADA: PASS' "$WORK/restore.log" && pass "backup (dump, roles sin contraseñas, configuración, manifiesto) y restauración ensayada: verify y huellas idénticas"
cp -R "$BACKUP" "$WORK/bad-backup"; printf 'x' >> "$WORK/bad-backup/admin.dump"
if deploy restore-rehearsal --from "$WORK/bad-backup" >/dev/null 2>&1; then fail "aceptó un respaldo alterado"; fi
pass "respaldo alterado rechazado antes de restaurar"

# Checksums válidos no bastan para un par tomado en momentos incompatibles.
super postgres -c 'CREATE DATABASE bad_pair_source TEMPLATE algocredito'
super bad_pair_source -c "INSERT INTO admin_integration_receipts(command_key,operation,actor_id,request_fingerprint,result) VALUES('orphan-receipt','REHEARSAL_NO_FINANCIAL_EFFECT','$PAIR_ACTOR',repeat('b',64),'{}')"
pg_dump -Fc --no-owner --no-privileges --dbname="$ADMIN_SUPERUSER_URL/bad_pair_source" --file="$WORK/inconsistent-principal.dump"
cp -R "$BACKUP" "$WORK/inconsistent-pair"
python3 - "$WORK/inconsistent-pair/manifest.json" "$WORK/inconsistent-principal.dump" <<'PYPAIR'
import json,hashlib,sys
p,dump=sys.argv[1:];m=json.load(open(p));m['principalBackup']={'path':dump,'sha256':hashlib.sha256(open(dump,'rb').read()).hexdigest()};json.dump(m,open(p,'w'))
PYPAIR
if deploy restore-rehearsal --from "$WORK/inconsistent-pair" > "$WORK/inconsistent-pair.log" 2>&1;then fail "aceptó recibo principal sin intención Admin";fi
grep -q 'recibo principal sin intención administrativa compatible' "$WORK/inconsistent-pair.log" || { cat "$WORK/inconsistent-pair.log";fail "no comprobó coherencia del par"; }
pass "par con checksums válidos pero recibo huérfano rechazado"
mv "$WORK/principal.dump" "$WORK/principal.saved"
if deploy restore-rehearsal --from "$BACKUP" >/dev/null 2>&1;then fail "aceptó un par sin respaldo principal";fi
mv "$WORK/principal.saved" "$WORK/principal.dump"
pass "par sin respaldo principal rechazado; ambas bases restauradas y recibos cotejados en ensayo aislado"
"$WORK/service.sh" restart
# --- Update B, update C roto (vuelta automática), rollback.
reseal() { # reseal ORIGEN DESTINO_PADRE MODIFICACION -> imprime tar.gz
  python3 - "$@" <<'PY'
import hashlib, json, os, shutil, sys, tarfile
source, parent, change = sys.argv[1:4]
staging = os.path.join(parent, "staging"); shutil.rmtree(staging, ignore_errors=True); shutil.copytree(source, staging)
if change == "frontend":
    open(os.path.join(staging, "frontend-admin", "index.html"), "a").write("\n<!-- ensayo B -->\n")
else:
    path = os.path.join(staging, "backend", "dist", "admin", "server.js")
    body = open(path).read(); open(path, "w").write("throw new Error('release C roto de ensayo');\n" + body)
lines = []
for d, _, files in os.walk(staging):
    for f in files:
        rel = os.path.relpath(os.path.join(d, f), staging)
        if rel not in ("ADMIN-RELEASE.json", "SHA256SUMS", ".ready"):
            lines.append(f"{hashlib.sha256(open(os.path.join(d, f), 'rb').read()).hexdigest()}  {rel}\n")
content = "".join(sorted(lines, key=lambda l: l.split("  ", 1)[1].encode())).encode()
open(os.path.join(staging, "SHA256SUMS"), "wb").write(content)
sha = hashlib.sha256(content).hexdigest()
release = json.load(open(os.path.join(staging, "ADMIN-RELEASE.json")))
release.update(contentSha256=sha, releaseId=f"{release['productVersion']}-admin-{sha[:12]}")
json.dump(release, open(os.path.join(staging, "ADMIN-RELEASE.json"), "w"), indent=2)
name = f"algocredito-admin-{release['releaseId']}"
os.rename(staging, os.path.join(parent, name))
archive = os.path.join(parent, name + ".tar.gz")
with tarfile.open(archive, "w:gz") as tar:
    tar.add(os.path.join(parent, name), arcname=name)
open(archive + ".sha256", "w").write(f"{hashlib.sha256(open(archive, 'rb').read()).hexdigest()}  {name}.tar.gz\n")
print(archive)
PY
}
mkdir -p "$WORK/b" "$WORK/c"
PKG_B="$(reseal "$PKG_A" "$WORK/b" frontend)"; PKG_C="$(reseal "$PKG_A" "$WORK/c" backend)"
# Configuración de red previa: el upgrade no debe reemitir TLS ni tocar estas rutas.
mkdir -p "$PREFIX/etc/algocredito-admin/tls" "$PREFIX/etc/nginx/sites-available" "$PREFIX/etc/nftables.d"
printf 'synthetic certificate retained\n' > "$PREFIX/etc/algocredito-admin/tls/server.crt"
printf 'synthetic private key retained\n' > "$PREFIX/etc/algocredito-admin/tls/server.key"
chmod 600 "$PREFIX/etc/algocredito-admin/tls/server.key"
python3 - "$PREFIX/etc/algocredito-admin" <<'PYNETSETTINGS'
import json,pathlib,sys
root=pathlib.Path(sys.argv[1]);(root/'network-settings.json').write_text(json.dumps({'listen':['10.32.200.1'],'serverName':'admin.algocredito.internal','tlsCert':str(root/'tls/server.crt'),'tlsKey':str(root/'tls/server.key')}))
PYNETSETTINGS
printf 'synthetic private vhost retained\n' > "$PREFIX/etc/nginx/sites-available/algocredito-admin.conf"
printf 'synthetic nftables retained\n' > "$PREFIX/etc/nftables.d/algocredito-admin.nft"
printf 'synthetic network service retained\n' > "$PREFIX/etc/systemd/system/algocredito-admin-network.service"
# Optional channel configuration survives release changes and is included in private backups.
node -e 'const c=require("node:crypto");process.stdout.write(JSON.stringify({secret:c.randomBytes(32).toString("base64url"),expiresAt:new Date(Date.now()+3600000).toISOString()}))' > "$PREFIX/etc/algocredito-admin/institution-evidence.json"
chmod 600 "$PREFIX/etc/algocredito-admin/institution-evidence.json"
printf '\nINSTITUTION_EVIDENCE_SOCKET=%s\nINSTITUTION_EVIDENCE_KEY_FILE=%s\n' "$WORK/absent-custodian.sock" "$PREFIX/etc/algocredito-admin/institution-evidence.json" >> "$ENVF"
mkdir -p "$PREFIX/etc/systemd/system/algocredito-admin.service.d"
printf '[Service]\nSupplementaryGroups=algocredito-evidence\n' > "$PREFIX/etc/systemd/system/algocredito-admin.service.d/institution-evidence.conf"
network_fingerprint() {
  python3 - "$PREFIX/etc" <<'PYNET'
import hashlib,os,pathlib,sys
root=pathlib.Path(sys.argv[1]);digest=hashlib.sha256()
for path in sorted(root.rglob('*')):
 if path.is_file() and (str(path.relative_to(root)).startswith(('algocredito-admin/','nginx/','nftables.d/')) or path.name=='algocredito-admin-network.service'):
  digest.update(str(path.relative_to(root)).encode());digest.update(str(path.stat().st_mode & 0o777).encode());digest.update(path.read_bytes())
print(digest.hexdigest())
PYNET
}
NETWORK_BEFORE="$(network_fingerprint)"
mv "$PREFIX/etc/algocredito-admin/network-settings.json" "$WORK/network-settings-held"
cp -p "$PREFIX/etc/nginx/sites-available/algocredito-admin.conf" "$WORK/private-site-held"
printf 'ssl_certificate %s;\nssl_certificate_key %s;\n' "$PREFIX/etc/algocredito-admin/tls/server.crt" "$PREFIX/etc/algocredito-admin/tls/server.key" > "$PREFIX/etc/nginx/sites-available/algocredito-admin.conf"
deploy backup --apply --confirm algocredito-admin > "$WORK/legacy-network-backup.log" || { cat "$WORK/legacy-network-backup.log"; fail "respaldo de instalación manual anterior"; }
LEGACY_BACKUP="$(sed -nE 's/.*respaldo Admin: ([^ ]+) .*/\1/p' "$WORK/legacy-network-backup.log")"
cmp "$PREFIX/etc/algocredito-admin/tls/server.key" "$LEGACY_BACKUP/tls-key.pem" || fail "no respaldó clave del vhost anterior"
mv "$WORK/network-settings-held" "$PREFIX/etc/algocredito-admin/network-settings.json"
cp -p "$WORK/private-site-held" "$PREFIX/etc/nginx/sites-available/algocredito-admin.conf"
[[ "$(network_fingerprint)" == "$NETWORK_BEFORE" ]] || fail "respaldo de red anterior cambió configuración"
pass "instalación manual anterior: TLS se respalda leyendo el vhost, sin exigir ni crear nueva configuración"
if deploy update --package "$PKG_B" --apply --confirm algocredito-admin --allowed-cidrs 10.50.0.0/24 > "$WORK/update-network-rejected.log" 2>&1; then fail "update aceptó cambiar redes"; fi
[[ "$(network_fingerprint)" == "$NETWORK_BEFORE" ]] || fail "rechazo de cambio de red dejó efectos"
pass "update rechaza cambios de red antes de modificar archivos o credenciales"
ID_A="$(basename "$CURRENT")"
deploy update --package "$PKG_B" > "$WORK/update-dry.log"
[[ "$(basename "$(python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$PREFIX/opt/algocredito-admin/current")")" == "$ID_A" ]] || fail "update simulado cambió current"
deploy update --package "$PKG_B" --apply --confirm algocredito-admin > "$WORK/update-b.log" 2>&1 || { cat "$WORK/update-b.log"; fail "update B"; }
ID_B="$(basename "$(python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$PREFIX/opt/algocredito-admin/current")")"
[[ "$ID_B" != "$ID_A" ]] && grep -q 'ACTUALIZADO' "$WORK/update-b.log" && ls "$PREFIX/var/backups/algocredito-admin" | grep -q pre-update || fail "update B"
pass "update independiente A→B: respaldo previo, release nuevo, salud 200 (público sin tocar)"
deploy update --package "$PKG_B" --apply --confirm algocredito-admin | grep -q NO_CHANGE || fail "repetir update"
pass "repetir el mismo update: NO_CHANGE"
set +e; deploy update --package "$PKG_C" --apply --confirm algocredito-admin > "$WORK/update-c.log" 2>&1; status=$?; set -e
CUR="$(basename "$(python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$PREFIX/opt/algocredito-admin/current")")"
[[ "$status" == 2 && "$CUR" == "$ID_B" ]] || { cat "$WORK/update-c.log"; fail "update C roto debía volver solo a B (status $status, current $CUR)"; }
[[ "$(code -H 'X-Real-IP: 10.32.200.7' "http://127.0.0.1:$API_PORT/admin-api/health")" == 200 ]] || fail "B no quedó sano tras la vuelta"
pass "update C que no arranca: vuelta automática a B, sano (sin migración Admin, sin DOWN)"
deploy rollback --apply --confirm algocredito-admin > "$WORK/rollback.log" 2>&1 || { cat "$WORK/rollback.log"; fail "rollback"; }
CUR="$(basename "$(python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$PREFIX/opt/algocredito-admin/current")")"
[[ "$CUR" == "$ID_A" ]] || fail "rollback debía activar A (activo $CUR)"
deploy rollback --apply --confirm algocredito-admin > /dev/null 2>&1 || fail "segundo rollback"
CUR="$(basename "$(python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$PREFIX/opt/algocredito-admin/current")")"
[[ "$CUR" == "$ID_B" ]] || fail "repetir rollback debía volver a B"
pass "rollback de artefactos compatible (Admin1/principal179) B→A y repetido A→B, salud en cada paso"
[[ "$(network_fingerprint)" == "$NETWORK_BEFORE" ]] || fail "upgrade/recuperación/rollback modificó entorno, TLS, red o credenciales"
pass "upgrade, NO_CHANGE, fallo con recuperación y rollback conservan bytes/permisos de env, TLS, Nginx, redes y servicio de filtro"
python3 - "$PREFIX/var/backups/algocredito-admin" <<'PYTLSBACKUP' || fail "el respaldo del upgrade omitió TLS/configuración de red"
import hashlib,json,pathlib,sys
backups=list(pathlib.Path(sys.argv[1]).glob('*pre-update*'))
assert backups
for backup in backups:
 manifest=json.loads((backup/'manifest.json').read_text())
 for name in ('tls-cert.pem','tls-key.pem','config-network-settings.json','config-algocredito-admin-network.service','institution-evidence.json','config-institution-evidence.conf'):
  path=backup/name
  assert path.is_file() and (path.stat().st_mode & 0o777)==0o600,name
  assert manifest['files'][name]==hashlib.sha256(path.read_bytes()).hexdigest(),name
PYTLSBACKUP
pass "respaldo de upgrade incluye TLS, red, unidad y clave/drop-in documental, con modo0600 y checksums"
mv "$PREFIX/etc/algocredito-admin/tls/server.key" "$WORK/tls-key-held"
if deploy update --package "$PKG_C" --apply --confirm algocredito-admin > "$WORK/update-missing-tls.log" 2>&1; then fail "upgrade sin respaldo de clave TLS"; fi
mv "$WORK/tls-key-held" "$PREFIX/etc/algocredito-admin/tls/server.key"
grep -q 'Respaldo incompleto' "$WORK/update-missing-tls.log" || { cat "$WORK/update-missing-tls.log"; fail "no verificó respaldo TLS"; }
[[ "$(network_fingerprint)" == "$NETWORK_BEFORE" ]] || fail "backup fallido cambió la configuración"
[[ "$(basename "$(python3 -c 'import os,sys;print(os.path.realpath(sys.argv[1]))' "$PREFIX/opt/algocredito-admin/current")")" == "$ID_B" ]] || fail "backup incompleto cambió el release"
pass "si falta TLS registrado, el upgrade se detiene antes de cambiar release, credenciales o configuración"

# --- Fallos y deriva.
super postgres -c "CREATE DATABASE algocredito_viejo OWNER algocredito_migrator" >/dev/null
psql "postgresql://algocredito_migrator:$MIGRATOR_PW@127.0.0.1:$PORT/algocredito_viejo" -Xq -c 'CREATE TABLE schema_migrations(version int); INSERT INTO schema_migrations VALUES (177)'
OLD="postgresql://algocredito_migrator:$MIGRATOR_PW@127.0.0.1:$PORT/algocredito_viejo"
if ADMIN_PRINCIPAL_MIGRATION_URL="$OLD" deploy check-schemas >/dev/null 2>&1; then fail "check-schemas aceptó principal 177"; fi
if ADMIN_PRINCIPAL_MIGRATION_URL="$OLD" deploy migrate-db --apply --confirm algocredito-admin >/dev/null 2>&1; then fail "migrate-db sobre principal 177"; fi
pass "principal en 177: check-schemas FAIL y migrate-db se niega (actualizar antes el público)"
psql "$OLD" -Xq -c 'UPDATE schema_migrations SET version=175'
if ADMIN_PRINCIPAL_MIGRATION_URL="$OLD" deploy check-schemas >/dev/null 2>&1; then fail "check-schemas aceptó principal 175"; fi
if ADMIN_PRINCIPAL_MIGRATION_URL="$OLD" deploy migrate-db --apply --confirm algocredito-admin >/dev/null 2>&1; then fail "migrate-db sobre principal 175"; fi
pass "principal en 175: Admin rechaza schemas/migración; no puede instalarse con el paquete público antiguo"
super algocredito -c 'GRANT SELECT ON loans TO algocredito_admin_integration'
if deploy check-isolation > "$WORK/drift.log" 2>&1; then fail "no detectó privilegio financiero del puente"; fi
grep -q 'FAIL puente sin datos financieros' "$WORK/drift.log" || fail "deriva no señalada"
super algocredito -c 'REVOKE SELECT ON loans FROM algocredito_admin_integration'
super postgres -c 'GRANT CONNECT ON DATABASE algocredito_admin TO algocredito_app'
if deploy check-isolation >/dev/null 2>&1; then fail "no detectó CONNECT del runtime público a Admin"; fi
super postgres -c 'REVOKE CONNECT ON DATABASE algocredito_admin FROM algocredito_app'
deploy check-isolation >/dev/null || fail "aislamiento tras corregir"
pass "permisos indebidos detectados (puente→loans, runtime público→Admin) y PASS tras revertirlos"
cp "$ENVF" "$WORK/env.bak"; printf 'JWT_SECRET=no-pertenece-al-panel-0000000000\n' >> "$ENVF"
if deploy verify >/dev/null 2>&1; then fail "verify aceptó JWT_SECRET en el entorno Admin"; fi
cp "$WORK/env.bak" "$ENVF"
pass "entorno Admin con secreto del API público: verify FAIL"
# Una actualización posterior del público (migrador + privilegios runtime, sin pendientes) no deshace el puente.
env -u DATABASE_URL -u MIGRATION_DATABASE_URL PATH="$WORK/bin:$PATH" APP_MIGRATE_SELFTEST=1 APP_INSTANCE_ANCHOR="$WORK/none" \
  MIGRATION_ENV="$PREFIX/etc/algocredito/migration.env" APP_ENV="$PREFIX/etc/algocredito/algocredito.env" MIGRATION_LOG_DIR="$WORK/migrate-log" \
  bash "$ROOT/deployment/scripts/migrate.sh" --maintenance-window "$ROOT/database" > "$WORK/migrate-again.log" 2>&1 || { tail -20 "$WORK/migrate-again.log"; fail "migrate.sh repetido"; }
deploy check-isolation > "$WORK/after-public.log" || { cat "$WORK/after-public.log"; fail "aislamiento tras actualizar el público"; }
grep -q 'PASS puente con sus privilegios' "$WORK/after-public.log" || fail "puente sin privilegios tras actualizar el público"
psql "postgresql://algocredito_backup:$BACKUP_PW@127.0.0.1:$PORT/algocredito" -XAtqc 'SELECT 1' >/dev/null || fail "el rol de respaldo público perdió CONNECT"
if psql "postgresql://algocredito_backup:$BACKUP_PW@127.0.0.1:$PORT/algocredito_admin" -XAtqc 'SELECT 1' >/dev/null 2>&1; then fail "respaldo público conecta a Admin"; fi
pass "repetir el migrador público (privilegios runtime) conserva puente, aislamiento y CONNECT; respaldo público ↛ Admin"
deploy migrate-db --apply --confirm algocredito-admin > "$WORK/remigrate.log" 2>&1 || { cat "$WORK/remigrate.log"; fail "migrate-db repetido"; }
grep -q 'no migraciones pendientes' "$WORK/remigrate.log" || fail "repetición de migrate-db"
pass "migrate-db repetido: schema2/checksums sin cambios, privilegios idempotentes"
deploy provision-db --apply --confirm algocredito-admin > "$WORK/reprovision.log" 2>&1 || fail "provision-db repetido"
grep -q 'credencial conservada' "$WORK/reprovision.log" && deploy check-isolation >/dev/null || fail "provision-db repetido cambió credenciales"
pass "provision-db repetido: atributos reafirmados, credenciales conservadas"

[[ "$(fingerprint)" == "$BEFORE" ]] || fail "huella de datos de la base principal cambió durante el despliegue Admin"
pass "huella de todas las tablas de la base principal idéntica al origen tras todo el despliegue Admin"

# --- API público del mismo build sobre 179 (readiness).
# (Después de arrancar el API público sus workers escriben su estado operativo: ya no se compara la huella completa.)
pushd "$CURRENT/backend" >/dev/null
DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test APP_TEST_DISPOSABLE_DATABASE=1 DATABASE_URL="$APP_URL" PORT="$PUBLIC_PORT" \
  JWT_SECRET=ensayo-despliegue-solo-local-nunca-produccion-0001 nohup node dist/server.js > "$WORK/public.log" 2>&1 &
echo $! > "$WORK/public.pid"
popd >/dev/null
for _ in $(seq 1 60); do [[ "$(code "http://127.0.0.1:$PUBLIC_PORT/api/health/readiness")" == 200 ]] && break; sleep 0.5; done
READY="$(curl -s "http://127.0.0.1:$PUBLIC_PORT/api/health/readiness")"
echo "$READY" | grep -q '179' && [[ "$(code "http://127.0.0.1:$PUBLIC_PORT/api/health/readiness")" == 200 ]] || { tail -20 "$WORK/public.log"; fail "readiness público: $READY"; }
[[ "$(code "http://127.0.0.1:$PUBLIC_PORT/admin-api/health")" == 404 ]] || fail "el API público expone /admin-api"
pass "API público (runtime algocredito_app) readiness 200 sobre 179; no sirve /admin-api"
echo "Resultado: PASS ($PASSES comprobaciones)"
