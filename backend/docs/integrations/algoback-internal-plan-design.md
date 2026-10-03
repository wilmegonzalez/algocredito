# Plan interno FULL real — AlgoCrédito / AlgoBack

Estado del checkout: soporte implementado en AlgoCrédito el 2026-10-03.
No se creó ni asignó una suscripción contra AlgoBack real. Este repositorio
contiene el consumidor AlgoCrédito; la implementación y operación del servidor
AlgoBack no están presentes. Las respuestas externas de las pruebas son fixtures.

## Modelo y arquitectura

El catálogo firmado `GET /api/w/planes` sigue siendo la única fuente. Admite
los cuatro planes comerciales y, opcionalmente, `internal_full`. El nombre
local del mapping es `INTERNAL_FULL`. Usa la misma forma del objeto Empresarial,
con los tres precios en cero, cinco límites `null` y los seis módulos:
`collections`, `portfolio`, `cash`, `accounting`, `employees`, `payroll`.
No se exigen campos nuevos a AlgoBack ni se deduce un acceso interno de un
precio cero en cualquier plan. Los comerciales siguen exigiendo precios positivos.
El detalle remoto del interno exige monto cero y `proximo_cobro: null`.

La política de selección y presentación está centralizada en
`plan-catalog.contract.ts`. `internal_full` es legible, pero no contratable por
clientes. `/api/plans`, su refresco para clientes y las recomendaciones de upgrade
solo proyectan los cuatro códigos comerciales. `plans.is_listed=false` protege
la proyección local. La fila de plan y el mapping son referencias del catálogo;
la migración no crea suscripciones, vínculos, snapshots ni acceso efectivo.

La suscripción interna usa `billing_authority=ALGOBACK` y el mismo snapshot
confirmado que los demás planes. Los guards, límites, módulos y permisos no
tienen excepciones por su código. FULL incluye las funcionalidades base y los
seis módulos; siguen aplicándose permisos, RLS, maker-checker, transacciones,
idempotencia y todas las reglas de negocio. Un módulo habilitado no levanta
restricciones financieras ajenas a suscripciones.

## Contratación y administración

El cliente no puede contratar ni cambiar hacia el plan interno por código o ID.
Se rechaza en servicio/repositorio y en los schemas de comandos S2S, antes del
POST remoto. Cuando el plan actual es interno, se rechazan cambios de plan,
cancelación, reactivación y primer cargo comerciales. Esas acciones consultan
el estado remoto reciente, por lo que una selección vista en una UI antigua
no basta para autorizar el comando. La capa durable de cobros también bloquea
un target interno confirmado.

AlgoBack debe crear/asignar la suscripción real mediante su administración.
Para vincularla inicialmente o confirmar un cambio administrativo, el control
interno autenticado puede usar:

`POST /internal/platform/tenants/:tenantId/subscription/algoback-link`

Cuerpo: `externalSubscriptionId` entero positivo y `reason` obligatorio.
Reutiliza la autenticación de máquina existente: HMAC de método, ruta y cuerpo,
nonce, timestamp, actor externo firmado e Idempotency-Key. No admite sesión,
Bearer, cookies ni DPoP de clientes. No añade credenciales nuevas ni una acción
administrativa en el frontend. La API interna permanece desactivada si su
configuración existente no la habilita.

Antes de escribir, consulta GET de suscripción y catálogo. El `tenant_id`
remoto debe estar presente y coincidir con el cliente externo previamente
vinculado; un ID de otra empresa se rechaza. Dentro de la transacción confirma
que el vínculo no cambió, bloquea comandos pendientes y rechaza sustituir un
ID remoto existente por otro. Guarda proyección, entitlement y auditoría juntos.
Repetir la solicitud conserva la idempotencia y no crea una segunda suscripción.
Este endpoint no asigna planes en AlgoBack: solo confirma datos que ya existen allí.

## UI y revocación

Billing expone `billingMode: INTERNAL`; es una política de presentación de
AlgoCrédito, no un campo nuevo del contrato AlgoBack ni un permiso de módulos.
La pantalla muestra «Acceso interno» y consumo ilimitado. No ofrece planes,
cambio, cancelación/reactivación comercial, tarjetas, primer cargo, precio cero
como oferta ni datos de recurrencia. Si el acceso está revocado, presenta modo
consulta sin anunciar un plan gratuito ni ofrecer reactivación comercial.

Cancelar o sustituir administrativamente la suscripción remota reemplaza el
snapshot mediante la reconciliación ordinaria; no se borra información ni quedan
privilegios locales. Un cambio a plan comercial recupera sus módulos, cupos y UI.
El endpoint interno permite forzar la confirmación después de cada cambio
administrativo. Sin esa confirmación, rige la antigüedad máxima de caché existente;
no se promete revocación instantánea durante una indisponibilidad remota.

## Auditoría

`internal_platform_audit_log` conserva cliente de máquina, actor firmado,
tenant, fecha, motivo, Idempotency-Key y plan/estado anterior y confirmado.
`ALGOBACK_ENTITLEMENT_CONFIRMED` conserva plan/estado anterior y nuevo, ID
remoto y huella del catálogo para seguir cambios y revocaciones reconciliados.
No registra credenciales, tokens ni datos de tarjeta.
La identidad del administrador que asignó el plan en AlgoBack debe ser auditada
por AlgoBack; el actor de una confirmación local no demuestra por sí mismo quién
hizo esa asignación remota.

## Datos y pruebas

