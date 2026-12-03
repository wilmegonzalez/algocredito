# R4.1-B · Inventario de omisiones de backend

La corrida ampliada de R4.2-A.3 sobre las fuentes del candidato 227 informó
1.285 aprobaciones, 1 fallo de socket Unix y 282 casos omitidos. Esta lista
reproduce los 282 títulos y ubica su fuente en `backend/test/`. Ninguna de
estas omisiones se contabiliza como aprobada. Las condiciones de PostgreSQL
se revisaron contra los archivos fuente. Una vez ejecutadas las raíces,
deben registrarse también sus subcasos y toda omisión nueva.

| N.º | Caso omitido | Archivo | Motivo o condición de ejecución | Tratamiento |
| --- | --- | --- | --- | --- |
| 1 | PostgreSQL 224 enforces independent approval, tenant isolation and immutable proposals | `external-interest-preparation.test.ts` | PostgreSQL desechable, `EXTERNAL_INTEREST_224_TEST=1` | Obligatoria; compuerta PostgreSQL 227 |
| 2 | notification taps are backend-authorized before native deep linking | `mobile-push-timeline.test.ts` | El cliente móvil no está en esta copia; no hay código Dart que revisar. | Fuera de certificación Web/Admin; requiere el repositorio móvil |
| 3 | configuración: diagnóstico fiscal por campo y recuperación de identidad guardada | `postgres-account-configuration-presentation.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 4 | PostgreSQL174/181: a savings request under review is read-only until AlgoCrédito asks for changes | `postgres-account-enablement-review.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 5 | PostgreSQL174: owner declarations, immutable evidence, admission and existing-funds returns | `postgres-account-enablement.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 6 | PostgreSQL176: institución operadora representada, revisión independiente y habilitación | `postgres-account-institution-links.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 7 | PostgreSQL: correcciones de la auditoría contable (124) | `postgres-accounting-audit-fixes.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 8 | PostgreSQL: R-02 autorización contable | `postgres-accounting-authorization.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 9 | PostgreSQL: plan de cuentas jerárquico y configuración contable | `postgres-accounting-chart.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 10 | PostgreSQL: API del plan de cuentas con permisos separados | `postgres-accounting-chart.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 11 | PostgreSQL: cierre de período, conciliaciones y reporting (122) | `postgres-accounting-close.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 12 | PostgreSQL: C-12 privacidad de los cierres contables | `postgres-accounting-closing-privacy.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 13 | PostgreSQL: núcleo contable por reparto, hechos durables y guardas | `postgres-accounting-core.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 14 | PostgreSQL: cobertura contable de los hechos de negocio (121) | `postgres-accounting-coverage.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 15 | PostgreSQL: exportación contable CSV sin fórmulas ejecutables | `postgres-accounting-export-csv.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 16 | PostgreSQL: diario general, asientos manuales y períodos (139) | `postgres-accounting-journal.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 17 | PostgreSQL: reverso de asiento manual con dos personas | `postgres-accounting-manual-reversal-sod.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 18 | PostgreSQL: P0-3 idempotencia semántica y libros por moneda | `postgres-accounting-p0.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 19 | PostgreSQL 136: los asientos comparten el período y el cierre los espera | `postgres-accounting-period-lock.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 20 | PostgreSQL: el origen de un hecho contable no se fabrica (127) | `postgres-accounting-source-integrity.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 21 | PostgreSQL: cierre anual, adopción, conciliación y retención (144) | `postgres-accounting-year-close-adoption.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 22 | PostgreSQL: la integración contable postea, previene duplicados, reversa y respeta períodos | `postgres-accounting.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 23 | 3C: MOV contention microbenchmark (not monetary throughput) | `postgres-accounts-mov-contention.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 24 | PostgreSQL: Agenda crea, reprograma, completa y aísla tareas | `postgres-agenda.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 25 | el cerrojo es exclusivo entre sesiones de la misma empresa | `postgres-aging-buckets-race.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 26 | empresas distintas no se estorban entre sí | `postgres-aging-buckets-race.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 27 | con el cerrojo, la misma carrera no choca | `postgres-aging-buckets-race.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 28 | catálogo AlgoBack: TTL, refresh, last-known-good, contratación y entitlement | `postgres-algoback-catalog-refresh.test.ts` | PostgreSQL desechable | Obligatoria para backend completo; contrato sintético de Billing |
| 29 | AlgoBack P1: catálogo, entitlement, RLS y límite concurrente real | `postgres-algoback-catalog.test.ts` | PostgreSQL desechable | Obligatoria para backend completo; contrato sintético de Billing |
| 30 | AlgoBack P2: onboarding, lifecycle, mirror y RLS reales | `postgres-algoback-lifecycle.test.ts` | PostgreSQL desechable | Obligatoria para backend completo; contrato sintético de Billing |
| 31 | AlgoBack P0: PostgreSQL real, runtime sin BYPASSRLS y dos tenants | `postgres-algoback.test.ts` | PostgreSQL desechable | Obligatoria para backend completo; contrato sintético de Billing |
| 32 | PostgreSQL: ejecución separa capital, interés, cargos, mora y reversos | `postgres-amortization-view.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 33 | PostgreSQL: conserva cronograma original y filtra sin mezclar moneda | `postgres-amortization-view.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 34 | PostgreSQL: el identificador de otro tenant no atraviesa RLS ni filtro | `postgres-amortization-view.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 35 | PostgreSQL: auditoría de cambios de roles y permisos | `postgres-audit-privilege-changes.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 36 | PostgreSQL: retención y alcance de la bitácora de auditoría | `postgres-audit-retention-scope.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 37 | PostgreSQL: las secciones de auditoría recortan la consulta, no solo la pantalla | `postgres-audit-sections.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 38 | PostgreSQL authentication lifecycle preserves primary session across factor/challenge failures | `postgres-auth-lifecycle.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 39 | PostgreSQL: políticas de autorización — reportes de clientes y nómina | `postgres-authorization-policy.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 40 | card deletion boundary: scheduled cancellation and current remote contract | `postgres-billing-card-deletion-guard.test.ts` | PostgreSQL desechable | Obligatoria para backend completo; contrato sintético de Billing |
| 41 | billing history read projection: bounded pages, filters, incomplete cache and RLS | `postgres-billing-history-read.test.ts` | PostgreSQL desechable | Obligatoria para backend completo; contrato sintético de Billing |
| 42 | paid signup: durable initial charge, remote reconciliation and access gate | `postgres-billing-initial-charge.test.ts` | PostgreSQL desechable | Obligatoria para backend completo; contrato sintético de Billing |
| 43 | billing matrix: #21 failures, TOCTOU and uncertain #2 never grant a subscription | `postgres-billing-matrix.test.ts` | PostgreSQL desechable | Obligatoria para backend completo; contrato sintético de Billing |
| 44 | billing recovery: historical authorization, unknown cancellation and card capabilities | `postgres-billing-recovery.test.ts` | PostgreSQL desechable | Obligatoria para backend completo; contrato sintético de Billing |
| 45 | terminal unpaid contract: current official evidence permits repurchase without inventing a cancellation receipt | `postgres-billing-terminal-recovery.test.ts` | PostgreSQL desechable | Obligatoria para backend completo; contrato sintético de Billing |
| 46 | updated API W: atomic signup, current generations and independent cards | `postgres-billing-updated-contract.test.ts` | PostgreSQL desechable | Obligatoria para backend completo; contrato sintético de Billing |
| 47 | PostgreSQL: sucursales, backfill, alcance y aislamiento | `postgres-branches.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 48 | PostgreSQL: KYB del cliente empresa y Cumplimiento (K3) | `postgres-business-client-kyb.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 49 | PostgreSQL: estructura societaria y beneficiarios finales (K2) | `postgres-business-client-structure.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 50 | PostgreSQL: clientes empresa (K1) | `postgres-business-clients.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 51 | PostgreSQL: fundamentos del financiamiento empresarial (K4-A) | `postgres-business-lending-foundations.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 52 | PostgreSQL: puertas del financiamiento empresarial (K4-B) | `postgres-business-lending-gates.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 53 | PostgreSQL: la elegibilidad para recibir cartera depende del perfil operativo, no del rol | `postgres-business-officers.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 54 | PostgreSQL: Usuarios sincroniza Oficial de negocios y no deja elegibilidad huérfana | `postgres-business-officers.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 55 | PostgreSQL: retiro bloqueado con cartera viva, transferencia total, parcial y por sucursal | `postgres-business-officers.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 56 | PostgreSQL: dos transferencias simultáneas no se pisan la cartera | `postgres-business-officers.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 57 | PostgreSQL 211: operaciones de ahorro de empresas (K5-B) | `postgres-business-savings-operations.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 58 | K5-A: esquema 210, preparación, segregación, poderes, RLS y guardas existentes | `postgres-business-savings.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 59 | PostgreSQL: cierres de Caja bloqueados por arqueos activos | `postgres-cash-audit-closure-guard.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 60 | PostgreSQL: arqueos, diferencias e historial de caja | `postgres-cash-audit-history.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 61 | PostgreSQL: arqueos sorpresa con bloqueo, conteo inmutable y diferencias enrutadas | `postgres-cash-audits.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 62 | PostgreSQL: cajero y oficial de caja, sucursal propia, secuencias y aislamiento | `postgres-cash-cashiers.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 63 | PostgreSQL: huecos del contrato de Caja cerrados por ejecución | `postgres-cash-contract-gaps.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 64 | PostgreSQL: entregas y devoluciones mueven el esperado de la jornada | `postgres-cash-custody-handoff.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 65 | PostgreSQL: sobrantes y faltantes se resuelven por expediente, nunca editando movimientos | `postgres-cash-differences.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 66 | PostgreSQL: desembolso en efectivo, saldo, reintento y concurrencia | `postgres-cash-disbursement.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 67 | PostgreSQL: nadie registra efectivo en la caja de otra persona | `postgres-cash-foreign-drawer.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 68 | PostgreSQL 158: identidad de cajeros y series CJ/EG de la empresa | `postgres-cash-global-sequences.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 69 | PostgreSQL159: source cash identifiers are sealed | `postgres-cash-identifier-guards.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 70 | PostgreSQL: el libro de efectivo no admite reescritura ni borrado | `postgres-cash-ledger-immutability.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 71 | PostgreSQL: tramos del traspaso y saldo histórico bajo concurrencia (129) | `postgres-cash-leg-guards.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 72 | PostgreSQL: límites operativos de caja, excepciones autorizadas y prohibición de autoaprobación | `postgres-cash-limits.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 73 | PostgreSQL: dos operaciones concurrentes nunca reutilizan la misma excepción de límite | `postgres-cash-limits.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 74 | PostgreSQL: REP-06 — neto histórico de movimientos de caja | `postgres-cash-movements-report.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 75 | PostgreSQL: tipo operativo separado de rol/permisos, oficial de caja, secuencias de ingreso/egreso y exclusión mutua | `postgres-cash-operational-type.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 76 | PostgreSQL: un cajero con efectivo en su caja o sin cuadrar no puede salir del perfil operativo | `postgres-cash-operational-type.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 77 | PostgreSQL P0-2: cobros, caja y sus fronteras reales | `postgres-cash-p0.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 78 | PostgreSQL: cajeros, cobradores y gestores cobran según su alcance con el rol de ejecución | `postgres-cash-portfolio-runtime.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 79 | PostgreSQL: caja, conciliación, idempotencia y aislamiento | `postgres-cash-reconciliation.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 80 | PostgreSQL: el responsable no ajusta formalmente su propia gaveta | `postgres-cash-self-adjustment.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 81 | PostgreSQL: Caja por los servicios, con contabilidad real | `postgres-cash-services.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 82 | PostgreSQL: transferencias de efectivo con doble control, estados y reverso | `postgres-cash-transfers.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 83 | PostgreSQL: efectivo en tránsito y efectivo histórico (128) | `postgres-cash-transit-and-legacy.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 84 | PostgreSQL: bóveda, custodia del oficial, entregas y denominaciones | `postgres-cash-vault-custody.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 85 | PostgreSQL 186: correos al cliente desde operaciones reales de ahorro | `postgres-client-communications-accounts.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 86 | PostgreSQL 186: comunicaciones por correo a clientes y socios | `postgres-client-communications.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 87 | PostgreSQL: nombre visible de cliente equivalente al anterior | `postgres-client-display-name.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 88 | Sueldo del perfil, alcance, versiones y evaluación histórica en PostgreSQL | `postgres-client-income.test.ts` | PostgreSQL desechable, `LOCAL_UI_CLIENT_INCOME=1` | Obligatoria; compuerta PostgreSQL 227 |
| 89 | PostgreSQL real enforces rejected client lifecycle and tenant isolation | `postgres-client-lifecycle.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 90 | PostgreSQL: REP-09 — clientes sin préstamos sin moneda inventada | `postgres-client-report-currency.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 91 | el directorio filtra por estado de aprobación en la base | `postgres-clients-approval-filter.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 92 | 219: approval, shared coverage, lien priority, denomination, expiry and RLS | `postgres-collateral-coverage.test.ts` | PostgreSQL desechable, `COLLATERAL_COVERAGE_TEST=1` | Obligatoria; compuerta PostgreSQL 227 |
| 93 | PostgreSQL: gestiones y promesas heredan la sucursal del préstamo | `postgres-collection-branch-scope.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 94 | PostgreSQL: metas cuentan confirmados, reversos y asignación histórica sin cruzar tenants | `postgres-collection-goals.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 95 | PostgreSQL: cobranza reparte lo vencido con la misma cascada que el cobro cuando hay cargos | `postgres-collections-charges-waterfall.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 96 | collections operations: financial authorities, negative scope, promises, exports and history | `postgres-collections-operations-audit.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 97 | la búsqueda de cobranza se resuelve en la base | `postgres-collections-search.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 98 | PostgreSQL: REP-07 — vencido por cobrador y moneda | `postgres-collector-report.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 99 | PostgreSQL: Compliance C1 — gobierno, barrera confidencial y conservación | `postgres-compliance-foundation.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 100 | C5: flujo confidencial sobre PostgreSQL real con rol runtime | `postgres-compliance-investigations.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 101 | PostgreSQL C4: gobernanza, cálculo auditable y recuperación por lotes | `postgres-compliance-monitoring.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 102 | C7 sobre PostgreSQL con RLS, rol runtime y datos sintéticos | `postgres-compliance-program.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 103 | PostgreSQL: bandeja de cumplimiento con filtros, orden y paginación sobre miles de expedientes | `postgres-compliance-queue-filters.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 104 | PostgreSQL C2: política aprobada, historial, revisión independiente y aislamiento | `postgres-compliance-risk.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 105 | PostgreSQL C3: lotes, cobertura, decisiones independientes e aislamiento | `postgres-compliance-screening.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 106 | PostgreSQL real preserves product snapshots, tenant isolation and idempotency | `postgres-credit-operations.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 107 | PostgreSQL 172: alertas operativas de débitos automáticos | `postgres-customer-accounts-autodebit-alerts.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 108 | PostgreSQL: bandeja de excepciones de débitos automáticos | `postgres-customer-accounts-autodebit-exceptions.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 109 | PostgreSQL 171: débitos automáticos de cuotas desde cuentas | `postgres-customer-accounts-autodebit.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 110 | PostgreSQL 189: depósitos por transferencia bancaria y cheque | `postgres-customer-accounts-bank-deposits.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 111 | PostgreSQL 187: cierre de cuentas con saldo en un paso | `postgres-customer-accounts-closing.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 112 | PostgreSQL: panel de Cuentas de ahorro | `postgres-customer-accounts-dashboard.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 113 | PostgreSQL 163: depósitos en efectivo a cuentas de clientes | `postgres-customer-accounts-deposits.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 114 | PostgreSQL: inactividad de cuentas (marcar y avisar) | `postgres-customer-accounts-dormancy.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 115 | PostgreSQL 188: comisión de mantenimiento mensual | `postgres-customer-accounts-fees.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 116 | PostgreSQL 2H: recorrido integral presencial de Cuentas con Préstamos, Caja y Contabilidad | `postgres-customer-accounts-integration.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 117 | PostgreSQL 165: integridad, aprobación y compensaciones de cuentas | `postgres-customer-accounts-integrity.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 118 | PostgreSQL 162: subledger de cuentas, saldos derivados y retenciones | `postgres-customer-accounts-ledger.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 119 | PostgreSQL 170: pagos de préstamos desde cuentas de clientes | `postgres-customer-accounts-loan-payments.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 120 | PostgreSQL: reporte de movimientos de cuentas por período | `postgres-customer-accounts-movements-report.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 121 | PostgreSQL: versión nueva de productos de cuentas | `postgres-customer-accounts-product-versions.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 122 | PostgreSQL: reporte de saldos de cuentas (totales y CSV) | `postgres-customer-accounts-report.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 123 | PostgreSQL 173: intereses de ahorro (cálculo, devengo, acreditación y reversos) | `postgres-customer-accounts-savings-interest.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 124 | PostgreSQL 161: identidad, conflictos de interés y autorizaciones firmadas | `postgres-customer-accounts-security.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 125 | PostgreSQL 168: estados de cuenta de cuentas de clientes | `postgres-customer-accounts-statements.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 126 | PostgreSQL 169: transferencias internas entre cuentas de clientes | `postgres-customer-accounts-transfers.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 127 | PostgreSQL 164: retiros en efectivo de cuentas de clientes | `postgres-customer-accounts-withdrawals.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 128 | PostgreSQL 160: Cuentas de Clientes, infraestructura sin dinero | `postgres-customer-accounts.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 129 | expediente crediticio: búsqueda, privacidad y duplicados en PostgreSQL | `postgres-customer-credit-file.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 130 | PostgreSQL: dashboard accuracy, privacy and scope | `postgres-dashboard-audit.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 131 | PostgreSQL Audit14.1: Dashboard consumes confirmed principal authorities | `postgres-dashboard-capital-progress.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 132 | PostgreSQL: integridad y privacidad de las exportaciones | `postgres-data-export-integrity.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 133 | DEV: catálogo real, cinco cupos, aislamiento y restauración sin mutación financiera | `postgres-dev-subscription.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 134 | PostgreSQL: operación de desembolso de extremo a extremo | `postgres-disbursement-operations.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 135 | PostgreSQL: DIS-03 — desembolsos por moneda, externos, reversados e internos | `postgres-disbursement-report.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 136 | PostgreSQL: revertir un desembolso exige permiso propio y reautenticación | `postgres-disbursement-reversal-reauth.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 137 | PostgreSQL: document center executes every canonical source under RLS | `postgres-document-center.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 138 | PostgreSQL: identificación dominicana, módulo de Caja y estado de preparación | `postgres-dominican-production.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 139 | 218: graph review, concurrent overlap, immutable history and concentration at runtime | `postgres-economic-groups.test.ts` | PostgreSQL desechable, `ECONOMIC_GROUP_PG_TEST=1` | Obligatoria; compuerta PostgreSQL 227 |
| 140 | entitlements canónicos: trial, HTTP directo, estados, ilimitado y RLS | `postgres-effective-entitlements.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 141 | el aislamiento por empresa lo impone la base, no la aplicación | `postgres-employees.test.ts` | PostgreSQL desechable (Requiere RUN_POSTGRES_TESTS=1) | Obligatoria; compuerta PostgreSQL 227 |
| 142 | una nómina cerrada no se puede modificar ni con SQL directo | `postgres-employees.test.ts` | PostgreSQL desechable (Requiere RUN_POSTGRES_TESTS=1) | Obligatoria; compuerta PostgreSQL 227 |
| 143 | el neto siempre es bruto menos deducciones | `postgres-employees.test.ts` | PostgreSQL desechable (Requiere RUN_POSTGRES_TESTS=1) | Obligatoria; compuerta PostgreSQL 227 |
| 144 | un empleado dado de baja conserva fecha y motivo, o no se da de baja | `postgres-employees.test.ts` | PostgreSQL desechable (Requiere RUN_POSTGRES_TESTS=1) | Obligatoria; compuerta PostgreSQL 227 |
| 145 | códigos consecutivos de empleados: concurrencia, tenant y códigos legacy | `postgres-employees.test.ts` | PostgreSQL desechable (Requiere RUN_POSTGRES_TESTS=1) | Obligatoria; compuerta PostgreSQL 227 |
| 146 | numeración de empleados: rollback, bajas y crecimiento sin reutilizar números | `postgres-employees.test.ts` | PostgreSQL desechable (Requiere RUN_POSTGRES_TESTS=1) | Obligatoria; compuerta PostgreSQL 227 |
| 147 | PostgreSQL 225: la cuenta runtime puede consultar reservas y el SQL directo no puede reservar ni liberar | `postgres-external-interest-reservations.test.ts` | PostgreSQL desechable, `EXTERNAL_INTEREST_225_TEST=1` | Obligatoria; compuerta PostgreSQL 227 |
| 148 | PostgreSQL P0-4: hechos financieros hasta informes y compensación | `postgres-financial-e2e.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 149 | PostgreSQL real preserves financial integrity under retries, concurrency, reversal and RLS | `postgres-financial-integrity.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 150 | PostgreSQL: el detector encuentra cada clase de inconsistencia financiera | `postgres-financial-reconciliation.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 151 | PostgreSQL: un hallazgo se revisa y se conserva, nunca se borra | `postgres-financial-reconciliation.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 152 | PostgreSQL: una fecha operativa cerrada rechaza operaciones nuevas | `postgres-financial-reconciliation.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 153 | PostgreSQL: los hallazgos respetan el aislamiento por empresa | `postgres-financial-reconciliation.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 154 | PostgreSQL: estados financieros sobre el diario asentado (143) | `postgres-financial-reporting.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 155 | PostgreSQL: capa fiscal dominicana sobre el mayor (142) | `postgres-fiscal-layer.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 156 | PostgreSQL: cuotas, mora y pagos con frecuencia WEEKLY | `postgres-frequency-regression.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 157 | PostgreSQL: cuotas, mora y pagos con frecuencia BIWEEKLY | `postgres-frequency-regression.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 158 | PostgreSQL: cuotas, mora y pagos con frecuencia MONTHLY | `postgres-frequency-regression.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 159 | PostgreSQL: geolocation validates coordinates, mobile capture and tenant RLS | `postgres-geolocation.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 160 | PostgreSQL: búsqueda global | `postgres-global-search.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 161 | garantes/garantías: privacidad, integridad y lifecycle existente en PostgreSQL real | `postgres-guarantors-collateral-audit.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 162 | PostgreSQL Audit15: historical authorities and cross-module evidence | `postgres-historical-data-integrity.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 163 | PostgreSQL: Inicio orientado a la función operativa | `postgres-home-dashboard.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 164 | PostgreSQL real enforces global identities, tenant client documents and trial concurrency | `postgres-identity-trial.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 165 | PostgreSQL: la caja de una sucursal es implícita, nunca se crea a mano | `postgres-implicit-cash-position.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 166 | PostgreSQL: las series CJ/EG son de la empresa y los contadores por cajero quedan como historia | `postgres-implicit-cash-position.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 167 | PostgreSQL: números concurrentes de la serie de la empresa nunca se duplican | `postgres-implicit-cash-position.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 168 | R2.4-D conserva la evidencia sin asientos y serializa reintentos, duplicados y períodos | `postgres-integral-bank-statement.test.ts` | PostgreSQL desechable, `BANK_STATEMENT_221_TEST=1` | Obligatoria; compuerta PostgreSQL 227 |
| 169 | plan interno: HTTP administrativo, suscripción real proyectada, guards, RLS y revocación | `postgres-internal-full-plan.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 170 | PostgreSQL: API interna preserva fuente SaaS, aislamiento, concurrencia e auditoría | `postgres-internal-platform.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 171 | PostgreSQL: la cola no entrega el mismo trabajo dos veces | `postgres-job-queue.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 172 | PostgreSQL: un trabajo fallido reintenta y acaba marcándose fallido | `postgres-job-queue.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 173 | PostgreSQL: la clave de idempotencia impide encolar dos veces lo mismo | `postgres-job-queue.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 174 | PostgreSQL: una alerta repetida no se duplica y reabre si vuelve | `postgres-job-queue.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 175 | KYC: el catálogo cerrado conserva la revisión independiente | `postgres-kyc-self-review.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 176 | PostgreSQL: directorios acotados y orden estable con volumen | `postgres-list-scalability.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 177 | PostgreSQL: cartera devengada integrada con el mayor (140) | `postgres-loan-accounting.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 178 | Evaluación crediticia: los contratos de simulación y préstamos conservan permisos y alcance | `postgres-loan-credit-assessment.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 179 | PostgreSQL real serializes disbursement, blocks duplicates and isolates tenants | `postgres-loan-disbursement.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 180 | PostgreSQL: quien edita condiciones materiales no las aprueba | `postgres-loan-editor-review-sod.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 181 | PostgreSQL: creación de préstamo separa método y base de tasa | `postgres-loan-insert-parameters.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 182 | PostgreSQL: número comercial consecutivo de préstamos | `postgres-loan-number-sequence.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 183 | PostgreSQL: el saldo del préstamo y la suma de sus cuotas pendientes coinciden tras cada cobro | `postgres-loan-overview-consistency.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 184 | PostgreSQL: REP-08 — saldo del reporte de préstamos según la autoridad de Loans | `postgres-loan-report-balance.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 185 | PostgreSQL: REP-10 — fechas de préstamos en el día local de la empresa | `postgres-loan-report-timezone.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 186 | PostgreSQL: la aprobación de préstamos separa a quien crea de quien revisa | `postgres-loan-review-segregation.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 187 | PostgreSQL: búsqueda de préstamos para cobrar | `postgres-loan-search.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 188 | PostgreSQL: el inicio de sesión frena la fuerza bruta por cuenta | `postgres-login-throttle.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 189 | PostgreSQL: cambio de identidad de acceso sin toma de cuentas entre empresas | `postgres-member-identity-takeover.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 190 | PostgreSQL: varios roles por usuario, separados del perfil operativo de Caja | `postgres-membership-roles.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 191 | PostgreSQL real has the MFA migration and forced tenant RLS | `postgres-mfa-security.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 192 | PostgreSQL: ciclo de vida y fiabilidad de las notificaciones | `postgres-notification-lifecycle.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 193 | PostgreSQL: vigencia de entregas push, atraso y poda heredada | `postgres-notification-push-expiration.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 194 | PostgreSQL: desacoplamiento del outbox y entregas push protegidas en la poda | `postgres-notification-referential-decoupling.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 195 | PostgreSQL: integridad y limpieza segura de la retención de notificaciones | `postgres-notification-retention-integrity.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 196 | PostgreSQL: la bandeja conserva las 100 más recientes por persona | `postgres-notification-retention.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 197 | PostgreSQL real validates notification delivery, deduplication, RLS and confirmed report totals | `postgres-notifications-reports.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 198 | PostgreSQL: notificaciones — destinatarios, privacidad, bandeja e integridad | `postgres-notifications-security.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 199 | PostgreSQL: numeraciones comerciales por empresa | `postgres-numbering.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 200 | Cloud onboarding persists tenant progress without rebuilding settings | `postgres-onboarding.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 201 | PostgreSQL: gasto, cuentas por pagar, banco y conciliación (141) | `postgres-operational-accounting.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 202 | PostgreSQL H15-02: immutable operational closing rounds | `postgres-operational-closing-rounds.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 203 | PostgreSQL: cierres operativos, períodos y conciliación transversal | `postgres-operational-closings-audit.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 204 | PostgreSQL: correcciones y reversos operativos | `postgres-operational-reversals-audit.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 205 | PostgreSQL Passkeys: actual cryptography, single use, concurrency, assurance and identity ownership | `postgres-passkeys.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 206 | PostgreSQL: recuperación pública de contraseña por correo | `postgres-password-recovery.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 207 | P0: latest payment follows loan mutation order even when an older transaction waits | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 208 | P0: amortization execution separates collected mora and preserves daily balance history | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 209 | P0: closed loan detail cannot continue advertising collectable daily mora | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 210 | P0: direct late fee waiver cannot mutate a canceled loan | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 211 | P0: a payment after approval invalidates stale workout terms instead of creating capital | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 212 | P0: payment and workout application serialize without leaving two live loans | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 213 | P0: void preserves a real applied refinancing and its predecessor link | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 214 | P0: void cannot overwrite a rate change performed after collection | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 215 | P0: mora collected cannot close a loan whose schedule still has debt | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 216 | P0: a defaulted live loan still admits collection through the canonical payment service | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 217 | P0: two simultaneous payoffs close and collect only once | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 218 | P0: the last cent can be collected and closes the loan exactly | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 219 | P0: principal prepayment preserves flat interest and unpaid charges | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 220 | P0: a principal payoff cannot silently forgive pending charges | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 221 | P0: rate changes carry unpaid charges without charging them twice | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 222 | P0: void cannot reopen a canceled loan after a later operation | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 223 | P0: assigned portfolio scope also protects rate changes and workout application | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 224 | P0: workout idempotency cannot replay a different source loan | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 225 | P0: a workout cannot silently reinterpret unsupported product charge collection | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 226 | PostgreSQL: dos cobros simultáneos se aplican los dos, sin duplicar | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 227 | PostgreSQL: la misma clave de idempotencia registra un solo pago | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 228 | PostgreSQL: las cuotas de un préstamo cancelado no son trabajo pendiente | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 229 | PostgreSQL: un préstamo DEFAULTED sigue consumiendo activeLoans | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 230 | PostgreSQL: registrar y anular a la vez deja las cuentas cuadradas | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 231 | PostgreSQL: una fecha escrita en la petición no llega al pago | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 232 | PostgreSQL: el reintento con la misma clave no choca por la fecha | `postgres-payment-concurrency.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 233 | PostgreSQL: importes por cuotas exigibles = preview = cobro real | `postgres-payment-installment-selection.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 234 | una nómina cerrada no se mueve aunque suba el salario después | `postgres-payroll-lifecycle.test.ts` | PostgreSQL desechable (Requiere RUN_POSTGRES_TESTS=1) | Obligatoria; compuerta PostgreSQL 227 |
| 235 | cerrar la nómina baja el saldo del adelanto exactamente una vez | `postgres-payroll-lifecycle.test.ts` | PostgreSQL desechable (Requiere RUN_POSTGRES_TESTS=1) | Obligatoria; compuerta PostgreSQL 227 |
| 236 | dos nóminas abiertas del mismo período y alcance no pueden coexistir | `postgres-payroll-lifecycle.test.ts` | PostgreSQL desechable (Requiere RUN_POSTGRES_TESTS=1) | Obligatoria; compuerta PostgreSQL 227 |
| 237 | PostgreSQL: los cupos del período de prueba | `postgres-plan-limits.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 238 | PostgreSQL: los módulos fuera del plan se miran pero no se tocan | `postgres-plan-modules.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 239 | PostgreSQL: el puesto de asiento es estable y el dueño va primero | `postgres-plan-modules.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 240 | PostgreSQL: los cupos de sucursales por plan son los acordados | `postgres-plan-modules.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 241 | frontera de autoridad de plataforma frente al runtime público | `postgres-platform-authority-boundary.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 242 | PostgreSQL: aging respects partials, reversals, dates, currency, snapshots and RLS | `postgres-portfolio-aging.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 243 | PostgreSQL: combined segmentation, assignment history, collision and RLS | `postgres-portfolio-management.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 244 | PostgreSQL: tasa ponderada separa moneda, pagos, refinanciamientos y saldo cero | `postgres-portfolio-rates.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 245 | PostgreSQL: procedencia física y tramos por traspaso (131) | `postgres-provenance-and-leg-integrity.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 246 | PostgreSQL: RBAC, alcance de recursos y escalamiento | `postgres-rbac-authorization.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 247 | PostgreSQL: el recibo conserva al cajero original | `postgres-receipt-cashier.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 248 | PostgreSQL: excepciones de conciliación, historial y cobros duplicados | `postgres-reconciliation-exceptions.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 249 | Registro ALGOBACK PERSON: alta remota, prueba y sesión para agregar tarjeta | `postgres-registration-algoback-person.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 250 | Registro ALGOBACK: alta, AlgoBack caído, reintento, login y recuperación | `postgres-registration-algoback.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 251 | 220 preserves approvals, cohorts, allocation reconciliation and tenant scope | `postgres-report-collection-cohorts.test.ts` | PostgreSQL desechable, `REPORT_COLLECTION_220_TEST=1` | Obligatoria; compuerta PostgreSQL 227 |
| 252 | R2.2-A: versionado, revisión independiente y vigencia de la metodología | `postgres-report-methodology.test.ts` | PostgreSQL desechable, `REPORT_METHODOLOGY_TEST=1` | Obligatoria; compuerta PostgreSQL 227 |
| 253 | 222 captures executed obligations and seals independently approved revisions | `postgres-report-obligation-evidence.test.ts` | PostgreSQL desechable, `REPORT_OBLIGATION_222_TEST=1` | Obligatoria; compuerta PostgreSQL 227 |
| 254 | PG 216: portfolio observation is atomic, sealed, scoped and captured once | `postgres-report-portfolio-capture.test.ts` | PostgreSQL desechable, `REPORT_PORTFOLIO_CAPTURE_TEST=1` | Obligatoria; compuerta PostgreSQL 227 |
| 255 | R3.1-C distribuye archivos con PostgreSQL y la cola canónica | `postgres-report-schedules.test.ts` | PostgreSQL desechable, `RUN_REPORT_SCHEDULE_TESTS=1` | Obligatoria; compuerta PostgreSQL 227 |
| 256 | PostgreSQL: reportes sin mezclar monedas ni contar deuda sustituida | `postgres-reporting-integrity.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 257 | PostgreSQL executes every paginated report under tenant RLS | `postgres-reporting-suite.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 258 | ninguna tabla con tenant_id se queda sin seguridad por fila | `postgres-rls-coverage.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 259 | la lista de tablas globales no crece sola | `postgres-rls-coverage.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 260 | PostgreSQL: la empresa A no ve, cambia ni borra nada de la B por ninguna vía | `postgres-rls-isolation-matrix.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 261 | PostgreSQL: cobro, anulación, condonación y previsualización simultáneos no se bloquean entre sí | `postgres-rls-isolation-matrix.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 262 | PostgreSQL: membresías bidireccionales, deltas atómicos y controles existentes | `postgres-role-memberships-management.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 263 | PostgreSQL180: elegibilidad de ahorro exclusiva de AlgoCrédito Admin | `postgres-savings-platform-eligibility.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 264 | PostgreSQL: rutas de cliente respetan la cartera asignada | `postgres-security-client-scope.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 265 | PostgreSQL: barrido de autorización sobre todas las rutas | `postgres-security-sweep.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 266 | PostgreSQL177: una identidad operadora estable por tenant | `postgres-single-financial-operator.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 267 | PostgreSQL C-07: preparar y pagar gastos; conciliación bancaria | `postgres-sod-c07.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 268 | PostgreSQL: supervisión de segregación de funciones (C-07, fase 3) | `postgres-sod-supervision.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 269 | PostgreSQL: compras SaaS son idempotentes, opacas y aisladas por tenant | `postgres-subscription-store.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 270 | PostgreSQL: centro único de tareas | `postgres-tasks-center.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 271 | PostgreSQL: GET /api/operations/tasks/summary responde 200 | `postgres-tasks-summary-http.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 272 | PostgreSQL: la fila canónica del equipo se ejecuta y trae todo el estado | `postgres-team-roster.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 273 | PostgreSQL 133: identidad declarada del titular | `postgres-tenant-identity.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 274 | PostgreSQL: el timeline reúne cada suceso desde su propia tabla | `postgres-timeline.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 275 | PostgreSQL: el alcance de cartera protege la historia ajena | `postgres-timeline.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 276 | PostgreSQL: evidencia física del despacho y cobertura del cierre (130) | `postgres-transfer-evidence.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 277 | PostgreSQL: inventario de bóveda y ciclo diario con arrastre | `postgres-vault-inventory-day.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 278 | PostgreSQL: cuotas semanales, atraso, mora y cobro de extremo a extremo | `postgres-weekly-late-fee-flow.test.ts` | PostgreSQL desechable (RUN_POSTGRES_TESTS=1 para ejecutar) | Obligatoria; compuerta PostgreSQL 227 |
| 279 | PostgreSQL: la bandeja respeta cartera, sucursal y empresa | `postgres-work-inbox.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 280 | PostgreSQL: los grupos por estado traen su propio trabajo | `postgres-work-inbox.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 281 | PostgreSQL: los trabajos en segundo plano son estables bajo carga y fallos | `postgres-worker-stability.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
| 282 | PostgreSQL/Zod: PATCH real de nombre/descripción conserva todos los términos omitidos y audita el cambio | `postgres-zod-products.test.ts` | PostgreSQL desechable | Obligatoria; compuerta PostgreSQL 227 |
