# ADR-016 — Cierre guiado y recepción de efectivo en la custodia original

**Fecha:** 2026-12-13. **Estado:** implementado, pendiente de recertificación.

## Contexto y autorización

El propietario solicitó corregir el flujo observado en producción: jornada
aprobada con efectivo en gaveta, devolución manual, cierre de custodia antes
de los cajeros y selectores de personal sin asignación. Autorizó corregir
estos defectos y simplificar el ciclo completo de apertura a cierre.

## Decisión

- Exponer en la jornada el importe físico pendiente de entregar, la custodia
  de origen y estado de recepción, reutilizando la fórmula del cierre.
- Reutilizar las entregas/devoluciones de fondo: conteo independiente por
  quien recibe. El autor autorizado puede cancelar una devolución pendiente,
  con motivo auditado y permiso específico, sin otorgar al cajero el permiso
  general de solicitud de traspasos.
- Validar participantes por asignación, vigencia, sucursal y moneda. Los
  traspasos de caja requieren una jornada elegible. Resolver pendientes
  antes de nuevos traspasos o de cerrar/reabrir caja y declarar/cerrar custodia.
- No reabrir la jornada con una devolución confirmada o un traspaso de
  devolución recibido/conciliado. Custodia cerrada y día cerrado son terminales.
- No abrir otra custodia mientras quede una sin terminar. La existente
  permanece abierta hasta resolver las jornadas de su ámbito.

## Invariantes y consecuencias

Complementa ADR-001, ADR-006, ADR-007 y ADR-015; refuerza CASH-INV-003 y
VAULT-INV-003/006/007. Sin cambio de importes, asientos, datos persistentes,
RLS o migraciones; las nuevas guardas son de servicio, no constraints SQL.
Una diferencia física conserva su expediente y compensación formal.

## Evidencia

Código: cash-handoff.ts, cash.service.ts, cash-fund-delivery.service.ts,
cash-transfers.service.ts, cash-vault.service.ts y UI de Caja.
Pruebas: cash-handoff.test.ts, cash-module.test.ts,
postgres-cash-services.test.ts, cashier-day.components.spec.ts y
cash-transfer-dialog.component.spec.ts. Falta certificar servicio real,
suites P0 y navegador. Consultar PROJECT_STATE para el resultado vigente.

## Continuación 237 (2026-12-14)

La función operativa es elegibilidad, no autorización; las acciones se
deciden con permisos efectivos y propiedad comprobada. El nombramiento
vigente en la sucursal y el vínculo físico son ambos necesarios para
fondos nuevos. Resolver obligaciones anteriores sigue el expediente y no
introduce movimientos ficticios. En Equipo, terminar o trasladar primero
las asignaciones físicas antes de cambiar la función. Ver el
[expediente de recertificación](../CASH_INTEGRAL_CERTIFICATION_2026-12-13.md).
