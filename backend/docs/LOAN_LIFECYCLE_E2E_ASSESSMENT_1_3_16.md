# Ciclo de vida del préstamo — evaluación E2E y gap analysis (1.3.16)

Fecha: 2026-10-06. Producto 1.3.16, schema 146. Tarea de auditoría: no se
modificó código, SQL ni pruebas. **Financial Core no modificado.**

## Método

Inventario existing-first de endpoints, servicios, enum `loan_status`, catálogo
de transiciones (`backend/src/core/workflow/state-machine.ts`), páginas Angular
y suites. La evidencia de ejecución son las suites existentes, sin editarlas:

| Ejecución | Resultado |
| --- | --- |
| `bash deployment/tests/postgres-complete.test.sh` (clúster desechable, rol sin BYPASSRLS) | 524/524 PASS, 0 FAIL, 0 SKIP |
| `cd backend && npm run test:build` | 960 PASS, 0 FAIL, 159 skips justificados (raíces PostgreSQL ejecutadas arriba y una revisión Dart) |

Las suites que cubren el ciclo son, entre otras, `postgres-financial-e2e`
(P0-4, escenarios A–Z), `postgres-payment-concurrency` (P0-1: payoff,
último centavo, abono a capital, workouts, reversos), `postgres-loan-accounting`,
`postgres-loan-disbursement`, `postgres-cash-disbursement`,
`postgres-weekly-late-fee-flow`, `postgres-frequency-regression`,
`postgres-collections-charges-waterfall`, `postgres-amortization-view`,
`postgres-credit-operations`, `postgres-rls-isolation-matrix` y
`loan-core-authorization`.

## Estados reales

Enum `loan_status`: DRAFT, PENDING_APPROVAL, APPROVED_PENDING_DOCUMENTS,
READY_FOR_DISBURSEMENT, DISBURSED, ACTIVE, PAID, DEFAULTED, REJECTED, CANCELED.
Préstamo vivo (`LIVE_LOAN_STATUSES`): DISBURSED, ACTIVE, DEFAULTED. Atraso y
mora se derivan de cuotas y fecha operativa, no de un estado.

| Transición del catálogo | Operación real |
| --- | --- |
| DRAFT → PENDING_APPROVAL | `POST /loans` |
| PENDING_APPROVAL → APPROVED_PENDING_DOCUMENTS / REJECTED | `POST /loans/:id/review` (APPROVE/REJECT con motivo) |
| APPROVED_PENDING_DOCUMENTS → READY_FOR_DISBURSEMENT | firma de contrato y documentos (`/loan-contracts/*`) |
| READY_FOR_DISBURSEMENT → DISBURSED | `POST /loans/:id/disburse` (idempotente, CASH/TRANSFER/CHECK) |
| cambio sensible de términos tras aprobar | vuelve a PENDING_APPROVAL y sustituye contratos |
| vivo → PAID | automático al saldo cero (`payment-registration`) |
| vivo → CANCELED | aplicación de workout (sustituido por el préstamo nuevo) |
| DISBURSED → ACTIVE | **sin operación**: el préstamo permanece DISBURSED mientras está vivo |
| ACTIVE → DEFAULTED, DEFAULTED → ACTIVE | **sin operación** (solo en pruebas, por SQL) |
| DRAFT / PENDING_APPROVAL → CANCELED | **sin operación** |

## Matriz

