# Cuentas de Clientes — fase 1.5: cierre de seguridad y habilitación

> Actualización contractual3D: [habilitación institucional por declaración OWNER](CUSTOMER_ACCOUNTS_OWNER_ENABLEMENT_PHASE_3D.md)
> complementa el origen firmado anterior sin cambiar claves ni sobres. Este documento
> conserva su corte histórico. La admisión fiscal y la excepción expresamente
> autorizada de devolución de fondos existentes se describen en el contrato3D;
> no cambian fórmulas, asientos ni controles restantes. Estado actual: PROJECT_STATE.

> Diagnóstico operativo actualizado (2026-10-24): [Configuración de Cuentas — UX y
> proceso administrativo](CUSTOMER_ACCOUNTS_CONFIGURATION_UX.md). El CLI y la API
> interna importan documentos ya firmados; no constituyen un expediente completo
> de solicitud/revisión/emisión. El almacén de confianza implementado está en
> regulatory-trust.ts y permanece vacío en el release; no confundir el archivo
> propuesto en secciones iniciales con un artefacto existente. Sin nueva emisión
> ni cambios de claves o contratos.

Estado: **IMPLEMENTADO Y VALIDADO EN LOCAL (migración 161), 2026-10-18.** Las
secciones 1–3 conservan el diseño aprobado; la sección 11 describe lo que se
construyó, las diferencias con el diseño y los procedimientos operativos. No cambia
Billing, precios, contratos de AlgoBack ni el Financial Core. Sin commit, push,
tag ni deploy. No es asesoría legal ni regulatoria.

Fecha: 2026-10-18. Continúa la
[arquitectura de Cuentas de Clientes](CUSTOMER_ACCOUNTS_ARCHITECTURE.md)
(fase 1 implementada y validada en local, sección 13).

## 0. Estado detectado

- HEAD `53acbeb`, producto **1.4.2** (sin cambio de versión).
- Schema de repositorio, baseline y `EXPECTED_SCHEMA_VERSION`: **160**, solo en el
  working tree (sin commit). La base local persistente no se migró.
- La siguiente versión libre es **161**.
- La fase 1 no tiene saldos ni movimientos: `monetaryOperations: 'NOT_IMPLEMENTED'`.

Fuentes revisadas: `users`/`memberships` (install), `employees` (084),
`clients` y `client_identity_documents` (022/023), migración 160, middleware del
plano interno, firma de releases (`deployment/scripts/lib/package.sh`), catálogo
de entitlements (`backend/src/shared/entitlements.contract.ts`), esquema del
catálogo AlgoBack, CHECK de `plans.included_modules` (096/097), eventos y roles
contables (120/140/141), `cash_movements` (049/053/116) y plantillas del plan de
cuentas (138/140).

---

## 1. Riesgos identificados

| Id | Riesgo | Severidad antes de dinero | Evidencia |
| --- | --- | --- | --- |
| R1 | El rol runtime tiene `EXECUTE` sobre `account_authorization_record_160`. Cualquier código o credencial del runtime en el tenant de sesión puede registrar una autorización legal sin pasar por el plano interno. | **P1** | `runtime-privileges.sql` solo revoca `PUBLIC`; la función confía en `app.tenant_id`. |
| R2 | La autorización vigente es la última fila de la tabla. No lleva firma: una fila insertada por quien tenga acceso de escritura equivale a una licencia. | **P1** | `account_class_authorized_160` solo lee filas. |
| R3 | En ON_PREMISES no hay vía legítima para registrar la autorización. El plano interno usa un secreto HMAC **simétrico**: instalado en el servidor del cliente, permitiría firmar localmente (autoautorización). | **P1** para ON_PREMISES | `internal-platform.middleware.ts` (`timingSafeEqual` sobre secreto compartido). |
| R4 | No hay vínculo entre usuario y cliente. Un empleado puede aprobar, suspender, restringir o cerrar la cuenta propia o de un familiar si otra persona la solicitó. | **P1** | `users` es global y sin documento; `clients` no referencia usuarios. |
| R5 | El único camino usuario→persona es `employees.user_id` (0..1 por empresa) con `document_number` **sin normalizar**; `clients` lo normaliza en una columna generada. Comparar los textos crudos falla en silencio. | P2 | 084 vs 022. |
| R6 | OWNER tiene `*` y recibe todo permiso nuevo. La separación de funciones de la apertura lo bloquea, pero una empresa con un solo usuario no puede aprobar nunca de forma independiente. | P2 | Fase 1. |
| R7 | Una suscripción comercial nunca habilita el módulo: `accounts` no existe en el contrato AlgoBack ni en `plans.included_modules`. | Bloqueo comercial | `OPTIONAL_FEATURE_CATALOG`, CHECK 096/097. |
| R8 | El esquema del catálogo AlgoBack es estricto: si AlgoBack publica `accounts` antes de que AlgoCrédito lo conozca, se rechaza el catálogo completo y se detienen las ventas. | **P1 operacional** | `commercialModuleSchema = z.enum(OPTIONAL_FEATURE_KEYS)`. |
| R9 | No existe en el plan de cuentas una cuenta pasiva de depósitos de clientes ni un rol contable que la represente; `accounting_role_code_valid_140` es una lista cerrada. | Bloqueo fase 2 | 138/140. |
| R10 | `cash_movements.movement_type` y `accounting_events.source_type` son listas cerradas sin tipos de depósito ni retiro. | Bloqueo fase 2 | 053/116/141. |
| R11 | Los recibos REC pertenecen a pagos de préstamo (`payments.receipt_number`); no hay comprobante de operación de cuenta. | Bloqueo fase 2 | Numeraciones 155–158. |
| R12 | La fecha de fin de afiliación se toma del navegador (UTC) en la UI. | P3 | Panel del cliente. |
| R13 | En ON_PREMISES el propietario de la instalación controla sistema operativo, base y código. Ningún control técnico lo detiene por completo; solo pueden hacerse evidentes las alteraciones. | Límite inherente | — |

