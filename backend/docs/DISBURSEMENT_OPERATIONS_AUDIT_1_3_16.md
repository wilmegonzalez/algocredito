# Operación de desembolso — auditoría 1.3.16

Fecha: 2026-10-07. Producto 1.3.16, schema 146 sin cambios. Auditoría
existing-first del proceso operativo de desembolso. No se creó motor, readiness,
integración de Caja, integración contable, auditoría, reverso ni
reautenticación nuevos. **Financial Core: PROTECTED; semántica financiera
modificada: NO.**

## A. Arquitectura existente (flujo real)

```text
POST /loans                      → PENDING_APPROVAL (o aprobado según política)
POST /loans/:id/review           → APPROVED_PENDING_DOCUMENTS
contratos / documentos / garantías → refreshLoanReadiness → READY_FOR_DISBURSEMENT
POST /loans/:id/disburse         (allowPermission('loans.disburse'), Idempotency-Key)
  una transacción PostgreSQL (withTenant, RLS tenant + sucursal):
    advisory lock por clave → replay
    SELECT loan FOR UPDATE (alcance de cartera) → status = READY_FOR_DISBURSEMENT
    evaluateLoanReadiness (revalida en backend)
    cronograma (installments) → loan_disbursements
    CASH: disburseCash (jornada FOR UPDATE, custodio, arqueo, fondos,
          límites, denominaciones reales, movimiento OUTFLOW)
    loans → DISBURSED → recordAccountingEvent (LOAN_DISBURSEMENT[_CASH])
    syncLoanAccounting (cargos) → audit LOAN_DISBURSED
POST /disbursements/:id/reverse  (financial.disbursements.reverse +
                                  requireSensitiveReauthentication)
  una transacción: cuotas inactivas, desembolso REVERSED, caja INFLOW
  compensatoria (CASH), reverso contable enlazado, syncLoanAccounting,
  financial_reversals, readiness, audit LOAN_DISBURSEMENT_REVERSED
```

- Readiness: `loan-readiness.service` (identidad, contrato firmado de la
  revisión vigente, copia firmada, garantes/garantías validados, documentos
  del producto), con política de la empresa o snapshot del préstamo.
- Desembolso: `loan-lifecycle.service.postLoanDisbursement`.
- Cash: `cash-disbursement.service` (`disburseCash`, `reverseCashDisbursement`)
  y guarda diferida de la base (116): un desembolso CASH sin movimiento aborta.
- Accounting: `recordAccountingEvent` / `reverseAccountingEvent`, idempotentes
  por (operación, origen); `syncLoanAccounting` para cargos.
- Receipts: no existe comprobante de desembolso; el contrato firmado es el
  documento del préstamo.
- Reversal: `financial-operations.service`, compensatorio, sin DELETE.
- Audit: `audit_logs` (`LOAN_DISBURSED`, `LOAN_DISBURSEMENT_REVERSED`).

Estados: `READY_FOR_DISBURSEMENT → DISBURSED`. `DISBURSED` es estado vivo
(`LIVE_LOAN_STATUSES`); `DISBURSED → ACTIVE` está en el catálogo pero ningún
flujo lo ejecuta (hallazgo previo, no modificado). El reverso devuelve el
préstamo a `APPROVED_PENDING_DOCUMENTS` y readiness lo lleva a
`READY_FOR_DISBURSEMENT` si sigue cumpliendo.

## B. Existing-first

- Reutilizado: servicio de desembolso, readiness, Caja, Accounting, auditoría,
  idempotencia, reverso y su reautenticación, RLS de sucursal (043), guarda de
  día cerrado (067), catálogo de errores del frontend.
- Extendido: catálogo de guardas del manejador de errores con la restricción
  `operational_day_closed_067`.
- Corregido: DIS-02 (día operativo cerrado respondía 500).
- Nuevo: solo la prueba `postgres-disbursement-operations.test.ts`.

## C. Matriz de capacidades

