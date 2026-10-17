# Numeraciones comerciales de AlgoCrédito Cloud

## Alcance e inventario

| Referencia existente | Generación original | Configuración central |
| --- | --- | --- |
| Préstamos, incluidos los resultantes de workouts | PRE-AAAA-NNNNNN por empresa/año | Sí; `loans.loan_number`, varchar32 |
| Contratos de préstamo | CON-AAAA-NNNNNN por empresa/año desde157; legacy aleatorio conservado | Sí; `loan_contracts.contract_number`, varchar50 |
| Recibos de cobro | REC-AAAA-NNNNNN por empresa/año | Sí; `payments.receipt_number`, varchar32 |
| Empleados | EMP-NNNNN, permanente por empresa | Sí; `employees.employee_code`, varchar32 |
| Períodos de nómina | NOM-AAAAMM-NN, mes de inicio del período | Sí; `payroll_periods.code`, varchar32 |
| Mora | No existe una secuencia comercial independiente | No se inventa una |
| Ingresos de caja: cobros en efectivo, fondos recibidos, apertura de jornada y entradas | CJ-NNNNNN por empresa desde158 (antes prefijo/ordinal por cajero) | Sí; reserva comercial `CASH_INCOME`, sin tabla fuente; históricos congelados como piso |
| Egresos de caja: desembolsos en efectivo, entregas, devoluciones, traspasos y salidas | EG-NNNNNN por empresa desde158 (antes prefijo/ordinal por cajero) | Sí; reserva comercial `CASH_EGRESS`, independiente de ingresos |
| Código de cajero | CAJ0001, CAJ0002… para identidades nuevas desde158; los existentes se conservan | No es consecutivo comercial: se edita en Caja/Usuarios con `cash.cashiers.manage` |
| Contabilidad: asientos y códigos jerárquicos de cuentas | Número del libro y segmentos de catálogo | Identidades internas protegidas, sin edición desde esta pantalla |
| NCF/e-CF | Tipo y rango fiscal o emisor externo | Regulados; permanecen en Configuración fiscal |
| Clientes, documentos de workout, reversos, auditorías de caja, custodia y sesiones | `referenceNumber` aleatorio | No se convierten en consecutivos |
| Cuotas, versiones de políticas/documentos y rondas de cierre | Ordinal de cálculo/historia | No son referencias comerciales configurables |

No se modifican cálculos de préstamos, pagos, allocations, mora, nómina, caja,
asientos, cierres ni contratos externos. Se reutiliza el motor compartido para siete referencias comerciales: préstamos,
contratos, recibos, empleados, nómina e ingresos/egresos de caja. El INSERT financiero del
cobro, sus parámetros, identificadores UUID y snapshots históricos se conservan.

## Interfaz y permisos

Administración → Numeraciones y secuencias (`/administracion/numeraciones`).
Disponible en Cloud, con `organization.manage`, tanto en ruta/menú como en
backend. Los operadores siguen creando documentos con los permisos de su módulo;
no necesitan permiso para configurar formatos ni reciben nuevos privilegios.

La pantalla reutiliza PageHeader, ApiClient, sesión/RBAC, IconComponent,
settings-card y mixins experience de presentación, avisos, botones y confirmación
de cambios sin guardar. Selector de documentos discreto, formulario adaptable,
variables plegables y preview con la misma superficie inversa de Suscripciones;
modo claro/oscuro, foco, movimiento reducido y contraste forzado. Permite
editar el formato, elegir opcionalmente el próximo consecutivo, comprobar el resultado y guardar. Invalida previews atrasados,
muestra validaciones del servidor y conserva los formatos entre sesiones.
La vista previa es orientativa: no crea reservas ni documentos. Una serie
agotada sigue apareciendo y puede corregirse desde la misma pantalla.

## Formato

Una sola variable `{SEQ:N}`, N entre1 y18, como mínimo de dígitos, no truncamiento.
`{YYYY}`, `{YY}`, `{MM}` y `{DD}` se resuelven en backend. Literales seguros:
letras ASCII, números, espacios, puntos, guiones, barras y subrayados. No evalúa
código, HTML, SQL ni expresiones regulares del cliente. Todo SQL de datos usa
parámetros; tabla/columna proceden exclusivamente del registro cerrado de módulos.

