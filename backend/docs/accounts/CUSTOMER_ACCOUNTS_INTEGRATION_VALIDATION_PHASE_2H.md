# Cuentas de Clientes — fase 2H: validación funcional integral (2026-10-22)

Autorización del propietario: «AUTORIZO realizar una VALIDACIÓN FUNCIONAL INTEGRAL de
Cuentas de Clientes» y «AUTORIZO corregir defectos reales de integración, pruebas e
interfaz directamente relacionados con las fases existentes, siempre que no cambien
reglas de negocio o contratos financieros protegidos». No se desarrolló ninguna
funcionalidad financiera nueva. Lo que exigía cambiar un contrato financiero quedó
documentado (hallazgo 2H-01) y se corrigió después con autorización específica, junto con
2H-02 (cierre, §15).

| Dato | Valor |
|---|---|
| PRODUCT_VERSION | 1.4.5 (sin cambio) |
| GIT_HEAD | f12e869 (sin commit/push/tag/deploy; working tree previo preservado) |
| EXPECTED_SCHEMA_VERSION | 171 |
| TEST_DATABASE_SCHEMA_VERSION | 171 (PostgreSQL 17 desechable, baseline v171) |
| PERSISTENT_DATABASE_SCHEMA_VERSION | 171 (consultado; ninguna operación de prueba en esa base) |
| PRODUCTION_SCHEMA_VERSION | NOT VERIFIED (sin acceso a producción) |

## 1. Alcance y ambiente

- Todo ocurre en clústeres PostgreSQL desechables de loopback creados por los harnesses
  del repositorio (`postgres-complete`, `accounts-ui-local`, `accounts-integration-ui-local`,
  `loans-ui-local`, `numbering-local-e2e`, `upgrade-170-171-…`). Nunca `.env`, la base
  persistente `algocredito` ni producción.
- La interfaz se valida sobre la **compilación de producción** de Angular servida por el
  servidor E2E del harness (`onboarding-e2e-server.ts`, `frontend/dist`), con autenticación
  real (DPoP), RLS y runtime no dueño. No se usó servidor de desarrollo.
- Habilitaciones **sintéticas, solo de prueba**: la llave comercial de Cuentas viene del
  simulador de desarrollo (prohibido fuera de development/test) y la autorización
  regulatoria se firma con una clave Ed25519 efímera del harness. No son válidas para
  producción ni se presentan como tales.
- El worker de débitos automáticos se invoca con `tenantId` de la empresa de prueba y reloj
  controlado (`asOf`); no toca otras empresas.

## 2. Datos sintéticos

Empresa «Financiera 2H» (zona horaria con hora local ≈ 12:00 para la ventana del worker),
pasivo de depósitos configurado, jornada de caja abierta por el cajero con fondo contado
por denominación (RD$145,000). Personas: administrador (OWNER), cajero, supervisor,
aprobador independiente, aprobador relacionado con el cliente B (conflicto declarado),
usuario sin permisos y usuario de otra sucursal. Clientes: A (Ana) y B (Bruno) con
documento de identidad, C (Carla) con préstamo y sin cuenta, y clientes adicionales para
concurrencia. Segunda empresa «Prestamista sin cuentas 2H» sin simulador, sin autorización
y sin pasivo. Tercera empresa para aislamiento. Producto AHO-2H: documento obligatorio,
doble control desde 2,500.00, transferencias con aprobación desde 4,000.00, pagos de
préstamos y débitos automáticos habilitados.

## 3. Recorrido integral (suite `postgres-customer-accounts-integration.test.ts`)

Después de **cada paso** se concilia toda la empresa (`reconcileAll`), sin ajustes:

1. Saldo de cada cuenta = saldo esperado calculado por la prueba = Σ créditos − Σ débitos
   del subledger; retenido = retenciones activas; disponible = contable − retenido − mínimo.
2. Conciliación subledger ↔ pasivo del mayor `RECONCILED`, sin operaciones huérfanas
   (depósitos, retiros, reversos, transferencias, pagos) y pasivo del mayor = Σ subledger.
3. Partida doble en todos los asientos de la empresa.
4. Variación de Caja física (denominaciones de la jornada) = variación de Caja contable
   (rol `CASHIER_CASH_CONTROL`).
5. Cada cobro: allocations = importe y componentes = importe; cada cuota activa: pagado =
   Σ allocations de cobros confirmados.
6. Cada movimiento con su MOV y ningún MOV compartido entre operaciones.

| Paso | Qué se comprobó | Resultado |
|---|---|---|
| A Apertura | producto, documento obligatorio (C sin documento: 422), solicitud por el supervisor, quien solicita no aprueba (403), aprobación independiente, número AHO al activar, únicos y sellados, saldo 0.00, auditoría | PASS |
| B Depósito RD$20,000 | sobre el umbral: solicitud, autoaprobación rechazada, aprobación de otra persona, ejecución por el cajero con 10 × 2,000; CJ + MOV, asiento débito caja / crédito pasivo, comprobante reimpreso, auditoría, gaveta +20,000 | PASS |
| C Retiro RD$3,000 | solicitud con reserva (contable intacto, retenido 3,000), autoaprobación 403, quien aprueba no entrega 403, entrega con billetes; EG + MOV, asiento débito pasivo / crédito caja, reserva consumida una vez; saldo insuficiente sin rastro; reverso controlado (cliente devuelve el efectivo) aprobado por otra persona; el original conserva su historia; nuevo retiro | PASS |
| D Transferencia RD$5,000 A→B | solicitud con reserva, autoaprobación 403, aprobación; dos movimientos con un mismo hecho, asiento pasivo a pasivo, pasivo global igual, sin Caja/CJ/EG, un MOV; el destino no expone el documento del beneficiario; reverso pedido por el supervisor y aprobado por otra persona (dos compensaciones); nueva transferencia | PASS |
| E Pago de préstamo | contexto solo con la cuenta del titular; cuenta ajena 422; sin identidad verificada rechazado; cuota con interés: allocations capital/interés iguales a la cuota, mora 0 (sin atraso), REC + MOV, débito al pasivo, sin Caja/CJ/EG; anulación integral (cuota PENDING, solicitud REVERSED, hecho inverso, cuenta acreditada); nuevo pago; abono a capital REDUCE_TERM y su anulación restituye el cronograma | PASS |
| F Débito automático | configuración, mandato presencial con evidencia archivada, autoaprobación 403, aprobación, cobro al vencer (REC + MOV, sin Caja), otra pasada sin doble cobro, historial, suspensión, reactivación, revocación y ningún cobro con el reloj un mes adelante; B con fondos insuficientes: intento 1, sin reintento antes del intervalo, intento 2, depósito con aprobación, intento 3 cobrado; un solo cobro | PASS |
| G Estado de cuenta | el día de A incluye depósito, retiro, transferencia, pago, abono, débito automático y reversos; inicial 0.00, créditos y débitos iguales al subledger, final = saldo; EDC emitido, PDF, reimpresión idéntica (SHA-256) tras un movimiento posterior; el snapshot no se modifica | PASS |

