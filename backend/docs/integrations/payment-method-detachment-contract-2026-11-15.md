# Desvinculación con cancelación programada: contrato y decisión —2026-11-15

**Actualización16-11: flujo estándar habilitado localmente para cancelación programada.**
La petición concreta más reciente del propietario autoriza ofrecer el botón y utilizar
#12/#22 existentes aun con período pagado vigente. Esto sustituye el bloqueo local de
estado descrito abajo; no implementa ni certifica el protocolo v1 propuesto. Los hallazgos
previos se conservan como historia y límites remotos, no como impedimento actual del botón.

## Implementación autorizada16-11

- Se añade `cancelada_pendiente` a la elegibilidad de la acción y a emisión de sesión de
  eliminación, exclusivamente bajo el contrato actualizado existente. No se espera a la
  fecha de corte. `activa` permanece bloqueada. Backend y frontend coinciden.
- Se conservan lecturas oficiales, permisos, tenant, mutex, control de altas/comandos/cobros
  pendientes e historial #8 completo sin pagos pendientes. AlgoBack toma la decisión final
  en #22: un rechazo no se convierte en borrado local ni en acceso concedido.
- La ventana de borrado ya auditada se aplica también a `activar`: mientras un token de
  eliminación siga vivo no se puede reactivar la renovación desde AlgoCrédito. Cerrar
  la ventana no revoca ese token; puede ser necesario esperar su TTL. No se agrega otro
  mecanismo de tokens ni se presupone exclusión de jobs remotos.
- Se reutilizan confirmación, ID real, DELETE directo, lectura posterior, errores y
  recuperación aprobados. No hay cargos, reembolsos ni sustitución de tarjetas por el cambio.
  Precio contratado (incluido US$1 real), catálogo, fecha pagada e historia no se modifican.
- El texto aportado16-11 es una conversación histórica con respuesta de01-10 sobre el
  portal, anterior al #22 actualizado del proyecto. Se utiliza la ruta vigente ya integrada;
  no se incorporan instrucciones ajenas, contactos, credenciales ni precios antiguos del adjunto.

RED: nuevas expectativas de sesión autorizada con cancelación programada fallaron frente
al bloqueo previo. GREEN: PostgreSQL focal15/15; módulo frontend192/192; PG de regresión
Billing101/101 y Chromium10/10, incluido cancelar renovación → eliminar última tarjeta →
lista vacía sin otro cobro/alta y mismo corte pagado. Estos resultados usan simuladores y
roles restringidos en bases desechables; no acreditan comportamiento real del proveedor.
Las expectativas previas de bloqueo por solo estado programado se cambian por esta petición
expresa; se conservan y amplían los casos de obligaciones, errores, aislamiento y concurrencia.
La prueba de cambio remoto posterior a la lectura deja explícito que emitir una sesión no
es aprobación financiera: #22 sigue siendo autoridad final, sin promesa de atomicidad remota.
Tipos backend sin emisión y frontend `verify` PASS. Versión vigente1.5.5 de ambos
manifiestos conservada; los cortes1.5.4 siguientes son históricos.
Logs: `/tmp/algocredito-delete-cancelled-2026-11-16/`.

Alcance: `algoback-provisioning.service.ts`, control de disponibilidad y explicación de
`algoback-payment-methods.component.ts`, specs y fixture/E2E de cancelación programada.
Sin migraciones, baselines, cambios de versión ni operaciones reales/persistentes.
**GO técnico local del flujo solicitado. No GO productivo ni certificación de las garantías
remotas del diseño v1.** Las secciones siguientes son la investigación/diseño anteriores.

Se continúa únicamente el bloqueo A. La recuperación de sesiones y la presentación
aprobadas14-11 no se modifican ni se recertifican. No se alteró código de producto,
Billing Core, precios, permisos, schema194, baselines ni versión1.5.4.

## Seguimiento autorizado: disponibilidad del servidor

