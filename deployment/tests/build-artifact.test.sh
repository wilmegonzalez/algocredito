#!/usr/bin/env bash
#
# build-artifact.sh y lib/artifact.sh: qué lleva cada artifact, y qué no.
#
# Se ejecuta el build-artifact.sh real sobre un árbol de fuentes simulado que
# lleva a propósito todo lo que NO debe viajar (node_modules, .env, src del
# backend, pruebas, volcados, archive/, baselines viejos, claves). npm es un
# doble que produce un dist mínimo; lo que se comprueba es el empaquetado:
# contenido exacto, SHA-256, metadata, determinismo y que un artifact
# manipulado o con rutas peligrosas no se acepta ni se desempaqueta.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
SCRIPTS="$REPO_ROOT/deployment/scripts"

fail() { printf 'FALLO artifacts: %s\n' "$*" >&2; exit 1; }
info() { printf '[build-artifact] %s\n' "$*"; }

for tool in python3 rsync node sha256sum; do
  command -v "$tool" >/dev/null || { info "OMITIDA: falta $tool."; exit 0; }
done
[[ $EUID -ne 0 ]] || { info "OMITIDA: build-artifact.sh no compila como root."; exit 0; }

WORK="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/algocredito-build-artifact.XXXXXX")" && pwd -P)"
trap '[[ -n "${KEEP:-}" ]] || rm -rf "$WORK"' EXIT
export CALLS="$WORK/calls.log"
: > "$CALLS"

# --- npm simulado: produce lo mínimo que produciría el build real. ------------
BIN="$WORK/bin"
mkdir -p "$BIN"
cat > "$BIN/npm" <<'EOF'
#!/usr/bin/env bash
echo "npm $* @ ${PWD##*/}" >> "$CALLS"
case "$1 ${2:-}" in
  "ci "*) mkdir -p node_modules/dep; [[ "$*" == *--omit=dev* ]] || mkdir -p node_modules/devdep ;;
  "run build")
    if [[ "${PWD##*/}" == frontend ]]; then
      mkdir -p dist/algocredito-frontend/assets
      printf '<html><head><link rel="stylesheet" href="styles-ABC.css"></head><body><app-root></app-root><script src="main-XYZ.js"></script></body></html>\n' \
        > dist/algocredito-frontend/index.html
      echo 'console.log(1)' > dist/algocredito-frontend/main-XYZ.js
      echo 'body{}' > dist/algocredito-frontend/styles-ABC.css
      echo 'logo' > dist/algocredito-frontend/assets/logo.svg
    else
      mkdir -p dist/core/config
      echo '// server' > dist/server.js
      echo 'export {};' > dist/core/config/environment.js
    fi ;;
esac
exit 0
EOF
chmod +x "$BIN/npm"

# --- Árbol de fuentes con todo lo que no debe viajar. -------------------------
PROJECT="$WORK/project"
mkdir -p "$PROJECT/backend/src/core/security" "$PROJECT/backend/test" "$PROJECT/backend/node_modules/x" \
  "$PROJECT/backend/dist" "$PROJECT/frontend/src" "$PROJECT/frontend/node_modules/y" "$PROJECT/frontend/dist/old" \
  "$PROJECT/database/archive" "$PROJECT/database/ops" "$PROJECT/deployment/scripts" "$PROJECT/deployment/tests"
for component in backend frontend; do
  printf '{"name":"%s","version":"1.4.0","dependencies":{"dep":"1.0.0"}}\n' "$component" > "$PROJECT/$component/package.json"
  printf '{"version":"1.4.0","packages":{"":{"version":"1.4.0"}}}\n' > "$PROJECT/$component/package-lock.json"
  echo 'SECRETO=1' > "$PROJECT/$component/.env"
  echo 'SECRETO=1' > "$PROJECT/$component/.env.production"
done
echo "export const PERMISSIONS = [{ key: 'clients.read' }, { key: 'loans.write' }];" \
  > "$PROJECT/backend/src/core/security/permissions.ts"
