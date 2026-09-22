# Caja y conciliación

## Diagnóstico previo

Antes de las migraciones `048` y `049`, los pagos ya conservaban importe,
estado, método, recibo, registrador, cobrador, fecha operativa e idempotencia.
Las sucursales también eran relacionales. No existían cajas, jornadas,
declaraciones, diferencias ni cierres reproducibles.

| Área auditada | Estado previo | Decisión aplicada |
|---|---|---|
| Método de pago | Parcial | Catálogo configurable por tenant, sin cambiar el enum compatible |
| Canal y referencia | Parcial | Canal explícito y reglas por método |
| Usuario que cobró/registró | Actual | Se reutilizan `collected_by` y `recorded_by` |
| Sucursal de cobro | Actual | Se reutiliza `collection_branch_id` |
| Caja física/virtual | Ausente | `cash_registers` |
| Jornada | Ausente | `cash_sessions` |
| Fondo y movimientos | Ausente | `cash_movements`; nunca se convierten en pagos |
| Declaración y cierre | Ausente | Snapshot versionado de cierre y líneas por método |
| Conciliación | Ausente | Diferencias explícitas y resolución autorizada |
| Pago tardío/reverso | Parcial | Ajuste posterior idempotente sin reescribir cierre |
| Pagos heredados | Sin jornada | Se conservan como `LEGACY_UNLINKED`; no se inventan sesiones |

## Modelo

- `cash_settings`: política por tenant.
- `tenant_payment_methods`: referencia, evidencia, efectivo físico,
  conciliación bancaria y confirmación diferida.
- `cash_registers`: punto físico o virtual, tenant+sucursal+moneda.
- `cash_sessions`: jornada con fecha operativa, responsable y estado.
- `cash_movements`: fondos adicionales, retiros, gastos, depósitos y ajustes
  formales; un movimiento publicado se revierte, no se borra.
- `cash_session_closures`: revisión inmutable y versionada.
- `cash_session_closure_lines`: esperado, declarado y diferencia por método.
- `cash_reconciliation_differences`: faltante, sobrante, evidencia o depósito
  pendiente, con resolución.
- `cash_post_closure_adjustments`: pagos tardíos y reversiones posteriores.
- `cash_evidence_documents`: metadatos tenant+sucursal para archivos privados
  analizados, asociados a pago, jornada, método y finalidad.
- `cash_register_assignments`: asigna un cajero a su propia caja por
  sucursal. Un registro activo por caja y uno por cajero+moneda a la vez;
  deshabilitar conserva el historial y nunca borra la fila.

Todas las tablas financieras usan `numeric(18,2)`, claves compuestas por tenant
y sucursal, RLS forzado, timestamps técnicos UTC y fecha operativa de la
empresa. `cash_sessions` conserva además `session_code`, un identificador
legible y único por tenant que trazabiliza cada jornada por caja y cajero.

## Flujo y estados

```text
OPEN/REOPENED
  -> SUBMITTED
  -> UNDER_REVIEW
  -> APPROVED o REJECTED
  -> CLOSED
```

- Abrir exige caja activa, sucursal autorizada, moneda compatible, fondo
  válido e idempotencia.
- Operar calcula desde pagos `CONFIRMED`; `VOIDED` no cuenta.
- Declarar separa efectivo, transferencias, depósitos, tarjetas, cheques y
  otros métodos.
- Revisar y aprobar el propio cierre está bloqueado salvo la política especial
  del owner.
- Diferencias requieren explicación; aprobarlas como excepción necesita
  permiso específico.
- Reabrir exige motivo y conserva cierres anteriores.

## Roles

- Owner: puede registrar pagos directos como `DIRECT_OWNER`; no tiene que
  abrirse ni aprobarse una jornada. Su operación aparece en el resumen diario.
- Administrador: solo opera directo con `cash.reconciliation.bypass`, permiso
  que permanece controlado por el owner.
- Cajero, empleado o cobrador: usa jornada cuando la política tenant la exige.
- Revisor/aprobador: permisos separados; no obtiene permisos financieros
  adicionales por revisar caja.

Permisos:

```text
cash.view
cash.registers.manage
cash.cashiers.manage
cash.sessions.open
cash.sessions.fund
cash.sessions.operate
cash.sessions.review
cash.sessions.approve
cash.sessions.reopen
cash.movements.create
cash.movements.reverse
cash.reports.view
cash.reconciliation.bypass
cash.reconciliation.approve-exception
```

## Cajero y oficial de caja

`CASHIER` y `CASH_OFFICER` son perfiles funcionales propios, sembrados como
roles de sistema por tenant (código `DEFAULT_TENANT_ROLES` en
`permissions.ts`, respaldado para tenants existentes en el upgrade `052`).

- `cash_register_assignments` es la fuente de verdad de "el cajero es dueño de
  su propia caja". Mientras una caja tenga una asignación activa, abrir su
  jornada exige el permiso `cash.sessions.fund` (u owner): el cajero asignado
  no puede autofinanciarse. El backend fija `responsibleUserId` al cajero
  habilitado; cualquier otro valor enviado se rechaza
  (`CASH_RESPONSIBLE_MUST_MATCH_ASSIGNMENT`).
- Un movimiento `ADDITIONAL_FUND` (fondo adicional durante la jornada) exige
  el mismo permiso `cash.sessions.fund`: el oficial entrega el efectivo, el
  cajero solo lo recibe y opera.
- El oficial de caja solo ve, habilita, fondea y cuadra cajeros de las
  sucursales que tiene autorizadas (`assertAuthorizedBranch` más
  `branch_scope_allows_043` en PostgreSQL). Operar otra sucursal exige el
  permiso administrativo `branches.view-all`, igual que el resto de la
  plataforma; no existe una ruta alterna para saltarse esa validación.
- Habilitar, deshabilitar y reasignar un cajero queda auditado
  (`CASH_CASHIER_ASSIGNED`, `CASH_CASHIER_ENABLED`, `CASH_CASHIER_DISABLED`) y
  nunca borra la fila: deshabilitar exige motivo y conserva
  `disabled_by`/`disabled_at`/`disabled_reason`.
