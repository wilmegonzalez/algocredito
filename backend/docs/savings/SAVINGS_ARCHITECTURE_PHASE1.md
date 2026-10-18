# Cuentas de ahorro y depósitos — Fase 1: investigación y diseño de arquitectura

> **Sustituido** por [Cuentas de clientes — revisión 2](../accounts/CUSTOMER_ACCOUNTS_ARCHITECTURE.md)
> (2026-10-17): el módulo pasa a ser general y no exclusivo de ahorro ni de
> cooperativas. Este documento se conserva como evidencia y para las secciones que
> la revisión declara vigentes.

Estado: **PROPUESTA DE DISEÑO — NO IMPLEMENTADA. Requiere autorización expresa
del propietario antes de cualquier cambio de código, schema o Financial Core.**

Fecha: 2026-10-17. Alcance de esta fase: lectura del repositorio, análisis y
diseño. No se modificó código, schema, migraciones, bases persistentes,
producción ni versión. No hay commit, push, tag ni deploy.

Este documento no es asesoría legal. Los requisitos regulatorios citados son
una lectura técnica preliminar que debe validar un asesor jurídico dominicano.

---

## 1. Diagnóstico del sistema actual

### 1.1 Estado detectado

| Elemento | Valor real |
| --- | --- |
| HEAD | `53acbeb` — release AlgoCrédito 1.4.2 |
| Producto (backend/frontend `package.json`) | **1.4.2** (el pedido citaba 1.4.1; 1.4.2 conserva la misma arquitectura CJ/EG y el sellado 159) |
| Schema del repositorio / baseline / `EXPECTED_SCHEMA_VERSION` | **159** (`algocredito_baseline_v159.backup`) |
| Árbol de trabajo | limpio al inicio de esta fase |
| Base local persistente | 157 según `docs/PROJECT_STATE.md`; no se consultó ni se modificó |

### 1.2 Lo que no existe

No hay ningún concepto de cuenta de ahorro, depósito de cliente, saldo de
cliente, retención (hold), mandato de débito ni pasivo por captación:

- búsqueda de `savings`, `ahorro` y `SAVINGS` en `backend/src`: sin resultados;
- el plan de cuentas `RD_LENDING_SME` (138/140) no tiene cuenta de depósitos de
  clientes; sus pasivos son proveedores, impuestos, nómina, financiamientos,
  pagos por aplicar (2600) y cobros por cuenta de terceros (2910);
- `controlled_by` del plan de cuentas solo admite `CASH`, `LOANS` y `BANK`
  (`algocredito_upgrade_138_accounting_chart_profile.sql:128`);
- el perfil `RD_SB_SUPERVISED` existe en el modelo sin plantilla.

AlgoCrédito hoy modela un prestamista **que presta su propio dinero**. Captar
dinero del público convierte a la empresa en deudora de sus clientes; es un
cambio de naturaleza del negocio, no solo una funcionalidad.

### 1.3 Arquitectura relevante verificada en código

- **Una base compartida multiempresa** con `tenant_id`, FK compuestas y RLS
  `FORCE ROW LEVEL SECURITY` + `tenant_isolation`; runtime sin `BYPASSRLS` y
  distinto del dueño (`deployment/scripts/lib/runtime-privileges.sql`).
- **Cobro de préstamos** (`modules/payments/payment-registration.service.ts`):
  es un `RequestHandler` (`postPayments`, línea 146) con toda la transacción en
  línea: clave idempotente con lock consultivo y huella, `FOR UPDATE OF l` del
  préstamo, contexto de caja, límites, `withReceiptNumber` (REC), allocations
  por waterfall, validación de suma, evento contable por componentes con un
  **rol de control según el método** (`paymentControlRole`), snapshot del
  recibo y auditoría. No existe un servicio invocable sin HTTP.
- **Métodos de pago**: enum cerrado en `shared/http/request-helpers.ts:519`
  (`CASH`, `TRANSFER`, `BANK_DEPOSIT`, `CARD`, `CHECK`, `DIRECT_DEBIT`,
  `DIGITAL`, `OTHER`), configuración por tenant en `tenant_payment_methods`
  (`produces_physical_cash`, `requires_bank_reconciliation`, referencia,
  evidencia) y mapeo contable en `accounting-ledger.service.ts:80-90`.
- **Motor contable** (`accounting-ledger.service.ts`): hechos durables en
  `accounting_events` (PENDING/UNMAPPED/POSTED/REVERSED/CANCELED/NO_GL_EFFECT),
  idempotencia `operation:sourceType:sourceId`, asiento por mapeo de tipo de
  operación, por roles/componentes (`COMPONENT_PLAN`) o por líneas explícitas;
  reverso enlazado; diario `POSTED` inmutable; períodos, cierre anual,
  adopción, conciliación cartera ↔ mayor.
- **Caja**: jornadas con custodio inmutable, libro de denominaciones, inventario
  esperado, `cash_movements` con `source_type/source_id` (patrón del desembolso
  en efectivo, 116), series globales CJ/EG (`nextCashOperationCode`, 158),
  sellado de códigos originales (159), límites con excepciones autorizadas,
  `assertBusinessDayOpen` y la barrera compartida `operational_day_lock_149`.
  El esperado de cierre suma automáticamente todo `cash_movements` POSTED de la
  jornada (`cash.repository.ts:679-693`).
- **Reversos**: `financial_reversals` (026) con `operation_type IN ('PAYMENT',
  'DISBURSEMENT','RECEIPT','OTHER')`, snapshots previo/resultante, únicos por
  operación y referencia compensatoria. El reverso genérico de un movimiento de
  caja rechaza movimientos con origen (`cash.service.ts:954`): el origen tiene
  su propio reverso, como el desembolso.
- **Numeraciones** (155–158): motor comercial con formatos y reservas
  append-only, barrera de formato, savepoint y reintento por UNIQUE, preview sin
  consumo, próximo consecutivo editable y registro de códigos legados.
- **Clientes**: solo personas (`CEDULA`/`PASSPORT`), aprobación maker-checker,
  archivado/anonimización condicionados por dependencias
  (`client-lifecycle.rules.ts:9`). No hay campos KYC de cumplimiento (PEP,
  nacionalidad, origen de fondos, ingresos, perfil de riesgo, beneficiario
  final); la auditoría del expediente ya lo registró como capacidad ausente.
