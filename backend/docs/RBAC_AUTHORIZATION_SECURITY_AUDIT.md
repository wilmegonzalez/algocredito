# Auditoría de RBAC y autorización

**Fecha:** 2026-10-08.

**Producto y schema:** producto 1.3.16, schema del repositorio 149. Esta
auditoría no añade migración.

**Financial Core:** PROTECTED. No se modificó ninguna regla financiera.

Sin commit, push, tag ni deploy.

Se revisaron la autorización por permiso y por recurso, por empresa, sucursal
y cartera, la segregación de funciones, el escalamiento de privilegios, los
datos sensibles y las exportaciones. Se reutilizan las autoridades existentes:
- `membership_effective_permissions_058`;
- `allowPermission`;
- `branchContextOf` y `assertAuthorizedBranch`;
- `assignedPortfolioOnly`;
- RLS;
- `sensitive.export`, `maskSensitive` y `canReadArchivedClients`.

No se creó otro modelo, permiso, rol ni flujo.

## A. Baseline

| Elemento | Estado |
| --- | --- |
| Producto | 1.3.16 |
| Schema del repositorio | 149: baseline v149 y `EXPECTED_SCHEMA_VERSION` 149 |
| Schema de prueba | Clúster desechable restaurado del baseline vigente, con checksum, y rol sin `BYPASSRLS` |
| Base local persistente | No se inspeccionó ni se modificó. `PROJECT_STATE` registra 148 |
| Working tree | Dirty por tareas anteriores y paralelas. La tarea de cierres (OCL) también modificó `reconciliation.service.ts` y `reconciliation.repository.ts`; sus cambios se conservaron |
| Financial Core | PROTECTED |

## B. Arquitectura RBAC existente

**Usuarios.** La identidad es global (`users`). La pertenencia a una empresa
es `memberships`, con rol principal y activo/inactivo. Los roles adicionales
viven en `membership_roles`.

**Roles.**
- Son por empresa (`roles`).
- Los del sistema son OWNER (`*`), ADMIN (87 permisos), COLLECTOR (22),
  VIEWER (9), CASHIER (9) y CASH_OFFICER (18).
- Los personalizados se crean como `CUSTOM_*`.

**Permisos.**
- Hay 164 claves en `core/security/permissions.ts`, con 140 dependencias
  declaradas.
- 75 permisos solo los concede el propietario
  (`OWNER_ONLY_GRANT_PERMISSIONS`).
- `grantsPermission` acepta solo la clave exacta o `*`; no existe ningún
  permiso por defecto.

**Permisos efectivos.**
- `requireAuth` los recalcula **en cada petición**: la unión de los roles de
  la membresía, por `membership_effective_permissions_058`.
- En la misma consulta comprueba que la membresía, el usuario, la empresa y la
  sesión sigan activos, más la versión de credenciales, el enlace DPoP y el
  horario.
- El token no transporta permisos válidos: los que trae se sustituyen por los
  de la base.

**Middleware de autorización.**
- `allowPermission`, `allowAnyPermission` y `allowRoles`. `allowRoles` usa
  `memberships.role` leído de la base.
- Las rutas que no tienen middleware autorizan dentro del servicio:
  - catálogo de exportaciones;
  - evidencias de Caja;
  - bandejas;
  - búsqueda.
- Las rutas de sesión propia no necesitan permiso adicional: MFA, passkeys,
  perfil y sesiones.
- Las rutas M2M usan firma (`requireInternalMachine`) y los webhooks usan la
  verificación del proveedor.

**Alcances.**
- Empresa: viene de la sesión. RLS `tenant_isolation` y `FORCE` cubren 191
  tablas de 193 con `tenant_id`.
- Sucursal: `resolveBranchContext` (sucursales autorizadas o `branches.view-all`),
  `assertAuthorizedBranch` y RLS restrictiva en las tablas operativas.
- Cartera: `assignedPortfolioOnly`, que se activa con el rol COLLECTOR o con
  `portfolio.assigned`.

