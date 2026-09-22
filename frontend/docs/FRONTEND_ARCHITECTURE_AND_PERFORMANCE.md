# Frontend: arquitectura, contratos y rendimiento

Cómo está construido el frontend, qué le pide al backend y cómo se comprueba
que sigue alineado con él. Complementa a
[`ARQUITECTURA_FRONTEND.md`](ARQUITECTURA_FRONTEND.md) (capas y reglas de
dependencia) y a la documentación del backend en
`../../algocredito-backend/docs/`.

Versiones (2026-09-22): Angular 22.1.7 (standalone, signals donde ya se
usaban, zone.js 0.16), TypeScript 6.0.3, RxJS 7.8.2, Node 24 (`engines
>=24 <25`), `@angular/build` 22.1.7 (esbuild), Playwright 1.62 para
extremo a extremo, Karma + Jasmine para la suite unitaria. Sin Material ni
CDK: componentes propios en `shared/ui`.

## 1. Arquitectura

Monolito modular standalone con carga perezosa por ruta:

```
core/        sesión, DPoP, interceptor HTTP, guards, contexto operativo, tema
shared/      modelos neutrales, formato, utilidades, componentes sin dominio
features/<dominio>/{models,data-access,domain,components,application,pages}
layout/      armazón autenticado (barra lateral, cabecera, notificaciones)
```

Reglas que hace cumplir `npm run check:architecture`: `core` no importa
`features`; `shared` no conoce dominios; las dependencias entre features
forman un grafo acíclico. Cuando dos features necesitan el mismo contrato,
el contrato es neutral y vive en `shared/models` (`audit.models`,
`operational-context.models`, `loan-contract-template.models`,
`branch-context.models`, `payment.models`). Una operación HTTP vive en el
`data-access` del dominio que la posee.

**El frontend no es fuente de verdad** de saldos, mora, capital pendiente,
interés, cargos, reparto de un pago, antigüedad, total para poner al día,
contabilidad, permisos efectivos ni estados financieros. Todo eso llega del
backend y aquí solo se presenta.

## 2. Contratos con el backend

- Todas las llamadas salen de un `*-api.service.ts` que extiende `ApiClient`
  (`core/http/api-client.ts`), con tipos en `features/<dominio>/models`.
  402 llamadas contra 445 rutas del backend; la comprobación de esta revisión
  cruzó método y ruta de cada una (todas existen) y las respuestas de los
  dominios tocados recientemente: identidad PERSON/COMPANY, función operativa,
  préstamos, cuotas, mora, pagos, cobranza, antigüedad, reportes y caja.
- Respuestas discriminadas se modelan como uniones: el titular es
  `PERSON → CEDULA` o `COMPANY → RNC` (`auth/domain/register-identity.ts`);
  la función operativa es exactamente una de `GENERAL | CASHIER |
  CASH_OFFICER | BUSINESS_OFFICER` (`shared/models/operational-context.models`).
- Los errores del backend son `{ code, message, details?, requestId? }`. El
  catálogo `shared/utils/error-catalog.ts` traduce cada código conocido a
  mensaje, título y acción; un código sin entrada usa el mensaje del servidor
  si es legible y nunca texto técnico (`shared/utils/ui-error.ts`). Códigos
  añadidos en esta revisión: `DATABASE_CONTENTION` (409, se puede repetir),
  `IDEMPOTENCY_CONFLICT`, `TENANT_IDENTITY_INVALID`,
  `ALGOBACK_PROVISIONING_REQUIRED`, `OPERATION_UNCERTAIN`.
- Lo que se quitó del frontend por ser regla financiera: la simulación del
  préstamo (cuota, interés, total) se calculaba en Angular con una fórmula
  propia (francesa y plana); ahora la calcula `POST /loans/simulate` con el
  mismo motor que genera el cronograma, y la pantalla la pide con una pausa
  de 350 ms y `switchMap`. El respaldo `lateFeeAccrued − paidLateFee` de la
  tabla de amortización desapareció: `lateFeeOutstanding` es obligatorio.
- Lo que el frontend sí hace con dinero: formatear (`RD$`, dos decimales,
  `shared/format/number-format.ts`), redondear a céntimos igual que el
  backend (`roundMoney` = `Math.round(v × 100) / 100`, la misma regla que
  `moneyToMinor`), sumar para presentación cifras ya cerradas por el servidor
  (saldo vencido + mora en la ficha, componentes de la cartera en mora) y
  sumar billetes en un conteo de caja que el servidor vuelve a comprobar.
  Ninguna de esas sumas decide una regla.

## 3. Dinero

- Importes en pesos como `number` con dos decimales, tal como los devuelve
  el backend (`::float` sobre `numeric`). Los internos en céntimos (`bigint`)
  nunca cruzan la API.
- `Number(...)` sobre un importe solo para leer un campo de formulario o un
  `string` numérico del servidor; nunca para reconstruir una regla.
- Sumas visuales pasan por `roundMoney` para que la cola binaria de sumar
  decimales no asome (`0.1 + 0.2`).
- El formulario de dinero (`shared/ui/money-input`) acepta dígitos y un
  punto; el valor enviado es el número, no el texto con separadores.

