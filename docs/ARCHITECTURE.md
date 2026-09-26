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

AlgoBack es frontera externa de suscripción/entitlements. Contrato específico:
[algoback-plan-contract.md](../backend/docs/integrations/algoback-plan-contract.md).
Precios SaaS no se mezclan con dinero de préstamos. Detalle:
[ALGOBACK_BILLING_FINAL.md](../backend/docs/ALGOBACK_BILLING_FINAL.md).

## Documentación profunda reutilizada

- Caja: [docs/cash/README.md](../backend/docs/cash/README.md).
- Contabilidad: [CONTABILIDAD.md](../backend/docs/CONTABILIDAD.md).
- Seguridad de sesión: [SEGURIDAD_SESIONES_DPOP.md](../backend/docs/SEGURIDAD_SESIONES_DPOP.md).
- DB/baseline: [README.md](../database/README.md).
- Despliegue: [deployment/README.md](../deployment/README.md).

No sustituyas esos manuales con este índice; úsalos solo cuando tarea toque su
dominio.
