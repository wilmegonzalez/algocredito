# Decisiones arquitectónicas vigentes

Formato ligero ADR: decisión, motivo y consecuencia estable.

## D-001 Monorepo modular

Backend, frontend, DB y deployment coexisten para versionar contratos,
migraciones y releases juntos. Móvil es cliente independiente del contrato;
no redefine reglas backend.

## D-002 Backend y PostgreSQL son autoridad

Angular no calcula reglas financieras ni autoriza transiciones. PostgreSQL
protege restricciones, locks, RLS e integridad; backend coordina casos de uso.

## D-003 Identidad y legalidad

`PERSON` requiere `CEDULA`; `COMPANY` requiere `RNC`. Identidad legal se
preserva/bloquea donde ciclo de vida ya lo exige.

## D-004 Pagos y calendario

Waterfall fijo: mora, interés, cargos, capital. `MONTHLY` conserva fecha ya
ajustada. Pagos, asignaciones y recibos son hechos/snapshots históricos; void
crea efecto compensatorio, no borra original.

## D-005 Una función operativa efectiva

Rol concede acciones; función define actividad operativa. Usuario tiene una
función efectiva, con vigencias no solapadas. Cajero conserva identidad humana
por tenant; maker-checker impide autoaprobación.

## D-006 Tenancy defendido en profundidad

Tenant se resuelve en backend. RLS/FORCE RLS y claves tenant-scoped son parte
del modelo; modo local no los elimina.

## D-007 Migraciones y baseline canónico

Migraciones publicadas son inmutables. Fresh install restaura baseline más
reciente; upgrades preservan historia. Cambio schema exige migration, verify,
manifest/checksum, `EXPECTED_SCHEMA_VERSION` y matriz relevante.

## D-008 PostgreSQL decide integridad

No sustituir constraints, exclusiones, locks o RLS por validación Angular. Una
regla financiera/operativa crítica se cambia solo con defecto reproducible,
migración y pruebas reales.

## D-009 AlgoBack es autoridad comercial del catálogo

Nombre, precios, límites y módulos de cada plan los publica AlgoBack y se
aceptan sin compararlos con valores locales; AlgoCrédito solo valida
compatibilidad técnica (forma, códigos, módulos conocidos, coherencia de
precios). El catálogo de venta nunca concede módulos ni límites: eso lo hace el
entitlement confirmado. Contratar o cambiar de plan confirma el catálogo con
AlgoBack en el momento.