El propietario autorizó el diseño y la implementación **local** de estas garantías,
condicionada al acceso al código correspondiente de AlgoBack y a no alterar contratos
financieros. No hace falta volver a pedir esa misma autorización. La activación en
AlgoCrédito sigue condicionada a implementación y evidencia reales.

Se identificaron los proyectos de `/Users/wilmegonzalez/Documents/GitHub`: AlgoCrédito,
Admin, Admin-instances, collections y mobile. Las referencias a #12/#22 son clientes,
contratos y fixtures; no se encontró el servidor propietario de esos endpoints ni sus
jobs de cobro. No se afirma haber buscado en toda la Mac. Se solicitó la ruta si existe
fuera de estos árboles; sin un checkout identificado se aplica la alternativa autorizada:
**especificación del proveedor y aceptación, sin implementación financiera ficticia**.
No se accedió a endpoints productivos ni se utilizó una base persistente.

Aclaración de configuración: **no hace falta el código servidor para consumir las APIs
existentes de alta/listado/eliminación**. La base procede de configuración y las rutas ya
están implementadas; pedir acceso a AlgoBack aplica a modificar/verificar sus garantías
internas autorizadas, no a reconstruir esa integración. En el `backend/.env` de este
checkout no están las dos variables de base AlgoBack; tampoco están en el entorno del
proceso de herramientas. Se solicitó únicamente la ruta del archivo de entorno utilizado,
sin credenciales. No se deduce de ello la configuración de otros procesos o servidores.
No se hizo ninguna llamada a AlgoBack ni se cambió la guarda por esta aclaración.

## Garantías comprobadas y límites de la evidencia

Fuente normativa disponible: [API W actualizada13-10](algoback-api-w-updated-contract.md),
contrastada con BillingP3/FINAL y los consumidores actuales. Es documentación del contrato,
no código de AlgoBack ni prueba de su despliegue/enforcement. Las descripciones antiguas
que delegan «cobros y dependencias» al proveedor no especifican por sí mismas atomicidad.
No se encontró en los contratos disponibles una garantía adicional que cierre el bloqueo.

| Operación | Declarado/consumido y comprobado localmente | Garantía que no acredita |
| --- | --- | --- |
| #12 POST `/api/w/sesiones-pago` | HMAC, tenant del servidor, propósito `eliminar_tarjeta`; petición estricta `{tenant_id,proposito}`, respuesta `{token,expira_en}` | Autorizar el ID elegido, obligación global, exclusión con jobs, revocación o recibo idempotente |
| #13 GET `/pago-externo/metodos-pago` | Bearer temporal, lista enmascarada; vacía es válida | Elegibilidad para borrar, vínculos de todas las suscripciones, autorizaciones/cobros en curso |
| #21 GET `/api/w/clientes/:tenant_id/metodo-pago` | HMAC, tarjeta que cobraría y `apta_para_cobro` | `apta_para_borrar`, obligaciones o bloqueo atómico; no son decisiones equivalentes |
| #22 DELETE `/pago-externo/metodos-pago/:id` | ID real, Bearer de propósito borrado; éxito/mensaje o errores de restricciones | Semántica exhaustiva en cancelación programada, locks compartidos con renovación/reintentos y recuperación idempotente tras respuesta perdida |

El contrato cita `COBRO_EN_CURSO`, `RECURRENTE_DE_OTRAS_EMPRESAS` y `TARJETA_EN_USO`;
esta última condición describe última tarjeta con consumo adicional pendiente. No demuestra
que esos rechazos cubran todas las obligaciones/autorizaciones y carreras solicitadas.
No se afirma una vulnerabilidad explotada ni que el proveedor carezca internamente de locks:
**no existe garantía verificable suficiente en el contrato disponible**.

Puntos de integración exactos:
- `billing.controller.ts`: cuerpo interno solo `purpose`, tenant tomado de autenticación;
  ruta protegida por `subscription.manage` en `subscriptions.routes.ts`.
