# Arquitectura modular de AlgoCredito

## Estado de este documento

Este documento describe la dirección arquitectónica de AlgoCredito. La línea
base vigente es un monolito modular con Angular, Node.js y PostgreSQL. Estado,
schema y baseline actuales viven en
[`../../../docs/PROJECT_STATE.md`](../../../docs/PROJECT_STATE.md), para evitar
duplicar versiones que cambian entre releases.

Las etiquetas usadas son:

- **Actual**: existe en la base de código vigente.
- **Parcial**: existe una base funcional, pero no toda la capacidad descrita.
- **Futuro**: decisión de roadmap; no debe asumirse implementada.

## Visión del producto

AlgoCredito evoluciona de un gestor de préstamos hacia una plataforma modular
para originación de crédito, administración de cartera, cobranza y operaciones
financieras. Debe servir tanto como SaaS Cloud para varias empresas como
instalación On-Premises para una sola empresa, sin bifurcar el producto.

La plataforma persigue cuatro objetivos:

1. Trazabilidad completa desde el cliente hasta la liquidación o recuperación.
2. Integridad financiera, documental y operativa.
3. Configuración por empresa sin debilitar aislamiento ni controles.
4. Crecimiento incremental sin convertir el sistema en un monolito
   desorganizado.

## Principios permanentes

- Angular, Node.js y PostgreSQL son el stack oficial.
- Existe una sola base de código y un solo modelo de datos evolutivo.
- `CLOUD` usa multi-tenancy; `ON_PREMISES` usa un tenant fijo, pero conserva
  tenant, RLS y las mismas defensas internas.
- El tenant se resuelve desde la sesión o configuración segura del backend.
- PostgreSQL conserva RLS, restricciones, transacciones y trazabilidad.
- El backend es la fuente de verdad financiera y de la fecha operativa.
- Auditoría e idempotencia son capacidades transversales, no opcionales.
- Las capacidades pueden habilitarse por modalidad, plan, tenant, rol y
  política; Angular solo refleja la decisión del backend.
- Endpoints, datos, clientes, préstamos, pagos y migraciones existentes deben
  conservar compatibilidad.
- Cada ampliación se entrega por módulo, migración y pruebas independientes.

## Contexto del sistema

```mermaid
flowchart LR
    A["Angular web"] -->|HTTPS, DPoP| B["API Node.js"]
    M["Aplicación móvil Flutter"] -->|HTTPS, DPoP y clientType MOBILE| B
    B --> C["Módulos de dominio"]
    C --> D["PostgreSQL + RLS"]
    C --> E["Almacenamiento privado de archivos"]
    C --> F["Eventos persistidos / outbox"]
    F --> G["Notificaciones internas"]
    F -.-> H["Correo, SMS, push y webhooks futuros"]
```

La unidad de despliegue actual es un **monolito modular**. Sus dominios
comparten proceso y base de datos, pero no propiedad de reglas. Esto reduce
complejidad operacional y permite extraer una capacidad en el futuro solo si
la escala o disponibilidad lo justifican.

## Modalidades de despliegue

| Tema | Cloud | On-Premises |
|---|---|---|
| Configuración | `DEPLOYMENT_MODE=CLOUD` y `TENANCY_MODE=MULTI_TENANT` | `DEPLOYMENT_MODE=ON_PREMISES`, `TENANCY_MODE=SINGLE_TENANT` y tenant fijo |
| Empresas | Registro y múltiples tenants | Una empresa creada en configuración inicial |
| Tenant efectivo | Membresía de la sesión autenticada | Tenant fijo validado contra la sesión |
| Suscripción SaaS | Visible y aplicable | Oculta o deshabilitada |
| Modelo y RLS | Multi-tenant | El mismo modelo multi-tenant, limitado a una empresa |
| Código | Compartido | Compartido |

La configuración de modalidad es exclusiva del backend. No existe endpoint
para cambiarla y Angular no puede proponer un tenant efectivo.

