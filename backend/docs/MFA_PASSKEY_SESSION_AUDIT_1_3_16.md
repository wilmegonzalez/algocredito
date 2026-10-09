# MFA / PASSKEY / SESSION AUDIT — AlgoCrédito 1.3.16

Fecha: 2026-10-05 (America/Santo_Domingo). Alcance exclusivamente local,
con PostgreSQL desechable y datos sintéticos. Schema146 →146; sin migración.
No commit, push, tag ni deploy. La inspección inicial encontró el checkout
limpio; los cambios de esta tarea quedan sin commit.

## 1. TOTP logout bug

**Reproducción:** usuario autenticado → perfil/segundo factor → enrollment →
código incorrecto. `POST /api/auth/mfa/enrollment/confirm` devuelve HTTP401,
`MFA_VALIDATION_FAILED`. El backend registra el fallo y conserva la sesión.
El interceptor interpretaba ese rechazo como sesión caducada: refresh y
segundo envío del mismo código; después borraba sesión/clave y redirigía.

**Causa raíz:** clasificación incompleta de 401 por operación/código. No era
una revocación causada por `confirmEnrollment` ni un TTL de TOTP.

**Corrección:** reconocer rechazos de factores MFA y registration/verify por
URL de la solicitud y código estable; no refrescar ni repetirlos. El 401 de
sesión inválida conserva su flujo de renovación/terminación. El mensaje de
enrollment es «Código incorrecto. Inténtalo nuevamente.».

**RED:** pruebas del interceptor y Chromium/API/PG con dos confirmaciones
para un intento. **GREEN:** prueba real con un401, una confirmación, cero
refresh provocados por ese error, cookie HttpOnly intacta, perfil abierto y
segundo código correcto aceptado. Se comparan cookies solo en memoria; no
se imprimen sus valores, tokens ni claves TOTP.

Evidencia de persistencia: el fallo incrementa `mfa_failed_attempts`, conserva
`auth_sessions.revoked_at=NULL` y no emite Set-Cookie de eliminación. El
éxito activa MFA y genera los recovery codes existentes. Los fallos genuinos
repetidos siguen bloqueando el factor, sin revocar la sesión principal.

## 2. Session timeout

| Componente | TTL / fuente | Uso y expiración |
| --- | --- | --- |
| Access token | `ACCESS_TOKEN_EXPIRES_IN`, default5min, limitado por la sesión | Renovar; su caducidad por sí sola no invalida el refresh |
| Sesión principal | Política vigente usuario/empresa/horario, default preferido240min; acotada por `JWT_EXPIRES_IN` default8h y horario | Backend rechaza al caducar/revocarse; no sesión infinita |
| Refresh TTL | `auth_sessions.refresh_expires_at` y token; `REFRESH_COOKIE_MAX_AGE_MS` default8h acota cookie | La rotación no prolonga la expiración absoluta existente |
| Inactivity TTL | No existe timeout independiente de inactividad en este diseño | No se añade uno nuevo |
| Absolute TTL | `auth_sessions.expires_at`, calculado por la política anterior | Un refresh no reinicia el plazo |
| Recent-auth | `PASSKEY_RECENT_AUTH_SECONDS=300` | Pedir confirmación; sesión principal permanece |
| Step-up | Password+TOTP inmediato; strong-auth persistido300s para gestión passkeys; ceremony/ticket WebAuthn300s | Repetir confirmación/ceremony, no logout |
| WebAuthn challenge | `PASSKEY_CHALLENGE_TTL_SECONDS=300`, un uso; timeout navegador60s | Reiniciar ceremony; no revocación principal |
| TOTP enrollment autenticado | No TTL independiente: flag y secreto cifrado pendientes hasta confirmar/reiniciar/reset | Estado inexistente devuelve409 `MFA_ENROLLMENT_NOT_STARTED`; no logout |
| Preauth TOTP, incluyendo enrollment antes del login | `MFA_PREAUTH_EXPIRES_IN_SECONDS`, default300s | Reiniciar login/configuración; todavía no hay sesión principal emitida |

**Causa del logout prematuro:** los rechazos de factores y errores transitorios
se trataban como invalidación de sesión. Además, el bootstrap de la SPA
borraba la clave DPoP ante cualquier fallo de refresh, incluso429/503.

**Corrección:** separar errores terminales401 de rechazos de factores y de
fallos transitorios. El bootstrap conserva la clave ante429/503/red y muestra
un mensaje; sin refresh válido tampoco concede una sesión nueva. Sesión
realmente expirada sigue cerrándose. No se cambian TTLs, cookies, rotación,
revocación ni política de horarios.