Reinicio anual requiere año; mensual requiere año y mes. Sin reinicio puede
omitir la fecha. Ejemplos: `REC-{YYYY}-{SEQ:7}`, `REC-{YYYY}{MM}-{SEQ:6}`,
`REC-{SEQ:10}`, `NOM-{YYYY}{MM}-{SEQ:8}`. Límites reales: contratos50 caracteres; los demás módulos32.
Los defaults conservan el límite histórico de9 dígitos; una configuración
personalizada puede ampliarlo hasta18, sujeto al límite real de cada módulo.
Los últimos dos dígitos del año no habilitan reutilización en otro siglo:
el motor consulta reservas históricas y salta referencias ya emitidas.

Préstamos, contratos, recibos y empleados usan la fecha local de emisión; nómina conserva
el mes de `startsOn`. No cambia fechas operativas ni financieras.

## Persistencia y concurrencia

Schema155, extensión156 y contratos157, exclusivamente metadatos comerciales:
- `commercial_numbering_formats`: formato, reinicio, revisión y autor por tenant/módulo.
- `commercial_numbering_issues`: reservas append-only; número, período, secuencia y fecha.

Ambas tablas tienen FK tenant, RLS y FORCE RLS, con lectura de contexto mediante
initplan. Las reservas rechazan UPDATE/DELETE; el runtime tampoco tiene permisos
UPDATE/DELETE/TRUNCATE sobre ellas. No hay tablas ni saldos financieros nuevos. Schema157 amplía la lista de módulos
permitidos y el campo de reserva a50, manteniendo32 para los otros cuatro.
No altera loan_contracts ni migra sus números históricos.

Se extiende el mecanismo MAX + unicidad + savepoint ya utilizado por recibos,
con lectura empresarial acotada que conserva RLS y restaura alcance de sucursal.
El MAX incluye reservas y números comerciales existentes; incluye anulados y
bajas. Los diez hexadecimales legacy no se reinterpretan como contador. Se
comprueba además la existencia exacta contra tabla original y reservas.

Una barrera compartida por tenant/módulo permite emisiones simultáneas. Guardar
formato toma su contraparte exclusiva: ninguna emisión cambia de formato a mitad.
En recibos el INSERT original ocurre antes de guardar la reserva, para conservar
los escritores concurrentes del caso C19. Su guarda compartida del día se toma
fuera de los savepoints y permanece hasta COMMIT/ROLLBACK. Préstamos, contratos, empleados y
nómina reservan dentro de la transacción existente de alta; si el alta falla,
la reserva también revierte. Los helpers requieren esa transacción, como sus
llamadores productivos; la prueba directa de zona horaria se ajustó a ese uso.

Los UNIQUE originales siguen vigentes. Se agregan unicidad tenant/módulo/número
y tenant/módulo/período/consecutivo. Ante colisión propia se revierte solo al
savepoint y se recalcula, hasta32 intentos. Otros errores no se ocultan. La
contención persistente devuelve503 sin confirmar hechos parciales. La búsqueda
de referencias históricas incompatibles tiene límite128 y pide ajustar formato
si no encuentra espacio; nunca fuerza un duplicado ni borra reservas.

Cambiar solo el formato conserva la secuencia. Un administrador puede elegir
un próximo consecutivo libre entre1 y999999999999999999, incluso menor que el
máximo si sigue disponible. Es una cadena decimal exacta en API/Angular y bigint
en PostgreSQL; nunca pasa por Number. Los ceros iniciales proceden del formato.

Schema156 añade `sequence_start`, `sequence_period`, `sequence_generation` a
formatos y `generation` nullable a reservas. No actualiza reservas existentes.
Cada ajuste explícito inaugura una generación de reservas en el período local
actual. La emisión sigue desde el máximo de esa generación; consulta también
todos los ordinales y referencias históricos, saltando rangos ocupados mediante
una búsqueda de huecos en SQL. No se crean reservas ficticias para elevar el
contador. Un número solicitado ya utilizado se rechaza409; no se sustituye
silenciosamente por otro al guardar. Los reintentos de emisión continúan usando
los UNIQUE y savepoints existentes, con reserva después del INSERT del registro.

El ajuste vence al cambiar el período anual/mensual; NONE permanece en ALL.
Nómina mantiene la fecha de inicio de su período, por lo que el ajuste solo se
aplica si ese período coincide con el actual. Cambiar la política de reinicio
sin próximo consecutivo elimina la intención anterior; cambiar solo el patrón
la conserva. Una petición duplicada de guardado, aun después de una emisión,
no retrocede el contador ni duplica auditoría. La fecha de consulta y revisión
se comprueban en servidor para impedir ajustes de período obsoletos.
Cambiar política de reinicio usa su período correspondiente, pero nunca permite
reutilizar una referencia emitida. Un rollback no consume número; tampoco una
vista previa. La unicidad es por tenant/módulo, coherente con las restricciones
existentes; no es una secuencia global entre empresas o módulos.

