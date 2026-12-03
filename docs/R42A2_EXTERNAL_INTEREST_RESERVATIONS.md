# R4.2-A.2 · Guarda candidata de reservas de intereses

**Estado parcial.** El candidato 225 agrega el contrato de reserva y el control
compartido con la capitalización. Caja y transferencias permanecen bloqueadas.
La base persistente continúa en 217.

## Autorización

El propietario autorizó el 1 de diciembre de 2026, en la solicitud
«R4.2-A.2: Liquidación de intereses de Ahorros en efectivo», intervenir la
reserva transaccional, guarda común, egreso de intereses de Caja,
asientos de liquidación, retenciones según políticas aprobadas y reversos.
El cambio protegido de esta entrega es el control que incorpora 225
sobre las acreditaciones de 173 y sus devengos. Su recertificación sigue
pendiente. El registro histórico de recertificación se conserva.

## Control candidato

- La clave de reserva es empresa y solicitud 224. La guarda vuelve a comprobar
  la política y producto aprobados vigentes, la cuenta activa, la sucursal,
  la moneda, el cierre del ciclo, la autorización vigente para capitalización
  y la identidad y permisos del aprobador independiente. Comprueba el conjunto
  exacto de devengos pendientes, sus días, monto, solapamientos y ausencia
  de un devengo anterior pendiente.
- Capitalización y reserva compiten por el mismo bloqueo de cuenta y escriben
  un testigo MVCC por empresa y cuenta. En aislamiento de lectura confirmada,
  la segunda operación revalida después de esperar. Un capitalizador con
  una instantánea anterior puede recibir un error de serialización. La guarda
  también cubre la transición directa de devengo a acreditado.
- La reserva candidata guarda importe bruto, período, actor y vencimiento
  explícito. El vencimiento libera la exclusión en función del reloj de la
  base. Una decisión terminal de cancelación o expiración conserva actor,
  instante y motivo. Se prohíben borrado, truncado y reescritura de datos.
  Por ahora el runtime solo puede consultar. No existe un endpoint para
  dotar de efecto a la preparación administrativa ni para ejecutar pagos.
- La consulta de Ahorros indica si los devengos de una preparación cambiaron
  y muestra su reserva cuando existe. El reporte 27 usa su lector común
  para pantalla y PDF, Excel y CSV. La reserva vigente al corte se suma
  por moneda a partir de 225; el límite histórico es el cierre del día en la
  zona de la institución, y el corte operativo usa el instante de consulta.
  La reserva es parte del interés por pagar y no se deduce del pendiente.
- Los objetos propios de 225 usan FORCE RLS. El esquema agrega preflight,
  migración y verificador propios, con predecesor 224. El contrato candidato de
  Admin004 incluye 225 y mantiene la exclusión de tablas y rutinas financieras.

## Trabajo pendiente antes de habilitar Caja

| Frente | Dependencia y trabajo pendiente |
| --- | --- |
| Políticas | Obtener mapeos contables ejecutables y evidencia fiscal vigente por modalidad y producto. Las referencias de 224 no determinan cuentas, retenciones ni cuándo reconocerlas. El control 174 se conserva para capitalización. Cualquier cambio en su tratamiento fiscal necesita definir y autorizar la intervención correspondiente. |
| Consumo | Incorporar la liquidación externa al cursor del ciclo y a las guardas de cierre, así como la revalidación al ejecutar, los reintentos idempotentes y el trámite de nueva solicitud tras una liberación. |
| Caja | Incorporar un origen canónico de egreso de intereses con permisos, jornada, disponibilidad, denominaciones y custodia. El retiro de Ahorros vigente debita depósitos y su reutilización directa sería incorrecta. |
| Contabilidad y retenciones | Implementar en una transacción el egreso neto, el hecho por el bruto y la retención aprobada, el asiento cuadrado, las guardas de completitud y el comprobante sellado. |
| Reversos | Incorporar compensación con evidencia de devolución, evento contable inverso, tratamiento de retención y reapertura exacta del ciclo según política aprobada. |
| Certificación | Ejecutar los casos de concurrencia, acceso SQL directo, fallos intermedios e idempotencia, incluido el cotejo de datos sintéticos entre pantalla y los tres archivos. |
