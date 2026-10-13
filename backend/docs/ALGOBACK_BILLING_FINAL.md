# Billing web final: AlgoCredito y AlgoBack

## Autoridad y fronteras

En producción `CLOUD`, la única configuración admitida es:

```ini
SUBSCRIPTION_BILLING_AUTHORITY=ALGOBACK
BILLING_PROVIDER=NONE
```

AlgoBack es autoridad de catálogo, precios, suscripción, tarjetas, recurrencia,
conversión USD/DOP y e-CF. AlgoCredito posee el tenant de negocio, la UI, la
proyección de catálogo y estado, los entitlements, el enforcement de límites,
el cliente S2S y la reconciliación.

Las llamadas servidor a servidor usan exclusivamente `/api/w/*`, con API key,
timestamp y firma HMAC. Las credenciales viven únicamente en el entorno
root-only del backend. Sin API URL, modal URL, API key o secreto HMAC, un
arranque `CLOUD` falla; no existe fallback a billing local.

El navegador solicita a AlgoCredito solo una sesión efímera y después consume
`/pago-externo/*` directamente en el origen público de tarjetas de AlgoBack,
con `Authorization: Bearer` y `credentials: omit`. El origen confirmado en
producción es `https://api-dgii.algoback.com`; el GET de métodos devuelve el
envelope `{ success: true, data: [...] }`, donde una lista vacía es válida.
El contrato vigente de alta define los campos superiores del POST de tarjeta;
la estructura exacta de `browserInfo` sigue pendiente de la especificación
entregada con las credenciales. PAN, expiración y CVC no pasan por el backend,
logs, storage ni base de datos de AlgoCredito.

La respuesta oficial de AlgoBack del 2026-10-02 establece una sesión nueva
`elegir_tarjeta` y una lectura directa Browser→AlgoBack de métodos activos
antes de seleccionar plan. La consulta ocurre automáticamente; la UI exige
verificación explícita y un ID coincidente con aptitud fresca de #21. Una
lista vacía es válida; error o metadata insuficiente no habilitan selección.
El backend consulta el endpoint S2S firmado
`GET /api/w/clientes/:tenant_id/metodo-pago` antes de crear o cambiar suscripción; solo
continúa con `apta_para_cobro: true`. El endpoint describe la tarjeta que
AlgoBack cobraría (predeterminada o más reciente activa) y su vencimiento. El
resultado no se persiste ni se acepta desde el navegador. Esta prevalidación y
la creación son dos solicitudes separadas, no atómicas.

La lectura opcional de billing expone esa aptitud sin persistirla. #21 no
incluye verificación server-side; #4 no identifica por ID el método vinculado
y #17 solo marca una predeterminada. Verificación backend, dependencias de
eliminación y sustitución confirmada siguen limitadas por el contrato externo;
no se certifican mediante mocks ni máscaras. Alcance y resultados:
`ALGOBACK_BILLING_P3.md`, selección automática y protección de tarjetas.

Alta directa de tarjeta conserva `agregar_tarjeta`. La eliminación ahora está
documentada como `DELETE /pago-externo/metodos-pago/:id` y exige una nueva
sesión `eliminar_tarjeta`; la ejecuta el navegador con el ID real y delega
restricciones a AlgoBack. Los métodos del tenant se distinguen de
`tarjeta_recurrente`, que procede del GET de la suscripción. La forma exacta
de los campos internos de `browserInfo` sigue pendiente de la especificación
que AlgoBack entrega con las credenciales.

No hay webhooks AlgoBack. Los comandos, lecturas bajo demanda y jobs existentes
reconcilian catálogo, suscripción, entitlements e historial. Una indisponibilidad
de AlgoBack no interrumpe préstamos, pagos de préstamos, caja ni contabilidad.

## Registro y prueba sin contrato en AlgoBack