## 4. Regresión de préstamos sin Cuentas

Cliente C (sin cuenta, en la empresa con Cuentas) y un cliente de la empresa **sin** el
módulo: solicitud por un oficial, aprobación por otra persona, desembolso sin requisitos de
Cuentas, pago de cuota, abono a capital, liquidación (préstamo PAID), tres recibos REC,
ficha del préstamo, solo método TRANSFER. Ninguna fila en tablas de Cuentas para esa
empresa ni para C; préstamos, cuotas, pagos, allocations y desembolsos sin columnas de
cuentas o mandatos. **PASS.** En la interfaz, el pago de una clienta sin cuenta muestra
«El prestatario no tiene cuentas a su nombre…» y se cobra por transferencia (REC).

## 5. Permisos y seguridad

- **RBAC sobre el router real** (`customer-accounts-rbac-matrix.test.ts`, nuevo): las rutas
  se leen de la pila del router; sin permisos, todas (salvo las 7 de consulta propia por
  vínculo) responden 403 `PERMISSION_DENIED`. La lista manual anterior no cubría
  operaciones, pagos con cuenta ni débitos automáticos (cobertura ahora automática).
  Perfiles cajero, supervisor y aprobador: 35 combinaciones; nadie aprueba con permisos de
  operar ni opera con permisos de aprobar.
- **Servicios y base** (suite 2H): OWNER no aprueba su propia solicitud de retiro; conflicto
  de interés declarado bloquea la aprobación (403) y queda auditado
  (`ACCOUNT_CONFLICT_BLOCKED`); otra empresa recibe 404 en saldo y depósito y RLS oculta la
  fila; usuario limitado a otra sucursal recibe 404; sin contexto de empresa la base no
  devuelve cuentas (FORCE RLS). Cartera asignada y escrituras directas por SQL siguen
  cubiertas por las suites de cada fase (2F, 2G, 2C.1).
- **Interfaz**: un usuario sin permisos de Cuentas no ve el módulo en el menú ni la cuenta
  por dirección.

## 6. Concurrencia (mundo integrado, conciliado después)

| Caso | Resultado |
|---|---|
| Dos retiros de 2,000 sobre 3,000 | uno pasa, sin sobregiro |
| Retiro y transferencia de 2,000 sobre 3,000 | uno pasa |
| Transferencia de 3,500 y pago de cuota sobre 4,000 | uno pasa |
| Pago manual de la cuota + dos workers | la cuota se cobra una sola vez y hay una sola ejecución automática; ver 2H-01 |
| Revocación + ejecución automática | la revocación siempre se aplica; a lo sumo el cobro que ganó el bloqueo; ninguno después |
| Anulación del cobro automático + worker | la ejecución queda REVERSED y no se vuelve a cobrar sola |

Sin deadlocks no controlados, idempotencia preservada y conciliación final sin diferencias.
La suite completa se ejecutó tres veces seguidas sin fallos antes de la recertificación.

## 7. Interfaz (verificación automatizada en navegador real, no manual)

Lo que se afirma aquí son **pruebas automatizadas** de Playwright sobre la compilación de
producción. **No se realizó ninguna verificación visual manual.**

- `accounts-integration-ui-local.test.sh` (nuevo, proceso propio): escritorio 1440 px y
  tablet 768 px en Chromium; tablet en WebKit. Depósito cuya respuesta se pierde en la red
  (el servidor lo registra, el navegador ve un fallo): el reintento conserva la clave y
  devuelve el mismo depósito (`replayed: true`), sin duplicar saldo ni filas; recarga de la
  página a mitad del trabajo con sesión restaurada; abono a capital con la cuenta desde
  Pagos y su anulación con el saldo restituido; retiro desde el umbral con reserva, la
  aprobadora decide en su bandeja y no puede entregar, el cajero entrega con billetes (EG,
  MOV, retenido 0); pago ordinario de la clienta sin cuenta; usuario sin permisos.
- `accounts-ui-local.test.sh` (fases 160–171): escritorio, tablet y móvil en Chromium;
  móvil en WebKit.
- `loans-ui-local.test.sh` (nuevo): la suite E2E de Préstamos por defecto (acceso, recibo
  de pago con vista previa, impresión y PDF, pantallas de cartera a 375 y 1280 px) ahora en
  el harness desechable; antes solo apuntaba a `localhost:3000` y a la base persistente.

## 8. Revisión operativa del worker

- Comprueba en cada pasada, antes de escribir, que 171 está aplicada (ledger oficial y
  estructura); sobre un schema anterior no escribe nada (guarda del 2026-10-22, regresión
  en `upgrade-170-171-…`).
- Ejecutor técnico: usuario inactivo con hash centinela, membresía inactiva, rol de sistema
  sin permisos; solo él registra cobros `AUTO_DEBIT` (verificado en la suite 2H).
- Con rol de aplicación **no dueño**: inicializa sin errores en 171 (fase RUNTIME del
  harness de upgrade); privilegios mínimos en tablas de mandatos/ejecuciones e historia de
  solo añadir (mismo harness).
- Reintentos acotados por configuración (1–10); ninguna ejecución abierta supera el máximo.
- Intervalo fijo de 5 min en el código (no configurable por entorno); reinicios y dos
  instancias seguros por `FOR UPDATE SKIP LOCKED` en la misma transacción del cobro.
- Registros sin datos personales: solo empresa y código de error; aviso único de schema.
- **Riesgo documentado**: en la base local persistente el runtime usa el rol dueño del
  esquema (`RUNTIME_OWNERSHIP_CONFLICT`). Las guardas de base siguen aplicando, pero los
  privilegios de solo añadir no se hacen cumplir contra el dueño. No se modificaron roles.

## 9. Hallazgos