Pruebas de expiración usan relojes controlados solo en unit y estado efímero
solo en fixtures PG. El navegador incluye además una espera real305s. El
polling existente de notificaciones cada30s puede renovar cerca del vencimiento;
recargar luego la SPA es otra renovación legítima. Se miden ambas fases por
separado, sin confundir dos rotaciones sucesivas con concurrencia o tormenta.

## 3. Retry / refresh behavior

**¿Existía request storm?** Reproducción concreta: doble envío TOTP por un
401 mal clasificado. No se demostró una tormenta ilimitada.

**¿Existía refresh loop?** No bucle infinito; sí un segundo refresh innecesario
cuando fallaba con401 la renovación proactiva. Se añadió RED/GREEN para que
ese error termine tras una sola petición y redirija correctamente.

**¿Existían múltiples refresh simultáneos?** No se demostró: ya había Promise
single-flight en pestaña, Web Locks y BroadcastChannel entre pestañas. Se
conservan. Cinco renovaciones simultáneas comparten una petición en unit.

Otra reproducción: Web Locks devolvía el token local aparentemente vigente
aunque el servidor acababa de rechazarlo. Ahora la renovación reactiva pasa
la identidad del token rechazado en memoria: reutiliza un reemplazo ya recibido,
pero no el token rechazado. No se imprime ni persiste ese dato.

Refresh429/5xx/red conserva sesión/clave; solo401 terminal la invalida. Si la
petición reintentada termina403/429/503, no se borra una sesión válida. Se
conserva un solo reintento HTTP para una sesión recuperable. Los errores de
refresh retienen status, cuerpo y Retry-After, en vez de un Error genérico.

## 4. Rate limiting

**Endpoint que producía429 reproducible:** login quedaba bloqueado después
de agotar solicitudes de MFA/passkeys/refresh en el mismo bucket. Esto
reproduce el mecanismo local; no atribuye un requestId de producción que
no fue facilitado ni consultado.

| Limiter | Key actual | Window | Max | Storage / consumo |
| --- | --- | --- | --- | --- |
| Authentication | Método + patrón estático de ruta + userId verificado cuando requireAuth ya pasó; en anónimos, IP resuelta | default900000ms | default20 | Map acotado del proceso; cuenta solicitudes, no solo fallos |
| API general | IP | default60000ms | default300 | Map del proceso; no modificado |
| Fallos MFA | Membership persistida; `mfa_failed_attempts` / `mfa_locked_until` | Backoff desde60s, hasta3600s | default5 antes del primer bloqueo | PostgreSQL; sigue compartiendo protección real del segundo factor |

Antes, el limiter Authentication era únicamente `authentication:IP` para
todas las operaciones. Ahora password login, preauth, enrollment, passkey
options/verify, reauth y refresh no comparten cuota entre rutas distintas.
Las rutas MFA autenticadas validan identidad antes de calcular la key. No se
acepta userId, rol, username o clave arbitraria enviados por el navegador para
cambiarla. IDs dinámicos y query strings no cambian el patrón de ruta.

**Retry-After:** el limiter HTTP emite segundos restantes en429; CORS ahora
expone ese header y la UX puede mostrarlos. El bloqueo de dominio MFA conserva
su contrato `details.retryAfterSeconds`, sin inventar otro TTL ni eliminarlo.
La ventana vencida vuelve a aceptar solicitudes en el test del reloj.

