# Auditoría de notificaciones y alertas

**Fecha:** 2026-10-08. Producto 1.3.17; schema del repositorio 149, sin
migración.

**Financial Core:** PROTECTED. No se modificó ninguna regla financiera.

Sin commit, push, tag ni deploy.

Se auditó cómo nacen, a quién llegan, qué contienen y cómo se entregan los
avisos de AlgoCrédito. Se reutilizó todo lo existente: outbox transaccional,
worker, canales, bandeja y RBAC. No se creó ningún motor, canal, tabla,
permiso ni migración.

## A. Baseline

| Elemento | Estado |
| --- | --- |
| Producto | 1.3.17 |
| Schema del repositorio | 149 (baseline v149) |
| Schema de prueba | Clúster desechable con el baseline v149 vigente |
| Base local persistente | No se tocó (`PROJECT_STATE` registra 148) |
| Working tree | Dirty por tareas previas y paralelas; preservado |
| Financial Core | PROTECTED |

## B. Arquitectura existente

**Productor principal.** `audit()` (`shared/utils.ts`) llama a
`enqueueNotificationFromAudit` (`audit-notification.bridge.ts`), que inserta en
`notification_outbox` **dentro de la misma transacción** del caso de uso.
Otros productores:
- `alert-monitor` (alertas operativas);
- el planificador de recordatorios: cuotas próximas o vencidas, promesas y
  seguimientos de cobranza.

**Outbox** (`notification_outbox`):
- deduplicación por `(tenant_id, deduplication_key)`;
- estados `PENDING`, `PROCESSING`, `PROCESSED` y `FAILED`;
- `attempts` con un tope de 8 y espera creciente hasta 300 s.

**Worker** (`notification-worker.service.ts`):
- recorre empresa por empresa con `withTenant`, así que el contexto RLS es el
  de cada empresa y no se hereda de la petición;
- reclama con `FOR UPDATE SKIP LOCKED`, de 30 en 30;
- la entrega corre cada 5 s y la planificación cada 15 min.

**Canales:**
- `IN_APP`: tabla `notifications`, poda a 100 por usuario con
  `prune_notifications_075`.
- `PUSH_QUEUE`: `notification_push_deliveries`, entregado por FCM con token
  cifrado. El texto es seguro (`safeBodies`) y los datos solo llevan ID, tipo
  y URL.
- **Correo:** solo el aviso de seguridad por SMTP propio de la empresa
  (`sendSecurityEmail`), usado en el restablecimiento de contraseña de un
  miembro.
- **No existen:** WebSocket o tiempo real, SMS, WhatsApp ni webhooks
  salientes. Los webhooks de Apple y Google son entrantes, de suscripción.

**API de la bandeja:**
- `GET /notifications` y `GET /notifications/unread-count`;
- `POST /notifications/read-all` y `POST /notifications/:id/open`;
- `GET /notification-settings`, `PUT /notification-preferences/:eventType` y
  `PUT /notification-settings/:eventType` (este último con
  `notifications.manage`);
- `PUT /mobile-push/device` y `DELETE /mobile-push/device`.

**Frontend:** bandeja Angular por categorías (`ACTION`, `INFO`, `SYSTEM`) con
contador de «requiere acción». Interpolación de Angular, sin `innerHTML`.

**Auditoría:** cada notificación nace de un evento de `audit_logs`, pero no lo
sustituye. Los cambios de configuración se registran como
`NOTIFICATION_SETTING_UPDATED`.

## C. Existing-first

**Reutilizado:**
- `membership_effective_permissions_058`;
- la regla de sucursal de `activeAuthorizedBranchContext` (propietario,
  `branches.view-all` o asignación vigente);
- `hasAssignedPortfolioScope` (rol COLLECTOR o `portfolio.assigned`);
- el mapa de permisos por recurso que ya usaba `open`;
- el outbox, los canales y el worker.

**Corregido:** NOT-01 a NOT-05.

**Creado:** solo pruebas.

## D. Inventario de eventos

| Evento | Productor | Destinatarios por defecto | Recurso | Categoría | Obligatorio |
| --- | --- | --- | --- | --- | --- |
| PAYMENT_RECEIVED | `PAYMENT_RECEIVED` y `PRINCIPAL_PREPAYMENT` | OWNER, ADMIN, gestor | payment | INFO | No |
| PAYMENT_REVERSED | `PAYMENT_VOIDED` | OWNER, ADMIN, gestor | payment | ACTION | Sí |
| LOAN_APPROVED | `LOAN_APPROVED` y `LOAN_AUTO_APPROVED` | OWNER, ADMIN, gestor | loan | INFO | No |
| LOAN_REJECTED | `LOAN_REJECTED` | OWNER, ADMIN, gestor | loan | ACTION | No |
| LOAN_RETURNED | `CLIENT_RETURNED_FOR_CORRECTION` y `CLIENT_REJECTED` | OWNER, ADMIN, gestor | client | ACTION | No |
| DOCUMENTS_PENDING | `LOAN_STATUS_CHANGED` a APPROVED_PENDING_DOCUMENTS | OWNER, ADMIN, gestor | loan | ACTION | No |
| CONTRACT_AVAILABLE | `LOAN_CONTRACT_GENERATED` | OWNER, ADMIN, gestor | loan | INFO | No |
| LOAN_DISBURSED | `LOAN_DISBURSED` | OWNER, ADMIN, gestor | loan | INFO | Sí |
| PASSWORD_CHANGED | `PASSWORD_CHANGED` y `MEMBER_PASSWORD_RESET` | usuario afectado | profile | SYSTEM | Sí |
| MFA_CHANGED | eventos MFA | usuario afectado | profile | SYSTEM | Sí |
| NEW_SESSION | `LOGIN_SUCCESS` | el propio usuario | profile | SYSTEM | Sí |
| ROLE_PERMISSIONS_CHANGED | `ROLE_CREATED`, `ROLE_UPDATED` y `ROLE_DELETED` | OWNER, ADMIN | profile | SYSTEM | Sí |
| INSTALLMENT_DUE_SOON / INSTALLMENT_OVERDUE | planificador | OWNER, gestor | loan | INFO / ACTION | No |
| PAYMENT_PROMISE_DUE | planificador | OWNER, gestor | loan | ACTION | No |
| COLLECTION_TASK_DUE | planificador | OWNER, gestor | loan | ACTION | No |
| OPERATIONAL_ALERT | `alert-monitor` | OWNER, ADMIN | operational_alert | ACTION | No |

Notas:
- Los destinatarios son configurables con `notifications.manage`: OWNER,
  ADMIN, gestor asignado, usuario afectado, actor, un rol o un usuario.
- Cada usuario puede apagar los avisos opcionales; los obligatorios no se
  apagan.
- No existen avisos de: Caja, contabilidad (incluido el reverso manual
  solicitado o decidido), cierre diario o anual, desembolso revertido, ni
  mensajes a clientes. Son capacidades ausentes, no defectos.

## E. Fuentes del evento

- **Hecho confirmado:** el aviso de cobro, aprobación, desembolso o anulación
  nace de la auditoría escrita dentro de la transacción del hecho. Si esta
  falla, el aviso desaparece con ella; un cobro rechazado no deja aviso
  (subcaso 6). El importe y la moneda son los del cobro persistido.
- **Aprobaciones:** el aviso nace de la decisión ya registrada, y la regla de
  SoD de la revisión decide antes. No existe aviso de solicitud o aprobación
  de reverso manual, así que no se presenta una solicitud PENDING como
  ejecutada.
- **Abono a capital:** pertenece al mismo evento PAYMENT_RECEIVED, como dice
  su catálogo. Desde NOT-05 el texto dice «abono a capital».
- **Recordatorios:** se generan con la fecha de `organizations.timezone`,
  nunca la del servidor ni la del navegador.

## F. Integridad transaccional

- **Escritura:** el outbox se inserta durante la transacción, así que una
  transacción revertida no deja evento. Es un outbox transaccional real.
- **Entrega:** el worker la hace después del COMMIT, de forma asíncrona.
  - In-app y la cola de push se escriben en la transacción del worker.
  - FCM se llama fuera de ella y su resultado se registra después.
- **No hay atomicidad con FCM ni SMTP.** La entrega es «al menos una vez» en
  la base, con deduplicación por `(outbox_id, recipient)` y
  `(notification_id, device)`. FCM puede repetir un envío si se cae después
  de llamar al proveedor; no se afirma «exactamente una vez».
