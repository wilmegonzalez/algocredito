# Cuentas de clientes Enterprise — certificación local 2026-11-16

## Dictamen

**GO técnico local del licenciamiento y modo de salida.** No es autorización de release
ni certificación productiva. Producto 1.5.7, schema 194, contratos monetarios, precios,
Billing Core, SQL histórico y baselines conservados. Se preservó el trabajo local anterior.

## Correcciones finales

- `commercialAccess` decide entre actividad nueva y finalidades cerradas de salida:
  devolución, reverso, cierre, documento y liberación. Fuente desconocida/no disponible o
  derechos inválidos nunca habilitan escrituras. La afiliación de clientes conserva su
  tratamiento independiente del ahorro; no se convierte en un recurso Enterprise.
- `requireWritableSubscription` conserva su denegación general. Para una excepción de
  Cuentas necesita derechos confirmados y que `accountExitRequestAllowed` identifique un
  recurso real de la empresa. No se activa una autorización global ni se concede un permiso.
- `requireAccountLicense` reutiliza la misma clasificación después de RBAC/alcance.
  Cualquier ruta nueva queda denegada por defecto hasta que se clasifique expresamente.
  Los servicios revalidan la finalidad dentro de sus transacciones. Estados, actor, SoD,
  reservas, identidad, habilitación y libro se comprueban con las guardas canónicas existentes.
- Un reverso genérico se identifica por su fila persistida, no por `body.kind` o el tenant
  enviado. La anulación de un pago solo entra por esta excepción si su origen persistido
  fue una cuenta de ahorro; no habilita anular pagos ajenos a ese contrato por licencia.
- La entrega del cierre utiliza el motor existente, incluyendo la liquidación de intereses
  ya debidos y las comprobaciones del titular y del importe completo. No permite usar la
  API de transferencias comerciales, confirmar nuevos depósitos o ejecutar nuevos débitos.
- Devengos y comisiones contractuales conservan sus condiciones de vigencia anteriores;
  perder el plan no cambia las condiciones económicas de una cuenta. No se habilitan
  nuevas condiciones de producto, mandatos ni ajustes financieros desde el modo de salida.
- La API proyecta FULL/EXIT/READ_ONLY y capacidades. La UI conserva consulta y seguimiento,
  oculta acciones nuevas y permite devolución/reverso/cierre según permisos. Se separó
  liberar retenciones de crear retenciones. Configuración de mandatos, nuevas condiciones,
  importación y confirmación de depósitos quedan bloqueadas visualmente sin licencia.
- El aviso compartido muestra la excepción únicamente en las rutas de Cuentas; los demás
  módulos mantienen su mensaje y su bloqueo. No se rediseñó el shell ni el módulo.

La exclusividad Enterprise y la ausencia de cupo de cuentas ya implementadas se conservaron:
`limits.clients` nunca determina el número de cuentas. Los límites por producto, saldo,
moneda, reservas y controles de aprobación siguen vigentes. ON_PREMISES e INTERNAL_FULL
conservan sus contratos no comerciales existentes; no son planes comprables inferiores.

## Los 28 fallos anteriores

Los números incluyen el fallo del contenedor cuando corresponde; no eran 28 defectos
financieros independientes. Se mantuvieron todas las comprobaciones monetarias.

| Grupo del log anterior | Fallos | Causa y corrección |
| --- | ---: | --- |
| Habilitación 174 | 10 | Fixture de ahorro en Avanzado; fallos posteriores en cascada. Fixture Enterprise. |
| Vinculación 176 | 2 | Misma semilla con Avanzado; fixture Enterprise. |
| Lifecycle AlgoBack #8 | 2 | Confundía página remota con espejo acumulado. Se comprueba la página y, por separado, que ambos pagos históricos siguen almacenados y aislados. |
| Guard de tarjetas e historial Billing | 2 | Exigían únicamente billing_e2e_test. Admiten también algocredito_test, manteniendo loopback, flag desechable y rol sin SUPERUSER/BYPASSRLS. |
| Comunicaciones de ahorro | 2 | Esperaba cupo de cuentas derivado de clientes. Se comprueba limit=null sin alterar comprobaciones de comunicaciones/dinero. |
| Recorrido integral 2H | 3 | Cupo anterior y expectativa de que Esencial incluía Cuentas. Se mantienen préstamos operables sin ahorro. |
| Infraestructura 160 | 2 | Expectativa previa a Enterprise y al cupo ilimitado. Ahora prueba concurrencia, downgrade, rechazo, cierre y recuperación. |
| Elegibilidad 180 | 5 | Fixture Avanzado y fallos dependientes; Enterprise conserva decisiones institucionales. |

La primera ejecución de esta continuación redujo el fallo a tres expectativas (seis
contando contenedores): retiro y documento tras vencer, y #8. Las dos primeras cambiaron
porque el propietario autorizó expresamente la salida; no se relajaron importes, reservas,
identidad, SoD, ledger o historia. #8 conserva ahora la aserción de ambos pagos almacenados.

