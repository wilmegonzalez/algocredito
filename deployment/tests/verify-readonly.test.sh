#!/usr/bin/env bash
#
# Una verificación ejecutada en producción no puede modificar datos.
#
# La decisión la tomaba este grep:
#
#   INSERT[[:space:]]+INTO|DELETE[[:space:]]+FROM|UPDATE[[:space:]]+[a-z_]+[[:space:]]+SET
#
# Acertaba con las 58 verificaciones que hay hoy —lo comprobé ejecutándolas
# todas— pero acertaba por suerte. No ve un TRUNCATE, ni un MERGE, ni un CALL,
# ni una sentencia construida dentro de un bloque DO con EXECUTE format(...),
# ni nada de DDL. Bastaba escribir la siguiente de otra forma para que un
# script automático tocara datos de clientes reales.
#
# Esta prueba no comprueba el grep. Comprueba que PostgreSQL detiene cada una
# de esas formas, que es lo que ahora sostiene la garantía.
set -Eeuo pipefail

TEST_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$TEST_DIR/../.." && pwd)"
MIGRATE="$REPO_ROOT/deployment/scripts/migrate.sh"
DATABASE_DIR="$REPO_ROOT/database"

fail() { printf 'FALLO verificaciones de solo lectura: %s\n' "$*" >&2; exit 1; }
info() { printf '[verify-ro] %s\n' "$*"; }
WRITE_PATTERN='INSERT[[:space:]]+INTO|DELETE[[:space:]]+FROM|(^|[^[:alnum:]_])TRUNCATE([^[:alnum:]_]|$)|MERGE[[:space:]]+INTO'
# Identificadores de guardas no son sentencias; el TRUNCATE real sigue detectado.
if printf '%s\n' 'cash_sequence_legacy_code_no_truncate_158' | grep -qiE "$WRITE_PATTERN";then fail 'falso positivo en nombre de guarda';fi
printf '%s\n' 'TRUNCATE TABLE prestamo;' | grep -qiE "$WRITE_PATTERN"||fail 'TRUNCATE no detectado'

# El mismo catálogo histórico ya usado por deployment-contract: no editar165/166.
# Solo acepta nombre, modo y SHA publicados; archivos nuevos/alterados no se eximen.
declared_mode() {
  local header
  header="$(sed -nE 's/^--[[:space:]]*verify-mode:[[:space:]]*([a-z-]+).*/\1/p' "$1" | head -n 1)"
  if [[ -n "$header" ]];then printf '%s' "$header";return;fi
  python3 - "$DATABASE_DIR/algocredito_verify_legacy_modes.json" "$1" <<'PYMODE'
import hashlib,json,pathlib,sys
catalog,file=map(pathlib.Path,sys.argv[1:])
entry=json.loads(catalog.read_text()).get('verifications',{}).get(file.name,{})
print(entry.get('mode','') if hashlib.sha256(file.read_bytes()).hexdigest()==entry.get('sha256') else '')
PYMODE
}

MODE_TEST="$(mktemp -d /tmp/verify-mode-contract.XXXXXX)"
cp "$DATABASE_DIR/algocredito_verify_165_customer_accounts_integrity.sql" "$MODE_TEST/"
[[ "$(declared_mode "$MODE_TEST/algocredito_verify_165_customer_accounts_integrity.sql")" == read-only ]]||fail 'catálogo histórico no reconocido'
printf '\n-- altered\n' >> "$MODE_TEST/algocredito_verify_165_customer_accounts_integrity.sql"
[[ -z "$(declared_mode "$MODE_TEST/algocredito_verify_165_customer_accounts_integrity.sql")" ]]||fail 'catálogo aceptó bytes alterados'
printf 'SELECT 1;\n' > "$MODE_TEST/algocredito_verify_999_unknown.sql"
[[ -z "$(declared_mode "$MODE_TEST/algocredito_verify_999_unknown.sql")" ]]||fail 'archivo nuevo sin modo aceptado'
rm -rf "$MODE_TEST"

# ===========================================================================
# 1. Las 58 declaran su modo, y la clasificación cuadra con lo que hacen.
# ===========================================================================
LECTURA=0; FIXTURES=0; SIN=0
for archivo in "$DATABASE_DIR"/algocredito_verify_*.sql; do
  case "$(declared_mode "$archivo")" in
    read-only) LECTURA=$((LECTURA + 1)) ;;
    fixtures)  FIXTURES=$((FIXTURES + 1)) ;;
    *)         SIN=$((SIN + 1)); echo "  sin declarar: $(basename "$archivo")" >&2 ;;
  esac