**Auditoría.** Se registran:
- `ROLE_CREATED`, `ROLE_UPDATED` (concedido y retirado) y `ROLE_DELETED`;
- `MEMBER_UPDATED`, con los roles adicionales;
- `OWNERSHIP_TRANSFERRED`;
- los bloqueos por horario, el replay DPoP y las decisiones de SoD.

## C. Existing-first

**Reutilizado:**
- el patrón de alcance de aprobaciones (`allowedBranchIds` + `assignedOnly`);
- `assertAuthorizedBranch`;
- `assignedPortfolioOnly`;
- RLS;
- los handlers y fixtures existentes.

**Extendido:** el repositorio de conciliación expone `findingScopeSql`, el
predicado de alcance que comparten la pantalla, la revisión y la exportación.

**Corregido:** RBAC-01 y RBAC-02.

**Creado:** solo la prueba `postgres-rbac-authorization.test.ts`.

## D. Roles y permisos

- **Roles del sistema:** no se borran. El de propietario no se edita y no
  puede asignarse como rol principal ni adicional.
- **Roles personalizados:**
  - solo con `roles.manage`;
  - rechazan claves inexistentes (`*` incluido) y dependencias faltantes;
  - solo el propietario concede los permisos sensibles;
  - nadie concede un permiso que no tiene;
  - no se edita ni se borra un rol con más permisos que el actor;
  - no se borra un rol en uso.
- **Combinación de roles:** es la unión de permisos. Las restricciones de
  identidad no dependen del permiso, así que combinar roles no las elude:
  creador o editor de un préstamo, reverso manual, maker-checker contable.
- **Revocación:**
  - editar un rol revoca las sesiones de sus miembros
    (`ROLE_PERMISSIONS_CHANGED`);
  - cambiar los roles de un usuario, desactivarlo o cambiar su identidad
    revoca sus sesiones;
  - el permiso efectivo se lee en cada petición. La subprueba 8 confirma que
    un permiso retirado deja de ser efectivo.
- **Permisos desconocidos y denegación por defecto:** sin permiso, 403
  `PERMISSION_DENIED`. Una clave desconocida no concede nada y no puede
  guardarse.

## E. Escalamiento de privilegios

- **Escalamiento propio:**
  - un usuario no edita su propia membresía (`SELF_PROTECTED`, 400 con
    mensaje claro);
  - tampoco su alcance de sucursal (`SELF_BRANCH_SCOPE_CHANGE_FORBIDDEN`),
    salvo el propietario.
- **Escalamiento vertical:**
  - solo el propietario transfiere la propiedad;
  - no se asigna el rol propietario por edición;
  - no se administra a alguien con más permisos (`TARGET_HIGHER`);
  - el horario de un administrador lo cambia solo el propietario.
- **Escalamiento horizontal:** se encontraron y corrigieron dos defectos de
  alcance en los hallazgos de conciliación (sección Q). Recibos, documentos,
  aprobaciones, préstamos, clientes y exportaciones ya validaban el recurso
  concreto; las auditorías previas lo cubren con pruebas.
- **Asignación masiva:**
  - los cuerpos que tocan roles, membresías y revisiones usan `.strict()`;
  - los 30 esquemas sin `.strict()` usan el modo por defecto de Zod, que
    descarta las claves desconocidas;
  - ningún cuerpo acepta `tenantId`, propietario ni permisos como autoridad.

## F. Seguridad multiempresa

- **Empresa:** sale de la sesión firmada y se vuelve a comprobar contra la
  membresía activa en cada petición.
- **RLS:** todas las tablas con `tenant_id` tienen `ENABLE`, `FORCE` y política
  de empresa, salvo tres exenciones documentadas en el verify 135:
  - `memberships`: la pertenencia se resuelve antes de la empresa;
  - `internal_platform_audit_log`;
  - `subscription_webhook_routes`.

  Las únicas consultas a `memberships` sin empresa cuentan las membresías
  activas de una identidad global, a propósito.
- **SECURITY DEFINER:** todas fijan `search_path` a `pg_catalog, public,
  pg_temp`. Las sensibles retiran EXECUTE de PUBLIC y del runtime
  (`runtime-privileges.sql`).