- **Correo de seguridad:** se envía dentro de la transacción del
  restablecimiento, antes del COMMIT (P3, sección P). Un fallo de SMTP no
  revierte el restablecimiento, que es el contrato documentado.

## G. Seguridad de los destinatarios

**Antes (NOT-02), los destinatarios salían solo del rol o la asignación:**
- un ADMIN limitado a una sucursal recibía el importe de los cobros de otra
  (ADMIN no tiene `branches.view-all`, que solo concede el propietario);
- un rol configurado como destinatario recibía avisos de carteras ajenas aunque
  tuviera `portfolio.assigned`;
- un destinatario sin permiso del dominio recibía el aviso.

**Ahora, al entregar,** un aviso sobre un préstamo, cobro, cliente o alerta solo
llega a quien hoy:
- tiene el permiso del recurso (`loans.view`, `payments.view`,
  `clients.view` u `organization.view`), el mismo que exige abrirlo;
- puede ver la sucursal del recurso;
- y, si tiene cartera asignada, es el gestor del préstamo o del cliente.

**Sin cambios:**
- Los avisos de cuenta (perfil) siguen yendo al usuario afectado.
- Usuarios y membresías inactivos no reciben avisos.
- El push exige una sesión móvil vigente.
- Cada aviso pertenece a una empresa y a un destinatario: un usuario con
  varias empresas ve la bandeja de la empresa de su sesión.

**Reasignación y revocación:**
- Un aviso ya entregado no se retira al reasignar el préstamo, y no existe una
  política para hacerlo (decisión de negocio).
- Abrirlo revalida el permiso, el recurso y la cartera: 403 o 404.
- Su texto conserva lo que decía: número de préstamo, de cuota o importe del
  cobro.

## H. Seguridad de la API

- **Listado, contador, `read-all` y `open`:** todos filtran por empresa y por
  `recipient_user_id` de la sesión.
- **`open` de un aviso ajeno:** 404, sin marcarlo como leído. Con el
  permiso retirado responde 403.
- **Contador:** coincide con el listado.
- **Orden:** `created_at DESC, id DESC`, determinista.
- **Ajustes de destinatarios:** se validan contra roles y usuarios de la
  empresa y quedan auditados.

## I. Canales

| Canal | Estado |
| --- | --- |
| In-app | EXISTS AND WORKS, con NOT-01 y NOT-02 corregidos |
| Push FCM | EXISTS AND WORKS. Token cifrado; texto seguro; tope de 8 intentos y espera creciente; un error permanente desactiva el dispositivo; un reclamo abandonado expira a los 5 min |
| Correo | Aviso del restablecimiento de contraseña y, desde 2026-11-03, comunicaciones a clientes (sección final). Cabeceras sin CR/LF, credenciales cifradas, errores saneados |
| Tiempo real, SMS, WhatsApp, webhooks salientes | NOT IMPLEMENTED |

## J. Procesamiento asíncrono

- **Contexto de empresa:** se fija por empresa en cada vuelta; no se hereda.
- **Reintentos:** 8 como máximo, con espera creciente. Desde NOT-04 también
  funcionan ante errores SQL: un evento defectuoso queda FAILED con su intento
  contado y no bloquea a los demás.
- **Concurrencia:** dos workers no toman el mismo evento (`SKIP LOCKED`).
- **Fallos:** `last_error` y estado FAILED. Al agotar los intentos el evento
  se queda FAILED, sin cola de descartados.
- **Recuperación:** un push en PROCESSING abandonado vuelve a FAILED a los
  5 min.

## K. Programación

- **Recordatorios:** cuota próxima o vencida, promesa y seguimiento, con la
  fecha y la zona de la empresa y una ventana inferior
  `NOTIFICATION_LOOKBACK_DAYS`.
- **Deduplicación:** por recurso y fecha (cuota y vencimiento, promesa y
  fecha), así que repetir el planificador no duplica avisos.
- **Promesas (NOT-03):** nunca generaban aviso; corregido.
- **Revalidación:** un aviso encolado no se revalida contra el estado del
  recurso. Si la cuota se paga entre la cola y la entrega, el aviso llega
  igual (decisión de negocio, P3).

## L. Privacidad

- **Antes (NOT-01):** la metadata completa de la auditoría se copiaba a cada
  aviso y `GET /notifications` la devolvía. En un cobro incluía:
  - la ubicación GPS exacta, que exige `geolocation.exact.view`, permiso
    solo del propietario;
  - la clave de idempotencia y el dispositivo;
  - la sesión y la caja;
  - los datos de atribución.

  En un rol incluía la lista de permisos concedidos y retirados.
- **Ahora:**
  - una lista permitida (`NOTIFICATION_METADATA_KEYS`) se aplica al encolar
    y al listar, así que los avisos antiguos tampoco la exponen;
  - el push nunca la llevaba;
  - los textos no llevan cédulas, teléfonos ni salarios.
- **Nombre de cliente:** no aparece en los textos. El número de préstamo y el
  importe sí, sujetos ahora al alcance del destinatario.
- **Enlaces:** rutas internas relativas sin tokens; abrir siempre revalida.
- **XSS:** interpolación de Angular y push en texto plano.
- **Registros:** el worker guarda `last_error` truncado. SMTP no registra
  usuario, contraseña ni destinatario.

## M. Alertas de seguridad

- **Existen:** avisos in-app (y push, si está configurado) de cambio y
  restablecimiento de contraseña, cambios de MFA, nueva sesión y cambios de
  roles. Son obligatorios para toda empresa. El restablecimiento por un
  administrador también envía correo.
- **Alertas operativas** (`alert-monitor`): incidencias críticas sin revisar,
  trabajos fallidos, pagos fallidos, recibos faltantes, respaldos y
  migraciones. Llegan a OWNER y ADMIN.
- **No existen:** alertas por denegación (403), SOC ni SIEM. Una
  notificación no es un incidente ni monitoreo continuo.

## N. Frontend

La bandeja, el contador de acción, el estado leído y la navegación pasan por
`open`, que revalida. Los mensajes son de negocio. No hizo falta ningún
cambio.

## O. Rendimiento y retención

- **Volumen por entrega:** una consulta de destinatarios y una de visibilidad.
- **Poda de la bandeja:** se aplica a cada destinatario al recibir.
- **El outbox y las entregas push no se purgan nunca.** Crecen sin límite:
  P3, decisión de retención.

## P. Hallazgos

### NOT-01 · P1 · Privacidad

- **Esperado:** el aviso no expone la metadata técnica de la auditoría; la
  ubicación exacta exige `geolocation.exact.view`.
- **Real (RED):** la bandeja devolvía latitud y longitud, la clave de
  idempotencia, el dispositivo y la caja.
- **Causa raíz:** el puente copiaba la metadata completa y el listado la
  devolvía tal cual.
- **Corrección:** `notificationMetadata` con una lista permitida, aplicada al
  encolar y al listar.
- **GREEN:** subcaso 4.

### NOT-02 · P1 · Destinatarios

- **Esperado:** solo recibe el aviso quien puede ver el recurso.
- **Real (RED):** el ADMIN de la sucursal principal recibía el cobro de la
  sucursal norte, y un rol con `portfolio.assigned` recibía el de otra
  cartera.
- **Causa raíz:** el canal elegía por rol o asignación, sin permiso, sucursal
  ni cartera.
- **Corrección:** `recipientsWhoCanSee` en el canal in-app.
- **GREEN:** subcasos 2 y 3.

### NOT-03 · P2 · Recordatorios

- **Esperado:** una promesa OPEN próxima genera su aviso.
- **Real (RED):** 0 avisos.
- **Causa raíz:** filtraba `status = 'PENDING'`, un estado que no existe.
- **Corrección:** `status = 'OPEN'`.
- **GREEN:** subcaso 8.

### NOT-04 · P2 · Fiabilidad

- **Esperado:** un evento defectuoso queda FAILED y los demás se entregan.
- **Real (RED):** el evento sano quedaba PENDING y la cola de la empresa se
  bloqueaba en cada vuelta.
- **Causa raíz:** sin savepoint, el error abortaba la transacción y el
  `UPDATE` a FAILED también fallaba.
- **Corrección:** un `SAVEPOINT` por evento. El intento cuenta también tras
  el rollback.
- **GREEN:** subcaso 7.

### NOT-05 · P3 · Texto

