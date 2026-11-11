# C-07: segregación de funciones (SoD) —2026-11-09

**Dictamen: GO técnico local de F1, F2 y del informe de supervisión (fase 3); NO-GO productivo.** Una vulnerabilidad
confirmada y corregida (F1) y una debilidad en Caja corregida con autorización expresa del propietario (F2, 2026-11-09).
El resto de C-07 son decisiones de negocio: la fase 3 las **observa** sin bloquear (ver más abajo); la política
configurable (fase 2) sigue propuesta, sin implementar.

Alcance: gastos y pagos, conciliación bancaria, asientos, períodos, cierre anual, desembolsos, cobros, anulaciones,
ajustes, Caja y nómina. Sin cambios de cálculos, asientos, saldos, reversos, migraciones, contratos, versión, baselines
ni Financial Core semántico. Se parte de las auditorías previas, sin repetirlas:
[aprobaciones 1.3.16](../backend/docs/APPROVALS_SOD_AUDIT_1_3_16.md),
[correcciones y reversos](../backend/docs/OPERATIONAL_CORRECTIONS_REVERSALS_AUDIT.md) y
[R-02](ACCOUNTING_AUTHORIZATION_AUDIT_R02.md), donde C-07 nació.

## Método

Rutas de escritura de Contabilidad, cierre y operaciones financieras con sus permisos; servicios que deciden; guardas
de la base; descripción de cada permiso. **Criterio de vulnerabilidad**: un control que el sistema ya declara (permiso,
invariante o guarda) y que una vía elude. **Decisión de negocio**: la separación no está declarada en ninguna parte;
exigirla cambia la política.

## Controles SoD existentes (no se duplican)

| Proceso | Control | Dónde |
| --- | --- | --- |
| Asiento manual y apertura | Quien prepara no asienta (`posted_by <> created_by`) | Base y servicio (`ACCOUNTING_MANUAL_ENTRY_SELF_POSTING`) |
| Edición de borrador ajeno | Solo el preparador edita su borrador | `assertMaker` |
| Reverso de asiento manual | Solicitud y aprobación por personas distintas, también OWNER (148) | `ACCOUNTING_REVERSAL_SELF_APPROVAL_FORBIDDEN` |
| Castigo | Solicita uno, aplica otro | `LOAN_CHARGE_OFF_SELF_APPROVAL` |
| Adopción contable | Doble firma | `ACCOUNTING_ADOPTION_SELF_APPROVAL` |
| Préstamo | El creador y quien editó condiciones no aprueban (salvo OWNER) | `LOAN_SELF_REVIEW_FORBIDDEN`, `LOAN_EDITOR_REVIEW_FORBIDDEN` |
| Reverso de desembolso | Permiso propio, motivo y reautenticación | `financial.disbursements.reverse` |
| Caja | Revisión de cierre, diferencias y custodia por otra persona; traslados y excepciones de límite con otro aprobador; efectivo solo por el responsable (D-6) | `CASH_*_SELF_*`, D-6 |
| Pago de cuenta por pagar | Exige `accounting.journal.post` por banco y por Caja | Ruta y `cash.service` |
| Conciliación bancaria | Coincidencia contra la cuenta del banco; cierre solo con diferencia cero y todo conciliado; partidas inmutables | Guardas 141 |
| Cuentas controladas | Caja, cartera, banco y depósitos solo se mueven por sus hechos de origen | Guarda 124 |
| Cuentas de clientes | Operaciones, retenciones, transferencias y débitos con aprobador distinto | `ACCOUNT_*_SELF_*` |

## Matriz de conflictos, priorizada

