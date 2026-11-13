# Reintento manual controlado — diseño e implementación

**Estado actual: GO técnico local del reintento, IMPLEMENTADO Y PROBADO, principal191.**
No certifica liberación conjunta ni producción. Cuatro reglas
autorizadas expresamente. [Implementación y evidencia](#implementación-autorizada-2026-11-12-cierre2026-11-13).
Los apartados iniciales conservan el diseño previo a esa autorización.

## Hecho comprobado y límite de autorización

No se modifica código financiero.171 hace terminal FAILED, snapshots max_attempts
(1–10), CHECK attempts<=max_attempts, intentos append-only y cobro único por ejecución.
nextExecutionStatus agota fondos insuficientes/errores transitorios en FAILED.
Las guardas impiden reabrir FAILED como una ejecución ordinaria. No basta añadir
un botón: sería ampliar el presupuesto de cobros y las transiciones protegidas.
No modificar171 ni190; siguiente número observado191, a revalidar antes de crearlo.

Ya existentes: cuenta/mandato/préstamo/cuota revalidados bajo locks, SKIP LOCKED,
SAVEPOINT monetario, idempotencia por ejecución:intento, intento+resultado+REC/MOV
en transacción, RLS/sucursal/cartera, auditoría y conflictos del titular. No duplicar.
Referencias: account-autodebit.rules.ts, account-autodebit-runner.service.ts,
CUSTOMER_ACCOUNTS_AUTODEBIT_PHASE_2G.md, Financial Core protegido.

## Decisiones nuevas mínimas recomendadas — todas pendientes

1. Elegibilidad: solo FAILED por INSUFFICIENT_FUNDS o error técnico identificable
   como transitorio (55P03/40P01); no asumir que TECHNICAL_ERROR genérico demuestra
   transitoriedad. Históricos sin evidencia suficiente quedan fuera del botón.
   No SCHEDULED/RETRY_PENDING (ya administrados automáticamente), SUCCEEDED,
   NOTHING_DUE, CANCELLED o REVERSED. Nunca sobre mandato revocado/vencido o cuota
   pagada. Restricción levantada u otros fallos operativos no se habilitan por defecto.
2. Presupuesto: un único intento manual adicional por ejecución durante toda su vida,
   incluso si se agotó max_attempts. No reiniciar contadores, no alterar el snapshot
   ni sustituir la ejecución/obligación para evadir la unicidad. Fallar el adicional
   NO genera más intentos automáticos ni renueva otro cupo manual. Este es el cambio
   de negocio que necesita autorización expresa; el máximo automático sigue intacto.
3. Tiempo: respetar habilitación del módulo, ventana/intervalo y política de calendario
   vigentes, además del mandato y las guardas financieras. Sin excepción fuera de
   horario ni reinterpretar max_catch_up_days como caducidad de ejecuciones existentes.
   Si no corresponde ejecutar ahora, no consumir el cupo ni ejecutar por atajo.
4. Autoridad: intersección de permisos existentes accounts.autodebit.approve y
   accounts.loan-payments.create, razón obligatoria, alcance y conflicto del titular
   canónicos, sin excepción OWNER. No nueva facultad por ser administrador. Mantener
   autorización/SoD del mandato vigente; no inventar una segunda aprobación del
   reintento si se autoriza esta política. No reasignación ni cambio de cuenta.

Si el propietario prefiere otra cantidad/autoridad/ventana debe decidirlo antes del
SQL. No incrementar max_attempts silenciosamente ni cambiar el ajuste institucional.

## Diseño técnico condicionado a la aprobación

Extender el runner canónico con una entrada limitada para este intento autorizado;
no invocar un segundo motor de pagos, no exponer al navegador la identidad técnica
AUTO_DEBIT ni ampliar privilegios del runtime. Persistencia mínima de solicitud,
actor/motivo/clave/estado y consumo único, con nueva migración secuencial y preflight/
verify; adaptación puntual de guards vigentes mediante esa migración, no editando
históricos. Diseñar el consumo durable sin falso commit distribuido.

Bajo el orden canónico de locks, comprobar ejecución y presupuesto, último fallo
recuperable, obligación actual, mandato, titular, cuenta/producto, elegibilidad,
préstamo, licencia y límites. Recalcular lo exigible exclusivamente por el motor
vigente: el importe de un fallo anterior no es una nueva orden de cobro. Si una
cuota parcialmente cobrada mantiene obligación pendiente, respetar lo que determine
el cálculo canónico; no reutilizar el importe histórico ni decidir nuevas reglas.

Crear intento append-only con número siguiente y enlazarlo a la petición auditada.
Idempotencia por clave y unicidad por ejecución/cupo: misma solicitud devuelve mismo
resultado; dos actores/keys concurrentes no consiguen dos cobros. Una operación ya
confirmada no vuelve a ejecutar aunque se pierda la respuesta HTTP. Error técnico
pre-monetario/auditoría y caída antes/después de COMMIT requieren comportamiento
transaccional explícito, probado antes de certificar. La elegibilidad visual solo
orienta; backend/SQL revalidan antes de consumir/ejecutar. Botón «Reintentar cobro»
solo para capacidad actual; pendiente mientras procesa; resultado e historial real.

## Pruebas y pendientes

Ejecutadas ahora:10/10 unitarias existentes de reglas y excepciones,0SKIP; logs
artifacts/autodebit-manual-retry-design/rules.log. No prueban un reintento manual
nuevo. Reutilizada evidencia PostgreSQL previa45/45 (débitos/alertas/excepciones).
No se repitieron UI, exploración ni suites financieras ya terminadas.

Tras autorización: RED de FAILED/cupo/transición; secuencia e historia intactas;
fondos ahora suficientes, transitorios, cuota pagada, mandato revocado, suspensión,
concurrencia humano/worker/pago/revocación, retry HTTP e idempotencia, crash antes y
después COMMIT, auditoría fallida, REC/MOV/asientos/conciliación, RBAC/RLS/cartera/
sucursal, instalación/upgrade/restore desechables y P0/Financial E2E/PostgreSQL completo
por el cambio protegido. Sin builds productivos, bases persistentes o deploy.

Estado: PROPUESTA CONCRETA, NO IMPLEMENTADO; pendiente autorización de las cuatro
reglas y de la ampliación acotada del motor/guardas con nueva migración. No commits,
push, cambio comercial, modificaciones de baselines o Financial Core realizados.

## Implementación autorizada —2026-11-12; cierre2026-11-13

La propuesta anterior conserva la discusión previa; **sus cuatro decisiones fueron
aprobadas expresamente por el propietario**. Se implementaron con principal191,
sin aplicar nada a PostgreSQL persistente. Producto1.5.3 intacto. No reasignaciones.

### Contrato y transacción

`POST /api/accounts/autodebit/exceptions/:executionId/retry` recibe exactamente
`{reason, idempotencyKey, expectedVersion}`. Motivo3–500, UUID, versión entera positiva;
tenant solo de autenticación. Requiere simultáneamente `accounts.autodebit.approve`
y `accounts.loan-payments.create`, autorización vigente, declaración/conflicto y
alcance sucursal/cartera. Sin excepción OWNER ni cambio de SoD del mandato.

El detalle existente añade `version`, `capabilities.canRetry` y `manualRetry`
(actor, motivo, fecha y número). El listado no ejecuta una consulta de elegibilidad
por fila; la capacidad se calcula al abrir el detalle. Es orientativa: la ejecución
revalida bajo locks. No nuevo permiso ni segundo motor.

Servicio nuevo `account-autodebit-manual-retry.service.ts`: cerrojos transaccionales
por clave y ejecución, comprobación de replay exacto (actor, motivo, versión,
ejecución), alcance y permisos actuales. Un replay consulta el resultado inmutable,
no vuelve a cobrar ni exige que una cuenta posteriormente cerrada vuelva a ser elegible.

`executeManualAutoDebit` en el runner existente bloquea ejecución → mandato →
préstamo/período/cuenta, registra la solicitud191, abre únicamente la transición
FAILED→RETRY_PENDING autorizada y llama a `processNext` restringido a esa ejecución.
Se reutilizan cálculo exigible, guardas, SAVEPOINT, cobro170, REC/MOV, contabilidad,
idempotencia e historial171. **No se usa el importe del fallo como orden de cobro.**
Solicitud, intento, dinero y auditoría `ACCOUNT_AUTODEBIT_MANUAL_RETRIED` confirman
o revierten juntos. Un resultado que descubre inelegibilidad revierte el conjunto;
no consume el cupo. Un intento legítimo sin fondos sí consume el adicional y termina
FAILED; no aumenta `max_attempts`, no borra intentos ni habilita más cobros automáticos.

SQL191 conserva snapshots y guardas171; añade flag consumido, registro único por
ejecución, clave única por tenant, rango de intento hasta11, RLS/FORCE RLS y sucursal,
inmutabilidad y constraint diferida que impide confirmar una solicitud sin intento.
Solo `INSUFFICIENT_FUNDS` o `TECHNICAL_ERROR` con evidencia exacta55P03/40P01.
El runner conserva esos SQLSTATE desde ahora; históricos ambiguos quedan excluidos.
Horarios, habilitación e intervalo snapshot siguen obligatorios. No se reinicia ningún
contador. La lectura financiera inmediatamente previa sigue en el motor canónico.

### Interfaz y recuperación de respuesta perdida

Botón «Reintentar cobro» solo con capacidad del servidor. Confirmación con motivo y
advertencia del cupo; envíos, cierre y observaciones bloqueados mientras procesa.
Si la respuesta se pierde, la misma intención en memoria conserva clave y body para
«Verificar o completar la solicitud». Tras respuesta, refresca detalle y listado;
identifica el adicional separado del máximo automático. Error visible incluso sin
permiso para agregar observaciones. Recargar puede perder la clave en memoria,
pero unicidad SQL por ejecución impide un segundo efecto con otra clave; consultar
el historial permite conocer el resultado. No se persisten motivos en el navegador.
La reconciliación de alertas sigue su escáner periódico existente: puede haber una
breve demora en su contador, sin demora en el intento/cobro ni nueva concesión financiera.

### Evidencia local ejecutada

- PostgreSQL completo: **1643 PASS,0 FAIL,8 SKIP** (P0 y Financial E2E incluidos en
  el runner). Las ocho omisiones del arnés siguen explícitas; no son PASS.
- Focal171+excepciones:31/31. Amplía caso191 con dos solicitudes simultáneas,
  replay, intento original intacto, cupo agotado, pago previo/revocación, actor
  inactivo, ventana, rollback de auditoría y límite10→11. Añadidos transitorios
  inducidos55P03/40P01 con rollback monetario y posterior recuperación; no se presentan
  como deadlocks naturales. También solicitud incompleta/commit rechazado,
  lectura entre tenants y registros inmutables. Log `artifacts/autodebit-manual191/focal-final.log`.
- Backend:1175 PASS,248 SKIP sin base en esa ejecución; PostgreSQL se ejecutó por
  separado. Tipos backend sin emitir archivos PASS.
- Frontend:verify+**1816/1816 PASS**, incluida la regresión del error visible sin
  permiso para notas. Sin build de producción.
- Navegador **2/2**: Chromium escritorio y WebKit tablet, UI/API/DPoP/PostgreSQL
  reales desechables, resultado insuficiente legítimo y cupo consumido; respuesta
  retenida tras persistir para probar bloqueo. No mocks de cobro ni proveedores reales.
- Instalación limpia191, base vacía/idempotencia, matriz de migraciones, historia1/2,
  verify-only191 y preflight de una siguiente versión sintética PASS.
- **51 baselines140–191** (174 no es candidato) →191 con migrador oficial,
  runtime no dueño, RLS, idempotencia y negativos de checksum/ruta PASS.
- Upgrade190→191: **296 tablas anteriores idénticas**, repeticiónSQL y
  backup/restore PASS; comparación excluye solo ledger y metadato nuevo191.
  Baseline191 reconstruido desde historia, restaurado y checksums registrados.

No se atribuye un RED monetario al primer ensayo: inicialmente rechazó la entrada
por versión ausente en el fixture antes de alcanzar SQL. Los fallos posteriores de
expectativas (rutas/SQLSTATE/capacidad), selección ambigua del botón Cerrar en E2E y
catálogo de compatibilidad191 se corrigieron sin relajar validaciones financieras.
No se repitieron implementaciones previas ni pruebas exploratorias terminadas.

### Actualización y límites

191 y su baseline quedaron **inmutables al pasar las pruebas locales**.187–190 y
anteriores intactas. En una futura actualización autorizada: respaldo y restore de
ensayo, mantenimiento, migrador oficial principal190→191 y backend compatible.
**Admin continúa certificado hasta190; no declarar el par compatible con191 sin su
certificación separada.** Ningún cambio en Admin forma parte de esta tarea.
No base persistente, build productivo, empaquetado, commit, push, tag ni deploy.