Detalles operativos:
[`MODOS_DE_DESPLIEGUE.md`](MODOS_DE_DESPLIEGUE.md).

## Estructura autoritativa

```text
<raíz del repositorio>/
├── backend/     # API y reglas
├── frontend/    # Angular
├── database/    # instalación, migraciones y verificaciones
└── deployment/  # build, instalación, respaldo y gates operativos
```

Las carpetas heredadas o de respaldo no representan la arquitectura vigente.
Toda documentación nueva debe apuntar a estos cuatro directorios.

## Catálogo de módulos actuales

### Identidad, acceso y seguridad

| Módulo | Estado | Responsabilidad |
|---|---|---|
| `auth` | Actual | Credenciales, preautenticación y emisión controlada de sesión |
| `mfa` | Actual | TOTP, recuperación y enrolamiento |
| `sessions` | Actual | Sesiones revocables, refresh rotativo y DPoP |
| `users` | Actual | Cuentas globales y administración de acceso |
| `roles` | Actual | Roles y permisos aislados por tenant |
| `schedules` | Actual | Horarios reutilizables, excepciones y bypass controlado |
| `profile` | Actual | Datos personales y seguridad propia permitida |

### Empresa y plataforma

| Módulo | Estado | Responsabilidad |
|---|---|---|
| `companies` | Actual | Empresa, zona horaria, moneda y políticas operativas |
| `branches` | Actual | Sucursales tenant-owned, alcance de usuarios, transferencias y contexto operativo |
| `platform` | Actual | Modalidad y configuración inicial segura |
| `subscriptions` | Actual | Prueba, plan y restricciones de escritura |
| políticas centrales | Actual | Versiones de política por tenant y snapshots aplicables |

Facturación SaaS web: la [arquitectura final AlgoBack](ALGOBACK_BILLING_FINAL.md)
deja precios, suscripciones, tarjetas, recurrencia, conversión y e-CF bajo una
única autoridad externa. AlgoCredito conserva UI, límites, entitlements,
cliente S2S y reconciliación. Apple/Google y las reglas financieras de
préstamos permanecen independientes.

### Clientes y documentación

| Módulo | Estado | Responsabilidad |
|---|---|---|
| `customers` | Actual | Clientes, aprobación, asignación y ciclo de vida |
| `documents` | Actual | Metadatos, versiones y acceso seguro a archivos |
| auditoría por cliente | Parcial/Actual | Proyección filtrada de la auditoría general |

### Crédito y contratos

| Módulo | Estado | Responsabilidad |
|---|---|---|
| `products` | Actual | Productos configurables y snapshot del producto |
| `loans` | Actual | Préstamo, estados, términos y cronograma |
| `contracts` | Actual | Contratos versionados, firma y documentos históricos |
| `guarantees` | Actual | Garantes, garantías y requisitos |
| `workouts` | Actual | Reestructuración y refinanciamiento formal |
| `financial-operations` | Actual | Operaciones y reversión uniforme |

### Cartera, cobro y consulta

| Módulo | Estado | Responsabilidad |
|---|---|---|
| `payments` | Actual | Registro, aplicación, idempotencia y anulación de pagos |
| `receipts` | Actual | Snapshot histórico y representación del recibo |
| `cash` | Actual | Cajas, cajeros propios por sucursal, fondeo del oficial de caja, jornadas, movimientos, declaraciones, conciliación y cierres por sucursal y moneda |
| `collections` | Actual | Mora, promesas y gestiones de cobranza |
| `portfolio-aging` | Actual | Antigüedad de saldo, rangos tenant, drill-down y snapshots históricos |
| `portfolio-management` | Actual | Segmentos configurables, destinos operativos, selección y asignación masiva de cartera |
| `collection-goals` | Actual | Metas mensuales, cohortes de cartera, progreso y cierres históricos |
| `portfolio-rates` | Actual | Tasa contractual ponderada, comparabilidad, segmentación y evolución |
| `dashboard` | Actual | Indicadores de lectura |
| `reports` | Actual | Reportes operativos y financieros por tenant |
| `search` | Actual | Búsqueda global autorizada y paginada |
| `notifications` | Actual | Eventos, destinatarios, lectura y preferencias |
| `audit` | Actual | Registro transversal e inmutable de actividad |
| `geolocation` | Actual | Capturas puntuales consentidas, ubicación de garantías y visitas, historial y privacidad |