- `algoback.schemas.ts`: #12 no admite `metodo_pago_id`; #21 no declara obligaciones.
- `algoback.client.ts`: clave durable disponible en #2/#7, no autorizada para #12.
- `algoback-provisioning.service.ts`: emisión exige estado terminal, operación local
  resuelta e historial #8 completo sin pendientes. Mutex `subscription-command` local.
- `algoback-payment-api.service.ts`: #22 no lleva clave/recibo idempotente contractual.

## Por qué un cambio exclusivamente local no basta

Una lectura que indique ausencia de pagos precede a DELETE: entre ambas puede empezar
una autorización, renovación o reintento remoto. #8 solo consulta un vínculo y no enumera
necesariamente autorizaciones o deudas de otros vínculos. El mutex PostgreSQL de AlgoCrédito
no participa en la transacción de #22 ni en los jobs de AlgoBack. Releer dos veces o serializar
la interfaz no cierra esa ventana. Una404 posterior tampoco identifica inequívocamente el
resultado del DELETE original. La idempotencia de cobros #2/#7 no se hereda automáticamente.

Las pruebas actuales muestran que incluso sin deuda y con acceso pagado válido se deniega
la emisión en `cancelada_pendiente`. Es la reproducción del bloqueo funcional, **no PASS del
comportamiento deseado**. Se conservó esta protección conforme a la autorización anterior
«solo con garantías remotas comprobadas». No se activa un bypass ni un éxito visual falso.

## Contrato técnico requerido — diseño autorizado, NO IMPLEMENTADO

Se concreta el bosquejo anterior en dos artefactos normativos de diseño:

- [Contrato OpenAPI3.1 y JSON Schema](algoback-card-detachment-v1.openapi.json): solicitudes,
  respuestas, alcance, códigos y reglas de #12/#22; #13/#21 conservan sus lecturas actuales.
  `info.version=desvinculacion-v1` identifica el protocolo propuesto, no una versión comercial.
- [Aceptación para el servidor real](algoback-card-detachment-v1.acceptance.feature):
  **27escenarios/39variantes, NOT RUN**, sin step definitions ni registro como suite aprobada.
  Los pasos deberán utilizar la implementación real local y sus mecanismos canónicos.

La propuesta está marcada `NOT_IMPLEMENTED_PROVIDER_SOURCE_UNAVAILABLE`. No representa
un contrato ya aceptado, desplegado o cumplido por AlgoBack. Sustituye únicamente el
bosquejo previo; conserva la evidencia histórica y las restricciones vigentes.

1. **#12, capacidad acotada.** Solicitud v1 firmada con `tenant_id`, `metodo_pago_id`,
   `actor_id`, `sesion_actor_id`, `operacion_id`, propósito y acción. Actor/sesión se obtienen
   de la autenticación de AlgoCrédito; el emisor procede de su credencial S2S. No se aceptan
   identidades elegidas por el navegador ni se copia un directorio de usuarios a AlgoBack.
   Se retorna alcance explícito, autorización, modo y vencimientos. El TTL vigente no aumenta.
   El identificador de operación es estable; emitir otra autorización no crea otra eliminación.
2. **#22, exclusión en AlgoBack.** Bajo los controles canónicos del proveedor, revalidar
   todas las obligaciones que realmente requieren ese instrumento, todos sus vínculos,
   autorizaciones bancarias, cobros e intentos pendientes o inciertos. Coordinar con la
   preparación de intenciones monetarias, renovación, reactivación y cambios de vínculos.
   Una intención durable mantiene el bloqueo durante la llamada externa a la pasarela;
   no se promete una transacción distribuida ni se mantienen locks SQL por una espera bancaria.