El registro público crea en una sola transacción usuario, empresa, roles,
membresía de propietario, prueba local (`TRIALING`, plan `TRIAL`), vínculo
`algoback_tenant_links` y el job `ALGOBACK_PROVISIONING`. AlgoBack no se llama
durante el registro: el job da de alta al cliente después, con reintentos.

Mientras la empresa esté en esa prueba y no tenga suscripción AlgoBack
vinculada (`algoback_subscription_links`), rigen los cupos y módulos de la
prueba local y la sesión expone `subscription.billingConfirmation = 'PENDING'`.
Sin esta regla la sesión exigía un entitlement que solo nace al contratar, y
la cuenta recién creada no podía abrir sesión nunca. Con suscripción AlgoBack
vinculada, la ausencia de entitlement confirmado sigue fallando cerrado
(`ALGOBACK_ENTITLEMENT_UNAVAILABLE`) y el estado confirmado es `'CONFIRMED'`.
Un vínculo PENDING vacío preparado antes de #21 conserva la prueba si no hubo
ninguna operación de alta. Un fallo de tarjeta no equivale a contratar ni puede
quitar la prueba; ID remoto o alta intentada/incierta siguen fallando cerrado.
La proyección billing reconcilia tarjeta/ciclo/fecha/importes confirmados por #4,
además del plan/estado. Informe de validación exclusivamente local:
[matriz E2E billing](integrations/billing-e2e-matrix.md).
La confirmación de estado por #4 cierra la marca pendiente únicamente cuando
coincide con activar/suspender/cancelar; un GET antiguo mantiene el bloqueo.

Repetir el mismo registro (correo, usuario, identidad fiscal y contraseña
iguales) no crea nada nuevo: se responde como un inicio de sesión (MFA, horario
y cupos incluidos) y se completan vínculo y job si faltaban. Si la cuenta se
guardó pero la sesión inicial no pudo abrirse, la respuesta es `201` con
`REGISTRATION_COMPLETED_SIGN_IN_REQUIRED`, nunca un error.

## Modos soportados

| Entorno | Autoridad | Proveedor web local | Comportamiento |
|---|---|---|---|
| `CLOUD` producción | `ALGOBACK` | `NONE` | Billing web completo mediante AlgoBack |
| `ON_PREMISES` | `LOCAL` | `NONE` | Suscripciones SaaS remotas deshabilitadas; sin motor de cobro web local |
| desarrollo/pruebas | `LOCAL` o `ALGOBACK` | `NONE` | Fixtures locales o bridge AlgoBack; nunca provider directo |

`LOCAL` se conserva como modo de producto sin integración remota, no como
`LOCAL_LEGACY` ni como motor recurrente. Apple App Store y Google Play conservan
sus verificadores, notificaciones y ledger propios, separados de la autoridad
web. Los pagos de cuotas de préstamos usan el módulo `payments` y tampoco
pertenecen a billing SaaS.

El alta S2S envía siempre `nombre`, `rnc` textual (9 dígitos RNC, 11 cédula,
documento disponible o cadena vacía) y `email_notificaciones`. Las respuestas
400/409 de alta, si ocurren durante una acción sincrónica, muestran el
`message` de AlgoBack al propietario. El job de alta solo conserva un código
seguro; no persiste mensajes remotos. Un 409
`YA_SUSCRITO` se verifica mediante GET antes de vincular el ID existente.
La pantalla muestra precios remotos en USD más ITBIS 18%, cobro en DOP, y
consulta fallos/estado de pago mediante GET de suscripción. La tarjeta nueva
se marca predeterminada tras alta o 3DS, siempre en el navegador.
El propietario puede pedir el primer cobro inmediato con
`POST /subscription/billing/charge-first`. El backend comprueba suscripción
activa, tarjeta recurrente y cobros previos. Cada solicitud usa una operación
durable y reintenta con la misma clave idempotente; un cobro aprobado o
pendiente bloquea una segunda operación inicial. El botón solo se ofrece si
`fecha_primer_cobro` sigue en el futuro en horario dominicano, para no
competir con la corrida automática del día.