“Actual” indica presencia funcional, no que toda evolución posible esté
terminada. Cada solicitud debe inspeccionar el flujo concreto antes de asumir
que falta o rehacer una capacidad.

## Límites entre dominios

### Flujo interno

```mermaid
flowchart LR
    R["Ruta"] --> C["Controlador"]
    C --> S["Servicio de aplicación/dominio"]
    S --> P["Repositorio"]
    P --> DB["PostgreSQL"]
    S --> POL["Políticas y permisos"]
    S --> AUD["Auditoría"]
    S --> OUT["Evento persistido / outbox"]
```

- Las rutas solo componen URL, middleware y controlador.
- Los controladores traducen HTTP y no contienen SQL ni reglas financieras.
- Los servicios poseen casos de uso, transiciones, autorización contextual y
  transacciones.
- Los repositorios poseen SQL parametrizado, locks y acceso a datos.
- Los esquemas validan y normalizan entrada, pero no sustituyen las
  restricciones de PostgreSQL.

### Propiedad de datos y decisiones

- `customers` no administra credenciales; `users` no administra expedientes
  crediticios.
- `branches` es una dimensión organizativa dentro del tenant. No reemplaza el
  tenant ni duplica clientes. Conserva origen, atención actual, alcance de
  usuarios y transferencias históricas.
- `products` define reglas reutilizables; `loans` conserva el snapshot que
  realmente se utilizó.
- `loans` posee cronograma y estados. `payments` solicita su actualización
  mediante un caso de uso transaccional, no con SQL disperso.
- `contracts`, `documents` y `guarantees` aportan requisitos al desembolso, pero
  no pueden confirmar el desembolso por sí solos.
- `collections` registra gestión y cálculo de mora, pero un cobro confirmado
  entra por `payments`.
- `cash` no duplica pagos ni modifica saldos. Conserva el contexto operativo,
  calcula cierres desde pagos confirmados y movimientos publicados, y registra
  ajustes posteriores cuando un reverso o una sincronización llega después del
  cierre.
- `geolocation` posee coordenadas, precisión, consentimiento, versiones y
  retención. `customers` conserva la dirección declarada, `guarantees` el bien
  y `collections` la visita; coordinan la captura sin copiar sus reglas.
- Una coordenada indica dónde estaba el dispositivo durante la captura. No
  confirma por sí sola residencia, trabajo, propiedad ni autenticidad de una
  dirección.
- `portfolio-aging` clasifica saldos desde la cuota pendiente más antigua,
  consume únicamente pagos confirmados y conserva cortes analíticos; no
  modifica préstamos, cuotas ni pagos.
- `portfolio-management` reutiliza esa proyección financiera para filtrar y
  materializar selecciones. Conserva el responsable efectivo en `loans`,
  registra el historial de asignación y nunca recalcula saldos.
- `collection-goals` conserva el corte inicial al crear la meta, pero el
  resultado mensual se deriva de pagos confirmados por fecha operativa,
  moneda y alcance. La atribución prioriza cobrador explícito y responsable
  histórico del día del pago; una reasignación, reverso tardío o cambio de
  producto no reescribe resultados cerrados.
- `portfolio-rates` calcula con `numeric`, saldo de capital confirmado y tasa
  contractual del préstamo. Separa monedas, métodos y bases; no convierte tasas
  incompatibles ni consulta la configuración actual del producto.
- `reports` y `dashboard` leen operaciones confirmadas; no duplican cálculos
  que cambien saldos.
