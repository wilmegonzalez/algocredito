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
`schemaSha256` se calcula desde el backup distribuido, omitiendo únicamente
las líneas aleatorias `\\restrict`/`\\unrestrict` de `pg_restore` 17. El SHA-256
del archivo completo se conserva sin normalización. Los baselines sustituidos
se archivan con nombre `algocredito_baseline_vNNN_before_*`, nunca como full.

Una base v1 original sin `schema_migrations` se reconoce por firma estructural
de PostgreSQL 17, sin mirar datos. Solo entonces se aplica 002 para crear
ledger real; cualquier otro esquema sin ledger se rechaza. Inventario de
migraciones exige versiones numéricas únicas y continuas antes de escribir;
preflight se descubre por versión y se ejecuta en modo solo lectura, sin lista
cerrada en el script. Diagnósticos históricos 037, 038 y 041 usan tablas
temporales no persistentes. Antes de v82 la columna checksum no existe; a
partir de v82 se sellan archivos ejecutados y los ya aplicados sin huella
quedan marcados como observados.
Verificaciones históricas hasta v136 solo se ejecutan sobre el esquema final:
algunas fueron escritas para versiones posteriores o quedaron obsoletas.
Desde v137 cada nueva verificación corre inmediatamente después de su SQL,
además de verificar la versión final antes de otorgar privilegios.

## D-008 Contabilidad operativa y conciliación bancaria

Caja, banco, gasto y nómina se asientan en el mayor común mediante hechos con
origen único; el movimiento físico no crea un segundo asiento de gasto.
Cada banco operativo se vincula a una hoja contable de activo real e inmutable.
Conciliaciones cerradas impiden asientos bancarios retroactivos hasta su fecha.
El pago automático de nóminas con adelantos se rechaza mientras no exista un
hecho contable de desembolso y compensación de esos adelantos.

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

## D-012 Plan de cuentas jerárquico sobre perfil versionado

La contabilidad de cada empresa parte de una configuración (`accounting_settings`)
y de una plantilla de catálogo global, versionada por perfil y edición e
inmutable: un cambio es una edición nueva. `RD_LENDING_SME` es el catálogo
estándar de AlgoCrédito para prestamistas y financieras no sujetas al catálogo
regulatorio de la Superintendencia de Bancos; no se presenta como obligación
legal. `CUSTOM` y `RD_SB_SUPERVISED` existen en el modelo sin plantilla. El
catálogo existente se convirtió en árbol en la misma tabla (sin fuente
paralela): `account_type` es la clase, `normal_balance` la naturaleza (no se
deduce de la clase: contracuentas) y `allows_posting` el posteo. Una sola
función de base de datos siembra desde la plantilla, para la migración y para
el alta; lo personalizado por la empresa no se borra ni se renombra.

## D-013 Diario general sobre el mayor existente

El diario de partida doble es `accounting_journal_entries`/`_lines`: no hay un
segundo libro ni saldos editables; todo saldo sale de líneas asentadas. El
diario solo contiene asientos POSTED/REVERSED: un asiento manual o de apertura
nace como documento en borrador fuera del diario y lo asienta otra persona por
una función de la base (maker-checker, cuadre, período y guardas de siempre).
La numeración es una secuencia global, única y creciente por empresa (puede
tener huecos): una por empresa volvería a serializar los asientos que la 136
dejó concurrentes. El cierre blando admite solo ajustes manuales y de
apertura; un período cerrado, ninguno.

## D-014 La cartera es el subledger; el mayor la refleja por posiciones

Préstamos, cuotas y pagos deciden lo que el cliente debe; Contabilidad no
duplica el motor financiero. El motor contable compara lo que la política de la
empresa manda reconocer con la posición del préstamo, derivada de los
componentes de sus hechos vivos, y asienta la diferencia (devengo, cargos,
amortización, realización, provisión). La base verifica cada ajuste contra la
posición y su efecto al COMMIT, y nunca deja una posición negativa. La política
es de la empresa y versionada: base devengada por defecto, sin suspensión ni
tramos de provisión regulatorios impuestos. Las comisiones que forman parte del
rendimiento se difieren y se reconocen por interés efectivo, de modo que el
costo amortizado completo no exige cambiar el modelo. Una reestructuración no
inventa ingreso: lo capitalizado no reconocido queda por realizar. El castigo
usa primero la provisión y exige dos personas; lo cobrado después es
recuperación.

## D-015 Primer cobro web con AlgoBack

Solo el propietario pide el primer cargo inmediato mediante acción explícita.
Backend comprueba suscripción activa, tarjeta recurrente, ausencia de cobro
aprobado y fecha automática todavía futura en RD. El comando usa operación
durable: reintentos conservan su Idempotency-Key; un primer cargo aprobado o
pendiente impide crear otro. Renovaciones y e-CF quedan en AlgoBack.
