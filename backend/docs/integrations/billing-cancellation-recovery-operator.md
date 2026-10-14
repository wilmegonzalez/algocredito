# Recuperación auditada y vuelta a contratar

Para un [contrato terminal impagado](billing-terminal-unpaid-recovery.md) que
cumpla la comprobación estricta del lector canónico, Actualizar estado puede
habilitar la nueva contratación sin este procedimiento administrativo. No se
confirma por ello la ejecución de la cancelación original. Esta guía sigue
aplicando a los casos que requieren revisión externa/independiente.

La herramienta incorpora la revisión administrativa ya existente; no modifica
la política de autorización ni abre endpoints nuevos. No borra la operación,
no convierte EXPIRADA en CANCELADA, no modifica fechas históricas y no cobra.
El propietario ejecuta este procedimiento después de su despliegue manual.
La suscripción926 no fue operada durante el desarrollo.

## Resultado esperado

Inspeccionar → preparar propuesta → registrar propuesta → revisión de otra
persona → aprobar → consultar Billing → volver a contratar desde la web.

Tras resolver la revisión: stateConfirmationPending=false, sin STATE_CHANGE
pendiente y reconciliation=COMPLETED, si no hay otras operaciones incompatibles.
Con contrato actualizado habilitado y sin otros bloqueos, canContract=true.
El servicio permanece en solo consulta hasta confirmar el pago del alta nueva.
Una tarjeta chargeable puede reutilizarse sin registrarla nuevamente.

## Preparación por el administrador autorizado

El ejecutable está incluido en el build de producción:

```bash
node /opt/algocredito/current/backend/dist/operations/billing-cancellation-recovery.cli.js --help
```

La API interna debe estar habilitada con credencial propia, vigente y separada
de AlgoBack/usuarios. Reutilizar las instrucciones canónicas de plataforma
interna en [Billing final](../ALGOBACK_BILLING_FINAL.md), sección «Procedimiento
para el propietario después del despliegue manual». No exponer el secreto en
comandos, logs, chats ni archivos del release. El cliente no lee .env, no carga
configuración del servidor y no conecta a PostgreSQL.

El administrador autorizado provisiona un perfil privado por persona:

```json
{
  "origin": "http://127.0.0.1:3000",
  "clientId": "IDENTIDAD_REAL_DE_LA_PLATAFORMA",
  "keyId": "IDENTIFICADOR_REAL_DE_LA_CLAVE",
  "secret": "SECRETO_HMAC_VIGENTE_BASE64URL",
  "actorId": "UUID_REAL_DE_LA_PERSONA_DELEGADA"
}
```

El perfil tiene que pertenecer al usuario que ejecuta la herramienta, con
permisos0600 o0400. HTTP solo está permitido para IP loopback literal; para una
plataforma remota se exige HTTPS, sin redirecciones ni credenciales en la URL.
No hay opciones para cambiar el actor en una solicitud ya preparada.

La identidad humana sigue delegada por la autoridad firmante del contrato
existente: el cliente no implementa login/MFA nuevo. Dos archivos con UUID
inventados no equivalen a dos personas. El administrador debe certificar dos
actores legítimos y la segunda persona debe realizar una revisión real. Los
actores pueden utilizar claves distintas vigentes bajo el mismo clientId.

En una sesión administrativa privada, definir rutas, sin secretos:

```bash
RECOVERY_TOOL=/opt/algocredito/current/backend/dist/operations/billing-cancellation-recovery.cli.js
RECOVERY_WORK=/var/lib/algocredito/billing-recovery
RECOVERY_PROFILE=/ruta/privada/proponente.json
RECOVERY_REVIEWER_PROFILE=/ruta/privada/revisor.json
RECOVERY_TENANT=UUID_LOCAL_REAL_DE_LA_EMPRESA
RECOVERY_EVIDENCE=/ruta/privada/confirmacion-original.png
RECOVERY_REFERENCE=REFERENCIA_REAL_DEL_DOCUMENTO
RECOVERY_CONFIRMED_AT=FECHA_ISO_CONFIRMADA_POR_LA_FUENTE
mkdir -p "$RECOVERY_WORK"
chmod 700 "$RECOVERY_WORK"
cd "$RECOVERY_WORK"
```

