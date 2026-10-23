# Cuentas de Clientes — fase 2G: débitos automáticos de cuotas desde cuentas

Estado: implementación y certificación **local** (schema 171, 2026-10-21). No
aplicada a ninguna base persistente ni a producción. Resultados en el
[informe de cierre](../../../deployment/reports/accounts-phase2g-autodebit-2026-10-21.md).

Actualización local posterior autorizada, detenida por conflicto del preflight
con la identidad técnica ya existente. Estado vigente y continuación en
[PROJECT_STATE](../../../docs/PROJECT_STATE.md) y el
[diagnóstico](../../../deployment/reports/local-schema171-blocked-2026-10-21.md).

Autorización del propietario (2026-10-21): «AUTORIZO implementar la Fase 2G:
DÉBITOS AUTOMÁTICOS DE CUOTAS DESDE CUENTAS DE CLIENTES» y «AUTORIZO
exclusivamente las extensiones mínimas necesarias para integrar el scheduler de
débitos con los contratos financieros existentes». Excluido por la misma
instrucción: fórmulas de interés y mora, amortización, prioridades de imputación,
semántica del abono a capital, cobros manuales y movimientos de Caja; autoservicio,
aplicación móvil, pagos mixtos, débitos de abonos extraordinarios a capital,
comisiones nuevas y cualquier motor financiero paralelo.

## 1. Modelo: el cobro de 2F, iniciado por un mandato

El titular firma en persona una autorización (mandato) para que las cuotas de un
préstamo suyo se paguen desde una cuenta suya al vencer. Al vencer, el servidor
crea una **operación de 2F** (`customer_account_loan_payments`) con
`origin = 'AUTO_DEBIT'`, `mandate_id`, `execution_id`, método de autorización
`STANDING_MANDATE` y referencia `AUTO-<ejecución>`, y la ejecuta con el cobro
canónico (`registerPayment` con la cuenta como fuente de fondos). Reparto, REC,
contabilidad de componentes contra el pasivo de depósitos, débito MOV y auditoría
son exactamente los de 2F, en una transacción. No hay segundo motor de cobros.

- **Importe**: nunca se guarda como verdad. En cada intento, con el préstamo
  bloqueado, `computePaymentDueContext` (extraído de `paymentDueContext` sin
  cambiar su cuerpo) da lo exigible hoy (cuotas vencidas y mora). Nada exigible:
  `NOTHING_DUE`, sin débito. Préstamo no vigente: `LOAN_NOT_PAYABLE`.
- **Alcance**: `DUE_INSTALLMENTS` (cuotas exigibles); nunca abonos a capital. Una
  cuota anterior al inicio del mandato fuera del alcance, o cuotas atrasadas si la
  empresa las excluye: `ARREARS_EXCLUDED`. Límite por débito excedido:
  `LIMIT_EXCEEDED`. Todo o nada: sin pago parcial.
- **Fondos**: el disponible (contable − retenido − mínimo, 162) bajo el bloqueo de
  la cuenta. Insuficiente: `INSUFFICIENT_FUNDS`, sin sobregiro ni cargos.

## 2. Consentimiento y mandato

Campos: empresa, cliente (del préstamo), préstamo, cuenta, moneda (de ambos),
alcance, límite opcional, vigencia (`start_date` ≥ hoy de la empresa, `end_date`
opcional), registro (`registered_by/at`), sucursal de la cuenta, método de
constancia, evidencia y referencia documental **única por empresa**. Identidad:
tipo y últimos 4 caracteres del documento del cliente (enmascarado).

- `SIGNED_FORM_DIGITIZED`: el formulario firmado está en el expediente del
  préstamo (`loan_supporting_documents`, mismo préstamo, no archivado), el
  repositorio seguro existente.
- `SIGNED_FORM_ARCHIVED`: original en papel, con su ubicación.
- Quien atiende declara `identityVerified` e `informed` (literal `true`); no se
  inventan firmas ni evidencias.
- Un mandato no se reutiliza: cuenta, préstamo, cliente, límite y vigencia no se
  editan; un cambio es un mandato nuevo (`replaces_mandate_id`) tras revocar el
  anterior. Un solo mandato vivo por préstamo (índice parcial único).

## 3. Ciclo de vida

