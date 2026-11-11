# Depósitos por transferencia bancaria y cheque — diagnóstico y diseño (2026-11-10)

**Estado: IMPLEMENTADO en local (migración 189), GO técnico local; NO-GO productivo.** El propietario aprobó D1–D13 y
autorizó expresamente las fases 1–4 en una sola migración con la extensión necesaria del Financial Core (sección 7).
Responde al pendiente 7 del [informe de estado de Cuentas](CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md#4-pendiente-de-decisión-o-autorización-no-implementado).
Las secciones 1–6 son el diagnóstico que llevó a las decisiones; la 7 es lo implementado.

Tres hechos distintos que el diseño no mezcla:

| Hecho | Qué significa | Efecto financiero |
| --- | --- | --- |
| **Instrucción recibida** | Alguien informa una transferencia o entrega un cheque | Ninguno: es un registro operativo |
| **Confirmación bancaria** | Una persona verifica en el banco que el dinero llegó (transferencia) o que el cheque se cobró | Ninguno por sí sola: es la evidencia |
| **Acreditación efectiva** | El dinero entra a la cuenta del cliente | Asiento, movimiento del subledger y comprobante, en una transacción |

## 1. Lo que existe y debe reutilizarse

| Pieza | Dónde | Uso en este diseño |
| --- | --- | --- |
| Subledger, saldos derivados, compensaciones `reversal_of` | 162, `account-ledger.service.ts` (`postMovement`) | El crédito y su eventual reverso |
| Catálogo de tipos (RESERVED→ENABLED solo por migración) | `account_movement_types` (162) | Tipos nuevos `BANK_TRANSFER_IN` y `CHECK_DEPOSIT` |
| Retenciones (`ADMINISTRATIVE`, `OPERATIONAL`) y reservas | 162 | Solo si se elige disponibilidad anticipada del cheque (D3-b) |
| Depósito en efectivo: idempotencia (clave + candado + huella), titular, cumplimiento, autorización regulatoria, licencia | `account-deposit.service.ts` (163) | Mismas validaciones de cuenta y titular (`assertDepositable`) |
| Hechos contables explícitos por rol, asiento inverso canónico | `recordExplicitAccountingEvent`, `reverseAccountingEvent` | Asiento de la acreditación y del reverso |
| Cuentas bancarias de la empresa ligadas a una hoja del mayor, por sucursal y moneda | `accounting_bank_accounts` (141) | Débito al banco receptor |
| Conciliación bancaria por líneas del mayor con referencia y fecha del banco; bloqueo de asientos en fechas conciliadas | `accounting_bank_reconciliations`, `…_lines`, `accounting_bank_posting_guard_141` | La línea del banco se concilia con el flujo existente |
| Solicitud → aprobación por otra persona → ejecución; incidencia `REVIEW_REQUIRED` sin sobregiro | depósitos/retiros con doble control (163–165), transferencias (169) | Confirmación con segregación y reverso posterior |
| Comprobante MOV de la serie común | numeración comercial `ACCOUNT_VOUCHER` | Comprobante de la acreditación |
| Guardas de procedencia del pasivo de depósitos | 165/166, ampliadas en 169, 170, 173 y 188 | Se amplían con el nuevo origen (Financial Core) |
| Estados de cuenta y reporte de movimientos | `account-statement.rules.ts`, `account-movements-report.service.ts` | Clasificación de los tipos nuevos |
| Aviso de depósito al cliente | `communications.catalog.ts` (`ACCOUNT_DEPOSIT`) | Mismo aviso al acreditar, nunca al registrar |
| Documentos y evidencias privadas | almacenamiento existente de expedientes | Imagen del cheque o constancia de la transferencia |

Precedente que **no** se copia: el cobro de préstamos con `TRANSFER`/`CHECK` se contabiliza al registrarlo contra
`PAYMENT_BANK_CONTROL`, sin estado pendiente ni unicidad de la referencia. Para un depósito eso pondría fondos
disponibles antes de que existan en el banco.

## 2. Brechas reales

1. No hay tipo de movimiento para depósitos bancarios: el catálogo solo admite las familias `CASH`, `TRANSFER`
   (interna), `INTEREST`, `FEE` y `ADJUSTMENT`; `TRANSFER_IN` es la transferencia entre cuentas de 169.
2. No hay registro de instrucciones pendientes (transferencia informada, cheque recibido) ni sus estados.
3. Las guardas del pasivo de depósitos no aceptan un asiento cuyo débito sea un banco: hace falta un origen y una
   operación contable nuevos.
4. No hay unicidad de referencias bancarias: la conciliación permite una referencia en varias líneas y los cobros de
   préstamos no la validan.
5. No hay cuenta ni rol de «cheques en compensación»; `CASH_IN_TRANSIT_CONTROL` (1110) es de Caja y no debe usarse.
6. No hay importación de extractos bancarios: la confirmación y la conciliación son manuales.
7. Interoficinas (D-018): un banco de otra sucursal descuadraría las sucursales, igual que las transferencias entre
   sucursales pendientes.
8. Depósitos de terceros: hoy solo deposita el titular; una transferencia puede venir de cualquier ordenante.

## 3. Arquitectura propuesta

**Registro operativo** `customer_account_bank_deposits` (migración 189, nueva; 187/188 intactas):
cuenta, titular, canal (`TRANSFER`, `CHECK`), banco receptor (`accounting_bank_accounts`), importe y moneda,
referencia bancaria normalizada, fecha valor informada; para cheques, banco librado, cuenta y número del cheque y
librador; ordenante; evidencias; quién registró, confirmó o rechazó, y cuándo; estado y versión. Historia de solo
añadir, RLS de empresa y sucursal, sin DELETE para el runtime.

Estados:

```
RECEIVED ──confirmar (otra persona)──▶ CREDITED ──reverso aprobado──▶ REVERSED
   │                                       └── sin fondos ──▶ REVIEW_REQUIRED (sin dinero)
   ├──rechazar──▶ REJECTED
   ├──cheque devuelto antes de acreditar──▶ RETURNED
   └──vence sin confirmar──▶ EXPIRED
```

`RECEIVED`, `REJECTED`, `RETURNED` y `EXPIRED` no tienen efecto financiero. Solo `CREDITED` crea, en una
transacción y verificado por la base al COMMIT: hecho contable (débito hoja del banco receptor, crédito pasivo de
depósitos de la sucursal de la cuenta), crédito `BANK_TRANSFER_IN` o `CHECK_DEPOSIT`, comprobante MOV y auditoría.

**Duplicados:** clave de idempotencia por solicitud (patrón 163) más unicidad entre registros vivos: transferencia por
`(empresa, banco receptor, referencia normalizada)`; cheque por `(empresa, banco librado, cuenta librada, número)`. Un
rechazo libera la referencia; un cheque devuelto solo se vuelve a presentar enlazado al anterior.

**Bloqueos:** registro → período contable → reserva MOV → cuenta, el orden canónico de 3A-01.

**Conciliación:** la línea del banco entra en la conciliación existente; la pantalla propone la referencia del
depósito al conciliar. Una fecha ya conciliada rechaza la acreditación (`ACCOUNTING_BANK_DATE_RECONCILED`).

**Clasificación:** los tipos nuevos se añaden a `movementKind`, al reporte de movimientos, a los estados de cuenta y a
la inactividad. Lo pendiente se muestra en la ficha como «en tránsito», fuera del saldo y del disponible.

## 4. Decisiones de negocio necesarias

| # | Decisión | Alternativas | Recomendación |
| --- | --- | --- | --- |
| D1 | Momento de acreditar | a) al registrar · b) al confirmar en el banco · c) al registrar con retención hasta confirmar | **b**: el dinero entra solo cuando está en el banco |
| D2 | Aprobación independiente | a) siempre: quien registra no confirma · b) solo desde el umbral del producto · c) ninguna | **a**: la confirmación es la evidencia; sin excepción OWNER |
| D3 | Cheques en compensación | a) no acreditar hasta que el banco confirme el cobro · b) acreditar con retención durante N días (cuenta nueva de cheques en compensación) · c) acreditar disponible | **a**: evita cuenta nueva, retenciones automáticas y pérdidas por devolución |
| D4 | Disponibilidad de lo pendiente | a) nada: solo informativo · b) parcial (p. ej. hasta un monto) | **a** |
| D5 | Contabilización | a) hoja del banco receptor registrado (141) · b) rol genérico `PAYMENT_BANK_CONTROL` como préstamos | **a**: cada banco se concilia por separado |
| D6 | Fecha de la acreditación | a) fecha operativa de la confirmación, fecha valor solo informativa · b) fecha valor del banco (retroactiva) | **a**: los intereses y períodos ya cerrados no cambian |
| D7 | Rechazo y devolución antes de acreditar | estado final con motivo, sin efecto financiero | Sin cargo por cheque devuelto (no hay comisiones por operación) |
| D8 | Devolución después de acreditar (transferencia retirada por el banco, error) | a) reverso compensatorio aprobado por otra persona; sin fondos, incidencia `REVIEW_REQUIRED` · b) retención automática | **a**, el patrón de 169 |
| D9 | Depositantes | a) solo titular · b) terceros en transferencias con datos del ordenante; cheques solo a nombre del titular | **b** |
| D10 | Sucursal y moneda | a) banco de la misma sucursal y moneda · b) cualquier sucursal | **a** hasta resolver interoficinas (D-018) |
| D11 | Vencimiento de lo pendiente | a) vence a los N días sin efecto · b) no vence | **a**, 30 días configurable |
| D12 | Límites | a) sin límites nuevos · b) tope por operación y día por producto | **a** en la primera fase; la prevención de lavado sigue fuera de alcance |
| D13 | Permisos | a) reutilizar `accounts.deposits.create` (registrar) y `accounts.deposits.approve` (confirmar) · b) permisos nuevos | **a**, sin cambiar el catálogo de roles |

