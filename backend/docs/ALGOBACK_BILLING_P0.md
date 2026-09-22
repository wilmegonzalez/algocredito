# AlgoCredito / AlgoBack: foundation P0

Estado histórico de la fase P0: infraestructura interna. Las fases posteriores
habilitan catálogo, onboarding y el modal/3DS; ver `ALGOBACK_BILLING_P3.md`.
**P0 por sí solo no habilita cobros automáticos AlgoBack.**
No añade endpoints ni workers. No modifica Angular ni el negocio de préstamos.

Contrato: `PROMPT-ALGOCREDITO-INTEGRACION-PAGOS.md`; los ajustes de
`ENTREGA-ALGOCREDITO.md` prevalecen. El Excel es un mapa de rutas, no un contrato
de payloads. Las credenciales entregadas no se incorporan al repositorio.

## Autoridad exclusiva

- `SUBSCRIPTION_BILLING_AUTHORITY=LOCAL` conserva el comportamiento existente.
  Cada suscripción también debe conservar `billing_authority=LOCAL_LEGACY`.
- `SUBSCRIPTION_BILLING_AUTHORITY=ALGOBACK` exige `BILLING_PROVIDER=NONE` y
  credenciales completas. Otra combinación detiene el arranque.
- En ALGOBACK el worker local no consulta ni cobra; las entradas locales de
  cobro, alta de tarjeta y renovación se bloquean. El bootstrap no registra
  adaptador directo y `billingIsConfigured()` devuelve false.
- En LOCAL también se bloquean las suscripciones individualmente atribuidas a
  ALGOBACK. Una lectura bloqueante de la suscripción serializa la decisión con
  cambios de autoridad; todos los caminos locales de escritura la comprueban.
- PostgreSQL impide insertar facturas, intentos y registros de tarjeta locales
  para una suscripción ALGOBACK. Rechaza cambiar autoridad con facturas abiertas,
  intentos pendientes o registros de tarjeta pendientes. El FK del vínculo remoto
  exige autoridad ALGOBACK y evita volver silenciosamente a LOCAL_LEGACY.
- `operations/job-worker.service.ts` solo atiende `RECONCILIATION_SCAN`; no hay
  cobro que trasladar a esa cola. No se modifica.
- Apple Store y Google Play mantienen sus rutas, verificación y eventos actuales.

**No cambies la autoridad global en producción esperando que P0 active el nuevo
motor recurrente. ALGOBACK pausa todo billing web local, incluso LOCAL_LEGACY;
el cutover, las suscripciones externas y la reconciliación pertenecen a fases
posteriores. No se migran tenants ni se cambian planes en esta entrega.**

## Configuración backend

`.env.example` documenta las variables y valores técnicos por defecto:

- `ALGOBACK_BILLING_API_BASE_URL`: origen HTTPS, sin ruta, query ni credenciales.
  El cliente agrega rutas fijas `/api/w/*`.
- `ALGOBACK_BILLING_MODAL_BASE_URL`: en P0 quedó reservado; P3 lo exige y solo
  devuelve su origen al frontend al crear una sesión efímera. No se publica en
  runtime-config global.
- `ALGOBACK_BILLING_API_KEY`, `ALGOBACK_BILLING_HMAC_SECRET`: solo entorno backend.
- `ALGOBACK_BILLING_TIMEOUT_MS=10000`, `ALGOBACK_BILLING_MAX_RETRIES=2`,
  `ALGOBACK_BILLING_BACKOFF_MS=500`.

HTTP solo se permite explícitamente sobre loopback para pruebas fuera de
producción. Redirecciones HTTP nunca se siguen. La CSP del modal se incorpora
en P3 con allowlist exacta.

## Persistencia y migración 106

`algocredito_upgrade_106_algoback_billing_bridge.sql` añade:

- `subscriptions.billing_authority`: default LOCAL_LEGACY, sin conversión a
  AlgoBack de datos existentes.
- `algoback_tenant_links`: identidad externa única, referencia y estado de
  provisioning; todavía no se ejecuta el onboarding.
