# Billing: matriz de validación local aislada — 2026-10-03

## Alcance y significado de los resultados

El usuario autorizó **solo validación local aislada**. No se contactó AlgoBack
real, no se usaron tarjetas/credenciales reales, ni se ejecutó un cobro real.
El navegador ejecuta el build Angular real; Express, autorización DPoP, cookies,
rotación de sesión, middleware, servicios, PostgreSQL y auditoría son reales.
AlgoBack y el emisor 3DS se sustituyen exclusivamente por un simulador de
loopback con respuestas del contrato actual. No se modifica AlgoBack.

`PASS local` significa comportamiento del consumidor comprobado. No certifica
el scheduler, la pasarela, CORS ni el emisor externo. Esas verificaciones están
**BLOQUEADAS EXTERNAMENTE** dentro de este alcance. La tabla distingue lo
ejecutado de expectativas contractuales y riesgos residuales.

Los escenarios tienen datos sintéticos en un clúster PostgreSQL temporal. El
runtime usa NOSUPERUSER/NOBYPASSRLS y conserva RLS/FORCE RLS. El harness valida
SHA-256 del baseline 145, no modifica schema y destruye el entorno al terminar.
No lee `.env` del operador, no conecta su DB ni permite otro hostname/DB.
No se altera rate limiting para acelerar las pruebas. El navegador conserva
una sesión viva y navega mediante Angular; no restaura tokens de un storageState.

## Endpoints existentes y contrato utilizado

Todas las rutas siguientes existen en fuente; los IDs son del servidor y el
tenant de AlgoCrédito procede de sesión autenticada.