3. **Última tarjeta y condiciones intactas.** Si la renovación está efectivamente cancelada
   y ninguna obligación requiere la tarjeta, se permite retirar la última; predeterminada
   queda nula. Otras tarjetas siguen la selección vigente. No se sustituyen vínculos ni se
   modifican importes, impuestos, descuentos, facturas, pagos, saldos o fecha pagada de acceso.
   La evaluación de dependencia debe reutilizar la autoridad existente, no inventar otra
   definición financiera. Si no puede determinarse, se deniega sin mutación.
4. **Resultado perdido.** #22 exige `Idempotency-Key=operacion_id`. Desvinculación, recibo
   y auditoría confirman juntos. Un reintento autorizado devuelve el mismo recibo sin efectos
   nuevos. Después de confirmar, #12 puede emitir capacidad `consultar_resultado` para el
   mismo actor/operación, incluso tras reautenticación y con tarjeta retirada. El límite
   `resultado_disponible_hasta` es explícito y posterior al TTL; el proveedor debe acreditar
   su retención efectiva. Al agotarse devuelve410 y conserva una marca que impide reejecutar
   esa clave. No se convierte una404 en prueba de éxito ni se promete retención indefinida.
5. **Revocación, rotación e identidad.** Se extiende #12 con `accion=revocar`, sin endpoint
   paralelo. Revocar y ejecutar se ordenan dentro de AlgoBack: revocación confirmada primero
   deniega DELETE; DELETE confirmado primero conserva su resultado. Una autorización nueva
   de la misma operación invalida la anterior antes de responder. El token sigue siendo
   bearer, con actor delegado por el emisor, **no prueba de posesión ni otro login del usuario**.
   Cerrar o expirar la sesión local no se declara revocación remota hasta recibir confirmación;
   ante fallo de entrega, la ventana residual termina por revocación efectiva o TTL.

La clave del resultado se limita a emisor/empresa/operación y su huella fija actor,
instrumento, propósito y protocolo. La sesión pertenece a cada autorización, permitiendo
recuperar un resultado tras reautenticación sin cambiar su actor original. UUID coincidente
en otra empresa nunca recupera el recibo ajeno. #13 usa su autorización de lectura habitual;
#21 continúa informando aptitud de cobro, **ninguna autoriza desvinculación por sí misma**.
Los nuevos errores diferencian revocación, expiración, alcance, obligaciones, cobro,
autorización bancaria, reintento, conflicto de clave y resultado no disponible. Conservar
HMAC/RBAC, TLS, orígenes CORS exactos, mensajes sin datos ajenos y ausencia de secretos en logs.

**Compatibilidad:** el marcador v1 solo se negocia para el flujo nuevo; las peticiones y
respuestas legacy se conservan. Un servidor anterior que ignore campos y devuelva un token
amplio no cumple: el cliente deberá descartar esa respuesta, sin fallback. El flag de contrato
actualizado antiguo no prueba estas garantías. No se amplía hoy el consumidor estricto ni se
retira su filtro de estado. El custodio de AlgoBack deberá verificar su modelo y reutilizar
sus controles existentes antes de implementar. Una necesidad de cambiar economía o condiciones
financieras existentes queda fuera de esta autorización y debe separarse.

## Validación nueva de estos artefactos

Ejecutado: lectura JSON, resolución de26referencias locales, compilación de10esquemas
JSON Schema2020-12 con AJV/formatos ya instalados, ejemplos sintéticos de emisión,
revocación y recibo y rechazos de forma; comprobación de27IDs de escenarios sin duplicados.
Es **validación estructural del diseño**, no certificación funcional de AlgoBack ni
validación completa de OpenAPI con un validador dedicado. Logs:
`/tmp/algocredito-detachment-provider-spec-2026-11-15/spec-validation.log`.

