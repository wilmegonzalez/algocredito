# Billing web final: AlgoCredito y AlgoBack

Estado contractual vigente: [API W actualizada](integrations/algoback-api-w-updated-contract.md).
El contrato proporcionado13-10-2026 sustituye las conclusiones anteriores de falta
de contrato para alta reutilizada, #10 y administración de tarjetas. Las secciones
anteriores conservan contexto y evidencia histórica; no deben usarse para negar
operaciones ahora documentadas. Disponibilidad remota y ambigüedades específicas
se clasifican por separado.

Herramienta operativa vigente: [recuperación auditada y vuelta a contratar](integrations/billing-cancellation-recovery-operator.md).
El build backend incluye el cliente firmado para inspección, preparación,
propuesta y aprobación. Sustituye la limitación anterior de ausencia de cliente
operativo; conserva las credenciales de plataforma y revisión independiente.

Caso histórico impagado y terminado: [comprobación terminal y vuelta a contratar](integrations/billing-terminal-unpaid-recovery.md).
Las lecturas oficiales pueden cerrar exclusivamente el bloqueo técnico de una
petición antigua finalizada HTTP200/response-invalid, con contrato EXPIRADA,
alta_pagada:false y pagos vacíos verificados. No confirman aquella cancelación.
La revisión administrativa continúa para los casos que no acreditan esa vía.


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

En esta etapa anterior la guarda prospectiva se identificaba por el par
durable correlacionado nuevo. La recuperación de ciclo de vida documentada
abajo amplía la protección a contratos históricos/importados. No se hace
backfill ni se cobra/cancela/regulariza el incidente real. Su estado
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


## Billing recovery & subscription lifecycle — recuperación focalizada

### A. Causas comprobadas y baseline

Entrada limpia main/8664bbc; backend/frontend 1.3.28; baseline/schema del
repositorio 153. No se consultó el schema ni logs productivos. La suscripción
real indicada por el usuario no fue modificada; su importe temporal es
intencional. No se cambian precios ni se presume que la máscara histórica sea
una tarjeta vigente.

El comando de cambio de estado conserva la operación durable, pero su catch
sobrescribía la etapa STATE_CANCELAR_PENDING con CHANGE_STATE. La consulta #4
actualizaba estado y fechas sin resolver el bloqueo de la operación incierta.
La guarda del segundo intento detectaba RECONCILIATION_REQUIRED y devolvía 409.
El gate monetario anterior solo protegía altas correlacionadas nuevas: vínculos
históricos ACTIVE podían conceder derechos sin pago aprobado. La exención del
plan interno también dependía de una proyección que podía ir detrás del snapshot.

La apertura web comprobaba tarjetas creando una sesión #12 elegir_tarjeta,
incluso después de cancelar. El backend rechazaba estados terminales por
contrato; la UI convertía esa restricción en un fallo genérico y mantenía la
máscara sin identificar su carácter histórico. La presentación de cancelación
programada no comprobaba que el corte ya hubiera pasado ni el acceso efectivo.

### B. HTTP 502 y 409

La causa exacta del 502 productivo no es demostrable sin su respuesta sanitizada
ni logs correlacionados: puede ser transporte o validación del adaptador. No
se atribuye al proveedor un payload no observado. En simulador se reproduce
#5 aplicado remotamente cuya respuesta es 502; el segundo intento devuelve
409 sin enviar otro #5. El defecto local confirmado es la falta de resolución
posterior del comando durable, no el hecho de rechazar su repetición.

### C. Reconciliación

La intención nueva se audita junto al claim, antes de HTTP. #4 debe confirmar
suscripción/tenant y el estado compatible con la acción. Se usa el lock
subscription-command existente. Para operaciones previas se coteja el
fingerprint inmutable contra los cuerpos estándar del controlador (motivo
conocido) y el cuerpo sin motivo de la compensación. Un motivo/payload
histórico desconocido no se adivina.

Migration106 impide editar operaciones terminales RECONCILIATION_REQUIRED.
Se preserva el original y se añade ALGOBACK_STATE_RECONCILED al audit_logs
canónico. La consulta de pendientes solo excluye esa resolución para el tenant
UUID exactos; no se borra ni reinicia la operación. Operaciones todavía mutables
pueden finalizar SUCCEEDED por esa evidencia. #4/catálogo y snapshot se confirman
antes de consultar #8: un fallo posterior de pagos no restaura acceso cancelado.
Reconcile/GET no repiten #5/#7; cancelar cuando #4 ya confirma cancelada es no-op.
Una intención histórica desconocida permanece bloqueada para revisión autorizada.

### D. CANCELADA, acceso y fechas

cancelada es final: «Tu suscripción fue cancelada». cancelada_pendiente conserva
su significado remoto, pero una fecha vencida o canWrite=false no promete
servicio futuro. No se alteran fechas de AlgoBack. ACTIVE, 3DS verificado y
pago de suscripción son hechos distintos.

Todos los vínculos comerciales, históricos/importados incluidos, requieren
operación CHARGE_SUBSCRIPTION SUCCEEDED/APPROVED y su mismo paymentId completado
en el mirror oficial #8, con tenant/vínculo coincidentes. Si existe alta nueva
correlacionada, sigue exigiéndose ese par. Sin evidencia, features/limits y
escrituras pagadas quedan UNAVAILABLE, manteniendo lectura y rutas de recuperación.
El plan interno gratuito vigente es la única exención; el snapshot confirmado
prevalece sobre una etiqueta antigua del vínculo. No hay cobro retroactivo,
backfill ni modificación de registros históricos.

### E. Payment sessions

La apertura de cuentas vinculadas usa GET billing y #21 firmado; no emite #12.
Las capacidades canList/canAdd/canDelete/canMakeDefault vienen del backend y el
POST vuelve a confirmar #4 antes de emitir tokens. Estado terminal, pendiente
o desconocido mantiene protegidas las operaciones. 409 de setup se muestra
como restricción de negocio y no provoca bucles automáticos.

La prueba de registro sin vínculo conserva el precheck existente: #13 sí
necesita #12 elegir_tarjeta según el contrato disponible. No se inventa una
consulta server-side de lista completa ni una autorización de sesión después
de cancelar. La consulta #21 funciona sin sesión de alta y aporta solo el
método seleccionado, máscara, vence y aptitud; no afirma verificación 3DS.

### F. Tarjetas

Se separan lista no consultada, lista vacía, error, gestión restringida, método
seleccionado #21 y referencia histórica #4. La UI no considera una máscara
histórica disponible para contratar. La regresión adicional confirma que #4cancelada retira acceso de una cuenta
previamente pagada aunque #8 falle después. Una tarjeta seleccionada apta no habilita
por sí sola un alta vinculada ni sustituye el contrato vigente.

### G. Eliminación y sustitución

El backend no emite proposito eliminar_tarjeta para un contrato vinculado,
incluso si el consumidor llama directamente: falta ID de vinculación y estado
de obligaciones por tarjeta. No se permite eludirlo por UI. Para cuentas sin
vínculo se preserva el mecanismo previo y sus controles remotos; no se certifica
una garantía por tarjeta que AlgoBack no haya documentado. Tarjetas independientes
en un contrato vinculado también quedan protegidas por falta de evidencia, una
limitación explícita. #17 predeterminada no sustituye la tarjeta de renovación.

### H. Cambios mínimos y existing-first

Se reutilizan repositorios/proyecciones/locks/operaciones durables, auditoría,
#4/#8/#21, rutas de recuperación, RBAC y el componente de tarjetas existente.
Se extienden DTOs de lectura y mensajes; «Actualizar estado» reutiliza el
endpoint reconcile autorizado y luego recarga la vista. No hay nuevas rutas, tablas, migraciones
ni procesos financieros. El precio mostrado de una contratación usa external_amount
congelado; una diferencia de catálogo es informativa, sin alterar el importe.

Archivos funcionales: algoback-provisioning.repository.ts y service.ts;
subscription-policy.service.ts; subscription.middleware.ts;
subscription.models.ts; subscription-presentation.ts; subscription.page.ts/html;
algoback-payment-methods.component.ts/html. Pruebas: postgres-billing-recovery
nuevo y helper approved-billing-payment; fixtures de catálogo, refresh,
lifecycle y internal-full-plan; specs de página y componente. Los fixtures
comerciales ahora acreditan pago simulado legítimo sin relajar límites, RLS ni
asserts financieros. Ninguna prueba P0 fue modificada.

### I. RED/GREEN y regresiones

RED inicial PostgreSQL: derechos históricos indebidamente habilitados;
operación de cancelación perdida sin resolución; capacidades de tarjetas ausentes.
RED adicional: snapshot comercial con vínculo antiguo internal_full habilitaba
escritura sin pago. GREEN focal final: 89 PASS, 0 FAIL, 0 SKIP.

Se prueba 502→409→#4cancelada sin segundo #5; operación terminal preservada y
resolución auditada; fingerprint estándar frente a intención desconocida;
aprobación+mirror frente a anulación; exención interna desactualizada;
#21 solo lectura sin sesión para cancelada; denegación de tokens de setup/delete;
aislación por tenant. Frontend cubre estados terminales/fecha pasada, máscara
histórica, bloqueo sin reintento y apertura vinculada sin sesión. RED adicional:
no existía acción visible «Actualizar estado»; GREEN la acción reutiliza POST
reconcile, sin #5 ni sesión. El E2E cancelada exige cero mutaciones remotas
al actualizar estado. Las matrices
previas y E2E cubren RBAC/DPoP, pagos inciertos, concurrencia y regresión 3DS.