# El build del frontend comprueba su copia del contrato de entitlements contra
# la del backend: el artifact frontend tiene que llevarse ese archivo a compilar.
mkdir -p "$PROJECT/backend/src/shared"
echo 'export const ENTITLEMENTS = [];' > "$PROJECT/backend/src/shared/entitlements.contract.ts"
echo 'test' > "$PROJECT/backend/test/a.test.ts"
echo 'cuentas' > "$PROJECT/backend/local-accounts.json"
echo '-----BEGIN PRIVATE KEY-----' > "$PROJECT/backend/servidor.key"
echo 'app' > "$PROJECT/frontend/src/main.ts"
echo 'baseline v137' > "$PROJECT/database/algocredito_baseline_v137.backup"
echo 'baseline viejo' > "$PROJECT/database/algocredito_baseline_v136.backup"
echo 'x' > "$PROJECT/database/algocredito_baseline_v136.backup.sha256"
echo 'volcado' > "$PROJECT/database/archive/viejo.backup"
echo 'volcado' > "$PROJECT/database/copia.dump"
echo 'diag' > "$PROJECT/database/ops/diagnostico.sql"
echo '-- 137' > "$PROJECT/database/algocredito_upgrade_137_x.sql"
echo '-- verify' > "$PROJECT/database/algocredito_verify_137_x.sql"
echo '# base' > "$PROJECT/database/README.md"
echo '#!/bin/sh' > "$PROJECT/database/restore-test-database.sh"
python3 - "$PROJECT/database" <<'PY'
import hashlib, json, sys
root = sys.argv[1]
digest = hashlib.sha256(open(f"{root}/algocredito_baseline_v137.backup", "rb").read()).hexdigest()
json.dump({"formatVersion": 1, "baselineVersion": 137, "artifact": "algocredito_baseline_v137.backup",
           "sha256": digest, "schemaSha256": "0" * 64}, open(f"{root}/algocredito_baseline.json", "w"))
PY
# Strict compatibility metadata for the synthetic package fixture.
python3 - "$SCRIPTS/lib/baseline-compatibility.py" "$PROJECT/database" <<'PYFIXTURE'
import importlib.util,json,pathlib,sys
spec=importlib.util.spec_from_file_location('compat',sys.argv[1]);compat=importlib.util.module_from_spec(spec);spec.loader.exec_module(compat)
r=pathlib.Path(sys.argv[2]);p=r/'algocredito_baseline.json';m=json.load(open(p));m['dataSha256']='0'*64;json.dump(m,open(p,'w'))
f={k:m[k] for k in ('schemaSha256','dataSha256')}
json.dump({'baselines':{str(m['baselineVersion']):f}},open(r/'algocredito_baseline_fingerprints.json','w'))
evidence={'target':{**f,'baselineVersion':m['baselineVersion']},'freshInstall':'PASS',
          'migrationInventorySha256':compat.migration_inventory_digest(r),'baselineUpgrades':[],
          'logsSha256':{'synthetic-test.log':'a'*64}}
report=r.parent/'deployment/reports/baseline-fixture.json'
report.parent.mkdir(parents=True,exist_ok=True)
report.write_text(json.dumps(evidence))
policy={key:evidence[key] for key in ('target','freshInstall','migrationInventorySha256')}
policy.update(formatVersion=1,baselines={str(m['baselineVersion']):{'upgrade':'PASS'}},historyRoutes={},
              releaseEvidenceFormat=1,evidence='deployment/reports/baseline-fixture.json',
              releaseEvidenceSha256=compat.digest(report))
(r/'algocredito_baseline_compatibility.json').write_text(json.dumps(policy))
(r/'algocredito_verify_legacy_modes.json').write_text('{"formatVersion":1,"verifications":{}}')
PYFIXTURE
echo '#!/usr/bin/env bash' > "$PROJECT/deployment/scripts/deploy.sh"
chmod +x "$PROJECT/deployment/scripts/deploy.sh"
echo 'x' > "$PROJECT/deployment/tests/algo.test.sh"
echo '# Deployment' > "$PROJECT/deployment/README.md"

