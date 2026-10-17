# Cierre técnico CJ/EG y schema158 — 2026-10-17

**Veredicto: NO-GO para el despliegue manual del estado actual.**

Las regresiones financieras pasan después de corregir R-02. Sigue fallando un
requisito de integridad: el runtime no propietario puede reescribir el código de
movimientos y jornadas existentes mediante SQL. No se ha demostrado una ruta HTTP
que permita hacerlo; sí se ha demostrado el privilegio efectivo en PostgreSQL.
Una reserva congelada no protege por sí sola el identificador en su tabla original.

## Alcance y estado detectado

- HEAD: `1c27c272b6529b779c5346bbe6f9ea849ed45f65`.
- Producto backend/frontend: **1.4.0**, conservado.
- Código y baseline: **158**. Base local persistente: **157**, consultada solo en
  una transacción de lectura; no se migró ni se modificó.
- El árbol tenía98 paths modificados/no rastreados al entrar. Se guardaron sus
  huellas antes de trabajar. Se conservaron los cambios existentes y se extendieron
  únicamente los archivos indicados en K. Sin commit, push, tag, paquete publicado
  ni deploy. No se contactó producción ni AlgoBack.
- Los clústeres de validación escucharon solo en loopback y fueron desechables.
  La restauración de baselines para aprovisionarlos no fue una recuperación de una
  base operativa. No se ejecutó una restauración de recuperación.
- Evidencia de comandos, resultados y SHA-256: [manifest](cash158-recertification-2026-10-17.json).
  Los logs completos de sesión están en `/tmp/algocredito-recert158.BjmT2h`;
  los casos críticos se conservan en la carpeta de evidencia de este informe.

## A–B. R-02: causa raíz y prueba de preexistencia

El error exacto era `AssertionError [ERR_ASSERTION]` en
`backend/test/postgres-reporting-integrity.test.ts`, comprobación del panel:
`dop.amount <= 1100`. La respuesta real fue
`[{"currency":"DOP","amount":1540},{"currency":"USD","amount":550}]`.

El fixture mantiene fechas fijas. Sus dos cuotas DOP originales suman1100, y el
préstamo sustituto tiene una cuota de440 con vencimiento2026-10-15 y otra de440
con vencimiento2026-11-15. El panel usa la fecha operativa **actual** del tenant,
obtenida en PostgreSQL. Desde el16/octubre la primera cuota del sustituto ya está
vencida:1100+440=1540. La deuda del origen cancelado sigue excluida. Los reportes
que reciben el corte fijo2026-09-15 pasan; solo fallaba la expectativa del panel.

Los dos FAIL son el subcaso y su suite contenedora, no dos defectos independientes.
Clasificación: **defecto temporal de la prueba**, no defecto de Reporting ni efecto
de158. No se cambió ningún servicio de Reporting/Dashboard.

Para demostrarlo se extrajo HEAD con `git archive`, fuera del árbol actual, y se
enlazaron las mismas dependencias. La prueba, `dashboard.service.ts` y
`reports.repository.ts` eran byte idénticos a HEAD. Se ejecutó la prueba original:

| Referencia aislada | Schema | PASS | FAIL | SKIP | Resultado |
| --- | ---: | ---: | ---: | ---: | --- |
| HEAD anterior a CJ/EG |156|6|2|0|Mismo1540, mismo assertion|
| HEAD anterior a CJ/EG |158|6|2|0|Mismo1540, mismo assertion|
| Árbol de entrada, PostgreSQL completo |158|1081|2|0|Mismo subcaso y raíz|
| Árbol final, PostgreSQL completo |158|1083|0|0|GREEN|

La corrección fue autorizada expresamente durante esta sesión: «Sí, corregir solo
la prueba temporal». Ahora compara por igualdad exacta con las cuotas **vivas** del
fixture vencidas antes de `body.operationalDate`. No incorpora el origen cancelado,
no aumenta un umbral arbitrario, no omite casos ni sustituye servicios por mocks.

## C. Correcciones realizadas

1. **R-02:** expectativa temporal de la prueba descrita arriba.
2. **Compatibilidad de formatos CJ:** el motor aceptaba, por ejemplo,
   `ing/{SEQ:6}` o `ING_{SEQ:6}` aunque un ingreso también puede identificar una
   apertura y `cash_sessions_session_code_format_052` solo admite mayúsculas,
   números y guiones, con mínimo4 caracteres. RED: faltaba la excepción esperada.
   GREEN: validación por módulo en preview, guardado y emisión, sin cambiar el
   constraint SQL ni los formatos permitidos de otros módulos. Se rechaza antes
   de guardar; no se transforma silenciosamente lo solicitado por el cliente.
