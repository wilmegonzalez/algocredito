# Configuración de cuentas — navegación y experiencia administrativa

> Modelo vigente: [operadora jurídica única por tenant](SINGLE_FINANCIAL_OPERATOR.md).
> La identidad operativa se muestra separada de la suscripción, con revisión,
> historial y campos fiscales protegidos de solo lectura. Los cortes siguientes
> conservan el diagnóstico previo a esa implementación.

## Identidad institucional frente a identidad de facturación — 2026-10-25

> Actualización posterior del mismo día: la separación propuesta en esta sección se
> implementó con autorización expresa en la migración 176 (institución operadora
> representada, revisión de plataforma y bloqueo pendiente del emisor de comprobantes).
> Contrato vigente: [CUSTOMER_ACCOUNTS_OPERATING_INSTITUTION_176](CUSTOMER_ACCOUNTS_OPERATING_INSTITUTION_176.md).
> Lo que sigue describe la corrección previa y se conserva como historia.

Alcance autorizado: corrección funcional y de UX de la habilitación, sin Billing/AlgoBack,
Financial Core, migraciones, versión, base persistente ni producción.

### Diagnóstico

Hoy existe **una sola identidad** por empresa: `organizations.entity_type`,
`tax_id_type`, `tax_id` y `legal_name`. Es a la vez:

- la identidad comercial/de facturación del suscriptor: registro (PERSON/CEDULA o
  COMPANY/RNC), aprovisionamiento y suscripción en AlgoBack; y
- la identidad institucional que usa la habilitación 3D: la guarda de 174
  (`account_type_declarations`) exige COMPANY, RNC válido y razón social, y copia
  `legal_name`/`tax_id` de esa misma fila.

Empresa y políticas bloquea tipo de persona, tipo fiscal y número
(`TENANT_IDENTITY_LOCKED`) cuando la identidad está declarada y vinculada a AlgoBack o
con suscripción no TRIALING. La razón social sigue editable. El aviso anterior ofrecía
corregir todo en Empresa y políticas (otra pestaña): para un suscriptor persona física o
un RNC bloqueado era una instrucción imposible y, de seguirla antes del bloqueo, habría
cambiado la identidad de facturación para satisfacer la habilitación.

### Corrección implementada (sin cambios estructurales)

- `account-enablement.rules.ts`: `institutionIdentityProblems` clasifica, en orden,
  `SUBSCRIBER_IS_PERSON` (nunca editable: no se propone cambiar el tipo de persona ni
  registrar un RNC), `PROTECTED_FISCAL_ID` (RNC inválido con identidad bloqueada) o
  `INSTITUTION_DATA_INCOMPLETE` (RNC sin vincular o razón social: editables). El bloqueo
  usa la misma expresión que Empresa y políticas.
- `GET /accounts/enablement` añade, de forma aditiva, `institution.identityLocked`,
  `identityStatus` e `identityProblems`; `identityIssues` conserva su significado. La
  admisión no cambia: la guarda SQL de 174 sigue decidiendo y el RNC nunca viaja en la
  declaración desde el navegador, así que no se puede sustituir por otro.
- Interfaz: aviso compacto con el problema principal (título y una línea), otros
  pendientes en lista breve y la explicación de por qué no se cambia aquí plegada.
  Enlace solo si algo es editable, por el router y en la misma pestaña, con
  `returnTo=/configuracion/cuentas?seccion=habilitacion`; Empresa y políticas muestra
  «Volver a la habilitación de cuentas» solo para ese destino conocido. Con una API
  anterior sin clasificación no se ofrece enlace. El paso Institución rotula
  «Nombre/Identificación del titular» cuando el suscriptor es persona física e indica
  que la identidad está vinculada a la facturación.
- Defecto encontrado por el E2E nuevo: «Cerrar» con cambios y «Salir sin guardar» no
  cerraba el editor (faltaba `markForCheck` tras la confirmación asíncrona). Corregido.

### Cambio estructural necesario — propuesto, NO implementado (requiere autorización)

Para que una persona física que paga la suscripción en nombre de una institución pueda
habilitar ahorro con la identidad jurídica real de esa institución:

1. Migración nueva (176, sin editar 174/175): tabla `account_operating_institutions`
   por tenant (razón social, RNC validado, tipo de institución, vigencia, estado), con
   FORCE RLS, historia de solo añadir y unicidad de un operador vigente por tenant.
2. Vínculo acreditado suscriptor ↔ institución: documento de representación (poder,
   acta o nombramiento) en el almacén privado existente, presentado por el OWNER real con
   MFA/reautenticación, sin activar por simple declaración; revisión independiente de
   plataforma (por ejemplo, documento firmado como en 161) antes de habilitar captación.
3. Nueva versión de la guarda de declaraciones que tome la identidad del operador
   vigente y acreditado en lugar de `organizations`, conservando la regla actual cuando
   el suscriptor es la propia empresa; las declaraciones históricas no se reescriben.
4. Facturación intacta: la identidad de AlgoBack no se toca ni se reemplaza; el operador
   es un dato regulatorio separado. Auditoría, fingerprint de identidad que incluya al
   operador, y RLS/roles revisados; pruebas de upgrade, baselines y restore.

Hasta entonces, una persona física no puede habilitar captación y la interfaz lo dice.

### Validación

Ver `docs/TESTING.md` (sección del 2026-10-25, identidad institucional).

## Reorganización vigente — 2026-10-25

Alcance: UX, navegación, formularios administrativos y un dato adicional de lectura.
No cambia reglas financieras, autorización OWNER/MFA, firmas, fiscalidad, cupos,
API de operaciones monetarias ni PostgreSQL persistente. Sin migraciones nuevas,
roles/conexiones/.env, versión, producción, release ni commit/push/tag/deploy.
Se preserva el trabajo local anterior, incluido el migrador y el informe del upgrade.

### Navegación y reutilización

- **Configuración → Configuración de cuentas**, ruta `/configuracion/cuentas`.
  Cuatro secciones en la navegación de workspace existente, sin tercer nivel ni
  otro sistema de rutas: Productos de cuentas, Habilitación de tipos de cuenta,
  Débitos automáticos y Personalización de nombres. `seccion=productos`,
  `habilitacion`, `debitos` o `nombres` permite enlaces directos.
- **Clientes y cuentas → Cuentas de clientes**, `/cuentas`: cuentas, solicitudes,
  alertas, conflictos y seguimiento de operaciones, sin pestañas administrativas.
  `/cuentas/:id`, saldos, movimientos, estados de cuenta y Caja conservan sus rutas.
  Productos de préstamo y las demás opciones de Configuración permanecen intactos.
- Los marcadores `/cuentas?pestana=configuration|products` se trasladan a su sección
  administrativa con `replaceUrl`; sin permiso se conserva la vista operativa.
  No hay ciclos de redirección. Las revisiones de intereses de la bandeja operativa
  siguen abriendo el componente existente sin obligar a gestionar productos.
- Reutiliza AccountsPage con contexto de ruta, AccountsApi, AutoDebitAdmin,
  ProductInterestTerms, formularios y tokens existentes. La vista administrativa
  no carga cuentas, bandejas de decisiones ni AccountOperations innecesariamente.
- Acceso exige `accounts.view` y algún permiso administrativo: productos
  `accounts.products.manage`; habilitación `organization.manage` o `audit.view`
  para consultar evidencia; débitos `accounts.autodebit.configure`; nombres
  `organization.manage`. Cada sección se filtra por su permiso. Solo el OWNER real,
  confirmado por backend, puede declarar/cargar/suspender. Auditoría no concede gestión.
- Avisos operativos enlazan a habilitación o productos cuando el usuario puede
  administrarlos. El cajero conserva el flujo de depósito opcional y separado;
  ningún préstamo exige una cuenta ni cambia sus pagos.

### Habilitación guiada

Cinco pasos: Institución → Respaldo legal → Documentos → Condiciones fiscales →
Revisión y habilitación. Avance visible, botones Anterior/Continuar, foco en el
encabezado y validación antes de avanzar. La vista móvil muestra las cuatro
secciones administrativas sin recortar sus títulos ni exigir desplazamiento lateral.