- **Runtime:** las pruebas corren con un rol sin `BYPASSRLS` y sin ser dueño.
  La separación runtime/migrator/backup se mantiene sin cambios.
- **Pruebas entre empresas:** un hallazgo de otra empresa no se lista y su
  revisión da 404 (subprueba 9).

## G. Autorización por sucursal

- **Sucursal seleccionada:** no autoriza por sí misma. El contexto lo
  resuelve el backend y un filtro explícito pasa por `assertAuthorizedBranch`.
- **Contexto ALL sin `view-all`:** se limita a las sucursales autorizadas.
  RBAC-01 lo corrige en la conciliación.
- **Alcance de empresa:** el cierre y la reapertura del día exigen permiso y
  `canViewAll` (`OPERATIONAL_DAY_COMPANY_SCOPE_REQUIRED`). La regresión de
  OCL-04 pasa.
- **Nómina y empleados:** no aplican alcance de sucursal. No hay contrato que
  diga que deban hacerlo, así que es una decisión de negocio (sección L).

## H. Autorización por cartera

- **Cartera asignada:** préstamos, clientes, cobros, búsqueda, aprobaciones,
  bitácora (AUD-08.3), cobranza y exportaciones ya aplicaban
  `assignedPortfolioOnly`.
- **Hallazgos de conciliación:** no la aplicaban en la pantalla, la revisión
  ni la exportación. Corregido en RBAC-02.
- **Reasignación:** el alcance se evalúa con la asignación vigente en cada
  petición; no hay caché. Haber sido gestor no concede acceso.

## I. Roles personalizados

Ver la sección D. La creación, edición y eliminación quedan auditadas, y la
edición incluye lo concedido y lo retirado.

## J. Segregación de funciones

Comprobada con PostgreSQL real, en la regresión focal y en la ejecución
completa:

- **Préstamos:**
  - el creador no revisa;
  - el editor material no aprueba;
  - sin constancia de quién editó, solo aprueba el propietario;
  - la excepción del propietario es la vigente.
- **Contabilidad:**
  - quien prepara un asiento manual no lo asienta, sin excepción de
    propietario;
  - el reverso manual lo pide una persona y lo aprueba otra, también para el
    propietario y los roles combinados;
  - la ruta antigua no ejecuta el reverso.
- **Caja:** las excepciones del propietario son las del contrato P0-4.1
  (custodio de su gaveta) y las del catálogo `OWNER_ONLY`.
- **Cierres:**
  - cierre y reapertura con alcance de empresa;
  - motivo y auditoría en la reapertura;
  - períodos y cierre anual con su permiso propio.

No se cambió ninguna política.

## K. Datos sensibles

- **`sensitive.export` y `maskSensitive`:** se aplican al catálogo CSV, a la
  cartera y a los reportes XLSX/PDF (EXP-01).
- **`canReadArchivedClients`:** se aplica en la ficha, el expediente, el
  CSV y los reportes de clientes (EXP-02).
- **Documentos, recibos, evidencias, contratos y garantías:** se validan por
  recurso. Las evidencias de Caja se validan por sucursal y su lectura queda
  auditada.

## L. Decisiones pendientes de la auditoría 11

1. **Inconsistencias y cartera:** se aplicó la política canónica existente.
   - `portfolio.assigned` significa «Limitar acceso a la cartera asignada»,
     y la bitácora, las aprobaciones y las exportaciones ya la respetaban.
   - La conciliación de empresa no se ve afectada: ADMIN y OWNER no tienen
     esa restricción.
   - Los hallazgos sin préstamo, cobro ni cliente siguen visibles, como los
     eventos no estructurales en AUD-08.3.
   - Si el negocio quiere que la conciliación sea siempre de empresa aunque
     el usuario tenga cartera asignada, es una decisión explícita que revierte
     RBAC-02.
