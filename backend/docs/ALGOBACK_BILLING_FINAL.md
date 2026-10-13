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

## Revisión crítica de contratación, cobros y fechas

### A. Activación y consentimiento

Entrada detectada: producto 1.3.27, schema 153, HEAD bac7bf6 y working tree
limpio. La fuente de entrada sí esperaba ConfirmationService.ask antes de
POST /subscription/billing/plan. La ausencia total de diálogo observada en
producción NO se reprodujo en ese código; no se atribuye a un bypass demostrado.
Sí se reprodujo la falta de resumen económico: el diálogo decía «Cambiar plan»
incluso en una contratación inicial y omitía precio, impuestos, total, tarjeta
y fechas. Un diálogo genérico no acredita que el operador conociera esos términos.

Ahora Elegir plan primero consulta un resumen backend por la ruta existente
GET /subscription/billing?previewPlanId=...&previewCycle=... . No crea una
suscripción ni pide un cargo. Reutiliza el catálogo remoto fresco, planIntent
canónico y #21 firmado. La selección de plan/ciclo queda capturada y busy
impide diálogos o comandos concurrentes. La confirmación se titula «Confirmar
contratación» y permite cancelar sin comando comercial.

### B. Evidencia de cobro

El POST web de selección envía #2 POST /api/w/suscripciones; no llama #7
/cobrar. No envía precios ni moneda al proveedor. El primer cobro explícito es
una acción separada que requiere consentimiento e Idempotency-Key durable.
En los simuladores se verificó que abrir/cancelar el resumen no envía #2 ni #7.
Esto NO demuestra ausencia de un cargo real o de efectos internos de #2 en
AlgoBack: no se consultaron pagos de producción ni el scheduler externo.

Tarjeta verificada, suscripción creada, estado externo activa, comando de
cobro aprobado y pago informado completado son evidencias distintas. El
protocolo #7 solo distingue aprobado/declinado, no demuestra captura o
liquidación. #4/#8 exponen completado/pendiente/fallido/anulado en el ámbito
de la suscripción; no se utiliza la verificación/anulación de tarjeta como
pago del plan. Autoridad de acceso/entitlements existente se conserva: no se
activa, suspende ni cancela una suscripción real para reparar esta revisión.

Se reprodujo en copia aislada del método original que un pago remoto pendiente
podía permitir otro primer cobro con operación nueva. Ahora pendiente bloquea
antes de preparar/enviar #7; completado y operaciones locales previas mantienen
sus protecciones. Reintentar una operación durable existente conserva la misma
clave y su mecanismo de recuperación, no crea otra.

### C. Resumen y confirmación

El backend devuelve solo una proyección de lectura: plan, modalidad, precio base
USD del período, tarjeta enmascarada, primera fecha canónica y renovación si
está determinada. Impuesto y total se devuelven null: NO equivalen a cero.
El contrato disponible no tiene cotización previa del total DOP, impuesto,
tasa/rounding de cobro ni prorrateo. El diálogo declara «Importe no confirmado»
y «No cotizado; se confirma por separado», sin fabricar importes.

El POST existente exige expectedSelection con precio base, fecha y método
confirmados; backend los compara contra autoridades frescas antes del comando.
Los valores del cliente son una expectativa, no autoridad monetaria ni prueba
criptográfica de interacción humana. No se presentan como cotización vinculante
externa. Un cambio de precio, fecha o tarjeta rechaza la solicitud para volver
a revisar el resumen. Un comando #2 incierto o una respuesta de plan/ciclo/fecha
contradictoria queda en reconciliación, sin ampliar entitlement por inferencia
ni repetir el alta automáticamente. El ID reconciliable se conserva en el
mecanismo durable existente cuando corresponde.

### D. Suscripciones existentes y cambio de plan

La UI distingue Plan actual, Elegir plan inicial y Cambiar de plan. La selección
no se presenta como otra suscripción. Los cambios web de un vínculo existente
quedan bloqueados también en backend con ALGOBACK_PLAN_CHANGE_REVIEW_REQUIRED:
el contrato #10 informa prorrateo:null después del comando y no permite conocer
previamente importe/efecto/condiciones definitivas. No se inventa prorrateo ni
se elige proximo_ciclo como política nueva.