- **Habilitación de módulos**: `OPTIONAL_FEATURE_CATALOG` en
  `shared/entitlements.contract.ts` (accounting, payroll, employees, collections,
  portfolio, cash), resuelto por el entitlement confirmado de AlgoBack. Es una
  autorización **comercial**, no legal.
- **Plataforma**: API interna M2M firmada (`modules/internal-platform`) usada
  para suspender, reactivar, extender pruebas y vincular el plan interno, con
  actor, motivo y auditoría.
- **Auditoría**: `audit()` en la transacción, `audit_logs` append-only para el
  runtime (147). La purga de 24 meses solo excluye acciones `ACCOUNTING_%`,
  `FISCAL_%`, `LOAN_CHARGE_OFF_%` y entidades `accounting-%`/`fiscal-%`
  (`algocredito_upgrade_147_*.sql:33`).
- **Trabajos de fondo**: `shared/worker-lifecycle.ts` (`startWorkerLoop`),
  workers por empresa (aging, cartera, tasas, metas, notificaciones) y outbox
  transaccional de notificaciones.

---

## 2. Componentes existentes reutilizables

| Necesidad | Se reutiliza | Observación |
| --- | --- | --- |
| Titular | `clients` (aprobación, archivado, privacidad, sucursal) | Añadir la dependencia «tiene cuentas de ahorro» al ciclo de vida |
| Libro mayor | `accounting_events` + diario/mayor existentes | **No se crea un segundo libro mayor** |
| Pasivo de clientes | Roles de cuenta por tenant + cuenta controlada | Nuevo rol y nuevo valor de `controlled_by` |
| Efectivo | Jornada, custodio, denominaciones, `cash_movements` con origen, CJ/EG, límites, día operativo | Patrón exacto del desembolso en efectivo |
| Cobro de préstamos | `postPayments` (waterfall, allocations, REC, contabilidad) | Nuevo método de pago, sin otro motor |
| Reverso | `financial_reversals`, `reverseAccountingEvent` | Ampliar `operation_type` con un tipo de ahorro |
| Número de cuenta | Motor comercial de numeraciones | Nuevo módulo `SAVINGS_ACCOUNTS` |
| Comprobante | `receipt-document`/renderers HTML-PDF con snapshot inmutable | Nuevo tipo de documento |
| Doble control | Patrones de solicitudes 148, excepciones de límites, SoD por identidad | Sin motor de aprobaciones nuevo |
| Reautenticación | `reauthenticateForSensitiveAction` (MFA) y su middleware de ruta | Retiros grandes y reversos |
| Evidencias KYC | Módulo `documents` (bytes/MIME/antivirus) | Formularios firmados, identificación |
| Habilitación | Entitlement + API interna firmada | Doble llave: comercial y legal |
| Débitos futuros | `startWorkerLoop`, recorrido por empresa con `app.tenant_id`, outbox | Sin scheduler nuevo |
| Exportaciones | Máscara `sensitive.export`, CSV/XLSX canónicos | Saldos son datos sensibles |
| Idempotencia | Lock consultivo + UNIQUE + huella, 409 `IDEMPOTENCY_CONFLICT` (DIS-01) | Mismo contrato |

---

## 3. Modelo de datos propuesto

Todas las tablas: `tenant_id`, PK `(id)` con `UNIQUE (tenant_id, id)`, FK
compuestas por tenant, RLS `FORCE` con `tenant_isolation`, alcance de sucursal
donde aplique, runtime sin DDL/TRUNCATE. Dinero `numeric(18,2)` y BigInt en
Node (`moneyToMinor`). Ninguna columna de saldo editable por el runtime.

### 3.1 Habilitación regulatoria (llave legal)

`savings_regulatory_authorizations` (append-only)

- `entity_class`: `COOPERATIVE_IDECOOP`, `SB_SUPERVISED_ENTITY`,
  `OTHER_LEGALLY_AUTHORIZED` (lista cerrada, ampliable por migración).
- `authority`, `license_reference`, `evidence_document_id`, `valid_from`,
  `valid_until`, `scope_note` (por ejemplo «solo socios»).
- `status`: `ACTIVE`, `SUSPENDED`, `REVOKED`, como filas nuevas, nunca UPDATE.
- `granted_by` = actor de plataforma firmado (API interna M2M), `reason`.

La empresa no puede habilitarse a sí misma: una declaración del tenant no es
una autorización. La llave comercial (`savings` en `OPTIONAL_FEATURE_CATALOG`)
es independiente y no la sustituye.

### 3.2 Producto

`savings_products` + `savings_product_versions` (versión inmutable, como
`tenant_policy_versions`):

- `code`, `name`, `kind` = `DEMAND` (a la vista; único valor en v1), `currency`
  (v1: `DOP`, con CHECK en el producto, no en la cuenta).
- Reglas: saldo mínimo de apertura, saldo mínimo de permanencia, límites de
  retiro por operación y por día, umbral de doble control, días para
  inactividad, `allows_third_party_deposits`.
- Placeholders desactivados en v1: tasa de interés (NULL), comisiones (ninguna),
  sobregiro (siempre 0 por CHECK).
- La cuenta referencia la versión vigente al abrirse; un cambio de producto
  crea otra versión y no reescribe cuentas existentes.

### 3.3 Cuenta y titulares

`savings_accounts`

- `account_number` (AHO-…, motor de numeraciones; `UNIQUE (tenant_id,
  account_number)`, sellado tras la asignación inicial como en 159).
- `product_id`, `product_version_id`, `currency`, `branch_id` (sucursal de
  servicio), `opened_by`, `approved_by`, `opened_at`, `closed_at/by/reason`.
- `status`: `PENDING_APPROVAL` → `ACTIVE` ↔ `SUSPENDED`; `ACTIVE` → `DORMANT`;
  cualquiera → `CLOSED` (terminal, solo con saldo y retenciones en cero).
- `restriction`: `NONE`, `NO_DEBITS`, `NO_CREDITS`, `TOTAL` (bloqueos), separada
  del estado para no mezclar ciclo de vida con medidas cautelares.
- Proyección mantenida **solo por trigger** al insertar un movimiento:
  `ledger_balance`, `last_sequence`. El runtime no tiene UPDATE sobre esas
  columnas; un trigger rechaza cualquier cambio que no venga del insert.
- `version` para concurrencia optimista en cambios administrativos.

`savings_account_holders`

