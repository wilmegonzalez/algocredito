# API W actualizada — suscripciones y Billing

Fuente contractual: solicitud y especificación suministradas por el propietario,
«AlgoCredito: cambios API W 13-10», fecha13-10-2026. Esta fuente documenta los
endpoints; no acredita que AlgoBack haya desplegado todos los cambios. Este
informe sustituye las conclusiones anteriores de ausencia de contrato para #2,
#10 y #12/#13/#16/#21/#22. Las evidencias anteriores se conservan como historia.

## Causas raíz comprobadas

La implementación anterior no conservaba los campos de alta vigente y trataba
todo vínculo histórico como impedimento de contratación/gestión. Mezclaba el
estado de servicio con el de reconciliación y dependía de las restricciones del
contrato anterior para emitir sesiones de tarjeta. También esperaba campos que
la respuesta nueva no garantiza, y sus timeouts cortos podían convertir una
operación comercial todavía en curso en un resultado incierto.

Las correcciones separan capacidades de tarjeta, alta, pago, derechos y revisión.
El antecedente STATE_CHANGE de926 continúa requiriendo evidencia final: ni una
lectura EXPIRADA ni el HTTP200 del endpoint reconcile acreditan cancelación.
No se fabricó el JSON histórico perdido ni se trató la captura como recibo
automático. La revisión firmada existente es la vía de excepción autorizada.

Se reprodujo además un defecto actual de lectura: después de confirmar CANCELADA,
un fallo en una consulta posterior podía devolver ACTIVE y conservar un snapshot
anterior. Ahora la proyección aceptada se conserva y retira autorización. Para
conceder escritura tiene que coincidir con el entitlement confirmado; una
proyección nueva por sí sola nunca amplía derechos.

## Implementación y decisiones

| Función | Comportamiento local | Límite real pendiente |
| --- | --- | --- |
| Alta nueva | Consentimiento, #21, #2 con cobrar_ahora e Idempotency-Key | Despliegue remoto y prueba autorizada |
| Cancelada/expirada | #2 puede reutilizar el ID; no usa #5 activar | No puede existir comando/cobro incierto incompatible |
| Generaciones | UUID de CREATE_SUBSCRIPTION y correlación identifican cada alta | Sin fabricar generaciones remotas |
| Acceso | #2 HTTP201, activa+cobro aprobado con ID; o #4 activa+alta_pagada vigente | ACTIVE, fecha futura o pagos históricos no bastan |
| Errores ciertos | COBRO_DECLINADO/PLATAFORMA permiten intento nuevo con clave nueva | No compensar con #7/#5 un #2 atómico |
| Errores inciertos | RESULTADO_DESCONOCIDO/COBRO_EN_CURSO/PAGO_SIN_ACTIVAR conservan la intención | Sin pago ni alta repetidos |
| #2 sin cobrar_ahora + #7 | Conserva estrategia anterior y claves diferentes por ruta | No fallback desde una operación atómica incierta |
| Cambio de plan/ciclo | #10 inmediato/próximo ciclo; consentimiento y resumen del catálogo | No calcula prorrateo ni promete precio futuro |
| Prorrateo positivo | Conserva derechos anteriores y confirmación pendiente | Faltan estados/identidad de pago de #10 para acreditar liquidación |
| Cambio programado | Mantiene el plan y límites anteriores hasta el corte confirmado | Rechaza proyección prematura/fecha desconocida |
| Consultar tarjetas | #12 elegir_tarjeta + #13 al abrir; #21 al cargar la página | No emite sesión de alta automáticamente |
| Registrar | #12 agregar_tarjeta y 3DS existentes | No cambia Method/Challenge ni autoridad final |
| Predeterminada | #16 existente y comprobación #21 | No se presenta como sustitución de un vínculo contractual distinto |
| Eliminar terminal | #12 eliminar_tarjeta + #22; estado/ledger/pending locales comprobados | #22 decide propósito, tenant, cobro en curso y obligaciones remotas |
| Eliminar con contrato vigente | Continúa protegida en backend | El token de borrado no está ligado a un ID; faltan garantías para impedir retirar la vinculada mediante uso directo del token |
| Reconciliación histórica | Confirmación automática existente o revisión administrativa firmada | EXPIRADA no equivale a CANCELADA; no elimina historia |
| Cinco días | Escala desde la solicitud pendiente, configurable | No libera obligaciones ni activa/cancela por tiempo transcurrido |