| Capacidad | Estado | Implementación actual | Evidencia | Gap | Prioridad | Recomendación |
| --- | --- | --- | --- | --- | --- | --- |
| Cliente: alta, aprobación, reapertura | EXISTE Y FUNCIONA | `/clients`, review/reopen, identidad PERSON/COMPANY | postgres-client-lifecycle, identity-trial | — | — | Conservar |
| Solicitud de préstamo y simulación | EXISTE Y FUNCIONA | `POST /loans`, `/loans/simulate`, snapshot de producto | credit-operations, loan-creation-contract | — | — | Conservar |
| Evaluación crediticia (capacidad de pago, scoring, DTI) | NO EXISTE | Solo validación de producto/límites y garantías | Inventario de módulos | No hay análisis de capacidad ni puntuación | P2 | Funcionalidad nueva si el negocio la requiere; fuera del core |
| Aprobación con política y maker-checker | EXISTE Y FUNCIONA | `/loans/:id/review`, aprobaciones mínimas, garantías validadas | approvals, loan-core-authorization | Sin "aprobar con condiciones" ni "devolver para corrección" | P3 | Opcional; hoy se edita con motivo y reaprueba |
| Integridad de condiciones aprobadas | EXISTE Y FUNCIONA | Cambio sensible → PENDING_APPROVAL, contratos SUPERSEDED, huella de desembolso | loan-lifecycle.service | — | — | Conservar |
| Documentos, contrato y firma | EXISTE Y FUNCIONA | `/loans/:id/contracts`, `/loan-documents`, firma/rechazo/copia firmada | loan-documents-contracts, document-center | — | — | Conservar |
| READY FOR DISBURSEMENT | EXISTE Y FUNCIONA | readiness de préstamo y transición por documentos | loan-readiness, state-machine | — | — | Conservar |
| Desembolso + Caja/Contabilidad | EXISTE Y FUNCIONA | CASH con denominaciones / TRANSFER; reverso compensatorio | financial-e2e A/K/P, cash-disbursement, loan-disbursement | — | — | Conservar |
| Activación DISBURSED → ACTIVE | EXISTE PARCIALMENTE | Ningún flujo asigna ACTIVE; DISBURSED funciona como vivo | `LIVE_LOAN_STATUSES`, inventario | Catálogo documenta una transición inexistente; ACTIVE inalcanzable salvo legado | P3 | Documentar DISBURSED como estado vivo o decidir activar; toca Loans → requiere autorización |
| Cronograma (3 frecuencias, flat/francés) | EXISTE Y FUNCIONA | amortization service, vista y PDF | frequency-regression, amortization-view | — | — | Conservar |
| Cobro, waterfall y allocations | EXISTE Y FUNCIONA | mora → interés → cargos → capital; suma = pago (409 si no) | financial-e2e, payment-allocation, collections-charges-waterfall | — | — | Conservar |
| Pago parcial y multicuota | EXISTE Y FUNCIONA | registro canónico | financial-e2e A/B/C/D | — | — | Conservar |
| Pago adelantado / abono a capital (plazo o cuota) | EXISTE Y FUNCIONA | `paymentType=PRINCIPAL`, REDUCE_TERM / REDUCE_INSTALLMENT, bloqueado si hay atraso | financial-e2e E, payment-concurrency | — | — | Conservar |
| Payoff total | EXISTE Y FUNCIONA | clasificación PAYOFF, cierre exacto, concurrencia, no condona cargos | payment-concurrency (payoff, último centavo) | Sin cotización explícita "liquidar hoy" ni rebaja de interés futuro | P2 | Mostrar el saldo a liquidar en el formulario; la rebaja es decisión de producto y toca el core |
| Constancia de saldo / paz y salvo | NO EXISTE | Recibo por pago; no hay carta de cancelación | Inventario | Cliente sin documento de préstamo saldado | P2 | Documento nuevo de lectura sobre datos existentes |
| Estado de cuenta del cliente | NO EXISTE | Amortización y recibos por préstamo | Inventario | Sin estado de cuenta consolidado | P3 | Reporte opcional |
| Mora: cálculo, cobranza y condonación | EXISTE Y FUNCIONA | late-fee semanal/diaria, workbench, condonación con permiso | weekly-late-fee-flow, late-fee, accounting-coverage 4 | — | — | Conservar |
| Incumplimiento (DEFAULTED) | EXISTE PARCIALMENTE | Estado soportado por cobro, provisión y workouts | payment-concurrency "defaulted live loan" | Ninguna operación lo declara ni lo rehabilita | P2 | Operación nueva en Loans: **BLOCKED BY PROTECTED FINANCIAL CORE** sin autorización |
| Cancelar solicitud (DRAFT/PENDING) | NO EXISTE | Catálogo la declara | Inventario de rutas | Solicitudes no aprobadas solo pueden rechazarse | P2 | Endpoint nuevo en Loans: **BLOCKED BY PROTECTED FINANCIAL CORE** sin autorización |
| Reverso de pago | EXISTE Y FUNCIONA | `/payments/:id/void` compensatorio; bloquea si hay pago u operación posterior | financial-e2e G/J/O, payment-concurrency | — | — | Conservar |
| Reverso de desembolso | EXISTE Y FUNCIONA | `/disbursements/:id/reverse` con motivo; la reautenticación declarada se aplicó después ([seguimiento SoD](APPROVALS_SOD_AUDIT_1_3_16.md#seguimiento-técnico-2026-10-06)) | cash-disbursement, financial-e2e | — | — | Conservar |
| Reestructuración / refinanciación | EXISTE Y FUNCIONA | workouts: solicitud, documento, aprobación, aplicación; origen CANCELED | payment-concurrency (workouts), accounting-coverage 2 | — | — | Conservar |
| Cambio de tasa | EXISTE Y FUNCIONA | `/loans/:id/interest-rate-changes` con permiso propio | payment-concurrency | — | — | Conservar |
| Castigo y recuperación | EXISTE Y FUNCIONA | `/accounting/charge-offs` con maker-checker | loan-accounting B2 | El préstamo no cambia de estado al castigarse | P3 | Opcional: reflejarlo en la ficha (lectura) |
| Contabilidad de la cartera | EXISTE Y FUNCIONA | eventos, devengo, provisión, conciliación cartera ↔ mayor | loan-accounting, accounting-p0, financial-reconciliation | — | — | Conservar |
| Reportes de cartera y cobranza | EXISTE Y FUNCIONA | 34 reportes (préstamos, aging, vencidos, liquidados, abonos, workouts, cobros, desembolsos) | financial-reporting, reports | — | — | Conservar |
| Auditoría por préstamo | EXISTE Y FUNCIONA | `/loans/:loanId/audit`, auditoría transaccional | approvals, financial-e2e | — | — | Conservar |
| Multiusuario, alcance de cartera y tenant | EXISTE Y FUNCIONA | RLS/FORCE RLS, alcance asignado, sucursal | financial-e2e Z, rls-isolation-matrix, collection-branch-scope | — | — | Conservar |
| Filtro "En mora" del listado | EXISTE PERO TIENE DEFECTO | Filtra `status=DEFAULTED` | `loans-page.logic.ts`, inventario de transiciones | Siempre vacío aunque haya atrasados (nadie asigna DEFAULTED) | P2 (UX) | Filtro por atraso derivado en el listado, o enlazar a Cobranza; requiere soporte del API |

## Clasificación

- **P0/P1:** ninguno demostrado. Las 524 pruebas PostgreSQL y las del backend
  pasan sin cambios.
- **Defectos:** filtro "En mora" (P2, UX); catálogo de transiciones que
  documenta DISBURSED → ACTIVE, ACTIVE ↔ DEFAULTED y la cancelación de
  solicitudes sin operación real (P3, documentación).
- **Funcionalidades faltantes:** declarar y rehabilitar incumplimiento y
  cancelar solicitudes (P2, Loans protegido); evaluación crediticia (P2);
  constancia de saldo cero (P2).
- **UX:** cotización explícita de liquidación en el formulario de cobro (P2).
- **Reporting:** estado de cuenta consolidado del cliente (P3); estado de
  castigo visible en la ficha (P3).
- **Opcional:** aprobar con condiciones o devolver para corrección (P3).

## Bloqueos por Financial Core protegido

**BLOCKED BY PROTECTED FINANCIAL CORE** para cualquier implementación de:

- **Declarar o rehabilitar incumplimiento** — dominio Loans (`loan-lifecycle`,
  `state-machine`). Habría que añadir transiciones ACTIVE/DISBURSED ↔
  DEFAULTED con efecto en provisión, cobranza y reportes certificados.
- **Cancelar solicitud** — dominio Loans. Añade una transición de estado al
  ciclo certificado.
- **Rebaja de interés futuro en payoff** — dominio Payments/Amortization.
  Cambiaría el importe de liquidación certificado por P0-1 ("payoff no implica
  condonación").

Cada uno requiere autorización explícita del usuario, prueba RED y
recertificación P0-1 a P0-4 según la política protegida.