| Capacidad | Estado | Implementación | Gap | Prioridad | Recomendación |
| --- | --- | --- | --- | --- | --- |
| Readiness y revalidación | EXISTE Y FUNCIONA | estado + `evaluateLoanReadiness` en la transacción | — | — | Conservar |
| Desembolso TRANSFER/CHECK | EXISTE PARCIALMENTE | registra método; sin referencia, cuenta destino ni evidencia | sin datos del medio | P2 | REQUIERE DEFINICIÓN DE NEGOCIO |
| Desembolso CASH | EXISTE Y FUNCIONA | jornada, custodio, arqueo, fondos, límites, billetes reales | — | — | Conservar |
| Contabilidad | EXISTE Y FUNCIONA | evento por origen, asiento cuadrado, moneda del préstamo | — | — | Conservar |
| Atomicidad | EXISTE Y FUNCIONA | una transacción; guarda diferida CASH | — | — | Conservar |
| Idempotencia misma clave/mismo cuerpo | EXISTE Y FUNCIONA | advisory lock + `UNIQUE (tenant, idempotency_key)` | — | — | Conservar |
| Idempotencia misma clave/otro cuerpo | CORREGIDO (DIS-01, autorizado) | replay comparado contra hechos persistidos | — | — | Conservar |
| Un desembolso confirmado por préstamo | EXISTE Y FUNCIONA | índice único parcial `CONFIRMED` + estado | — | — | Conservar |
| Parcial / tramos | NO EXISTE | — | — | — | REQUIERE DEFINICIÓN DE NEGOCIO |
| Autorización y alcance | EXISTE Y FUNCIONA | permiso de ruta, RLS tenant/sucursal, cartera | — | — | Conservar |
| Aprobador ≠ desembolsador | NO EXISTE | quien aprueba puede desembolsar | — | — | BUSINESS DECISION PENDING |
| Reautenticación del desembolso normal | NO EXISTE (no exigida) | catálogo no la declara | — | — | No inventar |
| Reverso | EXISTE Y FUNCIONA | permiso propio, motivo, reautenticación, compensación | — | — | Conservar |
| Comprobante de desembolso | NO EXISTE | — | — | P3 | REQUIERE DEFINICIÓN |
| Día operativo cerrado | EXISTE CON DEFECTO → CORREGIDO | trigger 067 | respondía 500 | P2 | Corregido |
| Reporte DISBURSEMENTS | EXISTE Y FUNCIONA | resumen por moneda: bruto/reversos/neto externo e interno aparte | DIS-03 corregido (opción C) | — | Conservar |
| Export DISBURSEMENTS | EXISTE Y FUNCIONA | sucursal + cartera (corrección de Collections preservada) | — | — | Conservar |
| UX de desembolso | EXISTE Y FUNCIONA | botón por estado+permiso, resumen, clave estable, refetch | — | — | Conservar |

## D. Readiness

- Autoridad: `loan-readiness.service`; los cambios de garantías y documentos
  llaman `refreshLoanReadiness` bloqueando la fila del préstamo.
- Revalidación: el desembolso exige estado `READY_FOR_DISBURSEMENT` **y**
  recalcula readiness dentro de la transacción tras `FOR UPDATE` del préstamo.
  Probado: estado READY con requisito nuevo incumplido → 409 `NOT_READY` sin
  efectos.
- Estados: ver A.

## E. Métodos

| Método | Campos | Cash | Accounting | Evidence | Reversal |
| --- | --- | --- | --- | --- | --- |
| `TRANSFER` (por defecto) | motivo opcional | no | `LOAN_DISBURSEMENT` (cartera contra banco) | ninguna | compensación contable |
| `CHECK` | motivo opcional | no | `LOAN_DISBURSEMENT` | ninguna | compensación contable |
| `CASH` | `denominationLines` obligatorias, `cashSessionId` opcional | salida de la jornada | `LOAN_DISBURSEMENT_CASH` (cartera contra caja) | movimiento y billetes | entrada compensatoria en la jornada de origen, abierta |

El sistema **registra** transferencias y cheques; no ejecuta pagos bancarios.
El importe sale siempre del préstamo (`principal`): el esquema estricto
rechaza `amount` o `clientId` enviados por el navegador.