La implementación no crea migraciones ni modifica schema/baseline. Reutiliza
algoback_operations, auditoría, mirrors, snapshots, servicios y permisos existentes.
No toca préstamos, caja, contabilidad ni Financial Core. No cambia precios ni
versiones. Ninguna suscripción/tarjeta/base persistente real fue modificada.

## Selección inequívoca del contrato operativo

El instalador CLOUD habilita `ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=true` por
defecto, con el contrato actualizado ya utilizado en la compra mensual real
confirmada por el propietario. Esto no acredita una renovación automática futura.
La opción se acepta en `install.answers`, se transmite como booleano a Ansible y
se guarda al exportar respuestas. Un valor instalado explícito se conserva al
repetir la instalación, salvo selección explícita por entorno/respuestas.
Ansible directo utiliza `app_algoback_updated_contract_enabled: true` por defecto.
Las actualizaciones conservan el entorno existente. No quitar la variable del
servicio: el fallback del backend sigue siendo `false` para compatibilidad.
`backend/.env.example` conserva esa selección conservadora para desarrollo local;
no es la plantilla de instalación productiva. No se modifica el backend ni se
realizan operaciones financieras al configurar el contrato.

La selección se hace antes del alta. #2 atómico registra la estrategia ATOMIC
junto a la operación y utiliza su UUID inmutable como clave duradera. El schema
histórico reserva la columna idempotency_key para comandos monetarios #7; no se
reescribe ni se cambia ese schema. #7 utiliza su propia clave registrada. El alta
sin cobrar_ahora también envía la clave estable #2, y no se reintenta
automáticamente como si el proveedor anterior garantizara idempotencia.

Los cortes de transporte/502/503/504 en #2 atómico solo pueden repetir dentro del
mismo intento duradero y la misma clave/ruta. Un500 con resultado persistido no
se reintenta automáticamente. No hay fallback a #7 ni nueva clave por timeout.
La operación incierta conserva su registro original. #4 puede acreditar el alta
vigente; la resolución se añade en auditoría sin reescribir el resultado histórico.

Si se perdió el ID del primer alta, #4 no se puede direccionar: se expone
EXTERNAL_SUBSCRIPTION_ID como evidencia faltante. No se inventa una consulta por
referencia externa. Es una ambigüedad contractual específica de descubrimiento,
no ausencia del contrato #2. Se conserva la clave original y se escala a revisión.

## Integridad de acceso y concurrencia

El alta vigente es la última operación de creación del tenant/vínculo. Los
pagos anteriores del mismo ID permanecen visibles en #8, pero no autorizan la
nueva generación. El guard de acceso consume alta_pagada de la generación
actual, o el recibo aprobado de ese #2, o la evidencia legacy #7/#8 de la misma
correlación. alta_pagada:false prevalece frente al historial anterior.

La lectura guarda alta_pagada incluso cuando el plan, monto y fecha no cambian.
Conserva cualquier #4 aceptado, incluidos estados terminales del flujo anterior,
aunque la lectura posterior falle. El guard compara estado/plan/ciclo con el
snapshot confirmado; una diferencia retira autorización y no borra pagos históricos.
Una respuesta tardía capturada antes de otra generación no puede proyectarse
sobre ella: el writer compara el UUID muestreado antes del HTTP con el vigente.
Esta comprobación también protege la actualización automática de entitlements.
Una operación #7 de otra generación se rechaza antes de ejecutarse o devolver
una aprobación antigua. No se repite un cobro si el alta vigente ya está pagada.

Altas, comandos y emisión de borrado usan el mutex canónico. Un token de borrado
ya emitido podría seguir siendo utilizado por el navegador: por ello se audita
solo su expiración (nunca el token), y se bloquea otra alta mientras esa capacidad
siga vigente. Cerrar el modal no revoca un token del proveedor; no se inventa una
revocación. Puede ser necesario esperar su expiración para volver a contratar.

