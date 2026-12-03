# Membresías bidireccionales de roles — 2026-11-08

**Continuación UX del 2026-11-09:** [rediseño de las tres vistas, miembros y función operativa](ROLES_UX_REDESIGN.md).
La evidencia siguiente corresponde al cierre funcional anterior; no sustituye los resultados nuevos.


**Estado: GO técnico local del alcance probado.** Aplicación pública exclusivamente.
No se cambia AlgoCrédito Admin, Financial Core, versión, schema, migraciones,
baselines, bases persistentes ni servicios de producción. Sin commit, push o deploy.

## Asignación de roles explícitos de Cumplimiento — 2026-11-29

El componente compartido de membresías reconoce la autoridad del Propietario para asignar y retirar roles adicionales aunque su sesión carezca de permisos operativos explícitos de ese rol. Conserva `team.manage`, las protecciones del rol principal, de la cuenta propietaria y de la autoedición. El servidor conserva sus validaciones y auditoría vigentes. La ficha explica los bloqueos y enlaza a **Oficial de cumplimiento** cuando el rol contiene permisos de gobierno, programa, investigaciones o reportes. Asignar el rol y confirmar la designación son operaciones separadas.

Validación local: `npm run verify`, 34 pruebas frontend y cuatro recorridos con API y base desechables. Chromium cubrió escritorio, tableta y móvil; WebKit cubrió móvil. El recorrido crea el rol, lo asigna desde su ficha, comprueba el miembro y navega a designaciones, que siguen vacías hasta registrar la propuesta por separado.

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

## Selección múltiple desde Roles — 2026-11-18

El detalle de cada rol ya reutilizaba la lista de usuarios de la empresa, el
catálogo de roles y las operaciones individuales de membresía. El selector
ahora permite marcar varias personas y conserva la selección al cambiar la
búsqueda. «Usuarios asignados» usa una tabla semántica, con usuario, correo,
sucursal principal, estado y una señal para el rol principal. El filtro de
estado se combina con la búsqueda. Se puede marcar a los miembros que admiten
retirada o usar «Quitar del rol» en una fila. La ficha de Usuario sigue
administrando cada rol individualmente.

Cada lote pide una sola confirmación y envía los PUT o DELETE canónicos en
serie. Cada relación conserva su propia transacción, auditoría y revocación de
sesiones. Un lote puede aplicarse parcialmente. En ese caso se muestra el
resultado de cada fallo y la selección pendiente, y se incorporan las filas
confirmadas. Se vuelve a consultar el censo y el catálogo juntos tras los
cambios para actualizar los contadores. Las rutas y sus contratos siguen
siendo los de la sección de autorización.

La administración de acceso sigue siendo institucional conforme a
`team.view` y `team.manage`. Las sucursales son contexto y sus asignaciones
siguen gobernadas por las reglas operativas existentes. Ni el lote ni el filtro
cambian esas asignaciones. Los roles principales, la propiedad, las cuentas
técnicas, la autoedición y la escalación siguen sujetos a las guardas del
servidor. Cada intento revalida la autorización. La protección del principal y
del propietario cubre la baja desde esta pantalla. La delegación efectiva y la
segregación de funciones se siguen resolviendo en los controles vigentes.

En este corte, la búsqueda y el filtro eran locales sobre el censo autorizado.
La paginación se incorporó después, en la sección siguiente.

Validación local con datos sintéticos:

- Frontend `verify` y suite completa **1898/1898**.
- PostgreSQL desechable con usuario runtime sin BYPASSRLS **52 PASS, 0 FAIL**.
  Se omitió la prueba opcional de volumen del informe SoD. Se comprobaron
  aislamiento, permisos insuficientes, escalación, principal y propietario,
  concurrencia, reintentos, auditoría, rollback e invariantes de sucursal.
- Altas y bajas bidireccionales y por lote **2/2 en Chromium, WebKit y Firefox**.
  El lote verifica selección por teclado, filtro, contador sin recarga y
  auditoría de alta y retirada con el actor, el miembro y el rol.
- Regresión de diseño de Roles en WebKit **4/4**, con solo lectura, errores,
  teclado, tamaños móviles, temas y zoom. Sin certificación formal WCAG.

La primera prueba del filtro no localizó por su nombre exacto el control con
etiqueta implícita. La etiqueta explícita permitió identificarlo por rol y
nombre accesible en la ejecución final. Evidencia temporal en
`/tmp/roles-members-{verify,unit-final,pg,e2e-final,design}.log`. Las suites de
navegador usaron compilación temporal de desarrollo.

## Paginación del servidor

El detalle y el selector consultan páginas de 25. PostgreSQL aplica relación,
estado, búsqueda y elegibilidad antes de recuperar las filas. El orden usa
nombre e ID. Las selecciones explícitas se conservan al cambiar de página y los
escritos siguen pasando por las operaciones transaccionales y auditadas de siempre.
La ficha de usuario obtiene una sola membresía y actualiza su fila en el listado.

