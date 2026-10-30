# AlgoCredito PostgreSQL

## Admin separado: principal179 y administrativa1 (2026-10-29)

El manifest raíz identifica el baseline principal179; en una instalación vacía se
restaura directamente, sin poner en servicio el almacenamiento administrativo178.
178/preflight/verify y archivo original permanecen inmutables.179 es una adaptación
nueva en mantenimiento: copia verificada o tablas administrativas vacías antes de
retirarlas, sin cambios a datos financieros. Desarrollo persistente178 NO actualizado.

`admin/manifest.json` y `admin/001_*` pertenecen exclusivamente a `algocredito_admin`;
ledger independiente `admin_schema_migrations`, UUID propio por instalación, sin FK ni
tablas financieras. Se instalan mediante `deployment/admin/scripts/migrate-admin.sh`,
nunca mediante el migrador principal. Tres roles runtime/puente distintos, dos dueños
separados y CONNECT a PUBLIC retirado en ambas bases.
[Provisión, permisos, transición178, respaldo y rollback](../docs/ADMIN_PANEL.md).

## Onboarding Cloud154 (local, 2026-10-15)

Upgrade154 añade únicamente `organizations.onboarding_state jsonb` nullable con
CHECK; preflight153 y verify de solo lectura. No backfill: empresas anteriores
conservan NULL. El registro Cloud inicializa progreso sin duplicar el tenant ni
cambiar el sello operativo. Aplicación atómica mediante el migrador oficial.
Baseline/manifest/fingerprints154 reconstruidos y probados solo en clústeres
desechables. Backup154 visible para revisión debe acompañar un futuro paquete junto con
su manifest, igual que el baseline anterior. No se aplicó en ninguna base persistente.
[Diseño](../backend/docs/onboarding/design.md) y
[evidencia de compatibilidad154](../deployment/reports/baseline-compatibility-evidence-v154.json).

Respaldos nativos de PostgreSQL. No se necesita Node.js, Docker ni ninguna
herramienta adicional: sólo PostgreSQL y sus comandos `createdb`, `pg_restore`
y `psql`.

## Archivos

- `algocredito_upgrade_106_algoback_billing_bridge.sql` y su verify: autoridad de
  billing, identidades externas y ledger de operaciones AlgoBack. No cambia
  tenants a AlgoBack; default LOCAL_LEGACY. RLS/FORCE RLS, FKs RESTRICT y
  protección contra dos motores de billing.
- `algocredito_upgrade_107_algoback_catalog_entitlements.sql` y su verify:
  catálogo remoto proyectado, mapping explícito y snapshots tenant de
  entitlement con RLS/FORCE RLS. No crea pagos ni espejos monetarios.
- `algocredito_upgrade_108_algoback_subscription_lifecycle.sql` y su verify:
  estado durable de provisioning, comandos de suscripción y espejo de pagos
  SaaS separado de los pagos de préstamos, con RLS/FORCE RLS.
- `algocredito_upgrade_109_remove_legacy_web_billing.sql` y su verify: retira
  tablas, funciones y columnas exclusivas del cobro web directo, conservando
  Apple/Google, la proyección AlgoBack y los pagos de préstamos.
- `algocredito_preflight_110_definitive_plans.sql`,
  `algocredito_upgrade_110_definitive_plans.sql` y su verify: introduce
  Esencial, Profesional, Avanzado y Empresarial, conserva Trial, deslista los
  planes históricos y establece cuatro mappings AlgoBack activos.
- `algocredito_preflight_111_algoback_annual_price.sql`,
  `algocredito_upgrade_111_algoback_annual_price.sql` y su verify: conserva el
  precio anual autoritativo de AlgoBack en catálogo y entitlement.
- `algocredito_preflight_112_remove_legacy_plans.sql`,
  `algocredito_upgrade_112_remove_legacy_plans.sql` y su verify: bloquean
  referencias operativas legacy, eliminan `STARTER`/`PRO`/`BUSINESS` y cierran
  el contrato runtime a los cuatro códigos AlgoBack definitivos.
- `algocredito_upgrade_113_cash_ledger_immutability.sql` a
  `algocredito_upgrade_116_cash_loan_disbursement.sql` y sus verify: libro de
  caja inmutable (solo reversa), inventario de bóveda por denominación,
  día de bóveda con conteo ciego y arrastre, y desembolso en efectivo atado a
  su salida de caja.
- `algocredito_upgrade_117_schema_lineage_convergence.sql` y su verify: hace
  que las dos formas de llegar a la versión actual —`algocredito_full.sql`
  (v1) con cada upgrade, o `algocredito_install.sql` (consolidación v1–v20)
  con los upgrades desde 021— produzcan el mismo esquema. La consolidación se
  había separado de las migraciones que resumía: nombres automáticos de
  restricción donde la 002–018 los nombran, NOT NULL donde la 016 dejó nulos
  con CHECK, seis índices y tres FOREIGN KEY sin reproducir, y dos CHECK de
  `loan_workouts` que la rama «ya existía» de la 026 omitía. No toca datos.
- `algocredito_upgrade_118_cash_custody_chain.sql` y su verify: una sola cadena
  de custodia. Tipos contables por origen y por método (faltante/sobrante de
  cajero y de oficial; cobro bancario y con tarjeta; desembolso en efectivo),
  libro de billetes del oficial, guardas sobre el fondo de la jornada, la
  asignación de custodia y el inventario del cajero, candado del día cerrado
  (bóveda y corte operativo) sobre movimientos, entregas y bóveda, clase de
  custodia de cada diferencia y vínculo traspaso–custodia. No toca datos
  operativos salvo clasificar diferencias existentes e instalar mapeos sobre
  cuentas que ya existen.
- `algocredito_upgrade_119_cash_custody_closed_terminal.sql` y su verify: una
  custodia de oficial `CLOSED` es terminal (ADR-007, VAULT-INV-010). Al
  cerrarla el remanente ya volvió a la bóveda; reabrirla contaría ese
  efectivo dos veces. Disparador `cash_officer_custody_status_guard_119`
  (`CASH_CUSTODY_ALREADY_CLOSED`, `P0001`) junto a la guarda 118, que se
  conserva. No toca datos.
- `algocredito_upgrade_120_accounting_core.sql` y su verify: núcleo contable.
  El hecho contable existe como fila durable (`accounting_events`, estados
  PENDING/UNMAPPED/READY/POSTED/REVERSED, componentes del reparto y vínculos
  con asiento y reverso); los asientos admiten más de dos líneas (mínimo dos,
  débitos = créditos = importe, comprobado por la base); roles de cuenta
  (`accounting_account_roles`: cartera, ingresos por interés, mora y cargos,
  medio de cobro efectivo/banco/tarjeta) para asentar cada cobro por su
  reparto real; guardas: POSTED solo pasa a REVERSED con su reverso, ningún
  POSTING sin líneas ni sin hecho, origen formal obligatorio, cuentas
  controladas por caja/cartera/banco solo desde su subledger, cuenta inactiva
  sin líneas ni mapeos, cuenta con historia sin cambiar código/tipo/naturaleza,
  cuenta usada por mapeo o rol sin desactivar. Datos: crea un evento por cada
  asiento existente con su mismo estado y uno UNMAPPED por cada pendiente de
  la cola; siembra las cuentas de ingreso 4100/4200/4300 y los roles por
  defecto (`ON CONFLICT DO NOTHING`); no edita ningún asiento.
- `algocredito_upgrade_121_accounting_business_events.sql` y su verify:
  hechos de negocio con contrapartida contable (fase 2). Reestructuraciones
  y refinanciaciones producen un evento `LOAN_WORKOUT` con el cambio neto de
  cartera (componentes PRINCIPAL_INCREASE/CAPITALIZATION o
  PRINCIPAL_DECREASE/WRITEDOWN) o quedan `NO_GL_EFFECT` si no cambian nada;
  `loan_disbursements.origin` distingue el desembolso real del interno de un
  workout (método `INTERNAL`, sin caja); la aprobación de una nómina devenga
  (`PAYROLL_ACCRUAL`: GROSS_EARNINGS, NET_PAYABLE, DEDUCTIONS_WITHHELD,
  ADVANCE_RECOVERY); un hecho anulado antes de asentarse pasa a `CANCELED`
  y su pendiente sale de la cola; roles nuevos sin cuenta por defecto
  (WORKOUT_*, PAYROLL_*, EMPLOYEE_ADVANCES_RECEIVABLE); la cartera admite
  líneas desde `loan_workout`. Datos: crea el evento de cada workout aplicado
  y de cada nómina aprobada o cerrada (NO_GL_EFFECT o UNMAPPED con su
  pendiente) y marca los desembolsos internos existentes. Su verify comprueba
  datos empresa por empresa fijando `app.tenant_id` (la RLS forzada no se
  suspende ni se evita) y falla si el contexto no muestra filas.
- `algocredito_upgrade_122_accounting_period_close.sql` y su verify: cierre de
  período y control (fase 3). Períodos con máquina de estados formal
  (OPEN → CLOSING → CLOSED; CLOSED → REOPENED con motivo → CLOSING → CLOSED),
  rastro en `accounting_period_transitions` (actor, motivo, momento,
  preflight) y guarda que rechaza cualquier cambio de estado fuera de la
  función `accounting_period_transition_122`; un asiento solo entra en un
  período OPEN o REOPENED (`accounting_entry_period_open_122` sustituye a la
  063). Sucursal por línea (`accounting_journal_lines.branch_id`, NOT NULL,
  rellenada desde el asiento) y por componente, para conciliar por sucursal
  (traspasos entre bóvedas, cobros de préstamos de otra sucursal). Roles
  técnicos de caja física (`VAULT_CASH_CONTROL`, `CASHIER_CASH_CONTROL`,
  `OFFICER_CASH_CONTROL`) sembrados desde 1100/1105/1108. El rol
  `EMPLOYEE_ADVANCES_RECEIVABLE` deja de ser asignable (bloqueo de negocio).
  Su verify comprueba estructura y datos empresa por empresa.
