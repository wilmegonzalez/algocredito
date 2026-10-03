# Entitlements canónicos — inventario previo y diseño

## A. Inventario previo (2026-10-03)

La búsqueda global cubre código, tests, SQL, scripts y documentación del repositorio;
excluye dependencias, compilados y backups. Se distinguen decisiones de producto,
metadatos comerciales, límites financieros y controles RBAC. No existe cliente
Flutter en este checkout: la API sí publica `mobileCapabilities`.

| Feature / límite | Backend | Frontend | Fuente actual | Problema previo |
|---|---|---|---|---|
| Escritura global / trial | `subscription-policy.service`, `subscription.middleware` | `SessionService.canWrite` | suscripción local o snapshot AlgoBack | Angular vuelve a decidir por precio, estado y fecha: bloquea FULL gratuito y gracia |
| Seis módulos opcionales | `plan-modules.middleware`, `plan-limits.service` | `plan-modules`, Session, interceptor, directiva, menú y componentes | `enabled_modules` remoto / `included_modules` local | middleware y proyección repiten selección de autoridad; claves y rutas duplicadas |
| Usuarios / asientos | `plan-limits.repository`, `users.service`, `auth-flow.service` | billing y controles por permiso | snapshot / trial / plan local; membresías activas | lectura del cupo repetida; ingreso conserva excepciones de propietario/recuperación |
| Clientes | `plan-limits.repository`, `customers.service` | billing; backend comunica bloqueo | snapshot / trial / local; todos los clientes | resolución repetida con préstamos y módulos |
| Sucursales | `plan-limits.repository`, `branches.service` | billing y permisos de sucursal | snapshot / trial / local; sucursales no archivadas | creación protegida por lock; requiere misma semántica de cupos |
| Préstamos activos | `loans.service`, `loan-limit.service` | billing | snapshot / trial / local; estados vivos | `external?.maxActiveLoans ?? 0` transforma ilimitado en cero; trial remoto sin contrato no comparte resolver |
| Productos de préstamo | `plan-limits.repository`, `products.service` | billing | snapshot / plan; productos activos | trial hereda cupo del plan; no inventar un cupo trial adicional |
| Reportes y análisis de cartera | router y RBAC; `portfolio-aging` es núcleo | mapa HTTP del interceptor | funcionalidad base, no comercial | Angular clasifica `portfolio-aging` como premium, en contradicción con backend |
| Contabilidad, fiscal, nómina y empleados | middleware de plan + RBAC + reglas propias | Session/directiva/componentes | seis módulos técnicos actuales | no crear un plan paralelo ni usar textos `features` como autorización |
| Mobile | `mobile-capabilities`, sesión, RBAC | no hay app móvil en este checkout | funciones base + permisos; readOnly de suscripción | no existe paywall MOBILE contractual; debe conservarse |
| Caja | guard de módulo contratado + `cash-module.middleware` | Session/cash guard/menú | entitlement y configuración `cashModuleEnabled` | configuración operativa y límites monetarios son controles independientes |
| Plan interno | catálogo/mapper/snapshot y políticas comerciales centralizadas | billingMode | AlgoBack real confirmado | no debe concederse por nombre ni precio; frontend aún lo bloqueaba por cero |
| Tiendas / administración / simulador DEV | verificación Apple/Google, M2M, simulador acotado | pantalla de administración DEV | fuentes verificadas locales / AlgoBack | son productores/visualizadores, no resolver paralelo en producción |

Las referencias restantes a `planCode`, nombres comerciales y `features` son
selección/display de catálogo, mappings técnicos, texto comercial, historia SQL
y fixtures. Los límites de efectivo, montos de productos, cartera, contabilidad,
fecha operativa y maker-checker no son cupos de suscripción y no se reemplazan.

## B. Arquitectura implementada

Se reutiliza `refreshSubscriptionAccess` para seleccionar la fuente oficial y
las transiciones existentes. Su resultado incorpora `EffectiveEntitlements`.
`getEffectiveEntitlements(client, tenantId)` es el acceso canónico para módulos,
cuotas y originación, siempre con contexto RLS y sin HTTP bajo locks.
Se mantiene el contrato previo como proyección de compatibilidad, con cobertura
de equivalencia antes de retirar APIs viejas.

