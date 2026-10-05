# Arquitectura — índice operativo

El core financiero existente tiene estado **FINANCIAL CORE PROTECTED** por su
semántica certificada, no por congelación de paths. La
[política documental](FINANCIAL_CORE_PROTECTED_BASELINE.md) y el
[inventario de impacto](FINANCIAL_CORE_SCOPE.json) indican qué debe preservarse;
los cambios de plataforma separados que no alteran semántica financiera pueden
realizarse normalmente. No se añaden motores, componentes de runtime ni gates
técnicos para esta protección.

Estado y versiones: [PROJECT_STATE.md](PROJECT_STATE.md). Arquitectura detallada
vigente: [ARQUITECTURA_PLATAFORMA.md](../backend/docs/ARQUITECTURA_PLATAFORMA.md).

## Capas

| Capa | Propiedad |
| --- | --- |
| Angular | Presentación, interacción, estado de pantalla y validación útil |
| Express/TypeScript | HTTP, autorización, casos de uso y transacciones |
| PostgreSQL | Datos, restricciones, RLS/FORCE RLS, locks, auditoría e integridad |
| Deployment | Artefactos, configuración root-only, migración, backup y readiness |

Ruta interna: `routes → controllers → services → repositories → PostgreSQL`.
Controladores no contienen SQL ni reglas de negocio. Una operación que toca
varios dominios posee una transacción única y un solo `PoolClient`.

## Tenancy y seguridad

`CLOUD` es multi-tenant; `ON_PREMISES` conserva columnas, contexto y RLS aunque
use tenant fijo. Backend obtiene tenant desde sesión/configuración confiable;
cliente nunca envía tenant efectivo. Consultas tenant-owned usan alcance tenant
y contexto RLS. No usar `BYPASSRLS`.

Sesiones, DPoP, MFA, autorización contextual, auditoría e idempotencia cruzan
dominios. Fecha operativa y zona horaria vienen de empresa/backend.

## Passkeys / WebAuthn

Passkeys se integran al login/sesiones DPoP existentes; no crean otro RBAC ni
métodos financieros. Identidad global `users` posee credenciales y challenges
WebAuthn (schema146). Tenant/membership/permisos se resuelven con la política
existente después de verificar firma, RP/origin y UV server-side. Challenges
ligados a DPoP, de un uso; selección inicial multiempresa conserva un ticket
verificado, consumido en la transacción que emite sesión. Password+TOTP sigue
vigente. `authentication` opcional en la respuesta de sesión expresa método,
phishingResistant y recent-auth persistidos, nunca autoridad del frontend.

`/api/auth/passkeys` expone login/options y login/verify anónimos con DPoP
inicial; listado, registro, step-up, renombre y revocación requieren sesión.
RP/origins vienen de `WEB_URL` configurado en backend, no de headers arbitrarios.
Registro/gestión exige autenticación fuerte reciente y máximo4 por identidad.
Revocación conserva historia e invalida sesiones por auth_version global.
Contrato de rutas, seguridad y validación:
[Passkeys/WebAuthn](../backend/docs/PASSKEYS_WEBAUTHN.md).

## Datos y workers

Servicios escriben hechos y auditoría dentro transacción; outbox/eventos
persistidos desacoplan notificaciones. Fallo de notificación no revierte hecho
financiero confirmado. Workers consumen trabajo persistido, no decisiones del
frontend.