## Pruebas ejecutadas

| Suite | Resultado observado |
| --- | --- |
| PostgreSQL canónico completo | **1672 PASS, 0 FAIL, 10 SKIP**; 1682 registros con contenedores, P0 y Financial E2E incluidos |
| PostgreSQL ampliado de Cuentas | **36 PASS, 0 FAIL, 0 SKIP**; ejecuta los diez casos condicionales anteriores: vencimientos, historia, volumen, inactividad, comisiones concurrentes y reportes |
| PostgreSQL integridad, complementario | **20 PASS, 0 FAIL, 0 SKIP**; añade reverso después de vencer con SoD, reserva, replay sin doble movimiento y conciliación |
| PostgreSQL focal cierre/Billing | **32 PASS, 0 FAIL, 0 SKIP**; vencimiento real del período sin simulación de vigencia y devolución/cierre con fondos |
| Backend completo sin base persistente | **1184 PASS, 0 FAIL, 251 SKIP**; casos PostgreSQL condicionados se ejecutaron en el runner desechable separado |
| Backend focal final de licencia | **5 PASS, 0 FAIL**; finalidades, autoridad desconocida, tenant del servidor y tipo persistido |
| Frontend verify | Tipos app/spec, contrato de entitlements y arquitectura PASS |
| Frontend completo final | **1867/1867 PASS** |
| E2E nuevos | **3/3 PASS**, un recorrido completo por motor: Chromium, WebKit y Firefox |

No se suman suites solapadas ni se cuentan omisiones como aprobadas. La ejecución completa
precede al último escenario adicional de reverso: el código financiero es idéntico y ese
archivo se ejecutó íntegro después (20/20). Los diez SKIP del runner completo permanecen
visibles en su log; el modo ampliado cubre esos casos explícitamente con un administrador
exclusivamente del cluster efímero para preparar historia/fechas, sin elevar el runtime.

E2E: app/auth/DPoP/API/PostgreSQL reales, Esencial/Profesional/Avanzado, upgrade Enterprise,
vencimiento proyectado, control a 375px, temas claro/oscuro y devolución final de 900 DOP.
En cada navegador se consulta PostgreSQL: CLOSED, saldo cero y exactamente un movimiento
adicional. La expiración real por fecha y los rechazos directos de API/servicio se prueban
además en PostgreSQL. La variante de cupo conserva tres aperturas concurrentes con límite
de clientes=1, sin cupo de cuentas; downgrade bloquea solicitud/aprobación y no borra historia.

Los ensayos intermedios de navegador corrigieron exclusivamente el arnés/expectativas:
salida Angular development en browser/, selector exacto de confirmación y HTTP 201 de
creación. No se cambiaron contratos para hacer pasar pruebas ni se suprimieron casos.
El runner usa compilación **development temporal**, nunca build productivo.

## Reproducción

```bash
bash deployment/tests/postgres-complete.test.sh
POSTGRES_ACCOUNTS_EXTENDED=1 bash deployment/tests/postgres-complete.test.sh
# Repetir con UI_E2E_BROWSER=webkit o firefox:
LOCAL_UI_DEVELOPMENT=1 ACCOUNTS_UI_E2E=1 ACCOUNTS_INTEGRATION_UI_E2E=1 \
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.accounts-license.config.ts \
bash deployment/tests/onboarding-local-e2e.test.sh
```

Logs ejecutados: `/tmp/account-exit-postgres-final.log`, `/tmp/account-exit-extended.log`,
`/tmp/account-exit-reversal.log`, `/tmp/account-exit-pg-final.log`,
`/tmp/account-exit-backend-all.log`, `/tmp/account-exit-unit-final.log`,
`/tmp/account-exit-frontend-final-verify.log`, `/tmp/account-exit-frontend-final.log` y
`/tmp/account-exit-e2e-{chromium,webkit,firefox}.log`. Son evidencias de esta máquina, no CI remoto.
Capturas: [escritorio](../../../frontend/artifacts/enterprise-licensing-2026-11-16/chromium-enterprise.png),
[salida móvil](../../../frontend/artifacts/enterprise-licensing-2026-11-16/chromium-expired-mobile.png),
[oscuro](../../../frontend/artifacts/enterprise-licensing-2026-11-16/chromium-expired-dark.png),
[cierre](../../../frontend/artifacts/enterprise-licensing-2026-11-16/chromium-closed.png).
Hay equivalentes de WebKit y Firefox en el mismo directorio.

## Límites reales

La salida no elimina prohibiciones regulatorias, falta de identidad, conflictos,
retenciones o necesidad de efectivo/jornada de caja apta. Tampoco concede nuevos permisos
ni activa canales externos. Si no hay derechos confirmables, se conserva lectura y se
rechaza la escritura; no se inventa una autorización ante fallos del proveedor.
No se certificó producción ni un proveedor real. No hay nuevas decisiones pendientes
para este alcance. No commit, push, deploy, empaquetado, versión nueva o DB persistente.