`PENDING_APPROVAL → ACTIVE | REJECTED`; `ACTIVE → SUSPENDED → ACTIVE`;
`PENDING_APPROVAL | ACTIVE | SUSPENDED → REVOKED`; `ACTIVE | SUSPENDED → EXPIRED`
(al pasar `end_date`, por `customer_account_autodebit_mandates_expire_171`).
Estados terminales sin salida; nada se borra (`DELETE`/`TRUNCATE` rechazados,
historia `customer_account_autodebit_mandate_events` de solo añadir).

- La empresa decide si cada mandato se aprueba (`mandate_approval_required`,
  por defecto sí). Quien registra no aprueba ni rechaza; quien registró o
  suspendió no reactiva cuando hay aprobación. **Sin excepción OWNER**, también en
  la base (`CHECK decided_by <> registered_by` y guarda).
- Permisos (solo propietario por defecto): `accounts.autodebit.manage`
  (registrar, suspender, revocar), `accounts.autodebit.approve` (aprobar,
  rechazar, reactivar), `accounts.autodebit.configure` (configuración).
- Revocar impide cobros futuros; un cobro ya bloqueado termina o se descarta según
  quién llegue primero al bloqueo del mandato (el worker lo revalida con
  `FOR SHARE`).
- Requisitos al registrar y activar: configuración habilitada, llave comercial,
  titular identificado y aprobado, préstamo vigente, cuenta ACTIVA sin restricción
  de débitos, misma moneda, producto con `loan_payments_enabled` y
  `loan_autodebit_enabled`, autorización regulatoria vigente, pasivo de depósitos
  configurado, declaración de conflictos vigente y sin conflicto con la cuenta.

## 4. Scheduler

Reutiliza el worker de cuentas (`account-operation-worker.service.ts`, nuevo lazo
`account-autodebit` cada 5 min) en el proceso API: sin navegador, sesión ni usuario
conectado. Antes de cualquier escritura, incluida la identidad del ejecutor, cada
pasada confirma en el ledger oficial (`schema_migrations`: fila 171 o `baseline_vN`
con N ≥ 171) y en la estructura (tablas de mandatos y ejecuciones,
`account_autodebit_executor_171()`) que 171 está aplicada. Si la base es anterior, o
la comprobación falla o es ambigua, la pasada termina sin escribir y deja un aviso
por cambio de estado (y cada 6 h si persiste); al aplicarse 171 el mismo proceso
reanuda sin reinicio. No se usa `EXPECTED_SCHEMA_VERSION` para esto (2026-10-22).
Por empresa, con su contexto de RLS y la zona de `organizations.timezone`:

1. Vence los mandatos fuera de vigencia.
2. **Planifica**: por cada mandato ACTIVO y cada cuota activa no pagada con
   vencimiento en la vigencia, crea a lo sumo una ejecución por
   `(mandato, fecha de vencimiento)` (`ON CONFLICT DO NOTHING`). Fecha programada:
   la de vencimiento o, con `NEXT_BUSINESS_DAY`, el lunes si vence en fin de
   semana (no hay calendario de feriados). Solo se planifican obligaciones hasta
   `max_catch_up_days` hacia atrás.
3. **Ejecuta** solo dentro de la ventana local `[window_start, window_end)`, por
   lotes de 50, una ejecución por transacción.

Configuración (`customer_account_autodebit_settings`, sin fila = deshabilitado):
ventana, intervalo de reintento 15–1440 min, intentos 1–10, política de fin de
semana, mora/atrasos incluidos, días de recuperación 0–30 y aprobación exigida.
Sin reintentos ilimitados.

## 5. Ejecución, idempotencia y concurrencia

En una transacción por ejecución:

1. `SELECT … FOR UPDATE SKIP LOCKED` de la ejecución vencida: dos workers nunca
   toman la misma; una instancia caída libera el bloqueo y la siguiente pasada la
   retoma (sin estado en memoria).
2. Mandato `FOR SHARE` (revocación y aprobación esperan), llave comercial,
   `lockForPayment` (préstamo → período contable → cuenta, el orden de 2F),
   revalidación de préstamo, cuenta, producto, autorización regulatoria, pasivo,
   titular, importe, alcance, límite y fondos.
3. `SAVEPOINT`: registra la operación AUTO_DEBIT y ejecuta el cobro canónico; la
   clave de la operación es `uuid(ejecución:intento)`, así el reintento de un
   intento interrumpido no duplica y uno nuevo es otro intento.
4. Registra el intento (append-only) y avanza la ejecución en la misma
   transacción; las guardas diferidas comprueban que cobro, ejecución e intento
   cuadren (`SET CONSTRAINTS ALL IMMEDIATE` antes de liberar el savepoint).
