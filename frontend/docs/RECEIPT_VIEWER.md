# Visor de recibos —2026-11-07

**Corregido; GO técnico local, no productivo.** Sin cambios de cobros, reparto, saldos, asientos, numeración, idempotencia, recibos guardados, migraciones ni versión.

## Causa raíz

Tras confirmar un cobro, el visor mostraba «This content is blocked. Contact the site owner to fix the issue». El diálogo cargaba el HTML del recibo en un `iframe` con una URL `blob:`, y Nginx envía a la aplicación
`frame-src 'self'` (`deployment/nginx/app.conf.j2`): `blob:` no es `'self'` y el navegador bloquea el marco. El cobro, el número, la impresión y el PDF no pasan por ese marco y seguían funcionando.

No se veía en local ni en E2E porque el servidor de desarrollo y el de pruebas no envían esa política. Con la política exacta de producción, el navegador informa:

```text
Chromium: Framing 'blob:http://127.0.0.1:…' violates the following Content Security Policy directive: …
WebKit:   Refused to load blob:http://127.0.0.1:… because it does not appear in the frame-src directive of the Content Security Policy.
```

Se descartaron `X-Frame-Options` y `frame-ancestors`, que no aplican a un marco que la propia página incrusta. Tampoco intervienen autenticación, DPoP ni la generación del PDF: el HTML llega bien (200) y el bloqueo es del marco.

## Corrección

El documento va en el `srcdoc` del marco, marcado como confiable para que Angular conserve sus estilos: lo compone y escapa el backend desde el comprobante inmutable. Un `srcdoc` no se descarga,
así que `frame-src` no lo alcanza. La política de producción no cambia.

El marco pasa de `sandbox="allow-same-origin"` a `sandbox=""`: origen opaco, sin scripts, formularios, ventanas ni navegación. El `blob:` necesitaba ese permiso para que el marco pudiera leerlo; el `srcdoc` no.
Si no hay documento que mostrar, el diálogo lo explica y deja descargar el PDF, en vez de un marco vacío. Imprimir (ventana propia) y PDF (descarga) no cambian.

Archivos: `payment-receipt-dialog.component.ts` y `.html`. Pruebas: `payment-components.spec.ts`, `e2e/receipt.e2e.ts`. Arnés: `E2E_EDGE_HEADERS=1` aplica la CSP de producción, generada desde la plantilla
(`deployment/tests/lib/render-frontend-csp.py`, `onboarding-e2e-server.ts`).

## Evidencia

```text
RED   con la CSP de producción: Chromium y WebKit, «la vista previa…» falla; el marco no tiene contenido
GREEN con y sin la CSP de producción, Chromium y WebKit: 40/40 cada variante, ningún bloqueo del navegador
```

| Prueba | Resultado |
| --- | --- |
| Préstamos, recibo y responsive (`loans-ui-local`), con la CSP de producción | Chromium 40/40, WebKit 40/40 |
| La misma suite sin la CSP de producción | Chromium 40/40, WebKit 40/40 |
| Cuentas, con el diálogo de pago registrado (`accounts-ui-local`) | Chromium 3/3, WebKit 1/1 |
| Frontend `verify:full` | 1677/1677, tipos, arquitectura y build |

`e2e/receipt.e2e.ts` comprueba el contenido dentro del marco, que imprimir y PDF dan el mismo documento y que ninguna respuesta del recibo llega sin sesión. Además, ver, imprimir y descargar no hacen ninguna petición
de escritura, y la huella de cobros, reparto, recibos, cuotas, préstamos, hechos y asientos no cambia. Capturas del visor en `artifacts/receipt-viewer/capturas/`, sin versionar.

## Riesgos residuales

- **Edge en Windows:** NOT RUN, sin equipo disponible. Edge usa el motor de Chromium, que sí se probó, pero no es la misma prueba.
- **Diálogo tras confirmar un cobro:** usa el mismo marco y se probó en Cuentas, pero sin la CSP de producción; con ella se probó la consulta de un recibo existente.
- **Logotipo externo:** la página permite imágenes `'self' data: blob:`. Un logotipo en `https:` no se mostraría ni en la vista ni en la impresión; ya ocurría en la impresión y el PDF no depende de ello. No probado.
- **Safari, Chrome y Edge instalados, Windows, dispositivos físicos y producción:** NOT RUN.
