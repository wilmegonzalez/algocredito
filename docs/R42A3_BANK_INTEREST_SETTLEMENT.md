# R4.2-A.3 · Liquidación bancaria simulada de intereses

**Candidato 227. Implementación pendiente de validación transaccional.**
Autorización del propietario del 2 de diciembre de 2026 para la liquidación
bancaria, confirmación, conciliación y devolución. El cambio amplía las
guardas de consumo del ciclo y los orígenes contables en una migración
incremental. Los SQL hasta 226 permanecen intactos. No cambia el cálculo
del devengo, el asiento de acreditación o el flujo de Caja.

## Habilitación y operación

El único adaptador instalado es `SIMULATED`. La API admite identificadores
UUID opacos de beneficiario y destino sintéticos. No hay conexión bancaria,
credenciales, webhook público ni manejo de números de cuenta reales.
El operador de la base desechable registra previamente la cuenta contable
bancaria sintética en `interest_bank_sandbox_227`. El runtime y Admin carecen
de acceso a esa tabla y a la clave HMAC. Ninguna instalación recibe una
cuenta autorizada por defecto.

1. En **Ahorros → Producto → Intereses**, preparar y aprobar la política
   institucional y el canal de transferencia de 224. Proponer una regla
   bancaria 226 para ese producto, moneda y vigencia y aprobarla con otra
   persona. El mapeo debe corresponder a la cuenta de intereses por pagar,
   una cuenta de banco sintética de la sucursal y, cuando aplique, una cuenta
   posteable de retenciones.
2. En **Ahorros → Intereses**, registrar el beneficiario sintético y hacer
   que otra persona lo apruebe. Preparar y aprobar la solicitud de interés
   correspondiente. El aprobador de 224 prepara la orden y toma la reserva
   en la misma transacción. Otro aprobador revisa la orden.
3. El operador contable independiente emite la orden simulada. El mismo ID
   de orden identifica todos los intentos de observación. Una orden ya
   emitida se consulta o concilia. No se vuelve a emitir. Después de enviar,
   la reserva se conserva incluso si vence el plazo previo al envío.
4. El simulador registra una respuesta autenticada con HMAC, vinculada a
   empresa, orden, evento, beneficiario, importe neto y moneda. La respuesta
   se confirma en una transacción separada de su aplicación. PostgreSQL
   acepta únicamente la última respuesta válida y permite un desenlace
   terminal entre confirmación y rechazo. Una confirmación después de un
   resultado incierto puede aplicarse. Un rechazo definitivo no se reenvía.
5. Aplicar la respuesta. Solo confirmar produce asiento. Un fallo del
   mayor deja la respuesta registrada y la reserva retenida. El operador
   puede aplicar la misma respuesta tras resolver la incidencia. El actor
   de emisión aplica las respuestas de esa orden. No hay reapropiación de
   órdenes emitidas por otro usuario ni worker automático en esta fase.
6. Para devolver, solicitar y aprobar con separación de funciones,
   constatar que la retención no se remitió o no aplica y registrar el
   abono simulado. Se conserva la orden, se compensa el asiento y se
   reabre el ciclo. La retención remitida requiere regularización fiscal
   separada. Antes de emitir se puede cancelar la orden. Una respuesta
   incierta exige verificación, no cancelación.

## Controles y conciliación

- Los permisos de Ahorros y Contabilidad, el alcance de cartera y sucursal,
  FORCE RLS y los roles por empresa controlan cada paso. El simulador es un
  comando privado del operador contable. Las respuestas firmadas son de
  solo lectura para el runtime. Las rutas, recibos y reportes omiten el
  identificador de destino y la firma.
- La reserva y la capitalización comparten el bloqueo de cuenta y fence.
  La orden confirmada ocupa el ciclo hasta la devolución. Efectivo y
  transferencia conservan modalidades, asientos y comprobantes propios.
- Al confirmar, se debita intereses por pagar por el bruto y se acredita
  banco por el neto y retenciones por el importe retenido. La devolución
  invierte el asiento original. Las guardas diferidas contrastan las
  partidas antes de confirmar. Los importes del simulador se derivan de la
  orden. Las operaciones no escriben movimientos ni saldo de Ahorros.
- El mayor muestra las partidas 227. En **Contabilidad → Conciliación
  bancaria**, 221 puede cotejar sus líneas con un extracto sintético
  importado. Se mantienen propuesta, aprobación y reverso de la conciliación,
  incluyendo el signo, la moneda, la sucursal y la cuenta bancaria. En
  Ahorros se consulta si la línea correspondiente tiene un cruce aprobado
  y vigente. La recepción de una respuesta no genera un extracto ni un cruce.
- El reporte 27 usa el mismo lector para pantalla, PDF, Excel y CSV. Distingue
  bruto, retención, neto y devolución simulados, y conserva la reserva
  dentro del pasivo al corte hasta confirmación, rechazo o cancelación.
- La recuperación del simulador emplea la orden persistente y su bandeja de
  respuestas. Una integración futura requiere contratos propios de envío,
  consulta, autenticación de notificaciones y evidencia bancaria definitiva.
  Las confirmaciones simuladas no habilitan un futuro proveedor real.

[Pruebas y restricciones de ejecución](TESTING.md#r42-a3--liquidación-bancaria-simulada)