| ID | Prio. | Operaciones en conflicto | Permisos | Escenario de abuso | Restricción existente | Clasificación | Control recomendado | Pocos empleados |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **F1** | P2 | Preparar un gasto y pagarlo por banco | `journal.create` frente a `journal.post` | Un preparador registra «gasto ya pagado por banco» y acredita el banco sin permiso de pago | Ninguna en esa vía: pagar después sí exige `journal.post` | **Vulnerabilidad. Corregida** | Exigir `journal.post` también al registrar pagado | Sin efecto si la persona ya puede pagar |
| **F2** | P2 | Custodiar la gaveta y ajustarla formalmente | Responsable + `cash.reconciliation.approve-exception` | Antes del arqueo, el cajero ajusta su propia caja y el faltante no genera expediente de diferencia | El cierre de un no propietario lo revisa otra persona y ve el ajuste | **Debilidad con control compensatorio. Corregida con autorización** | Rechazar el ajuste formal sobre la propia gaveta, salvo OWNER (como ya ocurre con las diferencias) | OWNER sigue exento; otra persona con el permiso ajusta |
| C-07a | P3 | Registrar y pagar el propio gasto | `journal.create` + `journal.post` | Gasto ficticio pagado por quien lo inventó | Auditoría; conciliación bancaria | Decisión de negocio | Pagador distinto por encima de un umbral configurable | Umbral 0 o desactivado |
| C-07b | P3 | Abrir, conciliar y cerrar una conciliación bancaria | `journal.create`, `journal.post`, `period.manage` | Ocultar una partida con una coincidencia forzada | La base exige la cuenta del banco, diferencia cero y partidas inmutables | Decisión de negocio | Quien cierra distinto de quien concilió, configurable | Desactivado por defecto |
| C-07c | P3 | Cerrar y reabrir un período | `period.manage`, `period.reopen` | Reabrir para asentar con fecha pasada | Permiso propio, motivo, auditoría y alcance de empresa (D-018) | Decisión de negocio | Reapertura con segundo aprobador, configurable | OWNER o excepción auditada |
| C-07d | P3 | Cerrar el ejercicio y revertir el cierre | `accounting.year_close` | Revertir para alterar un ejercicio ya informado | Motivo, auditoría y período del traslado abierto | Decisión de negocio | Reverso con solicitud y aprobación (patrón 148) | Igual |
| C-07e | P3 | Cobrar y anular el cobro | `payments.create`, `payments.void` | Cobrar, emitir recibo y anular para quedarse el efectivo | Motivo, compensatorio, bloqueo por operaciones posteriores; Caja exige billetes originales | Decisión de negocio | Anulación con aprobador por encima de un umbral | Umbral alto o desactivado |
| C-07f | P3 | Aprobar y desembolsar | `loans.approve`, `loans.disburse` | Aprobar y entregar el dinero sin segunda mirada | Readiness, idempotencia, Caja con denominaciones | Decisión de negocio | Desembolsador distinto del aprobador por umbral | Desactivado |
| C-07g | P3 | Condonar mora; cambiar tasa | `collections.late-fee.waive`, `loans.interest-rate.change` | Favorecer a un cliente sin límite | Motivo, idempotencia y alcance de cartera | Decisión de negocio | Umbral con aprobación | Umbral configurable |
| C-07h | P3 | Calcular, aprobar y pagar nómina | `payroll.manage`, `payroll.approve`, `journal.post` | Nómina inflada pagada por quien la calculó | El pago exige devengo asentado | Decisión de negocio | Aprobador distinto del que calcula | Desactivado |
| C-07i | P3 | Reverso de movimiento de Caja | `cash.movements.reverse` | Revertir un ingreso propio | Billetes disponibles, revisión del cierre | Decisión de negocio | Aprobador por umbral | Umbral |

No se encontraron P0/P1. La matriz cubre los procesos pedidos; Préstamos y Caja conservan la evidencia de sus auditorías.

## F1, corregida

`POST /accounting/operational-expenses` exige `accounting.journal.create` («Preparar asientos… borradores»). Con
`paidFromBankAccountId`, el mismo alta asentaba el crédito al banco. Pagar ese gasto más tarde exige
`accounting.journal.post` («Asentar… preparados por otra persona»), por banco (ruta) y por Caja (`cash.service`).

- Backend (`operational-accounting.service.ts`): con `paidFromBankAccountId` y sin `accounting.journal.post`, 403
  `ACCOUNTING_EXPENSE_PAYMENT_DENIED`, el mismo código que Caja. Antes de leer o escribir nada.