- `client_id`, `role` (`PRIMARY`; futuro `JOINT`, `AUTHORIZED_SIGNER`,
  `BENEFICIARY`), `valid_from/until`. v1: exactamente un `PRIMARY` vigente por
  CHECK/índice parcial. Así las cuentas mancomunadas no exigen remodelar.

`savings_account_status_events` (append-only): estado/restricción anterior y
nuevo, actor, motivo, referencia (orden judicial, cumplimiento, cliente).

### 3.4 Subledger de movimientos

`savings_transactions` (append-only: UPDATE/DELETE/TRUNCATE rechazados por
trigger, también para el dueño, como `cash_sequence_legacy_codes`)

- `account_id`, `sequence_no` (consecutivo sin huecos por cuenta, tomado del
  bloqueo de la cuenta), `transaction_type`: `DEPOSIT`, `WITHDRAWAL`,
  `LOAN_PAYMENT_DEBIT`, `REVERSAL`; futuros `TRANSFER_IN/OUT`, `INTEREST_CREDIT`,
  `WITHHOLDING_TAX`, `FEE`.
- `direction` (`CREDIT` aumenta el saldo del cliente, `DEBIT` lo reduce),
  `amount > 0`, `currency` = moneda de la cuenta.
- `balance_after` (instantánea inmutable), `operational_date`, `posted_at`.
- `channel`: `CASH_COUNTER`, `INTERNAL` (futuros `BANK_TRANSFER`, `PORTAL`,
  `MOBILE`, `AUTO_DEBIT`).
- Enlaces: `cash_movement_id`, `payment_id`, `accounting_event_id`,
  `reversal_of` (`UNIQUE` parcial: un único reverso por movimiento),
  `mandate_execution_id` (futuro).
- `idempotency_key` (`UNIQUE (tenant_id, idempotency_key)`),
  `request_fingerprint`, `actor_id`, `depositor_*` (identidad de un tercero que
  deposita, si el producto lo permite), `verification` (cómo se verificó al
  titular en un retiro), `voucher_snapshot` jsonb inmutable.
- No hay columna `status`: «reversado» se deriva de la existencia del reverso.
  El original nunca cambia.

### 3.5 Retenciones

`savings_holds` + `savings_hold_events` (append-only): monto, tipo
(`LEGAL_ORDER`, `COMPLIANCE`, `OPERATIONAL`, `FUNDS_IN_CLEARING`, futuro
`GUARANTEE`), referencia, vencimiento, colocación y liberación por personas
distintas cuando el tipo lo exige. El monto retenido se calcula de los eventos.

### 3.6 Débitos automáticos (diseño futuro, sección 11)

`savings_debit_mandates` y `savings_debit_executions`.

### 3.7 Estados de cuenta

Derivados, nunca guardados: saldo inicial = `balance_after` del último
movimiento anterior al período; movimientos del período; saldo final. Un PDF
emitido se conserva como snapshot en `documents` si se entrega al cliente.

---

## 4. Arquitectura del ledger

### 4.1 Decisión: subledger del cliente + mayor existente

Se propone el mismo principio ya vigente para la cartera (D-014: «la cartera es
el subledger; el mayor la refleja»):

1. **Por cuenta**, la autoridad del saldo es la cadena append-only de
   `savings_transactions` (`balance_after` encadenado bajo bloqueo de la cuenta).
2. **En el mayor**, cada hecho con efecto contable produce exactamente un evento
   en `accounting_events` dentro de la misma transacción, con débitos = créditos
   y un pasivo controlado `Depósitos de ahorro de clientes`.
3. **Conciliación**: Σ saldos del subledger por empresa/sucursal/moneda =
   saldo de la cuenta controlada en el mayor. Se reutiliza el patrón de
   conciliación cartera ↔ mayor y el tablero de salud contable (144).

No se crea un segundo libro mayor: el diario sigue siendo
`accounting_journal_entries/_lines`. El subledger es el detalle por cliente,
como las cuotas y allocations lo son para los préstamos.

### 4.2 Por qué no basta un «saldo» en una tabla

- Un saldo editable no explica cómo llegó a su valor ni resiste auditoría.
- Un saldo solo en el mayor no da granularidad por cuenta ni bloqueo por cuenta
  sin cargar el libro entero; el mayor no tiene dimensión de cuenta de ahorro.
- La cadena con `balance_after` da: lectura O(1), prueba de integridad
  (`balance_after[n] = balance_after[n-1] ± amount[n]`), estados de cuenta y
  conciliación independiente.

### 4.3 Garantías y dónde se imponen

| Garantía | Mecanismo propuesto |
| --- | --- |
| Integridad transaccional | Una transacción por comando: subledger + caja + evento contable + comprobante + auditoría |
| Partida doble | Motor contable existente (débitos = créditos > 0) |
| Inmutabilidad | Triggers append-only en movimientos, eventos de retención y estados; diario POSTED ya inmutable |
| Reverso | Movimiento `REVERSAL` enlazado + `reverseAccountingEvent` + `financial_reversals` |
| Idempotencia | Lock consultivo por clave + UNIQUE + huella; misma clave con otro contenido → 409 |
| Concurrencia | `SELECT … FOR UPDATE` de la cuenta antes de calcular; orden de bloqueo fijo (4.4) |
| Doble aplicación | UNIQUE de clave, UNIQUE de reverso, evento contable con identidad única |
| Sobregiro | CHECK `balance_after >= 0` en la base y verificación de disponible en el servicio |
| Moneda | Moneda fija de la cuenta; CHECK movimiento = cuenta; eventos por moneda; sin FX |
| Conciliación | Subledger ↔ mayor, cadena de saldos y caja ↔ inventario ya existente |
| Auditoría | `audit()` en la transacción; retención de 10 años para eventos de ahorro (4.6) |
| Tenant | RLS FORCE, tenant de la sesión, nunca del payload |

### 4.4 Orden de bloqueo

Para no introducir interbloqueos con el cobro actual:

1. barrera compartida del día (`operational_day_lock_149`), como hoy;
2. préstamo (`FOR UPDATE OF l`), solo si la operación lo involucra;
3. cuenta de ahorro (`FOR UPDATE`);
4. jornada de caja / denominaciones (rutas existentes).

Depósito y retiro solo usan 1, 3 y 4. El pago desde cuenta y el débito
automático usan 1, 2, 3. La implementación debe probarlo con concurrencia real.