El adaptador #10 existente se conserva con su cobertura de plan/ciclo,
idempotencia y reconciliación para no reconstruirlo ni destruir recuperación
histórica. La ruta pública web pasa por confirmPlanSelection, que bloquea esa
acción antes de #10. E2E simula un consumidor que falsifica las proyecciones UI;
con Express/autenticación/DPoP reales, la API rechaza el POST y el proveedor no
recibe #2 ni #10. No es un bloqueo exclusivamente visual.

### E. Fechas

planIntent tomaba trial_ends_at en organizations.timezone y lo enviaba como
fecha_primer_cobro sin comprobar que ya hubiese pasado. Esto reproduce la ruta
local capaz de solicitar un primer cobro histórico después del fin de prueba.
La prueba observada de producción no se consultó; también podrían existir
contratos previos o un YA_SUSCRITO que necesiten reconciliación específica.

La creación nueva rechaza fechas pasadas según el calendario RD ya empleado
por el contrato de cobro. No sustituye fechas por hoy, no extiende pruebas ni
reprograma renovaciones. Contratar después de una prueba vencida necesita una
política explícita del proveedor/negocio para la primera fecha: sigue bloqueado
hasta disponer de ella. Las fechas iguales a hoy mantienen su significado
existente; el primer cobro manual no compite con una corrida automática ya debida.

La proyección billing clasifica nextBillingOn como UNKNOWN/OVERDUE/DUE/UPCOMING
en backend. UI mantiene la fecha original y llama «Fecha de cobro vencida» a
una fecha pasada, sin presentarla como una renovación futura. Primer cargo
manual se bloquea ante fecha automática pasada, de hoy, ausente o ante pago
pendiente; las fechas y el historial persistido no se reparan.

#4 no entrega fechas completas de creación/activación/inicio-fin de período en
el contrato consumido. No se reconstruyen esos datos ni calendarios mensual/anual
con sumas de días. Un siguiente cobro anterior al primer cobro solicitado en
una respuesta inicial requiere reconciliación, no aceptación silenciosa.

### F. Importes

La oferta anual y el plan anual actual muestran el total anual del catálogo
como importe principal; el equivalente mensual permanece rotulado como tal.
Antes ambos mostraban principalmente una referencia mensual. Los precios
comerciales no cambian. El resumen usa precios remotos frescos en backend;
no calcula cargos/impuestos ni conversiones en frontend.

Se muestra por separado el importe informado por #4 y se advierte si difiere
del precio base del período. La advertencia no declara que ambos tengan igual
base tributaria/contable y no acredita un cargo. Conciliar importe real exige
moneda/origen/tasa/impuestos y estado de pago verificables del proveedor;
ningún saldo ni importe se modifica para hacerlos coincidir.

### G. Garantías y límites

Verificado localmente: RBAC, tenant de sesión, RLS/runtime, comparación de
identidad remota cuando #4 la incluye, expectativas frescas, bloqueo backend
de cambio no cotizado, comando durable/idempotente, reconocimiento de incertidumbre
y separación tarjeta/suscripción/pago. Un tenant_id explícito incorrecto en #4
antes se aceptaba: RED real PostgreSQL; ahora se rechaza sin reemplazar la
proyección confirmada. Si ese campo se omite, sigue el vínculo por ID existente;
no se inventa evidencia adicional de titularidad.

No verificado en AlgoBack real: efectos internos de #2, scheduler, pago inicial
exigible/gracia, autorización vs captura/liquidación, quote atómico, cambios de
precio entre catálogo y comando, impuesto/FX final, sustitución de tarjeta ni
concurrencia con renovaciones. El usuario confirmó previamente que no dispone
de más documentación. No se inventan endpoints ni se solicita el mismo contrato
nuevamente. Las observaciones reales requieren evidencia externa sanitizada
o consulta autorizada del operador; esta tarea no contacta producción.

### H. Correcciones y compatibilidad