- Registros `GET /api/cash/cashiers`, `POST /api/cash/cashiers` y
  `POST /api/cash/cashiers/:assignmentId/status` (permiso
  `cash.cashiers.manage`) exponen el censo de cajeros por sucursal con su
  última jornada, para la vista consolidada del oficial. La vista individual
  de cada cajero reutiliza el filtrado existente de `GET /api/cash/sessions`
  y `GET /api/cash/sessions/:id` por responsable.

### Perfil operativo vs. permisos (RBAC)

Son conceptos deliberadamente separados. Los permisos (rol, RBAC) determinan
qué endpoints puede llamar un usuario; el perfil operativo de cajero
determina si opera una caja propia, y se resuelve exclusivamente por la fila
activa y vigente en `cash_register_assignments` — nunca por el código del
rol, por los permisos asignados ni por pertenecer a un grupo. Esto permite
perfiles mixtos (cajero + cobrador, oficial con otras funciones, usuario con
`cash.view` que nunca es cajero) sin ninguna lógica especial.

Desde el upgrade `055`, la asignación es el perfil operativo completo:

```text
tenant_id, cashier_user_id      quién
branch_id, vault_id             sucursal y bóveda a la que queda ligado
cash_register_id                caja propia
status                          ACTIVE/INACTIVE, auditado
effective_from/effective_until  ventana de vigencia adicional al estado
assigned_by/assigned_at         quién y cuándo lo habilitó
```

- `vault_id` se resuelve (o crea vacía) por sucursal+moneda con el mismo
  patrón "obtener o crear" que usan fondeo y apertura de custodia
  (`ensureVault`), así que un cajero puede habilitarse aunque la bóveda de su
  sucursal nunca se haya fondeado todavía. El oficial solo ve y opera
  cajeros cuya bóveda/sucursal coincide con la suya (implícito: `vault_id`
  deriva 1:1 de `branch_id`+`currency`, y ambos ya están bajo RLS de
  sucursal).
- `effective_from`/`effective_until` es una ventana de elegibilidad además
  del estado: una asignación `ACTIVE` programada a futuro, o cuya vigencia ya
  venció, no hace elegible al cajero hoy (`assignedCashierForRegister` exige
  `status='ACTIVE'` y la fecha operativa dentro de la ventana). Vencer la
  ventana no cambia el estado por sí solo; sigue siendo un cambio explícito y
  auditado (`cash.cashiers.manage`), igual que deshabilitar.
- Desactivar, trasladar (deshabilitar+reasignar) o cambiar el prefijo de
  secuencia de un cajero exige que no tenga jornada abierta o pendiente de
  cuadre, entregas de fondo sin confirmar (`cash_fund_deliveries`
  `PENDING_CONFIRMATION`) ni diferencias de cierre sin resolver
  (`cash_reconciliation_differences` `PENDING`). Primero debe completarse su
  cierre operativo (`CASH_CASHIER_ASSIGNMENT_HAS_ACTIVE_SESSION`,
  `..._HAS_PENDING_DELIVERY`, `..._HAS_UNRESOLVED_DIFFERENCE`).
- La lista de candidatos elegibles para recibir fondos, abrir sesión, aparecer
  en el censo operativo o participar en cuadres es siempre
  `cash_register_assignments` filtrado por vigencia — nunca una lista de
  usuarios con determinado permiso o rol.

## Bóveda de sucursal, custodia del oficial y denominaciones

Modelo append-only agregado en las migraciones `053` y `054`. Ninguna tabla
guarda un saldo mutable: la bóveda, la custodia del oficial y el inventario de
denominaciones por caja se calculan siempre por `SUM` sobre el libro
correspondiente, igual que `cash_movements`.

### Bóveda (`cash_branch_vaults` + `cash_vault_movements`)

- Una bóveda por sucursal+moneda, independiente entre sucursales.
- `cash_vault_movements` registra `FUND`/`WITHDRAW` (owner o
  `cash.vault.manage`) y `RETURN_FROM_CUSTODY` (automático al cerrar una
  custodia). El saldo es la suma de esos movimientos.

### Política de custodia (`cash_custody_policy_versions`)

- Porcentaje del saldo de bóveda que queda bajo custodia del oficial al abrir
  su turno (por defecto 60%). Cada cambio crea una fila nueva versionada con
  motivo y autor; nunca se actualiza una versión existente. Se siembra una
  versión inicial por tenant (trigger de creación de organización) y se
  respaldó para tenants existentes en el upgrade `053`.
- Solo `cash.vault.manage` (u owner) puede cambiar la política.

### Custodia del oficial (`cash_officer_custodies` + `cash_officer_custody_closures`)

- Al abrir su custodia (`cash.custody.open`), el oficial recibe
  `vaultBalance × política vigente` como `allocatedAmount`. Una custodia activa
  por oficial+sucursal+moneda a la vez.
- Fondo bajo custodia del oficial = efectivo restante + fondos entregados a
  cajeros (confirmados o pendientes de confirmar) + movimientos pendientes
  justificados. Se expone en
  `GET /api/cash/custodies/:id` como `available.remainingCash`, junto con el
  desglose (`deliveredOrPending`, `pendingConfirmation`, `returnedByCashiers`).
- Estados: `OPEN/REOPENED -> SUBMITTED -> UNDER_REVIEW -> APPROVED/REJECTED ->
  CLOSED`, igual que una jornada de caja. Revisar/aprobar el propio cierre está
  bloqueado salvo la política especial del owner.
- Cerrar (`cash.custody.approve` o cierre directo del owner) exige que no
  existan jornadas de cajero abiertas ni entregas `PENDING_CONFIRMATION` en la
  sucursal (`CASH_CUSTODY_CASHIERS_PENDING`,
  `CASH_CUSTODY_DELIVERIES_PENDING`); el remanente vuelve a la bóveda como
  `RETURN_FROM_CUSTODY`. El cierre queda firmado como evidencia de auditoría
  inmutable (snapshot + líneas de denominación si se declararon).
- Reabrir (`cash.custody.reopen`) exige motivo y conserva el cierre anterior.

### Condición de cajero (independiente del rol)