- **Esperado:** un abono a capital se nombra como tal.
- **Real:** decía «un pago».
- **Corrección:** texto «un abono a capital». El evento y su categoría no
  cambian.
- **GREEN:** revisión.

### Observados, no corregidos

- **P3:** el correo de seguridad sale antes del COMMIT, y la conexión SMTP
  retiene la transacción hasta su timeout. Enviarlo después del COMMIT exige
  reorganizar el servicio de usuarios: queda como propuesta.
- **P3:** el outbox y las entregas push no tienen retención.
- **P3:** un recordatorio encolado no se revalida antes de entregarse.
- **P3:** `open` de un aviso de cliente aplica la cartera solo por el gestor
  del cliente, no por los préstamos del cliente. La ficha vuelve a decidir al
  abrirla.

## Q. Clasificación

- **EXISTS AND WORKS:**
  - outbox transaccional;
  - in-app;
  - push;
  - bandeja (dueño, empresa, contador, leída, `open` revalidado);
  - deduplicación;
  - preferencias y eventos obligatorios;
  - alertas operativas;
  - avisos de seguridad.
- **DEFECT CONFIRMED (corregidos):** NOT-01 a NOT-05.
- **EXISTS PARTIALLY:** correo, solo para seguridad.
- **MISSING:**
  - tiempo real, SMS, WhatsApp y webhooks salientes;
  - mensajes a clientes;
  - avisos de Caja, contabilidad, cierres y reverso de desembolso;
  - alertas de denegación.
- **BUSINESS DECISION REQUIRED:**
  - retirar avisos al reasignar un préstamo;
  - revalidar los recordatorios antes de entregarlos;
  - retención del outbox y de las entregas;
  - mostrar el nombre del cliente en los avisos (hoy no se muestra).
- **PROTECTED CORE CHANGE REQUIRED:** ninguno.

## R. Archivos cambiados

| Archivo | Cambio | Impacto financiero |
| --- | --- | --- |
| `backend/src/modules/notifications/notification-events.ts` | `NOTIFICATION_METADATA_KEYS` y `notificationMetadata`, aplicada al encolar | Ninguno |
| `backend/src/modules/notifications/notifications.service.ts` | El listado devuelve solo la metadata permitida | Ninguno |
| `backend/src/modules/notifications/notification-channel.ts` | `recipientsWhoCanSee`: permiso, sucursal y cartera al entregar | Ninguno |
| `backend/src/modules/notifications/notification-worker.service.ts` | SAVEPOINT por evento; promesas OPEN | Ninguno |
| `backend/src/modules/notifications/audit-notification.bridge.ts` | Texto del abono a capital | Ninguno |
| `backend/test/postgres-notifications-security.test.ts` | Nueva (raíz + 9) | — |
| `backend/test/notifications-reports.test.ts` | Los simuladores responden a la consulta del recurso | — |
| `backend/test/postgres-notifications-reports.test.ts` | La fixture del rol COLLECTOR incluye `loans.view`, como el rol real | — |

No se editó ninguna suite P0.

## S. Regresiones

| Suite | Resultado |
| --- | --- |
| Prueba nueva | RED en 5 subcasos; el rollback y la bandeja propia ya pasaban. GREEN 10/10 |
| Unitarias de notificaciones | 23/23 |
| Focal PG (14 archivos: notificaciones, MFA, cobranza, RBAC, políticas, SoD, reversos, cobros, auditoría, cierres) | 120/120 tras alinear la fixture del rol COLLECTOR |
| PostgreSQL completo sobre el código final | 827/827 en 126 archivos, 0 FAIL / 0 SKIP (01:07 UTC); incluye P0-1..P0-4 y Financial E2E |
| Backend | 971 PASS / 3 FAIL / 185 SKIP. Los 3 FAIL son las aserciones PDF conocidas; no hay PASS global |
| Frontend | Sin cambios: 1209/1209, typechecks y build de producción PASS |
| Upgrade, instalación limpia y restore | NOT APPLICABLE: sin migración |

### S.1 Ejecuciones globales

El runner completo se lanzó después del último cambio de código y de pruebas.
Backend build y `git diff --check`: PASS.

## T. Financial Core

**PROTECTED.** Semántica financiera modificada: **NO**.

## U. Riesgos remanentes

- **P0 y P1:** ninguno abierto.
- **P2:** ninguno abierto.
- **P3:** los de «Observados».
- **Fallos ajenos conocidos:** 3 PDF.

## V. Recomendaciones

**Antes de producción:**
- decidir la retención del outbox;
- decidir la revalidación de los recordatorios.

**Futuro:**
- enviar el correo de seguridad después del COMMIT;
- avisos de Caja, contabilidad y reversos, si el negocio los pide.

## NOTIFICATION LIFECYCLE & RELIABILITY REMEDIATION (auditoría 13.1, 2026-10-08)

El usuario aprobó de forma explícita cuatro políticas. Todas se
implementaron en la arquitectura existente: un solo outbox, el mismo worker,
el mismo mantenimiento diario y los mismos estados. No hubo migración, tablas,
permisos ni cambios financieros.

### 1. Retención (`purgeExpiredNotificationDeliveries`)

**Configuración** (variables de entorno, el mecanismo existente):

| Variable | Valor por defecto |
| --- | --- |
| `NOTIFICATION_OUTBOX_RETENTION_DAYS` | 90 |
| `NOTIFICATION_PUSH_RETENTION_DAYS` | 90 |
| `NOTIFICATION_FAILED_RETENTION_DAYS` | 180 |
| `NOTIFICATION_RETENTION_MODE` | `DRY_RUN` (solo cuenta y registra) |

El borrado exige `NOTIFICATION_RETENTION_MODE=DELETE`, que es una decisión
operativa: así nada se borra de una base existente sin revisar antes la
simulación.

**Qué se purga y qué no:**

| Registro | Estado real | Tratamiento |
| --- | --- | --- |
| Outbox | PROCESSED (entregado, sin destinatarios o no vigente) | 90 días desde `processed_at` |
| Outbox | FAILED con 8 intentos (ya no se reintenta) | 180 días |
| Outbox | PENDING, PROCESSING, FAILED reintentable | **Nunca** |
| Outbox | Con avisos aún en la bandeja | **Nunca** (FK `ON DELETE RESTRICT`); se libera cuando la bandeja poda a 100 por persona |
| Outbox | Recordatorio cuya fecha aún cae en la ventana del planificador | **Nunca** mientras la fecha de su clave esté dentro del horizonte de deduplicación (desde 13.2; antes se medía desde la creación con la búsqueda hacia atrás y la anticipación vigentes) |
| Push | SENT | 90 días desde `sent_at` |
| Push | SKIPPED, o FAILED con 8 intentos | 180 días |
| Push | PENDING, PROCESSING, FAILED reintentable | **Nunca** |

**Deduplicación.** Lo que impide duplicar cada tipo de evento:
- Eventos de auditoría: `audit:<id>:<tipo>`.
- Alertas: `operational-alert:<id>:<fecha>`.
- Correos de seguridad: `security-email:password-reset:<usuario>:<auth_version>`.
- Entregas: `(outbox, destinatario)` y `(aviso, dispositivo)`.

Ninguno de ellos se vuelve a crear después de purgado.

Los recordatorios llevan la fecha en su clave (cuota y vencimiento, promesa y
fecha, gestión y fecha), y el planificador vuelve a mirar
`NOTIFICATION_LOOKBACK_DAYS` hacia atrás. Borrar uno antes de que su fecha
salga de esa ventana permitiría recrearlo, así que esa purga **no se ejecuta**.

Límite conocido en 13.1: si se sube `NOTIFICATION_LOOKBACK_DAYS` después de
purgar, podrían volver recordatorios antiguos. La auditoría 13.2 lo reprodujo
y lo corrigió de forma preventiva (horizonte de deduplicación, más abajo).

**Ejecución:**
- corre dentro del mantenimiento diario existente (`runAuditRetention`);
- trabaja en lotes de 500, con transacciones cortas por lote y empresa;
- usa `SKIP LOCKED`, así que no espera al worker;
- un cerrojo consultivo impide dos limpiezas a la vez;
- el registro solo lleva conteos, sin datos personales;
- no toca auditoría, evidencia financiera, SoD, cierres, recibos ni
  movimientos.

### 2. Recordatorios revalidados al entregar

El worker consulta la autoridad de cada dominio justo antes de entregar
(`reminderStillApplies`):

