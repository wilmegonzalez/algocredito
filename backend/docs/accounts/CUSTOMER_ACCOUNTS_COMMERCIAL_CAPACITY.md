# Cuentas incluido en todos los planes — cupo por empresa

Autorización expresa del propietario, 2026-10-23. **Implementado y recertificado: GO técnico local.** Producto 1.4.5, HEAD f12e8698130d4cc478947adfbd4473e6c6ff111b;
fuente y base local173, readiness200 observado al inicio. Sin migraciones nuevas,
cambios de Billing/AlgoBack, precios ni reglas financieras.

## Derecho y origen del cupo

Cuentas no es un optional feature ni una licencia adicional. El gate usa
`getEffectiveEntitlements` existente, su `canWrite` y `limits.clients`, sin consultar
precios, mínimo recomendado ni contadores del navegador. La autoridad selecciona
la suscripción/proyección actual con sus reglas de vigencia y frescura; se conserva
su fallo cerrado. UNAVAILABLE o límite ausente/inválido impiden habilitar; una
suscripción inactiva/solo lectura no habilita escrituras. No se extiende ninguna
gracia ni se reinterpreta la expiración en Cuentas.

Origen: `effective-entitlements.service.ts` → `subscription-policy.service.ts` →
contrato canónico `EffectiveEntitlements.limits.clients`. Para AlgoBack, el mapper
existente traduce `limites.clientes` a maxClients y su entitlement confirmado;
no se inventan campos, endpoints ni un feature accounts. No existe dependencia
externa nueva: sigue siendo indispensable disponer de los derechos confirmados
por la autoridad existente. Trial vigente incluido con su límite de clientes.
On-premises conserva la política actual: suscripciones de plataforma desactivadas,
canWrite y límites null (ilimitados). No se simula una suscripción en producción.

`commercialAccess` solo decide el derecho. No aplica cupos a operaciones monetarias.
La autorización regulatoria firmada, identidad, condiciones del producto y controles
fiscales siguen siendo independientes e intactos. Incluir comercialmente Cuentas
no aporta una autorización regulatoria.

## Consumo y reserva

- Cupo tenant de cuentas independiente del uso de clientes y préstamos.
- Cada cuenta individual consume1; varios productos/cuentas de un cliente consumen
  varias unidades. No se impone una cuenta por cliente. Si el producto tiene un
  max_accounts_per_client explícito, su regla previa se conserva.
- PENDING_APPROVAL reserva desde la solicitud; ACTIVE y SUSPENDED consumen.
- REJECTED y CLOSED no consumen. Se adopta la política propuesta por el propietario,
  consistente con el límite previo por cliente/producto: cierre definitivo libera
  capacidad, nunca borra historia ni permite reutilizar números. Una solicitud sin
  decidir conserva su reserva hasta rechazo; no se inventa un vencimiento nuevo.
- Cada solicitud nueva exige used < limit. Un replay idempotente conserva su
  resultado y no reserva otro cupo. Al aprobar se revalida used <= limit incluyendo
  la propia reserva; si un downgrade dejó used > limit, la apertura sigue pendiente
  y se puede rechazar. No se cierra ni elimina ninguna cuenta automáticamente.
- Un downgrade que deja cuentas activas por encima del cupo bloquea aperturas;
  las cuentas existentes continúan operando bajo sus controles propios. Una
  ampliación permite nuevas solicitudes inmediatamente al confirmar los derechos.

## Transacción y seguridad

`accountCapacity` resuelve primero derechos con el servicio canónico, antes de
bloqueos de negocio (la resolución puede refrescar la autoridad). Luego toma un
advisory_xact_lock específico del tenant y cuenta en la misma transacción/PoolClient.
Solicitud y aprobación usan esa misma barrera antes de bloquear la cuenta. No se
consume número en una apertura rechazada por capacidad. No se altera la coordinación
MOV/préstamos de3A-01 ni el motor financiero.

La lectura usa `companyWideRead` existente, solo para el conteo agregado: incluye
todas las sucursales de ese tenant y restaura inmediatamente el contexto de sucursal.
RLS de tenant sigue activo; no devuelve registros ocultos. Tenant viene de sesión,
no del navegador. RBAC, segregación y auditorías de solicitud/aprobación/cierre
permanecen. No hay un contador editable ni un límite que acepte el cliente.

El cupo es una admisión del servicio backend, como los límites comerciales;
no se afirma que impida a un administrador PostgreSQL escribir SQL directamente.
No requiere tablas, triggers ni permisos nuevos. Las transiciones y guardas
históricas siguen en PostgreSQL. Las aprobaciones/rechazos y cierres mantienen sus
requisitos y su auditoría existentes.

## API y frontend

GET `/accounts/availability` conserva commercial/classes/types y añade
`capacity: {used,limit,remaining,canRequest}`. null es ilimitado; remaining nunca
negativo. El agregado es del tenant, no del listado filtrado. La compatibilidad de
clientes antiguos se conserva; frontend admite el campo opcional.

POST `/accounts` y aprobación revalidan el cupo en backend. Exceso: HTTP409,
ACCOUNT_CAPACITY_REACHED, «Has alcanzado el límite de cuentas de tu plan.»
No hay un endpoint nuevo para editar cupos. Las operaciones existentes no invocan
accountCapacity. Préstamos sigue sin necesitar una cuenta.

