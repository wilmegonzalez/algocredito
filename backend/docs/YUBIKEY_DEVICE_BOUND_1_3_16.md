# DEVICE-BOUND PASSKEY / YUBIKEY FIX — AlgoCrédito 1.3.16

Fecha: 2026-10-06. **Diagnóstico pendiente de reproducción física. No hay fix funcional aplicado.**

## Estado previo

- Synced registration: PASS comunicado por el usuario; no reejecutado físicamente en esta tarea.
- Synced login: PASS comunicado por el usuario; no reejecutado físicamente en esta tarea.
- YubiKey registration: FAIL reproducido por el usuario; foto del diálogo
  «Set Up Security Key» y logs aportados. No observado directamente por el agente.

## Entorno

| Elemento | Evidencia |
| --- | --- |
| macOS | 27.0.1, build 26A434; lectura local de versión |
| Safari | 27.0.1; lectura local de versión instalada, no sesión de navegador observada |
| Chrome | 154.0.8037.98 instalado; comparación física no ejecutada |
| URL | `http://localhost:4200/perfil`, confirmada por el usuario |
| Origin | `http://localhost:4200` corresponde a esa URL; falta captura de la llamada real |
| YubiKey | C NFC según la última prueba informada; antes indicó5 NFC. No se infiere la variante exacta ni firmware |
| PIN | FIDO2 configurado, confirmado por el usuario; no se solicita ni registra su valor |
| Transport | Pendiente de observación física; el nombre NFC del modelo no demuestra el transporte usado |

La herramienta devolvió dos veces `Computer Use permissions are not granted`.
El usuario eligió preparar una captura manual en Safari. No se elude el bloqueo
mediante automatización alternativa del sistema operativo.

## Creation Options reales

**La captura real del usuario sigue pendiente.** La siguiente tabla describe
código vigente y una ejecución de las bibliotecas instaladas con fixtures
sintéticos. No es metadata de su cuenta ni evidencia de CTAP físico.

| Campo | Código / fixture ejecutado |
| --- | --- |
| RP ID | `localhost` para Origin localhost; derivado del hostname de configuración confiable |
| Origin | Allowlist de backend; no derivada de headers del cliente |
| Algorithms | En orden: ES256 `-7`, RS256 `-257` |
| residentKey | `required`; la biblioteca añade `requireResidentKey: true` |
| userVerification | `required` |
| authenticatorAttachment | OMITIDO |
| attestation | `none` |
| user.id | UUID global codificado en 16 bytes; estable, no username/email |
| challenge | 32 bytes en fixtures ejecutados |
| excludeCredentials | Credenciales activas guardadas del usuario; IDs base64url |
| transports | Metadata guardada de la respuesta de registro; no hay defaults USB/NFC añadidos por el servicio |
| hints | Biblioteca devuelve `[]` sin preferredAuthenticatorType |
| extensions | Biblioteca añade `credProps: true`; servicio no añade otras |
| timeout | 60000 ms; timeout físico observado pendiente |

