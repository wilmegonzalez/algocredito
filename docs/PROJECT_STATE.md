# Estado actual — AlgoCrédito

**Última actualización: 2026-09-25**

Este documento es fuente autoritativa del presente y estado validado. Actualízalo
solo cuando estado real cambie; no conserva explicación histórica extensa.

## Línea estable

- Producto / objetivo estable: **1.3.3**.
- PostgreSQL schema: **137**.
- Baseline: `database/algocredito_baseline_v137.backup`.
- Manifiesto baseline: `database/algocredito_baseline.json`.
- `EXPECTED_SCHEMA_VERSION`: **137**.

## Stack

| Componente | Versión |
| --- | --- |
| PostgreSQL | 17 |
| Node.js | 24.18 |
| Express | 5 |
| pg | 8.23 |
| TypeScript | 6.0.3 |
| Angular | 22.1.7 |
| RxJS | 7.8.2 |
| Playwright | 1.62 |

## Estado validado

| Área | Estado | Evidencia |
| --- | --- | --- |
| Database performance | READY | PostgreSQL 297/297 |
| Backend performance | READY | Backend unit 871/871 |
| Frontend | READY | Frontend unit 989/989 |
| Integración | READY | Integrada 143/143; E2E + responsive 55/55 |
| Deployment | READY | 13/13 |
| Sistema AlgoCrédito | READY | Línea estable validada |

El cambio de metadatos a 1.3.3 pasó backend unit (871), frontend unit (989),
compilaciones y contratos de artifacts/despliegue. PostgreSQL y E2E no se
reejecutaron para este cambio de versión.

## Decisiones funcionales vigentes

- Frecuencias soportadas: `WEEKLY`, `BIWEEKLY`, `MONTHLY`.
- `MONTHLY` parte de fecha ya ajustada al último día válido: `2026-01-31`,
  `2026-02-28`, `2026-03-28`.
- Waterfall de pago: mora, interés, cargos, capital.
- Función operativa efectiva: exactamente una por usuario:
  `GENERAL`, `CASHIER`, `CASH_OFFICER`, `BUSINESS_OFFICER`.
- Maker-checker y segregación de funciones son invariantes.
- Frontend no es fuente financiera ni contable.

## Últimos cambios estructurales relevantes

- Schema 132: función operativa, vigencia excluyente e identidad permanente de
  Cajero por tenant.
- Schema 134: segregación Cajero/Oficial de caja reforzada en PostgreSQL.
- Schemas 135–136: RLS/index hygiene y bloqueo compartido de período contable.
- Schema 137: precio anual AlgoBack admite el equivalente mensual redondeado
  (`anual/12` a céntimos) además de `equivalente×12`.
- Baseline v137 se genera desde historia canónica, no desde DB de trabajo.
- Layout canónico único: `backend/`, `frontend/`, `database/`, `deployment/` en
  raíz del repositorio; layout `outputs/` retirado sin compatibilidad.

## Pendientes conocidos no bloqueantes

- `GET /reports` devuelve catálogo grande de clientes (~20k / 1.6 MB).
- Banco de mora sin paginación.
- Búsqueda global usa `ILIKE`.
- Rate limiter por proceso.
- `CURRENT_DATE` en vigencias de asignaciones.

No abordarlos salvo petición explícita o umbral documentado superado.