La eliminación terminal requiere #4 cancelada/expirada, ninguna operación local
incierta, historial #8 completo disponible y ausencia de pagos pendientes. Si la
primera página no acredita toda la historia, se rechaza la emisión del token.
No se interpreta una página vacía obtenida por error como ausencia de obligaciones.
#22 es la última autoridad de validación concurrente y de titularidad remota.

Se conserva el bloqueo de borrado para contratos vigentes: emitir un token
amplio para borrar una secundaria no permite a AlgoCrédito garantizar que el
cliente no use ese mismo token para la vinculada. El contrato sí tiene #22, pero
su condición TARJETA_EN_USO (última tarjeta con consumo adicional pendiente) no
acredita exhaustivamente la regla local de proteger cualquier vínculo vigente.
Falta capacidad restringida por ID o garantía equivalente verificable.

## Tiempos, fechas e importes

Backend comercial #2/#7: timeout130000ms, mínimo de configuración efectivo130s;
lecturas/operaciones no monetarias mantienen límite corto. Navegador y proxy:
150s exclusivamente en contratación/cobro inicial. Nginx conserva CSP, CORS,
cabeceras, autenticación indirecta y los tiempos anteriores del resto de rutas.
No se abre ningún origen ni se altera el iframe bancario.

En resultados inciertos SIGNUP/PAYMENT con ID conocido, la UI consulta reconcile cada30s durante
un máximo inicial de3min. Son lecturas oficiales; no crea ni cobra otra vez. Se
cancela la espera al salir y permanece pendiente al agotarse. Si falta identidad
o evidencia, muestra revisión requerida y no entra en un bucle de consultas.

#2 inmediato omite fecha_primer_cobro y no usa trialEndsAt. Las renovaciones vienen
de AlgoBack. Se distinguen monto mensual, monto_ciclo del período sin impuestos y
cobro.monto procesado; no se multiplica un mensual redondeado para inventar un anual,
ni se calcula USD/DOP o prorrateo. El importe reducido histórico es intencional.
Las fechas8-10-2026/8-9-2027 requieren comprobar respuestas originales: ninguna
es prueba de pago y no se corrigió manualmente un registro.

## Caso926 y recuperación después del despliegue

El [caso terminal impagado](billing-terminal-unpaid-recovery.md) tiene una vía
automática estricta de comprobación #4/#8/#4. Resuelve el bloqueo técnico de una
petición antigua finalizada, sin afirmar CANCELADA ni alterar su resultado.
Si acredita todas las condiciones, no requiere ejecutar la excepción administrativa
para volver a contratar. Esta última conserva su función ante evidencia insuficiente.

Existe ahora un [cliente operativo firmado](billing-cancellation-recovery-operator.md)
para ejecutar la revisión administrativa existente. No requiere SQL ni agrega
permisos/endpoints. Mantiene consentimiento de cada envío, claves duraderas,
revisión de dos actores y validación temporal del documento; no opera926 por sí solo.

No se ejecutó ninguna operación sobre926. El contrato indica que fue cancelada
como prueba y que no debe reactivarse directamente. No usar #5 activar ni #10
para renovar esa vida. Una recontratación autorizada se solicita por #2 y puede
reutilizar el mismo ID, manteniendo aisladas las generaciones locales.

1. El propietario despliega manualmente y comprueba versión, salud, schema,
   configuración y disponibilidad confirmada del contrato remoto.
2. Solo lectura: #4, #8, #17 y #21; billing/reconcile, estado de acceso, operación
   original, intención y evidencia de cancelación. HTTP200 no acredita resolución.
3. Si persiste STATE_CHANGE incierto, aplicar el procedimiento firmado ya existente
   en [Billing final](../ALGOBACK_BILLING_FINAL.md), sección de recuperación
   administrativa. Dos actores delegados revisan evidencia oficial, identidad y
   tiempo. Conservar operación y auditoría; nunca resolver por cumplir cinco días.
4. Consultar tarjetas por #12 elegir/#13, sin token eliminar para una mera consulta.
   Registrar/verificar otra solo con autorización, si hace falta. Confirmar #21.
