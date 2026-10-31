# Auditoría de autoridad administrativa, aislamiento y recuperación excepcional — 2026-10-31

Solicitud expresa del propietario («AUTORIZO realizar una auditoría exhaustiva y corregir los
defectos de seguridad comprobados…»). Solo desarrollo y PostgreSQL desechable: **sin acceso a
producción, bases persistentes, despliegue, commit/push/tag ni cambio de versión**. Producto
**1.4.8**, principal/baseline **179** y Admin **2** sin migraciones nuevas. Financial Core,
Billing/AlgoBack, reglas económicas, operadoras jurídicas y permisos financieros intactos.

Clave de estados: **VERIFICADO** (control existente probado), **CORREGIDO** (defecto
comprobado con RED y corregido), **IMPLEMENTADO** (control nuevo), **PENDIENTE** (defecto
conocido no corregido) y **REQUIERE AUTORIZACIÓN** (exige cambiar algo fuera de este alcance).

## 1. Fronteras y autoridades

Tres identidades técnicas, dos bases: runtime público (solo principal), runtime Admin (solo
`algocredito_admin`) y puente `algocredito_admin_integration` (solo principal, columnas y
funciones concedidas). Las identidades de plataforma (`platform_admin_users`) viven en la base
Admin; las cuentas de empresa (`users`/`memberships`) en la principal. **Ningún rol de una
empresa —tampoco OWNER— equivale a un administrador de plataforma**: el API Admin no acepta
Bearer/DPoP ni cookies del público, y el público no monta rutas `/admin-api`.

## 2. Matriz de autoridades

| Operación | Solicita | Aprueba | Ejecuta | Contexto | PostgreSQL | 2.º control / reauth | Auditoría | Prohibido |
|---|---|---|---|---|---|---|---|---|
| Aprobar/rechazar institución | Empresa (OWNER, MFA) presenta | SUPERADMIN/SECURITY_ADMIN | El mismo aprobador, tras revisión documental | Sesión Admin + CSRF + red | Solo el puente ejecuta `platform_admin_institution_decision_179`; guarda176/177 | Reauth reciente + constancia de revisión de bytes y SHA-256 | Admin `INSTITUTION_*` + `internal_platform_audit_log` + recibo | Autoaprobación, miembro de la empresa, runtime público, HMAC interno (**retirado**) |
| Revocar institución (plataforma) | — | SUPERADMIN/SECURITY_ADMIN | Igual | Igual | Contrato179 (`ended_by_platform`) | Reauth | Igual | Runtime público (**sin columna**) |
| Retirar/terminar su representación | OWNER | — | OWNER | API pública + MFA | Columnas `status, ended_by, end_reason, version` | Contraseña | `audit_logs` | — |
| Habilitar ahorro (clase) | OWNER declara | — (declaración responsable 3D) o firma Ed25519 (161) | Base: `account_class_authorized_161` | API pública + MFA | Prohibición de plataforma, vigencia, institución efectiva aprobada | — | Declaración append-only | Plan, trial o evento AlgoBack; flags/JSON; runtime sin firma |
| Suspender/reactivar empresa | COMMERCIAL_ADMIN/SECURITY_ADMIN | SUPERADMIN | Otro distinto del solicitante | Solicitud Admin | Puente: columnas de suspensión | Reauth en ejecución; aprobación vigente ≤24 h | Solicitud + eventos + recibo | Solicitante aprueba/ejecuta |
| Extender / conceder trial | COMMERCIAL_ADMIN/SUPPORT | COMMERCIAL_ADMIN/SUPERADMIN | Otro distinto | Solicitud Admin | Puente: trials | Límites de días/concesiones | Igual | Pago o licencia regulatoria |
| Recuperación de contraseña | SUPPORT/SECURITY/SUPERADMIN | — (va al correo registrado) | El titular fija la contraseña | Admin | Puente: tokens (solo hash) | Enfriamiento tras cambio de correo; interlock 72 h con reset MFA | `USER_PASSWORD_RECOVERY_INITIATED` | Soporte ve el token o fija contraseña; su propia cuenta |
| Reset MFA | SUPPORT/SECURITY | SUPERADMIN/SECURITY (≠ solicitante) | SEC/SUPERADMIN/SUPPORT (≠ solicitante) | Solicitud Admin | Guarda Admin: verificación por otra persona | Verificación de identidad independiente + reauth + aprobación vigente ≤24 h + aprobadores activos | Solicitud, eventos, recibo, `security_notifications`, correo | Una persona en recuperación y reset del mismo usuario; propia cuenta; cambio de correo reciente |
| Desbloqueo | SUPPORT/SECURITY | SEC/SUPERADMIN | Otro distinto | Solicitud Admin | Solo bloqueo por intentos MFA | Reauth + vigencia | Igual | Reactivar cuentas desactivadas o empresas suspendidas |
| Revocar sesiones de usuario | — | — | SUPERADMIN/SECURITY_ADMIN | Admin | Puente: `auth_sessions`, `auth_version` | Reauth | `USER_SESSIONS_REVOKED` | — |
| Roles/estado de administradores | — | — | SUPERADMIN | Admin | Solo base Admin | Reauth | Concesiones append-only | Cambiar los propios; quedarse sin SUPERADMIN |
| Configuración sensible | — | — | Consulta SEC | Admin | — | — | — | Modificar por API (no existe ruta) |

