# Invariantes — no romper

## Multitenancy

- Una sola base de datos compartida por todas las empresas (multitenant en
  filas, no una base por empresa). Todo diseño parte de eso: cada tabla nueva
  con datos de empresa lleva `tenant_id`, claves y FK compuestas por tenant,
  RLS con `FORCE ROW LEVEL SECURITY` y política `tenant_isolation`, sin
  excepción. Proponer bases separadas exige decisión explícita del dueño.
- Migraciones y procesos corren con roles sin `BYPASSRLS`: un recorrido por
  empresas itera `organizations` y fija `app.tenant_id` antes de leer tablas
  con RLS; nunca asume que verá filas de otras empresas.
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
- Reportes (143): todo estado financiero sale de líneas de asientos POSTING
  (POSTED y sus reversos) y no guarda saldos. La presentación es un mapeo
  cuenta o grupo → línea (la subcuenta hereda el del antecesor más cercano),
  nunca un código fijo; la sección es la clase de la cuenta, así una
  contracuenta resta dentro de su clase. Sin filtro parcial: activo = pasivo +
  patrimonio (incluidos resultados sin cerrar) y el resultado presentado es el
  del mayor. El flujo de efectivo iguala la variación del efectivo; lo que
  ninguna regla clasifica se muestra sin clasificar, no se supone. Dinero en
  centavos exactos; el redondeo de escala es solo de presentación.
- Cierre y adopción (144): un ejercicio cerrado no admite hechos ni asientos
  (salvo el reverso de su propio cierre) y sus períodos no se reabren, salvo el
  del último día; reabrir un período cerrado exige permiso propio, motivo y
  auditoría. El cierre anual lleva ingresos y gastos a resultado del ejercicio
  por sucursal y el traslado a resultados acumulados va al ejercicio siguiente;
  el estado de resultados no lo cuenta. La adopción nunca inventa historia:
  apertura a una fecha de corte con lo derivado del subledger, lo declarado con
  evidencia y la diferencia en patrimonio (nunca ingreso ni cuentas
  controladas), o reconstrucción solo desde hechos canónicos completos; siempre
  quien prepara no aprueba. Un hecho sin asiento sustituido por la apertura
  cuenta como cubierto y su operación no se anula después. Soportes de asiento
  y corridas de conciliación son de solo añadir. Los registros contables y sus
  soportes se conservan al menos 10 años: ninguna operación normal los borra y
  el plazo solo se amplía.
- Fiscal (142): la fiscalidad es una capa separada; nunca escribe en el mayor
  ni convierte una cuenta en un formato o una línea del IR-2 (siempre mapeo).
  606/607/608/609 salen de comprobantes fiscales ligados a su hecho y a su
  asiento, no de saldos. El comprobante de un cobro suma exactamente lo que el
  cobro aplicó fuera del capital; el de un gasto, su base, ITBIS y retenciones.
  Solo el interés puro tiene tratamiento fiscal por defecto (exento de ITBIS);
  mora y cargos exigen regla propia. Un comprobante no se edita: se anula (608)
  o se modifica con nota. Un NCF sale una sola vez de una secuencia autorizada.
  Un período presentado no admite comprobantes nuevos ni ajustes. El perfil del
  IR-2 (A1/B1 o A2/B2) lo elige la empresa.

## Identidad y auditoría

- `PERSON`/`CEDULA`; `COMPANY`/`RNC`.
- No reescribir snapshots, documentos, recibos, contratos ni auditoría para
  reflejar estado actual.
- Idempotencia protege comandos repetibles; auditoría registra decisiones.

## Suscripción AlgoBack

- Módulos, cupos y escritura consumen `EffectiveEntitlements` del resolver
  canónico backend. El catálogo de venta y textos `features` no autorizan.
- Features incluidas y permiso de escritura son distintos: consultas conservan
  su regla actual; mutaciones exigen vigencia, inclusión, RBAC y reglas propias.
- Solo `null` significa ilimitado. Proyección/código incompatible, cupo ausente
  o inválido fallan cerrados. Conteos autoritativos ocurren después del lock de
  suscripción, dentro de la transacción de alta/reactivación.
