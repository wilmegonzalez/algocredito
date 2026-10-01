# Estado actual — AlgoCrédito

**Última actualización: 2026-09-30**

Este documento es fuente autoritativa del presente y estado validado. Actualízalo
solo cuando estado real cambie; no conserva explicación histórica extensa.

## Línea estable

- Producto / objetivo estable: **1.3.5**.
- PostgreSQL schema: **144**.
- Baseline: `database/algocredito_baseline_v144.backup`.
- Manifiesto baseline: `database/algocredito_baseline.json`.
- `EXPECTED_SCHEMA_VERSION`: **144**.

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
| Database performance | READY | PostgreSQL 377/377 (la prueba semanal de mora falla si corre antes de 12:00 UTC) |
| Backend performance | BLOCKED | Backend unit 911/917: 6 fallas heredadas de 1.3.5/141 |
| Frontend | READY | Frontend unit 1034/1034; build producción |
| Integración | READY | Integrada 143/143; E2E + responsive 55/55 |
| Deployment | BLOCKED | v144: instalación limpia, upgrades 001→144, 141→142, 142→143 y 143→144, matriz; fallan heredadas `fresh-install-pgss` y `upgrade-137-140`; `upgrade-140-141` solo pasa ejecutado desde `database/` (ruta relativa heredada) |
| Sistema AlgoCrédito | READY | Línea estable validada |

Schemas 139–140 pasaron backend unit, PostgreSQL real, frontend unit, build
de producción y deployment (fresh install, upgrades 136→137 y 137→140, matriz).
Integración y E2E no se reejecutaron para estos schemas.
Schema 141 pasó backend build y 48 pruebas unitarias dirigidas, 43 pruebas de
PostgreSQL (incluidos gastos/Caja/nómina/conciliación) con rol sin BYPASSRLS,
frontend typecheck/build y 13 pruebas dirigidas,
baseline canónico, instalación limpia, upgrade 140→141 y matriz histórica.
No se reejecutó la suite E2E completa.
Schema 142 (capa fiscal) pasó 12 casos PostgreSQL propios, lógica y contrato
fiscal, suite PostgreSQL completa, frontend completo y build, baseline v142 y
deployment. Las 6 fallas de backend unit (traducciones de auditoría y mensaje de
`PAYROLL_ALREADY_PAID`, repetibilidad de la migración 141 publicada, mínimos de
`operational-accounting.schemas`, ruta AlgoBack de cargo) y las de
`fresh-install-pgss` y `upgrade-137-140` existen igual en el commit 1.3.5.
E2E no se reejecutó.
Schema 143 (estados financieros) pasó 13 casos PostgreSQL propios (ecuación,
comparativos, períodos, contracuentas, saldos cero, reversos, multisucursal,
filtros, drill-down, redondeo, flujo, patrimonio, exportación), lógica y
contrato, suite PostgreSQL completa, frontend completo y build, baseline v143 y
deployment.
Schema 144 (cierre anual, adopción, conciliación, auditoría y retención) pasó
20 casos PostgreSQL propios (cierre por sucursal, ejercicio cerrado, reapertura
excepcional, reversión, soportes, adopción por apertura con doble firma y
detección de cambios, hechos sustituidos en el cierre de período, anulación
bloqueada, reconstrucción por lotes, tablero, salud, retención), lógica y
contrato, suite PostgreSQL completa, frontend completo y build, baseline v144,
upgrade 143→144 y matriz. E2E no se reejecutó.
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
- Schema 142: capa fiscal dominicana sobre el mayor (perfil tributario, códigos
  y tratamientos versionados, secuencias y comprobantes NCF/e-CF E31–E47 sin
  transmisión, formatos 606/607/608/609 con huella y presentación registrada,
  IR-2 con mapeo A1/B1 o A2/B2 y ajustes fiscales, conciliaciones fiscal ↔
  contable). No escribe en el mayor ni presenta a la DGII.
- Schema 143: estados financieros desde el diario asentado (situación,
  resultados, patrimonio, flujo directo, comprobación, diario, mayor y auxiliar
  de cartera) con comparativos, acumulado, dimensiones y drill-down hasta la
  operación original; presentación por mapeos de línea y reglas de flujo
  configurables por empresa; exportación PDF/XLSX.
- Schema 144: cierre anual por sucursal con traslado a resultados acumulados y
  ejercicio cerrado a hechos y asientos; reapertura de período con permiso
  excepcional; adopción de la contabilidad por saldos de apertura o
  reconstrucción histórica con integridad comprobada y doble firma; tablero de
  conciliación y salud contable; soportes de asiento; conservación mínima de 10
  años protegida en la base.
- La liquidación automática de nómina con adelantos queda bloqueada hasta
  disponer de un desembolso contable de adelantos y su compensación.
- Baseline v144 se genera desde historia canónica, no desde DB de trabajo, y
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

- Adopción por apertura: comisiones diferidas y provisión no se abren (la
  primera corrida de provisión asienta la provisión completa); lo capitalizado
  por realizar no se abre; no admite hechos posteriores al corte; una operación
  anterior al corte ya no se anula. La depuración de registros vencidos no está
  automatizada y la base legal de conservación debe validarla un asesor.

- `GET /reports` devuelve catálogo grande de clientes (~20k / 1.6 MB).
- Banco de mora sin paginación.
- Búsqueda global usa `ILIKE`.
- Rate limiter por proceso.
- `CURRENT_DATE` en vigencias de asignaciones.

No abordarlos salvo petición explícita o umbral documentado superado.
