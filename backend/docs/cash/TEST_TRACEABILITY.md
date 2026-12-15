# Trazabilidad invariante → servicio → guarda → test

## Navegación de Caja, Custodia y Bóveda

La ruta Angular controla la entrada y la reentrada. Al cambiar de vista,
se cancelan sus lecturas y la nueva vista consulta sus datos. La jornada
activa se consulta a partir de la respuesta de Jornadas. Su finalización
actualiza la presentación y deja el reintento al botón Actualizar.

`frontend/playwright.cash-navigation.config.ts`, con la semilla
`CASH158_UI_E2E=1` del arnés de Onboarding y un build de desarrollo,
cubre la navegación rápida, cancelación de una respuesta pendiente,
salida del módulo, reentrada y recuperación ante errores de jornada y
bóveda. `playwright.cash-guided.config.ts` verifica el flujo operativo
de entrega, devolución, recuento y cierre.

Validación del 2026-12-15 en PostgreSQL 17 desechable. Chromium reprodujo
la consulta repetida y la reentrada sin lectura en la versión anterior.
Con la corrección pasaron los tres casos de navegación y el cierre guiado
en Chromium de escritorio y WebKit móvil. Karma pasó 77/77 en Caja.

Cómo ejecutar las pruebas PostgreSQL contra un clúster real (rol sin
`SUPERUSER` ni `BYPASSRLS`):

```bash
APP_TEST_DATABASE_URL=postgresql://algocredito:<clave>@127.0.0.1:55432/algocredito_test npm run test:postgres
```

o un archivo suelto:

```bash
NODE_ENV=test RUN_POSTGRES_TESTS=1 APP_TEST_USE_TCP=1 DATABASE_URL=$T APP_TEST_DATABASE_URL=$T node --import tsx --test test/postgres-cash-services.test.ts
```

Columna «Test»: `S§n` = `test/postgres-cash-services.test.ts`, subescenario
n; `G§n` = `test/postgres-cash-contract-gaps.test.ts`, subescenario n;
`A§n` = `test/postgres-accounting-core.test.ts`, subescenario n;
`C§n` = `test/postgres-accounting-coverage.test.ts`, subescenario n;
`P§n` = `test/postgres-accounting-close.test.ts`, subescenario n;
`F§n` = `test/postgres-accounting-audit-fixes.test.ts`, subescenario n;
`B` = `deployment/tests/accounting-backfill-121.test.sh`; `B124` = `deployment/tests/accounting-backfill-124.test.sh` (baseline v123 real, dueño y runtime separados, verificaciones 120–124 como migrador); `I127` = `deployment/tests/accounting-source-integrity-127.test.sh` (baseline v126 real, dueño y runtime separados); `S127` = `test/postgres-accounting-source-integrity.test.ts`; `I128` = `deployment/tests/accounting-legacy-and-transit-128.test.sh` (baseline v127 real, dueño y runtime separados); `S128` = `test/postgres-cash-transit-and-legacy.test.ts`; `I129` = `deployment/tests/accounting-legacy-and-leg-guards-129.test.sh` (baseline v128 real, dueño y runtime separados, SQL crudo como runtime); `S129` = `test/postgres-cash-leg-guards.test.ts`; `I130` = `deployment/tests/accounting-transfer-evidence-and-coverage-130.test.sh` (baseline v129 real, dueño y runtime separados, SQL crudo como runtime); `S130` = `test/postgres-transfer-evidence.test.ts`; `I131` = `deployment/tests/provenance-and-leg-integrity-131.test.sh` (baseline v130 real, dueño y runtime separados, SQL crudo como runtime); `S131` = `test/postgres-provenance-and-leg-integrity.test.ts`. «estático» = la prueba lee el SQL o el código fuente, no lo ejecuta. Una
celda `—` significa que ese punto de enforcement no existe; una celda
`GAP` que falta y debería existir.

## Matriz

