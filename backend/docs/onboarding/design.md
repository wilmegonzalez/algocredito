# Asistente inicial de empresas Cloud — implementación local

Fecha: 2026-10-15. Producto conservado en **1.3.39**. Schema y baseline locales
**154**, mediante migración no financiera autorizada expresamente por el usuario.
No se aplicó a ninguna base persistente ni a producción. No hay commit ni deploy.

## Funcionamiento

La ruta `/configuracion-inicial` ofrece seis pasos: bienvenida, datos de empresa,
sucursales, equipo, preferencias y resumen. El registro Cloud inicializa el avance
en la misma transacción de creación de la empresa. Un aviso discreto permite
continuarlo; no redirige ni bloquea las demás funciones permitidas.

Cada avance guarda el paso actual, revisiones, omisiones opcionales y finalización
en el servidor. Se puede regresar, salir, cerrar sesión y continuar desde otro
navegador. Al finalizar desaparece el aviso. Las empresas anteriores conservan
NULL y no reciben otro proceso obligatorio: pueden abrir la guía voluntariamente
desde Puesta en marcha, con «Abrir guía de primeros pasos».

Empresa y sucursal principal deben revisarse con datos presentes. Equipo y
preferencias se pueden dejar para después. Finalizar comprueba otra vez los datos
actuales y la existencia de propietario; recorrer pantallas no certifica que una
empresa esté lista para producción. El checklist operativo existente y su sello
`setup_completed_at/by` mantienen su significado y sus requisitos.

## Reutilización y límites

| Necesidad | Funcionalidad reutilizada |
| --- | --- |
| Empresa y propietario | Registro existente, tenant, membership y roles originales |
| Sucursal principal | Trigger de alta existente; no se crea otra sucursal |
| Corregir datos o preferencias | `/configuracion/empresa`, formulario y validaciones vigentes |
| Más sucursales | `/configuracion/sucursales`, autorización y cupos actuales |
| Colaboradores | `/usuarios`, alta y asignación explícita de roles existentes |
| Consultar permisos | `/roles`, sin crear roles ni conceder administración |
| Seguridad personal | `/perfil`, mecanismos actuales de cuenta y MFA |
| Requisitos operativos | `/puesta-en-marcha`, sin modificar su lógica |
| Presentación | PageHeader, botones, tokens de tema y shell actuales |

La incorporación de colaboradores abre el flujo existente de Usuarios. **No se
implementó invitación por correo**: el módulo actual no ofrece ese contrato.
Añadir un protocolo de invitaciones y envío requiere un alcance específico;
la guía no inventa un envío ni afirma que se haya invitado a alguien.

El asistente no escribe configuraciones financieras, no establece tasas ni valores
sensibles y no crea productos. Tampoco crea tenants adicionales, suscripciones,
cargos o renovaciones. El aprovisionamiento AlgoBack no se modificó. Las altas
reales en sus pantallas conservan sus permisos, validaciones, segregación y cupos;
la guía no los sustituye. Las preferencias son enlaces de revisión, no defaults
aplicados automáticamente.

## Persistencia, API y seguridad

Schema154 añade únicamente `organizations.onboarding_state jsonb`, nullable y con
CHECK de formato/tamaño. El documento v1 contiene `revision`, `step`, `reviewed`,
`skipped` y `completedAt`. No duplica los datos empresariales ni almacena permisos,
planes, secretos o configuración financiera. Las migraciones anteriores y sus
huellas se conservaron. La DDL154 es atómica con su ledger y se aplica una vez por
el migrador oficial, con preflight153 y verify de solo lectura. Su excepción exacta
a repetición directa sigue el mecanismo ya existente de migraciones atómicas.

`GET /api/onboarding` devuelve `{progress,facts,requirements}`. Consultar no inicia
la guía ni escribe datos. `facts` procede de empresa, sucursal, memberships y roles.
`POST /api/onboarding` admite exclusivamente:

```json
{"action":"NEXT","step":"COMPANY","revision":1}
```

Acciones: START, GO, NEXT, SKIP y COMPLETE. START permite iniciar voluntariamente
una empresa existente. GO guarda la posición sin acreditar revisiones. NEXT
acredita revisión y valida los requisitos del paso. SKIP solo acepta TEAM/SETTINGS.
COMPLETE exige revisiones obligatorias y revisiones u omisiones opcionales, con
fecha del servidor. La finalización es estable; no existe reset automático.

Ambas rutas requieren autenticación y `organization.manage`, comprobado también
en el servicio. Son exclusivas de Cloud. El tenant procede de la sesión: el schema
estricto rechaza tenant u otros campos aportados por el cliente. Las consultas de
empresa incluyen `WHERE id=auth.tenantId`; los conteos incluyen tenant explícito y
se ejecutan mediante `withTenant`, con el RLS existente de las tablas relacionadas.
No se alteró la política de organizations ni se añadió ninguna tabla.

