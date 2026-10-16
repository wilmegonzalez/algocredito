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