2. **`reports.view` frente a `clients.view`: BUSINESS DECISION REQUIRED.**
   - `reports.view` («Consultar reportes operativos y financieros») da
     acceso a todos los reportes de cartera, incluidos los de clientes, sin
     el permiso del dominio.
   - Así funciona el catálogo para préstamos y cobranza; no existe una regla
     inequívoca que lo contradiga.
   - Los datos completos ya exigen `sensitive.export` al exportar, y los
     archivados exigen el permiso de archivo.

   Propuesta de matriz:

   | Combinación | Pantalla del reporte | Exportación |
   | --- | --- | --- |
   | `reports.view` sin `clients.view` | Sin reportes de clientes | No |
   | `reports.view` + `clients.view` | Sí, documento y teléfono visibles como en la ficha | Enmascarada |
   | Añadir `reports.export` | Sí | Enmascarada |
   | Añadir `sensitive.export` | Sí | Completa |
   | Archivados | Solo con `clients.archive/anonymize/purge` | Igual |

3. **Auditoría de descargas: BUSINESS DECISION REQUIRED.** No hay ninguna
   obligación documentada de auditar cada descarga. Quedan sin evento:
   - el CSV de Caja (totales, sin datos personales);
   - la descarga de un lote contable ya creado (la creación sí queda);
   - la nómina por período (salarios);
   - los recibos.

   Lo más sensible es la nómina.
4. **Alcance de sucursal en nómina y empleados: BUSINESS DECISION REQUIRED.**
   Quien tiene `payroll.view` o `employees.view` ve todas las sucursales.

## M. Seguridad de endpoints

- **Rutas revisadas:** 571 en 51 archivos de rutas.
- **Rutas sin middleware de permiso:** 66, todas justificadas:
  - autenticación, MFA, passkeys, perfil y sesiones: actúan sobre la sesión
    propia;
  - M2M y webhooks: autenticados por firma;
  - catálogo de planes;
  - las demás autorizan en el servicio:
    - catálogo de exportaciones;
    - evidencias de Caja;
    - bandejas;
    - búsqueda;
    - contexto de sucursal y del panel;
    - `/me`.
- **Permisos incorrectos u obsoletos:** ninguno. Las claves del catálogo son
  las que se usan.
- **IDOR/BOLA:** dos defectos, en los hallazgos de conciliación (sección Q).
- **Rutas alternativas:** no ejecutan acciones protegidas. Por ejemplo, el
  reverso manual directo ya no tiene ruta.

## N. Sesiones y revocación

- Los permisos efectivos, la membresía y el usuario activos se leen en cada
  petición; no hay caché de permisos.
- Desactivar un usuario o cambiar sus roles revoca sus sesiones, y editar un
  rol revoca las de sus miembros.
- El token es HS256, vinculado a DPoP y con `authVersion`. Un cambio de
  credenciales invalida las sesiones.
- Latencia de revocación: inmediata en el backend. Angular conserva su copia
  de permisos hasta que la sesión revocada se cierra en la siguiente petición.

## O. Frontend y backend

- Angular decide menús y botones con `hasRolePermission` y las capacidades
  del backend, por ejemplo `canDecide`, `reviewRestriction`, `canClose` y
  `allowedActions`.
- El backend siempre vuelve a autorizar. Con un permiso revocado, el botón que
  queda en pantalla recibe 401 o 403.
- Los mensajes distinguen permiso (`PERMISSION_DENIED` con la clave),
  sucursal (`BRANCH_ACCESS_DENIED`), SoD (códigos propios), estado (409) y
  recurso fuera de alcance (404), sin SQL ni datos ajenos.

## P. Auditoría

- Roles y membresías se auditan con lo concedido y lo retirado.
- La propiedad, las decisiones SoD, los cierres y los reversos tienen sus
  eventos.
- La revisión de hallazgos queda auditada.
- Las denegaciones por permiso no se auditan. Sí se auditan el replay DPoP,
  la prueba DPoP rechazada y el bloqueo por horario.
- Registrar también los intentos fuera de alcance (entre empresas o
  sucursales) es una decisión de negocio, por el ruido que generaría.

## Q. Hallazgos

### RBAC-01 · P1 · Sucursal en hallazgos de conciliación

- **Esperado:** quien no tiene acceso a todas las sucursales solo lista,
  cuenta y revisa hallazgos de las suyas. Un filtro por otra sucursal da 403.