El guardado es idempotente para el mismo formato y valida revisión para evitar
sobrescrituras. Registra `COMMERCIAL_NUMBERING_FORMAT_UPDATED` con antes/después
en auditoría administrativa. Los reintentos de pagos conservan la idempotencia
existente: devuelven el pago y número originales antes de pedir otra referencia.
No se añade un contrato de idempotencia a módulos que antes no lo tenían.

## API

- GET `/api/numbering`: formatos, límites, previews, advertencias y exclusiones.
- POST `/api/numbering/preview`: `{module,template,reset,revision,nextSequence?,sequenceDate?}`; sin escritura.
- PUT `/api/numbering`: mismo cuerpo; guarda formato/consecutivo y devuelve revisión.

`module`: LOANS/CONTRACTS/RECEIPTS/EMPLOYEES/PAYROLL/CASH_INCOME/CASH_EGRESS. `reset`: NONE/YEARLY/MONTHLY.
GET agrega `nextSequence` como string decimal y `nextPeriod`. POST devuelve
además estos valores, `nextNumber` y fecha. `nextSequence` opcional es un entero
positivo de hasta18 dígitos sin relleno; requiere `sequenceDate` YYYY-MM-DD
válida e igual a la fecha local autoritativa de consulta. Sin ambos campos se
conserva la continuación automática. El cuerpo es estricto y no admite tenant,
autor, generación interna ni identificadores.
El tenant y usuario proceden exclusivamente de la sesión autenticada.

## Caja desde158: código de cajero y series CJ/EG de la empresa

Cuatro identificadores distintos: código de cajero (quién), código de caja física
(dónde, `cash_registers.code`), operación CJ/EG (qué) y número de recibo REC.
Autorización humana específica del Financial Core limitada a identidad de cajeros,
generación CJ/EG y su presentación; sin cambios de importes, saldos, allocations,
contabilidad, reversos, cierres, reglas de desembolso ni Billing.

- `nextCashOperationCode` reserva `CASH_INCOME`/`CASH_EGRESS` con el motor común
  (barrera de formato, savepoint, reintento por UNIQUE) en la transacción existente
  de cada operación: cobro CASH con jornada, movimiento de caja, entrega de fondos,
  apertura de jornada (consume CJ), traspaso y desembolso en efectivo. La semántica,
  importes y orden de cada operación no cambian. El replay idempotente devuelve antes
  de reservar. Serie global por empresa, sin reinicio por cajero/sucursal/caja/jornada;
  formato editable (p. ej. ING-{YYYY}-{SEQ:6}) con preview sin consumo.
- Historia: la158 congela en `cash_sequence_legacy_codes` (append-only, FORCE RLS,
  UPDATE/DELETE/TRUNCATE rechazados incluso al dueño) los códigos de payments,
  cash_movements, cash_fund_deliveries, cash_transfers, cash_sessions y el último
  número emitido por cada contador por cajero. El máximo ordinal es el piso de la
  serie y cualquier código congelado choca con un número nuevo (también al cambiar el
  formato). No se renombran, borran ni corrigen duplicados históricos; ampliar de4 a
  6 dígitos no basta y no se usa como salvaguarda. El bloque de población no se
  repite tras sellar158: números nuevos nunca se registran como legacy.
  **Límite demostrado en la recertificación:** esa protección afecta al registro
  congelado; el runtime todavía puede actualizar los códigos de las operaciones
  originales en movimientos/jornadas. NO-GO hasta un upgrade posterior autorizado.
  Los rechazos por trigger al dueño son DML ordinario con triggers activos, no una
  garantía frente a DDL administrativo ni frente a superusuarios.
- `cash_cashier_sequences` queda como evidencia histórica: el runtime no la escribe y
  PATCH `/cash/cashiers/:id/sequence` responde410 `CASH_CASHIER_SEQUENCE_RETIRED`.
- Identidad: `ensure_cashier_identity_158` asigna CAJ0001… (salta códigos ocupados);
  `ensure_cashier_identity_132` delega. PATCH `/cash/cashiers/:id/code` con
  `{code, reason}` y `cash.cashiers.manage`: 2–20 caracteres `A-Z0-9_-`, mayúsculas,
  único por empresa (409 `CASH_CASHIER_CODE_TAKEN`), alcance de sucursal, auditoría
  `CASH_CASHIER_CODE_UPDATED` con código anterior/nuevo, motivo y correlationId.
