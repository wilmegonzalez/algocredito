# Registro de tarjeta: finalización 3DS — 2026-11-17

## Causa demostrada

`AlgoBackPaymentApiService.readThreeDsStatus` no admitía `procesando`. La respuesta
real `success:true,data:{estado:"procesando"}` producía `RESPONSE_INVALID`.
El catch de `schedulePoll` llamaba a `fail(error,true)`: mensaje genérico,
`cleanupTransportOnly`, cancelación del polling y desmontaje del iframe. Esto
explica que AlgoBack pudiera completar el registro mientras la UI ya anunciaba
error; no demuestra un defecto de `/pagos-3ds/term` ni de las cabeceras del banco.

Además, el vencimiento de la autorización sin aprobación se presentaba como
verificación expirada aun cuando existía un SID en procesamiento. El éxito
confirmado conservaba una pantalla con «Listo» en lugar del cierre automático
solicitado para el recorrido 3DS.

## Corrección mínima

- Se admite únicamente el estado adicional observado `procesando`, no estados
  desconocidos. No equivale a aprobación o rechazo.
- Con autorización vigente se conservan SID, nodo/URL del iframe y polling cada
  2.5 s. Los fallos transitorios de GET (red, timeout, proveedor no disponible)
  vuelven a consultar dentro de la vigencia original; no repiten POST.
- Al vencer la autorización, se detienen transporte e iframe y queda un resultado
  pendiente/indeterminado, sin afirmar que la tarjeta esté verificada. Se conserva
  el SID solo en memoria mientras permanece abierto el diálogo.
- «Consultar métodos de pago» reutiliza una autorización `elegir_tarjeta` nueva,
  verifica el estado por GET y, tras aprobación, la lista autorizada. Doble clic
  comparte la operación. Un 401/403 de AlgoCrédito conserva el tratamiento de
  autenticación/autorización y no permite renovar esa capacidad.
- Solo `aprobada` con ID válido y ese método activo en la lista autorizada permite
  completar. Una tarjeta persistida por sí sola no anticipa éxito. Se conservan
  las lecturas limitadas de sincronización y la selección predeterminada existente
  como máximo una vez; su resultado incierto se consulta, no se repite.
- Tras confirmar el registro 3DS, se usa `close()` existente, se actualizan resumen,
  aviso accesible y tarjeta enmascarada, y se emite `billingChanged`. La lista
  se puede abrir sin recargar. «Elegir plan» se conserva para los casos elegibles.
  El recorrido sin Challenge conserva su confirmación existente.
- Cierre/destrucción invalidan resultados tardíos y limpian datos sensibles.
  No se almacena SID, PAN, CVC o token en persistencia del navegador.

## Archivos funcionales y de pruebas

| Archivo | Cambio |
| --- | --- |
| `frontend/src/app/features/subscription/data-access/algoback-payment-api.service.ts` | Reconocer `procesando` conservando allowlist estricta |
| `frontend/src/app/features/subscription/components/algoback-payment-methods.component.ts` | Polling, pendiente sin confirmación y cierre tras lista autorizada |
| `frontend/src/app/features/subscription/components/algoback-payment-methods.component.html` | Estado procesando, pendiente preciso y confirmación fuera del modal |
| `frontend/src/app/features/subscription/data-access/algoback-payment-api.service.spec.ts` | JSON real y rechazo de estados desconocidos |
| `frontend/src/app/features/subscription/components/algoback-payment-methods.component.spec.ts` | Continuidad, espera, recuperación, cierre, red y 401/403 |
| `backend/test/fixtures/billing-e2e-server.ts` | Procesamiento tardío, persistencia previa y TTL sintético de sesión de alta |
| `frontend/e2e/billing/billing-updated.e2e.ts` | Escenarios reales de espera y ajuste de expectativas al cierre autorizado |

## Evidencia RED/GREEN y ejecución

RED focal con producto anterior: **4 FAIL / 98 PASS**. El JSON exacto falla en el
parser; las aserciones de cierre, timeout recuperable y resultado indeterminado
fallan también. Log temporal `/tmp/3ds-finalization-red.log`. No se debilitaron
assertions: una expectativa anterior de modal abierto tras aprobación se cambia
por cierre automático, manteniendo el bloqueo de contratación para suscripción
vinculada. Las demás aserciones financieras y de seguridad se conservan.

| Verificación ejecutada | Resultado |
| --- | --- |
| Frontend completo | 1885/1885 PASS |
| `npm run verify` (tipos app/spec, entitlements y arquitectura) | PASS |
| PostgreSQL Billing del arnés desechable | 101/101 PASS, 0 SKIP |
| Chromium, aplicación real y simuladores locales | 20/20 PASS |
| WebKit, aplicación real y simuladores locales | 20/20 PASS |

