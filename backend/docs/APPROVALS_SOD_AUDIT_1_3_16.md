# Aprobaciones, maker-checker y segregación de funciones — auditoría 1.3.16

Fecha: 2026-10-06. Producto 1.3.16, schema 146 sin cambios. Sin migración,
sin motor de aprobación nuevo y sin cambio de semántica financiera.

## Método

Inventario existing-first de rutas, permisos (`core/security/permissions.ts`),
servicios, restricciones SQL y catálogo de transiciones
(`core/workflow/state-machine.ts`). Se comparó cada operación con los
principios: quien crea no aprueba cuando aplica, permiso explícito del
aprobador, sin autoaprobación cuando la política lo impide, trazabilidad
(actor, fecha, motivo, evidencia) y alcance tenant/sucursal.

Patrones de referencia ya existentes en el producto:

- Clientes (`canReviewClient`): quien crea no revisa, salvo el propietario.
- Workouts (`SELF_REVIEW`): misma regla.
- Base de datos: `approved_by <> requested_by` en traslados de caja (060),
  `posted_by <> created_by` en asientos manuales (139), `approved_by <>
  prepared_by` en adopción (144).
- Backend: `CASH_LIMIT_EXCEPTION_SELF_APPROVAL_DENIED`,
  `CASH_TRANSFER_SELF_APPROVAL_DENIED`, `CASH_DIFFERENCE_SELF_REVIEW_DENIED`,
  `CASH_CUSTODY_SELF_APPROVAL_DENIED`/`_REVIEW_DENIED`,
  `LOAN_CHARGE_OFF_SELF_APPROVAL`, `ACCOUNTING_ADOPTION_SELF_APPROVAL`.

## Matriz

| Operación | Permisos | Aprobación actual | Estado |
| --- | --- | --- | --- |
| Alta de préstamo | `loans.create` | Nace PENDING_APPROVAL; autoaprobación solo OWNER con `ownerAutoApproveLoans` | EXISTE Y FUNCIONA |
| Aprobación / rechazo de préstamo | `loans.approve` | Política: mínimo de aprobaciones, doble aprobación y propietario por umbral; decisión única por aprobador y revisión de términos; motivo | **CON DEFECTO, CORREGIDO**: el creador no propietario podía aprobar o rechazar su propia solicitud |
| Cambio de condiciones antes de desembolso | `loans.create`/edición | Cambio sensible vuelve a PENDING_APPROVAL y sustituye contratos | EXISTE Y FUNCIONA |
| Cambio de tasa (préstamo vivo) | `loans.interest-rate.change` | Un paso: permiso propio, motivo, actor, alcance de cartera | PARCIAL (sin segundo aprobador; decisión de negocio) |
| Reestructuración / refinanciación | `workouts.*` | Solicitud, documento, aprobación por otro, aplicación | EXISTE Y FUNCIONA |
| Desembolso | `loans.disburse` | Requiere READY_FOR_DISBURSEMENT, idempotencia, Caja con denominaciones | EXISTE Y FUNCIONA (el aprobador puede desembolsar; decisión de negocio) |
| Reverso de desembolso | `financial.disbursements.reverse` | Un paso: permiso propio, motivo y reautenticación; compensatorio | EXISTE Y FUNCIONA (corregido en el seguimiento: reautenticación aplicada y catálogo alineado) |
| Anulación de pago | `payments.void` | Un paso: permiso, motivo, compensatorio, bloqueo por operaciones posteriores | PARCIAL (sin segundo aprobador; decisión de negocio) |
| Condonación de mora | `collections.late-fee.waive` | Un paso: permiso, motivo, idempotencia; sin umbral de importe | PARCIAL (decisión de negocio) |
| Castigo | permisos contables | Maker-checker en backend | EXISTE Y FUNCIONA |
| Excepción de límite de caja | `cash.*` | Otro aprobador + reautenticación | EXISTE Y FUNCIONA |
| Movimiento de caja | `cash.movements.*` | Denominaciones y custodia; reverso con `cash.movements.reverse` | PARCIAL (reverso un paso; decisión de negocio) |
| Traslado entre cajas / bóveda | `cash.*` | `approved_by <> requested_by` en base y backend | EXISTE Y FUNCIONA |
| Cierre de caja, diferencias, custodia | `cash.sessions.review` | Revisión por otro (`*_SELF_REVIEW_DENIED`), reautenticación en arqueo | EXISTE Y FUNCIONA |
| Reapertura de fecha operativa | `operational-day.reopen` | Permiso propio, motivo y auditoría | EXISTE Y FUNCIONA (el catálogo declaraba reautenticación por error; corregido) |
| Asiento manual / apertura | `accounting.journal.create` / `.post` | `posted_by <> created_by` en base | EXISTE Y FUNCIONA |
| Reapertura de período contable | permiso excepcional | Permiso propio, motivo y auditoría (D-018) | EXISTE Y FUNCIONA (política distinta válida) |
| Adopción contable | permisos contables | Doble firma en base | EXISTE Y FUNCIONA |
| Nómina | `payroll.*` | Aprobación registra actor; no exige preparador distinto | PARCIAL (decisión de negocio) |
| Usuarios | `users.*` | `OWNER_PROTECTED`, `SELF_PROTECTED`, `MFA_SELF_RESET_FORBIDDEN`, sin autorreinicio de contraseña | EXISTE Y FUNCIONA |
| Roles | `roles.*` | No concede permisos que el actor no tiene; `TARGET_ROLE_HIGHER`; `OWNER_ONLY_GRANT_PERMISSIONS` | EXISTE Y FUNCIONA |
| Centro de aprobaciones | según módulo | Las solicitudes propias se muestran sin acciones de revisión (salvo OWNER); excepciones de Caja siguen excluyendo las propias | EXISTE Y FUNCIONA (corregido en el seguimiento) |

