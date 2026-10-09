# Audit trail y trazabilidad operativa — auditoría 1.3.16

Fecha: 2026-10-08. Producto 1.3.16, schema 146 (sin cambios). Estado de
entrada: PostgreSQL 707/707, backend 967 PASS / 3 FAIL (PDF de la tarea visual
paralela), Financial Core PROTECTED. No se creó otro sistema de auditoría,
tabla, motor de eventos ni mecanismo de autorización. **Financial Core:
PROTECTED; semántica financiera modificada: NO.**

## A. Arquitectura real

La evidencia no vive en una sola tabla; cada autoridad responde una pregunta:

| Tipo | Autoridad | Qué conserva |
| --- | --- | --- |
| Audit log | `audit_logs` (002/003, 007 centro, 045–047 sucursal, 104 secciones) escrita solo por `shared/utils.audit()` | actor (`user_id`), acción, entidad, metadata, `request_id`, IP, user agent, sucursal, `created_at` |
| Historia de negocio | columnas de la propia entidad: `reversed_at/by/reason` (cash_movements, loan_disbursements), `voided_at/by`, `void_reason` (payments), `archived_at/by/archive_reason` (garantías, clientes), `created_by`, `reviewed_by`, `assigned_by` | quién y cuándo, sin depender de la retención del log |
| Hecho financiero | `loan_disbursements`, `payments` + `payment_allocations` + recibos, `cash_*`, `accounting_events`/journals, `financial_reversals`, `cash_post_closure_adjustments` | el efecto económico y su compensación |
| Decisiones | `approval_*`/workflow, `loan_workouts` (origen y resultante), asientos manuales (preparador ≠ quien asienta) | maker-checker y decisiones |
| Seguridad | eventos de `audit_logs` de sección SECURITY (login, MFA, passkeys, sesiones, DPoP/refresh reuse), `auth_sessions.revoked_reason`, contadores de fallos MFA | accesos y credenciales, sin secretos |
| Línea de tiempo | `timeline.repository` (cliente) y `GET /loans/:id/audit` | presentación; lee las autoridades anteriores |

Lectura: `GET /audit-logs` y `GET /users/:id/audit-logs` (`audit.view`, secciones
INTERNAL/ADMIN/SECURITY/SYSTEM recortadas en el servidor por permiso), `GET
/loans/:loanId/audit` (`loans.audit.view` + cartera asignada). Frontend: centro
de auditoría y pestaña de auditoría del préstamo; solo presentan.

## B. Existing-first

- Reutilizado: `audit()`, `audit_logs`, secciones, RLS, servicios reales y las
  pruebas que ya demostraban contratos (abajo).
- Extendido: metadata de `ROLE_UPDATED`, `ROLE_DELETED` y `MEMBER_UPDATED`.
- Corregido: AUD-01, AUD-02, AUD-03 (sección V).
- Nuevo: solo la prueba `postgres-audit-privilege-changes`.

## C. Matriz transversal (operaciones críticas)

Actor = usuario autenticado del backend (`authOf(req).userId`), nunca del
cuerpo; marca de tiempo `created_at` (instante); tenant obligatorio; sucursal
inferida (`branch_id`) desde metadata o la entidad.

