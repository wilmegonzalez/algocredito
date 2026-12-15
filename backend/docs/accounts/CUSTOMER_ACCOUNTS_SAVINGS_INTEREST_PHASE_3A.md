# Cuentas de Clientes — Fase 3A: intereses de ahorro (schema 173)

> Actualización contractual3D: [habilitación institucional por declaración OWNER](CUSTOMER_ACCOUNTS_OWNER_ENABLEMENT_PHASE_3D.md)
> complementa el origen firmado anterior sin cambiar claves ni sobres. Este documento
> conserva su corte histórico. La admisión fiscal y la excepción expresamente
> autorizada de devolución de fondos existentes se describen en el contrato3D;
> no cambian fórmulas, asientos ni controles restantes. Estado actual: PROJECT_STATE.

Contrato técnico. Autorización del propietario (2026-10-23): «AUTORIZO implementar la Fase 3A:
CÁLCULO, DEVENGO Y ACREDITACIÓN DE INTERESES EN CUENTAS DE AHORRO» y, del Financial Core,
«únicamente las extensiones estrictamente necesarias para: registrar devengo, registrar
acreditaciones, extender los tipos contables, extender guardas SQL, conciliar intereses,
aplicar reversos y emitir comprobantes». Sin cambios de amortización, intereses de préstamos,
mora, allocations, cobros, Caja, transferencias existentes ni débitos automáticos; sin Billing
ni AlgoBack; sin comisiones, depósitos a plazo ni tasas promocionales.

Resultados de la implementación y certificación: [informe](../../../deployment/reports/accounts-phase3a-savings-interest-2026-10-23.md).

## 1. Diagnóstico de lo existente (reutilizado)

| Pieza | Estado previo | Uso en 3A |
|---|---|---|
| `account_product_types.accrues_interest` | `SAVINGS_DEMAND` true; demás tipos false o no disponibles | Solo un tipo con esa capacidad puede remunerarse |
| `account_product_versions.interest_rate` | `CHECK (interest_rate IS NULL)` desde 160 | **No se usa**: una tasa cambia en el tiempo para todas las cuentas del producto y necesita vigencia y aprobación; una versión de producto se fija al abrir la cuenta |
| `INTEREST_CREDIT` (162) | RESERVED, CREDIT, familia INTEREST, hecho contable obligatorio | Se habilita en 173 y nace solo de una acreditación |
| Subledger (162) | Movimientos inmutables con `operational_date`; `reversal_of` para compensar | El saldo de cada día es Σ movimientos con fecha operativa ≤ día |
| Retenciones (162) | Con `created_at`, `closed_at`, `expires_at` | Reconstruibles al cierre de cada día |
| Historia de estados (160) | `customer_account_status_events` | Estado al cierre de cada día |
| Contabilidad | `recordExplicitAccountingEvent` (líneas explícitas por rol), `reverseAccountingEvent` (asiento inverso canónico), roles por empresa, períodos | Devengo, acreditación y reverso; sin segundo libro |
| Pasivo de depósitos (163/165) | Rol `CUSTOMER_DEPOSITS_LIABILITY`, controlado: solo orígenes conocidos lo mueven | Se amplía con la acreditación y su reverso |
| Serie MOV (163/169/170) | Única entre tablas de comprobantes | Comprobante de acreditación y de reverso |
| Worker de cuentas + ejecutor técnico (171) | Guarda de schema antes de escribir | Mismo patrón, ejecutor propio |

## 2. Configuración: condiciones de interés del producto

Tabla `account_product_interest_terms`: una fila por versión de condiciones de un producto,
inmutable tras su decisión. Campos: remunera sí/no, tasa nominal anual (0 ≤ tasa < 100, %,
seis decimales), base `ACT_365F` o `ACT_360`, saldo elegible `LEDGER` o `LEDGER_LESS_HOLDS`,
saldo mínimo para generar intereses, periodicidad `MONTHLY` o `QUARTERLY`, política de cuentas
suspendidas `ACCRUE` o `PAUSE`, tratamiento fiscal y vigencia (`effective_from`).

- Una persona la solicita (`accounts.interest.manage`) y otra la aprueba o rechaza
  (`accounts.interest.approve`); nadie decide la suya, **sin excepción OWNER** (CHECK en la
  base). Quien aprueba necesita declaración de conflictos vigente. Una pendiente por producto.
- **Sin retroactividad**: la vigencia nunca es anterior a hoy de la empresa, ni al pedir ni al
  aprobar; una aprobación nunca es anterior a otra ya aprobada del producto. Corregir un período
  pasado exige un proceso formal que no existe todavía (pendiente).