- Recibos nuevos con jornada guardan `cashInfo.incomeOperationCode` y presentan
  «Información de caja»: cajero, código de cajero, sucursal, caja y operación de
  ingreso (solo si existió). Un recibo anterior, sin `cashInfo`, se reimprime idéntico;
  no se reconstruyen códigos desde valores administrativos actuales.
- No se crean cuentas ni catálogos de ingresos/egresos futuros.

El formato de `CASH_INCOME` se valida además contra el contrato existente de
`cash_sessions.session_code`: mayúsculas, números y guiones; mínimo4 caracteres,
manteniendo el máximo comercial32. Formatos como `ing/{SEQ:6}` o `ING_{SEQ:6}`
se rechazan antes de guardar, sin cambiar SQL ni restricciones de otros módulos.

La recertificación local158, correcciones RED/GREEN, matrices completas y límites
de rollback/mantenimiento se documentan en
[el informe](../../../deployment/reports/cash158-recertification-2026-10-17.md).
El código anterior no es compatible como escritor con158: runtime rechaza42501
al intentar actualizar los contadores retirados. No recomendar rollback solo de
código ni despliegue rolling. La158 lista permanece inmutable.

## Sellado de originales desde159

Autorizado por el usuario tras NO-GO158. Sin cambios de motor, API, importes ni
historia: `payments.cash_sequence_code`, `cash_movements.sequence_code`,
`cash_fund_deliveries.sequence_code`, `cash_transfers.sequence_code` y
`cash_sessions.session_code` rechazan sustitución/eliminación después de asignar.
Mismo valor es un no-op válido. Guarda invoker con search_path fijo, FORCE RLS
vigente; no SECURITY DEFINER ni grants elevados. Error público seguro409
`CASH_OPERATION_CODE_IMMUTABLE`.

Las reservas nuevas llevan xid8 impuesto por INSERT;155 ya las protege de UPDATE.
Pagos/movimientos llevan xid8 de alta, entregas xid8 de confirmación y jornadas
una marca interna de provisional pendiente. El cliente no modifica esas marcas.
Se permite la primera asignación existente solo con reserva del mismo tenant,
tipo CJ/EG y transacción: alta de pago/movimiento, confirmación de entrega,
despacho de traspaso o activación de jornada. Savepoints y replay no renumeran.
Las entregas y jornadas pendientes anteriores a159 pueden continuar; una jornada
abierta no recupera permiso por regresar a PENDING_FUNDING. No se rellenan códigos
NULL históricos finalizados ni metadatos históricos al migrar.

La migración159 declara maintenance. Los controles son DML bajo runtime no dueño,
no protección absoluta frente a DDL privilegiado; tampoco reemplazan controles de
inserción/transición financiera o autorización HTTP. La emisión legítima conserva
la unicidad, cerrojos y reservas del motor existente. No se crea una garantía
nueva de unicidad sobre duplicados históricos ni sobre INSERT arbitrarios fuera
del servicio. [Recertificación159](../../../deployment/reports/cash159-recertification-2026-10-17.md).

## Contratos desde157

`postLoanContract` sustituye únicamente la referencia aleatoria por la reserva
comercial en la misma transacción, después de validar el préstamo y la plantilla.
Usa la fecha local generada por PostgreSQL en la consulta existente del préstamo.
El número se resuelve antes de renderizar texto, snapshot y PDF; respuesta y
auditoría contienen la misma referencia. La versión por préstamo sigue siendo
independiente y conserva su cálculo, bloqueo y reglas de sustitución/firma.
Si la transacción falla, la reserva revierte. No se cambian cálculos, condiciones,
permisos de emisión, plantillas, firma, documentos anteriores ni versiones PDF.
Los históricos CON-AAAA-HEX10 no se convierten en contadores.

Pruebas reales añadidas sobre contratos: respuesta/snapshot/PDF y hash coherentes,
PDF anterior preservado, importes y cronograma iguales, versiones incrementales,
concurrencia entre préstamos, otro tenant, padding sin reinicio, colisión y50
caracteres. El usuario pidió explícitamente numeración editable para contratos;
el alcance es la referencia comercial, sin modificaciones financieras.

## Validación y aplicación157