Ahorro a la vista ofrece **Configurar y habilitar**, o **Continuar borrador**.
Los tipos no implementados se agrupan en **Próximamente**, sin acción de activación;
no se transforma su catálogo. Estado, prohibición de plataforma, firma histórica,
suspensión y vigencia siguen decididos por backend.

Razón social/RNC se recuperan de la organización existente. La respuesta de
`GET /accounts/enablement` incorpora únicamente
`institution.identityIssues: string[]`: identifica razón social incompleta, identidad
no institucional, tipo fiscal incorrecto o RNC inválido usando la validación SQL
vigente, sin una nueva regla de admisión. La interfaz tolera la respuesta anterior.
Desde la corrección de identidad institucional (sección siguiente) Empresa y políticas
se abre en la misma pestaña con regreso, y solo cuando el dato es editable. Si cambia el fingerprint se conserva el formulario, pero se vuelve a Institución
sin contraseña/MFA ni aceptaciones, para confirmar la identidad actualizada.

Archivos reutilizados del almacén privado, tipo/referencia/selección/pendiente claros,
sin acceso público ni cambios de MIME, escaneo, SHA o auditoría. Fundamento legal
obligatorio; el tratamiento fiscal documental exige además evidencia fiscal.
Retención no soportada se explica sin activar remuneración, exención o tasa alguna.

**Guardar borrador** usa la revisión DRAFT existente: persiste campos/documentos,
no habilita; al continuar recupera el historial y no marca aceptaciones. **Confirmar
habilitación** requiere revisión, aceptación e identidad expresas, contraseña y MFA
según backend. Suspender tiene revisión propia y no exige aportar nuevos documentos
para poder suspender; conserva la historia y el contrato de devolución vigente.
No se guardan credenciales. Reintentos administrativos reutilizan clave cuando
la intención no cambió; versión/fingerprint y validaciones de servidor permanecen.

Personalización conserva ocho campos y sus claves/fallback. Débitos conserva todos
sus campos/payload y mueve reintentos/alertas a ajustes avanzados. Formularios de
habilitación, nombres y débitos reutilizan UnsavedChanges: avisan al abandonar o
cambiar de sección con cambios y se limpian después de guardar correctamente.

### Validación y cierre

**GO técnico local de UX.** Estado/versiones vigentes en PROJECT_STATE.
[Resultados y SHA256 de los logs](../../../deployment/reports/accounts-configuration-reorganization-2026-10-25.json).
Evidencia privada temporal: `/tmp/algocredito-accounts-ux-20261025`.

| Validación ejecutada | PASS | FAIL | SKIP |
| --- | ---: | ---: | ---: |
| PostgreSQL completo, incluidos P0/Financial E2E y diagnóstico administrativo nuevo | 1380 | 0 | 0 |
| Backend focal: permisos, declaración, catálogo, firmas y arquitectura | 30 | 0 | 0 |
| Frontend verify:full, tipos, arquitectura y build de producción | 1498 | 0 | 0 |
| Configuración Chromium escritorio/tablet/móvil | 6 | 0 | 0 |
| Configuración WebKit móvil | 2 | 0 | 0 |
| Apertura presencial Chromium / WebKit | 3 / 1 | 0 | 0 |
| Financiero integrado Chromium / WebKit | 2 / 1 | 0 | 0 |
| Ciclo completo producto→apertura→Caja/estado de cuenta, WebKit | 1 | 0 | 0 |

Chromium11 y WebKit5 escenarios únicos; ambos temas, pasos, documentos/borrador,
aceptación inicialmente desmarcada, suspensión/historial, rutas antiguas, permisos,
cuatro secciones visibles en móvil, cambios sin guardar y regreso del navegador.
La prueba PostgreSQL nueva verifica el modelo de lectura con runtime no propietario:
empresa incompleta muestra qué falta, guardar identidad válida cambia el fingerprint
y elimina los mensajes, sin crear declaraciones o dinero. La regresión financiera
conserva sus aserciones; apertura independiente, depósito opcional, saldos, movimientos,
estados, CJ/EG/MOV/REC, préstamos sin cuenta, reintentos y conciliación probados.