| Dominio | Operación | Fuente | Motivo / antes-después | Estado | Gap / prioridad |
| --- | --- | --- | --- | --- | --- |
| Clientes | crear, actualizar, asignar, aprobar/rechazar/devolver, archivar/restaurar/reabrir, anonimizar, documentos ver/descargar/reemplazar | audit + historia | `changedFields` (sin valores, minimización), motivo y estado previo en archivo | FUNCIONA | — |
| Préstamos | crear, actualizar, aprobar/rechazar/autoaprobación, estado, tasa, contrato/documentos, amortización exportada | audit | aprobación con decisión y revisor; `LOAN_SELF_REVIEW_FORBIDDEN` sin evento de éxito | FUNCIONA | — |
| Aprobaciones/SoD | revisión de préstamos, clientes, workouts, asientos manuales | audit + columnas `created_by`/`reviewed_by` | creador y revisor distinguibles | FUNCIONA | doble aprobación: no existe (decisión pendiente, SoD) |
| Garantías | garante/garantía, vínculo, validación/rechazo, archivo, documentos | audit + `archived_*` | motivo de archivo y validación | FUNCIONA | — |
| Desembolso | `LOAN_DISBURSED`, `LOAN_DISBURSEMENT_REVERSED` | audit + `loan_disbursements` + `financial_reversals` + caja/asiento | método, importe, moneda, motivo; reverso enlazado | FUNCIONA | — |
| DIS-01 | replay / conflicto | idempotencia | replay sin segundo evento; 409 sin efectos ni auditoría | FUNCIONA (probado) | — |
| Pagos | cobro, abono, anulación | audit + `payments`/recibo/allocations + ajuste posterior al cierre | motivo de anulación, snapshot del recibo | FUNCIONA | — |
| Cobranza | gestión, promesa, acuerdo, condonación de mora | audit + tablas propias | motivo de condonación | FUNCIONA | — |
| Workouts | solicitud, aplicación, cancelación, documento | audit + `loan_workouts` | origen → resultante en metadata y en la tabla | FUNCIONA | P3: el documento duplica su snapshot en la metadata |
| Caja | jornada, movimientos, reverso, custodia, entregas, arqueos, diferencias, cierre, día operativo | audit (68 acciones) + hechos de caja | reverso con previo/actual y motivo | FUNCIONA | — |
| Contabilidad | asientos manuales (preparar/asentar/cancelar), reversos, períodos, cierre anual, adopción, exportación | audit (retenido 10 años) + diario | maker-checker de base | FUNCIONA | — |
| Usuarios/roles | alta, edición, desactivación, roles adicionales, reseteo, propiedad, función operativa | audit | previo/siguiente | CORREGIDO (AUD-01..03) | — |
| Seguridad | login/logout, MFA, passkeys, sesiones, reuse DPoP/refresh, reautenticación | audit sección SECURITY | sin secretos | FUNCIONA | P3: reautenticación fallida no deja evento propio (sí cuenta para el bloqueo MFA) |
| Exportes | `REPORT_EXPORTED`, `DATA_EXPORTED`, `ACCOUNTING_EXPORT_CREATED`, `FISCAL_REPORT_EXPORTED` | audit | parámetros y conteo, sin dataset | FUNCIONA | — |

## D. Identidad y atribución

- Actor desde la sesión autenticada; `audit()` no acepta actor del navegador.
- Procesos automáticos: eventos de sistema con `user_id` NULL (purga de
  retención) y sección SYSTEM; no se atribuyen a un administrador.
- Actor desactivado: `users` no se borra; la consulta une por `LEFT JOIN` y
  conserva nombre (probado).
- Marca de tiempo = instante (`timestamptz`); la fecha operativa vive en el
  hecho de negocio; la presentación usa la zona de la empresa en el frontend.

## E. Seguridad y privacidad

- Tenant: `audit_logs` con RLS `tenant_isolation` + restrictiva por sucursal
  (046): eventos de cliente/préstamo/pago/recibo/contrato/documento/garantía/
  cobranza sin sucursal autorizada no se leen; probado otra empresa (AUD).
- Secciones: SECURITY y SYSTEM requieren su permiso y se aplican en la
  consulta (`postgres-audit-sections`).
- Préstamo: `GET /loans/:id/audit` respeta cartera asignada y RLS.
- Global con cartera asignada: `audit.view` es un permiso administrativo que
  ningún rol del sistema combina con `portfolio.assigned`; un rol a medida con
  ambos vería eventos de préstamos fuera de su cartera. **P2, decisión**: no se
  impuso cartera a la bitácora administrativa.
- Datos sensibles: contraseñas, TOTP, códigos de recuperación, secretos SMTP y
  tokens no se escriben (revisado; desembolso/reverso probado sin
  credenciales). Clientes guardan nombres de campos cambiados, no valores.

## F. Atomicidad, idempotencia y duplicados

- `audit()` usa el `PoolClient` de la transacción del caso de uso: éxito y
  auditoría se confirman o revierten juntos. Probado en Financial E2E (fallo
  inyectado en el INSERT de auditoría revierte el cobro completo).
- Intentos rechazados (permiso, SoD, escalada de rol, reautenticación) no
  dejan evento de éxito (probado en SoD, reverso con reautenticación, roles).
- Replay idempotente y concurrencia de desembolso: un solo `LOAN_DISBURSED`
  (DIS-01, probado); caja y pagos con su replay propio.

## G. Integridad, retención e inmutabilidad

- Escritura solo por `audit()` (INSERT); ninguna ruta de la aplicación edita
  o borra eventos salvo la purga de retención.
- El rol runtime conserva UPDATE/DELETE sobre `audit_logs` (grant genérico).
  Solo la auditoría contable/fiscal/castigo tiene guarda de borrado (144, 10
  años). **P2, decisión**: no hay guarda append-only para el resto; no se
  implementó WORM, hash chain ni firma.
