# Certificación integral de Caja, Custodia y Bóveda

**Corte de evidencia:** 13 de diciembre de 2026 (America/Santo_Domingo).
**Dictamen del corte:** **PENDING RECERTIFICATION / NO GO**.
**Ámbito:** candidato local de cierre guiado, [ADR-016](adr/ADR-016-cierre-guiado-y-recepcion-de-efectivo.md).
El [estado vigente del proyecto](../../../docs/PROJECT_STATE.md) prevalece sobre
este informe fechado. El resultado no certifica una versión publicada ni
una instalación de producción.

## 1. Objetivo, alcance y límites

Demostrar el circuito completo de dinero físico desde la apertura del día
hasta su cierre, con uno o varios cajeros, sin perder trazabilidad ni alterar
la semántica financiera certificada previamente. La autorización del
propietario cubre la devolución, los bloqueos de cierre, la selección de
participantes y la simplificación de Caja. No se extiende a precios,
suscripciones, reglas de préstamo, contabilidad fuera del flujo ni Admin.

El candidato reutiliza entregas, custodias, jornadas, traspasos, diferencias,
denominaciones, contabilidad y auditoría existentes. No incorpora migración
de Caja ni un libro financiero nuevo; las guardas adicionales residen en
los servicios y la UI presenta su estado. Las guardas PostgreSQL existentes
conservan su alcance; no se da por probado que la base aplique todas las
nuevas condiciones del servicio por sí sola.

**Restricciones de certificación:** datos sintéticos, base desechable,
conexiones locales, rol runtime sin SUPERUSER ni BYPASSRLS, historial SQL
inmutable y sin operaciones sobre producción. No se autorizan alteraciones
manuales de saldos o estados, permisos generales innecesarios, relajación
de RLS/SoD ni exclusión de pruebas por conveniencia.