- Frontend: «Pagado por banco» y el pago de un gasto pendiente solo se ofrecen con ese permiso (`mayPayPayables`); sin
  él, la fila dice que lo paga quien puede asentar pagos.
- No cambia el asiento, el importe ni la idempotencia. Ambos permisos solo los concede el propietario
  (`OWNER_ONLY_GRANT_PERMISSIONS`) y ningún rol por defecto separa uno del otro: el defecto afectaba justo a la empresa
  que creó un rol de preparador para separar funciones.

**Evidencia** — `backend/test/postgres-sod-c07.test.ts`, rol runtime sin BYPASSRLS:

```bash
SECURITY_TEST_FILES=test/postgres-sod-c07.test.ts bash deployment/tests/security-sweep-local.test.sh
```

| Caso | Resultado |
| --- | --- |
| Preparador registra gasto pagado por banco | RED sin la corrección (lo registró); GREEN: 403 y nada escrito |
| Solicitud manipulada (banco y cuenta por pagar) | Rechazada; ya lo impedía la guarda de la base |
| Preparador registra pendiente; pagador registra pagado | Permitido |
| Banco de otra empresa | Rechazado, nada escrito en ninguna |
| Usuario limitado a otra sucursal | 403 |
| Tres pagos simultáneos del mismo gasto | Uno; los demás `ACCOUNTING_EXPENSE_ALREADY_PAID` |
| C-07a y C-07b vigentes | Documentados como comportamiento actual |

Frontend: spec de Contabilidad operativa 2/2 (Contabilidad 69/69).

## F2, corregida con autorización —2026-11-09

`addMovement` permite `FORMAL_ADJUSTMENT` a quien tenga `cash.reconciliation.approve-exception`, también sobre su
propia gaveta. Una salida formal con billetes que el libro cree presentes baja el esperado hasta el conteo: no nace
expediente de diferencia, que el responsable no puede decidir (`CASH_DIFFERENCE_SELF_REVIEW_DENIED`). El cierre de un no
propietario sigue exigiendo revisión por otra persona, que ve el ajuste con su motivo: por eso no es una elusión
completa. Contradecía el invariante «combinar roles nunca relaja una restricción de identidad»; D-6 había dejado las
correcciones «con su permiso» sin decidir el caso propio. El propietario lo autorizó expresamente («Sí, corrige F2»).

- Backend (`cash.service`, `addMovement`): un ajuste formal sobre la gaveta de la que se responde devuelve 403
  `CASH_ADJUSTMENT_SELF_DENIED`, salvo al propietario, que cierra su propia jornada sin revisión. Se comprueba después
  del permiso y antes de escribir. Las devoluciones de traspasos rechazados y las compensaciones de diferencias, que
  crea el sistema por el repositorio, no cambian.
- Frontend: el diálogo de movimientos solo ofrece «Ajuste formal» con el permiso y fuera de la propia caja, salvo el
  propietario (`canFormalAdjust`).
- Sin migración ni cambios de importes, denominaciones, asientos o cierres. Catálogo de errores de Caja actualizado.

**Evidencia** — `backend/test/postgres-cash-self-adjustment.test.ts`, rol runtime sin BYPASSRLS. RED antes del cambio:
el responsable ajustó su gaveta (2 de 5 casos fallaron). GREEN 5/5: el responsable con permiso no ajusta, ni de salida ni
de entrada, y nada queda escrito; combinar roles no lo relaja; otra persona con el permiso sí ajusta y sin él no; el
propietario ajusta la suya; otra empresa no alcanza la gaveta. Spec de Caja 66/66 con `canFormalAdjust`.

## Propuesta por fases