- `algocredito_upgrade_123_tenant_password_session_policy.sql` y su verify:
  política de contraseña por empresa (longitud mínima y requisitos de
  minúscula, mayúscula, número y carácter especial) y duración máxima de
  sesión editable entre 15 minutos y 24 horas. Los tenants nuevos nacen con
  12 caracteres y los cuatro tipos de carácter requeridos.
- `algocredito_upgrade_124_accounting_audit_fixes.sql` y su verify:
  correcciones de la auditoría adversarial de Contabilidad. Períodos: el
  cierre (`accounting_period_close_124`) y la reapertura
  (`accounting_period_reopen_124`) son funciones SECURITY DEFINER que
  calculan los bloqueadores para toda la empresa en la base; la transición
  técnica es interna y la guarda la reconoce por la pila de llamadas (el
  GUC de la 122 deja de existir); `migrate.sh` retira al runtime UPDATE
  sobre períodos, escritura del rastro y EXECUTE sobre la transición. Todo
  hecho y asiento prueban su hecho de negocio
  (`accounting_source_exists_124`) y un hecho nuevo toma la fila de su
  período al nacer. Nuevo hecho `LOAN_BRANCH_TRANSFER` (traslado de
  préstamo: cartera de una sucursal a otra) y reclasificación formal
  `LOAN_PAYMENT_RECLASSIFICATION` de los cobros asentados antes de la 120
  (rellenos idempotentes, por empresa, con `app.tenant_id`). Asiento POSTED
  inmutable en momento, hecho y enlaces; fecha dentro del período; roles y
  mapeos solo se retiran. Diferencias de custodia del oficial compensan su
  libro de billetes. Las verificaciones 120/121/122 examinan datos por
  empresa (sin vacuidad bajo RLS) y aceptan baseline.
- `algocredito_upgrade_127_accounting_source_integrity.sql` y su verify:
  integridad del origen de un hecho contable. La comprobación del origen
  (`accounting_source_exists_124`) y las guardas del camino de escritura
  fijan `search_path = pg_catalog, public, pg_temp` —con `pg_temp` en último
  lugar, que es donde PostgreSQL lo pone solo si se nombra— y citan sus
  tablas como `public.<tabla>`: el rol de la aplicación ya no hace existir un
  hecho de negocio creando `pg_temp.payments`. Ninguna función pasa a
  SECURITY DEFINER. Además, un hecho de negocio tiene un solo hecho contable
  vivo (`accounting_event_one_live_per_source_127`), más la reclasificación
  histórica de la 124, que tampoco se repite y que ya no puede volver a
  nacer: otra `idempotency_key` deja de ser una segunda vía para asentar
  sobre un cobro ya contabilizado. La migración **aborta** si la base ya trae
  duplicados; resolverlos es una decisión contable, no un relleno.
- `algocredito_upgrade_128_cash_transit_and_legacy.sql` y su verify: el
  efectivo en tránsito y el efectivo histórico. Un traspaso pasa a tener dos
  momentos contables: al despacharse, el efectivo sale de la custodia de
  origen hacia la cuenta de tránsito (`CASH_TRANSFER_DISPATCH`); al recibirse,
  sale del tránsito y entra en la de destino (`CASH_TRANSFER_RECEIPT`). El
  efecto neto sobre las cuentas es el de siempre, pero mientras el dinero está
  en camino el mayor lo dice y la conciliación deja de llamarlo descuadre; un
  tránsito que no corresponde a ningún traspaso en curso sí bloquea el cierre
  (`CASH_IN_TRANSIT_MISMATCH`). Para el efectivo de cobros sin jornada
  —anteriores al módulo de Caja o registrados con el módulo apagado— aparece
  un trámite administrativo (`cash_legacy_regularizations`) que lo reconoce
  como saldo histórico en su propia cuenta, con actor, motivo y fecha, sin
  inventar billetes ni tocar los cobros y asientos originales; hasta que se
  ejecuta, el período no cierra (`PENDING_LEGACY_CASH`). La unicidad del hecho
  contable de la 127 pasa a ser por tramo (`accounting_event_leg_128`), y la
  migración aborta si ya existen duplicados.
- `algocredito_upgrade_129_legacy_and_leg_guards.sql` y su verify: las dos
  invariantes que la auditoría del schema 128 encontró solo en el servicio.
  El reconocimiento de saldo histórico lo demuestra la base
  (`cash_legacy_pending_129` recalcula el histórico elegible —cobros en
  efectivo sin jornada, estados `LEGACY_UNLINKED`, `DIRECT_OWNER` y
  `DIRECT_BYPASS`— menos lo ya reconocido, y la guarda de inserción rechaza
  sin pendiente, con pendiente negativo o con un importe distinto del
  pendiente); el bloqueador `PENDING_LEGACY_CASH` pasa a unir por fuera, así
  que un reconocimiento sin histórico que lo explique ya no desaparece del
  cálculo. Los tramos de un traspaso se comprueban contra el estado real del
  traspaso —despacho solo si salió, recepción solo si entró y su despacho
  existe, ningún otro tipo de operación— y el índice por tramo deja de
  contar los hechos cancelados, que ya no secuestran el cupo legítimo.
- `algocredito_upgrade_130_transfer_evidence_and_coverage.sql` y su verify:
  los tres pendientes que la auditoría del schema 129 dejó. El despacho de un
  traspaso ya no se prueba solo con el propio traspaso: `cash_transfer_dispatch_evidence_130`
  exige la salida física real de la custodia de origen —retiro de bóveda,
  billetes del oficial o billetes del cajero, según de dónde salga—, enlazada
  a ese traspaso por `source_type`/`source_id`, con su sucursal, su moneda, su
  sentido y su importe exacto, y un índice impide que la misma salida se
  repita. Sin esa evidencia, contabilizar el despacho es imposible, así que un
  faltante físico ya no se disfraza de efectivo en tránsito. La cobertura del
  cierre pasa a hablar el mismo idioma que la unicidad por tramo: un hecho
  anulado que nunca tuvo asiento deja de reclamarse —antes dejaba el período
  sin cierre posible—, y el reconocimiento de un saldo histórico entra en
  `MISSING_ACCOUNTING_EVENTS`, de modo que ya no apaga su bloqueador antes de
  existir su asiento.
- `algocredito_upgrade_131_physical_provenance_and_leg_integrity.sql` y su
  verify: las clases de defecto que las auditorías de la 129 y la 130 fueron
  encontrando una a una. La procedencia de un movimiento físico
  —`source_type`/`source_id`— pasa a ser tan inmutable como su importe, y un
  movimiento de traspaso nace atado a su traspaso, en su bóveda, su sucursal y
  su moneda, o no nace: una salida ya registrada no puede ser adoptada después
  por un traspaso inventado. Esa salida tampoco se anula mientras sostenga un
  despacho contabilizado. Los tramos obligatorios de un traspaso se derivan de
  su estado real (`cash_transfer_required_legs_131`) y se exigen uno a uno, así
  que tener el despacho ya no da por cubierta la recepción. El tránsito se mide
  traspaso por traspaso (`cash_transfer_transit_balance_131` frente a
  `cash_transfer_expected_transit_131`) antes de agregarse por moneda, de modo
  que el exceso de uno no tapa el defecto de otro. Un hecho contable y su
  asiento se comprueban al COMMIT por los dos lados, con disparadores diferidos,
  y un asiento vivo no puede colgar de un hecho anulado. Se cierran además los
  estados imposibles conocidos —cobros que dicen tener jornada sin tenerla— y
  se fija `search_path` en todo el dominio de caja física.
- `algocredito_upgrade_135_rls_initplan_and_index_hygiene.sql` y su verify:
  las 194 políticas RLS leen la sesión una vez por consulta (InitPlan) en vez
  de por fila (recorrido de 168.000 pagos: 83–171 ms → 12–14 ms), se retiran
  ocho índices duplicados, se añaden tres con su consulta (mora cobrada,
  orden del listado de pagos, promesas por préstamo) y `installments`,
  `payments`, `payment_allocations` y `audit_logs` reciben umbrales de
  autovacuum proporcionales a su escritura. Scripts de diagnóstico en `ops/`;
  medición y criterios en `../backend/docs/DATABASE_PERFORMANCE.md`.
- `algocredito_upgrade_136_accounting_period_shared_lock.sql` y su verify:
  `accounting_period_for_date_124` deja de bloquear en exclusiva la fila del
  período contable por cada asiento (`INSERT … ON CONFLICT DO UPDATE` la
  retenía hasta el COMMIT y serializaba todos los hechos contables de una
  empresa y un mes: 24 ms de espera por cobro). Ahora la toma `FOR SHARE` y
  solo la crea si no existe; el cierre de período (`FOR UPDATE`) sigue
  esperando a los asientos en vuelo y ellos a él. Misma firma, mismo
  `SECURITY DEFINER` con `search_path = pg_catalog, public, pg_temp`.
- `algocredito_upgrade_137_algoback_annual_price_rounding.sql` y su verify:
  el precio anual del catálogo AlgoBack y de los snapshots de entitlement
  admite las dos derivaciones: `price_yearly = round(price_yearly_per_month*12,2)`
  o `price_yearly_per_month = round(price_yearly/12,2)`. Antes (111) solo la
  primera, y un anual de 100 con equivalente 8,33 no se podía guardar. La
  restricción solo se relaja; el verify 111 deja de exigir sus restricciones
  cuando la 137 está aplicada.
