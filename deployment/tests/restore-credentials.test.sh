#!/usr/bin/env bash
#
# La contraseña de la base no puede llegar a la línea de comandos ni al log.
#
# `restore.sh --into postgresql://usuario:CLAVE@host/base dump` recibía la
# credencial como argumento y además la escribía: «Vas a restaurar sobre:
# postgresql://usuario:CLAVE@...». Esa línea acaba en el journal y en la
# pantalla de quien restaura, y mientras el proceso vive cualquier usuario del
# servidor puede leer el argumento con `ps`.
#
# Estas pruebas no restauran nada. Sustituyen `pg_restore` y `psql` por
# programas que solo anotan los argumentos y el entorno que recibieron, y
# comprueban dónde aparece —y dónde no— la contraseña.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
RESTORE="$REPO_ROOT/deployment/scripts/restore.sh"

CLAVE='Sup3r-S3cr3ta-Clave'
USUARIO='app_migrator'

fail() { printf 'FALLO credenciales de restore: %s\n' "$*" >&2; exit 1; }

TRABAJO="$(mktemp -d)"
trap 'rm -rf "$TRABAJO"' EXIT

# ---------------------------------------------------------------------------
# Dobles de pg_restore y psql. Anotan argv y entorno y terminan bien.
# ---------------------------------------------------------------------------
mkdir -p "$TRABAJO/bin"
for herramienta in pg_restore psql; do
  cat > "$TRABAJO/bin/$herramienta" <<DOBLE
#!/usr/bin/env bash
printf '%s\n' "\$@" >> "$TRABAJO/argv.txt"
env | grep -E '^PG' >> "$TRABAJO/entorno.txt" || true
exit 0
DOBLE
  chmod +x "$TRABAJO/bin/$herramienta"
done
# `sha256sum` no existe en macOS; el verificador de checksum se salta solo si
# no encuentra el `.sha256`, así que basta con no crearlo.

DUMP="$TRABAJO/copia.dump"
printf 'contenido de prueba' > "$DUMP"

ENV_FILE="$TRABAJO/migration.env"
cat > "$ENV_FILE" <<ENVEOF
MIGRATION_DATABASE_URL=postgresql://$USUARIO:$CLAVE@10.0.0.9:5432/algocredito
APP_DB_ROLE=app_app
ENVEOF
chmod 600 "$ENV_FILE"

ejecutar() {
  : > "$TRABAJO/argv.txt"; : > "$TRABAJO/entorno.txt"
  PATH="$TRABAJO/bin:$PATH" \
    bash "$RESTORE" "$@" <<< 'RESTAURAR' > "$TRABAJO/salida.txt" 2>&1 || true
}

# ---------------------------------------------------------------------------
# 1. --into-env existe y lee la credencial del archivo protegido.
# ---------------------------------------------------------------------------
grep -q -- '--into-env' "$RESTORE" \
  || fail "restore.sh no ofrece --into-env; la credencial solo puede pasarse por argv."

ejecutar --into-env "$ENV_FILE" "$DUMP"

grep -q '10.0.0.9' "$TRABAJO/argv.txt" \
  || fail "--into-env no llegó a conectar al destino del archivo de entorno."

# ---------------------------------------------------------------------------
# 2. La contraseña no aparece en los argumentos de ningún proceso hijo.
# ---------------------------------------------------------------------------
if grep -qF "$CLAVE" "$TRABAJO/argv.txt"; then
  fail "la contraseña viaja en el argv de pg_restore/psql: la ve cualquiera con ps."
fi

# 3. ...pero sí llega, por el entorno, o la restauración no funcionaría.
grep -qF "PGPASSWORD=$CLAVE" "$TRABAJO/entorno.txt" \
  || fail "la contraseña no llega a las herramientas; la restauración fallaría."

# ---------------------------------------------------------------------------
# 4. Nada de lo que se escribe contiene la contraseña.
# ---------------------------------------------------------------------------
if grep -qF "$CLAVE" "$TRABAJO/salida.txt"; then
  fail "la contraseña aparece en el registro de restore.sh."