El catálogo tipado de claves y fronteras reside en un único contrato backend;
el frontend consume una copia generada comprobada contra su origen. No contiene
precios, matrices de planes comerciales ni autorización por usuario.
El store Angular consume la proyección del servidor y no decide por precio o
nombre de plan. RBAC y capacidades de empresa continúan siendo independientes.

`subscription.entitlements` es un campo aditivo de las respuestas de sesión y
`GET /api/subscription`. Los campos existentes (`canWrite`, `planRestrictions`,
`includedModules`, `max*`, textos `features`) se conservan; los flags y los cupos
canónicos se proyectan desde la misma selección. No cambia el contrato externo
AlgoBack ni el schema 145. El middleware de escritura comparte el resultado por
petición con el middleware de módulos. Las altas vuelven a resolver bajo lock.

## C. Feature catalog y semántica

| Clave | Semántica |
|---|---|
| `accounting` | Contabilidad, operaciones y capa fiscal existentes |
| `payroll` | Nómina |
| `employees` | Empleados |
| `collections` | Cobranza, metas y rutas de cobranza dentro de préstamos |
| `portfolio` | Gestión, transferencias, historia y tasas de cartera |
| `cash` | Módulo contratado de Caja/conciliación; también rige la capacidad operativa de empresa |
| `reporting` | Reportes del núcleo; sin paywall adicional inventado |
| `mobile` | Capacidad base de la API móvil, con los mismos guards y RBAC |
| `multi_branch` | Capacidad derivada: `branches > 1` o ilimitado; no sustituye el límite de creación |

Las seis primeras conservan exactamente las claves oficiales de `modulos`.
Las tres últimas describen capacidades existentes; no se envían ni se exigen
como módulos nuevos a AlgoBack. Las claves técnicas nunca se deducen de textos
comerciales. Un string desconocido nunca autoriza.

`features` significa incluido en la capacidad contratada, no permiso individual
ni permiso de escritura. `canWrite` agrega vigencia/estado de la suscripción.
Un módulo excluido puede consultarse conforme a la regla vigente; para mutarlo
se exigen inclusión, escritura habilitada y RBAC. Cancelación/suspensión no
borra datos ni transforma consulta en autorización de cambios.

`EffectiveEntitlements` versión 1 contiene fuente, código informativo, estado,
features booleanas completas, cinco cupos, ámbito TRIAL/PLAN, permiso global
de escritura, razón de bloqueo, frescura y fecha de confirmación. Cupo `null`
significa ilimitado; ausente, inválido o negativo falla cerrado. Una fuente
indisponible expone cupos cero, nunca ilimitados.

Fuentes: ALGOBACK_SUBSCRIPTION, REGISTRATION_TRIAL, LOCAL_LEGACY,
DEVELOPMENT_SIMULATION, ON_PREMISES y UNAVAILABLE. LEGACY_BACKEND_PROJECTION
existe solo para adaptar respuestas antiguas en UX durante la transición.

## D. Resolver backend y disponibilidad

`getEffectiveEntitlements(client, tenantId)` recibe un PoolClient ya situado en
el contexto RLS y un tenant de sesión/configuración confiable. Reutiliza
`refreshSubscriptionAccess`, que selecciona autoridad y estado existentes.
No consulta HTTP dentro de una transacción de negocio. Los helpers canónicos
son `canUseFeature`, `assertFeature`, `assertWritableEntitlements`,
`evaluateEntitlementLimit` y `assertLimit`.

AlgoCrédito almacena catálogo proyectado, mapping técnico y snapshots
confirmados e inmutables con fingerprint y `confirmedAt`. No almacena una
suscripción web falsa ni deriva derechos del catálogo público.

- Catálogo: `ALGOBACK_CATALOG_TTL_SECONDS`, 300 segundos por defecto.
  Un fallo conserva el último catálogo validado para lectura. Contratación y
  cambio comercial exigen confirmación fresca y fallan cerrados si no existe.
- Snapshot: `ALGOBACK_PLAN_CATALOG_FRESH_MS`, 6 horas por defecto. El middleware
  de escritura intenta refrescar antes de abrir la transacción de negocio.
- Antigüedad máxima: `ALGOBACK_ENTITLEMENT_MAX_AGE_MS`, 7 días por defecto.
  Durante STALE puede conservarse la autorización confirmada, según estado;
  después se deniega escritura. Lecturas mantienen la regla vigente.