- `algocredito_upgrade_138_accounting_chart_profile.sql` y su verify:
  configuración contable por empresa (`accounting_settings`, FORCE RLS) y plan
  de cuentas jerárquico sobre el catálogo existente (`parent_id`, `level`,
  `is_system`, `accounting_profile`, `currency_restriction`). Plantillas
  globales versionadas e inmutables (`accounting_chart_templates`,
  `accounting_chart_template_accounts`) con `RD_LENDING_SME` 2026.1 (94
  cuentas). La base garantiza el árbol, las hojas posteables y la historia
  (`accounting_account_tree_guard_138`, `accounting_account_delete_guard_138`,
  guardas de moneda). `accounting_initialize_138` siembra desde la plantilla
  y la usan la migración y el alta. Convierte a las empresas existentes sin
  borrar ni renombrar lo personalizado; aborta con diagnóstico si una cuenta
  posteable ocupa un código de grupo de la plantilla. El baseline conserva las
  plantillas (`KEEP_DATA_TABLES` de `build-clean-install-backup.sh`).
- `algocredito_upgrade_139_accounting_journal_periods.sql` y su verify:
  diario general de partida doble sobre el mayor existente. Períodos con
  `fiscal_year` y cierre blando (`SOFT_CLOSED`: solo asientos manuales y de
  apertura; funciones `accounting_period_soft_close_139`/`_soft_reopen_139`).
  Asientos con número (`entry_number`), tipo, módulo de origen, correlación y
  quién asentó, fijados por la base. Líneas con `debit`/`credit` generados
  (uno solo positivo), moneda, tipo de cambio y dimensiones (cliente,
  préstamo, producto). Asientos manuales y saldos de apertura como documento
  (`accounting_manual_entries`, `accounting_manual_entry_lines`): el borrador
  no entra al diario; `accounting_post_manual_entry_139` lo asienta con
  maker-checker y cuadre. Renombra `accounting.periods.manage` a
  `accounting.period.manage` en los roles.
- `algocredito_upgrade_140_loan_ledger_integration.sql` y su verify: cartera
  devengada integrada con el mayor. Componentes con préstamo, rol y lado
  (`accounting_component_role_140`: el capital es siempre cartera); posición
  por préstamo derivada de los componentes vivos y nunca negativa; ajustes de
  devengo, reconocimiento de cargos, amortización, realización y provisión
  (`loan_accounting_adjustments`) verificados contra la posición y, al COMMIT,
  contra su hecho; castigos con maker-checker (`loan_charge_offs`); políticas
  versionadas (`accounting_loan_policies`, `accounting_fee_treatment_rules`,
  `accounting_credit_loss_policies`/`_buckets`, sin tramos por defecto);
  plantilla `RD_LENDING_SME` 2026.2 (97 cuentas) con asignación de roles
  (`accounting_chart_template_roles`), a la que pasan las empresas existentes.
  El cierre concilia la cartera sin los préstamos castigados. El baseline
  conserva la asignación de roles de la plantilla.
- `algocredito_upgrade_141_operational_accounting.sql` y su verify: bancos
  mapeados al mayor, gastos e impuestos/retenciones separados, cuentas por
  pagar y pagos, pago bancario de nómina, dimensiones y conciliación bancaria.
  El contenido publicado de la migración 141 es inmutable. Cualquier corrección
  posterior debe agregarse en una migración nueva, con preflight y verify.
- `algocredito_upgrade_142_dominican_tax_layer.sql` y su verify: capa fiscal
  dominicana separada del mayor. Perfil tributario versionado sobre la identidad
  declarada; códigos tributarios y tratamiento por concepto cobrado (solo el
  interés trae `FINANCIAL_INTEREST_EXEMPT_ITBIS` por defecto); catálogo global
  `fiscal_document_types` (B01–B17, E31–E47); secuencias NCF/e-NCF;
  comprobantes con líneas, origen (cobro, gasto o manual) y asiento, verificados
  al COMMIT contra su hecho; anulaciones y números anulados (608); exportaciones
  606/607/608/609/IR2 con SHA-256 y presentación que bloquea el período; mapeo
  mayor → IR-2 (A1/B1 o A2/B2) y ajustes fiscales, depreciación fiscal y gastos
  no deducibles fuera del mayor. Ninguna escritura en el diario.
- `algocredito_upgrade_143_financial_reporting.sql` y su verify: estructura de
  presentación de estados financieros por empresa (`accounting_report_lines`,
  `accounting_report_account_mappings` con herencia por árbol y sección = clase
  de la cuenta), efectivo y equivalentes y reglas de clasificación del flujo
  (`accounting_cash_equivalents`, `accounting_cash_flow_rules`). Siembra desde
  el árbol y los roles de cada empresa inicializada. No guarda saldos.
- `algocredito_upgrade_144_accounting_close_adoption.sql` y su verify: cierre
  anual (`accounting_year_end_settings`, `accounting_fiscal_year_closes`,
  ejercicio cerrado a hechos y asientos), adopción de la contabilidad
  (`accounting_adoptions` / `_lines`, maker-checker, hechos sustituidos
  aceptados por los bloqueadores de período), soportes de asiento y corridas de
  conciliación de solo añadir, catálogo global `accounting_retention_classes`,
  política `accounting_retention_policies` y guardas de borrado de soportes y
  bitácora contable, salud de plataforma `accounting_platform_health_144()`.
- `algocredito_upgrade_145_internal_full_plan.sql`, preflight y verify: añade
  mapping oculto `INTERNAL_FULL` / `internal_full`, seis módulos, límites
  ilimitados y precio cero. Extiende solo códigos de lectura AlgoBack; selección
  pendiente permanece comercial. Constraints y triggers impiden publicación,
  productos Apple/Google y asignación local. No crea suscripciones ni snapshots;
  el acceso requiere confirmación remota. Pruebas en
  `deployment/tests/upgrade-144-145.test.sh`.
- `algocredito_upgrade_146_passkeys.sql`, preflight y verify: credenciales
  WebAuthn/challenges de identidad global y procedencia de autenticación en
  sesiones existentes. Sin cambios financieros ni relax de RLS. Límite4
  global serializado por backend. Upgrade repetible y grants runtime en
  `deployment/tests/upgrade-145-146.test.sh`; contrato y evidencia en
  [Passkeys/WebAuthn](../backend/docs/PASSKEYS_WEBAUTHN.md).
- `algocredito_upgrade_147_audit_append_only.sql`, preflight y verify:
  bitácora de auditoría de solo añadir para el rol runtime (AUD-08.2) y
  retención aprobada de 24 meses (AUD-08.1). Funciones del dueño del esquema
  `audit_purge_expired_147(uuid)` (sin plazo como parámetro, solo la empresa de
  la transacción, nunca auditoría contable/fiscal/castigos) y
  `audit_erase_client_147(uuid)` (solo con lápida de anonimización o
  eliminación); `lib/runtime-privileges.sql` retira UPDATE/DELETE/TRUNCATE de
  `audit_logs` al rol runtime y EXECUTE de PUBLIC. Sin cambios de tablas ni
  financieros. Prueba con rol runtime real en
  `deployment/tests/upgrade-146-147.test.sh`.
- Baseline vigente: **147**. Generado desde un estado canónico reconstruido
  a partir del repositorio con `build-baseline-from-history.sh` —no desde una
  base de trabajo— y validado por la matriz de migraciones contra los dos
  linajes.

Privilegios de aplicación: `deployment/scripts/lib/runtime-privileges.sql` es
la autoridad compartida de migrate/restore. Runtime no debe ser dueño de
accounting_periods/audit_logs ni heredar el dueño de sus SECURITY DEFINER.
La resolución de períodos usa FOR SHARE: requiere UPDATE en el dueño dedicado,
aunque no actualiza el período. El reconciliador restablece ese derecho solo
en el dueño conjunto de tabla/función y rechaza configuraciones incompatibles
antes de cambiar ACL. No concede UPDATE/DELETE de períodos ni
UPDATE/DELETE/TRUNCATE de audit_logs al runtime. No reasigna ownership ni
requiere migration nueva. Una base histórica owner=runtime necesita una
intervención administrativa explícita antes de reaplicar permisos; no un
GRANT UPDATE al backend. [Diagnóstico y pruebas](../backend/docs/PAYMENT_REGISTRATION_PERMISSION_REGRESSION.md).

- `algocredito_baseline.json`: manifiesto autoritativo del baseline vigente.
  `sha256` sella el archivo completo; `schemaSha256` sella el esquema extraído
  del archivo distribuido, ignorando solo los tokens aleatorios
  `\\restrict`/`\\unrestrict` de PostgreSQL 17. Ambos se comprueban antes de migrar.
- `algocredito_baseline_vNNN.backup`: baseline versionado para instalación
  limpia. Contiene esquema actual, planes, denominaciones, mapeos de planes,
  plantillas del plan de cuentas con su asignación de roles, tipos de comprobante
  fiscal, catálogo de conservación contable y una sola entrada real
  `baseline_vNNN`; nunca finge upgrades históricos ni contiene datos operativos.
- `algocredito_full.backup`: snapshot legacy conservado solo para recuperación
  de instalaciones anteriores; no forma parte del flujo nuevo.
- `archive/algocredito_baseline_vNNN_before_*.backup`: baseline reemplazado
  durante regeneración; no contiene datos operativos ni sustituye el respaldo
  propio de una base de producción.
- `algocredito_full.sql`: respaldo completo en SQL; después deben aplicarse las migraciones nuevas que no estén incluidas en el respaldo.
- `algocredito_install.sql`: baseline histórico v38, conservado para construir y
  probar rutas de actualización; no usar para instalaciones nuevas.