| ID | Severidad | Hallazgo | Estado |
|---|---|---|---|
| 2H-01 | ALTO | Carrera entre un pago manual de cuota con la cuenta y el débito automático de la misma cuota: si el débito cobra primero, el pago manual en vuelo (pedido para «la cuota») se aplica como **adelanto de la cuota siguiente**. Observado en 1 de 3 corridas. Ninguna cuota se cobra dos veces, no se pierde dinero, todo concilia y es reversible por la anulación canónica (verificado). La causa es del contrato del cobro: la solicitud no identifica la cuota que el cajero tenía en pantalla. | **RESUELTO** (§15): intención confirmada verificada con el préstamo bloqueado; 409 sin escribir nada. RED/GREEN deterministas |
| 2H-02 | MEDIO | Pagos no advierte que el préstamo tiene un mandato de débito automático activo ni que hay una ejecución programada hoy; facilita 2H-01 y la confusión del cajero. | **RESUELTO** (§15): `autoDebit` en el contexto de cobro y aviso en Pagos, sin bloquear ni divulgar la cuenta |
| 2H-03 | MEDIO | Sin alertas operativas para débitos automáticos fallidos o con reintentos agotados (el monitor de alertas no los incluye); solo se ven en la bandeja y el historial de ejecuciones. | **RESUELTO** en el cierre 2H-03 (§16, migración 172) |
| 2H-04 | BAJO | Al perder la respuesta de un depósito, la UI dice «no sabemos si la operación se procesó. Comprueba el estado antes de repetirla», aunque el formulario conserva la clave y reintentar es seguro (verificado). Mensaje conservador compartido por la app. | **RESUELTO** (§17): sin respuesta, el depósito queda en la confirmación con los mismos datos y la misma clave («Comprobar y reintentar», replay del servidor); no se abre otro con otra clave hasta comprobarlo |
| 2H-05 | BAJO | `app-loan-documents`: el `input` de archivo oculto tenía `position:absolute` sin ancestro posicionado y sobresalía del ancho en tablet (881/769 px) y a 375 px (ficha del préstamo con desplazamiento horizontal). | **Corregido** (CSS: el `input` queda dentro de su etiqueta); E2E Cuentas tablet sin registro y Préstamos 375 px PASS |
| 2H-06 | BAJO | Suite E2E de Préstamos por defecto con expectativas obsoletas desde 1.3.12 (grupo del menú «Finanzas» → «Contabilidad», que ya no tiene enlace único; botón «Abrir menú» ambiguo con el menú de cuenta) y que solo podía ejecutarse contra la base persistente. | **Corregido** en las pruebas (selectores al diseño vigente, sin relajar comprobaciones) + harness desechable `loans-ui-local` |
| 2H-07 | BAJO | La prueba de 403 de Cuentas era una lista escrita a mano que omitía operaciones, pagos con cuenta y débitos automáticos. | **Corregido**: matriz derivada del router |
| 2H-08 | BAJO | En escritorio, el registro de anchura del E2E de Cuentas sigue señalando `app-account-menu .account-picker` a la derecha del viewport en la ficha del préstamo (dentro del marco que recorta; sin efecto visible confirmado). | **RESUELTO** (§17): sí era visible (menú de cuenta 108 px fuera a 1440 px, recortado por `.app-frame`); la barra superior cede ancho y el E2E lo exige a 1440/1280/1024 px, tablet y móvil |
| 2H-09 | BAJO | Intermitente (1 de 3 corridas WebKit del E2E de Préstamos, «a móvil (375px) › no hubo errores de consola»): Angular registró `ERROR` con una respuesta HTTP abortada al navegar (`/api/payments` y `/api/loans` con estado «-» en el registro del servidor). Hipótesis: suscripciones de listados en Pagos sin manejador de error (`loadLoans`). Las dos repeticiones sin cambios pasaron 36/36. | **RESUELTO** (§17): origen real `GET /api/auth/organizations` del menú de cuenta sin manejador de error; WebKit 6/6 tras corregir (antes 4 fallos en 10) |

Las denegaciones por autoaprobación no se auditan de forma universal (decisión vigente
12.1); la denegación por conflicto de interés sí. No se encontraron hallazgos CRÍTICOS:
ningún sobregiro, ninguna cuota cobrada dos veces, ningún fallo de aislamiento ni
diferencia de conciliación.

## 10. Correcciones aplicadas

- Frontend: `loan-documents.component.scss` (2H-05).
- Pruebas: suite PostgreSQL 2H, matriz RBAC, E2E de interfaz 2H con su semilla gateada
  (`seedAccountsIntegrationUi`, solo con `ACCOUNTS_INTEGRATION_UI_E2E=1`), config y harness
  de Préstamos desechable (`playwright.loans-local.config.ts`, `loans-ui-local.test.sh`,
  conexión TCP opcional en `e2e/seed.ts`), selectores vigentes en `access.e2e.ts` y
  `responsive.e2e.ts` y diagnóstico de desbordamiento con los elementos culpables.
- El harness canónico pasa a la prueba la URL de su base desechable
  (`APP_E2E_DISPOSABLE_DATABASE_URL`); los demás configs no la usan.
- Ningún cambio en reglas financieras, contratos, migraciones, Billing ni AlgoBack.

## 11. Recertificación

| Batería | Resultado |
|---|---|
| PostgreSQL completo (`postgres-complete.test.sh`) | **1305/1305, 0 FAIL / 0 SKIP** (incluye P0-1…P0-4, Financial E2E y la suite 2H) |
| Backend completo | 1072 PASS / 0 FAIL / 212 SKIP (211 raíces PostgreSQL ejecutadas aparte + 1 Dart sin proyecto) |
| Backend typecheck, build, arquitectura | PASS, PASS, 5/5 |
| Frontend `verify:full` | 1442 SUCCESS, tipos, arquitectura y build de producción PASS |
| E2E Cuentas | Chromium 3/3 (escritorio, tablet, móvil), WebKit 1/1 |
| E2E integral 2H | Chromium 2/2 (escritorio, tablet) dos corridas seguidas, WebKit 1/1 (tablet) |
| E2E Préstamos (desechable) | Chromium 36/36, WebKit 36/36 |
| E2E Numeraciones | Chromium 3/3, WebKit 1/1 |
| Upgrade 170→171 (con la regresión del worker) | 1 RED + 5 PASS |
| Compatibilidad y migraciones | PASS (sección 12) |
| Deployment contract | PASS sin omisiones (Jinja2 en entorno virtual temporal) |
| `git diff --check` | PASS |