## F. Cash

- Integración: Caja decide jornada, custodio (responsable o propietario),
  arqueo abierto, efectivo esperado del servidor, inventario por
  denominación, límite `CASH_OUTFLOW` con excepción consumible y secuencia de
  cajero. Todo en la misma transacción; la base exige el movimiento al COMMIT.
- Denominaciones: billetes que la caja no tiene → error controlado y rollback
  completo (probado).
- Custodia: la jornada debe ser de la sucursal de origen del préstamo.
- Reverso: entrada compensatoria y billetes IN en la jornada de origen, que
  debe seguir abierta (`CASH_DISBURSEMENT_REVERSAL_SESSION_CLOSED`); la salida
  original queda POSTED (probado).
- Gaps: la fecha del movimiento es la operativa del día aunque la jornada se
  haya abierto un día anterior (contrato existente; observación P3).

## G. Accounting

- Evento: `LOAN_DISBURSEMENT` o `LOAN_DISBURSEMENT_CASH`, origen
  `loan_disbursement`, fecha operativa de la empresa, moneda del préstamo.
- Journal: asiento POSTED con débito = crédito = capital (probado).
- Currency: la del préstamo; sin conversión.
- Idempotency: clave por operación y origen; un replay no crea otro hecho.

## H. Atomicity / Idempotency

- Boundaries: todo en una transacción PostgreSQL; no hay componentes externos.
- Duplicate: misma clave y cuerpo → 200 `idempotentReplay`; clave nueva sobre
  préstamo desembolsado → 409 `NOT_READY`; misma clave con otra operación
  (actor, método, motivo, caja nombrada o billetes distintos) → 409
  `IDEMPOTENCY_CONFLICT` sin efectos (DIS-01 corregido).
- Concurrent: misma clave simultánea → 201 + 200; misma clave con distinto
  método → 201 + 409; claves distintas → 201 + 409; un desembolso, un evento,
  una auditoría (probado).

## I. Authorization / SoD

- Disbursement permission: `loans.disburse` en la ruta (cubierto por
  `loan-core-authorization`, P0).
- Approver vs disburser: hoy no se separan; OWNER y roles con `loans.disburse`
  desembolsan préstamos que aprobaron (probado).
- Business decision pending: separar aprobador y desembolsador.

## J. Reversal

- Permission: `financial.disbursements.reverse` (403 sin él, antes de pedir
  credenciales).
- Recent-auth: reautenticación por petición con contraseña y TOTP si hay MFA
  (`requireSensitiveReauthentication`); sin credenciales 403
  `REAUTHENTICATION_REQUIRED`, incorrectas 401 `REAUTHENTICATION_FAILED`, sin
  cerrar sesión (interceptor). No hay ventana «recent-auth» que expire: cada
  reverso reautentica.
- Compensation: original conservado; reverso contable enlazado
  (`reversal_of_event_id`), caja compensatoria, `financial_reversals`.
- Replay: segundo reverso → 409; dos simultáneos → 200 + 409; una sola
  compensación (probado).
- Audit: `LOAN_DISBURSEMENT_REVERSED` con motivo y estado previo; ni contraseña
  ni TOTP en los metadatos (probado).

## K. Receipts / Evidence

- Implementación: no existe comprobante ni adjunto de desembolso.
- Privacy: no aplica; no se guardan datos bancarios.
- Gaps: comprobante y evidencia de transferencia requieren definición.

## L. Operational date / Currency

- Fecha: `CURRENT_TIMESTAMP AT TIME ZONE organizations.timezone`, igual en
  préstamo, desembolso, caja y asiento (probado). El reverso usa su propia
  fecha operativa.
- Timezone: la de la empresa; el frontend no envía fechas.
- Currency: la del préstamo en desembolso, caja y asiento.
- Precision: la autoridad es `principal::text`/`numeric`; no se introdujo
  ninguna conversión nueva (el cronograma y el movimiento usan los
  conversores certificados existentes).

## M. Security / Scope