- `algocredito_upgrade_002.sql`: actualización para una instalación anterior.
- `algocredito_upgrade_003_security.sql`: refuerzo idempotente de permisos y RLS.
- `algocredito_upgrade_004_roles_permissions.sql`: roles personalizables, permisos por empresa y transferencia segura de propietario.
- `algocredito_upgrade_005_password_controls.sql`: restablecimiento, cambio obligatorio de contraseña e invalidación de sesiones.
- `algocredito_upgrade_006_principal_prepayments.sql`: pagos de cuota y abonos a capital con reducción de plazo o de cuota.
- `algocredito_upgrade_007_audit_center.sql`: centro de auditoría, contexto de las solicitudes y permiso de consulta por empresa.
- `algocredito_upgrade_008_profile_company_policies.sql`: perfil personal, configuración empresarial y políticas operativas.
- `algocredito_upgrade_009_audit_retention.sql`: elimina auditoría anterior a 30 días y activa la política de retención.
- `algocredito_upgrade_010_trial_currency_history.sql`: vence la prueba exactamente a los 14 días y conserva la moneda original de préstamos y pagos.
- `algocredito_upgrade_011_session_policies.sql`: duración de sesión configurable por empresa y usuario, más horario semanal de acceso.
- `algocredito_upgrade_012_revocable_jwt_sessions.sql`: registro servidor de sesiones JWT, revocación inmediata y dispositivos activos.
- `algocredito_upgrade_013_client_approval_mobile_collections.sql`: aprobación de clientes, cartera asignada e idempotencia para cobros web/móviles.
- `algocredito_upgrade_014_reusable_access_schedules.sql`: horarios reutilizables, asignaciones, excepciones temporales y bypass exclusivo del propietario.
- `algocredito_upgrade_015_payment_dates_and_receipts.sql`: fechas ISO estrictas, fecha operativa por zona horaria, saldos históricos y recibos persistentes.
- `algocredito_upgrade_016_dpop_bound_sessions.sql`: sesiones DPoP, access tokens vinculados, refresh tokens rotativos y detección de replay.
- `algocredito_upgrade_017_legacy_payment_receipts.sql`: crea recibos reconstruidos y claramente identificados para pagos anteriores que no tenían snapshot.
- `algocredito_upgrade_018_financial_integrity_and_payment_voids.sql`: unifica estados financieros, conserva snapshots reversibles y permite anulaciones auditables sin borrar pagos.
- `algocredito_upgrade_019_role_tenant_isolation.sql`: retira edición de clientes al cobrador predeterminado y garantiza nombres de rol únicos dentro de cada empresa.
- `algocredito_upgrade_020_admin_payment_void_permission.sql`: repara bajo RLS el permiso de anulación de pagos del administrador que el upgrade 018 no pudo actualizar.
- `algocredito_upgrade_021_totp_mfa.sql`: agrega MFA TOTP por membresía, política por tenant, preautenticación, recovery codes y sesiones verificadas.
- `algocredito_preflight_022_identity_clients_trial.sql`: reporte de solo lectura que detecta conflictos antes de aplicar las nuevas restricciones.
- `algocredito_upgrade_022_identity_clients_trial_limits.sql`: identidad global normalizada, documentos de clientes por empresa y contador inmutable de préstamos de prueba.
- `algocredito_preflight_023_documents_contracts_disbursement.sql`: reporte previo de estados, documentos, contratos y préstamos que requieren revisión.
- `algocredito_upgrade_023_documents_contracts_disbursement.sql`: documentos de identidad versionados, contratos inmutables y desembolso separado, idempotente y auditable.
- `algocredito_preflight_024_deployment_usernames.sql`: reporte de username faltante, duplicado, reservado o sin normalizar; no modifica datos.
- `algocredito_complete_username_024.sql`: asignación controlada y explícita de un username a una cuenta.
- `algocredito_upgrade_024_deployment_usernames.sql`: username obligatorio, normalizado, no reservado y único globalmente.
- `algocredito_upgrade_025_workflows_documents_search.sql`: reapertura e historial de aprobación de clientes, nombres administrativos separados y expediente legal versionado con archivado lógico.
- `algocredito_upgrade_026_loan_products_guarantees_collections_workouts.sql`: productos crediticios por empresa, snapshots históricos, garantes, garantías, cobranza, reestructuraciones/refinanciamientos y reversos financieros.
- `algocredito_upgrade_027_notifications_reports.sql`: notificaciones internas configurables, outbox asíncrono, destinatarios por empresa y permisos de reportes operativos/financieros.
- `algocredito_upgrade_028_central_tenant_policies.sql`: políticas empresariales centrales, versionadas y aplicadas mediante snapshots.
- `algocredito_upgrade_029_rejected_client_lifecycle.sql`: archivo, restauración, anonimización y purga segura de clientes rechazados.
- `algocredito_upgrade_030_notification_preferences.sql`: eventos obligatorios, anticipación configurable y preferencias individuales de notificaciones por tenant.
- `algocredito_upgrade_031_amortization_schedule_views.sql`: componentes exactos de las asignaciones de pago para cronograma original, vigente y ejecución real.
- `algocredito_upgrade_032_amortization_voided_backfill.sql`: corrige la reconstrucción histórica para que un pago revertido no consuma componentes del siguiente pago confirmado.
- `algocredito_upgrade_033_portfolio_aging.sql`: rangos configurables de antigüedad de cartera y snapshots diarios idempotentes por préstamo y moneda.
- `algocredito_verify_033_portfolio_aging.sql`: valida migración, continuidad de rangos y RLS forzado.
- `algocredito_upgrade_034_portfolio_segmentation_assignments.sql`: segmentos guardados, destinos operativos, trabajos masivos e historial de responsables.
- `algocredito_verify_034_portfolio_segmentation_assignments.sql`: valida tablas, restricciones, RLS y aislamiento del módulo.
- `algocredito_upgrade_035_monthly_collection_goals.sql`: metas mensuales por empresa, moneda, responsable o cartera, con cohortes y progreso histórico inmutables.
- `algocredito_verify_035_monthly_collection_goals.sql`: valida tablas, idempotencia, RLS y aislamiento del módulo.
- `algocredito_preflight_037_collection_goal_attribution.sql`: clasifica pagos históricos según la evidencia disponible sin modificar información.
- `algocredito_upgrade_037_collection_goal_attribution.sql`: separa quién registró, quién cobró y el responsable histórico; habilita el cálculo retroactivo de metas sin depender del corte vigente.
- `algocredito_verify_037_collection_goal_attribution.sql`: valida columnas, claves y clasificación de atribuciones.
- `algocredito_preflight_038_strict_monthly_goals.sql`: reporta metas heredadas cuyo período no cubre exactamente el mes.
- `algocredito_upgrade_038_strict_monthly_goals.sql`: exige meses calendario completos y mantiene compatibilidad segura con inserciones de pagos anteriores a la separación de registrador/cobrador.
- `algocredito_verify_038_strict_monthly_goals.sql`: valida el constraint mensual, el trigger de compatibilidad y el registro de migración.
- `algocredito_upgrade_039_secure_geolocation_foundation.sql`: configuración opt-in por tenant, capturas versionadas de clientes, garantías y visitas, permisos, sesión vinculada y RLS.
- `algocredito_verify_039_geolocation.sql`: valida migración, política deshabilitada, límites de coordenadas, sesión compuesta, permisos y RLS.
- `algocredito_upgrade_040_named_geolocation_records.sql`: permite varias ubicaciones vigentes por cliente usando nombres normalizados y conserva el versionado.
- `algocredito_verify_040_named_geolocation_records.sql`: valida nombres obligatorios, reemplazo del índice anterior y soporte de múltiples ubicaciones.
- `algocredito_preflight_041_branches.sql`: diagnostica tenants, destinos heredados y relaciones antes del módulo de sucursales.
- `algocredito_upgrade_041_branches.sql`: sucursales relacionales, alcance M:N de usuarios, backfill, transferencias, metas e integración analítica.
- `algocredito_upgrade_042_branch_scope_defaults.sql`: defaults compatibles para flujos heredados que todavía no indican sucursal.
- `algocredito_upgrade_043_branch_request_rls.sql`: alcance restrictivo por sucursal y conservación de la sucursal de recepción de pagos.
- `algocredito_upgrade_044_default_branch_for_new_tenants_and_users.sql`: crea la principal y asigna nuevos usuarios después del backfill.
- `algocredito_upgrade_045_branch_audit_scope.sql`: añade la sucursal histórica a eventos de auditoría cuando existe evidencia determinística.
- `algocredito_upgrade_046_branch_audit_rls.sql`: restringe la lectura operativa de auditoría al alcance autorizado.
- `algocredito_upgrade_047_default_assignment_branch_audit.sql`: conserva la sucursal en nuevas asignaciones automáticas de usuarios.
- `algocredito_upgrade_048_payment_methods.sql`: amplía métodos y canales de pago sin perder compatibilidad histórica.
- `algocredito_preflight_049_cash_reconciliation.sql`: reporta sucursales, pagos heredados y dependencias antes de crear caja.
- `algocredito_upgrade_049_cash_reconciliation.sql`: cajas, jornadas, movimientos, declaraciones, diferencias, ajustes posteriores y vínculo transaccional con pagos.
- `algocredito_verify_049_cash_reconciliation.sql`: valida migración, tablas, columnas, métodos predeterminados, cajas principales y RLS por tenant.
- `algocredito_upgrade_050_cash_evidence_files.sql`: evidencias privadas y analizadas para pagos y cierres, sin URLs arbitrarias.
- `algocredito_verify_050_cash_evidence_files.sql`: valida tabla, constraints y RLS de evidencias.
- `algocredito_upgrade_051_owner_direct_cash_closure.sql`: permite al propietario cerrar directamente su propia jornada, sin autoaprobación ni revisión obligatoria.
- `algocredito_verify_051_owner_direct_cash_closure.sql`: valida el estado auditable de cierre directo y desactiva la opción heredada de autoaprobación.
- `test_cash_reconciliation.sql`: prueba transaccional real de apertura, duplicidad, importes y RLS; siempre termina en `ROLLBACK`.
- `algocredito_verify_041_branches.sql` a `algocredito_verify_047_default_assignment_branch_audit.sql`: verificaciones incrementales.
- `test_branches.sql`: prueba transaccional con PostgreSQL real para defaults, alcance, pagos, códigos por tenant y relaciones cruzadas.
- `test_collection_goals.sql`: prueba transaccional con PostgreSQL real para confirmados, componentes, reversos, asignación histórica e aislamiento; siempre termina en `ROLLBACK`.
- `algocredito_upgrade_036_weighted_portfolio_interest_rate.sql`: metadatos contractuales comparables y snapshots idempotentes para tasa ponderada.
- `algocredito_verify_036_weighted_portfolio_interest_rate.sql`: valida migración, tablas y RLS forzado.
- `test_portfolio_weighted_rate.sql`: prueba decimal de ponderación, monedas, pagos, pagados, refinanciamientos, exclusiones e idempotencia.