Los valores anteriores son placeholders, no comandos preconfigurados para926.
RECOVERY_TENANT es el UUID local, no el tenant numérico externo. No generar un
tenant ni reutilizar otro identificador para obtener acceso. Usar un directorio
nuevo por revisión; la herramienta rechaza sobrescribir resultados anteriores.

## 1. Inspección

```bash
node "$RECOVERY_TOOL" inspect --profile "$RECOVERY_PROFILE" \
  --tenant "$RECOVERY_TENANT" --output inspection.json
```

Es un GET firmado del endpoint de recuperación existente. Conserva identidad,
estado, intención original, operación, fecha y referencias de propuestas.
No implica resolución y no consulta ni modifica otras empresas.

## 2. Revisar evidencia y preparar propuesta

La captura aportada por el propietario registra la llamada a926 y explica la
cancelación seguida de expiración. Se revisa como evidencia externa; no como
un recibo JSON recuperado ni como confirmación automática de obligaciones.
Conservar su procedencia original y comprobar correspondencia con el tenant,
suscripción y operación inspeccionados. La herramienta calcula SHA-256 del
archivo local; ese hash acredita integridad, no autenticidad.

confirmedAt debe provenir de una confirmación real de la fuente posterior a la
solicitud y no futura. No usar la fecha actual, la fecha de corte histórica,
la hora de extracción del archivo ni sumar milisegundos arbitrariamente. Si la
fuente solo da la hora del evento al segundo, y no acredita una confirmación
posterior al timestamp preciso de la operación, conservar el bloqueo: completar
la procedencia/fecha real de la comunicación o tramitar una revisión adicional.
La herramienta no inventa esos datos ni modifica las validaciones del servidor.

```bash
node "$RECOVERY_TOOL" prepare-proposal --profile "$RECOVERY_PROFILE" \
  --inspection inspection.json --evidence "$RECOVERY_EVIDENCE" \
  --reference "$RECOVERY_REFERENCE" --confirmed-at "$RECOVERY_CONFIRMED_AT" \
  --reason "Confirmación oficial de cancelación revisada" --output proposal-request.json
```

Este paso no realiza HTTP. El archivo privado contiene el cuerpo exacto,
identidad, hash de evidencia, correlationId y clave idempotente duradera.
Revisarlo antes de autorizar su envío. No contiene secretos ni el documento.

```bash
node "$RECOVERY_TOOL" submit --profile "$RECOVERY_PROFILE" \
  --request proposal-request.json --evidence "$RECOVERY_EVIDENCE" \
  --output proposal-receipt.json --execute
```

REVIEW_REQUIRED registra la propuesta; todavía no desbloquea la contratación.
El backend valida identidad, intención, tiempos, estado remoto y operaciones
posteriores. No se llama a cancelar, activar ni cobrar en AlgoBack.

## 3. Aprobación independiente

La segunda persona revisa el documento original, procedencia, identidades,
fecha y propuesta. Debe usar su perfil delegado; la herramienta y el backend
rechazan el mismo actor. Esta acción es una mutación administrativa explícita.

```bash
node "$RECOVERY_TOOL" prepare-approval --profile "$RECOVERY_REVIEWER_PROFILE" \
  --receipt proposal-receipt.json --evidence "$RECOVERY_EVIDENCE" \
  --reason "Revisión independiente de la confirmación oficial" --output approval-request.json
node "$RECOVERY_TOOL" submit --profile "$RECOVERY_REVIEWER_PROFILE" \
  --request approval-request.json --evidence "$RECOVERY_EVIDENCE" \
  --output approval-receipt.json --execute
```

RESOLVED confirma la revisión administrativa, no un pago ni una suscripción
activa. El servidor vuelve a verificar el vínculo y estado remoto mediante#4;
conserva el registro incierto y añade auditoría ADMINISTRATIVE_REVIEW.

## 4. Verificar y volver a contratar

Consultar Billing/reconcile desde la web y comprobar los valores del apartado
«Resultado esperado». Un HTTP200 no sustituye comprobar el cuerpo. Inspeccionar
de nuevo con un archivo nuevo si se necesita comprobar la operación:

```bash
node "$RECOVERY_TOOL" inspect --profile "$RECOVERY_REVIEWER_PROFILE" \
  --tenant "$RECOVERY_TENANT" --output inspection-after.json
```

