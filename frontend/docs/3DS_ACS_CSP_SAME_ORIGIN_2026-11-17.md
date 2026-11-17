# 3DS: navegación al ACS y same-origin — 2026-11-17

## Causas y propiedad de cada control

1. La CSP del documento de AlgoCrédito, generada en deployment/nginx/app.conf.j2,
   solo permitía self y los hosts AlgoBack en frame-src. El iframe que comienza en
   /pagos-3ds/challenge/:sid puede navegar al ACS; su cambio de origen necesita permiso
   del documento padre. No basta permitir la URL inicial. Se reproduce con dos servidores
   HTTPS loopback de puertos distintos, una redirección 302 y la CSP canónica renderizada.
2. El handler local onThreeDsFrameLoad consultaba contentDocument.URL para distinguir
   about:blank. Aunque había catch, era una lectura innecesaria de un documento externo;
   Safari puede denunciar esa frontera. Se elimina el acceso, no se oculta el error.

La prueba negativa retira exclusivamente el ACS de la CSP del padre y registra
securitypolicyviolation (documentURI, frame-src, blockedURI) al cargar el origen bancario.
La política corregida permite la navegación real del iframe desde el proveedor al ACS.
La evidencia local identifica el documento padre. No se descargaron las cabeceras
productivas de AlgoBack: si la violación real identifica su HTML como documentURI, ese
servidor debe corregir además su propia política; los headers de endpoints JSON no
identifican la política de la página Challenge.

## Cambios

- Allowlist fija para ALGOBACK: https://bpd-msc.mycardplace.com, origen exacto reportado
  en la reproducción del operador. Sin wildcard, dominios bancarios inferidos o apertura
  de HTTPS general. Solo frame-src; connect-src/script-src/form-action intactos.
- LOCAL no hereda ACS. Readiness valida que el ACS esté presente solo en frames; pruebas
  de render exigen igualdad exacta de orígenes y verifican runtime-config.
- El código del frontend solo observa el elemento iframe que pertenece a su DOM: conexión
  y clase de etapa para ignorar load de Method retirado. No usa contentDocument,
  contentWindow.document, location ni DOM bancario. No se agrega postMessage sin contrato.
- load cambia únicamente el indicador visual. Estado y confirmación se obtienen por los
  endpoints existentes y la lista autorizada. Se conserva el sandbox original, SID,
  generaciones, TTL, polling, aprobación y prevención de dobles envíos.
- Challenge directo y Method→Challenge conservados. Sin Billing Core, SQL, permisos,
  versiones comerciales, producción, cargos reales, commits, push o deploy.

## Pruebas y límites

RED local: prueba de lectura de contentDocument reproduce la llamada y falla; negativo
CSP sin ACS demuestra el bloqueo del documento padre. Logs /tmp/acs-dom-red.log y
/tmp/acs-red.log. La primera prueba de navegador también tenía un defecto de fixture:
el ACS simulado emitía UTF-8 sin declarar charset; se corrigió su Content-Type, sin
alterar las validaciones del producto. El test Method ahora dispara load explícitamente
en unitarios, mientras E2E verifica el evento real en ambos motores.

Resultados ejecutados sobre la corrección:

| Verificación | Resultado |
| --- | --- |
| Frontend unitarias completas | 1876/1876 PASS |
| Frontend verify (typecheck app/spec, entitlements, arquitectura) | PASS |
| PostgreSQL Billing en arnés desechable | 101/101 PASS, sin skips |
| WebKit con CSP canónica y ACS separado | 18/18 PASS |
| Chromium con CSP canónica y ACS separado | 18/18 PASS |
| Render Nginx (LOCAL/ALGOBACK, allowlist exacta) | PASS |
| Contrato production-readiness y sintaxis | PASS |

Logs finales /tmp/acs-frontend.log, /tmp/acs-verify.log, /tmp/acs-webkit.log y
/tmp/acs-chromium.log (temporales locales). E2E preserva las aserciones anteriores:
un alta por intento, ninguna continuación de Method en Challenge directo, ninguna
confirmación hasta aprobación remota y ningún cobro de suscripción por agregar.
El control negativo carga directamente el ACS omitido y demuestra frame-src en el
padre; el positivo verifica además la redirección proveedor→ACS. No se presenta
la ausencia de evento de violación en una redirección particular como aprobación.
No ejecutado: instalación VM, readiness contra servicio instalado, banco real,
Safari físico, batería financiera global ni build productivo; no necesarios para
simular este cambio de CSP/presentación, y operaciones productivas no autorizadas.
El entorno usa únicamente app/API/DB desechable y proveedores sintéticos, con trazas de
pago desactivadas. El helper de CSP solo sustituye el ACS aprobado por otro origen HTTPS
loopback en pruebas; no agrega un parámetro de orígenes arbitrarios al producto.

Comando E2E (repetir con chromium):

```bash
BILLING_E2E_ACS=1 BILLING_E2E_DEVELOPMENT=1 BILLING_E2E_UPDATED_CONTRACT=1 \
BILLING_E2E_EDGE_CSP=1 BILLING_E2E_BROWSER=webkit \
bash deployment/tests/billing-local-e2e.test.sh
```

## Dependencias externas

Si el HTML de AlgoBack /pagos-3ds/challenge/:sid embebe o envía formularios al banco,
corresponde a AlgoBack permitir el ACS exacto en frame-src/form-action pertinentes y
permitir los ancestros autorizados. Si su JavaScript accede a parent.document/top.document,
debe eliminar ese acceso en ese servidor; no hay un bypass legítimo desde AlgoCrédito.
El banco puede imponer frame-ancestors, X-Frame-Options o navegación superior que no esté
cubierta por el contrato. Esas condiciones no se neutralizan eliminando sandbox/CSP.
No se certificaron los headers bancarios reales ni se verificó propiedad DNS/TLS en vivo:
el único host de producción autorizado es el aportado por el operador en el incidente.

La corrección permanece local; la publicación normal debe incluir frontend y la plantilla
Nginx, con sus validaciones, por parte del propietario. El GO local no es GO productivo.

## Dictamen

GO técnico local para las dos correcciones del repositorio, con simuladores. No
es una certificación de los servidores externos ni GO productivo. Si el error
real proviene de la CSP o JavaScript servido por AlgoBack, esa parte requiere
corrección en /pagos-3ds/challenge/:sid (o su plantilla/script), no en el JSON
de /pago-externo/3ds/:sid/estado. No se dispone aquí de ese código remoto.
