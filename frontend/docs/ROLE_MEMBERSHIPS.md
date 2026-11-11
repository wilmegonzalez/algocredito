# Membresías bidireccionales de roles — 2026-11-08

**Continuación UX del 2026-11-09:** [rediseño de las tres vistas, miembros y función operativa](ROLES_UX_REDESIGN.md).
La evidencia siguiente corresponde al cierre funcional anterior; no sustituye los resultados nuevos.


**Estado: GO técnico local del alcance probado.** Aplicación pública exclusivamente.
No se cambia AlgoCrédito Admin, Financial Core, versión, schema, migraciones,
baselines, bases persistentes ni servicios de producción. Sin commit, push o deploy.

## Modelo confirmado y recorrido

La relación canónica `membership_roles` ya admite un rol principal y adicionales.
`memberships.role_id` identifica el principal; los permisos efectivos son la unión
resuelta por PostgreSQL, no una segunda lista gestionada por el navegador. Los
roles son autorizaciones, no funciones operativas ni asignaciones de sucursal.

Antes, Roles permitía editar permisos y una asignación que reenviaba el conjunto
completo de adicionales leído al abrir el modal. No tenía detalle de miembros ni
retirada desde el rol. Usuarios tenía adicionales en el formulario largo de edición,
sin un administrador bidireccional común. Reenviar un snapshot al guardar otros
campos podía sobrescribir asignaciones hechas mientras el formulario seguía abierto.

Ahora:

1. Roles → **Ver usuarios y permisos** abre un detalle con dos secciones separadas.
   Usuarios muestra miembros actuales, nombre, correo, estado, sucursal principal
   y condición de principal. Permite buscar por nombre/correo/usuario o sucursal.
2. Agregar miembro ofrece usuarios activos elegibles no asignados. Retirar miembro
   identifica exactamente la relación que se elimina. Ambas acciones se confirman
   con el impacto en el acceso; no se envía una lista completa desde el navegador.
3. Permisos muestra solo grupos que contienen permisos del rol. Su edición conserva
   el editor existente y su autorización; administrar miembros no altera permisos.
4. Usuarios → **Ver detalles → Roles asignados** muestra principal y adicionales,
   descripción y cantidad de permisos cuando el catálogo está autorizado. Permite
   agregar o retirar adicionales con el mismo componente y servicio HTTP.
5. Las respuestas canónicas y la reconsulta actualizan perfiles, listados y conteos.
   Al navegar entre Roles y Usuarios se vuelve a consultar el servidor. No se
   introducen polling, sincronización entre pestañas ni un almacén RBAC alternativo.

El atajo previo «Asignar usuario» abre ese mismo detalle; se retiró su modal y
lógica de asignación duplicados. El formulario de edición conserva el cambio de
rol principal, pero ya no reenvía adicionales al modificar otros datos. Alta de
usuario conserva la asignación inicial existente. No se alteran sus contratos.

## Autorización y atomicidad

Se añaden dos operaciones al router de Usuarios:

| Operación | Permiso existente | Resultado |
| --- | --- | --- |
| `PUT /api/users/:membershipId/roles/:roleId` | `team.manage` | Agregar adicional; HTTP200 con TeamMember canónico |
| `DELETE /api/users/:membershipId/roles/:roleId` | `team.manage` | Retirar adicional; HTTP200 con TeamMember canónico |

Ambos identificadores son UUID estrictos. El body solo admite `{}`; DELETE puede
omitirlo. Tenant proviene de la sesión. Se mantiene la protección global de
peticiones del API. No se inventan permisos, roles o bypass de MFA/segregación.
Lectura reutiliza `GET /users` (team.view/team.manage) y `GET /roles`
(roles.view/team.manage), cada uno con sus controles actuales. `roles.view` por sí
solo no autoriza listar usuarios: el detalle lo explica y conserva Permisos.

Las operaciones son variantes del **mismo pipeline de actualización del usuario**,
no implementaciones paralelas de autorización. Conservan:

- Bloqueo `FOR UPDATE OF m,u`, transacción withTenant y RLS efectivos.
- Prohibición de autoedición y de administrar una cuenta de permisos superiores.
- Exclusión de OWNER y roles técnicos, validación del rol en el tenant y del
  conjunto resultante, prohibiendo conceder permisos que el actor no posee.
- Revalidación de actor activo y permisos efectivos tras esperar el bloqueo.
- Bloqueos compartidos ordenados de roles durante el delta para coordinarse con
  edición/eliminación de su definición. El delta se calcula bajo el bloqueo de la
  membresía, con los roles actuales de PostgreSQL.
- Auditoría `MEMBER_UPDATED` con anteriores/nuevos adicionales, dentro de la misma
  transacción que la relación y la revocación de sesiones.

Se reafirma en backend la protección de identidades técnicas al editar usuarios:
sus roles ya eran no asignables y sus identidades estaban excluidas del listado;
conocer un ID no habilita su modificación. No cambia su ejecución interna.

**Principal:** una retirada responde409 e indica usar Editar usuario para cambiarlo.
Agregar un principal ya existente no lo duplica. OWNER no se asigna ni retira por
este circuito: requiere transferencia. No existe aquí operación que desactive un
usuario, borre su membresía o deje al propietario indispensable sin principal.
No se redefine la política de administradores privilegiados ni se inventa una
excepción de autoaprobación o de «superusuario».

**Reintentos:** agregar algo ya presente o retirar algo ya ausente devuelve la fila
canónica, tras validar autorización, sin nueva relación, auditoría de cambio ni
revocación de sesiones recién emitidas. Altas simultáneas conservan ambos roles;
una alta y baja concurrentes equivalen a un orden serial. Auditoría obligatoria
fallida revierte relación y revocación. No se afirma que los intentos denegados
sean nuevos eventos de cambio de membresía.

**Sesiones:** un cambio efectivo conserva el comportamiento vigente: revocar las
sesiones de esa membresía/tenant con `MEMBERSHIP_ROLES_CHANGED`. La confirmación
lo avisa. No incrementa auth_version global ni revoca sesiones del mismo usuario
en otra empresa o de otros usuarios. Un reintento sin cambio no las invalida.

## Evidencia RED/GREEN

Evidencias locales ignoradas por Git: `artifacts/role-memberships/`.

- **RED:** tres fallos esperados, uno por motor, al intentar acceder al detalle
  inexistente «Ver usuarios y permisos» (`red.log`). La ejecución RED acorta el
  timeout, pero conserva todo el recorrido/assertions. No demuestra por sí misma
  un fallo del contrato SQL antiguo; este ya permitía reemplazar un conjunto.
- **GREEN:** recorrido real en Chromium, WebKit y Firefox, **3/3**. PostgreSQL
  desechable, backend y frontend reales con RLS; peticiones fuera de loopback
  bloqueadas. No hay mocks de decisiones de asignación.
- En cada motor se agrega desde Roles, se comprueba en Usuarios y se retira allí;
  después se agrega desde Usuarios y se retira desde Roles. Se comprueban conteos
  1→0, búsqueda sin resultados, principal conservado y detalle OWNER protegido.
- Capturas por motor: `*-role.png` en escritorio y `*-user-mobile.png` a375px.
- Ocho unitarias nuevas del componente: lectura/principal, búsqueda/sucursal,
  delta y doble clic, retirada, cancelación, error/reintento, protecciones y fallo
  HTTP distinto de una lista vacía. Se preserva la cobertura previa del editor;
  sus pruebas acceden ahora al componente compartido.

Resultados finales:

| Suite | Resultado |
| --- | --- |
| Frontend verify:full (tipos app/spec, arquitectura, entitlements, Karma, build) | **1711/1711 PASS**, build PASS |
| Backend build | PASS |
| Backend test:build | **1172 PASS,0 FAIL,237 SKIP** de suites PostgreSQL desactivadas en esa modalidad |
| PostgreSQL/runtime real: membresías nuevas y regresiones existentes | **29/29 PASS,0 SKIP** |
| E2E Chromium/WebKit/Firefox | **3/3 PASS** |