# La compilación corre desde un cwd que puede no ser accesible al usuario de
# build (por ejemplo, el checkout privado del operador). Calcular la huella no
# debe intentar volver a ese directorio al terminar.
source "$SCRIPTS/lib/release.sh"
LOCKED_CWD="$WORK/locked-cwd"
mkdir -m 0700 "$LOCKED_CWD"
if (
  cd "$LOCKED_CWD"
  chmod 000 "$LOCKED_CWD"
  app_release_component_hash "$PROJECT/frontend" >/dev/null
); then
  HASH_WITH_PRIVATE_CWD=ok
else
  HASH_WITH_PRIVATE_CWD=failed
fi
chmod 0700 "$LOCKED_CWD"
[[ "$HASH_WITH_PRIVATE_CWD" == ok ]] \
  || fail "calcular la huella requiere permiso para regresar al cwd llamador"
info "huella: no requiere acceso al cwd privado del operador."

# Repositorio Git real: el manifest toma el commit de aquí, no de un valor escrito.
if [[ "${APP_TEST_DISABLE_GIT_FIXTURE:-0}" != 1 ]] && command -v git >/dev/null; then
  git -C "$PROJECT" init -q
  git -C "$PROJECT" -c user.email=t@example.test -c user.name=t add -A >/dev/null
  git -C "$PROJECT" -c user.email=t@example.test -c user.name=t commit -qm fuente
  EXPECTED_COMMIT="$(git -C "$PROJECT" rev-parse HEAD)"
fi
OUT="$WORK/out"
build() {
  env PATH="$BIN:$PATH" CHROME_BIN=/bin/echo APP_INSTANCE_ANCHOR="$WORK/no-anchor" \
    SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-1700000000}" \
    bash "$SCRIPTS/build-artifact.sh" "$1" --source "$PROJECT" --output "$OUT" 2>"$WORK/build.err" | tail -1
}
contents() {
  python3 -c 'import sys,tarfile
for name in sorted(tarfile.open(sys.argv[1]).getnames()): print(name)' "$1"
}
meta() {
  python3 -c 'import json,sys,tarfile;print(json.load(tarfile.open(sys.argv[1]).extractfile("ARTIFACT.json"))[sys.argv[2]])' "$1" "$2"
}
expect_contents() {
  local artifact="$1" expected="$2" actual
  actual="$(contents "$artifact")"
  [[ "$actual" == "$expected" ]] || {
    diff <(printf '%s\n' "$expected") <(printf '%s\n' "$actual") >&2 || true
    fail "contenido inesperado en ${artifact##*/}"
  }
}
checksum_ok() {
  ( cd "$(dirname "$1")" && sha256sum -c "$(basename "$1").sha256" >/dev/null ) \
    || fail "la suma de ${1##*/} no verifica"
}

# --- frontend -----------------------------------------------------------------
FRONTEND="$(build frontend)" || { cat "$WORK/build.err" >&2; fail "build frontend falló."; }
[[ "${FRONTEND##*/}" =~ ^algocredito-frontend-1\.4\.0-[0-9a-f]{16}\.tar\.gz$ ]] || fail "nombre frontend: ${FRONTEND##*/}"
expect_contents "$FRONTEND" "ARTIFACT.json
frontend
frontend/assets
frontend/assets/logo.svg
frontend/index.html
frontend/main-XYZ.js
frontend/styles-ABC.css"
checksum_ok "$FRONTEND"
[[ "$(meta "$FRONTEND" component)" == frontend && "$(meta "$FRONTEND" version)" == 1.4.0 ]] || fail "metadata frontend"
grep -q 'npm test -- --watch=false --browsers=ChromeHeadless' "$CALLS" || fail "el frontend se empaquetó sin pruebas."
info "frontend: solo los estáticos compilados, con SHA-256 y metadata."