| Invariante | Servicio / handler | Guarda de base | Test que la demuestra |
|---|---|---|---|
| CASH-INV-001 movimiento POSTED inmutable, solo reverso | `cash.service.ts:reverseMovement` | `cash_movement_guard_113`; `CHECK cash_movements_reversal_state_048` | `test/postgres-cash-ledger-immutability.test.ts`; S§5 |
| CASH-INV-002 jornada no abierta no recibe movimientos | `cash.service.ts:addMovement`, `reverseMovement`; `cash-disbursement.service.ts:disburseCash`; `cash-payment-link.service.ts:resolvePaymentCashContext`; `cash-fund-delivery.service.ts:registerDelivery`, `registerReturn` | — (solo la fecha: VAULT-INV-002) | S§6 (reverso sobre `CLOSED`); `test/cash-module.test.ts` «payments resolve session…» (unitario); G§2 (`addMovement` sobre `SUBMITTED`; `CASH_SESSION_CLOSED` vs `LATE_ADJUSTMENT` según política) |
| CASH-INV-003 sin reapertura tras la entrega | `cash.service.ts:reopen` | — | S§6 (`CASH_SESSION_HANDED_OFF`, `CASH_SESSION_REOPEN_INVALID`) |
| CASH-INV-004 fecha de negocio independiente de `created_at` | `cash.repository.ts:operationalDate`; `core/database/connection.ts` (parser 1082) | columnas `operational_date` inmutables en guards 113/118/060/062/061/115 | `test/payment-database-date-contract.test.ts`; `test/postgres-payment-concurrency.test.ts` «una fecha escrita en la petición no llega al pago»; S§1–§12 |
| CASH-INV-005 desembolso CASH ↔ movimiento 1:1 | `cash-disbursement.service.ts:disburseCash`, `reverseCashDisbursement`; `loan-lifecycle.service.ts` | `loan_disbursement_cash_complete_116`; `CHECK cash_movements_disbursement_link_116`, `loan_disbursements_cash_link_116`; `UNIQUE cash_movements_one_per_source_116` | `test/postgres-cash-disbursement.test.ts` («ata las dos filas», «rechaza un desembolso… sin su movimiento», «rechaza una salida… sin origen», «dos desembolsos simultáneos»); S§5 |
| CASH-INV-006 cobro CASH ↔ caja coherente | `cash-payment-link.service.ts`; `payment-registration.service.ts`; `cash.repository.ts:sessionSummary`; `payment-void.service.ts` | `CHECK payments_cash_session_pair_048`, `payments_void_state_consistency`; `UNIQUE idx_payments_tenant_idempotency`; `payments_reject_closed_day_067` | S§4; `test/cash-module.test.ts` «cash repository calculates from confirmed payments…»; `test/postgres-cash-reconciliation.test.ts` |
| CASH-INV-007 esperado calculado por el backend | `sessionSummary`; `custodyAvailableCash` + `officerInventory`; `vaultBalance`; `cash-audits.service.ts:declareAudit` | `cash_session_closure_guard_113`; `cash_audit_guard_061`; `cash_vault_day_guard_115`; `cash_officer_custody_guard_118` | S§6, S§7; `test/postgres-vault-inventory-day.test.ts` «el cierre compara contra lo que calcula el servidor»; `test/postgres-cash-audits.test.ts`; `test/postgres-cash-custody-handoff.test.ts` |
| CASH-INV-008 suma de denominaciones = importe | `assertVaultLinesMatchAmount`, `assertVaultHasDenominations`; comprobaciones en `addMovement`, `submit`, `disburseCash`, entregas, traspasos, `submitCustodyClosure`, `recordCashPaymentDenominations` | `cash_vault_movement_denomination_sum_114` (solo bóveda) | `test/postgres-vault-inventory-day.test.ts` («un desglose que no suma…», «no sale… un billete que no está dentro»); `test/postgres-cash-disbursement.test.ts` «un desglose que no suma el capital»; S§1, §7, §9; G§4 (trigger 114 por SQL) |
| CASH-INV-009 libros de billetes solo inserción/reverso | `cash-denomination.repository.ts`; reversos en `payment-void`, `reverseMovement`, `reverseCashDisbursement`, `reverseTransfer` | `cash_denomination_movement_guard_118`; `cash_officer_denomination_guard_118`; `cash_vault_denomination_guard_114` | S§10 (DELETE por SQL → `P0001`), S§4, S§5, S§9; G§4 (guard 114 por SQL) |
| CASH-INV-010 idempotencia exactamente una vez | `addMovement` (`movementByIdempotencyKey`, `xmax = 0`); `registerDelivery`; `createTransfer`; `recordAccountingEvent`; `disburseCash`; `payment-idempotency.service.ts` | `UNIQUE cash_movements_idempotency_unique_048`, `cash_vault_movements_idempotency_unique_053`, `cash_fund_deliveries_idempotency_unique_054`, `cash_transfers_idempotency_unique_060`, `cash_sessions_idempotency_unique_048`, `cash_officer_custodies_idempotency_unique_053`, `cash_vault_days_idempotency_115`, `cash_audits_idempotency_unique_061`, `accounting_journal_entries_tenant_id_idempotency_key_key`, `idx_payments_tenant_idempotency` | S§3 (reintento concurrente), S§2; `test/postgres-cash-disbursement.test.ts` («repetir la petición…», «el asiento… es idempotente»); `test/postgres-payment-concurrency.test.ts` «la misma clave… un solo pago»; `test/postgres-cash-transfers.test.ts`; `test/postgres-accounting.test.ts` |
| CASH-INV-011 correcciones por reverso, nunca reescritura | `createClosure` (revisiones); `closeDifference`; `reverseMovement` | guards 113 (movimiento, bóveda, entrega, cierre), 062 (expediente, eventos, no delete), 061 (arqueo), 115 (día), 118 (jornada, custodia) | `test/postgres-cash-differences.test.ts`; `test/postgres-cash-audits.test.ts`; `test/postgres-cash-ledger-immutability.test.ts`; S§10; G§1, G§2 (guards 113 de entregas y cierres por SQL) |
| CASH-INV-012 apertura en cero, fondo con origen físico | `openSession`; `addMovement` (`ADDITIONAL_FUND`); `activateSession` | `cash_session_guard_118` (`opening_amount`) | S§11, S§10, S§2 |
| CASH-INV-013 gate del módulo en cada entrada | `cash-guards.ts:assertCashModuleEnabled` en todos los servicios; `cash-module.middleware.ts` | — | S§11 (`fundVault`); G§6 (39 entradas mutables con el módulo apagado); `test/dominican-production.test.ts` (estático) |
| CASH-INV-014 reverso genérico no toca hechos de negocio | `reverseMovement` | `cash_movement_source_reversal_118` | S§5 (servicio y SQL) |
| CASH-INV-015 reverso de desembolso atómico, jornada abierta | `financial-operations.service.ts`; `reverseCashDisbursement` | `CHECK loan_disbursements_reversal_state_valid`; `cash_movements_one_per_source_116`; `cash_movement_source_reversal_118` | `test/postgres-cash-disbursement.test.ts` «el reverso devuelve el efectivo sin tocar la salida original»; S§5; G§3 (`CASH_DISBURSEMENT_REVERSAL_SESSION_CLOSED`) |
| VAULT-INV-001 un solo custodio por unidad de efectivo | `custodyAvailableCash`; `registerDelivery`; `requestTransfer`, `dispatchTransfer`, `receiveTransfer`; `closingBlockers`; `sessionSummary` | `UNIQUE cash_officer_custodies_one_active_officer_053`, `_one_active_vault_053`, `cash_sessions_one_active_register_048`, `_one_active_user_currency_048`, `cash_vault_days_one_open_115`; `FK cash_transfers_custody_fk_118` | S§9, S§2b; `test/postgres-cash-custody-handoff.test.ts`; `test/cash-module.test.ts` «el esperado de caja incluye entregas, devoluciones y transferencias» |
| VAULT-INV-002 día CLOSED no recibe operaciones | `cash-guards.ts:assertBusinessDayOpen`; `cash-vault-day.service.ts:assertVaultDayOpen` | `cash_assert_business_day_open_118` vía `cash_movement_business_day_118`, `cash_fund_delivery_business_day_118`, `cash_vault_movement_business_day_118`; `payments_reject_closed_day_067`, `disbursements_reject_closed_day_067` | S§8 (servicio y `INSERT` SQL); `test/postgres-vault-inventory-day.test.ts` «no se mueve efectivo sin haber contado la apertura»; `test/postgres-financial-reconciliation.test.ts` «una fecha operativa cerrada rechaza operaciones nuevas» |
| VAULT-INV-003 día no cierra con trabajo pendiente | `closingBlockers` → `closeVaultDay` | — | `test/postgres-vault-inventory-day.test.ts` «el cierre se bloquea con una caja abierta y con un traspaso en curso»; S§9, S§12 |
| VAULT-INV-004 día CLOSED terminal y encadenado | `openVaultDay` (arrastre) | `cash_vault_day_guard_115`; `cash_vault_day_count_guard_115`; `CHECK cash_vault_days_closing_state_115`; `UNIQUE cash_vault_days_one_open_115`, `cash_vault_days_unique_115` | `test/postgres-vault-inventory-day.test.ts` («no se abren dos días a la vez», «el día no abre si el cierre anterior no coincide…», «el cierre aceptado de ayer…»); G§4 (guard 115 y conteos por SQL) |
| VAULT-INV-005 libro de bóveda = inventario | `assertVaultLinesMatchAmount`, `assertVaultHasDenominations`, `vaultBalance` | `cash_vault_movement_denomination_sum_114`; `cash_vault_movement_guard_113`; `cash_vault_denomination_guard_114` | `test/postgres-vault-inventory-day.test.ts` («el fondeo mueve saldo e inventario a la vez», «no sale… un billete…»); S§7 |
| VAULT-INV-006 custodia cuadrada contra su libro | `submitCustodyClosure`; `officerInventory`; `assertOfficerHasDenominations` | `cash_officer_custody_guard_118`; `cash_officer_denomination_guard_118`; `UNIQUE cash_officer_denomination_unique_118` | S§7, S§9, S§10 |
| VAULT-INV-007 entregas con doble confirmación; descuadre = expediente | `confirmDelivery` | `cash_fund_delivery_guard_113`; `CHECK cash_fund_deliveries_state_054`, `_direction_matches_type_054` | S§2, S§6; `test/postgres-cash-vault-custody.test.ts`; `test/postgres-cash-custody-handoff.test.ts`; G§1 (expediente `HANDOFF`, guard 113 por SQL) |
| VAULT-INV-008 traspaso no entrega antes de contar | `cash-transfers.service.ts` | `cash_transfer_guard_060`; `cash_transfer_no_cashier_to_cashier_060`; `UNIQUE cash_transfers_one_reversal_060` | `test/postgres-cash-transfers.test.ts`; S§9 |
| VAULT-INV-009 disponible bajo bloqueo, una sola gana | `activeCustodyForOfficerForUpdate` en `registerDelivery`, `requestTransfer`, `dispatchTransfer` | bloqueo de fila | S§2b (tres conexiones reales) |
| VAULT-INV-010 custodia CLOSED terminal; reapertura con fecha viva | `cash-vault.service.ts:reopenCustody` (`CASH_CUSTODY_REOPEN_INVALID`; `assertVaultDayOpen`, `assertBusinessDayOpen`) | `cash_officer_custody_status_guard_119` (`CASH_CUSTODY_ALREADY_CLOSED`) | S§7b (servicio; `UPDATE` SQL a `REOPENED` y a `OPEN` → `P0001`; bóveda y libro del oficial intactos); S§13 (`CASH_OPERATIONAL_DAY_CLOSED`; reapertura válida desde `SUBMITTED`). GAP: `CASH_VAULT_DAY_NOT_OPEN` en esta entrada |
| VAULT-INV-011 separación de funciones | códigos `*_SELF_*_DENIED` en sesiones, custodias, traspasos, arqueos, expedientes | `CHECK cash_transfers_approval_shape_060`, `cash_audits_separation_of_duties_061`, `cash_difference_reviewer_not_responsible_062` | `test/postgres-cash-transfers.test.ts`; `test/postgres-cash-audits.test.ts`; `test/cash-module.test.ts` |
| ACC-INV-001 asiento POSTED inmutable, solo reverso | `reverseAccountingEvent` | `accounting_entry_guard_063`; `accounting_entry_no_delete_063`; `accounting_line_no_update_063`, `_no_delete_063`; `accounting_entry_reversal_guard_120`; `CHECK accounting_entry_reversal_shape_120` | `test/postgres-accounting.test.ts`; A§1, A§6; S§4, S§5 |
| ACC-INV-002 método → medio de cobro y tipo contable | `paymentOperationType`, `paymentControlRole`, `disbursementOperationType` | `CHECK accounting_entry_operation_valid_118`, `accounting_role_code_valid_120`, `accounting_event_control_role_valid_120` | A§1, A§2, A§4; S§4, S§5; `test/accounting-module.test.ts` |
| ACC-INV-003 sin cuenta → UNMAPPED entero, sin asiento parcial | `recordAccountingEvent`, `recordAllocatedAccountingEvent`, `retryAccountingEvent`; `resolveUnmapped` | `UNIQUE accounting_unmapped_operation_…_key`; `accounting_role_one_active_120`; `CHECK accounting_event_shape_120` | A§2; S§4; `test/postgres-cash-disbursement.test.ts`; `test/postgres-accounting.test.ts` |
| ACC-INV-004 multilínea balanceada, cuentas activas, período abierto | `recordAccountingEvent`, `recordAllocatedAccountingEvent`, `periodForDate` | `accounting_entry_balanced_120` (líneas y asiento); `accounting_line_guard_120`; `accounting_entry_period_open_063` | A§1, A§6; `test/postgres-accounting.test.ts` (`NOT_BALANCED`, `PERIOD_CLOSED`); G§5 (`REQUIRES_LINES`) |
| ACC-INV-005 contabilidad idempotente por hecho | `upsertEvent`, `settled`; `insertEntry` `ON CONFLICT` | `UNIQUE` de clave en eventos y asientos; `accounting_entry_one_per_event_120`, `accounting_event_one_entry_120`, `_one_reversal_120` | A§3, A§6; `test/postgres-accounting.test.ts`; `test/postgres-cash-disbursement.test.ts`; S§3 |
| ACC-INV-006 sobrante/faltante según custodia | `custodyKindForOrigin`; `closeDifference`; `cash-audits.service.ts` | `CHECK cash_difference_custody_kind_118`, `cash_difference_origin_kind_valid_118`, `cash_reconciliation_origin_valid_118`; `trigger cash_difference_custody_kind_118` | S§6 (bóveda intacta, 1105 → 0,00), S§12, S§9 |
| ACC-INV-007 físico y contable comparten origen | convención `source_type`/`source_id` en cada `recordAccountingEvent`; `disburseCash`; `closeDifference` | `source_type`/`source_id` `NOT NULL` e inmutables (`accounting_entry_guard_063`); `cash_movements_one_per_source_116` | S§1–§12 (`journal(sourceType, sourceId)`); `test/accounting-module.test.ts` |
| ACC-INV-008 CLOSED implica compensatorio | `closeDifference` (`CASH_DIFFERENCE_COMPENSATION_REQUIRED`) | — | S§6 |
| ACC-INV-009 todo POSTING nace de un hecho durable con estado | `accounting-ledger.service.ts` (`upsertEvent`, `markEvent*`) | `CHECK accounting_entry_event_required_120`, `accounting_event_shape_120`; `accounting_event_guard_120`; `accounting_component_guard_120` | A§1, A§2, A§6; `algocredito_verify_120` |
| ACC-INV-010 cobro asentado por reparto real | `payment-registration.service.ts`; `recordAllocatedAccountingEvent` | `accounting_event_components`; `accounting_entry_balanced_120` | A§1 (100/8/2), A§2, A§4 |
| ACC-INV-011 cuentas controladas y origen formal | — (no existe journal manual) | `CHECK accounting_entry_source_valid_120`, `accounting_event_source_valid_120`; `accounting_line_guard_120` | A§6 |
| ACC-INV-012 plan de cuentas sin reinterpretar historia | `updateAccount`, `saveMapping`, `saveAccountRole`; `resolveMapping`, `resolveRole` | `accounting_account_guard_120`; `accounting_mapping_account_guard_120`, `accounting_role_account_guard_120`; `accounting_line_guard_120` | A§5 |
| ACC-INV-013 hecho de negocio ↔ evento (cobertura, sin huérfanos) | `accounting.repository.ts:accountingCoverage`; cada módulo llama al motor en su transacción | `CHECK accounting_event_status_valid_121`, `_shape_121`; `accounting_event_guard_121`; `algocredito_verify_121` | C§1–C§7 (cobertura vacía tras cada flujo; huérfano detectado); B |
| ACC-INV-014 workout sin dinero, solo cambio neto de cartera | `workouts.service.ts:postWorkoutApply`; `financial-operations.service.ts` (`WORKOUT_INTERNAL`); `reports.repository.ts` | `CHECK loan_disbursements_origin_*_121`, `_method_valid_121`; `accounting_line_guard_121` | C§2 (NO_GL_EFFECT, +2,000, −12,000, sin caja, sin reverso, replay); B |
| ACC-INV-015 interés, mora y cargos solo al cobro, una vez | `payment-registration.service.ts`; `late-fee-waiver.service.ts` (sin motor); `amortization.service.ts` | `accounting_line_guard_121` | C§1 (4100 = interés cobrado; 0 tras anular), C§4 (mora y condonación), C§5 (cargo) |
| ACC-INV-016 nómina: aprobar devenga, anular reversa | `payroll.service.ts:recordPayrollAccrual`, `postPayrollCancellation` | `CHECK accounting_component_valid_121`, `accounting_role_code_valid_121` | C§6; B |
| ACC-INV-017 hecho anulado antes de asentar → CANCELED | `accounting-ledger.service.ts:reverseAccountingEvent`; `accounting.service.ts:resolveUnmapped` | `accounting_event_guard_121`; `CHECK accounting_unmapped_status_valid_121` | C§3 |
| ACC-INV-018 cartera subledger = cuenta del rol, sin ajuste | `accounting.repository.ts:loanReconciliation`; `accounting.service.ts:loanReconciliation` | — (lectura) | C§1, C§2, C§3, C§5 (cuadra tras cada hecho; descuadre explicado mientras hay UNMAPPED) |
| ACC-INV-019 período: flujo formal con actor, motivo y rastro; CLOSED nunca vuelve a OPEN | `accounting.service.ts:closePeriod`, `reopenPeriod`; `repository.closePeriodInDatabase`, `reopenPeriodInDatabase` | `accounting_period_close_124`, `accounting_period_reopen_124`, `accounting_period_transition_124` (interna); `accounting_period_guard_124`; `accounting_period_transition_guard_124`; `CHECK _status_valid_122`, `_shape_122` | P§2; F§4; B124 |
| ACC-INV-020 cierre con preflight; bloqueadores del backend (toda la empresa) | `accounting.service.ts:periodPreflight`, `closePeriod`; `repository.periodBlockers` | `accounting_period_blockers_124`, `accounting_period_close_124` (recalcula con la fila bloqueada) | P§1 (caja, día de bóveda), P§2 (UNMAPPED, huérfano, cartera, válido, auditoría); F§1 (bloqueador en otra sucursal); B124 |
| ACC-INV-021 sin asientos en CLOSED/CLOSING; reverso sin reabrir | `reverseAccountingEvent`; `error.middleware.ts` | `accounting_entry_insert_guard_124`; `accounting_event_insert_guard_124` | P§2; F§6 |
| ACC-INV-022 reporte/balance/mayor desde asientos válidos, reverso explícito | `repository.report`, `trialBalance`, `generalLedger` | — | P§1, P§2 |
| ACC-INV-023 sucursal por línea | `accounting-ledger.service.ts`, `payment-registration.service.ts` | `accounting_journal_lines.branch_id NOT NULL`, `accounting_line_branch_fk_122` | P§1 |
| ACC-INV-024 caja conciliada por roles técnicos | `repository.cashReconciliation` | `accounting_role_code_valid_122` | P§1, P§3 |
| ACC-INV-025 roles bloqueados y cargos no soportados fallan cerrados | `saveAccountRole`; `products.schemas.ts`; `assertSupportedCharges` | — | C§6, P§3 |
| ACC-INV-026 workout: capital ≤ vivo + capitalizable | `workouts.service.ts:postLoanWorkout` | — | C§2 |
| ACC-INV-027 cierre tenant-wide, no la sucursal del solicitante | `accounting.service.ts:withAccountingControl`, `periodPreflight`, `closePeriod` | `accounting_period_blockers_124` (SECURITY DEFINER, alcance suspendido) | F§1 |
| ACC-INV-028 estado del período solo por el flujo formal; sin testigo falsificable | `repository.closePeriodInDatabase`, `reopenPeriodInDatabase` | `accounting_period_guard_124`, `accounting_period_transition_guard_124`, `accounting_stack_includes_124`; `migrate.sh` (REVOKE) | F§4 (testigo manual, función directa, `pg_temp`, rastro falso); B124 (runtime sin privilegios de dueño) |
| ACC-INV-029 origen real de todo hecho y asiento, también frente a `pg_temp` | `recordAccountingEvent`, `postEvent` | `accounting_source_exists_124` y guardas `_124` con `search_path` propio y tablas `public.*` (127) | F§5; S127§1; I127 (el runtime crea `pg_temp.payments` y la comprobación sigue en falso) |
| ACC-INV-035 un hecho de negocio, un hecho contable vivo | idempotencia `<operación>:<origen>:<id>` | `accounting_event_one_live_per_source_127`, `accounting_event_one_reclassification_per_source_127`, `accounting_event_insert_guard_124` (`ACCOUNTING_EVENT_OPERATION_NOT_ALLOWED`); la 127 aborta si ya hay duplicados | S127§2–§3; I127 (segundo hecho con otra `idempotency_key` rechazado; un hecho, un asiento, balanza y mayor limpios) |
| ACC-INV-036 el efectivo despachado y no recibido es tránsito, no descuadre (tramos contra el estado del traspaso desde la 129) | `dispatchTransfer`, `receiveTransfer`, `reverseTransfer` | `accounting_event_leg_128`, `accounting_event_one_live_per_source_128`; bloqueador `CASH_IN_TRANSIT_MISMATCH`; verify 128 | S128§4–§7 (despacho, recepción, reintento, traspaso perdido); I128 (traspaso en camino al migrar); I129 (recepción sin despacho, despacho antes de tiempo, otro tipo de operación, cupo liberado al cancelar, segundos rechazados); S129§1–§4 (circuito real, dos despachos y dos recepciones simultáneos, rechazo devuelto); I130 (el faltante de 4,000 no se disfraza de tránsito: sin salida física no hay despacho contable; importe, sentido, bóveda, empresa y reutilización rechazados; flujo real una sola vez y tránsito a cero); S130 (evidencia real del despacho por servicios y SQL directo); I131 (procedencia inmutable, evidencia que no se anula bajo un despacho vivo, tramos exigidos uno a uno, dos traspasos con errores opuestos reportados por separado, vínculo hecho↔asiento al COMMIT); S131 (circuito real y SQL crudo sobre las mismas invariantes) |
| ACC-INV-037 el efectivo de cobros sin jornada se reconoce por su trámite | `getLegacyCashPending`, `postLegacyCashRegularization` | `cash_legacy_regularizations` (RLS forzada, inmutable), rol `LEGACY_CASH_OPENING`, bloqueador `PENDING_LEGACY_CASH`; verify 128 | S128§1–§3, §8 (detección, idempotencia, descuadre real posterior, RLS); I128 (upgrade productivo, fail-closed y trámite); I129 (el ataque de la auditoría: bóveda 36,000 contra 40,000 en el mayor, regularización inventada rechazada por PostgreSQL); S129§5 (dos reconocimientos simultáneos); I130 (el reconocimiento sin su hecho contable reclama el cierre; con el hecho sin asentar sigue reclamándolo; asentado, cobertura limpia) |
| ACC-INV-029 todo hecho y asiento prueban su hecho de negocio; huérfano bloquea | `accountingCoverage`; `periodBlockers` | `accounting_event_insert_guard_124`, `accounting_entry_insert_guard_124`, `accounting_component_insert_guard_124`; `accounting_source_exists_124`; verify 124 | F§5; B124 |
| ACC-INV-030 traslado de préstamo = hecho contable por sucursal | `branches.service.ts:recordLoanBranchTransfer` | `accounting_line_guard_124`; vocabulario `_124`; relleno 124 §8b | F§2; B124 |
| ACC-INV-031 diferencia del oficial compensa su libro | `cash-differences.service.ts:closeDifference` (OFFICER); `cash-vault.service.ts:submitCustodyClosure` | `cash_officer_denomination_source_124`, `cash_difference_custody_fk_124` | F§3 (sobrante y faltante) |
| ACC-INV-032 cobros pre-120 reclasificados formalmente | — | relleno 124 §8a; verify 124 | B124 (110 = 100 + 8 + 2 → 10) |
| ACC-INV-033 hecho nuevo toma la fila de su período; no entra en cerrado ni UNMAPPED | — | `accounting_event_insert_guard_124`, `accounting_period_for_date_124` | F§6 (dos conexiones) |
| ACC-INV-034 asiento POSTED inmutable en momento/hecho/enlaces; fecha en su período; configuración solo se retira | `accounting-ledger.service.ts` (reverso nace enlazado); `repository.markReversed`, `saveAccountRole`, `saveMapping` | `accounting_entry_update_guard_124`, `accounting_entry_insert_guard_124`, `accounting_entry_mark_reversed_124`, `accounting_configuration_guard_124` | F§7 |
| ACC-INV-022 (124) cifras del período estables ante reversos posteriores | `repository.report` (`activityInPeriod`, `reversalsInPeriod`, `subsequentReversals`, `currentNetEffect`) | — | F§8 |
| Nómina: CLOSED ≠ pagada (bloqueo documentado) | `payroll-transitions.ts` | — | F§9 |
| RLS-INV-002 migración/verify ven datos sin BYPASSRLS (tengan o no usuarios las empresas) | — | `algocredito_upgrade_121` §0/§7; `algocredito_verify_120` (datos por empresa, 124), `_121` §5–§6, `_122`, `_124` | C§8; B; B124 (verify falla con defecto en empresa sin usuarios) |
| CASH-INV-016 efectivo solo con jornada (módulo activo) | `cash-payment-link.service.ts:resolvePaymentCashContext` | — | A§4 |
| RLS-INV-001 RLS forzada en todo el dominio | — | políticas por `tenant_id` con `FORCE` en 45 tablas `cash_*`/`accounting_*`; `algocredito_verify_118` | `test/postgres-rls-coverage.test.ts`; `test/postgres-vault-inventory-day.test.ts` «la bóveda de otra empresa…»; `test/postgres-cash-reconciliation.test.ts`; `test/postgres-financial-integrity.test.ts` |