Solo se modifican módulos de suscripción/billing, proyecciones de UI, pruebas y
documentación. No se cambia 3DS, versiones, schema, migraciones, permisos/RLS,
precios, tasas, Financial Core o bases persistentes.

El POST web ahora exige expectedSelection; clientes web antiguos sin resumen
nuevo se rechazan de forma segura. Backend/frontend deben integrarse juntos
en un release posterior autorizado. No se realiza deploy aquí. Las rutas
externas y sus cuerpos permanecen iguales; no hay otro motor de billing.

### I. RED → GREEN y validaciones

- Fecha pasada: RED PostgreSQL enviaba #2; GREEN rechaza antes de enviar, sin
  alta/entitlement y sin ampliar una prueba ya vencida.
- Consentimiento: copia aislada de frontend HEAD reproduce título incorrecto y
  ausencia de resumen (1 FAIL/45 PASS). Fuente final muestra resumen backend;
  cancelar no envía comando, ciclo anual queda capturado y doble clic no duplica.
- Identidad: RED acepta #4 con tenant explícito distinto. GREEN lo rechaza y
  conserva la proyección anterior.
- Cargo pendiente/fecha automática: copia aislada del método de entrada con
  tarjeta recurrente y fecha futura demuestra que se intentaba otro cargo;
  GREEN bloquea antes de #7. Recuperación idempotente existente permanece verde.
- Precio/método cambiados o respuesta #2 incompatible: rechazo/reconciliación;
  no se envía importe ni se confirma entitlement inconsistente.
- Anual/concurrencia: PostgreSQL real confirma precio del período 120 USD del
  fixture remoto y dos solicitudes producen una sola suscripción, ningún #7.
- Cliente manipulado: E2E conserva DPoP/autenticación reales y falsifica solo
  proyecciones de lectura; API 409 y ningún #2/#10 adicional.

Se conservan todos los tests financieros P0 y el flujo 3DS. El primer runner
completo tuvo 958 PASS/2 FAIL/0 SKIP por el fixture nuevo de cargo pendiente
que no tenía tarjeta recurrente, no por un cálculo financiero. Su contexto se
corrigió y las suites definitivas se repitieron; no se cuenta ese intento PASS.
El lector/migraciones/expectativas P0 permanecieron intactos.

### J. Archivos modificados

| Archivo | Responsabilidad |
| --- | --- |
| backend/src/modules/subscriptions/algoback/algoback-provisioning.service.ts | Resumen, expectativas, fechas/identidad, seguridad del primer cargo y guarda web |
| backend/src/modules/subscriptions/billing.controller.ts | Query opcional existente, permiso de resumen y payload de consentimiento |
| backend/test/postgres-billing-matrix.test.ts | Fechas/condiciones, rechazo, anual y concurrencia con runtime |
| backend/test/postgres-algoback-lifecycle.test.ts | Identidad, pago pendiente, fecha automática y adaptador conservado |
| frontend/src/app/features/subscription/models/subscription.models.ts | DTO de lectura/expectativas y clasificación de fechas |
| frontend/src/app/features/subscription/data-access/subscription-api.service.ts | Rutas locales existentes, sin nuevos endpoints de proveedor |
| frontend/src/app/features/subscription/pages/subscription.page.ts | Consentimiento, ciclo capturado, prevención de doble clic y presentación |
| frontend/src/app/features/subscription/pages/subscription.page.html | Contratación vs cambio, anual e inconsistencias visibles |
| frontend/src/app/features/subscription/pages/subscription.page.spec.ts | Resumen/cancelación, ciclo, scope y estados |
| frontend/e2e/billing/billing.e2e.ts | Consentimiento, guarda backend y regresión real de app con proveedor simulado |
| backend/docs/ALGOBACK_BILLING_FINAL.md | Informe canónico de esta revisión |
| docs/PROJECT_STATE.md | Estado parcial y pendientes |
| docs/ARCHITECTURE.md | API interna y frontera externa |
| docs/DECISIONS.md | Consentimiento y bloqueo sin quote previo |
| docs/INVARIANTS.md | Autoridades y protección de comandos |
| docs/TESTING.md | Reproducción y límites de pruebas |

### K. Riesgos y veredicto