- **Real (RED):**
  - el listado en contexto ALL devolvía hallazgos de otra sucursal;
  - `?branchId=` ajeno respondía 200;
  - el resumen contaba toda la empresa;
  - **la revisión por ID de un hallazgo de otra sucursal lo modificó** (200).
- **Causa raíz:** `financial_reconciliation_findings` solo tiene RLS de
  empresa, y el servicio no pasaba las sucursales autorizadas ni validaba el
  filtro.
- **Corrección:**
  - `assertAuthorizedBranch` sobre el filtro;
  - `findingScope` (sucursales autorizadas y cartera) en el listado, el
    resumen y `findingById` con su bloqueo;
  - fuera del alcance, el hallazgo responde 404.
- **GREEN:** subpruebas 1, 2, 3 y 5.
- **Impacto en el core:** ninguno. La detección, los importes y los estados
  no cambian.

### RBAC-02 · P2 · Cartera asignada en hallazgos

- **Esperado:** con `portfolio.assigned`, solo los hallazgos de sus
  préstamos, de los cobros de esos préstamos o de sus clientes, más los no
  ligados.
- **Real (RED):** veía, exportaba y podía revisar los de otra cartera.
- **Causa raíz:** el alcance de cartera no se aplicaba en este módulo.
- **Corrección:**
  - un predicado único (`findingPortfolioScopeSql`) para la pantalla, la
    revisión y `/exports RECONCILIATION_FINDINGS`;
  - la exportación conserva su filtro de sucursal literal.
- **GREEN:** subprueba 4.
- **Impacto en el core:** ninguno.

### RBAC-03 · P3 · No corregido

La auto-edición de la membresía responde 400 en lugar de 403. El mensaje es
correcto y no tiene impacto de seguridad.

## R. Clasificación

**EXISTS AND WORKS:**
- permisos efectivos y revocación;
- roles del sistema y personalizados;
- protección contra el escalamiento;
- RLS y SECURITY DEFINER;
- sucursales en los dominios operativos;
- cartera en préstamos, clientes, cobros, cobranza, aprobaciones, bitácora,
  búsqueda y exportaciones;
- SoD de préstamos, contabilidad y reverso;
- cierres de empresa;
- datos sensibles y archivados;
- documentos y recibos.

**DEFECT CONFIRMED (corregidos):** RBAC-01 y RBAC-02.

**BUSINESS DECISION REQUIRED:**
- `reports.view` frente a `clients.view` (matriz propuesta);
- auditoría de descargas;
- sucursal en nómina y empleados;
- auditar denegaciones fuera de alcance;
- confirmar RBAC-02 si se prefiere una conciliación siempre de empresa.

**MISSING:** auditoría de denegaciones. Es una política, no un defecto.

**PROTECTED CORE CHANGE REQUIRED:** ninguno.

## S. Archivos cambiados

| Archivo | Cambio | Motivo | Impacto financiero |
| --- | --- | --- | --- |
| `backend/src/modules/reconciliation/reconciliation.repository.ts` | `findingScopeSql` y `findingPortfolioScopeSql`; alcance en `findings`, `summary` y `findingById` | RBAC-01, RBAC-02 | Ninguno (lectura y autorización) |
| `backend/src/modules/reconciliation/reconciliation.service.ts` | `findingScope`, `assertAuthorizedBranch` en el filtro, alcance en el listado, el resumen y la revisión | RBAC-01, RBAC-02 | Ninguno |
| `backend/src/modules/exports/exports.repository.ts` | Cartera asignada en `RECONCILIATION_FINDINGS` | RBAC-02 | Ninguno |
| `backend/test/postgres-rbac-authorization.test.ts` | Nueva prueba (raíz + 9) | RED/GREEN | — |
| `backend/docs/IMPORT_EXPORT_BULK_DATA_AUDIT.md` | La fila de nómina decía «Sucursal»: no hay alcance de sucursal | Exactitud | — |

Ninguna suite P0 protegida se editó.

## T. Regresiones