---

## 2. Identidad y conflictos de interés

### 2.1 Modelo propuesto (migración 161)

**`user_client_links`** (tenant-owned, RLS FORCE, append-only con cierre):

| Campo | Regla |
| --- | --- |
| `tenant_id`, `user_id`, `client_id` | FK compuestas por tenant; el usuario debe tener membresía en la empresa. |
| `basis` | `EMPLOYEE_DOCUMENT` (coincidencia del documento normalizado del empleado), `SELF_DECLARED` (declaración del propio usuario) o `VERIFIED_DOCUMENT` (documento revisado). |
| `employee_id` | Opcional, cuando el vínculo nace de `employees`. |
| `proposed_by`, `confirmed_by`, `confirmed_at` | `confirmed_by` distinto del usuario vinculado. Un vínculo propuesto **ya restringe**: la confirmación solo sirve de evidencia, nunca para relajar. |
| `valid_from`, `ended_at`, `ended_by`, `end_reason` | Cerrar exige otra persona y motivo. No hay DELETE ni UPDATE de identidad. |

Restricciones: un vínculo vigente por `(tenant, user_id, client_id)`. Varios
usuarios pueden vincularse a un cliente y viceversa (cliente con varias
identidades), sin inferencias automáticas de parentesco.

**`user_related_party_declarations`** (opcional, misma forma): declaración de
partes relacionadas (familiares, socios) por el propio usuario o por
cumplimiento. Mismo efecto restrictivo que el vínculo directo. Basta un modelo
simple, sin grafo de parentesco.

**Normalización compartida**: la función inmutable
`identity_document_normalize_161(text)` repite la expresión que usa la columna
generada `clients.normalized_document_number`
(`upper(regexp_replace(btrim(x),'[^A-Za-z0-9]','','g'))`). Se usa en un índice
de expresión sobre `employees`. No se modifica la tabla `employees`.

### 2.2 Detección (sin inferir cuando falta evidencia)

1. Al crear o editar un empleado con `user_id` y documento, o al crear o editar
   un cliente, se buscan coincidencias por `(document_type, documento
   normalizado, issuing_country)` y se registra un vínculo `EMPLOYEE_DOCUMENT`
   propuesto. Es un hecho auditado, no una sugerencia descartable.
2. Al activar el módulo de cuentas se ofrece una declaración obligatoria y
   única por usuario («soy cliente / no soy cliente / tengo partes relacionadas»).
   La declaración queda auditada; mentir es un incumplimiento disciplinario, no
   técnico.
3. Si no hay ni vínculo ni declaración, la guarda de decisión compara además el
   documento normalizado del empleado del actor con los documentos del titular.
   Si coinciden, rechaza (**fallo cerrado**) aunque el vínculo no exista.

### 2.3 Controles (base y servicio)

Función `account_actor_conflicted_161(tenant, account_id, actor)`: verdadera si
el actor está vinculado o declarado relacionado con cualquier parte vigente
de la cuenta, o si se cumple la coincidencia del 2.2.3.

| Acción | Usuario vinculado | Efecto |
| --- | --- | --- |
| Consultar su propia cuenta | **Permitido** con una vista propia (`GET /me/accounts`, solo lectura) que no requiere `accounts.view` y no expone otras cuentas. | Preserva la consulta legítima. |
| Solicitar apertura para sí | Permitido como cualquier cliente. La separación de funciones ya impide que la decida. | — |
| Aprobar o rechazar apertura | **Rechazado** (`ACCOUNT_CONFLICT_OF_INTEREST`, 403), también en la base. | SoD |
| Suspender, reactivar, restringir, cerrar | **Rechazado.** | SoD |
| Fase 2: aprobar retiro, reverso, ajuste, excepción de límite, liberar retención | **Rechazado.** | SoD |
| Fase 2: registrar como cajero un depósito o retiro en su propia cuenta | **Rechazado.** Lo atiende otro cajero. | SoD |
| Editar el expediente o el perfil de cumplimiento propio | **Rechazado** para preparar y revisar; permitido solicitar corrección. | SoD |

