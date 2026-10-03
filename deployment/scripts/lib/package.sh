# shellcheck shell=bash
# Paquete de release de AlgoCrédito: una carpeta (o su .tar.gz) con todo ya
# compilado. Lo genera package-release.sh y lo consumen install.sh y update.sh.
#
#   <slug>-<versión>/
#     RELEASE.json     versión, id, esquema, commit (informativo) y huella
#     SHA256SUMS       SHA-256 de cada archivo del paquete
#     INSTALAR.md      la guía corta, también para hacerlo a mano
#     install.sh       instalación nueva o completa (plataforma + aplicación)
#     update.sh        actualización rápida de la aplicación
#     rollback.sh      vuelta al release anterior
#     backend/         dist, package*.json, node_modules de producción
#     frontend/        estáticos de Angular
#     database/        migraciones, verificaciones y baseline
#     deployment/      scripts, Ansible y plantillas
#
# La identidad de un paquete es su contenido, no una etiqueta de Git:
# releaseId = <versión>-<12 primeros hex de SHA-256(SHA256SUMS)>.

APP_PACKAGE_FORMAT=1

# Campo de RELEASE.json; vacío si no existe.
app_package_field() {
  python3 - "$1/RELEASE.json" "$2" <<'PY' 2>/dev/null || true
import json, sys
with open(sys.argv[1], encoding="utf-8") as stream:
    value = json.load(stream).get(sys.argv[2])
print("" if value is None else str(value).lower() if isinstance(value, bool) else value)
PY
}

