# Elegibilidad de ahorro decidida exclusivamente por AlgoCrédito Admin — 2026-10-31

Solicitud expresa del propietario («AUTORIZACIÓN EXCLUSIVA DE AHORRO DESDE ALGOCRÉDITO ADMIN»).
Trabajo **solo local**: sin producción, despliegue, migraciones productivas, bases persistentes,
commit/push/tag, cambio de versión comercial ni cambios de Billing/AlgoBack. Fórmulas, saldos,
cargos, asientos, acreedores, operadoras e historia financiera intactos. **No forma parte** del
[parche de seguridad 1.4.8](../deployment/reports/security-patch-1.4.8-2026-10-31.md), cuyo
artefacto no se modificó.

## 0. Inmutabilidad de 180 y orden de verificación (cierre seguro, 2026-10-31)

**Qué ocurrió.** Tras certificar 180 en una primera ronda (instalación, upgrades, compatibilidad
de 40 rutas, matriz), la prueba de respaldo/restauración falló: `verify_180` exige que PUBLIC no
ejecute los contratos de plataforma, y el arnés `deployment/tests/restore-runtime-check.py`
ejecutaba ese verify **antes** de reponer `runtime-privileges.sql` sobre una base restaurada con
`--no-privileges` (que devuelve EXECUTE a PUBLIC por omisión). Se editó entonces la función de
contrato de 180 y se reconstruyó su baseline. **Esa edición fue indebida** y se revirtió.

**Restauración.** SQL, preflight, verify, baseline (`sha256 81a89873…`, schema `3494e67f…`,
datos `d1e696de…`), manifiesto, registro de huellas, objetivo del catálogo y digest de inventario
(`92b5b8e8…`) se restauraron byte a byte desde la copia certificada de la primera ronda; la
evidencia `baseline-compatibility-evidence-v180.json` ya era de esa ronda. Se eliminó la copia de
archivo que la reconstrucción había creado (idéntica al baseline certificado). Admin 003 no se
tocó. No hizo falta181: 180 no tiene defecto de esquema.

**Corrección real (sin editar 180).** El migrador oficial verificaba lo aplicado antes de reponer
privilegios. Con una base cuyo ledger registra 180 como migración, restaurada con
`--no-privileges` y pasada por `migrate.sh`, el verify certificado fallaba aunque el esquema era
correcto (RED reproducido con una copia del orden anterior). Ahora `migrate.sh` repone los
privilegios oficiales y **después** verifica; reponer primero reduce, no amplía, la exposición.
Instalación desde baseline no cambia (el verify de migración no se reejecuta sobre un baseline) y
en el upgrade 179→180 el propio SQL retira PUBLIC antes de su verify inmediato.
`lib/effective-privileges-check.sql` (solo lectura) comprueba después, en `migrate.sh` y en
`restore.sh`, que ningún SECURITY DEFINER sea ejecutable por PUBLIC, que el runtime no sea dueño
y que no pueda escribir decisiones ni ejecutar contratos de plataforma. El arnés de restauración
sigue el orden oficial. La ventana inherente a `pg_restore --no-privileges` (mantenimiento,
servicios detenidos, CONNECT de PUBLIC retirado por 179) se cierra con la reposición inmediata.

## 1. Inventario de rutas

- **API pública de Cuentas** (`backend/src/modules/accounts/accounts.routes.ts`): 136 rutas, 66 de
  escritura. Las que crean capacidad o mueven dinero de captación (productos y versiones,
  apertura/aprobación de cuentas, depósitos, retiros, transferencias y reversos, pagos de
  préstamos desde cuentas, mandatos/débitos automáticos, intereses y liquidación anticipada) pasan
  por `assertTypeOpenable`/`classAuthorizationStatus` y, en PostgreSQL, por
  `account_class_authorized_161` (guardas 163, 164, 169, 170, 171 y, vía
  `account_interest_authorized_174`, intereses). Las de habilitación
  (`/accounts/enablement*`, documentos, nombre de operadora, vinculación institucional) solo
  **declaran o solicitan**.
- **API interna HMAC** (`/internal/platform`): importar autorizaciones firmadas sigue disponible;
  institución 410 desde la auditoría de autoridad. Ninguna ruta interna decide elegibilidad.
- **API Admin**: `GET /savings`, `GET /savings/:tenantId` (`savings.view`) y las solicitudes
  `SAVINGS_ELIGIBILITY_GRANT|SUSPEND|REVOKE` por la máquina de solicitudes existente.

## 2. Estado de autorización anterior (179)

