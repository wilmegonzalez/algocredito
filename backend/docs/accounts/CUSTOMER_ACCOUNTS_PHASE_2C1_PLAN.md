# Cuentas de Clientes — preparación de Fase 2C.1

Fecha: 2026-10-19. Plan original de diagnóstico, posteriormente autorizado por el propietario.
Implementación y restricciones vigentes: [Contrato 2C.1](CUSTOMER_ACCOUNTS_INTEGRITY_PHASE_2C1.md).
Las referencias a autorización pendiente describen el corte original del plan.
Fuente: implementación local 162–164 y recertificación de este corte, no contratos
supuestos. [Evidencia de cierre](../../../deployment/reports/accounts-phase2c-close-2026-10-19.md).

## 1. Alcance y prioridades

1. Proteger el pasivo contra asientos ajenos al subledger.
2. Incorporar aprobaciones de depósitos sin anticipar dinero ni efectivo.
3. Materializar vencimientos de solicitudes y reservas con un trabajador seguro.
4. Incorporar reversos compensatorios de depósitos y retiros con doble control.

Reutilizar mayor, subledger, Caja, CJ/EG, MOV, auditoría, roles y motor de
aprobaciones donde corresponda. No crear otro ledger ni saldos editables. No
transferencias, intereses, pagos desde cuentas, débitos automáticos ni cambios de
préstamos/Billing. Cada etapa requiere pruebas y autorización financiera antes
de código. La siguiente migración se numerará tras verificar de nuevo el HEAD;
no se reservó ni creó una versión. 162, 163 y 164 permanecen inmutables.

## 2. Pasivo: defecto reproducido y cambio mínimo propuesto

**RED confirmado**, exclusivamente sobre datos sintéticos: una solicitud de
asiento manual creada por OWNER y contabilizada por otro actor admite débito a
5300 y crédito de DOP 1.00 a la cuenta con rol `CUSTOMER_DEPOSITS_LIABILITY`.
La conciliación pasa de `RECONCILED` a `DIFFERENCE` por 1.00. No hay corrección
automática del saldo. No se ejecutó ese asiento en la base persistente.

Causa: `accounting_line_guard_124()` (definición vigente en upgrade144) protege
`controlled_by` CASH/LOANS/BANK y cuentas bancarias. La cuenta de depósitos está
identificada por su rol, con `controlled_by` NULL. No basta con ocultar el rol en
la pantalla ni con exigir una segunda aprobación de un asiento manual.

Propuesta mínima: reconocer en esa guarda las cuentas que **alguna vez** tuvieron
el rol `CUSTOMER_DEPOSITS_LIABILITY`, por tenant/account_id, incluyendo filas
INACTIVE. La historia ya es indeleble e inmutable mediante
`accounting_role_configuration_guard_124` / `accounting_configuration_guard_124()`:
solo ACTIVE→INACTIVE con actor y fecha; no DELETE ni cambio de cuenta/rol/alcance.
Sus políticas son por tenant, sin un filtro de sucursal que oculte asignaciones.
No requiere añadir un valor global a `controlled_by` ni cambiar cuentas históricas.
Esta propuesta acota el planteamiento anterior de 2C y evita un backfill que
colisionaría con la guarda del catálogo contable de 138.

Bloquear MANUAL, OPENING_BALANCE y orígenes ajenos. Sin excepción OWNER. No
habilitar genéricamente `accounting_adoption`: actualmente no construye este
pasivo desde Cuentas; una eventual adopción requiere contrato propio. Permitir
solo hechos de depósito/retiro validados contra operación real, cuenta, moneda,
sucursal, importe, evento y dimensiones; el texto `source_type` no es una prueba.
Las relaciones que nacen después de las líneas deben verificarse al COMMIT por
una guarda diferida de completitud, además del rechazo temprano de manuales.

Preservar asientos ya emitidos, retiros/depósitos legítimos, transiciones y
cierres existentes. Revisar previamente conflictos de roles y partidas manuales
anteriores; rechazarlos o exigir regularización explícita, nunca reclasificarlos
ni borrarlos automáticamente. Retirar un rol no desbloquea la cuenta histórica;
las cuentas sucesoras mantienen trazabilidad independiente. No se promete
protección contra un superusuario ni contra el propietario que pueda alterar DDL.

Pruebas RED/GREEN: caso reproducido debe rechazarse; manuales sobre otras cuentas
siguen funcionando; intento directo SQL y origen falsificado rechazados; OWNER
sin excepción; INACTIVE no evade; cuenta de otra sucursal del mismo tenant sigue
protegida; otro tenant aislado; asignación de rol incompatible bloqueada; retiros
y depósitos reales pasan; reversos únicamente por el flujo autorizado; adopción
no permite eludir el control; historia permanece idéntica.