PARTIALLY COMPLETED. No se certifica contratación/cobro/fecha/precio real en
producción. Se necesitan reglas verificables de facturación diferida vs pago
inicial, quote de impuesto/FX/total y cambio/prorrateo previo, fechas luego de
prueba vencida y evidencia de captura/liquidación. Las tarjetas verificadas no
sustituyen estas garantías. El bloqueo web de cambio permanecerá hasta contar
con condiciones autorizadas; no se activa otro mecanismo por conveniencia.

No se modificó Financial Core, precio comercial, tasa, impuesto, migración,
schema, versión, permiso/RLS ni base persistente. HEAD y trabajo paralelo se
preservan. No commit, push, tag ni deploy. No READY FOR PRODUCTION.

### Resultados finales del código evaluado

| Suite | Resultado |
| --- | --- |
| Frontend suscripción focalizado | 136 PASS, 0 FAIL |
| Frontend completo verify:full | 1297 PASS, 0 FAIL |
| Backend completo test:build | 987 PASS, 0 FAIL, 193 SKIP |
| PostgreSQL focalizado lifecycle/billing | 43 PASS, 0 FAIL, 0 SKIP |
| PostgreSQL completo oficial | 961 PASS, 0 FAIL, 0 SKIP |
| Billing E2E Chrome | 44/44 PASS local |
| Billing E2E WebKit móvil | 44/44 PASS local |
| PostgreSQL billing runtime de los E2E ejecutados | 19/19 PASS en cada clúster efímero |
| Backend/frontend typechecks | PASS |
| Arquitectura backend/frontend | PASS; backend dentro de test:build, frontend 558 archivos |
| Builds de producción backend/frontend | PASS |
| git diff --check | PASS |

Los 193 skips del runner backend son raíces PostgreSQL condicionales ejecutadas
por separado (192) y Dart sin proyecto Mobile (1); no se cuentan como PASS.
El runner completo incluye las suites financieras existentes sin cambiarlas.
Las fuentes financieras certificadas y las migraciones son idénticas a entrada.
Se preservó el source 3DS y su cobertura, incluyendo éxito/rechazo/cancelación,
expiración, confirmación pendiente y Method/Challenge en Chrome/WebKit móvil.
La simulación de cobros no acredita un cobro bancario real ni Safari físico.

La pasada de PostgreSQL 960/960 antes del caso anual adicional se conserva como
resultado intermedio; la evidencia definitiva es 961/961 tras incluirlo. No se
sustituyen suites completas por conteos anteriores.

## Contratación pagada — contrato operativo confirmado

### A. Causas comprobadas y baseline

Producto de entrada 1.3.27/schema153, HEAD bac7bf6, 16 archivos modificados
preservados. El flujo createSubscription terminaba tras #2, guardaba un
entitlement activa y no invocaba #7. planIntent tomaba trialEndsAt para
fecha_primer_cobro. La confirmación local existía, pero solo describía la
creación, no una autorización de cobro inicial. La fuente local ya bloqueaba
otras altas de un vínculo existente; no se reprodujo una contratación adicional
en ese estado. La observación productiva no se atribuye a esta fuente sin
evidencia de su build. No se consulta ni regulariza el incidente real.

### B. Flujo anterior y corregido

Antes: resumen → #21 → #2 → snapshot activa, sin cobro.
Ahora: resumen/consentimiento → catálogo y #21 frescos → #2 sin fecha ni precio
en el body → vínculo y operación inicial durables → #7 con clave estable →
#4/#8 → autorización backend únicamente tras la aprobación correlacionada.
#2 no es pago; tampoco lo es la verificación 3DS/DOP10 anulada.

### C. Operaciones reutilizadas

#2 POST /api/w/suscripciones; #7 POST /api/w/suscripciones/:id/cobrar;
#4 GET /api/w/suscripciones/:id; #8 GET /api/w/suscripciones/:id/pagos.
Cancelación por adaptador existente de estado, POST
/api/w/suscripciones/:id/estado, accion=cancelar (sin motivo añadido en la
compensación automática). No se inventa un endpoint, quote, callback o webhook.