## 5. Riesgos

**Financieros:** acreditar sin fondos (mitigado por D1/D3); duplicar un crédito por la misma referencia (unicidad y
SoD); retiro antes de una devolución tardía (D8 con incidencia, sin sobregiro); sucursales descuadradas (D10);
fecha valor retroactiva que alteraría intereses o períodos (D6); asiento en fecha bancaria ya conciliada (guarda 141,
se rechaza); un banco mal ligado en el mayor (la configuración ya exige `accounting.mappings.manage`).

**Seguridad:** autoaprobación (D2 en la base, no solo en el servicio); otra empresa o sucursal (RLS y alcance de
cartera existentes); datos de terceros y del cheque (enmascarados sin `clients.view`; evidencias en el almacenamiento
privado, nunca en registros); concurrencia de dos confirmaciones (candado y versión); reintentos (clave de
idempotencia).

## 6. Plan por fases

| Fase | Contenido | Requiere |
| --- | --- | --- |
| 0 | Este diagnóstico y las decisiones D1–D13 | Respuesta del propietario |
| 1 | Migración 189: registro de instrucciones, estados sin dinero, unicidad, bandeja «Depósitos bancarios por confirmar», rechazo y vencimiento | Decisiones aprobadas |
| 2 | Confirmación y acreditación de transferencias: tipo `BANK_TRANSFER_IN`, operación contable, origen en las guardas del pasivo, SoD, MOV, aviso al cliente | Autorización expresa sobre el Financial Core |
| 3 | Cheques: `CHECK_DEPOSIT`, devolución antes de acreditar, nueva presentación enlazada; si se elige D3-b, cuenta y retención de compensación | Fase 2 y D3 |
| 4 | Reverso después de acreditar con incidencia `REVIEW_REQUIRED` | Fase 2 |
| 5 | Conciliación asistida, reporte de movimientos, estados de cuenta, inactividad | Fases 2–4 |

