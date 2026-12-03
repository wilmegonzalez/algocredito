# Integración local de los 50 reportes · Candidato 230

El proyecto principal reúne el código de los 50 reportes y las 150
combinaciones de PDF, XLSX y CSV. El visor común contiene 73 lectores y el
programador admite 53. El catálogo identifica las vistas complementarias
y los canales confidenciales. [Catálogo](REPORTS_R4_INSTITUTIONAL_CATALOG.md#resultado-vigente--candidato-230).

Los 13 candidatos 218–230 tienen un preflight, un upgrade y un verify cada
uno en el directorio activo de migraciones. Los 39 archivos coinciden byte
por byte con el worktree consolidado. El baseline canónico y su manifiesto
siguen en 217. Los artefactos intermedios de 218 y 219 permanecen
en el worktree de origen. Para actualizar una base existente se usa la
cadena incremental. [Inventario de hashes](REPORTS_R4_MIGRATIONS_230.sha256).

La integración conserva los cambios locales de captura monetaria en sueldo
y evaluación crediticia, además del diálogo de operaciones de Préstamos.
La matriz R2 y el estado del proyecto conservan la evidencia local previa.
El inventario del Financial Core conserva el estado de recertificación
pendiente y remite a este expediente para el candidato 230. Billing Core
y el ledger de la base local quedan fuera de la integración de código.

## Admin004

El checkout principal de Admin está fuera del área de escritura de esta
sesión. El parche de revisión lleva el rango 184–230, las exclusiones
del puente, el rechazo de contratos futuros y los perfiles de prueba.
El esquema propio de Admin sigue en 004. El parche fue verificado contra
el árbol de trabajo actual, incluidas sus modificaciones locales.

En una sesión autorizada para escribir en el checkout de Admin, desde la
carpeta que contiene ambos repositorios:

```bash
git -C algocredito-admin apply --check /tmp/ac230-integration.NdbeBR/algocredito-admin-004-principal-230.patch
git -C algocredito-admin apply /tmp/ac230-integration.NdbeBR/algocredito-admin-004-principal-230.patch
git -C algocredito-admin diff --check
```

## Validación de integración

- Principal. Pasaron 94 pruebas focalizadas, TypeScript de backend, los
  chequeos de frontend y el compilador de plantillas sin emisión.
- Admin. La copia de revisión pasó una prueba de contrato, cinco pruebas
  estáticas de preflight, TypeScript y sintaxis de scripts. El parche pasó
  `git apply --check` sobre el checkout principal de Admin.
- Aplazadas. Ejecución 217–230 en PostgreSQL, restauración del respaldo,
  concurrencia y transacciones, certificación del Financial Core, aislamiento
  vivo del par Admin004/principal230, Chromium y WebKit. La disponibilidad de
  150 salidas es de catálogo. El cotejo integral con datos poblados sigue
  aplazado.

## Actualización posterior de la base local 217 → 230

La siguiente secuencia se preparó para la base local persistente
`algocredito` en `127.0.0.1:5432`. Su ejecución queda aplazada hasta validar
la cadena y el par Admin004 en una copia desechable y acordar la ventana de
mantenimiento. En esa ventana detén la API local y los workers y aplica el
parche de Admin antes de actualizar la base. Configura en la sesión
`ALGOCREDITO_MIGRATOR_DSN` con la conexión del dueño de la base y
`ALGOCREDITO_RUNTIME_ROLE`, `ALGOCREDITO_BRIDGE_ROLE` y
`ALGOCREDITO_ADMIN_RUNTIME_ROLE` con los roles existentes. Para la
contraseña usa un archivo `PGPASSFILE` privado o el mecanismo local
habitual.

Ejecuta el bloque desde la raíz del repositorio principal con Bash:

```bash
set -Eeuo pipefail
umask 077
export PGCONNECT_TIMEOUT=5
: "${ALGOCREDITO_MIGRATOR_DSN:?Falta el DSN local del migrador}"
: "${ALGOCREDITO_RUNTIME_ROLE:?Falta el rol runtime del principal}"
: "${ALGOCREDITO_BRIDGE_ROLE:?Falta el rol puente de Admin}"
: "${ALGOCREDITO_ADMIN_RUNTIME_ROLE:?Falta el rol runtime de Admin}"

db=(psql "$ALGOCREDITO_MIGRATOR_DSN" -X -w -v ON_ERROR_STOP=1)
identity_query="SELECT current_database(), inet_server_addr(), inet_server_port(),
                       pg_is_in_recovery(), max(version) FROM public.schema_migrations"
[[ "$("${db[@]}" -Atc "$identity_query")" == 'algocredito|127.0.0.1|5432|f|217' ]]
shasum -a 256 -c docs/REPORTS_R4_MIGRATIONS_230.sha256

expected=$(awk '$2 ~ /\/algocredito_upgrade_/ {sub(/^database\//,"",$2); print $2}' \
  docs/REPORTS_R4_MIGRATIONS_230.sha256)
pending=$(DATABASE_URL="$ALGOCREDITO_MIGRATOR_DSN" bash database/migrate-local.sh --check)
[[ "$(printf '%s\n' "$pending" | sed -n 's/^  - //p')" == "$expected" ]]

backup_root="$HOME/Library/Application Support/AlgoCredito/local-upgrade-230"
mkdir -p "$backup_root"
backup_dir=$(mktemp -d "$backup_root/$(date -u +%Y%m%dT%H%M%SZ).XXXXXX")
pg_dump -w -Fc --file="$backup_dir/principal217.backup" "$ALGOCREDITO_MIGRATOR_DSN"
pg_restore --list "$backup_dir/principal217.backup" > "$backup_dir/principal217.toc"
(cd "$backup_dir" && shasum -a 256 principal217.backup > principal217.backup.sha256)
ledger217="SELECT row_to_json(m) FROM (SELECT * FROM public.schema_migrations
           WHERE version<=217 ORDER BY version) m"
"${db[@]}" -Atc "$ledger217" > "$backup_dir/ledger-217-before.jsonl"

DATABASE_URL="$ALGOCREDITO_MIGRATOR_DSN" bash database/migrate-local.sh | tee "$backup_dir/migration.log"

"${db[@]}" --single-transaction \
  -v app_role="$ALGOCREDITO_RUNTIME_ROLE" \
  -v integration_role="$ALGOCREDITO_BRIDGE_ROLE" \
  -v admin_role="$ALGOCREDITO_ADMIN_RUNTIME_ROLE" \
  -f deployment/scripts/lib/runtime-privileges.sql \
  -f deployment/scripts/lib/admin-integration-privileges.sql \
  > "$backup_dir/privileges.log"

[[ "$("${db[@]}" -Atc "$identity_query")" == 'algocredito|127.0.0.1|5432|f|230' ]]
"${db[@]}" -Atc "$ledger217" > "$backup_dir/ledger-217-after.jsonl"
cmp "$backup_dir/ledger-217-before.jsonl" "$backup_dir/ledger-217-after.jsonl"
while read -r checksum file; do
  if [[ "$file" =~ /algocredito_upgrade_([0-9]+)_ ]]; then
    version=${BASH_REMATCH[1]}
    [[ "$("${db[@]}" -Atc "SELECT checksum FROM public.schema_migrations WHERE version = $version")" == "$checksum" ]]
  fi
done < docs/REPORTS_R4_MIGRATIONS_230.sha256
"${db[@]}" -f database/algocredito_verify_230_report_governance.sql
printf 'Respaldo y evidencia local: %s\n' "$backup_dir"
```

Si se interrumpe el bloque, conserva el log y el respaldo y mantén detenida
la API. La cadena confirma cada versión por separado. Un error puede dejar
migraciones anteriores ya aplicadas. Comprueba el ledger y el último verify
antes de reanudar o restaurar.

Tras aprobar la separación de roles y la verificación del par con los
perfiles locales, configura `EXPECTED_SCHEMA_VERSION=230` en la configuración
local de la API y comprueba su readiness al arrancar. Conserva Admin004. La
operación de la base local y la certificación aplazada no se ejecutaron en
este cierre.