### D. Política de cobro inicial

Mensual/anual usan el precio del catálogo autorizado y la expectativa confirmada.
Respuesta #2 de otro plan/ciclo/tenant, importe base distinto o fecha pasada
no autoriza cobrar ni activar: queda en reconciliación. Fecha inmediata se
omite según contrato confirmado; fechas de renovación provienen de #4.
No se reprograman ni simulan cobros/renovaciones del proveedor.

### E. Idempotencia

Se persiste CHARGE_SUBSCRIPTION con la misma correlación de CREATE_SUBSCRIPTION,
target verificado y clave del backend dentro de la transacción que confirma #2.
El HTTP empieza después del commit. Locks existentes evitan altas concurrentes;
la operación monetaria conserva su lock/claim y key ante reintento o caída.
Recargar/reconcile solo leen. Resolver cobro pendiente pide consentimiento y
recupera el mismo UUID/key por charge-first existente. Nunca se genera otro
UUID desde el navegador para esa recuperación. La garantía remota depende del
contrato Idempotency-Key de AlgoBack; su ventana de conservación no se amplía
ni se certifica localmente.

### F. Rechazos e incertidumbre

Resultado validado declinado se conserva y solicita cancelación. #4 verifica
la respuesta: cancelada_pendiente o una lectura/cancelación fallida se muestran
pendientes, sin habilitar acceso. Un resultado perdido, inválido, HTTP sin
resultado verificable o #8 inaccesible no se convierte en rechazo ni provoca
compensación automática. Mientras el pago está incierto se rechaza cambio de
estado. YA_SUSCRITO se consulta y registra revisión terminal local: no dispara
un cobro del contrato previo ni ofrece su recuperación monetaria.

### G. Fechas y precios

No se reutiliza trialEndsAt ni se reemplaza una fecha histórica por hoy.
La UI confirma que el primer cobro corresponde a la contratación; no inventa
un calendario mensual/anual. Se usa priceYearly completo, nunca un equivalente
mensual redondeado para facturar. No se envían importes de prueba desde la app.
El proveedor congela el precio al crear; #4/#8 conservan montos, moneda y
metadata oficial disponible. El catálogo puede cambiar después: el comando de
cobro/recovery no lleva un precio recalculado.

El resumen informa precio base y política ya documentada de USD + ITBIS18%,
cobro DOP a tasa del proveedor. taxAmount/totalAmount siguen null: no existe
cotización vinculante previa DOP/FX en el contrato disponible. No se promete
un total calculado localmente. Esto sigue siendo dependencia externa.

### H. Activación y compatibilidad

El gate vive en subscription-policy.service: aunque #2/#4 o el snapshot estén
activa, features/cupos/escrituras de pago permanecen UNAVAILABLE hasta que la
operación inicial sea SUCCEEDED/APPROVED y el mismo paymentId esté completado
en el mirror #8 del tenant/vínculo. Un pago ajeno o anulado no basta.
El snapshot conserva el hecho remoto; no se falsifica suspendida en AlgoBack.

La guarda prospectiva se identifica por el par durable correlacionado nuevo.
No reinterpreta contratos históricos/importados ni el plan interno remoto,
no hace backfill y no cobra/cancela/regulariza el incidente real. Su estado
previo necesita revisión autorizada aparte; no se afirma que quedó reparado.

API añade initialPayment y, solo si es recuperable, initialChargeOperationId.
El UUID de operación no es una credencial ni una sesión. expectedSelection
para altas inmediatas exige firstChargeOn=null; API y web deben actualizarse
juntas. Los vínculos vigentes siguen mostrando Plan actual y cambios bloqueados
hasta contar con condiciones/prorrateo verificables. 3DS no cambia.

### I. RED/GREEN y regresiones

RED PostgreSQL: la implementación anterior rechaza el resumen de una empresa
con prueba vencida por una fecha tomada de trialEndsAt; 7 escenarios fallan.
La fuente y la matriz previa confirman que no existía #7 después de #2.
GREEN focal: 54/54, cero omisiones, con proveedor simulado. Se prueba acceso
bloqueado dentro del intento #7, aprobación mensual/anual, rechazo/cancelación,
unknown sin replay, misma clave en recuperación explícita, pago tardío/ajeno/
anulado, fallo de ledger, cancelación perdida, YA_SUSCRITO, aislamiento y
concurrencia. No se modifican tests financieros P0.