### 4.5 Contabilidad del pasivo

- Cuenta nueva sugerida: `2700 Depósitos de ahorro de clientes` (LIABILITY,
  naturaleza CREDIT, `controlled_by = 'SAVINGS'`). Las plantillas publicadas son
  inmutables: se necesita una edición nueva o la siembra al habilitar el
  producto, sin tocar planes ya personalizados.
- Rol nuevo `SAVINGS_DEPOSITS_LIABILITY`, mapeable por el contable. Una
  cooperativa o entidad supervisada puede tener su propio catálogo; por eso se
  resuelve por rol, nunca por código fijo.
- **El producto no se habilita con el rol sin mapear.** Hoy un hecho sin cuenta
  queda UNMAPPED y no se asienta; aquí eso significaría efectivo físico sin
  reflejo en el mayor y un bloqueo de cierre por
  `CASH_RECONCILIATION_MISMATCH`. Para ahorro el mapeo es requisito de
  disponibilidad (fallo cerrado), no un pendiente tolerable.
- Los depósitos son **pasivo, nunca ingreso**. No llevan ITBIS. Solo una
  comisión futura sería ingreso; un interés futuro sería gasto financiero.
- `controlled_by = 'SAVINGS'` impide asientos manuales directos sobre el pasivo,
  como ya ocurre con CASH/LOANS (`algocredito_upgrade_141_*.sql:232`).

### 4.6 Retención de evidencia

La purga de auditoría de 24 meses borraría eventos de ahorro que no empiezan
por `ACCOUNTING_`. La Ley 155-17 exige conservar registros por 10 años
(a validar). El subledger conserva los hechos, pero la auditoría de ahorro
(aperturas, retiros, verificaciones, bloqueos) debe excluirse de la purga en
una migración nueva (prefijo `SAVINGS_%`, entidades `savings-%`).

---

## 5. Gestión de saldos

| Saldo | Definición |
| --- | --- |
| Contable (`ledger_balance`) | `balance_after` del último movimiento |
| Retenido | Σ retenciones activas |
| Mínimo exigido | Saldo de permanencia de la versión de producto |
| Disponible | contable − retenido − mínimo (nunca negativo para debitar) |

- Un débito exige disponible ≥ monto **después** del bloqueo de la cuenta.
- Un crédito siempre incrementa el contable; si el producto lo exige (cheques o
  transferencias futuras) entra con retención `FUNDS_IN_CLEARING` que se libera
  sola al vencer. En v1 (solo efectivo) la disponibilidad es inmediata.
- Inactividad: tras N días sin movimiento iniciado por el cliente pasa a
  `DORMANT`; reactivarla exige verificación del titular. Cuentas abandonadas y
  su eventual traspaso legal: requisito a validar.
- Redondeo: centavos exactos, sin redondeo de presentación en la autoridad.
- Cierre de cuenta: solo con saldo cero, sin retenciones ni mandatos activos;
  el saldo restante se retira o transfiere antes.

---

## 6. Diseño del depósito en efectivo

Comando único, todo o nada.

1. Autenticación, tenant de sesión, permiso `savings.transactions.deposit` y
   función operativa de cajero con jornada abierta.
2. Llaves: autorización regulatoria activa, entitlement `savings`, rol contable
   mapeado, Caja habilitada.
3. Idempotencia: lock consultivo por clave; replay idéntico devuelve el mismo
   resultado; contenido distinto → 409.
4. Cuenta por número/ID dentro del tenant y sucursal autorizada; titular
   aprobado, no archivado ni anonimizado; cuenta `ACTIVE` (o `DORMANT` si se
   decide que un depósito la reactiva) y sin restricción de créditos.
5. Depositante: titular o tercero identificado si el producto lo permite.
6. `assertBusinessDayOpen`, barrera del día, límites de caja (nuevo tipo de
   operación o reutilizar `CASH_INFLOW`), control de efectivo (RTE, sección 12).
7. `FOR UPDATE` de la cuenta; nuevo `balance_after`; insertar el movimiento.
8. `cash_movements` INFLOW con origen `savings_transaction` y su tipo propio;
   denominaciones recibidas y cambio entregado; CJ con `nextCashOperationCode`
   bajo la misma regla de cajero asignado; sellado 159 intacto.
9. Evento contable `SAVINGS_DEPOSIT_CASH`: débito caja del cajero
   (`CASHIER_CASH_CONTROL`), crédito `SAVINGS_DEPOSITS_LIABILITY`. **El
   movimiento de caja no crea su propio evento** (patrón del desembolso).
10. Comprobante: snapshot inmutable con empresa, sucursal, caja, cajero y su
    código, operación CJ, número de cuenta, titular, importe, referencia,
    fecha/hora y fecha operativa (mostrar saldo posterior: decisión pendiente).
11. `audit()` y outbox opcional. COMMIT.

Cualquier error revierte todo: no se consume CJ, no cambia saldo ni inventario,
no queda asiento.

## 7. Diseño del retiro en efectivo

1. Permiso `savings.transactions.withdraw`; cajero con jornada abierta.
2. Verificación del titular registrada (documento presentado, quién verificó,
   método); evidencia opcional de firma.
3. Cuenta `ACTIVE`, sin restricción de débitos; no `DORMANT` sin reactivación.
4. Bloqueo de la cuenta; disponible ≥ monto; límites por operación/día del
   producto y límites de caja.
5. Sobre el umbral: doble control (solicitud y aprobación por otra persona,
   patrón 148) o reautenticación del supervisor; decisión del propietario.
6. Inventario: denominaciones entregadas con disponibilidad en la gaveta.
7. EG; `cash_movements` OUTFLOW con origen; evento `SAVINGS_WITHDRAWAL_CASH`
   (débito pasivo, crédito caja del cajero).
8. Comprobante con línea de firma del titular; auditoría; COMMIT.

Segregación: nadie opera su propia cuenta (personal con cuenta); quien aprueba
no es quien ejecuta.

---

## 8. Integración con Caja

- **CJ** solo para depósitos en efectivo; **EG** solo para retiros en efectivo.
- Pago de cuota desde cuenta, transferencias entre cuentas o débitos
  automáticos **no consumen CJ/EG**: no son operaciones de caja.
- Código de cajero = quién; código de caja = dónde; número de cuenta = de quién
  es el dinero; CJ/EG = la operación física. Ninguno sustituye a otro.