**¿TOTP contaminaba login limiter?** Sí, antes; ahora no.
**¿WebAuthn contaminaba login limiter?** Sus solicitudes sí; ahora no. Cancelar
el navegador no envía una verificación de password ni una assertion fallida.
**¿Session expiration contaminaba limiter?** Refresh compartía quota; ahora
su ruta queda separada. No hay reintento automático ilimitado.
**¿Proxy/IP estaba mal identificado?** No se obtuvo evidencia de IP incorrecta
en producción. Se verificó la topología canónica Nginx→127.0.0.1, con
`TRUST_PROXY=true`. Se restringe confianza Express a loopback, conservando
`false` cuando está deshabilitada; tests HTTP comprueban IPs distintas y que
un prefijo XFF falsificado no sustituye al cliente inmediato no confiable.
[Modelo oficial de Express](https://expressjs.com/en/guide/behind-proxies/).

No se suben límites: se retiró el override100 del harness anterior para probar
con20. Anónimos tras una NAT siguen compartiendo cuota de la misma operación,
y los Map siguen siendo por proceso; no se ha implementado un storage
centralizado ni se certifica una topología multiinstancia distinta.

## 5. YubiKey / FIDO2

| Opción | Valor real |
| --- | --- |
| authenticatorAttachment | No especificado: no fuerza platform ni cross-platform |
| residentKey | required |
| userVerification | required; también verificado server-side |
| attestation | none |
| Transports | Los reportados se persisten y reutilizan; no autorización por transport |
| Algoritmos | ES256 y RS256 |
| Timeout documento/navegador |60s; challenge backend300s |

**Cross-platform permitido:** PASS con virtual CTAP2.1 USB, API y PG reales.
**Platform permitido:** PASS con virtual CTAP2.1 internal.
**Device-bound permitido:** PASS criptográfico/PG y USB virtual.
**Synced permitido:** PASS criptográfico/PG con BE/BS y contador compatibles;
no certifica un proveedor de sincronización real.

**FIDO2 PIN requerido:** YubiKey5 NFC usa PIN FIDO2 para cumplir UV en este
flujo. El usuario confirmó YubiKey5 NFC, Safari y PIN configurado. No se
atribuye el fallo a falta de PIN. Firmware, versión Safari y transporte físico
no están verificados. [Documentación Yubico sobre UV/PIN y discoverable
credentials](https://docs.yubico.com/hardware/yubikey/yk-tech-manual/yk5-apps-fido.html).

**Prueba física ejecutada:** NO. No hay acceso operativo a la llave; controlar
Safari devolvió «Computer Use permissions are not granted». No existe RED
que demuestre una restricción artificial en options; no se inventó una
corrección de backend para ese supuesto. Se agregó ayuda general del selector
FIDO2/PIN, sin traducir un NotAllowedError genérico como diagnóstico de PIN.

**Resultado:** YUBIKEY REAL-DEVICE VALIDATION PENDING.

## 6. Autofill

**Campos anteriores:** current-password y one-time-code ya existían, pero
faltaba el username real como contexto del formulario, y no había IDs/for
explícitos. OTP se llamaba `identity-totp`.

**Causa:** defecto de contexto/semántica HTML comprobado mediante DOM. La
heurística concreta del gestor usado en Safari no fue reproducida; no se
presenta esa hipótesis como diagnóstico confirmado del navegador.

**Nueva semántica:** usuario real visible, readonly, name/id inequívoco,
`autocomplete=username`; contraseña `type=password`, `autocomplete=current-password`
y label/for; TOTP `type=text`, `name=totpCode`, `autocomplete=one-time-code`,
`inputmode=numeric`, ID/for propios. Sin campos falsos ni autocomplete=off.
[Semántica AutoFill de Apple](https://developer.apple.com/documentation/security/enabling-password-autofill-on-an-html-input-element).

**RED/GREEN:** test de DOM falla sin contexto username; pasa con el contrato
nuevo. E2E real comprueba username correcto/readonly, OTP inicialmente vacío,
password+OTP aceptados y submit completo. Estos valores se introducen mediante
el runner, no mediante un gestor de contraseñas real.

**Resultado manual:** BLOQUEADO por permisos de control de Safari; no probado
con AutoFill/gestor real. Requiere validación de la observación original antes
de certificar el cierre integral. No se declara PASS manual por inspección HTML.

## 7. Seguridad preservada

UV required: SÍ. Resident key required: SÍ. Origin/RP configurados y validación
server-side: SÍ. Challenge single-use/expiration y ownership: SÍ. Firma real,
BE/BS, contador y máximo4 atómico: SÍ. CSRF/origins confiables: SÍ. DPoP,
refresh rotation, detección de replay y revocación: SÍ. Rate limits y lock MFA:
SÍ. No se cambian sesiones a duración infinita, challenge TTL, Origin, RP,
CSRF ni permisos financieros.

Harness y controles son exclusivamente test: requieren APP_PASSKEY_E2E=1,
localhost y base algocredito_test desechable; no están en la aplicación ni
rutas de producción. No se persisten traces/HAR/storageState con tokens.

## 8. Tests

Resultados ejecutados; los pendientes físicos/manuales se identifican por separado.

| Validación | Resultado |
| --- | --- |
| Auth/TOTP/session/passkeys/rate + autorización dirigida | PASS33/33 |
| Backend completo | PASS960;0 FAIL;159 skips justificados |
| Frontend completo | PASS1158/1158;0 FAIL |
| PostgreSQL completo | PASS524/524,0 FAIL/0 SKIP;100 archivos |
| Chromium real / API / PG | PASS4/4; enrollment, espera305s y USB/internal virtuales |
| Backend/frontend typecheck y spec | PASS |
| Builds producción backend/frontend | PASS |
| Migration integrity / upgrade145→146 repetido | PASS; schema financiero existente intacto |
| P0-1 | PASS21/21,0 SKIP |
| P0-2 | PASS149/149,0 SKIP |
| P0-3 | PASS200/200,0 SKIP |
| P0-4 Financial E2E | PASS31/31,0 SKIP |
| Shell syntax harness | PASS |
| git diff --check | PASS tras cambios y documentación |
| Safari real / password manager | BLOQUEADO: permisos de Computer Use ausentes |
| YubiKey5 NFC física | BLOQUEADO: dispositivo no disponible para interacción |

Skips backend:158 raíces PG se ejecutan por separado con RUN_POSTGRES_TESTS=1;
1 prueba de Dart requiere proyecto móvil que no está en este checkout. No se
convierten fallos PG en skips. El fallo horario semanal registrado previamente
no apareció en las ejecuciones completas de esta tarea; no se cambió su test.

Comandos reproducibles, con dependencias locales y baseline146 vigente:

```sh
(cd backend && npm run test:build && npm run build)
bash deployment/tests/postgres-complete.test.sh
(cd frontend && npm run typecheck && npm run typecheck:spec)
(cd frontend && npm test -- --watch=false --browsers=ChromeHeadless)
(cd frontend && npm run build -- --configuration production)
bash deployment/tests/passkeys-browser.test.sh
bash deployment/tests/upgrade-145-146.test.sh
git diff --check
```

Cambios mínimos:

| Archivo | Cambio / razón |
| --- | --- |
| backend/src/app.ts | Confianza proxy loopback y exposición Retry-After |
| backend/src/core/security/http-security.middleware.ts | Key opcional sin cambiar los límites ni el default de otros consumidores |
| backend/src/modules/auth/auth-flow.service.ts | Quota por operación e identidad confiable |
| backend/src/modules/mfa/mfa.routes.ts | Identidad validada antes de quota autenticada |
| backend/src/modules/mfa/mfa.service.ts | Solo texto de enrollment incorrecto; helper de reauth financiera intacto |
| frontend/src/app/core/auth.interceptor.ts | Clasificar factores/refresh y terminar solo sesión inválida |
| frontend/src/app/core/token-refresh.service.ts | Status/headers; conservar estado transitorio; renovar token rechazado |
| frontend/src/app/app.config.ts | No borrar clave por429/503 al restaurar; error visible |
| frontend/src/app/shared/utils/ui-error.ts | Segundos de Retry-After |
| frontend/src/app/features/auth/components/identity-confirmation.component.ts | Contexto username e identidad explícita de campos |
| frontend/src/app/features/profile/components/profile-passkeys-card.component.ts y .html | Username real y ayuda FIDO2 general |
| backend/test/auth-rate-limit.test.ts | Quotas aisladas, ventana y proxy HTTP real |
| backend/test/postgres-auth-lifecycle.test.ts | Sesión/cookies, enrollment, challenges y brute force real |
| backend/test/passkeys-browser-harness.ts | Controles solo para fixtures efímeros |
| deployment/tests/passkeys-browser.test.sh | Default20 y selección de casos; misma limpieza aislada |
| frontend/e2e/passkeys/auth-lifecycle.e2e.ts y platform-authenticator.e2e.ts | Enrollment, espera305s y platform real con autenticador virtual |
| frontend/e2e/passkeys/passkeys.e2e.ts | Selectores OTP adaptados, assertions existentes conservadas |
| Specs interceptor, refresh, bootstrap, identity, profile y ui-error | RED/GREEN y mock de sesión con username; no expectativas financieras cambiadas |
| Contexto y este informe | Contrato, invariantes y evidencia actual |

## 9. Financial Core

**Estado: PROTECTED. Modificado semánticamente: NO.** No cambian motores,
queries, DTOs, datos ni reglas Loans/Payments/Cash/Accounting/Financial
Reporting. No se editan suites P0 ni migraciones/baseline. El único archivo
marcado SHARED_DEPENDENCY_REVIEW que cambió es mfa.service: una cadena del
rechazo de enrollment, sin modificar `reauthenticateForSensitiveAction`.
Las cuatro regresiones financieras y el upgrade con comparación de schema
financiero pasan. Esto no significa READY FOR PRODUCTION.

## 10. Hallazgos restantes

**P0:**0 demostrado abierto en los controles ejecutados.
**P1 / aceptación pendiente:** falta validar AutoFill real en Safari para cerrar
la observación manual original. No se confunde el DOM corregido con esa prueba.
**P2:** limiters en memoria por proceso/NAT por operación anónima; prueba
hardware y proveedores de sincronización fuera del alcance disponible.
Continúan las deudas preexistentes ajenas a esta tarea; no se corrigieron.

## VEREDICTO

**BLOCKED** para la certificación integral solicitada: AutoFill real en Safari
no pudo ejecutarse. Las correcciones locales y sus regresiones están separadas
de esa evidencia pendiente. Además: **YUBIKEY REAL-DEVICE VALIDATION PENDING**.