Schema 145 incorpora el plan técnico oculto, mapping y constraints de precios,
FULL y autoridad remota. Impide asignación local y publicación en tiendas.
Incluye preflight, verify y baseline canónico v145, y actualiza la versión
esperada. Los upgrades publicados no se modificaron. Las verificaciones
históricas ahora cuentan el subconjunto comercial y la 145 comprueba el interno.

Validación del checkout:

- Backend: build y 925 pruebas unitarias correctas; 131 PostgreSQL omitidas
  en la suite sin DB, no contadas como PASS.
- PostgreSQL real: 9 casos del plan interno con privilegios runtime y RLS;
  24 casos existentes de catálogo/lifecycle con fixtures y rol sin BYPASSRLS.
- Frontend: 89 specs del módulo de suscripciones, typecheck app/spec y build
  de producción correctos. La suite
  completa pasó inicialmente 1081 casos; después de cambios concurrentes del
  menú contable, la última ejecución dio 1078 correctas y 3 fallos AppShell:
  sus specs todavía buscan el enlace «Contabilidad» sustituido por el nuevo menú.
  Esos archivos no se modificaron como parte del plan interno.
  El chequeo adicional `check:architecture` falla por un `any` preexistente en
  `features/accounting/models/financial-reporting.models.ts:36`; se conserva
  fuera del alcance de suscripciones y no se reporta ese chequeo como PASS.
- Baseline v145, instalación limpia, upgrade 144→145 repetible y matriz
  de migraciones/linaje/checksums correctos.

El test interno verifica catálogo público, contratación directa rechazada,
API administrativa firmada y rechazo de otro tenant, entitlements/módulos,
límites, billing, guardas PostgreSQL y revocación. Las specs DOM verifican
ocultamiento de controles y regreso a la presentación comercial.

## Pendientes externos y riesgos

AlgoBack debe publicar `internal_full` con el objeto contratado, permitirlo en
el GET de suscripción y administrarlo con autorización y auditoría server-side.
Debe excluirlo de sus propios catálogos públicos y comandos de cliente, y su
scheduler debe omitir cobros y tarjeta obligatoria. Esos controles no pueden
implementarse ni verificarse dentro del consumidor AlgoCrédito. Falta E2E con
el servidor AlgoBack real; las pruebas locales no certifican su configuración.
No hubo commit, push, tag, deploy ni operación de pago real.

## Archivos del cambio

Listado del alcance interno FULL; excluye cambios ajenos ya presentes o concurrentes.
El backup canónico se genera localmente y sigue la convención de artefactos ignorados.

- `backend/docs/ALGOBACK_BILLING_FINAL.md`
- `backend/docs/integrations/algoback-internal-plan-design.md`
- `backend/docs/integrations/algoback-plan-contract.md`
- `backend/src/core/config/environment.ts`
- `backend/src/core/http/database-guard-catalog.ts`
- `backend/src/modules/internal-platform/internal-platform.controller.ts`
- `backend/src/modules/internal-platform/internal-platform.routes.ts`
- `backend/src/modules/internal-platform/internal-platform.schemas.ts`
- `backend/src/modules/internal-platform/internal-platform.service.ts`
- `backend/src/modules/platform/platform.service.ts`
- `backend/src/modules/subscriptions/algoback/algoback-catalog.mapper.ts`
- `backend/src/modules/subscriptions/algoback/algoback-catalog.repository.ts`
- `backend/src/modules/subscriptions/algoback/algoback-catalog.service.ts`
- `backend/src/modules/subscriptions/algoback/algoback-catalog.types.ts`
- `backend/src/modules/subscriptions/algoback/algoback-provisioning.repository.ts`
- `backend/src/modules/subscriptions/algoback/algoback-provisioning.service.ts`
- `backend/src/modules/subscriptions/algoback/algoback.repository.ts`
- `backend/src/modules/subscriptions/algoback/algoback.schemas.ts`
- `backend/src/modules/subscriptions/plan-catalog.contract.ts`
- `backend/test/fixtures/algoback-plans-contract.fixture.ts`
- `backend/test/internal-full-plan.test.ts`
- `backend/test/internal-platform.test.ts`
- `backend/test/plan-catalog-consistency.test.ts`
- `backend/test/postgres-algoback-catalog.test.ts`
- `backend/test/postgres-internal-full-plan.test.ts`
- `database/README.md`
- `database/algocredito_baseline.json`
- `database/algocredito_baseline_v145.backup`
- `database/algocredito_baseline_v145.backup.sha256`
- `database/algocredito_baseline_v145.backup.version`
- `database/algocredito_preflight_145_internal_full_plan.sql`
- `database/algocredito_upgrade_145_internal_full_plan.sql`
- `database/algocredito_verify_107_algoback_catalog_entitlements.sql`
- `database/algocredito_verify_110_definitive_plans.sql`
- `database/algocredito_verify_112_remove_legacy_plans.sql`
- `database/algocredito_verify_137_algoback_annual_price_rounding.sql`
- `database/algocredito_verify_145_internal_full_plan.sql`
- `deployment/tests/upgrade-144-145.test.sh`
- `docs/ARCHITECTURE.md`
- `docs/DECISIONS.md`
- `docs/INVARIANTS.md`
- `docs/PROJECT_STATE.md`
- `docs/TESTING.md`
- `frontend/src/app/features/subscription/models/subscription.models.ts`
- `frontend/src/app/features/subscription/pages/subscription.page.html`
- `frontend/src/app/features/subscription/pages/subscription.page.spec.ts`
- `frontend/src/app/features/subscription/pages/subscription.page.ts`
