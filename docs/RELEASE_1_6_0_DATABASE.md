# Compatibilidad de database · release 1.6.0

El componente database ejecuta
`deployment/scripts/lib/baseline-compatibility.py guard` con
`--kind empty --source 0 --applied 0`. El control compara el SHA-256 del
inventario ordenado de nombres y hashes de todos los upgrades, preflights
y verifies activos. Luego coteja la última migración, el manifiesto, las
huellas canónicas y la instalación limpia aprobada. El empaquetador
comprueba aparte el SHA-256 del archivo de respaldo. El catálogo de 217
corresponde al inventario anterior a 218–230.

El generador oficial es `build-baseline-from-history.sh`. Reconstruye el
historial en un clúster desechable y delega a `build-clean-install-backup.sh`
la generación y restauración del archivo. El conjunto de publicación incluye
el respaldo 230 y sus sidecars `.sha256` y `.version`, el manifiesto activo,
una entrada nueva 230 en el registro de huellas, el catálogo nuevo de
compatibilidad y su informe de evidencia. Se conservan los originales
históricos, las huellas previas y el informe de 217.

## Generación y pruebas desde la terminal local

Ejecuta desde la raíz del repositorio, en una sesión donde PostgreSQL
pueda iniciar un clúster desechable. Usa la versión de las utilidades
PostgreSQL que emplea el empaquetado. En este equipo están en
`/Library/PostgreSQL/17/bin`.

```bash
export PATH="/Library/PostgreSQL/17/bin:$PATH"
BASELINE_COMPATIBILITY_SOURCES=217 bash deployment/tests/prepare-baseline-230.sh
```

El flujo arranca sus propios clústeres, aplica la cadena oficial en el
ensayo del origen 217, verifica preservación de datos, runtime no dueño,
RLS e idempotencia, y comprueba instalación limpia por separado. La
política de prueba se crea en `test-database/` para autorizar el ensayo
aislado. Solo `validated/` contiene resultados publicables después de que
ambos arneses aprueben. Conserva los tres logs junto al expediente.

El perfil mínimo demuestra instalación limpia y la ruta desde un ledger
de baseline 217. Los orígenes sin prueba para 230 quedan sin soporte en
el catálogo nuevo. Si necesitas conservar rutas desde otros baselines,
inclúyelos en la lista de orígenes y conserva sus respaldos auténticos.
Las rutas de ledger histórico requieren su propio ensayo antes de
habilitarse, incluso cuando el máximo del ledger sea 217.

## Alternativa cuando macOS bloquea shmget

Con Docker Desktop iniciado, ejecuta desde la raíz del repositorio:

```bash
BASELINE_COMPATIBILITY_SOURCES=217 bash deployment/tests/prepare-baseline-230-docker.sh
```

El comando construye una imagen auxiliar de pruebas con PostgreSQL 17 y
Python. El contenedor de certificación monta el checkout en solo lectura,
usa PostgreSQL dentro de Linux y carece de red externa durante los ensayos.
Verifica el resultado después de copiarlo a la ruta local que imprime.

## Incorporación del conjunto validado

Ejecuta en Bash solo después de que el comando anterior muestre
`Candidato validado`. Sustituye la primera ruta por la que imprimió.

```bash
set -e
validated=/tmp/ac230-release.REEMPLAZAR/validated
python3 deployment/scripts/lib/baseline-compatibility.py guard "$validated" \
  --kind empty --source 0 --applied 0
(cd "$validated" && sha256sum -c algocredito_baseline_v230.backup.sha256)
python3 -B - "$validated" <<'PY'
import importlib.util, json, sys
from pathlib import Path
candidate = Path(sys.argv[1])
spec = importlib.util.spec_from_file_location("compat", "deployment/scripts/lib/baseline-compatibility.py")
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
evidence = json.loads((candidate / "baseline-compatibility-evidence-v230.json").read_text())
if evidence["migrationInventorySha256"] != tool.migration_inventory_digest(Path("database")):
    raise SystemExit("El inventario activo cambió después de las pruebas.")
PY
for suffix in '' .sha256 .version; do
  test ! -e "database/algocredito_baseline_v230.backup$suffix"
done
test ! -e deployment/reports/baseline-compatibility-evidence-v230.json
cp -p "$validated"/algocredito_baseline_v230.backup{,.sha256,.version} database/
cp -p "$validated"/baseline-compatibility-evidence-v230.json deployment/reports/
cp -p "$validated"/algocredito_baseline{,_fingerprints,_compatibility}.json database/
python3 deployment/scripts/lib/baseline-compatibility.py guard database \
  --kind empty --source 0 --applied 0
(cd database && sha256sum -c algocredito_baseline_v230.backup.sha256)
```

El último guard es el mismo que ejecuta el componente database de
`package-release.sh`. Los bloques anteriores no ejecutan empaquetado
productivo ni actualizan la base persistente.

## Resultado de esta sesión

`initdb` falló antes del primer SQL con `shmget: No space left on device`.
La sesión tampoco pudo abrir el socket de Docker. Aprobaron los 11
controles unitarios del validador y la sintaxis del orquestador. El
baseline 230 y su evidencia todavía requieren una ejecución de PostgreSQL.
