# Elegibilidad de ahorro decidida exclusivamente por AlgoCrédito Admin — 2026-10-31

> **Candidato 234.** El proceso descrito abajo sigue siendo aplicable a la
> revisión documental para remunerar cuentas. La apertura y operación ordinaria
> de Ahorro a la vista usan el acceso comercial del plan y respetan las
> suspensiones explícitas y los controles operativos. Véase el [estado actual](PROJECT_STATE.md#ahorro-a-la-vista-por-suscripción--candidato-234).

## Extensión informativa181 y revisión documental —2026-10-31

La concesión y la política financiera siguen siendo exclusivamente las de180.
La nueva181 agrega `account_savings_review_events` y el contrato limitado
`platform_admin_savings_review_181`: solo eventos informativos inmutables por
solicitud/declaración/version, tenant bajo RLS/FORCE RLS. El runtime público lee
su tenant, sin INSERT/UPDATE/DELETE/TRUNCATE ni EXECUTE del contrato; solo el
puente administrativo entrega la proyección. No cambia el contrato180 ni concede
ahorro aunque la revisión figure favorable. Las observaciones públicas requieren
un texto expresamente autorizado, separado de las notas internas de Admin.

La API de habilitación devuelve revisión vigente e historial; nueva declaración
conserva la anterior. Admin conserva una sola solicitud viva por tipo/empresa:
si el OWNER subsana con otra declaración, quien creó la revisión debe cerrarla
por el endpoint autorizado y abrir la actualizada. La interfaz guía y confirma
ese cierre; no cambia payloads ni decisiones previas. Carreras y versiones se
revalidan en servidor y PostgreSQL.

El custodio Unix existente admite revisión de declaraciones propias, con HMAC,
replay durable, pertenencia, integridad y auditoría. El panel no lee archivos
privados directamente. La constancia humana queda ligada a declaración/version,
solicitud/version, administrador/sesión y conjunto documental. Se verifica al
aprobar y antes de un nuevo efecto; cambios o indisponibilidad impiden decidir.
Las operadoras propias no necesitan una vinculación externa ficticia.

Entrega entre bases: intención Admin antes del efecto, recibo y auditoría en una
transacción principal, confirmación Admin posterior. Reintentar la misma clave y
huella recupera una confirmación perdida sin duplicar evento o concesión. No se
presume transacción distribuida ni lectura pública de la base Admin.

Principal180 y Admin003 permanecen inmutables; nuevo destino principal181,
Admin3 y producto1.4.9. Sin aplicación a bases persistentes. Actualizar juntos
API/custodio público y Admin compatible con181 durante mantenimiento. Rollback
solo de artefactos compatibles con181; nunca downgrade de base ni recuperación
que cambie historia financiera. Evidencia final y capturas en
[SAVINGS_UX_CLOSURE](../../algocredito-admin/docs/SAVINGS_UX_CLOSURE.md).

## Corte anterior conservado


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

**Commits del propietario (paralelos, no de este agente).** Durante el cierre, el propietario
creó y publicó `10ad622` y `5abd466` («release AlgoCredito 1.4.9»). `10ad622` contiene la
versión **editada no certificada** de 180 (SQL `7b7b8266…`, baseline `9586279d…`); `5abd466`
restaura la certificada (SQL `f1c5adca…`, baseline `81a89873…`) junto con el orden corregido del
migrador. Una base que se hubiera actualizado con un paquete de `10ad622` tendría en su ledger el
checksum de la 180 editada y el migrador vigente la rechazaría (`checksum mismatch`): no se
conoce ningún paquete de ese commit y los de `artifacts/` (18:59/19:01) proceden de `5abd466`
limpio, con la 180 certificada. Verificar en el servidor que ninguna instalación aplicó
`10ad622`. Este agente no hizo commit, push ni tag.

**Defectos posteriores a `5abd466`, corregidos en el árbol (sin commit):**
`admin-deploy.sh restore-rehearsal` solo admitía respaldos Admin1/2 y rechaza Admin3
(`Schema Admin del respaldo no admitido: 3`): **el paquete `algocredito-admin-1.4.9` publicado
lo contiene** y su ensayo de restauración falla; corregido para aceptar cualquier versión hasta
la del paquete. `deployment-contract` en `5abd466` seguía exigiendo el orden anterior y falla;
ahora exige privilegios → verificación → privilegios efectivos, también en `restore.sh`. Los
arneses `admin-deploy-local` y de prefijos históricos fijaban 179; el de recuperación de cuentas
no simulaba la revisión Admin de una declaración renovada. Ningún cambio de SQL.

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

**Decisión del propietario (2026-10-31): se mantiene la política vigente.** La propuesta siguiente
se evaluó y **no se adopta**; no hay migración181 ni cambios de guardas financieras.

**Propuesta evaluada (no adoptada).**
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

Sobre la 180 certificada restaurada y el migrador corregido (clústeres desechables):
integridad del catálogo/manifiesto/checksum PASS; compatibilidad 40 rutas 140–179→180 y
negativos; instalación limpia; base vacía; historia v1/v2→180; matriz; prefijos históricos
153–179→180; 179→180 sembrado (clasificación); 178→179, 177→179 y 175→176; orden de privilegios
4/4 (RED/GREEN); backup/restore oficial; recuperación de cuentas con `restore.sh --into-env`
(280 tablas y secuencias idénticas, verify180 certificado, débito/intereses una sola vez);
Admin migración 1→2→3; Admin PostgreSQL 46/46; **PostgreSQL completo 1438 PASS/0 FAIL/4 SKIP**
(3 raíces Admin y 1 Linux, aparte), P0-1…P0-4 y Financial E2E incluidos; contratos de
despliegue; separación de roles, update/rollback, 31 rutas de fallo e instalación (Debian, bash5);
ensayo del paquete Admin 37/37 (paquete de ensayo con la corrección; el 1.4.9 publicado falla
en el ensayo de restauración); flujo/empaquetado Admin y par de releases PASS. Antes del
incidente, con la misma 180: focal 60/60, backend 1140/0/228, frontend 1548/1548, E2E
configuración Chromium 12/12 y WebKit 4/4 (sin cambios de código posteriores en esas capas).
Detalle en [TESTING](TESTING.md#elegibilidad-de-ahorro-decidida-por-admin--2026-10-31).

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

**GO técnico local** de instalación, upgrade (incluidos históricos), restauración y autorización
de ahorro con la 180 certificada y el migrador corregido: todas esas rutas verificadas.
**NO-GO productivo** hasta: commit revisado de las correcciones del árbol (admin-deploy, contrato y
arneses) y paquetes Admin nuevos (el `algocredito-admin-1.4.9` publicado no supera el ensayo de
restauración), confirmación de que ninguna instalación aplicó `10ad622`, inventario/respaldo
reales y ventana autorizada. La política de suspensión ya está decidida (se mantiene la vigente).