Cada fase monetaria: PostgreSQL con rol runtime (duplicados, concurrencia, SoD, otra empresa y sucursal, fecha
conciliada, fallo a mitad con ROLLBACK, conciliación subledger↔mayor), upgrade 188→189, PostgreSQL completo con P0 y
Financial E2E, y E2E en Chromium y WebKit.

## 7. Implementación (migración 189, 2026-11-10)

Decisiones aplicadas tal como se aprobaron (D1–D13). Cambios respecto a la arquitectura de la sección 3:

- **Familias de movimiento:** `BANK_TRANSFER_IN` es familia `TRANSFER` y `CHECK_DEPOSIT` es `CASH`. Se descartó una
  familia nueva `BANK`: ampliar la restricción de 170 hacía que repetir la SQL de 170 fallara sobre una base 189 (lo
  detectó `upgrade-numbering-current`). La familia solo clasifica; ningún código la usa.
- **Reserva del reverso:** `account_reversal_reserve_link_165` se amplía (mismo nombre, todos los casos previos) para que
  la compensación del reverso bancario consuma su reserva, igual que la 169 hizo con las transferencias.

**Base de datos (`algocredito_upgrade_189_customer_account_bank_deposits.sql`, con preflight y verify):**
- `customer_account_bank_deposits`, `customer_account_bank_deposit_reversals` y `customer_account_bank_deposit_vouchers`,
  con RLS de empresa, sucursal restrictiva en las dos primeras y guardas de transición; el runtime no borra ni trunca y
  no reescribe comprobantes.
