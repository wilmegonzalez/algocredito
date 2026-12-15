# Contrato de dominio: Caja, Bóveda y Contabilidad

Estado congelado: **schema 131** (`algocredito_upgrade_131_physical_provenance_and_leg_integrity.sql`,
baseline `algocredito_baseline_v131.backup`) y la implementación del backend
en ese mismo corte. Esta carpeta describe lo que el sistema **hace**, no lo
que debería hacer: cada regla apunta al código, al objeto de PostgreSQL y al
test que la demuestran. Si algo aquí no coincide con el código, manda el
código y este documento está desactualizado.

La fuente de verdad, en orden:

1. `database/algocredito_upgrade_*.sql` hasta 124 y sus
   `algocredito_verify_*.sql`.
2. `src/modules/cash/`, `src/modules/accounting/`,
   `src/modules/payments/payment-registration.service.ts`,
   `src/modules/payments/payment-void.service.ts`,
   `src/modules/loans/loan-lifecycle.service.ts`,
   `src/modules/financial-operations/financial-operations.service.ts`.
3. `test/postgres-cash-*.test.ts`, `test/postgres-accounting.test.ts`,
   `test/postgres-vault-inventory-day.test.ts`, `test/cash-module.test.ts`,
   `test/accounting-module.test.ts`.

## Certificación del cierre guiado

Ver [Certificación integral de Caja — 2026-12-13](CASH_INTEGRAL_CERTIFICATION_2026-12-13.md)
para el expediente de ADR-016, resultados disponibles, matriz PostgreSQL,
pruebas de navegador y compuertas pendientes. El estado vigente se conserva
en [PROJECT_STATE](../../../docs/PROJECT_STATE.md).

## Índice

| Documento | Qué contiene |
|---|---|
| [DOMAIN_MODEL.md](DOMAIN_MODEL.md) | Entidades, tablas, libros (dinero, billetes, contable), lugares de custodia y vínculos entre ellos. |
| [CASH_FLOW.md](CASH_FLOW.md) | Ciclo de la jornada del cajero: apertura por entrega, movimientos, cobros, desembolsos, cuadre, cierre, reapertura. |
| [VAULT_FLOW.md](VAULT_FLOW.md) | Día de bóveda, fondeo y retiro, custodia del oficial, entregas, traspasos, arqueos, expedientes de diferencia. |
| [ACCOUNTING_FLOW.md](ACCOUNTING_FLOW.md) | Qué asiento produce cada hecho según su método (CASH, BANK/TRANSFER, CARD), reversos, sobrantes y faltantes, operaciones sin mapeo; políticas de reconocimiento (121). |
| [ACCOUNTING_EVENT_COVERAGE.md](ACCOUNTING_EVENT_COVERAGE.md) | Matriz hecho de negocio → clase (A/B/C/D) → evento, componentes, roles, efecto caja/banco, asiento esperado, impacto en cartera y prueba (121). |
| [STATE_MACHINES.md](STATE_MACHINES.md) | Estados, transiciones válidas y prohibidas de CashSession, VaultDay, CashTransfer, FundDelivery, OfficerCustody y CashDifference. |
| [INVARIANTS.md](INVARIANTS.md) | Invariantes con identificador estable, dónde se hacen cumplir (servicio, PostgreSQL, RLS, test). |
| [ERROR_CATALOG.md](ERROR_CATALOG.md) | Códigos de error del dominio con su estado HTTP y su significado, incluidos los que levanta la base (`P0001`). |
| [TEST_TRACEABILITY.md](TEST_TRACEABILITY.md) | Matriz invariante → servicio/handler → guarda de base → test. |
| [adr/](adr/README.md) | Decisiones de arquitectura vigentes (cadena de custodia, inventario por denominaciones, contabilidad por método, reversos, día de bóveda, idempotencia, custodia cerrada terminal, núcleo contable por hechos y reparto). |

## Cómo leer las referencias

