# Invariantes — no romper

## Multitenancy

- Tenant viene de sesión/configuración backend, nunca de payload cliente.
- Datos tenant-owned usan tenant scope, RLS y `FORCE ROW LEVEL SECURITY`.
- No introducir `BYPASSRLS`, consultas cross-tenant ni fallback global.

## Dinero y préstamos

- Usar `numeric`/decimales; nunca float binario como autoridad financiera.
- Pago confirmado conserva allocations; suma asignada = pago.
- Waterfall: mora, interés, cargos, capital.
- Frecuencias: `WEEKLY`, `BIWEEKLY`, `MONTHLY`; mensual parte de fecha ya
  ajustada al último día válido.
- Fecha operativa/zonahoraria procede de empresa/backend.
- Void/reverso conserva original y registra compensación auditable.
- Mora, aging, saldo, capital, interés, cargos y contabilidad no se calculan
  como autoridad en frontend.

## Caja y contabilidad

- Custodia, caja, cajero, sucursal y jornada son conceptos independientes.
- Maker != checker para workflows que requieren doble control; permiso no
  permite autoaprobar propia operación.
- Solo una función operativa efectiva: `GENERAL`, `CASHIER`, `CASH_OFFICER`,
  `BUSINESS_OFFICER`. No coexistencia incompatible ni solapamiento de vigencias.
- No cambiar invariantes contables sin defecto reproducible y pruebas reales.
- Plan de cuentas: una raíz por clase (1 a 5); una subcuenta es de la clase de
  su padre y el padre siempre es agrupador; solo hojas posteables reciben
  líneas, roles y mapeos. Una cuenta con asientos o configuración no se borra
  ni cambia código, clase, naturaleza ni posteo; una del sistema tampoco cambia
  de estructura. La naturaleza no se deduce de la clase. Plantillas publicadas
  inmutables. Perfil y edición fijos al inicializar; moneda base y zona horaria
  fijas desde el primer asiento.
- Diario (139): solo asientos POSTED/REVERSED, cada uno con débitos = créditos
  > 0 y cada línea con un solo lado positivo; POSTED no se edita ni se borra,
  se corrige con un reverso enlazado. Un borrador no entra al diario. Quien
  prepara un asiento manual no lo asienta. Un saldo de apertura es partida
  doble sobre cuentas de balance. SOFT_CLOSED solo admite asientos manuales y
  de apertura; CLOSED, ninguno.
- Cartera (140): el capital es siempre cartera (nunca ingreso ni gasto); lo
  reconocido por cobrar, la provisión, las comisiones diferidas y lo
  capitalizado por realizar de un préstamo nunca son negativos y se derivan de
  sus hechos, no de un saldo guardado. Cada ajuste parte de la posición real y
  mueve exactamente su importe. Un préstamo castigado no devenga ni se
  provisiona. Ninguna regla regulatoria de días se impone por defecto.
- Operaciones (141): transferencia Caja → Banco debita Banco y acredita Caja;
  el sentido inverso invierte ambos lados. Un gasto pendiente acredita la
  cuenta por pagar y su pago posterior la debita; un gasto pagado acredita
  Caja o Banco. Impuestos y retenciones tienen líneas propias. Cada pago y
  conciliación usa un origen único; las coincidencias son corregibles solo
  mientras está abierta. El cierre bancario exige saldo igual al mayor y
  todas sus líneas conciliadas hasta la fecha del extracto.

## Identidad y auditoría

- `PERSON`/`CEDULA`; `COMPANY`/`RNC`.
- No reescribir snapshots, documentos, recibos, contratos ni auditoría para
  reflejar estado actual.
- Idempotencia protege comandos repetibles; auditoría registra decisiones.

## Suscripción AlgoBack

- PAN, CVC y vencimiento de tarjeta viajan del navegador a AlgoBack; nunca al
  backend, logs ni almacenamiento de AlgoCrédito.
- Primer cargo inmediato solo con suscripción activa, tarjeta recurrente,
  fecha automática futura y ningún cargo aprobado o pendiente previo.
  Reintento de misma operación conserva Idempotency-Key; no se envían montos.

## Migraciones

- Nunca editar migration publicada. Crear siguiente migration.
- Antes de constraint sobre datos existentes: preflight no mutante.
- Cada cambio schema: migration, verify, baseline/manifest/checksum,
  `EXPECTED_SCHEMA_VERSION`, fresh install y matriz proporcional.
- Baseline vigente no contiene datos operativos; se genera desde historia
  canónica, no DB de desarrollo.
- SHA-256 binario, `schemaSha256` reproducible y checksum de la fila
  `baseline_vNNN` coinciden con el mismo artefacto distribuido.
- Antes de ejecutar upgrades, archivos numerados desde 002 hasta versión
  objetivo deben ser únicos y continuos. Una base con objetos sin ledger solo
  se adopta si coincide con la firma canónica de v1; no se inventa huella de
  la v1 ni del SQL anterior a 082.
