# ADR-014 — Replay y reconciliación operativa de Caja

- Estado: vigente, P0-2, 2026-10-04; schema 145 sin migración.
- Complementa ADR-002, ADR-004 y ADR-006; no los sustituye.

## Contexto

La auditoría P0-2 reprodujo omisiones de cobros históricos al desactivar un
método, aceptación de una misma clave con importes distintos, retries de
cuadre rechazados después del commit y reversos manuales y de cobro que podían devolver
billetes ya gastados. Se reutilizan las entidades, locks e índices actuales.

## Decisiones

1. Una clave identifica una operación con el mismo contenido normalizado.
   Movimientos y solicitudes de transferencia comparan los términos
   persistidos; cambios devuelven `409 IDEMPOTENCY_CONFLICT`.
2. El cuadre guarda clave y SHA-256 de su declaración normalizada dentro del
   snapshot existente. Bajo lock de sesión, el mismo comando devuelve el
   cierre previo sin repetir efectos ni auditoría. Un cierre histórico sin
   estos datos no recibe una clave inventada.
3. La autorización se comprueba antes de devolver un replay. Repetir un
   movimiento ya persistido después de cerrar no es una nueva operación;
   un comando nuevo sigue rechazándose en la sesión cerrada.
4. Desactivar un método impide nuevos cobros y conserva los confirmados en
   el esperado y en la declaración de sesión.
5. Reversar un ingreso manual o cobro verifica las denominaciones disponibles bajo
   lock de sesión antes de compensar. El void considera el cambio devuelto
   al calcular el neto por denominación. Si faltan, falla íntegramente con
   `422 CASH_DENOMINATION_INSUFFICIENT_INVENTORY`. No se crea un flujo para
   devolver denominaciones distintas.
6. El detalle de transferencia respeta participación o el permiso existente
   `cash.transfers.view-all`, igual que el listado, además del scope tenant
   y sucursal. No se amplían privilegios.
7. Reportes usan los estados canónicos de diferencias y los pagos anulados
   en la fecha del reverso; el ajuste posterior al cierre no se cuenta dos veces.

## Consecuencias y evidencia

No cambian fórmulas de préstamos, waterfall, contabilidad por método,
post-closure adjustments, tolerancias, tablas ni políticas comerciales.
El API de elegibilidad refleja la obligación vigente de sesión para CASH
cuando Caja está habilitada, incluso para el propietario.

Evidencia real: `test/postgres-cash-p0.test.ts` (18 tests, incluidos raíz y
17 subcasos), suites Cash/Payments/P0-1 y runner PostgreSQL completo.
Resultados, límites y pendientes: [auditoría P0-2](../CASH_P0_2_AUDIT.md).