| Gate final | Resultado |
| --- | --- |
| PostgreSQL focal recovery/initial-charge/lifecycle/catalog/internal | 89 PASS, 0 FAIL, 0 SKIP |
| PostgreSQL completo final (incluye última regresión de cancelación/#8) | 981 PASS, 0 FAIL, 0 SKIP |
| Financial E2E/P0 incluidos en las suites canónicas | PASS; pruebas protegidas intactas |
| Backend completo test:build | 987 PASS, 0 FAIL, 195 SKIP |
| Frontend focal suscripciones | 145 PASS |
| Frontend completo verify:full | 1306 PASS; tipos app/spec, arquitectura y build PASS |
| Backend build/typecheck | PASS |
| Contratos cliente/boundary, migration integrity y arquitectura backend | 57 PASS, 0 FAIL, 0 SKIP |
| Billing E2E Chromium final (incluye Actualizar estado sin POST remoto) | 44 PASS; proveedor simulado |
| Billing E2E WebKit móvil final | 44 PASS; proveedor simulado |
| PostgreSQL runtime no propietario de cada harness Billing E2E | 20 PASS, 0 FAIL, 0 SKIP |
| git diff --check y alcance protegido | PASS |

Backend test:build omite194 raíces PostgreSQL condicionales (ejecutadas en el
runner efímero completo) y Dart ausente; no se cuentan como PASS. La última
extensión frontend añade solo la acción de lectura y su prueba; backend/SQL
no cambiaron después de la suite PostgreSQL completa. No se modifican datos
ni guardas financieras. Chromium/WebKit usan simulador y no certifican Safari
físico, pasarela bancaria real ni efectos productivos.


Incidencias intermedias conservadas: intento de editar terminal produjo23514
ALGOBACK_OPERATION_FINAL (se abandonó, sin cambiar guardas/migraciones); fixtures
comerciales sin evidencia de pago dejaron de representar clientes elegibles;
el simulador del cambio interno/comercial no contemplaba GET_PAYMENTS; y la
capacidad inicial de prueba bloqueó un caso E2E. Se corrigieron el enfoque y
fixtures respetando contrato. No se omiten casos ni se declaran esos intentos PASS.

### J. Archivos/documentación y protección

Informe canónico actual, PROJECT_STATE, ARCHITECTURE, DECISIONS, INVARIANTS y
TESTING reflejan el contrato extendido. Los informes P2/P3 remiten al contrato
actual para no presentar como vigente la emisión anterior de tokens DELETE. Financial Core PROTECTED: sin cambios
semánticos, permisos/RLS, versiones, schema, migraciones, precios ni bases
persistentes. No commit/push/tag/deploy. Validación bancaria/productiva no ejecutada.


Archivos de esta tarea (entrada limpia; todos los cambios sin commit):

- `backend/docs/ALGOBACK_BILLING_FINAL.md`
- `backend/docs/ALGOBACK_BILLING_P3.md`
- `backend/docs/ALGOBACK_SUBSCRIPTION_LIFECYCLE_P2.md`
- `backend/src/modules/subscriptions/algoback/algoback-provisioning.repository.ts`
- `backend/src/modules/subscriptions/algoback/algoback-provisioning.service.ts`
- `backend/src/modules/subscriptions/subscription-policy.service.ts`
- `backend/src/modules/subscriptions/subscription.middleware.ts`
- `backend/test/helpers/approved-billing-payment.ts`
- `backend/test/postgres-algoback-catalog-refresh.test.ts`
- `backend/test/postgres-algoback-catalog.test.ts`
- `backend/test/postgres-algoback-lifecycle.test.ts`
- `backend/test/postgres-billing-recovery.test.ts`
- `backend/test/postgres-internal-full-plan.test.ts`
- `docs/ARCHITECTURE.md`
- `docs/DECISIONS.md`
- `docs/INVARIANTS.md`
- `docs/PROJECT_STATE.md`
- `docs/TESTING.md`
- `frontend/e2e/billing/billing.e2e.ts`
- `frontend/src/app/features/subscription/components/algoback-payment-methods.component.html`
- `frontend/src/app/features/subscription/components/algoback-payment-methods.component.spec.ts`
- `frontend/src/app/features/subscription/components/algoback-payment-methods.component.ts`
- `frontend/src/app/features/subscription/domain/subscription-presentation.ts`
- `frontend/src/app/features/subscription/models/subscription.models.ts`
- `frontend/src/app/features/subscription/pages/subscription.page.html`
- `frontend/src/app/features/subscription/pages/subscription.page.spec.ts`
- `frontend/src/app/features/subscription/pages/subscription.page.ts`

### K. Dependencias de AlgoBack

Faltan: lectura completa de tarjetas después de estado terminal; identificador
de método vinculado y obligaciones por tarjeta; operación de sustitución con
confirmación; transición autorizada para nueva contratación posterior a cancelación;
condiciones de conservación/reutilización del vínculo. Contratos históricos con pagos remotos
pero sin la operación APPROVED local asociada permanecen protegidos; no se
fabrica esa evidencia ni se asume el pago desde un estado ACTIVE. Se mantiene el contrato
histórico, no se desvincula para crear otro. Cotización fiscal/FX y liquidación
bancaria independiente siguen sin certificar. No se afirma disponibilidad real
ni protección remota por tarjeta a partir de simulaciones. La denegación de
un token DELETE nuevo en AlgoCrédito no certifica el rechazo directo de #22
en AlgoBack con tokens previos o propósitos distintos: su enforcement requiere
evidencia del proveedor y no se sustituye con un bloqueo visual.

### L. Riesgos y veredicto

PARTIALLY COMPLETED. Correcciones locales de recuperación/acceso/presentación
implementadas; administración completa y nueva contratación tras cancelación
siguen protegidas por dependencias contractuales, no por atajos. No READY FOR
PRODUCTION. La causa productiva exacta del 502 necesita evidencia de diagnóstico.

### M. Propuesta segura de recuperación de la suscripción histórica 926

Solo propuesta; nada ejecutado sobre esa suscripción ni tenant productivo:

1. El operador autorizado consulta #4 y #8 para los identificadores existentes,
   preservando trazabilidad y sin #5/#7 ni otra creación.
2. Tras integrar estos cambios mediante el proceso autorizado, «Actualizar
   estado»/reconcile existente vuelve a leer. Si #4 confirma cancelada y la
   intención original es demostrable, anexa resolución manteniendo el comando
   original. Si el fingerprint no corresponde al cuerpo estándar conocido,
   conservar bloqueo y recuperar evidencia auténtica del payload/intención;
   no borrar operaciones ni falsificar auditoría para desbloquear.
3. Sin pago aprobado, conservar modo consulta y derechos pagados bloqueados.
   No considerar la verificación anulada de DOP10 como pago ni regularizar con
   un cargo retroactivo. Estado cancelada no implica acceso hasta fecha pasada.
4. #21 puede consultar la aptitud del método seleccionado, pero no convierte
   la máscara histórica en lista verificada. Solicitar a AlgoBack un contrato
   de lectura terminal/obligaciones y sustitución antes de gestionar/eliminar.
5. Para contratar de nuevo, definir la transición remota autorizada y la
   conservación del vínculo histórico; luego consentimiento, precio autorizado,
   #2/#7 idempotentes y #4/#8. No ejecutar una nueva alta como recuperación automática.


## Revisión posterior al Prompt 1 — contratación y contratos pendientes

### Alcance y revisión del código vigente

Se revisaron las correcciones de recuperación de la etapa anterior antes de
extender pruebas. Entrada main/8664bbc con27 archivos modificados/nuevos de esa
etapa; producto1.3.28 y baseline153 detectados en los manifiestos actuales.
No se tomaron resultados anteriores como nuevas ejecuciones. No se consultó
producción ni se alteró la suscripción926, precios temporales, datos persistentes,
permisos/RLS, versión/schema o Financial Core.

La revisión sigue la ruta pública: subscription.page.changePlan solicita
preview, pide confirmación y solo entonces llama billing.controller →
confirmPlanSelection. El backend repite el preview y verifica condiciones;
createSubscription confirma catálogo/método, serializa el alta y persiste
CREATE y CHARGE correlacionados antes de #7. La clave monetaria es durable.
#4 confirma suscripción/tenant; #8 conserva su pago oficial. El guard de acceso
exige APPROVED y el mismo paymentId completado, incluso con ACTIVE y snapshot
fresco. Declinado permite compensación; unknown no provoca otra alta/cancelación
ni otra clave. La recuperación explícita reutiliza la operación existente.

Se preservan íntegramente: resolución auditada sin reescribir la operación
terminal, interpretación de cancelada, corte pasado sin promesa de acceso,
gate histórico/no pago y exención interna vigente, apertura vinculada sin
sesiones de tarjeta, máscara histórica separada y bloqueo backend de tokens
DELETE sin garantías. No se encontró un motivo demostrado para duplicar o
reimplementar esas correcciones. No se cambió código funcional.

### Estados y alcance contractual comprobado

| Situación | Operación autorizada actualmente | Evidencia / límite |
| --- | --- | --- |
| Empresa provisionada, sin contrato remoto, prueba vigente y método apto | Confirmar → #2 → #7 → #4/#8 → acceso confirmado | Contrato operativo del usuario; matriz anual/concurrencia y E2E simulados |
| Misma situación, prueba local vencida | Alta inmediata mensual/anual, sin fecha tomada de trialEndsAt | Casos monthly/annual con prueba vencida en PostgreSQL; no equivale a contrato externo cancelado |
| Contrato comercial existente ACTIVE | Lectura, cancelación/reanudación permitida por su contrato y estado; nueva contratación/cambio web bloqueados | Preview CHANGE/canSubmit=false y rechazo backend; no se inventa prorrateo |
| cancelada_pendiente | Estado/corte y acceso según evidencia de pago; reanudación explícita existente cuando corresponde | No es nueva alta ni cancelación final; no se extiende acceso con fecha pasada |
| CANCELADA final | Lectura/reconciliación; nueva contratación BLOCKED | Falta transición remota verificable y política de conservación del vínculo histórico |
| expirada, suspendida o vencida con vínculo | Lectura y acciones existentes permitidas; no nueva alta independiente | No se elimina el vínculo ni se infiere autorización de #2 desde el enum de respuesta |
| Alta/cobro/cambio de resultado desconocido | Lectura/reconciliación y protección de nuevas operaciones | Nunca otra suscripción o clave monetaria por recargar |
| internal_full confirmado | Administración remota existente | No contratación comercial ni sustitución por el usuario |

Enumerar un estado en algoback.schemas no demuestra que #2 acepte una transición
desde ese estado. La suscripción cancelada conserva su vínculo y la ruta pública
no crea ni cobra otra, aunque #21 indique una tarjeta apta. Los importes de los
fixtures son sintéticos: no modifican ni reinterpretan el precio temporal real.

### Extensión de pruebas existente

postgres-billing-initial-charge comprueba ahora expresamente el orden #2 antes
de #7 y consulta #8 posterior, además del guard previo al cobro y del acceso
final. postgres-billing-recovery añade al caso CANCELADA la comprobación de
preview bloqueado, confirmPlanSelection409 y cero mutaciones remotas. Se reutiliza
la matriz; no se crea un módulo financiero, flujo ni simulador alternativo.
Se corrigió únicamente el texto contractual que todavía enumeraba
fecha_primer_cobro como campo enviado siempre; schemas/implementación ya eran correctos.

| Nueva ejecución de esta revisión | Resultado |
| --- | --- |
| PostgreSQL focal, incluidos orden de alta/cobro y bloqueo CANCELADA | 89 PASS, 0 FAIL, 0 SKIP |
| Backend completo test:build | 987 PASS, 0 FAIL, 195 SKIP |
| Arquitectura backend | 5 PASS |
| Frontend focal suscripciones | 145 PASS |
| Frontend tipos app/spec, entitlements y arquitectura | PASS |
| Billing E2E Chromium | 44 PASS; proveedor simulado |
| Billing E2E WebKit móvil, primer intento | 23 PASS, 1 FAIL, 20 no ejecutadas |
| Billing E2E WebKit móvil, repetición íntegra sin cambios | 38 PASS, 1 FAIL, 5 no ejecutadas |
| PostgreSQL runtime no propietario, cada harness E2E | 20 PASS, 0 FAIL, 0 SKIP |
| git diff --check | PASS |

Las195 omisiones backend corresponden a PostgreSQL condicional194 y Dart
no disponible1; no son PASS. En esta revisión no se repitieron PostgreSQL
completo, frontend completo ni builds: sus resultados previos permanecen como
evidencia de la etapa anterior, no como ejecución nueva. No cambió código
funcional y se reutilizó el bundle previo para los recorridos de navegador.

Primer WebKit: la aserción .challenge-loading no encontró el indicador en el
challenge lento; el título bancario sí apareció. Quedaron20 casos seriales
sin ejecutar. No se aumentó timeout, omitió escenario ni modificó lógica3DS.
La causa exacta de la desaparición temprana del indicador no está aislada; el
componente oculta ese indicador al recibir load, sin que eso implique aprobación.
Se registra incidencia de presentación/navegador y se repite toda la matriz,
sin atribuirla a cambios funcionales inexistentes en esta revisión.

La repetición pasó el challenge pero falló en K/L/M cancelada: permaneció
visible Cancelar renovación. La captura muestra estado Activa, pese a la
inyección cancelada en el simulador. No se aisló si hubo una carrera del
fixture, una respuesta/proyección tardía o una condición de navegación; no se
atribuye a una causa sin evidencia. Quedaron5 casos sin ejecutar. WebKit global:
FAIL en esta revisión, sin reducir assertions ni modificar sus componentes.
El flujo inicial de creación/cobro/confirmación sí pasó antes de ese fallo, pero
no se declara aprobado todo el ciclo de vida de navegador ni Safari real.
Esta incidencia requiere reproducción dirigida adicional; no se oculta tras
el PASS Chromium/PostgreSQL ni los resultados anteriores.

Archivos extendidos en esta revisión: postgres-billing-initial-charge.test.ts,
postgres-billing-recovery.test.ts; contrato de planes (fecha inicial opcional);
informe canónico, PROJECT_STATE y TESTING. Las correcciones de la etapa anterior
permanecen byte por byte en todo el código funcional. No cambió ningún archivo
del inventario financiero protegido ni database/.


### Preguntas técnicas concretas para AlgoBack

Enviar únicamente por un canal autorizado, sin credenciales ni datos de tarjeta.
Estas preguntas están preparadas; no se enviaron a terceros:

1. **Nueva contratación después de CANCELADA.** ¿Puede #2 crear un contrato
   nuevo para el mismo tenant después de cancelación final, o debe utilizarse
   otra operación existente? Facilitar precondiciones, estados admitidos,
   request/response sanitizados y errores. ¿Devuelve un suscripcion_id nuevo o
   reutiliza el anterior? ¿referencia_externa debe ser nueva
   o conservarse? ¿Cómo se mantiene el contrato anterior y se garantiza una
   única suscripción vigente ante solicitudes simultáneas?
2. **Cancelación final y fecha de corte.** En #4, ¿qué diferencia contractual
   hay entre cancelada y cancelada_pendiente? ¿Qué fecha determina fin de servicio
   y en qué zona horaria? ¿Por qué puede seguir apareciendo proximo_cobro pasado?
   ¿Qué consulta prueba ejecución definitiva cuando #5 terminó con502?
3. **Lista de tarjetas después de cancelar.** ¿#12 elegir_tarjeta y #13 están
   autorizados para un tenant con contrato cancelado/expirado, sin iniciar un
   alta? Si no, proporcionar el mecanismo de lectura existente y su contrato,
   permisos, alcance, vencimiento del token y respuestas de restricción.
   #21 solo contiene un método seleccionado: ¿existe lista oficial completa?
4. **Vinculación y sustitución por ID.** ¿Qué respuesta identifica por ID el
   método realmente vinculado a la suscripción? ¿Qué operación autorizada lo
   sustituye por otra tarjeta verificada y cuándo queda confirmado? Indicar
   atomicidad, idempotencia, lectura de confirmación y conservación de la
   tarjeta anterior ante fallo. Aclarar el efecto de #17 predeterminada.
5. **Eliminación segura y concurrencia.** ¿#22 valida tenant/titularidad y exige
   exclusivamente tokens de propósito eliminar_tarjeta? ¿Qué rechazos aplica
   ante suscripción vigente, cancelación programada, cobro/renovación/reintento
   en curso? ¿Cómo se serializa contra #7 y renovaciones? ¿Puede eliminarse una
   tarjeta independiente y qué evidencia oficial permite acreditarlo?
6. **Reconciliación de cobro perdido.** Para #7 con timeout/502, ¿cómo #4/#8
   relacionan un pago con la Idempotency-Key/operación original? Proporcionar
   estados definitivos/intermedios, demora esperada y ventana de conservación
   de la clave. ¿Cómo se resuelve expiración de esa ventana sin otro cargo?
7. **Verificación y aptitud server-side.** ¿#21 garantiza explícitamente
   verificación, actividad y vigencia de la tarjeta seleccionada, o solamente
   existencia/vencimiento? ¿Qué fuente server-side prueba verificación y cómo
   se impide que una tarjeta deje de ser elegible entre consulta, alta y cobro?
8. **Importe y resultado financiero.** ¿Qué datos oficiales corroboran monto
   congelado, moneda, ITBIS/FX, autorización/captura/anulación y pago final de
   #7/#8? Confirmar que el DOP10 de verificación anulado queda excluido del pago
   de la suscripción. Proporcionar ejemplos sanitizados mensuales/anuales,
   sin sustituir precios temporales ni comerciales del tenant real.

### Veredicto y límites

PARTIALLY COMPLETED. Flujo inicial local verificado con simulador; las cuatro
dependencias permanecen abiertas. CANCELADA → nueva contratación: BLOCKED.
WebKit móvil: FAIL en esta revisión, por los dos casos de presentación/estado
observados en intentos distintos; causa pendiente de aislar. No se considera
verificado integralmente el ciclo de vida en ese navegador.
Listar completamente después de cancelar, sustituir por ID y acreditar borrado
seguro con obligaciones requieren respuestas verificables del proveedor. No se
implementan endpoints, transiciones, evidencias de pago ni vínculos alternativos.
No READY FOR PRODUCTION. Sin suscripciones/cobros/cancelaciones reales,
sin modificación de926, Financial Core, precios o bases persistentes;
sin commit/push/tag/deploy.


## Reconciliación pendiente tras cancelación y expiración

### Baseline y evidencia disponible

Producto detectado1.3.29, schema/baseline153; entrada limpia main/4408c66.
Se compara contra esa entrada, preservando las correcciones ya integradas.
La respuesta facilitada es GET billing de AlgoCrédito, no el JSON oficial #4.
Acredita estado local expirada reciente y una tarjeta apta, pero no contiene
la operación ni demuestra por sí sola la cancelación formal. No se accedió a
producción ni se modificó926. El monto temporal se conserva sin juzgarlo ni
alterarlo. No hay nueva migración, versión, permisos ni Financial Core.

### Causa reproducida y operación que bloquea

CHANGE_SUBSCRIPTION_STATE que recibe502 queda RECONCILIATION_REQUIRED. Su intención
se conserva en STATE_REQUESTED y, para cuerpos estándar antiguos, fingerprint.
El reconciliador solo cotejaba el último estado: cancelar admite cancelada o
cancelada_pendiente, pero expirada no coincide. Si #4 confirmó cancelada durante
un lock vivo, el reconciliador se aplazó, aunque snapshot/auditoría se guardaron.
Una lectura posterior expirada descartaba esa evidencia y mantenía el bloqueo
indefinido. Se reprodujo con PostgreSQL real, sin equiparar expiración a cancelación.

pendingChange=null describe únicamente un cambio de plan. No descarta una
operación de estado. stateConfirmationPending también consulta operaciones
no resueltas y etapas STATE pendientes. La respuesta anterior no identifica
qué fila productiva está pendiente: la clasificación nueva pendingOperation
muestra STATE_CHANGE o PLAN_CHANGE y su status, sin IDs/secrets. En el caso
reproducido la operación es STATE_CHANGE/RECONCILIATION_REQUIRED; para926 se
necesita contrastar la evidencia autorizada, no inventar esa identidad.

### Condición verificable y corrección mínima

Se conserva el matching actual. Solo para cancelar con estado actual expirada
se busca una cancelada final ya registrada después de la solicitud:

- Intención original válida por auditoría/fingerprint, sin adivinar payloads.
- #4 SUBSCRIPTION_SYNCED cancelada y ENTITLEMENT_CONFIRMED cancelada, misma
  correlación y tenant, unido a su snapshot por entidad/ID.
- Snapshot del mismo vínculo y metadata con el externalSubscriptionId actual.
- Ambas observaciones posteriores a started_at (created_at si no existe).

Se anexa STATE_RECONCILED incluyendo la referencia a esa confirmación. La
operación terminal no cambia; el estado actual sigue expirada. Se limpia el
bloqueo operacional solo si no queda otro comando sin resolver. No se altera
nextBillingOn, precio, pagos ni derechos. Confirmación anterior, programada,
evidencia de otro tenant, intención desconocida o expiración sola no bastan.
Consulta/reconciliación no reenvían #5/#7 ni crean otra suscripción.

### Estados y acciones recuperados

| Caso | Resultado de reconciliación | Acciones |
| --- | --- | --- |
| cancelada actual e intención acreditada | Resolución existente | Lectura autorizada; no cobro nuevo |
| expirada con cancelada final posterior demostrada | READY, stateConfirmationPending=false, pendingOperation=null | Estado/auditoría/consulta recuperados; preserva expirada |
| expirada sin prueba de cancelada | RECONCILIATION_REQUIRED, STATE_CHANGE pendiente | Lectura/reconciliación; sin resolver arbitrariamente |
| cancelada_pendiente | Solicitud programada, distinta de final | Acceso/corte y reanudación sujetos a evidencia/política existente |

En el segundo caso siguen initialPayment=PENDING, canWrite=false y
canChargeNow=false cuando no hay pago aprobado. Las cuatro capacidades de
paymentMethodActions siguen false por el estado terminal expirada y el contrato
pendiente, aunque el comando ya esté resuelto: ese bloqueo es distinto del
bug corregido. #21 sí permite leer el método seleccionado, no una lista completa
verificada. Aptitud de una tarjeta no autoriza cargos, sustitución o borrado.
No se concede acceso desde ACTIVE, 3DS o una verificación anulada.

### RED/GREEN y regresiones

RED: #5 responde502; #4 confirma cancelada con lock ocupado; luego expirada.
Persisten stateConfirmationPending=true y RECONCILIATION_REQUIRED pese a la
confirmación auditable. GREEN: reutiliza el comprobante correcto y termina el
bloqueo sin modificar historia, estado remoto ni emitir otro POST.
La matriz cubre prueba final válida, ausencia de prueba, cancelación programada,
confirmación anterior a solicitud y otro tenant. Los casos negativos siguen
pendientes; la operación original mantiene su status terminal y no se emiten
sesiones. Se amplía el harness Billing E2E canónico con esta matriz, usando el
runtime no propietario y privilegios existentes, sin concesiones nuevas.

| Gate final de esta remediación | Resultado |
| --- | --- |
| RED PostgreSQL | Caso de confirmación perdida bajo lock permanece pendiente |
| GREEN PostgreSQL focal | 94 PASS, 0 FAIL, 0 SKIP |
| PostgreSQL completo posterior al cambio funcional | 986 PASS, 0 FAIL, 0 SKIP |
| Runtime no propietario en cada harness Billing E2E | 34 PASS, 0 FAIL, 0 SKIP, incluida matriz recovery |
| Backend completo | 987 PASS, 0 FAIL, 195 SKIP |
| Arquitectura backend, migration integrity y boundary | 21 PASS, 0 FAIL, 0 SKIP |
| Backend typecheck/build | PASS |
| Frontend completo verify:full | 1306 PASS; tipos app/spec, arquitectura, entitlements y build PASS |
| Billing E2E Chromium | 44 PASS, proveedor simulado |
| Billing E2E WebKit móvil | FAIL: 23 PASS, 1 FAIL, 20 no ejecutadas |
| git diff --check | PASS |

Las195 omisiones de test:build son194 raíces PostgreSQL condicionales (ejecutadas
aparte) y Dart ausente. No se contabilizan como PASS. WebKit falla en
.challenge-loading del challenge lento, caso registrado en la etapa anterior;
no se modifica/omite su aserción ni se retoca3DS para obtener PASS. El estado
funcional de la reconciliación se prueba en PG real y con runtime no propietario,
pero no se declara el gate de navegador WebKit aprobado ni Safari/banco reales.
Financial E2E/P0 del runner global permanecen verdes, sin alterar sus tests.


### Archivos de esta remediación

- backend/src/modules/subscriptions/algoback/algoback-provisioning.service.ts:
  resolución con evidencia retenida y diagnóstico seguro del tipo pendiente.
- frontend/src/app/features/subscription/models/subscription.models.ts: campo
  compatible opcional; sin cambios de la lógica3DS ni permisos visuales.
- backend/test/postgres-billing-recovery.test.ts: RED y negativos específicos.
- deployment/tests/billing-local-e2e.test.sh: misma matriz con runtime no propietario.
- Informe canónico, ARCHITECTURE, DECISIONS, INVARIANTS, PROJECT_STATE y TESTING.

### Límites y recuperación segura

PARTIALLY COMPLETED respecto al incidente productivo: se corrige el bloqueo
reproducido y no se afirma que926 esté resuelta. El DTO enviado no aporta #4
cancelada ni la operación/evidencia reales. Tras una integración autorizada,
la consulta/reconcile existente puede resolverla si cumple los criterios. Si
solo existe expirada, intención desconocida o falta confirmación, conservar
bloqueo y obtener evidencia oficial; no modificar flags, inventar auditoría,
borrar operaciones, cobrar o volver a cancelar como prueba.

Nueva contratación desde un contrato terminal, lista completa de tarjetas,
vínculo por ID/sustitución y garantías de borrado con cobros pendientes siguen
requiriendo contrato verificable de AlgoBack. No se interpreta READY operacional
como autorización de esas acciones. No READY FOR PRODUCTION. Sin modificación
de926, suscripciones/cobros/cancelaciones reales, datos persistentes, Financial
Core, precios, versiones, migraciones, commit/push/tag/deploy.


## Recuperación integral local: resultado de reconciliación y métodos de pago

### A–C. Causa, resultado real y condiciones de resolución

Entrada main/f191ebf limpia, producto1.3.30, baseline/schema del repositorio153.
No se inspeccionó una base persistente ni producción. El JSON aportado es el
resultado público de AlgoCrédito: HTTP200, STATE_CHANGE/RECONCILIATION_REQUIRED,
expirada y FRESH. HTTP200 confirma que la consulta respondió, no que el comando
terminó. FRESH describe la proyección, no la intención ni la resolución.
pendingChange=null es coherente: se refiere a cambios de plan, no de estado.

La etapa anterior ya recupera una cancelación final registrada después de la
solicitud. Se preserva íntegramente. Un502 puede perder la respuesta de #5;
la segunda solicitud409 protege contra repetir el comando incierto. El caso
real no permite afirmar qué prueba existe en la base de926. EXPIRADA por sí
sola no prueba CANCELADA; chargeable:true de #21 tampoco resuelve el comando.

La intención debe acreditarse por solicitud auditada o fingerprint conocido.
Se reutiliza #4 actual o la confirmación histórica final: SUBSCRIPTION_SYNCED
más ENTITLEMENT_CONFIRMED correlacionado y snapshot inmutable, mismo tenant,
vínculo, ID externo y timestamps posteriores al inicio de la operación. Prueba
anterior, otro tenant, cancelación programada e intención desconocida no bastan.
El original terminal se conserva y se anexa STATE_RECONCILED. No se reenvía #5,
no se convierte expirada en cancelada y no se concede acceso ni cargo nuevo.

### D. Corrección implementada

El reconciliador y la presentación comparten el mismo lector de prueba. Billing
amplía su DTO sin cambiar endpoints con reconciliation {status,reason}:

| Resultado | Condición | Presentación |
| --- | --- | --- |
| COMPLETED / null | No queda confirmación operacional pendiente | Consulta actualizada; no prueba pago o autorización de tarjetas |
| PENDING / REQUEST_CONFIRMATION_PENDING | Comando sin confirmación definitiva o resolución esperando lock | Solicitud pendiente; no repetir |
| PENDING / PAYMENT_CONFIRMATION_PENDING | Operación inicial de cobro recuperable | Pago todavía por confirmar; sin alta/cobro nuevo |
| BLOCKED / EVIDENCE_REQUIRED | STATE_CHANGE terminal incierto, proyección terminal fresca y prueba insuficiente | Revisión de confirmación necesaria; actualizar no garantiza resolución |

El lector compartido evita clasificar una prueba suficiente retenida por un
comando concurrente como evidencia ausente. El repositorio devuelve internamente
la operación completa para verificar intención/correlación; el DTO público solo
expone tipo/status y motivos acotados, sin IDs, payloads o fingerprints.
La UI conserva compatibilidad con respuestas anteriores: stateConfirmationPending
impide el toast de éxito aunque no venga reconciliation. No interpreta HTTP200
como resolución. No agrega otra infraestructura de operaciones/auditoría.

### E. Estados, fechas y precios

Cancelada/expirada son históricos: encabezado, catálogo y botón dicen Plan
anterior; otros planes no ofrecen una contratación no soportada. CANCELADA final
no promete un corte futuro. EXPIRADA conserva su nombre y fecha original.
Cancelada_pendiente conserva las reglas de pago y vigencia existentes.

El monto remoto se presenta como Importe informado por facturación, separado
del catálogo y sin inferir /año o /mes. No acredita cargo, liquidación o total
anual. No se compara con el catálogo para anunciar un error sin conocer la
semántica del campo. US$0.08/US$0.96 temporales no se corrigen ni se consideran
un defecto; no se multiplican ni se cambian precios/monedas/registros.

### F–I. Tarjetas, eliminación, nueva contratación y contratos

| Operación | Fuente/garantía disponible | Estado local |
| --- | --- | --- |
| Método seleccionado y aptitud | #21 firmado con validación de tenant | Consulta independiente; no crea sesión de registro |
| Lista completa | #13 necesita token #12 elegir_tarjeta | Conserva flujo en estados admitidos; terminales bloqueados por contrato insuficiente |
| Agregar | Sesión autorizada y 3DS existente | Solo capacidades backend permitidas;409 no genera bucles |
| Eliminar | ID de vínculo/obligaciones no acreditados para contratos vinculados | Rechazo backend antes de emitir token; no solo visual |
| Predeterminada | #17 existente | No significa sustitución contractual |
| Sustituir vinculada | Contrato por ID ausente | BLOCKED |
| Nueva alta después de cancelada/expirada | Transición y conservación del contrato histórico no documentadas | BLOCKED; no se desvincula ni reutiliza el contrato artificialmente |

Los permisos continúan separados. Sin pago APPROVED y su pago completado #8,
no hay derechos pagados. Altas admitidas conservan Confirmar → #2 → #7 con clave
durable → #4/#8 → acceso. No se reintenta un cobro incierto con otra clave.
Una tarjeta histórica, una seleccionada apta y una lista verificada no son
intercambiables. La UI explica la restricción terminal sin prometer que una
actualización desbloqueará administración. No hay contratos nuevos inventados.

### J. RED/GREEN y validaciones

RED reproducido: HTTP200 pendiente mostraba toast de éxito; plan expirada decía
PLAN ACTUAL; monto remoto anual se utilizaba como precio del período. Otra
prueba reproduce la clasificación errónea de prueba suficiente bajo un lock
como BLOCKED. GREEN exige mensajes correctos, mismo lector de evidencia y
PENDING bajo concurrencia; la matriz conserva los negativos de evidencia.

| Gate ejecutado sobre código final | Resultado |
| --- | --- |
| PostgreSQL focal |94 PASS,0 FAIL,0 SKIP |
| PostgreSQL completo |986 PASS,0 FAIL,0 SKIP; incluye Financial E2E/P0 existentes |
| Runtime no propietario Billing E2E |34 PASS por ejecución,0 FAIL/SKIP |
| Backend completo test:build |987 PASS,0 FAIL,195 SKIP |
| Arquitectura backend/migration integrity/web boundary |21 PASS,0 FAIL/SKIP |
| Backend typecheck/build |PASS |
| Frontend completo verify:full |1309 PASS; tipos app/spec, arquitectura, entitlements y producción PASS |
| Billing E2E Chromium final |44 PASS,0 FAIL; proveedor simulado |
| Billing E2E WebKit móvil final |44 PASS,0 FAIL; proveedor simulado |
| git diff --check |PASS |

Las195 omisiones backend son194 raíces PostgreSQL condicionales (ejecutadas
aparte) y un caso Dart porque el cliente móvil no está en este checkout. No
se contabilizan como PASS. El primer PostgreSQL global en fase RED detectó la
clasificación incorrecta de prueba suficiente bajo lock; la ejecución final
posterior al cambio es la evidencia GREEN indicada. No se reducen assertions.

Navegador: primer diagnóstico WebKit pasó Challenge/cancelada, pero falló en
suspendida: la pantalla conservó Cancelada (39 PASS,1 FAIL,4 no ejecutadas).
Repetición con comprobación de que el simulador conserva el estado inyectado:
44 PASS. Es intermitente; no se demostró una causa bancaria o del producto.
La hipótesis de carrera entre escritores del simulador no se considera probada.
El diagnóstico de challenge registra solo etapas, sin URLs/IDs/secretos.
No se cambia3DS ni se relajan pruebas. Se preserva el fallo anterior como límite
hasta aislarlo consistentemente; una repetición GREEN no lo borra.

### K–L. Alcance, riesgos y dependencias

| Archivo modificado | Cambio |
| --- | --- |
| backend/src/modules/subscriptions/algoback/algoback-provisioning.service.ts | Lector canónico de prueba compartido y resultado explícito |
| backend/src/modules/subscriptions/algoback/algoback-provisioning.repository.ts | Datos internos de intención/correlación para el lector |
| backend/test/postgres-billing-recovery.test.ts | Resultado y prueba suficiente esperando lock; negativos preservados |
| frontend/src/app/features/subscription/models/subscription.models.ts | DTO opcional compatible |
| frontend/src/app/features/subscription/pages/subscription.page.ts | Toast según resultado, plan histórico y monto informado |
| frontend/src/app/features/subscription/pages/subscription.page.html | Estados, acciones e información coherentes |
| frontend/src/app/features/subscription/pages/subscription.page.spec.ts | RED/GREEN de HTTP200, bloqueo e importe/plan histórico |
| frontend/src/app/features/subscription/components/algoback-payment-methods.component.ts | Explicación de capacidades pendientes/terminales |
| frontend/e2e/billing/billing.e2e.ts | Diagnóstico acotado y validación del estado del simulador |
| backend/docs/ALGOBACK_BILLING_FINAL.md | Informe y recuperación propuesta |
| docs/ARCHITECTURE.md, docs/DECISIONS.md, docs/INVARIANTS.md | Contrato compatible y reglas permanentes |
| docs/PROJECT_STATE.md, docs/TESTING.md | Evidencia local y límites |

Comparación contra entrada:0 cambios en archivos de fuente/tests clasificados
FINANCIAL_CORE_PROTECTED/FINANCIAL_CORE_TEST_PROTECTED; database/, versiones,
lockfiles y permisos sin modificaciones. HEAD permanece f191ebf.
Financial Core: PROTECTED. Financial semantics modified: NO. No cambia 3DS, permisos,
contratos externos, Financial Core, schema, precios ni bases persistentes.

La consulta completa terminal, vinculación/sustitución por ID, obligaciones por
tarjeta y nueva contratación posterior siguen BLOCKED por contrato externo.
Actualizar no fabrica confirmaciones ni prueba autenticidad de un panel humano.
Una prueba con proveedor simulado no valida un banco, Safari real o producción.

### M. Recuperación propuesta para926 — no ejecutada

1. Un operador autorizado revisa de forma privada intención/operación original,
   correlación, IDs, snapshots y auditoría posterior. No se publican identificadores
   adicionales ni se borran registros.
2. Tras integrar el cambio autorizado, utilizar la consulta/reconcile existente.
   Si la prueba canónica coincide, resolver auditadamente conservando expirada y
   los bloqueos comerciales/pago pertinentes. Si falta, mantener BLOCKED.
3. No cobrar, cancelar de nuevo, borrar tarjetas ni crear otra alta para probar.
   No modificar fechas, flags, fingerprints o estados manualmente.
4. No existe un endpoint actual para aceptar prueba externa excepcional de
   cancelación. El enlace administrativo existente no acredita esa resolución.
   Un procedimiento futuro requiere contrato verificable y autorización específica:
   evidencia auténtica preservada con procedencia/integridad, tenant/vínculo/ID,
   intención y tiempo; revisión independiente, permiso administrativo acotado,
   actor/motivo/auditoría y exclusión mutua. Debe anexar resolución específica,
   nunca simular #4/snapshot ni habilitar pago, borrado o nueva contratación.
   Este diseño no se implementa ni ejecuta en esta tarea.

Veredicto de alcance: PARTIALLY COMPLETED. Implementación/pruebas locales se
separan de contratos externos BLOCKED y validación productiva pendiente.
No READY FOR PRODUCTION, commit, push, tag o deploy.


## Recuperación de billing y preparación de validación productiva

### A–C. Causas comprobadas, comportamiento previo y cambio focalizado

Entrada limpia main/a12b5da; producto detectado1.3.31, schema/baseline153.
El código de la etapa anterior está integrado y se preserva. Las capturas ya
muestran Plan anterior y BLOCKED; no demuestran la existencia de una confirmación
histórica utilizable. No se accedió a producción ni a credenciales AlgoBack.

Las causas previamente reproducidas siguen documentadas: #2 no cobra; una alta
histórica omitió #7 y reutilizó trialEndsAt; ACTIVE no prueba pago; un502 incierto
conserva el comando y409 impide repetirlo; EXPIRADA no prueba CANCELADA. Las
correcciones de cobro inicial, acceso, idempotencia y resolución histórica ya
existen. No se vuelven a implementar ni se alteran precios.

Defecto local demostrado en esta revisión: BLOCKED/EVIDENCE_REQUIRED no distingue
si falta intención original o confirmación. El operador no puede identificar la
prueba necesaria con el resultado público. El lector canónico ahora conserva
ese diagnóstico, sin cambiar sus condiciones de aceptación o las escrituras de
resolución. La proyección pública añade missingEvidence opcional y acotado:

| missingEvidence | Qué falta acreditar | Qué hacer |
| --- | --- | --- |
| REQUEST_INTENT | Solicitud original por auditoría/fingerprint conocido | Revisar el registro original; no adivinar un motivo ni repetir la operación |
| FINAL_CANCELLATION_CONFIRMATION | #4 final CANCELADA posterior, correlacionado con snapshot e identidad | Revisar esa confirmación; EXPIRADA, un panel humano o cancelación programada no sustituyen la prueba |
| STATE_CONFIRMATION | Resultado correspondiente a otro cambio solicitado | Revisar el resultado de esa acción; no asumir que fue cancelar |

La UI conserva fallback para respuestas sin el campo. Un pago PENDING se muestra
como Sin pago confirmado: no afirma que no hubo un intento ni que exista un
cobro todavía en curso. No se deduce importe anual de amount ni se modifica la
configuración temporal US$0.96. La nueva prueba de intención activar demuestra
que EXPIRADA no la confirma ni se trata como cancelación.

### D–F. Reconciliación, estados terminales, renovación y contratación

Se reutilizan la solicitud durable, operación inmutable, snapshots y audit_logs.
La prueba válida exige mismo tenant/vínculo/ID remoto, intención conocida y
confirmación posterior a la solicitud. La correlación enlaza #4 y entitlement;
la resolución se anexa auditadamente y conserva EXPIRADA cuando ese es el estado
remoto actual. Ausencia de prueba conserva BLOCKED. Prueba suficiente esperando
un lock conserva PENDING; un200 no significa COMPLETED. La resolución no concede
acceso pagado ni permisos comerciales adicionales.

| Estado/vía | Contrato/implementación actual | Resultado |
| --- | --- | --- |
| Prueba del registro, activa o vencida por fecha, sin contrato remoto | Precheck #13/#21, confirmación, #2/#7/#4/#8 existentes | Alta admitida y probada localmente; no crear otro tenant o trial artificial |
| Activa con pago acreditado | Acceso y cobros conforme al contrato vigente | Se conserva; no permite una segunda alta independiente |
| Cancelada_pendiente con vigencia/pago | Cancelación programada; #5 activar existente | Reanudación limitada a reglas actuales; no nueva contratación |
| Suspendida con evidencia de pago | #5 activar y confirmación #4 existentes | Reactivación autorizada actual; no se extiende a EXPIRADA |
| Cancelada final o expirada vinculada | Falta transición contractual a nueva alta/reanudación | BLOCKED; no reutilizar/desvincular el contrato para simular recuperación |
| Cobro incierto | Operación/clave originales, consulta #4/#8 | Reconciliar primero; no nueva clave, alta o cancelación automática |
| Renovación automática del proveedor | Autoridad AlgoBack y fechas/pagos de lectura | No se ejecuta ni se modifica; no existe aquí un nuevo workflow de renovación terminal |

El vínculo actual y sus snapshots no se sobrescriben para implementar otro
contrato. Una transición futura deberá especificar referencia/idempotencia,
resultado YA_SUSCRITO, conservación de historia y obligaciones pendientes.
No se introduce una migración ni otro motor de suscripciones.

### G–H. Consultas y modificaciones de tarjetas

#21 firmado permite consultar el método seleccionado aun con reconciliación o
estado terminal; valida tenant, aptitud/vigencia y devuelve solo máscara. No crea
una sesión de alta ni informa verificación, vínculo por ID o lista completa.
#13 necesita #12 elegir_tarjeta según la documentación disponible. Se conserva
su uso en estados admitidos, y su bloqueo terminal hasta acreditar ese contrato.
Una lista no consultada no significa lista vacía; la máscara histórica no es una
confirmación actual de disponibilidad.

Agregar, predeterminada, sustitución y eliminación son operaciones distintas.
No se habilitan por chargeable:true. El backend bloquea tokens de eliminación
para contratos vinculados: faltan ID contractual y ausencia de obligaciones
comprobable por tarjeta. No se promete que otras tarjetas independientes puedan
eliminarse sin esa garantía. Cancelación programada conserva protección; cancelar
finalmente no demuestra por sí solo ausencia de cobros/reintentos. #17 no sustituye
el método del contrato. La consulta independiente de #21 permanece disponible;
no se habilita una operación insegura para quitar un409.

### I–L. Cobro inicial, errores, precios, fechas y acceso

Altas admitidas conservan selección → resumen backend → consentimiento explícito
→ revalidación → #2 → #7 con clave durable → #4/#8 → acceso con APPROVED y el
mismo pago completado, tenant/vínculo/operación correctos. La verificación3DS y
su anulación no acreditan pago del plan. Doble clic/resultado incierto no crean
otra operación. Decline definido utiliza #5 y confirma la cancelación; UNKNOWN
no cancela ni reintenta con otra clave. Respuesta tardía no fabrica éxito.

El catálogo remoto y el precio completo anual siguen siendo autoridades. Los
valores temporales/históricos no se corrigen. amount del contrato se presenta
como informado, no como una cotización anual o cargo. Impuestos/conversión se
mantienen según el contrato actual; una cotización definitiva DOP previa no está
documentada y no se fabrica. Altas inmediatas omiten fecha_primer_cobro; no
reutilizan trialEndsAt. La renovación se obtiene del proveedor y una fecha
histórica vencida no se muestra como futura. Acceso pagado sin comprobante válido
sigue denegado, incluso en contratos históricos ACTIVE.

### M. Matriz local de pruebas y RED/GREEN

RED: los casos negativos del lector devolvían solo EVIDENCE_REQUIRED y la UI no
explicaba el registro/confirmación ausentes. GREEN: motivo específico, misma
aceptación/rechazo, historia y guardas. Tres casos UI verifican explicación,
Sin pago confirmado y contratación bloqueada. No se relajan assertions previas.

| Escenarios solicitados | Evidencia local/capacidad real |
| --- | --- |
|1–12: cancelación,502/409, respuesta perdida, CANCELADA→EXPIRADA, prueba válida/ausente/otro tenant, tres resultados | postgres-billing-recovery y SubscriptionPage; original inmutable, sin replay, diagnóstico y negativos |
|13–18: estados, renovación/reactivación, altas | lifecycle/matrix/initial-charge y E2E; reactivación actual comprobada; nueva alta terminal/renovación excepcional BLOCKED, no PASS ficticio |
|19–23: vinculada, independiente, histórica, lectura, borrado | matrix/recovery/E2E: #21 independiente y DELETE vinculado rechazado; independencia terminal/obligaciones remotas no verificables, BLOCKED |
|24: Method/Challenge/confirmación3DS | componente y simulador de navegador; banco real no probado en esta ejecución |
|25–30: aprobado/rechazado/incierto, claves, duplicados, acceso | initial-charge/recovery/financial boundary: #2 antes de #7, #8 después, pago correcto y acceso condicionado |
|31–34: permisos, tenant, concurrencia, UI | PostgreSQL real/RLS, runtime no propietario, locks existentes, escenarios negativos y navegación con DPoP |

| Validación nueva sobre el código final | Resultado |
| --- | --- |
| PostgreSQL focal |95 PASS,0 FAIL,0 SKIP |
| PostgreSQL completo, incluidos Financial E2E/P0 existentes |987 PASS,0 FAIL,0 SKIP |
| Backend focal, arquitectura/migration-integrity/boundary incluidos |113 PASS,0 FAIL,0 SKIP |
| Backend completo test:build |987 PASS,0 FAIL,195 SKIP |
| Frontend focal |151 PASS,0 FAIL |
| Frontend completo verify:full |1312 PASS; tipos app/spec, arquitectura, entitlements y producción PASS |
| Backend typecheck/build |PASS |
| Runtime no propietario en cada Billing E2E |35 PASS,0 FAIL,0 SKIP |
| Billing E2E Chromium |44 PASS,0 FAIL; proveedor simulado |
| Billing E2E WebKit móvil |44 PASS,0 FAIL; proveedor simulado |
| git diff --check |PASS |

Las195 omisiones backend corresponden a194 raíces PostgreSQL condicionales,
ejecutadas aparte, y un caso Dart ausente en este checkout. No se cuentan como
PASS. Esta ejecución WebKit pasó challenge lento y estados terminales; no
reprodujo el fallo intermitente previo ni demuestra su causa. No se retocó3DS,
no se redujeron assertions ni se convierte la evidencia histórica FAIL en PASS.

Comparación de entrada/salida: sin cambios en fuente/tests Financial Core,
database/, permisos, package.json/lockfiles o versión; HEAD conserva a12b5da.
Financial Core: PROTECTED. Financial semantics modified: NO. Solo PostgreSQL
creado/restaurado desechablemente; ninguna base persistente consultada/modificada.

### N. Archivos de esta tarea

| Archivo | Cambio |
| --- | --- |
| backend/src/modules/subscriptions/algoback/algoback-provisioning.service.ts | Diagnóstico estructurado del lector; misma decisión de resolución |
| backend/test/postgres-billing-recovery.test.ts | Prueba exacta ausente y expiración frente a intención activar |
| frontend/src/app/features/subscription/models/subscription.models.ts | Campo opcional compatible |
| frontend/src/app/features/subscription/pages/subscription.page.ts | Explicación precisa y pago sin confirmación |
| frontend/src/app/features/subscription/pages/subscription.page.spec.ts | RED/GREEN de tres causas |
| backend/docs/ALGOBACK_BILLING_FINAL.md | Informe y guía A–D |
| docs/ARCHITECTURE.md, docs/DECISIONS.md, docs/INVARIANTS.md | Diagnóstico compatible y garantías |
| docs/PROJECT_STATE.md, docs/TESTING.md | Estado y evidencia nueva |

### O–P. Contratos faltantes y riesgos

1. Operación/transición posterior a cancelada/expirada: reactivar, renovar o #2
   nuevo; referencia, idempotencia, conservación histórica y prevención de duplicados.
2. #12/#13 para consulta/agregado en estados terminales: propósito, autorización
   independiente del contrato y resultado cuando existen obligaciones.
3. ID efectivo del método vinculado y operación de sustitución confirmada; #17
   predeterminado no basta.
4. Restricciones atómicas de #22 ante suscripción, renovación, cobro o reintento
   y prueba de que una tarjeta independiente no tiene obligaciones.
5. Cotización final DOP previa, cuando el proceso comercial la requiera.

No se espera acceso directo o una respuesta adicional del proveedor para terminar
esta tarea local. Estas dependencias se documentan y se bloquean exclusivamente
sus operaciones. La regresión local no acredita garantías de concurrencia del
proveedor. El fallo intermitente previo de WebKit no se borra de la evidencia;
la ejecución nueva se evalúa por separado, sin modificar3DS por preferencia.

### Q. Recuperación propuesta de926 — no ejecutada

La evidencia disponible describe un vínculo histórico, STATE_CHANGE incierto,
EXPIRADA, falta de pago confirmado y tarjeta seleccionada apta. No prueba la
intención persistida ni el comprobante histórico exigido por el lector. Tras el
despliegue autorizado, el diagnóstico especificará qué falta. Si aparece una
prueba final canónica válida, el reconciliador existente puede anexar resolución;
si no, se conserva BLOCKED. No se modifica926, no se cobra, cancela de nuevo o
elimina tarjetas, ni se altera la fecha pasada.

No existe un mecanismo actual para aceptar excepcionalmente prueba externa de
cancelación. El enlace administrativo firmado no resuelve esa evidencia. Una
futura recuperación requiere alcance autorizado, procedencia/autenticidad,
identidad y timestamps comprobados, revisión independiente, exclusión mutua,
actor/motivo y resolución anexada en auditoría. No puede crear un snapshot/#4
ficticio, borrar el original o conceder derechos. Diseño solamente, sin ruta,
permisos, migración o instrucciones SQL para forzar estados.

### R. Guía para el propietario después de su despliegue manual

#### Etapa A — comprobaciones de lectura

El propietario verifica el paquete/commit que integró y versión visible del
frontend; `GET /api/health/readiness` devuelve versión/schema esperados y salud.
No se fija una versión en el procedimiento. Entrar en Suscripción con la cuenta
correcta y permiso de lectura; conservar evidencia sanitizada, nunca headers,
tokens, PAN/CVC o capturas de formularios sensibles.

Consultar las rutas existentes desde la aplicación autenticada:

- `GET /api/subscription`: acceso, estado y derechos; sin pago acreditado no
  debe habilitar escrituras de pago por un estado ACTIVE histórico.
- `GET /api/subscription/billing?checkPaymentMethod=true`: vínculo, estado remoto
  proyectado, freshness, pendingOperation, reconciliation/missingEvidence,
  initialPayment, capacidades y método seleccionado. FRESH/chargeable no
  significan resolución ni autorización de cobro.
- `GET /api/subscription/billing/payments?page=1`: pagos oficiales proyectados,
  estado/stale; ausencia no autoriza repetir una operación incierta.
- `GET /api/subscription/integration-status`: situación de integración, sin
  compartir secretos. El catálogo sigue visible aun con contratación bloqueada.

Estas son lecturas respecto a AlgoBack: no deben emitir #2/#5/#7, ni una sesión
#12 al abrir una cuenta vinculada. El servicio puede refrescar proyecciones y
anexar auditoría/resolución local con evidencia canónica; no es una lectura SQL
sin efectos de caché. Si se requiere un diagnóstico sin esos refrescos, usar una
revisión administrativa de solo lectura autorizada, no un parámetro inventado.
#21 es solo tarjeta seleccionada; no marcar lista completa como validada cuando
el estado terminal no autoriza #13. Distinguir restricción, error y lista vacía.

Detener esta etapa ante identidad/vínculo incoherentes, respuesta obsoleta,
acceso pagado sin comprobante o acciones inesperadamente habilitadas. Registrar
el resultado; no probar mediante un cargo o cancelación.

#### Etapa B — revisión histórica autorizada

Un operador con acceso legítimo revisa privadamente la operación original y su
solicitud/fingerprint, correlación, fecha de inicio, suscripción/tenant, #4,
audit_logs y snapshots. Contrastar pagos #8 y obligaciones únicamente con fuentes
oficiales. No cambiar la base para completar huecos de evidencia.

- REQUEST_INTENT: falta acreditar la solicitud; revisar su registro original.
- FINAL_CANCELLATION_CONFIRMATION: revisar #4 cancelada final posterior,
  auditoría correlacionada y snapshot del mismo vínculo/ID. Un panel CANCELADA,
  EXPIRADA, prueba anterior u otro tenant no bastan.
- STATE_CONFIRMATION: revisar la confirmación del cambio realmente solicitado.

Una comprobación explícita mediante Actualizar estado/reconcile requiere el
permiso y autorización del propietario; consulta/resuelve el comando existente
si hay prueba válida, sin enviar otra cancelación o cobro. Después comprobar
COMPLETED, stateConfirmationPending=false, pendingOperation=null y resolución
anexada; el original terminal y EXPIRADA deben conservarse. Sin pago aprobado,
el acceso sigue denegado. Las capacidades de tarjetas/contratación pueden seguir
bloqueadas por contrato; no convertir esa restricción en READY manual.

Si permanece PENDING por operación en vuelo, esperar/consultar su resultado,
no repetir la mutación. Si permanece BLOCKED, conservar evidencia y proceder
solo con un mecanismo administrativo verificable y autorizado; ese mecanismo
excepcional todavía no está implementado. En caso de error de red no asumir un
resultado nuevo ni limpiar registros.

#### Etapa C — contratación con autorización expresa

Para926 esta etapa está BLOCKED mientras no exista transición verificable y
conservación del historial autorizadas. No pulsar reactivar/contratar para
ensayar un contrato terminal. Para una alta realmente admitida, el propietario
primero confirma empresa, tarjeta verificada/elegible, plan, ciclo, precio anual
completo del backend, impuestos y condiciones de conversión/renovación. No tomar
amount histórico o equivalentes mensuales como precio definitivo. Si se necesita
una cotización DOP final que el contrato no ofrece, bloquear esa condición sin
inventarla.

Abrir el resumen no debe contratar. Solo el propietario autoriza expresamente
el cargo al confirmar. Ejecutar una vez el flujo existente; comprobar #2 y #7
con la misma correlación y clave estable, luego #4/#8. Nunca compartir claves.
APPROVED debe corresponder a esa suscripción/operación/pago completado; entonces
comprobar acceso y próxima renovación confirmada. Una fecha vencida no se
sustituye por hoy ni autoriza otro cargo. DECLINED sigue el flujo canónico #5 y
su verificación; UNKNOWN requiere consulta/reconciliación, sin otra clave,
contrato o cancelación. No cobrar retrospectivamente926 ni usar una verificación
3DS anulada como pago inicial.

#### Etapa D — registrar el resultado por funcionalidad

Usar por separado: Implementado localmente; Validado con simuladores; Validado
realmente en producción; Pendiente de validación productiva; Bloqueado por contrato
externo. Registrar fecha, versión/commit evaluados, rol autorizado, caso y resultado
sanitizado. Una simulación PASS no prueba bancos, cobros reales, Safari real,
renovaciones o garantías de obligaciones del proveedor.

### S. Resultado por funcionalidad

| Funcionalidad | Implementación/local | Integración real nueva |
| --- | --- | --- |
| Reconciliación con prueba válida y diagnóstico de prueba ausente | COMPLETED dentro del contrato local, validación simulada/PG | Pendiente de validación productiva;926 no intervenida |
| Plan histórico, fechas e importe sin inferencia | COMPLETED local | Pendiente de validar versión desplegada |
| Alta inicial admitida, pago y derechos condicionados | COMPLETED en mecanismos existentes, simulador | Pendiente de validación con cargo expresamente autorizado |
| Método seleccionado #21 | COMPLETED local, consulta independiente | Pendiente de validación productiva |
|3DS | Implementación preservada; simulador | No se declara una nueva validación bancaria real |
| Reactivación ya admitida de contrato pagado | Implementación preservada/probada localmente | Pendiente de validación productiva |
| Nueva contratación/renovación desde terminal | BLOCKED por contrato/transición | No ejecutada |
| Lista completa/agregar en estado terminal | BLOCKED por contrato | No ejecutada |
| Eliminación independiente/sustitución vinculada | BLOCKED donde faltan ID/obligaciones; rechazo backend preservado | Garantías externas no verificadas |
| Recuperación excepcional con evidencia externa | Diseño documentado, no implementado | BLOCKED hasta contrato/diseño/autorización |

Veredicto general: PARTIALLY COMPLETED. No READY FOR PRODUCTION. Sin operaciones
reales, cambios de926, precios/versiones, migraciones, bases persistentes,
Financial Core, commit/push/tag/deploy.


## Evidencia del incidente histórico: HTTP200 rechazado por el consumidor

El propietario aportó resultados de dos consultas de solo lectura del caso926.
El vínculo es visible, estado expirada y una operación STATE_CHANGE permanece
RECONCILIATION_REQUIRED. Inicio2026-10-13T17:28:55.293939Z, finalización
17:28:55.327321Z, un intento, last_http_status200 y
last_error_code ALGOBACK_RESPONSE_INVALID. No hay resultado tipado, evento de
respuesta de cancelación en su correlación ni observación canónica CANCELADA en
las fuentes visibles consultadas. Matching_final_proofs=0. No se intervino la base.

Esto demuestra que el consumidor rechazó la respuesta, no un timeout identificado
como ALGOBACK_TIMEOUT. No demuestra que AlgoBack no ejecutara el comando. El
cliente utiliza RESPONSE_INVALID tanto al no poder interpretar JSON como al
rechazar su estructura/valores. Sin el cuerpo original no se puede determinar
qué campo/formato difirió ni atribuirlo al proveedor, un proxy o el validador.
El código espera success=true y data con suscripcion_id numérico y estado
contractual; valida identidad antes de registrar la respuesta aceptada. No se
modifica ese contrato por hipótesis ni se repite #5 para capturar otra respuesta.

La recuperación completa sigue bloqueada por causas independientes: resolver
STATE_CHANGE no habilita por sí solo nueva alta de un contrato vinculado ni
sesiones/tarjetas en estados terminales. Preview de vínculo existente permanece
CHANGE/canSubmit=false por condiciones comerciales no verificables; sesiones
rechazan cancelada/cancelada_pendiente/expirada y eliminación vinculada continúa
protegida por ausencia de garantías por ID/obligaciones. El modo de solo consulta
sin pago confirmado se conserva; las rutas de recuperación requieren además un
contrato admitido. No se presenta esta situación como una recuperación completada.

La siguiente evidencia necesaria es el cuerpo original sanitizado y Content-Type
de la respuesta a POST /api/w/suscripciones/926/estado en ese instante, obtenidos
de registros conservados o del proveedor, sin repetir cancelación, tokens o
credenciales. Si no se conserva, hace falta un comprobante histórico oficial
verificable y una recuperación auditada autorizada; el resultado200 o EXPIRADA no
lo sustituyen. Para las operaciones terminales sigue faltando la transición de
contratación/reactivación y autorización de lectura/gestión de tarjetas. Esta
revisión no introduce código financiero, migraciones, estados forzados ni
operaciones reales; documenta evidencia aportada por el propietario.


## Cancelación final aceptada y expiración inmediata — corrección local

### Evidencia y límites

El propietario aportó el log local de #5: HTTP200/ALGOBACK_RESPONSE_INVALID,
una sola solicitud, y una captura de investigación de AlgoBack que describe
cancelación seguida de expiración automática porque la fecha final ya había
pasado. El contrato #5 entregado exige success:true, data.suscripcion_id numérico
y data.estado. Ruta y contrato del consumidor coinciden. No se dispone del cuerpo
histórico: no se concluye qué campo falló, ni se normalizan valores supuestos.
Las capturas externas no se insertan como snapshots/confirmaciones ficticias.

### Defecto adicional demostrado y corrección

RED: un simulador #5 devuelve cancelada final válida; #4 ya devuelve expirada.
La operación se registra SUCCEEDED pero changeState responde confirmationPending
true y la proyección deja STATE_CANCELAR_PENDING. GREEN: conserva el recibo #5
aceptado y cierra la indicación pendiente al proyectar el #4 autorizado. Mantiene
expirada y acceso denegado sin pago; no reenvía #5 ni concede permisos de tarjetas.

El lector exige comando SUCCEEDED con intento, tenant/vínculo/correlación iguales,
recibo ALGOBACK_CANCELLATION_REQUESTED con estado cancelada posterior al inicio y
el último STATE_CHANGE del vínculo. Se registran además operationId e ID externo
en el recibo y result_subscription_id en la operación. Los recibos anteriores
compatibles conservan su evidencia por la correlación y vínculo existentes; no
se reescriben. IDs presentes incompatibles se rechazan. Una cancelación programada,
un recibo de otra solicitud o el HTTP200 rechazado no cumplen la prueba.

### Diagnóstico seguro de respuestas

Los eventos operativos añaden responseDiagnostic únicamente ante respuesta
inválida: INVALID_JSON, SCHEMA_MISMATCH o RESPONSE_TOO_LARGE; MIME clasificado
JSON/HTML/OTHER/MISSING y hasta8 issues. Solo campos estáticos admitidos y tipos;
claves desconocidas se sustituyen por [field], índices por [item]. No cuerpos,
valores, mensajes Zod, tokens, headers brutos ni datos de tarjeta. El validador,
clasificación de incertidumbre, HMAC y reintentos permanecen intactos. Este
registro diagnostica respuestas futuras; no recupera el cuerpo histórico.

### Recuperación histórica: propuesta, no ejecución

No existe ruta administrativa para importar prueba externa. Para diseñarla con
seguridad se necesita evidencia trazable a la operación original: origen oficial,
referencia verificable del proveedor, identidad de tenant/contrato, acción final y
fecha posterior a la solicitud. La captura puede iniciar la revisión, pero no
actuar como instrucción automática. Una revisión autorizada independiente debe
verificar esos datos y ausencia de contradicción; la implementación deberá tomar
el lock canónico y anexar resolución con actor, motivo y referencia/huella de la
evidencia sin alterar la operación terminal, timestamps ni snapshots. No concede
acceso ni emite cobros/cancelaciones. La falta de prueba o una carrera conserva el
bloqueo. No se implementa un endpoint genérico de forzar READY ni SQL de reparación.

Después del despliegue manual, primero consultar estado/operación/pagos. Para
contratos nuevos, el caso válido conserva Confirmar → #2 → #7 con clave estable
→ #4/#8 → acceso tras pago aprobado. La transición desde un contrato terminal,
la lista completa de tarjetas terminal, la sustitución por ID y el DELETE ante
obligaciones siguen sin garantías contractuales acreditadas. No repetir926 ni
usar chargeable:true para habilitar esas operaciones. Su bloqueo se informa por
separado; no equivale a fallo de los tests locales.

### Transición visual Method → Challenge: defecto demostrado

La primera ejecución WebKit móvil falló:23 PASS,1 FAIL y20 no ejecutadas.
El challenge retenido no mostraba .challenge-loading; el diagnóstico de frames
indicaba todavía Method. El componente reutilizaba el iframe nativo al cambiar
etapa. Una prueba RED focalizada confirmó que la misma instancia permanecía;
GREEN exige instancia distinta por etapa y conserva carga/challenge visibles.
El template usa track por estado para destruir el iframe anterior y crear el
siguiente. La siguiente ejecución falló antes del challenge:16 PASS/1 FAIL/27 no
ejecutadas, al navegar con un modal aún presente; el helper close ahora exige su
cierre observable, sin relajar la aserción ni modificar el cierre de producción.
Una ejecución posterior volvió a fallar en challenge:23 PASS/1 FAIL/20 no ejecutadas,
esta vez el frame era about:blank. RED focal demuestra que ese load inicial vacía
el indicador. El callback recibe el Event y, solo para presentación del challenge,
ignora el documento inicial about:blank; contentDocument de banco cross-origin
permanece protegido/null. No se leen contenidos bancarios. No cambia continuar,
polling, aprobación, sesiones, tokens, CSP/sandbox ni solicitudes antifraude.
La prueba final del componente también dispara un load tardío del Method retirado
y exige que no cambie el progreso ni repita continuar. Los fallos iniciales se
conservan como evidencia y la ejecución final se registra por separado.

### Verificación final

Sobre el código final, exclusivamente PostgreSQL desechable/proveedor simulado:

| Validación | Resultado real |
| --- | --- |
| Focal PostgreSQL recovery/initial-charge/lifecycle | 52 PASS,0 FAIL,0 SKIP |
| PostgreSQL completo canónico | 990 PASS,0 FAIL,0 SKIP |
| Backend test:build completo | 989 PASS,0 FAIL,195 SKIP |
| Backend client/architecture/migration-integrity explícitos | 54 PASS,0 FAIL,0 SKIP |
| Frontend componente métodos de pago | 53 PASS,0 FAIL |
| Frontend verify:full | 1312 PASS; app/spec typechecks, arquitectura y build producción PASS |
| Backend build/TypeScript | PASS |
| Billing matriz runtime no propietario | 38 PASS,0 FAIL,0 SKIP en cada harness final |
| Billing E2E Chromium final | 44 PASS |
| Billing E2E WebKit móvil final | 44 PASS |
| git diff --check | PASS |

Las195 omisiones de test:build son194 raíces PostgreSQL condicionales (el runner
PostgreSQL separado pasó sin SKIP) y la comprobación Dart del cliente móvil ausente
en esta copia. No se llama PASS a esas omisiones. Los tres intentos WebKit
anteriores FAIL y sus casos no ejecutados constan arriba; no se borran ni se
consideran verdes retroactivamente. La ejecución final pasa challenge retenido,
timeout, cancelación y flujo de cobro simulado sin relajar aserciones. Chrome y
WebKit no certifican Safari físico ni banco/pasarela real; Firefox no se ejecutó
en esta etapa. Sin datos, suscripciones ni credenciales productivos.


### Archivos de esta etapa y alcance

Se preservó el working tree inicial (este informe y PROJECT_STATE ya modificados).
Producto1.3.32, main/b35717a, schema153; no se cambian versiones ni migraciones.

| Archivo | Motivo / impacto |
| --- | --- |
| backend/src/modules/subscriptions/algoback/algoback-provisioning.repository.ts | Proyección del recibo final aceptado y lock de vínculo; sin derechos/pagos nuevos |
| backend/src/modules/subscriptions/algoback/algoback-provisioning.service.ts | Correlación/ID en recibo y resultado; respuesta final coherente con #5/#4 |
| backend/src/modules/subscriptions/algoback/algoback.client.ts | Diagnóstico acotado de validación; sin aceptar estructuras nuevas |
| backend/src/modules/subscriptions/algoback/algoback.types.ts | Tipo de diagnóstico seguro, únicamente logging |
| backend/test/algoback-client.test.ts | RED/GREEN de JSON/schema inválidos y privacidad/no replay |
| backend/test/postgres-billing-recovery.test.ts | Recibo final → expiry, HTTP200 rechazado y recibo viejo/programado |
| frontend/src/app/features/subscription/components/algoback-payment-methods.component.html | Instancia de iframe por etapa y Event del load existente |
| frontend/src/app/features/subscription/components/algoback-payment-methods.component.ts | Ignora about:blank solo al presentar la carga de Challenge |
| frontend/src/app/features/subscription/components/algoback-payment-methods.component.spec.ts | Load tardío retirado/blank no oculta carga ni repite continuar |
| frontend/e2e/billing/billing.e2e.ts | Exige cierre observable antes de navegar; no relaja asserts |
| backend/docs/ALGOBACK_BILLING_FINAL.md | Evidencia, límites, recuperación propuesta y resultados |
| docs/PROJECT_STATE.md | Baseline/estado parcial y evidencia actual |
| docs/ARCHITECTURE.md | Autoridad del recibo y señal de carga sin aprobación |
| docs/DECISIONS.md | Recibo #5 aceptado no pierde confirmación al expirar |
| docs/INVARIANTS.md | Identidad/última solicitud y privacidad de logs |
| docs/TESTING.md | RED/GREEN y comandos canónicos aplicables |

### Clasificación funcional final

- Implementado y probado localmente: preservación de #5 final aceptado seguido de
  #4 expirada; diagnóstico seguro de rechazo; separación de iframes y carga vacía.
- Conservado y probado con simulador: #2/#7/#4/#8 y acceso solo tras pago aprobado,
  idempotencia, autorizaciones, RLS, 3DS, permisos de tarjeta y aislamiento.
- BLOCKED: recuperar el comando histórico rechazado sin prueba canónica; no hay
  importador administrativo de evidencia externa. La propuesta no fue ejecutada.
- BLOCKED por contrato: nueva alta/reanudación de contrato terminal, lista completa
  terminal, sustitución vinculada por ID y garantías de eliminación con obligaciones.
- Pendiente de validación productiva: integración real después del despliegue
  manual; no se opera sobre926 ni se hacen cobros/cancelaciones/borrados reales.

No declarar recuperación integral COMPLETED: los bloqueos independientes siguen
existiendo. Financial Core PROTECTED, sin semánticas de préstamos/pagos/caja/
contabilidad/cierres modificadas. No READY FOR PRODUCTION ni commit/push/tag/deploy.


## Recuperación administrativa de cancelación incierta y consulta de tarjeta — 2026-10-14

### Causa y alcance

El incidente original recibió HTTP200 con respuesta rechazada antes de guardar
un recibo final. No existe confirmación canónica CANCELADA; EXPIRADA no acredita
por sí sola la cancelación. El reconciliador conserva correctamente el bloqueo
cuando falta esa evidencia. Este cambio añade una resolución administrativa
explícita y auditada; no reconstruye el cuerpo perdido ni inventa un recibo #4.

Se reutilizan la plataforma interna firmada, su autorización de máquina,
idempotencia y auditoría, el mutex de comandos y las proyecciones existentes.
No hay tablas, migraciones, permisos, precios ni modificaciones de 3DS nuevos.
La API de cliente no puede invocar la recuperación administrativa.

### Procedimiento para el propietario después del despliegue manual

Usar exclusivamente una integración administrativa autorizada que implemente
el protocolo firmado de la plataforma interna, con esta habilitada y sus
credenciales protegidas. Este cambio no incorpora una consola administrativa
web. El cliente operativo de firma y sus instrucciones están disponibles en
`integrations/billing-cancellation-recovery-operator.md`; una autoridad firmante
legítima y la identidad de dos revisores siguen siendo precondiciones. La firma cubre
método, ruta, cuerpo, actor, correlación, timestamp, nonce e idempotencia.
No pegar claves en terminales compartidas ni enviar credenciales en evidencias.

1. GET `/internal/platform/tenants/:tenantId/subscription/cancellation-recovery`
   obtiene el ID de la operación original, su timestamp preciso, intención
   acreditada y propuestas previas. No modifica datos ni llama al proveedor.
2. Verificar un documento oficial de AlgoBack que confirme la cancelación del
   mismo tenant y contrato, con fecha de confirmación posterior a la solicitud.
   Conservar el documento en el repositorio administrativo de evidencias: su
   referencia y SHA-256 identifican el contenido; el hash no prueba autenticidad.
   La captura del panel EXPIRADA y la aptitud de la tarjeta no bastan. No usar
   la fecha actual como sustituto de la confirmación histórica.
3. POST a la misma ruta, con clave idempotente estable para esta propuesta:
   `stage: PROPOSE`, `operationId`, `externalSubscriptionId`, `reason`,
   `evidence: {reference, sha256, confirmedAt}`. Devuelve REVIEW_REQUIRED y
   proposalId. No libera el bloqueo.
4. Una segunda persona autorizada revisa procedencia, identidad y fechas.
   Envía `stage: APPROVE`, `proposalId`, `reason`, con otra clave estable.
   Los actores deben ser distintos y estar certificados por la misma plataforma
   firmante de confianza. AlgoCrédito verifica esos IDs delegados; no autentica
   de manera independiente dos personas mediante sus sesiones web.
5. La aprobación consulta #4 mediante el cliente oficial: exige propiedad y
   estado actual CANCELADA o EXPIRADA, vínculo y operación exactos, intención
   cancelar, evidencia posterior/no futura y ausencia de comando posterior.
   Ante contradicción falla sin resolver ni repetir #5/#7.
6. Conserva la operación original RECONCILIATION_REQUIRED y añade
   ALGOBACK_STATE_RECONCILED con fuente ADMINISTRATIVE_REVIEW, actores y evidencia.
   Libera únicamente su bloqueo. Si no hay otras operaciones pendientes,
   provisioningStatus pasa a READY y stateConfirmationPending a false.
   El estado remoto EXPIRADA sigue siendo EXPIRADA. No concede acceso pagado.
7. Leer billing, reconcile, pagos y acceso después de la aprobación. HTTP200
   no sustituye revisar reconciliation y pendingOperation. Si otra operación
   continúa pendiente, conservar su bloqueo y revisar su evidencia por separado.

Este es un procedimiento propuesto para926; no se ejecutó en producción. La
información ya entregada por el propietario debe someterse a revisión, no se
incorpora automáticamente como confirmación remota. Si no se acredita la fecha,
identidad o procedencia requerida, no aprobar la recuperación.

### Tarjetas y recuperación comercial

Cuando #21 ya confirmó un método seleccionado, el botón Consultar tarjeta abre
esa información sin crear payment-session ni exigir canList. Presenta marca,
últimos dígitos, vigencia y aptitud de la última consulta; informa que la
verificación no fue suministrada. No convierte esa información en lista completa,
no habilita registro, eliminación o cambio de predeterminada, ni autoriza cobros.
Sin método autorizado disponible, conserva la restricción existente.

La consulta completa después de cancelar/expirar, el alta de tarjeta en ese
estado, sustitución por ID y eliminación sin obligaciones siguen BLOCKED por
contrato externo no verificable. No se amplían las capacidades backend.
Renovación, reactivación y nueva contratación son operaciones distintas: para un
contrato terminado sin pago como926 no hay transición documentada suficiente.
No ejecutar activar, cobrar retroactivamente, reemplazar el vínculo o crear otra
suscripción automáticamente. La contratación admitida conserva confirmar → #2 →
#7 con clave estable → #4/#8 → acceso solo tras pago aprobado confirmado.

### Validación posterior al despliegue

A. Solo lectura: verificar versión desplegada, vínculo, operación original,
reconciliación, pagos, acceso y datos autorizados de tarjeta. La consulta de tarjeta
no debe emitir payment-session. No confundir referencia histórica con inventario.
B. Recuperación histórica: aplicar la revisión administrativa anterior únicamente
con autorización del propietario y evidencia suficiente; verificar auditoría y
conservación de historia. No editar estados ni eliminar operaciones con SQL.
C. Nueva contratación: permanece bloqueada hasta documentar la transición de
contrato terminado y sus garantías de unicidad. Cuando esté autorizada, confirmar
precio/ciclo/tarjeta y autorizar expresamente cualquier cobro; nunca repetir un
resultado incierto con otra clave. Leer pago y renovación desde AlgoBack.
D. Las pruebas locales usan proveedor simulado y PostgreSQL desechable. Ningún
resultado local certifica la integración bancaria real ni READY FOR PRODUCTION.


### Archivos y validación local de esta intervención

| Archivos | Motivo / impacto |
| --- | --- |
| backend/src/modules/internal-platform/internal-platform.{controller,routes,schemas,service}.ts | Reutilizar API firmada para inspección y revisión administrativa; tenant, intención, tiempo y auditoría |
| backend/src/modules/subscriptions/algoback/algoback-provisioning.service.ts | Compartir lector de intención original sin cambiar criterios de prueba automática |
| backend/test/internal-platform.test.ts | Contrato de las dos rutas firmadas nuevas |
| backend/test/postgres-billing-recovery.test.ts | Resolución administrativa, rechazo de evidencia inválida y HTTP firmado/idempotente |
| frontend/src/app/features/subscription/components/algoback-payment-methods.component.{ts,html,spec.ts} | Consulta independiente #21 sin payment-session ni mutaciones |
| frontend/e2e/billing/billing.e2e.ts | Estados terminales: consultar sin nueva sesión, sin alta/borrado ni contratación |
| docs/{PROJECT_STATE,ARCHITECTURE,DECISIONS,INVARIANTS,TESTING}.md y este informe | Contrato, decisión, garantías, pruebas y procedimiento de recuperación |

RED: prueba nueva administrativa falló por servicio inexistente; prueba de
componente54 falló porque open rechazaba la consulta independiente (53 aprobadas).
GREEN final: PostgreSQL focal59 PASS,0 FAIL/SKIP; componente54 PASS; frontend
completo1313 PASS, tipos app/spec, entitlements, arquitectura y build PASS.
Backend completo989 PASS,195 omisiones condicionales,0 FAIL; build y arquitectura
PASS. PostgreSQL completo997 PASS,0 FAIL/SKIP en cluster desechable. Integridad
canónica de migraciones incluida en backend completo; no se modificó migración.

Primer Chromium38 PASS/1 FAIL/5 no ejecutadas: la prueba nueva usaba summary
ambiguo con dos elementos. Se corrigió únicamente el selector al hijo directo;
no se cambió la autenticación ni se redujeron assertions. Reejecución Chromium44
PASS; matriz PostgreSQL/runtime no propietario45 PASS. Logs locales de esta
fase: /tmp/billing-final-focused.log, /tmp/billing-final-postgres.log,
/tmp/billing-final-backend.log, /tmp/billing-final-frontend.log,
/tmp/billing-final-chromium.log (fallo conservado),
/tmp/billing-final-chromium-retry.log. Estos logs son temporales y no artefactos
productivos. La validación con AlgoBack real sigue pendiente del despliegue manual.

Resultado por función:
- COMPLETED localmente: inspección/revisión administrativa y conservación de
  trazabilidad, denegación de pago/acceso indebido, consulta de tarjeta #21.
- Preservado y probado con simulador: contratación admitida con confirmación,
  cobro idempotente, reconciliación de pagos y 3DS.
- BLOCKED por contrato: nueva contratación/reactivación de contrato terminado
  sin pago, inventario/alta terminal, sustitución y eliminación sin obligaciones.
- Pendiente productivo: revisión autorizada de926 y validación bancaria real.

Veredicto global PARTIALLY COMPLETED. No READY FOR PRODUCTION. Ningún cobro,
cancelación, tarjeta o base persistente real fue modificado. Sin commit/push/tag/deploy.


Primer WebKit móvil:38 PASS/1 FAIL/5 no ejecutadas. La prueba de reactivación
anterior observaba un botón previo antes de terminar su POST; la siguiente
inyectaba CANCELADA y el POST tardío volvía a ACTIVA en el simulador. Se conserva
el fallo, y el helper ahora espera las respuestas HTTP200 de cancelar/reactivar
antes de comprobar UI y pasar al caso terminal. No se relajó la afirmación de
estado remoto ni se modificó código de producto/3DS. Log del fallo:
/tmp/billing-final-webkit.log.

WebKit móvil final44 PASS,0 FAIL/omisiones; matriz PostgreSQL/runtime45 PASS.
La reproducción y la reejecución están en /tmp/billing-final-webkit.log y
/tmp/billing-final-webkit-retry.log. Method/challenge no fueron debilitados.

Reejecución final Chromium después del ajuste de espera HTTP:44 PASS,0 FAIL/
omisiones, matriz runtime45 PASS (/tmp/billing-final-chromium-last.log).
`git diff --check` final PASS. HEAD784863e y versión/schema permanecen sin cambios;
17 archivos modificados dentro de código/pruebas/documentación de esta tarea.