| Recordatorio | Sigue vigente si |
| --- | --- |
| Cuota (próxima o vencida) | Está activa, no PAID, con `total_amount > paid_amount` y préstamo vivo. Un pago parcial la deja vigente; no se recalcula ningún saldo |
| Promesa | Sigue `OPEN` (KEPT, BROKEN y CANCELED no avisan) |
| Seguimiento | La gestión conserva la fecha encolada. Si se reprogramó, la fecha nueva genera su propio aviso |

- Si ya no aplica, el evento se cierra como PROCESSED con la nota «No
  entregado: recordatorio no vigente al entregar.». No es un estado nuevo ni
  un fallo.
- El aviso no muestra saldos: `outstandingAmount` salió de la metadata
  permitida.
- El gestor destinatario es el del préstamo **en el momento de entregar**, y
  el filtro de NOT-02 revalida permiso, sucursal, cartera y actividad.
- Límite: un pago que llegue después de la entrega no retira el aviso ya
  mostrado.

### 3. Privacidad tras perder acceso

La bandeja calcula en la misma consulta del listado si hoy puede verse el
recurso de cada aviso, con:
- el permiso del dominio;
- la sucursal, por la RLS del contexto de sucursales autorizadas;
- la cartera asignada;
- la regla de archivados.

Sin acceso vigente, el aviso **sigue en la bandeja**, pero se devuelve con:
- título «Aviso no disponible»;
- texto genérico;
- `resourceType`, `resourceId` y metadata vacíos;
- `restricted: true`.

**Lo que no cambia:**
- El total, la paginación y el contador no varían, así que el ocultamiento no
  se delata.
- Los avisos de la propia cuenta (seguridad, contraseña, MFA, sesión) no
  dependen de un recurso y nunca se ocultan.
- Si el acceso se restaura, el contenido vuelve.
- `open` revalida, como antes.
- No se borra nada, no se toca la auditoría y el aviso histórico no pasa a
  otra persona.
- Un push ya entregado no se puede retirar: su texto ya era genérico.

### 4. Correo de seguridad después del COMMIT

- **Antes (RED):**
  - el restablecimiento de contraseña de un miembro abría la conexión SMTP
    **dentro** de su transacción, con bloqueos de `memberships` y `users`
    abiertos;
  - una operación que fallaba al confirmar ya había intentado avisar;
  - un fallo de SMTP se perdía en silencio, sin reintento.
- **Ahora:**
  1. La operación guarda la intención en `notification_outbox`
     (`aggregate_type = 'security_email'`, metadata `action`) en su propia
     transacción, solo si la empresa tiene el correo habilitado. Un rollback
     la deshace.
  2. El worker (`processSecurityEmails`) primero recupera los reclamos
     vencidos y luego reclama con `SKIP LOCKED`, marcando PROCESSING con el
     intento contado y un plazo de 5 min en `available_at`.
  3. Envía SMTP **fuera de toda transacción**.
  4. Cierra el evento:
     - PROCESSED: entregado al servidor SMTP;
     - FAILED: espera creciente, hasta 8 intentos;
     - PROCESSED con nota: correo deshabilitado o destinatario inactivo.
- **Estados reales:**
  - PENDING: intención persistida y confirmada;
  - PROCESSING: intento en curso;
  - PROCESSED: aceptado por el servidor SMTP, no leído por la persona;
  - FAILED: reintento programado, o fallo definitivo con 8 intentos.
- **Garantía:** «al menos una vez». Si el proceso cae entre el envío y el
  cierre, el reclamo vence y el correo puede repetirse; nunca se pierde en
  silencio. No hay «exactamente una vez».
- **Privacidad:** el texto es el de siempre, sin contraseña ni token.
  Destinatario y configuración se leen al enviar, en la empresa del evento.
  El error guardado está saneado.
- **Sin cambios:** contraseñas, sesiones, MFA y passkeys.

### Hallazgos de la remediación

| ID | Sev. | Antes (RED) | Corrección | GREEN |
| --- | --- | --- | --- | --- |
| LC-01 | P2 | El outbox y las entregas push crecían sin límite | Retención con exclusiones, simulación y lotes | Subcaso A |
| LC-02 | P2 | Un recordatorio encolado llegaba aunque la cuota ya estuviera pagada o la promesa cerrada | `reminderStillApplies` antes de entregar; gestor vigente | Subcasos B1 y B2 |
| LC-03 | P2 | Tras una reasignación, la bandeja seguía mostrando préstamo e importes al gestor anterior | Redacción por acceso vigente en el listado | Subcaso C |
| LC-04 | P2 | SMTP antes del COMMIT y dentro de la transacción; aviso en una operación revertida; fallo sin reintento | Intención transaccional y envío por el worker | Subcasos D1 a D4 |

### Pruebas

**`backend/test/postgres-notification-lifecycle.test.ts`** (raíz + 8), con
cobros reales, el worker real y los handlers reales de la bandeja y de
usuarios. Sin correos reales: un servidor TCP local solo observa conexiones y
el transporte del worker se inyecta.
- RED: 8 de 8 subcasos. En D1 y D4, la conexión SMTP llegaba antes del COMMIT
  y también con la operación revertida.
- GREEN: 9/9.

**Pruebas no protegidas ajustadas al contrato aprobado:** en
`email-smtp.test.ts`, las aserciones estáticas pasan de «envío dentro de
users.service, sin cola ni reintento» a «intención en el outbox, envío y
reintentos en el worker».

**Resultados:**

| Suite | Resultado |
| --- | --- |
| Focal PG (11 archivos) | 84/84 |
| PostgreSQL completo sobre el código final | 836/836 en 127 archivos, 0 FAIL / 0 SKIP (01:37 UTC); incluye P0-1..P0-4 y Financial E2E |
| Backend | 971 PASS / 3 FAIL (PDF conocidos) / 186 SKIP |

#### Ejecución global final

| Suite | Resultado |
| --- | --- |
| Frontend | Sin cambios: 1209/1209, typechecks y build de producción PASS |
| Backend build | PASS |
| `git diff --check` | PASS |
| Upgrade, instalación limpia y restore | NOT APPLICABLE: sin migración |

## NOTIFICATION RETENTION INTEGRITY & SAFE CLEANUP (auditoría 13.2, 2026-10-08)

Completa la retención de 13.1. Alcance autorizado: dependencias, selección y
clasificación de candidatos, simulación, observabilidad, concurrencia,
ventanas de deduplicación y validaciones mínimas de configuración. Sin
migración, tablas, índices, cambios de FK, permisos ni cambios financieros.
DELETE sigue apagado por defecto y nunca se ejecutó sobre una base
persistente: solo en el clúster desechable de las pruebas.

### 1. Dependencias reales (catálogo de PostgreSQL)

| Tabla padre | Tabla hija | Clave | Al borrar el padre | Nula | Efecto en la purga |
| --- | --- | --- | --- | --- | --- |
| `notification_outbox` | `notifications` | `outbox_id` (índice único `outbox_id, recipient_user_id`) | RESTRICT | No | Un evento con avisos en la bandeja no se puede borrar |
| `notifications` | `notification_push_deliveries` | `notification_id` (índice único `notification_id, device_id`) | CASCADE | No | La poda de la bandeja se lleva sus entregas (incluidas las pendientes); la retención no borra avisos |
| `organizations`, `users` | outbox, bandeja, push | `tenant_id`, usuarios | RESTRICT / SET NULL | — | Sin efecto en la purga |

Nada más referencia al outbox ni a las entregas push (comprobado en el
catálogo por la prueba R0). Las tres tablas tienen RLS con FORCE.

### 2. Retención configurada frente a retención efectiva

La política configurada no cambia: 90 días para lo procesado y enviado, 180
para los fallos definitivos; nunca pendientes, en proceso ni reintentables.
Lo nuevo es que cada fila vencida cae en **una sola** categoría, calculada con
la misma expresión SQL para la simulación y para el borrado:

| Categoría | Outbox | Push | Se borra |
| --- | --- | --- | --- |
| Reciente | No venció por su reloj | Ídem | No |
| `PROTECTED_BY_PROCESSING` | PENDING, PROCESSING | PENDING, PROCESSING | Nunca |
| `PROTECTED_BY_RETRY` | FAILED con menos de 8 intentos | Ídem | Nunca |
| `BLOCKED_BY_REFERENCE` | Con avisos en la bandeja | — | Nunca |
| `PROTECTED_BY_DEDUPLICATION` | Clave de recordatorio con fecha dentro del horizonte | — | Nunca |
| `DELETE_ELIGIBLE` | El resto vencido | El resto vencido | Sí |