| Alias | AlgoCrédito | AlgoBack | Autoridad |
|---|---|---|---|
| Tenant | registro/job o sesión/contratación | `POST /api/w/clientes` (#1) | backend, HMAC |
| Sesión | `POST /api/subscription/billing/payment-session` | `POST /api/w/sesiones-pago` (#12) | backend, HMAC; body local solo `purpose` |
| Lista | no hay proxy de tarjetas | `GET /pago-externo/metodos-pago` (#13) | Browser, Bearer efímero |
| Agregar | no hay endpoint local de tarjeta | `POST /pago-externo/metodos-pago` (#14) | Browser, Bearer; PAN/CVC directos |
| Estado 3DS | no hay endpoint local 3DS | `GET /pago-externo/3ds/:sid/estado` (#15) | Browser |
| Continuar 3DS | no hay endpoint local 3DS | `POST /pago-externo/3ds/:sid/continuar` (#16), body `{}` | Browser; luego consulta #15 |
| Default | no hay endpoint local de tarjeta | `POST /pago-externo/metodos-pago/:id/predeterminado` (#17), body `{}` | Browser |
| Aptitud | no es un flag/endpoint del navegador | `GET /api/w/clientes/:tenant_id/metodo-pago` (#21) | backend firmado antes de #2 |
| Plan | `POST /api/subscription/billing/plan` | `POST /api/w/suscripciones` (#2) o `POST /api/w/suscripciones/:id/plan` (#10) | backend; precio lo decide AlgoBack |
| Estado | `GET /api/subscription/billing`, `GET /api/subscription`; `POST /api/subscription/billing/reconcile` | `GET /api/w/suscripciones/:id` (#4) | snapshot confirmado |
| Cancelar/reactivar | `POST /api/subscription/billing/plan/cancel`, `/resume` | `POST /api/w/suscripciones/:id/estado` (#3) | backend; `cancelar`/`activar` |
| Primer cobro | `POST /api/subscription/billing/charge-first` | `POST /api/w/suscripciones/:id/cobrar` (#7) | autorización + operación durable + Idempotency-Key |
| Historial | `GET /api/subscription/billing/payments` | `GET /api/w/suscripciones/:id/pagos` (#8) | mirror separado de pagos de préstamos |
| Eliminar | no hay endpoint local de tarjeta | `DELETE /pago-externo/metodos-pago/:id` (#22) | Browser con sesión nueva `eliminar_tarjeta` |

Estos números son referencias del contrato existente, no nuevas APIs. La ruta
de iframe viene de `iframes.method/challenge`; no se construye desde una API
inventada. Se verifica origen HTTPS autorizado. HMAC/API key no salen al Browser.

Según el contrato actual, #13 lista métodos activos y una lista vacía es válida.
No se deduce aptitud por default, `verificado`, precio ni vencimiento calculado
en Angular. #21 identifica la predeterminada o la activa más reciente y exige
vencimiento legible/`vencida=false` para `apta_para_cobro=true`. `verificado=false`
es informativo. `tarjeta_recurrente` procede de #4 y puede diferir de #13.

## Matriz A–V: precondición, acción y expectativa

En Auditoría: **C** = evento local de suscripción/operación durable y metadatos
seguros; **B** = auditoría de tarjeta/3DS perteneciente a AlgoBack, pendiente
externamente. Lecturas y payment-session tienen logging técnico limitado a
operación/ruta/status/correlación; no se inventa un evento local de alta/borrado
de tarjeta. No se guardan PAN, CVC, expiración completa ni `sp_`.

| Escenario / precondición | Acción / endpoint | Respuesta esperada | Estado AlgoBack esperado | Estado AlgoCrédito esperado | UI esperada | Auditoría esperada |
|---|---|---|---|---|---|---|
| A: trial, sin tarjeta | Sesión `elegir_tarjeta`; Lista; intentar Plan directamente | #13 `200 data=[]`; #21 no apta; alta `409 ALGOBACK_PAYMENT_METHOD_REQUIRED` | sin suscripción | prueba vigente, sin operación #2 ni entitlement remoto | vacío normal; Elegir bloqueado; no Cancelar | logging de lectura; ninguna creación C |
| B: una tarjeta | Sesión/Lista | método real en `data` | una activa | disponibilidad UX AVAILABLE | máscara real; nunca «Sin tarjeta» | B + logging seguro |
| C: varias | Lista; Default por ID | lista completa; `success:true,message` | default solicitado | no copia local de tarjeta sensible | varias máscaras; resultado confirmado por nueva Lista | B |
| D: default existente | Lista/Aptitud | `predeterminado=true`; #21 selecciona esa tarjeta | selección remota | usa aptitud remota | Predeterminada; no inferir recurrencia desde lista | B |
| E: ninguna default | Lista/Aptitud o Default | lista válida; #21 selecciona activa más reciente | fallback remoto contractual | no rechaza por faltar default | Activa/Usar esta; puede seleccionar plan si lista no vacía | B |
| F: tarjeta expirada | Lista; Plan→Aptitud | lista no vacía, #21 no apta; `409` antes de #2 | sin alta | conserva trial, sin snapshot remoto | mensaje «Agrega una tarjeta activa y vigente…»; no asume alta | ninguna creación C |
| G: no verificada, vigente | Lista/Aptitud | `verificado=false` informativo; manda aptitud #21 | aptitud no depende de flag | no crea regla de verificación local | tarjeta visible; no bloqueo inventado | B |
| H: sin contrato remoto | Estado/Sesión | trial + TENANT_CREATED; no historial #8 hasta contratar | tenant sin suscripción | REGISTRATION_TRIAL con fecha/cupos actuales | texto humano, no estados técnicos | provisioning C; sin pago/contrato inventado |
| I: activa | Estado | snapshot #4 confirmado | activa | ACTIVE, features/cupos oficiales | Cancelar solo con READY/FRESH; elegir tras Lista | SUBSCRIPTION_SYNCED C |
| J: cancelación programada | Cancelar→#3; Estado→#4 | comando confirmado, `cancelada_pendiente` | conserva hasta corte | ACTIVE mientras corresponda al corte existente | Cancelación programada, Reactivar; no Cancelar ni elegir | CANCELLATION_REQUESTED + SYNCED C |
| K: cancelada | Estado | #4 cancelada | final | CANCELLED, no escritura | consulta; no Cancelar, no elegir | SYNCED C; no alta automática |
| L: suspendida | Estado; Reactivar | #4 suspendida; activar se confirma mediante #4 | suspendida→activa si acepta proveedor | SUSPENDED→ACTIVE tras confirmación | consulta, Reactivar; no Cancelar antes de activar | ACTIVATED + SYNCED C |
| M: pago vencido | Estado | #4 vencida | vencida | PAST_DUE, consulta | Pago vencido; sin Cancelar/Elegir/éxito ficticio | SYNCED C |
| N: primer cobro fallido | Primer cobro **solo sintético** → #7 | 402 o resultado declinado; nunca éxito | fallo + contador/último error #4 | operación y fallo seguros, sin pago aprobado | mensaje útil, Cobro pendiente; no «Cobro aprobado» | operación durable C; tarjeta/pasarela B |
| O: reactivación | Resume→#3 activar→#4 | confirmar nuevo estado, no solo aceptación de comando | activa si proveedor confirma | entitlement reemplazado tras #4 | Reactivar desaparece; Cancelar corresponde otra vez | ACTIVATED + SYNCED C |
| P: cambio de plan/ciclo | Plan→#10→#4 | plan/ciclo/aplicar; nunca monto enviado | nuevo plan/ciclo confirmado | entitlement solo tras GET; si falla refresh, confirmationPending | oferta/plan/cupos confirmados; no ampliar por petición | PLAN_CHANGED + SYNCED C |
| Q: eliminar una de varias | Sesión eliminar; DELETE #22; Lista | success/message; nueva lista | método retirado, default según proveedor | proyección refrescada; sin borrar localmente | mensaje contractual y máscaras restantes | B; no alta/borrado local falso |
| R: última tarjeta | DELETE #22 | trial: permite si proveedor confirma; contrato activo/suspendido puede rechazar | proveedor decide elegibilidad | no simula borrado ni pérdida de datos de suscripción | trial queda sin métodos y Elegir bloqueado; en uso ofrece agregar otra | B |
| S: tarjeta en uso | DELETE #22 | 409 TARJETA_EN_USO/COBRO_EN_CURSO u otras restricciones contractuales | método conserva dependencias | no cambia lista ni celebra éxito | mensaje seguro; Agregar otra tarjeta cuando corresponde | rechazo B |
| T: requiere 3DS | Agregar→iframes→Continuar/Estado | requiere3DS/sid/method/challenge; POST continuar `{}` | pendiente | sin contrato/método aprobado prematuro | iframe validado; polling y expiración acotados | B |
| U: 3DS aprobado | #15 aprobada; Default; Lista | método aprobado/default confirmado | nuevo método seleccionado | solo disponibilidad UX; reconcile #4 si existe contrato | Tarjeta verificada, campos sensibles vacíos | B; SYNCED C cuando aplica |
| V: rechazado/expirado | #15 rechazada o vence sesión | rechazo/401/expiry; no default ni método falso | no aprobación | no concede cambios por aprobación inexistente | error humano, iframe retirado; sesión nueva para retry | B; sin creación C |

La eliminación de última tarjeta con suscripción activa/suspendida, cobros en
curso y dependencias de otra empresa se valida en el consumidor mediante
rechazos contractuales simulados; las reglas reales de AlgoBack requieren su
entorno. El harness no implementa ni certifica su modelo completo.

## Flujo principal ejecutado y límites de automatización

Tenant local y propietario → login DPoP real → alta de tenant #1 → sesión #12
→ #13 vacío/una/varias → alta #14 → 3DS local method/challenge → #15/#16
→ predeterminada #17 → aptitud #21 → selección/alta #2 → consulta #4
→ cambio #10 → primer cobro sintético declinado #7 → cancelación #3/#4
→ reactivación #3/#4 → estados cancelada/suspendida/vencida/expirada.
Eliminación #22 se comprueba antes del contrato y con rechazo TARJETA_EN_USO.
Las mutaciones de tarjetas y todos los efectos de cobro se limitan al simulador.
No se autoriza ni ejecuta un cargo aprobado real. Aprobación/idempotencia y
concurrencia de cargo se cubren con fixtures PostgreSQL de lifecycle existentes.

Los estados de UI nunca muestran TENANT_CREATED, READY, PAYMENT_SETUP_PENDING
ni RECONCILIATION_REQUIRED como copy visible. No se confunde una tarjeta
registrada con tarjeta recurrente de una suscripción inexistente.

## Fallas de red y expiración

| Falla inyectada | Prueba | Comportamiento |
|---|---|---|
| Timeout #13 | navegador, 16s de respuesta demorada | abort a 15s, loading termina, mensaje útil; sesión nueva |
| Timeout #21 | contrato + PostgreSQL | nunca envía #2 ni crea entitlement; mantiene trial si no hubo intento de alta |
| 401/403/409/402/429/500 #13 | navegador | error visible; no vacío falso ni éxito; retry cerrando/abriendo sesión |
| 401/403/409/402/429/500 #21 | contrato + PostgreSQL | fail closed; nunca POST #2; status externo y código seguro; pruebas sin retries configurados |
| `sp_` expirado | navegador, 401 y timer real | descarta token/iframe; no mantiene loading; nueva payment-session |
| Sesión AlgoCrédito vencida | navegador + expiración en PostgreSQL del fixture | 401/refresh fallido; vuelve a acceso sin persistir una sesión inventada |
| Respuesta malformada #13 | navegador | RESPONSE_INVALID; no «sin tarjeta» ni éxito |
| Respuesta malformada #21 | contrato + PostgreSQL | ALGOBACK_RESPONSE_INVALID; sin alta/snapshot |
| Respuesta perdida de #2 | PostgreSQL | RECONCILIATION_REQUIRED; no replay automático de alta |
| 402 #7 | navegador + operación durable | rechazo sintético, ningún pago aprobado ficticio |

El S2S productivo conserva timeout/retries/backoff existentes: GET puede
reintentarse; POST no idempotente incierto no se repite. El harness usa cero
retries para observar un intento y acotar duración. UI conserva timeouts reales.

## Concurrencia / TOCTOU

La confirmación #21 y el POST #2 siguen siendo llamadas distintas. Los locks
locales serializan operaciones de AlgoCrédito; no bloquean otra pestaña,
AlgoBack o una modificación externa de la tarjeta. Si cambia después de #21,
AlgoBack debe volver a validar en #2. No hay transacción distribuida inventada.

La regresión simula #21 apta y rechazo 409 en #2: no concede suscripción ni
entitlement, guarda RECONCILIATION_REQUIRED y no reenvía el POST. Ese 409 genérico
no tiene una garantía contractual de ausencia de efecto: exige reconciliación,
aunque el simulador haya rechazado sin crear. Resolverlo automáticamente requiere
código/garantía remotos documentados. Una respuesta perdida conserva esa misma
protección. Riesgo residual **P1**, externo. No se persiste aptitud para reutilizarla.

La idempotencia del primer cobro se conserva en operación durable local. La
retención real de Idempotency-Key y el scheduler externo no se certifican con
fixtures. Un cargo incierto bloquea otra operación inicial; no se fuerza un retry
con clave nueva ni se mezcla con pagos de préstamos.

## Seguridad verificada y límites de evidencia

- Browser POST de tarjeta: solo al origen HTTPS de loopback; sin cookies,
  DPoP, API key ni HMAC. Body es el contrato #14 y no entra en la API local.
- POST de billing a AlgoCrédito: prueba DPoP real y autorización existentes;
  no campos PAN/CVC. API usa tenant de sesión y schemas estrictos.
- Todos los S2S del simulador validan firma HMAC real sobre método/ruta/body;
  el simulador nunca imprime headers ni cuerpos.
- `sp_` solo en memoria del componente/cliente directo. No localStorage,
  sessionStorage, archivos de sesión, HAR ni trace. El UUID de operación de
  primer cargo que ya usa sessionStorage no es una credencial/payment-session.
- Auditoría local consultada con RLS: creación, cancelación y activación presentes,
  sin PAN/CVC/`sp_`. Logs del servidor local comprobados sin esos datos.
- POST administrativo desde Browser sin firma M2M es rechazado. El E2E usa el
  modo de API interna deshabilitada por defecto; la prueba HTTP M2M existente
  verifica también el rechazo cuando está habilitada.
- No se cambian app.ts, DPoP, CORS, cookies, CSP, permisos ni rate limits
  productivos. Nginx/CSP se validan separadamente por render del template.
  La ejecución de navegador local no equivale a Nginx/HTTPS desplegados.
- TLS autofirmado e `ignoreHTTPSErrors` existen solo en la configuración dedicada
  de pruebas y el certificado temporal de loopback; nunca en configuración productiva.
- La forma exacta de `browserInfo`, CORS de AlgoBack y CSP del documento/emisor
  Cardinal siguen **BLOQUEADOS EXTERNAMENTE** para E2E real.

## Hallazgos, prioridad y correcciones

| ID | Prioridad | Diagnóstico reproducido | Resultado / acción |
|---|---|---|---|
| BILL-01 | P1 | Un precheck de tarjeta vencida crea link PENDING vacío; `isAlgoBackRegistrationTrial` lo considera contratado; siguiente refresh devuelve 503 y saca al usuario de la prueba | Corregido. Solo link con ID remoto/estado avanzado u operación CREATE_SUBSCRIPTION impide fallback. Link sin intento remoto conserva trial. TOCTOU/alta incierta siguen bloqueados. E2E + 11 casos PostgreSQL |
| BILL-02 | P1 | Mensajes S2S de rechazo 402 podían eco de PAN/CVC/CVV/`sp_` hacia UI | Corregido. Texto remoto con esos patrones/credenciales se descarta, sin cambiar códigos; mensaje genérico seguro. Cuatro regresiones |
| BILL-03 | P1 | Cliente directo filtraba PAN/token actual, pero podía eco de CVC/CVV u otro `sp_` | Corregido. Mismo rechazo de patrones en frontera Browser; conserva errores y mensajes inocuos |
| BILL-04 | P1 | #21 admitía apta=true y vence=null, contrario al contrato de vencimiento legible | Corregido: respuesta inconsistente falla cerrado. No se calcula vigencia local ni se inventa verificación |
| BILL-05 | P1 | #21→#2 no es atómico; tarjeta puede cambiar externamente | Residual externo. Prueba 409 segura, sin snapshot ni replay. Garantía definitiva corresponde a AlgoBack |
| BILL-06 | P1 | `browserInfo` no tiene especificación completa incorporada; CORS/CSP/issuer externos | BLOQUEADO EXTERNAMENTE; simulador prueba integración del consumidor, no aprobación bancaria real |
| BILL-07 | P2 | #13 no decide aptitud: la UI puede permitir la selección con tarjeta que #21 rechaza | Comportamiento contractual actual; alta server-side bloqueada. No inventar un cálculo de vencimiento Angular |
| BILL-08 | P2 | `changePlan/cancelPlan/resumePlan` se tipan como BillingOverview en Angular, pero comandos devuelven resultado/confirmationPending; hoy la UI solo pide recargar | Deuda de DTO interno; no produce ampliación de entitlement. Tipar respuestas diferenciadas en tarea separada |
| BILL-09 | P2 | Controles comerciales de UI no filtran todos los botones por subscription.manage; los endpoints sí lo exigen | Deuda UX: usuario view-only puede ver acción que backend rechaza. No se debilita RBAC para pasar tests |
| BILL-10 | P2 | Auditoría externa de tarjeta/3DS, borrado con dependencias, scheduler y retención real de idempotencia no disponibles localmente | Pendientes de contrato/testing externo, no marcados PASS |
| BILL-11 | P1 | GET #4 devolvía tarjeta recurrente, pero billing solo detectaba diferencias de plan/estado; seguía PAYMENT_SETUP_PENDING y «sin tarjeta» aunque la tarjeta existiera | Corregido. Sincroniza también tarjeta explícita, ciclo, fecha, importe/moneda y actualiza frescura. E2E reproduce alta posterior a tarjeta y controla READY/cancelación |
| BILL-12 | P1 | Cancelación confirmada por #4 dejaba STATE_CANCELAR_PENDING en el link; Reactivar devolvía 409 perpetuo | Corregido. La proyección cierra el pendiente de activar/suspender/cancelar solo si #4 confirma el estado correspondiente. Respuesta antigua conserva el bloqueo. Regresión PostgreSQL y ciclo completo en navegador |

No se observó P0 en el alcance probado. Esta afirmación no es una certificación
de AlgoBack ni una auditoría global del producto. Las correcciones no cambian
reglas financieras, fechas, schema, DPoP ni contratos externos.

## Tabla final de resultados

| Escenario | Resultado | PASS/FAIL | Riesgo | Acción |
|---|---|---|---|---|
| A/H | trial sin tarjeta/contrato, acciones bloqueadas y copy humano | PASS local | P2 contrato externo | conservar guards |
| B/C/D/E/G | listado real del simulador, varias/default/sin default/no verificada | PASS local | P2 reglas remotas | E2E externo pendiente |
| F | no alta con vencida; reload conserva prueba | FAIL inicial → PASS corregido | P1 BILL-01/04 | regresión automática |
| I/J/O | alta, activa, cancelación programada y reactivación confirmadas | FAIL inicial → PASS corregido | P1 BILL-11/12 y cortes externos | regresión; no asumir E2E remoto |
| K/L/M | estados finales/suspendido/vencido bloquean UI de escritura | PASS local | P2 proyección externa | conservar resolver |
| N | rechazo 402 sintético sin éxito ni pago ficticio | PASS local | P1 pasarela/scheduler | cargo real no autorizado |
| P | cambio plan/ciclo con confirmación #4 | PASS local | P2 DTO/pending UX | migración de DTO pendiente |
| Q/R/S | última en trial y tarjeta en uso; borrado sin simulación local | PASS local | P1 restricciones remotas | probar dependencias externas cuando se autorice |
| T/U/V | method/challenge, aprobada/rechazada/expiry locales | PASS local | P1 browserInfo/issuer | BLOQUEADO EXTERNAMENTE |
| Red | timeout/statuses/malformed/expiración; no loading perpetuo | PASS local | P2 UX de retry | conservar tiempos y límites |
| TOCTOU/alta perdida | no snapshot, no replay; reconciliación durable | PASS local | P1 atomicidad externa | documentar garantía faltante |
| PAN/CVC/sp_ | rechazo de eco sensible y almacenamiento/logs limpios | FAIL inicial → PASS corregido | P1 BILL-02/03 | mantener regresiones |
| RBAC/DPoP/HMAC/RLS | mecanismos reales en flujo local; sin administración Browser | PASS local | P2 UX view-only | no ampliar permisos |
| AlgoBack/3DS real | no ejecutado por alcance autorizado | BLOQUEADO EXTERNAMENTE | P1 | sandbox autorizado y contrato faltante |

## Capas y comandos reproducibles

1. Unit/contract: `backend/test/billing-network-matrix.test.ts`, client/schemas
   existentes; service/presentation/page/components Angular.
2. Integration PostgreSQL: `backend/test/postgres-billing-matrix.test.ts` (12
   casos contando el parent): 11 fallas/TOCTOU, runtime sin bypass. Lifecycle
   existente cubre cargo sintético aprobado/idempotencia y dos jobs concurrentes.
3. E2E local: `frontend/e2e/billing/billing.e2e.ts`, config dedicado y servidor
   `backend/test/fixtures/billing-e2e-server.ts`; app real + simulador contractual.
4. E2E real externo: no ejecutado, sin autorización para cobros reales.

Desde raíz con Node 24, PostgreSQL 17, OpenSSL, sha256sum y Chrome local:

```bash
bash deployment/tests/billing-local-e2e.test.sh
```

La suite original `frontend/playwright.config.ts` excluye `e2e/billing/**` y sigue
requiriendo su API/DB controladas. Billing usa su configuración dedicada para
no mezclar el simulador contractual con los fixtures de la suite original.

```bash
cd backend
npm run build
npm run test:build
cd ../frontend
npm run typecheck
npm run typecheck:spec
npm test -- --watch=false --browsers=ChromeHeadless
cd ..
bash deployment/tests/upgrade-144-145.test.sh
PYTHON=/ruta/python-con-jinja2 bash deployment/tests/nginx-render.test.sh
```

Resultados finales del 2026-10-03, después de las correcciones:

| Capa / comprobación | Resultado |
|---|---|
| Backend unit/contract completo | 945 PASS, 0 FAIL; 133 PostgreSQL omitidos en esta ejecución sin RUN_POSTGRES_TESTS |
| Matriz PostgreSQL nueva, runtime real | 12/12 PASS (parent + 11 escenarios) |
| PostgreSQL interno/entitlements, runtime real | 16/16 PASS |
| PostgreSQL regresión catálogo/lifecycle/cupos/módulos/trial/DEV | 46/46 PASS; incluye GET antiguo, reactivación y confirmación de suspensión/cancelación final |
| Frontend unit completo | 1092/1092 PASS |
| E2E local dedicado | 31/31 PASS; 29.0s navegador, sin retries del runner |
| Backend TypeScript y frontend app/spec typecheck | PASS |
| Angular producción | PASS; es el build servido al navegador |
| Render Nginx ALGOBACK/LOCAL con Jinja2 | PASS: CSP, hosts únicos, runtime-config y Permissions-Policy estricta |
| git diff --check | PASS |
| E2E externo / cobros reales | No ejecutado; fuera del alcance autorizado |

Los conteos de suites no se suman como escenarios únicos: unit/contract,
PostgreSQL y navegador validan capas distintas. El clúster y los servidores
temporales fueron eliminados al finalizar. La suite E2E general y PostgreSQL
global financiero no se reejecutaron; se ejecutó la regresión pertinente.

## Archivos de esta tarea

- Producción: `algoback-catalog.repository.ts`, `algoback-provisioning.repository.ts`,
  `algoback-provisioning.service.ts`, `algoback.schemas.ts`,
  `algoback.client.ts`, `algoback-payment-api.service.ts`.
- Tests: `billing-network-matrix.test.ts`, `postgres-billing-matrix.test.ts`,
  `fixtures/billing-e2e-server.ts`, `postgres-algoback-lifecycle.test.ts`, `algoback-payment-api.service.spec.ts`,
  `frontend/e2e/billing/billing.e2e.ts`, `frontend/playwright.billing.config.ts`,
  `frontend/playwright.config.ts`, `deployment/tests/billing-local-e2e.test.sh`.
- Documentación: este informe, PROJECT_STATE, TESTING, INVARIANTS y documentación
  de trial/contrato afectada. Cambios previos y concurrentes se conservan.

No commit, push, tag ni deploy. No cambios en el servidor AlgoBack.

## Compatibilidad 3DS observada — 2026-11-16

Continuar #16 puede devolver `data.estado=desafio_pendiente` y `data.challengeUrl`
antes de un método registrado. El frontend valida el origen y abre ese desafío;
polling #15 conserva el iframe y solo aprobación/confirmación de método completa el
alta. Sin autorización de cobros ni cambios del contrato monetario.
[Evidencia local y limitaciones](../../../frontend/docs/PAYMENT_METHOD_3DS_CHALLENGE_2026-11-16.md).

## Challenge inicial directo — 2026-11-17

Agregar #14 admite la respuesta observada `requiere3DS=true, paso=challenge, sid,
challengeUrl`, además de Method y el envelope legacy. No se llama #16 para ese paso:
se muestra la URL de origen validado y se consulta #15 hasta un resultado autoritativo.
[Evidencia, CSP y límites contractuales](../../../frontend/docs/PAYMENT_METHOD_3DS_DIRECT_CHALLENGE_2026-11-17.md).
