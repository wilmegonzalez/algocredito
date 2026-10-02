# Arquitectura — índice operativo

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

## Datos y workers

Servicios escriben hechos y auditoría dentro transacción; outbox/eventos
persistidos desacoplan notificaciones. Fallo de notificación no revierte hecho
financiero confirmado. Workers consumen trabajo persistido, no decisiones del
frontend.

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

## Documentación profunda reutilizada

- Caja: [docs/cash/README.md](../backend/docs/cash/README.md).
- Contabilidad: [CONTABILIDAD.md](../backend/docs/CONTABILIDAD.md).
- Seguridad de sesión: [SEGURIDAD_SESIONES_DPOP.md](../backend/docs/SEGURIDAD_SESIONES_DPOP.md).
- DB/baseline: [README.md](../database/README.md).
- Despliegue: [deployment/README.md](../deployment/README.md).

No sustituyas esos manuales con este índice; úsalos solo cuando tarea toque su
dominio.