RED: dos aserciones nuevas demostraron ausencia de pasos y envío UI incompleto;
GREEN final completo. Ajustes intermedios de pruebas de presentación: permisos de
la sección trasladada, icono único del sidebar y marcado Angular tras edición.
En WebKit, una espera ilimitada de animación y una lectura prematura del tema
fallaron; capturas con movimiento reducido/animaciones desactivadas y espera acotada
de cambio de color preservan las aserciones funcionales y de claro/oscuro. Repetición
final PASS. No se debilitaron controles ni pruebas monetarias.

Compilación backend aislada PASS, `git diff --check` PASS. Avisos previos de build
my-integrity/SCSS de Suscripción permanecen; Empleados no se modifica y no falla
en esta ejecución. Backend unitario completo, nueva instalación/upgrade/restore,
benchmarks masivos y producción: **NOT RUN** en este alcance sin cambio de schema.
No se presentan como PASS. Ninguna prueba final FAIL o SKIP de las filas anteriores.

Pruebas monetarias y declaraciones sintéticas exclusivamente en clústeres desechables.
La consulta oficial de schema fue READ ONLY: cero pendientes. Readiness persistente
HTTP200 al inicio y cierre, sin detener/iniciar API ni workers. .env conserva su SHA;
no se cambian roles/propietarios/conexiones ni se aplican migraciones. El runtime
local conserva su ownership anterior: no es una nueva certificación de seguridad.
El nuevo metadato de diagnóstico se prueba en el API aislado; no se reinicia el
proceso compilado persistente para cargarlo. El frontend tolera su respuesta previa.
La compilación backend se genera en /tmp, sin sobrescribir el dist del proceso activo.

### Archivos y reproducción

Frontend: app.routes.ts; layout/app-shell.component.ts/spec; accounts.page.ts/html/scss;
account-enablement.models.ts y component.ts/html/scss/spec; autodebit-admin.component.ts/html/scss;
accounts.spec.ts y accounts-security.spec.ts. E2E de configuración, apertura y cuentas
actualizan navegación/etiquetas, sin cambiar operaciones ni asserts monetarios.
Backend: solo SELECT de account-enablement.service.ts y la nueva prueba
postgres-account-configuration-presentation.test.ts. Documentación: este propietario,
referencia del contrato3D, ARCHITECTURE, DECISIONS, PROJECT_STATE, TESTING y evidencia JSON.
Los cambios previos de migrate-local.sh e informe de aplicación175 no pertenecen a
esta reorganización y se preservan.

Reproducción sobre dependencias existentes, Node24/PostgreSQL17/Bash5 en PATH:

```bash
npm --prefix frontend run verify:full
bash deployment/tests/postgres-complete.test.sh
bash deployment/tests/accounts-configuration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-configuration-ui-local.test.sh
bash deployment/tests/accounts-opening-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-opening-ui-local.test.sh
bash deployment/tests/accounts-integration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-integration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-ui-local.test.sh
git diff --check
```

Los harnesses no leen .env y crean/eliminan sus clústeres propios. El backend focal
usa DOTENV_CONFIG_PATH=/dev/null y URL inerte, con los cinco archivos citados en la
evidencia. No hay necesidad pendiente de schema, infraestructura o regla financiera
para esta UX. Se conservan los límites reales del producto: solo tipos implementados,
jurisdicción soportada y restricciones fiscales; no se verifica oficialmente la
facultad legal declarada. No se declara GO productivo ni se prepara un release.

## Corte histórico — UX del 2026-10-24

El diagnóstico de emisión independiente inferior corresponde al modelo firmado
anterior; la declaración responsable OWNER de 3D ya proporciona el camino
administrativo alternativo. No se vuelve a tratar ese vacío como bloqueo vigente.

> Actualización contractual3D: [habilitación institucional por declaración OWNER](CUSTOMER_ACCOUNTS_OWNER_ENABLEMENT_PHASE_3D.md)
> complementa el origen firmado anterior sin cambiar claves ni sobres. Este documento
> conserva su corte histórico. La admisión fiscal y la excepción expresamente
> autorizada de devolución de fondos existentes se describen en el contrato3D;
> no cambian fórmulas, asientos ni controles restantes. Estado actual: PROJECT_STATE.