5. Fallo del cobro (subledger, allocations, contabilidad o cualquier otro): `ROLLBACK
   TO SAVEPOINT` deshace todo el cobro; se registra el intento con su resultado.
   Un fallo nunca produce REC ni MOV.

La base exige: un cobro por ejecución (índice único), el origen AUTO_DEBIT solo con
el ejecutor técnico y canal `AUTO_DEBIT` (y solo así), mandato vivo y vigente,
ejecución abierta, sin aprobación ni reserva, y cada salida de un estado abierto
con exactamente un intento más.

## 6. Reintentos y fondos insuficientes

`nextExecutionStatus`: `SUCCEEDED` y `NOTHING_DUE` terminan; `MANDATE_INACTIVE`,
`MANDATE_EXPIRED` y `LOAN_NOT_PAYABLE` cancelan; `LIMIT_EXCEEDED`,
`ARREARS_EXCLUDED` y `PRODUCT_DISABLED` fallan; lo transitorio (fondos, cuenta
restringida, licencia, autorización, contabilidad, técnico) se reintenta tras el
intervalo hasta `max_attempts` y después falla. Los reintentos pertenecen a la
misma obligación; no hay cargos, comisiones ni intereses nuevos por fallar.

## 7. Reversos

La anulación canónica del cobro (2F, `postPaymentVoid`) revierte préstamo,
contabilidad y cuenta en su transacción y marca la ejecución `REVERSED`
(`SUCCEEDED → REVERSED`, única transición desde éxito). El original se conserva;
no hay doble reverso y una ejecución revertida **no** se vuelve a cobrar sola:
planificar otra vez esa obligación choca con la unicidad `(mandato, vencimiento)`.

## 8. Ejecutor técnico

Usuario global fijo `a1710000-0000-4000-8000-000000000171`
(`account_autodebit_executor_171()`), inactivo y con un hash que ninguna contraseña
satisface: no inicia sesión. Las claves foráneas de auditoría y pagos exigen que el
actor sea miembro de la empresa, así que el runner le crea por empresa una
membresía **inactiva** con un rol de sistema `SYSTEM_AUTODEBIT` sin permisos
(`shared/system-actors.ts`). No cuenta en el cupo de usuarios (solo activos), no
aparece en Usuarios ni en Roles y su rol no es asignable. La autorización para
cobrar no viene de esa membresía: el servicio la construye para una sola operación
(`payments.create`) y la base exige que el origen automático sea siempre el
ejecutor (y viceversa). No suplanta a ninguna persona.

## 9. API

| Ruta | Permiso |
|---|---|
| `GET /accounts/autodebit/settings` | `accounts.view` |
| `PUT /accounts/autodebit/settings` | `accounts.autodebit.configure` |
| `GET /accounts/autodebit/context?loanId=` | `.manage` o `.approve` |
| `GET /accounts/autodebit/mandates` (`status`, `loanId`, `accountId`) | `accounts.view` |
| `POST /accounts/autodebit/mandates` | `accounts.autodebit.manage` |
| `GET /accounts/autodebit/mandates/:id` (historia y ejecuciones) | `accounts.view` |
| `POST …/:id/approve`, `…/reject` | `accounts.autodebit.approve` |
| `POST …/:id/suspend`, `…/revoke` | `accounts.autodebit.manage` |
| `POST …/:id/reactivate` | `.approve` (o `.manage` sin aprobación exigida) |
| `GET /accounts/autodebit/executions` (`view` FAILED/OPEN/ALL, `mandateId`) | `accounts.view` |

Con cartera asignada, listados y detalle solo muestran préstamos asignados a quien
consulta (fuera de alcance: 404). Ninguna ruta cobra: el cobro lo hace el worker.

## 10. Interfaz, comprobantes y reportes

- Ficha del préstamo: sección «Débitos automáticos» (opcional: sin mandatos solo
  aparece si la empresa los usa): elegibilidad con motivos, registro de la
  autorización presencial (cuenta, límite, vigencia, constancia, confirmaciones,
  resumen), estados y acciones según capacidades del servidor, detalle con cuotas
  («Pagada automáticamente», «Pendiente de débito», «Reintento programado», «No
  debitada» con su motivo, «Ya estaba pagada») e historial.