## Inventario y decisión final

Desde schema 145, el mismo catálogo y GET de suscripción pueden devolver
`internal_full`: equivalente funcional FULL, precio cero, cinco límites
ilimitados y seis módulos. Solo entra por confirmación de una suscripción real
asignada administrativamente en AlgoBack. Los comandos comerciales rechazan
ese código y una suscripción interna vigente; la UI muestra «Acceso interno»
sin ofertas, tarjetas, cambios/cancelación ni cobro. No exige tarjeta para
confirmar ese vínculo. El entitlement sigue las reglas existentes.
El endpoint interno firmado solo vincula datos remotos ya existentes;
asignación, auditoría remota y exclusión del scheduler requieren AlgoBack.
Contrato, implementación, pruebas y pendientes:
[algoback-internal-plan-design.md](integrations/algoback-internal-plan-design.md).

| Categoría | Piezas | Decisión |
|---|---|---|
| A. Reemplazadas por AlgoBack | Adaptador Azul, bootstrap de provider, cifrado/token local, calendario y worker recurrente, invoices/intentos locales, alta y selección local de tarjetas, `card-return` | Código, rutas, configuración y tablas retirados |
| B. Compartidas con móvil | Intenciones/eventos de compra, verificadores y notificaciones Apple App Store y Google Play | Conservados; no dependen de `BILLING_PROVIDER` ni del motor web retirado |
| C. Históricas/auditables | Migraciones 101–103/106, nombres de alertas históricas y verificadores compatibles con schema 112 | Conservados como historia inmutable; no crean camino ejecutable en schema actual |
| D. Negocio de préstamos | `payments`, métodos de pago de Caja, recibos, conciliación y contabilidad | Fuera de alcance; conservados sin cambios de semántica |

`BILLING_PROVIDER` permanece como detector fail-closed: solo acepta `NONE` en
ejecución. Los valores históricos `AZUL`/`STRIPE` producen fallo de arranque y
nunca inicializan un provider. Solo el primer cobro inmediato está expuesto;
pagos manuales, anulaciones y reembolsos no se ofrecen al cliente.

Endpoints web eliminados: métodos de pago locales, sesiones de registro local,
auto-renovación, invoices y `card-return`. Endpoints conservados: estado,
catálogo, entitlement, lifecycle, reconciliación, historial mirror y creación de
sesión efímera; el navegador usa después `/pago-externo/*` directo contra
AlgoBack. Las rutas de compras y notificaciones Apple/Google permanecen.

## Esquema

Schema 109 eliminó `billing_payment_methods`, `billing_invoices`,
`billing_charge_attempts`, `billing_card_registrations` y funciones/columnas
exclusivas del antiguo motor web. Schema 110 añade el catálogo comercial
definitivo de cuatro planes y conserva los códigos anteriores solo como historia
inactiva. Se mantienen las tablas Apple/Google, las tablas
AlgoBack, `saas_billing_payment_mirrors` como mirror de solo proyección y todas
las tablas financieras de préstamos.

Las migraciones 101–103 y 106 permanecen inmutables como historial. Sus verify
reconocen que, desde 109, las estructuras antiguas deben estar ausentes.

## CSP y CORS

Nginx agrega el origen HTTPS exacto configurado de AlgoBack solamente a
`connect-src` y `frame-src`; no usa comodines ni amplía `script-src`. AlgoBack
debe autorizar en CORS el origen exacto del frontend y permitir el framing
contractual. El CORS del backend AlgoCredito no se amplía para tarjetas.

## Operaciones excluidas

La aplicación no ejecuta directamente Azul, Stripe, renovaciones recurrentes,
tokenización ni verificación local de tarjeta. Los contratos todavía ambiguos
de marcar pagada, reverso/reembolso de tarjeta, PERSON sin RNC y recuperación
automática de un `POST /api/w/clientes` incierto siguen bloqueados; no se
inventan APIs ni reintentos.