- Al registrar el lado físico como `cash_movements` con origen, el esperado de
  cierre de la jornada lo incluye sin modificar la consulta de cierre
  (`movement_totals` suma todos los POSTED).
- El reverso genérico de Caja ya rechaza movimientos con origen; el reverso de
  un depósito o retiro lo hace el servicio de ahorro con un movimiento
  compensatorio de caja nuevo, como el reverso del desembolso.
- Cambios de esquema en Caja (protegido): nuevos `movement_type`
  (`SAVINGS_DEPOSIT`, `SAVINGS_WITHDRAWAL`) y `source_type`
  (`savings_transaction`, `savings_transaction_reversal`) con sus CHECK de
  coherencia; tipos de límite nuevos.

## 9. Integración con Contabilidad

| Hecho | Tipo de operación propuesto | Débito | Crédito |
| --- | --- | --- | --- |
| Depósito en efectivo | `SAVINGS_DEPOSIT_CASH` | `CASHIER_CASH_CONTROL` | `SAVINGS_DEPOSITS_LIABILITY` |
| Retiro en efectivo | `SAVINGS_WITHDRAWAL_CASH` | `SAVINGS_DEPOSITS_LIABILITY` | `CASHIER_CASH_CONTROL` |
| Cuota pagada desde la cuenta | `LOAN_PAYMENT_SAVINGS` (el evento del propio cobro) | `SAVINGS_DEPOSITS_LIABILITY` (rol de control) | Componentes del waterfall (sin cambios) |
| Reverso | Reverso enlazado del evento original | inverso | inverso |
| Futuro: depósito bancario | `SAVINGS_DEPOSIT_BANK` | `PAYMENT_BANK_CONTROL` | pasivo |
| Futuro: interés | `SAVINGS_INTEREST_ACCRUAL` + retención | gasto financiero | pasivo / retenciones 2210 |

- Un hecho, un evento: el subledger guarda `accounting_event_id`; en el pago
  desde cuenta, el débito al subledger referencia el evento del cobro, sin
  segundo asiento.
- Período cerrado o ejercicio cerrado: las guardas existentes rechazan el
  evento y, con él, toda la operación.
- Corte diario: el snapshot debería informar depósitos y retiros por moneda
  (OCL-03); cambio del corte protegido, decisión pendiente.
- Cierre de período: decidir si una diferencia subledger ↔ mayor lo bloquea.
- Dimensión contable: v1 usa `customer_id` existente y el origen; añadir
  `savings_account_id` a las líneas del diario es opcional y protegido.

## 10. Integración con Préstamos (pago desde cuenta)

**Regla: no se crea otro motor de pagos.** El pago desde cuenta es un cobro
ordinario con un medio de pago nuevo.

- Método nuevo `SAVINGS_ACCOUNT` (enum de `paymentSchema`, CHECK de
  `payments.method`, fila en `tenant_payment_methods` con
  `produces_physical_cash = false`, sin conciliación bancaria) y campo
  `savingsAccountId`.
- Dentro de la misma transacción de `postPayments`, después del bloqueo del
  préstamo: bloqueo de la cuenta, validación del vínculo (titular = prestatario,
  o autorización expresa si se permite pagar préstamos de terceros),
  disponible ≥ importe, movimiento `LOAN_PAYMENT_DEBIT` con `payment_id`.
- El evento contable es el del cobro, con `paymentOperationType` →
  `LOAN_PAYMENT_SAVINGS` y `paymentControlRole` →
  `SAVINGS_DEPOSITS_LIABILITY`. Waterfall, allocations, mora, interés, saldos,
  REC y snapshot del recibo no cambian; solo el medio de pago.
- Sin jornada de caja ni CJ/EG: el contexto de caja debe tratarlo como canal
  interno (`cash-payment-link.service.ts`).
- Anulación (`payment-void.service.ts`): en la misma transacción, crédito
  compensatorio `REVERSAL` a la cuenta y reverso del evento. Si la cuenta ya
  está cerrada, la anulación se bloquea hasta decidir cómo devolver el dinero.
- Vista previa sin cambios: la distribución es la misma para cualquier medio.

Puntos de integración y riesgo: `postPayments` es un handler HTTP. El débito
automático necesita invocar el mismo cobro sin petición. Se propone extraer un
comando `registerPayment(client, actor, input)` con equivalencia byte a byte
del resultado, en una fase propia y autorizada, con recertificación P0 completa.

## 11. Débitos automáticos (diseño futuro)

`savings_debit_mandates`

- Cuenta de origen, préstamo de destino, alcance (`INSTALLMENT_DUE`), límite por
  ejecución y por mes, vigencia, estado (`ACTIVE`, `REVOKED`, `EXPIRED`).
- Consentimiento verificable: documento firmado en `documents`, hash del texto
  de términos aceptado, canal, quién lo capturó y cuándo.
- Revocación inmediata, con actor y motivo, append-only; efectiva para cualquier
  ejecución que todavía no haya bloqueado la cuenta.

`savings_debit_executions`

- Mandato, cuota/vencimiento, fecha programada, intento, resultado
  (`SCHEDULED`, `SUCCEEDED`, `INSUFFICIENT_FUNDS`, `SKIPPED`, `FAILED`),
  `payment_id`, movimiento de ahorro.
- Clave idempotente `mandate:installment:attempt`; una cuota no se debita dos
  veces aunque el worker se repita o compita con un cobro manual (el bloqueo del
  préstamo vuelve a leer lo exigible).

Ejecución

- Worker por empresa con `startWorkerLoop`, fecha operativa y zona horaria de la
  empresa, día operativo abierto, actor de sistema identificable.
- Importe = lo exigible de la cuota más antigua (`cumulativeSettlementAmount`,
  sin que Angular sume dinero), acotado por el mandato.
- Fondos insuficientes: registrar el intento, política de reintentos acotada,
  sin débito parcial salvo decisión explícita.
- Notificaciones por el outbox existente (éxito, fallo, revocación).
- Auditoría completa y reporte de ejecuciones.

## 12. Seguridad, RBAC, RLS y auditoría

### 12.1 Habilitación en tres llaves (todas obligatorias, fallo cerrado)

1. **Legal**: autorización regulatoria activa registrada por la plataforma
   mediante la API interna firmada, con evidencia. No autogestionable.