Ver [Financial Core Protected Baseline](../../../docs/FINANCIAL_CORE_PROTECTED_BASELINE.md),
[contrato de Caja](CASH_FLOW.md), [contrato de Bóveda](VAULT_FLOW.md),
[máquinas de estado](STATE_MACHINES.md), [invariantes](INVARIANTS.md),
[trazabilidad histórica](TEST_TRACEABILITY.md) y
[manual operativo §7](../MANUAL_OPERATIVO.md#7-caja-bóveda-y-cierre-diario).

## 2. Flujo autorizado que se debe certificar

| Orden | Actor | Acción y condición de avance |
| --- | --- | --- |
| 1 | Responsable de bóveda | Abrir fecha operativa y contar efectivo físico de apertura por moneda. No operar con un día anterior pendiente. |
| 2 | Oficial asignado | Abrir custodia de la bóveda correspondiente y recibir fondo por denominaciones. Una custodia sin terminar impide abrir otra incompatible. |
| 3 | Oficial / cajero | Entregar al cajero vigente y asignado a una caja disponible. El cajero confirma con conteo independiente; su jornada queda operable. |
| 4 | Cajero | Registrar cobros, desembolsos y demás operaciones autorizadas. Refuerzos, devoluciones parciales y traspasos siguen sus reglas de custodia. |
| 5 | Cajero / revisor autorizado | Declarar cuadre; revisar y decidir. Si hay diferencia, conservar expediente, motivo y compensación o excepción autorizada. |
| 6 | Cajero / oficial receptor | Devolver el efectivo pendiente desde el detalle de la jornada a su custodia original; el receptor vuelve a contar y confirma. La devolución ordinaria no exige `cash.transfers.request`. |
| 7 | Actor autorizado | Cierre definitivo de la jornada cuando no queda efectivo ni entregas o traspasos pendientes. Una declaración de cero válida no genera una entrega ficticia. |
| 8 | Oficial / revisor autorizado | Cerrar custodia después de finalizar las jornadas de su ámbito y resolver entregas, diferencias y traspasos; devolver remanente a bóveda por el mecanismo establecido. |
| 9 | Responsable autorizado | Contar y cerrar día de bóveda; completar cierre de fecha operativa cuando no queden bloqueos según el Centro operativo. |

Con dos cajeros, los pasos 3–7 ocurren por cada jornada. El primero puede
terminar de forma independiente; el oficial mantiene la custodia abierta
mientras el segundo tenga trabajo pendiente. No se reemplaza el doble
control por una autorización general del Owner. El modo de caja sin cajero
y los cierres directos existentes del propietario conservan su contrato
específico; también requieren regresión.

## 3. Evidencia disponible y limitaciones

La evidencia siguiente corresponde a las ejecuciones locales anteriores a
este informe; no se volvieron a ejecutar pruebas al redactarlo.

| Control | Resultado comprobado | Evidencia y alcance |
| --- | --- | --- |
| Backend focal (Caja, denominaciones, autorización contable y de préstamos) | **49 PASS / 0 FAIL / 0 SKIP** | `/tmp/ac-cash-final-backend-focal.log`. Incluye las tres pruebas de `cash-handoff.test.ts`: cálculo, custodia original y estado de entregas/traspasos. No usa PostgreSQL real. |
| Backend general aislado | **1,323 PASS / 1 FAIL / 285 SKIP** (1,609 pruebas) | `/tmp/ac-cash-final-backend-suite-2.log`. El fallo es `institution-evidence-channel.test.ts`, transporte Unix con `listen EPERM`. Se corrigió previamente un error de sintaxis en la prueba de integración de Caja; no se contabiliza esa ejecución anterior. |
| TypeScript backend | **PASS** | `/tmp/ac-cash-final-backend-types.log`; compilación de tipos sin emitir. |
| Plantillas Angular y tipos de specs | **PASS** | `/tmp/ac-cash-final-frontend-templates.log` y `/tmp/ac-cash-final-frontend-spec-types.log`. No equivale a ejecutar Karma. |
| PostgreSQL completo, P0 y Financial E2E | **BLOCKED / NOT RUN** | `/tmp/ac-cash-continue-pg.log`: `initdb` no pudo crear memoria compartida (`shmget: No space left on device`). Docker no estuvo accesible. No se ejecutó una base real ni los verificadores transaccionales del candidato. |
| Karma ChromeHeadless | **BLOCKED / NOT RUN** | `/tmp/ac-cash-continue-ui.log`: Chromium no inició por `MachPortRendezvousServer … Permission denied`. Las specs compilaron pero no produjeron resultado de ejecución válido. |
| Playwright / navegador de extremo a extremo | **NOT RUN** | Pendiente de una base desechable funcional y navegadores disponibles. No se atribuye ningún PASS de Chromium o WebKit al candidato. |
| Release, instalación, prueba post-deploy | **NOT RUN** | No se realizó build de release, commit, push ni despliegue en esta intervención. |

Los logs citados son temporales del equipo: sus nombres sirven para localizar
la evidencia mientras exista, no como archivo histórico garantizado. Los
contadores de la suite general son del momento de su corrida; después se
aisló el fixture de reapertura de custodia en la prueba PostgreSQL y se
comprobó su carga (omitida sin PostgreSQL). Debe recertificarse el contenido
final exacto. No se atribuyen a Caja cambios concurrentes de Usuarios/Roles
ni se importan PASS de auditorías históricas.

### Interpretación de resultados

- **PASS:** prueba ejecutada y todas las aserciones satisfechas en el candidato.
- **FAIL:** prueba ejecutada con fallo; investigar y repetir.
- **SKIP:** prueba omitida, con motivo registrado; nunca equivale a PASS.
- **NOT RUN / BLOCKED:** prueba no completada o entorno incapaz de ejecutarla.
- **Por implementar:** falta cobertura automatizada del caso indicado; una
  prueba estática, un fixture o una captura no suplen el flujo real.

## 4. Matriz de certificación PostgreSQL

Todas las filas requieren ejecución real. S§n se refiere al subescenario
n de [postgres-cash-services.test.ts](../../test/postgres-cash-services.test.ts).
Los casos nuevos no cubiertos por las pruebas existentes deben añadirse sin
reducir sus aserciones. Estado actual de todas las filas: **PENDIENTE**.

| ID | Escenario / expectativa de aceptación | Cobertura existente o pendiente |
| --- | --- | --- |
| PG-C01 | Apertura por fecha, moneda y sucursal correcta; apertura con conteo real de cero; impedir operar día de bóveda cerrado o atrasado. | S§1, §8, §11; `postgres-vault-inventory-day.test.ts`. Añadir regresión específica de día atrasado si no está cubierta. |
| PG-C02 | Apertura y fondo inicial confirmado; una jornada por caja y responsable/moneda; asignación válida, vencida o solapada; ningún fondo ni asiento duplicado. | S§2–§3; `postgres-cash-cashiers.test.ts`, `postgres-cash-vault-custody.test.ts`. |
| PG-C03 | Dos cajeros en la misma sucursal/moneda: cerrar una jornada no bloquea a la otra; custodia no se envía/cierra hasta finalizar ambas y sus entregas. Otras sucursales no deben alterar el resultado. | S§6, §13 prueban bloqueo/conservación; **ampliar fixture real a dos cajeros y dos ámbitos**. |
| PG-C04 | Jornada aprobada con saldo físico pendiente: cierre rechazado con `CASH_SESSION_HANDOFF_PENDING`; devolver a custodia original, recuento independiente y cierre correcto. | S§6; `cash-handoff.test.ts` (solo fórmula/consulta aislada; no prueba real por sí sola). |
| PG-C05 | Devolución errónea pendiente: retry exacto devuelve mismo ID; otro actor no puede cancelarla; cajero autorizado cancela con motivo, sin movimiento ni variación de inventario; declara nuevamente y termina. | S§6 ampliada. Verificar también auditoría y discrepancia de payload con misma clave. |
| PG-C06 | Reapertura válida antes de la entrega cuando proceda; negativa mientras hay operaciones pendientes o después de devolución confirmada/traspaso recibido; cierre definitivo terminal. | S§6/§7b/§13; `postgres-cash-custody-handoff.test.ts`. Añadir confirmación/nueva carrera por traspaso formal. |
| PG-C07 | Oficial no puede declarar o cerrar custodia con caja viva, entrega o traspaso sin resolver, incluido retorno de tránsito rechazado. Reapertura válida de custodia no terminal cuando fecha sigue abierta; rechazo con otra custodia incompatible. | S§6–§9 y §13; `postgres-cash-transit-and-legacy.test.ts`. Ampliar casos de traspaso/reapertura concurrente. |
| PG-C08 | Transferencia solo hacia/desde participantes válidos para su tipo, caja activa, moneda, sucursal y jornada; receptores oficiales con custodia abierta y asignaciones válidas. | `postgres-cash-transfers.test.ts`, `postgres-cash-leg-guards.test.ts`, `postgres-cash-cashiers.test.ts`. Añadir casos de nuevas guardas y verificar traspasos entre sucursales autorizadas. |
| PG-C09 | Cuadre exacto, diferencia positiva y negativa, documentación/revisión independiente, arqueo activo bloqueante; compensación en custodia correcta, sin alterar la historia. | S§6, §7, §12; `postgres-cash-differences.test.ts`, `postgres-cash-self-adjustment.test.ts`, `postgres-cash-audit-closure-guard.test.ts`. |
| PG-C10 | Carreras de registro/confirmación, devolución frente a traspaso, devolución frente a reapertura, y fondeo frente al cierre: una única resolución válida, sin doble efectivo ni estado huérfano. | S§2–§3 y §6 cubren concurrencia/idempotencia parcial. **Ampliar carreras específicas del candidato** con transacciones independientes. |
| PG-C11 | Operar y consultar solo tenant/sucursal/moneda/actor autorizado; denegaciones no generan modificaciones. Separar operar caja, entregar fondos, revisar y cerrar; no ampliar permisos del cajero. | `postgres-cash-foreign-drawer.test.ts`, `postgres-cash-portfolio-runtime.test.ts`, `postgres-cash-operational-type.test.ts`; ampliar comprobación de cancelación por dirección y alcance con runtime restringido. |
| PG-C12 | Caja/contabilidad: cobro, anulación, desembolso, reverso, pago de préstamo desde cuenta, depósitos/retiros de ahorro que usan efectivo; conciliación sin duplicación ni pérdidas. | S§4–§6, `postgres-cash-disbursement.test.ts`, `postgres-financial-e2e.test.ts`, suites PostgreSQL de Ahorros y Contabilidad. |
| PG-C13 | Cierre de custodia y bóveda, balance final de dinero y denominaciones; bloqueo de operaciones cuando la fecha está cerrada, y de módulos desactivados. | S§7–§8/§11; `postgres-vault-inventory-day.test.ts`, `postgres-cash-contract-gaps.test.ts`. |
| PG-C14 | Inmutabilidad de hechos, ledger, reversos, auditoría e integridad contable; comprobar restricciones de base con runtime y no solo owner de tablas. | S§10; `postgres-cash-ledger-immutability.test.ts`, `postgres-accounting-core.test.ts`, `postgres-financial-integrity.test.ts`. |

### Oráculo monetario reproducible

S§6 usa una diferencia real en la gaveta y su compensación de prueba: esperado
posterior a ajuste **RD$208,000 (104 × RD$2,000)**. Se registra y cancela una
devolución pendiente de RD$2,000 sin modificar ese saldo ni las 104 unidades.
La devolución válida confirmada deja la caja en RD$0, transfiere RD$208,000
a la custodia original (Dr 1108 / Cr 1105 en el fixture), y no duplica el asiento.
El oficial queda con RD$608,000 (304 unidades); S§7 cierra la custodia y la
bóveda contra sus libros. Es el resultado **esperado de la prueba**, no una
medición del candidato ejecutada con PostgreSQL.

Para cualquier fixture, verificar las tres representaciones: saldo de dinero,
valor total de denominaciones y contabilidad (débitos = créditos con
procedencia única). Entre custodias incluir el efectivo en tránsito; un
rechazo/cancelación no contabilizado no crea movimiento y un retorno de
tránsito sigue el reverso formal. Por separado comprobar fondos iniciales,
arqueos, expedientes y ajustes reales; nunca corregir el cuadre cambiando
datos históricos.

## 5. Matriz de navegador y experiencia de usuario

Karma comprueba componentes; Playwright debe recorrer la aplicación real con
autenticación, permisos y datos sintéticos, no sustituir sus respuestas por
mocks en las pruebas de aceptación. Los escenarios deben quedar verificables
por persona, rol, acción, estado y resultado. Chromium escritorio 1440,
tableta 768 y móvil 390; WebKit móvil 390 con los perfiles existentes. Todos
los recorridos están **pendientes** de ejecución en este corte.

| ID | Recorrido / resultado exigido | Cobertura |
| --- | --- | --- |
| UI-C01 | Desde Caja, el oficial identifica la fecha y abre bóveda/custodia; cuando hay fecha atrasada o cerrada se muestran la causa y el siguiente paso, sin ofrecer nuevos fondeos. | Ampliar E2E de Caja. |
| UI-C02 | Cajero con asignación vigente identifica su caja/fondo, confirma por denominaciones; sin asignación o sin entrega se presenta explicación accionable. | `cashier-day.components.spec.ts`; ampliar E2E. |
| UI-C03 | Al transferir a cajero no aparecen usuarios generales, asignaciones vencidas ni ajenas a la bóveda; al cambiar a transferencia entre sucursales se muestran solo receptores elegibles. Caja y oficial se ajustan a selección y disponibilidad. | `cash-transfer-dialog.component.spec.ts`; ampliar E2E. El E2E histórico de `member-picker` valida asignar caja, no este selector de traspasos. |
| UI-C04 | Cajero declara y envía cuadre; revisor autorizado aprueba/rechaza. El usuario no puede aprobar su propio caso salvo el contrato existente de cierre directo. Texto y acciones corresponden al estado real. | `cashier-day.components.spec.ts`; ampliar E2E de dos sesiones independientes. |
| UI-C05 | Tras aprobación, el cajero ve el importe pendiente y declara devolución sin permiso general de traspasos. El oficial recibe aviso/pendiente, cuenta de forma independiente, confirma; después se habilita cierre definitivo. | Specs de jornada; **nuevo E2E integral a implementar**. |
| UI-C06 | Error de digitación: cancelar devolución pendiente con motivo, actualizar ambos usuarios, volver a registrar. Una entrega confirmada no se cancela como pendiente. Evitar dobles envíos y manejar error de API sin perder contexto. | Specs de jornada; extender E2E y verificación de ambos actores. |
| UI-C07 | Con dos cajeros, se finaliza uno, el otro sigue abierto y se identifica por nombre/caja como pendiente de custodia. Tras terminar ambos se cierra custodia y bóveda; el cierre operativo muestra su propio estado. | **Nuevo E2E con dos cajeros**. |
| UI-C08 | Custodia original no disponible: la UI explica el bloqueo y dirige únicamente al usuario autorizado a revisarla; no redirige dinero ni ofrece abrir una custodia terminal. Cambiar custodia no muestra datos obsoletos. | `cashier-day.components.spec.ts`; ampliar E2E. |
| UI-C09 | Arqueos activos, diferencias, asignaciones, historial y alcance de roles: conservar operaciones y navegación existentes, sin exposición de datos ajenos. | E2E existentes en `cash158`, `cash-scope` y `cash-audits`. |
| UI-C10 | En escritorio, tableta y móvil: acciones principales claras y en orden, etiquetas y controles accesibles por teclado, conteos legibles, mensajes comprensibles, sin desbordamientos ni errores de consola. | Specs responsive; ejecutar perfiles Chromium/WebKit y ampliar el flujo principal. |

Criterio de usabilidad: un operador nuevo, siguiendo únicamente las acciones
visibles y el manual operativo, debe completar el ciclo normal sin buscar
un formulario de traspaso general para devolver el efectivo. Ante un bloqueo
debe reconocer el objeto pendiente, el responsable y qué resolver primero.
Documentar también el recorrido manual en local si se usa para complementar
el E2E; no sustituye las regresiones automáticas exigidas.

## 6. Procedimiento reproducible para completar la certificación

### 6.1. Preparación

1. Usar una máquina de desarrollo o runner autorizado con toolchain del
   repositorio (Node.js 24, PostgreSQL 17 y Chromium/WebKit de Playwright),
   dependencias instaladas y posibilidad de ejecutar procesos locales, crear
   memoria compartida y sockets de prueba. No cambiar protecciones del
   sistema para forzar el arranque.
2. Desde la raíz de AlgoCrédito, registrar fecha, revisión Git, cambios
   locales, versiones de herramientas, versión/huella del baseline y esquema
   objetivo. Conservar el candidato exacto: este corte tenía cambios
   pendientes en Caja y la intervención paralela de roles.
3. **Comprobar correspondencia del esquema**: ambos arneses restauran el
   baseline indicado por su manifiesto; no aplicar automáticamente todos los
   SQL pendientes. En este corte el baseline local era 234 y había candidatos
   de roles 235/236. Para certificar el candidato integrado que requiera un
   esquema posterior, preparar/validar primero su artefacto compatible
   siguiendo el procedimiento histórico inmutable y usar la misma imagen
   validada en ambos arneses. No mezclar resultados de distintos candidatos.
4. Los comandos siguientes se ejecutan exclusivamente en local. Los arneses
   crean y eliminan sus propias bases en loopback. No sustituir sus URLs por
   producción ni reutilizar una base persistente. Registrar salida completa
   y exit status en una carpeta de evidencias privada.

### 6.2. Backend focal, general y PostgreSQL

Desde la raíz, con Bash:

```bash
set -o pipefail
evidence="$(mktemp -d /tmp/ac-cash-cert.XXXXXX)"
chmod 700 "$evidence"

(
  cd backend
  DOTENV_CONFIG_PATH=/dev/null \
  DATABASE_URL='postgresql://build:build@127.0.0.1:1/build' \
  JWT_SECRET='solo-para-compilar-no-es-un-secreto-real-0001' \
  node --import tsx --test \
    test/cash-handoff.test.ts test/cash-module.test.ts \
    test/cash-denomination-catalog.test.ts \
    test/accounting-core-authorization.test.ts \
    test/loan-core-authorization.test.ts
) 2>&1 | tee "$evidence/backend-focal.log"

(cd backend && npm run test:build) 2>&1 | tee "$evidence/backend-general.log"

bash deployment/tests/postgres-complete.test.sh \
  2>&1 | tee "$evidence/postgres-complete.log"
```

Si el candidato requiere un baseline validado distinto al de `database/`,
usar `POSTGRES_TEST_BASELINE_DIRECTORY` y
`LOCAL_UI_BASELINE_DIRECTORY` apuntando al directorio validado
correspondiente. No editar archivos de baseline ya certificados. La ruta
canónica `postgres-complete` ejecuta `backend/scripts/run-postgres-tests.mjs`
y las raíces `test/postgres-*.test.ts` con pruebas reales. Un mensaje
`OMITIDA:` al faltar herramientas, aunque termine en 0, **no es PASS**.
No usar los perfiles históricos R4/220–228 como sustituto del esquema
objetivo. Verificar que el log incluye P0-1 de Préstamos, P0-2 de Caja,
P0-3 de Contabilidad y P0-4/Financial E2E, conforme a sus expedientes
[Préstamos](../LOAN_CORE_P0_AUDIT.md), [Caja](CASH_P0_2_AUDIT.md),
[Contabilidad](../ACCOUNTING_CORE_P0_3_AUDIT.md) y
[Financial E2E](../FINANCIAL_CORE_P0_4_AUDIT.md).
Para escenarios con roles restringidos y perfiles condicionales, seguir
[TESTING.md](../../../docs/TESTING.md) y ejecutar los perfiles necesarios
en el clúster desechable correspondiente; justificar cada skip.

### 6.3. Karma y Playwright

Ejecutar primero los componentes focales y luego todo el frontend:

```bash
(
  cd frontend
  npm test -- --watch=false --browsers=ChromeHeadless --no-progress \
    --include=src/app/features/cash/components/cashier-day.components.spec.ts \
    --include=src/app/features/cash/components/cash-transfer-dialog.component.spec.ts
) 2>&1 | tee "$evidence/karma-cash.log"

(
  cd frontend
  npm test -- --watch=false --browsers=ChromeHeadless --no-progress
) 2>&1 | tee "$evidence/karma-full.log"
```

Con Chrome/Chromium disponible y, si corresponde, `CHROME_BIN` apuntando al
binario local válido. No contar la compilación de specs como ejecución.
Los siguientes perfiles ya existen; `LOCAL_UI_DEVELOPMENT=1` usa el
frontend de desarrollo en el arnés desechable. Instalar los navegadores
Playwright del proyecto en ese entorno si faltan (Chromium y WebKit).
Las pruebas nuevas UI-C01–C08 deben añadirse a este grupo o un grupo
equivalente específico de Caja para evitar que el PASS de las regresiones
históricas se interprete como PASS del cierre guiado extremo a extremo.

```bash
# Caja: Chromium (escritorio/tableta/móvil) y WebKit (móvil).
LOCAL_UI_DEVELOPMENT=1 bash deployment/tests/cash158-ui-local.test.sh \
  2>&1 | tee "$evidence/e2e-cash-chromium.log"
LOCAL_UI_DEVELOPMENT=1 UI_E2E_BROWSER=webkit \
  bash deployment/tests/cash158-ui-local.test.sh \
  2>&1 | tee "$evidence/e2e-cash-webkit.log"

# Cierre guiado de dos cajeros en sesiones de navegador independientes.
for engine in chromium webkit; do
  LOCAL_UI_DEVELOPMENT=1 CASH158_UI_E2E=1 CASH_GUIDED_UI_E2E=1 UI_E2E_BROWSER="$engine" \
    LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.cash-guided.config.ts \
    bash deployment/tests/onboarding-local-e2e.test.sh
done

# Arqueos y guardas de cierre, en un proceso independiente.
LOCAL_UI_DEVELOPMENT=1 CASH158_UI_E2E=1 CASH_AUDITS_UI_E2E=1 \
  LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.cash-audits.config.ts \
  bash deployment/tests/onboarding-local-e2e.test.sh \
  2>&1 | tee "$evidence/e2e-cash-audits-chromium.log"
LOCAL_UI_DEVELOPMENT=1 CASH158_UI_E2E=1 CASH_AUDITS_UI_E2E=1 \
  UI_E2E_BROWSER=webkit LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.cash-audits.config.ts \
  bash deployment/tests/onboarding-local-e2e.test.sh \
  2>&1 | tee "$evidence/e2e-cash-audits-webkit.log"

# Alcance de roles (cada motor en su propio clúster).
LOCAL_UI_DEVELOPMENT=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.cash-scope.config.ts \
  DRAFT_BROWSER=chromium bash deployment/tests/onboarding-local-e2e.test.sh \
  2>&1 | tee "$evidence/e2e-cash-scope-chromium.log"
LOCAL_UI_DEVELOPMENT=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.cash-scope.config.ts \
  DRAFT_BROWSER=webkit bash deployment/tests/onboarding-local-e2e.test.sh \
  2>&1 | tee "$evidence/e2e-cash-scope-webkit.log"
```

No elevar privilegios de la aplicación ni deshabilitar controles para lograr
un PASS. Si un recorrido falla, preservar salida (y captura/traza de datos
sintéticos cuando sea necesario), corregir la causa con la autorización
correspondiente y repetir el escenario y las regresiones pertinentes.

## 7. Pendientes y criterios de liberación

| Compuerta | Condición para cerrar | Estado del corte |
| --- | --- | --- |
| G1 — Entorno | Clúster desechable y navegadores funcionales, toolchain validado, socket Unix de Evidence operativo. | BLOQUEADA |
| G2 — Cobertura nueva | Completar los casos nuevos de matrices PG y UI, en particular dos cajeros, carreras, devolución y traspaso formal. | PENDIENTE |
| G3 — Backend | Focal y general sin fallos; clasificación de skips con ejecución real separada de los obligatorios. | PENDIENTE: 1 FAIL de entorno en suite general |
| G4 — PostgreSQL | Todos los casos PG aprobados, P0-1…P0-4 y Financial E2E completos, conciliación e integridad sin regresiones ni skips obligatorios. | BLOQUEADA |
| G5 — Frontend | Karma completo y E2E del cierre guiado más regresiones Caja/Arqueos/Roles en Chromium y WebKit, sin fallos. | BLOQUEADA |
| G6 — Revisión final | Evidencia del mismo candidato, aprobación técnica de invariantes y límites, ningún P0/P1 abierto. Actualizar PROJECT_STATE y Financial Core Protected Baseline. | PENDIENTE |
| G7 — Release/producción | Solo después de G1–G6: empaquetado y validaciones de instalación, respaldo/restauración, actualización y smoke post-deploy conforme a procedimientos de release. | NO AUTORIZADA EN ESTE CORTE |

**Decisión:** G1–G6 son obligatorias para declarar READY/PROTECTED local en
el alcance revisado. G7 es una autorización y validación separada para
producción. Los PASS históricos no cubren el candidato actual. Mientras
existan pruebas obligatorias omitidas o fallidas, el dictamen permanece
**NO GO**. No se rebaselinea para eliminar un fallo.

### Registro de cierre de la certificación

Completar con resultados reales en el siguiente corte (sin borrar este):

- Revisión/huella del árbol probado:
- Fecha y entorno de ejecución:
- Baseline, esquema aplicado y comprobación de integridad:
- Logs y resultado de backend focal/general:
- Logs de PostgreSQL completo, P0-1…P0-4 y Financial E2E:
- Resultado por PG-C01…PG-C14 e UI-C01…UI-C10:
- Logs Karma / Chromium / WebKit y evidencias visuales sintéticas:
- Omisiones justificadas, pruebas complementarias y defectos pendientes:
- Reconciliación, auditoría, RLS y comprobación de no duplicación:
- Dictamen técnico y responsable de revisión:
- Autorización y comprobaciones de release/producción (separadas):

Guardar resultados durables sanitizados en el expediente del repositorio o en
`deployment/reports/` cuando se ejecute la certificación. Excluir credenciales,
JWT/DPoP, datos de clientes, volcados y claves de los archivos de evidencia.

## 8. Integración con autorización 237 — continuación 2026-12-14

**PENDING RECERTIFICATION / NO GO.** El propietario autorizó completar el flujo
y compatibilizarlo con el modelo 237, incluida la semántica financiera
estrictamente necesaria. El [contrato 237](../../../docs/ROLE_MEMBERSHIP_237.md)
y su evidencia se preservan. Este corte no modifica SQL histórico, baseline,
verificadores, Billing Core, Admin ni la base persistente. No ejecuta commits,
empaquetado productivo ni despliegues.

### Cambios de la integración

- La consulta de miembros de Caja ya no necesita el rol de presentación.
  El permiso efectivo y la propiedad comprobada de 237 autorizan acciones.
  El nombramiento operativo vigente en la sucursal, la membresía y la cuenta
  activa, más la designación física de caja/bóveda, determinan elegibilidad
  para iniciar fondeos, custodias y traspasos. Una función ausente, vencida
  u oculta por RLS no se trata como válida. Se conserva la administración
  directa ya autorizada del propietario, sin convertirlo en un cajero.
- Los listados devuelven elegibilidad operativa por persona y sucursal.
  La UI relaciona custodio y cajero por bóveda, excluye funciones no
  elegibles y no ofrece jornadas atrasadas para nuevos fondeos. Se conserva la devolución formal de jornadas anteriores para resolver obligaciones reales. Las
  operaciones abiertas se resuelven por su expediente, no por un nuevo
  nombramiento ficticio. Cambiar la función en Equipo no puede abandonar
  una asignación física activa: su retiro/traslado sigue el circuito de Caja.
- Los traspasos de oficial/cajero se limitan a una sucursal, moneda y
  jornada válida del responsable; el cruce ordinario de sucursales sigue
  el flujo bóveda–bóveda. Marcar una operación ordinaria extraordinaria
  no omite la elegibilidad del oficial. Conserva sus controles de aprobación.
- Aperturas y fondos nuevos exigen el día vigente; no se crea otro fondo
  sobre una jornada sin terminar. Los cambios conservan la capacidad de
  reabrir custodias no terminales mediante su motivo auditado. Una custodia
  terminal no se reabre: el expediente requiere recuperación física y
  contable legítima, no un fondo simulado. La UI distingue este caso y señala
  la devolución formal a una custodia real y elegible cuando corresponda;
  falta certificar el recorrido con datos históricos.
- La entrega reintentada compara caja, responsable, tipo, monto, motivo
  y billetes. Entregas, devoluciones y traspasos comparten la serialización
  por jornada antes de leer la custodia. Los bloqueos de custodia consideran
  jornadas vinculadas a su asignación física; el día de bóveda conserva
  sus bloqueos generales por sucursal.
- Se añadieron a la prueba PostgreSQL por servicios el ciclo real de dos
  cajeros, uno con rol de nombre independiente y sin vínculo primario,
  carrera devolución/traspaso, cierre del primero mientras el otro sigue
  activo, declaración de cero, y conciliación de billetes y cuentas.
  Se reforzaron los fixtures con nombramientos explícitos, sin cambiar
  aserciones financieras P0. Se añadieron specs del selector y cinco
  verificaciones aisladas de guardas. Las expectativas antiguas del
  roster y del mock de sesión de archivos de cumplimiento se alinearon
  con el contrato 237 ya implementado, preservando sus aserciones de acceso.

### Evidencia y estado del nuevo corte

| Comprobación | Resultado |
| --- | --- |
| Backend focal | 63 PASS, 0 FAIL, 0 SKIP; incluye regresiones Caja, contabilidad, crédito y 237. Log temporal: /tmp/ac-cash237-focal-complete.log. |
| Backend general | 1,328 PASS, 1 FAIL, 285 SKIP (1,614 pruebas); único fallo: socket Unix Evidence, listen EPERM. Log: /tmp/ac-cash237-final-integrated.log. |
| Tipos backend y Angular | PASS sin emitir: backend y plantillas/tipos Angular (/tmp/ac-cash237-final-integrated-ui.log). No equivalen a ejecución de componentes. |
| Compatibilidad baseline | Guardas de solo lectura: empty 0 → 237 y baseline 234 (applied 234) → 237 PASS con huella de esquema archivada. Inventario del baseline inalterado por Caja. |
| PostgreSQL 17 canónico y P0/Financial E2E | BLOCKED / NOT RUN: initdb shmget ENOSPC (/tmp/ac-cash237-postgres.log). Docker no permite acceso al socket desde esta sesión. |
| Karma | BLOCKED / NOT RUN: ChromeHeadless no inicia (/tmp/ac-cash237-karma.log). |
| Playwright | BLOCKED / NOT RUN: el arnés de Caja no logra crear su PostgreSQL efímero (/tmp/ac-cash237-e2e.log). Chromium/WebKit de aceptación sin ejecución. |
| Admin004 | Sin cambio de esquema ni del puente de Admin. Se preserva la evidencia 237 previamente validada; no requiere regenerar Admin por estos cambios. |

Los PASS de ROLE_MEMBERSHIP_237 pertenecen al código de su corte. No se
reutilizan como resultados de Caja después de modificar estas guardas,
asignaciones y pruebas. No hay evidencia de que los 14 escenarios
transaccionales o 10 recorridos UI completos hayan pasado el candidato nuevo.

**Matriz pendiente:** PG-C01–C14 requieren ejecución en PostgreSQL y
confirmación individual. S§14 añade cobertura a PG-C03, PG-C04, PG-C10,
PG-C11 y PG-C13; S§2 amplía idempotencia de fondo, S§6 conserva cancelación
y S§13 la reapertura. Falta demostrar también las carreras de reapertura
y fondeo frente a cierre, aislamiento entre sucursales y la recuperación
de casos terminales históricos que no admitan las transiciones actuales.
UI-C01–C10 permanecen pendientes; las nuevas specs ejercitan listas y
estado de componentes, pero aún se debe completar el E2E real del ciclo
nuevo con dos actores y dos cajeros. Un PASS de Karma o E2E histórico no
satisface automáticamente esos casos. G1–G6 siguen abiertas. Por seguridad,
no se resuelve una custodia terminal modificando su estado o el libro.

Los comandos de §6 siguen siendo el procedimiento de recertificación en
un entorno que soporte PostgreSQL y navegadores. No utilizar la base
persistente que ya está en 237 para ejecutar pruebas. No se ha reducido
ningún gate ni se ha convertido el fallo de Evidence en una omisión.


## 9. Ejecución con Docker y navegadores — 2026-12-14

**Dictamen técnico local: NO GO para certificar Caja.** Se levantaron clústeres
desechables con PostgreSQL 17 (`postgres:17-bookworm`), puertos de loopback
dinámicos y el backup oficial 237, validado por SHA-256 en cada restauración.
Se usaron copias temporales de los arneses para sustituir el arranque nativo
por Docker, con el rol de ejecución sin propiedad de tablas ni BYPASSRLS
donde la prueba lo exige. Chromium y WebKit son los binarios Playwright del
proyecto. El frontend se compiló en modo desarrollo en un directorio
temporal. El árbol parte de `f7e98bc` y contiene cambios locales sin commit.

| Compuerta | Resultado de este corte |
| --- | --- |
| G1 — Entorno | PASS. Docker, PostgreSQL 17, Chromium, WebKit y prueba del socket Unix de Evidence 1/1. |
| G2 — Cobertura | Dos cajeros, cancelación auditada, devolución frente a traspaso y reapertura, fondeo frente a cierre y fecha anterior: ejercitados en PostgreSQL. El cierre guiado pasó en los cuatro perfiles. El expediente legado de UI-C08 sigue sin acreditarse. |
| G3 — Backend | Se reprodujo de forma aislada la única prueba fallida del backend general previo y pasó en este entorno. Los chequeos focales de PostgreSQL ejercitaron los servicios reales. |
| G4 — PostgreSQL | Focal 220/220, incluidos P0-2, P0-3, Financial E2E P0-4 31/31, integridad y RLS. Segunda ejecución 6/6 bajo runtime restringido y última repetición de servicios/bóveda 32/32 con la sucursal adicional. El barrido canónico inicial dio 1694 PASS, 134 FAIL y 24 SKIP, con fallos de P0-1 en refinanciaciones que el fixture intentaba autoaprobar, además de fallos en otros módulos. Los fallos reproducidos de Caja se corrigieron y verificaron focalmente. La compuerta general permanece abierta. |
| G5 — Frontend | Karma Caja y puesto de caja 83/83. Karma global 2045 PASS y 19 FAIL, en Usuarios, Roles, horarios, auditoría y puesta en marcha. Playwright histórico Caja 6 Chromium y 2 WebKit, Arqueos 6 Chromium y 2 WebKit, alcance 2 por motor y cierre guiado 3 Chromium y 1 WebKit, todos PASS. |
| G6 — Dictamen | NO GO. Se conserva la evidencia histórica y las compuertas generales permanecen abiertas. |
| G7 — Producción | Fuera del alcance autorizado. |

### Evidencia focal de las matrices

- **PG-C01, C02 y C13:** arrastre, apertura en cero, fecha anterior y fecha
  cerrada, idempotencia del fondo, cierre por moneda y módulo desactivado.
- **PG-C03–C07 y C10:** dos jornadas contemporáneas, efectivo pendiente,
  cancelación de la devolución por su creador con un solo evento de auditoría,
  discrepancia bajo la misma clave, negativa tras confirmar, devolución frente
  a traspaso/reapertura y fondeo frente a cierre. El libro, las denominaciones
  y los saldos se comprobaron después de las carreras. Se rechazó la cancelación desde la sucursal ajena y su jornada abierta no bloqueó el cierre principal.
- **PG-C08, C09, C11, C12 y C14:** participantes y alcances, traspasos,
  arqueos y diferencias, aislamiento RLS, cobros y reversos, desembolso con
  billetes, conciliación contable y libro inmutable. La custodia terminal
  rechazó la reapertura; la recuperación completa de casos históricos que
  requieran una custodia alternativa queda sin acreditar.
- **UI-C01–C07 y C10:** el circuito guiado verifica la fecha atrasada, el
  fondeo y el recuento ciego, roles y selectores de traspaso, revisión ajena,
  cancelación con motivo, devolución y cierre de dos gavetas. La bóveda
  cerró con RD$20,000 declarados y el servidor confirmó que el conteo cuadró.
  El recorrido comprueba navegación por teclado y ausencia de desbordamiento
  y excepciones de página en los perfiles ejecutados.
- **UI-C08:** el recorrido confirma que la custodia cerrada no ofrece
  reapertura. La guía y el selector de una custodia histórica no disponible
  siguen sin completar un recorrido E2E con un expediente legado.
- **UI-C09:** arqueo activo bloquea el cierre real y los expedientes
  conservan filtros y detalle. El cajero atiende cualquier cartera de su
  sucursal y el cobrador solo la propia. Los datos de arqueo activo se
  aislaron de las diferencias abiertas usadas para probar filtros.
- **Defectos reproducidos en navegador:** la jornada pendiente ocultaba la
  confirmación del fondo. Los recuentos cargados de forma asíncrona podían
  quedar vacíos y la jornada seguía mostrando el estado anterior tras
  confirmar. Se reparó la visibilidad, la actualización del formulario y el
  refresco de la jornada. El selector marca para actualizar las opciones
  cuando llegan las asignaciones autorizadas.

Los logs quedaron en `/tmp/ac-cash-cert.iEc4xN/`: `postgres-final.log`,
`postgres-races-branches.log`, `postgres.log`, `karma-cert.log`,
`karma-full-final.log`, `concluded-guided-*.log` y `retest-{audits,scope}-*.log`.
Los ensayos no actualizaron PostgreSQL persistente, SQL histórico, Billing
Core ni saldos y asientos reales. Sin commit, push, build productivo ni deploy.

## 10. Recuperación de custodia terminal — 2026-12-14

**Dictamen local: NO GO integral.** La recuperación se implementó y pasó
de extremo a extremo. Persisten fallos en el barrido PostgreSQL general.
El flujo vigente está descrito en [Caja](CASH_FLOW.md#recuperación-de-una-custodia-original-terminada).
Se reutilizaron transferencias, permisos, custodia, auditoría y contabilidad
de 237. No se necesitó migración.

- La jornada aprobada conserva su custodia de origen. La solicitud exige
  justificar el traslado del importe exacto a una custodia abierta del
  mismo ámbito. El tercero aprueba y dos personas distintas despachan y
  reciben. Si no coinciden las denominaciones, el intento queda auditado y
  los billetes siguen en tránsito. Si falla la contabilización, la
  transición se revierte completa.
- El cierre exige conciliación. La prueba comprueba que el tránsito termina
  en cero, que el efectivo llega al receptor y que la custodia y el asiento
  de apertura originales conservan su estado. Una transferencia legada
  ya despachada bajo otro contrato o una diferencia física que no pueda
  conciliarse sigue bloqueada y requiere resolver su expediente existente.
- PostgreSQL 17 desechable: Caja y bóveda 33/33 en el corte final, incluidos
  importe distinto, autorización de otra sucursal, idempotencia, actor
  indebido, recuento incorrecto, retención de la constancia e integridad de
  los dos tramos contables. La prueba positiva usa una custodia terminal
  sintética en la fecha operativa vigente. Las regresiones de fecha y período
  cerrado se ejercitan por separado.
  Las regresiones focales dieron 105/105 y 97/97 en perfiles con pruebas
  compartidas. Financial E2E P0-4 pasó 31/31. La prueba de membresías, con
  la identidad técnica real y la protección del último rol, pasó 19/19.
- Chromium y WebKit completaron la recuperación con identidades distintas.
  Pasaron Chromium de escritorio, tableta y móvil, y WebKit móvil. Cada
  perfil se ejecutó con un servidor y clúster desechables propios para
  conservar los límites de frecuencia del servidor.
  La regresión guiada ordinaria pasó en los tres perfiles de Chromium y en
  WebKit móvil. Se utilizó únicamente un build de desarrollo y datos
  sintéticos.
- Los fallos de Karma se reprodujeron sobre el contrato anterior de
  membresías, propiedad, horarios y presentación de errores. Se corrigieron
  fixtures y se verificaron el delta, la confirmación y la atomicidad del lote.
  Karma general pasó 2064/2064. El backend general sin PostgreSQL pasó
  1329 pruebas y conserva las omisiones de perfiles dependientes de base.
- En PostgreSQL se corrigieron los fixtures de revisión independiente de
  refinanciaciones, el actor técnico y la auditoría obligatoria de
  membresías, la fecha de empresa para tareas, el mock HTTP de bitácora y
  el arranque del caso de concurrencia de cartera sobre Docker. Las pruebas
  de alcance de cartera (8/8), exportaciones (14/14), autorización de
  reportes y cuotas (16/16) y expedientes de clientes empresa y KYB
  (11/11 y 21/21) pasaron tras incorporar el contexto y los permisos
  explícitos que usa 237. La cobertura contable pasó 9/9 al restablecer
  un revisor independiente para la reestructuración del fixture. El barrido diagnóstico
  anterior a las últimas correcciones terminó con 1719 aprobadas, 111
  fallidas y 24 omitidas. Incluye fallos que ya se corrigieron y se volvieron
  a ejecutar focalmente. Persisten fallos adicionales en habilitación de
  Cuentas, Contabilidad y otros flujos fuera de Caja.

Evidencia local en `/tmp/ac-cash-recovery.ddrRRr/`, especialmente
`postgres-retention-proof.log`, `postgres-focused.log`, `postgres-last.log`,
`postgres-memberships.log`, `postgres-client-scope.log`, `postgres-exports.log`,
`postgres-payment-report-policy-final.log`, `postgres-k1-verified.log`,
`postgres-k2k3.log`, `postgres-coverage.log`, `postgres-red.log`,
`karma-final.log`, `backend-general-final.log` y los perfiles
`recovery-*.log`. La base
persistente y el historial de esquema se preservaron. Sin cambios en
Billing Core, commits, push, builds productivos ni despliegues.

## 11. Jornadas históricas y regresión de PostgreSQL — 2026-12-14

**Dictamen actualizado: GO técnico local para Caja y Financial Core sobre
el candidato 238.** El runner completo de PostgreSQL 17 terminó con
1903/1903 aprobadas, 0 fallos, 0 omisiones y 0 cancelaciones. Este
resultado sustituye el dictamen integral del corte anterior. El esquema
237 conserva el defecto SQL reproducido en liquidación externa.

La recuperación se verificó con jornadas del mes anterior en un período
abierto y en un período cerrado formalmente. En ambos casos se exigieron
aprobación independiente, recepción por importe exacto y conciliación
explícita. Se comprobaron el rechazo entre empresas o sucursales, el
reintento idempotente y la permanencia del saldo en tránsito ante un
recuento discrepante. Los tramos de despacho y recepción se registraron
en la fecha operativa vigente. La prueba comparó la custodia, el asiento
original y el período histórico antes y después. Al conciliar, el tránsito
volvió a cero y la custodia receptora conservó el efectivo recibido.

Las regresiones se agruparon en tres causas. Los fixtures de Cuentas,
Contabilidad y otros módulos requerían el contexto de membresía,
sucursal y revisión independiente que exige 237. La configuración del
clúster desechable se corrigió a UTF-8 y se desactivó JIT en ese clúster
para las carreras, conservando los límites de tiempo de las consultas.
Finalmente se corrigieron defectos del código de consulta de clientes,
transferencias, selección de reglas de intereses y propagación de errores
del contexto PostgreSQL. Las guardas de liquidación de intereses en
efectivo y bancaria fallaron en 237 con SQLSTATE `42703` al consultar
`account_products.regulatory_class`. El
[upgrade 238](../../../database/algocredito_upgrade_238_external_interest_product_type.sql)
toma la clasificación del catálogo de tipos y preserva las guardas de
elegibilidad, segregación y retención.

El migrador oficial aplicó 237 → 238 y confirmó que la repetición no tenía
pendientes. La instalación limpia se reconstruyó desde el historial y su
restauración pasó 94/94 pruebas focales. Las regresiones P0 focales y
Financial E2E pasaron 113/113. La selección adicional de autorización,
guardas de Caja y Cumplimiento C5–C7 pasó 26/26. Caja guiada pasó en
Chromium de escritorio y WebKit móvil. Karma pasó 2064/2064. Todas las
bases de prueba fueron desechables y usaron PostgreSQL 17. Se conservó
el contrato de autorización introducido en 237.

La evidencia local está en `/tmp/ac-pg237-fix.S540JC/`.
`savings-modes-tap.log` registra la reproducción en 237.
`postgres-final-238-rerun.log` registra la migración, su repetición y
la corrida completa. `financial-core-p0-238.log`,
`baseline-238-focal.log`, `focal-authorization-238.log` y
`ui-{chromium,webkit}-238.log` registran las comprobaciones focales.
La actualización local posterior fue autorizada y verificada por separado.
El [estado del proyecto](../../../docs/PROJECT_STATE.md#esquema-local-238--integración-y-regresiones-de-postgresql)
registra su respaldo, integridad y compatibilidad con Admin004.