- Cambiar la periodicidad solo desde el primer día de un trimestre calendario (borde común de
  meses y trimestres).
- Tasa 0 % válida (remunera, importe cero). Remunerar exige clase regulatoria autorizada y un
  tipo con `accrues_interest`.
- **Fiscal**: no hay motor fiscal ni contrato de retención. Remunerar exige declarar
  `NO_WITHHOLDING_DECLARED` con la base documental de esa declaración, aprobada por otra persona.
  El sistema no afirma que sea correcto: si la retención es exigible para el producto, **no debe
  habilitarse** hasta tener el contrato fiscal explícito. No se inventan tasas de retención.

## 3. Método de cálculo

Para cada día `d` del período, en la fecha operativa de la empresa:

1. Saldo contable al cierre: Σ créditos − Σ débitos con `operational_date ≤ d` (subledger;
   nunca un saldo guardado ni el navegador).
2. Retenido al cierre (solo con `LEDGER_LESS_HOLDS`): retenciones **administrativas** vigentes
   al final del día local (creadas antes y no cerradas ni vencidas). Las reservas operativas no
   reducen el saldo remunerable. Con `LEDGER`, las retenciones solo reducen el disponible.
3. Elegible = max(contable − retenido, 0); cero si no alcanza el saldo mínimo, si las
   condiciones vigentes no remuneran, si la cuenta no estaba ACTIVA/SUSPENDIDA al cierre o si
   estaba SUSPENDIDA y la política es `PAUSE`.
4. Interés diario = elegible × tasa / 100 / base (365 o 360; `ACT_365F` usa 365 también en año
   bisiesto: el 29 de febrero es un día más con 1/365).

Interés simple, sin capitalización diaria. El interés acreditado entra al saldo desde su fecha
de acreditación (se remunera en el período siguiente). Depósitos y retiros del mismo día se
netean en el saldo al cierre. Un reverso es un movimiento compensatorio del día en que se
registró: el original conserva su efecto en su fecha.

**Precisión y redondeo**: aritmética `numeric` de PostgreSQL (nunca `Number`). El bruto de un
tramo es Σ(elegible × tasa) por base, dividido una sola vez, guardado con 12 decimales. El
importe se redondea **una vez por tramo mensual de devengo** a centavos, mitad hacia arriba
(`round` de PostgreSQL). La acreditación de un período es la suma de sus tramos ya redondeados
(trimestral: ± un centavo frente a redondear el trimestre entero; documentado). Ningún redondeo
diario. Ejemplo: 100 000 × 4 × 30 / (100 × 365) = 328.767123… → **328.77**.

La base calcula: la función `customer_account_interest_daily_173` da el detalle diario y
`customer_account_interest_gross_173` el bruto; la guarda de cada devengo recalcula el bruto y
rechaza cualquier importe distinto. El servidor solo traslada lo que la base calculó.

## 4. Devengo, acreditación y contabilidad

Tres conceptos separados:

| Concepto | Dónde | Efecto contable |
|---|---|---|
| **Estimado** (período en curso, hasta hoy) | Cálculo al consultar | Ninguno; no es saldo ni disponible |
| **Devengado** (tramo mensual cerrado) | `customer_account_interest_accruals` | Hecho `ACCOUNT_INTEREST_ACCRUAL`: Dr gasto por intereses (`CUSTOMER_SAVINGS_INTEREST_EXPENSE`) / Cr intereses por pagar (`CUSTOMER_SAVINGS_INTEREST_PAYABLE`), fechado el último día del tramo |
| **Acreditado** (período de acreditación cerrado) | `customer_account_interest_postings` + movimiento `INTEREST_CREDIT` + MOV | Hecho `ACCOUNT_INTEREST_CREDIT`: Dr intereses por pagar / Cr pasivo de depósitos (`CUSTOMER_DEPOSITS_LIABILITY`), fechado el día de la acreditación |

El gasto se reconoce **una sola vez**, al devengar; la acreditación solo liquida la obligación
contra el pasivo de ahorro. Un tramo se devenga una vez (contigüidad y UNIQUE por inicio) y se
acredita una vez (cada devengo se enlaza a una sola acreditación, que suma exactamente sus
devengos). El interés devengado no es disponible: solo el movimiento acreditado cambia el saldo.

Cuentas contables: las asigna la empresa a los dos roles nuevos (gasto: clase EXPENSE;
por pagar: LIABILITY acreedora, distinta del pasivo de depósitos). No se crean cuentas
genéricas; sin roles configurados no hay devengo ni acreditación (fallo cerrado). La cuenta de
intereses por pagar queda **controlada**: solo los hechos de intereses la mueven (ni asientos
manuales). Las líneas se comprueban en la base al COMMIT: dos líneas exactas, cuenta por rol,
moneda e importe del hecho; nunca UNMAPPED.