5. Sin operación incompatible ni capacidad de borrado vigente, confirmar nuevo
   plan/ciclo, precio autorizado y consentimiento expreso del propietario al cargo.
   #2 cobrar_ahora puede devolver reutilizada:true/ID926. Esto no es #5 activar.
6. Confirmar HTTP201 activa+cobro aprobado o #4 activa+alta_pagada:true; leer #8,
   acceso y renovación. Ante resultado desconocido, conservar intención y clave,
   consultar y escalar; no repetir con otra clave ni hacer un cargo retroactivo.
7. Probar #10 inmediato/programado únicamente con autorización específica. No
   ampliar derechos por un prorrateo positivo cuyo pago no esté acreditado.
8. Probar eliminación real solo con consentimiento y garantías aplicables. No
   borrar la suscripción en AlgoBack para reparar el vínculo o perder evidencias.

## Evidencia y clasificación final

Desarrollo y validación exclusivamente locales, proveedor contractual simulado,
PostgreSQL desechable, runtime no propietario sin BYPASSRLS. Los resultados finales,
fallos RED/GREEN y comandos constan abajo.

- IMPLEMENTED LOCALLY / VALIDATED WITH SIMULATORS: altas/recontrataciones admitidas,
  claves por ruta, generaciones, estados, lecturas y cambios sin obligación incierta.
- PENDING PRODUCTION VALIDATION: interoperabilidad real, pagos/renovaciones,
  inventario de tarjetas y transición de recontratación tras resolución histórica.
- BLOCKED BY PROVIDER DEPLOYMENT: activar el contrato actualizado mientras no esté
  confirmado el despliegue de AlgoBack. La opción permanece false por defecto.
- BLOCKED BY CONTRACTUAL AMBIGUITY: pago del prorrateo #10, capacidad de borrado
  específica de la secundaria con contrato vigente, sustitución contractual por ID,
  descubrimiento de la primera suscripción si se pierde su ID y respuesta.

Veredicto general: PARTIALLY COMPLETED. No READY FOR PRODUCTION.

| Funcionalidad | Clasificación individual |
| --- | --- |
| Alta pagada, consentimiento y errores oficiales #2 | IMPLEMENTED LOCALLY; VALIDATED WITH SIMULATORS; PENDING PRODUCTION VALIDATION |
| Recontratación cancelada/expirada, con ID reutilizado | IMPLEMENTED LOCALLY; VALIDATED WITH SIMULATORS; PENDING PRODUCTION VALIDATION |
| Generaciones, pago vigente, acceso y concurrencia | IMPLEMENTED LOCALLY; VALIDATED WITH SIMULATORS; PENDING PRODUCTION VALIDATION |
| Flujo anterior #2 seguido de #7 | IMPLEMENTED LOCALLY; VALIDATED WITH SIMULATORS; PENDING PRODUCTION VALIDATION |
| Consulta independiente, registro 3DS y predeterminada | IMPLEMENTED LOCALLY; VALIDATED WITH SIMULATORS; PENDING PRODUCTION VALIDATION |
| Eliminación con contrato terminal y sin obligaciones | IMPLEMENTED LOCALLY; VALIDATED WITH SIMULATORS; PENDING PRODUCTION VALIDATION |
| Borrado de secundaria con contrato vigente y token amplio | BLOCKED BY CONTRACTUAL AMBIGUITY; protección backend validada con simuladores |
| Sustitución de tarjeta vinculada por ID | BLOCKED BY CONTRACTUAL AMBIGUITY; predeterminada no equivale a sustitución |
| Cambio inmediato sin obligación incierta y cambio próximo ciclo | IMPLEMENTED LOCALLY; VALIDATED WITH SIMULATORS; PENDING PRODUCTION VALIDATION |
| Ampliación de derechos tras prorrateo positivo #10 | BLOCKED BY CONTRACTUAL AMBIGUITY; conservación de derechos previos validada |
| Reconciliación, escalamiento y revisión administrativa existente | IMPLEMENTED LOCALLY; VALIDATED WITH SIMULATORS; PENDING PRODUCTION VALIDATION |
| Descubrir primer ID perdido tras #2 incierto | BLOCKED BY CONTRACTUAL AMBIGUITY; intención/clave y bloqueo conservados |
| Disponibilidad del contrato actualizado en AlgoBack | BLOCKED BY PROVIDER DEPLOYMENT hasta confirmar disponibilidad; código local ya validado |
| Recuperación histórica926 | PENDING PRODUCTION VALIDATION y revisión autorizada de evidencia; no ejecutada |