2. **Comercial**: feature `savings` del entitlement.
3. **Operativa**: rol contable mapeado, producto configurado, numeración y, para
   efectivo, Caja habilitada.

Al suspender o revocar: bloquear aperturas y depósitos; **permitir** retiros,
consultas y cierres para no retener dinero de los clientes (decisión pendiente).

### 12.2 Permisos propuestos

`savings.view`, `savings.accounts.open`, `savings.accounts.approve`,
`savings.accounts.manage` (suspender, bloquear, cerrar),
`savings.transactions.deposit`, `savings.transactions.withdraw`,
`savings.transactions.approve`, `savings.transactions.reverse` (con
reautenticación), `savings.holds.manage`, `savings.holds.release`,
`savings.products.manage`, `savings.statements.view`, `savings.mandates.manage`
(futuro). Ningún rol existente los recibe automáticamente salvo lo que decida
el propietario. `sensitive.export` sigue siendo necesario para exportar saldos.

### 12.3 Controles

- RLS FORCE en todas las tablas; sucursal de servicio; decidir si la cartera
  asignada limita la vista de cuentas.
- SoD: quien abre no aprueba; quien pide un retiro grande no lo aprueba; quien
  coloca una retención legal no la libera; nadie opera su propia cuenta; los
  reversos exigen otra persona y reautenticación.
- Privacidad: saldos y movimientos son datos financieros confidenciales (secreto
  bancario para entidades supervisadas, Ley 172-13 de datos personales). Listas
  enmascaradas; registrar consultas de estados de cuenta (decisión).
- Prevención de lavado (Ley 155-17, a validar por asesoría):
  - debida diligencia del cliente: faltan campos KYC en `clients` (PEP,
    nacionalidad, origen de fondos, ingresos, perfil de riesgo, beneficiario);
  - reporte de transacciones en efectivo desde US$15,000 o su equivalente,
    también por operaciones múltiples; AlgoCrédito puede marcar y preparar
    datos, el envío a la UAF lo hace la entidad;
  - reportes de operaciones sospechosas: flujo manual de marcado, sin
    automatizar el reporte;
  - conservación de registros 10 años;
  - listas restrictivas: no existen en el sistema; dependencia externa.
- Operación inicial solo por personal interno autorizado. La API no depende del
  canal: un portal o app futura añadiría autenticación fuerte del cliente sin
  cambiar el motor.

## 13. Numeración de cuentas

- Módulo nuevo `SAVINGS_ACCOUNTS` en `numbering.rules.ts`, plantilla por defecto
  `AHO-{YYYY}-{SEQ:6}`, reinicio anual como préstamos (el año en el número
  mantiene la unicidad), límite 32, preview sin consumo, formato editable solo a
  futuro.
- `UNIQUE (tenant_id, account_number)`, asignación en la transacción de la
  apertura, sellado posterior (guarda como 159); una apertura revertida no
  consume número.
- No reutiliza series de préstamos, recibos, CJ ni EG.
- Opcional: dígito verificador para reducir errores en ventanilla; el motor no
  tiene esa variable hoy (decisión).
- Comprobantes de ahorro: el efectivo ya lleva CJ/EG; las operaciones internas
  necesitan su referencia. Se propone un segundo módulo `SAVINGS_VOUCHERS`
  (decisión de formato pendiente).

## 14. Arquitectura frontend (conceptual)

- Nueva feature `features/savings/` con `data-access`, `domain`, `models`,
  `pages`, `components`, misma estructura que `customers`/`cash`.
- Clientes → Perfil (`client-detail.page`) → pestaña **Cuentas**: número,
  producto, estado y disponible según permiso.
- **Cuentas de ahorro** (`/ahorros`): lista con filtros y detalle con pestañas
  Movimientos, Retenciones, Estado de cuenta e Historial.
- **Apertura**: asistente (titular aprobado → producto → depósito inicial
  opcional → revisión → aprobación).
- **Depósito/Retiro**: diálogos desde la jornada de Caja del cajero,
  reutilizando la cuadrícula de denominaciones existente.
- **Pagos**: método «Débito a cuenta de ahorro» con selector de cuenta; el
  disponible lo informa el backend.
- **Configuración**: productos de ahorro en Administración; numeración en la
  página existente de Numeraciones y secuencias.
- Lenguaje visual compartido (PageHeader, settings-card, experience,
  IconComponent). Angular nunca calcula saldos ni disponibles.
- Gating de rutas y API por la feature `savings` (`^/savings`, `/ahorros`).

## 15. Riesgos financieros y regulatorios

| Riesgo | Mitigación |
| --- | --- |
| Captar sin autorización: intermediación financiera no autorizada | Llave legal obligatoria, sin autoservicio |
| Doble asiento (caja y ahorro) | Un evento por hecho; movimiento de caja con origen y sin evento propio |
| Sobregiro por carrera | Bloqueo de cuenta + CHECK en la base + pruebas de concurrencia |
| Pasivo sin asentar | Rol mapeado obligatorio para habilitar |
| Reverso de un depósito ya retirado | Rechazar si deja saldo negativo; exigir reverso del retiro o retención |
| Anulación de cobro con cuenta cerrada | Bloquear y decidir devolución |
| Interbloqueos con el cobro | Orden de bloqueo fijo y pruebas |
| Purga de evidencia | Excluir auditoría de ahorro de la purga de 24 meses |
| Diferencia subledger ↔ mayor | Conciliación diaria y tablero; posible bloqueo de cierre |
| Fraude interno | SoD, cuentas del personal señaladas, reautenticación, límites |
| Retiro a impostor | Verificación registrada, doble control sobre umbral |
| KYC insuficiente | Ampliar expediente antes de producción |
| Catálogos contables del regulador | Mapeo por rol |
| Sin seguro de depósitos (cooperativas) | Divulgación al cliente (validación legal) |
| Socios frente a público (cooperativas) | Solo socios como titulares si así lo exige la norma; las aportaciones son patrimonio, no ahorro, y quedan fuera |
| Interés futuro y retención fiscal | Fuera de v1; diseñar con la capa fiscal existente |
| Datos personales y confidencialidad | RLS, máscara, permisos y registro de consultas |

Lectura regulatoria preliminar (a validar con asesoría jurídica):

- La Ley Monetaria y Financiera 183-02 define la intermediación financiera como
  la captación habitual de fondos del público para cederlos a terceros, sujeta
  a autorización previa y supervisión continua; los instrumentos de captación
  dependen del tipo de entidad.