## 3. Reverso de depósitos

Solo compensación completa inicialmente: mismo tenant, cuenta, importe, moneda y
movimiento original, dirección inversa, `reversal_of`, unicidad existente y vínculo
inmutable. Mantener el tipo `CASH_DEPOSIT` con dirección inversa en el subledger:
el contrato 162 ya lo admite para compensaciones; no hacen falta tipos paralelos.
Una corrección de importe usa reverso completo y una nueva operación, con nuevas
referencias. No se borra ni se renumera el original.

Flujo propuesto:

1. Solicitud motivada y evidencia, permisos específicos y ausencia de conflicto.
2. Bloquear la cuenta; verificar saldo disponible, retenciones, mínimo y estado.
   Reservar fondos operativos durante la revisión para impedir su uso concurrente.
3. Decisión de otro actor. Rechazo/cancelación/vencimiento libera solo su reserva;
   no genera asiento, efectivo ni comprobante de ejecución.
4. Ejecución posterior por cajero permitido, distinto del aprobador: validar de
   nuevo autorización, reserva, jornada propia abierta, caja, período operativo,
   moneda y existencias/denominaciones. Confirmar devolución física al cliente.
5. Una transacción: nueva salida de efectivo EG, compensación DEBIT del subledger,
   consumo de su reserva, reverso contable canónico, nuevo MOV y auditoría.
   Una clave idempotente enlaza todo; fallo en cualquier pieza revierte todo.

Dos extensiones protegidas concretas son indispensables:

- `customer_account_movement_guard_162()` hoy comprueba solo saldo contable para
  una compensación DEBIT: no protege las demás retenciones ni el mínimo. Añadir
  comprobación disponible para este reverso autorizado, sin cambiar silenciosamente
  otras compensaciones.
- El CHECK de `customer_account_movements` impide simultáneamente `reversal_of`
  y `consumed_hold_id`. La guarda de consumo exige el vínculo recíproco. Ampliar
  exclusivamente para una compensación de depósito aprobada y su reserva exacta,
  con validación diferida; no suprimir el CHECK ni liberar la reserva antes para
  simular consumo. Incluir la reserva en guardas de completitud e historia.

No devolver dinero si fondos insuficientes o retenidos: derivar a investigación,
sin sobregiro ni excepción OWNER. Una cuenta suspendida/restringida exige política
explícita de regularización: el comportamiento genérico 162 permite compensación
en ACTIVE/SUSPENDED y omite restricciones; el nuevo flujo debe fallar cerrado
salvo autorización específica, no heredar esa excepción implícitamente.

## 4. Reverso de retiros: tres situaciones distintas

| Situación | Tratamiento |
| --- | --- |
| Solicitud PENDING_APPROVAL/APPROVED sin ejecutar ni entregar | Cancelar/rechazar/vencer, liberar reserva; cero GL, efectivo, CJ/EG o MOV de ejecución. |
| Retiro EXECUTED y efectivo realmente devuelto | Solicitud/aprobación independientes, validación física; nueva entrada CJ, CREDIT compensatorio `CASH_WITHDRAWAL`, reverso GL canónico, nuevo MOV y auditoría atómicos. |
| Retiro EXECUTED con entrega discutida, no realizada o devolución no comprobada | Investigación y regularización autorizada; no fingir devolución ni borrar el retiro. No introducir ingresos/gastos ficticios para cuadrar. |

Si el sistema ya confirmó EXECUTED pero no ocurrió la entrega material, no es la
primera fila: hay un hecho registrado que exige investigar. No reabrir jornadas
ni cierres históricos; las correcciones se registran en jornada y período abiertos
permitidos, preservando las dimensiones del asiento original. Una sucursal/caja
receptora distinta requiere regla y conciliación de custodia autorizadas antes
de habilitarla. No adaptar dimensiones del reverso para eludir el motor existente.

## 5. Integración contable y comprobantes de compensación

Reutilizar `reverseAccountingEvent()` de `accounting-ledger.service.ts`, que
conserva dimensiones, enlaza original/inverso y marca formalmente REVERSED. No
crear un segundo asiento para la misma devolución de Caja. No basta con obtener
`reversed: false`: tratar NOT_POSTED/CANCELED/NO_GL_EFFECT/ALREADY_REVERSED de forma
explícita, con fallo cerrado y devolución idempotente de la operación ya completa.