Un período contable cerrado bloquea el devengo fechado en él (el tramo queda pendiente y visible,
no se salta) y la acreditación del día.

## 5. Periodicidad, scheduler e idempotencia

- Tramos de devengo: meses calendario (el primero desde la activación de la cuenta o la primera
  vigencia remunerada). Períodos de acreditación: mes o trimestre calendario según la
  periodicidad vigente al inicio del período. Se procesan cuando su último día ya pasó en la zona
  de la empresa (desde el día siguiente), en orden, sin saltar ninguno: un período bloqueado
  detiene los siguientes de esa cuenta y queda registrado con su motivo.
- Worker `account-interest` del proceso API (sin navegador, sesión ni móvil), por empresa, por
  lotes, con un ejecutor técnico propio sin credencial (`account_interest_executor_173()`,
  membresía inactiva y rol de sistema sin permisos, oculto en Usuarios y Roles).
- **Guarda de schema (lección 2G)**: antes de cualquier escritura (incluida la identidad del
  ejecutor) confirma en `schema_migrations` y en la estructura que 173 está aplicada; si no,
  termina sin escribir. Prueba permanente de código nuevo sobre el schema anterior.
- Cada paso de una cuenta (un tramo o una acreditación) en su propia transacción, con el orden
  de bloqueo de los retiros: período contable (compartido) → reserva del número MOV (solo si el
  importe es positivo) → cuenta (`FOR UPDATE SKIP LOCKED`). Reservar el MOV con la cuenta ya
  bloqueada producía un interbloqueo real con un retiro concurrente (reproducido, 40P01); la
  liquidación anticipada y el reverso siguen el mismo orden. Si la cuenta está ocupada o el
  cálculo cambió al bloquearla, la transacción se revierte entera (también el MOV reservado) y la
  cuenta se retoma en la pasada siguiente. Dos workers nunca procesan la misma cuenta; un
  reinicio retoma desde el último tramo y período registrados.
- UNIQUE `(empresa, cuenta, inicio)` en devengos y acreditaciones; contigüidad comprobada por la
  guarda con la cuenta bloqueada. Cada pasada deja su registro en
  `customer_account_interest_runs` (cuentas, devengos, acreditaciones, importe, bloqueos).
- Una operación tardía con fecha operativa de un tramo ya devengado no cambia lo devengado: la
  conciliación lo informa (`accrualsWithLaterChanges`, últimos 400 días) como diferencia por
  regularizar; nada se corrige en silencio.

## 6. Liquidación anticipada y cierre de cuenta

Una cuenta no se cierra con interés pendiente (devengado sin acreditar o calculado sin devengar
hasta ayer): `ACCOUNT_INTEREST_PENDING`. Una persona con `accounts.interest.manage` liquida
antes de cerrar: devenga hasta ayer y acredita en el día (kind `EARLY`), con su declaración y sin
conflicto con el titular. El día del cierre el saldo al cierre es cero.

Una cuenta suspendida o restringida para créditos sigue devengando según la política, pero su
acreditación queda bloqueada hasta que vuelva a admitir créditos (la guarda del subledger no se
amplía). Sin licencia comercial, autorización regulatoria vigente o roles contables no se devenga
ni se acredita; los períodos quedan pendientes y se retoman sin saltos.

## 7. Reversos

Una acreditación nunca se borra ni cambia. Su reverso lo pide una persona
(`accounts.interest.reverse`, motivo) y lo aprueba otra (`accounts.interest.approve`), sin
excepción OWNER, ambas con declaración y sin conflicto con el titular. Al aprobar, en una
transacción: asiento inverso canónico de la acreditación y de cada devengo (el gasto se revierte),
movimiento compensatorio `INTEREST_CREDIT` (débito, `reversal_of` el original), comprobante MOV
de reverso, acreditación y devengos en `REVERSED`. Si el disponible ya no alcanza (el cliente usó
los fondos) nace `REVIEW_REQUIRED`: sin dinero, sin saldo negativo ni ajuste manual, solo se
cancela; queda para regularización autorizada. Un período revertido no se vuelve a acreditar
solo.

## 8. Permisos y seguridad

Nuevos: `accounts.interest.manage`, `accounts.interest.approve`, `accounts.interest.reverse`
(concedibles solo desde la cuenta propietaria). Consultar: `accounts.view` con sucursal (RLS
restrictiva) y cartera. RLS + FORCE RLS en todas las tablas nuevas. El cajero no fija tasas, no
calcula importes ni acredita: la base calcula y solo el ejecutor (período regular) o la
liquidación anticipada autorizada crean devengos y acreditaciones. El runtime no tiene
DELETE/TRUNCATE en ninguna tabla nueva ni UPDATE en comprobantes.