- Detalle de cuenta: mandatos que usan la cuenta. `/cuentas`: «Débitos automáticos
  por aprobar», «Cuotas con débito automático» (no debitadas/próximas) y
  configuración de la empresa. Producto: «Permitir débitos automáticos de cuotas».
- Pagos: método «Débito a cuenta del cliente» con marca «Automático».
- REC: «Cuenta debitada» con «Origen: Débito automático» y la autorización del
  titular; MOV: `origin` y `mandate` en el snapshot. Estado de cuenta: «Débito
  automático de cuota». Auditoría: `ACCOUNT_AUTODEBIT_*` traducidas. Documentos
  históricos sin cambios (campos nuevos solo en los nuevos).

## 11. Componentes protegidos modificados (alcance autorizado)

Código: `payments/payment-due-context.service.ts` (extracción de
`computePaymentDueContext`, mismo cuerpo), `payments/payment-registration.service.ts`
(fuente de fondos `automatic`: canal `AUTO_DEBIT` del débito a cuenta; referencia del
mandato en el REC), `receipts/receipt-document.ts` (filas «Origen» y «Autorización
del titular»), `accounts/account-loan-payment.service.ts` (2F: ejecución con origen
automático y marca `REVERSED` de la ejecución en la anulación). Base, solo en la
migración nueva 171 (SQL ≤ 170 intacto):

| Componente | Cambio |
|---|---|
| `payments_payment_channel_valid_048` | + `AUTO_DEBIT` |
| `payments_account_debit_170` | el débito a cuenta admite canal `AUTO_DEBIT`; `AUTO_DEBIT` exige débito a cuenta |
| `customer_account_loan_payments_authorization_method_check` | + `STANDING_MANDATE` ⇔ origen `AUTO_DEBIT` |
| `customer_account_loan_payment_guard_170` | rama del origen automático (ejecutor, mandato, ejecución abierta, cuenta operable) |
| `account_product_versions` | + `loan_autodebit_enabled` (exige `loan_payments_enabled`) |

No cambian amortización, interés, mora, imputación, abonos a capital, cobros
manuales, cobro en efectivo, desembolsos, cierres ni Caja. Préstamos, cuotas, pagos
y allocations siguen sin referencias a cuentas ni mandatos.

Fuera del Financial Core: `users.repository.ts`/`users.service.ts` y
`roles.service.ts` ocultan al ejecutor y su rol de sistema.

## 12. Riesgos y límites

- Sin calendario de feriados: solo fines de semana (`NEXT_BUSINESS_DAY`).
- La ventana y el intervalo los cumple un lazo de 5 min: un intento puede ocurrir
  hasta ~5 min después de su hora.
- `SET CONSTRAINTS ALL DEFERRED` tras un fallo restaura el diferimiento de las
  guardas de completitud; también difiere hasta el COMMIT otras restricciones
  diferibles de la transacción (se comprueban igual).
- La firma del titular es documental (formulario); no hay firma digital.
- Validación integral 2H (2026-10-22), hallazgo 2H-01: si el débito automático cobra
  la cuota mientras un cajero registra el pago manual de esa misma cuota con la cuenta,
  el pago manual se aplica como adelanto de la siguiente (el cobro no sabe qué cuota
  tenía el cajero en pantalla). Ninguna cuota se cobra dos veces y la anulación canónica
  lo revierte. **Resuelto en el cierre 2H** (intención confirmada, 409 sin escribir):
  [informe 2H §15](CUSTOMER_ACCOUNTS_INTEGRATION_VALIDATION_PHASE_2H.md#15-cierre-de-2h-01-y-2h-02-2026-10-22).
- Hallazgo 2H-03 (sin alertas operativas de débitos fallidos o con reintentos agotados):
  **resuelto en el cierre 2H-03** con la migración 172 — alertas por ejecución, bandeja
  «Alertas» en `/cuentas`, avisos internos y margen de atraso configurable
  (`overdueAlertMinutes`, por defecto 60). Las alertas no cobran ni reintentan; los
  límites de reintentos no cambian. Detectar un worker detenido exige que el proceso siga
  vivo (lo observa el monitor de alertas); la caída del proceso entero necesita vigilancia
  externa. [Informe 2H §16](CUSTOMER_ACCOUNTS_INTEGRATION_VALIDATION_PHASE_2H.md#16-cierre-de-2h-03-alertas-operativas-de-débitos-automáticos-2026-10-22).
- Llave comercial AlgoBack, autorización regulatoria real y validación productiva
  pendientes: **NO READY FOR PRODUCTION**.