fi

# 5. Y lo que sí debe verse, se ve: sin host ni usuario nadie sabe si está
#    restaurando sobre la base correcta, que es justo cuando importa.
grep -q '10.0.0.9' "$TRABAJO/salida.txt" \
  || fail "el registro no dice sobre qué servidor se restaura."
grep -q "$USUARIO" "$TRABAJO/salida.txt" \
  || fail "el registro no dice con qué usuario se restaura."

# ---------------------------------------------------------------------------
# 6. La forma antigua sigue funcionando —hay automatizaciones que la usan—
#    pero tampoco filtra la contraseña al log, y avisa de que el argv sí queda
#    expuesto.
# ---------------------------------------------------------------------------
ejecutar --into "postgresql://$USUARIO:$CLAVE@10.0.0.9:5432/algocredito" "$DUMP"

grep -q '10.0.0.9' "$TRABAJO/argv.txt" \
  || fail "--into dejó de funcionar; rompería automatizaciones existentes."
if grep -qF "$CLAVE" "$TRABAJO/salida.txt"; then
  fail "--into sigue escribiendo la contraseña en el registro."
fi
if grep -qF "$CLAVE" "$TRABAJO/argv.txt"; then
  fail "--into propaga la contraseña al argv de pg_restore/psql."
fi
grep -qi 'AVISO' "$TRABAJO/salida.txt" \
  || fail "--into no avisa de que la URL queda visible en la lista de procesos."

# ---------------------------------------------------------------------------
# 7. Una contraseña con caracteres codificados en la URL se decodifica igual
#    que lo haría libpq: si no, la conexión falla con una credencial correcta.
# ---------------------------------------------------------------------------
cat > "$ENV_FILE" <<ENVEOF
MIGRATION_DATABASE_URL=postgresql://$USUARIO:cla%40ve%2Fdura@10.0.0.9:5432/algocredito
APP_DB_ROLE=app_app
ENVEOF
ejecutar --into-env "$ENV_FILE" "$DUMP"
grep -qF 'PGPASSWORD=cla@ve/dura' "$TRABAJO/entorno.txt" \
  || fail "no se decodifica el %XX de la contraseña como hace libpq."

# ---------------------------------------------------------------------------
# 8. Un archivo de entorno ilegible o sin la variable se rechaza sin tocar
#    nada, en vez de conectar a un destino vacío.
# ---------------------------------------------------------------------------
printf 'OTRA_COSA=1\n' > "$TRABAJO/vacio.env"
ejecutar --into-env "$TRABAJO/vacio.env" "$DUMP"
[[ ! -s "$TRABAJO/argv.txt" ]] \
  || fail "un archivo de entorno sin la URL no impidió intentar la restauración."

ejecutar --into-env "$TRABAJO/no-existe.env" "$DUMP"
[[ ! -s "$TRABAJO/argv.txt" ]] \
  || fail "un archivo de entorno inexistente no impidió intentar la restauración."

# ---------------------------------------------------------------------------
# 9. Sigue haciendo falta escribir RESTAURAR. La confirmación es la única
#    barrera entre un dedo equivocado y la base de producción.
# ---------------------------------------------------------------------------
: > "$TRABAJO/argv.txt"
PATH="$TRABAJO/bin:$PATH" \
  bash "$RESTORE" --into-env "$ENV_FILE" "$DUMP" <<< 'si' >/dev/null 2>&1 || true
# `verify_dump` ya llamó a `pg_restore --list` para comprobar el archivo, así
# que argv.txt no está vacío. Lo que no puede haber es una escritura: el
# `--dbname` solo aparece cuando se restaura de verdad.
if grep -q -- '--dbname' "$TRABAJO/argv.txt"; then
  fail "se restauró sin la confirmación explícita."
fi

printf 'OK: restore.sh no expone la contraseña en argv ni en el registro.\n'