| Suite | Resultado |
| --- | --- |
| Prueba nueva | RED en 4 de 9 subpruebas de alcance; la de auto-edición se ajustó al código 400 existente. GREEN 10/10 |
| Focal PG (12 archivos) | 104/104: reverso manual SoD, retención de la bitácora, sucursales, conciliación de Caja, sucursal de cobranza, auditoría de cobranza, exportaciones, conciliación financiera, SoD del editor, SoD del creador, cierres operativos y RBAC |
| PostgreSQL completo | 807/807 en 124 archivos, 0 FAIL / 0 SKIP: P0-1..P0-4, Financial E2E, SoD, cierres, RLS, exportaciones |
| Backend completo | 971 PASS / 3 FAIL / 183 SKIP. Los 3 FAIL son las assertions PDF conocidas (amortización y nómina); no hay PASS global |
| Frontend | Sin cambios en esta tarea. 1207/1207; typecheck de app y specs y build de producción PASS |
| Upgrade, instalación limpia, backup y restore | NOT APPLICABLE: sin migración, schema ni privilegios nuevos. La integridad de migraciones va dentro de la suite unitaria |

### T.1 Ejecuciones globales

- El runner canónico completo empezó a las 23:56 UTC. La mora semanal y
  EXPLAIN pasaron sin cambios.
- Después se dividió el predicado en sucursal y cartera, para conservar el
  filtro literal que exige `exports.test.ts`. El SQL es equivalente.
- Tras la división se repitieron:
  - la regresión focal: RBAC, exportaciones, cobranza, conciliación
    financiera y cierres, 67/67;
  - la suite unitaria completa.
- `git diff --check` PASS.

## U. Financial Core

**PROTECTED.** Semántica financiera modificada: **NO**. El módulo de
conciliación está en el inventario de integraciones. El cambio solo limita
quién ve, revisa o exporta un hallazgo; no toca la detección, los importes ni
los estados.

## V. Riesgos remanentes

- **P0 y P1:** ninguno abierto.
- **P2:** ninguno abierto en el alcance.
- **P3:**
  - RBAC-03;
  - `memberships` sin RLS (exención documentada, defensa en profundidad);
  - Angular conserva su copia de permisos hasta la siguiente petición.
- **Decisiones de negocio:** sección L.
- **Fallos ajenos conocidos:** 3 assertions PDF de amortización y nómina.
  También están documentadas la mora semanal que depende de la hora UTC y la
  intermitencia RLS/EXPLAIN.

## W. Recomendaciones

**Antes de producción:**
- decidir la matriz de `reports.view` y `clients.view`;
- decidir la auditoría de la nómina descargada;
- decidir el alcance de sucursal en RRHH.

**Mejoras futuras:**
- responder 403 en la auto-edición;
- valorar auditar los intentos entre empresas o sucursales.

## X. Remediación de políticas (auditoría 12.1, 2026-10-08)

El usuario aprobó estas políticas de forma explícita. Esta sección actualiza
las secciones L y V; lo anterior se conserva como evidencia.

### X.1 Políticas aplicadas

| Política | Estado | Aplicación |
| --- | --- | --- |
| Reportes con clientes identificables | APLICADA | Exigen `reports.view` **y** `clients.view` |
| Datos personales completos | SIN CAMBIOS | `sensitive.export`, independiente de `clients.view` |
| Archivados y anonimizados | AMPLIADA | La regla de la ficha cubre también la lista de clientes de los filtros |
| Cartera asignada | AMPLIADA | Cubre también la lista de clientes de los filtros |
| Nómina por período | AUDITADA | Evento obligatorio, falla cerrada |
| Exportaciones sensibles de clientes | VERIFICADA | Los eventos existentes bastan; no se duplicaron |
| RRHH con alcance de empresa | VERIFICADA | Permisos específicos ya separan expediente, salario y nómina |
| Conciliación por cartera y sucursal | PRESERVADA | RBAC-01 y RBAC-02 siguen corregidos |
| Denegaciones | SIN CAMBIOS | Solo propuesta, sin implementar |

### X.2 Reportes de clientes