## Pruebas de infraestructura que sostienen la matriz

| Prueba | Qué garantiza |
|---|---|
| `deployment/tests/migration-matrix.test.sh` | Historial completo de migraciones ≡ baseline v131, por los dos linajes (`install.sql` + upgrades; `full.sql` + upgrades). |
| `deployment/tests/verify-readonly.test.sh` | Todos los `algocredito_verify_*.sql` son de solo lectura; `verify_118` comprueba tipos contables, mapeos, los nueve disparadores 118 activos, RLS forzada del libro del oficial, columnas nuevas y ausencia de datos contradictorios. |
| `test/migration-integrity.test.ts` | Cada migración es reejecutable, registra su versión, y el migrador verifica la huella (`checksum`) del archivo aplicado y los huecos de versión, no solo el máximo. |
| `test/architecture.test.ts` | Capas ruta/controlador/servicio/repositorio por dominio, sin SQL en rutas ni controladores; `test/accounting-module.test.ts` comprueba que el motor contable está desacoplado de Caja y que cada operación financiera lo invoca desde su propio módulo. |
| `deployment/tests/accounting-backfill-121.test.sh` | Sobre un clúster temporal con el baseline v120 y datos anteriores (workouts aplicados, nómina aprobada, desembolso interno, asiento con líneas sin sucursal), aplica 121 y 122 en orden como `migrate.sh`: hechos completados, desembolso interno marcado, líneas con sucursal, rol técnico de bóveda sembrado, RLS forzada, re-ejecución sin duplicados y verifies 121/122 en solo lectura. |
| `deployment/tests/accounting-backfill-124.test.sh` | Sobre un clúster temporal con el baseline v123, dueño del esquema y rol runtime separados (como install.sh): un cobro asentado entero contra la cartera (forma pre-120), un traslado de préstamo sin hecho y una empresa sin usuarios con un período cerrado sin rastro; aplica 124 en orden: reclasificación 10 (8 + 2) sin tocar el original, traslado 900 por sucursal, cierre formal con rastro; el runtime no fija estados, testigos, rastro ni orígenes falsos, ni edita asientos o configuración (incluida la suplantación desde `pg_temp`); verify 124 falla con la empresa defectuosa y pasa corregida; 120–124 en solo lectura; re-ejecución sin duplicados; RLS forzada. |
| `deployment/tests/accounting-source-integrity-127.test.sh` | Sobre un clúster temporal con el baseline v126, dueño del esquema y rol runtime separados: con un cobro que ya tiene dos hechos contables la 127 **aborta** y deja la base intacta; resuelto el duplicado a mano, aplica. Después, como runtime: `pg_temp.payments` con una fila inventada no hace existir el origen (ni para el hecho ni para el asiento), y un segundo hecho sobre el cobro real con otra `idempotency_key` —o una reclasificación inventada— se rechaza. Queda un hecho y un asiento por hecho de negocio, la balanza cuadra, el mayor no tiene resultados que nadie explique y el período cierra con su rastro; verificaciones 120–127 en solo lectura, reaplicación idempotente y RLS forzada. |
| `deployment/tests/accounting-legacy-and-transit-128.test.sh` | Sobre un clúster temporal con el baseline v127, dueño del esquema y rol runtime separados: una empresa que viene de antes, con cobros en efectivo sin jornada y un traspaso ya despachado y no recibido. Al migrar, el traspaso en camino recibe su tramo de despacho (`Dr 1110 / Cr 1100`) y deja de bloquear; el efectivo sin jornada se detecta como histórico e impide cerrar hasta que el trámite lo reconoce (`Dr 1195 / Cr 1105`), sin tocar el asiento original ni reconocer resultado. Después: no queda pendiente, el expediente no se edita ni se borra, verificaciones 120–128 en solo lectura, reaplicación idempotente y RLS forzada. |
| `test/helpers/cash-fixture.ts` | Siembra el plan de cuentas y los mapeos como el alta real (`seedDefaultAccounting`) y activa el módulo: ningún PASS contable se apoya en `UNMAPPED` salvo la tarjeta. |