- Tenant: RLS; otra empresa → 404 (P0 `postgres-loan-disbursement`).
- Branch: RLS restrictiva 043 sobre `loans.servicing_branch_id`; otra
  sucursal → 404 sin efectos (probado).
- Portfolio: alcance asignado → 404 fuera de la cartera (probado).
- Archived: el préstamo no tiene archivado propio. Solo un cliente RECHAZADO
  se archiva y un cliente aprobado no vuelve a rechazado, así que un préstamo
  READY no puede pertenecer a un cliente archivado. Recursos no visibles
  (otra empresa, sucursal o cartera) responden el mismo 404.
- Negative tests: sin permiso, no listo, readiness cambiada, préstamo cambiado,
  importe/cliente enviados, clave reutilizada, segundo desembolso, reverso sin
  permiso, sin reautenticación, contraseña o TOTP incorrectos, reverso
  repetido, día cerrado.

## N. UX

- Readiness: «Confirmar desembolso» solo con permiso y estado READY; el
  backend revalida.
- Confirmation: cliente, préstamo, monto, método, cuotas y primera cuota;
  efectivo exige denominaciones del catálogo.
- Success: clave estable liberada al confirmar, recarga del préstamo, el botón
  desaparece.
- Errors: códigos de dominio con faltantes de readiness; día cerrado ahora
  muestra el mensaje del catálogo en lugar de «error inesperado».

## O. Reporting / Exports

- Reports: `DISBURSEMENTS` con alcance de préstamo (sucursal y cartera); filas
  y conteo de la misma consulta.