operation=null significa que no queda esa cancelación pendiente. Si hay otros
comandos o cobros inciertos, conservar sus bloqueos y resolverlos por separado.
La eliminación sigue exigiendo comprobar obligaciones; no se usa para reparar
el contrato. La web permite seleccionar plan/ciclo y confirmar precio/tarjeta.
Solo entonces se ejecuta el flujo #2 cobrar_ahora con su propia clave, distinto
de las claves de recuperación. #2 puede reutilizar el ID remoto; no es #5 activar.
Confirmar pago del alta vigente, acceso y próxima renovación oficial. No repetir
la compra si su resultado es incierto. Todo cargo real exige consentimiento.

## Errores y recuperación del propio cliente

- No hay reintentos automáticos. Un timeout/5xx/respuesta inesperada guarda
  UNKNOWN y conserva la solicitud original. Inspeccionar antes de reintentar.
- Para un reenvío autorizado usar el mismo request.json, actor y cuerpo, con
  otro archivo de salida; conserva la clave y correlationId y renueva el nonce.
  No volver a preparar la solicitud ni generar otra clave para el mismo intento.
- Un rechazo4xx guarda REJECTED y un código seguro. No muestra cuerpos crudos,
  firmas, claves, headers ni datos del proveedor. No asumir que es una resolución.
- Si se pierde el recibo de propuesta, la inspección conserva su referencia e
  ID. No construir un recibo CONFIRMED a mano. Recuperar el recibo mediante un
  reenvío idempotente autorizado del mismo archivo original.
- Sin credencial de plataforma legítima/vigente o segunda persona autorizada,
  no ejecutar la revisión. No habilitar la API con claves de usuario/AlgoBack.
- Ante evidencia temporal insuficiente, actor repetido, tenant distinto o estado
  contradictorio, corregir la revisión documental; nunca editar la base.

## Evidencia local y alcance

Se reutilizan firma HMAC y schema de recuperación, extraído a un módulo puro sin
cambiar el contrato HTTP. No hay endpoints, permisos, migraciones, versiones,
precios ni funciones financieras nuevos. El cliente está en el build backend y
solo usa el endpoint interno existente, sin SQL ni API financiera directa.

Pruebas: cliente (firma, origen, permisos, hash, tiempo, actor, consentimiento,
reintento explícito y clave estable), HTTP real firmado + RLS en PostgreSQL
desechable, suites backend/arquitectura/build y PostgreSQL completo. El caso
integrado pasa de cancelación incierta/expirada a revisión resuelta y
canContract=true, conservando canWrite=false y sin otra cancelación/cobro.

Resultados de esta intervención se registran en docs/PROJECT_STATE.md y
docs/TESTING.md: cliente8 PASS; backend1010 PASS/196 omisiones condicionales;
PostgreSQL focal84 y completo1022 PASS sin FAIL/SKIP; arquitectura5, build y
git diff --check PASS. No se reejecutó frontend/Billing E2E de navegador porque no hay
cambios frontend ni en el flujo de compra/3DS; sus resultados previos son
históricos, no una ejecución nueva. Producción y la recuperación926 siguen
pendientes de ejecución manual autorizada.

| Función | Resultado de esta intervención |
| --- | --- |
| Cliente operativo y conservación de intención/clave | COMPLETED localmente; validado con simuladores |
| Propuesta, aprobación independiente y desbloqueo de contratación | COMPLETED localmente; HTTP firmado y PostgreSQL desechable |
| Recuperación de la suscripción926 | Pendiente de revisión documental y ejecución manual en producción |
| Compra posterior y renovación real | Pendiente de consentimiento y validación productiva del flujo existente |

Archivos de implementación: backend/src/operations/billing-cancellation-recovery.cli.ts
(cliente), backend/src/modules/internal-platform/cancellation-recovery.contract.ts
(schema puro compartido) e internal-platform.schemas.ts (reutiliza ese schema sin
cambiar la API). Pruebas: backend/test/billing-recovery-cli.test.ts y
backend/test/postgres-billing-recovery.test.ts. Documentación: esta guía,
ALGOBACK_BILLING_FINAL, informe API W, PROJECT_STATE, ARCHITECTURE, DECISIONS y TESTING.
No hay modificaciones en la UI, precios, préstamos, migraciones ni permisos.