done
[[ "$SIN" -eq 0 ]] || fail "$SIN verificaciones no declaran verify-mode."
[[ "$LECTURA" -gt 0 && "$FIXTURES" -gt 0 ]] \
  || fail "la clasificación quedó toda de un lado: read-only=$LECTURA fixtures=$FIXTURES."
info "$LECTURA de solo lectura, $FIXTURES de fixtures."

# Ninguna declarada de solo lectura puede tener una escritura evidente. No es
# la garantía —esa la da PostgreSQL— pero una contradicción tan visible entre
# lo que dice y lo que hace señala un archivo mal clasificado a mano.
for archivo in "$DATABASE_DIR"/algocredito_verify_*.sql; do
  [[ "$(declared_mode "$archivo")" == read-only ]] || continue
  if grep -vE '^[[:space:]]*--' "$archivo" \
     | grep -qiE "$WRITE_PATTERN"; then
    fail "$(basename "$archivo") se declara de solo lectura y escribe."
  fi
done

# Y al revés, que es el error silencioso: una verificación declarada `fixtures`
# NO se ejecuta en producción. Si no escribe nada, se está saltando una
# comprobación del esquema sin motivo, y nadie lo notaría — no falla, deja de
# mirar.
for archivo in "$DATABASE_DIR"/algocredito_verify_*.sql; do
  [[ "$(declared_mode "$archivo")" == fixtures ]] || continue
  grep -vE '^[[:space:]]*--' "$archivo" \
    | grep -qiE "$WRITE_PATTERN|UPDATE[[:space:]]+[a-z_]+[[:space:]]+SET" \
    || fail "$(basename "$archivo") se declara fixtures y no escribe: se está saltando en producción sin motivo."
done

# ===========================================================================
# 2. migrate.sh impone la transacción de solo lectura.
# ===========================================================================
grep -q 'SET default_transaction_read_only = on' "$MIGRATE" \
  || fail "migrate.sh no ejecuta las verificaciones en transacción de solo lectura."
grep -q 'verification_mode' "$MIGRATE" \
  || fail "migrate.sh no lee el modo declarado."
if grep -q 'verification_writes_data' "$MIGRATE"; then
  fail "sigue estando la heurística por expresión regular que se quiere sustituir."
fi

# ===========================================================================
# 3. Contra PostgreSQL real: los ocho tipos de escritura, detenidos.
# ===========================================================================
for tool in initdb pg_ctl psql; do
  command -v "$tool" >/dev/null || {
    info "OMITIDA la parte con PostgreSQL: falta $tool."
    printf 'OK: contrato de verificaciones declarado (parte con PostgreSQL omitida).\n'
    exit 0
  }
done

TRABAJO="$(mktemp -d)"
CLUSTER="$TRABAJO/pg"; SOCKET="$TRABAJO/s"; PORT="$((57400 + RANDOM % 90))"
mkdir -p "$SOCKET"
trap 'pg_ctl -D "$CLUSTER" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$TRABAJO"' EXIT

initdb -D "$CLUSTER" -U postgres --auth=trust >/dev/null 2>&1 \
  || fail "no se pudo crear el clúster."
pg_ctl -D "$CLUSTER" -o "-p $PORT -k $SOCKET -h ''" -l "$TRABAJO/pg.log" -w start >/dev/null 2>&1 \
  || fail "no arrancó el clúster."

psql -h "$SOCKET" -p "$PORT" -U postgres -d postgres -X -q <<'SQL'
CREATE TABLE prestamo (id int PRIMARY KEY, monto numeric(12,2));
INSERT INTO prestamo VALUES (1, 5000.00);
CREATE TABLE fuente (id int, monto numeric(12,2));
CREATE PROCEDURE tocar_datos() LANGUAGE sql AS $$ INSERT INTO prestamo VALUES (99, 1) $$;
SQL