Ser cajero no depende de tener el rol `CASHIER`: cualquier usuario con una fila
activa en `cash_register_assignments` para una caja es cajero de esa caja
(perfiles mixtos soportados). `GET /api/cash/cashiers/me/profile` expone
`isCashier`, las asignaciones activas y el prefijo/siguiente número de su
secuencia propia; nunca se infiere `isCashier` a partir del rol.

### Entrega de fondo con doble confirmación (`cash_fund_deliveries` + líneas)

- El oficial (`cash.sessions.fund`) registra una entrega con desglose de
  denominaciones (`OPENING` crea la jornada en estado `PENDING_FUNDING` si no
  existe; `ADDITIONAL` exige jornada ya abierta). La suma de las denominaciones
  debe coincidir exactamente con el monto y descuenta el disponible de la
  custodia (`CASH_CUSTODY_INSUFFICIENT_FUNDS` si no alcanza).
- El cajero cuenta físicamente y confirma con su propio desglose
  (`POST /api/cash/fund-deliveries/:id/confirm`). Si el monto o cualquier
  denominación no coincide exactamente, la entrega queda `REJECTED` de forma
  automática (nunca se edita) y la caja permanece sin operar hasta que el
  oficial registre una entrega nueva. Solo si coincide exactamente la entrega
  pasa a `CONFIRMED`, se acredita el inventario de denominaciones de la caja y,
  si era `OPENING`, la jornada pasa a `OPEN` con su `session_code` propio.
- Una devolución del cajero al oficial (`POST /api/cash/fund-deliveries/return`)
  usa el mismo circuito de doble confirmación en sentido inverso
  (`CASHIER_TO_OFFICER`) y valida que la denominación devuelta no exceda el
  inventario esperado de la caja.
- Solo puede existir una entrega `PENDING_CONFIRMATION` a la vez por jornada
  (`CASH_DELIVERY_ALREADY_PENDING`). Quien la registró puede cancelarla
  mientras siga pendiente.

### Denominaciones (`currency_denominations`, libros de movimiento)

- `currency_denominations` es catálogo por tenant y moneda (billetes y
  monedas), sembrado para DOP y USD en el upgrade `053`.
- `payment_denomination_lines` registra el desglose de efectivo recibido y
  vuelto en un pago en efectivo. `cash_movement_denomination_lines` hace lo
  mismo para movimientos de caja en efectivo. `cash_denomination_movements` es
  el libro de inventario por caja (entradas de entregas/pagos, salidas de
  vueltos/devoluciones); nunca se resta directamente, todo es una fila nueva.
- El cierre de una caja con cajero asignado exige declarar el efectivo por
  denominación (`CASH_DENOMINATION_REQUIRED`); la suma debe coincidir con el
  método Efectivo declarado (`CASH_DENOMINATION_SUM_MISMATCH`) y se guarda
  esperado/declarado/diferencia por denominación en
  `cash_session_closure_denomination_lines`. La bóveda y la custodia del
  oficial registran el total exacto en dinero pero no exigen desglose por
  denominación: el fondeo/retiro de bóveda es una suma en efectivo que aún no
  se cuenta billete a billete, y forzar ese detalle produciría diferencias
  falsas contra un monto que nunca se contó así.

### Secuencia propia del cajero (`cash_cashier_sequences`)

- Cada cajero tiene su propio prefijo (por defecto `CAJ-{iniciales}`,
  configurable por el oficial) y contador incremental, protegido con bloqueo
  de fila para no duplicarse aunque dos entregas se confirmen a la vez. El
  `session_code` de cada jornada usa esa secuencia, no un correlativo global.

### Permisos nuevos

```text
cash.vault.manage
cash.custody.open
cash.custody.review
cash.custody.approve
cash.custody.reopen
cash.officers.manage
cash.dualprofile.override
cash.limits.manage
cash.limits.approve-exception
```

`CASH_OFFICER` recibe `cash.custody.open` por defecto (sembrado en el upgrade
`053`, incluido el respaldo para tenants existentes). El resto de permisos de
bóveda quedan fuera del perfil por defecto y requieren asignación explícita
por el owner, igual que el resto de permisos administrativos de caja.
`cash.officers.manage` y `cash.dualprofile.override` son sensibles
(`OWNER_ONLY_GRANT_PERMISSIONS`): solo el owner puede otorgarlos a un rol.

## Tipo operativo del usuario (upgrade `056`)

El "tipo operativo" (`memberships.operational_type`: `GENERAL` | `CASHIER` |
`CASH_OFFICER`) es un atributo explícito y administrable, deliberadamente
distinto del perfil operativo de cajero descrito arriba (que ya era
independiente del rol desde el upgrade `055`). La diferencia es de alcance:

- El perfil operativo de cajero (`cash_register_assignments`) ya determinaba
  si un usuario opera una caja propia, sin depender del rol.
- `operational_type` va un paso más allá: es la etiqueta única, visible en el
  censo de usuarios (`GET /api/users`, columna `operationalType`), que indica
  si el usuario participa en Caja como Cajero, como Oficial de caja, o como
  usuario General — y **nunca se deduce** de permisos ni de nombres de rol.
  Un usuario `GENERAL` puede tener permisos administrativos de Caja
  (`cash.view`, incluso `cash.officers.manage` para gestionar asignaciones de
  otros) sin por eso convertirse en candidato operativo a recibir fondos,
  abrir custodia o aparecer en reportes de cajero/oficial: solo la fila activa
  y vigente en `cash_register_assignments`/`cash_officer_assignments` decide
  eso, exactamente igual que antes.
- El backend sincroniza `operational_type` automáticamente cuando se
  habilita/deshabilita una asignación de cajero u oficial
  (`setMembershipOperationalType` en `cash-cashiers.service.ts` /
  `cash-officers.service.ts`), pero el campo en sí vive en `memberships`, no
  se infiere en tiempo de lectura — así que un cliente nunca puede alterarlo
  directamente ni queda desincronizado por un cambio de rol o de permisos.

### Oficial de caja como asignación operativa propia (`cash_officer_assignments`)

Antes del upgrade `056`, "ser oficial" dependía solo del permiso
`cash.custody.open`: cualquier usuario con ese permiso en la sucursal podía
abrir custodia en cualquier bóveda de esa sucursal. Desde `056` existe
`cash_officer_assignments`, con la misma forma que
`cash_register_assignments` (branch/vault, status ACTIVE/INACTIVE,
effective_from/effective_until, assigned_by/disabled_by, motivo, auditoría) y
el mismo endpoint de censo:

```text
GET  /api/cash/officers                    (cash.view)
POST /api/cash/officers                    (cash.officers.manage)
POST /api/cash/officers/:id/status         (cash.officers.manage)
GET  /api/cash/officers/:userId/profile    (cash.officers.manage u cash.vault.manage)
```

`POST /api/cash/custodies` (`openCustody`) ahora exige, además del permiso
`cash.custody.open`, que el usuario tenga una fila activa y vigente en
`cash_officer_assignments` para esa bóveda exacta
(`CASH_OFFICER_VAULT_ASSIGNMENT_REQUIRED` si no la tiene); el owner sigue sin
necesitar asignación, igual que en el resto del módulo. Como toda entrega de
fondos exige una custodia propia abierta (`activeCustodyForOfficer`), esta
única validación en la apertura de custodia basta para que todo el circuito
de entregas quede acotado a la sucursal/bóveda asignada del oficial, sin
depender de filtros de Angular.

Retirar/deshabilitar a un oficial exige que no tenga custodia sin cerrar
(cualquier estado salvo `CLOSED`/`CANCELLED`), entregas
`PENDING_CONFIRMATION` propias, ni diferencias de cuadre `PENDING`
(`CASH_OFFICER_ASSIGNMENT_HAS_PENDING_CUSTODY`, `..._HAS_PENDING_DELIVERY`,
`..._HAS_UNRESOLVED_DIFFERENCE`) — igual patrón que retirar a un cajero.

### Separación de funciones: un usuario no puede ser Cajero y Oficial a la vez

`prevent_dual_cash_profile_056` es un trigger PL/pgSQL en ambas tablas
(`cash_register_assignments` y `cash_officer_assignments`) que bloquea con
`CASH_DUAL_PROFILE_DENIED` (mapeado a HTTP 409 en `error.middleware.ts`)
insertar o activar una asignación de un tipo si el mismo usuario ya tiene una
asignación activa del otro tipo — evita autoentrega, autorrecepción y
autocuadre. Es una restricción de base de datos, no solo de aplicación: no
puede evadirse aunque se llame directo al repositorio.

La única salida es la columna `dual_profile_exception` (booleana, en ambas
tablas), que el trigger respeta como excepción explícita. Activarla desde
`POST /api/cash/cashiers` o `POST /api/cash/officers`
(`dualProfileException: true` en el cuerpo) exige el permiso sensible
`cash.dualprofile.override`; el owner nunca la activa implícitamente por
default, debe pasarla de forma explícita igual que cualquier otro caller.

### Secuencias de ingresos y egresos separadas (`cash_cashier_sequences`)

Antes del upgrade `056`, `cash_cashier_sequences` tenía un único contador. La
tabla ahora separa dos secuencias independientes y con su propio prefijo,
cada una protegida con el mismo patrón de bloqueo por fila que antes
(`INSERT ... ON CONFLICT DO UPDATE ... RETURNING`, sin lecturas intermedias):

```text
prefix_income, next_income_value   pagos, fondos recibidos, reintegros recibidos
prefix_egress, next_egress_value   entregas de efectivo, devoluciones, retiros autorizados
```

`nextCashierSequence`/`setCashierSequencePrefix` (`cash-denomination.repository.ts`)
exigen `kind: 'INCOME' | 'EGRESS'`. El backend decide el `kind` según el
evento, nunca Angular: apertura de jornada, entrega `OFFICER_TO_CASHIER` y
pagos en efectivo confirmados usan `INCOME`; entregas `CASHIER_TO_OFFICER`
(devoluciones) y movimientos de caja `OUTFLOW` usan `EGRESS`. El número
asignado queda estampado en `cash_movements.sequence_code`,
`cash_fund_deliveries.sequence_code` y `payments.cash_sequence_code` — se
conserva en el historial aunque el usuario deje de ser cajero después.
Configurar el prefijo sigue exigiendo `cash.cashiers.manage`.

## Límites operativos configurables (upgrade `057`)

Los topes de Caja son políticas empresariales versionadas
(`cash_limit_policies`), no constantes de código. Cada política combina:

```text
scope_type        TENANT | BRANCH | VAULT | OFFICER | CASHIER
branch_id/vault_id/subject_user_id   según el alcance (CHECK de forma)
currency          un tope por moneda, nunca compartido entre monedas
operation_type    ANY | PAYMENT | CASH_INFLOW | CASH_OUTFLOW |
                  FUND_DELIVERY | FUND_RETURN | VAULT_FUND |
                  VAULT_WITHDRAWAL | CUSTODY_OPEN
max_single_amount por operación individual
max_daily_total   total del día
max_custody_cash  efectivo máximo bajo custodia
effective_from/effective_until, status, version, previous_version_id
```

Cambiar un tope nunca edita la versión vigente: la retira (INACTIVE, con autor,
momento y motivo) y crea la siguiente encadenada por `previous_version_id`, así
que el historial completo explica qué límite regía en cada fecha. Un índice
único parcial por alcance impide dos políticas activas para la misma
combinación.

### Resolución: gana el más restrictivo, no el más específico

`cash_effective_limit_057(...)` acumula **todos** los alcances que apliquen y
devuelve el menor, junto con la política responsable. Un tope de cajero más
permisivo no puede anular el de la empresa; uno más estricto sí baja el límite
efectivo. Sin ninguna política configurada la función no devuelve filas y la
operación no tiene tope: el comportamiento previo a esta migración se conserva
intacto.

`cash_daily_operation_total_057(...)` deriva el consumo del día de los libros
reales (`payments`, `cash_movements`, `cash_fund_deliveries`,
`cash_vault_movements`, `cash_officer_custodies`), nunca de un contador mutable.
Lo reversado, anulado o rechazado no consume cupo.

### Exceder un tope nunca se aprueba solo