- Las cooperativas de ahorro y crédito se rigen por la Ley 127-64 bajo el
  IDECOOP; fuentes secundarias indican que la 183-02 las exceptúa de la Junta
  Monetaria y de la Superintendencia de Bancos y que no tienen seguro estatal de
  depósitos.
- La Ley 155-17 y la normativa de la UAF imponen debida diligencia, conservación
  de registros y reporte de transacciones en efectivo desde US$15,000;
  fuentes de prensa incluyen a las cooperativas de ahorro y crédito como
  sujetos obligados.
- No se debe asumir que un prestamista no regulado (el perfil `RD_LENDING_SME`
  actual) pueda ofrecer cuentas de ahorro.

Fuentes consultadas: [Ley 183-02 (Superintendencia de Bancos)](https://sb.gob.do/media/c3hhtvb1/ley-no-183-02-monetaria-y-financiera.pdf),
[aviso de la SB sobre entidades autorizadas](https://eldinero.com.do/34137/sib-insta-a-la-ciudadania-a-depositar-sus-ahorros-en-entidades-autorizadas-y-reguladas/),
[marco legal cooperativo (Coops4Dev)](https://coops4dev.coop/sites/default/files/2020-01/Informe%20de%20Marcos%20Legales%20-%20Rep%C3%BAblica%20Dominicana.pdf),
[cooperativas y la 183-02 (Acento)](https://acento.com.do/el-financiero/cooperativas-competencia-desigual-para-los-bancos-8915773.html),
[circular SB 2017-09 sobre RTE](https://sb.gob.do/media/fhedeqk1/circular-2017-09.pdf),
[reportes en efectivo (El Caribe)](https://www.elcaribe.com.do/panorama/dinero/disminuyen-reportes-de-pagos-en-efectivo/).

## 16. Componentes protegidos afectados (futuras fases)

Nada de lo siguiente se modificó en esta fase. Cada punto requerirá autorización
expresa del propietario.

Backend, Financial Core o compartido con impacto financiero:

- `backend/src/modules/payments/payment-registration.service.ts`: método
  `SAVINGS_ACCOUNT`, débito al subledger, canal interno; extracción opcional de
  `registerPayment`.
- `backend/src/shared/http/request-helpers.ts`: enum de métodos y
  `savingsAccountId` en `paymentSchema`.
- `backend/src/modules/payments/payment-void.service.ts`: crédito compensatorio.
- `backend/src/modules/cash/cash-payment-link.service.ts`: canal interno sin
  jornada.
- `backend/src/modules/accounting/accounting-ledger.service.ts`:
  `paymentOperationType`, `paymentControlRole`.
- `backend/src/modules/accounting/accounting.repository.ts`: tipos de
  operación, roles y listas de asiento.
- `backend/src/modules/cash/cash.repository.ts` y `cash.service.ts`:
  movimientos con origen de ahorro y guarda de reverso.
- `backend/src/modules/cash/cash-denomination.repository.ts`: denominaciones con
  origen de ahorro.
- `backend/src/modules/cash/cash-limits.service.ts`: tipos de límite.
- `backend/src/modules/receipts/receipt-document.ts` y renderers: comprobante de
  ahorro y etiqueta del nuevo método en el recibo de cuota.
- `backend/src/modules/numbering/numbering.rules.ts` / `numbering.engine.ts`:
  módulos `SAVINGS_ACCOUNTS` (y `SAVINGS_VOUCHERS`).
- `backend/src/modules/operations` (corte diario) y `reconciliation` /
  `accounting-close`: totales de ahorro y conciliación subledger ↔ mayor.
- `backend/src/core/security/permissions.ts`: permisos `savings.*`.
- `backend/src/shared/entitlements.contract.ts` (+ copia generada del
  frontend): feature `savings`.
- `backend/src/modules/customers/client-lifecycle.rules.ts`: dependencia
  «cuentas de ahorro».
- `backend/src/modules/audit/audit-sections.ts`: acciones de ahorro.
- `backend/src/modules/internal-platform`: alta/suspensión/revocación de la
  autorización regulatoria.
- Nuevo módulo `backend/src/modules/savings/` (servicio, repositorio, rutas,
  esquemas, worker futuro).

Base de datos (siempre versiones nuevas; nunca editar 1–159):

- CHECK de `cash_movements` (`movement_type`, `source_type`, coherencia de
  origen) y compatibilidad con las guardas 159.
- CHECK de `payments.method`, semilla de `tenant_payment_methods`.
- CHECK de `accounting_events.operation_type`, roles de cuenta,
  `controlled_by`, edición nueva de plantilla o siembra al habilitar.
- CHECK de módulos de `commercial_numbering_formats/issues`.
- `financial_reversals.operation_type`.
- Exclusiones de `audit_purge_expired_147` en una función nueva.
- Tablas, funciones, triggers, RLS y privilegios del ahorro;
  `deployment/scripts/lib/runtime-privileges.sql`.
- Baseline, manifiesto, huellas, catálogo y evidencia de compatibilidad,
  `EXPECTED_SCHEMA_VERSION`.

Frontend: `features/payments` (método), `features/cash` (operaciones de ahorro
en la jornada), `features/accounting` (rol y cuenta controlada),
`features/customers` (pestaña Cuentas), `shared/utils/ui-language.ts`.

## 17. Migraciones necesarias (numeración indicativa)

| Versión | Contenido | Toca Financial Core |
| --- | --- | --- |
| 160 | Autorización regulatoria, productos y versiones, cuentas, titulares, estados, movimientos append-only con cadena de saldo y CHECK sin sobregiro, retenciones, módulo de numeración `SAVINGS_ACCOUNTS`, RLS, privilegios, exclusión de purga | No semánticamente (tablas nuevas), sí metadatos globales de schema |
| 161 | Rol/cuenta controlada del pasivo, tipos de operación de ahorro, `controlled_by = 'SAVINGS'`, movimientos de caja con origen de ahorro, tipos de límite, `financial_reversals` | **Sí** (Caja y Contabilidad) |
| 162 | Método `SAVINGS_ACCOUNT` en pagos y su semilla | **Sí** (Pagos) |
| 163 | Mandatos y ejecuciones de débito | Indirecto (usa el cobro) |
| Posteriores | Mancomunadas, interés y retención fiscal, multimoneda, canales del cliente | Según el caso |

Cada versión: SQL + preflight no mutante + verify, baseline reconstruido desde
historia, manifiesto y huellas, catálogo de compatibilidad publicado solo tras
ejecutar las rutas, ventana de mantenimiento cuando haya guardas sobre datos
existentes.

## 18. Plan de implementación por fases

| Fase | Entrega | Requisito previo |
| --- | --- | --- |
| 0 | Decisiones del propietario (sección 20) y validación legal | — |
| 1 | Núcleo del subledger y llave legal (migración 160): productos, apertura con AHO, titulares, estados, retenciones, cadena append-only, consulta y estado de cuenta en cero | Fase 0 |
| 2 | Depósito y retiro en efectivo atómicos con Caja y Contabilidad, comprobante, conciliación subledger ↔ mayor, reversos | Autorización Financial Core (Caja/Contabilidad) |
| 3 | Pago de cuotas desde la cuenta como medio de pago | Autorización Financial Core (Pagos) |
| 4 | Débitos automáticos (mandatos, worker, notificaciones) | Fase 3 y comando de cobro sin HTTP |
| 5 | KYC ampliado y reportes de cumplimiento (RTE, marcas de sospecha) | Puede ir en paralelo a la 2; obligatorio antes de producción |
| 6 | Interés, mancomunadas, multimoneda, depósitos bancarios, canal del cliente | Decisiones adicionales |

## 19. Pruebas críticas y criterios de aceptación

Invariantes (PostgreSQL real, runtime no dueño, RLS):

- Σ movimientos = `ledger_balance` = último `balance_after` para cada cuenta.
- Nunca `balance_after < 0`; N retiros concurrentes sobre la misma cuenta jamás
  sobregiran (prueba con conexiones separadas).
- UPDATE/DELETE/TRUNCATE de movimientos, retenciones y estados rechazados
  también para el dueño.
- Misma clave idempotente: replay idéntico; contenido distinto → 409 sin efectos.
- Fallo inducido en cada paso (denominaciones, CJ, evento contable,
  comprobante, auditoría) revierte todo: saldo, inventario, CJ, asiento.
- Un depósito produce exactamente un asiento; el movimiento de caja no crea otro.
- Conciliación subledger ↔ mayor y caja ↔ inventario cuadran tras una jornada
  mixta (cobros, desembolsos, depósitos, retiros, reversos).
- Aislamiento entre empresas y sucursales; negativas HTTP de cada permiso; SoD.
- Llaves: sin autorización, sin entitlement o sin mapeo → fallo cerrado; la
  revocación conserva retiros/consultas según la decisión.
- Día operativo o período cerrado rechazan la operación completa.
- Pago desde cuenta: allocations, mora, recibo y evento por componentes idénticos
  a un cobro en efectivo del mismo importe (comparación exacta), salvo medio y
  rol de control; anulación restaura el saldo.
- Orden de bloqueo: cobro desde cuenta concurrente con retiro y con cobro
  manual, sin interbloqueos ni doble aplicación.
- Débito automático: una cuota nunca se debita dos veces; revocación efectiva;
  fondos insuficientes registrados.

Regresiones obligatorias para cerrar cada fase que toque el core: P0-1, P0-2,
P0-3, Financial E2E (P0-4), PostgreSQL completo 0 FAIL/0 SKIP, backend y
frontend completos, tipos, arquitectura, builds, integridad de migraciones,
rutas de baseline e historia, E2E de Caja/Pagos en Chromium y WebKit.

## 20. Decisiones pendientes del propietario

1. Tipos de entidad habilitables y evidencia exigida; si un prestamista no
   regulado puede usar el producto (recomendación: no).
2. Cooperativas: solo socios como titulares; las aportaciones quedan fuera del
   ahorro.
3. Parámetros del producto v1: apertura mínima, saldo mínimo, límites diarios y
   por operación, umbral de doble control, días de inactividad.
4. Formato AHO: anual (`AHO-{YYYY}-{SEQ:6}`) o permanente; dígito verificador.
5. Referencia de comprobantes de operaciones internas.
6. Depósitos de terceros permitidos o no.
7. Verificación de identidad en retiros (documento, firma, biometría futura).
8. Doble control o reautenticación sobre el umbral.
9. Mostrar el saldo posterior en el comprobante.
10. Alcance de vista: sucursal, cartera asignada o empresa.
11. Comportamiento al suspender o revocar la autorización.
12. Política de reversos: plazo, aprobación, efecto sobre saldos ya usados.
13. Cuenta contable: edición nueva de plantilla o siembra al habilitar; si la
    diferencia subledger ↔ mayor bloquea el cierre.
14. Cuentas del personal.
15. Inactividad y cuentas abandonadas.
16. Ampliación del expediente KYC (cambio en clientes).
17. Pago de préstamos de terceros desde una cuenta.
18. Débito automático: parcial o total, reintentos, forma del consentimiento.
19. Calendario de mancomunadas, interés y multimoneda.
20. Dimensión `savings_account_id` en el diario.

---

## Recomendación final

**Primer componente a implementar: el núcleo del subledger de ahorro con su
llave legal (fase 1, migración 160).**

Justificación por dependencias:

- Depósitos, retiros, pago de cuotas y débitos automáticos necesitan una cuenta
  identificada (AHO), un titular válido y un motor de saldo confiable. Sin la
  cadena append-only con `balance_after`, el bloqueo por cuenta y el CHECK sin
  sobregiro, cualquier integración posterior tendría que inventar su propio
  saldo.
- La conciliación subledger ↔ mayor de la fase 2 compara contra este subledger:
  tiene que existir primero.

Justificación por riesgo:

- Es el único componente que puede construirse **sin modificar semántica del
  Financial Core**: tablas nuevas, sin entrada de dinero, sin tocar Pagos, Caja
  ni Contabilidad. Permite certificar invariantes de saldo, inmutabilidad,
  concurrencia y RLS antes de que exista un solo peso de clientes en el sistema.
- La llave legal nace con el núcleo, de modo que ninguna empresa sin
  autorización pueda abrir cuentas aunque el código esté desplegado.
- Las fases que mueven dinero (2 y 3) quedan para autorizaciones específicas,
  cada una con su recertificación P0 completa.

Antes de la fase 1 conviene cerrar la fase 0: validación legal del tipo de
entidad y las decisiones 1–5 y 16.