- **Antes:** `reports.view` daba acceso a CLIENTS, ACTIVE_CLIENTS y
  DELINQUENT_CLIENTS (pantalla y archivo). En el resumen general daba además
  el ranking «Clientes con mayor atraso» y la lista completa de nombres del
  filtro. Esa lista incluía archivados y clientes de otras carteras.
- **Ahora:**
  - Los tres reportes de clientes declaran `requiredPermission:
    'clients.view'`. Es la misma autoridad (`reportIsAvailable`) que
    gobierna el catálogo, la pantalla y la exportación; sin el permiso
    responden 404 `REPORT_NOT_AVAILABLE`.
  - Sin `clients.view`, el resumen no trae el ranking de morosos ni la lista
    de clientes del filtro.
  - Filtrar por `clientId` sin `clients.view` responde 403
    `REPORT_CLIENT_FILTER_FORBIDDEN`, tanto en el resumen como en los
    detallados.
- **Lista de clientes del filtro:** cuando sí se entrega, aplica la regla de
  archivados y la cartera asignada. Su SQL es `CLIENT_OPTIONS_SQL` y es único
  para el resumen y los detallados.
- **Lo que no cambia:**
  - `sensitive.export` sigue gobernando cédula y teléfono completos;
  - la sucursal sigue por contexto y RLS;
  - los reportes agregados siguen con `reports.view`.
- **Roles afectados:**
  - CASH_OFFICER tiene `reports.view` sin `clients.view`. Pierde los tres
    reportes de clientes, el ranking de morosos y el filtro por cliente.
  - Los roles personalizados con esa misma combinación quedan igual.
  - ADMIN, COLLECTOR, VIEWER y OWNER no cambian.
  - CASHIER no tiene `reports.view`.
  - No se concedió `clients.view` a ningún rol.
- **Pendiente (A7):** los reportes detallados de préstamos, cobros, cuotas,
  promesas y desembolsos muestran el nombre del cliente en cada fila. Siguen
  con `reports.view` y el permiso de su dominio. Decidir si también exigen
  `clients.view` es otra decisión de negocio; no se aplicó para no bloquear
  los reportes de cartera.

### X.3 Descargas sensibles

- **Nómina por período (`GET /payroll/periods/:id/export`, XLSX):** antes no
  dejaba evento. Ahora registra `REPORT_EXPORTED` con:
  - entidad `payroll_period` y el ID del período;
  - actor y empresa de la sesión;
  - en los metadatos: `reportCode: 'PAYROLL_BY_PERIOD'`, formato, código y
    estado del período y número de renglones.
- **Semántica del evento:** el archivo se generó y se entregó a una respuesta
  autorizada. No afirma que llegara completo al navegador.
- **Qué no guarda:** sin importes, sin nombres y sin el contenido.
- **Falla cerrada:** el evento se escribe antes de enviar el archivo. Si la
  bitácora falla, no se entrega nada, y una denegación o un 404 no generan
  evento.
- **Reintentos:** cada uno es otra entrega con su propio evento; dentro de
  una petición no hay duplicados.
- **Cubiertos sin cambios:**
  - el reporte `PAYROLL_BY_PERIOD` del módulo de reportes (`REPORT_EXPORTED`);
  - el volante (`PAYSLIP_VIEWED` y `PAYSLIP_DOWNLOADED`).
- **Exportaciones de clientes con datos completos:** ya auditaban con
  `sensitiveIncluded` antes de entregar:
  - catálogo CSV (`DATA_EXPORTED`);
  - reportes XLSX/PDF (`REPORT_EXPORTED`);
  - cartera segmentada (`DATA_EXPORTED`).

  No se añadió ningún evento y la prueba confirma un solo evento por
  exportación, sin datos personales.
- **Fuera de alcance, según la política:** recibos, CSV de Caja y descarga de
  lotes contables siguen sin evento.

### X.4 Recursos humanos