POST bloquea la fila de empresa; la revisión esperada evita sobrescribir cambios
concurrentes (409 ONBOARDING_CONFLICT). Un reintento idéntico reconoce el resultado
guardado sin avanzar dos veces ni repetir auditoría. Avances y finalización se
auditan dentro de la misma transacción, sin datos sensibles.

Estas rutas se montan después de autenticación, resolución de contraseña y contexto
de sucursal, antes del guard de escritura por suscripción, únicamente porque
modifican metadatos de la guía. No conceden acceso a operaciones del negocio.
Empresa, sucursales y usuarios siguen detrás de los guards y permisos existentes.
No se modificó Billing ni ninguna ruta AlgoBack para este trabajo.

## Validación ejecutada

- RED inicial: la prueba nueva falló porque no existía el módulo. La arquitectura
  detectó además el controlador inicialmente ausente. Se implementó la separación
  route/controller/service/repository y se repitieron las pruebas en GREEN.
- Backend completo de compilación: **1013 PASS, 0 FAIL, 198 SKIP**; los skips son
  suites PostgreSQL que se ejecutaron aparte, no una validación de DB en esa orden.
- Frontend completo ChromeHeadless: **1345 PASS**.
- PostgreSQL completo, clúster desechable: **1063 PASS, 0 FAIL, 0 SKIP**.
- PostgreSQL focal onboarding: **10 PASS**, incluido contenedor; inicio, parcial,
  reanudación, legacy, duplicados, concurrencia, permisos, tenant y cupo de sucursal.
- Navegación real con autenticación/DPoP y API: **3 PASS**, escritorio1440, tablet768 y móvil390;
  reingreso tras borrar la sesión local/cookies, revisión, retroceso, omisiones,
  finalización y ausencia posterior del aviso. No hubo mutaciones de recursos ni
  suscripciones desde el asistente. Tema claro/oscuro y ausencia de overflow.
- Build backend y producción frontend ejecutados; tipos y arquitectura incluidos
  en los controles locales descritos en `docs/TESTING.md`. Tipos app/spec
  sin errores; regresión focal Angular (onboarding/readiness/shell): **42 PASS**.
- Baseline154 reconstruido de historia, verifies de solo lectura e instalación
  vacía oficial con repetición idempotente ejecutados en clústeres desechables.
- Upgrade oficial de baselines140–153 a154, dos tenants sintéticos, datos preservados,
  runtime no propietario, RLS y repetición: **14 rutas PASS**. Historia1/2 a154,
  preflight futuro y rechazos por integridad/ruta no verificada también ejecutados.
  Evidencia en `deployment/reports/baseline-compatibility-evidence-v154.json`.
  Las rutas antiguas no verificadas conservan su bloqueo.

## Archivos de la implementación

- Backend: `src/modules/onboarding/*`, integración mínima en
  `src/modules/auth/registration.service.ts`, `src/modules/api.routes.ts` y versión
  esperada154 en `src/core/config/environment.ts`.
- Frontend: `src/app/features/onboarding/*`, ruta nueva en `app.routes.ts`, aviso
  en `layout/app-shell.component.*` y enlace voluntario en `features/readiness/pages/readiness.page.*`.
- Base: upgrade/preflight/verify154; manifest, fingerprints y compatibilidad del
  baseline; backup154 y sus sidecars. El backup154 queda visible para revisión con su excepción en .gitignore,
  igual que153; debe acompañar el manifest al empaquetar una futura entrega.
- Pruebas: `backend/test/onboarding.test.ts`, `postgres-onboarding.test.ts`,
  fixture `fixtures/onboarding-e2e-server.ts`, suites Angular del nuevo módulo,
  `frontend/e2e/onboarding/onboarding.e2e.ts`, config Playwright dedicada y
  `deployment/tests/onboarding-local-e2e.test.sh`.
- Infraestructura de validación: excepción checksum154 en migration-integrity;
  parámetro de directorio de paquete en upgrade-001-current.test.sh, evidencia154
  y copia inmutable de la política anterior para conservar su contexto153.
- Documentación: este documento, PROJECT_STATE, ARCHITECTURE, DECISIONS,
  INVARIANTS, TESTING y database/README.

Los cambios de Billing que ya existían en el working tree se preservaron y no son
parte de este onboarding.

## Pendientes y límites de la evidencia