Corridas fallidas conservadas en los registros de la sesión y corregidas: suite 2H
(expectativas de códigos y estados reales; la carrera 2H-01 convertida en invariante
correcta), E2E 2H (botones «Confirmar abono a capital»/«Abonar», presupuesto de la API
compartido por los proyectos, cuerpo de respuesta descartado por Chromium) y E2E Préstamos
(selectores obsoletos y el desbordamiento real 2H-05).

## 12. Migraciones

No hubo cambios de schema, baseline ni catálogo. Repetidos, todos PASS:
baseline-compatibility (rutas originales, negativos, RLS/runtime e idempotencia),
upgrade-001-current (v2→171 y futura 172 bloqueada antes del SQL), base vacía (baseline v171
una sola vez), instalación limpia, matriz de migraciones, backup/restore runtime (schema 171,
RLS, grants, conexión runtime) y unit de compatibilidad.

## 13. Riesgos residuales y pendientes

- 2H-01 y 2H-02 resueltos en el cierre (§15). Clientes que llaman a `POST /payments` sin
  `expectedIntent` (aplicación móvil instalada, sincronización) conservan el comportamiento
  anterior por compatibilidad; la pantalla web siempre la envía.
- 2H-03 resuelto (§16, migración 172); 2H-04, 2H-08 y 2H-09 resueltos (§17).
- Runtime dueño del esquema en la base local persistente (sin cambios de roles).
- **Comerciales y regulatorios**: la llave comercial de Cuentas de AlgoBack no existe en el
  contrato del proveedor; la autorización regulatoria real no se emitió; no hay firma
  digital de mandatos ni calendario de feriados; validación productiva NOT VERIFIED.

## 14. GO/NO-GO

**GO técnico local de Cuentas de Clientes (fases 1–2G) integrado con Préstamos, Caja y
Contabilidad**, con 2H-01 y 2H-02 resueltos (§15) y 2H-03 resuelto (§16, schema 172 local en
bases desechables; la base persistente sigue en 171 hasta autorizar su aplicación).
**NO READY FOR PRODUCTION**: llave comercial, autorización regulatoria real y validación
productiva pendientes. La certificación técnica local no autoriza producción.

## 15. Cierre de 2H-01 y 2H-02 (2026-10-22)

Autorización del propietario: «AUTORIZO corregir: 2H-01 … 2H-02 …» y «Autorizo las
modificaciones mínimas necesarias del Financial Core y de los contratos financieros
relacionados para resolver específicamente estos problemas»; sin cambios de reparto,
amortización, intereses, mora ni contabilidad. Producto 1.4.5, HEAD f12e869 y schema 171 sin
cambio: **no hubo migración** (la huella de la solicitud ya ata su contenido). Sin commit,
push, tag ni deploy; base persistente sin operaciones de prueba.

