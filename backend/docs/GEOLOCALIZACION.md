# Geolocalización segura y opcional

## Alcance

La migración `039` incorpora una base común para capturas puntuales asociadas
a clientes, garantías y visitas de cobranza. Está deshabilitada por defecto en
cada empresa y no realiza seguimiento continuo.

La migración `040` agrega nombres funcionales y permite varias ubicaciones
vigentes del mismo tipo, por ejemplo `Casa`, `Segunda casa` y `Casa de campo`.
La identidad se protege por tenant, cliente, tipo y nombre normalizado.

Una coordenada representa la posición reportada por el dispositivo durante
una captura. Es evidencia complementaria: no prueba por sí sola residencia,
empleo, propiedad, presencia de una persona ni autenticidad de una dirección.

## Modelo

`tenant_geolocation_settings` conserva por tenant:

- estado habilitado, finalidad informada y período de retención;
- umbrales de advertencia y rechazo por precisión;
- exigencia de consentimiento;
- proveedores de mapa y geocodificación.

`geolocation_records` conserva coordenadas, precisión, captura y recepción,
usuario, sesión DPoP, recurso, tipo, fuente, dirección escrita, consentimiento,
evidencias, revisión, señales de riesgo y versiones de corrección. También
incluye un identificador offline para sincronización móvil idempotente.

La sesión usa clave foránea `(tenant_id, auth_session_id)`. Clientes,
préstamos, garantías, visitas, usuarios y versiones también se vinculan con el
tenant. Ambas tablas tienen RLS forzado.

## Casos habilitados

- dirección principal o laboral del cliente;
- ubicación de una garantía o vehículo;
- visita de cobranza;
- entrega de documentos;
- verificación presencial.

El perfil del cliente permite registrar o corregir ubicaciones. Las garantías
y visitas reutilizan el servicio dentro de su transacción. Corregir crea una
nueva versión y conserva la anterior hasta que venza la retención.

Cada ubicación visible ofrece una vista de coordenadas, copia controlada y,
si el owner habilita `OPENSTREETMAP`, apertura manual en una pestaña externa.
AlgoCredito no carga mapas externos automáticamente: las coordenadas solo se
comparten con el proveedor después del clic explícito del usuario.

## Estados

| Código | Presentación |
|---|---|
| `RECORDED_BY_USER` | Registrada por el usuario |
| `CAPTURED_DURING_VISIT` | Capturada durante visita |
| `PENDING_VERIFICATION` | Pendiente de verificación |
| `VERIFIED_IN_PERSON` | Verificada presencialmente |
| `INCONSISTENT` | Inconsistente |
| `REQUIRES_REVIEW` | Requiere revisión |

“Verificada presencialmente” registra una decisión humana autorizada; no
convierte el GPS en prueba automática de residencia.

## Validación y privacidad

- Angular solicita permiso solo al pulsar `Capturar ubicación ahora`.
- Se usa `getCurrentPosition`; nunca `watchPosition`.
- Node.js valida coordenadas, precisión, antigüedad, consentimiento, recurso,
  tenant, cartera asignada y evidencias limpias.
- Algunas versiones de Safari pueden reportar un `position.timestamp` relativo
  o fuera de la época Unix esperada. Para una captura web inmediata, el backend
  sustituye únicamente ese tiempo no confiable por su hora de recepción y
  registra `CAPTURE_TIME_NORMALIZED`; no altera las coordenadas. Capturas
  móviles u offline fuera de período continúan siendo rechazadas.
- La precisión limitada marca revisión; superar el umbral de rechazo produce
  un error controlado.
- Un desplazamiento de 50 km o más dentro de una hora es una señal para
  revisión, no una afirmación de GPS falso.
- `geolocation.exact.view` habilita coordenadas exactas. Sin ese permiso se
  entregan dos decimales y se oculta la precisión exacta.
- Auditoría conserva tipo, precisión y resultado, nunca latitud ni longitud.
- Consultar ubicaciones también genera un evento sin copiar datos geográficos.

La tarea diaria de retención elimina capturas vencidas bajo el RLS de cada
empresa. Antes separa una versión posterior de la versión expirada para evitar
`ON DELETE CASCADE`. Solo audita cantidad eliminada y período aplicado.

## Permisos

| Permiso | Finalidad |
|---|---|
| `geolocation.view` | Consultar ubicaciones autorizadas |
| `geolocation.capture` | Capturar y corregir |
| `geolocation.exact.view` | Ver coordenadas exactas |
| `geolocation.verify` | Registrar revisión presencial |
| `geolocation.manage` | Configurar la política del tenant |

El cobrador predeterminado recibe consulta y captura, conserva
`portfolio.assigned` y no recibe coordenadas exactas. Coordenadas exactas,
revisión y configuración son concesiones controladas por el owner.

## API

```text
GET  /api/geolocation/settings
PUT  /api/geolocation/settings
GET  /api/geolocation/records
POST /api/geolocation/records
POST /api/geolocation/records/:id/corrections
POST /api/geolocation/records/:id/verification
```

El backend resuelve siempre tenant, usuario y sesión. Cada recurso vuelve a
validarse bajo tenant, cartera asignada y RLS.

## Proveedores y móvil

`geolocation-provider.ts` desacopla mapas y geocodificación. El proveedor
inicial es `NONE`, por lo que no envía coordenadas a terceros. Integrar
OpenStreetMap, Nominatim o un proveedor privado exige implementación separada,
credenciales del backend y evaluación de privacidad.

La futura aplicación móvil podrá usar `source=MOBILE_GPS`, DPoP e `offlineId`.
Puede añadir attestation y señales del sistema operativo sin cambiar el modelo
ni afirmar ubicación falsa sin evidencia técnica suficiente.

## Migración y verificación

```bash
/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_039_secure_geolocation_foundation.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_039_geolocation.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_040_named_geolocation_records.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:algocredito_dev@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_verify_040_named_geolocation_records.sql
```

Pruebas: `test/geolocation.test.ts`, `test/postgres-geolocation.test.ts` y
`geolocation-capture.component.spec.ts`.