3. **Actualizador, sincronización:** `install lib/*` fallaba si las pruebas Python
   dejaban `lib/__pycache__`. Se instalan solo archivos. La prueba incorpora una
   carpeta de caché sintética y comprueba que no se instala.
4. **Actualizador, mantenimiento:** `cleanup` arrancaba el API anterior incluso
   cuando una migración había confirmado un nuevo schema y fallaba antes de
   activar el release. RED reproducido. Ahora consulta primero la versión y solo
   reanuda el código anterior si demuestra que no cambió; si avanzó o es desconocida,
   queda detenido y registra `rollback:not_safe`. GREEN incluye ambos casos.
5. Se añadieron pruebas de navegador reales para Caja/Usuarios/permisos y formatos
   CJ/EG, y un modo de prueba que evidencia el bloqueo de códigos históricos.
6. El backup canónico158 estaba excluido por `.gitignore`, aunque existía y los
   harnesses lo verificaban. Se añadió la excepción consistente con los baselines
   anteriores. El artefacto no se modificó; ahora puede incorporarse al release
   futuro junto con sus huellas, sin depender de un archivo ignorado del operador.

No se editaron migraciones, preflights, verifies ni baselines existentes. No se
cambiaron importes, cálculos, allocations, saldos, asientos, precios o Billing.

## D–G. Resultados finales ejecutados

| Validación | PASS | FAIL | SKIP | NOT RUN / límite |
| --- | ---: | ---: | ---: | --- |
| PostgreSQL completo final |1083|0|0|Clúster desechable, rol fixture dueño sin BYPASSRLS|
| Backend completo final |1030|0|200|199 casos PG condicionales, ejecutados en runner PG;1 comprobación Dart sin cliente móvil en este checkout|
| Frontend ChromeHeadless |1357|0|0|Suite Angular completa|
| P0-1 |19 raíces PG y unitarios del backend|0|0|Incluidos en suites anteriores; no se inventa un conteo agregado nuevo|
| P0-2 propio |18|0|0|Caja/cobros/fronteras reales; resto Cash/Payments en runner completo|
| P0-3 propio |15|0|0|Contabilidad/idempotencia/libros por moneda; resto contable en runner completo|
| P0-4 Financial E2E |31|0|0|Servicios reales, efectivo, allocations, asientos, reversos e informes|
| PG158 específico |5|0|0|Intercalado de cajeros, permisos/auditoría, concurrencia/rollback/RLS, historia y raíz|
| Unitario CJ/EG y recibos |6|0|0|Incluye RED/GREEN de formato CJ y reimpresión anterior|
| Numeraciones Chromium |3|0|0|Escritorio/tablet/móvil, CJ/EG/contratos/recibos y persistencia|
| Numeraciones WebKit |1|0|0|Móvil|
| Caja/Usuarios Chromium |3|0|0|Formulario real, cambios por ambas pantallas, validación, permisos y responsive|
| Caja/Usuarios WebKit |1|0|0|Móvil, mismo recorrido real|
| Billing Chromium |51|0|0|44 legacy +6 actualizado +1 recuperación; simulador loopback|
| Billing WebKit |51|0|0|Misma matriz móvil; no certifica proveedor/banco reales|
| Tipos, arquitectura y builds backend/frontend |PASS|0|0|Comandos y logs en manifest|
| Nginx render |PASS|0|0|Jinja2 en entorno desechable|
| Nginx operacional real |2 configuraciones|0|0|`nginx -t`, SPA/API, headers, gzip, redirects y TLS1.2/1.3|
| Contratos deployment/install/health/readiness |PASS|0|0|Readiness es contrato local, no certificación del servidor productivo|
| Actualización/rollback final |PASS|0|0|Incluye nueva regresión de fallo posterior a migrar en mantenimiento|
| Caminos de fallo |30|0|1|Carrera de dos actualizaciones omitida por falta de `flock` nativo en este entorno|
| Integridad de migraciones y `git diff --check` |PASS|0|0|Huella de artefactos de entrada conservada|
| Protección directa de códigos originales |0|2|0|**FAIL vigente**, movimientos y jornadas bajo runtime real no dueño|

Los conteos de suites anidadas no se suman al completo. El fallo deliberadamente
reproducido de protección histórica no se oculta porque el runner actual todavía
no lo incluye como obligación por defecto: se ejecuta con
`CASH158_CHECK_HISTORY=1 bash deployment/tests/upgrade-157-158-cash-sequences.test.sh`.