OWNER no tiene excepción, igual que en el reverso manual (148) y en la apertura
(160). En una empresa de un solo usuario, el producto informa que no hay
aprobador independiente y la apertura queda pendiente. Se documenta que operar
captación exige al menos dos personas.

Auditoría: cada rechazo por conflicto se registra con el evento
`ACCOUNT_CONFLICT_BLOCKED` (sin datos personales en la metadata), además de los
eventos de vínculo `USER_CLIENT_LINK_PROPOSED`, `CONFIRMED` y `ENDED`.

---

## 3. Autorización regulatoria firmada por la plataforma

### 3.1 Principios

- La autorización es un **documento firmado con clave asimétrica (Ed25519)**
  por la plataforma. La clave privada nunca sale de la plataforma: no viaja en
  ningún paquete ni existe herramienta local para firmar.
- Mismo formato en CLOUD y ON_PREMISES: en CLOUD el plano interno transporta
  el documento firmado; en ON_PREMISES lo importa un comando administrativo.
- Una fila sin firma válida **no es autoridad**. Importar una autorización solo
  abre la llave legal: la captación sigue exigiendo la llave comercial, un
  producto configurado y aprobación independiente en cada apertura.

### 3.2 Documento firmado

Canonicalización JSON (RFC 8785 / JCS), firma sobre los bytes canónicos:

```json
{
  "format": "algocredito.regulatory-authorization/1",
  "authorizationId": "uuid",
  "sequence": 3,
  "previousAuthorizationId": "uuid|null",
  "installationId": "uuid",
  "tenantId": "uuid",
  "tenantLegalId": { "type": "RNC", "number": "1-01-00000-0" },
  "regulatoryClass": "DEPOSIT_TAKING",
  "action": "GRANTED | SUSPENDED | REINSTATED | REVOKED",
  "authority": "texto",
  "licenseReference": "texto",
  "scope": "texto opcional",
  "validFrom": "2026-11-01",
  "validUntil": "2027-10-31",
  "evidenceSha256": "64 hex",
  "issuedAt": "2026-10-20T15:00:00Z",
  "issuer": { "keyId": "regauth-2026-01", "actorId": "uuid de la persona de la plataforma" }
}
```

Envoltura: `{ "document": <objeto>, "signature": "base64url", "keyId": "..." }`.

### 3.3 Validaciones al importar y al usar

| Validación | Regla |
| --- | --- |
| Firma y confianza | Clave pública fijada en `deployment/trust/regulatory-authority-keys.json` (keyId, clave Ed25519, ventana de validez, estado). Ese archivo va en `SHA256SUMS` y en la firma del release. Una clave fuera de su ventana o revocada se rechaza. |
| Instalación | `installationId` debe coincidir con la identidad inmutable de la instalación (tabla singleton `platform_installation_identity`, creada al instalar; en CLOUD, la identidad del despliegue). Un documento de otra instalación se rechaza. |
| Tenant | `tenantId` existe en esta instalación y `tenantLegalId` coincide con la identidad legal registrada de la organización. |
| Clase | Debe ser una clase del catálogo que requiera autorización. `INTERNAL_ONLY` no se importa. |
| Vigencia | `validUntil` es **obligatorio**, con un máximo de 13 meses en ON_PREMISES. No se importa un documento ya vencido. El efecto se evalúa en la fecha local de la empresa. |
| Orden y reproducción | `authorizationId` es único; `sequence` debe ser estrictamente creciente por (tenant, clase); `previousAuthorizationId` debe ser el último importado. No se puede reimportar ni retroceder. |
| Transición | Las mismas transiciones que la 160 (`REINSTATED` solo después de `SUSPENDED`, etc.). |
| Revocación | Un `REVOKED` o `SUSPENDED` firmado se importa como cualquier otro documento. La vigencia corta hace que, si una revocación no llega, la autorización igual caduque. Lista de claves revocadas en cada release. Consulta en línea opcional cuando haya conectividad. |
| Uso | En cada decisión (crear versión de producto, activar cuenta, fase 2: operar) el backend vuelve a verificar la firma del último documento vigente (caché por huella con TTL corto). Fallo de firma = no autorizado, con alerta. |
| Auditoría | Se guardan el documento, la firma, `keyId`, la huella SHA-256 de la envoltura y el operador que importó. Evento `PLATFORM_ACCOUNT_AUTHORIZATION_IMPORTED`. Exportable para la autoridad. |

### 3.4 Prevención de autoautorización

1. **161** revoca `EXECUTE` del runtime sobre `account_authorization_record_160`.
   Ese registro deja de ser autoridad: la 161 añade columnas de envoltura y firma,
   y `account_class_authorized_161` exige el sello de importación.