Resultados finales del código, sin reutilizar ejecuciones anteriores:

| Gate | Resultado |
| --- | --- |
| PostgreSQL focal billing/lifecycle/initial charge | 54 PASS, 0 FAIL, 0 SKIP |
| PostgreSQL completo posterior a último cambio funcional | 972 PASS, 0 FAIL, 0 SKIP |
| Financial E2E y suites financieras P0 del gate | PASS |
| Backend completo test:build | 987 PASS, 0 FAIL, 194 SKIP |
| Frontend focal suscripciones | 139 PASS |
| Frontend completo verify:full | 1300 PASS; tipos app/spec, arquitectura y build PASS |
| Billing E2E Chrome | 44 PASS, proveedor simulado |
| Billing E2E WebKit móvil | 44 PASS, proveedor simulado |
| PostgreSQL runtime no propietario de cada harness E2E | 20 PASS, 0 FAIL, 0 SKIP |
| Contratos cliente/boundary e integridad de migraciones | 52 PASS, 0 FAIL, 0 SKIP |
| Backend arquitectura | 5 PASS |
| Backend typecheck/build producción | PASS |
| git diff --check | PASS |

Backend test:build omite 193 raíces PostgreSQL por diseño (ejecutadas en su
suite efímera completa) y una prueba móvil porque no existe Dart en este
checkout. No se presentan estas omisiones como PASS. La suite PostgreSQL final
no omite casos y verifica el código posterior a la guarda prospectiva. Browser
simulado no certifica Safari/pasarela bancaria reales ni una liquidación real.

Se registraron fallos intermedios reales: aserción E2E de texto antiguo de
resumen; timeout en Method; y JSON truncado al coincidir lectura/escritura del
archivo del simulador. Se ajustó el texto conforme al contrato aprobado y la
escritura del harness a reemplazo atómico; no se debilitó la prueba 3DS ni
se modificó su componente. Una ejecución posterior completa es la evidencia
final, sin ocultar esas incidencias. Todas las operaciones son sintéticas.

### J. Archivos y alcance

Backend: algoback-provisioning.service/repository (orquestación, correlación,
lectura y gate monetario); algoback.schemas (fecha y motivo opcionales de
contrato); billing.controller (expectativa de alta inmediata);
subscription-policy.service (autorización efectiva).
Frontend: subscription.page.ts/html/spec (consentimiento, resultados, recovery);
subscription.models y subscription-api (campos compatibles).
Pruebas: postgres-billing-initial-charge nuevo; matrices billing/lifecycle,
billing.e2e y billing-e2e-server extendidos. Reemplazo atómico solo en archivos
de estado privados del harness. Docs: informe canónico, ARCHITECTURE, DECISIONS,
INVARIANTS, PROJECT_STATE y TESTING. Se preservan los cambios de entrada.

### K. Dependencias externas

Cotización final previa DOP/FX/impuestos, precio de sustitución/prorrateo,
verificación/binding por ID de tarjeta y retención de claves siguen limitados
al contrato disponible. #21 informa aptitud, no un atributo verificado; se
preserva la comprobación UI existente sin afirmar garantías remotas ausentes.
No se certifican banco real, liquidación independiente, scheduler productivo
ni regularización del contrato real.

### L. Riesgos y veredicto

PARTIALLY COMPLETED: el flujo nuevo impide acceso pagado sin el cobro aprobado
y corroborado; el resumen final DOP y las condiciones de cambio de plan no
pueden completarse con endpoints/atributos inventados. La revisión del incidente
real permanece separada. No declarar READY FOR PRODUCTION.

Financial Core PROTECTED: sin cambios de semántica, migraciones, precios,
versión, permisos/RLS, bases persistentes, cargos reales, commit/push/tag/deploy.
Comparación contra entrada: ningún path del inventario protegido ni database/
fue modificado por esta tarea.