El evento inverso canónico conserva source/operation del original; el nuevo
movimiento de efectivo se enlazará explícitamente a la operación de compensación
y a ese evento. No presumir que source_id del evento identifica la nueva Caja.
Las guardas actuales de completitud 163/164 excluyen eventos con
`reversal_of_event_id`: añadir completitud específica de reverso que impida un
inverso contable huérfano de solicitud aprobada, efectivo, movimiento y MOV.
No convertir la exclusión actual en autorización para un reverso manual.

La conciliación `account-deposit-reconciliation.ts` actualmente exige evento
POSTED en cada depósito/retiro. Debe aceptar un original REVERSED solo con la
pareja compensatoria completa y validada, reconciliar importes netos sin contar
dos veces, y seguir detectando efectivo/eventos/MOV ausentes y manuales ajenos.
No cambiar el estado histórico POSTED de Caja para ocultar la devolución:
original más movimiento compensatorio dejan la custodia neta correcta.

Reutilizar secuencias globales CJ/EG y MOV existente, independientes de REC. Cada
compensación tiene número nuevo, referencia al original y motivo; reimpresión
inmutable. Los nuevos valores de movimientos/orígenes de Caja deben respetar las
longitudes reales, constraints y validadores (no asumir nombres ilimitados).

## 6. Aprobaciones de depósitos

Separar solicitud de depósito y depósito ejecutado; reutilizar infraestructura
de bandeja, permisos, versionado y decisiones, no la reserva financiera del retiro.
Contrato nuevo de solicitud: PENDING→APPROVED/REJECTED/EXPIRED/CANCELLED;
APPROVED→EXECUTED/EXPIRED/CANCELLED. No renombrar el estado persistente existente
PENDING_APPROVAL de retiros por uniformidad visual.

Solicitud y aprobación NO crean crédito, asiento, CJ, MOV de ejecución, caja ni
reserva de fondos del cliente. No recibir físicamente el dinero hasta aprobación
y ejecución definitiva. Custodia anticipada, si se requiriera, necesita otro
procedimiento explícito; no asignarla silenciosamente a una jornada.

Inmovilizar en la aprobación cuenta, titular, moneda, importe, condiciones y hash;
cambio de importe exige nueva solicitud/decisión. Mínimo privilegio, solicitante
no aprueba, aprobador no entrega/recibe como ejecutor, conflictos de interés y
OWNER sin excepción. En ejecución, repetir permisos, regulación, restricciones,
umbral, límites diarios, plan vigente, jornada, denominaciones y condiciones
actuales dentro de locks. Cambios de política incompatibles invalidan la decisión;
no convertir una aprobación antigua en un pase libre. El depósito directo bajo
umbral sigue el contrato actual. La guarda 163 que hoy rechaza doble control debe
admitir exclusivamente una solicitud aprobada válida y consumida una sola vez.

## 7. Vencimiento automático

Reutilizar `shared/worker-lifecycle.ts` (`startWorkerLoop`) y contexto de workers;
una transacción por tenant, lotes limitados y cancelación cooperativa. Runtime de
mínimos privilegios, tenant obtenido en backend y nunca del cliente. Tiempo de DB.
Estados terminales no se procesan de nuevo; CAS por versión, auditoría y eventos
apéndice, reintentos tras interrupción, métricas sin datos personales.

**Riesgo de diseño, no deadlock reproducido:** la función
`customer_account_withdrawals_expire_164()` modifica holds antes de withdrawals;
la ejecución bloquea primero la solicitud, luego jornada/período/cuenta/reserva.
No conectar sin más un trabajador concurrente a esa función masiva. Preparar una
función nueva por lotes que tome primero solicitudes vencidas con
`FOR UPDATE SKIP LOCKED`, después cuenta y reserva en orden compatible con todos
los escritores. Si no usa jornada/período, no tomarlos innecesariamente.
Revisar también expiración diferida de la API para evitar orden inverso.

Estado EXPIRED, cierre de reserva e historial/auditoría deben confirmar juntos.
Identidad de sistema explícita, sin inventar usuario humano; conservar contrato
`closed_by=NULL` para expiración. No ejecutar un trabajador independiente que
consuma/libere primero esas reservas. En depósitos pendientes no hay reserva.
Una reserva vencida ya se excluye del disponible; materializar el estado no
agrega contabilidad. Cero CJ/EG/MOV/GL por vencer/rechazar/cancelar una solicitud.

## 8. Cambios protegidos que requieren autorización