- `audit` conserva hechos; una vista específica de usuario, cliente o préstamo
  filtra ese mismo registro y no crea otro historial.
- `notifications` consume eventos y no bloquea una transacción financiera por
  un fallo de entrega.

Un caso de uso que cruza dominios debe tener un coordinador único. Si requiere
atomicidad, comparte un `PoolClient` y una transacción; no anida transacciones
independientes.

## Habilitación modular

### Cliente móvil actual

Cada sesión incluye `mobileCapabilities`, proyección de solo lectura calculada
por backend desde permisos efectivos y estado de suscripción. Flutter utiliza
esa proyección para navegación y acciones, pero cada endpoint conserva su
autorización obligatoria. La ausencia de un módulo en la interfaz nunca
reemplaza RBAC, RLS ni validación de tenant.

### Estado actual

Ya existen señales de habilitación mediante modalidad, suscripción, permisos,
políticas de empresa y configuración de productos.

### Evolución recomendada

Crear incrementalmente un catálogo único de capacidades cuando sea necesario:

```text
capacidad efectiva =
  permitida por modalidad
  AND incluida en plan
  AND habilitada para tenant
  AND permitida por política
  AND autorizada para usuario
```

Este catálogo es **futuro**. No debe agregarse como una colección de `if`
dispersos ni implementarse durante cambios ajenos. El backend calcula la
capacidad efectiva; Angular recibe un resultado de solo lectura para adaptar la
interfaz.

Deshabilitar un módulo no elimina tablas, historial ni controles de tenant. El
dato permanece accesible únicamente mediante flujos autorizados de consulta o
reactivación.

## Invariantes financieras

- PostgreSQL `numeric` y una estrategia decimal coherente son la fuente
  monetaria; no usar `float` binario para decisiones.
- Solo pagos y operaciones vigentes con estado confirmado afectan saldos.
- Anular crea un registro compensatorio y conserva el original.
- Aprobación, documentos completos, desembolso y activación son estados
  distintos.
- Fecha técnica se guarda en UTC; fecha operativa procede del backend con la
  zona horaria de la empresa.
- Un vencimiento se determina a nivel de día operativo, no con la hora del
  dispositivo.
- Producto, política, contrato, recibo y términos relevantes conservan
  snapshots/versiones inmutables.
- Idempotencia, índices únicos y bloqueos protegen pagos, desembolsos,
  reversión y límites concurrentes.
- Las monedas se conservan por préstamo y operación; nunca se agregan monedas
  distintas en un total ambiguo.

Detalles de integridad:
[`AUDITORIA_FINANCIERA.md`](AUDITORIA_FINANCIERA.md) y
[`DOCUMENTOS_CONTRATOS_DESEMBOLSOS.md`](DOCUMENTOS_CONTRATOS_DESEMBOLSOS.md).
La proyección contractual, vigente y ejecutada del cronograma se documenta en
[`TABLA_AMORTIZACION.md`](TABLA_AMORTIZACION.md). El diseño de rendimiento de
PostgreSQL —índices, RLS evaluada una vez por consulta, cerrojos,
configuración, diagnóstico y criterios de crecimiento— está en
[`DATABASE_PERFORMANCE.md`](DATABASE_PERFORMANCE.md); el del backend
—transacciones, cerrojos, idempotencia, pool, timeouts, reintentos,
observabilidad, medición HTTP bajo concurrencia y operación— en
[`BACKEND_PERFORMANCE.md`](BACKEND_PERFORMANCE.md).

## Convenciones de seguridad

1. Resolver identidad, sesión y tenant antes de entrar al dominio.
2. Verificar pertenencia, estado, horario y suscripción.
3. Evaluar permiso y política en el backend.
4. Consultar por identificador interno más tenant bajo RLS.
5. Validar transición, idempotencia y concurrencia.
6. Ejecutar la transacción.
7. Persistir auditoría y evento sin exponer secretos.

Controles permanentes:

