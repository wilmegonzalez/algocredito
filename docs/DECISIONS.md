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

## D-010 Artifacts y releases independientes por componente

Frontend, backend, database y deployment se empaquetan por separado
(`build-artifact.sh`: tar.gz determinista, `.sha256`, `ARTIFACT.json`; backend
sin node_modules, instalados en el servidor con `npm ci --omit=dev`). Frontend
y backend tienen releases, `current` y `previous` propios en `/opt/<slug>` y se
despliegan y revierten por separado; un backend que no supera el health check
vuelve solo al anterior. La base no es un release: se respalda, se migra y se
registra; no hay rollback de esquema. La plataforma solo la cambia
`install.sh`. El layout anterior se adopta sin reinstalar mediante un `current`
de compatibilidad.
Una versión publicada es un commit con tag `v<versión>` en `origin`; el paquete
fuente (`build-source-package.sh`) sale de ese tag y lleva el baseline, que no
está en Git. Un tag publicado no se mueve: se publica una versión nueva.

## D-011 Compatibilidad backend ↔ esquema declarada en el manifest

Cada backend declara `minimumSchemaVersion`/`maximumSchemaVersion` (por
defecto la migración más alta de su código) y cada artifact su `gitCommit`
leído de Git. `deploy.sh backend` y `rollback.sh backend` comparan ese rango con
`schema_migrations` antes de tocar `current` y nunca migran: un backend que
necesita esquema nuevo exige `deploy.sh database` o `all`. `deploy.sh --plan`
es de solo lectura y la plataforma solo la aplica `install.sh`.