- `algoback_subscription_links`: identidad externa única y FK compuesto de
  tenant, suscripción y autoridad.
- `algoback_operations`: comando, fingerprint, UUID idempotente cuando aplica,
  correlation ID, estado, intentos, código sanitizado, referencias mínimas y fechas.

Las tres tablas aplican RLS y FORCE RLS. Las identidades reconciliables tienen
FKs compuestos y ON DELETE RESTRICT. Los índices cubren unicidad, historial por
tenant y fecha de retry; no se agrega JSON de cuerpos remotos. Identidad de
operación y resultados finales son inmutables mediante trigger.

Estados: PENDING, IN_FLIGHT, SUCCEEDED, FAILED_RETRYABLE, FAILED_TERMINAL y
RECONCILIATION_REQUIRED. `audit_logs` registra preparación, ejecución y resultado
como evento de sistema con metadatos restringidos; no suplanta al owner.

El esquema requerido es **106**, nunca 107. Las migraciones 1–105 no cambian.
El proceso vigente exige baseline igual al último upgrade. Después de validar
106 se generó `algocredito_baseline_v106.backup` usando el generador existente,
con manifiesto/checksums y restauración real. El test compara su esquema con
105 + 106; instalación nueva conserva solo la fila real `baseline_v106`.

Desplegar primero la migración con el mecanismo existente de migraciones/grants;
después el backend. Mantener LOCAL hasta el cutover aprobado. No ejecutar SQL
del proyecto AlgoBack ni marcar migraciones manualmente como aplicadas.

## Frontera HTTP y ejecución segura

Todo acceso está en `src/modules/subscriptions/algoback/`:
`algoback.client.ts`, `algoback.signature.ts`, `algoback.schemas.ts`,
`algoback.types.ts`, `algoback.errors.ts`, `algoback.repository.ts` y
`algoback.service.ts`. Ningún otro módulo contiene rutas `/api/w/*`.

Se valida entrada con Zod, se serializa POST una sola vez y se firma/envía la
misma cadena UTF-8. GET firma SHA256 de cadena vacía. La firma usa método
uppercase, ruta con querystring exacta y epoch en milisegundos. Timestamp/firma
se renuevan en cada intento; cuerpo e Idempotency-Key permanecen idénticos.

Las respuestas se validan con Zod y se descartan campos desconocidos. Los errores
distinguen transporte, HTTP, contrato, respuesta inválida y resultado incierto.
Logs contienen correlation ID, tenant interno, operación, ruta sin query,
status, código permitido, duración e intento. Nunca headers, cuerpos, errores
crudos del proveedor ni credenciales. No se persisten PAN/CVC/expiración/tokens.

GET admite retries acotados con backoff exponencial, jitter y Retry-After.
POST #1 no se reintenta después de un resultado incierto. #7 y #9 requieren UUID
persistido y hook de intento durable; #6 tiene infraestructura de key pero ruta
bloqueada. Los errores 401/404/409/422 no se reintentan automáticamente. Un 409
ambiguo no se interpreta como cobro confirmado sin contrato verificable.

`AlgoBackBillingService.prepare()` persiste comando, fingerprint y key antes del
efecto. `execute()` toma un advisory lock de sesión, confirma IN_FLIGHT y cada
intento mediante transacciones breves y luego llama HTTP **sin transacción SQL
abierta**. Solo el comando #7 tiene ejecución interna P0; no está expuesto por
HTTP ni programado. Los futuros llamadores deben autorizar actor y usar el tenant
de sesión; no aceptar tenant del body.

Un replay SUCCEEDED devuelve el resultado persistido sin HTTP. Un proceso caído
libera el lock; IN_FLIGHT idempotente retoma con la misma key. Una operación no
idempotente incierta requiere reconciliación. Un fallo del commit local posterior
al éxito remoto no se trata como rechazo del proveedor: queda IN_FLIGHT, nunca
se crea otra key. Los FAILED_RETRYABLE respetan next_retry_at incluso al reanudar.
No hay job de retry automático en P0.

## Bloqueos contractuales / alcance