Administradores de empresa conservan sus operaciones financieras ordinarias en la aplicación
pública; nada de ello pasa a Admin.

## 3. Inventario de caminos privilegiados

- **API Admin** (`backend/src/admin/app.ts`): `networkGate` → CSRF/origen → sesión → RBAC
  (`rbac.ts`) → reauth donde aplica → servicio, que vuelve a bloquear la sesión e identidad con
  `lockAdminAuthority` antes de cada efecto. Sin rutas de escritura financiera.
- **API interna HMAC del proceso público** (`/internal/platform`, desactivada por omisión):
  inquilinos, trials, suscripción/AlgoBack, recuperación de cancelación, importación de
  autorizaciones firmadas (verifica Ed25519) y **— hasta esta auditoría — decisión de
  institución y descarga de su evidencia** (ver H-02).
- **SQL SECURITY DEFINER**: ejecutables por el runtime solo los inventariados (periodos
  contables124/139, purga/anonimización de auditoría147, `platform_installation_id_161`),
  todos con `search_path` fijo; ninguno con EXECUTE para PUBLIC. El contrato institucional179
  es exclusivo del puente. La prueba nueva convierte este inventario en regresión.
- **CLI**: alta del primer SUPERADMIN y recuperación local de TOTP administrativo (root,
  interactivas, auditadas). Importador regulatorio con rol dedicado.
- **Workers**: no deciden autoridades de plataforma.

## 4. Vulnerabilidades

| ID | Severidad | Hallazgo | Evidencia | Estado |
|---|---|---|---|---|
| H-01 | **Alta** | El runtime público tenía UPDATE sobre todas las columnas de `account_institution_links`: un `UPDATE … status='APPROVED', reviewed_by_platform=<uuid cualquiera>` superaba la guarda176 (solo rechazaba al solicitante y a miembros). Un runtime comprometido o una inyección SQL podía autoaprobar su representación. | RED en clúster desechable: `APPROVED|2 UPDATE 1` con el rol runtime; RED de la prueba nueva con los privilegios anteriores. | **CORREGIDO** en `runtime-privileges.sql`: UPDATE solo de `status, ended_by, end_reason, version`. Las transiciones de plataforma necesitan columnas que el runtime ya no tiene. Sin migración. |
| H-02 | **Alta** | La API interna HMAC del proceso público aprobaba/rechazaba/revocaba instituciones con un `actorId` declarado por el llamante, sin RBAC, reauth ni constancia, y entregaba los documentos privados. El secreto HMAC reside en el entorno público y en el integrador externo. | Código: `decideInstitutionLink`/`getInstitutionLinkDocument`. | **CORREGIDO**: ambas rutas responden 410 `INTERNAL_INSTITUTION_REVIEW_RETIRED`; servicio eliminado. La decisión solo existe en Admin. |
| H-03 | Media | El administrador de una empresa podía cambiar correo/usuario o fijar contraseña temporal de una persona con **membresía desactivada en otra empresa** (solo se contaban las activas): al reactivarse, quien controlara el nuevo correo controlaba esa otra cuenta. | RED: `postgres-member-identity-takeover` con el servicio anterior. | **CORREGIDO**: cualquier membresía en otra empresa bloquea (409). |
| H-04 | Media | Un cambio de correo no invalidaba enlaces de recuperación vivos ni dejaba señal; soporte podía enviar de inmediato una recuperación al correo recién cambiado. | Revisión de código + RED. | **CORREGIDO**: enlaces invalidados (`LOGIN_IDENTITY_CHANGED`), auditoría `MEMBER_LOGIN_IDENTITY_CHANGED` y enfriamiento Admin de 72 h para recuperación y reset MFA (`IDENTITY_RECENTLY_CHANGED`). |
| H-05 | Media | Una aprobación crítica no caducaba y no se comprobaba que aprobador/verificador siguieran activos al ejecutar. | RED con la comprobación neutralizada: 200 en vez de 409. | **CORREGIDO**: `ADMIN_APPROVAL_TTL_HOURS` (24) y `REQUEST_APPROVER_INACTIVE`. |
| H-06 | Media | Un SUPERADMIN podía crear o conceder un rol a un cómplice y que este aprobara/verificara sus solicitudes. | RED: el cómplice aprobaba. | **CORREGIDO parcialmente**: `ADMIN_GRANT_SEGREGATION` — un rol concedido por otro participante no habilita revisar/verificar/ejecutar esa solicitud. Colusión con tres identidades: **PENDIENTE** (R-03). |
| H-07 | Baja | Soporte podía usar el panel sobre su propia cuenta de empresa (mismo correo). | RED. | **CORREGIDO**: `ADMIN_SELF_TARGET`. |
| H-08 | Baja | El reset MFA no invalidaba enlaces de recuperación previos (posible correo comprometido). | Revisión + prueba. | **CORREGIDO**: `MFA_PLATFORM_RESET`. |

