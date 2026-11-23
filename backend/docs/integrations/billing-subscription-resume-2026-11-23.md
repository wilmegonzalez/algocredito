# Reactivación y cambio de plan

## Causa reproducida

Una cancelación programada conserva el contrato y el acceso pagado. La acción
local `POST /api/subscription/billing/plan/resume` usa
`POST /api/w/suscripciones/:id/estado` con `accion: activar` sobre el mismo ID.
La confirmación proviene de `GET /api/w/suscripciones/:id`. El flujo utiliza
las rutas existentes de cambio de estado y consulta.

La autorización de eliminar una tarjeta se emite con una vigencia remota.
AlgoCrédito audita su vencimiento en `ALGOBACK_CARD_DELETION_WINDOW`, sin
guardar la credencial. La reactivación devuelve HTTP 409 mientras la
autorización siga viva. El aviso aparecía en Planes porque la regla de
contratación consultaba esa misma ventana, pero el botón de reactivación
seguía habilitado. El cierre del modal y el éxito del DELETE no demuestran
que la autorización remota se haya revocado.

Se reprodujeron otros dos defectos. Un rechazo explícito dejaba
`STATE_ACTIVAR_PENDING` aunque la operación quedara `FAILED_TERMINAL`. La
consulta posterior seguía anunciando una confirmación pendiente. Una lectura
de tarjetas iniciada antes de la reactivación podía llegar después de la
consulta nueva y volver a mostrar la cancelación programada.

## Comportamiento corregido

- El resumen expone la expiración vigente mediante
  `cardDeletionWindowExpiresAt`. Se bloquea el botón con una explicación
  concreta y el vencimiento. «Actualizar estado» vuelve a consultar al
  proveedor y comprueba el plazo en el servidor.
- La reconciliación libera exclusivamente la marca de reactivación de un
  rechazo terminal estructurado, con la intención original, la última
  operación y una lectura remota que todavía confirme cancelación programada
  o suspensión. Conserva la operación, agrega evidencia de auditoría y
  mantiene los bloqueos si el resultado sigue indeterminado.
- Repetir la reactivación después de que el proveedor confirme `activa`
  devuelve el estado existente. Las solicitudes concurrentes usan el bloqueo
  PostgreSQL de comandos de suscripción. El navegador evita confirmaciones
  duplicadas y descarta lecturas de tarjetas anteriores a una recarga de
  suscripción.
- El cambio de plan usa la operación existente de AlgoBack para un contrato
  activo, pagado y confirmado. El próximo ciclo requiere una fecha de
  renovación, también en la vista previa. Un cambio inmediato puede tener
  prorrateo determinado por el proveedor. La pantalla identifica un cambio
  ya programado o una confirmación pendiente. Se conserva la protección
  contra cambios basados en previsualización incompleta.

La lógica permanece en el adaptador web. Se conservan el precio contratado,
período pagado, historial de pagos y reglas de confirmación. El contrato
disponible no acredita revocación anticipada de la ventana de borrado ni
liquidación de un prorrateo positivo a partir de la respuesta de cambio.
La disponibilidad del contrato actualizado en producción y la solicitud
original reportada quedan sin verificación en esta tarea.

## Evidencia local

- RED PostgreSQL reprodujo los dos envíos de reactivación tras un reintento
  y una lectura tardía, y la marca pendiente después de un rechazo explícito.
  GREEN 20/20 en el arnés focal con PostgreSQL desechable y rol restringido.
  El adaptador vuelve a leer el estado bajo el bloqueo de comandos antes de
  decidir si necesita enviar una reactivación.
- RED Angular reprodujo la sobreescritura por una lectura tardía de tarjetas.
  GREEN 223/223 en Suscripción, con `frontend verify` sin incidencias.
- Backend focal 60/60 y verificación TypeScript sin incidencias. La batería
  PostgreSQL de Billing ejecutada con el arnés de navegador pasó 101/101.
- Chromium y WebKit 20/20 ejecutadas por motor. Cada uno omitió el caso
  aislado de CSP del proxy, ajeno a esta corrección. El flujo navegador
  comprueba el botón bloqueado durante la ventana, su expiración,
  rechazo 400, reactivación 200, renovación conservada y cambios inmediato y
  programado con solicitudes firmadas al simulador. Conserva el número de
  altas y cargos durante la reactivación.
- Checkout 1.5.15. Solo compilaciones temporales de desarrollo, PostgreSQL
  desechable y simulador local. Sin operaciones de AlgoBack real.