# Comprueba que una carpeta es un paquete íntegro: formato, campos, que cada
# archivo coincide con SHA256SUMS, que no sobra ni falta ninguno y que el id
# corresponde a ese contenido. Devuelve 0 o explica el problema.
app_package_verify() {
  local package="$1"
  local verification_key="${2:-}"
  [[ -f "$package/RELEASE.json" && -f "$package/SHA256SUMS" ]] || {
    echo "$package no es un paquete de release: faltan RELEASE.json o SHA256SUMS." >&2
    echo "  Genera el paquete en tu equipo con deployment/scripts/package-release.sh." >&2
    return 1
  }
  python3 - "$package" "$APP_PACKAGE_FORMAT" "$verification_key" <<'PY'
import hashlib, json, os, re, sys

package, expected_format, explicit_key = sys.argv[1], int(sys.argv[2]), sys.argv[3]

def fail(message):
    print(message, file=sys.stderr)
    sys.exit(1)

with open(os.path.join(package, "RELEASE.json"), encoding="utf-8") as stream:
    release = json.load(stream)
if release.get("format") != expected_format:
    fail(f"Formato de paquete {release.get('format')!r}; se esperaba {expected_format}.")
version = release.get("version") or ""
release_id = release.get("releaseId") or ""
if not re.fullmatch(r"\d+\.\d+\.\d+", version):
    fail(f"Versión inválida en RELEASE.json: {version!r}.")
for key in ("schemaVersion", "baselineVersion", "minimumSchemaVersion", "maximumSchemaVersion"):
    if not isinstance(release.get(key), int):
        fail(f"RELEASE.json no declara {key}.")

sums_path = os.path.join(package, "SHA256SUMS")
with open(sums_path, "rb") as stream:
    sums_bytes = stream.read()
content = hashlib.sha256(sums_bytes).hexdigest()
if release.get("contentSha256") != content:
    fail("SHA256SUMS no corresponde a RELEASE.json: el paquete fue alterado.")
if release_id != f"{version}-{content[:12]}":
    fail(f"releaseId {release_id!r} no corresponde al contenido ({version}-{content[:12]}).")

listed = {}
for line in sums_bytes.decode("utf-8").splitlines():
    match = re.fullmatch(r"([0-9a-f]{64})  (\S.*)", line)
    if (not match or match.group(2).startswith("/")
            or any(part in ("", ".", "..") for part in match.group(2).split("/"))):
        fail(f"Línea inválida en SHA256SUMS: {line!r}")
    if match.group(2) in listed:
        fail(f"SHA256SUMS repite la ruta {match.group(2)!r}.")
    listed[match.group(2)] = match.group(1)

def classify(paths):
    runtime = sum(path.startswith(("backend/", "frontend/", "database/")) for path in paths)
    deployment = sum(path.startswith("deployment/") for path in paths)
    return {
        "packageFiles": len(paths),
        "runtimeFiles": runtime,
        "deploymentFiles": deployment,
        "otherFiles": len(paths) - runtime - deployment,
    }

def validate_declared_counts(manifest, paths):
    actual = classify(paths)
    fields = tuple(actual)
    declared = [field in manifest for field in fields]
    if any(declared) and not all(declared):
        fail("RELEASE.json contiene una clasificación de archivos incompleta.")
    if all(declared):
        for field, expected in actual.items():
            value = manifest.get(field)
            if type(value) is not int or value != expected:
                fail(f"RELEASE.json declara {field}={value!r}, pero SHA256SUMS contiene {expected}.")
    return actual

counts = validate_declared_counts(release, listed)

present = set()
for root, directories, files in os.walk(package, followlinks=False):
    for name in directories:
        path = os.path.join(root, name)
        if os.path.islink(path):
            fail(f"No se permiten enlaces simbólicos en el paquete: {os.path.relpath(path, package)}")
    for name in files:
        path = os.path.join(root, name)
        if not os.path.isfile(path) or os.path.islink(path):
            fail(f"Tipo de archivo no permitido en el paquete: {os.path.relpath(path, package)}")
    directories.sort()
    for name in files:
        relative = os.path.relpath(os.path.join(root, name), package)
        if relative in ("RELEASE.json", "SHA256SUMS", "RELEASE.sig"):
            continue
        present.add(relative)
missing = sorted(set(listed) - present)
# Solo se tolera el install.conf local, que el operador puede aportar para
# Ansible. No se permite ampliar deployment/ con código ajeno al manifiesto.
allowed_extra = {"deployment/env/install.conf"}
extra = sorted(present - set(listed) - allowed_extra)
if missing:
    fail(f"Faltan {len(missing)} archivos del paquete, por ejemplo {missing[0]}.")
if extra:
    fail(f"Hay {len(extra)} archivos que no son del paquete, por ejemplo {extra[0]}.")
for relative, digest in listed.items():
    hasher = hashlib.sha256()
    with open(os.path.join(package, relative), "rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            hasher.update(block)
    if hasher.hexdigest() != digest:
        fail(f"{relative} no coincide con SHA256SUMS: el paquete está dañado o fue modificado.")

signature = os.path.join(package, "RELEASE.sig")
public_key = explicit_key or os.path.join(
    os.environ.get("APP_ETC_DIR", os.path.join("/etc", os.environ.get("APP_SLUG", "algocredito"))),
    "release-signing.pub")
signature_required = release.get("signatureRequired", os.path.isfile(signature))
if not isinstance(signature_required, bool):
    fail("RELEASE.json debe declarar signatureRequired como booleano.")
if signature_required and not os.path.isfile(signature):
    fail("RELEASE.json exige una firma, pero falta RELEASE.sig.")
if os.path.isfile(signature):
    if not os.path.isfile(public_key):
        fail("El paquete está firmado, pero falta la clave pública release-signing.pub en /etc/<slug>/.")
    import shutil, subprocess
    if not shutil.which("openssl"):
        fail("Este paquete está firmado; instala OpenSSL para verificarlo.")
    verified = subprocess.run(
        ["openssl", "dgst", "-sha256", "-verify", public_key, "-signature", signature,
         os.path.join(package, "RELEASE.json")], stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL, check=False)
    if verified.returncode != 0:
        fail("La firma de RELEASE.json no valida con la clave pública configurada.")

for required in ("backend/dist/server.js", "backend/package.json", "frontend/index.html",
                "database/algocredito_baseline.json", "deployment/scripts/install.sh"):
    if required not in listed:
        fail(f"El paquete no trae {required}.")
print(f"Paquete {release_id} íntegro:")
print(f"  total:       {counts['packageFiles']} archivos")
print(f"  runtime:     {counts['runtimeFiles']} archivos")
print(f"  deployment/plataforma: {counts['deploymentFiles']} archivos")
print(f"  otros:       {counts['otherFiles']} archivos")
if os.path.isfile(signature):
    print("  Firma verificada.")
PY
}

# Verifica contenido ya instalado antes de activarlo o usarlo como rollback.
# Los releases antiguos adoptados no llevan el manifiesto y conservan el
# comportamiento histórico; los nuevos siempre guardan estos tres archivos.
app_package_verify_installed_release() {
  local release="$1"
  [[ -f "$release/RELEASE.json" && -f "$release/SHA256SUMS" ]] || return 0
  python3 - "$release" "$APP_ETC_DIR/release-signing.pub" <<'PY'
import filecmp, hashlib, json, os, re, subprocess, sys
root, public_key = sys.argv[1:3]
def fail(message):
    print(message, file=sys.stderr)
    raise SystemExit(1)
with open(os.path.join(root, "RELEASE.json"), encoding="utf-8") as stream:
    release = json.load(stream)
with open(os.path.join(root, "SHA256SUMS"), encoding="utf-8") as stream:
    lines = stream.read().splitlines()
listed = {}
for line in lines:
    match = re.fullmatch(r"([0-9a-f]{64})  (\S.*)", line)
    if (not match or match.group(2) in listed or match.group(2).startswith("/")
            or any(part in ("", ".", "..") for part in match.group(2).split("/"))):
        fail("SHA256SUMS del release instalado es inválido o contiene rutas repetidas.")
    listed[match.group(2)] = match.group(1)

def classify(paths):
    runtime = sum(path.startswith(("backend/", "frontend/", "database/")) for path in paths)
    deployment = sum(path.startswith("deployment/") for path in paths)
    return {
        "packageFiles": len(paths),
        "runtimeFiles": runtime,
        "deploymentFiles": deployment,
        "otherFiles": len(paths) - runtime - deployment,
    }

counts = classify(listed)
fields = tuple(counts)
declared_counts = [field in release for field in fields]
if any(declared_counts) and not all(declared_counts):
    fail("RELEASE.json contiene una clasificación de archivos incompleta.")
if all(declared_counts):
    for field, expected in counts.items():
        value = release.get(field)
        if type(value) is not int or value != expected:
            fail(f"RELEASE.json declara {field}={value!r}, pero SHA256SUMS contiene {expected}.")

content = hashlib.sha256(("".join(line + "\n" for line in lines)).encode()).hexdigest()
if release.get("contentSha256") != content:
    fail("La huella del release instalado no corresponde a SHA256SUMS.")
signature = os.path.join(root, "RELEASE.sig")
signature_required = release.get("signatureRequired", os.path.isfile(signature))
if not isinstance(signature_required, bool):
    fail("RELEASE.json debe declarar signatureRequired como booleano.")
if signature_required and not os.path.isfile(signature):
    fail("RELEASE.json exige una firma, pero falta RELEASE.sig.")
if os.path.isfile(signature):
    if not os.path.isfile(public_key):
        fail("El release está firmado, pero no existe la clave pública release-signing.pub.")
    import shutil
    if not shutil.which("openssl"):
        fail("Este release está firmado; instala OpenSSL para verificarlo.")
    verified = subprocess.run(["openssl", "dgst", "-sha256", "-verify", public_key,
        "-signature", signature, os.path.join(root, "RELEASE.json")],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    if verified.returncode != 0:
        fail("La firma del release instalado no es válida.")
with open(os.path.join(root, ".release.json"), encoding="utf-8") as stream:
    deployed = json.load(stream)
for key in ("version", "releaseId", "schemaVersion", "baselineVersion",
            "minimumSchemaVersion", "maximumSchemaVersion", "contentSha256"):
    if deployed.get(key) != release.get(key):
        fail(f"La metadata operativa del release no coincide con RELEASE.json: {key}")
checked = 0
runtime_expected = {
    relative for relative in listed
    if relative.startswith(("backend/", "frontend/", "database/"))
}
allowed_metadata = {
    "RELEASE.json", "SHA256SUMS", "RELEASE.sig", ".release.json", ".ready", ".permissions.json",
}
for entry in os.scandir(root):
    name = entry.name
    if name in ("backend", "frontend", "database"):
        if not entry.is_dir(follow_symlinks=False):
            fail(f"La carpeta runtime {name}/ falta o no es un directorio regular.")
        continue
    if name == "deployment":
        fail("El release runtime contiene deployment/, que solo pertenece al paquete.")
    if name not in allowed_metadata or not entry.is_file(follow_symlinks=False):
        fail(f"Contenido ajeno al runtime en la raíz del release: {name}")

runtime_actual = set()
for component in ("backend", "frontend", "database"):
    component_root = os.path.join(root, component)
    for current, directories, files in os.walk(component_root, followlinks=False):
        for name in directories:
            path = os.path.join(current, name)
            if os.path.islink(path):
                fail(f"Enlace simbólico inesperado en el release runtime: {os.path.relpath(path, root)}")
        for name in files:
            path = os.path.join(current, name)
            relative = os.path.relpath(path, root)
            if not os.path.isfile(path) or os.path.islink(path):
                fail(f"Archivo no regular en el release runtime: {relative}")
            runtime_actual.add(relative)
        directories.sort()
expected_permissions = os.path.join(root, "backend", ".permissions.json")
root_permissions = os.path.join(root, ".permissions.json")
if os.path.lexists(root_permissions):
    if (not os.path.isfile(root_permissions) or os.path.islink(root_permissions)
            or not os.path.isfile(expected_permissions)
            or not filecmp.cmp(root_permissions, expected_permissions, shallow=False)):
        fail("El catálogo .permissions.json del runtime no coincide con backend/.permissions.json.")
missing_runtime = sorted(runtime_expected - runtime_actual)
extra_runtime = sorted(runtime_actual - runtime_expected)
if missing_runtime:
    fail(f"Falta un archivo runtime del paquete: {missing_runtime[0]}")
if extra_runtime:
    fail(f"Hay un archivo runtime que no pertenece al paquete: {extra_runtime[0]}")
for relative in sorted(runtime_expected):
    expected = listed[relative]
    path = os.path.join(root, relative)
    if os.path.commonpath((os.path.realpath(root), os.path.realpath(path))) != os.path.realpath(root):
        fail(f"Ruta fuera del release instalado: {relative}")
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            digest.update(block)
    if digest.hexdigest() != expected:
        fail(f"El release instalado fue alterado: {relative}")
    checked += 1
if checked == 0:
    fail("SHA256SUMS no contiene archivos del release instalado.")
print(f"Release runtime instalado íntegro ({checked} archivos).")
PY
}

# Sella una carpeta de paquete: escribe SHA256SUMS de todos sus archivos y
# RELEASE.json con la identidad que sale de ese contenido.
#   app_package_seal DIR VERSION SCHEMA BASELINE MIN_SCHEMA MAX_SCHEMA NODE_MAJOR [GIT_COMMIT] [GIT_DIRTY] [SIGNATURE_REQUIRED]
app_package_seal() {
  local package="$1"
  python3 - "$@" "$APP_PACKAGE_FORMAT" <<'PY'
import datetime, hashlib, json, os, sys
(package, version, schema, baseline, minimum, maximum, node_major), rest = sys.argv[1:8], sys.argv[8:]
package_format = int(rest[-1])
git_commit = rest[0] if len(rest) > 1 else ""
git_dirty = rest[1] if len(rest) > 2 else ""
signature_required = rest[2] == "true" if len(rest) > 3 else False
paths = []
for directory, _, files in os.walk(package):
    for name in files:
        relative = os.path.relpath(os.path.join(directory, name), package)
        if relative not in ("RELEASE.json", "SHA256SUMS"):
            paths.append(relative)
lines = []
for relative in sorted(paths, key=lambda value: value.encode("utf-8")):
    hasher = hashlib.sha256()
    with open(os.path.join(package, relative), "rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            hasher.update(block)
    lines.append(f"{hasher.hexdigest()}  {relative}\n")
content = "".join(lines).encode("utf-8")
with open(os.path.join(package, "SHA256SUMS"), "wb") as stream:
    stream.write(content)
digest = hashlib.sha256(content).hexdigest()
runtime_files = sum(path.startswith(("backend/", "frontend/", "database/")) for path in paths)
deployment_files = sum(path.startswith("deployment/") for path in paths)
other_files = len(paths) - runtime_files - deployment_files
epoch = os.environ.get("SOURCE_DATE_EPOCH")
moment = (datetime.datetime.fromtimestamp(int(epoch), datetime.timezone.utc) if epoch
          else datetime.datetime.now(datetime.timezone.utc))
release = {
    "format": package_format,
    "name": os.path.basename(os.path.abspath(package)),
    "version": version,
    "releaseId": f"{version}-{digest[:12]}",
    "contentSha256": digest,
    "packageFiles": len(paths),
    "runtimeFiles": runtime_files,
    "deploymentFiles": deployment_files,
    "otherFiles": other_files,
    "schemaVersion": int(schema),
    "baselineVersion": int(baseline),
    "minimumSchemaVersion": int(minimum),
    "maximumSchemaVersion": int(maximum),
    "nodeMajor": int(node_major),
    "gitCommit": git_commit or None,
    "gitDirty": {"true": True, "false": False}.get(git_dirty),
    "signatureRequired": signature_required,
    "builtAt": moment.replace(microsecond=0).isoformat(),
}
with open(os.path.join(package, "RELEASE.json"), "w", encoding="utf-8") as stream:
    json.dump(release, stream, ensure_ascii=False, indent=2)
    stream.write("\n")
print(release["releaseId"])
PY
}

# ---------------------------------------------------------------------------
# app_package_write_launchers DIR SLUG
#
# Los tres lanzadores de la raíz del paquete. install.sh ejecuta el del
# paquete (en un servidor nuevo no hay otro). update.sh y rollback.sh usan los
# instalados en /usr/local/lib/<slug>: el update.sh instalado verifica el
# paquete antes de ejecutar nada suyo y luego relanza el que trae el paquete.
# Un servidor con 1.3.5 o anterior no tiene update.sh instalado; la primera vez
# arranca el del paquete, salvo que el servidor ya confíe en una clave de
# firma (entonces se exige el instalado, que es quien la comprueba primero).
# ---------------------------------------------------------------------------
app_package_write_launchers() {
  local package="$1" slug="$2"
  [[ "$slug" =~ ^[a-z][a-z0-9-]*$ ]] || { echo "Nombre de instalación inválido: $slug" >&2; return 64; }
  cat > "$package/install.sh" <<EOF
#!/usr/bin/env bash
exec "\$(cd -- "\$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)/deployment/scripts/install.sh" "\$@"
EOF
  cat > "$package/update.sh" <<EOF
#!/usr/bin/env bash
set -Eeuo pipefail
package="\$(cd -- "\$(dirname -- "\${BASH_SOURCE[0]}")" && pwd)"
installed="\${APP_ROOT_PREFIX:-}/usr/local/lib/$slug/update.sh"
[[ ! -x "\$installed" ]] || exec "\$installed" "\$package" "\$@"
if [[ -f "\${APP_ROOT_PREFIX:-}/etc/$slug/release-signing.pub" ]]; then
  echo "ERROR: falta \$installed y este servidor confía en una clave de firma; reinstala con install.sh." >&2
  exit 1
fi
echo "Primera actualización con update.sh en este servidor: se usa el del paquete."
exec "\$package/deployment/scripts/update.sh" "\$package" "\$@"
EOF
  cat > "$package/rollback.sh" <<EOF
#!/usr/bin/env bash
exec "\${APP_ROOT_PREFIX:-}/usr/local/lib/$slug/rollback.sh" "\$@"
EOF
  chmod 0755 "$package/install.sh" "$package/update.sh" "$package/rollback.sh"
}

# Extrae un .tar.gz de paquete junto a él y devuelve la carpeta. Comprueba su
# .sha256 si está al lado; rechaza rutas absolutas o que salgan del destino.
app_package_extract() {
  local archive="$1" destination="$2" checksum="$1.sha256" top
  [[ -f "$archive" ]] || { echo "No existe $archive." >&2; return 1; }
  [[ -f "$checksum" ]] || { echo "Falta checksum externo $checksum." >&2; return 1; }
  ARCHIVE_PATH="$archive" CHECKSUM_PATH="$checksum" python3 <<'PY' || return 1
import hashlib, os, re, sys
archive_path = os.environ["ARCHIVE_PATH"]
checksum_path = os.environ["CHECKSUM_PATH"]
with open(checksum_path, encoding="ascii") as stream:
    lines = stream.read().splitlines()
expected_name = os.path.basename(archive_path)
if len(lines) != 1:
    raise SystemExit("El checksum debe tener exactamente una línea.")
match = re.fullmatch(r"([0-9a-f]{64})  (.+)", lines[0])
if not match or match.group(2) != expected_name:
    raise SystemExit("El checksum externo no corresponde al nombre del paquete.")
digest = hashlib.sha256()
with open(archive_path, "rb") as stream:
    for block in iter(lambda: stream.read(1 << 20), b""):
        digest.update(block)
if digest.hexdigest() != match.group(1):
    raise SystemExit("El paquete no coincide con su checksum externo.")
PY
  [[ ! -e "$destination" ]] || { echo "El destino de extracción ya existe: $destination." >&2; return 1; }
  top="$(python3 - "$archive" <<'PY'
import re, sys, tarfile
with tarfile.open(sys.argv[1], "r:gz") as archive:
    members = archive.getmembers()
    tops = set()
    seen = set()
    total_size = 0
    if not members or len(members) > 100000:
        raise SystemExit("El paquete está vacío o excede 100000 entradas.")
    for member in members:
        normalized = member.name.rstrip("/")
        parts = normalized.split("/")
        if (member.name.startswith("/") or any(part in ("", ".", "..") for part in parts)
                or not (member.isfile() or member.isdir())):
            raise SystemExit(f"Entrada insegura en el paquete: {member.name}")
        if normalized in seen:
            raise SystemExit(f"Entrada duplicada en el paquete: {member.name}")
        seen.add(normalized)
        tops.add(parts[0])
        total_size += member.size
        if total_size > 2 * 1024 * 1024 * 1024:
            raise SystemExit("El paquete excede el máximo de 2 GiB descomprimidos.")
    if len(tops) != 1:
        raise SystemExit("El paquete debe contener una sola carpeta raíz.")
top = tops.pop()
if not re.fullmatch(r"[a-z][a-z0-9]{1,30}-\d+\.\d+\.\d+", top):
    raise SystemExit("Nombre de carpeta raíz inválido.")
print(top)
PY
)" || return 1
  install -d -m 0700 "$destination"
  tar -xzf "$archive" -C "$destination" --no-same-owner
  printf '%s/%s\n' "$destination" "$top"
}