Controles **VERIFICADOS** sin cambios: segregación de solicitudes por guarda Admin (solicitante
no aprueba/ejecuta; verificación de identidad por otra persona); interlock 72 h recuperación↔MFA;
no autoconcesión ni último SUPERADMIN; append-only de bitácora, eventos, concesiones y recibos;
runtime Admin sin DELETE/ALTER; idempotencia por recibo entre bases; cabeceras falsificadas,
cookies públicas, asignación masiva y CSRF rechazados; aislamiento CONNECT entre bases; RLS/FORCE
RLS; revisión documental con constancia; ahorro sin dependencia de plan/trial/AlgoBack.

## 5. Recuperación excepcional — flujo vigente

No hay un botón genérico. Cada causa tiene su camino:

| Situación | Camino | Quién controla el secreto |
|---|---|---|
| Contraseña olvidada | Autoservicio o soporte → enlace al correo registrado | Titular |
| Bloqueo por intentos MFA | Solicitud `USER_ACCESS_UNLOCK` (dos personas) | — |
| Pérdida del factor MFA | `USER_MFA_RESET`: solicitud → verificación de identidad independiente (videollamada/presencial/devolución de llamada/propietario) → aprobación → ejecución con reauth; re-enrolamiento obligatorio | Titular (nuevo factor) |
| Pérdida del correo | Miembro: el OWNER de su empresa actualiza el correo (solo si no pertenece a otras empresas); enfriamiento 72 h; después recuperación al nuevo correo | Titular |
| Correo y MFA perdidos | Lo anterior + reset MFA con verificación independiente; el correo nunca es la única prueba | Titular |
| Cuenta desactivada | La reactiva su empresa; el desbloqueo técnico la rechaza | Empresa |
| Empresa suspendida | `TENANT_REACTIVATE` con aprobación de SUPERADMIN | — |
| Sospecha de compromiso | Revocar sesiones (reauth), luego los caminos anteriores | Titular |

Garantías: número único de solicitud, motivo y evidencia (referencia, nunca el documento),
solicitante ≠ aprobador ≠ ejecutor, verificación por persona distinta, reauth, aprobación
vigente ≤24 h, aprobadores todavía activos, autoridad no concedida por otro participante,
ejecución exacta de lo aprobado, idempotencia sin segundo efecto, sesiones y enlaces anteriores
invalidados, aviso al titular, sin token/contraseña/TOTP visibles, sin suplantación ni bypass
permanente, y sin efectos financieros (huella de las tablas raíz financieras idéntica).

**Urgencias**: no existe vía rápida. Si no se puede verificar la identidad con un método
independiente, se deniega. La urgencia solo acorta la cola, nunca los controles.

## 6. Procedimiento operativo

1. Registrar la solicitud en Admin con motivo y referencia del expediente.
2. Otra persona de seguridad verifica la identidad por un canal independiente y registra
   método/referencia; si el correo es dudoso, no usarlo como prueba.
3. Un aprobador distinto revisa y aprueba (o rechaza).
4. Un ejecutor distinto del solicitante reautentica y ejecuta antes de 24 h.
5. Confirmar el aviso al titular y cerrar el expediente; revisar la bitácora.

## 7. Pruebas y resultados