- POST #1 exitoso con respuesta perdida: recuperación de tenant_id no definida.
  No buscar por email/RNC ni inventar endpoint. Onboarding sigue bloqueado.
- PERSON/empresa sin RNC: no inventar documento. El esquema requiere RNC y existe
  WAITING_FISCAL_ID para fases posteriores; no se crea cliente remoto en P0.
- #6 marcar-pagada: contrato pendiente, no hay payload ni ruta ejecutable.
- Reverso/reembolso de tarjeta: contrato pendiente, no se confunde con #9.
- #9: cliente HTTP validado y probado; servicio de negocio bloqueado hasta contar
  con evidencia de propiedad y tipo de pago manual. Sin ese espejo, no sería
  seguro anular un pago usando solamente un ID remoto.

Los comandos bloqueados quedan RECONCILIATION_REQUIRED, cero intentos y código
explícito. No se almacenan cuerpos para intentar ejecutarlos más tarde a ciegas.
Antes de publicar P1 también deberá confirmarse retención de Idempotency-Key y
formato de resultados originales en 409; P0 no inventa esas garantías.

## Validación reproducible

### Inventario de archivos

Nuevos:

- Backend: los siete archivos `src/modules/subscriptions/algoback/algoback.*.ts`
  enumerados arriba; `src/modules/subscriptions/billing-authority.service.ts`;
  este documento; `test/algoback-client.test.ts`, `test/algoback-config.test.ts`
  y `test/postgres-algoback.test.ts`.
- DB: upgrade/verify 106; `algocredito_baseline_v106.backup`, su `.sha256` y
  `.version` (artefactos generados y restaurados).
- Deployment: `deployment/tests/algoback-p0.test.sh`.

Modificados:

- Backend: `.env.example`, `src/core/config/environment.ts`,
  `src/core/database/migration-check.ts`, `src/core/database/security-check.ts`,
  `src/modules/subscriptions/billing.service.ts`, `billing.repository.ts`,
  `billing-worker.service.ts`, `payment-provider.bootstrap.ts`,
  `payment-provider.port.ts` y `docs/ARQUITECTURA_PLATAFORMA.md`.
- DB: `algocredito_baseline.json`, `README.md`.
- `dist/` regenerado por el build. Sin cambios de fuente Angular, préstamos,
  caja, contabilidad, documentos, jobs genéricos ni migraciones 1–105.

### Comandos

Desde backend, sin cargar `.env` local:

```bash
DOTENV_CONFIG_PATH=/dev/null NODE_ENV=test \
  node --import tsx --test test/algoback-client.test.ts test/algoback-config.test.ts
npx tsc --noEmit -p tsconfig.json
npm run build
```

Desde raíz, con PostgreSQL 17, Node 24 y dependencias backend disponibles:

```bash
bash deployment/tests/algoback-p0.test.sh
bash deployment/tests/clean-install-backup.test.sh
```

El primer script crea cluster/DBs descartables propios: no usa DATABASE_URL del
operador. Prueba 105→106, backfill sin cutover, fallo SQL antes de COMMIT,
reanudación, baseline equivalente, runtime sin BYPASSRLS, dos tenants,
concurrencia, idempotencia, reintentos y bloqueo de motores. Red AlgoBack se
prueba con servidor HTTP local o pasarela sintética; jamás con cobros reales.

Resultados de esta entrega: 108 tests unitarios/arquitectónicos y regresiones;
10 tests PostgreSQL P0; 21 tests del billing local (incluye contenedor), y un
test PostgreSQL Apple/Google: PASS. Typecheck, build y matriz 106: PASS.

Hallazgo fuera de P0: `postgres-plan-limits.test.ts` mantiene cuatro escenarios
fallidos tanto con baseline 105 sin modificar como con 106: espera cupos de
prueba 20 frente al default actual 5, y presupuestos de sucursales/cupos del
catálogo vigente. No se modificaron esos tests ni los límites para ocultarlo.
El test Store existente exige historial directo v85; se validó sobre DB aislada
con historial real 1–106, no agregando una fila ficticia a un baseline.