## Gaps de la matriz (a fecha de congelación)

1. ~~VAULT-INV-010~~: cerrado por ADR-007 y migración 119 (S§7b, S§13).
   Queda sin prueba ejecutada la rama `CASH_VAULT_DAY_NOT_OPEN` de
   `reopenCustody`.
2. ~~CASH-INV-002~~: cerrado por G§2.
3. ~~CASH-INV-013~~: cerrado por G§6. Al recorrer las entradas se encontró
   que `reverseMovement` no llamaba a la guarda del módulo (solo lo cubría el
   router HTTP); se añadió la llamada, idéntica a la de las demás funciones.
4. ~~CASH-INV-015~~: cerrado por G§3.
5. ~~VAULT-INV-007~~: cerrado por G§1.
6. ~~Disparadores 113/114/115~~: cerrado por G§1, G§2 y G§4.
7. ~~ACC-INV-004~~: cerrado por G§5.

Sin guarda de base, por diseño y documentado como PARCIAL: CASH-INV-002
(estado de la jornada), VAULT-INV-003 (trabajo pendiente al cerrar el día),
ACC-INV-008 (compensatorio al cerrar un expediente). Cerrar cualquiera sigue
*Change Control* (`README.md`): migración nueva con su verify y prueba por SQL.


## Evidencia adicional P0-2 — schema 145