2. La escritura pasa a `account_authorization_import_161(...)`, `SECURITY DEFINER`,
   ejecutable solo por un rol dedicado `<app>_regulatory` (sin login web, sin
   BYPASSRLS). En CLOUD, el handler del plano interno usa un pool aparte con esa
   credencial. En ON_PREMISES la usa el comando
   `deployment/scripts/regulatory-authorization.sh import <archivo>`, que verifica
   la firma en Node antes de llamar a la función.
3. El runtime web nunca puede escribir autorizaciones; un fallo en la aplicación
   web no basta para obtener una licencia.
4. Límite honesto (R13): en ON_PREMISES quien controla el servidor puede alterar
   el código o la base. La firma hace la alteración **evidente**: una fila sin
   documento firmado válido no opera, la verificación de integridad del release
   detecta código cambiado y la exportación firmada permite a la autoridad
   contrastarla. El resto es contractual y regulatorio.

### 3.5 Flujo operativo ON_PREMISES

1. El propietario genera una **solicitud** local
   (`regulatory-authorization.sh request`): installationId, tenantId, identidad
   legal y clase. No contiene secretos.
2. La envía a la plataforma con la evidencia legal (licencia). La plataforma
   valida con la autoridad, firma y devuelve el documento.
3. El operador importa el documento. Queda en `GRANTED`, válido hasta
   `validUntil`. La renovación sigue el mismo flujo.

---

## 4. Integración comercial con AlgoBack (sin modificar Billing todavía)

### 4.1 Situación

- Los módulos comerciales vienen de `OPTIONAL_FEATURE_CATALOG`. El catálogo
  AlgoBack se valida con `z.enum` de esas claves, en modo estricto.
- `plans.included_modules` tiene un CHECK con lista cerrada (096/097).
- `blockModulesOutsidePlan` bloquea por patrón de API (`optionalModuleFor`) las
  escrituras de módulos que el plan no incluye; las lecturas siguen su regla
  propia (`isReadOnlyRequest`) y sin suscripciones (ON_PREMISES) no bloquea nada.
  `DEV_MODULE_MATRIX` exige una decisión explícita por plan
  (`DEV_REFERENCE_MODULES_BY_EXTERNAL_PLAN`).
- La fase 1 decide la llave comercial por la fuente del entitlement
  (ON_PREMISES o simulador), no por el módulo.

### 4.2 Alcance para una autorización independiente («Billing»)

En una sola entrega, **antes** de que AlgoBack publique el módulo:

1. Añadir `accounts` a `OPTIONAL_FEATURE_CATALOG`, con api
   `^/accounts(/|$)|^/clients/[^/]+/(accounts|affiliations)(/|$)` y rutas `/cuentas`.
   Cumplimiento (`/compliance-profile`) sigue siendo núcleo.
2. Migración: ampliar el CHECK de `plans.included_modules` con `accounts`
   (sin activarlo en ningún plan) y verificarlo.
3. Decidir por plan en `DEV_REFERENCE_MODULES_BY_EXTERNAL_PLAN` (propuesta:
   ningún plan lo incluye hasta que AlgoBack lo publique).
4. Regenerar la copia del contrato en frontend (`sync-entitlements-contract`) y
   su verificación de drift.
5. Sustituir `commercialAccess` por `entitlements.features.accounts`.
   ON_PREMISES pasa a necesitar su propia licencia firmada del módulo (mismo
   mecanismo del 3, clase comercial), en lugar del permiso implícito actual.
6. Pruebas: catálogo con y sin `accounts`, plan que no lo incluye (403 por
   middleware), proyección, matriz DEV y simulador.

### 4.3 Dependencias de AlgoBack

| Dependencia | Detalle |
| --- | --- |
| Código de módulo | `accounts` en `modulos` de los planes que lo vendan. |
| Orden de despliegue | AlgoBack publica **después** de que la versión de AlgoCrédito que lo conoce esté desplegada. Si no, el catálogo entero se rechaza (R8). |
| Precio y límites | Si el módulo tiene cupo propio (cuentas activas), hace falta una clave de límite nueva en el contrato: es otro cambio de contrato. |
| Autorización legal | Separada de la licencia comercial: AlgoBack no concede la autorización regulatoria. |
| Versionado del contrato | Contrato fechado (como la API W 13-10-2026). Sin respuestas inventadas mientras no llegue. |
| Plano interno | Endpoint para emitir documentos firmados (sección 3) o integración con la plataforma que firma. |

---

## 5. Preparación financiera (fase 2, sin implementar)

### 5.1 Subledger de cuentas (autoridad del saldo)

- **`customer_account_transactions`**: un hecho por operación (tipo, importe
  `numeric(18,2)`, moneda, cuenta, canal, actor, idempotencia, fingerprint,
  estado `POSTED`/`REVERSED`, referencia de reverso, enlace a `cash_movements`,
  `payments`, `loan_disbursements` o `accounting_events`). Append-only.