Fuentes locales: `passkeys.config.ts`, `passkeys.service.ts`,
`passkeys-api.service.ts`; server14.0.3 y browser14.0.0 instalados.
La [documentación oficial](https://simplewebauthn.dev/docs/packages/server)
describe transports de exclusiones como metadata opcional guardada del
autenticador. No autoriza fabricarla ni demuestra que sea correcta en esta cuenta.

## Backend vs browser options

Ejecutada la generación real de SimpleWebAuthn y su `startRegistration`, con
JSON serialization y captura del argumento final de `navigator.credentials.create`
en un entorno Node aislado. Cuatro fixtures: lista vacía, internal/hybrid,
usb/nfc y transports omitidos. **PASS de transformación solamente.**

- IDs/challenge: base64url → ArrayBuffer, contenido preservado.
- Algoritmos, selección, exclusiones y transports: preservados.
- No attachment impuesto ni doble decoding observado en esos fixtures.
- No navegador físico, USB, PIN, CTAP ni credencial creada por estas pruebas.

## Punto exacto del fallo

La foto aportada muestra Safari esperando la llave para `localhost`; el usuario
informa touch sin solicitud de PIN. Sus logs muestran `step-up/options`200,
`step-up/verify`200 y `registration/options`200; no incluyen
`registration/verify`. La confirmación de identidad sí terminó.
Frontera aparente: llamada pendiente a `navigator.credentials.create`, antes
de procesamiento frontend y backend verification.
**No se distingue aún touch, selección CTAP o negociación UV.**
La consola/Network reales y sus tiempos siguen pendientes; no se atribuye el
fallo a backend verification ni se modifica ese código.

## Pruebas A/B

Ninguna prueba A/B física ejecutada. No se cambiaron exclusiones, transports,
hints, extensiones ni flags de seguridad en código de producto. No se declara
Safari/Chrome PASS. La captura ofrece ahora una prueba manual de una sola
ceremonia, armada explícitamente por `omitTransportsOnce()`: omite únicamente
transports de descriptores, conservando todos los IDs de exclusión. Vuelve
automáticamente a CURRENT para la ceremonia siguiente. Es diagnóstico local,
no una corrección aplicada al servicio.

Después del RED observado, la bisectriz será: options actuales → quitar
exclusiones solo como diagnóstico → quitar transports conservando IDs →
extensiones mínimas → hints, si aparecen realmente. Cada intento necesita
ceremonia nueva. No reutilizar challenge ni dejar exclusions vacías en producto.

## Causa raíz

**NO AISLADA.** El fallo físico informado continúa abierto. Que el schema acepte
transports adicionales `cable`/`smart-card`, o que la biblioteca añada credProps,
no demuestra que alguna de esas propiedades esté causando este fallo. Falta
observar las exclusiones de la cuenta real y la ceremonia física.

Existe un antecedente primario de WebKit: el
[revert de comprobación por lotes de excludeCredentials](https://chromium.googlesource.com/external/github.com/WebKit/webkit.git/+/refs/heads/safari-7619.2.8.10-branch)
identifica «Unable to enter PIN for Yubikey» en2024. Motiva investigar
exclusiones; **no demuestra** que Safari instalado en este equipo tenga esa
regresión ni que corresponda al mismo defecto. No se atribuye esa causa sin A/B.

## Corrección

Ninguna corrección funcional, migración o cambio de seguridad aplicado.

| Archivo nuevo/modificado en esta tarea | Cambio | Razón |
| --- | --- | --- |
| `frontend/e2e/passkeys/yubikey-capture.manual.js` | Captura local y A/B explícito de una sola ceremonia | Observar dos fronteras y probar transports sin quitar IDs ni debilitar UV/rk |
| `frontend/e2e/passkeys/yubikey-capture.manual.test.mjs` | 9 tests del observador | Forwarding intacto por defecto, redacción, limpieza, A/B de una sola llamada y política estricta |
| Este documento | Informe y procedimiento manual | Mantener hechos comprobados separados de pendientes físicos |
| `docs/PROJECT_STATE.md` | Registra bloqueo y captura manual disponible | Estado vigente del defecto observado |

La captura no está importada por Angular ni forma parte del runtime. No genera
ceremonias alternativas, no verifica firmas y no agrega endpoints.

## YubiKey registration física

Security key detectada: pendiente de observación.
PIN solicitado: NO según reproducción del usuario; pendiente de repetición.
Touch: realizado según usuario; efecto no instrumentado.
Credential creada/persistida, UV, BE, BS: NO DEMOSTRADOS.

## YubiKey login físico

PIN, touch, UV, login, ausencia de password/TOTP: **BLOQUEADO** por registro
físico pendiente. No inferir resultados a partir de autenticadores virtuales.

## Synced regression

Registration/login reales: no reejecutados en esta tarea. El PASS informado se
preserva como estado de entrada; código de synced y verificación intactos.

## Multiple credentials

Synced + YubiKey coexistence: pendiente de registro físico. El fixture de
transports internal/hybrid no constituye esta prueba de coexistencia.

## Delete / re-register

Pendiente. No se elimina ninguna credencial real. Revocación actual conserva
historia e invalida sesiones; no se modifica ese contrato.

## Tests

| Validación ejecutada ahora | Resultado |
| --- | --- |
| Captura manual: forwarding, redacción, fetch/XHR, errores, restauración, localhost, transports, A/B de una sola llamada y política estricta | PASS9;0 FAIL/0 SKIP |
| Bibliotecas instaladas: generación/serialización/transformación | PASS4 fixtures; no prueba física |
| Passkeys unit: RP/origin y crypto real ES256/RS256/UV | PASS3;0 FAIL/0 SKIP |
| Sintaxis de captura y tests | PASS |
| git diff --check | PASS |

Authentication completo, backend completo, frontend completo, PostgreSQL,
P0-1/P0-2/P0-3/P0-4, typechecks/builds y migration integrity:
**SKIP JUSTIFICADO en esta etapa**, porque no hay fix funcional ni cambio de
producción; deben ejecutarse después de aislar y aplicar la corrección.
Evidencia previa está en PROJECT_STATE; no se presenta como nueva ejecución.
Schema146 y Financial Core PROTECTED permanecen sin cambio semántico.

## Hallazgos restantes

- P0 nuevos demostrados: ninguno en esta inspección acotada.
- P1 abierto: registration física YubiKey en Safari, causa todavía no aislada.
- P2 nuevos: ninguno; no se trabaja deuda ajena.
- Dependencia: captura manual real y participación del usuario para PIN/touch.

## VEREDICTO

**DEVICE-BOUND PASSKEY / YUBIKEY BLOCKED**

Fase pendiente: reproducción instrumentada de la llamada al autenticador físico.
Bloqueo ambiental concreto: Safari inaccesible para Computer Use. Causa técnica
del fallo de registro todavía no determinada; no se inventa un diagnóstico.
Sin commit, push, tag ni deploy.

## Captura manual en Safari

1. Abre `http://localhost:4200/perfil` en Safari, con tu sesión existente.
2. Abre la consola de desarrollo. Copia y ejecuta TODO
   `frontend/e2e/passkeys/yubikey-capture.manual.js`. Debe aparecer
   `CAPTURE_INSTALLED`. No contiene credenciales; por defecto no cambia options.
3. Usa el flujo habitual **Agregar passkey** y elige tu llave. Introduce el
   PIN únicamente en el diálogo del sistema si aparece; toca la llave tú mismo.
4. Si queda esperando, espera hasta que termine o cancela una vez. Anota si
   hubo PIN y si la conexión fue USB o un lector NFC real. No borres tus passkeys.
5. En la consola ejecuta:

   ```js
   console.log(window.__algoYubiCapture.report())
   ```

   Comparte únicamente ese JSON: incluye metadata, estados HTTP y tiempos;
   no challenge/credential IDs completos, usernames, contraseñas, OTP, PIN,
   headers, cookies, tokens ni assertions. No compartas un HAR o la consola
   completa, pues podrían contener información fuera de esta captura.
6. Para la prueba B, después de guardar el reporte A y terminar/cancelar la
   ceremonia actual, ejecuta:

   ```js
   window.__algoYubiCapture.omitTransportsOnce()
   ```

   Vuelve a pulsar **Crear passkey** mediante la UI habitual: se solicitan
   options nuevas y no se reutiliza el challenge. Selecciona la misma llave.
   Comparte otro `report()` y anota si ahora solicita PIN y completa registro.
   Esta prueba conserva TODOS los IDs de exclusión; solo retira sus hints de
   transporte por una llamada. UV/residentKey required, attestation none,
   verificación y persistencia siguen intactas. Si termina correctamente,
   el backend registra esa credencial mediante el flujo normal. No eliminar
   credenciales para forzar esta prueba ni enviar PIN al reporte.
7. Al terminar ejecuta:

   ```js
   window.__algoYubiCapture.stop()
   ```

   Recargar la página también elimina la instrumentación. La captura se limita
   a100 registros en memoria; no se guarda en storage ni se envía a servicios.

Si la instrumentación cambia el síntoma, anótalo y repite sin ella después de
recargar. No atribuir una causa basándose solo en un comportamiento modificado
por instrumentación. Una respuesta browser con UV/BE/BS reporta flags del
autenticador, **no** sustituye verificación criptográfica backend.