| Protección | Implementación reutilizada/mejorada | Ejecución real |
|---|---|---|
| Dinero y método histórico | cash.repository:sessionSummary/dailySummary | postgres-cash-p0: método desactivado, diferencias y ambos tipos de void |
| Replay con términos idénticos | cash.service:openSession/addMovement/submit; cash-transfers.service:requestTransfer | postgres-cash-p0: conflictos, concurrent submit, apertura y replay después del cierre |
| Reverso físico seguro | cash.service:reverseMovement, inventario por denominación | postgres-cash-p0: billete gastado rechaza reverso íntegramente |
| Scope/seguridad | cash-transfers.service:getTransfer, cashRouter/RBAC, RLS/FKs existentes | postgres-cash-p0: IDOR, cross-tenant/FK y 18 acciones HTTP denegadas |

Runner completo: 447/447 PASS, cero skips; P0-1 dirigido: 21/21 PASS.
La matriz histórica anterior no cambia. Evidencia detallada y límites en
[CASH_P0_2_AUDIT](CASH_P0_2_AUDIT.md).

## Evidencia P0-4.1 — mismo core y schema145

`postgres-financial-e2e.test.ts` conserva F04-03 habilitado y añade casos
de owner recibido/cambio, assignment/retiro, pago/depósito y legado nominal.
Se ejecutan productores y reconciliación reales, no mocks: sesiones,
allocations/receipt, libro físico, cash control, preflight/cierre, reversos
y autorización siguen sus contratos existentes. Detalle A–M y resultados
actualizados en [auditoría canónica P0-4](../FINANCIAL_CORE_P0_4_AUDIT.md#v-cierre-f04-03--p0-41).