- **`customer_account_entries`**: asientos del subledger por cuenta (débito o
  crédito, ordinal por cuenta). La suma de entradas es el saldo contable.
- **`customer_account_balances`**: proyección con versión, actualizada en la
  misma transacción bajo bloqueo de la fila de la cuenta, verificable contra
  las entradas. El saldo **no se edita**: solo cambia por entradas.
- **`customer_account_holds`**: retenciones (judicial, garantía) que reducen el
  disponible. Liberar una exige otra persona.
- Disponible = contable − retenciones. Sin sobregiro (`overdraft_limit = 0`).
  Restricciones `NO_DEBITS`/`NO_CREDITS`/`TOTAL` y estado `ACTIVE` se aplican
  en la base.
- Concurrencia: bloqueo de la fila de la cuenta; en transferencias, en orden
  ascendente de id para evitar deadlocks. Idempotencia por
  `(tenant, idempotency_key)` con comparación semántica, como DIS-01.
- Cierre de cuenta: exige saldo cero y ninguna retención.

### 5.2 Caja CJ/EG

- Depósito en efectivo: `cash_movements` de entrada con denominaciones reales y
  custodia válida (P0-4.1) y código **CJ** en la misma transacción. Retiro:
  salida con **EG**, disponibilidad física y disponible de la cuenta.
- Tipos nuevos de movimiento (`ACCOUNT_DEPOSIT`, `ACCOUNT_WITHDRAWAL`) en una
  migración nueva. Cuadre y cierre de jornada los incluyen sin reglas nuevas
  de tolerancia.
- Un reverso compensa con las mismas denominaciones, como el void de cobro.

### 5.3 Contabilidad

- Nueva edición de plantilla (`RD_LENDING_SME` 2026.3) con la cuenta pasiva
  «Depósitos de clientes — ahorro a la vista» y, para fases posteriores,
  intereses por pagar, gasto por intereses y retenciones por pagar.
  Las ediciones publicadas no se modifican.
- Roles nuevos `CUSTOMER_DEPOSIT_LIABILITY` (pasivo, naturaleza acreedora) y,
  más adelante, `DEPOSIT_INTEREST_EXPENSE`/`DEPOSIT_INTEREST_PAYABLE`, con su
  compatibilidad de clase en la base.
- `accounting_events.source_type` nuevos (`ACCOUNT_DEPOSIT`, `ACCOUNT_WITHDRAWAL`,
  `ACCOUNT_TRANSFER`, `ACCOUNT_REVERSAL`). Depósito en efectivo: débito a control
  de caja del cajero, crédito a depósitos de clientes. Retiro: al revés.
- Conciliación subledger ↔ mayor por cuenta y moneda, como la de cartera (140).
  Empresas existentes reciben la cuenta mediante la función de siembra, sin
  tocar lo personalizado.

### 5.4 Recibos

- Comprobante propio de operación de cuenta, con snapshot inmutable y
  reimpresión idéntica. Nuevo módulo de numeración `ACCOUNT_VOUCHER`
  (p. ej. `MOV-{YYYY}-{SEQ:6}`). **No** se usa REC, que sigue siendo del cobro
  de préstamo.
- El comprobante muestra cajero, código de cajero, sucursal, caja, operación
  CJ/EG, cuenta enmascarada y saldo resultante (del subledger).

### 5.5 Préstamos

- **Pago desde cuenta**: método `ACCOUNT_DEBIT` en el registro de pago existente.
  En una transacción, débito en la cuenta, `payments` y `payment_allocations`
  con el waterfall vigente (mora, interés, cargos, capital), recibo REC y evento
  contable. Sin un repartidor nuevo.
- **Desembolso a cuenta**: método `ACCOUNT_CREDIT` en el desembolso existente,
  con crédito en la cuenta y su asiento.
- **Débito automático** (posterior): mandato firmado por el titular, intento
  idempotente por cuota, sin reintentos agresivos.
- Ambos tocan Payments, Loans y Disbursements: requieren autorización del
  Financial Core y recertificación P0-1 a P0-4.

### 5.6 Invariantes de fase 2

1. Saldo = suma de entradas; proyección verificable y nunca editable.
2. Disponible ≥ 0, sin sobregiro; restricciones y estado aplicados en la base.
3. Cada operación monetaria tiene exactamente un evento contable, y una
   operación física de caja con CJ/EG cuando es efectivo.
4. Las correcciones son reversos compensatorios trazables; nunca se borra.
5. Ninguna operación sobre una cuenta propia o de parte relacionada (2.3).
6. Sin autorización legal firmada vigente, no se opera.

---

## 6. Migraciones necesarias