## 9. Extensiones protegidas (mismo nombre, valores previos)

`accounting_event_operation_valid_140`, `accounting_entry_operation_valid_140`,
`accounting_event_source_valid_140`, `accounting_entry_source_valid_140`,
`accounting_role_code_valid_140`, `accounting_role_account_compatible_140`,
`accounting_source_exists_124`, `accounting_line_guard_124`, `account_liability_entry_valid_165`,
`account_voucher_number_unique_169`; catálogo `INTEREST_CREDIT` RESERVED → ENABLED. TypeScript:
`accounting.schemas.ts` (operación y roles), sin cambios en el motor contable.

## 10. API e interfaz

| Ruta | Permiso |
|---|---|
| `GET /accounts/products/:productId/interest-terms` | `accounts.view` |
| `POST /accounts/products/:productId/interest-terms` | `accounts.interest.manage` |
| `GET /accounts/interest-terms/pending` | `accounts.interest.approve` o `.manage` |
| `POST /accounts/interest-terms/:termsId/approve`, `/reject` | `accounts.interest.approve` |
| `POST /accounts/interest-terms/:termsId/cancel` | `accounts.interest.manage` (solo quien solicitó) |
| `GET /accounts/:accountId/interest` (resumen e historia), `/interest/daily` (≤ 366 días) | `accounts.view` |
| `POST /accounts/:accountId/interest/settle` (liquidación anticipada) | `accounts.interest.manage` |
| `GET /accounts/interest-postings/:postingId/voucher[?type=reversal]` | `accounts.view` |
| `POST /accounts/interest-postings/:postingId/reversals` | `accounts.interest.reverse` |
| `GET /accounts/interest-reversals/pending` | `accounts.interest.approve` o `.reverse` |
| `POST /accounts/interest-reversals/:reversalId/approve`, `/reject` | `accounts.interest.approve` |
| `POST /accounts/interest-reversals/:reversalId/cancel` | `accounts.interest.reverse` o `.approve` |
| `GET /accounts/interest/runs` | `accounts.view` |
| `GET /accounts/interest/reconciliation` | `accounts.view` y `accounting.view` |

Importes y tasas viajan como texto decimal exacto. La conciliación de depósitos y la del
subledger incluyen la de intereses (devengado sin acreditar frente al saldo del rol de
intereses por pagar, acreditaciones incompletas y operaciones tardías).

Interfaz: en `/cuentas`, cada producto tiene su panel «Intereses» (vigentes, programadas, por
aprobar e historia; solicitud con declaración fiscal) y la pestaña Solicitudes lista
condiciones y reversos por decidir. En la ficha de la cuenta, la sección «Intereses» separa
tasa vigente, acreditado, devengado sin acreditar, estimado del período en curso y próxima
acreditación; la historia muestra cada período con su comprobante MOV (reimpresión e
impresión), reversos y la liquidación anticipada. Los estados de cuenta distinguen
«Intereses acreditados» y su reverso, con el período liquidado.

## 11. Límites y pendientes

### Corrección del candidato 238

Las fases 224 a 227 reutilizan la clase del catálogo `account_product_types`.
La orden bancaria valida la cuenta fiscal de la retención al preparar y al
enviar, cuando ya conoce la regla aprobada. El simulador genera su clave
local en la primera observación autorizada. El rol público conserva sus
permisos acotados y la instalación limpia sigue excluyendo claves.

La admisión operativa de Ahorro ordinario por suscripción conserva el
contrato de 234. La remuneración y la liquidación externa conservan la
revisión jurídica y fiscal, las suspensiones y la decisión independiente.

- Sin retención fiscal ni contrato fiscal; sin tasas escalonadas, promociones, depósitos a plazo,
  comisiones, autoservicio ni móvil.
- Sin corrección formal retroactiva de tasas ni re-acreditación automática tras un reverso.
- Contratos comerciales (llave AlgoBack) y autorización regulatoria real: pendientes.
- **Hallazgo histórico 3A-01, resuelto con autorización posterior**: se reprodujo el ciclo
  retiro MOV→cuenta / transferencia cuenta→MOV y el riesgo latente del pago desde cuenta.
  La corrección posterior coordina la barrera MOV antes de cuentas en transferencias y pagos;
  conserva préstamo primero, UUID, importes, contabilidad e intención. Diez pares en ambos
  órdenes y regresión financiera completa PASS. [Cierre vigente](CUSTOMER_ACCOUNTS_CONCURRENCY_3A01.md).