## Informe A–Z

| Apartado | Resultado |
| --- | --- |
| A. Estado inicial | main/d88b608, producto1.3.34/schema153 detectados, árbol limpio; preservada recuperación anterior |
| B. Diferencias | El adapter perdía alta_pagada/reutilizada/monto_ciclo, requería servicio/aplicar no presentes y rechazaba prorrateo estructurado; la UI bloqueaba todo vínculo |
| C. Contratación | Se revalida catálogo, tarjeta #21 y consentimiento en backend |
| D. cobrar_ahora | #2 atómico con clave de operación, sin monto ni fecha histórica y sin #7 adicional |
| E. Errores | Definidos ciertos frente a desconocidos; mensajes comprensibles y sin cuerpo secreto |
| F/G. Cancelada/expirada | Recontratación #2 admitida solo después de confirmar estado y ausencia de operaciones incompatibles |
| H/I. reutilizada/IDs | Generación local por operación/correlación; conserva historial, excluye pagos/comandos de vidas anteriores |
| J/K. Plan, upgrade/downgrade | #10 existente y mismo consentimiento; backend valida mapping, estado, pago y método |
| L. Inmediato/programado | Aplica solo tras confirmar #4; programa conserva límites actuales; prorrateo positivo sigue pendiente de pago identificable |
| M. Tarjetas | #21 sin sesión al cargar; administración #12/#13, registro 3DS y selección #16 reutilizados |
| N/O. Eliminación | Propósito eliminar tras consentimiento; controles locales/ledger y #22; contrato vigente sigue protegido por alcance amplio del token |
| P. #21 | Seleccionada/aptitud/vence son lectura autorizada, no aprobación bancaria ni sustitución contractual |
| Q. Reconciliación | conserva intención, operaciones y evidencia; resultado HTTP no sustituye estado público |
| R. Cinco días | antigüedad de la operación, escala revisión sin mutación financiera automática |
| S. Caso926 | no operado; no #5 activar; revisión histórica previa y recontratación #2 solo autorizada por el propietario |
| T. Fechas | primer cobro inmediato sin fecha_primer_cobro, renovación oficial, historia intacta |
| U. Precios | mensual/ciclo/cobro separados, catálogo autoritativo, sin cambiar los importes temporales |
| V. Seguridad | DPoP/RBAC/tenant/HMAC/RLS/idempotencia/3DS conservados; no PAN/CVC en backend, tokens solo efímeros |
| W. RED/GREEN | pruebas contractuales primero RED; estados, generaciones y carreras en PostgreSQL desechable; resultados finales debajo |
| X. Archivos | adapter/provisioning/catalog/guard/controller Billing, UI/API/modelos de suscripción, timeout comercial, templates/config, fixtures y pruebas; documentación canónica |
| Y. Riesgos | disponibilidad real pendiente; alcance de borrado, prorrateo y descubrimiento del primer ID no plenamente verificables |
| Z. Producción | exclusivamente propietario: lectura, revisión autorizada, confirmación del despliegue y consentimiento separado para cargos/cambios |

## Comandos y evidencias

- Backend: `npm run test:build`, `npm run build`, `npm run test:architecture`.
  test:build usa URL ficticia/.env deshabilitado; las omisiones PostgreSQL son
  condicionales, no resultados PASS. No ejecutar hooks que limpian una DB persistente.
- Frontend: `npm run verify:full` (tipos app/spec, arquitectura, tests y producción).
- PostgreSQL completo: `bash deployment/tests/postgres-complete.test.sh`.
  Focal: misma preparación canónica desechable y archivos postgres-billing-
  updated-contract/recovery/initial-charge y postgres-algoback-lifecycle.