**Reloj de cada estado:**
- outbox procesado: `processed_at` (o la creación si falta), como en 13.1;
- outbox fallido definitivo: el último intento, `GREATEST(created_at,
  available_at)`. En 13.1 era la creación; el cambio solo puede retrasar la
  purga, nunca adelantarla. Con el worker en marcha los 8 intentos ocurren en
  minutos, así que la diferencia es de horas;
- push enviado: `sent_at`; push omitido o fallido definitivo: `updated_at`;
- pendientes y reintentables: la creación, solo para informarlos como
  protegidos.

**Resumen por empresa y total.** Revisados, vencidos por edad, en estado
final, bloqueados por la bandeja, protegidos por deduplicación, por reintento
o en proceso, eliminables y borrados. Incluye además:
- la antigüedad del evento retenido más viejo (indicador de acumulación);
- si se alcanzó el tope por ejecución (200 lotes de 500);
- errores, duración, modo y horizonte.

El registro lleva solo conteos e identificadores de empresa: sin nombres,
importes, contenido ni metadata.

**Fidelidad de la simulación.** Con 50 000 eventos sintéticos (30 % con aviso
en la bandeja), la simulación contó 27 188 eliminables y 11 562 bloqueados.
El borrado posterior eliminó exactamente 27 188, en 1,4 s y 55 lotes. La
simulación no cambia estados, intentos, fechas, la bandeja ni la auditoría.

### 3. Usuario de bajo volumen (BUSINESS DECISION REQUIRED)

Con 20 avisos repartidos en 365 días, la bandeja los conserva todos, porque
el límite es de 100 por persona y no de antigüedad. Los 15 eventos de más de
90 días siguen en el outbox porque la FK lo exige.

La limpieza no viola la FK ni se atasca: el borrado filtra lo bloqueado antes
del lote, así que lo eliminable que viene detrás se borra (R4). Pero no puede
cumplir los 90 días sin borrar avisos que el producto todavía muestra.

**Veredicto:** RETENTION FULL ENFORCEMENT — ADDITIONAL APPROVAL REQUIRED.
El resumen lo informa como «bloqueados por la bandeja», con su antigüedad, y
no como retención cumplida.

Alternativas, ninguna implementada:

| Alternativa | Ventaja | Riesgo | Cambio |
| --- | --- | --- | --- |
| Conservar el outbox mientras exista el aviso (situación actual) | Sin pérdida de avisos ni migración | El plazo de 90 días no se cumple para usuarios de bajo volumen | Ninguno |
| Retención por antigüedad de la bandeja (p. ej. 12 meses además de 100) | Libera el outbox y acota la bandeja | Borra avisos visibles: decisión de producto | Función de poda; sin cambio de FK |
| Desacoplar: `outbox_id` nulable con `ON DELETE SET NULL` | El outbox cumple su plazo y el aviso sigue | La bandeja pierde el enlace al evento; la clave única `(outbox_id, destinatario)` debe revisarse | Migración nueva |
| Archivar el evento en el propio aviso (la bandeja ya copia título, texto y recurso) | Igual que la anterior | Igual que la anterior | Migración nueva |

### 4. Deduplicación de recordatorios

**Autoridad existente:** `UNIQUE (tenant_id, deduplication_key)` del outbox
con `ON CONFLICT DO NOTHING`.

| Origen | Clave |
| --- | --- |
| Planificador | `installment-due-soon\|installment-overdue:<cuota>:<vencimiento>`, `payment-promise-due:<promesa>:<fecha>`, `collection-follow-up:<gestión>:<fecha>` |
| Auditoría | `audit:<id>:<tipo>` |
| Alertas | `operational-alert:<id>:<día>` |
| Correo de seguridad | `security-email:…:<auth_version>` |

Solo el planificador vuelve a generar claves antiguas: mira las fechas entre
hoy − búsqueda hacia atrás y hoy + anticipación. Las demás claves no se
regeneran, así que purgarlas no crea duplicados.

Conceptos distintos:
- **reintento de entrega:** el mismo evento, `attempts`;
- **duplicado de notificación:** `(outbox, destinatario)`;
- **duplicado del hecho de negocio:** la clave;
- **recordatorio legítimamente nuevo:** otra fecha en la clave, como una
  reprogramación o un vencimiento cambiado.

**RED reproducido** con la regla de 13.1, que medía la protección desde la
creación con la búsqueda hacia atrás y la anticipación vigentes:
- una promesa de hace 70 días, encolada hace 100 con una anticipación que
  después bajó, se purgó y el planificador la volvió a crear;
- un recordatorio de hace 120 días, purgado legítimamente, reapareció al
  subir `NOTIFICATION_LOOKBACK_DAYS` a 180.

**Corrección (preventiva):**
- `NOTIFICATION_REMINDER_DEDUP_DAYS` (90 por defecto, de 1 a 3650) es el
  horizonte de deduplicación.
- La retención conserva toda clave del planificador cuya fecha sea igual o
  posterior a hoy (zona de la empresa) − horizonte − 1 día. Una clave sin
  fecha legible se conserva.
- El planificador nunca mira más atrás que el horizonte:
  `min(NOTIFICATION_LOOKBACK_DAYS, NOTIFICATION_REMINDER_DEDUP_DAYS)`.
- Una búsqueda hacia atrás mayor que el horizonte no tumba el backend: se
  acota, el resumen la marca como insegura y el mantenimiento lo advierte.

Fórmula: un recordatorio se protege mientras su fecha cumpla
`fecha ≥ hoy_empresa − NOTIFICATION_REMINDER_DEDUP_DAYS − 1`.

**Garantías:**
- **Seguridad preventiva:** con el horizonte fijo, subir o bajar la búsqueda
  hacia atrás o la anticipación no recrea nada purgado.
- **Recuperación histórica:** no existe. Lo purgado antes no se reconstruye,
  y 13.1 nunca borró en una base real porque DELETE estaba apagado.
- **Cambio controlado del horizonte:** bajarlo es seguro. Para subirlo de H1 a
  H2 después de haber borrado:
  1. subir el horizonte;
  2. esperar H2 − H1 días;
  3. solo entonces subir la búsqueda hacia atrás por encima de H1.

  Sin esa espera pueden volver recordatorios con fecha entre ambas.

Una garantía independiente de la configuración exigiría una autoridad
persistente de deduplicación, es decir, una migración. No se implementó.

### 5. Concurrencia, seguridad y rendimiento

**Concurrencia:**
- Un evento reclamado por el worker (`FOR UPDATE`) se salta con `SKIP LOCKED`.
- Una referencia que llega durante la limpieza toma el cerrojo de clave del
  padre y el evento también se salta; tras su COMMIT la referencia es válida.
- Dos limpiezas a la vez: una cede, por el cerrojo consultivo.
- Cada lote es una transacción corta con `lock_timeout` de 5 s.
- Un error revierte solo su lote; la empresa se reintenta en la siguiente
  ejecución y las demás siguen (R8). En 13.1 un error abortaba el recorrido
  completo.
- No hay cerrojos nuevos que puedan causar interbloqueos.

**Seguridad:**
- La lista de empresas sale de `organizations`, nunca de una petición.
  `tenantIds` solo acota una ejecución interna.
- La empresa se fija en cada lote (RLS con FORCE), con un rol sin SUPERUSER
  ni BYPASSRLS.
- Auditoría, evidencia SoD, préstamos, recibos, movimientos y asientos no se
  tocan; la bandeja tampoco.
- NOT-01, NOT-02, LC-02 y LC-03 siguen vigentes.

**Rendimiento:**
- Índices existentes:
  - el único `(tenant_id, deduplication_key)` para recorrer una empresa;
  - el único `(outbox_id, recipient_user_id)` para la comprobación de
    referencia;
  - los parciales de pendientes.
- No hay índice por estado y fecha de proceso, así que cada lote vuelve a
  filtrar la empresa. Con 50 000 eventos tarda menos de 2 s.
- Si el volumen real lo exigiera, se propondría `(tenant_id, status,
  processed_at)` en una migración autorizada. No se creó.