La admisión de una clase regulada era jurídica: declaración responsable del OWNER (174, 3D) o
firma Ed25519 importada (161). **La empresa se habilitaba a sí misma** con su propia declaración;
la plataforma no decidía la elegibilidad. No había decisión de plataforma, ni suspensión o
revocación por AlgoCrédito distinta de la prohibición firmada.

## 3. Vulnerabilidades

| ID | Hallazgo | Severidad |
|---|---|---|
| S-01 | El OWNER se concede la captación mediante su declaración (autoatribución). | Alta |
| S-02 | No existía autoridad de plataforma para conceder, suspender o revocar sin firma Ed25519 (clave aún vacía en el almacén). | Alta |
| S-03 | Cualquier renovación de la declaración extendía la habilitación sin revisión. | Media |
| S-04 | Una importación de firma por la API interna habilitaba sin revisión humana de la plataforma. | Media |
| S-05 | (Durante la implementación) el contrato aceptaba `expectedSequence` nulo y omitía la comprobación de concurrencia. | Media, corregido antes del cierre |

## 4. Arquitectura elegida

Cinco autoridades separadas:

- **A. Declaración de la empresa** (OWNER, 174): solo crea la base jurídica y la solicitud.
- **B. Revisión jurídica** (Admin): expediente con declaración vigente, documentos `LEGAL_BASIS`
  con huella y firma verificada cuando la base es firmada.
- **C. Elegibilidad de plataforma** (Admin): `GRANTED`, `SUSPENDED`, `REVOKED` en la tabla
  append-only `account_platform_eligibility_decisions`, escrita solo por el contrato definer
  `platform_admin_savings_eligibility_decision_180` desde el puente Admin.
- **D. Configuración** de la empresa (productos, débitos, nombres): sin cambios, exige C.
- **E. Operación financiera**: sin cambios; exige C mediante la misma admisión SQL.

`account_class_authorized_161` conserva su cuerpo177 y añade `AND account_platform_eligible_180`.
La decisión se liga al **id exacto de la declaración vigente**: una declaración nueva exige otra
revisión (`RENEWAL_REVIEW`). La base firmada se liga a la cadena firmada (la plataforma gobierna
su propia cadena). La devolución de saldos (174) no depende de la elegibilidad y la prohibición
firmada sigue prevaleciendo. Una sola fila booleana editable por el tenant no existe: el runtime
solo lee la tabla.

Admin reutiliza solicitudes, segregación (solicitante ≠ aprobador ≠ ejecutor, guarda178),
reautenticación reciente (tipos CRITICAL), caducidad de aprobación (24 h), aprobador activo,
autoridad no concedida por otro participante, intención/recibo en la base principal y auditoría
interna append-only. Conceder: solicitan SECURITY_ADMIN/COMMERCIAL_ADMIN, aprueba **solo
SUPERADMIN**, ejecutan SUPERADMIN/SECURITY_ADMIN. Suspender/revocar: solicitan
SUPERADMIN/SECURITY_ADMIN/COMMERCIAL_ADMIN, aprueban y ejecutan SUPERADMIN/SECURITY_ADMIN.
Un administrador cuyo correo pertenece a la empresa no decide (`ADMIN_TENANT_CONFLICT`).

## 5. Implementación

- Principal **180**: `algocredito_{preflight,upgrade,verify}_180_savings_platform_eligibility.sql`
  (`-- migration-window: maintenance`), baseline v180 desde historia, manifiesto y huella.
  Funciones: `account_legal_class_authorized_180` (copia literal de la admisión jurídica177),
  `account_platform_eligible_180`, `account_platform_eligibility_state_180`, contrato de decisión,
  `platform_admin_savings_overview_180` (solo conteos, sin importes ni datos personales) y
  `platform_admin_savings_queue_180`. Disparadores: inmutabilidad, sin TRUNCATE, secuencia
  contigua y `LEGACY_TRANSITION` cerrada tras el upgrade. RLS + FORCE RLS con InitPlan.
- Admin **3**: `database/admin/003_*` amplía el CHECK de tipos de solicitud; migrador y
  manifiesto Admin generalizados; Admin exige principal 180.
- Backend: `account-gates.ts` (`ACCOUNT_PLATFORM_ELIGIBILITY_REQUIRED` cuando la base jurídica es
  válida pero falta la decisión), estados de habilitación nuevos, mensajes del catálogo de guardas,
  `admin/services/savings.service.ts`, RBAC y rutas Admin. `EXPECTED_SCHEMA_VERSION=180`.