| Versión | Contenido | Autorización |
| --- | --- | --- |
| **161** | `user_client_links`, declaraciones de partes relacionadas, normalización e índice de expresión sobre `employees`, `account_actor_conflicted_161` y guardas en `customer_accounts`/perfiles; identidad de instalación; columnas de envoltura y firma en autorizaciones; `account_authorization_import_161` y `account_class_authorized_161`; `REVOKE EXECUTE` del runtime sobre la función 160; rol `_regulatory` en `runtime-privileges.sql`. Sin dinero. | Fase 1.5 (no financiera) |
| **162** | Módulo comercial `accounts`: ampliación del CHECK de `plans.included_modules` y sus verificaciones. | Billing |
| **163+** | Subledger, balances, retenciones, tipos nuevos de caja y eventos contables, plantilla 2026.3 y roles, módulo de numeración `ACCOUNT_VOUCHER`, métodos de pago y desembolso. | Financial Core (fase 2) |

Cada una con preflight, verify (que acepte también `baseline_vNNN`), baseline
reconstruido, catálogos nuevos añadidos a `KEEP_DATA_TABLES` y compatibilidad
completa. No se editan versiones existentes.

## 7. Archivos afectados (previstos)

- **161**:
  - `database/algocredito_{preflight,upgrade,verify}_161_*.sql`, `deployment/scripts/lib/runtime-privileges.sql`;
  - `backend/src/modules/accounts/*` (guarda de conflicto, autorización firmada, `/me/accounts`);
  - `backend/src/modules/customers/client-compliance.service.ts`, `employees/*` (propuesta de vínculo);
  - `backend/src/modules/internal-platform/*` (envoltura firmada, pool regulatorio);
  - `backend/src/core/config/environment.ts`;
  - `deployment/scripts/regulatory-authorization.sh` y `deployment/trust/regulatory-authority-keys.json`;
  - frontend: perfil de usuario (declaración), vista «Mis cuentas», motivo de bloqueo por conflicto.
- **Comercial**:
  - `backend/src/shared/entitlements.contract.ts` y su copia generada en frontend;
  - `plan-catalog.contract.ts`, `dev-subscription.service.ts`, `account-gates.ts`;
  - migración 162.
- **Fase 2**:
  - módulos `accounts` (ledger), `cash` (tipos y comprobante), `accounting` (roles, eventos, conciliación), `payments`/`loans` (métodos), `numbering` (`ACCOUNT_VOUCHER`), `receipts`;
  - todos dentro del perímetro del Financial Core.

## 8. Pruebas requeridas

**161 (RED antes, GREEN después):**

- Conflictos:
  - un empleado vinculado no aprueba, suspende, restringe ni cierra la cuenta propia (servicio y SQL directo), incluido OWNER;
  - con vínculo solo propuesto también se bloquea;
  - sin vínculo pero con el mismo documento normalizado, bloqueado;
  - otro empleado sí puede;
  - `/me/accounts` muestra solo sus cuentas, sin `accounts.view`;
  - el cierre de un vínculo exige otra persona.
- Autorización firmada:
  - firma válida importa;
  - firma alterada, clave desconocida, revocada o vencida, otra instalación, otro tenant o identidad legal distinta: rechazadas;
  - `sequence` repetido o menor, `previousAuthorizationId` incorrecto y documento vencido: rechazados;
  - `REVOKED` y `SUSPENDED` bloquean;
  - la autorización caduca en `validUntil`.
- Privilegios:
  - el runtime ya no puede ejecutar 160 ni 161;
  - una fila insertada por el dueño sin firma no autoriza;
  - el comando ON_PREMISES nunca firma;
  - el rol `_regulatory` sin BYPASSRLS.
- Upgrade 160→161 con autorizaciones 160 existentes: quedan **no vigentes** hasta reimportarlas firmadas (decisión: no se convierten automáticamente).

**Comercial**: catálogo AlgoBack con y sin `accounts`, orden de despliegue,
middleware por plan, matriz DEV, ON_PREMISES con licencia de módulo.

**Fase 2**: concurrencia del saldo (N retiros simultáneos contra el mismo
disponible), idempotencia semántica, restricciones, reversos, caja física con
CJ/EG y cuadre, contabilización y conciliación, pago de cuota desde cuenta con
el waterfall intacto, recibos con reimpresión idéntica, P0-1 a P0-4 completos,
PostgreSQL completo 0 FAIL/0 SKIP, E2E Chromium y WebKit.

## 9. Alcance de autorización (tres autorizaciones separadas)

1. **Fase 1.5, no financiera:**
   > AUTORIZO IMPLEMENTAR CUENTAS DE CLIENTES FASE 1.5 (identidad, conflictos de
   > interés y autorización regulatoria firmada) según
   > CUSTOMER_ACCOUNTS_PHASE_1_5_SECURITY.md, con la migración 161.

   Decisiones a confirmar en esa autorización:
   - que las autorizaciones 160 sin firma dejen de ser vigentes al subir a 161;
   - el máximo de vigencia de 13 meses en ON_PREMISES;
   - que la declaración del usuario sea obligatoria.
2. **Comercial (Billing):**
   > AUTORIZO MODIFICAR BILLING para incorporar el módulo comercial accounts
   > según la sección 4.2, con la migración 162, sin activarlo en ningún plan.

   Requiere la confirmación previa de AlgoBack sobre el código y la fecha.