# Exactamente como las ejecuta migrate.sh.
ejecutar_como_migrate() {
  printf '%s\n' "$1" > "$TRABAJO/v.sql"
  psql -h "$SOCKET" -p "$PORT" -U postgres -d postgres -X -v ON_ERROR_STOP=1 -q \
    -c 'SET default_transaction_read_only = on' -f "$TRABAJO/v.sql" >/dev/null 2>"$TRABAJO/e"
}

DETENIDAS=0
debe_detenerse() {
  local etiqueta="$1" sql="$2"
  if ejecutar_como_migrate "$sql"; then
    fail "$etiqueta NO fue detenida: una verificación podría modificar datos reales."
  fi
  grep -q 'read-only transaction' "$TRABAJO/e" \
    || fail "$etiqueta falló por otro motivo, no por ser de solo lectura: $(head -n 1 "$TRABAJO/e")"
  DETENIDAS=$((DETENIDAS + 1))
}

debe_detenerse "INSERT"    "INSERT INTO prestamo VALUES (2, 100);"
debe_detenerse "UPDATE"    "UPDATE prestamo SET monto = 0;"
debe_detenerse "DELETE"    "DELETE FROM prestamo;"
debe_detenerse "TRUNCATE"  "TRUNCATE prestamo;"
debe_detenerse "MERGE"     "MERGE INTO prestamo p USING fuente f ON p.id = f.id
                            WHEN NOT MATCHED THEN INSERT VALUES (f.id, f.monto);"
debe_detenerse "CALL"      "CALL tocar_datos();"
debe_detenerse "DO"        'DO $$ BEGIN INSERT INTO prestamo VALUES (3, 1); END $$;'
# El caso que ninguna expresión regular puede ver: la sentencia no existe en el
# texto, se construye al ejecutarse.
debe_detenerse "DO dinámico" "DO \$\$ BEGIN EXECUTE 'INSERT INTO prestamo VALUES (4, 1)'; END \$\$;"
debe_detenerse "CREATE"    "CREATE TABLE colada (id int);"
debe_detenerse "ALTER"     "ALTER TABLE prestamo ADD COLUMN nueva int;"
debe_detenerse "DROP"      "DROP TABLE prestamo;"
debe_detenerse "transacción propia" "BEGIN; INSERT INTO prestamo VALUES (5, 1); COMMIT;"

# Lo que una verificación sí necesita hacer tiene que seguir funcionando, o la
# protección habría roto la función.
ejecutar_como_migrate "SELECT count(*) FROM prestamo;" \
  || fail "un SELECT se bloquea: la protección rompió las verificaciones."
ejecutar_como_migrate 'DO $$ DECLARE n int; BEGIN
    SELECT count(*) INTO n FROM prestamo;
    IF n < 1 THEN RAISE EXCEPTION $ent$FALTA: sin filas$ent$; END IF;
  END $$;' \
  || fail "un bloque DO de solo lectura con RAISE se bloquea."

# Y los datos siguen exactamente como estaban.
FILAS="$(psql -h "$SOCKET" -p "$PORT" -U postgres -d postgres -X -Atqc 'SELECT count(*) FROM prestamo')"
[[ "$FILAS" == "1" ]] \
  || fail "la tabla quedó con $FILAS filas en vez de 1: algo escribió."

# El regex antiguo, para dejar constancia de cuánto se le escapaba.
ESCAPABAN=0
for sql in "TRUNCATE prestamo;" "MERGE INTO prestamo p USING fuente f ON p.id=f.id WHEN NOT MATCHED THEN INSERT VALUES (1,1);" \
           "CALL tocar_datos();" "DO \$\$ BEGIN EXECUTE 'INSERT INTO prestamo VALUES (4,1)'; END \$\$;" \
           "DROP TABLE prestamo;" "ALTER TABLE prestamo ADD COLUMN x int;"; do
  grep -qiE 'INSERT[[:space:]]+INTO|DELETE[[:space:]]+FROM|UPDATE[[:space:]]+[a-z_]+[[:space:]]+SET' <<< "$sql" \
    || ESCAPABAN=$((ESCAPABAN + 1))
done
[[ "$ESCAPABAN" -ge 5 ]] \
  || fail "la comparación con la heurística antigua dejó de ser representativa."
info "la heurística antigua no veía $ESCAPABAN de esas formas; PostgreSQL detiene las $DETENIDAS."

printf 'OK: %s formas de escritura detenidas por PostgreSQL, no por un regex.\n' "$DETENIDAS"
