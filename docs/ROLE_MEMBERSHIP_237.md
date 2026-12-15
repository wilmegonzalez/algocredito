# Autorización por membresías · esquema 237

237 continúa el [candidato 236](ROLE_MEMBERSHIP_236.md). La autoridad de
roles sigue en `membership_roles` y la propiedad se consulta con
`membership_is_owner_237`. La proyección que presentan los clientes
anteriores conserva el identificador, el código y el orden de presentación.
La autorización vigente no requiere una asignación marcada como principal.

## Reglas preservadas

- La reserva de horario y el alcance de cartera asignada quedan en la
  membresía de la persona. La migración conserva las restricciones de
  las proyecciones anteriores. Cambiar roles, nombre o presentación no altera
  esas restricciones. Solo el propietario puede reservar un horario o
  habilitar una excepción permanente. La reserva por sí sola aplica el horario.
- RLS de clientes intersecta el alcance personal con los permisos concedidos.
  Una restricción de cartera no concede acceso a clientes. Sucursales conservan
  las asignaciones y permisos efectivos. Una función operativa identifica
  elegibilidad o responsabilidad, como una custodia de Caja.
- Las reglas financieras reutilizan la propiedad comprobada en la sesión
  para decisiones que ya reservaban ese tratamiento al propietario. Las
  decisiones de Crédito conservan la propiedad **al momento de aprobar** en
  una columna booleana. Los registros anteriores se mapean desde el dato
  histórico. El control de doble revisión conserva su decisión oficial.
- Las altas, bajas, sustituciones y traslados por lote mantienen la vista
  previa, confirmación autenticada, alcance, transacción, auditoría y cierre
  de sesiones. El retiro individual legado puede retirar el rol que se muestra
  si quedan otras asignaciones. Los controles de última asignación, propietario
  e identidades técnicas se conservan.
- La evaluación SoD separa combinaciones potenciales de permisos,
  restricciones individuales de horario o cartera y controles del expediente.
  Los revisores, autores y transiciones se comprueban en cada trámite.
- Los recibos de exportaciones que se emitieron con la versión anterior de
  la huella de autorización pueden quedar invalidados. Una nueva solicitud
  calcula la huella con permisos, sucursal, propiedad y alcance efectivos.
  AlgoBack conserva la proyección antigua para localizar un correo de contacto.

## Evidencia local

- El generador oficial reconstruyó el historial hasta 237. El migrador oficial
  validó instalación limpia, reaplicación y actualizaciones desde 234 y 236 con
  conservación de datos, roles separados, RLS y controles negativos de huellas.
  [Evidencia de compatibilidad](../deployment/reports/baseline-compatibility-evidence-v237.json).
- El ensayo de autorización y Caja usa PostgreSQL 17 desechable con el rol
  runtime sin bypass de RLS y pasó 38/38. Ejercita un usuario sin asignación primaria,
  renombrado de rol, retiro y traslados, conservación de cartera/horario,
  prohibición de autoasignación y revocación. La suite de Caja conserva las
  aserciones de saldo, efectivo, asientos, cierre y reapertura.
- Backend focalizado 135/135, WebApp en Chromium 77/77 y Mobile 36/36.
  La suite de pagos desde cuentas pasó 23/23 con un dueño de fixture sin
  superusuario ni BYPASSRLS. El informe de autorizaciones pendientes cambia
  su huella y exige regenerar recibos que se basaban en el rol proyectado.
- Admin004 pasó 46 comprobaciones de conexión y HTTP. Se restauró el par
  y se comprobaron las 12 huellas de tablas de Admin. El puente no obtiene
  acceso a membresías de roles y el contrato rechaza principal 238.

El procedimiento usó exclusivamente bases desechables. El baseline 237 y
sus huellas quedan en el repositorio. Se conservan los SQL, checksums,
artefactos y evidencias históricas. La base persistente queda fuera del
ensayo. No se ejecutaron commits, push, builds productivos ni despliegues.