**Indicadores de acumulación:**
- bloqueados por la bandeja y la antigüedad del más viejo;
- protegidos por deduplicación;
- reintentables y en proceso viejos;
- tope alcanzado;
- errores.

### 6. Hallazgos

| ID | Sev. | Antes (RED) | Corrección | GREEN |
| --- | --- | --- | --- | --- |
| RI-01 | P2 | Un cambio de anticipación o de búsqueda hacia atrás recreaba recordatorios purgados (aviso duplicado al gestor) | Protección por la fecha de la clave y horizonte que acota al planificador | R2, R6 |
| RI-02 | P3 | La simulación daba un total sin categorías y no distinguía lo bloqueado, lo protegido ni lo reintentable; sin detalle por empresa, duración ni indicador de acumulación | Clasificación excluyente compartida por simulación y borrado; resumen por empresa | R1, R2, R3 |
| RI-03 | P3 | Un error en una empresa abortaba la limpieza de las siguientes | Aislamiento por empresa con conteo de errores | R8 (escrito tras la corrección; ver Pruebas) |
| RI-04 | Decisión | Usuarios de bajo volumen: eventos de más de 90 días retenidos por la FK sin plazo | Informado como bloqueo; alternativas arriba | R1 |

### 7. Pruebas

**`backend/test/postgres-notification-retention-integrity.test.ts`**
(raíz + 9; R1 a R7 fallaron antes de la corrección):

| Subcaso | Qué cubre |
| --- | --- |
| R0 | Catálogo de FK, RLS FORCE y rol sin privilegios |
| R1 | Bajo volumen |
| R2 | Clasificación exacta, simulación sin mutaciones y borrado igual a lo simulado |
| R3 | Push |
| R4 | Lote bloqueado por delante de lo eliminable |
| R5 | Worker, dos limpiezas y referencia tardía |
| R6 | Deduplicación: búsqueda hacia atrás, anticipación, repetición, reprogramación, reasignación y dos empresas |
| R7 | Aislamiento por empresa y modo por defecto |
| R8 | Error en una empresa (añadido después de la corrección, sin ejecución RED) |

- RED con el código de 13.1: 7 de 8 subcasos funcionales fallaron; R0 pasó.
  En R6 el recordatorio de la anticipación se purgó y, en una ejecución
  aparte, el de hace 120 días volvió con la búsqueda a 180.
- GREEN: 10/10.

**Pruebas no protegidas ajustadas al contrato nuevo:**
- `postgres-notification-lifecycle.test.ts` (13.1): las claves de
  recordatorio llevan su fecha, como las del planificador.
- `notification-scheduling-bounds.test.ts`: la ventana pasa por el acotado
  al horizonte.

**Resultados:**

| Suite | Resultado |
| --- | --- |
| Retención 13.2 y ciclo de vida 13.1 | 10/10 y 9/9 |
| PostgreSQL completo sobre el código final | 846/846 en 128 archivos, 0 FAIL / 0 SKIP (03:19 UTC); incluye P0-1 a P0-4 y Financial E2E |
| Backend | 971 PASS / 3 FAIL (PDF conocidos de amortización y nómina) / 187 SKIP; build y typecheck PASS |
| Frontend | Sin cambios: 1209/1209; typechecks y build de producción PASS |
| `git diff --check` | PASS |
| Upgrade, instalación limpia y restore | NOT APPLICABLE: sin migración |

## NOTIFICATION RETENTION REFERENTIAL DECOUPLING & PUSH DELIVERY SAFETY (auditoría 13.3, 2026-10-09)

Completa la remediación estructural de la retención (13.1 y 13.2). El usuario
autorizó, de forma explícita y limitada:
- una migración nueva para que la bandeja suelte su evento;
- corregir la poda de la bandeja.

No hubo tablas, índices, permisos, borrados ni cambios financieros. DELETE
sigue apagado por defecto y solo se ejecutó en clústeres desechables.

### 1. Diagnóstico

**RET-01 (P2).** Un evento procesado y vencido que la bandeja todavía
referencia no se podía purgar: `notifications.outbox_id` era NOT NULL con ON
DELETE RESTRICT. Ningún contrato de la bandeja necesita el evento:
- título, texto, tipo, recurso, enlace, metadata permitida, fecha,
  destinatario y empresa viven en la propia fila;
- el listado, el contador, marcar como leído y abrir no leen el outbox;
- la autorización del listado y de abrir usa el destinatario y el recurso
  vigente (NOT-02, LC-03);
- solo dos sentencias usan `outbox_id`, y ambas con eventos vivos: el INSERT
  del canal (`ON CONFLICT (outbox_id, recipient_user_id)`) y el encolado push
  del mismo evento;
- la deduplicación es la clave única del outbox y el horizonte de
  recordatorios de 13.2, no la bandeja.

El catálogo confirmó que es la única relación hacia el outbox, de la misma
empresa en los datos (el preflight lo exige).

**RET-02 (P2).** La poda de la bandeja (`prune_notifications_075`, 100 por
persona) borraba los avisos más viejos sin mirar sus entregas push, y la
clave push → aviso es ON DELETE CASCADE. Se perdían en silencio entregas
PENDING, PROCESSING o FAILED con reintentos.

Con la entrega reclamada por el worker, la cascada esperaba su cerrojo. El
`lock_timeout` revertía la transacción completa del evento, incluido el aviso
nuevo, y la volvía a reintentar.

### 2. Corrección

**Migración 150** (`algocredito_upgrade_150_notification_outbox_detach.sql`,
con su preflight y verify):
- `notifications.outbox_id` admite nulo;
- la clave pasa a ON DELETE SET NULL, con el mismo nombre y no diferible.

Nulo significa que el evento original se purgó por retención; no concede
nada. Se conservan:
- la unicidad `(outbox_id, recipient_user_id)`, porque los avisos nuevos
  siempre nacen con su evento;
- la RLS forzada, los permisos y la cascada push.

La acción SET NULL la ejecuta PostgreSQL como dueño de la tabla, así que el
runtime no recibe privilegios nuevos.

**Retención:**
- lee la clave del catálogo; con SET NULL, la referencia de la bandeja ya no
  bloquea;
- un evento eliminable con avisos se borra y la base deja esos avisos sin
  evento, en la misma sentencia;
- si una base sigue con RESTRICT, conserva la categoría «bloqueado por
  referencia» y no intenta borrar (falla cerrado);
- siguen protegidos, también con avisos: pendientes, en proceso,
  reintentables, recientes y recordatorios dentro del horizonte;
- la simulación cuenta:
  - eliminables con aviso (`referencedByInbox`);
  - avisos que quedarían sin evento (`inboxLinksToDetach`);
  - avisos por encima del límite retenidos por un push recuperable
    (`inboxOverLimit`).

**Poda (`pruneInbox` en `notification-channel.ts`):**
- misma regla que `prune_notifications_075`: los 100 más recientes por fecha
  e id, por destinatario, en la transacción del envío;
- no borra un aviso con una entrega PENDING, PROCESSING o FAILED con
  intentos por delante;
- los estados terminales (SENT, SKIPPED, FAILED con 8 intentos) nunca
  vuelven atrás, así que lo que se poda ya no tenía nada pendiente;
- un aviso bloqueado por otra poda simultánea se salta (`SKIP LOCKED`).

La función de base `prune_notifications_075` sigue existiendo, intacta (la
exige la comprobación de arranque), pero la aplicación ya no la llama.
Retirarla o reescribirla en la base exigiría otra migración.

### 3. Límite de la bandeja frente a entregas protegidas

Una entrega para un dispositivo inactivo o una sesión vencida no la reclama
el worker, pero puede volver a ser reclamable: el registro del mismo token
reactiva el dispositivo y lo liga a la sesión nueva. Por eso se protege
cualquier entrega no terminal.

Consecuencia: la bandeja puede superar los 100 avisos por el número de
avisos con entregas así. Es visible en `inboxOverLimit` y en el registro del
mantenimiento.

Que una entrega pendiente caduque (pasarla a SKIPPED tras un plazo, o al
retirar el dispositivo) es **BUSINESS DECISION REQUIRED**. No se implementó:
cambiaría las garantías de entrega.

### 4. Hallazgos