- Retención: `AUDIT_RETENTION_DAYS = 30` borra eventos operativos y de
  seguridad a los 30 días (salvo contables/fiscales/castigo). Los hechos
  financieros conservan su propia historia (actor/fecha/motivo en la entidad),
  pero la bitácora de quién aprobó, cambió privilegios o accedió se pierde.
  **REQUIERE DECISIÓN DE NEGOCIO / COMPLIANCE** (plazo legal no inventado).
- Orden: `created_at DESC, id DESC` en listado y préstamo (desempate estable).

## H. Read API / frontend

Listado y conteo comparten el mismo `WHERE` (filtros de acción, entidad,
actor, búsqueda, fechas, resultado, sucursal, grupo y sección); paginación por
`LIMIT/OFFSET`; ventana de lectura 30 días (la retención). Resultado DENIED se
deriva del nombre de acción o `metadata.result`. Sin exportación de la propia
bitácora (no existe; no se creó).

## V. Defectos reproducidos

| ID | Sev. | RED | Causa | Fix | GREEN |
| --- | --- | --- | --- | --- | --- |
| AUD-01 | P2 | `ROLE_UPDATED` solo con la lista nueva: no se sabe qué permisos se retiraron | metadata sin estado previo | `previousPermissions`, `granted`, `revoked`, `name`/`previousName` del mismo `SELECT … FOR UPDATE` | PASS |
| AUD-02 | P2 | cambiar roles adicionales de un miembro no dejaba rastro de qué rol se dio o quitó (la fila de `membership_roles` se borra) | `MEMBER_UPDATED` sin roles adicionales | `previous/next.additionalRoleIds` (leídos antes del reemplazo) | PASS |
| AUD-03 | P3 | `ROLE_DELETED` sin los permisos del rol eliminado | metadata solo con nombre | `permissions` del rol borrado | PASS |

Prueba: `postgres-audit-privilege-changes` (raíz + 5): RED 3 de 5 subcasos;
GREEN 6/6, incluido intento rechazado sin evento, sin contraseñas/hash/token,
actor desactivado identificable y otra empresa sin eventos ajenos. Solo
metadata de auditoría en `roles.service` y `users.service`; ninguna regla de
acceso cambió.

## W. Capacidades

- REALMENTE FALTA: evento propio de reautenticación fallida (P3).
- EXISTE PARCIALMENTE: relación workout en la auditoría del préstamo resultante
  (está en `loan_workouts` y en el evento del origen); timeline unificada
  préstamo → pago → reverso → asiento (reconstruible por referencias, no en
  una vista).
- REQUIERE DECISIÓN DE NEGOCIO: plazo de retención de la bitácora no contable;
  append-only/inmutabilidad técnica de `audit_logs`; cartera asignada en la
  bitácora global; doble aprobación.
- NO REQUERIDO ACTUALMENTE: SIEM, event sourcing, hash chain/WORM, auditar
  todos los 403.

## X. Tests

Focal 6/6; secciones y arqueos (`postgres-audit-sections`,
`postgres-cash-audits`) PASS; contratos ya probados reutilizados (desembolso,
DIS-01, SoD, reverso con reautenticación, Financial E2E, Collections,
garantías, expediente). PostgreSQL completo 713/713 en 115 archivos, 0 FAIL/0
SKIP (SoD 5/5, reverso con reautenticación 7/7, desembolso/DIS-01 27/27,
DIS-03 11/11, REP-06 14/14, REP-07 13/13, REP-08 7/7, REP-09 8/8, REP-10 5/5,
reporting integrity 8/8, garantías 29/29, Collections 24/24, expediente 22/22,
P0-2 18/18, P0-3 15/15, Financial E2E 31/31). Backend 967 PASS, 3 FAIL PDF
paralelos, 174 skips (integridad de migraciones incluida); frontend 1178/1178;
typechecks backend y frontend app/spec, builds de producción y `git diff
--check` PASS.

## Y. Financial Core

STATUS: PROTECTED. Semántica financiera modificada: NO. Cambios solo en
metadata de auditoría administrativa (roles y miembros).

## Z. Recomendaciones

- P0: ninguna. P1: ninguna.
- P2: resueltas en AUD-08 (retención 24 meses, solo añadir, cartera).
- P3: evento de reautenticación fallida; no duplicar snapshot del documento de
  workout en la metadata; enlazar el préstamo resultante en su auditoría.

**AUDIT TRAIL / TRACEABILITY ASSESSED.**

## AUD-08 — Endurecimiento de seguridad de la bitácora (2026-10-08)

Decisiones aprobadas por el usuario en esta tarea: retención de 24 meses,
cartera condiciona `audit.view`, migración 147 con funciones acotadas, y
actualización de una aserción de la prueba protegida
`accounting-close-contract` (la garantía de no borrar auditoría contable se
comprueba donde ahora vive). Schema 147, baseline v147 desde historia canónica.