- Billing E2E anterior: `bash deployment/tests/billing-local-e2e.test.sh`.
- Billing E2E actualizado: `BILLING_E2E_UPDATED_CONTRACT=1 bash deployment/tests/billing-local-e2e.test.sh`.
- WebKit móvil: añadir `BILLING_E2E_BROWSER=webkit BILLING_E2E_MOBILE=1` al mismo
  harness, en ambos modos. La matriz anterior y la nueva se ejecutan por separado,
  no se sustituyen ni se marcan como omisiones aprobadas.
- Despliegue: deployment-contract, nginx-render y nginx-operational en loopback.
  Render/runtime usan Python con Jinja2 ya instalado; no se instaló dependencia nueva.
- Integridad de migraciones: suite backend canónica; ningún archivo DB fue cambiado.
- Cierre: `git diff --check`.

Fallos conservados: contrato inicial11 RED (campos/clave/errores del nuevo #2 y
#4/#10); PostgreSQL inicial detectó un comparador UUID/text corregido usando
metadata tipada; fixtures iniciales carecían del origen modal y del provisioning
normal de registro. La primera nueva matriz Chromium1 PASS/1 FAIL/4 no ejecutadas
expuso esa preparación incompleta. La siguiente4 PASS/1 FAIL/1 no ejecutada expuso
un selector de prorrateo con dos elementos. Se corrigieron preparación/selector
sin debilitar assertions ni autenticación. Las regresiones siguientes son GREEN.
Las ejecuciones previas no se declaran como PASS global.


## Resultado final ejecutado

| Validación | Resultado real |
| --- | --- |
| PostgreSQL focal | 84 PASS,0 FAIL,0 SKIP |
| PostgreSQL completo final | 1022 PASS,0 FAIL,0 SKIP |
| Backend completo | 1002 PASS,0 FAIL,196 omisiones condicionales |
| Frontend completo | 1319 PASS,0 FAIL |
| Tipos backend/app/spec y arquitectura | PASS |
| Builds de producción | PASS |
| Chromium, matriz anterior | 44 PASS |
| Chromium, contrato actualizado | 6 PASS |
| WebKit móvil, matriz anterior | 44 PASS |
| WebKit móvil, contrato actualizado | 6 PASS |
| Matriz PostgreSQL/runtime no propietario por harness | 70 PASS,0 FAIL/SKIP |
| Contratos de despliegue | PASS; no se ejecutó despliegue real |
| Nginx render y runtime TLS real en loopback | PASS, hosts únicos y separados |
| Flag de disponibilidad | PASS; una cadena «false» no habilita el contrato |
| Integridad de migraciones | 11 PASS,0 FAIL/SKIP |
| git diff --check | PASS |
| AlgoBack real / tarjetas reales / cobros reales | NO EJECUTADO |

Logs temporales locales: /tmp/billing-payment-recovery-focus.log,
/tmp/apiw-final-postgres.log,
/tmp/apiw-final-backend.log,
/tmp/apiw-final-frontend.log,
/tmp/apiw-final-chromium.log,
/tmp/apiw-final-webkit.log,
/tmp/apiw-legacy-chromium.log,
/tmp/apiw-legacy-webkit.log,
/tmp/apiw-final-migration-integrity.log,
/tmp/billing-updated-deployment.log y /tmp/billing-updated-nginx-operational.log.
No se distribuyen como contenido del runtime ni son evidencia productiva.

Los guards finales cubren además la revocación de alta_pagada con plan/fecha sin
cambios, la negativa a ejecutar o presentar como aprobación un #7 de otra vida,
y la ausencia de derechos nuevos mientras #10 siga IN_FLIGHT. Un prorrateo
positivo mantiene confirmación pendiente; no se presenta como COMPLETED.
Se conserva la suscripción histórica y no se concede pago por el paso del tiempo.

RED terminal: /tmp/billing-terminal-read-red.log,82 PASS/2 FAIL (escenario y
suite contenedora); devolvía activa tras aceptar cancelada. GREEN final:
/tmp/billing-terminal-read-final.log y suite focal actual84 PASS. El test verifica
estado cancelada, pago histórico preservado y escritura denegada. No se cambió
una expectativa para ocultar el defecto.

Incidencias de ejecución conservadas: un arranque inicial del cluster PostgreSQL
falló antes de ejecutar casos; la nueva ejecución completa terminó1022 PASS. Una
ejecución backend anterior falló en una prueba de timeout HTTP de40ms bajo carga;
la ejecución completa final pasó sin relajar esa prueba. El build frontend final
emitió NG8107 por un encadenamiento opcional redundante; terminó correctamente.
Estos resultados no acreditan disponibilidad ni aprobación bancaria real.

## Archivos modificados en esta intervención

Rutas relativas al repositorio; cada grupo se verificó con sus suites y los gates
completos indicados. No incluye modificaciones de fases anteriores ya incorporadas
en d88b608. No se añadieron dependencias ni archivos database.

| Grupo / motivo | Archivos |
| --- | --- |
| Contrato, errores, claves y timeout comercial | backend/src/modules/subscriptions/algoback/algoback.schemas.ts; backend/src/modules/subscriptions/algoback/algoback.client.ts; backend/src/modules/subscriptions/algoback/algoback.errors.ts; backend/src/core/config/environment.ts |
| Altas, generaciones, comandos, capacidades y reconciliación | backend/src/modules/subscriptions/algoback/algoback-provisioning.service.ts; backend/src/modules/subscriptions/algoback/algoback-provisioning.repository.ts; backend/src/modules/subscriptions/algoback/algoback.service.ts |
| Proyección/entitlements y guard de acceso | backend/src/modules/subscriptions/algoback/algoback-catalog.repository.ts; backend/src/modules/subscriptions/algoback/algoback-catalog.service.ts; backend/src/modules/subscriptions/subscription-policy.service.ts; backend/src/modules/subscriptions/billing.controller.ts |
| Página, modelos, mensajes y consulta acotada | frontend/src/app/features/subscription/pages/subscription.page.ts; frontend/src/app/features/subscription/pages/subscription.page.html; frontend/src/app/features/subscription/models/subscription.models.ts; frontend/src/app/features/subscription/data-access/subscription-api.service.ts; frontend/src/app/features/subscription/domain/subscription-presentation.ts |
| Administración existente y timeout comercial del navegador | frontend/src/app/features/subscription/components/algoback-payment-methods.component.ts; frontend/src/app/core/auth.interceptor.ts |
| Pruebas contractuales/backend/runtime | backend/test/algoback-updated-contract.test.ts; backend/test/postgres-billing-updated-contract.test.ts; backend/test/fixtures/billing-e2e-server.ts |
| Pruebas frontend/navegador | frontend/src/app/features/subscription/pages/subscription.page.spec.ts; frontend/src/app/features/subscription/components/algoback-payment-methods.component.spec.ts; frontend/e2e/billing/billing-updated.e2e.ts; frontend/playwright.billing.config.ts |
| Configuración y harness canónicos | backend/.env.example; deployment/env/app.env.j2; deployment/nginx/app.conf.j2; deployment/tests/billing-local-e2e.test.sh |
| Contrato, decisiones, pruebas, estado y procedimiento | backend/docs/integrations/algoback-api-w-updated-contract.md; backend/docs/ALGOBACK_BILLING_FINAL.md; docs/PROJECT_STATE.md; docs/ARCHITECTURE.md; docs/DECISIONS.md; docs/INVARIANTS.md; docs/TESTING.md |

No hubo modificaciones en archivos de database, versiones ni precios; HEAD
permanece d88b608. Financial Core PROTECTED. Sin commit/push/tag/deploy.


## Actualización autorizada16-11 — eliminación con renovación cancelada

La petición concreta del propietario habilita en el adaptador `cancelada_pendiente`,
con los mismos controles de operaciones/historial pendientes y decisión final #22 que
la eliminación terminal. Se retira el bloqueo local por solo fecha futura; no se cambia
el acceso pagado, precio o contrato. Se bloquea reactivación mientras viva una capacidad
de borrado emitida. Las observaciones previas sobre atomicidad/binding remotos siguen
sin certificarse; no son garantías que esta habilitación implemente en AlgoBack.
[Pruebas locales y alcance](payment-method-detachment-contract-2026-11-15.md).