Los dos E2E nuevos cubren OTP simulado → tres estados `procesando` con tarjeta ya
persistida → aprobación tardía → actualización y cierre; y espera vencida →
indeterminado → nueva autorización de lectura → éxito. Comprueban un único POST
de alta, cero continuar en Challenge directo, cero cargos y una sola tarjeta.
Se conservan los casos Method→Challenge, sin Challenge, rechazo, cancelación,
expiración explícita y sesión principal vencida.

Una primera ejecución detectó que el nuevo texto de procesamiento quedaba en
una fila de grid reservada de 20 px; se reutilizó la cabecera existente, sin CSS
nuevo. Dos ejecuciones Chromium pararon antes de 3DS en historial (1 fila frente a
25). La preparación sintética de 1000 pagos se mueve después de navegar, antes
de abrir la pestaña; se añade aserción sobre esa preparación y se conservan todas
las comprobaciones de 25 filas, 1000 pagos, búsqueda y paginación. No se retoca el
historial del producto. No se atribuyen esos fallos a la corrección 3DS.

Logs temporales finales: `/tmp/3ds-finalization-frontend.log`,
`/tmp/3ds-finalization-verify.log`, `/tmp/3ds-finalization-chromium.log` y
`/tmp/3ds-finalization-webkit.log`.

Reproducción (repetir con `webkit`):

```bash
BILLING_E2E_ACS=1 BILLING_E2E_DEVELOPMENT=1 BILLING_E2E_UPDATED_CONTRACT=1 \
BILLING_E2E_EDGE_CSP=1 BILLING_E2E_BROWSER=chromium \
bash deployment/tests/billing-local-e2e.test.sh
```

Se sirve compilación **development temporal**, con bases/proveedores sintéticos
loopback, sin leer .env. No hubo build productivo, cargos, servidores reales,
commits, push, empaquetado o despliegues. No se repiten las baterías financieras
globales; no se modifica Financial/Billing Core, CSP/Nginx, sandbox, SQL, permisos,
migraciones, baselines o versiones.

## Dependencia externa y dictamen

**GO técnico local para la corrección del cliente.** No es certificación bancaria
productiva. El HTML `CRes transStatus=Y` aportado describe autenticación bancaria,
no sustituye la confirmación de registro desde AlgoBack. No existe implementación
servidora `/pagos-3ds/term` en este checkout, ni se accedió a producción. No hay
evidencia para atribuirle un defecto o modificarlo.

AlgoBack debe finalmente devolver aprobación correlacionable con un ID de método
válido y permitir consultarlo en la lista autorizada. Si permanece procesando o
no identifica el método, la UI queda pendiente y no inventa un éxito ni repite
el registro. No se corrigieron ni se atribuyó causalidad a las advertencias
X-Frame-Options/style-src del banco. Una interrupción que cierre el diálogo
elimina su referencia en memoria; al reabrir se consulta la lista existente.

## Presentación de la espera bancaria — 2026-11-17

Tras confirmar el operador que el registro funciona, se sustituye únicamente la
presentación de `procesando`: panel compacto con indicador existente, explicación
breve y «Ver ventana del banco». El iframe permanece montado con idéntico src;
solo se recorta visualmente y se retira de navegación por teclado/accesibilidad
mientras no es interactivo. Mostrarlo otra vez conserva su instancia. No se
cambian polling, TTL, aprobación, APIs, CSP/Nginx ni sandbox. La espera no anuncia
éxito antes de confirmación. Animación respeta reduced-motion.

Validación nueva: frontend 1885/1885 y verify PASS; Chromium20/20 y WebKit20/20
PASS, PG Billing101/101 del arnés en bases desechables. Unitarias comprueban
identidad del iframe, aria-hidden/tabindex y retorno a la ventana bancaria;
E2E comprueba altura compacta menor de500px y continuidad hasta aprobación.
Capturas inspeccionadas en375/1024px y temas claro/oscuro:
`frontend/artifacts/3ds-processing-2026-11-17/processing-webkit-*.png`.
Logs temporales `/tmp/3ds-wait-unit.log`, `/tmp/3ds-wait-verify.log`,
`/tmp/3ds-wait-chromium.log`, `/tmp/3ds-wait-webkit.log`.

Las advertencias ALLOW-FROM/style-src reportadas pertenecen a documentos bancarios;
no se alteran sus cabeceras ni se les atribuye causalidad sin evidencia. La primera
ejecución visual se detuvo por la guarda que exige directorio temporal; se usó el
directorio autorizado del arnés y se completó. GO local de presentación; sin build
productivo, operaciones reales, cambios de versión, commit o despliegue.