- La clave foránea `(banco, sucursal, moneda)` contra `accounting_bank_accounts` impone D10; un `CHECK` impone que quien
  registra no confirma (D2, sin excepción OWNER); los índices únicos parciales impiden duplicar una referencia por banco o
  un cheque entre los registros vivos; `account_bank_ref_norm_189` normaliza (solo letras y números, en mayúsculas).
- Al COMMIT, un depósito acreditado o revertido exige su hecho `CUSTOMER_ACCOUNT_BANK_DEPOSIT`, el asiento exacto de dos
  líneas (hoja del banco receptor y pasivo de depósitos), su movimiento y su comprobante; nada queda en `PROCESSING`.
- Componentes protegidos ampliados con su texto vigente (188) y un único cambio «189»: `accounting_source_exists_124`,
  `accounting_line_guard_124` (el pasivo admite el nuevo origen; la hoja del banco también, y solo la de su banco
  receptor), `account_liability_entry_valid_165`, `account_voucher_number_unique_169` y el contrato 173. La guarda 141
  sigue rechazando asientos en fechas bancarias ya conciliadas.
- `customer_account_bank_deposits_expire_189` vence lo pendiente sin efecto y libera la reserva de un reverso vencido.

**Backend:** `account-bank-deposit.service.ts` y `.rules.ts`; 14 rutas bajo `/accounts/bank-deposits`,
`/accounts/bank-deposit-reversals` y `/accounts/:accountId/bank-deposits`, con los permisos existentes (D13): registrar
`accounts.deposits.create`, confirmar y devolver `accounts.deposits.approve`, reversos `accounts.reversals.*`. Cartera y
sucursal por las guardas de ruta de siempre. Vencimiento en el worker de Cuentas (30 días por defecto,
`ACCOUNT_BANK_DEPOSIT_PENDING_DAYS`, 1–90). El aviso de depósito al cliente sale al acreditar, nunca al registrar.
Estado de cuenta, reporte de movimientos e inactividad clasifican los tipos nuevos.

**Frontend:** sección «Transferencias y cheques» en la ficha de la cuenta (en tránsito fuera del saldo, registro,
confirmación con la evidencia del banco, rechazo, cheque devuelto, nueva presentación enlazada, reverso y comprobantes) y
bandejas «Transferencias y cheques por confirmar» y «Reversos de depósitos bancarios» en `/cuentas`.

**Límites:** sin importación de extractos (la confirmación es manual), sin imágenes del cheque (la evidencia es texto),
sin bancos de otra sucursal (interoficinas pendientes), sin depósitos no identificados ni cuenta de partidas en
suspenso, sin disponibilidad anticipada de cheques (D3) ni límites nuevos (D12). La 189 no se aplicó a ninguna base
persistente.

**Pruebas (2026-11-11, solo bases desechables):** `postgres-customer-accounts-bank-deposits` 10/10 con rol runtime
(flujo de transferencia, duplicados, autoconfirmación, conciliación bancaria, cheque devuelto y vuelto a presentar,
rechazo, reverso con fondos y como incidencia, fecha conciliada, concurrencia, guardas, RLS y vencimiento con el
superusuario desechable); `upgrade-188-189` PASS (288 tablas idénticas); historia 172→189 (`upgrade-numbering-current`),
compatibilidad de baselines, instalación limpia y vacía, `upgrade-001-current`, matriz y unit PASS. PostgreSQL completo
1633 PASS / 0 FAIL / 8 SKIP (requieren el superusuario desechable o el volumen opcional), P0 y Financial E2E incluidos.
Backend 1172/0; `verify:full` 1786/1786; E2E Chromium y WebKit 6/6 (escritorio, tableta y móvil).
Fallos encontrados y corregidos: el arnés de historia comprobaba verify188 tras repetir SQL188 en una base 189 (ahora
repite SQL189 antes); las listas de tipos habilitados de las suites 162 y 164 añaden los dos tipos nuevos, como hizo 188
con `FEE_DEBIT`, y la 162 comprueba que esos créditos fuera de su depósito se rechazan.