`assertWithinLimits` corre dentro de la misma transacción financiera que la
operación (movimiento de caja, entrega, devolución, fondeo o retiro de bóveda,
apertura de custodia y cobro en efectivo). Si el monto supera un tope y no
llega una excepción autorizada, la transacción aborta con
`CASH_LIMIT_EXCEEDED` y un `details` que informa **límite configurado, monto
solicitado y diferencia**. Todas las comparaciones se hacen en unidades mínimas
(BigInt): ningún tope ni diferencia pasa por punto flotante.

La solicitud (`cash_limit_exception_requests`) recalcula esos tres importes
contra la política vigente — nunca acepta los que envía Angular — y un CHECK
exige `difference_amount = requested_amount - limit_amount` y
`requested_amount > limit_amount`.

Aprobar o rechazar exige:

- un usuario **distinto** del solicitante y del responsable de la operación;
- motivo de al menos 5 caracteres;
- reautenticación (`reauthenticateForSensitiveAction`, la misma verificación de
  contraseña y TOTP fresco que usa MFA para sus acciones sensibles), sellada en
  `reauthenticated_at`;
- auditoría (`CASH_LIMIT_EXCEPTION_REQUESTED/APPROVED/REJECTED/CONSUMED`).

La prohibición de autoaprobación es una restricción de base de datos
(`cash_limit_exception_no_self_approval_057`), no solo del servicio: aunque se
llamara directo al repositorio, PostgreSQL rechaza la fila.

Una excepción aprobada autoriza **una sola** operación: se consume en la misma
transacción que crea el hecho económico, con
`UPDATE ... WHERE status = 'APPROVED'` más el índice único
`cash_limit_exception_one_consumption_057`, de modo que dos operaciones
concurrentes nunca reutilizan la misma autorización. Un trigger
(`cash_limit_exception_guard_057`) bloquea reescribir los importes o la
política de una solicitud y las transiciones de estado inválidas.

### Frontend

Angular solo muestra: el panel de límites vigentes con su historial, las
solicitudes con sus tres importes, y los diálogos de solicitud y de
aprobación/rechazo con motivo y reautenticación. No calcula si un límite se
excedió — lee el `details` del 409 del backend — ni convierte los topes a
`number` salvo para formatear. Los permisos `cash.limits.manage` y
`cash.limits.approve-exception` son sensibles y solo el propietario puede
otorgarlos.

## Administración del perfil y los roles (upgrade `058`)

Seguridad → Usuarios → Editar usuario reúne, en dos secciones deliberadamente
separadas, las dos decisiones que antes se confundían:

1. **Perfil operativo** (`memberships.operational_type`): General, Cajero u
   Oficial de caja. Define **cómo participa** el usuario en Caja.
2. **Roles y permisos** (`membership_roles`): definen **qué acciones** está
   autorizado a realizar.

Ninguna de las dos deduce la otra. Asignar el rol llamado "Cajero" no crea una
asignación operativa; tener permisos de Caja no convierte a nadie en cajero; y
seleccionar el perfil Cajero no otorga ni un permiso.

### Varios roles por usuario

`membership_roles` hace la relación muchos-a-muchos. `memberships.role_id` se
conserva como **rol principal** —es el que identifica la sesión y el que ya
usaban la jerarquía de asignación y el resto del código—, marcado con
`is_primary` y sincronizado por el trigger `sync_primary_membership_role_058`,
de modo que ninguna ruta antigua deje la tabla puente incoherente.

Los permisos efectivos son la unión de todos los roles, resuelta en PostgreSQL
por `membership_effective_permissions_058(tenant, membership)` y consumida por
`auth.middleware.ts`. Así funcionan Cajero + Servicio al cliente, Cajero +
Cobrador, Oficial de caja + Supervisor o Administrador + Auditor sin lógica
especial. Cada rol adicional se valida igual que el principal: existe, no es el
rol de propietario y no escala permisos por encima de quien lo asigna
(`ROLE_ESCALATION`).

El respaldo de la migración deja a cada membresía existente con su rol actual
como principal: nadie pierde permisos al actualizar.

### Perfil operativo desde la edición del usuario

Al elegir **Cajero** el formulario muestra sucursal, bóveda, caja asignada,
secuencia de ingresos, secuencia de egresos, estado en Caja y vigencia. Las
secuencias se muestran pero **nunca se calculan en Angular**: las genera y
confirma el backend (`nextCashierSequence`), y son independientes entre
ingresos y egresos. Al elegir **Oficial de caja** muestra sucursal, bóveda
administrada y estado. **General** no mantiene asignación activa alguna.

Los cambios de perfil se delegan a los endpoints de Caja
(`POST /api/cash/cashiers`, `POST /api/cash/officers` y sus `/status`), que son
la única autoridad: validan sucursal, bóveda, vigencia, exclusión entre Cajero
y Oficial y el estado operativo pendiente. Retirar un perfil no borra nada:
deshabilita la asignación conservando historial, fechas, sucursal, bóveda, caja
y secuencias, y queda auditado. Si hay jornada abierta, entregas sin confirmar,
custodia sin cerrar o diferencias sin resolver, el backend bloquea el retiro y
el motivo exacto se muestra en la pantalla.

### Censo de usuarios

`GET /api/users` expone por separado `operationalType`, `roles[]` (con su rol
principal marcado), `effectivePermissions`, la sucursal operativa y el estado
en Caja del usuario, resueltos por asignación y nunca por rol. La tabla de
Seguridad → Usuarios muestra esas cuatro columnas de forma independiente.

## La moneda vive en la sucursal (upgrade `059`)

`branches.currency` es ahora la fuente de verdad: una sucursal opera en una
moneda y sus cajas y su bóveda la heredan. Nadie la elige suelta al asignar un
usuario. Dos triggers de PostgreSQL lo garantizan: uno hereda la moneda de la
empresa cuando se crea una sucursal sin indicarla, y otro rechaza
(`CASH_BRANCH_CURRENCY_MISMATCH`) cualquier caja o bóveda cuya moneda no
coincida con la de su sucursal.

`POST /api/cash/officers` sigue aceptando `currency` por compatibilidad, pero
usa siempre la de la sucursal y rechaza un valor distinto. El formulario de
asignación la muestra en solo lectura.

### Mover a un usuario de sucursal