| Fase | Contenido | Necesita |
| --- | --- | --- |
| 0 (hecha) | F1 | — |
| 1 (hecha) | F2 | Autorizada el 2026-11-09 |
| 2 | **Política SoD por empresa**, en Configuración: para cada control de C-07a…i, *desactivado*, *aviso* o *exigir otra persona*, con umbral de importe y moneda. Por defecto lo actual. Excepción auditada: quien no tiene a otra persona puede ejecutar con motivo, y queda marcada. OWNER se rige por la misma política, sin exención implícita nueva | Migración (configuración versionada) y decisión de negocio por control |
| 3 (hecha) | Control detectivo sin bloqueo: informe de operaciones donde la misma persona hizo más de un paso, por período, control, persona y sucursal | Sin migración ni permiso nuevo; ver «Fase 3» |
| 4 | Patrón 148 (solicitud y aprobación) para reverso de cierre anual y reapertura de período cuando la política lo exija | Fase 2 y Financial Core |

Todo control nuevo se decide en el backend, con RBAC, RLS, alcance de sucursal y empresa; el navegador solo deja de
ofrecer lo que no procede. Para entidades pequeñas, el modo *aviso* y el umbral evitan bloquear operaciones legítimas.

## Fase 3: supervisión de funciones, solo observación —2026-11-09

Administración → Auditoría → **Supervisión de funciones** (`/auditoria/segregacion`). Para cada operación sensible del
período dice quién hizo cada paso y si fue la misma persona. **No bloquea, no cambia datos, no modifica ninguna política y
no califica a nadie**: la pantalla explica que «misma persona» es lo que la política vigente permite y que sirve para
revisar, no indica por sí sola una irregularidad. F1 y F2 siguen igual.

### Qué se puede detectar con fiabilidad

Solo se usan columnas de actor que escribe el propio flujo en la misma transacción que el hecho, no la bitácora: la
bitácora se purga a los 24 meses (147) y su texto no es un contrato. Sin migración, índices ni datos nuevos.

| Control | Pasos comparados (fuente) | Cobertura |
| --- | --- | --- |
| C-07a Gasto | Registró (`accounting_operational_expenses.created_by`) frente a Pagó (pago bancario o por Caja). «Pagado por banco» al registrar es un solo paso: misma persona | Completa |
| C-07b Conciliación | Abrió, concilió (todas las personas de sus líneas) y cerró. Misma persona si quien cierra abrió o concilió | Conciliaciones cerradas |
| C-07c Período | Transición de cierre previa frente a la reapertura (`accounting_period_transitions`), definitivo y blando | Sin transición previa: sin evidencia |
| C-07d Ejercicio | Cerró frente a revirtió (`accounting_fiscal_year_closes`) | Completa |
| C-07e Cobro | Registró frente a anuló. Un cobro del débito automático lo registra un proceso del sistema: funciones separadas, con nota | Completa |
| C-07f Préstamo | Aprobaciones manuales de la revisión vigente antes del desembolso frente a quien desembolsó. La aprobación automática por política (dos motivos constantes del alta, protegidos por una prueba) se separa con nota. Sin decisión: `loans.approved_by`; sin ninguno, sin evidencia | Desembolsos reales |
| C-07h Nómina | Calculó, aprobó y primer pago | Aprobadas |
| C-07i Caja | Registró frente a revirtió un movimiento | Completa |
| C-07g Condonación y tasa | — | **No incluido**: es una autoridad de un solo paso (quien condona no tiene contraparte que comparar). Detectarlo exige definir un umbral, que es la decisión de la fase 2 |

Clasificación: **misma persona** si un actor humano aparece en dos pasos que la matriz quiere separados;
**funciones separadas** si no; **sin evidencia suficiente** si falta el actor de un paso (solo datos heredados: casi todas
las columnas son NOT NULL; la base incluso rechaza una nómina sin `calculated_by`). Los ejecutores técnicos
(`SYSTEM_ACTOR_IDS`) cuentan como separados.

### Acceso, aislamiento y rendimiento

- Ruta `audit.view`, más acceso a todas las sucursales y sin límite de cartera (403 `SOD_COMPANY_SCOPE_REQUIRED` y
  `SOD_PORTFOLIO_SCOPE`), como la información de cierres (C-12): con alcance parcial vería operaciones ajenas.
- Cada control exige además la consulta de su dominio (`accounting.view`, `payments.view`, `loans.view`,
  `payroll.view`, `cash.view`); los que faltan no se consultan y la respuesta los nombra (`omitted`).