3. **Fase 2 (Financial Core):**
   > AUTORIZO MODIFICAR EL FINANCIAL CORE PROTEGIDO para implementar depósitos y
   > retiros en efectivo de ahorro a la vista según la sección 5, limitado a
   > [operaciones].

   Se recomienda empezar solo con depósito y retiro en efectivo; pago desde
   cuenta y desembolso a cuenta, después.

## 10. Plan para comenzar la fase 2

1. Cerrar 161 (conflictos y autorización firmada) y su validación completa.
2. Autorización comercial y 162, coordinada con AlgoBack (o licencia firmada de
   módulo para ON_PREMISES).
3. Confirmar con un asesor regulatorio: licencia, encaje, reportes (por ejemplo
   a la unidad de análisis financiero), límites, retenciones fiscales e intereses.
4. Diseño detallado de 163 (subledger, caja, contabilidad y comprobante)
   aprobado.
5. Implementar en este orden, cada paso con RED/GREEN y recertificación:
   1. depósito en efectivo;
   2. retiro en efectivo;
   3. reverso;
   4. retenciones;
   5. pago de cuota desde cuenta;
   6. desembolso a cuenta;
   7. transferencias internas;
   8. intereses (fase posterior).
6. Recertificación del Financial Core (P0-1 a P0-4, PostgreSQL completo) y E2E
   antes de declarar la fase 2 lista en local. Producción requiere además las
   dependencias operativas vigentes (paquete de commit limpio y E2E del
   candidato instalado).

---

## 11. Implementación (migración 161) — 2026-10-18

Autorización del propietario: «AUTORIZO IMPLEMENTAR LA FASE 1.5 DE SEGURIDAD» y
«AUTORIZO CREAR LA SIGUIENTE MIGRACIÓN DISPONIBLE, prevista como 161». Sin
autorización para lógica financiera: no se tocaron saldos, movimientos, Caja,
Contabilidad, pagos ni Billing. La 160 y todas las migraciones anteriores siguen
intactas; 161 redefine funciones de la 160 por `CREATE OR REPLACE` dentro de su
propio archivo.

### 11.1 Riesgos cerrados

| Riesgo | Cierre |
| --- | --- |
| R1 runtime registra autorizaciones | `account_authorization_record_160` ahora solo lanza `ACCOUNT_AUTHORIZATION_UNSIGNED_RETIRED`; `runtime-privileges.sql` revoca su `EXECUTE` y el de `account_authorization_import_161` al runtime, y le retira `INSERT/UPDATE/DELETE/TRUNCATE` sobre `account_signed_authorizations` y `platform_installation_identity`. |
| R2 última fila sin firma | `account_signed_authorizations` guarda el documento canónico, su SHA-256, la firma y el `keyId`. La base valida forma, tenant, instalación, identidad legal, clase, secuencia, transición y vigencia; **no puede verificar Ed25519**, por eso el backend vuelve a verificar la firma en cada decisión (`storedAuthorizationTrusted`, caché por huella de todos los campos y del almacén de confianza). Una fila alterada o insertada sin firma válida no habilita. Las filas sin firma de la 160 se conservan como evidencia (`legacyUnsignedRecords`) y nunca habilitan. |
| R3 ON_PREMISES sin vía segura | Mismo documento en CLOUD y ON_PREMISES; importación por un rol de base dedicado (`APP_DB_REGULATORY_ROLE`, `REGULATORY_DATABASE_URL`) con `EXECUTE` solo sobre la importación y la identidad de instalación. Herramienta `backend/dist/operations/regulatory-authorization.cli.js`. No hay secreto compartido ni firmador local. |
| R4/R5 vínculo usuario-cliente | `identity_document_normalize_161` normaliza ambos lados; coincidencia objetiva `employees.user_id` + documento normalizado ↔ cliente; `user_client_links` (PENDING/CONFIRMED/DISMISSED/ENDED) con historia append-only; declaraciones versionadas. Guardas en PostgreSQL y servicio bloquean decisiones sobre cuentas y perfiles de cumplimiento. |
| R6 OWNER | Sin excepción: la declaración vigente y los vínculos también lo bloquean. |

### 11.2 Diferencias con el diseño

- El almacén de claves públicas vive en `backend/src/modules/accounts/regulatory-trust.ts`
  (`RELEASE_TRUST_STORE`), dentro del código compilado cubierto por `SHA256SUMS` y
  por la firma opcional del release, en lugar de `deployment/trust/…`. Está
  **vacío** hasta que la plataforma publique su primera clave: ninguna clase
  regulada se habilita con el release actual. `REGULATORY_TRUST_FILE` solo se
  acepta con `NODE_ENV` development/test (la configuración lo rechaza en
  producción y el módulo falla cerrado).
- La vigencia máxima de 13 meses se exige en todas las instalaciones (CLOUD y
  ON_PREMISES), por CHECK en la base y en el esquema del documento. Si
  `legalValidUntil` es anterior, prevalece.
