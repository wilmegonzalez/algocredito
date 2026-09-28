# Estado actual — AlgoCrédito

**Última actualización: 2026-09-27**

Este documento es fuente autoritativa del presente y estado validado. Actualízalo
solo cuando estado real cambie; no conserva explicación histórica extensa.

## Línea estable

- Producto / objetivo estable: **1.3.5**.
- PostgreSQL schema: **141**.
- Baseline: `database/algocredito_baseline_v141.backup`.
- Manifiesto baseline: `database/algocredito_baseline.json`.
- `EXPECTED_SCHEMA_VERSION`: **141**.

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
| Database performance | READY | PostgreSQL 329/329 |
| Backend performance | READY | Backend unit 885/885 |
| Frontend | READY | Frontend unit 1010/1010; build producción |
| Integración | READY | Integrada 143/143; E2E + responsive 55/55 |
| Deployment | READY | Instalación limpia v141, upgrade 140→141 y matriz histórica/checksums |
| Sistema AlgoCrédito | READY | Línea estable validada |

Schemas 139–140 pasaron backend unit, PostgreSQL real, frontend unit, build
de producción y deployment (fresh install, upgrades 136→137 y 137→140, matriz).
Integración y E2E no se reejecutaron para estos schemas.
Schema 141 pasó backend build y 48 pruebas unitarias dirigidas, 43 pruebas de
PostgreSQL (incluidos gastos/Caja/nómina/conciliación) con rol sin BYPASSRLS,
frontend typecheck/build y 13 pruebas dirigidas,
baseline canónico, instalación limpia, upgrade 140→141 y matriz histórica.
No se reejecutó la suite E2E completa.
El flujo de despliegue reconoce v1 original por firma estructural antes de
crear el ledger; bases sin ledger que no coinciden se rechazan. El upgrade
v1/v2 a v140 se comprobó en PostgreSQL temporal con rol migrador. Datos
particulares de producción siguen sujetos a preflight y backup previo.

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
- Schema 138: configuración contable por empresa y plan de cuentas jerárquico
  (perfil `RD_LENDING_SME` 2026.1, 94 cuentas; `CUSTOM` y `RD_SB_SUPERVISED`
  previstos en el modelo, sin plantilla).
- Schema 139: diario general sobre el mayor existente: períodos por ejercicio
  con cierre blando, asientos numerados POSTED/REVERSED inmutables, asientos
  manuales y de apertura como borrador con maker-checker, Libro Diario, Mayor
  y Balance de Comprobación con drill-down; permiso `accounting.period.manage`.
- Schema 140: la cartera alimenta el mayor por posiciones (devengo de interés
  y mora, cargos por tratamiento, amortización por interés efectivo,
  provisión, castigo con maker-checker, recuperación), roles contables
  semánticos, plantilla `RD_LENDING_SME` 2026.2 (97 cuentas), política
  contable versionada por empresa y conciliación cartera vs mayor.
- Schema 141: gastos y cuentas por pagar, pagos bancarios de gastos y nómina,
  mapeo de bancos a cuentas reales, dimensiones operativas y conciliación
  bancaria sobre el mayor. Caja integra gasto autorizado y traslado a banco
  sin reconocer ingreso o gasto por la transferencia.
- La liquidación automática de nómina con adelantos queda bloqueada hasta
  disponer de un desembolso contable de adelantos y su compensación.
- Baseline v141 se genera desde historia canónica, no desde DB de trabajo, y
  conserva las plantillas del plan de cuentas.
- Layout canónico único: `backend/`, `frontend/`, `database/`, `deployment/` en
  raíz del repositorio; layout `outputs/` retirado sin compatibilidad.

## Bloqueo externo para pago web en producción

- El modal de AlgoBack abre en `https://credito.algoback.com`. Confirmar el
  origen HTTPS de la web de AlgoCrédito (`WEB_URL` de producción), autorizarlo
  en AlgoBack y realizar prueba end to end con aprobación para cualquier cobro real.

## Pendientes conocidos no bloqueantes

- Registro público sin RNC ni cédula sigue sujeto al contrato de identidad
  `PERSON/CEDULA` o `COMPANY/RNC`; requiere decisión de producto y nueva
  migración si se desea abrirlo a extranjeros.

- `GET /reports` devuelve catálogo grande de clientes (~20k / 1.6 MB).
- Banco de mora sin paginación.
- Búsqueda global usa `ILIKE`.
- Rate limiter por proceso.
- `CURRENT_DATE` en vigencias de asignaciones.

No abordarlos salvo petición explícita o umbral documentado superado.