El traslado de sucursal no depende del rol ni del tipo operativo: nunca se
bloquea por eso. Lo que sí va acorde es el perfil de Caja. Si el usuario deja
de pertenecer a la sucursal donde era cajero u oficial, `replaceAssignments`
retira esa asignación de forma auditada
(`cause: BRANCH_SCOPE_CHANGED`) dentro de la misma transacción. Ese retiro pasa
por los mismos controles de siempre: si conserva efectivo, tiene jornadas sin
cuadrar, custodia sin cerrar, entregas sin confirmar o diferencias sin
resolver, el traslado se detiene con el motivo exacto en vez de dejar dinero a
nombre de alguien que ya no opera esa caja.

## Transferencias formales de efectivo (upgrade `060`)

`cash_transfers` formaliza los traslados de efectivo bajo un mismo estado,
secuencia y auditoría. Cubre seis flujos: bóveda→oficial, oficial→cajero,
cajero→oficial, oficial→bóveda, bóveda→bóveda entre sucursales y las
extraordinarias autorizadas. No sustituye a `cash_fund_deliveries`, que sigue
siendo el circuito de fondeo del cajero con su propia doble confirmación.

Cada transferencia registra tenant, sucursal y bóveda de origen y destino,
usuario emisor y receptor, caja y sesión relacionadas, moneda, monto,
denominaciones, fecha operativa, secuencia, motivo, evidencias, estado y
auditoría completa.

### Circuito de doble control

```text
REQUESTED -> APPROVED -> DISPATCHED -> RECEIVED -> RECONCILED
     |__ REJECTED / CANCELLED            |__ REVERSED
```

1. **Solicitud**: resuelve bóvedas, valida sucursal, moneda y participantes.
   No mueve un peso.
2. **Aprobación**: obligatoria en bóveda↔oficial, bóveda↔bóveda y
   extraordinarias. La exige un usuario distinto de quien solicitó, y un CHECK
   de PostgreSQL lo garantiza además del servicio.
3. **Despacho**: quien envía declara las denominaciones exactas. El efectivo
   sale de su disponibilidad y queda **en tránsito**.
4. **Confirmación de recepción**: quien recibe cuenta y declara su propio
   desglose. Si el monto o cualquier denominación no coincide, la transferencia
   queda `REJECTED` y el efectivo sigue siendo responsabilidad de quien la
   despachó.
5. **Conciliación**: cierra la transferencia.

**El dinero no está disponible para quien recibe hasta el paso 4.** Los
movimientos de bóveda de destino y el inventario de denominaciones del cajero
receptor se escriben dentro de `receiveTransfer`, nunca al despachar.
`inTransitForReceiver` expone lo despachado y sin confirmar, que jamás cuenta
como saldo disponible.

### Garantías en PostgreSQL

- `cash_transfer_guard_060` bloquea transiciones inválidas
  (`CASH_TRANSFER_INVALID_TRANSITION`) y reescribir los hechos económicos
  (`CASH_TRANSFER_IMMUTABLE`).
- `cash_transfer_no_cashier_to_cashier_060` impide un traslado directo entre
  cajeros (`CASH_TRANSFER_CASHIER_TO_CASHIER_DENIED`) salvo que se registre
  como extraordinaria con su propia justificación.
- `cash_transfers_endpoints_valid_060` exige que cada flujo declare los
  extremos que le corresponden.
- Idempotencia por `(tenant, solicitante, clave)` y un único reverso por
  transferencia (`cash_transfers_one_reversal_060`).
- RLS de tenant y de sucursal: una transferencia es visible desde su sucursal
  de origen o la de destino, porque ambas participan.
- Bloqueo concurrente con `FOR UPDATE` en cada paso, más condiciones de estado
  en el `UPDATE`, de modo que dos operaciones simultáneas no avanzan el mismo
  paso dos veces.

### Reverso compensatorio

La transferencia original nunca se borra ni se edita: se marca `REVERSED` y se
crea una fila nueva en sentido contrario, encadenada por
`reversal_of_transfer_id`, que recorre el mismo circuito de control.

### Permisos

```text
cash.transfers.request
cash.transfers.approve
cash.transfers.view-all
cash.transfers.extraordinary
```

`cash.transfers.approve` y `cash.transfers.extraordinary` son sensibles: solo
el propietario puede otorgarlos. Quien no tiene `cash.transfers.view-all` solo
ve las transferencias en las que participa.

## Arqueos sorpresa (upgrade `061`)

`cash_audits` permite a un supervisor autorizado pedir un conteo físico de un
cajero, un oficial de caja o una bóveda **sin cerrar la jornada**. El objetivo
no lo conoce por anticipado: no hay programación previa, la hora la fija el
servidor con `CURRENT_TIMESTAMP` y el arqueo aparece en la lista del custodio
solo una vez iniciado.

### Flujo

```text
OPEN (bloqueado) -> DECLARED -> RESOLVED
        |__ CANCELLED
```

1. **Solicitud**: el supervisor elige sucursal y objetivo (caja, bóveda o
   custodio). Exige reautenticación —contraseña y TOTP fresco si tiene MFA—
   porque congela una caja en producción. El bloqueo entra en vigor al
   registrarse.
2. **Declaración**: se cuenta físicamente por moneda y denominación. El
   **esperado lo calcula el backend** desde los libros ya existentes (el
   inventario de denominaciones de la sesión, o el saldo de la bóveda), nunca
   desde un valor que el supervisor pueda escribir. La diferencia queda por
   monto y por denominación.
3. **Firma**: cada participante (supervisor, custodio, testigos) registra su
   aceptación con su nombre y la hora del servidor, una sola vez.
4. **Resolución**: aprobado, observado o escalado. Libera el bloqueo.

### Bloqueo temporal

`cash_audit_lock_active_061` es la fuente de verdad, y `assertNoOpenAudit` la
consulta en cada camino que mueve efectivo: movimientos de caja, fondeo y
retiro de bóveda, apertura de custodia, entregas de fondo y despacho de
transferencias. Mientras el arqueo esté `OPEN` o `DECLARED`, esas operaciones
responden `CASH_AUDIT_IN_PROGRESS`. La jornada **no se cierra**: solo se
congela.

Un índice único parcial por caja, por bóveda y por custodio impide dos arqueos
abiertos sobre el mismo objetivo.

### El supervisor no puede hacer cuadrar el arqueo