| ID | Sev. | Antes (RED) | Corrección | GREEN |
| --- | --- | --- | --- | --- |
| RET-01 | P2 | Evento vencido retenido para siempre por un aviso visible (FK RESTRICT) | Migración 150 SET NULL y retención que lo usa | E0, E1, E5; R1, R2 de 13.2 |
| RET-02 | P2 | La poda borraba entregas push pendientes o reintentables en cascada; con la entrega reclamada, la transacción del aviso nuevo expiraba | `pruneInbox` protege entregas no terminales | E3, E4, E5 |

RI-04 de 13.2 (usuario de bajo volumen) queda resuelto con RET-01.

### 5. Pruebas

**`backend/test/postgres-notification-referential-decoupling.test.ts`**
(raíz + 6):

| Subcaso | Qué cubre |
| --- | --- |
| E0 | Catálogo: clave, nulabilidad, cascada push, unicidad y RLS |
| E1 | Bajo volumen: purga, avisos sin evento listados, permisos del recurso y lectura |
| E2 | Protegidos aunque tengan aviso |
| E3 | Poda por estado de entrega y desborde |
| E4 | Worker con la entrega reclamada, rollback y otra empresa |
| E5 | Alto volumen: 300 avisos, 60 entregas pendientes |

- RED: 6 de 6, con lock timeout en E4.
- GREEN: 7/7.

**Pruebas no protegidas ajustadas al contrato nuevo:**
- `postgres-notification-retention-integrity.test.ts` (13.2): R0, R1, R2 y
  R4 pasan de «bloqueado por la bandeja» a «eliminable con aviso»;
- `notifications-reports.test.ts` y `notification-retention.test.ts`: la
  poda es `pruneInbox`.

**Migración:**
- `deployment/tests/upgrade-149-150.test.sh`:
  - v149 con dos empresas;
  - el preflight rechaza un aviso que apunta a otra empresa;
  - 150 dos veces con verify;
  - datos y resto de la estructura idénticos;
  - el runtime real borra un evento y el aviso queda sin evento, sin tocar
    push ni la otra empresa;
  - el runtime sin DDL;
  - la unicidad se mantiene.

**Rendimiento** (fixture sintética, una empresa, 30 % con aviso):

| Eventos | Simulación | Borrado y desacople | Borrados / desacoplados | Poda |
| --- | --- | --- | --- | --- |
| 500 | 18 ms | 15 ms | 321 / 93 | 1 ms |
| 5 000 | 37 ms | 71 ms | 3 831 / 1 134 | 4 ms |
| 50 000 | 321 ms | 1,9 s | 38 750 / 11 670 | 39 ms |

**Resultados:**

| Suite | Resultado |
| --- | --- |
| Desacople 13.3 / retención 13.2 / ciclo de vida 13.1 / seguridad de avisos | 7/7, 10/10, 9/9 y 10/10 |
| PostgreSQL completo sobre el código final | 853/853 en 129 archivos, 0 FAIL / 0 SKIP (09:00 UTC); incluye P0-1 a P0-4 y Financial E2E |
| Backend | 971 PASS / 3 FAIL (PDF conocidos de amortización y nómina) / 188 SKIP; build y typecheck PASS; integridad de migraciones dentro |
| Frontend | Sin cambios: 1209/1209; typechecks y build de producción PASS |
| Migración | upgrade-149-150, fresh-install, migrate-empty, migration-matrix, upgrade-001-current (v2 → 150), clean-install-backup, backup-restore-runtime (schema 150), backup-role-access, payment-runtime-permissions, operational-day-serialization y deployment-contract PASS; accounting-role-access OMITIDA (falta `rg`) |
| `git diff --check` | PASS |

## PUSH DELIVERY EXPIRATION & LEGACY PRUNING HARDENING (auditoría 13.4, 2026-10-09)

Autorización limitada del usuario:
- vigencia de 7 días para las entregas push;
- advertencia de atraso a las 24 horas;
- corrección de la poda SQL heredada, con una migración acotada a esa
  función;
- validación del contrato de despliegue.

Sin tablas, estados, workers ni cambios financieros.

### 1. Vigencia push (PUSH-01)

- **Plazo:** `NOTIFICATION_PUSH_TTL_DAYS`, 7 por defecto, de 1 a 28.
- **Reloj:** se cuenta desde `created_at` con la hora de la base. No se
  renueva con reintentos ni al recuperar un reclamo.
- **Qué vence:** una entrega PENDING o FAILED reintentable pasada la
  vigencia. El worker (`expireTenantPushDeliveries`) la deja SKIPPED con
  `last_error = 'DELIVERY_EXPIRED'`:
  - sin tocar `attempts` ni `sent_at`;
  - SKIPPED ya era el estado terminal de «no se enviará»;
  - lotes de 500 con `SKIP LOCKED`.
- **Funciona sin FCM:** se aplica aunque FCM no esté configurado, para que
  esas entregas no protejan su aviso para siempre.
- **Lo que nunca vence:**
  - una entrega PROCESSING es del worker y su resultado prevalece; si el
    worker muere, la recuperación del reclamo la deja FAILED y vence en la
    vuelta siguiente;
  - SENT nunca cambia;
  - una terminal no vuelve atrás.
- **Al reclamar:** el worker no toma entregas vencidas.
- **Fallo transitorio fuera de plazo:** no programa otro intento. Termina
  SKIPPED con `DELIVERY_EXPIRED`, conservando el intento que sí se hizo.
- **Fallo permanente:** un token inválido o no registrado sigue la regla de
  siempre (SKIPPED y dispositivo desactivado), sin esperar al plazo.
- **Límite:** un envío que FCM ya recibió no se puede retirar.

**Comunicaciones obligatorias.** Todo push sale de un aviso de la bandeja ya
guardado (`PushQueueNotificationChannel`): es un canal complementario, nunca
el único. El correo de seguridad va por su propio outbox. Por eso ningún
evento depende solo del push y la vigencia aplica a todos los tipos, sin
decisión de negocio pendiente.

### 2. Atraso de entregas (PUSH-02)

El mantenimiento diario resume por empresa (`pushBacklog`):
- no terminales;
- en proceso;
- reintentables;
- más de 24 h;
- antigüedad de la más vieja;
- vencidas;
- fallos definitivos.

Además está `inboxOverLimit` (13.3).

Con alguna entrega de más de 24 h emite **una** advertencia agregada por
ejecución, con conteos e identificadores de empresa. No lleva datos
personales, tokens ni contenido, y no crea avisos (sin recursión ni
tormentas). El worker solo registra el número de entregas vencidas en cada
vuelta, y cada una vence una sola vez.

### 3. Poda SQL heredada (PUSH-03)

`public.prune_notifications_075(uuid, uuid, integer DEFAULT 100) RETURNS
integer`, de la 075:
- era SECURITY INVOKER, sin `search_path`, con EXECUTE para PUBLIC;
- solo la consume la comprobación de arranque, que exige que exista;
- borraba los avisos más viejos y, en cascada, entregas pendientes.

RED: ejecutada desde el rol runtime real, borró el aviso con la entrega
PENDING.

**Migración 151** (`algocredito_upgrade_151_notification_prune_push_safe.sql`):
- reemplaza solo esa función, con la misma firma y el mismo retorno: lo que
  de verdad borró;
- usa la regla segura de 13.3: no borra avisos con entregas PENDING,
  PROCESSING o FAILED reintentables, y salta los avisos bloqueados;
- SECURITY INVOKER, así que la RLS de la bandeja se aplica;
- `search_path` fijo y sin EXECUTE para PUBLIC. El runtime recibe EXECUTE de
  `runtime-privileges.sql`, que ahora también reaplica ese REVOKE tras un
  restore.

La función vuelve a ser la **única autoridad** de la poda: `pruneInbox` la
llama.

El preflight exige la definición original (por huella) o la ya corregida, y
se detiene ante cualquier otra. El verify comprueba la huella nueva, INVOKER,
el `search_path`, la cascada push y la RLS.

El EXECUTE no se verifica en el verify: la instalación limpia verifica antes
de otorgar privilegios. Lo prueba `upgrade-150-151.test.sh` tras los
privilegios canónicos (PUBLIC no, runtime sí).

### 4. Despliegue

**DEPLOY-01, accounting-role-access: ejecutado, PASS.** Faltaba `rg`. Se usó
el ripgrep 15.0.0 firmado que trae Visual Studio Code, enlazado en un PATH
temporal, sin instalar nada ni cambiar la prueba.

**DEPLOY-02, baseline desde un checkout limpio:**
- **Simulación:** copia de los archivos versionables (`git ls-files -co
  --exclude-standard`). El `.backup` no está porque `.gitignore` excluye
  `*.backup` por diseño; solo se versionan el manifiesto, `.sha256` y
  `.version`.