**NOT RUN:** todos los escenarios del proveedor, incluidos borrado real local de última
tarjeta, múltiples suscripciones, concurrencia con jobs, recibos tras caída y revocación.
Falta el servidor y su base desechable para implementar los pasos. No se ejecutaron otra vez
las suites aprobadas de sesiones, UI ni las guardas siguientes. No se modificaron archivos
runtime, tests previos, migraciones, baselines, versiones o configuración persistente.

## Evidencia focal anterior — no repetida en este seguimiento

| Prueba | Resultado / alcance real |
| --- | --- |
| PostgreSQL17 desechable desde baseline194, runtime NOSUPERUSER/NOBYPASSRLS | **14PASS/0FAIL/0SKIP** (13escenarios + contenedor Node) |
| Contrato backend #12/#21 y límites de idempotencia | **4/4 PASS**, transporte inyectado, sin base ni red real |
| Cliente directo #13/#22 en Chromium Headless | **10/10 PASS**, fetch simulado; no son E2E del proveedor |
| Tipos de specs frontend, `bash -n`, `git diff --check` | PASS |

PG: cancelación programada pagada sin deuda, rechazo repetido, pago remoto pendiente,
cuatro estados de cobro local pendiente, renovación simulada antes/después de la lectura
(bloqueo de emisión), dos peticiones concurrentes con lock real, proveedor indisponible,
control terminal de #12 y aislamiento de historial/operaciones/vínculos entre dos empresas.
Se comparan importe7.25USD, ciclo, fecha pagada, pagos e intentos existentes antes/después;
acceso pagado conserva escritura en cancelación programada. El fixture especial no exige US$1.
Cliente: éxito contractual, lista de una tarjeta, seis rechazos, respuesta perdida sin
replay y DELETE repetido con404 sin recibo falso. No prueba el estado interno del proveedor.

**No ejecutado/no certificado:** desvinculación exitosa de última tarjeta en cancelación
programada; DELETE vs job real de renovación/autorización; deudas entre suscripciones
remotas; binding/IDOR y retención del resultado dentro de AlgoBack. El checkout no aporta
implementación de servidor ni contrato suficiente para convertir esos puntos en PASS.
No se reconstruyó un servidor hipotético para simular como existentes esas garantías.

No se repitieron sesiones/3DS, UI, frontend completo, P0, Financial E2E ni Admin ya aprobados:
no hay cambio de producto que lo requiera. El primer ensayo PG falló por fixtures inválidos
(`finished_at` requerido para RECONCILIATION_REQUIRED; luego inferencia del parámetro SQL).
Se corrigió exclusivamente el fixture, sin relajar constraints ni aserciones. Solo el ensayo
final se considera PASS. Logs: `/tmp/algocredito-card-detach-2026-11-15/`.

## Archivos y reproducción

Nuevos: `backend/test/billing-card-deletion-contract.test.ts`,
`backend/test/postgres-billing-card-deletion-guard.test.ts`,
`frontend/src/app/features/subscription/data-access/algoback-card-deletion-contract.spec.ts`.
El arnés existente incorpora `BILLING_CARD_DELETION_GUARDS_ONLY=1`: termina tras PG y no
hace build ni ejecuta suites aprobadas. Sin cambios en lógica runtime o archivos financieros.

```bash
BILLING_CARD_DELETION_GUARDS_ONLY=1 bash deployment/tests/billing-local-e2e.test.sh
# En backend, entorno sintético habitual, DOTENV_CONFIG_PATH=/dev/null:
node --import tsx --test test/billing-card-deletion-contract.test.ts
# En frontend, con CHROME_BIN local disponible:
npx ng test --watch=false --browsers=ChromeHeadless --include='src/app/features/subscription/data-access/algoback-card-deletion-contract.spec.ts'
npm run typecheck:spec
```

**Dictamen: NO-GO fundamentado para la desvinculación programada.** Recuperación anterior
conservada. No se consultó ni alteró contrato real US$1, precios comerciales ni producción;
no hubo cargos, reembolsos, commits, push, builds productivos, paquetes, tags o deploy.