| Componente existente | Cambio delimitado propuesto |
| --- | --- |
| `accounting_line_guard_124()` (última definición en upgrade144) y validación de roles 120/124/138/140 | Protección de cuentas de pasivo por historia del rol, origen financiero real y completitud, sin afectar CASH/LOANS/BANK. Nueva migración; nunca editar la 144. |
| Guardas de `customer_account_movements` y holds en upgrade162 | Disponible y consumo de reserva solo para reverso de depósito aprobado; mantener unicidad e inmutabilidad y compensación completa. |
| Guardas de depósitos163/retiros164 y constraints de Caja/eventos | Nuevos enlaces, aprobación de depósito, compensaciones y completitud diferida; sin relajar guardas de operaciones actuales. |
| `backend/src/modules/accounts/account-deposit.service.ts` / `account-withdrawal.service.ts` / `account-ledger.service.ts` | Orquestación autorizada, estados, bloqueo, reservas e idempotencia. |
| `backend/src/modules/cash/cash-account-deposit.service.ts`, `cash-account-withdrawal.service.ts`, repositorios inmediatos | Entradas/salidas físicas compensatorias con CJ/EG y denominaciones, sin asiento duplicado. |
| `backend/src/modules/accounts/account-deposit-reconciliation.ts` | Conciliación independiente de parejas original/inverso y estados REVERSED válidos. |
| `backend/src/modules/accounting/accounting-ledger.service.ts` | Reutilizar reverso canónico; solo modificar si pruebas demuestran incompatibilidad concreta y se autoriza, sin tocar reglas/dimensiones generales. |
| Router/controller/esquemas Accounts, permisos, auditoría, numeración y UI Cuentas | Exponer acciones acotadas y MOV; ningún permiso nuevo por ser OWNER, ni nuevas dependencias en Préstamos. |
| Runtime privileges, baseline, preflight/verify, catálogo de guards y pruebas financieras | Grants mínimos para objetos nuevos; migración siguiente, checks de datos previos y recertificación. |

No se autoriza aquí cambio en préstamos, intereses, allocations, cálculos,
contabilidad de préstamos, cierres, Reporting general, precios o Billing. Un
nuevo efecto fuera de esta tabla exige nueva autorización. No migrar bases
persistentes en la implementación siguiente sin autorización de aplicación.

## 9. Pruebas y etapas de aceptación

| Grupo | RED inicial / GREEN exigido |
| --- | --- |
| Pasivo | RED real conservado; bloquear manual/SQL/origen falso/OWNER/rol INACTIVE y mantener demás cuentas y operaciones legítimas. |
| Depósito con aprobación | Hoy umbral se rechaza; nueva solicitud sin efectos, segregación, hash, topes concurrentes, ejecución única y rollback total. |
| Reverso depósito | Sin endpoint hoy; devolución EG/MOV/inverso neto correcto; saldo insuficiente, otras retenciones, mínimo, reserva y conflictos bloquean; dos reversos simultáneos: solo uno. |
| Reverso retiro | Cancelación previa sin GL; devolución real CJ/inverso; disputa no produce efectivo ficticio; no reverso parcial/doble/de reverso. |
| Vencimientos | Dos workers + ejecución/aprobación simultáneas; sin deadlock ni doble liberación; reinicio tras rollback/commit; límite temporal DB y aislamiento. |
| Integridad | Originales y reimpresiones idénticos, CJ/EG/MOV sin colisión, auditoría, manipulación directa y vínculos incompletos rechazados al COMMIT. |
| Contabilidad | Inverso único de líneas reales/dimensiones; período cerrado falla; reconciliación neta, diferencias intencionales detectadas, sin ingreso/gasto artificial ni corrección de saldo. |
| Regresión | Préstamos sin cuentas, desembolsos, cuotas/capital, amortización, mora, intereses, allocations, saldos, Caja, asientos y cierres sin cambios. P0-1…P0-4 completos. |

Orden de implementación: (1) pasivo y preflight; (2) aprobaciones de depósitos;
(3) expiración y locks; (4) reversos de depósitos y retiros con sus vínculos;
(5) recertificación completa PostgreSQL/backend/frontend/browser/migraciones y
backup/restore. Cada etapa con RED/GREEN, sin reducir assertions ni esconder
fallos. No declarar GREEN de este diseño: **aún no se implementó**.

Autorización pendiente: modificar exclusivamente estas guardas y orquestación
para los cuatro requisitos anteriores, nueva migración probada en bases
desechables y regresiones protegidas. El cierre 2C.1 queda **NO-GO** hasta obtener
la autorización, implementar y recertificar. Este documento no la sustituye.