- Frontend público: estados «Solicitud enviada: pendiente de aprobación de AlgoCrédito»,
  suspendido/revocado/vencido/transición; sin acceso a productos antes de la decisión.
  Admin: cola «Ahorro», expediente por empresa y botones de solicitud.
- Operadores: `deployment/scripts/lib/savings-eligibility-inventory.sql` (READ ONLY, ROLLBACK).

## 6. Permisos PostgreSQL verificados

Runtime público: SELECT en la tabla de decisiones; sin INSERT/UPDATE/DELETE/TRUNCATE ni EXECUTE
del contrato, overview y cola, aun con GUC Admin falsificados (42501). PUBLIC sin EXECUTE.
Puente Admin: EXECUTE de las tres funciones de plataforma y SELECT de declaraciones, firmas y
decisiones; INSERT directo denegado (42501). Runtime Admin: sin acceso a la base principal.
Definers con `search_path=pg_catalog,public`. Ni el dueño reescribe o borra decisiones.

## 7. Migraciones

Solo las nuevas 180 (principal) y Admin 003. Ninguna migración histórica editada (161–179 y
Admin 001/002 intactas). Ruta oficial 179→180 con ventana de mantenimiento; sin DOWN.

## 8. Matriz permitido/denegado

| Actor | Declarar/solicitar | Conceder | Suspender/revocar | Configurar/operar ahorro |
|---|---|---|---|---|
| OWNER de la empresa | Sí (MFA, documentos) | No | No | Solo tras decisión de Admin |
| Admin/personal de la empresa | No | No | No | Según RBAC, tras decisión |
| Runtime público / SQL directo | No | 42501 | 42501 | Admisión SQL |
| API interna HMAC / importación firmada | Importa base firmada | No | No | — |
| COMMERCIAL_ADMIN | — | Solicita | Solicita | — |
| SECURITY_ADMIN | — | Solicita / ejecuta (no aprueba) | Solicita, aprueba o ejecuta (no lo propio) | — |
| SUPERADMIN | — | Aprueba / ejecuta (no lo propio) | Solicita, aprueba o ejecuta (no lo propio) | — |
| AUDITOR / SUPPORT | Consulta (AUDITOR) / 403 | No | No | — |

## 9. Empresas existentes

Política implementada (conservadora y sin congelar fondos): en el upgrade, solo las empresas con
**base jurídica vigente y cuentas vivas** (`PENDING_APPROVAL|ACTIVE|SUSPENDED`) reciben
`LEGACY_TRANSITION`, ligada a su base actual, con el inventario de cuentas por estado como
evidencia. Siguen operando **transitoriamente**; aparecen en la cola Admin para su revisión.
Las empresas con base pero sin cuentas quedan `PENDING_REVIEW`; sin base, `NOT_REQUESTED`.
Una declaración nueva de una empresa en transición exige revisión (`RENEWAL_REVIEW`).
El inventario READ ONLY se ejecuta antes del upgrade para conocer el efecto exacto.

Alternativas **no activadas** (requieren decisión del propietario): (a) transición limitada a las
cuentas existentes, sin aperturas nuevas; (b) solo resolver obligaciones (retiros/devoluciones,
pagos), sin depósitos nuevos; (c) congelar toda operación salvo devoluciones hasta revisar.
Ninguna altera saldos ni historia; cambian qué operaciones nuevas se admiten durante la revisión.

La transición no se convierte en aprobación: el estado sigue `LEGACY_TRANSITION`, visible en la
cola Admin, y solo una decisión `GRANTED` posterior lo sustituye. No tiene plazo automático
(fijarlo exigiría181 y decisión del propietario).

### Suspensión administrativa: implementado frente a propuesto

**Implementado (vigente).** Suspender, revocar o vencer la elegibilidad bloquea: aperturas,
depósitos, transferencias, pagos de préstamos desde cuentas, mandatos y débitos automáticos, y
devengo y acreditación de intereses. Los intereses no se pierden: el ejecutor no salta períodos y
los pendientes se devengan y acreditan al recuperar la elegibilidad. **Conserva** cuentas, saldos,
contratos, movimientos, obligaciones e historia, y los retiros/devoluciones legítimos de fondos
disponibles (rama de devolución 174, con titularidad, restricciones, retenciones y Caja).