### AUD-08.1 — Retención

- Antes: `AUDIT_RETENTION_DAYS = 30` en `retention.service`, job del proceso
  backend (`server.ts`) con el rol runtime, por empresa y bajo cerrojo
  consultivo; borraba físicamente lo no contable a los 30 días y la consulta
  (lista, préstamo, resumen, opciones) tenía la misma ventana fija.
- Categorías protegidas sin cambio: `ACCOUNTING_*`, `FISCAL_*`,
  `LOAN_CHARGE_OFF_*`, `accounting-*`, `fiscal-*` (10 años, trigger 144).
- Política aprobada: 24 meses (opción de diseño, no obligación legal
  verificada). Vive en `audit_retention_months_147()`; `AUDIT_RETENTION_MONTHS`
  acota la consulta y una prueba exige que coincidan. La respuesta del API
  informa `retentionMonths` y la pantalla lo muestra.
- RED: un evento de 23 meses no aparecía en la consulta. GREEN: el job real
  purga el de 25 meses, conserva el de 23 y el contable de 30, y la consulta
  alcanza lo conservado.

### AUD-08.2 — Solo añadir

- Antes: `runtime-privileges.sql` concedía SELECT/INSERT/UPDATE/DELETE en todas
  las tablas; el rol runtime podía reescribir o borrar eventos. Dueño: rol
  migrador (runtime sin ownership ni BYPASSRLS).
- Ahora: el rol runtime pierde UPDATE, DELETE y TRUNCATE sobre `audit_logs`
  (condicionado a que exista la 147). INSERT por `audit()` y lectura con RLS
  siguen igual; atomicidad intacta. Los dos borrados legítimos:
  `audit_purge_expired_147(uuid)` (SECURITY DEFINER, `search_path` fijo, sin SQL
  dinámico ni plazo como parámetro, solo la empresa de `app.tenant_id`, nunca
  categorías protegidas) y `audit_erase_client_147(uuid)` (solo con lápida
  ANONYMIZED/PURGED en la misma empresa; la anonimización registra la lápida
  antes de llamarla). EXECUTE retirado a PUBLIC y reaplicado tras restores.
- Límite: el dueño del esquema y los superusuarios conservan sus privilegios;
  no es WORM ni hash chain.
- RED (`upgrade-146-147`): en el estado 146 el rol runtime tiene UPDATE y
  DELETE. GREEN: tras 147 + privilegios canónicos, UPDATE/DELETE/TRUNCATE
  rechazados con «permission denied», INSERT y funciones operativas, borrado
  sin lápida rechazado, estructura existente idéntica, upgrade repetible.

### AUD-08.3 — `audit.view` y cartera

- Contrato anterior: `audit.view` global en la empresa (RLS de sucursal y
  secciones por permiso); la auditoría del préstamo ya aplicaba cartera.
- Ahora: sin permiso nuevo. Si quien consulta tiene alcance de cartera asignada
  (`COLLECTOR` o `portfolio.assigned`), los eventos ligados por estructura a
  préstamos, clientes o cobros (tipo de entidad o `metadata.loanId`,
  `clientId`, `paymentId`) solo se ven cuando la relación es de su cartera
  (préstamo asignado; cliente asignado o con préstamo asignado); un evento de
  ese tipo sin relación resoluble no se muestra. Administrativos, seguridad y
  sistema conservan el alcance de su sección. Mismo alcance en filas, conteo,
  resumen, búsqueda y opciones (acciones, tipos, actores, sucursales).
  Propietario y auditores globales sin cambio.
- RED: un rol con `audit.view` + `portfolio.assigned` veía préstamos, cobros,
  clientes, garantes y movimientos de caja de otra cartera. GREEN: solo los
  suyos y lo administrativo.

### Validación AUD-08

`postgres-audit-retention-scope` 8/8 (RED 2 de 7), `upgrade-146-147` PASS,
instalación limpia v147, matriz de migraciones, migrate-empty, backup/restore
runtime, backup-role y contratos de despliegue PASS; accounting-role-access
OMITIDA (falta `rg`). PostgreSQL completo 721/721 en 116 archivos, 0 FAIL/0
SKIP (anonimización/purga reales de clientes, SoD, desembolso/DIS-01, reportes,
P0-2 18/18, P0-3 15/15, cierre/adopción 20/20, Financial E2E 31/31). Backend
967 PASS, 3 FAIL PDF paralelos, 175 skips; frontend 1178/1178; typechecks,
builds y `git diff --check` PASS. **AUDIT TRAIL SECURITY HARDENING COMPLETED.**