- `archivo.ts:función` señala la función exportada que hace cumplir la regla.
- `trigger nombre_NNN` señala el disparador de PostgreSQL; `NNN` es la
  migración que lo creó. Un disparador nunca se edita: se sustituye desde
  una migración nueva.
- `CHECK nombre_NNN` y `UNIQUE nombre_NNN` siguen la misma convención.
- Los tests se citan como `test/archivo.test.ts` y, cuando el archivo es
  una sola prueba con subescenarios, con el número del subescenario
  (`postgres-cash-services.test.ts §6`).

## Alcance

Cubre efectivo físico y su contabilidad: bóveda por sucursal y moneda,
custodia del oficial, cajas y jornadas del cajero, entregas y devoluciones
de fondo, traspasos, arqueos sorpresa, expedientes de diferencia, cobros y
desembolsos en efectivo, y el motor contable que los asienta. No cubre
límites operativos (`cash-limits.service.ts`), evidencias
(`cash-evidence.service.ts`) ni perfiles operativos (cajeros y oficiales)
más allá de lo que las invariantes necesitan.

## Change Control

Una invariante de este dominio es un compromiso con el dinero físico de la
empresa. Cambiarla, relajarla o añadir una excepción exige, en este orden y
sin saltos:

1. **ADR nuevo** en `docs/cash/adr/`, numerado a continuación del último,
   que explique el contexto, la decisión y qué invariante cambia. Un ADR
   anterior nunca se edita para cambiar su decisión: se marca como
   reemplazado y se enlaza el nuevo.
2. **Actualización de `INVARIANTS.md`**: el identificador de la invariante
   se conserva; cambia su descripción y sus puntos de enforcement. Una
   invariante retirada se marca `RETIRADA` con el ADR que la retiró, nunca
   se borra.
3. **Migración nueva** (`125+`) si cambia cualquier objeto de la base
   (constraint, trigger, columna, política RLS), con su `verify` de solo
   lectura. Las migraciones 001–131 no se tocan.
4. **Tests adversariales** a nivel de servicio que demuestren la regla
   nueva y que la regla anterior ya no aplica, incluido el caso concurrente
   cuando la invariante protege disponibilidad de efectivo.
5. **Matriz de migraciones** (`deployment/tests/migration-matrix.test.sh`)
   en PASS y baseline regenerado desde el historial canónico
   (`deployment/scripts/build-baseline-from-history.sh`), nunca desde una
   base de desarrollo.
6. **Actualización de `TEST_TRACEABILITY.md`** con la fila nueva o
   modificada: invariante, servicio, guarda de base y test.

Una invariante que no pueda señalar exactamente dónde se hace cumplir no
está documentada: está pendiente. `INVARIANTS.md` marca esos casos como
`GAP` y el reporte de esta congelación los lista.


## Actualización P0-2 — 2026-10-04

El corte 131 anterior se conserva como referencia histórica. El checkout
vigente usa schema/baseline 145. La [auditoría P0-2](CASH_P0_2_AUDIT.md)
documenta inventario, pruebas ejecutadas, correcciones compatibles y límites
de la validación actual. [ADR-014](adr/ADR-014-replay-y-reconciliacion-operativa.md)
refuerza replay, conciliación e inventario sin migración ni segundo motor.
Resultado funcional local: **READY FOR P0-3**; no certifica producción.


## Arqueos, diferencias e historial — 2026-11-19

Historial paginado y filtrado de arqueos, diferencias y jornadas, detalle del
arqueo por denominación y visibilidad del detalle por ID igual a la del
listado. Sin migración ni cambios de dinero. [Detalle](AUDITS_HISTORY_2026-11-19.md).

## Cierres bloqueados por arqueos activos — 2026-11-22

Cuadre y cierre de jornada, cuadre y cierre de custodia y cierre del día de
bóveda se rechazan mientras un arqueo en conteo o declarado cubre su alcance,
en el servicio y en PostgreSQL (195). Cancelar un arqueo vuelve a funcionar.
Sin cambios de dinero, asientos ni diferencias. [Detalle](AUDIT_CLOSURE_GUARD_2026-11-22.md).