- **Alcance:** empresa, sin filtro de sucursal; es la política aprobada.
- **Permisos específicos que lo separan:**
  - `employees.view` da el expediente; sin `employees.salary.view` no sale
    ningún importe, ni en la ficha, ni en el listado, ni en el historial;
  - `payroll.view` da las nóminas;
  - `payroll.manage` exige `employees.salary.view`;
  - los reportes de salarios exigen `employees.salary.view` y los de nómina
    `payroll.view`;
  - los documentos exigen `employees.documents.view`.
- **Otra empresa:** el período responde 404.
- No se crearon permisos ni se cambiaron cálculos.

### X.5 Conciliación

RBAC-01 y RBAC-02 se conservan: listado, resumen, filtro, revisión por ID y
exportación con sucursal y cartera. La suite `postgres-rbac-authorization`
pasa dentro del runner completo final.

### X.6 Denegaciones

No se registran las denegaciones de forma universal. Ya existen eventos para
el replay DPoP, la prueba DPoP rechazada y el bloqueo por horario.

**Propuesta independiente, no implementada:** registrar solo los intentos de
alto valor, deduplicados por actor, acción y ventana de tiempo:
- acceso a un recurso de otra empresa por ID;
- intento de conceder un permiso que el actor no tiene;
- intento de asignar el rol propietario.

### X.7 Revocación

- El permiso efectivo se recalcula en cada petición y cambiar un rol revoca
  sus sesiones. La subprueba 8 de `postgres-rbac-authorization` lo cubre.
- Si la pantalla sigue abierta tras una revocación, la siguiente descarga
  recibe 401 (sesión revocada) o 403 (permiso), porque los handlers usan los
  permisos que `requireAuth` acaba de leer.
- Angular no autoriza. Sin `clients.view`, el resumen oculta el filtro por
  cliente y dice «Necesitas permiso para ver clientes.» en lugar de «No hay
  clientes con atraso».

### X.8 Pruebas y resultados

**`backend/test/postgres-authorization-policy.test.ts` (raíz + 9):**
- usuarios A–E;
- cartera asignada;
- nómina: auditada, denegada, otra empresa, fallo de bitácora y reintento;
- RRHH sin permisos genéricos.

RED en 6 subcasos y GREEN 10/10.

**`frontend/src/app/features/reports/pages/reports-client-permission.spec.ts`:**
RED 1 de 2 con la plantilla anterior; GREEN 2/2.

**`backend/test/notifications-reports.test.ts`:** se ajustó al contrato nuevo
(`clientsVisible: true` para incluir el ranking). No es una prueba protegida.

**Resultados:**
- focal PG (18 archivos): 145/145;
- **PostgreSQL completo sobre el código final:** 817/817 en 125 archivos,
  0 FAIL / 0 SKIP (00:28 UTC), con P0-1..P0-4 y Financial E2E;
- backend: 971 PASS / 3 FAIL (PDF conocidos) / 184 SKIP, build PASS;
- frontend: 1209/1209, typechecks y build de producción PASS;
- `git diff --check`: PASS.

Sin migración: upgrade, instalación limpia y restore son NOT APPLICABLE.

### X.9 Archivos

| Archivo | Cambio |
| --- | --- |
| `backend/src/modules/reports/report-catalog.ts` | `requiredPermission: 'clients.view'` en los tres reportes de clientes |
| `backend/src/modules/reports/reports.schemas.ts` | `clientsVisible` y `readArchivedClients` en `ReportFilters` |
| `backend/src/modules/reports/reports.repository.ts` | `CLIENT_OPTIONS_SQL` (archivo y cartera); ranking y lista solo con `clientsVisible` |
| `backend/src/modules/reports/reports.service.ts` | `canSeeClients`, `assertClientFilterAllowed` y `clientOptionScope` |
| `backend/src/modules/payroll/payroll.service.ts` | `REPORT_EXPORTED` antes de entregar la nómina por período |
| `frontend/src/app/features/reports/pages/reports.page.{ts,html}` | Filtro por cliente y mensaje según `clients.view` |
| Pruebas | Prueba PG nueva, spec nueva y ajuste de `notifications-reports.test.ts` |

**Impacto financiero:** ninguno. No cambian importes, cálculos ni hechos, y
los reportes financieros conservan su semántica. Ninguna suite P0 se editó.