- `cancelada_pendiente` conserva escritura hasta la fecha de cobro/fin vigente,
  inclusive según la función existente; suspendida, cancelada, expirada y vencida
  no escriben. No se añadió scheduler ni período de gracia comercial nuevo.
- Registro AlgoBack sin contrato: conserva prueba local vigente, identificada
  por ausencia de contrato/intento remoto, no por precio gratuito. Un link
  PENDING vacío antes del precheck no retira la prueba; un ID remoto, estado
  avanzado o cualquier operación CREATE_SUBSCRIPTION exige confirmación remota.
- ON_PREMISES: configuración backend sin suscripciones conserva módulos/cupos
  completos; RBAC y reglas operativas siguen aplicando.
- Simulador DEV: solo bajo configuración ya acotada a development/test y LOCAL;
  no se usa para FULL interno ni se habilita en producción.

Código de plan/módulo incompatible o cupos inválidos no generan autorización.
INTERNAL_FULL obtiene el resultado desde su snapshot ordinario: su nombre
solo pasa la validación técnica de códigos soportados, nunca concede módulos.

## E. Frontend

`EntitlementsService` consume la señal en memoria de SessionService y ofrece
`has(feature)`, `limit(resource)`, `canWrite()` y `writeState(feature)`.
SessionService conserva wrappers por compatibilidad; menú, interceptor, guards
de permisos, directiva y componentes pasan por el mismo store. Billing presenta
cupos/features canónicos cuando existen. No compara precio, fecha o nombre
comercial para autorizar UX; vigencia y estados los decide backend.

Una proyección canónica parcial/desconocida bloquea acciones y no cae a un
fallback más permisivo. Si el campo está ausente, adapta exclusivamente los
flags/cupos de la respuesta antigua del backend. Errores backend que marcan
consulta también bloquean el store. No persiste tokens ni entitlements en disco.

El contrato técnico está en `backend/src/shared/entitlements.contract.ts`; su
vista frontend es generada. Para sincronizar tras editar ese contrato:

```bash
node frontend/scripts/sync-entitlements-contract.mjs
cd frontend
npm run check:entitlements
```

`verify` y `prebuild` detectan drift; una prueba backend también compara origen
con archivo generado. Cambios de valores comerciales no requieren regenerarlo.
Las fronteras API ya son las mismas en ambos lados: `portfolio-aging` y workouts
permanecen núcleo, conforme al backend vigente.

## F. Límites y errores

| Cupo | Conteo backend |
|---|---|
| users | Membresías activas; el ingreso ordena asientos por antigüedad con propietario primero |
| clients | Todos los clientes existentes |
| activeLoans | Préstamos en los estados vivos canónicos; liquidar libera cupo |
| branches | Sucursales no archivadas |
| loanProducts | Productos activos; en trial hereda cupo del plan |

Altas/reactivaciones: lock de suscripción, resolución, conteo posterior y
comparación dentro de la transacción. Se conserva la protección ante dos altas
simultáneas del último cupo. Nunca se acepta el consumo del navegador.

Se conservan `TRIAL_*_LIMIT` / `PLAN_*_LIMIT` (403), `MODULE_NOT_IN_PLAN` (402),
`SUBSCRIPTION_READ_ONLY` (402) y `ALGOBACK_ENTITLEMENT_UNAVAILABLE` (503).
La API genérica `assertLimit` usa `ENTITLEMENT_LIMIT_REACHED` (403), con recurso,
consumo, cupo y ámbito. Originación conserva sus errores de dominio actuales.
El propietario puede entrar para recuperación/facturación conforme a las reglas
existentes de asientos; esto no habilita módulos ni escritura de un plan bloqueado.
Los límites monetarios de Caja/productos y restricciones contables no se mezclan
con los cupos de suscripción.

## G. Archivos modificados por esta centralización

Excluye cambios previos del plan interno y cambios ajenos/concurrentes de
contabilidad, navegación y deployment.