No se ha probado en producción ni se ejecutaron altas contra AlgoBack real. Las
pruebas UI usan empresas sintéticas creadas en un clúster desechable y no certifican
entrega de correos ni aprovisionamiento externo. La guía reutiliza la inicialización
de registro, pero la certificación integral registro→proveedor no forma parte de
este recorrido aislado. El smoke de una futura entrega, respaldo/upgrade controlado
y comprobación de permisos reales siguen pendientes de autorización operativa.
No se declara READY FOR PRODUCTION por este cambio local.

## Auditoría y mejora de presentación — 2026-10-27

Alcance autorizado: onboarding, registro (texto), navegación y presentación local.
No se cambia Billing/AlgoBack, Financial Core, reglas monetarias, contratos API,
migraciones, versión, configuración ni datos persistentes. Sin commit/push/tag/deploy.
Los desarrollos anteriores del árbol de trabajo se conservan. El corte inicial de
este documento es histórico; versión/schema/estado vigente viven en PROJECT_STATE.

### Hallazgos y correcciones

- El porcentaje contaba revisiones y omisiones como configuración, y terminar la guía
  forzaba100%. Ahora se calcula con requisitos REQUIRED aplicables del checklist
  existente, excluyendo opciones y la política de aprobación cuyo indicador no
  demuestra revisión humana. Finalizar la guía no acredita operación ni producción.
- Los checks visuales de las pantallas desaparecen: revisar no equivale a configurar.
  El resumen distingue datos básicos completos, pendiente/en progreso, revisión
  opcional y omisión opcional. Un requisito sin acceso se explica como bloqueo.
- La descripción de PERSON en registro presuponía préstamos propios. Ahora describe
  a quien paga, incluso en representación, sin cambiar campos/payload/validaciones.
- Datos empresariales: se consulta el servicio existente para explicar persona física,
  empresa o tipo sin verificar, y contrato protegido cuando identityLocked lo indica.
  No se pide otro documento ni cambiar el tipo; representación no habilita ahorro.
- Sucursal: ya no se afirma que existe cuando no hay principal activa. Añadir otra
  sigue siendo opcional y conserva cupos y permisos originales.
- Preferencias: se reutiliza readiness/setup para requisitos de préstamos, documentos,
  correo y Caja, y accounts/availability para disponibilidad comercial. No se crea
  otro checklist ni otra persistencia. Cuentas es opcional y representación conserva
  su bloqueo. Caja deshabilitada no recibe botones que su guard rechazaría.
- Navegación: enlaces internos con RouterLink y returnTo fijo a /configuracion-inicial.
  El banner existente muestra regreso incluso para guías ya finalizadas o legacy.
  Los guards de cambios sin guardar permanecen en las rutas de destino. No hay
  window.open ni pestañas nuevas. Entrar de nuevo consulta los datos guardados;
  foco y botón Actualizar estado permiten reconocer cambios de otra ventana.
- Puesta en marcha: botones filtrados por permisos; verificación del OWNER no dirige
  al perfil de otro usuario. La guía conserva la revisión optimista del servidor,
  reintentos y auditoría. Fallar lectura no deja datos anteriores accionables.

### Recorrido

Bienvenida → datos del suscriptor/organización → sucursal principal → equipo
opcional → condiciones y módulos según configuración/permisos → resumen, clientes
 o requisitos pendientes. Los identificadores persistidos v1 y sus seis pasos no
cambian: la guía y empresas anteriores mantienen compatibilidad sin migración.
La guía sigue limitada al modo Cloud y organization.manage; no se amplía acceso.

La persona física conserva su cédula y puede llevar préstamos propios; la empresa
conserva su RNC y puede operar directamente. Si una persona paga en representación,
la identidad de facturación no sustituye a la institución operadora. No se infiere
representación por el tipo de suscriptor, ni disponibilidad por tener permisos.

### Límites que requieren un alcance adicional

- readiness marca política de aprobación resuelta por roles/setup_completed_at;
  documentos recomendados se infieren de existencia de productos. Se advierte revisión
  manual y no se acredita como completa en la guía. Acreditar una revisión humana
  persistente exigiría definir contrato y probablemente migración, no autorizados.
- El único destino actual para métodos de pago es Caja, incluso si está deshabilitada.
  Se elimina el enlace imposible y se explica consultar al administrador. Crear otro
  editor o cambiar la relación de módulos/reglas requiere alcance específico.
- Habilitación representada sigue bloqueada por coherencia institucional de fondos.
  Requiere la autorización financiera delimitada registrada en su documento propietario.
- La identidad comercial bloqueada no es un pendiente editable. La guía no cambia el
  contrato de facturación ni permite convertir persona física en institución.

### Validación de esta etapa