- `postgres-platform-authority-boundary.test.ts` (público, runtime real): sin dueño/BYPASSRLS,
  sin EXECUTE del contrato179 aun con GUC falsificados, sin columnas de revisión de plataforma,
  sin escritura de autorizaciones/catálogos/instalación, sin puente Admin, inventario de
  SECURITY DEFINER. 7/7; RED con privilegios anteriores.
- `postgres-member-identity-takeover.test.ts`: 3/3; RED 3/3 con el servicio anterior.
- `postgres-admin-panel.test.ts` + passkeys: **37/37** (cinco escenarios nuevos: frontera,
  cuenta propia, enfriamiento, recuperación excepcional, segregación de concesiones). RED con
  salvaguardas neutralizadas: 4 y 2 fallos esperados. Servidor de prueba propio con límite de
  ingresos 200 (el real sigue 20).
- `internal-platform.test.ts`: 11/11 (410 sin efecto, servicio sin escrituras).
- `postgres-account-institution-links.test.ts`: decide por el contrato179 con comprobación de
  integridad del custodio; aserciones conservadas (las de SQL directo exigen además el error de
  privilegio y siguen probando la guarda con más privilegios).
- Backend 1140 PASS/0 FAIL/226 SKIP, typecheck/build/arquitectura PASS; frontend utilidades
  63/63 y typecheck PASS. PostgreSQL completo **1425 PASS/0 FAIL/3 SKIP** tras corregir el fixture
  MONTHLY dependiente del día; ver [TESTING](TESTING.md#auditoría-de-autoridad-administrativa--2026-10-31).

## 8. Archivos

`deployment/scripts/lib/runtime-privileges.sql`; `backend/src/modules/internal-platform/*`;
`backend/src/modules/users/users.service.ts`; `backend/src/modules/audit/audit-sections.ts`,
`audit.repository.ts`; `frontend/src/app/shared/utils/ui-language.ts`;
`backend/src/admin/safeguards.ts` (nuevo), `config.ts`, `services/requests.service.ts`,
`services/users.service.ts`; `backend/.env.admin.example`; pruebas citadas. **Sin migraciones.**

## 9. Actualización de servicios

Orden: aplicar privilegios y API público (H-01 se aplica al reconciliar `runtime-privileges.sql`,
lo que hacen `migrate.sh`/`update.sh`), después Admin. Admin funciona con el público anterior,
pero el enfriamiento solo ve cambios de correo registrados por el público nuevo. Variables
nuevas opcionales: `ADMIN_APPROVAL_TTL_HOURS` (1–72, 24) y `ADMIN_IDENTITY_CHANGE_COOLDOWN_HOURS`
(24–720, 72). Integradores que usaran `/internal/platform/…/account-institution-links/*/decision`
reciben 410: la revisión pasa a Admin.

## 10. Riesgos residuales y GO/NO-GO

- **R-01 (REQUIERE AUTORIZACIÓN, Billing/AlgoBack)**: la API interna HMAC sigue permitiendo
  suspender/reactivar, trials y operaciones de suscripción sin el doble control de Admin. Mientras
  no se autorice retirarla o someterla a Admin, mantener `INTERNAL_PLATFORM_API_ENABLED=false`
  donde se use Admin y rotar el secreto si alguna vez se habilitó.
- **R-02 (PENDIENTE)**: el puente confía en la identidad/roles que fija el proceso Admin
  (GUC); quien obtenga su credencial puede invocar el contrato179. Mitigado por credencial
  dedicada, red privada y host; una atestación criptográfica requiere diseño.
- **R-03 (REQUIERE AUTORIZACIÓN, migración Admin)**: alta de administradores y concesión de
  roles por un único SUPERADMIN; la colusión con tres identidades no se detecta.
- **R-04 (REQUIERE AUTORIZACIÓN)**: si el OWNER de una empresa pierde correo y MFA, no hay vía
  de plataforma para reemplazar el correo (requiere nuevo tipo de solicitud, migración Admin y
  privilegio sobre `users.email`).
- **R-05**: el administrador de la empresa puede fijar contraseñas temporales de sus propios
  miembros (función existente de la empresa, no de soporte).
- **R-06**: tras un cambio de correo por la empresa, el autoservicio envía al correo nuevo (es
  autoridad de la empresa); el enfriamiento aplica a soporte.

**GO técnico local** de las correcciones H-01…H-08. **NO-GO productivo** hasta autorizar y
desplegar desde un commit limpio, aplicar los privilegios en el servidor y decidir R-01…R-04.