- `cash_audit_guard_061` rechaza modificar `declared_amount`,
  `expected_amount` o `difference_amount` una vez declarado el conteo
  (`CASH_AUDIT_COUNT_IMMUTABLE`), y bloquea transiciones inválidas.
- `cash_audit_lines_immutable_061` impide editar o borrar una línea del conteo.
- Un arqueo con diferencia distinta de cero **no puede cerrarse como aprobado**
  (`cash_audits_difference_result_061`) ni resolverse sin enrutar la diferencia
  (`cash_audits_difference_routed_061`).
- Los movimientos confirmados siguen siendo inmutables por diseño: se
  revierten, nunca se editan ni se borran.

### Las diferencias van al flujo de sobrantes y faltantes

Toda diferencia se inserta en `cash_reconciliation_differences` —el mismo flujo
que ya usaban los cierres— como `SHORTAGE` u `OVERAGE` a nombre del custodio.
El upgrade `062` convierte esa tabla en el expediente formal descrito más
abajo; `cash_reconciliation_origin_valid_061` exige que cada origen traiga la
referencia que lo hace rastreable.

### Separación de funciones y permisos

Un supervisor no puede arquearse a sí mismo
(`cash_audits_separation_of_duties_061`) ni resolver un arqueo del que sea
custodio (`CASH_AUDIT_SELF_RESOLUTION_DENIED`).

```text
cash.audits.request
cash.audits.declare
cash.audits.resolve
```

`cash.audits.request` y `cash.audits.resolve` son sensibles: solo el
propietario puede otorgarlos. Quien no supervisa arqueos solo ve aquellos en
los que fue custodio.

## Sobrantes y faltantes (upgrade `062`)

Una diferencia no es un dato suelto: es un expediente que nace con su origen,
recorre estados y termina cerrado con un registro compensatorio. El upgrade
`062` amplía `cash_reconciliation_differences` y añade tres tablas:
`cash_difference_denomination_lines` (desglose esperado contra declarado),
`cash_difference_tolerance_policies` (tolerancias configurables) y
`cash_difference_events` (bitácora inmutable del circuito).

### Los seis orígenes

| Origen | Se abre desde | Referencia obligatoria |
| --- | --- | --- |
| `CASHIER_CLOSURE` | cuadre del cajero | `closure_id` y `closure_line_id` |
| `OFFICER_CLOSURE` | cuadre de la custodia del oficial | `vault_id` |
| `VAULT_CLOSURE` | conteo físico de la bóveda | `vault_id` |
| `SURPRISE_AUDIT` | arqueo sorpresa | `audit_id` |
| `CASH_TRANSFER` | recepción que no coincide con lo despachado | `transfer_id` |
| `DENOMINATION_COUNT` | desglose que no cuadra aunque el total sí | — |

`cash_reconciliation_origin_valid_061` valida esa correspondencia con un `CASE`
por origen: una incidencia nunca queda huérfana.

`POST /api/cash/vaults/:vaultId/count` es el conteo físico de bóveda. Compara
el total declarado contra el saldo del libro (`VAULT_CLOSURE`) y, cuando el
total cuadra pero el desglose no, abre además un expediente
`DENOMINATION_COUNT`. Un billete de más compensado por otro de menos sigue
siendo un descuadre físico.

### Estados

```text
PENDING_EXPLANATION → UNDER_REVIEW → JUSTIFIED | APPROVED | REJECTED | ESCALATED
                                              → CLOSED
```

El responsable explica y clasifica; un revisor distinto decide; si el monto
supera el umbral configurado hace falta una aprobación adicional de un tercero;
solo entonces se cierra. `cash_difference_status_valid_062` conserva además los
estados heredados (`PENDING`, `RESOLVED`, `APPROVED_EXCEPTION`) para no
invalidar expedientes anteriores al flujo.

### La diferencia no desaparece

- `cash_difference_no_delete_062` impide borrar cualquier expediente.
- `cash_difference_guard_062` congela tenant, sucursal, origen, moneda, montos,
  fecha operativa y responsable (`CASH_DIFFERENCE_IMMUTABLE`), y bloquea
  reabrir lo cerrado (`CASH_DIFFERENCE_ALREADY_CLOSED`).
- `cash_difference_events_immutable_062` sella la bitácora.
- El cierre genera un movimiento de bóveda `FORMAL_ADJUSTMENT` —`OUTFLOW` para
  un faltante, `INFLOW` para un sobrante— idempotente por el identificador del
  expediente, y lo referencia en `compensation_vault_movement_id`. El
  movimiento que originó la diferencia jamás se edita.

Aprobar un cierre de jornada «como excepción» ya no marca la diferencia como
resuelta: la deja en `APPROVED` con revisor y motivo, pendiente de su cierre
formal con compensación.

### Tolerancias, aprobación adicional y reincidencias

`cash_difference_tolerance_062(tenant, sucursal, moneda, origen)` resuelve la
política vigente más específica. Define la tolerancia, el monto a partir del
cual hace falta aprobación adicional, la ventana y el umbral de reincidencia y
los códigos de cuenta contable de sobrantes y faltantes —el gancho para la
integración contable futura—. Guardar una política retira la anterior del mismo
alcance: el historial se conserva.

`cash_difference_recurrence_062` cuenta incidencias del mismo responsable
dentro de la ventana; al alcanzar el umbral, el expediente registra un evento
`ALERT_RAISED` y queda auditado.

### Separación de funciones y permisos

`cash_difference_reviewer_not_responsible_062` impide que el revisor sea el
responsable. El servicio añade que la aprobación adicional no la dé ni el
responsable ni quien revisó, y que nadie cierre su propia diferencia.

```text
cash.differences.review
cash.differences.approve
cash.differences.close
cash.differences.tolerance.manage
```

Aprobar, cerrar y configurar tolerancias son permisos sensibles: solo el
propietario puede otorgarlos. Quien no revisa diferencias solo ve aquellas de
las que es responsable.

### Reportes

`GET /api/cash/differences/report` agrupa por sucursal, usuario, origen o tipo
dentro de un período, siempre derivado de los expedientes reales y nunca de un
contador acumulado.

## Integración con pagos

