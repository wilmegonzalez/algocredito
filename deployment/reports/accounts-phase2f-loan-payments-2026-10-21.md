# Cuentas de Clientes — fase 2F: pagos de préstamos desde cuentas (2026-10-21)

Corte local autorizado por el propietario («AUTORIZO IMPLEMENTAR LA FASE 2F: PAGOS
DE PRÉSTAMOS DESDE CUENTAS DE CLIENTES» y «AUTORIZO modificar exclusivamente los
componentes protegidos imprescindibles para integrar pagos y abonos a capital
desde cuentas»). Sin commit, push, tag, deploy, producción ni migración
persistente. [Contrato](../../backend/docs/accounts/CUSTOMER_ACCOUNTS_LOAN_PAYMENTS_PHASE_2F.md).

## 1. Estado verificado

| Dato | Resultado |
|---|---|
| PRODUCT_VERSION | 1.4.5 (sin cambio) |
| GIT_HEAD | f12e869 (árbol con 2E y 2F sin commit, preservado) |
| EXPECTED_SCHEMA_VERSION | 170 |
| TEST_DATABASE_SCHEMA_VERSION | 170, PostgreSQL 17 desechable (baseline v170 desde historia) |
| PERSISTENT_DATABASE_SCHEMA_VERSION | 169 (`backend/.env`, `BEGIN READ ONLY`, 2026-10-21); 170 no aplicada |
| PRODUCTION_SCHEMA_VERSION | NOT VERIFIED; no consultada |

SQL ≤ 169 intacto; la 170 es nueva (preflight/upgrade/verify).

## 2. Implementado

- **170** `customer_accounts_loan_payments`: método `CUSTOMER_ACCOUNT`, operación
  contable `LOAN_PAYMENT_ACCOUNT` con control `CUSTOMER_DEPOSITS_LIABILITY`, tipos
  `LOAN_PAYMENT`/`LOAN_PRINCIPAL_PAYMENT` (RESERVED → ENABLED), política de pagos de
  préstamos en el producto, tablas de operación, historia y comprobantes (FORCE RLS,
  sin DELETE/TRUNCATE, historia y comprobantes de solo añadir), guardas y
  completitud diferida al COMMIT, vencimiento, MOV único en las cinco tablas.
- Backend: `registerPayment` extraído de `postPayments` (mismo cuerpo) con fuente de
  fondos opcional; `account-loan-payment.{rules,service}.ts`; 10 rutas (94 en total),
  permisos `accounts.loan-payments.create/approve`; anulación canónica que compensa
  el débito; recibo con «Cuenta debitada»; estados de cuenta con «Pago de préstamo»
  y «Abono a capital»; conciliación; worker de vencimiento; `EXPECTED_SCHEMA_VERSION` 170.
- Frontend: selector **FUENTE DE PAGO** en Pagos → Registrar pago (cuentas del
  servidor, disponible, motivos, autorización del titular, aviso de aprobación,
  recibo REC al ejecutar); «Pagos de préstamos» en el detalle de la cuenta
  (comprobante MOV e impresión, cancelar solicitud propia); bandeja de aprobación y
  política en el producto (`/cuentas`). Aviso de `/cuentas` actualizado (decía
  «pagos desde cuentas todavía no»).
- Baseline v170 desde historia; catálogo, política archivada y evidencia v170.

## 3. RED/GREEN

- PostgreSQL 2F sobre 169: la suite falla al preparar (`loan_payments_enabled` no
  existe). Sobre 170: 22 subcasos + raíz PASS (los 35 escenarios pedidos).
- Durante el desarrollo: interbloqueo 40P01 de dos pagos de la misma cuenta
  (bloqueo compartido de la clave foránea antes del `FOR UPDATE`): corregido con el
  orden préstamo → período → cuenta.
- PostgreSQL completo, primera corrida sobre 170: 1266 PASS/10 FAIL; los 10 eran
  aserciones del estado anterior (`monetaryOperations`, tipos habilitados) en suites
  de cuentas, actualizadas al nuevo estado autorizado. Final 1276/1276.
- Unitarias backend: tres fallos del estado anterior (referencias del estado de
  cuenta, traducciones de auditoría, 94 rutas) actualizados; una prueba protegida de
  estados de cuenta buscaba la palabra `loan`: se renombró el campo a `loanNumber`
  en lugar de relajar la prueba.
- Frontend: spec de Cuentas sin `accountLoanPayments` (mock) → completado.
- E2E: WebKit no deja leer el iframe `blob:` aislado del recibo desde Playwright;
  el contenido se comprueba en la respuesta `receipt.html` (el mismo documento) y
  se exige el marco visible. Chromium tablet descartó una vez ese cuerpo leído tarde
  (`Network.getResponseBody`): se lee al llegar. Repetición completa PASS.

## 4. Resultados finales

| Validación | Resultado |
|---|---|
| PostgreSQL completo (P0-1…P0-4, Financial E2E, suite 2F) | **1276/1276, 0 FAIL/0 SKIP** |
| Backend completo sin DB | 1062 PASS/0 FAIL/210 SKIP (209 raíces PG ejecutadas en el runner + 1 Dart) |
| Backend `tsc`, build, arquitectura | PASS, PASS, 5/5 |
| Frontend `verify:full` (tipos, specs, entitlements, arquitectura, build) | 1434/1434 PASS |
| E2E Cuentas Chromium escritorio/tablet/móvil | 3/3 PASS (6 refresh por proyecto) |
| E2E Cuentas WebKit móvil | 1/1 PASS |
| E2E Numeraciones Chromium / WebKit | 3/3 / 1/1 PASS |
| Upgrade 169→170 | 1 RED + 3 PASS |
| Baselines 140–169→170 | 30/30 PASS |
| Historias 153, 156–169 → 170 | 15/15 PASS |
| upgrade-001-current, base vacía, instalación limpia, matriz | PASS |
| backup/restore runtime, roles contables, clean-install-backup | PASS |
| Upgrades 158→159 … 168→169 | 11/11 PASS |
| Unit de compatibilidad, deployment-contract | PASS (repetidos tras publicar) |
| `git diff --check` | PASS |

Evidencia: [v170](baseline-compatibility-evidence-v170.json) ·
[política](baseline-compatibility-policy-v170.json).

## 5. Compatibilidad de préstamos sin cuentas

Sin fuente, `registerPayment` es el cobro de siempre (mismo contexto de Caja,
mismas reglas); la suite 2F lo prueba con un cliente sin cuentas y con el módulo de
Cuentas sin llave comercial ni autorización. Ninguna columna de cuenta en
`loans`, `installments`, `payments`, `payment_allocations` ni `loan_disbursements`
(comprobado en la suite y en el upgrade). La UI de Pagos no consulta Cuentas sin el
permiso y conserva el formulario si Cuentas no responde.

## 6. Pendientes y límites

- 170 no aplicada a la base local persistente (requiere autorización posterior).
- Pagos mixtos, débitos automáticos, autoservicio, codeudores/terceros: fuera de alcance.
- Llave comercial AlgoBack del módulo y autorización regulatoria real: pendientes.
- **GO técnico local de 2F; NO READY FOR PRODUCTION.**
