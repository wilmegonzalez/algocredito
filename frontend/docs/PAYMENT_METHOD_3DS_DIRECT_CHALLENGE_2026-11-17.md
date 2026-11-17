# Alta de tarjeta: Challenge directo — 2026-11-17

## Causa raíz y corrección

La respuesta aportada es el resultado inicial de POST /pago-externo/metodos-pago:
`success=true, requiere3DS=true, paso=challenge, sid, challengeUrl`.
La corrección del 16 de noviembre solo resolvía el desafío recibido después de Method.
`readFlow` todavía exigía paso=method o los dos iframes legacy. La respuesta nueva caía
en RESPONSE_INVALID; el modal mostraba un error antes de crear el iframe.

Ahora ThreeDsFlow distingue dos pasos: Method (incluido el formato legacy) y Challenge
directo. El segundo abre inmediatamente challengeUrl, sin inventar una URL Method ni
llamar a continuar. El SID se valida y se conserva para consultar el resultado. Las
consultas posteriores no vuelven a montar el iframe del desafío si la URL no cambia.
HTTP 200, cargar el iframe y recibir una URL no confirman un registro: solo el estado
aprobado y la comprobación existente del método registrado completan el alta.

También se reconocen cancelada y expirada si el proveedor las informa en estado;
se detiene el polling y se elimina el transporte/campos sensibles utilizando la recuperación
existente. Rechazada no se interpreta como sesión vencida. Cerrar el modal cancela el
seguimiento local y descarta respuestas tardías; no se inventa una cancelación remota.

## Seguridad y alcance

- Misma validación HTTPS/origen del proveedor configurado, sin credenciales en URL.
- Paso desconocido, URL ausente, HTTP u origen ajeno se rechazan.
- Sandbox original: allow-forms allow-scripts allow-same-origin. No se amplía.
- Se renderizó la CSP de deployment/nginx/app.conf.j2 para los orígenes efímeros y
  se aplicó como cabecera a la página del E2E. Los navegadores cargan e interactúan
  con el desafío bajo esa política; no se añadió unsafe-inline a scripts ni dominios.
- No cambia autenticación, TTL, idempotencia, Billing Core, importes, versiones o SQL.
  Solo consumidor frontend, pruebas y arnés local; trabajo paralelo preservado.
- Fixtures con tarjetas/tokens sintéticos; traces/HAR/screenshots de datos de tarjeta
  desactivados. Nunca se contacta AlgoBack o un banco real.

## Evidencias

- RED: pruebas iniciales con el JSON de Challenge directo reproducen el rechazo y
  la ausencia del iframe. Log /tmp/direct-challenge-red.log.
- Frontend completo: 1876/1876 PASS; verify de tipos/entitlements/arquitectura PASS.
- E2E final: **17/17 WebKit y 17/17 Chromium/Chrome PASS**, con la CSP de despliegue.
  Logs /tmp/direct-challenge-webkit.log y /tmp/direct-challenge-chromium.log. Incluyen Challenge directo aprobado/rechazado/
  cancelado/expirado, Method→Challenge y alta sin Challenge; un POST de alta por intento,
  ningún continuar para Challenge directo y ningún cargo de suscripción por agregar.
- Cada ejecución del arnés corre además PostgreSQL Billing: 101 PASS/0 FAIL/0 SKIP.
  Son regresiones repetidas, no cobertura adicional acumulable.
- Ensayo intermedio detectó un error del simulador: mantenía pendiente incluso después
  de seleccionar rechazo. Se corrigió la prioridad de estados en el fixture; no se
  modificó el producto para ocultar ese fallo.

Comando utilizado (cambiar webkit por chromium para Chrome):

```bash
BILLING_E2E_DEVELOPMENT=1 BILLING_E2E_UPDATED_CONTRACT=1 BILLING_E2E_EDGE_CSP=1 \
BILLING_E2E_BROWSER=webkit bash deployment/tests/billing-local-e2e.test.sh
```

El render de CSP reutiliza Python/Jinja2 del tooling existente. La compilación es
**development en /tmp**, sin build productivo, commit, push, paquete ni deploy.

## Límite contractual real

**GO técnico local del consumidor**, con las pruebas anteriores completadas. WebKit es el motor de Safari,
no una certificación del Safari instalado contra el banco real. No se obtuvo el HTML ni
las cabeceras de la página Challenge productiva: si el proveedor devuelve X-Frame-Options
incompatible o frame-ancestors que excluye AlgoCrédito, debe corregirlo en su propia ruta,
no relajarse la seguridad de la aplicación. Los encabezados de endpoints JSON no prueban
la política de esa página HTML.

El contrato utilizado no aporta una operación de cancelación remota del desafío. Cerrar
localmente no garantiza que el banco detenga un proceso ya iniciado. Tampoco se deduce
aprobación ni se repite el alta para resolver una respuesta incierta: se consulta estado
con SID y después la lista autorizada. No se modifican contratos externos para aparentar
esas garantías. La corrección permanece exclusivamente local hasta publicación del propietario.