La creación del pago, sus asignaciones, el recibo y su vínculo de caja comparten
la misma transacción PostgreSQL. El backend valida jornada, tenant, sucursal,
moneda, responsable, método, referencia y evidencia. Angular no envía totales
de caja.

El pago conserva:

```text
cash_session_id
cash_register_id
collection_branch_id
collected_by
recorded_by
method
payment_channel
cash_link_status
operational_date
synchronized_at
```

Un pago sincronizado después del cierre se clasifica según la política tenant.
La opción segura implementada registra `LATE_ADJUSTMENT`. Un reverso conserva
el pago original y crea `PAYMENT_REVERSAL` cuando afecta un cierre histórico.

## Resumen y reportes

`GET /api/cash/daily-summary?date=YYYY-MM-DD` devuelve:

- cobros confirmados, jornadas y diferencias por moneda;
- pagos sin jornada, tardíos y reversos;
- depósitos pendientes, faltantes y sobrantes;
- distribución por sucursal, persona que cobró y método.

`GET /api/cash/reports.csv?date=YYYY-MM-DD` exporta el mismo corte autorizado
sin mezclar monedas y sin aceptar totales calculados por Angular.

La fecha predeterminada es la fecha operativa del tenant. El contexto global de
sucursal sigue siendo una selección, no una autorización: el middleware y RLS
validan el alcance.

## La caja es implícita (upgrade `066`)

Poner a alguien a cobrar ya no exige crear ni elegir una caja. La posición
operativa de un cajero es **empresa + sucursal + usuario + sesión + fecha
operativa**; `cash_registers` sigue existiendo porque sesiones, movimientos,
entregas y cuadres cuelgan de ella, pero la administra la base de datos.

- Toda sucursal activa tiene garantizada su caja en **su propia** moneda. El
  disparador del `048` usaba la moneda de la empresa, así que una sucursal
  abierta en otra moneda nacía sin caja y su primer cajero fallaba.
- `ensure_default_cash_register_066(tenant, sucursal, moneda, actor)` la
  resuelve y la crea si falta. Es idempotente y bloquea la fila de la
  sucursal, de modo que dos asignaciones simultáneas no producen dos cajas
  gemelas.
- Asignar cajero, abrir jornada y entregar fondos aceptan `branchId`.
  `cashRegisterId` sigue admitiéndose para las instalaciones que ya abrieron
  varias cajas en una misma sucursal y quieren señalar una en concreto; con
  uno de los dos basta.

```text
POST /api/cash/cashiers          { branchId, cashierUserId, reason, … }
POST /api/cash/sessions          { branchId, openingAmount, idempotencyKey }
POST /api/cash/fund-deliveries   { branchId, cashierUserId, lines, … }
```

**Nada se borró ni se renombró.** Las cajas existentes conservan código,
identificador y todas sus referencias históricas; los movimientos anteriores
se siguen leyendo igual. En el frontend, el alta manual de cajas solo aparece
si la empresa ya mantiene más de una caja en la misma sucursal y moneda.

### Secuencias desde Seguridad → Usuarios

Las dos secuencias del cajero se configuran en el propio formulario del
usuario, sin entrar al módulo de Caja:

```text
PATCH /api/cash/cashiers/:cashierUserId/sequence
      { kind: 'INCOME' | 'EGRESS', prefix?, nextValue?, status?, reason }
```

Cada llamada toca **una sola** secuencia: ingresos y egresos son
independientes en prefijo, próximo número y estado. Los números los asigna
PostgreSQL con un `UPSERT` que bloquea la fila, así que la concurrencia se
serializa sin repetir ni saltar; Angular no calcula ninguno.

`nextValue` **solo puede adelantarse**. Retroceder reemitiría recibos ya
entregados, y lo impide el disparador `cash_cashier_sequence_monotonic_066`
además de la validación de la aplicación.

## Migración heredada

No se crean jornadas falsas. Los pagos anteriores quedan con:

```text
cash_session_id = NULL
cash_register_id = NULL
cash_link_status = LEGACY_UNLINKED
```

Se incluyen en reportes históricos como pagos sin jornada. Solo una evidencia
determinística y una operación administrativa futura puede regularizarlos.

## Instalación y verificación

Ejecutar en orden:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_048_payment_methods.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_preflight_049_cash_reconciliation.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_049_cash_reconciliation.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_049_cash_reconciliation.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_050_cash_evidence_files.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_050_cash_evidence_files.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_051_owner_direct_cash_closure.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_051_owner_direct_cash_closure.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_052_cash_cashier_assignments.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_052_cash_cashier_assignments.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_053_branch_vault_and_custody.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_053_branch_vault_and_custody.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_054_fund_deliveries_and_denominations.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_054_fund_deliveries_and_denominations.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_055_cashier_operational_profile.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_055_cashier_operational_profile.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_056_operational_type_separation.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_056_operational_type_separation.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_057_cash_operational_limits.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_057_cash_operational_limits.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_058_membership_multiple_roles.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_058_membership_multiple_roles.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_059_branch_currency.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_059_branch_currency.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_060_cash_transfers.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_060_cash_transfers.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_061_cash_surprise_audits.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_061_cash_surprise_audits.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_062_cash_difference_workflow.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_062_cash_difference_workflow.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_066_implicit_cash_position.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_066_implicit_cash_position.sql
```

`deployment/scripts/migrate.sh` aplica los mismos `algocredito_upgrade_*.sql`
automáticamente en orden numérico durante la instalación limpia y la
actualización; los pasos anteriores son para verificación manual.

Prueba real del backend:

```bash
APP_TEST_DATABASE_URL="$DATABASE_URL" npm run test:postgres
```

## Límites y evolución

- Los comprobantes de pagos y cierres reutilizan almacenamiento privado,
  validación de contenido y ClamAV. Angular conserva solo el UUID opaco; la
  descarga vuelve a validar tenant, sucursal y permiso.
- `allowsDeferredConfirmation` modela la política; liquidación bancaria
  asíncrona y conciliación contra estados de cuenta son evoluciones separadas.
- Exportaciones masivas y estados bancarios deben usar jobs; no deben
  recalcular toda la historia en un request.
- Un cierre es reproducible y no se reescribe. Ajustes posteriores se muestran
  aparte hasta su resolución.
