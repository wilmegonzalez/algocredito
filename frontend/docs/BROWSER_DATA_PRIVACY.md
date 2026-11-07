# R-03 — datos sensibles del navegador

Alcance autorizado: aplicación pública, exclusivamente local. Sin cambios de
backend, bases persistentes, Financial Core, Billing, Admin, versiones o migraciones.
Se preservan los cambios anteriores del checkout. Evidencia local (no productiva)
en `artifacts/r03/` y `artifacts/r03-close/`, excluidas de Git.

**Estado vigente: GO técnico local (2026-11-06), no productivo.** El
[cierre de sesión y pestañas](#cierre-de-sesión-pestañas-y-empresas-2026-11-06)
sustituye el NO-GO de las secciones históricas de este documento.

## Inventario y decisión

Inventario de fuentes de producción: `rg 'localStorage|sessionStorage|indexedDB|BroadcastChannel|CacheStorage|caches\\.' frontend/src --glob '!*.spec.ts'`.
También revisados servicios de borradores, catálogos, deshacer, archivos y URLs Blob.

| Mecanismo / propietario | Contenido | Tratamiento R-03 |
| --- | --- | --- |
| `algocredito.draft.*`, DraftStorageService | Cliente, empleado, usuario del equipo y solicitud de préstamo; nombres, identificaciones, contactos y campos administrativos/financieros | Antes localStorage, hasta 7 días. Ahora solo memoria de la pestaña, ligada a usuario, empresa y sesión del servidor. Claves antiguas eliminadas, sin importarlas. |
| `algocredito.recent.*`, `algocredito.favorite.*`, RecentItemsService | Nombres, identificaciones, referencias de expedientes y rutas; también accesos a pantallas/reportes | Todas las listas pasan a memoria de sesión; se eliminan las copias antiguas, incluso las de otras identidades. Los favoritos tampoco sobreviven a recargar. |
| `history.state` de apertura/cumplimiento | Referencia de cliente, producto, observación y clave de reintento de un borrador de navegación | Antes viajaba el objeto completo; ahora solo un puntero aleatorio. OpeningNavigationService conserva el contenido en memoria del contexto vigente y conserva exactamente la clave durante ese recorrido. No se importan payloads históricos. |
| CatalogCacheService | Catálogos autorizados: sucursales, personal y productos | Memoria existente; limpieza central inmediata y generación que impide repoblar con respuestas anteriores. |
| UndoService, ConfirmationService y ToastService | Resumen/callback temporal de una acción, confirmación y eventual reautenticación | Descartar avisos, mensajes y confirmaciones al invalidar el contexto; los avisos de deshacer anteriores tampoco pueden reaparecer en otra identidad. Las operaciones económicas no cambian. |
| Tema, vista lista/tarjetas, paginación, filtros enumerados, modo de formulario, navegación y dashboard | Preferencias de presentación, identificadores fijos de widgets | Se conservan; no contienen el expediente ni texto de búsquedas. Propietarios: ThemeService, CollectionView, páginas de clientes, empleados, usuarios, roles, préstamos, pagos, cobranza, metas, reportes y geolocalización. |
| `algocredito_device_id` | UUID opaco de dispositivo para idempotencia de pagos | Intacto: no contiene cliente/importes/credenciales; no se cambia el contrato financiero. |
| `app_branch_<tenant>` (sessionStorage) | UUID de sucursal o ALL | Intacto; metadato de selección, revalidado por servidor. |
| Operación inicial de suscripción (sessionStorage) | UUID de idempotencia de cobro | Intacto; sin carga personal ni credenciales. Billing fuera del alcance. |
| `algocredito-notification-poll:*` y canal de notificaciones | Lease de pestaña y vencimiento; canal de conteos y petición de refresco | Intactos; no almacenan cuerpos de notificaciones en disco. |
| `app_session` | Clave histórica de sesión | Ya se retiraba al iniciar/cerrar; se mantiene la eliminación tolerante al almacenamiento denegado. Sesión vigente en memoria y cookie del servidor. |
| IndexedDB `app_security` / `dpop_keys` | CryptoKey privada no extraíble, JWK pública y nonce DPoP | Autenticación existente; logout conserva su eliminación existente. No es un borrador ni se reemplaza su ciclo de vida en esta tarea. |
| TokenRefreshService / `app_auth_session` | Renovación de sesión entre pestañas, en memoria/canal | Contrato de autenticación del servidor intacto. El canal de privacidad nuevo transmite un marcador aleatorio, sin sesión ni identidad. |
| IdempotencyKeysService | UUID de operaciones en memoria | Intacto; no alterar protección frente a reintentos. |
| BrowserFileService, visor de recibos y estados | Blob URL en memoria con revocación existente por descarga/destrucción/temporizador | No hay documentos en borradores. Los visores nativos, archivos descargados y copias elegidas por el usuario quedan fuera de la limpieza de almacenamiento de la aplicación. |
| CacheStorage, service worker, otras IndexedDB | No hay uso en las fuentes de la aplicación examinadas | No se añaden. Caché HTTP, autocompletado, historial y gestor de contraseñas del navegador no son un almacén de borradores controlado por Angular. |

## Contrato de recuperación y limpieza

- Se recupera el trabajo al cerrar y volver a abrir un formulario en la misma
  pestaña, usuario, empresa y sesión vigente. El límite heredado de 7 días sigue
  siendo un techo; nunca permite superar el vencimiento de la sesión.
- Recargar, cerrar la pestaña o cerrar sesión pierde el borrador. La ayuda de borrador informa del alcance de recuperación. No se ofrece recuperación entre sesiones.
- Logout cancelado conserva el trabajo. Solo tras la confirmación se invalida el
  almacén, antes de esperar la respuesta de revocación HTTP; un fallo de red no
  vuelve a habilitar el borrador.
- Expiración, revocación detectada por el flujo existente o cambio efectivo de
  usuario/empresa/sesión invalidan el contexto. Una renovación de token dentro
  de la misma sesión conserva el trabajo.
- Las pestañas reciben un marcador sin datos mediante storage/BroadcastChannel.
  Al reanudarse también comprueban el marcador. Al activarse otra identidad se
  anuncia su alcance (solo identificadores) por BroadcastChannel, sin escribirlo en
  disco: la pestaña con otro alcance se invalida y la misma sesión no se altera. Cada acceso al almacén comprueba
  contexto, generación y vencimiento; una escritura o descarte anterior no puede
  modificar el trabajo de la identidad siguiente.
- El marco privado completo se desmonta cuando el contexto queda bloqueado, incluidos
  formularios montados; se requiere recargar para continuar con el acceso vigente.
  Una renovación tardía de otra sesión no reactiva esa pestaña ni le cambia la identidad.
  Se cancelan confirmaciones, avisos de deshacer y cachés registrados.
- No se usa `storage.clear()`: solo los tres prefijos de datos sensibles heredados.
  Las claves de otras aplicaciones y las preferencias inocuas permanecen.
- Contraseñas, códigos MFA, tokens y objetos Blob/File se excluyen además de los
  borradores en memoria. No se añaden payloads a logs, URLs ni telemetría.

## Verificación reproducible

```
cd frontend
export CHROME_BIN="$(node --input-type=module -e "import {chromium} from '@playwright/test';console.log(chromium.executablePath())")"
npm run verify:full
cd ..
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.drafts.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
DRAFT_BROWSER=webkit LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.drafts.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.drafts-company.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
DRAFT_BROWSER=webkit LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.drafts-company.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
```

El arnés usa clúster PostgreSQL desechable de loopback y servidor público real;
no carga `.env` ni modifica PostgreSQL persistente. Las cuatro pruebas cubren
recuperación/cancelación, logout con otra pestaña montada y cambio de usuario,
recarga sin copia en disco, cambio real de empresa y expiración real con nuevo
login. Las pruebas unitarias comprueban además timer, escrituras/descartes tardíos,
respuestas de caché antiguas, limpieza selectiva, credenciales, storage denegado y
cancelación de confirmaciones. No se han relajado contratos de permisos o dinero.

Durante el recorrido se reprodujo que el cierre confirmado del formulario de
cliente no actualizaba su vista; `markForCheck()` tras resolver la confirmación
corrige esa presentación. Un formulario recuperado y sin cambios nuevos es
prístino y no requiere otra confirmación para cerrarse.

## Bloqueo de certificación del navegador (histórico, resuelto)

Corte anterior al cierre. Se conserva como evidencia; ver el cierre abajo.

En las ejecuciones integradas apareció una intermitencia del canal de autenticación:
`DPOP_NONCE_MISMATCH` (401) al renovar entre pestañas, seguido en un ensayo de
`/api/auth/refresh` 429. También hubo pérdida de sesión al cambiar de empresa.
La evidencia diagnóstica conserva únicamente códigos/rutas y stacks de código en
`artifacts/r03/e2e-webkit-diagnostic.log`; la instrumentación temporal se retiró.
No se atribuye una causa definitiva a la autenticación sin investigación propia.
La limpieza no reabre un contexto invalidado para hacer pasar el recorrido.

No se modifican TokenRefreshService, DpopService, authInterceptor, límites de
peticiones, MFA o permisos: el propietario excluyó cambios de autenticación ajenos
a la limpieza. Se mantienen todas las aserciones E2E; estos fallos son FAIL, no
listas vacías ni PASS por reintento. Este bloqueo impide certificar integralmente
R-03 aunque la limpieza y sus pruebas unitarias estén implementadas.

## Límites y continuación

Solo puede limpiarse la entrada actual del historial; entradas personales escritas
por versiones anteriores pueden quedar en el historial del navegador hasta que
se visiten o el usuario borre ese historial. Las entradas nuevas ya no contienen
ese borrador. Si el navegador niega operaciones de almacenamiento/historial, no
se garantiza eliminar copias antiguas; el código nuevo no escribe borradores allí.
El API público ya envía `Cache-Control: no-store` y `Pragma: no-cache` en
`backend/src/app.ts`; no se modifica esa política.

No se promete borrado físico de memoria, swap o copias del sistema operativo.
Una pestaña congelada no ejecuta limpieza hasta reanudarse; al reanudarse se
invalida, y no existe copia persistente de borradores creada por la aplicación.
Sin storage y sin BroadcastChannel, la señal entre pestañas no está disponible;
la pestaña activa sigue validando identidad y vencimiento y el borrador no se
escribe en disco. Esto no protege frente a XSS o acceso al proceso abierto.

Recuperación tras recargar/cierre inesperado queda fuera del contrato. Si se
requiere, evaluar por separado borradores del servidor autorizados y con TTL, o
cifrado cuya clave no sobreviva a la sesión. No se introduce ese sistema aquí.

## Resultado anterior al cierre —2026-11-06 (histórico)

| Comprobación sobre el árbol de trabajo local | Resultado |
| --- | --- |
| Frontend `verify:full`: tipos aplicación y specs, contratos y arquitectura | PASS |
| Suite completa del frontend | **1639 PASS, 0 FAIL** |
| Build de producción | PASS; conserva avisos de compilación/tamaño existentes, incluido stylesheet de Suscripciones |
| PostgreSQL del arnés de navegación | 10/10 PASS en cada ensayo final, clúster efímero; no es PostgreSQL financiero completo |
| Chromium, 4 recorridos reales | **3 PASS, 1 FAIL**: tras cambiar empresa la navegación termina sin la sesión esperada |
| WebKit, 4 recorridos reales | **3 PASS, 1 FAIL**: invalidación al preparar la segunda pestaña antes del logout |
| `git diff --check` en frontend/docs | PASS |
| P0, Financial E2E, backend completo, Admin, otros sistemas operativos | NO EJECUTADO: no se modifican esas reglas/servicios ni se certifican esos entornos |

Evidencia: `artifacts/r03/verify-full.log`, `e2e-chromium.log`, `e2e-webkit.log`,
`chromium.exit` y `webkit.exit` (ambos 1, sin convertir fallos en PASS), más el
inventario `storage-before.txt` / `storage-after.txt`. La suite del frontend incluye
12 pruebas del ciclo privado, 3 de navegación de apertura en RAM y regresiones de
borradores, listas, caché, logout y avisos de deshacer. El transporte conserva la
misma clave y los datos del formulario durante la sesión; no cambia la petición
financiera ni crea una operación.

**IMPLEMENTADO:** eliminación de persistencia sensible nueva, retiro selectivo de
copias heredadas accesibles, aislamiento de sesión, bloqueo de escritores tardíos,
limpieza de caché/confirmaciones/avisos y retiro de formularios privados. El marco
se recrea por generación incluso si cambia la identidad y se activa otra dentro
del mismo turno, evitando que quede montado el formulario anterior.

**NO-GO técnico local para cierre integral de R-03:** los recorridos no son estables
en ambos motores. Siguiente trabajo concreto: investigar las respuestas DPoP y
la pérdida de sesión de los E2E indicados, con autorización para una corrección de
autenticación separada de la limpieza; después repetir los cuatro recorridos sin
alterar sus aserciones. Una pasada aislada anterior de 4/4 no certifica esta
intermitencia. No se ha accedido a producción ni realizado commit/push/tag/deploy.

## Cierre de sesión, pestañas y empresas —2026-11-06

**GO técnico local de R-03; no es GO productivo.** Autorización del propietario para
corregir sesiones entre pestañas y cambio de empresa, solo en el frontend.

### Causa raíz

Traza real de cada respuesta de autenticación (nonce enviado y recibido, logs en
`artifacts/r03-close/diag-*.log`). Los dos fallos eran **un solo defecto de
sincronización del nonce DPoP**, no una exposición de datos. El servidor mantiene un nonce
por sesión y lo rota en cada renovación; el navegador trataba mal esa rotación:

| Fallo | Qué ocurría | Evidencia |
| --- | --- | --- |
| Cambio de empresa | `session.save` guardaba el nonce nuevo sin esperar y `location.assign` cancelaba esa escritura. El documento nuevo renovaba con el nonce anterior, recibía 401 y lo trataba como sesión terminada. | switch `6_zEqU`; refresh `sent=pOF-mO` → 401 `DPOP_NONCE_MISMATCH` |
| Segunda pestaña | Cada `DPOP_NONCE_MISMATCH` disparaba una renovación, que rotaba el nonce de la otra pestaña, que renovaba a su vez: unas 25 renovaciones hasta el 429. En WebKit arruinaba los recorridos siguientes. | `tab1`/`tab2` alternando refresh hasta 429 |

La expectativa de los E2E era correcta y no se modificó. Además, un 401 por nonce cerraba la
sesión y, por el marcador, invalidaba todas las pestañas: de ahí la «invalidación» observada.

### Defectos adicionales hallados y corregidos

- **Privacidad (real):** si otra identidad entraba en otra pestaña, el formulario abierto con
  su borrador seguía visible en la anterior hasta la siguiente renovación.
- Una pestaña invalidada podía volver sola con la identidad de otra al llegarle una renovación tardía.
- Una respuesta tardía podía devolver el nonce anterior, resucitar en IndexedDB la clave borrada
  al cerrar sesión o sustituir la clave de un acceso posterior en otra pestaña.

### Corrección

Sin cambios de backend, contratos, límites, MFA ni validación del nonce:

- `DpopService`: escrituras en orden, y actualización atómica del nonce solo sobre la clave
  propia si sigue guardada; `reloadKey` lee la vigente antes de renovar.
- `TokenRefreshService`: tras un `DPOP_NONCE_MISMATCH`, un único reintento con el nonce que
  devuelve el servidor. Esa respuesta no consume el refresh token ni borra la cookie. Un segundo
  rechazo termina la sesión. El nonce rotado se guarda antes de anunciar la sesión.
- `authInterceptor`: un nonce desactualizado se corrige firmando de nuevo una vez, sin renovar.
  El servidor rechaza la prueba antes de ejecutar el controlador, así que reenviar una escritura
  no la duplica. Se ignora el nonce de respuestas de un token ya rotado.
- `AccountMenuComponent`: espera a guardar el nonce antes de cargar el documento de la otra empresa.
- `SensitiveBrowserStateService`: anuncia la identidad nueva por el canal; `SessionService.save`
  rechaza otra sesión en una pestaña invalidada. Entrar tras cerrar sesión en el mismo documento sigue funcionando.

### Resultados (árbol definitivo)

| Comprobación | RED antes de corregir | GREEN |
| --- | --- | --- |
| Pruebas unitarias nuevas (core y menú) | 14 FAIL + 1 de reactivación | 100/100 focal |
| `verify:full`: tipos, contratos, arquitectura, suite y build | — | PASS, **1657/1657** |
| Recorridos de sesión, Chromium | 4 FAIL de 9 | **9/9** |
| Recorridos de sesión, WebKit | 9 FAIL de 9 (cascada del 429) | **9/9** |
| Repetición por la intermitencia, `drafts` 8 recorridos | — | 3 pasadas por navegador, 8/8 cada una |
| Renovaciones al abrir otra pestaña | hasta el 429 | **exactamente 1** |
| Préstamos UI, Chromium y WebKit | — | 39/39 cada uno |
| Cuentas UI, Chromium | — | 3/3 |
| Passkeys/MFA en Chromium, con 305 s reales de expiración | — | 4/4 (copia temporal de la configuración sin `channel: chrome`, restaurada) |

Recorridos nuevos: otra pestaña sin cadena de renovaciones y con el borrador de la misma sesión
conservado; respuesta tardía tras logout; reautenticación con otra identidad; expiración detectada en otra
pestaña; cambio de empresa con formulario abierto en otra. Los 4 originales conservan sus aserciones.

`e2e/access.e2e.ts` («accesos rápidos») ya fallaba por la decisión anterior de R-03: dependía de
recientes en disco tras un `page.goto`. Conserva su expectativa y ahora abre la ficha en ese documento.
`tabs-company` tiene configuración propia por añadir una empresa y agotar la cuota compartida de autenticación.

**NO EJECUTADO:** PostgreSQL completo, P0, Financial E2E, backend y Admin (sin cambios en
ellos); Cuentas en WebKit; Safari, Edge y Chrome instalados; Windows, móviles físicos y lectores de pantalla.

### Riesgos residuales

- Dos accesos casi simultáneos con identidades distintas se invalidan entre sí; se resuelve al recargar.
- Una pestaña invalidada conserva en memoria su token de acceso hasta recargar o expirar; no muestra
  datos ni tiene marco montado, y el servidor sigue siendo la autoridad.
- Sin BroadcastChannel no hay aviso inmediato de otra identidad; se invalida en la primera renovación.
- Sigue activo el límite de 20 renovaciones cada 15 minutos por dirección: muchas recargas seguidas
  devuelven 429, sin perder la sesión. No se cambió.
