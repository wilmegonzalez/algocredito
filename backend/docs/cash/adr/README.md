# Decisiones de arquitectura (ADR) — Caja, Bóveda y Contabilidad

Registro de las decisiones que dan forma al dominio tal como existe en el
corte 128. Cada ADR describe el contexto en que se tomó, la decisión, sus
consecuencias y qué invariantes fija. Un ADR **no se reescribe**: si una
decisión cambia, se añade un ADR nuevo que la reemplaza y el antiguo se
marca como reemplazado con el enlace.

| ADR | Decisión | Estado | Invariantes |
|---|---|---|---|
| [ADR-001](ADR-001-cadena-unica-de-custodia.md) | Una sola cadena de custodia para el efectivo físico | Vigente (118) | VAULT-INV-001, 003, 009; CASH-INV-003, 012 |
| [ADR-002](ADR-002-inventario-por-denominaciones.md) | Inventario por denominaciones en bóveda, oficial y caja | Vigente (114, 118) | CASH-INV-007, 008, 009; VAULT-INV-005, 006 |
| [ADR-003](ADR-003-metodo-de-pago-determina-tipo-contable.md) | El método de pago determina el tipo de operación contable; sin mapeo, UNMAPPED | Vigente (118); el asiento del cobro lo reemplaza ADR-008 (120) | ACC-INV-002, 003, 006, 007 |
| [ADR-004](ADR-004-politica-de-reversal.md) | Corrección solo por reverso; hechos de negocio se revierten desde su propio flujo | Vigente (048–118) | CASH-INV-001, 011, 014, 015; ACC-INV-001, 008 |
| [ADR-005](ADR-005-vault-day-y-business-date.md) | Día de bóveda como corte físico y fecha de negocio independiente del reloj | Vigente (115, 118) | CASH-INV-004; VAULT-INV-002, 004 |
| [ADR-006](ADR-006-idempotencia.md) | Idempotencia exactamente una vez por clave natural, resuelta en la base | Vigente (048–118) | CASH-INV-010; ACC-INV-005 |
| [ADR-007](ADR-007-custodia-cerrada-terminal.md) | Una custodia de oficial `CLOSED` es terminal; reabrir exige la fecha viva | Vigente (119) | VAULT-INV-010 |
| [ADR-008](ADR-008-nucleo-contable-hechos-y-reparto.md) | Hecho contable durable, asientos por reparto real, cuentas controladas por subledger, efectivo solo con custodia | Vigente (120) | ACC-INV-001 a 005, 009 a 012; CASH-INV-016 |
| [ADR-009](ADR-009-hechos-de-negocio-y-cobertura-contable.md) | Todo hecho de negocio contabilizable tiene su evento; workouts por cambio neto de cartera; interés y mora al cobro; nómina devenga al aprobar; verify por empresa bajo RLS | Vigente (121) | ACC-INV-013 a 018; RLS-INV-002 |
| [ADR-010](ADR-010-cierre-de-periodo-y-control-contable.md) | Cierre con preflight y máquina de estados guardada por la base; reverso sin reabrir; reporte bruto/reverso/neto; balance de comprobación; sucursal por línea; caja por roles; adelantos bloqueados; workouts y cargos fail-closed | Vigente (122); el testigo GUC y la transición directa los sustituye ADR-011 | ACC-INV-019 a 026 |
| [ADR-011](ADR-011-correcciones-auditoria-contable.md) | Cierre tenant-wide calculado por la base; flujo de período SECURITY DEFINER por pila de llamadas, sin GUC; todo hecho prueba su origen; traslado de préstamo como hecho; compensatorio del libro del oficial; reclasificación formal de cobros pre-120; bloqueo del período al nacer el hecho; asiento y configuración inmutables; informe con cifras históricas estables; verify por empresa sin vacuidad | Vigente (124) | ACC-INV-027 a 034; RLS-INV-002 |
| [ADR-012](ADR-012-integridad-del-origen-contable.md) | El `search_path` de toda función contable fija `pg_temp` al final y las guardas citan `public.<tabla>`: una sombra en `pg_temp` no hace existir un hecho de negocio; un hecho de negocio tiene un solo hecho contable vivo (más la reclasificación histórica, que ya no puede volver a nacer); la migración aborta si hay duplicados | Vigente (127) | ACC-INV-029, 035 |
| [ADR-013](ADR-013-transito-y-efectivo-historico.md) | El traspaso se contabiliza en dos tramos con una posición de tránsito propia, y el efectivo de cobros sin jornada se reconoce como saldo histórico por un trámite administrativo, auditable e idempotente; ninguno de los dos inventa efectivo ni reconoce resultado | Vigente (128) | ACC-INV-036, 037 |

Formato de cada ADR: **Contexto** · **Decisión** · **Consecuencias** ·
**Invariantes** · **Evidencia** (migraciones, código, tests). Numeración
continua; el siguiente es ADR-014.


## Adición P0-2 (schema 145)

[ADR-014](ADR-014-replay-y-reconciliacion-operativa.md): replay con contenido
idéntico, histórico de métodos, inventario de reverso y scope de transferencia.
Complementa ADR-002/004/006; sin nuevas tablas ni cambios de reglas financieras.

## Adición P0-4.1 (schema145)

[ADR-015](ADR-015-custodia-fisica-de-la-jornada.md): el responsable de la
jornada custodia sus billetes, también sin cajero asignado. Sustituye solo
la excepción de ADR-002 punto5. No cambia cadena de custodia, denominaciones,
Accounting, métodos bancarios, snapshots ni migraciones.

## Adición de cierre guiado (2026-12-13)

[ADR-016](ADR-016-cierre-guiado-y-recepcion-de-efectivo.md): en recertificación.