Las primeras pruebas UI detectaron errores de preparación: rol con nombre ya
existente, colaborador sujeto al cupo de1 acceso del trial, permisos nombrados
incorrectamente, carrera entre scroll automático y cierre del menú, y exceso de
recargas que alcanzaba el rate limit compartido. Se corrigió solo el harness:
datos sintéticos `LOCAL_LEGACY/ACTIVE`, permisos reales `dashboard.view/team.view/
cash.view`, scroll completado antes de abrir y navegación SPA. No se desactivaron
rate limits ni autenticación ni RLS. Las matrices finales3+1 pasan. Los fallos
intermedios se conservan en los logs; no son el resultado final.

Jinja2 no estaba en el Python habitual, no había virtualenv de proyecto disponible
y tampoco estaba en el runtime Python suministrado por Codex. Se creó un venv solo
en la carpeta temporal e instaló Jinja2 3.1.6 allí; no se añadieron dependencias al
producto ni instalaciones globales.

## H. Revisión y validación de158

PASS ejecutado para baselines originales140–157→158, historias1/2/153/156/157→158,
instalación vacía/limpia, matriz del ledger y negativos de compatibilidad. El test
157→158 usa el migrador oficial, migrador no superusuario, runtime distinto no
propietario/NOBYPASSRLS, datos y duplicados históricos reales sintéticos, preflight,
verify, grants y RLS. SQL158 repetido y segunda actualización no cambian el piso ni
registran códigos nuevos como legacy. No se modifican los códigos originales.

La implementación amplía códigos de identidad y módulos de numeración, crea el
registro congelado por tenant, captura códigos existentes y high-water marks de
contadores y delega el generador132 en158. Los constraints siguen validándose sin
corregir historia. El preflight rechaza identidades incompatibles. El verify revisa
estructura, constraints, RLS y triggers; **no demuestra la inmutabilidad de las
columnas de las operaciones originales**, defecto encontrado mediante DML real.

Los privilegios runtime permiten reservar números, pero rechazan
UPDATE/DELETE/TRUNCATE de reservas y escritura del registro congelado/contadores
retirados. La RLS oculta otro tenant. Los triggers del registro rechazan DML
también para su dueño mientras están habilitados. **No hay garantía frente a un
dueño con DDL o un superusuario que cambie triggers/grants**; no se afirma tal cosa.

## I. Rollback y orden real del actualizador

**Rollback solo de código: inseguro después de158.** El generador real extraído de
HEAD, ejecutado como runtime sobre158, falla `42501` al escribir
`cash_cashier_sequences`. El generador actual, con el mismo rol y contexto, sí
reserva CJ con el motor común. Un binario157 que aún use el generador retirado
presenta la misma incompatibilidad; no se presume una excepción por versión.
El manifest anterior156/157 debe ser rechazado por el rango de schema al volver
atrás. No usar `--allow-newer-schema` ni devolver permisos a contadores retirados.

Orden verificado en `update.sh` y sus contratos:

1. Integridad del paquete, preflight de instalación y configuración.
2. Copia inactiva del release y detección de migraciones pendientes.
3. Respaldo de BD/configuración y comprobación de legibilidad.
4. Con `--maintenance-window`, parada del API y comprobación de inactividad.
5. Compatibilidad/ledger/checksums; preflight SQL de cada versión pendiente;
   aplicación transaccional y verify; privilegios runtime; acceso de respaldo y
   comprobación del schema objetivo.
6. Activación de `current`, reinicio, health checks y frontend servido por Nginx.
7. Cierre del actualizador. Las validaciones funcionales de negocio siguen siendo
   un paso **manual posterior**, no se ejecutan por el mero health check.

El preflight SQL se ejecuta después del respaldo y antes de su SQL, no antes del
respaldo. El preflight de servidor sí es anterior. Un backup puede crearse aunque
después el preflight de datos bloquee, pero no se aplica esa migración.

158 no declara `migration-window: maintenance`: el filtro de SQL destructivo no
detecta que retirar permisos rompe el escritor anterior. **La ventana explícita
es obligatoria operativamente para este cambio; no recomendar rolling.** No se
añadió un marcador a158 porque ya era inmutable al comenzar. Si se pretende
distribuirlo con protección automática frente a uso sin ventana, hace falta cerrar
esa condición en el procedimiento/paquete aprobado antes de un GO.

## J. Bloqueos y riesgos residuales

