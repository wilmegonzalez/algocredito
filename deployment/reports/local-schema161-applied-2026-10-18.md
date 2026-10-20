# Schema161 aplicado localmente con el usuario existente

Fecha: 2026-10-18. Esta ejecución sigue la instrucción posterior del propietario:
«solo usa algocredito para aplicar los upgrades, esto es algo local y no produccion».
El alcance queda limitado a aplicar y verificar los upgrades pendientes; no se
presenta como resolución de la separación de roles solicitada anteriormente.

## Resultado

- Destino: base `algocredito`, PostgreSQL local en `::1:5432`.
- Usuario: `algocredito`, credenciales existentes de `backend/.env`.
- Schema: **157 → 161**, sin huecos en el ledger.
- Aplicados únicamente: 158, 159, 160 y 161.
- Preflight y verify de cada versión: **PASS**; los cuatro verify vuelven a pasar
  sobre el schema final, con `default_transaction_read_only=on`.
- Inventario de SQL: huellas iguales antes/después; archivos históricos intactos.
- Filas históricas del ledger: idénticas. Solo los cuatro registros nuevos,
  insertados por los SQL oficiales, se sellaron utilizando la función
  `record_checksum()` extraída sin cambios de `deployment/scripts/migrate.sh`.
- Datos: igualdad de cantidades y SHA-256 de filas/columnas originales en las
  **217 tablas exportadas bajo los contextos de tenant disponibles**. No es una
  certificación de visibilidad completa frente a todas las políticas RLS.
- `backend/.env`: idéntico byte a byte; no se cambiaron roles ni propietarios.
- Backend local detenido antes de aplicar; puerto3000 sin listener y sin otras
  conexiones del usuario durante la comprobación previa. Se reinició `npm run dev`.
- `/api/health/live`, `/api/health` y `/api/health/readiness`: **HTTP200**.
  Readiness: `ready`, schema161 y expectedSchema161; scanner OK.
- RLS y FORCE RLS: activos en las tablas comprobadas de auditoría, numeraciones,
  cuentas, autorizaciones firmadas y vínculos usuario-cliente.
- Rol existente: continúa NOSUPERUSER/NOBYPASSRLS, y continúa siendo propietario.

## Procedimiento y límites

Se ejecutaron directamente los archivos oficiales SQL, preflight y verify con
`psql -v ON_ERROR_STOP=1`, una versión cada vez, deteniéndose ante cualquier error.
Se reutilizó únicamente la rutina canónica de sellado para los cuatro upgrades
que acababan de ejecutarse. No se alteraron hashes históricos, no se desactivó
RLS y no se usaron SELFTEST ni simulaciones de systemd.

El wrapper de despliegue `migrate.sh` **no se ejecutó íntegramente**: exige root y
systemd para su ventana, y la etapa de grants seguiría rechazando que el runtime
sea el propietario. Por tanto no se afirma éxito completo de ese wrapper ni
resolución de `RUNTIME_OWNERSHIP_CONFLICT`.

El respaldo completo con `pg_dump` había fallado por FORCE RLS, como documenta
`local-upgrade-157-161-2026-10-18.md`. Antes de aplicar se conservaron:

- `schema157-only.dump`: respaldo **solo del esquema**, no de los datos completos.
- `data-*.ndjson`, `table-spec.json`, `data-before.json`: exportación lógica de
  filas visibles bajo cada tenant y tablas globales, con huellas y cantidades.
- `backend.env.before`: configuración previa, privada, contiene secretos.
- Ledger e inventario SQL anteriores, logs individuales y resultados finales.

Ubicación privada (0700; archivos sensibles0600):

`/Users/wilmegonzalez/Library/Application Support/AlgoCredito/local-upgrades/2026-10-18-157-161/`

**No se certificó una restauración completa**, ni se creó un rol de respaldo.
No se presenta la exportación limitada como un pg_dump completo recuperable.

## Alcance preservado

Sin producción, Billing, implementación de Fase2, edición de Financial Core ni
de migraciones históricas, commit/push/tag/deploy. No se cambiaron versiones del
producto; readiness mostró1.4.3 al finalizar, correspondiente al código del árbol
con trabajo paralelo, no a una modificación de versión de esta intervención.

El fallo conocido `employee-form-dialog` sigue documentado en `docs/TESTING.md`;
no se modificó Empleados ni se reejecutó esa suite. No se atribuyen PASS a suites
no ejecutadas.

**Resultado:** aplicación/verificación local de schema161 completada. La
certificación integral de roles, respaldo/restauración y wrapper sigue pendiente;
no constituye GO de despliegue ni resolución del conflicto de ownership.
