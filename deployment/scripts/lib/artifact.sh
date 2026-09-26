# shellcheck shell=bash
# Artifacts por componente: <slug>-<componente>-<id>.tar.gz + .sha256.
#
# Cada artifact lleva en la raíz ARTIFACT.json (qué es, de qué fuente sale y
# qué necesita) y debajo un único directorio con el nombre del componente. Se
# empaqueta con Python y no con tar: mismo orden, dueño 0:0 y fecha fija en
# macOS y en Debian, así que la misma fuente da el mismo archivo y el mismo
# SHA-256. Se desempaqueta también con Python, rechazando rutas absolutas,
# `..`, enlaces y dispositivos: un artifact nunca escribe fuera de su destino.

APP_ARTIFACT_COMPONENTS=(frontend backend database deployment)

app_artifact_valid_component() {
  case "$1" in frontend|backend|database|deployment) return 0 ;; *) return 1 ;; esac
}

# app_artifact_pack COMPONENTE DIR_CONTENIDO METADATA_JSON SALIDA.tar.gz
# DIR_CONTENIDO es el directorio cuyo contenido va bajo <componente>/.
app_artifact_pack() {
  local component="$1" content="$2" metadata="$3" output="$4"
  python3 - "$component" "$content" "$metadata" "$output" <<'PY'
import gzip, io, json, os, sys, tarfile

component, content, metadata_path, output = sys.argv[1:5]
with open(metadata_path, encoding="utf-8") as stream:
    metadata = json.load(stream)

def info(name, mode, size=0, kind=tarfile.REGTYPE):
    entry = tarfile.TarInfo(name)
    entry.mode, entry.size, entry.type = mode, size, kind
    entry.uid = entry.gid = 0
    entry.uname = entry.gname = "root"
    entry.mtime = 0
    return entry

files = []
for root, directories, names in os.walk(content):
    directories.sort()
    for name in sorted(names):
        path = os.path.join(root, name)
        if os.path.islink(path):
            raise SystemExit(f"enlace simbólico no permitido en el artifact: {path}")
        files.append(path)
files.sort(key=lambda path: os.path.relpath(path, content))
metadata["files"] = len(files)
metadata_bytes = (json.dumps(metadata, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode()

temporary = output + ".partial"
with open(temporary, "wb") as raw:
    with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode="w", format=tarfile.PAX_FORMAT) as archive:
            archive.addfile(info("ARTIFACT.json", 0o644, len(metadata_bytes)), io.BytesIO(metadata_bytes))
            archive.addfile(info(component, 0o755, kind=tarfile.DIRTYPE))
            seen = {component}
            for path in files:
                relative = os.path.relpath(path, content).replace(os.sep, "/")
                parts = relative.split("/")
                for depth in range(1, len(parts)):
                    directory = component + "/" + "/".join(parts[:depth])
                    if directory not in seen:
                        seen.add(directory)
                        archive.addfile(info(directory, 0o755, kind=tarfile.DIRTYPE))
                executable = os.stat(path).st_mode & 0o111
                with open(path, "rb") as stream:
                    archive.addfile(
                        info(component + "/" + relative, 0o755 if executable else 0o644, os.path.getsize(path)),
                        stream)
os.replace(temporary, output)
PY
  ( cd "$(dirname "$output")" && sha256sum "$(basename "$output")" > "$(basename "$output").sha256" )
}

# Verifica suma y manifest. Imprime
# `componente|releaseId|version|sourceHash|mínimo|máximo|schemaVersion|gitCommit`.
app_artifact_verify() {
  local artifact="$1" expected_component="${2:-}" checksum_file expected actual
  [[ -f "$artifact" ]] || { echo "No existe el artifact $artifact." >&2; return 66; }
  checksum_file="$artifact.sha256"
  [[ -f "$checksum_file" ]] || { echo "Falta $checksum_file: sin suma no se despliega." >&2; return 66; }
  expected="$(awk 'NR == 1 { print $1 }' "$checksum_file")"
  actual="$(sha256sum "$artifact" | awk '{ print $1 }')"
  [[ "$expected" =~ ^[a-f0-9]{64}$ && "$expected" == "$actual" ]] || {
    echo "SHA-256 no coincide para ${artifact##*/}: el archivo está dañado o no es el publicado." >&2
    return 65
  }
  python3 - "$artifact" "$expected_component" <<'PY'
import json, os, re, sys, tarfile

path, expected = sys.argv[1], sys.argv[2]
with tarfile.open(path, "r:gz") as archive:
    try:
        member = archive.getmember("ARTIFACT.json")
    except KeyError:
        raise SystemExit("El artifact no lleva ARTIFACT.json.")
    metadata = json.load(archive.extractfile(member))
    members = archive.getmembers()
    names = [entry.name for entry in members]
    for entry in members:
        if entry.name.startswith("/") or ".." in entry.name.split("/"):
            raise SystemExit(f"Ruta no permitida en el artifact: {entry.name}")
        if not (entry.isfile() or entry.isdir()):
            raise SystemExit(f"Tipo de entrada no permitido en el artifact: {entry.name}")
component = metadata.get("component")
release_id = metadata.get("releaseId") or ""
if metadata.get("format") != 1:
    raise SystemExit("Formato de artifact no soportado.")
if component not in ("frontend", "backend", "database", "deployment"):
    raise SystemExit("Componente desconocido en el artifact.")
# Manifest: lo mínimo para saber qué es, de dónde sale y qué necesita. Un
# manifest incompleto o incoherente no se despliega.
def invalid(reason):
    raise SystemExit(f"Manifest inválido en ARTIFACT.json: {reason}.")
if not isinstance(metadata.get("version"), str) or not metadata["version"].strip():
    invalid("falta version")
if not isinstance(metadata.get("builtAt"), str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T[0-9:.]+(Z|[+-]\d{2}:\d{2})", metadata["builtAt"]):
    invalid("builtAt no es una fecha ISO 8601")
if "gitCommit" not in metadata:
    invalid("falta gitCommit (null si no se compiló desde Git)")
if metadata["gitCommit"] is not None and not re.fullmatch(r"[0-9a-f]{40}", str(metadata["gitCommit"])):
    invalid("gitCommit no es un commit de Git")
if metadata.get("gitDirty") not in (None, True, False):
    invalid("gitDirty debe ser true, false o null")
if component == "backend":
    minimum, maximum = metadata.get("minimumSchemaVersion"), metadata.get("maximumSchemaVersion")
    if not (isinstance(minimum, int) and isinstance(maximum, int)) or isinstance(minimum, bool) or isinstance(maximum, bool):
        invalid("el backend debe declarar minimumSchemaVersion y maximumSchemaVersion enteros")
    if minimum < 1 or maximum < minimum:
        invalid("rango de esquema imposible")
if component == "database" and not isinstance(metadata.get("schemaVersion"), int):
    invalid("la base debe declarar schemaVersion")
if expected and component != expected:
    raise SystemExit(f"El artifact es de {component}, no de {expected}.")
if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", release_id):
    raise SystemExit("releaseId inválido en el artifact.")
if not os.path.basename(path).endswith(f"-{component}-{release_id}.tar.gz"):
    raise SystemExit("El nombre del archivo no corresponde a su ARTIFACT.json.")
for name in names:
    if name != "ARTIFACT.json" and name != component and not name.startswith(component + "/"):
        raise SystemExit(f"Entrada fuera de {component}/: {name}")
print("|".join(str(metadata.get(key) if metadata.get(key) is not None else "")
               for key in ("component", "releaseId", "version", "sourceHash", "minimumSchemaVersion",
                           "maximumSchemaVersion", "schemaVersion", "gitCommit")))
PY
}

# Extrae el contenido de <componente>/ en DESTINO (que no debe existir).
app_artifact_extract() {
  local artifact="$1" component="$2" destination="$3"
  python3 - "$artifact" "$component" "$destination" <<'PY'
import os, sys, tarfile

path, component, destination = sys.argv[1:4]
prefix = component + "/"
os.makedirs(destination)
root = os.path.realpath(destination)
with tarfile.open(path, "r:gz") as archive:
    for member in archive.getmembers():
        if member.name in ("ARTIFACT.json", component):
            continue
        if not member.name.startswith(prefix) or member.name.startswith("/") or ".." in member.name.split("/"):
            raise SystemExit(f"Ruta no permitida en el artifact: {member.name}")
        if not (member.isfile() or member.isdir()):
            raise SystemExit(f"Tipo de entrada no permitido en el artifact: {member.name}")
        target = os.path.realpath(os.path.join(destination, member.name[len(prefix):]))
        if target != root and not target.startswith(root + os.sep):
            raise SystemExit(f"Ruta fuera del destino: {member.name}")
        if member.isdir():
            os.makedirs(target, exist_ok=True)
            continue
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with archive.extractfile(member) as source, open(target, "wb") as sink:
            sink.write(source.read())
        os.chmod(target, 0o755 if member.mode & 0o111 else 0o644)
PY
}

# Metadata ARTIFACT.json de un artifact, como JSON.
app_artifact_metadata() {
  python3 - "$1" <<'PY'
import json, sys, tarfile
with tarfile.open(sys.argv[1], "r:gz") as archive:
    print(json.dumps(json.load(archive.extractfile("ARTIFACT.json"))))
PY
}

# Metadata de un release instalado desde un artifact: lo que dice su
# ARTIFACT.json más quién, cuándo y con qué SHA-256 se desplegó. Mismos campos
# que leen status.sh y runtime-info (`version`, `packageVersion`, `schemaVersion`).
app_component_write_metadata() {
  local component="$1" artifact="$2" output="$3" sha
  sha="$(awk 'NR == 1 { print $1 }' "$artifact.sha256")"
  ARTIFACT_SHA_VALUE="$sha" OPERATOR_VALUE="${OPERATOR:-${SUDO_USER:-root}}" \
    python3 - "$artifact" "$component" "$output" <<'PY'
import hashlib, json, os, sys, tarfile
from datetime import datetime, timezone

artifact, component, output = sys.argv[1:4]
with tarfile.open(artifact, "r:gz") as archive:
    metadata = json.load(archive.extractfile("ARTIFACT.json"))
payload = {
    "component": component,
    "version": metadata["releaseId"],
    "releaseId": metadata["releaseId"],
    "packageVersion": metadata.get("version"),
    "frontendVersion": metadata.get("version") if component == "frontend" else None,
    "sourceHash": metadata.get("sourceHash"),
    "schemaVersion": metadata.get("schemaVersion"),
    "minimumSchemaVersion": metadata.get("minimumSchemaVersion"),
    "maximumSchemaVersion": metadata.get("maximumSchemaVersion"),
    "gitCommit": metadata.get("gitCommit"),
    "gitDirty": metadata.get("gitDirty"),
    "nodeMajor": metadata.get("nodeMajor"),
    "builtAt": metadata.get("builtAt"),
    "artifact": metadata.get("name") or os.path.basename(artifact),
    "artifactSha256": os.environ["ARTIFACT_SHA_VALUE"],
    "deployedAt": datetime.now(timezone.utc).isoformat(),
    "deployedBy": os.environ["OPERATOR_VALUE"],
}
permissions = os.path.join(os.path.dirname(output), ".permissions.json")
if component == "backend" and os.path.exists(permissions):
    with open(permissions, "rb") as stream:
        raw = stream.read()
    payload["permissionsHash"] = hashlib.sha256(raw).hexdigest()[:16]
    payload["permissionsCount"] = json.loads(raw).get("count")
with open(output, "w", encoding="utf-8") as stream:
    json.dump(payload, stream, ensure_ascii=False, indent=2)
    stream.write("\n")
PY
}