# --- backend ------------------------------------------------------------------
: > "$CALLS"
BACKEND="$(build backend)" || { cat "$WORK/build.err" >&2; fail "build backend falló."; }
[[ "${BACKEND##*/}" =~ ^algocredito-backend-1\.4\.0-[0-9a-f]{16}\.tar\.gz$ ]] || fail "nombre backend: ${BACKEND##*/}"
expect_contents "$BACKEND" "ARTIFACT.json
backend
backend/.permissions.json
backend/dist
backend/dist/core
backend/dist/core/config
backend/dist/core/config/environment.js
backend/dist/server.js
backend/package-lock.json
backend/package.json"
checksum_ok "$BACKEND"
[[ "$(meta "$BACKEND" minimumSchemaVersion)" == 137 && "$(meta "$BACKEND" maximumSchemaVersion)" == 137 ]] \
  || fail "el backend no declara el rango de esquema que espera."
if [[ -n "${EXPECTED_COMMIT:-}" ]]; then
  [[ "$(meta "$BACKEND" gitCommit)" == "$EXPECTED_COMMIT" && "$(meta "$FRONTEND" gitCommit)" == "$EXPECTED_COMMIT" ]] \
    || fail "el manifest no lleva el commit de Git."
  [[ "$(meta "$BACKEND" gitDirty)" == False ]] || fail "gitDirty con el árbol limpio."
fi
[[ "$(meta "$FRONTEND" builtAt)" == 2023-11-14T22:13:20+00:00 ]] || fail "builtAt no sale de SOURCE_DATE_EPOCH."
grep -q '^npm test @ backend' "$CALLS" || fail "el backend se empaquetó sin pruebas."
python3 -c 'import json,sys,tarfile
data=json.load(tarfile.open(sys.argv[1]).extractfile("backend/.permissions.json"))
assert data["permissions"]==["clients.read","loans.write"], data' "$BACKEND" || fail "catálogo de permisos."
info "backend: dist, package*.json y permisos; sin node_modules, src, pruebas ni secretos."

# --- database -----------------------------------------------------------------
DATABASE="$(build database)" || { cat "$WORK/build.err" >&2; fail "build database falló."; }
[[ "${DATABASE##*/}" =~ ^algocredito-database-v137-[0-9a-f]{16}\.tar\.gz$ ]] || fail "nombre database: ${DATABASE##*/}"
expect_contents "$DATABASE" "ARTIFACT.json
database
database/README.md
database/algocredito_baseline.json
database/algocredito_baseline_compatibility.json
database/algocredito_baseline_fingerprints.json
database/algocredito_baseline_release_evidence.json
database/algocredito_baseline_v137.backup
database/algocredito_upgrade_137_x.sql
database/algocredito_verify_137_x.sql
database/algocredito_verify_legacy_modes.json"
checksum_ok "$DATABASE"
[[ "$(meta "$DATABASE" baselineVersion)" == 137 ]] || fail "metadata database"
# Un baseline que no coincide con su manifiesto no se empaqueta.
cp "$PROJECT/database/algocredito_baseline_v137.backup" "$WORK/baseline.orig"
echo 'otro' > "$PROJECT/database/algocredito_baseline_v137.backup"
build database >/dev/null && fail "se empaquetó un baseline que no coincide con el manifiesto."
cp "$WORK/baseline.orig" "$PROJECT/database/algocredito_baseline_v137.backup"
printf ' ' >> "$PROJECT/deployment/reports/baseline-fixture.json"
build database >/dev/null && fail "se empaquetó evidencia alterada."
grep -q 'evidence checksum differs' "$WORK/build.err" || fail "no identificó la huella de evidencia."
python3 - "$PROJECT/deployment/reports/baseline-fixture.json" <<'PY'
from pathlib import Path
import sys
path = Path(sys.argv[1])
path.write_bytes(path.read_bytes()[:-1])
PY
info "database: migraciones, manifiesto y el baseline verificado; sin volcados, archive/ ni baselines viejos."