- filtros explícitos por tenant más RLS como defensa en profundidad;
- protección IDOR en cada recurso;
- JWT corto, refresh rotativo HttpOnly, sesión revocable y DPoP;
- MFA y reautenticación para acciones sensibles;
- CORS, cookies, CSP, rate limiting y proxy restrictivos por entorno;
- archivos privados con validación real, nombre impredecible y antimalware;
- geolocalización deshabilitada por defecto, consentimiento configurable,
  coordenadas exactas bajo permiso específico y nunca incluidas en logs;
- secretos solo mediante entorno o gestor de secretos;
- auditoría general de 30 días sin confundirla con retención legal de contratos,
  recibos y operaciones financieras.

Referencias:
[`SEGURIDAD_SESIONES_DPOP.md`](SEGURIDAD_SESIONES_DPOP.md) y
[`MFA_TOTP.md`](MFA_TOTP.md).

## Estrategia de pruebas

| Nivel | Qué protege |
|---|---|
| Unitario | Estados, políticas, fechas, decimales y cálculos deterministas |
| Arquitectura | Capas, ausencia de SQL en rutas/controladores y dependencias |
| Servicio/HTTP | Contratos, errores, autorización e idempotencia |
| PostgreSQL real | RLS, aislamiento, locks, concurrencia, constraints y rollback |
| Migraciones | Instalación limpia, actualización secuencial y verificaciones |
| Angular | Componentes, navegación, accesibilidad, estados y build |
| Seguridad | IDOR, escalamiento, sesiones, DPoP, MFA y tenant cruzado |
| Sistema integrado | `tools/system-validation.ts`: base, backend y contratos de pantalla en un solo recorrido |

La validación integrada habla con un backend ya levantado por HTTP —inicio de
sesión real con DPoP, las mismas rutas que usa Angular— y contrasta cada cifra
contra la base con el rol runtime:

```bash
APP_VALIDATION_BASE=http://127.0.0.1:3002 \
APP_VALIDATION_DATABASE_URL=postgresql://… \
node --import tsx tools/system-validation.ts todo
```

Etapas: identidad (PERSON/COMPANY, empresa heredada), préstamos en las tres
frecuencias, mora y su coherencia entre ficha, cobranza, antigüedad y
reportes, pagos con su cascada y anulación, caja con maker-checker, y
concurrencia, aislamiento y observabilidad. Cada comprobación imprime su
evidencia; el proceso termina en 1 si alguna falla.

Para lógica cuya garantía depende de una restricción, lock o RLS, un mock no es
suficiente. La prueba obligatoria utiliza PostgreSQL real.

Cada módulo debe cubrir como mínimo:

- camino exitoso;
- validación y permiso denegado;
- recurso de otro tenant;
- repetición/idempotencia;
- concurrencia cuando modifica dinero o límites;
- rollback ante fallo;
- compatibilidad de respuesta con Angular.

## Estrategia de migraciones

- Las migraciones son append-only y se aplican en orden sobre bases existentes.
- Instalaciones nuevas restauran baseline versionado v091; no recorren ni
  registran como ejecutados upgrades históricos.
- `schema_migrations` representa historia real: fila `baseline_vNNN` más
  upgrades posteriores, o cadena legacy continua desde 1.
- Baseline, upgrades y ledger llevan checksums; huecos o cambios detienen deploy.
- Una migración aplicada nunca se reescribe para corregir otra; se crea la
  siguiente migración correctiva.
- Restricciones sobre datos existentes requieren preflight no destructivo.
- No se inventan, fusionan o eliminan datos para hacer pasar una restricción.
- Usar transacción, `ON_ERROR_STOP`, registro en `schema_migrations` y
  verificación posterior.
- Separar fresh install, rolling update y maintenance update. Cambios
  destructivos nunca se permiten durante rolling deployment.
- Probar Cloud y On-Premises con la misma secuencia de esquema.
- Antes de producción: backup verificable, ensayo de restauración, duración y
  plan de recuperación.

## Módulos futuros y dependencias