Los códigos de altas de empleados salen de `nextEmployeeCode` en el repository,
dentro de la transacción del servicio. Un lock empresa/año serializa las altas;
RLS y la unicidad existente conservan el aislamiento. Detalle del formato y
compatibilidad histórica: [Empleados y nómina](../backend/docs/EMPLEADOS_Y_NOMINA.md#código-del-empleado).
El PATCH de expediente rechaza campos de remuneración; cambiar salario
conserva su endpoint, permiso, fecha de efecto y motivo específicos.

La actualización `PATCH /api/organization-settings` exige `policyChangeReason`
recortado, de 1 a 1000 caracteres; el backend valida y audita el cambio.
Si la identidad legal ya está declarada o se declara en esta petición,
`legalName` es obligatorio; su ausencia devuelve 422 antes de llegar al CHECK
de PostgreSQL.

## Integraciones

Cierre y control contable (schema 144) expone bajo `/api/accounting` cierre
anual (`year-end`, `year-end/preview`, `year-end/closes`, reverso), adopción de
la contabilidad (`adoptions`, integridad, aprobación con doble firma y
reconstrucción por lotes), tablero de conciliación (`reconciliation-dashboard`),
salud (`health`), auditoría y soportes de asiento (`entries/:entryId/audit`,
`supports`) y política de conservación (`retention`). Todo es de la empresa
entera (exige vista de todas las sucursales). Modelo en
`backend/docs/CONTABILIDAD_MODELO.md`.

Estados financieros (schema 143) exponen `GET /api/accounting/financial-statements/:statement`
(situación, resultados, patrimonio, flujo, comprobación, diario, mayor, auxiliar
de cartera) con fechas, comparativo, acumulado, moneda, escala y dimensiones;
drill-down `/:statement/lines/:lineId/accounts` y `/accounts/:accountId/lines`
(con la operación original); exportación `/:statement/export` (PDF/XLSX con la
infraestructura de reportes) y configuración bajo
`/api/accounting/financial-reporting`.

Capa fiscal (schema 142) expone bajo `/api/accounting/fiscal` perfil
tributario, códigos, tratamientos por concepto, secuencias NCF/e-NCF,
comprobantes (desde cobro, de proveedor, manuales y anulación), formatos
606/607/608/609 con vista previa, exportación TXT con SHA-256 y registro de
presentación, IR-2 (líneas, mapeos, ajustes, reporte) y conciliaciones fiscal ↔
contable. Configuración, formatos e IR-2 exigen vista de toda la empresa.

Contabilidad operativa (schema 141) expone bajo `/api/accounting` mapeos de
banco, gastos con pago directo o por cuenta por pagar, pago bancario de nómina
y conciliación por línea de diario. Caja recibe `bankAccountId` para traslados
bancarios y `expenseId` para egresos de gasto autorizado. El backend deriva
tenant, cuentas y dimensiones del origen dentro de una transacción.


AlgoBack es frontera externa de suscripción/entitlements. Contrato específico:
[algoback-plan-contract.md](../backend/docs/integrations/algoback-plan-contract.md).
Precios SaaS no se mezclan con dinero de préstamos. Detalle:
[ALGOBACK_BILLING_FINAL.md](../backend/docs/ALGOBACK_BILLING_FINAL.md).
Antes de contratar, Angular crea una payment-session `elegir_tarjeta` y el
navegador consulta directamente los métodos activos de AlgoBack. Una lista no
vacía permite continuar la UX; antes de crear una suscripción, el backend
consulta con firma `GET /api/w/clientes/:tenant_id/metodo-pago` y solo ejecuta
`POST /api/w/suscripciones` si `apta_para_cobro` es verdadero. AlgoBack devuelve
la tarjeta que cobraría (predeterminada o, si no hay, la activa más reciente)
y su condición de vencimiento. Esta respuesta no se persiste ni se acepta
desde el navegador. Verificación y creación son dos llamadas separadas, no una
operación atómica. Los métodos del tenant se muestran separados de
`tarjeta_recurrente`, que proviene del GET de la suscripción. El alta usa
`agregar_tarjeta`; la eliminación usa una sesión nueva `eliminar_tarjeta` y
`DELETE /pago-externo/metodos-pago/:id` directamente desde el navegador.
AlgoBack aplica las restricciones y la UI actualiza la lista tras un borrado.
`GET /subscription/billing` expone `chargeStatus` desde
`GET /api/w/suscripciones/:id` cuando AlgoBack responde: intentos fallidos,
último error y estado del último pago. Si la consulta falla, el campo es `null`;
el estado confirmado de la suscripción conserva su procedencia remota.
`POST /subscription/billing/charge-first` permite al propietario pedir el
primer cargo después de confirmar tarjeta recurrente. Reutiliza la operación
durable y la clave idempotente para cualquier reintento. La respuesta de
billing indica `canChargeNow` solo antes de la primera fecha automática.
La preparación local de un link PENDING sin ID ni intento de alta remoto no
retira la prueba vigente si falla el precheck. Billing sincroniza diferencias
de tarjeta/ciclo/fecha/importe confirmadas en #4 y cierra comandos de estado
pendientes solo ante el estado remoto esperado. Matriz y alcance local:
[billing-e2e-matrix.md](../backend/docs/integrations/billing-e2e-matrix.md).

Schema 145 admite opcionalmente `internal_full` desde el mismo
`GET /api/w/planes` y GET de suscripción: cero precios, seis módulos y cinco
límites ilimitados. El entitlement confirmado usa los guards existentes.
El catálogo público y las recomendaciones filtran el subconjunto comercial;
los comandos de cliente rechazan seleccionar el interno y modificar/cobrar
una suscripción interna. Billing expone `billingMode` para la presentación.
`POST /internal/platform/tenants/:tenantId/subscription/algoback-link`
reutiliza la autenticación M2M firmada para confirmar una suscripción ya real,
verifica la identidad del cliente remoto y registra actor/motivo en transacción.
No crea ni asigna el plan en AlgoBack. Contrato y pendientes del servidor externo:
[algoback-internal-plan-design.md](../backend/docs/integrations/algoback-internal-plan-design.md).

La sesión y `GET /api/subscription` incorporan `subscription.entitlements`
versión 1, sin retirar los campos anteriores. `getEffectiveEntitlements`
reutiliza la selección de autoridad de `refreshSubscriptionAccess`; módulos,
recursos, asientos y originación consumen sus features/cupos. Los locks y conteos
permanecen en backend. Angular usa `EntitlementsService`, con el catálogo tipado
generado desde el contrato backend, y no recalcula acceso por precio o plan.
Inventario, claves, fuentes, TTL, errores y pruebas:
[effective-entitlements.md](../backend/docs/integrations/effective-entitlements.md).

## Transporte HTTP y readiness de deployment

Nginx posee HSTS, X-Frame-Options DENY, nosniff, Referrer-Policy y
Permissions-Policy en las respuestas públicas. En API oculta sus equivalentes
upstream y emite una copia explícita; no hereda la CSP del frontend. El backend
posee la CSP de cada documento API y los demás headers de Helmet; Nginx transmite
esa CSP una sola vez y aplica fallback restrictivo sólo a errores sin upstream.
Los locations API/interno deshabilitan gzip; estáticos conservan compresión.

Update, status, verify y gate comparten el parser de health: HTTP 2xx y objeto
JSON `status:"ok"`. Update espera systemd activo con presupuesto 90 s/intervalo
2 s configurables; verificadores one-shot limitan la petición a 10 s. Rollback
nunca revierte schema y sólo reactiva una versión compatible.
Evidencia local y límites respecto al servidor:
[production-operational-closure.md](../deployment/reports/production-operational-closure.md).

## Documentación profunda reutilizada

- Caja: [docs/cash/README.md](../backend/docs/cash/README.md).
- Contabilidad: [CONTABILIDAD.md](../backend/docs/CONTABILIDAD.md).
- Seguridad de sesión: [SEGURIDAD_SESIONES_DPOP.md](../backend/docs/SEGURIDAD_SESIONES_DPOP.md).
- DB/baseline: [README.md](../database/README.md).
- Despliegue: [deployment/README.md](../deployment/README.md).

No sustituyas esos manuales con este índice; úsalos solo cuando tarea toque su
dominio.


## Core de préstamos — P0-1 (2026-10-04)

Se mantiene un único motor de calendario y reparto. El cobro usa los estados
vivos canónicos, excluye mora del importe aplicado al calendario y conserva
método/cargos al recalcular por abono a capital o cambio de tasa. Payoff por
capital con cargos pendientes devuelve `PRINCIPAL_CHARGES_PENDING` (409);
no inserta pago y la previsualización informa el bloqueo.

`POST /api/workouts/:id/apply` conserva alcance de cartera y vuelve a leer
saldo/términos después del lock. Un origen cambiado cancela la solicitud
aprobada, audita `LOAN_WORKOUT_CANCELED` y responde `SOURCE_CHANGED` (409),
sin crear sucesor. Se requiere una nueva solicitud/aprobación. Reintentos de
solicitud usan huella en el snapshot existente; contenido distinto o huella
histórica ausente devuelve `IDEMPOTENCY_CONFLICT` (409).

Void rechaza dependencias posteriores con
`PAYMENT_HAS_LATER_DEPENDENCIES` (409). Condonar mora sobre préstamo cerrado
rechaza `LOAN_NOT_LIVE` (409). No se añaden endpoints ni estados de préstamo.
En ejecución de amortización, `paidAmount`/`remainingAmount` corresponden al
calendario; `paidLateFee` se presenta separado. Los timestamps de aplicación
críticos se toman tras locks; los snapshots se ordenan por el cobro aplicado.
Detalle y límites: [auditoría del core](../backend/docs/LOAN_CORE_P0_AUDIT.md).


## Contratos reforzados de Caja — P0-2 (2026-10-04)

Sin nuevos endpoints, tablas ni schema. El API de sesiones elegibles refleja
la obligación existente: CASH exige sesión cuando Caja está habilitada,
incluso para owner; el modo directo bancario conserva su política.
El esperado de una sesión incluye cobros confirmados aunque posteriormente
se desactive su método.

Movimientos y solicitudes de transferencia comparan el contenido persistido
al reutilizar su clave: un comando distinto devuelve `409 IDEMPOTENCY_CONFLICT`.
Submit guarda clave/huella dentro del snapshot de cierre actual y devuelve
el mismo cierre al repetir una declaración idéntica bajo lock. No se
reescriben snapshots históricos sin clave. El replay conserva permisos y
no admite una nueva operación en una sesión cerrada.

`daily-summary` cuenta pagos anulados en la fecha local de su reverso y
los estados no cerrados canónicos de diferencias. No es un nuevo libro
universal de ingresos/egresos. Los pagos ligados a sesión son ya su hecho
monetario; no se crea un movimiento manual duplicado.
Detalle y boundary contable: [P0-2](../backend/docs/cash/CASH_P0_2_AUDIT.md).

## Contratos de libros contables — P0-3 (2026-10-04)

Se conservan las rutas GET `/api/accounting/ledger` y
`/api/accounting/journal`. Añaden query opcional `currency` validada por el
schema existente y respuesta `currency` efectiva. Sin filtro, backend usa
`accounting_settings.base_currency`. Apertura, saldo corrido, líneas, totales
y paginación son de esa moneda; no hay una conversión FX nueva. El balance
existente sigue agrupando por moneda. Angular propaga la selección/navegación.

POST `/api/accounting/exports` mantiene su contrato y filtro de moneda, pero
un rango mixto sin elegir moneda devuelve 409
`ACCOUNTING_EXPORT_CURRENCY_REQUIRED` antes de persistir lote o marcar
asientos. No se creó otro exportador ni se alteraron lotes históricos.

POST `/api/accounting/journal-entries` conserva Idempotency-Key y documento
DRAFT: replay compara actor/cabecera/líneas normalizadas bajo lock;
incompatibilidad devuelve 409 `IDEMPOTENCY_CONFLICT`. Se compara contra
documento actual; tras editar el borrador, contenido previo no equivale.
Auditoría/maker-checker/posting/RLS existentes permanecen.
[Auditoría P0-3](../backend/docs/ACCOUNTING_CORE_P0_3_AUDIT.md).

El Mayor obtiene apertura, líneas y saldos corridos en una sola consulta
(snapshot de sentencia), también con rango vacío; un posting retroactivo
concurrente se observa completo en la siguiente consulta, no mezclado.

## P0-4 — Guarda de reparto persistido (2026-10-04)

El registro de Payments valida dentro de su transacción que las allocations
persistidas y sus componentes sumen el importe cobrado, antes del evento
contable y receipt. Incompatibilidad devuelve409 con código
`PAYMENT_ALLOCATION_MISMATCH` por el manejo de errores existente; no hay
endpoint ni DTO nuevos. El abono PRINCIPAL parcial persiste capital con
installment_id NULL, permitido por el modelo, y preserva snapshots/reverso.

Caja sigue derivando cobros de payments vinculados a jornada; no insertar
otro cash_movement por el mismo ingreso. Su circuito físico y sus guardas
contables se mantienen. El circuito nominal del propietario sin cajero
asignado presenta un P1 en conciliación/cierre, por lo que la aceptación
transversal está BLOCKED según el informe P0-4; no se altera ese boundary
mediante una política financiera especulativa.

La consulta de loanMovements conserva el abono sin cuota aunque tenga
allocation capital a nivel préstamo; el filtro solo excluye repartos con
cuota o número snapshot, evitando perder el historial visible del abono
y su reverso. Contrato de respuesta existente preservado.

## P0-4.1 — Contrato de CASH físico (2026-10-04)

Sin endpoint ni schema nuevos. Payments reutiliza los campos existentes
`receivedDenominationLines` y `changeDenominationLines`: para CASH ligado a
jornada, recibido es obligatorio (422 CASH_DENOMINATION_REQUIRED) con o sin
cajero asignado; recibido−cambio debe igualar amount. El contexto interno
obtiene custodio de la sesión bloqueada; el cliente no envía esa identidad.
Validación/libro físico, payment/allocations, receipt, evento/journal y
auditoría permanecen en una transacción. No añadir cash_movement duplicado
por el cobro que ya suma payments. Snapshot previo de cierre no cambia.

Angular consulta DenominationsApiService existente y reutiliza la cuadrícula
de Caja para recibido y cambio, también en modo rápido. No autocompleta
cantidades ni decide custodia; backend vuelve a validar todo. Métodos
bancarios/directos conservan contrato. Accounting/reconciliación y legacy
no cambian. [ADR-015](../backend/docs/cash/adr/ADR-015-custodia-fisica-de-la-jornada.md).