- Una sola consulta por petición bajo RLS de la empresa: el conjunto filtrado se materializa una vez y de él salen total,
  resumen y página. Filtros, búsqueda (comodines escapados) y paginación en el servidor; período máximo 366 días,
  página máxima 100. Exportación CSV de todo el resultado con el formateador canónico; por encima de 20 000 operaciones
  se rechaza (422) en vez de recortar.
- Opciones de filtro: personas y sucursales de la empresa, sin ejecutores técnicos (como Auditoría).
- Medido con 200 000 cobros: p50 150 ms, p95 163 ms; exportación rechazada en 307 ms.

### Pantalla

Página propia con encabezado, aviso de política, filtros (búsqueda, período, control, resultado, persona y sucursal
cuando hay varias), resumen por control con accesos a cada resultado, tabla con los pasos y sus personas, paginación,
detalle accesible (Escape y foco devuelto) con enlace a Auditoría por el identificador, y exportación. Sin códigos
internos. Auditoría la enlaza solo si la sesión tiene el alcance requerido; el servidor decide.

### Evidencia

| Prueba | Resultado |
| --- | --- |
| `postgres-sod-supervision.test.ts` con el rol runtime (operaciones reales: cierres, conciliaciones, gastos, préstamos, cobros, nómina y Caja) | 9/9: exactitud, filtros y opciones, paginación, autorización, manipulación, aislamiento, exportación, solo lectura (huella idéntica) y motivos automáticos; rendimiento opcional con `SOD_PERF_ROWS` |
| Unitarias de la pantalla y la lógica | 17 nuevas (Seguridad 165/165) |
| E2E `playwright.sod-supervision.config.ts` (acceso desde Auditoría, teclado, filtro en servidor, período inválido, CSV, cinco anchos 390–1440) | Chromium, WebKit y Firefox 9/9 cada uno |

Límites: no se probó en producción ni con datos reales; el E2E usa la siembra de Préstamos (un desembolso sin
aprobación registrada, «sin evidencia»), y la exactitud por control la cubre la prueba PostgreSQL. La supervisión no
sustituye a la fase 2: no impide nada.

## Regresiones

| Prueba | Resultado |
| --- | --- |
| PostgreSQL completo con P0, Financial E2E, contabilidad, pagos y Caja (tras la fase 3) | 1588 pasan, 0 fallos; 1 omitida: el rendimiento opcional de la supervisión |
| Supervisión, C-07, F2 y RBAC con el rol runtime del barrido de seguridad | 35/35 (1 omitida: rendimiento opcional). Antes: C-07 8/8 y F2 5/5 (RED 7/8 y 3/5 sin cada corrección) |
| Backend (tras la fase 3) | 1172 pasan, 0 fallos, 240 omitidas (raíces de PostgreSQL, ejecutadas aparte, y Dart); arquitectura 5/5; build |
| Frontend `verify:full` (tras la fase 3) | 1744/1744, tipos, arquitectura y build. La primera pasada detectó un ciclo Seguridad↔Caja por las etiquetas de movimientos; se movieron a `shared/utils/cash-movement-labels.ts` (Caja las reexporta) |
| E2E supervisión | Chromium, WebKit y Firefox 9/9 |

Comandos en [TESTING](TESTING.md#sod-c-07-2026-11-09).

## Riesgos residuales

- Un responsable no propietario que hoy corrija su propia gaveta necesita a otra persona con el permiso.
- C-07a…i según la decisión de negocio de cada control; hasta entonces, la auditoría y las guardas de la base son los
  controles.
- Un rol personalizado con `journal.create` sin `journal.post` ya no puede registrar gastos pagados por banco: revisar
  esos roles antes de desplegar.
- No probado: producción, navegador para el formulario de gastos (spec y tipos sí).
- La supervisión observa y no impide: una operación de «misma persona» sigue permitida hasta que se decida la fase 2.
- C-07g no tiene contraparte que comparar; queda fuera del informe hasta definir umbrales.
- El rendimiento se midió con 200 000 cobros en local; con volúmenes mayores, acotar el período (máximo un año).