## Instalación limpia recomendada

Instalador lee `algocredito_baseline.json`, verifica checksum y restaura el
artefacto versionado dentro de una sola transacción. Ejemplo manual de
diagnóstico, no sustituto de `install.sh`:

```bash
createdb algocredito
sha256sum --check algocredito_baseline_v147.backup.sha256
pg_restore --exit-on-error --single-transaction --no-owner --no-privileges \
  --dbname=algocredito algocredito_baseline_v147.backup
```

No ejecutes `algocredito_install.sql` ni upgrades históricos después. Baseline
contiene resultado estructural final y `schema_migrations` registra solo lo que
ocurrió: baseline aplicado, checksum de esquema y fecha real. Upgrades futuros
se registran como filas posteriores.

Para regenerar snapshot tras cada cambio de esquema, desde un estado
canónico reconstruido en un PostgreSQL efímero a partir del repositorio:

```bash
../../deployment/scripts/build-baseline-from-history.sh
```

No se genera desde una base de trabajo. Los baselines v112 y v116 salieron de
la base de desarrollo y arrastraron el rastro de sus borradores —columnas
añadidas después con ALTER, dos CHECK que nunca llegaron— hasta que la matriz
de migraciones lo detectó. El generador de bajo nivel sigue disponible para
diagnóstico:

```bash
SOURCE_DATABASE_URL='postgresql://usuario:clave@host:5432/algocredito' \
  ../../deployment/scripts/build-clean-install-backup.sh
```

Script prueba restauración real, genera ledger de baseline, vuelve a producir
artefacto final y solo publica manifiesto cuando versión, checksums, planes y
ausencia de datos operativos quedan verificados.

Aplicación y verificación de geolocalización:

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_039_secure_geolocation_foundation.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_039_geolocation.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_040_named_geolocation_records.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_040_named_geolocation_records.sql
```

Aplicación incremental del módulo de sucursales:

```bash
for version in \
  041_branches \
  042_branch_scope_defaults \
  043_branch_request_rls \
  044_default_branch_for_new_tenants_and_users \
  045_branch_audit_scope \
  046_branch_audit_rls \
  047_default_assignment_branch_audit
do
  /Library/PostgreSQL/15/bin/psql \
    "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
    -v ON_ERROR_STOP=1 \
    -f "algocredito_upgrade_${version}.sql"
done

for verification in \
  algocredito_verify_041_branches.sql \
  algocredito_verify_042_branch_scope_defaults.sql \
  algocredito_verify_043_branch_request_rls.sql \
  algocredito_verify_044_default_branch_for_new_tenants_and_users.sql \
  algocredito_verify_045_branch_audit_scope.sql \
  algocredito_verify_046_branch_audit_rls.sql \
  algocredito_verify_047_default_assignment_branch_audit.sql
do
  /Library/PostgreSQL/15/bin/psql \
    "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
    -v ON_ERROR_STOP=1 \
    -f "$verification"
done

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f test_branches.sql
```

Aplicación incremental de Caja y conciliación:

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_048_payment_methods.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_preflight_049_cash_reconciliation.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_049_cash_reconciliation.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_049_cash_reconciliation.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_050_cash_evidence_files.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_050_cash_evidence_files.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_051_owner_direct_cash_closure.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_051_owner_direct_cash_closure.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f test_cash_reconciliation.sql
```

Aplicación incremental del módulo de antigüedad:

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_033_portfolio_aging.sql
```

Aplicación incremental del módulo de segmentación y asignación:

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_034_portfolio_segmentation_assignments.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_034_portfolio_segmentation_assignments.sql
```

Aplicación incremental del módulo de metas mensuales:

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_035_monthly_collection_goals.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_035_monthly_collection_goals.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_preflight_037_collection_goal_attribution.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_037_collection_goal_attribution.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_037_collection_goal_attribution.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_preflight_038_strict_monthly_goals.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_038_strict_monthly_goals.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_038_strict_monthly_goals.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f test_collection_goals.sql
```

Aplicación incremental de tasa ponderada:

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_036_weighted_portfolio_interest_rate.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_036_weighted_portfolio_interest_rate.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f test_portfolio_weighted_rate.sql
```

Los respaldos completos incluyen los datos que existían al crearlos. El archivo
de instalación crea una base nueva sin organizaciones ni préstamos, pero
incluye los planes iniciales.

El diseño utiliza una identidad global en `users`, empresas en
`organizations`, y la relación usuario-empresa-rol en `memberships`. Todos los
datos financieros contienen `tenant_id` y están protegidos por Row-Level
Security.

## Recuperación legacy: snapshot `.backup`

> Esta sección documenta recuperación de instalaciones antiguas. No es un
> camino soportado para una instalación nueva ni sustituye `migrate.sh`.

Primero crea el usuario y la base:

```bash
/Library/PostgreSQL/15/bin/psql -U postgres
```

```sql
CREATE USER algocredito WITH PASSWORD 'TU_CLAVE_SEGURA';
CREATE DATABASE algocredito OWNER algocredito;
\q
```

Restaura:

```bash
/Library/PostgreSQL/15/bin/pg_restore \
  --dbname="postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  --no-owner \
  --no-privileges \
  algocredito_full.backup
```

Después del respaldo personalizado, aplica el diseño actualizado:

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -f algocredito_upgrade_002.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_003_security.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_004_roles_permissions.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_005_password_controls.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_006_principal_prepayments.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_007_audit_center.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_008_profile_company_policies.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_009_audit_retention.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_010_trial_currency_history.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_011_session_policies.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_012_revocable_jwt_sessions.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_013_client_approval_mobile_collections.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_014_reusable_access_schedules.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_015_payment_dates_and_receipts.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_016_dpop_bound_sessions.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_017_legacy_payment_receipts.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_018_financial_integrity_and_payment_voids.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_019_role_tenant_isolation.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_020_admin_payment_void_permission.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_021_totp_mfa.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_preflight_022_identity_clients_trial.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_022_identity_clients_trial_limits.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_preflight_023_documents_contracts_disbursement.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_023_documents_contracts_disbursement.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_preflight_024_deployment_usernames.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_024_deployment_usernames.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_025_workflows_documents_search.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_026_loan_products_guarantees_collections_workouts.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_027_notifications_reports.sql

```

## Recuperación legacy: snapshot `.sql`

Después de crear el usuario y la base:

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -f algocredito_full.sql
```

Este archivo ejecuta automáticamente `algocredito_upgrade_002.sql` y
`algocredito_upgrade_003_security.sql`, `algocredito_upgrade_004_roles_permissions.sql`
y `algocredito_upgrade_005_password_controls.sql` y
`algocredito_upgrade_006_principal_prepayments.sql` y
`algocredito_upgrade_007_audit_center.sql` y
`algocredito_upgrade_008_profile_company_policies.sql` y
`algocredito_upgrade_009_audit_retention.sql` y
`algocredito_upgrade_010_trial_currency_history.sql` y
`algocredito_upgrade_011_session_policies.sql` y
`algocredito_upgrade_012_revocable_jwt_sessions.sql` y
`algocredito_upgrade_013_client_approval_mobile_collections.sql` y
`algocredito_upgrade_014_reusable_access_schedules.sql` y
`algocredito_upgrade_015_payment_dates_and_receipts.sql` y
`algocredito_upgrade_016_dpop_bound_sessions.sql` y
`algocredito_upgrade_017_legacy_payment_receipts.sql` y
`algocredito_upgrade_018_financial_integrity_and_payment_voids.sql` y
`algocredito_upgrade_019_role_tenant_isolation.sql` y
`algocredito_upgrade_020_admin_payment_void_permission.sql`,
`algocredito_upgrade_021_totp_mfa.sql` y
`algocredito_upgrade_022_identity_clients_trial_limits.sql` y
`algocredito_upgrade_023_documents_contracts_disbursement.sql` y
`algocredito_upgrade_024_deployment_usernames.sql` y
`algocredito_upgrade_025_workflows_documents_search.sql` y
`algocredito_upgrade_026_loan_products_guarantees_collections_workouts.sql` y
`algocredito_upgrade_027_notifications_reports.sql`,
por lo que todos
deben permanecer en la misma carpeta.

## Instalación limpia automatizada

```bash
sudo ./install.sh --answers /ruta/install.answers   # desde la carpeta del paquete
```

El instalador invoca `migrate.sh`, valida `algocredito_baseline.json` y restaura
el baseline v91. No ejecuta `algocredito_install.sql` ni reproduce la historia.

## Actualizar una base anterior

El flujo soportado crea y valida el respaldo antes de aplicar pendientes:

```bash
sudo ./update.sh    # desde la carpeta del paquete (ver deployment/OPERACION.md)
```

Si una pendiente es destructiva, la actualización rolling se detiene. Después de
planificar la indisponibilidad y revisar el respaldo:

```bash
sudo ./update.sh --maintenance-window
```

Los comandos siguientes se conservan solo como referencia histórica; no deben
usarse como runbook de actualización:

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -f algocredito_upgrade_002.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_003_security.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_004_roles_permissions.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_005_password_controls.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_006_principal_prepayments.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_007_audit_center.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_008_profile_company_policies.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_009_audit_retention.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_010_trial_currency_history.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_011_session_policies.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_012_revocable_jwt_sessions.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_013_client_approval_mobile_collections.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_014_reusable_access_schedules.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_015_payment_dates_and_receipts.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_016_dpop_bound_sessions.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_017_legacy_payment_receipts.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_018_financial_integrity_and_payment_voids.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_019_role_tenant_isolation.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_020_admin_payment_void_permission.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_021_totp_mfa.sql

# Ejecuta primero el reporte. Las secciones 1, 3 y 4 deben quedar sin conflictos.
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_preflight_022_identity_clients_trial.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_022_identity_clients_trial_limits.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_preflight_023_documents_contracts_disbursement.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_023_documents_contracts_disbursement.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_preflight_024_deployment_usernames.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_024_deployment_usernames.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_025_workflows_documents_search.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_026_loan_products_guarantees_collections_workouts.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_027_notifications_reports.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_028_central_tenant_policies.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_029_rejected_client_lifecycle.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_030_notification_preferences.sql
```

La actualización 003 retira permisos al rol genérico `PUBLIC` y vuelve a
activar `ENABLE/FORCE ROW LEVEL SECURITY` en todas las tablas financieras.
La actualización 004 conserva todos los usuarios y asigna a cada membresía su
rol equivalente dentro de la empresa.
La actualización 005 agrega el control de cambio obligatorio de contraseña y
una versión de autenticación que invalida sesiones anteriores.
La actualización 006 conserva los cobros existentes como pagos de cuota y
habilita abonos a capital con recálculo transaccional del calendario.
La actualización 007 conserva la auditoría anterior, agrega el identificador
de solicitud, la IP y el agente del navegador, y concede `audit.view` a los
roles Administrador existentes. Propietario recibe siempre todos los permisos.
La actualización 008 agrega los datos de empresa, requisitos de clientes,
límites y valores predeterminados de préstamos, la política de abonos a capital
y los permisos `organization.view` y `organization.manage`.
La actualización 009 elimina inmediatamente los eventos de auditoría con más
de 30 días. El backend repite esa limpieza una vez al día.
La actualización 010 conserva en cada préstamo y pago la moneda utilizada,
evita combinar monedas dentro de un mismo préstamo y marca como vencidas las
pruebas cuyo instante de finalización ya pasó.
La actualización 011 inicia cada preferencia de sesión en 4 horas, permite a
la empresa definir un máximo entre 1 y 8 horas y agrega un horario semanal
basado en la zona horaria de la empresa. PostgreSQL impide guardar una
preferencia individual mayor que el máximo y ajusta las preferencias si éste
se reduce.
La actualización 012 crea `auth_sessions`. Cada JWT nuevo referencia una fila
activa mediante un UUID único. Cerrar sesión, desactivar una membresía,
restablecer una contraseña o cerrar un dispositivo marca la fila como revocada,
por lo que el backend rechaza inmediatamente incluso una copia del JWT.
La actualización 013 conserva el estado operativo de clientes y agrega un
estado independiente de aprobación, autor, revisor y cartera asignada. También
incorpora claves idempotentes, huella de la solicitud, dispositivo, ubicación
opcional y referencias de evidencias para sincronizar cobros móviles sin
duplicarlos.
La actualización 014 conserva el horario empresarial anterior como
predeterminado, agrega horarios reutilizables y permite asignaciones y
excepciones temporales. Los horarios desactivados permanecen en el historial y
sus usuarios utilizan automáticamente el predeterminado.
La actualización 015 valida fechas de pago con ISO 8601 y zona horaria,
aplica la fecha operativa de la empresa a los vencimientos y conserva un
snapshot inmutable de cada recibo nuevo para visualizarlo, imprimirlo o
regenerar su PDF sin recalcular el pasado.
La actualización 016 revoca las sesiones antiguas no vinculadas, agrega la
clave pública y su thumbprint a `auth_sessions`, guarda solo hashes de refresh
tokens rotativos y reserva los `jti` DPoP para bloquear su reutilización.
La actualización 017 crea una copia persistida para pagos anteriores que no
tenían recibo. Conserva únicamente datos demostrables y marca como no
disponibles la distribución, saldos y cuotas históricas que no fueron guardadas.
La actualización 018 agrega snapshots previos a cada pago, metadatos de
anulación, referencias históricas de cuotas y el permiso `payments.void`.
Permite revertir el último pago confirmado sin borrar el original y restaura
préstamo y cronograma dentro de una sola transacción.
La actualización 022 normaliza correo y username de las cuentas de acceso y
los hace únicos globalmente. Para clientes, la unicidad permanece dentro de la
empresa y distingue cédula de pasaporte y país emisor. También conserva una
fila de uso por cada préstamo creado durante la prueba: pagar, cancelar, cerrar
o eliminar posteriormente el préstamo no libera el cupo. No existe una
exención administrativa ordinaria; una corrección futura deberá ser una
operación exclusiva de plataforma, justificada y auditada.
La actualización 028 conserva las políticas actuales de cada empresa como la
versión 1, agrega una única versión vigente por tenant y guarda su snapshot en
clientes y préstamos. También registra aprobaciones distintas por usuario y
revisión para aplicar doble aprobación sin sobrescribir decisiones anteriores.
La actualización 029 permite archivar y restaurar clientes rechazados, conserva
una tumba técnica no sensible para anonimización o purga y aplica 30 días de
retención predeterminada. La eliminación definitiva no usa cascadas: PostgreSQL
la bloquea si queda cualquier relación financiera, documental, legal u
operativa.
El punto 2 del preflight es informativo: como `username` es nuevo, muestra los
candidatos derivados del correo que recibirán un sufijo estable para evitar
colisiones. No modifica el nombre ni el correo del usuario.

Para ejecutar la comprobación SQL de integridad contra una base de desarrollo:

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f test_financial_integrity.sql
```

En Windows, ejecuta los mismos programas desde la carpeta `bin` de PostgreSQL,
por ejemplo `C:\Program Files\PostgreSQL\15\bin`.
## Verificación de notificaciones y reportes

Después de aplicar el upgrade 027 puedes validar deduplicación, RLS y consultas
financieras contra PostgreSQL real:

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_027_notifications_reports.sql
```

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_030_notification_preferences.sql
```

La verificación abre una transacción temporal para el evento de prueba y ejecuta
`ROLLBACK`, por lo que no conserva datos de prueba.

## Tabla de amortización

Aplica el upgrade 031 antes de desplegar el frontend que muestra el desglose por
cuota:

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_031_amortization_schedule_views.sql
```

La migración conserva pagos y asignaciones existentes, reconstruye sus
componentes dentro del contexto RLS de cada tenant y agrega restricciones que
impiden que el desglose difiera del monto asignado.

Después aplica el correctivo 032:

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_032_amortization_voided_backfill.sql
```

## Push móvil

La actualización 079 registra dispositivos vinculados a `auth_sessions`
móviles y crea una cola de entrega independiente de la bandeja. Los tokens
llegan cifrados desde la API; ambas tablas fuerzan RLS por empresa.

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_079_mobile_push.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_079_mobile_push.sql
```

## Índices de los listados paginados

La actualización 080 añade el índice que usan los listados desde que piden
una página en lugar de la tabla entera. Solo crea un índice: no altera
ninguna fila y se puede aplicar sobre una base en producción con datos.

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_080_listing_indexes.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_080_listing_indexes.sql
```

Para medir con volumen —`algocredito_perf_seed.sql` y `algocredito_perf_bench.sql`,
o `npm run bench:perf` desde la API— ver
`backend/docs/RENDIMIENTO_Y_RESPALDOS.md`.

## Motivos de caja alineados con el resto

La actualización 081 baja a tres caracteres los cuatro motivos de caja que la
migración 076 no alcanzó: viven dentro de restricciones compuestas que además
describen el estado de la fila, con el texto envuelto en un `COALESCE`, y por
eso no tenían la forma que la 076 buscaba.

Relajar un `CHECK` nunca puede fallar sobre datos existentes.

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_081_reason_minimum_cash.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_081_reason_minimum_cash.sql
```

El detalle de qué umbral corresponde a cada familia de texto está en
`backend/docs/REGLAS_COMPARTIDAS.md`.

## Huella de cada migración

La actualización 082 añade a `schema_migrations` la huella `sha256` del
archivo con el que se aplicó cada migración, y `migrate.sh` la compara antes
de saltarse una ya registrada.

El agujero que cierra: el script decide por **número de versión** y nunca
reejecuta lo aplicado. Editar una migración después de aplicarla dejaba la
corrección en el repositorio sin que llegara a la base, en silencio.

Las columnas admiten nulos a propósito. Las migraciones aplicadas antes de la
082 no tienen huella y no se puede reconstruir con qué texto corrieron;
`migrate.sh` las sella la primera vez que las recorre, y desde ahí cualquier
edición se detecta. Una huella sellada después de `applied_at` significa
«observada», no «verificada en origen», y eso se ve en la propia tabla.

Si una migración ya aplicada cambia, el despliegue **se detiene**:

```text
ERROR: algocredito_upgrade_079_mobile_push.sql cambió después de haberse aplicado.
  huella en la base:  0918dc0c...
  huella del archivo: 8bda2464...