Corte: 2026-10-24. Alcance autorizado: presentación, ayudas y comprobaciones de
permisos en frontend; diagnóstico del procedimiento regulatorio existente.
Estado/versiones globales: [PROJECT_STATE](../../../docs/PROJECT_STATE.md).
Trabajo previo de 3B/3C/3C.1 y sidebar preservado. Sin migraciones, contratos API
nuevos, cambios de Financial Core, Billing, AlgoBack, firmas, claves o PostgreSQL
persistente. Sin commit, push, tag ni deploy.

El backend local preexistente se observó escuchando en127.0.0.1:3000, cwd backend;
no se inició, detuvo ni reconfiguró. La pausa del informe3C.1 es histórica y no
se presume vigente. No se revalidó readiness ni se consultó la base persistente.

## Implementado y probado

- «Habilitación» se llama **Productos y permisos de operación**. Se conservan
  códigos de producto/clase, familia y numeración en los contratos; la vista
  habitual muestra nombres y explicaciones, sin códigos internos ni clave de firma.
- `isAvailable=false` se presenta **No disponible**: esta versión no permite operar
  ese producto. No se promete habilitarlo mediante compra, permiso o autorización.
  `authorized=false` exige una autorización vigente y revisión independiente;
  las restricciones de suscripción se muestran aparte cuando también aplican.
  `canConfigure=true` orienta a Productos y al permiso de gestión correspondiente.
  Ningún texto concede permisos ni deriva disponibilidad del rol OWNER.
- Autorizaciones: organismo/referencia/fecha legibles, documento verificado o
  pendiente de revisión, vigencia decidida por backend. Una firma verificada no
  equivale a vigencia; se aclaran vencimiento, suspensión y revocación. Los
  registros históricos sin validación no habilitan. Clases que no la requieren
  muestran **No requerida**, sin presentar una licencia ficticia.
- Se explica quién prepara documentación, quién revisa y quién registra el
  documento. No se ofrece botón de solicitud/emisión/importación inexistente.
- **Personalización de nombres** conserva las ocho claves existentes:
  cliente, cuenta, titular y persona autorizada, cada una singular/plural.
  Cuatro grupos, ejemplos, límite40 y fallback predeterminado; entradas deshabilitadas
  sin `organization.manage`. `saveTerms()` también comprueba el permiso.
- Débitos automáticos conserva exactamente campos, valores y payload existentes.
  Agrupa horario, reintentos/alertas y alcance/aprobación. Explica zona horaria,
  límites, sábados/domingos sin feriados, fecha programada para recuperar pendientes,
  exclusión de cuotas anteriores, consentimiento y revisión independiente. No
  se cambian importes, calendario del motor, intentos ni reglas de cobro.
  `save()` también impide enviar sin `accounts.autodebit.configure`.
- Se retira el mensaje obsoleto que presentaba Cuentas como módulo comercial
  todavía pendiente; el código de compatibilidad `PROVIDER_CONTRACT_PENDING`
  conserva fallo cerrado con orientación a revisar sincronización.
- Tokens existentes para claro/oscuro, etiquetas asociadas, fieldsets/legends,
  grupos en dos columnas y una columna móvil, sin desbordamiento horizontal.

## Diagnóstico separado: autorización regulatoria

### Existe en el repositorio

1. `backend/src/modules/accounts/regulatory-authorization.ts` verifica envoltura,
   confianza, integridad y vigencia; no emite ni firma.
2. `backend/src/operations/regulatory-authorization.cli.ts` proporciona
   `installation-id`, `request`, `verify`, `import`. `request` exporta identidad de
   instalación/empresa/clase, no adjunta evidencia ni registra un expediente de
   revisión. Las órdenes con base necesitan `REGULATORY_DATABASE_URL`, separada
   del runtime; importar exige operador y `--execute`. No ejecutadas aquí.