## 4. Fechas

- Una fecha de negocio es `AAAA-MM-DD` y se muestra como la misma fecha
  civil que envió el servidor: se parsea con `T12:00:00` local o en UTC, nunca
  `new Date('2026-10-03')` a secas (medianoche UTC, que en Santo Domingo es el
  día anterior).
- La **fecha operativa** la fija el servidor (`GET /dashboard/context`) y la
  publica `OperationalContextService.operationalDate()`. Vigencias de función
  operativa, «vigente desde/hasta» de cajeros y oficiales y los rangos por
  defecto de contabilidad la usan. Antes tomaban `new Date().toISOString()`,
  el día UTC: a las 8 de la noche ya era mañana.
- Mientras el contexto no llega, la reserva es la fecha civil **local**
  (`localCalendarDate`), nunca UTC.
- `shiftCalendarDate` desplaza días sin pasar por la zona horaria.
- Instantes (`timestamptz`) se formatean con `Intl.DateTimeFormat('es-DO')`.

## 5. Errores

- El interceptor normaliza cada error a `{ code, message, requestId }` con
  `presentHttpError`; las pantallas leen `apiErrorMessage(error, fallback)`.
- Sin respuesta en una **lectura**: «No pudimos comunicarnos con el
  servidor». Sin respuesta en una **escritura** (red caída o tiempo agotado):
  `OPERATION_UNCERTAIN`, «no sabemos si la operación se procesó; comprueba
  antes de repetirla». No se afirma «falló» cuando pudo procesarse.
- Un 5xx **con código** del backend es controlado y se muestra su mensaje;
  un 5xx sin código se enmascara con la referencia (`requestId`) para
  soporte: «Error inesperado, referencia ABC123».
- `MODULE_READ_ONLY` se decide antes de salir a la red cuando el plan no
  incluye el módulo; el backend lo vuelve a comprobar.

## 6. Concurrencia y doble envío

- Toda operación mutable lleva un indicador en vuelo (`saving`, `acting`,
  `guardando`…) que corta el segundo clic y deshabilita el botón; el estado
  se restaura en `finalize`. En esta revisión se añadió a la revisión,
  aplicación y reversión de operaciones sobre el préstamo (`loan-operations`).
- Tras confirmar, la pantalla usa la respuesta autoritativa o vuelve a pedir
  el detalle; nunca aplica el cambio de forma optimista.
- Un 409 (`DATABASE_CONTENTION`, estado cambiado, ya procesado) se muestra
  con su motivo y la pantalla se recarga; el usuario decide si repite.
- Previsualización → confirmación: el pago enseña el reparto que devuelve
  `POST /payments/preview` y el recibo muestra el resultado confirmado; si
  el estado cambió entre ambos, el backend responde 409 y se pide actualizar.

## 7. Idempotencia

`IdempotencyKeysService.keyFor(scope)` crea una clave **por intento lógico**
y la conserva hasta `release(scope)`, que se llama al confirmar. Reintentar
tras perder la respuesta reutiliza la misma clave y el servidor no repite
la operación; una operación nueva es otra clave. Ámbitos: pago (clave en el
formulario, renovada solo si cambia el contenido), desembolso, condonación
de mora por cuota, movimientos y apertura de jornada de caja, apertura y
cierre del día de bóveda, fondeo y retiro de bóveda, apertura de custodia,
entregas, solicitudes y reversos de traslado, arqueos, excepciones de
límite, cierre de jornada, asignación de cartera. Antes, once de esos sitios
generaban `crypto.randomUUID()` en cada clic: el reintento era otra
operación.

## 8. Permisos y función operativa

- Ocultar o deshabilitar por permiso es UX; el backend vuelve a autorizar.
  Guards de ruta (`permissionGuard`, `cashModuleGuard`), menú y botones leen
  `SessionService.hasPermission` y `canWriteModule` (módulos del plan).
- Rol ≠ permiso ≠ función operativa. La función viene del contexto operativo
  y organiza el menú («Mi trabajo» para Cajero, Oficial de caja y Oficial de
  negocios) sin quitar lo que los permisos ya dan.
- Maker-checker en caja: `canApproveCashDetail` e
  `isOwnerResponsibleForCashDetail` esconden aprobar sobre lo propio; el
  motivo del bloqueo se muestra (`CASH_SELF_APPROVAL_DENIED`,
  `CASH_DUAL_PROFILE_DENIED`…).
- El código de cajero (`CJ-000027`), la caja y la sucursal los entrega el
  servidor; nunca se generan aquí y no se enseñan UUID.

## 9. Carga de datos

- Listados paginados en el servidor (`page`, `limit ≤ 100`), filtros que
  mapean el contrato (`optionalParams` omite `undefined`, `null` y `''`).
- Búsqueda global: 280 ms de pausa, mínimo 2 caracteres, `switchMap` (una
  respuesta vieja nunca pisa una nueva).
- Catálogos poco mutables (productos, sucursales) con caché breve e
  invalidación al escribir (`CatalogCacheService`); nunca saldos.