- La herramienta ON_PREMISES es un CLI de Node (no un script Bash) para reutilizar
  la misma verificación del backend.
- La verificación de firma ocurre en el backend; la base no la replica (no hay
  Ed25519 en PostgreSQL 17 sin extensiones).

### 11.3 Procedimientos operativos

Ningún paso usa ni guarda claves privadas en la instalación.

1. **Identidad de instalación.** `node backend/dist/operations/regulatory-authorization.cli.js installation-id`
   con `REGULATORY_DATABASE_URL` del rol regulatorio. Se crea al primer uso y es inmutable.
2. **Solicitud.** `... request --tenant <uuid> --class DEPOSIT_TAKING --output solicitud.json`:
   instalación, tenant, identidad legal y clase; sin secretos. Se entrega a la
   plataforma con la evidencia legal.
3. **Emisión.** La plataforma valida con la autoridad, firma con su clave
   Ed25519 (fuera de este repositorio) y devuelve la envoltura
   `{document, keyId, signature}`. La secuencia y `previousAuthorizationId`
   encadenan cada documento con el anterior de la misma clase.
4. **Importación.** `... verify --file autorizacion.json` y luego
   `... import --file autorizacion.json --operator "<persona>" --execute`. En
   CLOUD el mismo documento llega por el plano interno firmado
   (`POST /internal/platform/tenants/:tenantId/account-authorizations`, `PLATFORM_API`). Se
   rechazan firma inválida o alterada, clave desconocida/fuera de ventana/revocada,
   otra instalación, otro tenant o identidad legal, clase no regulada, documento
   vencido, emitido en el futuro, secuencia retrocedida o repetida y documento
   revocado. Reimportar el mismo documento es idempotente. Auditoría
   `PLATFORM_ACCOUNT_AUTHORIZATION_IMPORTED`.
5. **Renovación.** Nuevo documento `GRANTED`/`REINSTATED` con la secuencia
   siguiente antes del vencimiento. Sin renovación, la clase deja de habilitar
   operaciones nuevas el día siguiente a `validUntil`; la historia se conserva.
6. **Revocación.** Documento firmado `SUSPENDED`/`REVOKED` (inmediato al
   importarse) o, sin conectividad, una versión del release con el documento en
   `revokedAuthorizations` o la clave en estado `REVOKED`. La vigencia corta
   garantiza la caducidad aunque no llegue la revocación.
7. **Rotación de claves.** Varias claves con ventana `notBefore/notAfter`. Una
   `RETIRED` sigue verificando lo emitido en su ventana; una `REVOKED` invalida
   todo lo que firmó.

### 11.4 Conflictos de interés

- **Declaración** (Mi perfil → Integridad y mis cuentas): obligatoria para
  quien tenga `accounts.approve`, `accounts.manage`, `identity.conflicts.manage` o `clients.compliance.review`
  antes de decidir. Versionada e inmutable, vigencia por defecto 12 meses y
  máximo 13, revisión por otra persona. Una declaración negativa no anula una
  coincidencia objetiva.
- **Administración** (`/cuentas?pestana=conflicts`, permiso nuevo
  `identity.conflicts.manage`, solo concedible por OWNER): vínculos con
  documento enmascarado (`•••` + últimos 4), confirmar, descartar (solo
  coincidencias documentales entre personas distintas) o terminar, con motivo,
  versión y auditoría. Nadie resuelve un vínculo propio ni revisa su
  declaración.
- **Bloqueos**: aprobar, rechazar, suspender, reactivar, restringir y cerrar
  (trigger de eventos de estado y de actor) y preparar o revisar el perfil de
  cumplimiento. Códigos `ACCOUNT_CONFLICT_OF_INTEREST`,
  `CONFLICT_DECLARATION_REQUIRED`, `CLIENT_COMPLIANCE_CONFLICT_OF_INTEREST`.
  `account_actor_conflicted_161` queda preparada para depósitos, retiros,
  reversos, transferencias y pagos de fase 2, sin implementarlos.
- **Mis cuentas** (`GET /api/me/accounts`): solo vínculos CONFIRMED del usuario de
  sesión con el titular; sin parámetros de titularidad, sin capacidades
  administrativas ni operaciones monetarias.

### 11.5 Límite honesto

En ON_PREMISES quien administra por completo el sistema operativo o PostgreSQL
(superusuario o dueño del schema) puede modificar código o datos. Los controles
de 161 impiden que la aplicación web o el runtime se autoautoricen y hacen
**evidente** cualquier alteración (firma inválida, integridad del release), pero
no sustituyen los controles contractuales y regulatorios sobre el operador.

### 11.6 Validación local

Detalle de comandos y resultados en [TESTING](../../../docs/TESTING.md),
sección «Seguridad de Cuentas de Clientes161». Solo clústeres desechables; la
base local persistente no se migró ni se consultó.