Con 2.000 usuarios sintéticos, 2.003 filas y 2,86 MB de la consulta anterior
pasaron a 25 filas y unos 36 KB por página. El listado general de Usuarios
conserva su contrato y aún carga el censo para sus propias vistas.

Validación local: Chromium, WebKit y Firefox 3/3 por motor, incluidos el lote,
la selección entre páginas y los contadores. PostgreSQL con rol restringido
25/25 en la batería compartida con Reportes, incluidas las regresiones de
concurrencia, privilegios y auditoría de membresías.

## Listado general de Usuarios paginado — 2026-11-19

Antes, `/usuarios` descargaba el censo completo (`GET /users` sin parámetros) y filtraba en el
navegador; cada fila evalúa permisos efectivos, Caja y cartera. Con 2.000 personas sintéticas:
2,86 MB y ~758 ms de consulta. Ahora la pantalla pide `GET /users?page=&pageSize=&search=&filter=`
(10/25/50/100, 25 por omisión) y recibe `{items,total,page,pageSize,counts}`: ~36 KB y ~14 ms.

- Búsqueda (nombre, correo, usuario, rol principal o adicional, sucursal principal), filtros
  Activos/Inactivos/Clave pendiente, conteos y orden (alta y desempate por ID) en PostgreSQL;
  solo se hidratan con la fila canónica las personas de la página, con la misma proyección de
  compatibilidad. `teamMembersByIds` es compartido con el detalle paginado de Roles.
- Sin `page`, `GET /users` conserva su contrato (Caja, cartera, horarios lo siguen usando).
  `?userId=` resuelve una persona dentro de la empresa para `/usuarios?member=`; otra empresa
  devuelve lista vacía. Parámetros desconocidos o tamaños no permitidos en modo página: 400.
- Búsqueda con pausa de 300 ms, consulta anterior cancelada y respuesta tardía descartada; la
  página anterior queda atenuada mientras llega la nueva. Si la página recordada ya no existe
  se va a la última. Búsqueda, filtro, página y tamaño se recuerdan con `ListStateService`
  (memoria, por usuario/empresa/sesión) y se validan al restaurar; la URL no los lleva.
- Altas, ediciones y cambios de función releen la página vigente; transferir la propiedad pide
  los candidatos solo al abrir ese diálogo. Membresías desde Roles sin cambios.

Pruebas: `postgres-list-scalability` 7/7 (2.000 usuarios, páginas disjuntas que cubren el censo,
filtros, conteos, búsqueda, otra empresa, contrato HTTP); PostgreSQL de usuarios/roles/RBAC 48/48;
unitarias de la página 22/22 (RED: 4 de las nuevas fallan con el código anterior); frontend
1950/1950 y `npm run verify`; backend 1188 PASS/252 SKIP y build. E2E `playwright.users-roster.config.ts`
Chromium y WebKit 4/4 (2.000 usuarios, búsqueda, filtro, tamaño, página, regreso con estado,
`?member=`, 768 y 390 px); membresías de Roles 8/9: el fallo es Firefox por 429 del límite de
autenticación del arnés tras nueve recorridos con la misma IP.

### Caja, Cartera y Horarios sin el censo completo — 2026-11-19

Los tres descargaban `GET /users` completo. Ahora usan la misma página del servidor:

- **Caja** (asignar cajero u oficial, traspasos, arqueos, políticas de límite) y el filtro
  **Cobrador** de Análisis de cartera usan `app-member-picker`
  (`features/security/components/member-picker.component.ts`): búsqueda por nombre, usuario o
  correo, páginas de 25 personas activas, «Anteriores/Más». Es un `ControlValueAccessor` cuyo
  valor sigue siendo el `userId`, así que formularios, `required` y backend no cambian. Un valor
  recuperado fuera de la página conserva su nombre (`?userId=`). Corrige además que los diálogos
  de traspaso y arqueo quedaban sin personas si no se había abierto antes otro diálogo.
- **Horarios de acceso**: la asignación por usuario busca y pagina en el servidor (25 por página).
- Único consumidor restante del censo: «Transferir propiedad», solo del propietario y solo al
  abrir el diálogo.

Pruebas: unitarias del selector 4/4 y de Horarios 2/2; Caja/Cartera/Seguridad 280/280; frontend
1956/1956 y `npm run verify`. E2E: Usuarios/Horarios/Cartera Chromium y WebKit 6/6 con 2.000
usuarios (ninguna petición sin `page`); Caja (`cash158-ui-local`) Chromium 6/6 y WebKit 2/2,
selector de cajero por páginas, sin escrituras. Sin cambios de backend en este paso.
