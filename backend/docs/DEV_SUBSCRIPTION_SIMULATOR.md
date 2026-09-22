# Suscripción local y simulador de desarrollo

`LOCAL` con `BILLING_PROVIDER=NONE` devuelve `LOCAL_DISABLED`, un estado neutral.
ON_PREMISES devuelve `ON_PREMISES_DISABLED`. No se solicitan sesiones de pago.

Para activar el selector en desarrollo, configurar exclusivamente el backend:

```ini
NODE_ENV=development
SUBSCRIPTION_BILLING_AUTHORITY=LOCAL
BILLING_PROVIDER=NONE
DEV_SUBSCRIPTION_SIMULATOR=true
```

Reiniciar backend y abrir Suscripción con permiso `subscription.manage`.
Elegir Esencial, Profesional, Avanzado o Empresarial, ciclo, estado y consumo mínimo
simulado; pulsar Aplicar simulación. Restablecer elimina la selección.

La selección pertenece al tenant autenticado y vive solo en memoria durante
ocho horas o hasta reiniciar el proceso. Es una herramienta para un backend DEV
de un único proceso; no usar varios workers para compartir esta simulación.
No modifica plan/subscription, no inserta entitlements financieros y no toca
schema, tarjetas ni rutas AlgoBack. Los datos de negocio creados durante las
pruebas sí son datos reales del entorno de desarrollo.

Límites y nombres proceden de `plans` (migración 110).
`DEV_MODULE_MATRIX` en `dev-subscription.service.ts` declara ALLOW/DENY para
cada módulo y cada plan. Se compara con el catálogo antes de seleccionar.
Feature desconocida: DENY. `dev-subscription.test.ts` exige cobertura exacta
de `OPTIONAL_MODULE_KEYS`; agregar un módulo requiere decidir los cuatro planes.
No confundir los textos comerciales `plans.features` con permisos ejecutables.

Las comprobaciones reales usan el plan temporal en políticas de suscripción,
límites, módulos y originación de préstamos. Conservan locks, conteos y RBAC.
Consumo efectivo = máximo entre consumo real y mínimo simulado. Los módulos no
incluidos conservan la política del producto: lectura permitida, escritura
denegada. Suspender el plan bloquea escritura; el selector sigue disponible
con autorización para poder recuperar la simulación.

Producción rechaza el flag al iniciar, también en ON_PREMISES y con autoridad
ALGOBACK. El endpoint vuelve a comprobar el entorno en cada solicitud.
Sin flag, no hay simulación. ALGOBACK conserva su flujo P0–P3.

Estados UI: AVAILABLE, LOCAL_DISABLED, LOCAL_DEV_SIMULATION,
ON_PREMISES_DISABLED, CONFIGURATION_ERROR, REMOTE_ERROR y LOADING.
Reintentar aparece únicamente en errores remotos recuperables de AlgoBack.