**Causa raíz y solución.** Ver el contrato:
[2F §11](CUSTOMER_ACCOUNTS_LOAN_PAYMENTS_PHASE_2F.md#11-intención-confirmada-del-cobro-cierre-2h-2026-10-22).
La previsualización entrega una huella del reparto calculada por el servidor con la función
canónica; el cobro la recalcula con el préstamo y sus cuotas bloqueados y, si cambió, responde
409 `PAYMENT_INTENT_STALE` antes de escribir nada, con lo que haría ahora el mismo importe.
Obligatoria en todo pago presencial desde cuenta (directo y aprobación); opcional en
`POST /payments`; el débito automático no la usa. Pagos avisa del mandato activo.

**Contrato protegido modificado.** `payments/payment-registration.service.ts` (entrada
`expectedIntent`, comprobación tras el bloqueo, errores `PAYMENT_INTENT_STALE`/`REQUIRED` con
`details`), `payments/payment-preview.service.ts` (`computePaymentPreview` transaccional,
`intentToken`/`intentTargets`), `payments/payment-intent.ts` (nuevo),
`payments/payment-due-context.service.ts` (`autoDebit`), `shared/http/request-helpers.ts`
(`expectedIntent` opcional en `paymentSchema`), `accounts/account-loan-payment.rules.ts`
(esquema y huella de solicitud), `accounts/account-loan-payment.service.ts` (verificación al
solicitar y al aprobar; préstamo bloqueado antes de la cuenta), `accounts/account-autodebit-notice.ts`
(nuevo). Frontend: modelos, `payments-page.logic.ts` (`confirmedIntent`, `staleIntentFromError`,
`intentChangeMessage`), `account-funding.ts`, página y diálogo de Pagos (aviso del mandato y
del cambio, sin reenvío automático), catálogo de errores. Ningún cambio en
`allocateInstallmentPayment`, mora, amortización, contabilidad ni SQL.

**Semántica del 409.** Diferencia material = cualquier cambio en la huella: préstamo,
modalidad, importe, fecha operativa, saldo exigible (mora incluida) o reparto línea por línea
(o el estado de las cuotas en un abono). El 409 no escribe, no reserva, no reintenta y no
confirma otra distribución; el formulario se conserva, se vuelven a pedir los importes y la
nueva confirmación es explícita (otra huella lleva otra clave idempotente).

**Pruebas deterministas** (suite `postgres-customer-accounts-integration.test.ts`, bloque
«Cierre 2H», orden fijo, sin depender de la carrera):

| Caso | Resultado |
|---|---|
| Cajero revisa la cuota 1 → worker la cobra → cajero confirma lo revisado | Automático SUCCEEDED; manual 409 con «ahora iría a la cuota 2»; reintento con la misma intención 409; sin débito, pago, REC, MOV, Caja ni reservas; cuota 2 intacta; conciliación PASS |
| Anticipo expresamente confirmado (nueva revisión de la cuota 2) | EXECUTED, allocation exactamente en la cuota 2 |
| Manual antes del worker | Manual EXECUTED; el worker no cobra (sin ejecución SUCCEEDED) |
| Revocación del mandato entre revisión y confirmación | Intención vigente: EXECUTED; aviso desaparece |
| Dos cajeros con la misma revisión a la vez | Uno EXECUTED, otro 409 (no adelanto) |
| Anulación entre revisión y confirmación | 409; ahora iría a la cuota 1 |
| Parcial con otro cobro en medio / parcial vigente | 409 / EXECUTED PARTIAL |
| Abono a capital con otro abono en medio / vigente | 409 / EXECUTED |
| Condonación de mora entre revisión y confirmación | 409 |
| Cambio de día con reloj controlado (`postgres-test-clock`) | 409 en `POST /payments`, sin escrituras |
| Solicitud con aprobación y cobro en medio | Aprobación 409; solicitud PENDIENTE con reserva activa; rechazo la libera; nueva solicitud aprobada EXECUTED |
| Sin intención | Rechazado por el esquema |
| Préstamos sin Cuentas (cliente sin cuenta y empresa sin el módulo) | Cobro con intención 201; misma intención otra vez 409 |
| Pago manual + dos workers en carrera real (Concurrencia) | Una sola allocation en la cuota 1; si el worker gana, el manual recibe 409 |

RED: el mismo archivo contra una copia del backend con la guarda retirada (en
`registerPayment` y en la aprobación) falló donde debía: el pago confirmado para la cuota 1 se
ejecutó tras el débito automático y debitó RD$3,000 más (adelanto a la cuota 2; «Missing
expected rejection» y saldo 3,000 frente a 6,000 en la conciliación), y en Préstamos sin
Cuentas la misma intención cobró la cuota siguiente (201 en vez de 409). GREEN: 14/14 en cuatro
corridas seguidas. Unitarias nuevas `payment-intent.test.ts` (4) y ampliadas en
`account-loan-payment.test.ts`. Suites 2F y 2G adaptadas al contrato (la previsualización
aporta la intención; sin relajar aserciones): 40/40.

Interfaz (automatizada, compilación de producción; sin verificación visual manual): el E2E 2H
espera el resumen antes de confirmar, muestra el aviso del mandato sin la cuenta y, con la
huella alterada en tránsito para provocar el 409 real del servidor, comprueba que no se
registra nada, se explica el cambio, se conserva el formulario, no hay reenvío automático y una
nueva confirmación cobra (201). Specs de Pagos/Cuentas 152/152 (nuevos: resumen obligatorio,
409 y aviso).

| Recertificación | Resultado |
|---|---|
| PostgreSQL completo | **1307/1307, 0 FAIL / 0 SKIP** (P0-1…P0-4, Financial E2E, suite 2H) |
| Backend completo | 1076 PASS / 0 FAIL / 212 SKIP condicionales; tipos, build y arquitectura 5/5 PASS |
| Frontend `verify:full` | 1445 SUCCESS con tipos, arquitectura y build de producción |
| E2E Cuentas | Chromium 3/3, WebKit 1/1 |
| E2E integral 2H | Chromium 2/2, WebKit 1/1 |
| E2E Préstamos | Chromium 36/36; WebKit 1 FAIL intermitente (2H-09) y dos repeticiones 36/36 |
| Deployment contract | PASS sin omisiones |
| `git diff --check` | PASS |

Hallazgos restantes en ese corte: 2H-03 (resuelto después, §16), 2H-04, 2H-08, 2H-09
(BAJOS) y los límites comerciales/regulatorios de §13.


## 16. Cierre de 2H-03: alertas operativas de débitos automáticos (2026-10-22)

Autorización del propietario: «AUTORIZO corregir el hallazgo 2H-03: Implementar alertas
operativas para débitos automáticos fallidos, especialmente cuando se agotan los reintentos.
No crear funcionalidades financieras nuevas.» Notificaciones solo internas (sin correo, SMS,
WhatsApp ni servicios de pago); sin cambios del motor de cobros, de los límites de reintentos,
de amortización, intereses, mora, allocations, Billing ni AlgoBack. Producto 1.4.5 sin cambio.
Requería tabla nueva: **migración 172** (`customer_accounts_autodebit_alerts`), validada solo en
bases desechables. **No aplicada a la base local persistente (sigue en 171)**: su aplicación
requiere autorización posterior. Sin commit, push, tag ni deploy. Decisión:
[D-2H03](../../../docs/DECISIONS.md); invariantes: «Alertas operativas de débitos automáticos
(172)» en `docs/INVARIANTS.md`; arquitectura: [§22](CUSTOMER_ACCOUNTS_ARCHITECTURE.md).

### 16.1 Arquitectura

- `customer_account_autodebit_alerts`: una fila por `(empresa, ejecución, tipo)` (UNIQUE), con
  préstamo, cuenta, mandato y sucursal copiados de la ejecución; `version` para concurrencia
  optimista; `last_event`/`last_actor_id`/`last_note` alimentan la historia.
- `customer_account_autodebit_alert_events`: historia de solo añadir escrita por el trigger
  `customer_account_autodebit_alert_event_172` (UNIQUE empresa/alerta/versión; sin UPDATE,
  DELETE ni TRUNCATE).
- Guarda `customer_account_autodebit_alert_guard_172`: la base solo acepta la alerta si la
  ejecución está realmente en esa situación; fija categoría, prioridad e intentos; identidad
  inmutable; sin DELETE; quien reconoce o atiende pasa la guarda de conflictos de 170
  (`customer_account_loan_payment_actor_check_170`) y nunca es el ejecutor técnico.
- RLS: `tenant_isolation` con FORCE RLS y política RESTRICTIVA de sucursal en alertas.
- Configuración: columna `overdue_alert_minutes` (15–1440, por defecto 60) en la configuración
  de débitos automáticos. Los límites de reintentos (`max_attempts`) no cambian.
- Barrido idempotente `scanAutoDebitAlerts` (`ON CONFLICT DO NOTHING` y `FOR UPDATE SKIP
  LOCKED`) en su propia transacción, **fuera de la transacción del cobro**: al terminar la
  pasada de cada empresa del worker y en el monitor de alertas (`alert-monitor.service.ts`,
  ciclo independiente de 15 min, que observa el atraso de un worker detenido o atascado). Un
  fallo del barrido se registra y no deshace ni bloquea cobros. Ambos llamadores confirman
  antes 172 en el ledger y la estructura (`autoDebitAlertsSchemaState() === 'READY'`, además
  de la guarda de 171): sobre un schema anterior no escriben nada.
- Avisos internos: outbox de notificaciones existente (evento `OPERATIONAL_ALERT`, recurso
  `account_autodebit_alert`, enlace `/cuentas?pestana=alerts`, metadata sin importes, dedup por
  alerta y ocurrencia). La entrega y la apertura exigen `accounts.view`, sucursal de la alerta y
  cartera asignada (gestor del préstamo).

### 16.2 Estados y condiciones de disparo

| Tipo | Condición (validada por la base) |
|---|---|
| `FAILED_DEFINITIVE` | Ejecución FAILED por resultado que no se reintenta (límite superado, préstamo excluido por mora, producto sin débitos) |
| `RETRIES_EXHAUSTED` | Ejecución FAILED tras agotar `max_attempts` con un resultado reintentable |
| `TECHNICAL_REPEATED` | Ejecución en reintento con los 2 últimos intentos por error técnico o contable (aviso temprano) |
| `OVERDUE_UNPROCESSED` | Ejecución abierta, dentro de la ventana local, con `ahora − max(próximo intento, inicio de ventana de hoy) > margen` |

Categoría y prioridad salen del tipo y del último resultado (la base las fija): atraso
→ Procesamiento CRÍTICA; error técnico → Técnica CRÍTICA; error contable, licencia,
autorización regulatoria o producto deshabilitado → Configuración ALTA; fondos insuficientes,
cuenta restringida, límite o mora → Negocio MEDIA. Las ejecuciones FAILED solo se miran 7 días
atrás.

Ciclo: `OPEN → ACKNOWLEDGED → RESOLVED`. Resolución `ATTENDED` (persona, nota obligatoria),
`AUTO_CLEARED` (el sistema despeja un técnico temprano que se corrigió o un atraso que se
procesó) o `SUPERSEDED` (el técnico temprano pasa a definitivo al agotar intentos).
`REOPENED` solo para un atraso que el sistema despejó y vuelve a ocurrir (cuenta ocurrencias).
Lo atendido por una persona nunca se regenera. **No son incidentes**: cobro, nada que cobrar,
mandato inactivo o vencido, préstamo cerrado, cuota ya pagada, un reintento pendiente por
fondos y el atraso de una empresa con los débitos automáticos deshabilitados (el cobro está
apagado). No se inventan alertas históricas.

### 16.3 Control de duplicados

UNIQUE `(empresa, ejecución, tipo)` más `ON CONFLICT DO NOTHING`; dos barridos o dos workers a
la vez y los reinicios producen una alerta y un aviso por ejecución (dedup del outbox por
alerta y ocurrencia). Varios intentos del mismo problema actualizan la misma fila; la historia
conserva cada versión.

### 16.4 Seguridad y permisos

Consultar: `accounts.view`, sucursal (RLS restrictiva) y cartera asignada; el nombre del
titular solo con `clients.view`. Reconocer o atender: `accounts.autodebit.manage`, declaración
vigente y sin conflicto con el titular, sin excepción OWNER (servicio y base). Versión
optimista: otra versión responde 409 `ACCOUNT_AUTODEBIT_ALERT_VERSION_CONFLICT`. Reconocer o
atender solo cambia la alerta: no reintenta, no cobra, no confirma pagos ni modifica saldos,
cuotas, allocations, contabilidad, REC, MOV, mandatos ni ejecuciones (verificado con huella
monetaria antes/después). El runtime no tiene DELETE/TRUNCATE en alertas ni UPDATE/DELETE/
TRUNCATE en su historia. Auditoría `ACCOUNT_AUTODEBIT_ALERT_ACKNOWLEDGED`/`RESOLVED`.

### 16.5 API

- `GET /accounts/autodebit/alerts?view=PENDING|FAILED|EXHAUSTED|TECHNICAL|OVERDUE|ATTENDED|ALL&priority&loanId&page&pageSize`
  (`accounts.view`): items, total y resumen (`pending`, `critical`, `failed`, `exhausted`,
  `technical`, `overdue`, `attended`) con el alcance de quien consulta.
- `GET /accounts/autodebit/alerts/:alertId` (`accounts.view`): alerta, historia de la alerta e
  intentos de la ejecución (`attemptHistory`).
- `POST /accounts/autodebit/alerts/:alertId/acknowledge` y `/resolve`
  (`accounts.autodebit.manage`): cuerpo `{ version, note }` (nota mínima 3 al atender).
- Cada alerta trae `recommendedAction` y `capabilities { canAcknowledge, canResolve }`.
- Configuración: `overdueAlertMinutes` en la configuración de débitos automáticos.

### 16.6 Frontend

Pestaña «Alertas» en `/cuentas` (`pestana=alerts`) con contador de pendientes; vistas
Pendientes, Débitos fallidos, Reintentos agotados, Incidentes técnicos, Sin procesar y
Atendidas con sus conteos; aviso de críticas; filas con empresa/sucursal, préstamo, cuenta,
titular (según permiso), fecha, motivo, intentos, estado, prioridad, última actualización y
acción recomendada; detalle con intentos e historia (actor o «Sistema»); reconocer y marcar
atendida con nota y el texto «No se reintenta el débito ni se cobra nada». Margen configurable
en la administración de débitos automáticos. Diseño existente, sin acciones de reintentar ni
cobrar.

### 16.7 Pruebas

Suite `postgres-customer-accounts-autodebit-alerts.test.ts` (13 subcasos + raíz, base
desechable, worker y barrido reales):

| Caso | Resultado |
|---|---|
| 01 Schema READY, bandeja vacía | PASS |
| 02 Fondos insuficientes | Sin incidente mientras quedan reintentos; al agotarlos, una `RETRIES_EXHAUSTED` y un aviso sin importes |
| 03 Límite superado | `FAILED_DEFINITIVE` al primer intento |
| 04 Fallo técnico reiterado | `TECHNICAL_REPEATED` crítica; al agotar, `SUPERSEDED` y `RETRIES_EXHAUSTED` técnica; dos avisos |
| 05 Técnico que se corrige | Aviso temprano `AUTO_CLEARED` tras el cobro |
| 06 Resultados esperados (cobro, mandato revocado, cuota pagada) | Sin alertas |
| 07 Atraso con margen 30 | Se levanta; fuera de la ventana no; se despeja al procesar; se reabre (ocurrencia 2); lo atendido no se regenera |
| 08 Dos barridos y dos workers a la vez | Una alerta y un aviso por ejecución |
| 09 Reconocer y atender | Sin cambio monetario (huella de saldos, cuotas, allocations, asientos, REC, MOV, mandato y ejecución), historia, auditoría, 409 por versión |
| 10 Permisos y alcance | Conflicto de interés rechazado (servicio y base, también OWNER), cartera, sucursal (RLS), otra empresa, nombre del titular sin `clients.view` |
| 11 Avisos internos | Solo quien puede ver Cuentas ve el contenido |
| 12 Guardas de la base | Identidad inmutable, sin DELETE, condición real exigida, historia de solo añadir |
| 13 Rol runtime real (no dueño) | Barre y reconoce; DELETE/UPDATE/TRUNCATE prohibidos donde corresponde |

**RED**: la misma suite sobre una base 171 falla al preparar (`column "overdue_alert_minutes"
does not exist`; sin tablas de alertas). El harness `upgrade-171-172-customer-accounts-autodebit-alerts.test.sh`
da RED en 171 (sin alertas, historia ni margen) y 5 PASS: código 172 sobre 171 sigue cobrando
sin tocar alertas y empieza a barrer tras el upgrade oficial en el mismo proceso; upgrade
verificado con datos preservados y margen 60 sin alertas inventadas; runtime no dueño, guardas,
historia de solo añadir y RLS sin contexto; barrido del runtime en 172; repetición del SQL y
migración sin cambios. Unitarias `account-autodebit-alerts.test.ts` (5): paridad de listas con
la base, tipos, categoría/prioridad/acción, margen y ubicación del barrido fuera del cobro.
Frontend `account-autodebit-alerts.spec.ts` (7) y specs de Cuentas actualizadas (78/78).

E2E (compilación de producción, automatizado, sin verificación visual manual): el integral 2H
siembra una titular sin fondos con mandato aprobado y cuota que vence hoy; el worker real falla
el débito (`maxAttempts` 1) y la bandeja muestra «Reintentos agotados», «Fondos insuficientes»
e «Intentos 1 / 1»; se abre el detalle (intentos e historia), se marca atendida con nota y pasa
a Atendidas; durante el paso no hay peticiones de cobro, pago desde cuenta ni de mandatos
(la previsualización de Pagos, cálculo sin escritura, queda fuera de esa vigilancia).

Corridas FAIL conservadas: integral Chromium y WebKit por un error de sintaxis del propio spec
(`row` declarado dos veces), corregido; integral WebKit por una `POST /api/payments/preview`
tardía del paso anterior capturada por la vigilancia de cobros, corregida excluyendo solo esa
ruta de lectura; E2E Cuentas tablet Chromium dos veces en la devolución de retiro (165/166): la
primera por tiempo agotado y la segunda con 429 del límite general, porque `/cuentas` lee ahora
el contador de alertas y el tramo con dos recargas ya no cabía en la reserva de 60 peticiones;
se subió la reserva del tramo a 90 (sin tocar límites ni aserciones) y repitió PASS.

| Validación | Resultado |
|---|---|
| Suite de alertas PostgreSQL | 14/14 |
| PostgreSQL completo | **1321/1321, 0 FAIL / 0 SKIP** (P0-1…P0-4, Financial E2E, suites 2F/2G/2H) |
| Backend completo | 1081 PASS / 0 FAIL / 213 SKIP condicionales; tipos, build y arquitectura 5/5 PASS |
| Frontend `verify:full` | 1452 SUCCESS con tipos, arquitectura y build de producción |
| E2E integral 2H | Chromium 2/2, WebKit 1/1 |
| E2E Cuentas | Chromium 3/3, WebKit 1/1 |
| Harness 171→172 | RED + 5 PASS |
| Compatibilidad de migraciones | Ver 16.8 |
| Deployment contract | PASS sin omisiones |
| `git diff --check` | PASS |

### 16.8 Migraciones

`algocredito_upgrade_172_customer_accounts_autodebit_alerts.sql` con preflight (exige 171 y sus
guardas) y verify de solo lectura; `customer_accounts_schema_contract_172()`; privilegios
runtime (alertas sin DELETE/TRUNCATE, eventos sin UPDATE/DELETE/TRUNCATE);
`EXPECTED_SCHEMA_VERSION` 172; baseline v172 desde historia canónica (sha256 `05d44a94…`,
schemaSha256 `d9cb3ae5…`, dataSha256 `fa4f4824…`). Batería en raíz candidata privada:
171→172, baselines 140–171→172 (32 rutas), historias 153/156–171 (17), upgrades 158→159…
170→171, upgrade-001-current, base vacía, instalación limpia, matriz, backup/restore runtime,
roles contables, clean-install-backup, unit de compatibilidad y deployment-contract PASS;
catálogo, política y [evidencia v172](../../../deployment/reports/baseline-compatibility-evidence-v172.json)
publicados después y repetidos en el repositorio real: 171→172, upgrade-001-current, base vacía,
unit y deployment-contract PASS. SQL ≤171 intacto. **Base local persistente: 171; 172 no
aplicada** (pendiente de autorización). Un backend persistente con este código espera 172 y
el readiness informará la diferencia hasta aplicarla; mientras tanto el worker sigue cobrando
y no escribe alertas (guarda de schema).

### 16.9 Hallazgos pendientes

- La detección de atraso necesita un proceso vivo: si cae el proceso entero, solo una
  vigilancia externa lo detecta (no se declara detección de caídas).
- Los fallos se miran 7 días atrás: no se generan alertas de historia anterior.
- Avisos solo internos (bandeja); correo, SMS o WhatsApp requieren autorización específica.
- 2H-04, 2H-08, 2H-09 (BAJOS) seguían abiertos en ese corte (resueltos después, §17); los límites
  comerciales/regulatorios de §13 siguen igual.

### 16.10 GO/NO-GO

**GO técnico local de 2H-03** (alertas operativas con schema 172 en bases desechables).
**NO READY FOR PRODUCTION**: 172 sin aplicar en la base persistente (requiere autorización),
llave comercial, autorización regulatoria real y validación productiva pendientes.

**Aplicación local posterior (2026-10-22).** Con autorización expresa, 172 se aplicó a la base
local persistente (171→172): backend detenido sin configuraciones, mandatos ni ejecuciones;
preflight, upgrade, verify y checksum canónico PASS; huella de datos idéntica; readiness 200
(172/172); worker y alertas READY; sin alertas ni cobros. Sustituye, para la base local, la
indicación «172 sin aplicar» de 16.8 y 16.10.
[Informe](../../../deployment/reports/local-schema172-applied-2026-10-22.md).

## 17. Estabilización final de la interfaz: 2H-04, 2H-08, 2H-09 y avisos (2026-10-22)

Autorización del propietario: «AUTORIZO realizar la estabilización final de la interfaz de
Cuentas de Clientes y corregir los hallazgos menores pendientes: 2H-04, 2H-08, 2H-09», más
simplificar los avisos de `/cuentas`, sin nuevas operaciones financieras. Producto 1.4.5 y schema
172 sin cambio (base local 172/172, readiness 200, sin migración). Sin cambios de reglas
financieras, Financial Core, Billing ni AlgoBack; sin operaciones en la base persistente; sin
commit, push, tag ni deploy.

**Avisos.** Se eliminó de `/cuentas` el bloque azul extenso («Depósitos, retiros en efectivo,
transferencias internas y pagos de préstamos desde cuentas disponibles; intereses todavía no…»)
y su descripción de cabecera se acortó. La nota contextual del formulario de producto (la tasa se
guarda y todavía no tiene efecto) se conserva; no se afirma que haya intereses. El aviso de
licencia refleja el estado real de `commercial.reason` del backend: módulo habilitado (instalación
propia o simulador de desarrollo) sin aviso; `PROVIDER_CONTRACT_PENDING` (la plataforma de
suscripciones todavía no publica el módulo) «no está habilitado: su habilitación comercial en las
suscripciones aún está pendiente…»; `ENTITLEMENT_UNAVAILABLE` «No pudimos confirmar el estado de
la suscripción…». Ya no se dice que el plan contratado excluya el módulo. No existe hoy un estado
«licencia inactiva» distinto: no se inventó. La restricción regulatoria se informa aparte, solo
cuando un tipo ofrecido no tiene autorización vigente. Los formularios de depósito, retiro,
transferencia, operaciones y mandatos usan el texto breve «no está habilitado comercialmente» y
el 403 `ACCOUNTS_MODULE_UNAVAILABLE` del backend cambió solo su mensaje (mismo código). Los
controles comerciales y regulatorios no cambian: ocultar un aviso no habilita nada.

**2H-04.** El servidor responde primero el replay de la clave (mismo contenido, mismo depósito;
otro contenido 409), así que reintentar con la misma clave es la comprobación segura. Sin
respuesta (`OPERATION_UNCERTAIN`) el formulario queda en la confirmación con los datos fijos
(sin «Volver»), explica que el depósito está protegido contra duplicados y ofrece «Comprobar y
reintentar» con la misma clave; cerrar y volver a abrir recupera ese mismo depósito pendiente y
refresca la lista. Solo un resultado conocido libera la clave; una respuesta de error del
servidor (no se registró) vuelve a la edición conservando la clave. Nunca se reintenta solo ni
con otra clave. Idempotencia del backend sin cambios.

**2H-08.** Reproducido con medición real: a 1440 px el menú de cuenta iba de 1263 a 1548 px y
`.app-frame` (overflow-x: clip) lo recortaba, por eso el ancho del documento no lo delataba. Con
la barra lateral visible, la búsqueda (mín. 300 px fijos), el chip de contexto de caja
(`flex: 0 0 auto`) y el menú de cuenta (mín. 285 px) no cedían. Ahora la búsqueda cede hasta
200 px, el chip recorta sus valores con puntos suspensivos y conserva el texto completo en
`title`, y desde 1280 px el menú de cuenta usa su forma compacta de tablet. Tablet y móvil
conservan sus reglas (una primera versión rompió el móvil a 390 px con `flex-basis: auto`;
detectado por la nueva prueba y corregido).

**2H-09.** Instrumentación de la prueba (la URL del error se guarda en `localStorage`, que
sobrevive a la navegación completa): `0 /api/auth/organizations @/pagos`. `«ERROR pr»` es el
`HttpErrorResponse` minificado. `AccountMenuComponent` pedía la lista de empresas sin manejador
de error; cuando WebKit aborta la petición al cambiar de documento (`page.goto`), el error quedaba
sin manejar. Es una cancelación legítima del navegador mal manejada por el frontend, no un 4xx/5xx
real ni un fallo de autenticación. Corrección: la consulta se cancela con el componente y un fallo
real se dice dentro del menú y se vuelve a pedir al abrirlo. En Pagos, además, las lecturas
(`loadInitial`, `load`, `loadLoans`, `refreshDueContext`) se cancelan al salir y la búsqueda de
préstamos y los importes informan un fallo real (antes `loadLoans` tampoco tenía manejador); las
escrituras no se cancelan. No se ignoran errores de forma global ni se relajó la prueba (solo
gana diagnóstico).

Archivos: `features/accounts` (página, etiquetas, depósito, retiro, transferencia, operaciones,
mandatos, comentario del ledger, alertas), `layout/app-shell` (scss/html/ts),
`features/search/.../global-search.component.scss`, `features/auth/.../account-menu.component.*`,
`features/payments/pages/payments.page.ts`, backend `accounts/account-gates.ts` (mensaje);
specs `accounts.spec.ts`, `account-deposit.spec.ts`, `account-withdrawal.spec.ts`,
`payments.page.spec.ts`, `account-menu.component.spec.ts`; E2E `accounts.e2e.ts`,
`accounts-integration/integration.e2e.ts`, `responsive.e2e.ts`.

| Validación | Resultado |
|---|---|
| Specs Cuentas / Pagos / menú de cuenta | 82/82, 83/83, 7/7 (RED previo: error HTTP sin manejar y consultas vivas al salir de Pagos) |
| Frontend `verify:full` | **1461 SUCCESS** con tipos, arquitectura y build de producción |
| E2E Cuentas | Chromium 3/3 (1440/1280/1024 px, tablet, móvil), WebKit 1/1 |
| E2E integral 2H | Chromium 2/2, WebKit 1/1 (respuesta perdida con «Comprobar y reintentar») |
| E2E Préstamos (incluye Pagos y recibo) | Chromium 36/36 ×2; WebKit 6/6 tras corregir |
| Fundación visual (8 pantallas, claro/oscuro) | Chromium 3/3, WebKit 1/1 |
| Backend | 1081 PASS / 0 FAIL / 213 SKIP condicionales; build y arquitectura 5/5 |
| `git diff --check` | PASS |

Corridas FAIL conservadas: RED de la barra superior a 1440 px (menú 108 px fuera); móvil 390 px
roto por la primera versión del CSS (Chromium y WebKit), corregido; WebKit de Préstamos 4 fallos
en 10 corridas antes de la corrección del menú (una con la corrección de Pagos ya aplicada); E2E
Cuentas tablet una vez sin el HTML del recibo en 15 s tras un pago 201 (tramo no modificado; la
repetición pasó 3/3). PostgreSQL completo no se repitió: ningún contrato de base cambió (último
1321/1321). Validación visual solo automatizada; sin inspección manual.

Pendientes: el estado comercial real depende del contrato de AlgoBack para `accounts`
(sin cambios); el aviso NG8107 de `MyIntegrityComponent` y el presupuesto CSS de Suscripciones
son previos y ajenos. **GO técnico local de la estabilización; NO READY FOR PRODUCTION** (llave
comercial AlgoBack, autorización regulatoria real y validación productiva pendientes).

