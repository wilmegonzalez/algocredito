# Nueva meta — cierre confirmado y actualización local

Cierre local: 2026-11-07. **GO técnico local para esta corrección; no certifica producción.**

## Causa y corrección

`CollectionGoalsPage.save()` llamaba a `closeForm()` en `next`, pero ese método
rechaza la cancelación mientras `saving` es verdadero. RxJS ejecuta `finalize`
después de `next`, por lo que crear y editar guardaban correctamente pero no
cerraban el modal.

Ahora la respuesta exitosa cierra directamente la vista. La cancelación y los
envíos adicionales siguen bloqueados mientras la petición está pendiente. Se
mantienen los datos y el error cuando el servidor rechaza la operación, sin
reiniciar el modelo ni su advertencia de cambios sin guardar. Los botones de
cierre/cancelación reflejan su bloqueo y el formulario anuncia `aria-busy`.

El listado, conteo, paginación y resultados se consultan de nuevo al servidor,
sin recargar el documento ni calcular métricas en el navegador. Si otra lectura
estaba pendiente, se agenda una nueva lectura al terminar, evitando perder el
refresco. Al crear se muestra el mes devuelto por el servidor, página 1, y se
retira únicamente un filtro de estado incompatible para que aparezca la meta.

La confirmación conserva el aviso existente y añade «Ver meta creada», que abre
el detalle existente con el identificador devuelto por el servidor. No se abre
otra pestaña ni se cambia un contrato API. La creación también fija el foco en
su botón de origen antes de abrir: Safari no siempre enfoca botones al pulsarlos
con ratón. La directiva de diálogo existente puede así devolverlo al cerrar;
Tab, Escape y la confirmación de cancelación se conservan.

## Alcance revisado

Mismo defecto corregido tanto al crear como al editar metas, pues comparten
`save()`. Se inspeccionaron los cierres de creación de clientes, usuarios, roles,
préstamos, empleados y sucursales: usan asignación directa al confirmar éxito,
o el evento `saved` del componente, no esta combinación de `next → closeForm`
con el bloqueo `saving`. No se modificaron esos módulos ni se afirma haber
auditado todos los modales del producto.

Sin cambios de cálculos, métricas, períodos, reglas, permisos, persistencia,
backend, schema, baselines o versión. No se modifican Billing/AlgoBack ni Admin.
Se preservan los trabajos anteriores del checkout. Sin commit/push/tag/deploy.

## Evidencia

- RED: tres fallos reproducidos antes de corregir: cierre de creación, cierre de
  edición y pérdida de refresco durante otra consulta pendiente; 12 PASS.
- Suite del módulo: 17 pruebas, incluidas seis nuevas de éxito, error, reintento,
  duplicados, consulta pendiente y acceso a la meta fuera del filtro anterior.
- Frontend `verify:full`: **1686/1686 PASS**, tipos/contratos/arquitectura y build
  de producción aprobados. Conserva avisos de build existentes; no se cambian
  presupuestos ni dependencias para ocultarlos.
- E2E real: **Chromium 4/4 y WebKit 4/4**, sin retries, contra backend público y
  PostgreSQL desechable. El arnés previo de onboarding también pasa 10/10.
- Se retiene una respuesta 201 después del COMMIT real: hay exactamente una meta
  en PostgreSQL y el modal permanece abierto hasta liberar la respuesta. El doble
  clic y dos eventos submit adicionales no producen otro POST ni otra fila.
- Un nombre duplicado genera un 409 real: conserva campos, muestra error y permite
  corregir el nombre y crear. Cancelar por teclado exige confirmar, no crea una
  fila y restaura el foco. Un marcador en `window` demuestra que no se recargó.
- Los datos sintéticos usan el plan de prueba existente ADVANCED, como
  `e2e/seed.ts`, únicamente en el clúster efímero, sin simular un cobro ni cambiar
  funciones comerciales. Las consultas de comprobación están restringidas a ese
  clúster de loopback por el propio test.

Comandos desde la raíz, con Node24 y herramientas PostgreSQL17 en PATH:

```bash
cd frontend
export CHROME_BIN="$(node --input-type=module -e "import {chromium} from '@playwright/test'; console.log(chromium.executablePath())")"
npm run verify:full
cd ..
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.goal-modal.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
```

Logs y capturas locales, excluidos de Git: `artifacts/goal-modal/red.log`,
`verify-full.log`, `e2e.log`, `chromium-created.png` y `webkit-created.png`.
No se ejecutan P0/Financial E2E ni backend completo: no cambian sus contratos o
reglas. Chrome/Edge/Safari instalados, Windows y producción no se certifican.
No quedan bloqueos demostrados dentro del alcance de esta corrección.

## Seguimiento visual —2026-11-07

El campo Objetivo era `type=number`, que no admite separación de miles en su
presentación. Reutiliza ahora `AmountInputDirective`, ya utilizada en los
formularios de préstamos y empleados, sin modificar esa pieza compartida.
`100000` se presenta como `100,000`, el modelo y el POST siguen siendo numéricos;
se comprueban también los decimales y objetivos de conteo. La respuesta mantiene
el contrato existente de PostgreSQL NUMERIC como texto (`"100000.00"`), sin cambiar
el API para acomodar una expectativa incorrecta de la prueba.

El pie de la tarjeta combinaba fechas largas y acciones sin salto de línea en
una sola fila. Ahora separa información y acciones; estas se ajustan al ancho
real de la tarjeta y conservan sus etiquetas completas. Títulos largos pueden
repartirse en líneas y los elementos flex/grid no fuerzan ancho mínimo fuera
de su contenedor. No se ocultan botones ni se modifican sus condiciones.

Prueba E2E adicional por motor: crea una meta ACTIVE real de 100000, verifica
el número enviado y su persistencia, y comprueba geométricamente que las tres
acciones, fechas y título permanecen dentro de la tarjeta a **320, 375, 768,
1024 y 1440px**, en claro y oscuro. **8/8 E2E PASS** en total. Capturas locales:
`artifacts/goal-modal/{chromium,webkit}-active-{light,dark}-{375,1440}.png`.
Frontend verify:full y build **1686/1686 PASS**. GO técnico local de este alcance;
no se certifican otros módulos, sistemas operativos instalados o producción.
