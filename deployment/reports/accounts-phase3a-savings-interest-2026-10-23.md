# Cuentas de Clientes — fase 3A: intereses de ahorro (cierre local, 2026-10-23)

Autorización del propietario: «AUTORIZO implementar la Fase 3A: CÁLCULO, DEVENGO Y
ACREDITACIÓN DE INTERESES EN CUENTAS DE AHORRO» y, del Financial Core, «únicamente las
extensiones estrictamente necesarias para: Registrar devengo. Registrar acreditaciones.
Extender los tipos contables. Extender guardas SQL. Conciliar intereses. Aplicar reversos.
Emitir comprobantes». Sin cambios de amortización, intereses de préstamos, mora,
allocations, cobros, Caja, transferencias existentes ni débitos automáticos; sin Billing ni
AlgoBack. Contrato: [fase 3A](../../backend/docs/accounts/CUSTOMER_ACCOUNTS_SAVINGS_INTEREST_PHASE_3A.md).

| Dato | Valor |
|---|---|
| PRODUCT_VERSION | 1.4.5 (sin cambio) |
| GIT_HEAD | f12e869 (sin commit/push/tag/deploy) |
| EXPECTED_SCHEMA_VERSION | 173 |
| TEST_DATABASE_SCHEMA_VERSION | 173, PostgreSQL 17 desechable (baseline v173 desde historia: SHA-256 `1d3ef422…`, esquema `125afafb…`, datos `5b1e9905…`) |
| PERSISTENT_DATABASE_SCHEMA_VERSION | 172 (consultado con `BEGIN READ ONLY`; 173 no aplicada, sin tablas de intereses ni ejecutor 173) |
| PRODUCTION_SCHEMA_VERSION | NOT VERIFIED (sin acceso ni consulta a producción) |

## Qué se implementó

- **Migración 173** (preflight, upgrade y verify de solo lectura):
  `account_product_interest_terms`, `customer_account_interest_accruals`,
  `customer_account_interest_postings`, `customer_account_interest_vouchers`,
  `customer_account_interest_reversals` y `customer_account_interest_runs`, todas con FORCE RLS
  de empresa y RLS restrictiva de sucursal donde hay cuenta. Funciones de cálculo invoker con
  `search_path` fijo (`customer_account_interest_daily_173`, `customer_account_interest_gross_173`,
  cursores, fin de período, ejecutor). Guardas de condiciones, devengos, acreditaciones, reversos,
  comprobantes y pasadas; guarda de cierre `ACCOUNT_INTEREST_PENDING`; guarda del movimiento
  `INTEREST_CREDIT`. `INTEREST_CREDIT` pasa de RESERVED a ENABLED. Baseline v173 reconstruido desde
  la historia; catálogo de compatibilidad y evidencia v173 publicados tras ejecutar todas las rutas.
- **Backend**: `account-interest.rules.ts`, `account-interest.service.ts` (condiciones,
  resumen e historia, detalle diario, liquidación anticipada, reversos, comprobantes, pasadas y
  conciliación), `account-interest-runner.service.ts` (worker de cuentas cada 30 min),
  ejecutor técnico en `shared/system-actors.ts`, 17 rutas nuevas, 3 permisos solo del propietario
  (`accounts.interest.manage`, `.approve`, `.reverse`), catálogo de errores, traducciones de
  auditoría, conciliación de depósitos y del subledger con intereses, estados de cuenta con
  «Intereses acreditados» y su reverso.
- **Frontend**: panel «Intereses» por producto (vigentes, programadas, por aprobar, historia y
  solicitud con declaración fiscal), bandejas de condiciones y de reversos en Solicitudes,
  sección «Intereses» en la ficha de la cuenta (tasa, acreditado, devengado sin acreditar,
  estimado, próxima acreditación, historia, comprobante MOV con reimpresión e impresión,
  reversos y liquidación anticipada), período liquidado en el estado de cuenta.

## Archivos protegidos modificados

Dentro de la autorización (contrato §9): en 173 (SQL ≤ 172 sin tocar)
`accounting_event_operation_valid_140`, `accounting_entry_operation_valid_140`,
`accounting_event_source_valid_140`, `accounting_entry_source_valid_140`,
`accounting_role_code_valid_140`, `accounting_role_account_compatible_140`,
`accounting_source_exists_124`, `accounting_line_guard_124`, `account_liability_entry_valid_165`
y `account_voucher_number_unique_169`, con el mismo nombre y todos sus valores previos.
TypeScript: `accounting.schemas.ts` y `accounting.repository.ts` (tipos de operación y roles; el
motor contable no cambia), `account-deposit-reconciliation.ts`, `account-ledger.service.ts`,
`account-statement*.ts`, `account-operation-worker.service.ts`, `system-actors.ts`,
`environment.ts` y el manifiesto del baseline. Inventario actualizado en
`docs/FINANCIAL_CORE_SCOPE.json` (extensión del 2026-10-23).

## Concurrencia: interbloqueo encontrado y corregido

La primera versión reservaba el número MOV con la cuenta ya bloqueada. La prueba de
concurrencia reprodujo `40P01` contra un retiro, que reserva el MOV antes de bloquear la cuenta.
Corrección: período → MOV → cuenta en el worker, la liquidación anticipada y el reverso; si la
cuenta está ocupada o el cálculo cambió, la transacción se revierte entera y la cuenta se
retoma en la pasada siguiente. Después del cambio la prueba 07 pasa en todas las corridas.