- Frontend completo: **1524 PASS / 0 FAIL**; focal onboarding/banner22 PASS.
  Tipos app/spec, arquitectura y contrato de entitlements PASS. Builds de producción
  PASS, incluido el ejecutado por cada arnés final. Avisos preexistentes de
  my-integrity/SCSS Suscripción permanecen; no se editaron para silenciarlos.
- Backend focal onboarding/dominican-production: **17 PASS / 0 FAIL / 0 SKIP**.
- PostgreSQL onboarding: **10 PASS / 0 FAIL / 0 SKIP**, rol runtime no propietario,
  aislamiento, idempotencia, revisión optimista, legacy y permisos. Cada ejecución
  UI repite esta suite; no se suman repeticiones como casos nuevos.
- Registro PERSON/COMPANY: **2 suites PASS**, proveedor simulado localmente.
  La limpieza necesita conexión administrativa del clúster desechable. Intento
  con runtime restringido falló por ACL de limpieza; intento paralelo administrativo
  produjo deadlock. Repetición secuencial PASS sin cambiar código ni privilegios.
  No demuestra registro externo real ni amplía permisos de la aplicación.
- Chromium **3/3 PASS** y WebKit **3/3 PASS**: autenticación/DPoP y API reales locales,
  escritorio1440/tablet768/móvil390, ambos temas, navegación ida/regreso, omisiones,
  reingreso, avance persistente y finalización con requisitos operativos pendientes.
  Sin overflow en bienvenida/preferencias. Capturas por navegador en
  /tmp/algocredito-onboarding-ux; inspección visual móvil clara/oscura realizada.
  El aviso esperado al retirar cookies para reingreso se cierra antes de las capturas.
- Angular inicial:3 FAIL de fixtures nuevos que cambiaban campos directamente;
  se corrigieron usando respuestas del servicio y recarga, manteniendo assertions.
  La ejecución completa final es1524 PASS, sin skips ni casos eliminados.
- git diff --check PASS. Base persistente/restaurada, producción y recertificación
  financiera completa NOT RUN; no hubo cambios financieros que recertificar.

[Evidencia, hashes de logs y límites](../../../deployment/reports/onboarding-ux-2026-10-27.json).
No se atribuyen al presente los resultados históricos de las secciones anteriores.

## Institución operadora única — 2026-10-28

Se mantiene el mismo onboarding versión1. Sus hechos y Puesta en marcha comparten
`financialOperatorSetupReady`: una solicitud pendiente, representación vencida o
perfil fiscal activo de otra entidad mantienen pendiente Empresa y el porcentaje.
Finalizar vuelve a comprobarlo en servidor. Sin solicitud, quien presta por cuenta
propia continúa sin registrar una institución representada ni configurar Ahorro.
Una aprobación vigente permite completar este requisito sin habilitar Ahorro.
Los accesos vuelven a `/configuracion/cuentas?seccion=habilitacion`, respetando
permisos y explicando que la solicitud corresponde al propietario. La información
del titular de suscripción está separada de la operadora de solo lectura.

## Correcciones del asistente — 2026-11-19

Se revisaron el registro Cloud (idempotente, con su job de AlgoBack y su
sucursal principal), el asistente, la puesta en marcha y la guarda del
servidor. Se conservan. Solo se corrigieron tres fallos de la interfaz:

| Fallo | Corrección |
|---|---|
| Desde la lista de pasos se podía saltar al resumen y «Finalizar guía» quedaba activo; el servidor respondía 409 | Se desactiva con la misma regla de `COMPLETE` y el resumen lista los pasos pendientes con un botón a cada uno |
| Al volver a la pestaña, la guía entera se cambiaba por «Consultando…» | Se actualiza sin vaciarla (`aria-busy`); una lectura fallida sigue descartando los datos anteriores |
| Si otra ventana avanzaba la guía, el siguiente clic chocaba y había que pulsar «Volver a consultar» | Ante `ONBOARDING_CONFLICT` se trae lo guardado automáticamente |
| El aviso consultaba `/api/onboarding` en cada navegación, aun con la guía finalizada o sin iniciar | Deja de consultar al navegar; vuelve a mirar al cambiar de sesión o cuando la guía guarda un avance |

Sin cambios de backend, schema, permisos ni reglas. Unitarias: 5 nuevas (RED 4
con el código anterior), frontend 1936/1936 y verify PASS. PostgreSQL de
onboarding, registro y ciclo de autenticación 18/18 en clúster desechable. E2E
ampliado (salto al resumen, paso pendiente, ninguna consulta tras finalizar):
Chromium 3/3 y WebKit 3/3 en escritorio, tableta y móvil.

Pendiente fuera de alcance: invitaciones de colaboradores por correo (sigue sin
contrato); la guía no revisa a fondo la institución operadora ni la fiscalidad,
que viven en sus pantallas.
