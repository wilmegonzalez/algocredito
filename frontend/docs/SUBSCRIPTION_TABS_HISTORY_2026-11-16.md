# Suscripción: pestañas e historial paginado —2026-11-16

Implementación local sobre versión1.5.6/schema194, conservados. Ruta `/suscripcion`
sin cambios; ninguna migración, versión, permiso o operación monetaria nueva.

## Organización y consultas

- Pestañas estándar `workspace-navigation`: Plan y consumo, Métodos de pago e Historial.
  Roles tab/tablist/tabpanel, nombres persistentes, foco roving, flechas/Home/End.
  Se conservan temas, componentes, tarjetas, consentimientos y modales existentes.
- El contenido del plan se mantiene montado; los enlaces de contratación llevan a la
  pestaña adecuada. El diálogo restaura foco y no queda dentro de un details cerrado.
- El historial se crea al visitarlo por primera vez. Cambiar pestañas conserva filtros
  y página sin repetir consultas; una proyección de facturación nueva marca la lectura
  pendiente hasta volver al historial. No cambia el precheck de tarjeta necesario al plan.
- Sin facturación AlgoBack o con acceso interno no se ofrecen pestañas vacías.

## Contrato de lectura

`GET /subscription/billing/payments` conserva page/desde/hasta y añade q(max100),
status(completado/anulado/fallido/pendiente) y method(max40), opcionales. Fechas de calendario
válidas y rango ordenado; tenant siempre del servidor. Tamaño fijo25; página máxima10000.
SQL parametrizado, RLS/FORCE RLS existentes y filtro de empresa. Búsqueda literal escapada,
orden `paid_at DESC, external_payment_id DESC`; etiquetas de tarjeta incluyen variantes
como AZUL/card; fechas del espejo en America/Santo_Domingo, como su presentación existente.
No se reinterpretan ni modifican importes o datos financieros almacenados.

**Paginación remota:** #8 solo recibe sus parámetros documentados page/desde/hasta.
Se reutiliza su proyección existente, pero se seleccionan los IDs exactos de la página
recibida; antes se aplicaba OFFSET sobre un espejo parcial y podía resultar vacío.
El total externo procede de su paginación, no de contar solo las filas ya consultadas.
Cada respuesta es acotada; no se descargan miles de pagos al navegador. La API externa
determina la pertenencia global a páginas; el proveedor real no se contactó/certificó.

**Búsqueda y filtros adicionales:** se ejecutan íntegramente en PostgreSQL sobre los
pagos sincronizados. No hacen llamadas remotas repetidas ni inventan filtros de AlgoBack.
La respuesta añade scope=CONFIRMED_MIRROR y la interfaz explica explícitamente el alcance.
Sin esos filtros, scope=REMOTE_PAGE. Si la red falla, se conserva el fallback histórico
stale sobre datos confirmados; un fallo HTTP no se muestra como lista vacía válida.

### Limitación real

AlgoBack no documenta búsqueda global por texto, estado o método. Una búsqueda en el
espejo no garantiza encontrar pagos de páginas externas nunca sincronizadas. Se muestra
esa limitación al buscar; no se simula una búsqueda global ni se recorre el proveedor
entero por cada criterio. Para búsqueda exhaustiva externa se necesitaría una capacidad
documentada del proveedor o una sincronización de historial definida/autorizada aparte.
Las fechas y páginas sí utilizan su contrato vigente. No se modifica AlgoBack ni Billing Core.

## Pruebas ejecutadas

- `npm run verify`: tipos app/spec, contratos y arquitectura PASS.
- Frontend completo: **1863/1863 PASS**; última regresión focal tras accesibilidad de
  entornos locales: **194/194 PASS**.
- Backend `tsc --noEmit`: PASS; sin build ni salida de distribución.
- PostgreSQL17 desechable, runtime NOSUPERUSER/NOBYPASSRLS: **4/4 PASS** (3casos+suite):
  5000pagos, primera/última página de25, orden estable, q/estado/método/fechas,
  límite horario de RD, wildcard literal, aliasAZUL, RLS y página externa nunca cacheada
  con total10000. También verifica que buscar en el espejo no contacte el proveedor.
- Regresión PostgreSQL Billing del arnés: **101PASS/0FAIL/0SKIP** por ejecución, no sumar
  repeticiones. Upserts/autoridad financiera existentes se conservan sin cambios.
- Chromium: **11/11 PASS** del contrato actualizado, incluido historial sintético1000,
  API?page=2 con25filas, total1000, filtros SQL, limpieza y navegación de teclado.
- WebKit escritorio: **11/11 PASS**, incluyendo CSS a390/1280px y ambos temas en las
  comprobaciones existentes. Chromium legacy: **44/44 PASS**, tarjetas/3DS y contratación.
- WebKit con emulación móvil nativa: **FAIL antes de entrar a Suscripción**, en el enlace
  lateral Resumen fuera del viewport;10casos restantes no ejecutados. No se alteró el shell
  ni la navegación compartida de otra tarea para ocultarlo; esa emulación no se certifica.
- `git diff --check` y sintaxis Bash: PASS.

Ejecuciones intermedias detectaron expectativas antiguas del details y del historial
siempre montado; se adaptaron a la navegación real sin eliminar sus aserciones funcionales.
Un caso de límite horario requirió UTC explícito en el fixture, respetando el timezone
real del servidor. Solo resultados finales anteriores cuentan como PASS. Logs:
`/tmp/algocredito-subscription-tabs/`.

## Archivos y alcance de seguridad

Frontend: SubscriptionPage html/ts/scss/spec, PaymentHistory html/ts/scss/spec,
SubscriptionApiService y modelos. Pruebas de Billing conservan las adaptaciones de login
ajenas y solo añaden navegación por pestañas/historial. Fixture: paginación sintética #8.
Backend: validación de la consulta, método payments de lectura y readPaymentMirrors.
Se comprobó que el resto de los dos archivos de servicio/repositorio coincide con HEAD:
no cambios de cobros, acceso, precios, renovación, cancelación o escritura de mirrors.
Nuevo `backend/test/postgres-billing-history-read.test.ts`; el arnés existente admite
`BILLING_HISTORY_ONLY=1` para validarlo sin build ni otras suites.

```bash
BILLING_HISTORY_ONLY=1 bash deployment/tests/billing-local-e2e.test.sh
# E2E siempre en desarrollo temporal, nunca build productivo:
BILLING_E2E_DEVELOPMENT=1 BILLING_E2E_UPDATED_CONTRACT=1 BILLING_E2E_BROWSER=chromium bash deployment/tests/billing-local-e2e.test.sh
```

No se ejecutó verify:full porque incluye build productivo; verify y pruebas se ejecutaron
por separado. No producción, credenciales reales, bases persistentes, commit, push, tag,
empaquetado ni deploy. No se certifica el proveedor ni la búsqueda externa exhaustiva.