**Hallazgo 3A-01 al corte original (después resuelto con autorización específica)**: un retiro y una transferencia simultáneos
sobre la misma cuenta se interbloquean (3 de 3 corridas cuando la prueba los lanzaba juntos);
la transacción abortada no deja nada a medias, pero hay que reintentarla. El pago de préstamos
desde cuenta (170) tiene el mismo orden latente. La corrección estaba excluida de esa autorización original; fue autorizada
y recertificada posteriormente en el cierre 3A-01. La prueba 07 ahora combina cada operación con el
worker, no las dos entre sí.

## Validación

| Prueba | Resultado |
|---|---|
| PostgreSQL completo (`postgres-complete.test.sh`, tras publicar el catálogo) | **1338/1338, 0 FAIL / 0 SKIP** (P0-1…P0-4 y Financial E2E incluidos) |
| Suite 3A `postgres-customer-accounts-savings-interest.test.ts` | 16 subpruebas + raíz PASS; RED sobre 172: falla al preparar (`ACCOUNTING_ROLE_ACCOUNT_CLASS_MISMATCH`) |
| Subledger (162) y retiros (164) tras actualizar el catálogo esperado | 47/47 PASS |
| Backend completo | 1086 PASS / 0 FAIL / 214 SKIP (213 raíces PG ejecutadas aparte + 1 Dart sin proyecto) |
| Backend tipos, build y arquitectura | PASS; arquitectura 5/5 |
| Frontend `verify:full` (tipos app/spec, entitlements, arquitectura, pruebas, build production) | **1472 SUCCESS**, build PASS |
| E2E Cuentas | Chromium 3/3, WebKit 1/1 |
| E2E integral 2H + 3A | Chromium 2/2, WebKit 1/1 |
| E2E Préstamos | Chromium 36/36, WebKit 36/36 |
| E2E fundación visual | Chromium 3/3, WebKit 1/1 |
| E2E Numeraciones | Chromium 3/3, WebKit 1/1 |
| Upgrade 172→173 (`upgrade-172-173-customer-accounts-savings-interest.test.sh`) | RED172 + guarda (TRANSITION) + upgrade + privilegios + guarda (RUNTIME) + repetición: PASS; repetido tras publicar: PASS |
| Guarda de schema del worker, RED | Guarda retirada en una copia aislada: el worker crea el ejecutor sobre 172 (`el usuario técnico no se crea antes de 173`) |
| Baselines 140–172 → 173 | 33/33 PASS |
| Historias 153, 156–172 → 173 | 18/18 PASS |
| Upgrades anteriores 158→159 … 171→172 | 14/14 PASS |
| upgrade-001-current, base vacía, instalación limpia, matriz, backup/restore runtime, roles contables, clean-install-backup, unit de compatibilidad | PASS (repetidos tras publicar: upgrade-001-current, base vacía y unit PASS) |
| deployment-contract | PASS en la raíz candidata con el render Nginx OMITIDO; tras publicar, PASS sin omisiones (Jinja2 3.1.6 en venv temporal) |
| `git diff --check` | PASS |

Validación de interfaz solo con pruebas automatizadas sobre la compilación de producción; no
hubo verificación visual manual. Evidencia de migraciones:
[v173](baseline-compatibility-evidence-v173.json).

## Corridas FAIL conservadas

- Suite 3A en desarrollo: 1 PASS/15 FAIL (columnas inexistentes en consultas del servicio),
  12/4 dos veces (interbloqueo `40P01` real con el retiro, aserción de intereses por pagar
  contaminada por la prueba anterior, manejadores de usuarios y roles mal invocados), 15/2
  (desembolso de la prueba 07b sin las banderas de la empresa); 17/17 desde la corrección.
- Backend completo intermedio: 1076 PASS/5 FAIL (forma de `referencesOf`, traducciones de
  auditoría, conteo de rutas, mensaje `ACCOUNT_PRODUCT_NOT_FOUND`, `DROP POLICY` del borrador de
  173 rechazado por la integridad de migraciones). Corregido; el `DROP POLICY` se ajustó en el
  borrador de 173 antes de certificarlo (sin baseline publicado), como en el precedente de 156.
- E2E Cuentas Chromium, primera corrida en paralelo con la batería de migraciones: 2 PASS/1 FAIL
  (móvil). El recibo se mostró correcto; la prueba no pudo leer el cuerpo de la respuesta
  `receipt.html` (Chromium lo descartó). Repetición sin cambios: 3/3 PASS.
- `verify:full` intermedio: PASS con tres avisos NG8107 nuevos en las plantillas de intereses
  (encadenamiento opcional innecesario); corregidos. Queda solo el aviso previo de
  `my-integrity.component.html` y el de presupuesto CSS de Suscripciones.
- deployment-contract en la raíz candidata: render Nginx OMITIDO porque la limpieza de `/tmp`
  borró los archivos del venv temporal de Jinja2; repetido con un venv nuevo: PASS.

## Base local persistente

Solo consultas `BEGIN READ ONLY`: schema 172, sin tablas de intereses ni usuario
`svc-intereses-173`. El backend local de desarrollo, mientras corrió con este código, actualizó
la alerta operativa existente `PENDING_MIGRATIONS` (comportamiento previo del monitor de
alertas; ahora `{"applied":172,"expected":173}`, 1468 ocurrencias). Al cierre ese backend no
estaba en ejecución y no se reinició: readiness NOT VERIFIED; con el código actual informará
migraciones pendientes hasta aplicar 173. Aplicar 173 a la base persistente requiere una
autorización posterior.

## Estado

**GO técnico local de 3A; NO READY FOR PRODUCTION**: 173 sin aplicar a la base persistente,
llave comercial AlgoBack, autorización regulatoria real, contrato fiscal de retención,
validación productiva pendiente. Hallazgo 3A-01 resuelto en el
[cierre autorizado posterior](../../backend/docs/accounts/CUSTOMER_ACCOUNTS_CONCURRENCY_3A01.md). Sin commit, push, tag ni deploy.
