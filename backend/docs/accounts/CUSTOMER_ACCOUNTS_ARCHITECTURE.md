# Cuentas de Clientes — arquitectura cerrada y fase 1 (revisión 3)

Estado: **FASE 1 IMPLEMENTADA Y VALIDADA LOCALMENTE — NO VALIDADA EN PRODUCCIÓN.**
Autorizada por el propietario el 2026-10-17 según la sección 12. Resultado,
pruebas y bloqueos vigentes en la [sección 13](#13-implementación-local-de-la-fase-1-2026-10-18).
Sin cambios en bases persistentes ni producción; sin commit, push, tag ni deploy.

Fecha: 2026-10-17. Esta revisión incorpora las decisiones aprobadas por el
propietario y sustituye a la revisión 2. La
[propuesta de ahorro original](../savings/SAVINGS_ARCHITECTURE_PHASE1.md) se
conserva como evidencia del diagnóstico y de los flujos monetarios futuros.
No es asesoría legal.

---

## 0. Versión y schema vigentes (detectados antes de proponer migración)

| Elemento | Valor |
| --- | --- |
| HEAD | `53acbeb` — release AlgoCrédito 1.4.2 |
| Producto (`backend`/`frontend` `package.json`) | 1.4.2 |
| Schema del repositorio / baseline / `EXPECTED_SCHEMA_VERSION` | 159 |
| Última migración publicada | `algocredito_upgrade_159_cash_operation_identifier_guards.sql` |
| Migración 160 | no existe; es la siguiente versión libre |
| Árbol de trabajo | sin cambios de código; solo estos documentos |
| Base local persistente | 157 según `PROJECT_STATE`; no se consultó |

Restricción técnica relevante: `commercial_numbering_formats.module` y
`commercial_numbering_issues.module` son `varchar(16)`
(`algocredito_upgrade_155_*.sql:6,16`). Los nombres de módulo propuestos caben.

---

## 1. Decisiones aprobadas y su traducción técnica

| # | Decisión | Diseño |
| --- | --- | --- |
| 1 | Nombre: Cuentas de Clientes | Módulo técnico `accounts`, ruta `/cuentas` |
| 2 | General para bancos, cooperativas, financieras, empresas, personas físicas | Ninguna tabla ni regla depende del tipo de empresa |
| 3 | Sin reglas por tipo de empresa | Las reglas viven en el producto; los límites legales, en la clase regulatoria |
| 4 | Clases `DEPOSIT_TAKING`, `CUSTOMER_BALANCE`, `INTERNAL_ONLY` | Catálogo cerrado por CHECK |
| 5 | La plataforma verifica autorizaciones; un tenant no se autoriza | Registro por la API interna firmada; el runtime no inserta autorizaciones |
| 6 | Primer producto: ahorro a la vista, sin dinero | Solo el tipo `SAVINGS_DEMAND` queda disponible |
| 7 | Moneda DOP | CHECK en tipo, producto y cuenta en fase 1 |
| 8 | Titular individual; membresía opcional por producto | Un titular principal vigente; afiliación solo si el producto la exige |
| 9 | Secuencia por familia AHO, SAF, CTE, DPF, INT | Cinco módulos de numeración independientes |
| 10 | Formatos desde Numeraciones y secuencias | Motor comercial existente (155–158) |
| 11 | Etiquetas por defecto Cliente, Cuenta, Titular, Autorizado | Terminología por defecto |
| 12 | Etiquetas personalizables sin alterar modelo/permisos/auditoría | Solo presentación; los códigos técnicos no cambian |
| 13 | Cumplimiento mínimo antes de dinero | Perfil de cumplimiento del cliente en fase 1; exigido por producto y como bloqueo duro de fase 2 |
| 14 | Reutilizar el expediente del cliente | `clients` y `client_identity_documents`; ninguna entidad de persona paralela |
| 15 | RLS, RBAC, auditoría, SoD, retención | Secciones 6 y 7 |
| 16 | Fase 1: productos y cuentas con saldo cero | Sin saldo almacenado; la API informa cero sin movimientos |
| 17 | Sin depósitos, retiros, transferencias ni pagos | Ningún endpoint ni tabla de dinero |
| 18 | Sin motor de movimientos hasta validarlo con contabilidad | No se crea tabla de movimientos ni retenciones con efecto en saldo |
| 19 | Financial Core protegido | Ningún cambio de semántica financiera (sección 5.4) |
| 20 | Detectar versión/schema | Sección 0 |

---

## 2. Arquitectura actualizada

```
Clase regulatoria (plataforma)  DEPOSIT_TAKING | CUSTOMER_BALANCE | INTERNAL_ONLY
        │
Tipo de producto (plataforma)   SAVINGS_DEMAND · CUSTOMER_BALANCE · CURRENT_ACCOUNT
        │                       TERM_DEPOSIT · INTERNAL_ACCOUNT   (familia de numeración)
        │
Producto (empresa, versionado)  reglas y requisitos configurables
        │
Cuenta (empresa)                UUID + número comercial + estado + restricción
        │
Partes de la cuenta             titular principal (v1); autorizados (estructura)
        │
[futuro] Motor de movimientos   ── se diseñará junto con la contabilidad existente
        │
Libro mayor existente
```

### 2.1 Tipos de producto sembrados

| Tipo | Clase | Familia | Módulo de numeración | Formato por defecto | Fase 1 |
| --- | --- | --- | --- | --- | --- |
| `SAVINGS_DEMAND` (ahorro a la vista) | `DEPOSIT_TAKING` | AHO | `ACCOUNT_SAVINGS` | `AHO-{YYYY}-{SEQ:6}` | **Disponible** |
| `CUSTOMER_BALANCE` (saldo a favor) | `CUSTOMER_BALANCE` | SAF | `ACCOUNT_BALANCE` | `SAF-{YYYY}-{SEQ:6}` | Reservado |
| `CURRENT_ACCOUNT` (cuenta corriente) | `DEPOSIT_TAKING` | CTE | `ACCOUNT_CURRENT` | `CTE-{SEQ:8}` | Reservado |
| `TERM_DEPOSIT` (depósito a plazo) | `DEPOSIT_TAKING` | DPF | `ACCOUNT_TERM` | `DPF-{YYYY}-{SEQ:6}` | Reservado |
| `INTERNAL_ACCOUNT` (cuenta interna) | `INTERNAL_ONLY` | INT | `ACCOUNT_INTERNAL` | `INT-{SEQ:6}` | Reservado |

«Reservado» = existe en el catálogo y su formato de numeración puede
configurarse, pero ninguna empresa puede crear productos de ese tipo hasta que
una migración posterior lo marque disponible. Las capacidades técnicas de cada
tipo (débitos, sobregiro, plazo, interés) se declaran en el catálogo y se
**validarán** cuando exista el motor; en fase 1 solo restringen qué puede
configurar un producto.

### 2.2 Tres llaves de habilitación

1. **Técnica**: el tipo está disponible en la plataforma.
2. **Comercial**: feature `accounts` en el entitlement (dependencia con
   AlgoBack, sección 8).
3. **Legal**: autorización vigente de la clase, registrada por la plataforma.
   `INTERNAL_ONLY` no la requiere; `CUSTOMER_BALANCE` y `DEPOSIT_TAKING` sí.

Las tres son necesarias para crear un producto y para activar una cuenta. Ser
persona física o empresa (`organizations.entity_type`) no decide nada.

---

## 3. Modelo de datos definitivo para fase 1

Convenciones para todas las tablas de empresa: `tenant_id uuid NOT NULL`,
`UNIQUE (tenant_id, id)`, FK compuestas por tenant, `ENABLE` + `FORCE ROW LEVEL
SECURITY` y política `tenant_isolation` con initplan, índices por
`(tenant_id, …)`. Historia append-only con triggers que rechazan UPDATE/DELETE y
TRUNCATE por sentencia (patrón `cash_sequence_legacy_codes`). Ningún importe
monetario se almacena en fase 1 salvo parámetros de producto.

### 3.1 Catálogos de plataforma (globales, sin `tenant_id`, solo lectura para runtime)

**`account_regulatory_classes`**: `code` PK (`DEPOSIT_TAKING`,
`CUSTOMER_BALANCE`, `INTERNAL_ONLY`), `requires_authorization boolean`,
`label`. Sembrado por migración; runtime solo SELECT.

**`account_product_types`**: `code` PK, `regulatory_class` FK, `family`
(`AHO|SAF|CTE|DPF|INT`), `numbering_module` (único), `allowed_currencies`
(`{DOP}`), `is_available boolean`, banderas técnicas `allows_customer_debit`,
`allows_customer_credit`, `allows_overdraft`, `has_maturity`,
`accrues_interest`, `allows_holders`, `max_primary_holders`. Sembrado por
migración; runtime solo SELECT. Cambiar disponibilidad = migración nueva.

### 3.2 Autorizaciones legales

**`account_regulatory_authorizations`** (append-only, RLS por tenant)

| Columna | Regla |
| --- | --- |
| `id`, `tenant_id` | — |
| `regulatory_class` | FK al catálogo; CHECK `requires_authorization` |
| `action` | `GRANTED`, `SUSPENDED`, `REINSTATED`, `REVOKED`, `EXPIRED_NOTED` |
| `authority` | texto (Superintendencia de Bancos, IDECOOP, otro) |
| `license_reference` | texto obligatorio en `GRANTED` |
| `scope_note` | alcance declarado (por ejemplo «solo afiliados») |
| `valid_from`, `valid_until` | fechas; `valid_until` opcional |
| `evidence_sha256`, `evidence_reference` | evidencia verificada por la plataforma; el archivo no se aloja en el tenant salvo decisión |
| `platform_actor`, `reason`, `correlation_id`, `created_at` | firmados por la API interna |

Estado vigente = última fila por `(tenant, class)` + vigencia por fecha. La
inserción la hace una función `SECURITY DEFINER` acotada, con `search_path`
fijo, invocada **solo** por la ruta interna firmada; el runtime no tiene INSERT
directo. Así ninguna sesión de usuario del tenant puede autorizarse.

### 3.3 Terminología

**`tenant_terminology`** (una fila por tenant y clave)

- `key` CHECK en lista cerrada: `client.singular`, `client.plural`,
  `account.singular`, `account.plural`, `holder.singular`, `holder.plural`,
  `authorized.singular`, `authorized.plural`.
- `label` 1–40 caracteres, sin marcado; `updated_by`, `updated_at`, `version`.
- Sin filas = valores por defecto (Cliente, Cuenta, Titular, Autorizado).
- Historia en auditoría (`ACCOUNT_TERMINOLOGY_UPDATED`). No es dato financiero.

### 3.4 Perfil de cumplimiento del cliente (reutiliza el expediente)

**`client_compliance_profiles`** (versionado append-only; una versión vigente
por cliente)

| Columna | Descripción |
| --- | --- |
| `client_id` | FK compuesta a `clients` |
| `version` | consecutivo por cliente |
| `nationality`, `residence_country` | ISO-3166 alfa-2 |
| `pep_status` | `NOT_PEP`, `PEP`, `PEP_RELATED`, `UNKNOWN` |
| `economic_activity` | texto acotado (la ocupación sigue en `clients.occupation`) |
| `source_of_funds` | catálogo cerrado (`SALARY`, `BUSINESS`, `REMITTANCES`, `PENSION`, `SAVINGS`, `OTHER`) + detalle |
| `expected_monthly_band` | banda cerrada de volumen esperado en DOP |
| `risk_rating` | `LOW`, `MEDIUM`, `HIGH` |
| `due_diligence_level` | `SIMPLIFIED`, `STANDARD`, `ENHANCED` |
| `identity_document_id` | FK a `client_identity_documents` existente |
| `prepared_by`, `reviewed_by`, `reviewed_at`, `next_review_at` | quien prepara no revisa (SoD) |

Un perfil cuenta como **vigente** solo si está revisado y no venció su
`next_review_at`. No sustituye el alta ni la aprobación del cliente existentes.

### 3.5 Afiliación opcional

**`party_affiliations`**: `client_id`, `affiliation_type` (`MEMBER`),
`member_reference` (texto libre en fase 1; numeración propia queda para
después), `status` (`ACTIVE`, `ENDED`), `started_at`, `ended_at`, `ended_reason`,
actor. Un cliente puede tener a lo sumo una afiliación `ACTIVE` por tipo
(índice parcial). Cambios con eventos append-only (`party_affiliation_events`).

### 3.6 Productos

**`account_products`**: `code` (único por tenant, mayúsculas), `product_type`
FK, `status` (`ACTIVE`, `INACTIVE`), `current_version_id`, `created_by`.

**`account_product_versions`** (inmutable)

| Grupo | Columnas |
| --- | --- |
| Identidad | `product_id`, `version`, `name`, `description`, `currency` (= DOP) |
| Requisitos del titular | `requires_client_approved` (siempre true por CHECK), `requires_affiliation` + `affiliation_type`, `min_due_diligence_level` para abrir, `requires_identity_document` |
| Apertura | `requires_opening_approval` (default true; CHECK true para `DEPOSIT_TAKING`), `max_accounts_per_client` |
| Parámetros futuros, sin efecto en fase 1 | `min_opening_amount`, `min_balance`, `max_withdrawal_per_operation`, `max_withdrawal_per_day`, `dual_control_threshold`, `dormancy_days` (todos `numeric(18,2)`/enteros ≥ 0, nulos permitidos) |
| Bloqueados en fase 1 | `interest_rate`, `fees`, `overdraft_limit` → CHECK NULL/0 |
| Auditoría | `created_by`, `created_at`, `change_reason` |

Guardas al insertar versión: tipo disponible; moneda permitida por el tipo;
autorización vigente de la clase; ninguna capacidad por encima del tipo.

### 3.7 Cuentas

**`customer_accounts`**

| Columna | Regla |
| --- | --- |
| `id` | UUID interno estable, usado por relaciones, API y auditoría |
| `account_number` | NULL mientras `PENDING_APPROVAL`; se asigna al activar; `UNIQUE (tenant_id, account_number)`; sellado después |
| `product_id`, `product_version_id` | versión vigente al solicitar |
| `product_type` (desnormalizado para CHECK), `currency` | DOP |
| `branch_id` | sucursal de servicio, FK compuesta |
| `status` | `PENDING_APPROVAL`, `ACTIVE`, `SUSPENDED`, `REJECTED`, `CLOSED` |
| `restriction` | `NONE`, `NO_DEBITS`, `NO_CREDITS`, `TOTAL` (metadato; su efecto monetario llega con el motor) |
| `requested_by`, `requested_at`, `decided_by`, `decided_at`, `decision_reason` | apertura y aprobación |
| `closed_by`, `closed_at`, `close_reason` | cierre |
| `version` | concurrencia optimista de cambios administrativos |

Transiciones (guardadas por trigger y servicio):
`PENDING_APPROVAL → ACTIVE | REJECTED`; `ACTIVE ↔ SUSPENDED`;
`ACTIVE | SUSPENDED → CLOSED`. `REJECTED` y `CLOSED` son terminales.
No hay columna de saldo: hasta que exista el motor no hay movimientos y la API
informa saldo contable y disponible `0.00` con `balanceSource: "NO_MOVEMENTS"`.

**`customer_account_parties`**: `account_id`, `client_id`, `role`
(`PRIMARY_HOLDER`, `AUTHORIZED_SIGNER`), `valid_from`, `valid_until`, actor,
motivo. Fase 1: exactamente un `PRIMARY_HOLDER` vigente (índice parcial único)
y **ningún** `AUTHORIZED_SIGNER` operativo (CHECK que lo bloquea hasta que se
definan alcances y verificación; la estructura queda lista).

**`customer_account_status_events`** (append-only): estado y restricción
anterior/nuevo, actor, motivo, referencia externa opcional, `correlation_id`.

### 3.8 Numeración

Cinco módulos nuevos en el motor comercial: `ACCOUNT_SAVINGS`,
`ACCOUNT_BALANCE`, `ACCOUNT_CURRENT`, `ACCOUNT_TERM`, `ACCOUNT_INTERNAL`
(≤ 16 caracteres). Fuente de unicidad: la propia tabla `customer_accounts`
(`table`/`column` como préstamos), reservas append-only, barrera de formato,
savepoint con reintento por UNIQUE, preview sin consumo y próximo consecutivo
editable, todo existente. La reserva ocurre en la transacción de activación;
un rechazo o rollback no consume número. Agrupados en la página de
Numeraciones bajo «Cuentas de clientes».

---

## 4. Componentes reutilizables

| Necesidad | Componente existente |
| --- | --- |
| Persona titular | `clients` (aprobación, archivado, anonimización, sucursal, privacidad) |
| Documento de identidad | `client_identity_documents` y módulo `documents` (MIME, tamaño, antivirus) |
| Ciclo de vida del cliente | `client-lifecycle.rules.ts` (`CLIENT_DEPENDENCY_LABELS`) |
| Número comercial | `modules/numbering` (rules, engine, service, UI) |
| Autorización de plataforma | `modules/internal-platform` (firma M2M, actor, motivo, auditoría) |
| Habilitación comercial | `OPTIONAL_FEATURE_CATALOG` + generador `frontend/scripts/sync-entitlements-contract.mjs` |
| Permisos | `PERMISSION_CATALOG` en `core/security/permissions.ts`; permisos efectivos leídos de la base |
| SoD | Patrón de solicitud/decisión por persona distinta (148, clientes, préstamos) |
| Auditoría | `audit()` en la transacción; `audit_logs` append-only (147) |
| Retención | `audit_purge_expired_147` y `retention.service.ts` |
| Transacción con tenant | `repository.withTenant`, `runWithBranchContext`, `assertAuthorizedBranch` |
| Idempotencia de comandos | Lock consultivo + UNIQUE + huella → 409 `IDEMPOTENCY_CONFLICT` |
| Configuración de empresa | Patrón `/organization-settings` (`organization.manage`) |
| UI | `PageHeaderComponent`, `settings-card`, `experience`, `IconComponent`, patrón `features/customers` |
| Pruebas | `postgres-complete.test.sh`, harness de upgrade, `numbering-local-e2e.test.sh`, runtime no dueño |

---

## 5. Migración propuesta

### 5.1 Archivos

- `database/algocredito_upgrade_160_customer_accounts_foundation.sql`
- `database/algocredito_preflight_160_customer_accounts_foundation.sql` (solo lectura)
- `database/algocredito_verify_160_customer_accounts_foundation.sql` (solo lectura)
- `database/algocredito_baseline_v160.backup` (+ `.sha256`, `.version`),
  reconstruido desde historia canónica
- `database/algocredito_baseline.json`, `algocredito_baseline_fingerprints.json`,
  `algocredito_baseline_compatibility.json` (publicado solo tras ejecutar rutas),
  `deployment/reports/baseline-compatibility-evidence-v160.json` y archivo de la
  política 159

### 5.2 Contenido de 160

1. Catálogos de plataforma (3.1) con semillas.
2. Tablas de empresa 3.2–3.7, RLS FORCE, índices, triggers append-only y de
   transición, sellado del número de cuenta.
3. Función acotada de registro de autorizaciones (`SECURITY DEFINER`,
   `search_path` fijo, sin EXECUTE para PUBLIC ni runtime directo salvo la ruta
   interna; diseño exacto a fijar con el harness de privilegios).
4. CHECK nuevos de `module` en `commercial_numbering_formats/issues` con los
   cinco módulos (se reemplazan los de 158 por nombres 160, sin tocar filas).
5. Retención: `audit_purge_expired_147` redefinida para excluir también
   acciones `ACCOUNT_%`, `CLIENT_COMPLIANCE_%` y entidades `customer-account%`,
   `client-compliance%` (conservación 10 años). La firma y el resto del criterio
   se mantienen.
6. `INSERT INTO schema_migrations (160, 'customer_accounts_foundation')`.

No modifica tablas de préstamos, pagos, caja, contabilidad, recibos ni el plan
de cuentas. No añade roles ni tipos contables.

### 5.3 Preflight / verify / despliegue

- Preflight: versión 159 aplicada; ausencia de objetos 160; los formatos/
  reservas existentes solo usan módulos conocidos.
- Verify: tablas, RLS FORCE y políticas, triggers, índices válidos, semillas
  exactas, CHECK de módulos, función de purga con las exclusiones nuevas,
  privilegios (runtime sin INSERT en autorizaciones, sin UPDATE/DELETE en
  historia, solo SELECT en catálogos).
- `deployment/scripts/lib/runtime-privileges.sql`: GRANT/REVOKE de las tablas.
- `EXPECTED_SCHEMA_VERSION` 160 en `environment.ts` y `.env.example`.
- Política del migrador normal (tablas nuevas y CHECK sobre metadatos
  existentes); confirmar en la implementación si las guardas exigen ventana.
- Rutas a certificar: baselines 140–159 → 160, historias 1/2/153/156/157/158/159,
  instalación vacía, fresh, matriz, repetición idempotente y negativos.

### 5.4 Clasificación respecto al Financial Core

Ninguna semántica financiera cambia. Archivos compartidos con dominios
protegidos que se tocan de forma separada y no financiera:
`numbering.rules.ts` (lista de módulos; las series CJ/EG no cambian),
`runtime-privileges.sql`, `environment.ts`, manifiestos globales de baseline y la
función de purga de auditoría (amplía conservación, no reduce). Las regresiones
P0-1/P0-2/P0-3/P0-4 y PostgreSQL completo deben seguir verdes.

---

## 6. Archivos que habría que crear o modificar

### Crear

- `backend/src/modules/accounts/`: `accounts.routes.ts`, `accounts.controller.ts`,
  `accounts.service.ts`, `accounts.repository.ts`, `accounts.schemas.ts`,
  `account-products.service.ts`, `account-lifecycle.rules.ts`,
  `account-terminology.service.ts`, `account-gates.ts`.
- `backend/src/modules/customers/client-compliance.service.ts` (+ esquema).
- `backend/test/customer-accounts.test.ts`,
  `backend/test/postgres-customer-accounts.test.ts`,
  `backend/test/postgres-client-compliance.test.ts`,
  `deployment/tests/upgrade-159-160-customer-accounts.test.sh`.
- `frontend/src/app/features/accounts/` (`data-access`, `domain`, `models`,
  `pages`, `components`, specs).

### Modificar

| Archivo | Cambio |
| --- | --- |
| `backend/src/modules/api.routes.ts` | Montar `/accounts` con gating |
| `backend/src/core/security/permissions.ts` | Grupo «Cuentas de clientes» y permisos de cumplimiento |
| `backend/src/shared/entitlements.contract.ts` (+ copia generada) | Feature `accounts` |
| `backend/src/modules/numbering/numbering.rules.ts` | Cinco módulos |
| `backend/src/modules/customers/client-lifecycle.rules.ts`, `customers.service.ts` | Dependencias «cuentas» y «afiliaciones» |
| `backend/src/modules/internal-platform/*` | Registro y consulta de autorizaciones por clase |
| `backend/src/modules/audit/audit-sections.ts` | Acciones nuevas |
| `backend/src/core/config/environment.ts`, `backend/.env.example` | Schema 160 |
| `deployment/scripts/lib/runtime-privileges.sql` | Privilegios |
| `frontend/src/app/app.routes.ts`, `layout/app-shell.component.ts` | Ruta y menú |
| `frontend/src/app/features/customers/pages/client-detail.page.*` | Pestaña Cuentas y perfil de cumplimiento |
| `frontend/src/app/features/numbering/*` | Grupo «Cuentas de clientes» |
| `frontend/src/app/shared/utils/ui-language.ts` | Etiquetas de auditoría |
| `docs/*`, `backend/docs/accounts/*`, `database/README.md`, `docs/FINANCIAL_CORE_SCOPE.json` | Estado, decisiones, invariantes, pruebas, inventario |

No se tocan: `modules/payments`, `modules/cash`, `modules/accounting*`,
`modules/receipts`, `modules/loans`, `financial-*`, `reconciliation`, ni ningún
SQL anterior a 160.

### API propuesta

| Método y ruta | Permiso |
| --- | --- |
| `GET /accounts/product-types` | `accounts.view` |
| `GET/POST /accounts/products`, `POST /accounts/products/:id/versions`, `PATCH …/status` | `accounts.products.manage` (GET: `accounts.view`) |
| `GET /accounts`, `GET /accounts/:id` | `accounts.view` |
| `POST /accounts` (solicitud; idempotente) | `accounts.open` |
| `POST /accounts/:id/approve`, `/reject` | `accounts.approve` |
| `POST /accounts/:id/suspend`, `/reactivate`, `/restriction`, `/close` | `accounts.manage` |
| `GET /clients/:id/accounts` | `accounts.view` + `clients.view` |
| `GET/POST /clients/:id/compliance-profile`, `POST …/review` | `clients.compliance.view` / `.edit` / `.review` |
| `GET/PUT /accounts/terminology` | `accounts.view` / `organization.manage` |
| `GET /accounts/authorizations` (lectura del tenant) | `accounts.view` |
| `POST /internal/tenants/:tenantId/account-authorizations` | Firma M2M de plataforma |

Tenant y actor siempre de la sesión o de la firma; cuerpos estrictos.

---

## 7. Reglas de seguridad

### 7.1 Aislamiento y alcance

- RLS FORCE en todas las tablas de empresa; catálogos globales solo SELECT.
- Sucursal: listar/abrir/gestionar dentro de `allowedBranchIds`; fuera → 404.
- Cliente: archivado/anonimizado no puede ser titular nuevo; la lectura sigue la
  regla `canReadArchivedClients`.
- Ser titular o autorizado de una cuenta no amplía el acceso al expediente.

### 7.2 Permisos nuevos (sin concesión automática a roles existentes)

`accounts.view`, `accounts.open`, `accounts.approve`, `accounts.manage`,
`accounts.products.manage`, `clients.compliance.view`,
`clients.compliance.edit`, `clients.compliance.review`. La terminología usa
`organization.manage`. El propietario decide si algún rol del sistema los recibe.

### 7.3 Segregación de funciones

- Quien solicita la apertura no la aprueba; sin excepción de OWNER para
  productos `DEPOSIT_TAKING` (como el reverso manual 148).
- Quien prepara un perfil de cumplimiento no lo revisa.
- Quien crea una versión de producto `DEPOSIT_TAKING` no la publica sola
  (decisión pendiente: doble control de producto sí/no).
- Un usuario no abre, aprueba ni gestiona cuentas en las que él mismo sea
  titular (cliente vinculado a su identidad, si existe el vínculo).

### 7.4 Habilitación legal

- Crear producto o versión, y activar cuenta, exigen autorización vigente de la
  clase en el instante de la transacción (lectura bajo la misma transacción).
- Suspensión, revocación o vencimiento: no se crean productos ni se activan
  cuentas; las cuentas existentes conservan estado y lectura (sin dinero en
  fase 1). La regla para fase 2 (permitir retiros, impedir depósitos) queda
  registrada como decisión.
- El runtime no puede insertar autorizaciones; las pruebas lo verifican con el
  rol real no dueño.

### 7.5 Auditoría y retención

- `audit()` en cada comando, mismo actor de sesión, metadata sin datos de
  identidad completos; acciones `ACCOUNT_PRODUCT_*`, `ACCOUNT_OPENING_*`,
  `ACCOUNT_STATUS_*`, `ACCOUNT_TERMINOLOGY_UPDATED`,
  `ACCOUNT_AUTHORIZATION_*`, `CLIENT_COMPLIANCE_*`.
- Retención 10 años para esas acciones y para las tablas append-only (no hay
  borrado operativo). Plazo jurisdiccional definitivo a validar con asesoría.
- Exportaciones futuras de cuentas y perfiles: `sensitive.export` y máscara.

### 7.6 Nomenclatura

Solo presentación: los códigos técnicos de API, permisos, auditoría, errores y
reportes no cambian. Las etiquetas se validan y se escapan; un documento emitido
guarda la etiqueta vigente en su snapshot.

---

## 8. Pruebas RED/GREEN

RED esperado en el estado de entrada (159): ausencia de tablas/módulos/rutas,
módulos de numeración rechazados por CHECK, cliente con cuenta anonimizable.

| # | Prueba | Tipo |
| --- | --- | --- |
| 1 | Tipos y clases sembrados exactamente; solo `SAVINGS_DEMAND` disponible | PG + verify |
| 2 | Runtime no puede escribir catálogos ni insertar autorizaciones | PG runtime no dueño |
| 3 | Ruta interna firmada registra autorización; firma inválida/otro tenant → rechazo | HTTP |
| 4 | Producto `DEPOSIT_TAKING` sin autorización vigente → 409; con autorización → OK | PG + HTTP |
| 5 | Versión de producto que excede capacidades del tipo, moneda ≠ DOP, interés/sobregiro → rechazo | Unit + PG |
| 6 | Versión inmutable; cuenta conserva su versión | PG |
| 7 | Solicitud idempotente: replay idéntico, contenido distinto → 409 | PG |
| 8 | Titular no aprobado, archivado, anonimizado, de otro tenant o sucursal → rechazo/404 | PG + HTTP |
| 9 | Producto con afiliación exigida: sin afiliación → rechazo; con afiliación → OK; sin exigirla → OK | PG |
| 10 | Diligencia mínima del producto no cumplida o perfil vencido/sin revisar → rechazo | PG |
| 11 | Aprobación por la misma persona → 403, también OWNER en `DEPOSIT_TAKING` | PG + HTTP |
| 12 | Activación asigna AHO; rechazo o rollback no consumen número | PG |
| 13 | 20 activaciones concurrentes: números distintos y consecutivos | PG concurrencia |
| 14 | Número sellado: UPDATE rechazado aun con mismo tenant | PG runtime |
| 15 | Cambio de formato en Numeraciones afecta solo futuras; preview no consume | PG + E2E |
| 16 | Familias independientes: AHO no consume SAF/CTE/DPF/INT ni CJ/EG/PRE/REC | PG |
| 17 | Transiciones válidas/ inválidas; terminales sin salida; historia append-only | PG |
| 18 | `max_accounts_per_client` y titular principal único | PG |
| 19 | Revocación de autorización bloquea nuevas activaciones; cuentas existentes legibles | PG |
| 20 | Saldo informado `0.00` con `balanceSource: NO_MOVEMENTS`; no existe ruta monetaria | HTTP + arquitectura |
| 21 | Cliente con cuenta o afiliación no anonimizable ni purgable | PG |
| 22 | Perfil de cumplimiento: preparador ≠ revisor; versión nueva no reescribe la anterior | PG |
| 23 | Terminología: etiquetas por tenant, otro tenant no las ve, API/auditoría con códigos técnicos | PG + spec |
| 24 | Purga de auditoría conserva acciones `ACCOUNT_%` y `CLIENT_COMPLIANCE_%` | PG |
| 25 | Negativas HTTP para cada permiso nuevo | HTTP |
| 26 | Gating: sin feature `accounts` → rutas bloqueadas; UI oculta menú | HTTP + spec |
| 27 | Migración 159 → 160 con datos, runtime no dueño, RLS, repetición sin cambios | Deployment |
| 28 | Baselines 140–159 e historias → 160; fresh; matriz; vacía; negativos | Deployment |
| 29 | Regresiones P0-1/P0-2/P0-3/P0-4, PostgreSQL completo 0 FAIL/0 SKIP | Gate |
| 30 | Backend y frontend completos, tipos, arquitectura, builds, E2E Chromium/WebKit | Gate |

Criterio de aceptación: todas GREEN, sin relajar pruebas existentes, sin cambios
en archivos financieros fuera de la lista 5.4, `git diff --check` limpio.

---

## 9. Riesgos y dependencias

| Riesgo / dependencia | Tratamiento |
| --- | --- |
| La feature `accounts` debe existir en el catálogo de AlgoBack; sin ella ningún tenant pagador la tendría | Coordinar con AlgoBack antes del despliegue o decidir habilitación solo por llave legal en fuentes ON_PREMISES/DEV |
| Autorizaciones registradas con evidencia falsa | La plataforma verifica; registro auditado y firmado; revocación inmediata |
| Confundir saldo cero informativo con un saldo real | `balanceSource` explícito; sin columna de saldo |
| Cuentas activas sin perfil de cumplimiento al llegar la fase 2 | Bloqueo duro en fase 2: ninguna operación monetaria sin perfil vigente |
| Etiquetas personalizadas que confundan reportes regulatorios | Reportes y documentos legales usan códigos técnicos + etiqueta del snapshot |
| Crecimiento de módulos de numeración | CHECK cerrado; nombres ≤ 16 |
| Retención incompleta de evidencia | Exclusiones de purga en 160 y tablas sin borrado |
| Diseño del motor aún abierto | Fase 2 exige diseño conjunto con contabilidad (roles, cuenta controlada, eventos, conciliación) y autorización del Financial Core |
| Clientes jurídicos inexistentes | Titulares solo personas hasta extender `clients` |
| Base local en 157 | Aplicar 158–160 a la base local requiere solicitud explícita |
| Plazo legal de conservación y requisitos KYC exactos | Validación jurídica |

---

## 10. Fuera de alcance de la fase 1

Depósitos, retiros, transferencias, pagos de cuotas, débitos automáticos,
motor de movimientos, retenciones con efecto en saldo, interés, comisiones,
sobregiro, cuentas mancomunadas, autorizados operativos, otros tipos de producto,
otras monedas, canal del cliente, cambios en contabilidad, caja, pagos o recibos.

---

## 11. Decisiones menores aún abiertas (no bloquean la autorización)

1. Roles del sistema que reciben permisos nuevos (por defecto ninguno).
2. Doble control para publicar versiones de productos `DEPOSIT_TAKING`.
3. Si `CUSTOMER_BALANCE` necesitará autorización formal o declaración validada.
4. Si la evidencia de autorizaciones se aloja en el tenant o solo en la plataforma.
5. Bandas de volumen esperado y catálogo de origen de fondos definitivos.
6. Periodicidad de revisión del perfil por nivel de riesgo.
7. Habilitación sin AlgoBack para instalaciones ON_PREMISES.

---

## 12. Alcance exacto que requiere autorización para comenzar

Autorizar la implementación local de **Cuentas de Clientes — fase 1
(infraestructura sin dinero)**, limitada a:

1. Migración nueva **160** (`customer_accounts_foundation`) con preflight,
   verify, baseline reconstruido, manifiestos, catálogo y evidencia de
   compatibilidad, privilegios runtime y `EXPECTED_SCHEMA_VERSION` 160, según la
   sección 5.
2. Catálogos de clases y tipos, autorizaciones por clase vía API interna
   firmada, productos versionados, perfil de cumplimiento del cliente,
   afiliaciones opcionales, cuentas, titular principal, estados/restricciones,
   terminología y cinco módulos de numeración.
3. Redefinición de la función de purga de auditoría **solo para conservar más**
   eventos (sección 5.2 punto 5).
4. Módulo backend `accounts`, servicio de cumplimiento en `customers`, rutas,
   permisos nuevos, feature `accounts`, dependencias del ciclo de vida del
   cliente y auditoría.
5. Frontend: feature `accounts`, pestaña en el perfil del cliente, grupo en
   Numeraciones, menú y ruta.
6. Pruebas de la sección 8 y documentación correspondiente.

Exclusiones expresas: cualquier operación monetaria, motor de movimientos,
cambios en Pagos, Caja, Contabilidad, Recibos, Préstamos o plan de cuentas,
migraciones existentes, bases persistentes, producción, versión del producto,
commit, push, tag y deploy.

Texto sugerido de autorización:

> AUTORIZO IMPLEMENTAR CUENTAS DE CLIENTES FASE 1 (infraestructura sin
> operaciones monetarias) según la sección 12 de
> `backend/docs/accounts/CUSTOMER_ACCOUNTS_ARCHITECTURE.md`, con la migración 160.


---

## 13. Implementación local de la fase 1 (2026-10-18)

Entrada: HEAD `53acbeb`, producto 1.4.2 (sin cambio), schema 159 → **160**.
Identificadores definitivos de tipo: `SAVINGS_DEMAND`, `CUSTOMER_BALANCE`,
`CURRENT_ACCOUNT`, `TERM_DEPOSIT`, `INTERNAL_ACCOUNT`; solo el primero está
disponible.

### 13.1 Qué existe

- **Migración 160** (`algocredito_{preflight,upgrade,verify}_160_customer_accounts_foundation.sql`):
  catálogos globales inmutables de clases y tipos; autorizaciones legales
  append-only escritas solo por `account_authorization_record_160` (SECURITY
  DEFINER, `search_path` fijo, ligada al `app.tenant_id` de la sesión, sin
  EXECUTE para PUBLIC); nomenclatura por empresa; perfiles de cumplimiento
  versionados e inmutables con revisión de otra persona; afiliaciones
  opcionales; productos y versiones inmutables (el tipo limita, el producto
  solo restringe; captación exige aprobación independiente); cuentas sin
  columnas de saldo, titular principal, eventos de estado append-only,
  número sellado al activar, sin DELETE ni TRUNCATE; RLS FORCE por tenant y
  restricción de sucursal en `customer_accounts`; cinco módulos de numeración
  `ACCOUNT_*`; la purga de auditoría de 24 meses conserva `ACCOUNT_%`,
  `CLIENT_COMPLIANCE_%` y sus entidades. Ninguna tabla financiera se altera.
- **Baseline v160** reconstruido desde historia. El generador del baseline
  ahora conserva los datos de `account_regulatory_classes` y
  `account_product_types` (antes los vaciaba como datos operativos: una
  instalación limpia habría nacido sin catálogos).
- **Backend** `backend/src/modules/accounts/` (rules, gates, service,
  repository, controller, routes), `customers/client-compliance.service.ts`,
  y en el plano interno firmado `GET/POST /internal/.../tenants/:tenantId/account-authorizations`.
  Toda respuesta de cuenta declara `ledgerBalance/availableBalance '0.00'`,
  `balanceSource 'NO_MOVEMENTS'` y `monetaryOperations 'NOT_IMPLEMENTED'`.
- **Permisos** `accounts.view/open/approve/manage/products.manage` y
  `clients.compliance.view/edit/review`: solo los concede el propietario
  (`OWNER_ONLY_GRANT_PERMISSIONS`); ningún rol del sistema los recibe.
- **Frontend** `/cuentas` (pestañas Cuentas, Solicitudes, Productos,
  Configuración autorizada), `/cuentas/:id` (titular, estado, restricción,
  historial, acciones según capacidades del backend), pestaña «Cuentas y
  cumplimiento» en la ficha del cliente (cuentas, afiliaciones, cumplimiento),
  cinco módulos en Numeraciones, menú «Cuentas de clientes». Sin ninguna
  acción monetaria.

### 13.2 Llaves de habilitación implementadas

| Llave | Implementación |
| --- | --- |
| Técnica | `account_product_types.is_available`; la base rechaza productos de tipos reservados. |
| Comercial | Solo `ON_PREMISES` o `DEVELOPMENT_SIMULATION`. Toda suscripción comercial (AlgoBack, prueba, legado local) responde `PROVIDER_CONTRACT_PENDING`. No se añadió `accounts` al catálogo de módulos ni a `plans`, porque eso cambia Billing. |
| Legal | `account_class_authorized_160`; la registra la plataforma por el canal interno firmado (actor humano obligatorio, idempotencia, auditoría interna). La empresa nunca se autoriza a sí misma. |

### 13.3 Resultados (ver TESTING para comandos)

PASS: PostgreSQL de Cuentas 18/18; unitarias/HTTP 8/8; backend completo
1038 PASS/0 FAIL/202 SKIP (201 raíces PostgreSQL ejecutadas aparte y 1 Dart
sin proyecto); upgrade 159→160 con migrador oficial 4/4; historias
153/156/157/158/159→160; baselines 140–159→160 (20/20) y negativos;
`upgrade-001-current` (historias 1/2), migración desde base vacía, instalación
limpia, matriz de migraciones, contrato de despliegue (Nginx render incluido)
y accounting-role-access; frontend `verify:full` 1372 SUCCESS; E2E de
Cuentas Chromium escritorio/tablet/móvil 3/3 y WebKit móvil 1/1; E2E de
Numeraciones Chromium 3/3 y WebKit 1/1.

Dos fallos encontrados y corregidos con autorización expresa del propietario
(2026-10-18), después de lo cual se repitió toda la batería:

1. `algocredito_verify_160` solo aceptaba `schema_migrations.name=
   'customer_accounts_foundation'`; una base restaurada desde el baseline v160
   registra `baseline_v160` y `backup-restore-runtime` fallaba. Ahora acepta
   ambos, igual que el verify 159. Upgrade y preflight 160 no cambiaron; el
   baseline no requirió regenerarse (sus huellas no dependen del verify).
2. `postgres-cash-identifier-guards` («repeat159», `FINANCIAL_CORE_TEST_PROTECTED`)
   repetía el SQL 159 sobre el baseline vigente, cuyo ledger ya no trae fila
   158/159. Adaptación mínima: simula la fila histórica 159 solo si falta y la
   retira al terminar; aserciones de datos y procedencia intactas. En su
   harness 158→159 (ledger real) sigue 14/14 sin la simulación.

Resultado final: PostgreSQL completo **1115/1115, 0 FAIL, 0 SKIP** (incluye
P0-1/P0-2/P0-3/P0-4 Financial E2E); `backup-restore-runtime` PASS.

Correcciones hechas durante la implementación (RED → GREEN): generador del
baseline sin catálogos 160; tipo de parámetro inconsistente en las
transiciones de estado; ciclo de dependencias de features `accounts ↔
customers` en Angular; acciones del encabezado fuera del viewport en móvil
(regla global `flex-wrap` + `flex-basis: 100%` en columna).

### 13.4 Riesgos y decisiones pendientes antes de operaciones monetarias

- **Usuario que también es cliente.** No existe vínculo usuario↔cliente;
  solo `employees.user_id` y su documento. Hoy alguien podría aprobar la
  apertura de un pariente o la suya propia si otra persona la solicitó.
  Restricción propuesta antes de mover dinero: vincular explícitamente
  usuario↔cliente (por empleado y documento verificado) y rechazar en la base
  solicitar, aprobar, restringir o cerrar cuentas donde el actor sea titular o
  autorizado, con declaración de conflicto de interés auditada.
- **OWNER con `*`.** Recibe implícitamente los permisos nuevos; la separación
  de funciones de la apertura igualmente lo bloquea.
- **ON_PREMISES sin vía de autorización legal.** Propuesta administrada y
  verificable: archivo de autorización firmado por la plataforma (clave
  privada solo en AlgoBack/plataforma; clave pública empaquetada y fijada en
  el release), importado por un comando administrativo que verifica firma,
  tenant, clase, vigencia y huella de evidencia, y llama a la misma función
  acotada con el actor de la plataforma del archivo. La instalación no puede
  generar ni editar el archivo; revocaciones como archivos nuevos.
- **Dependencia comercial.** AlgoBack debe publicar el módulo `accounts` en
  su contrato; después hace falta una migración nueva que lo admita en
  `plans.included_modules` y en el catálogo de módulos (cambio de Billing
  sujeto a autorización).
- **Dependencia regulatoria.** La captación (`DEPOSIT_TAKING`) exige licencia
  de la autoridad competente; el sistema solo registra la evidencia que la
  plataforma valida. Antes de dinero: motor de movimientos y contabilización
  con su propia autorización del Financial Core, encaje/límites, reporte
  regulatorio, intereses y retenciones, dormancia y cierre con saldo.
- La nomenclatura configurable solo se aplica dentro del módulo de cuentas.
- La fecha de fin de afiliación se toma del navegador (UTC); el backend
  acepta cualquier fecha válida. Ajustar a la fecha operativa de la empresa
  si se vuelve requisito.

Seguimiento: el cierre de los riesgos de 13.4 y el alcance de la fase 2 están en
[fase 1.5](CUSTOMER_ACCOUNTS_PHASE_1_5_SECURITY.md).

## 14. Fase 1.5 implementada en local: seguridad, identidad y autorizaciones (161)

Migración **161** (`algocredito_{preflight,upgrade,verify}_161_customer_accounts_security.sql`),
baseline v161 desde historia y `EXPECTED_SCHEMA_VERSION` 161. Sin movimientos ni
saldos; la 160 no se modificó. Diseño, procedimientos y límites:
[fase 1.5](CUSTOMER_ACCOUNTS_PHASE_1_5_SECURITY.md#11-implementación-migración-161--2026-10-18).

### 14.1 Contrato de API añadido

| Método y ruta | Permiso | Uso |
| --- | --- | --- |
| `GET /api/me/accounts` | sesión | Cuentas de las que el usuario es titular por vínculo CONFIRMED; solo lectura, sin capacidades ni dinero. |
| `GET/POST /api/me/conflict-declaration` | sesión | Declaración propia vigente, historia y registro de una nueva versión (201). |
| `GET /api/identity/conflicts?status=` | `identity.conflicts.manage` | Vínculos usuario-cliente con documento enmascarado; ejecuta antes la detección documental. |
| `POST /api/identity/conflicts/:linkId/resolve` | `identity.conflicts.manage` | `{decision: CONFIRMED\|DISMISSED\|ENDED, version, reason}`. |
| `POST /api/identity/links` | `identity.conflicts.manage` + `clients.view` | Registra un vínculo administrativo confirmado. |
| `GET /api/identity/declarations` | `identity.conflicts.manage` | Última declaración de cada persona. |
| `POST /api/identity/declarations/:id/review` | `identity.conflicts.manage` | `{decision: ACCEPTED\|RETURNED, reason}`; nunca la propia. |
| `POST /internal/platform/tenants/:tenantId/account-authorizations` | plano interno firmado | Ahora recibe `{envelope: {document, keyId, signature}, reason}`; verifica la firma y la importa con el rol regulatorio. |

Respuestas de cuenta añaden `capabilities.conflictBlocked` y
`capabilities.declarationRequired`; la disponibilidad por clase añade
`signatureVerified`, `legacyUnsignedRecords`, `keyId`, `importedVia` y
`legalValidUntil`. Códigos nuevos: `ACCOUNT_CONFLICT_OF_INTEREST` (403),
`CONFLICT_DECLARATION_REQUIRED` (409), `CLIENT_COMPLIANCE_CONFLICT_OF_INTEREST`
(403), `IDENTITY_LINK_*`, `CONFLICT_DECLARATION_*`, `ACCOUNT_AUTHORIZATION_*`,
`AUTHORIZATION_*`, `REGULATORY_IMPORT_*`.

### 14.2 Interfaz

- Mi perfil → «Integridad y mis cuentas»: declaración, historia de revisión y
  cuentas propias de solo lectura.
- `/cuentas?pestana=conflicts` (solo con `identity.conflicts.manage`): vínculos y
  revisión de declaraciones.
- Solicitudes y detalle de cuenta avisan del conflicto o de la declaración
  pendiente y ocultan las decisiones; la configuración muestra si la firma está
  verificada y cuántos registros 160 sin firma quedan como evidencia.

### 14.3 Configuración nueva

- `APP_DB_REGULATORY_ROLE` (migrate/restore): rol dedicado que recibe solo la
  importación firmada y la identidad de instalación.
- `REGULATORY_DATABASE_URL` (backend, opcional): conexión de ese rol; distinta de
  `DATABASE_URL`. Sin ella, la importación responde 503
  `REGULATORY_IMPORT_UNAVAILABLE`.
- `REGULATORY_TRUST_FILE`: solo development/test.

## 15. Fase 2A implementada en local: subledger, saldos y retenciones (162)

Migración **162** (`algocredito_{preflight,upgrade,verify}_162_customer_accounts_ledger.sql`),
baseline v162 desde historia y `EXPECTED_SCHEMA_VERSION` 162. Movimientos
inmutables, saldos derivados (contable, retenido, mínimo, disponible),
retenciones administrativas y reservas operativas, guardas de fondos y
concurrencia en la base. Las operaciones monetarias siguen sin habilitar.
Contrato, API, conciliación prevista y riesgos:
[fase 2A](CUSTOMER_ACCOUNTS_LEDGER_PHASE_2A.md).

## 16. Fase 2B implementada en local: depósitos en efectivo (163)

Migración **163** (`algocredito_{preflight,upgrade,verify}_163_customer_accounts_deposits.sql`),
baseline v163 desde historia y `EXPECTED_SCHEMA_VERSION` 163. Depósito del
titular integrado con Caja (jornada, billetes, cambio, CJ), Contabilidad (débito
caja de gaveta, crédito pasivo de depósitos por roles), subledger `CASH_DEPOSIT`,
comprobante MOV inmutable y auditoría, en una transacción verificada al COMMIT.
API: `POST/GET /accounts/:id/deposits`, `GET /accounts/:id/deposits/context`,
`GET /accounts/deposits/:depositId[/voucher]`; conciliación subledger↔pasivo en
`/accounts/ledger/reconciliation`. Retiros y transferencias siguen sin habilitar.
Contrato, diferencias con la propuesta y riesgos:
[fase 2B](CUSTOMER_ACCOUNTS_DEPOSITS_PHASE_2B.md).

## 17. Fase 2C implementada en local: retiros en efectivo (164)

Migración **164** (`algocredito_{preflight,upgrade,verify}_164_customer_accounts_withdrawals.sql`),
baseline v164 desde historia y `EXPECTED_SCHEMA_VERSION` 164. Retiro del titular
integrado con Caja (jornada propia, billetes con existencias, `CASH_OUTFLOW`, EG
global), Contabilidad (débito pasivo de depósitos, crédito caja de gaveta por
roles), subledger `CASH_WITHDRAWAL`, comprobante MOV inmutable y auditoría, en una
transacción verificada al COMMIT. Desde el umbral de doble control del producto,
solicitud con reserva operativa, aprobación por otra persona y entrega posterior
que consume la reserva una vez. API: `POST/GET /accounts/:id/withdrawals`,
`GET /accounts/:id/withdrawals/context`, `GET /accounts/withdrawals/pending`,
`GET /accounts/withdrawals/:id[/voucher]`,
`POST /accounts/withdrawals/:id/{approve,reject,cancel,execute}`. Transferencias,
intereses y comisiones siguen sin habilitar. Contrato y riesgos:
[fase 2C](CUSTOMER_ACCOUNTS_WITHDRAWALS_PHASE_2C.md).

## 18. Fase 2D implementada en local: estados de cuenta (168)

Migración **168** (`algocredito_{preflight,upgrade,verify}_168_customer_accounts_statements.sql`),
baseline v168 desde historia y `EXPECTED_SCHEMA_VERSION` 168. Consulta por
período con fecha de la empresa (saldo inicial, créditos, débitos, saldo final y
saldo posterior por fila, todo del subledger), emisión de un documento EDC con
snapshot inmutable y huellas, PDF determinista y reimpresión verificada; consulta
propia por vínculo confirmado. Solo documentos: ningún movimiento, asiento ni
saldo nuevo. Contrato y límites:
[fase 2D](CUSTOMER_ACCOUNTS_STATEMENTS_PHASE_2D.md).

## 19. Fase 2E implementada en local: transferencias internas (169)

Migración **169** (`algocredito_{preflight,upgrade,verify}_169_customer_accounts_transfers.sql`),
baseline v169 desde historia y `EXPECTED_SCHEMA_VERSION` 169. Transferencias entre
cuentas de la misma empresa, sucursal y moneda: un hecho contable de pasivo a
pasivo y dos movimientos que lo comparten, aprobación con reserva desde el umbral
del producto, reversos con asiento inverso y compensación de ambos movimientos,
comprobante MOV y estados de cuenta con transferencias. Sin Caja ni préstamos.
Contrato, componentes protegidos ampliados y límites:
[fase 2E](CUSTOMER_ACCOUNTS_TRANSFERS_PHASE_2E.md).

## 20. Fase 2F implementada en local: pagos de préstamos desde cuentas (170)

Migración **170** (`algocredito_{preflight,upgrade,verify}_170_customer_accounts_loan_payments.sql`),
baseline v170 desde historia y `EXPECTED_SCHEMA_VERSION` 170. El titular, en
persona, autoriza pagar cuotas o abonar a capital de su préstamo con su cuenta: el
cobro canónico de Préstamos con la cuenta como fuente de fondos (mismo reparto, REC
y contabilidad de componentes contra el pasivo de depósitos) y el débito MOV en la
misma transacción; aprobación con reserva desde el umbral del producto; reverso por
la anulación canónica del cobro. Sin Caja, CJ ni EG; préstamos sin referencia a
cuentas. Contrato, componentes protegidos ampliados y límites:
[fase 2F](CUSTOMER_ACCOUNTS_LOAN_PAYMENTS_PHASE_2F.md).

## 21. Fase 2G implementada en local: débitos automáticos de cuotas (171)

Migración **171** (`algocredito_{preflight,upgrade,verify}_171_customer_accounts_autodebit.sql`),
baseline v171 desde historia y `EXPECTED_SCHEMA_VERSION` 171. El titular autoriza en
persona (formulario firmado digitalizado en el expediente del préstamo o archivado)
que sus cuotas se paguen al vencer desde su cuenta; otra persona aprueba cuando la
empresa lo exige. El worker cobra cada obligación una sola vez con el cobro canónico
de 2F (origen `AUTO_DEBIT`), con el importe que decide el motor de préstamos en ese
momento, todo o nada y con reintentos acotados; el reverso es la anulación canónica.
Sin Caja, CJ ni EG; préstamos sin referencia a cuentas ni mandatos. Contrato,
componentes protegidos ampliados y límites: [fase 2G](CUSTOMER_ACCOUNTS_AUTODEBIT_PHASE_2G.md).

## 22. Cierre 2H-03 en local: alertas operativas de débitos automáticos (172)

Migración **172** (`algocredito_{preflight,upgrade,verify}_172_customer_accounts_autodebit_alerts.sql`),
baseline v172 desde historia y `EXPECTED_SCHEMA_VERSION` 172. Una alerta por ejecución y
tipo (fallo definitivo, reintentos agotados, fallo técnico reiterado, ejecución sin procesar
más allá del margen) con historia de solo añadir; bandeja «Alertas» en `/cuentas` para
consultar, filtrar, reconocer y marcar atendida, y avisos internos con alcance de permiso,
sucursal y cartera. No cobra ni reintenta. Detalle, pruebas y límites:
[informe 2H §16](CUSTOMER_ACCOUNTS_INTEGRATION_VALIDATION_PHASE_2H.md#16-cierre-de-2h-03-alertas-operativas-de-débitos-automáticos-2026-10-22).

## 23. Estado vigente y reporte de saldos (2026-11-09)

Clasificación de todas las capacidades (completas, parciales y pendientes de decisión), reporte de saldos de la
cartera de cuentas (`GET /accounts/summary` y `GET /accounts/export`, solo lectura, sin migración), aviso de cierre
con saldo, inactividad (marcar y avisar, calculada al leer) y versión nueva de producto desde la pantalla, con
versión esperada, y reporte de movimientos por período (`GET /accounts/movements/summary|detail|export`, con filtros de cuenta, tipo y estado), y cierre con saldo en un paso (`/accounts/:id/closing/context`, `/accounts/:id/closings`, `/accounts/closings/:id/complete|cancel`, migración 187), y comisión de mantenimiento mensual (`/accounts/products/:id/fee-terms`, `/accounts/:id/fees`, `/accounts/fee-charges/:id/refunds`, bandejas de tarifas y devoluciones; cobro solo del proceso automático, migración 188), y depósitos por transferencia bancaria y cheque (`/accounts/:id/bank-deposits`, `/accounts/bank-deposits/:id/confirm|reject|return|reversals`, `/accounts/bank-deposit-reversals/:id/approve|reject|cancel`; acreditación solo al confirmar otra persona en el banco, migración 189, [diseño e implementación](CUSTOMER_ACCOUNTS_NON_CASH_DEPOSITS_DESIGN.md)): [estado vigente y reporte de saldos](CUSTOMER_ACCOUNTS_STATE_AND_BALANCE_REPORT_2026-11-09.md).