`/cuentas` muestra un único texto discreto de uso/disponibles y oculta solicitar
apertura al agotarse. Un plan válido deja de producir el aviso de contrato pendiente;
SUBSCRIPTION_INACTIVE y ENTITLEMENT_UNAVAILABLE conservan sus avisos. El código de
razón antiguo se admite por compatibilidad con servidores anteriores, pero el nuevo
gate no lo emite. Los avisos regulatorios se mantienen separados.

## Pruebas y continuación

Evidencia privada `/tmp/algocredito-accounts-capacity` (0700).
RED unitario: un entitlement comercial válido era rechazado por contrato pendiente.
GREEN: todos los orígenes/cupos canónicos válidos incluidos; desconocido o solo
lectura rechazados. PostgreSQL focal19 PASS: último cupo disputado por dos solicitudes,
varias cuentas del mismo cliente, reserva, aprobación al límite, downgrade, rechazo,
cierre y ampliación. Integral37 PASS: operaciones financieras y conciliación con
cupo agotado durante B–G; después se restaura el cupo del fixture para preparar los
casos posteriores de seguridad/concurrencia. Préstamos sin cuentas intactos.

Ajustes de pruebas existentes: quitar el simulador ya no equivale a perder una
licencia adicional. Los casos que deben rechazar dinero usan ahora una suscripción
realmente EXPIRED con trial vencido, en base desechable, restaurada después. Se
conservan las mismas aserciones financieras y regulatorias. No son skips ni rebajas
de controles. Los fallos iniciales de esas expectativas se conservan en logs.

## Resultados finales (ejecutados)

| Validación | PASS | FAIL | SKIP / NOT RUN |
| --- | --- | --- | --- |
| Unitario comercial, todos los planes y límites0/100/500/1000/null | 10 | 0 | 0 |
| PostgreSQL apertura/cupo | 19 | 0 | 0 |
| PostgreSQL integral + pagos desde cuenta | 37 | 0 | 0 |
| PostgreSQL completo, incluidos P0-1…P0-4 y Financial E2E | 1359 | 0 | 0 |
| Backend completo | 1086 | 0 | 214 (213 raíces PG ejecutadas aparte, 1 Mobile sin Dart) |
| Backend build/typecheck y arquitectura | PASS, arquitectura5 | 0 | 0 |
| Frontend verify:full, tipos app/spec, contratos, arquitectura y build | 1473 | 0 | 0 |
| E2E Cuentas Chromium / WebKit | 3 / 1 (escritorio/tablet/móvil) | 0 | 0 |
| Contratos de despliegue | PASS | 0 | 0 |
| Compatibilidad: unitarios + upgrade oficial172→173 y repetición | 11 + PASS | 0 | 0 |
| Baseline173 SHA-256, inventario y git diff --check | PASS | 0 | 0 |
| Historia completa de33 baselines | — | — | NOT RUN en este cambio sin SQL; evidencia previa3A-01 separada |
| Producción / operaciones sintéticas persistentes / migraciones persistentes | — | — | NOT RUN por restricción |

Logs: red.log/green-plans.log, pg-focal2.log, integration-focal3.log,
postgres-final.log, backend-final.log, build-final.log, architecture-final.log,
frontend-final.log, chromium.log, webkit.log, contracts.log, upgrade-compatibility.log,
compatibility-unit.log. Primer intento de fixture de cupo: nombre de helper mal
referenciado, corregido sin cambios de servicios. Primer runner completo conservado
en postgres-full.log: fallos de expectativas antiguas y cupo reducido sin restaurar
para casos posteriores; fixtures corregidos y runner completo repetido con cero fallos.
No se ocultaron fallos ni se relajaron aserciones financieras. Empleados no fue
modificado; no se reprodujo su fallo antiguo. Warning SCSS de Suscripciones previo.

## Archivos y límites

Servicios: account-gates.ts, accounts.service.ts y nuevo account-capacity.service.ts.
Frontend: accounts.models.ts, accounts.labels.ts, pages/accounts.page.html y
accounts.spec.ts. Pruebas: customer-accounts.test.ts, postgres-customer-accounts.test.ts,
postgres-customer-accounts-integration.test.ts, fixtures comerciales en suites de
depósitos/retiros/transferencias/estados/pagos/intereses/débitos y nuevo helper
expired-account-subscription.ts. Documentación: este contrato, PROJECT_STATE,
ARCHITECTURE, DECISIONS, INVARIANTS, TESTING y FINANCIAL_CORE_SCOPE.

No se modificaron servicios financieros, SQL históricos, baseline, entitlements,
contratos externos, precios ni versión. No hubo commit/push/tag/deploy. Sin migración
nueva: PostgreSQL local permanece173/173, readiness HTTP200 verificado después.
Sin fixtures financieros en la persistente ni autorizaciones regulatorias ficticias.

El derecho y límite son los confirmados por el servicio canónico; no se inventa una
capacidad cuando falta esa confirmación. La barrera se limita a admisión y puede
hacer esperar aperturas del mismo tenant; no bloquea operaciones monetarias. Los
cambios de plan se aplican al resolver los derechos, sin cancelar operaciones en
vuelo ni cerrar cuentas. El cupo se aplica en backend, no mediante un trigger
comercial para SQL directo de administradores. No hay dependencia externa nueva,
pero siguen siendo necesarios los entitlements reales de AlgoBack y autorizaciones
regulatorias/fiscales aplicables. GO técnico local; no certifica despliegue productivo.

Esta decisión sustituye la antigua dependencia pendiente de una llave comercial
accounts en los cortes de las fases1–3A. No sustituye sus pendientes regulatorios,
fiscales ni los contratos del resto de Billing.
