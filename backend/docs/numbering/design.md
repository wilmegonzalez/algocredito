# Numeraciones comerciales de AlgoCrédito Cloud

## Alcance e inventario

| Referencia existente | Generación original | Configuración central |
| --- | --- | --- |
| Préstamos, incluidos los resultantes de workouts | PRE-AAAA-NNNNNN por empresa/año | Sí; `loans.loan_number`, varchar32 |
| Recibos de cobro | REC-AAAA-NNNNNN por empresa/año | Sí; `payments.receipt_number`, varchar32 |
| Empleados | EMP-NNNNN, permanente por empresa | Sí; `employees.employee_code`, varchar32 |
| Períodos de nómina | NOM-AAAAMM-NN, mes de inicio del período | Sí; `payroll_periods.code`, varchar32 |
| Mora | No existe una secuencia comercial independiente | No se inventa una |
| Caja/cajero: movimientos, cobros, desembolsos, entregas y traspasos | `nextCashierSequence`, prefijo y ordinal por caja/cajero/tipo | Gestión actual conservada; requiere alcance específico antes de cambiar identidades de operaciones protegidas |
| Contabilidad: asientos y códigos jerárquicos de cuentas | Número del libro y segmentos de catálogo | Identidades internas protegidas, sin edición desde esta pantalla |
| NCF/e-CF | Tipo y rango fiscal o emisor externo | Regulados; permanecen en Configuración fiscal |
| Clientes, contratos, documentos de workout, reversos, auditorías de caja, custodia y sesiones | `referenceNumber` aleatorio | No se convierten en consecutivos |
| Cuotas, versiones de políticas/documentos y rondas de cierre | Ordinal de cálculo/historia | No son referencias comerciales configurables |

No se modifican cálculos de préstamos, pagos, allocations, mora, nómina, caja,
asientos, cierres ni contratos externos. Solo se sustituyen los cuatro helpers
comerciales de referencia por un motor compartido. El INSERT financiero del
cobro, sus parámetros, identificadores UUID y snapshots históricos se conservan.

## Interfaz y permisos

Administración → Numeraciones y secuencias (`/administracion/numeraciones`).
Disponible en Cloud, con `organization.manage`, tanto en ruta/menú como en
backend. Los operadores siguen creando documentos con los permisos de su módulo;
no necesitan permiso para configurar formatos ni reciben nuevos privilegios.

La pantalla reutiliza PageHeader, ApiClient, sesión/RBAC, avisos, botones,
formularios, tokens visuales y confirmación de cambios sin guardar. Permite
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
`REC-{SEQ:10}`, `NOM-{YYYY}{MM}-{SEQ:8}`. El número final nunca excede32 caracteres.
Los defaults conservan el límite histórico de9 dígitos; una configuración
personalizada puede ampliarlo hasta18, sujeto a los32 caracteres reales.
Los últimos dos dígitos del año no habilitan reutilización en otro siglo:
el motor consulta reservas históricas y salta referencias ya emitidas.

Préstamos, recibos y empleados usan la fecha local de emisión; nómina conserva
el mes de `startsOn`. No cambia fechas operativas ni financieras.

## Persistencia y concurrencia

Schema155 y extensión156, exclusivamente metadatos comerciales:
- `commercial_numbering_formats`: formato, reinicio, revisión y autor por tenant/módulo.
- `commercial_numbering_issues`: reservas append-only; número, período, secuencia y fecha.

Ambas tablas tienen FK tenant, RLS y FORCE RLS, con lectura de contexto mediante
initplan. Las reservas rechazan UPDATE/DELETE; el runtime tampoco tiene permisos
UPDATE/DELETE/TRUNCATE sobre ellas. No hay tablas ni saldos financieros nuevos.

Se extiende el mecanismo MAX + unicidad + savepoint ya utilizado por recibos,
con lectura empresarial acotada que conserva RLS y restaura alcance de sucursal.
El MAX incluye reservas y números comerciales existentes; incluye anulados y
bajas. Los diez hexadecimales legacy no se reinterpretan como contador. Se
comprueba además la existencia exacta contra tabla original y reservas.

Una barrera compartida por tenant/módulo permite emisiones simultáneas. Guardar
formato toma su contraparte exclusiva: ninguna emisión cambia de formato a mitad.
En recibos el INSERT original ocurre antes de guardar la reserva, para conservar
los escritores concurrentes del caso C19. Su guarda compartida del día se toma
fuera de los savepoints y permanece hasta COMMIT/ROLLBACK. Préstamos, empleados y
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

`module`: LOANS/RECEIPTS/EMPLOYEES/PAYROLL. `reset`: NONE/YEARLY/MONTHLY.
GET agrega `nextSequence` como string decimal y `nextPeriod`. POST devuelve
además estos valores, `nextNumber` y fecha. `nextSequence` opcional es un entero
positivo de hasta18 dígitos sin relleno; requiere `sequenceDate` YYYY-MM-DD
válida e igual a la fecha local autoritativa de consulta. Sin ambos campos se
conserva la continuación automática. El cuerpo es estricto y no admite tenant,
autor, generación interna ni identificadores.
El tenant y usuario proceden exclusivamente de la sesión autenticada.

## Migración y límites de validación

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
- Helpers en modules/loans/loan-number.ts, payments/receipt-number.ts,
  employees/employees.repository.ts y payroll/payroll.repository.ts; api.routes.ts.
- modules/audit/audit-sections.ts y frontend/shared/utils/ui-language.ts: auditoría.
- frontend/src/app/features/numbering/: página, servicio y pruebas; app.routes.ts
  y layout/app-shell.component.ts para ruta y submenú.
- database/*155*, database/*156*, manifiesto/fingerprints/compatibilidad, environment.ts,
  runtime-privileges.sql y reportes de evidencia155/156. No cambian package versions.
- Pruebas nuevas backend/test/{numbering,numbering-engine,postgres-numbering}.test.ts;
  numbering-controller.test.ts, adaptación receipt-number.test.ts y fixture directo de postgres-loan-number-sequence.
- frontend/e2e/numbering/, playwright.numbering.config.ts y
  deployment/tests/numbering-local-e2e.test.sh reutilizan el harness local existente.
- PROJECT_STATE, ARCHITECTURE, INVARIANTS, DECISIONS, TESTING y database/README
  registran los cambios reales. Los demás cambios previos del working tree se preservan.