3. Cloud: `POST /internal/platform/tenants/:tenantId/account-authorizations`
   recibe una envoltura **ya firmada**. Es importación, no emisión ni revisión.
   El middleware M2M rechaza Authorization/Cookie/DPoP de usuarios, identifica
   actor externo, protege replay e idempotencia. El repositorio importador usa
   la identidad regulatoria separada y el contrato existente de PostgreSQL.
4. Persistencia/auditoría y verificación de empresa, instalación, identidad legal,
   secuencia y vigencia existentes se conservan sin cambios.
5. El almacén de confianza productivo real es `RELEASE_TRUST_STORE` en
   `backend/src/modules/accounts/regulatory-trust.ts`; actualmente tiene **cero
   claves públicas**. No existe el archivo `deployment/trust/regulatory-authority-keys.json`
   citado por partes históricas del diseño. La sección11 del documento1.5
   describe el mecanismo implementado y prevalece sobre su propuesta inicial.
   La sustitución de confianza de desarrollo/test no es habilitación productiva.

### Qué puede hacer cada identidad

| Actor | Acciones reales y límites |
| --- | --- |
| Propietario/administrador de empresa | Consultar estado con accounts.view, gestionar productos con accounts.products.manage, nombres con organization.manage y cobros con accounts.autodebit.configure. Reúne evidencia por un canal administrativo acordado. No firma ni importa por su sesión web y no se autoautoriza. |
| Supervisor/empleado | Consulta o gestiona únicamente según permisos otorgados; no se elevan permisos por esta mejora de UX. |
| Administrador independiente de plataforma | Debe verificar evidencia legal e identidad; la emisión/gestión de su clave privada pertenece a un plano de control externo que este repositorio no implementa ni demuestra operativo. Usa la importación M2M solo con el documento válido y el contexto técnico autorizado. |
| Administrador técnico de instalación propia | Puede exportar solicitud/verificar/importar con la identidad técnica regulatoria, no emitir. Poseer acceso al SO/DB no convierte a esa persona en autoridad legal ni demuestra independencia del revisor. |

### Vacío funcional confirmado

No existe en este flujo de producto un expediente completo para que OWNER envíe
la solicitud y evidencias, siga correcciones, reciba decisiones y acceda a una
revisión independiente de plataforma. El CLI genera un archivo, y el endpoint
interno recibe un resultado firmado: **ninguno implementa todo ese procedimiento**.
La independencia de quien verifica y emite fuera del repositorio no puede darse
por probada por el simple actorId M2M. Tampoco se verificó un servicio firmador
externo. El release carece hoy de confianza pública productiva publicada, por lo
que falla cerrado para clases reguladas. No se añadieron claves de prueba fuera
de los fixtures desechables canónicos.

### Propuesto, no implementado ni autorizado para emitir

1. Expediente por institución/producto con identidad y evidencia, canal seguro,
   privacidad/retención y responsable; permisos separados de presentar y revisar.
2. Bandeja de plataforma con revisión independiente verificable, devolución para
   corrección, rechazo motivado y trazabilidad. OWNER no puede decidir su caso.
3. Tras validación real del permiso legal por personal competente, emisión en
   sistema separado con custodia de clave, revisión de alcance/vigencia y doble
   control definidos. No atribuir a AlgoCrédito facultad de otorgar licencias legales.
4. Publicación controlada de confianza pública en release y entrega/importación
   del documento usando los contratos existentes, con seguimiento de renovación,
   suspensión/revocación y auditoría. No exponer credenciales técnicas al tenant.
5. Pruebas de independencia, identidades, evidencia, expiración, aislamiento,
   firma inválida, reimportación y revocación antes de habilitar el flujo.

Requiere autorización específica para implementar solicitud/revisión/emisión y
aprobar su gobierno operativo. Este cambio de interfaz no habilita legalmente
productos regulados ni resuelve los bloqueos productivos de 3C/3C.1.

## Validación ejecutada