```

Lo correcto entonces es escribir una migración nueva con la corrección. No
existe una variable para sobrescribir o volver a sellar una huella distinta:
incluso un cambio cosmético en una migración aplicada debe publicarse como una
nueva migración o dejar intacto el archivo histórico.

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_082_migration_checksums.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_082_migration_checksums.sql
```

## Código visible del cliente

La actualización 083 añade `clients.client_code`, el identificador corto con
el que se nombra a un cliente por teléfono o en una hoja impresa. Hacía falta
desde que la identificación fiscal es opcional: un cliente sin cédula ni RNC
no tenía ningún dato breve con el que referirse a él.

Sigue el patrón de `loans.loan_number` —`CLI-2026-DD04B4A1B5`— y la API lo
genera con `referenceNumber('CLI')` al dar de alta. No es correlativo a
propósito: un correlativo obliga a serializar las altas y revela cuántos
clientes tiene la empresa.

**El relleno recorre las empresas una por una.** `clients` fuerza
`ROW LEVEL SECURITY` y eso alcanza al dueño de la tabla: un `UPDATE` global
sin `app.tenant_id` no falla, simplemente no toca ninguna fila y la migración
parece haber funcionado. Es el mismo patrón que ya usa la migración 040.

El script de verificación distingue los clientes anteriores a la migración
—que el relleno tenía que cubrir, y si falta alguno falla— de los creados
después, que pueden no tener código si la API todavía no se ha desplegado. Esa
ventana es normal: el orden correcto es migrar primero y desplegar después.

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_083_client_code.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE_SEGURA@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_083_client_code.sql
```

## Suscripciones móviles verificadas (085)

Aplica y valida:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_085_mobile_saas_subscriptions.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_085_mobile_saas_subscriptions.sql
```

Los IDs reales se crean primero en App Store Connect/Play Console y luego se
mapean; nunca se inventan en Flutter:

```sql
INSERT INTO plan_store_products (plan_id, platform, product_id, billing_cycle)
SELECT id, 'APP_STORE', 'ID_REAL_APPLE', 'MONTHLY'
FROM plans WHERE code = 'PROFESSIONAL';

INSERT INTO plan_store_products (plan_id, platform, product_id, billing_cycle)
SELECT id, 'GOOGLE_PLAY', 'id_real_google', 'MONTHLY'
FROM plans WHERE code = 'PROFESSIONAL';
```

Existe una fila por plan, plataforma y ciclo. Intenciones/eventos fuerzan RLS;
tokens y JWS no se persisten, solo huellas SHA-256. El índice global de
webhooks guarda únicamente proveedor, hash opaco y tenant para enrutar eventos
sin sesión; no usa funciones privilegiadas ni desactiva RLS.

## Contrato anual AlgoBack (111)

