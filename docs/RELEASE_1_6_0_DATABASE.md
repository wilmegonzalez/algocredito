# Compatibilidad de database · release 1.6.0

El componente database ejecuta
`deployment/scripts/lib/baseline-compatibility.py guard` con
`--kind empty --source 0 --applied 0`. El control compara el SHA-256 del
inventario ordenado de nombres y hashes de todos los upgrades, preflights
y verifies activos. Luego coteja la última migración, el manifiesto, las
huellas canónicas y la instalación limpia aprobada. El empaquetador
comprueba aparte el SHA-256 del archivo de respaldo. El catálogo de 217
corresponde al inventario anterior a 218–231.

El generador oficial es `build-baseline-from-history.sh`. Reconstruye el
historial en un clúster desechable y delega a `build-clean-install-backup.sh`
la generación y restauración del archivo. El conjunto de publicación incluye
el respaldo 231 y sus sidecars `.sha256` y `.version`, el manifiesto activo,
una entrada nueva 231 en el registro de huellas, el catálogo nuevo de
compatibilidad y su informe de evidencia. Se conservan los originales
históricos, las huellas previas y el informe de 217.

## Generación y pruebas desde la terminal local

Ejecuta desde la raíz del repositorio, en una sesión donde PostgreSQL
pueda iniciar un clúster desechable. Usa la versión de las utilidades
PostgreSQL que emplea el empaquetado. En este equipo están en
`/Library/PostgreSQL/17/bin`.

```bash
export PATH="/Library/PostgreSQL/17/bin:$PATH"
BASELINE_COMPATIBILITY_SOURCES=217 bash deployment/tests/prepare-baseline-231.sh
```

El flujo arranca sus propios clústeres, aplica la cadena oficial en el
ensayo del origen 217, verifica preservación de datos, runtime no dueño,
RLS e idempotencia, y comprueba instalación limpia por separado. La
política de prueba se crea en `test-database/` para autorizar el ensayo
aislado. Solo `validated/` contiene resultados publicables después de que
ambos arneses aprueben. Conserva los tres logs junto al expediente.

El perfil mínimo demuestra instalación limpia y la ruta desde un ledger
de baseline 217. Los orígenes sin prueba para 231 quedan sin soporte en
el catálogo nuevo. Si necesitas conservar rutas desde otros baselines,
inclúyelos en la lista de orígenes y conserva sus respaldos auténticos.
Las rutas de ledger histórico requieren su propio ensayo antes de
habilitarse, incluso cuando el máximo del ledger sea 217.

## Alternativa cuando macOS bloquea shmget

Con Docker Desktop iniciado, ejecuta desde la raíz del repositorio:

```bash
BASELINE_COMPATIBILITY_SOURCES=217 bash deployment/tests/prepare-baseline-231-docker.sh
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
validated=/tmp/ac231-release.REEMPLAZAR/validated
python3 deployment/scripts/lib/baseline-compatibility.py guard "$validated" \
  --kind empty --source 0 --applied 0
(cd "$validated" && sha256sum -c algocredito_baseline_v231.backup.sha256)
python3 -B - "$validated" <<'PY'
import importlib.util, json, sys
from pathlib import Path
candidate = Path(sys.argv[1])
spec = importlib.util.spec_from_file_location("compat", "deployment/scripts/lib/baseline-compatibility.py")
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
evidence = json.loads((candidate / "baseline-compatibility-evidence-v231.json").read_text())
if evidence["migrationInventorySha256"] != tool.migration_inventory_digest(Path("database")):
    raise SystemExit("El inventario activo cambió después de las pruebas.")
PY
for suffix in '' .sha256 .version; do
  test ! -e "database/algocredito_baseline_v231.backup$suffix"
done
test ! -e deployment/reports/baseline-compatibility-evidence-v231.json
cp -p "$validated"/algocredito_baseline_v231.backup{,.sha256,.version} database/
cp -p "$validated"/baseline-compatibility-evidence-v231.json deployment/reports/
cp -p "$validated"/algocredito_baseline{,_fingerprints,_compatibility}.json database/
python3 deployment/scripts/lib/baseline-compatibility.py guard database \
  --kind empty --source 0 --applied 0
(cd database && sha256sum -c algocredito_baseline_v231.backup.sha256)
```