| Validación | Resultado |
| --- | --- |
| RED UI antes del cambio |23 PASS /3 FAIL: tecnicismos/estados, orientación y parejas/permisos |
| Frontend verify:full final |1485 PASS /0 FAIL; tipos aplicación/spec, entitlements, arquitectura y build producción PASS |
| Permisos backend/autorizaciones focales |25 PASS /0 FAIL /0 SKIP; HTTP403 consulta no concede escritura; M2M no acepta sesión web; firmas/CLI intactos |
| Chromium |3 PASS: escritorio1440, tablet768, móvil390; ambos temas |
| WebKit |1 PASS: móvil390, ambos temas |
| PostgreSQL de soporte del harness |10 PASS por ejecución, solo clúster desechable/runtime no dueño; no certifica nuevamente toda la suite financiera |
| git diff --check |PASS |
| PostgreSQL completo / Financial E2E monetario |NOT RUN en esta tarea de presentación; sin cambios financieros/SQL |
| Backend completo |NOT RUN; focal25 ejecutado |
| Revisión/importación regulatoria productiva |NOT RUN; no autorizada, faltan proceso y confianza publicada |

La primera repetición focal dio42 PASS/2 FAIL por observar ngModel antes de su
estabilización en los nuevos assertions de disabled. Se esperó `whenStable()`
sin relajar el permiso ni las aserciones; verify:full final es GREEN.
Advertencias del build: optional chain en my-integrity.component.html y presupuesto
SCSS de Suscripción13.67kB/12kB, fuera de los archivos modificados de esta tarea.
No se modificó Empleados; no falló employee-form-dialog en esta ejecución completa.

### Reproducción segura

```bash
cd frontend
npm run verify:full
cd ../backend
DOTENV_CONFIG_PATH=/dev/null DATABASE_URL=postgresql://build@127.0.0.1:1/build JWT_SECRET=local-config-review-no-production-secret-0001 node --import tsx --test test/accounts-configuration-permissions.test.ts test/customer-accounts.test.ts test/regulatory-authorization.test.ts test/internal-platform-auth.test.ts
cd ..
PATH="/Library/PostgreSQL/17/bin:/opt/homebrew/bin:$PATH" /opt/homebrew/bin/bash deployment/tests/accounts-configuration-ui-local.test.sh
UI_E2E_BROWSER=webkit PATH="/Library/PostgreSQL/17/bin:/opt/homebrew/bin:$PATH" /opt/homebrew/bin/bash deployment/tests/accounts-configuration-ui-local.test.sh
```

Node24/dependencias y navegadores existentes, sin instalaciones nuevas. Los scripts
no cargan .env ni acceden a la base persistente. Solo lectura de las pantallas y
edición sin enviar formularios en E2E; ninguna operación monetaria ni autorización
nueva mediante los controles de la interfaz.

## Archivos de este alcance

- Frontend: accounts.page.ts/html/scss, accounts.labels.ts;
  autodebit-admin.component.ts/html/scss; accounts.spec.ts,
  accounts-security.spec.ts y account-autodebit.spec.ts.
- Pruebas: backend/test/accounts-configuration-permissions.test.ts;
  frontend/e2e/accounts-configuration/configuration.e2e.ts;
  frontend/playwright.accounts-configuration.config.ts;
  deployment/tests/accounts-configuration-ui-local.test.sh.
- Documentación: este contrato, referencia del documento1.5, PROJECT_STATE y TESTING.

**GO técnico local de UX. No constituye autorización regulatoria ni GO productivo.**
Siguiente paso fuera de alcance: aprobar el proceso administrativo y su modelo de
independencia/custodia antes de implementar emisión o habilitar ahorro real.

### Evidencia local y huellas

Logs privados en `/tmp/algocredito-config-ux` (temporales; repetir con los comandos anteriores si se eliminan). Capturas en su subcarpeta `screens`.

- red.log: `cea32578b1940b5ab689c6702bcfdfe8ec3ab7a0972ff2f49be52850ae0aca07`
- frontend-full.log: `400d64e02bbf1275e00c5a7094066df799c596c368d07d0c146933cba430cdb2`
- permissions.log: `9b35f17dfcc11d84990a49a2b1ac183ae13137bc66d45bc473fef39ce5a0ce12`
- chromium.log: `b12b201b16a0da10a26a01c55858679655e867c335ca968f784d55df300bb889`
- webkit.log: `7baf7eb4b091e57b4873bc5ae016ec281bdf36d977bb2106097e3f212488e2c3`