## Gaps

- **P0:** ninguno.
- **P1 (corregido):** autoaprobación de préstamos por su creador no
  propietario. Contradecía INVARIANTS ("permiso no permite autoaprobar propia
  operación") y la regla vigente de clientes/workouts.
- **P2 (cerrado en el seguimiento):** reverso de desembolso y reapertura de fecha operativa declaran
  `requiresReauthentication` en el catálogo sin aplicarla; el permiso del
  catálogo de reverso (`loans.disburse`) difiere del real
  (`financial.disbursements.reverse`). Se requiere decidir si se aplica la
  reautenticación existente (`reauthenticateForSensitiveAction`) o se corrige
  el catálogo.
- **P3 (UX, cerrado en el seguimiento):** centro de aprobaciones y fichas
  ofrecían Aprobar/Rechazar al creador.

## Cambio realizado

`backend/src/modules/loans/loan-lifecycle.service.ts`, revisión
`POST /loans/:id/review`: antes de registrar decisión, si el actor no es
OWNER y es `loans.created_by`, responde 403 `LOAN_SELF_REVIEW_FORBIDDEN`
("No puedes revisar un préstamo que tú mismo creaste…"). No escribe decisión,
estado ni auditoría. El propietario conserva la autoaprobación que la política
`ownerAutoApproveLoans` ya le permite.

Clasificación Financial Core: control de autorización sobre quién revisa;
no altera importes, cronograma, estados alcanzables, allocations, Caja ni
Contabilidad. La regresión financiera completa sigue verde.

## Pruebas

| Ejecución | Resultado |
| --- | --- |
| `backend/test/postgres-loan-review-segregation.test.ts` | RED antes del cambio (el creador aprobaba: 200); después 4/4 PASS |
| `bash deployment/tests/postgres-complete.test.sh` | 528/528 PASS, 0 FAIL, 0 SKIP, 101 archivos (incluye P0-1..P0-4) |
| `cd backend && npm run test:build` | 960 PASS, 0 FAIL, 160 skips justificados (raíces PostgreSQL ejecutadas arriba y una revisión Dart) |
| `tsc --noEmit` y `npm run build` backend | PASS |

No se ejecutó E2E de navegador: el cambio es backend y el frontend ya muestra
el mensaje del API.

## Seguimiento técnico (2026-10-06)

Cierra solo las inconsistencias técnicas y de UX demostradas. No implementa
las decisiones de negocio pendientes.

### Excepción del propietario

`ownerAutoApproveLoans` (columna `organizations.owner_auto_approve_loans`,
versionada en `tenant_policy_versions`; Empresa → Políticas, «Aprobación
automática del propietario», editable con permiso de gestión de la empresa)
decide una sola cosa: `canAutomaticallyApproveLoan` hace que el préstamo que
crea el **propietario** nazca `APPROVED_PENDING_DOCUMENTS` cuando la política
exige exactamente una aprobación. No se aplica a ADMIN ni a roles
personalizados, ni con doble aprobación o mínimo mayor que uno. Si la empresa
no exige aprobación (`requireLoanApproval=false`), toda solicitud nace aprobada,
sea quien sea el creador: es la política explícita de la empresa, no una
autoaprobación.

La excepción en la **revisión manual** es otra regla, ya vigente para clientes
(`canReviewClient`) y workouts (`SELF_REVIEW`): el propietario puede revisar lo
que creó aunque `ownerAutoApproveLoans` esté apagado. Así se conservó en la
corrección de préstamos (antes cualquiera se autorrevisaba). Que el propietario
deba pasar por otro revisor con esa política apagada es una decisión de negocio
pendiente: con un solo usuario la empresa no podría aprobar.

### Reverso de desembolso

- Fuente canónica: catálogo de transiciones y su prueba
  (`requiresReauthentication: true`), manual operativo («con motivo,
  reautenticación y un movimiento compensatorio») y arquitectura («MFA y
  reautenticación para acciones sensibles»). Ninguna fuente lo contradice.
- Antes: permiso y motivo; sin reautenticación.
- Ahora: `allowPermission('financial.disbursements.reverse')` →
  `requireSensitiveReauthentication()` → servicio sin cambios. El middleware
  reutiliza la verificación de MFA para acciones sensibles (contraseña vigente
  y, con MFA activo, TOTP fresco no reutilizable) mediante
  `confirmSensitiveAction`, en su propia transacción para que el fallo cuente
  para el bloqueo. Sin credenciales: 403 `REAUTHENTICATION_REQUIRED`; con
  credenciales incorrectas: 401 `REAUTHENTICATION_FAILED`. Las credenciales se
  retiran del cuerpo: el esquema estricto y el servicio del reverso no cambian.
- Frontend: la confirmación existente pide motivo (mínimo 10, el del backend),
  usuario visible, contraseña actual y TOTP si hay MFA. El interceptor trata
  `REAUTHENTICATION_FAILED` de esta ruta —y de las operaciones de Caja que ya
  reautentican igual: decisión de excepción de límite, solicitud y resolución
  de arqueo— como credencial rechazada: no refresca, no repite el intento ni
  cierra la sesión. Antes esas rutas de Caja cerraban la sesión por un error
  al teclear.

### Permiso del reverso

- Catálogo anterior: `loans.disburse`. Canónico y usado por ruta, RBAC y
  pruebas: `financial.disbursements.reverse` (permiso propio, solo lo concede
  el propietario, depende de `loans.view` y `loans.disburse`).
- Final: catálogo corregido a `financial.disbursements.reverse`. No se amplió
  acceso: desembolsar no concede revertir.
- Alcance: rol con permiso pasa; rol con `loans.disburse` sin el permiso de
  reverso recibe 403 antes de pedir credenciales; otra empresa sin membresía
  falla la reautenticación; préstamos fuera de la cartera asignada siguen en
  404. Loans no aplica alcance por sucursal en esta operación (igual que el
  resto del módulo): no aplica.

### Reapertura de fecha operativa

- Fuente canónica: `CONCILIACION_Y_CIERRE.md` y manual operativo («permiso
  propio, motivo de al menos 10 caracteres y auditoría»), implementación y
  frontend; misma política que la reapertura de período contable (D-018).
  Solo el catálogo y su prueba declaraban reautenticación.
- Resultado: el catálogo estaba obsoleto. Se corrigió el catálogo y su prueba;
  el comportamiento del día operativo no cambia. Exigir reautenticación aquí
  sería una decisión de negocio nueva.

### Centro de aprobaciones y fichas

- `/operations/approvals`: clientes, préstamos y workouts propios de un no
  propietario salen con `allowedActions: []` y `reviewBlockedReason:
  'SELF_REVIEW'`; otro revisor y el propietario conservan sus acciones.
- Bandeja (`/operations/tasks`): la solicitud propia aparece como «Requiere
  revisión por otro usuario», acción «Ver solicitud» y sin contar como
  pendiente propia.
- Ficha de préstamo: sin Aprobar/Rechazar para el creador no propietario; el
  siguiente paso dice «Requiere revisión por otro usuario». La API de detalle
  añade `createdById`.
- Workouts: sin Aprobar/Rechazar para quien lo solicitó; la API añade
  `requestedById`.
- Clientes: el listado ya aplicaba la regla (`canReviewClient` con
  `createdById`); la ficha no ofrece revisión. Sin cambios.
- El backend sigue rechazando el intento directo (403
  `LOAN_SELF_REVIEW_FORBIDDEN`, `SELF_REVIEW_FORBIDDEN`, `SELF_REVIEW`).

### Pruebas del seguimiento

| Prueba | Cubre |
| --- | --- |
| `postgres-loan-review-segregation` (raíz + 4) | A creador no aprueba, B no rechaza, C otro revisor aprueba, D propietario, H centro/bandeja sin acciones propias, I intento HTTP directo 403 |
| `postgres-disbursement-reversal-reauth` (raíz + 6) | E reautenticación (sin credenciales, incorrecta, válida, MFA con fallo contado, otra empresa), G permiso propio |
| `approvals-sod` (3) | D `ownerAutoApproveLoans` solo propietario y una aprobación; empresa sin aprobación; regla del centro |
| `state-machine` | permiso canónico del reverso y reapertura sin reautenticación |
| Frontend: confirmación con reautenticación, interceptor, cabecera, siguiente paso, helper | H y no cerrar sesión por credencial rechazada |

Las pruebas PostgreSQL nuevas fallaron antes de los cambios (8 de 12) y pasan
después. Ninguna prueba P0 se modificó.

## Decisiones de negocio pendientes

1. Anulación de pago: ¿segundo aprobador o umbral?
2. Condonación de mora: ¿umbral de importe con aprobación de otro?
3. Reverso de movimiento de caja: ¿maker-checker?
4. Nómina: ¿preparador distinto de aprobador?
5. Desembolso: ¿aprobador distinto de quien desembolsa?
6. Cambio de tasa en préstamo vivo: ¿segunda aprobación?
7. Reapertura de fecha operativa: ¿exigir también reautenticación?
8. Propietario con `ownerAutoApproveLoans` apagado: ¿debe revisar otra persona?

Los puntos 1–6 tocan Payments, Cash, Loans o Payroll protegidos: su
implementación requiere autorización explícita y recertificación P0.