- DISBURSEMENTS export: sucursal + cartera, CSV; corrección previa preservada.
- Scope: correcto. DIS-03 corregido con la opción C
  ([detalle](REPORTING_AUDIT_1_3_16.md#aa-dis-03--corrección-opción-c-2026-10-07)).

## P. Concurrency

- Ejecutados: dos usuarios a la vez (D), misma clave a la vez (F), reverso
  doble simultáneo (E/I), más los de caja y serialización de las suites P0.
- Resultados: un ganador, sin efectos dobles.
- Límites: cambio de garantías durante el desembolso se analizó, no se
  ejecutó: ambos bloquean `loans FOR UPDATE` y se serializan; archivar una
  garantía de un préstamo ya desembolsado está permitido (dominio de
  garantías, P3).

## Q. Defectos reproducidos

| ID | Severidad | RED | Causa | Cambio | GREEN |
| --- | --- | --- | --- | --- | --- |
| DIS-02 | P2 | día cerrado → 500 «Ocurrió un error inesperado» | la guarda 067 nombra su regla en la restricción y explica en el mensaje; el manejador solo traducía códigos en el mensaje | `error.middleware` traduce `operational_day_closed_067` al código existente `CASH_OPERATIONAL_DAY_CLOSED` (409) | 409 y cero efectos |
| DIS-01 | P2 | misma clave con otro método/motivo/actor/caja/billetes → 200 replay del original (RED: 5 subcasos fallaban, 6 con la raíz) | el replay solo comparaba préstamo y una huella de tenant+préstamo+clave | **CORRECTED** con autorización explícita (2026-10-07): el replay compara la solicitud validada contra los hechos persistidos del desembolso; sin schema | 409 `IDEMPOTENCY_CONFLICT`, cero efectos; replay legítimo intacto |
| DIS-03 | P2 | total del reporte mezcla monedas, reversados e internos | `SUM(loan.principal) OVER()` sin clasificación | **CORRECTED — OPTION C** (2026-10-07): bruto/reversos/neto externo e interno por moneda | PASS |

## R. Funcionalidades faltantes

- REALMENTE FALTA: nada que bloquee la operación actual.
- REQUIERE DECISIÓN DE NEGOCIO: aprobador ≠ desembolsador; referencia,
  cuenta destino y evidencia para transferencias y cheques; comprobante de
  desembolso; desembolso parcial o por tramos; `DISBURSED → ACTIVE`.
- NO REQUERIDO ACTUALMENTE: integración bancaria real, FX, reautenticación
  del desembolso normal, nuevos métodos o límites.

## S. Tests

- Focused: `postgres-disbursement-operations` 20/20 (raíz + 19), RED del día
  cerrado antes del cambio.
- Authorization: `loan-core-authorization` (P0) y reverso con reautenticación
  dentro de las suites.
- Backend: 964 PASS, 3 FAIL, 165 skips justificados. Los 3 fallos son PDF de
  amortización y nómina de la tarea visual paralela (`loan-amortization.service`
  y `payroll-export.service`, modificados antes de esta auditoría); no se
  tocaron. **Backend global no es PASS.**
- PostgreSQL: runner completo 631/631 PASS, 0 FAIL, 0 SKIP, 106 archivos
  (incluye pruebas de tareas paralelas presentes en el árbol).
- Financial E2E P0-4: 31/31. P0-2: 18/18. P0-3: 15/15. P0-1: 19 raíces
  PostgreSQL PASS; sus 2 unitarios pasan en la suite backend. Las selecciones
  dirigidas de 149 y 200 no se ejecutaron por separado; sus archivos están en
  el runner completo sin fallos. Ninguna prueba P0 se editó.
- Frontend: 1178/1178; typecheck app/spec y build de producción PASS.
- Typechecks y build backend: PASS. Migration integrity incluida en la suite
  backend: PASS.

## T. Financial Core

Estado: PROTECTED. Semántica financiera modificada: NO. El único fuente
cambiado es `core/http/error.middleware.ts` (no protegido): traduce un error
ya producido por la base; no cambia qué se rechaza ni ningún importe, estado,
asiento o movimiento.

## U. Recomendaciones

- P0: ninguna.
- P1: ninguna.
- P2: definir datos de transferencia/cheque. DIS-03 corregido (opción C).
  DIS-01 corregido y recertificado.
- P3: comprobante de desembolso; fecha del movimiento frente a la jornada de
  días anteriores; archivo de garantías tras desembolso.

## V. DIS-01 — corrección autorizada y recertificación (2026-10-07)

Autorización: el usuario autorizó por escrito, el 2026-10-07, modificar el
Financial Core **solo** para DIS-01 (contrato de idempotencia del
desembolso). Todo lo demás sigue protegido.

- Identidad semántica (solicitud validada por el esquema, con sus valores por
  defecto): actor (`disbursed_by`), `method`, `reason` (sin espacios de borde;
  vacío = ausente), `cashSessionId` solo si el reintento la nombra, y billetes
  sumados por denominación y ordenados. Excluidos: `expectedLoanId` (ya se
  exige igual a la ruta), importe, cliente y fecha (derivados del servidor).
- Motivo y actor son parte de la identidad por la convención existente: Caja
  compara el motivo de sus movimientos y Pagos incluye notas y actor en su
  huella; el motivo del desembolso se persiste en `metadata`, en el estado del
  préstamo y en la auditoría.
- Implementación: `loan-lifecycle.service.ts` (consulta de replay y
  `sameDisbursementRequest`). Sin migración ni columna nueva: los hechos ya
  persistidos (`method`, `metadata.reason`, `cash_session_id`, `disbursed_by`,
  billetes OUT del desembolso) bastan. `request_hash`, lock consultivo y
  `UNIQUE (tenant, idempotency_key)` se conservan.
- Historia: se compara contra hechos reales; un desembolso en efectivo
  anterior a los billetes obligatorios no se compara por billetes.
- Fuera de alcance (documentado, sin cambio): una clave de un préstamo no
  visible para quien reintenta (otra sucursal o cartera) no encuentra replay
  y termina en el `UNIQUE` como 409 `UNIQUE_CONSTRAINT_VIOLATION`, sin efectos;
  la respuesta de replay sigue incluyendo `requestHash`.
- Recertificación: P0-1 (19 raíces PG + unitarios), P0-2 18/18, P0-3 15/15,
  P0-4 Financial E2E 31/31, PostgreSQL completo 638/638 (106 archivos),
  `postgres-loan-disbursement` y `postgres-cash-disbursement` sin cambios y
  verdes. Ninguna prueba P0 se editó.
