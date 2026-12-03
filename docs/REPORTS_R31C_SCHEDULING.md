# R3.1-C · Reportes programados

## R4.1-B · Alcance del consolidado 227

El visor general autoriza 49 lectores programables. Se añadieron 15
fuentes que ya filtran por sucursal y conservan sus permisos contables,
de Caja, de Bóveda o de cartera. Los expedientes confidenciales y las
consultas que requieren contexto institucional completo siguen en sus
rutas de origen. Los períodos efectivos de pantalla, archivo y entrega
usan la misma resolución. [Verificación](R41B_CERTIFICATION.md#remediación-del-2-de-diciembre-de-2026).

## R4.1-A · Lotes de sucursales y ampliación de la lista

`GET /reports/schedules/options?branchIds=…` usa una lista de UUID separados
por comas. La búsqueda solo presenta destinatarios con acceso a todas las
sucursales seleccionadas. `POST /reports/schedules/batch` crea entre 2 y 20
filas en una única transacción, sujeto al límite de capacidad existente.
`POST /reports/schedules` conserva el contrato de una sucursal.

Cada fila conserva un archivo por destinatario y formato. Los documentos de
sucursales distintas se descargan por separado. La clave de idempotencia reserva
el lote. El mismo conjunto sin importar el orden conserva los identificadores.
Un fallo de autorización en cualquiera de las sucursales cancela la creación
completa. El worker y el descargador revalidan ambas identidades como en 223.
El catálogo autoriza 34 lectores del visor común y excluye expedientes
confidenciales, documentos sellados y fuentes que no acreditan un alcance
atómico por sucursal. La revisión en PostgreSQL y navegador queda pendiente.

## Operación

**Centro de reportes → Reportes programados → Nueva programación** permite
elegir reporte, sucursal, destinatarios, formatos, fechas, estado, búsqueda,
frecuencia, hora y zona IANA. Una programación tiene una sucursal fija. La
primera fecha fija el día de la semana o el día del mes. Los meses cortos usan
su último día y conservan el día original para los períodos siguientes.
PostgreSQL resuelve el cambio de hora según las reglas de la zona elegida.

Si se omiten las fechas se congela, al registrar la ejecución, el rango desde
el comienzo del mes hasta la fecha operativa vigente. Se pueden indicar fechas
fijas. La frecuencia de entrega es independiente del rango de datos. El
generador utiliza el significado de los cortes que ya ofrece cada reporte.
Tras una interrupción se recupera una sola ocurrencia vencida por programación
y se salta a la próxima fecha válida para evitar una avalancha de entregas.

**Mis programaciones** permite ejecutar inmediatamente, suspender, reactivar,
cancelar y consultar el historial paginado. Suspender pausa las próximas
ocurrencias y permite finalizar las ya registradas. Cancelar es definitivo,
cancela trabajos pendientes y retira archivos vigentes. Una ejecución ya completada conserva su resultado histórico y muestra que el archivo fue retirado. **Mis archivos
programados** muestra las entregas del destinatario autenticado dentro del
alcance actual. El canal de notificaciones del producto avisa de disponibilidad,
fallo o cancelación sin incluir nombres de reportes, filtros ni archivos.

## Contrato, límites y autorización

| Operación | Contrato |
|---|---|
| Opciones y búsqueda de destinatarios | `GET /reports/schedules/options` con `report`, `branchId` y `search` |
| Creación y lista propia | `POST /reports/schedules` con `Idempotency-Key` y `GET /reports/schedules?offset=0` |
| Activar, suspender o cancelar | `PATCH /reports/schedules/:scheduleId` con `status` |
| Ejecución manual | `POST /reports/schedules/:scheduleId/run` con `Idempotency-Key` |
| Historial y bandeja propia | `GET /reports/schedules/:scheduleId/history` y `GET /reports/schedules/inbox` |
| Descarga privada | `GET /reports/export-jobs/:jobId/file`, contrato existente |

- La lista inicial autoriza 11 reportes operativos cuyos lectores aplican
  sucursal y cartera. El resto conserva sus accesos manuales. ROS, RTE e
  investigaciones quedan excluidos de la programación y la búsqueda.
- El control requiere `reports.view`, `reports.export` y los permisos
  específicos del reporte. Añadir a otra persona requiere `users.view` y un
  alcance de cartera compatible. Para un programador distinto del Owner, la
  delegación también exige el mismo código de rol y permisos efectivos del
  destinatario contenidos en los del programador. Un usuario limitado a su
  cartera puede programar entregas personales. PostgreSQL aplica FORCE RLS
  por empresa y políticas restrictivas por sucursal.
- Cada archivo se produce con la membresía real del destinatario y pasa por
  las mismas consultas, formatos, enmascaramiento y custodia de las
  exportaciones manuales. En generación se aplican las políticas de horario
  de ambos usuarios. Tras una revocación permanente, el trabajador retira
  artefactos en su siguiente ciclo. La descarga vuelve a autorizar origen,
  destinatario, sucursal, reporte y proyección antes de enviar bytes.
- El programador y el destinatario quedan vinculados a su membresía, versión
  de autorización y permisos al crear la programación. Un cambio posterior
  puede invalidarla. El alta de una nueva programación exige confirmar los
  destinatarios y el alcance de nuevo. La sesión interactiva se exige para
  administrar y descargar. El trabajador no emite sesiones ni llama al API
  como otro usuario.
- Una ocurrencia y cada combinación de destinatario y formato se registran
  una vez. Los reintentos usan la cola existente y su máximo de dos intentos.
  Los límites de filas, bytes, tiempo, archivos recientes y trabajos activos
  son los de `REPORT_EXPORT_*`. Se admiten hasta 20 programaciones vigentes
  por empresa, cinco destinatarios, tres formatos, 300 entregas por encolar y
  dos ejecuciones manuales por programación cada hora. Los archivos caducan
  con el TTL de Reportes y se retiran automáticamente. El resultado
  operativo de la entrega se conserva hasta 90 días. La auditoría general
  conserva su propia política de retención.
- Una entrega preparada con programación guarda los límites de fecha,
  reporte, filtros y destinatario junto con la relación al trabajo. La cola
  y las notificaciones guardan una referencia privada. En cancelación se
  retiran los bytes en la misma transacción que actualiza los estados. No se
  mandan adjuntos ni avisos del reporte por correo o push.

## Integración del esquema

El candidato 223 vive en [database/staged/r31c-223](../database/staged/r31c-223/README.md).
La fuente de trabajo fue el árbol verificado con esquema 217. La instalación
oficial exige el predecesor 222 integrado. Se conserva la numeración compartida
con R3.1-B y la cadena 218–222. En 217, la interfaz informa que la programación
no está disponible y las exportaciones interactivas conservan su contrato.
Admin004 mantiene su compatibilidad certificada con principal 217. El puente
y el rol administrativo quedaron sin privilegios de acceso a las tablas
nuevas y a los archivos en el ensayo desechable. La compatibilidad pública de
Admin004 con principal 223 requiere consolidación y verificación del par.

## R4 · Ampliación candidata

El catálogo de programación añade balance por antigüedad, proyección de
cobros y clientes en mora a los 11 lectores existentes. Los tres reutilizan
la consulta que aplica sucursal y cartera. Los listados y la bandeja excluyen los reportes
revocados antes de paginar. Queda pendiente la comprobación con destinatarios y datos sintéticos sobre 223. El modelo 223 mantiene una
sucursal por programación. El alcance de fechas, destinatarios, expiración
y exclusiones confidenciales se conserva. Admin004 registra la compatibilidad
candidata con 223, pendiente de prueba del par.