La migración 111 conserva `precio_anual` de `GET /api/w/planes` como dato
autoritativo tanto en el catálogo proyectado como en cada snapshot de
entitlement. Así la API nunca reconstruye el total anual a partir del
equivalente mensual. No cambia RLS, autoridad financiera ni lógica de cobro.

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_preflight_111_algoback_annual_price.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_111_algoback_annual_price.sql
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_verify_111_algoback_annual_price.sql
```

## Corte diario: serialización operativa (149)

149 extiende las guardas existentes de pagos/desembolsos067 y efectivo118,
sin tablas, saldos ni backfill. Writers comparten cerrojo tenant/date hasta
COMMIT/ROLLBACK; el backend de close/reopen toma exclusivo antes del snapshot.
Un writer que espera a un cierre relee CLOSED y se rechaza. La función nueva
es SECURITY INVOKER con tenant validado y search_path acotado; no amplía
privilegios runtime. Preflight y verify149 acompañan el upgrade inmutable.

Baseline vigente v149 fue construido desde historia canónica y probado en
fresh install/upgrade/repetibilidad y restore aislados. No implica que149
esté aplicado en la base local del usuario ni en producción. El código que
llama operational_day_lock_149 requiere upgrade149 por el flujo oficial;
no sustituirlo por un GRANT manual ni omitir compatibilidad/backup/health.

Ver [auditoría y pendientes](../backend/docs/OPERATIONAL_CLOSINGS_RECONCILIATION_AUDIT.md).
OCL-04 (scope parcial del snapshot diario) corregido con autorización explícita:
backend aplica transacción empresarial tras permiso+scope, sin modificar SQL,
preflight/verify ni baseline149.149→149. Base local148 sigue sin modificar;
el upgrade149 oficial continúa siendo prerrequisito del backend actual.

## Bandeja y outbox desacoplados (150)

150 cambia solo la relación `notifications.outbox_id → notification_outbox(id)`:
- de ON DELETE RESTRICT a ON DELETE SET NULL, con el mismo nombre y no
  diferible;
- la columna admite nulo.

Un aviso cuyo evento se purgó por retención conserva su contenido y queda sin
evento. El nulo no concede acceso: el acceso lo deciden el destinatario y el
recurso.

Lo que no cambia:
- no se crean tablas ni índices;
- no se borra nada ni hay backfill;
- no cambian RLS, permisos ni la relación de las entregas push;
- se conserva la unicidad `(outbox_id, recipient_user_id)`.

El preflight es de solo lectura. Exige la relación esperada, que ninguna otra
tabla dependa del outbox y que ningún aviso apunte a un evento de otra empresa.

El upgrade es repetible. El verify comprueba:
- la clave y la nulabilidad;
- la unicidad;
- la relación push en cascada;
- la RLS forzada.

El ALTER valida los avisos existentes con un cerrojo breve sobre la bandeja.

Baseline vigente v150, construido desde historia canónica y probado con:
- `upgrade-149-150.test.sh`: datos iguales, preflight entre empresas y runtime
  real;
- instalación limpia, matriz y restore.

El código de retención (13.3) lee la clave del catálogo. Si una base sigue con
RESTRICT, no intenta purgar eventos con avisos.

## Poda segura de la bandeja (151)

151 reemplaza solo `prune_notifications_075(uuid, uuid, integer)`, con la
misma firma y el mismo retorno. No borra avisos con entregas push PENDING,
PROCESSING o FAILED reintentables. Es SECURITY INVOKER, tiene `search_path`
fijo y PUBLIC pierde EXECUTE (`runtime-privileges.sql` lo reaplica tras un
restore).

El preflight exige la definición original de la 075 o la ya corregida, por
huella. El verify comprueba la definición y sus propiedades, no los
privilegios, que se otorgan después del verify.

Baseline v151. El `.backup` no se versiona (`.gitignore`): se regenera con
`build-baseline-from-history.sh`. El `schemaSha256` es reproducible, pero el
SHA-256 del archivo cambia en cada generación. Desde un clon limpio, el
empaquetado necesita el archivo original o una decisión de distribución
(ver 13.4).

## Baselines reproducibles desde un checkout limpio (DEPLOY-02)

El `.backup` no se versiona (`.gitignore`), y su SHA-256 completo cambia en
cada generación: las migraciones siembran marcas de tiempo y UUID aleatorios,
y `pg_dump` sella su hora.

Lo reproducible, y lo que se versiona, es la huella semántica:
- `schemaSha256`: esquema, RLS, políticas, funciones y restricciones, como
  siempre;
- `dataSha256`: datos iniciales sin marcas de tiempo ni UUID que no sean
  clave foránea. Una clave foránea uuid se sustituye por la fila a la que
  apunta (`deployment/scripts/lib/baseline-data-fingerprint.sql`).

Dónde están:
- el manifiesto (`algocredito_baseline.json`) lleva las dos huellas;
- `algocredito_baseline_fingerprints.json` las registra para cada baseline
  publicado, y el generador añade el nuevo al publicarlo.

Privilegios y dueño no viajan en el baseline (`--no-owner
--no-privileges`): los aplica `runtime-privileges.sql` sobre el mismo
esquema.

**Reconstruir un baseline.**
`deployment/scripts/regenerate-baseline.sh [--version NNN] --install | --output-dir DIR`
lo reconstruye desde la historia canónica (`BASELINE_TARGET_VERSION` en los
generadores) y solo lo acepta si las dos huellas coinciden con las
registradas.
- `--install` lo deja en `database/` con un sello local
  `*.backup.regenerated.sha256` (ignorado). Nunca sobrescribe un baseline
  existente.
- Las pruebas verifican con `app_baseline_artifact_verified`: vale el
  SHA-256 publicado o ese sello.

**Empaquetado.** Si falta el `.backup`, `build-artifact.sh database` lo
reconstruye y exige las mismas huellas que el manifiesto. El paquete lleva
entonces el SHA-256 del artefacto regenerado en su propio manifiesto y en
`SHA256SUMS`; el repositorio no cambia. Un `.backup` presente con otro
SHA-256 sigue fallando.

**Versiones reproducibles.** Verificado el 2026-10-09: de la 140 a la 151.
- De la 120 a la 137 el esquema coincide, pero los datos iniciales no: se
  generaron con otro proceso.
- La 105 y la 106 son anteriores al catálogo que exige el generador.

Las pruebas de upgrade desde esas versiones siguen necesitando el artefacto
original.


## Rondas históricas de cierres — migración152

La autoridad actual de schema/baseline es [PROJECT_STATE](../docs/PROJECT_STATE.md).
`algocredito_upgrade_152_operational_closing_rounds.sql`, su preflight y verify
son aditivos: archivo de snapshots confirmados y reaperturas vinculadas, FK
compuestos/UNIQUE, RLS/FORCE RLS, trigger de captura atómica y guardas append-only.
`operational_day_closures` conserva estado actual y todas sus fotos anteriores
existentes se copian exactas como LEGACY/0; ordinal anterior desconocido.
No reconstruye cierres ya sobrescritos ni recalcula importes. Publicados/listos
1–151 intactos. Baseline152 generado desde historia y restaurado por flujo canónico;
el151 anterior se conserva. El backup ignorado puede regenerarse mediante
el mecanismo existente y sus fingerprints registrados.

Upgrade usa rol migrator; runtime no es owner/SUPERUSER/BYPASSRLS y solo lee
las nuevas tablas. `runtime-privileges.sql` reaplica ACL tras restore sin
privilegios. Las únicas inserciones ordinarias de evidencia provienen del
trigger acotado de la transición existente, con tenant explícito y search_path
fijo. Backup administrativo de solo lectura no equivale a runtime.

Pruebas desechables:

```sh
bash deployment/tests/upgrade-151-152.test.sh
bash deployment/tests/fresh-install.test.sh
bash deployment/tests/migrate-empty-database.test.sh
bash deployment/tests/backup-restore-runtime.test.sh
bash deployment/tests/migration-matrix.test.sh
```

Recuperación con backup/restore oficial y verificaciones de contenido/identidad,
ACL y schema antes de habilitar servicio; código rollback debe ser compatible.
No DOWN ni borrar rondas posteriores para volver a151. Si hubo confirmaciones
nuevas en152, conservar respaldo/evidencia 152; restaurar151 no preserva esas
rondas. No procedimiento de reparación automática ni escrituras en base local.
[Autorización, evidencia y límites](../backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md#x-audit152--historical-closing-rounds--immutable-snapshot-preservation).

## Compatibilidad histórica verificable — Audit16.3

Consulta el inventario sin acceder a una base:

```bash
python3 deployment/scripts/lib/baseline-compatibility.py inventory database
```

`algocredito_baseline_compatibility.json` complementa el manifiesto y el registro
de fingerprints existentes; no sustituye ninguno. Su destino y el digest del
inventario SQL deben coincidir. `migrate.sh` lo consulta antes de escribir, y
el empaquetador incluye ambos catálogos. El comando no actualiza evidencia.

Soporte demostrado en Audit16.3: instalación limpia del baseline vigente;
originales/reconstrucciones equivalentes 140–152 hacia schema 152; historia
canónica original 1 y ledger 2 hacia 152. Las demás rutas quedan NOT VERIFIED /
BLOCKED, aunque existan sus originales. Las pruebas de la matriz histórica
que ejecutan SQL directamente no habilitan por sí solas el upgrade oficial.

105/106 requieren capacidades de generación posteriores;120/137 reconstruidos
no coinciden en datos iniciales. Sus originales locales tienen integridad
verificada, pero sus upgrades quedan sin certificar. No se demuestra que sean
migraciones incompatibles. Los seis sidecars97–102 carecen de registro semántico
y de binario local verificable. La ausencia de un original en otro checkout o
release debe consultarse allí: disponibilidad local no promete distribución.

No incorporar backups desconocidos. Para ampliar soporte: recuperar el
original auténtico verificable o reconstruir con el generador canónico; ejecutar
upgrade real con datos, rol no propietario y RLS, revisar el catálogo y actualizar
el informe Audit16.3. No modificar SQL histórico ni fingerprints para aprobar.
La matriz completa y los resultados están en
`deployment/reports/baseline-compatibility-evidence.json`.


## 155 — formatos comerciales por empresa

`algocredito_upgrade_155_commercial_numbering.sql` incorpora exclusivamente
commercial_numbering_formats y commercial_numbering_issues con RLS/FORCE RLS,
reservas inmutables y unicidad por tenant/módulo. No modifica tablas ni hechos
financieros existentes. Incluye preflight/verify y baseline155 reconstruido
desde la historia, preservando154. Producto1.3.39 sin cambio.
Se probó localmente en clústeres desechables, sin migrar bases persistentes.
[Diseño y pruebas](../backend/docs/numbering/design.md).


## 156 — próximo consecutivo comercial editable

Extiende únicamente las dos tablas de metadatos de155 con inicio, período y
generación, restricción de integridad e índice. No modifica tablas financieras
ni reescribe reservas. Preflight156 exige155; verify comprueba integridad, índice,
RLS y protección histórica. El borrador se corrigió durante RED/GREEN para ser
reejecutable antes de considerarse listo;155 y anteriores permanecen inmutables.
El baseline156 se reconstruye desde historia y preserva los artefactos155.
La base de desarrollo diagnosticada estaba en153. Se aplicaron154/155/156 con
la conexión existente, por instrucción explícita del usuario; verify posterior
PASS. Respaldo parcial del esquema/ledger, sin respaldo completo de datos por
FORCE RLS. El paso final de privilegios detectó runtime=dueño y quedó detenido;
no se modificaron roles ni RLS. Esta limitación está registrada en PROJECT_STATE.
No se altera producción. [Contrato](../backend/docs/numbering/design.md).


## 157 — numeración comercial de contratos

Extiende las restricciones de módulo de commercial_numbering_formats/issues con
CONTRACTS y permite reservas de hasta50 caracteres, como el campo existente de
loan_contracts. Un CHECK mantiene32 para los otros módulos. No altera tablas
financieras ni contratos existentes; incluye preflight, verify y baseline157
reconstruido desde historia. Artefactos y SQL hasta156 conservados. Producto1.4.0
sin cambios. [Contrato y alcance](../backend/docs/numbering/design.md).


## 158 — identidad de cajeros y series CJ/EG de la empresa

Autorización específica del Financial Core limitada a identidad de cajeros y
numeración de operaciones de caja. `cashier_identities_132.cashier_code` pasa a
varchar20 con un CHECK nuevo (`A-Z0-9_-`, 2–20, sin separador extremo); los
códigos existentes se conservan. `ensure_cashier_identity_158` asigna CAJ0001…
y la función132 delega. Los módulos CASH_INCOME/CASH_EGRESS se añaden a
commercial_numbering_formats/issues. `cash_sequence_legacy_codes` congela, una
sola vez y por tenant, los códigos CJ/EG históricos de payments, cash_movements,
cash_fund_deliveries, cash_transfers, cash_sessions y el último número de cada
contador por cajero: piso y colisión de la serie nueva, append-only, FORCE RLS
y UPDATE/DELETE/TRUNCATE rechazados también al dueño. No reescribe ningún código
ni importe; cash_cashier_sequences queda como evidencia y el runtime ya no la
escribe. Incluye preflight, verify, baseline158 reconstruido desde historia y
evidencia de compatibilidad158. SQL hasta157 intacto; producto1.4.0 sin cambios.
[Contrato y alcance](../backend/docs/numbering/design.md).

## 159 — protección de códigos originales de operaciones de Caja

Upgrade posterior autorizado: no modifica158 ni renumera filas existentes.
`cash_operation_identifier_guard_159` protege pagos/movimientos/entregas/
traspasos/jornadas. Procedencia xid8 y marca de provisional sin default ni backfill;
solo reserva fresca del mismo tenant/tipo/transacción autoriza primera asignación.
Transiciones, importes, FKs, cálculos y RLS financieros previos intactos.
Preflight/verify read-only; repetición conserva datos y procedencia. La migración
requiere maintenance; runtime no dueño no puede desactivar triggers. Un dueño con
DDL/superusuario queda fuera de esta garantía. Baseline159 reconstruido desde
historia, no desde DB de trabajo. [Informe](../deployment/reports/cash159-recertification-2026-10-17.md).
No se aplicó a la base local persistente ni a producción.

## 172 — alertas operativas de débitos automáticos

`algocredito_upgrade_172_customer_accounts_autodebit_alerts.sql` crea
`customer_account_autodebit_alerts` (una por ejecución y tipo, guarda de condición,
identidad inmutable, sin DELETE/TRUNCATE) y `customer_account_autodebit_alert_events`
(historia de solo añadir, un evento por versión), con FORCE RLS de empresa y RLS
restrictiva de sucursal en las alertas, y añade `overdue_alert_minutes` (15–1440, por
defecto 60) a la configuración de débitos automáticos. No toca tablas financieras ni
inventa alertas históricas. Preflight y verify de solo lectura; baseline v172 desde la
historia; 171 conservado. `runtime-privileges.sql` retira DELETE/TRUNCATE de las alertas y
UPDATE/DELETE/TRUNCATE de su historia. Prueba: `deployment/tests/upgrade-171-172-customer-accounts-autodebit-alerts.test.sh`.

## 173 — intereses de ahorro de cuentas de clientes

`algocredito_upgrade_173_customer_accounts_savings_interest.sql` crea las condiciones de
interés por producto (`account_product_interest_terms`, inmutables tras decidirse, sin
retroactividad, quien solicita no decide), devengos, acreditaciones, comprobantes MOV de
intereses, reversos y el registro de pasadas del worker, todos con FORCE RLS de empresa y RLS
restrictiva de sucursal donde hay cuenta. Funciones de cálculo `customer_account_interest_*_173`
(invoker, `search_path` fijo) y guardas que recalculan el bruto, exigen contigüidad y suma
exacta, el ejecutor técnico en los períodos regulares y el cierre sin interés pendiente
(`ACCOUNT_INTEREST_PENDING`). Amplía con el mismo nombre y todos sus valores previos las
restricciones y guardas contables y de pasivo (operaciones `ACCOUNT_INTEREST_ACCRUAL` y
`ACCOUNT_INTEREST_CREDIT`, roles `CUSTOMER_SAVINGS_INTEREST_EXPENSE` y
`CUSTOMER_SAVINGS_INTEREST_PAYABLE`, origen de pasivo y unicidad MOV) y habilita
`INTEREST_CREDIT`. No crea cuentas contables ni condiciones: sin roles ni condiciones aprobadas
no hay intereses. Preflight y verify de solo lectura; baseline v173 desde la historia; 172
conservado. `runtime-privileges.sql` retira DELETE/TRUNCATE de las tablas nuevas y
UPDATE/DELETE/TRUNCATE de los comprobantes. Prueba:
`deployment/tests/upgrade-172-173-customer-accounts-savings-interest.test.sh`.