- **Regeneración:** `build-baseline-from-history.sh` lo regenera desde la
  historia y pasa todos los verify.
- **Esquema reproducible:** `schemaSha256` idéntico al del manifiesto.
- **Archivo no reproducible:** el SHA-256 del archivo completo cambia en cada
  generación, porque `pg_dump` 17 incluye una clave aleatoria.
- **Desde el regenerado:** instalación limpia y base vacía PASS (encontraron
  el defecto del verify, abajo).
- **Bloqueo de empaquetado:** `package-release.sh` exige que el artefacto
  coincida con el SHA-256 del manifiesto y que `database/` esté limpio. La
  regeneración reescribe el manifiesto, así que desde un clon nuevo el
  empaquetado se bloquea.
- **Upgrades:** `upgrade-149-150` y `upgrade-150-151` necesitan baselines
  anteriores, que tampoco están versionados.
- **Clasificación:** BASELINE REPRODUCIBLE (esquema) y **BASELINE
  DISTRIBUTION BLOCKED** desde un clon limpio. Hoy el baseline solo está en
  el equipo que lo generó; no hay almacenamiento oficial.
- **Opciones (requieren autorización):**
  - versionar el `.backup` (unos 2 MB por versión);
  - almacenamiento externo con su checksum;
  - que el empaquetado acepte un baseline regenerado cuando su
    `schemaSha256` coincide con el manifiesto.

**Defecto encontrado y corregido antes de cerrar la 151.** El primer verify
de la 151 exigía que PUBLIC no tuviera EXECUTE, pero la instalación limpia y
el restore verifican antes de otorgar privilegios, y la instalación desde el
checkout limpio falló. La 151 no se había aplicado en ninguna base ni estaba
lista. Se corrigió su verify y la comprobación pasó a la prueba de upgrade.

### 5. Hallazgos

| ID | Sev. | Antes (RED) | Corrección | GREEN |
| --- | --- | --- | --- | --- |
| PUSH-01 | P2 | Una entrega no terminal podía quedar recuperable para siempre y proteger su aviso | Vigencia de 7 días, SKIPPED con DELIVERY_EXPIRED, también sin FCM | X1, X2, X4 |
| PUSH-02 | P3 | Sin aviso de entregas atascadas | `pushBacklog` y una advertencia diaria agregada | X5 |
| PUSH-03 | P2 | La función heredada borraba avisos con push pendiente (probado con el runtime real) y PUBLIC podía ejecutarla | Migración 151: poda segura, autoridad única, sin EXECUTE para PUBLIC | X6, upgrade-150-151 |
| DEPLOY-01 | — | accounting-role-access OMITIDA | Ejecutada con ripgrep temporal | PASS |
| DEPLOY-02 | P2 | Baseline no distribuible desde un clon limpio | Requiere autorización (opciones arriba) | Documentado |

### 6. Pruebas

**`backend/test/postgres-notification-push-expiration.test.ts`** (raíz + 6):

| Subcaso | Qué cubre |
| --- | --- |
| X1 | 2 días: recuperable. 8 días: vencida. SENT y terminal intactas; sin FCM también |
| X2 | Reclamo en curso intacto; fallo transitorio en el borde, vencido; token inválido |
| X3 | Dos workers, un envío cada entrega |
| X4 | Poda tras vencer |
| X5 | Atraso: una advertencia, sin PII ni avisos nuevos, dos empresas |
| X6 | Función heredada directa y otra empresa |

RED en 6 de 6; GREEN 7/7. El transporte push se inyecta; ningún envío real.

**Migración:** `deployment/tests/upgrade-150-151.test.sh`:
- RED con el runtime real;
- 151 dos veces;
- datos, estructura y resto de funciones idénticos;
- EXECUTE (PUBLIC no, runtime sí);
- otra empresa intacta;
- el preflight no sobrescribe una definición ajena.

**Pruebas no protegidas ajustadas:** `notification-retention.test.ts` y
`notifications-reports.test.ts`, porque la poda vuelve a llamar a la función.

**Resultados:**

| Suite | Resultado |
| --- | --- |
| PostgreSQL completo sobre el código final | 860/860 en 130 archivos, 0 FAIL / 0 SKIP (09:51 UTC); incluye P0-1 a P0-4 y Financial E2E |
| Backend | 971 PASS / 3 FAIL (PDF conocidos) / 189 SKIP; build y typecheck PASS |
| Frontend | Sin cambios: 1209/1209; typechecks y build PASS |
| Despliegue y migración | deployment-contract, fresh-install, migrate-empty, migration-matrix, upgrade-001-current (v2 → 151), clean-install-backup, backup-restore-runtime, backup-role-access, accounting-role-access, payment-runtime-permissions, operational-day-serialization, upgrade-149-150 y upgrade-150-151 PASS |
| Checkout limpio | Regeneración PASS (`schemaSha256` igual); fresh-install y migrate-empty PASS; empaquetado y upgrades con baselines anteriores BLOCKED |

**Seguimiento DEPLOY-02 (2026-10-09, opción 3 aprobada): PASS** para el
baseline vigente y los históricos 140–151.
- El empaquetado reconstruye el baseline ausente y lo acepta por huella de
  esquema y de datos.
- Desde un checkout limpio, la instalación y los upgrades pasan.
- `package-release` completo queda bloqueado solo por los 3 fallos PDF.

Ver el [README de la base](../../database/README.md#baselines-reproducibles-desde-un-checkout-limpio-deploy-02).

## Comunicaciones a clientes y socios (2026-11-03)

**Flujo.** `communications.worker.ts`, en el bucle de notificaciones: lee `audit_logs` de los avisos
activos desde `enabled_since`, con cursor y solape de 10 minutos; crea filas `client_communications`; las
reclama con `SKIP LOCKED`; lee correo y comprobante en una transacción corta y envía fuera de ella.

| Evento | Acción auditada | Adjunto |
| --- | --- | --- |
| `PAYMENT_RECEIPT` | `PAYMENT_RECEIVED`, `PRINCIPAL_PREPAYMENT` (salvo ejecutor de débitos) | PDF |
| `PAYMENT_VOIDED` | `PAYMENT_VOIDED`, solo si el comprobante salió | No |
| `AUTODEBIT_SUCCESS` | `ACCOUNT_AUTODEBIT_EXECUTED` | PDF |
| `AUTODEBIT_FAILED` | `ACCOUNT_AUTODEBIT_ATTEMPT_FAILED` con `status=FAILED` | No |
| `ACCOUNT_DEPOSIT`, `ACCOUNT_WITHDRAWAL`, `ACCOUNT_TRANSFER` | sus acciones ejecutadas | No: resumen con MOV |
| `ACCOUNT_ACTIVATED` | `ACCOUNT_OPENING_APPROVED` | No |
| `INSTALLMENT_REMINDER` | cuotas pendientes a N días | No |

**Estados.** `PENDING`, `PROCESSING`, `RETRYING`, `ACCEPTED`, `FAILED`, `NO_RECIPIENT`, `OPTED_OUT`,
`NOT_CONFIGURED`, `SKIPPED`. Hasta 8 intentos; buzón rechazado (5xx en RCPT) es final.

**API.** `GET /communications/settings`, `PUT /communications/rules/:eventCode` (versión optimista),
`POST .../preview`, `GET /communications/history`, `POST /communications/:id/resend` (`notifications.manage`);
`GET|POST /payments/:id/receipt-email` (`payments.view`/`payments.create`, alcance del recibo);
`GET|PUT /clients/:clientId/communication-preference` (`clients.view`/`clients.edit`); `POST /email/settings/verify`
y `PUT /email/enabled` (`organization.manage`). Nombre del cliente en historial solo con `clients.view`.

**Límites.** Tope: 5 manuales por operación en 24 h; 500 aceptados por empresa y hora (lo demás espera);
20 pruebas SMTP por hora. Solo SMTP, sin API de proveedor. Sin confirmación de entrega ni rebotes. Depósitos,
retiros y transferencias sin PDF: su comprobante no tiene generador PDF. Reversos de ahorro y comisiones sin
aviso. Ningún evento marcado obligatorio: la preferencia del cliente se respeta en todos. Sin depuración
automática del historial. Correo del cliente sin verificar: una dirección errónea envía a otra persona.