**Propuesto (NO implementado, requiere autorización del Financial Core).**
| Punto | Estado | Impacto concreto |
|---|---|---|
| Bloquear nuevas cuentas y captación voluntaria | Ya vigente | — |
| Mantener retiros legítimos | Ya vigente | — |
| Permitir pagos de préstamos desde cuentas con autorización del titular | **No** | Redefinir `customer_account_loan_payment_actor_check_170` (y el débito automático171) en una181 con una rama tipo «obligación existente», y su gate TS; cambia qué cobros admite el contrato2F/2G |
| Mantener devengo y acreditación de intereses contractuales | **No** (se difieren) | Redefinir `account_interest_authorized_174`/`account_declaration_posting_guard_174` en una181 y el gate del ejecutor de intereses; altera la oportunidad del derecho económico del depositante y el gasto contable del período |
| Bloquear nuevas obligaciones no autorizadas | Ya vigente | — |

**Distinción de bloqueos.** La suspensión administrativa (elegibilidad de plataforma) no es una
inmovilización legal ni un bloqueo por fraude: la inmovilización de una cuenta concreta usa las
retenciones y restricciones del subledger (162, liberación por otra persona); el bloqueo
regulatorio es la prohibición firmada (161/174), que impide incluso devoluciones; el fraude se
gestiona con la restricción de débitos y retenciones de la cuenta afectada. Ninguno se infiere
de la suspensión de elegibilidad.

## 10. Pruebas adversariales

`backend/test/postgres-savings-platform-eligibility.test.ts` (12 casos, numerados con los 20
escenarios): OWNER solicita y no se concede; personal de la empresa no declara; bandera de API
rechazada; runtime sin INSERT/EXECUTE/TRUNCATE con contexto Admin falsificado; rol de plataforma
sin autoridad; solicitante que aprueba o ejecuta; contexto de otra empresa, base ajena, secuencia
obsoleta o nula, dos bases, transición inválida; una solicitud un efecto (23505); concesión
válida, producto, apertura y depósito; suspensión que conserva movimientos y retiros y detiene
operaciones nuevas en todas las guardas; reactivación y renovación; revocación con nueva base;
vencimiento; inmutabilidad para el dueño y RLS; firma importada por la API interna sin efecto.
`backend/test/postgres-admin-savings-eligibility.test.ts` (8): lectura por rol, solicitud con
base ajena/obsoleta/conflicto, aprobación indebida, reautenticación y ejecutor distinto, replay
sin duplicar, aprobador desactivado, auditoría fallida sin efecto y reintento, puente sin INSERT.
`deployment/tests/upgrade-179-180-savings-eligibility.test.sh`: estado179 sembrado con los
servicios reales del commit 179 (`35ca74f`), inventario de solo lectura, rechazo sin ventana,
upgrade oficial, todas las tablas históricas idénticas, clasificación A/B/C, repetición,
transición cerrada y privilegios del runtime.

## 11. Regresiones

Resultados de esta ejecución en [TESTING](TESTING.md#elegibilidad-de-ahorro-decidida-por-admin--2026-10-31).

## 12. Riesgos residuales

- Compromiso del rol puente: puede invocar el contrato con la identidad que fija el proceso Admin.
- La revisión jurídica Admin ve metadatos y huellas; no hay custodio de bytes para los documentos
  de habilitación de ahorro (sí para representación institucional).
- Conceder lo aprueba un único SUPERADMIN; la colusión de solicitante y SUPERADMIN no se impide.
- La API interna aún importa firmas (no conceden); su clave pública sigue vacía.
- Empresas en transición continúan operando hasta la revisión, según la política elegida.
- La caída del proceso Admin no afecta la admisión (lee la base), pero impide nuevas decisiones.

## 13. Orden de actualización

1. Inventario READ ONLY en la base real (autorizado) y decisión del propietario sobre la política.
2. Respaldo coherente de ambas bases, ventana de mantenimiento.
3. **Público primero**: `update.sh` aplica 180 (migración y privilegios). Readiness 200 180/180.
4. **Admin después**: `admin-deploy.sh update` aplica Admin 003; exige principal 180.
5. Revisar la cola «Ahorro» y decidir las empresas `LEGACY_TRANSITION` y `PENDING_REVIEW`.
Un Admin anterior con principal 180 se rechaza al arrancar; un público anterior con 180 falla
cerrado (sin elegibilidad nada nuevo se admite fuera de la transición).

## 14. GO/NO-GO

**GO técnico local** de la funcionalidad. **NO-GO productivo** hasta: decisión del propietario
sobre la política de transición y la suspensión de pagos/intereses, commit revisado y paquetes
limpios del par, inventario y respaldo reales, y ventana autorizada.