- Notificaciones: un sondeo cada 30 s con líder por pestaña
  (`BroadcastChannel` + arrendamiento en `localStorage`), pausa en segundo
  plano, `exhaustMap`. Un solo componente lo dispara.
- Panel de inicio: `GET /dashboard/home` y, solo para la función General,
  `tasks/summary` y `dashboard`. Un widget que falla deja su bloque en error
  sin tumbar la pantalla.
- Cada flujo persistente usa `takeUntilDestroyed`; las peticiones de una
  respuesta terminan solas.

## 10. Rendimiento

Medido contra el build de producción servido con `tools/serve-production.mjs`
y la empresa con volumen (20 000 clientes, 30 000 préstamos, 168 000 pagos)
con `tools/measure.mjs` (2026-09-22, Angular 22.1.7):

| | Valor |
| --- | ---: |
| Arranque en frío hasta el panel | 600 ms (FCP 104 ms, TTFB 4 ms) |
| Transferido al arrancar | 181 KB gzip, 17 peticiones |
| Bundle inicial | 412,8 KB sin comprimir / 113 KB estimado de transferencia |
| Clientes / Préstamos / Pagos (navegación) | 110 / 79 / 50 ms; 2 / 3 / 3 llamadas, 0 duplicadas |
| Reportes | 259 ms, 1 llamada (el catálogo devuelve 20 000 clientes para un selector: 1,6 MB, P2 documentado en el backend) |
| Configuración | 36 ms, 1 llamada |
| Memoria JS tras recorrer las pantallas | 14 MB |

Chunks perezosos más grandes: `cash-page` 517 KB (61 KB transferidos),
`users-page` 152 KB, `loan-detail-page` 125 KB. Presupuestos de Angular:
inicial ≤ 500 KB (aviso) / 1 MB (error); estilos por componente ≤ 12 KB.

## 11. Pruebas

| Suite | Comando | Estado (2026-09-22) |
| --- | --- | --- |
| TypeScript estricto (app y specs) | `npm run typecheck && npm run typecheck:spec` | limpio |
| Arquitectura | `npm run check:architecture` | 482 archivos, sin violaciones |
| Unitaria | `npm test -- --watch=false --browsers=ChromeHeadless` | 984/984 |
| Build producción | `npm run build -- --configuration production` | limpio |
| Extremo a extremo | `npx playwright test` (backend + frontend reales) | 33/33 + 22/22 responsive |
| Auditoría de dependencias | `npm audit` | 0 vulnerabilidades |

Extremo a extremo: `e2e/seed.ts` crea una empresa desechable con el plan
`ADVANCED` (todos los módulos) y la borra al terminar; `e2e/navigation.ts`
abre secciones del menú desplegando el grupo si está plegado;
`e2e/responsive.e2e.ts` recorre las pantallas principales a 375 px y
1 280 px sin desplazamiento horizontal ni errores de consola.

Pruebas de contrato: no hay OpenAPI. La comprobación es doble: cada
`data-access` está tipado contra `models` y la suite E2E golpea la API real
(login DPoP, listados, ficha, recibos, reportes, empleados y nómina). El
cruce método/ruta entre `*-api.service.ts` y `*.routes.ts` se hizo a mano en
esta revisión; conviene repetirlo al añadir rutas.

## 12. Compatibilidad

Navegadores: los de `browserslist` por defecto de Angular 22 (Chrome/Edge
≥ 2 versiones, Firefox, Safari ≥ 17, iOS ≥ 17, Android). Sin APIs sin
respaldo: `crypto.randomUUID`, `BroadcastChannel`, `Intl`, `structuredClone`
existen en todos ellos. Build objetivo ES2022.

## 13. Instalación limpia

```bash
npm ci
npm run verify                                   # typecheck + specs + arquitectura
npm test -- --watch=false --browsers=ChromeHeadless
npm run build -- --configuration production
```

Sin pasos manuales ni archivos fuera del repositorio. La URL de la API es
`/api` (`src/environments/environment.ts`) y la resuelve el proxy de
desarrollo o el servidor web en producción. No hay secretos en el frontend.

## 14. Diagnóstico

- Un error visible lleva la referencia (`requestId`) que el backend registra
  con la misma petición: búscala en su registro HTTP y de auditoría.
- Consola del navegador: el interceptor no oculta errores; los 4xx de
  consultas opcionales los enseña la pantalla en su bloque.
- Pantalla lenta: `tools/measure.mjs` da peticiones, duplicados, DOM y la
  llamada más lenta por pantalla; del lado del servidor,
  `GET /api/operations/metrics` y `docs/BACKEND_PERFORMANCE.md` §12.
- Sesión que «se cierra sola»: 401 tras un refresco fallido limpia la sesión
  y lleva a `/acceso`; comprueba `SESSION_REVOKED`, `REFRESH_TOKEN_INVALID` o
  `DPOP_TOKEN_BINDING_MISMATCH` en la respuesta.
- E2E con `429`: el límite de intentos de acceso quedó agotado por una corrida
  anterior; espera la ventana o arranca un backend de pruebas con
  `AUTH_RATE_LIMIT_MAX` alto (solo para pruebas, nunca en producción).