PostgreSQL cubre concurrencia real, reintentos, alta/baja simultáneas, auditoría
previous/next, rollback al provocar fallo de auditoría, UUID/body inválidos,
permisos insuficientes, rol/objetivo superiores, actor desactivado, autoedición,
OWNER, principal, identidades técnicas, IDOR y RLS entre tenants. Verifica también
que la sesión de la misma persona en otra empresa y las de otros usuarios no se
revocan. Incluye suites existentes de roles múltiples, RBAC y proyección de equipo.

Ajustes necesarios encontrados durante la validación:

- Primer ensayo de deltas detectó que PATCH exige al menos un campo: se prepara
  únicamente el marcador interno de adicionales, que se resuelve bajo bloqueo;
  no se relaja el esquema del PATCH ni se añaden defaults.
- El teardown de la regresión RBAC antigua intentaba limpiar tablas reservadas
  con runtime. Se reutilizó `purgeAsOwner`, ya existente, exclusivamente para
  limpieza desechable; las aserciones se ejecutan con runtime no dueño/sin BYPASSRLS.
- El montaje de sesiones debe limpiar ambos atributos revoked_at/revoked_reason;
  se corrigió el montaje, manteniendo la constraint y las aserciones.
- Una prueba del editor debía abrir el detalle mediante el evento real de clic
  para actualizar su vista; no se cambió producto por ese montaje.
- La prueba estática de proyección incorpora el tercer uso de la misma consulta
  canónica (reintento sin efecto), manteniendo todas las comprobaciones de campos.
- La batería backend encontró una expectativa antigua de recibos blob/allow-same-origin.
  Se actualizó SOLO esa prueba de presentación para exigir el srcdoc aprobado y
  sandbox vacío actual, manteniendo la prohibición de scripts y exigiendo además
  ausencia de same-origin. No se cambia visor, documento, dinero ni CSP.

## Comandos reproducibles

Con Node24/PostgreSQL17 en PATH, desde raíz:

```sh
SECURITY_TEST_FILES='test/postgres-role-memberships-management.test.ts test/postgres-membership-roles.test.ts test/postgres-rbac-authorization.test.ts test/postgres-team-roster.test.ts' bash deployment/tests/security-sweep-local.test.sh
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.role-memberships.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
npm run build --prefix backend
npm run test:build --prefix backend
```

Desde frontend, con CHROME_BIN válido: `npm run verify:full`.
No usar `npm test` backend contra una base instalada para reproducir esta evidencia.
Los arneses crean/restauran/eliminan sus propios clústeres; no leen `.env` privado.

## Límites, compatibilidad y continuación

- Instalar conjuntamente backend y frontend actualizados, o backend primero:
  las dos rutas son aditivas; un backend antiguo no sirve la nueva interfaz.
  No se requiere upgrade PostgreSQL ni modificación de roles runtime.
- El PATCH existente mantiene su semántica de reemplazo explícito de adicionales
  para consumidores anteriores. Las pantallas aquí modificadas usan deltas y no
  reenvían snapshots inadvertidamente al editar otros datos. Un cliente externo
  que envíe un reemplazo completo sigue siendo responsable de ese reemplazo.
- Se reutiliza el listado tenant de usuarios existente, sin nueva API paginada.
  No se ha certificado rendimiento de censos de miles de usuarios ni edición
  masiva, sincronización instantánea entre pestañas o instancias de navegador.
- No se cambia el alcance tenant de administración de accesos por las sucursales
  operativas: se muestran las sucursales sin inventar nuevos alcances RBAC.
- No es una certificación financiera, WCAG completa, Windows/Edge o producción.
  Las pruebas P0/globales financieras no se repiten: no se cambia su semántica.
  Los avisos de presupuesto CSS/imports/optional chains del build siguen visibles.
- No hay una decisión de negocio nueva pendiente para habilitar este circuito.
  Transferir propiedad y sustituir principales conservan sus procedimientos.
  Sin bloqueos demostrados dentro del alcance ejecutado.