- `backend/src/shared/entitlements.contract.ts`
- `backend/src/modules/subscriptions/effective-entitlements.policy.ts`
- `backend/src/modules/subscriptions/effective-entitlements.service.ts`
- `backend/src/modules/subscriptions/subscription-policy.service.ts`
- `backend/src/modules/subscriptions/subscription.middleware.ts`
- `backend/src/modules/subscriptions/plan-modules.middleware.ts`
- `backend/src/modules/subscriptions/plan-limits.service.ts`
- `backend/src/modules/subscriptions/plan-limits.repository.ts`
- `backend/src/modules/subscriptions/algoback/algoback.schemas.ts`
- `backend/src/modules/auth/auth-flow.service.ts`
- `backend/src/modules/loans/loan-limit.service.ts`
- `backend/src/modules/loans/loans.service.ts`
- `frontend/src/app/shared/models/entitlements.contract.ts`
- `frontend/src/app/shared/models/auth-session.models.ts`
- `frontend/src/app/core/entitlements.service.ts`
- `frontend/src/app/core/entitlements.service.spec.ts`
- `frontend/src/app/shared/ui/entitlements-ui.spec.ts`
- `frontend/src/app/core/session.service.ts`
- `frontend/src/app/core/plan-modules.ts`
- `frontend/src/app/features/subscription/models/subscription.models.ts`
- `frontend/src/app/features/subscription/pages/subscription.page.ts`
- `frontend/package.json`
- `frontend/scripts/sync-entitlements-contract.mjs`
- `backend/test/effective-entitlements.test.ts`
- `backend/test/postgres-effective-entitlements.test.ts`
- `backend/test/postgres-internal-full-plan.test.ts`
- `backend/test/algoback-catalog.test.ts`
- `backend/test/identity-client-trial.test.ts`
- `backend/test/plan-catalog-consistency.test.ts`
- `backend/test/plan-limits.test.ts`
- `deployment/tests/upgrade-144-145.test.sh`
- `backend/docs/ALGOBACK_ENTITLEMENTS_P1.md`
- `backend/docs/integrations/algoback-plan-contract.md`
- `backend/docs/integrations/effective-entitlements.md`
- `docs/ARCHITECTURE.md`
- `docs/DECISIONS.md`
- `docs/INVARIANTS.md`
- `docs/TESTING.md`
- `docs/PROJECT_STATE.md`

## H. Tests y evidencia

- Backend: build y 931 pruebas correctas; 132 pruebas PostgreSQL omitidas en
  la suite sin DB, no contadas como PASS.
- PostgreSQL temporal: 16 casos runtime (plan interno y resolver canónico) y
  44 casos de regresión con fixtures y rol sin BYPASSRLS. Incluye llamadas HTTP
  directas, cupos alcanzados/libres, fuentes, estados, RLS, snapshots expirados,
  FULL gratuito, trial y préstamos/concurrencia.
- Frontend: 1091 pruebas correctas, incluida integración DOM de bloqueo por
  feature/revocación; typechecks app/spec, contrato generado y
  build producción. El chequeo general de arquitectura sigue fallando por el
  `any` preexistente de `financial-reporting.models.ts:36`, ajeno al refactor.
- Sin modificación de upgrades publicados ni nuevas migraciones para este
  refactor; la regresión también comprueba preflight/upgrade/verify 144→145.
- No se ejecutó E2E contra AlgoBack real ni se realizaron pagos/asignaciones
  remotas. Las respuestas externas usadas son fixtures.

Comandos dirigidos y reproducibles:

```bash
cd backend
npm run build
npm run test:build
cd ../frontend
npm run typecheck
npm run typecheck:spec
npm run check:entitlements
npm test -- --watch=false --browsers=ChromeHeadless
npm run build -- --configuration production
cd ..
bash deployment/tests/upgrade-144-145.test.sh
```

## I. Deuda restante

- Mantener temporalmente campos/predicados públicos antiguos y el adaptador UX
  para consumidores que aún no usan `subscription.entitlements`; retirarlos solo
  después de migrar y comprobar consumidores, incluido Flutter fuera de este repo.
- El servidor de AlgoBack y la asignación/E2E real del plan interno siguen siendo
  externos. No se certifican sus controles con fixtures del consumidor.
- Arquitectura frontend: `any` contable preexistente; no se cambia en esta tarea.
- La revocación remota durante una caída conserva la ventana de caché vigente;
  este refactor no promete revocación instantánea ni altera ese contrato.

No hubo commit, push, tag ni deploy.