- Frontend consume la proyección del backend y el contrato técnico generado;
  nunca autoriza por precio cero/positivo, fecha local o nombre comercial.

- PAN, CVC y vencimiento de tarjeta viajan del navegador a AlgoBack; nunca al
  backend, logs ni almacenamiento de AlgoCrédito.
- `sp_` vive solo en memoria. La sesión `elegir_tarjeta` consulta métodos
  activos desde el navegador para la UX. Antes de crear una suscripción, el
  backend consulta con firma `GET /api/w/clientes/:tenant_id/metodo-pago` y
  solo sigue si `apta_para_cobro` es verdadero. No persiste esa respuesta ni
  acepta un flag del navegador como autoridad. La comprobación y creación son
  dos llamadas separadas, no atómicas.
- El GET de métodos del navegador solo devuelve tarjetas activas y no informa
  vencimiento ni recencia. La consulta S2S identifica la tarjeta que AlgoBack
  cobraría (predeterminada o activa más reciente) y si está vencida.
- Métodos del tenant y `tarjeta_recurrente` de suscripción son datos distintos;
  para esta última manda el GET remoto de la suscripción.
- Un comando activar/suspender/cancelar mantiene su marca pendiente hasta que
  el GET remoto confirma el estado correspondiente; una respuesta antigua no
  desbloquea otro comando. Cancelación admite pendiente de corte o final.
- Un vínculo PENDING sin ID remoto ni operación de alta no elimina una prueba
  vigente cuando falla el precheck de tarjeta. Un alta intentada/incierta o un
  ID remoto requieren entitlement confirmado: nunca se convierten en trial.
- Mensajes externos con PAN/CVC/CVV, tokens `sp_` o credenciales se descartan
  antes de presentarse al cliente; no se usan como mensajes de diagnóstico.
- La eliminación de tarjeta solo se permite desde navegador con una sesión
  nueva `eliminar_tarjeta` y el DELETE contractual. Nunca simularla localmente;
  AlgoBack aplica las restricciones.
- Primer cargo inmediato solo con suscripción activa, tarjeta recurrente,
  fecha automática futura y ningún cargo aprobado o pendiente previo.
  Reintento de misma operación conserva Idempotency-Key; no se envían montos.
- `INTERNAL_FULL` requiere suscripción AlgoBack confirmada; nunca se concede
  por flags, UI, precio cero aislado o alta local. Catálogo público,
  recomendaciones y comandos comerciales lo excluyen server-side.
- Su precio es cero, límites ilimitados y seis módulos incluidos. Permisos,
  RLS, maker-checker y reglas financieras siguen aplicándose normalmente.
- Vinculación inicial requiere API interna M2M firmada, tenant remoto verificado,
  motivo, actor y auditoría transaccional. Asignación/revocación remota y su
  autorización pertenecen a AlgoBack; la reconciliación reemplaza el entitlement.

## Deployment operacional

- Una respuesta pública no concatena políticas contradictorias de Nginx y
  backend. Nginx posee políticas comunes; CSP API procede de su documento
  backend, sin heredar CSP frontend. API/interno no usan gzip.
- Readiness exige HTTP 2xx y JSON objeto con `status:"ok"`; update exige además
  systemd activo. No registrar SUCCESS antes de health válido.
- No sellar restauración probada sin restore real exitoso; evidencia de fixture
  aislada no modifica ni certifica el estado de respaldo de producción.
- Rollback sólo activa aplicación compatible; nunca revierte schema ni oculta
  fallos históricos. Validación local no sustituye servicios Debian reales.

## Migraciones

- Nunca editar migration publicada. Crear siguiente migration.
- Una versión de schema (`algocredito_upgrade_NNN_*.sql`, su preflight y su
  verify) es inmutable desde que se crea y queda lista para aplicar, aunque
  aún no se haya publicado. Ningún cambio posterior edita una versión
  existente (ni la 144 ni la 100): todo ajuste, corrección o retirada va en la
  siguiente versión de schema, aplicada en el próximo upgrade.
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