1. **Integridad histórica, bloqueante:** el rol `cash_runtime`, sin ownership,
   superusuario ni BYPASSRLS, lee7 movimientos de su tenant y consigue actualizar
   sus `sequence_code` y el `session_code` de una jornada. Se ejecutó `ROLLBACK`;
   no se alteró historia persistente ni se afectó dinero. El registro congelado
   conserva los códigos antiguos, por lo que no evita esta divergencia.
2. La corrección requiere un upgrade **posterior** a158 y guardas limitadas a los
   identificadores originales, preservando las asignaciones iniciales necesarias
   y las transiciones financieras actuales. No editar113,158 ni otros SQL listos.
   Hay que revisar también `payments.cash_sequence_code`,
   `cash_fund_deliveries.sequence_code` y `cash_transfers.sequence_code`; este
   informe demuestra el fallo en las dos primeras tablas probadas, no asegura que
   las restantes estén protegidas o vulnerables sin ejecutar sus casos propios.
   Se pidió autorización específica adicional; no se implementó mientras faltaba
   respuesta. La autorización temporal de R-02 no cubre esta modificación.
3. Recuperación después de migrar exige forward-fix o BD/configuración/code
   coherentes con un backup anterior; no un cambio de symlink aislado.
4. El backup del actualizador es anterior a la parada del API. No acredita RPO0:
   puede haber escrituras entre su snapshot y la parada, además de las posteriores
   si llegó a abrirse el release nuevo. Restaurar exige aceptar/reconciliar esa
   ventana o disponer de una estrategia PITR/corte de escrituras verificada.
5. Producción, identidad/volumen de su BD, compatibilidad exacta de su ledger,
   respaldo operativo, dependencia AlgoBack/banco y smoke de su servidor siguen
   sin validación productiva. `flock` concurrente nativo no ejecutado en este Mac.

## K. Archivos cambiados en esta recertificación

- `backend/test/postgres-reporting-integrity.test.ts`: solo expectativa temporal.
- `backend/src/modules/numbering/{numbering.rules,numbering.engine,numbering.service}.ts`:
  compatibilidad del formato CJ con jornadas.
- `backend/test/cash-global-sequences.test.ts`: regresión de formato CJ.
- `backend/test/fixtures/{onboarding-e2e-server,cash158-e2e-seed}.ts`: fixture opt-in,
  identidades/asignación y actores sintéticos, sin operaciones de dinero.
- `frontend/e2e/cash158/cashier-code.e2e.ts`,
  `frontend/playwright.cash158.config.ts`,
  `deployment/tests/cash158-ui-local.test.sh`: recorrido real de Caja/Usuarios.
- `frontend/e2e/numbering/numbering.e2e.ts`: CJ/EG, validación y persistencia.
- `deployment/scripts/lib/scripts.sh`, `deployment/scripts/update.sh`,
  `deployment/tests/update-rollback.test.sh`: correcciones y RED/GREEN operacionales.
- `.gitignore`: inclusión explícita del baseline158 y sus sidecars, sin alterar el
  contenido de ningún artefacto de schema.
- `deployment/tests/upgrade-157-158-cash-sequences.test.sh`: modo de recertificación
  que sigue fallando por la protección histórica pendiente.
- Este informe, manifest/evidencia, `backend/docs/numbering/design.md`,
  `docs/{PROJECT_STATE,INVARIANTS,TESTING}.md`, `docs/FINANCIAL_CORE_SCOPE.json`:
  contrato, alcance y estado **NO-GO**, sin reemplazar evidencias anteriores.

## L. SKIP y NOT RUN

- **SKIP:**200 en backend sin PG, distinguidos arriba; los199 PG se ejecutaron en
  el runner con DB. Dart no existe en este checkout y queda sin revisar.
- **SKIP:**una carrera operacional nativa de dos actualizadores, por falta de
  `flock`; los30 caminos de fallo restantes sí se ejecutaron.
- **NOT RUN:**producción, migración persistente, release manual real en Linux,
  dispositivos físicos/Safari app, renovación bancaria real, recuperación/restauración
  real y backfill de datos históricos. WebKit headless no sustituye Safari físico.
- **NOT RUN:**corrección del bloqueo histórico y su recertificación posterior,
  por frontera de autorización y regla de158 inmutable.

## M. Procedimiento de despliegue manual — preparado, NO autorizado ni ejecutado

**No desplegar el árbol actual.** Después de resolver los bloqueos y emitir un
nuevo veredicto:

1. Confirmar release/schema/HEAD exactos, paquete construido desde el estado
   revisado, origen confiable y SHA-256; si hay firma, validarla. Comparar ledger
   productivo con una ruta admitida. Conservar paquete, configuración y release
   anteriores. No copiar este checkout sucio directamente al servidor.
2. Revisar capacidad de backup completo con su rol de respaldo, espacio, estado
   de servicios, permisos/grants y accesibilidad de los artefactos de recuperación.
   Ejecutar el preflight canónico. No usar runtime como cuenta de respaldo.
3. Acordar mantenimiento, bloquear tráfico de escritura y controlar colas/writers
   externos. Registrar snapshot del backup, corte de escrituras y RPO aceptado.
   El proceso debe impedir escritores anteriores durante el congelado158.
4. Desde el paquete **aprobado**, usar el único actualizador recomendado:
   `sudo ./update.sh --maintenance-window --backup`.
   No usar rolling, saltar compatibilidad ni aplicar SQL158 suelto. Verificar
   `SHA256SUMS` del respaldo, el resumen de migraciones y sus errores antes de
   cualquier repetición.
5. Confirmar schema, verify, runtime mínimo/RLS, `current`/manifest, configuración
   esperada, health del API y frontend Nginx. El actualizador debe dejar el API
   detenido si falla después de avanzar y antes de activar.
6. Con identidad administrativa autorizada, comprobar sin renumerar historia:
   códigos de cajeros, previews CJ/EG sin consumo, formatos/permisos, listado y
   reimpresión histórica, Caja/Usuarios y sus diálogos. Cualquier operación
   financiera real del smoke necesita una política de prueba aprobada; no generar
   cobros/desembolsos ficticios para comprobar un número.
7. Mantener tráfico cerrado hasta verificar el resultado funcional; registrar la
   decisión del propietario y reabrir. Un health200 aislado no autoriza GO.

## N. Recuperación ante fallos — plan, no restauración ejecutada

- **Sin avance del schema:** confirmar la versión real y los resúmenes. El
  actualizador corregido puede reanudar el release anterior compatible; confirmar
  health, frontend y que no existe migración parcial antes de reabrir.
- **Con avance o versión desconocida:** mantener mantenimiento. No lanzar
  `rollback.sh --allow-newer-schema`, no editar el ledger/checksums, no reabrir
  permisos de los contadores retirados. Guardar logs y un respaldo íntegro del
  estado fallido para preservar operaciones/eventos posteriores al backup.
- **Primera opción:** paquete forward-fix compatible con el schema confirmado y
  recertificado, sin modificar SQL publicados. Aplicar el flujo canónico de
  update/verificación y smoke antes de abrir tráfico.
- **Último recurso, decisión explícita del propietario/DBA:** verificar SHA-256 y
  legibilidad de un backup completo anterior y sus claves/configuración. Preparar
  una BD de recuperación separada y una conexión administrativa en archivo
  protegido. El flujo existente es
  `restore.sh --into-env /ruta/protegida/restore-target.env /ruta/respaldo/postgresql.dump`;
  requiere revisar destino y confirmación operativa. No se ejecutó aquí.
  Validar schema del backup, RLS/ownership/grants, historia, integridad financiera
  y referencias antes de conectar el runtime. Restaurar también configuración y
  código compatibles —incluido EXPECTED_SCHEMA_VERSION—, servicios/rutas/permisos
  y adjuntos necesarios; no sobrescribir automáticamente secretos nuevos.
  Identificar y reconciliar las operaciones entre backup y corte. No afirmar que
  recupera datos posteriores al snapshot ni repetir cargos/operaciones a ciegas.
  Mantener la BD fallida para investigación y no restaurar encima por comodidad.

Precondiciones: respaldo íntegro y probado por un operador, privilegios correctos,
espacio, artefactos antiguos confiables, claves/documentos necesarios, decisión
explícita sobre RPO y validación financiera antes de reabrir. Sin ellas, permanecer
en mantenimiento y escalar; no intentar una recuperación improvisada.

## O. Veredicto y condición de reapertura

**NO-GO.** R-02 está resuelto con evidencia verificable y pasan las regresiones
monetarias/financieras, interfaces y migrador158. Eso no compensa el FAIL vigente
de protección de códigos originales. Se requiere autorización y upgrade posterior,
pruebas bajo roles reales de todas las columnas afectadas, verificación de la
ventana obligatoria y nueva recertificación antes de recomendar despliegue.

El propietario decide posteriormente la publicación. Este informe no declara
READY FOR PRODUCTION y no constituye autorización de despliegue.