Producto detectado1.4.0, sin modificar. Migración157 reconstruida/restaurada y
probada desde baselines140–156 e historias1/2/153/156 mediante el migrador oficial,
con RLS, runtime no dueño, datos preservados y repetición SQL156/157. Tras ejecutar
se publicó la evidencia157. En la base local se confirmó157; verify y check-pending
PASS, cinco módulos disponibles, metadatos previos iguales. Respaldo parcial
(esquema, ledger y metadatos de numeraciones) en
/tmp/algocredito-contract-numbering-HFDDda. Se conserva el bloqueo previo del paso
final de privilegios por runtime=dueño; no se desactiva ni se declara resuelto.
No producción, cambios de versión del producto, commit/push/tag/deploy.

Focal11, PG15, backend1024 y frontend1358 PASS; tipos/arquitectura/builds y E2E
Chromium3/WebKit1 PASS. PG completo1076 PASS/2 FAIL por R-02 previo y su suite;
no se afirma recertificación financiera global. Evidencia y límites en PROJECT_STATE.

## Migración155/156 y límites de validación

Migraciones155 y156 con preflight/verify y baseline canónico reconstruido/restaurado.
Producto1.3.39 sin modificar. El cambio de schema es necesario para persistir
configuraciones y reservas; no se editó ninguna migración previa publicada.
La implementación inicial155 se probó solo en clústeres desechables. En esta
intervención se diagnosticó la base persistente local: esquema153, sin tablas de
numeración. El usuario pidió aplicar154/155/156 con la conexión existente, sin
nuevas credenciales. Las tres versiones quedaron confirmadas y selladas mediante
migrate.sh; preflight/verify y --verify-only posterior PASS en156.
--check-pending confirma que no quedan upgrades pendientes. El servicio
local devuelve los cuatro módulos con previews sin advertencias.

El paso final de privilegios del migrador se detuvo por
RUNTIME_OWNERSHIP_CONFLICT: la cuenta local es dueña y runtime a la vez. No se
modificó esa configuración ni se desactivó RLS. La ejecución integral no se marca
PASS. Se conservó un respaldo **parcial** del esquema y schema_migrations; el
respaldo total está impedido por FORCE RLS para esa cuenta. Ubicación privada:
/tmp/algocredito-local-upgrade-L3gyn1, con apply-summary.json y logs. No se creó
backend/.env.migration.local. No producción, commit/push/tag/deploy.

La matriz de actualización usa una política candidata sintética aislada para
probar rutas antes de publicar evidencia real: migrador oficial, orígenes140–155,
datos preservados, runtime no dueño, RLS y repetición idempotente. Solo después
de ejecutar se promovieron los resultados al manifiesto de compatibilidad156.
La ruta de ledger histórico153 se construyó desde v1 mediante el migrador y se
probó por separado; no se confundió con restaurar un baseline153.
Se conservaron política/evidencia154, fingerprints y artefactos históricos.

Ver resultados finales en PROJECT_STATE y TESTING. Persiste el caso R-02 previo
de Reporting dependiente de fecha real; no se relaja ni se modifica Financial
Core para ocultarlo. No se declara recertificación global ni producción lista.


## Archivos de la implementación

- backend/src/modules/numbering/: reglas, motor, servicio, router/controller y repository.
- Integración en contracts/contracts.service.ts; helpers en modules/loans/loan-number.ts, payments/receipt-number.ts,
  employees/employees.repository.ts y payroll/payroll.repository.ts; api.routes.ts.
- modules/audit/audit-sections.ts y frontend/shared/utils/ui-language.ts: auditoría.
- frontend/src/app/features/numbering/: página, servicio y pruebas; app.routes.ts
  y layout/app-shell.component.ts para ruta y submenú.
- Caja158: cash-denomination.repository.ts (nextCashOperationCode), cash.service.ts, cash-fund-delivery,
  cash-transfers, cash-disbursement, cash-cashiers (código), payment-registration (cashInfo), receipt-document,
  users (perfil sin secuencias), Caja/Usuarios/Numeraciones en Angular y deployment/tests/upgrade-157-158-cash-sequences.test.sh.
- database/*155*, database/*156*, database/*157*, database/*158*, manifiesto/fingerprints/compatibilidad, environment.ts,
  runtime-privileges.sql y reportes de evidencia155/156. No cambian package versions.
- Pruebas nuevas backend/test/{numbering,numbering-engine,postgres-numbering}.test.ts;
  numbering-controller.test.ts, adaptación receipt-number.test.ts y fixture directo de postgres-loan-number-sequence.
- frontend/e2e/numbering/, playwright.numbering.config.ts y
  deployment/tests/numbering-local-e2e.test.sh reutilizan el harness local existente.
- PROJECT_STATE, ARCHITECTURE, INVARIANTS, DECISIONS, TESTING y database/README
  registran los cambios reales. Los demás cambios previos del working tree se preservan.