El último guard es el mismo que ejecuta el componente database de
`package-release.sh`. Los bloques anteriores no ejecutan empaquetado
productivo ni actualizan la base persistente.

## Reparaciones del replay

Docker confirmó que las migraciones 226–230 aplican tras la corrección
sintáctica autorizada de 226 y 227. En el siguiente paso, verify 135
detectó 11 políticas. La migración incremental 231 conserva sus reglas
de acceso y usa InitPlans para las consultas de sesión. El filtro
correlacionado de entregas conserva RLS mediante una función invocadora.
El verificador 135 histórico se mantiene byte por byte.

El flujo documentado genera el candidato 231. Su replay completo y la
evidencia final de compatibilidad todavía deben ejecutarse en Docker.
El parche Admin004 disponible admite hasta 230. La compatibilidad de
Admin con 231 requiere una actualización y verificación separadas.
El inventario histórico de 230 conserva las huellas anteriores a las
correcciones sintácticas autorizadas. El catálogo de compatibilidad nuevo
se genera con el inventario SQL actual tras aprobar los ensayos.

## Servidor con baseline 144 y esquema aplicado 196

El release `1.6.0-53af936c224d` incluyó instalación limpia y la ruta de
baseline 217. El servidor conserva en `schema_migrations` la identidad del
baseline 144 y tiene migraciones aplicadas hasta 196. El guard usa ambas
versiones. El reporte «no demonstrated upgrade route» bloquea antes de
aplicar SQL. Reintentar el mismo paquete o aprobar solo el archivo original
196 no aporta evidencia para ese origen.

Desde la raíz del checkout de desarrollo, con Docker Desktop disponible:

```bash
bash deployment/tests/extend-baseline-231-compatibility.sh --docker
```

El ensayo restaura el archivo original 144, instala datos sintéticos, ejecuta
el migrador oficial hasta 196 con su política archivada y vuelve a ejecutarlo
hasta 231. Comprueba identidad y continuidad del ledger, preservación del
cliente de prueba, runtime no dueño, aislamiento RLS, idempotencia y rechazos
sin escrituras. Conserva el artefacto 231, sus huellas y la evidencia anterior.
Docker monta el checkout en solo lectura y el contenedor de ensayo se ejecuta
sin conexión externa. La salida solo aparece si todos los controles aprueban.

Después de obtener `Evidencia validada`, sustituye la ruta y revisa los dos
archivos antes de incorporarlos. El archivo de política es el que consume el
guard. El informe conserva la evidencia previa y registra la ampliación.

```bash
validated=/tmp/ac231-route-docker.REEMPLAZAR/validated
test -f "$validated/algocredito_baseline_compatibility.json" &&
test -f "$validated/baseline-compatibility-evidence-v231-origin144-applied196.json" &&
cp "$validated/baseline-compatibility-evidence-v231-origin144-applied196.json" deployment/reports/ &&
cp "$validated/algocredito_baseline_compatibility.json" database/
```

Comprueba el guard y registra los cambios por el flujo habitual. El
empaquetador exige el árbol limpio en backend, frontend, database y deployment.

```bash
source_checksum=$(python3 -c 'import json; print(json.load(open("database/algocredito_baseline_fingerprints.json"))["baselines"]["144"]["schemaSha256"])')
python3 deployment/scripts/lib/baseline-compatibility.py guard database \
  --kind baseline --source 144 --applied 196 --checksum "$source_checksum"
python3 deployment/scripts/lib/baseline-compatibility.py guard database \
  --kind empty --source 0 --applied 0
```

Empaqueta de nuevo con `./deployment/scripts/package-release.sh`. En la
ventana aprobada, usa el paquete nuevo y el comando
`sudo ./update.sh --maintenance-window --backup`. Conserva el release
vigente hasta contar con el nuevo paquete y su evidencia. La advertencia
sobre Ansible, Nginx y systemd indica una actualización de plataforma aparte.