No implementar esta tabla automáticamente. Marca la secuencia recomendada y
las dependencias que deben estar estables antes de comenzar.

| Orden | Capacidad futura | Dependencias obligatorias | Resultado esperado |
|---:|---|---|---|
| 1 | Catálogo central de capacidades y entitlements | modalidad, suscripción, roles, políticas | habilitación uniforme por modo/plan/tenant |
| 2 | Solicitudes y originación avanzada | clientes, productos, documentos, garantías, políticas | expediente previo al préstamo sin tocar saldos |
| 3 | Evaluación de riesgo y doble aprobación avanzada | originación, auditoría, políticas versionadas | decisión reproducible y explicable |
| 4 | Subledger contable | pagos, desembolsos, reversión, monedas, idempotencia | asientos inmutables derivados de eventos confirmados |
| 5 | Tesorería y conciliación bancaria externa | caja, subledger, recibos, importaciones bancarias | conciliación contra estados de cuenta y depósitos |
| 6 | Cobranza automatizada y recuperación legal | collections, notifications, schedules, documents | campañas y escalamiento sin alterar deuda manualmente |
| 7 | Aplicación móvil offline de cobradores | asignaciones, DPoP, idempotencia, outbox, conflictos | captura y sincronización segura sin duplicados |
| 8 | Canales externos: correo, SMS, push y webhooks | eventos/outbox, preferencias, seguridad | canales desacoplados del dominio |
| 9 | Sucursales, centros de costo y exportación contable | subledger, tenant, roles, reportes | operación empresarial segmentada |
| 10 | Analítica histórica y almacén de datos | eventos estables, snapshots, retención y catálogo | BI sin cargar ni redefinir el sistema transaccional |

La recuperación de plataforma para un owner sin factores MFA es también una
capacidad futura separada. Requiere operador de plataforma, doble aprobación,
espera, notificación y auditoría inmutable; no debe resolverse con una puerta
trasera del tenant.

## Roadmap incremental

### Etapa 0 — mantener estable lo actual

- Actualizar catálogo, dependencias y pruebas cuando cambie un módulo.
- Reducir deuda identificada sin mezclar reglas de negocio.
- Mantener matrices de instalación/upgrade Cloud y On-Premises.

### Etapa 1 — gobernanza de capacidades

- Diseñar entitlements sin reemplazar permisos ni políticas.
- Exponer al frontend solo capacidades efectivas.
- Migrar un módulo piloto y medir compatibilidad antes de extender.

### Etapa 2 — originación y riesgo

- Introducir solicitud separada del préstamo.
- Versionar decisiones, documentos y políticas.
- Crear el préstamo únicamente al completar la decisión aprobada.

### Etapa 3 — contabilidad y tesorería

- Derivar asientos de eventos confirmados y reversos.
- Conciliar contra recibos y medios de pago.
- No permitir ajustes directos de saldos.

### Etapa 4 — automatización y canales

- Robustecer outbox, jobs idempotentes y observabilidad.
- Agregar canales sin acoplarlos a controladores financieros.
- Incorporar móvil offline con resolución explícita de conflictos.

### Etapa 5 — capacidades empresariales y analítica

- Extender sucursales y caja hacia centros de costo y conciliación bancaria
  externa sin mezclar responsabilidades ni reemplazar tenant.
- Exportar contabilidad y alimentar analítica desde eventos/snapshots.
- Evaluar extracción de servicios solo con métricas y necesidad real.

## Criterio para una ampliación

Una propuesta de módulo debe declarar antes de implementarse:

- propietario del dominio y datos;
- estados e invariantes;
- dependencias permitidas;
- permisos, políticas y modalidad;
- eventos producidos y consumidos;
- estrategia de idempotencia y concurrencia;
- migración y compatibilidad;
- auditoría y retención;
- pruebas con PostgreSQL real;
- orden de activación y rollback.

Si no puede responder estas preguntas, el módulo todavía no está listo para
entrar al código.