# --- deployment ---------------------------------------------------------------
DEPLOYMENT="$(build deployment)" || { cat "$WORK/build.err" >&2; fail "build deployment falló."; }
expect_contents "$DEPLOYMENT" "ARTIFACT.json
deployment
deployment/README.md
deployment/reports
deployment/reports/baseline-fixture.json
deployment/scripts
deployment/scripts/deploy.sh"
python3 -c 'import sys,tarfile
assert tarfile.open(sys.argv[1]).getmember("deployment/scripts/deploy.sh").mode == 0o755' "$DEPLOYMENT" \
  || fail "deployment perdió el bit de ejecución de los scripts."
info "deployment: scripts y plantillas, sin pruebas."

# --- Determinismo ---------------------------------------------------------------
first="$(cut -d' ' -f1 "$FRONTEND.sha256")"
rm -f "$FRONTEND" "$FRONTEND.sha256"
again="$(build frontend)"
[[ "$again" == "$FRONTEND" && "$(cut -d' ' -f1 "$again.sha256")" == "$first" ]] \
  || fail "la misma fuente no dio el mismo artifact."
info "determinista: misma fuente, mismo SHA-256."

# --- Verificación y extracción --------------------------------------------------
source "$SCRIPTS/lib/identity.sh"
source "$SCRIPTS/lib/artifact.sh"
app_artifact_verify "$BACKEND" backend >/dev/null || fail "un artifact correcto no verifica."
app_artifact_verify "$BACKEND" frontend >/dev/null 2>&1 && fail "se aceptó un backend como frontend."
cp "$FRONTEND" "$WORK/tampered.tar.gz"; cp "$FRONTEND.sha256" "$WORK/tampered.tar.gz.sha256"
printf 'x' >> "$WORK/tampered.tar.gz"
app_artifact_verify "$WORK/tampered.tar.gz" >/dev/null 2>&1 && fail "se aceptó un artifact manipulado."
cp "$FRONTEND" "$WORK/sin-suma.tar.gz"
app_artifact_verify "$WORK/sin-suma.tar.gz" >/dev/null 2>&1 && fail "se aceptó un artifact sin .sha256."
renamed="$WORK/algocredito-frontend-9.9.9-0000000000000000.tar.gz"
cp "$FRONTEND" "$renamed"; ( cd "$WORK" && sha256sum "${renamed##*/}" > "${renamed##*/}.sha256" )
app_artifact_verify "$renamed" >/dev/null 2>&1 && fail "se aceptó un artifact renombrado."

# Uno fabricado con una ruta que escapa del destino, con su suma correcta.
evil="$WORK/algocredito-frontend-1.0.0-aaaaaaaaaaaaaaaa.tar.gz"
python3 - "$evil" <<'PY'
import io, json, sys, tarfile
with tarfile.open(sys.argv[1], "w:gz") as archive:
    for name, data in (("ARTIFACT.json", json.dumps({"format": 1, "component": "frontend",
            "releaseId": "1.0.0-aaaaaaaaaaaaaaaa"}).encode()), ("frontend/../../evil", b"x")):
        info = tarfile.TarInfo(name); info.size = len(data)
        archive.addfile(info, io.BytesIO(data))
PY
( cd "$WORK" && sha256sum "${evil##*/}" > "${evil##*/}.sha256" )
app_artifact_verify "$evil" >/dev/null 2>&1 && fail "se aceptó un artifact con '..'."
app_artifact_extract "$evil" frontend "$WORK/extraido" >/dev/null 2>&1 && fail "se extrajo una ruta con '..'."
[[ ! -e "$WORK/evil" ]] || fail "la extracción escribió fuera del destino."
app_artifact_extract "$BACKEND" backend "$WORK/backend-extraido"
[[ -f "$WORK/backend-extraido/dist/server.js" && ! -e "$WORK/backend-extraido/node_modules" ]] \
  || fail "extracción del backend."
info "verificación: suma, componente y nombre; extracción sin rutas peligrosas."

echo "OK: artifacts de frontend, backend, database y deployment con contenido exacto y SHA-256."
