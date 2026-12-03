# R4.2-A.2.1 · Liquidación de intereses en efectivo

**Candidato 226. Financial Core pendiente de recertificación.** El propietario
autorizó esta intervención el 1 de diciembre de 2026 en la solicitud
«R4.2-A.2.1: Liquidación definitiva de intereses en efectivo». El alcance
protegido cambia el consumo de ciclos, el egreso y la restitución, los hechos
contables y el cálculo de la retención configurada. El cálculo de devengos y
la capitalización conservan el motor 173 y la política fiscal aplicable a esa
vía. La aplicación persistente conserva el esquema 217.

## Configuración y permisos

En **Ahorros → Producto → Intereses** se propone una regla por institución,
producto, moneda y vigencia para la modalidad efectivo. La regla identifica
las cuentas de intereses por pagar, de Caja y, cuando corresponda, de
retenciones por pagar. Al reservar y pagar, las dos primeras deben coincidir
con los roles canónicos de la sucursal y la moneda. Cada devengo positivo
debe haberse acreditado a la cuenta por pagar elegida. La cuenta fiscal
debe estar activa, admitir asientos y corresponder a un pasivo sin control
de otro submayor. No se provisionan reglas ni cuentas por defecto.

| Acción | Permisos y separación |
| --- | --- |
| Proponer regla | `accounts.view`, `accounting.mappings.manage`, `fiscal.manage` y alcance institucional. |
| Aprobar regla | `accounts.view`, `accounts.interest.approve`, `fiscal.manage` y alcance institucional. Debe actuar otra persona. |
| Reservar o liberar | `accounts.view`, `accounts.interest.approve` y alcance de cuenta. La reserva la efectúa quien aprobó la preparación 224. |
| Ejecutar efectivo | `accounts.view`, `cash.view`, `cash.movements.create` y `cash.sessions.operate`. Jornada física propia en la sucursal y moneda de la cuenta. Para pagar, el cajero debe ser distinto de quien preparó o aprobó. |
| Solicitar y revisar restitución | `accounts.interest.reverse` para solicitar. `accounts.interest.approve` y `cash.movements.reverse` para revisar. Además se exige acceso a la cuenta y que quien revisa sea distinto de quien solicita y de quien pagó. |
| Recibir efectivo devuelto | Permisos de ejecución de efectivo. Quien recibe debe ser distinto de quien pide y aprueba la restitución. |

Las escrituras API requieren la licencia de Cuentas y los controles de
empresa, sucursal y cartera. Las tablas de operación y autorización tienen
FORCE RLS. El puente Admin004 queda excluido de tablas, columnas y rutinas
nuevas. El rol runtime conserva lectura directa de 225 y opera la reserva
por un comando con guarda. Las rutas de Caja muestran a cada cajero solo
cuentas accionables dentro de sus jornadas y su alcance autorizado.

## Contabilización

La reserva inmoviliza el ciclo del devengo y fija la versión de la regla. Si
la regla cambia, se requiere liberar la reserva y volver a preparar y
revisar el ciclo. Una reserva activa o un pago eficaz excluye la capitalización
del mismo tramo. El reintento con la misma huella devuelve el resultado
registrado. Una huella distinta con la misma clave se rechaza.

El bruto es la suma exacta de los tramos devengados. Para una regla de
retención, al superar el umbral de exención se aplica
`redondear(bruto × puntos básicos / 10 000, 2)` al bruto completo. Para
exención documentada o bruto dentro del umbral, la retención es cero. El
neto debe ser positivo e igual a bruto menos retención. Los datos de
prueba son sintéticos y carecen de alcance fiscal institucional.

| Acción | Débito | Crédito |
| --- | --- | --- |
| Pagar | Intereses por pagar por el bruto | Caja por el neto y retenciones por pagar por la retención |
| Restituir | Caja por el neto y retenciones por pagar por la retención original | Intereses por pagar por el bruto |

El servicio de Caja valida jornada, arqueo, inventario, disponible,
límites y denominaciones. El egreso emite EG y la restitución emite CJ.
Las piezas de Caja, el libro de denominaciones, el hecho contable y el
asiento se comprueban al confirmar la transacción. No se escribe un
retiro en el submayor ni se toca el saldo de Ahorros. En la restitución
se reabre el ciclo de intereses y se conservan la aplicación original,
el gasto de devengo y la referencia a ambos movimientos de Caja. La
restitución exige cuenta activa, evidencia revisada y confirmación de
que la retención no fue remitida o no aplicó. Una remisión ya efectuada
requiere regularización fiscal fuera de este flujo. Las transferencias
bancarias continúan fuera de alcance.

## Reporte, despliegue y pruebas

El comprobante interno usa la serie de Caja, fecha operativa, identidad
institucional capturada, bruto, retención, neto y vínculo a la operación
original cuando corresponde. La descarga se audita.

El reporte 27 comparte fuente para pantalla, PDF, Excel y CSV. Resume por
moneda los pagos brutos, retenciones, netos y restituciones del período.
Al corte, resta del pendiente el bruto pagado más sus compensaciones en
sentido inverso. La reserva se presenta dentro del pendiente y deja de
contar cuando se paga. La conciliación de intereses también descuenta
del submayor los ciclos pagados cuya restitución no se ha registrado.

El candidato usa los scripts nuevos de preflight, upgrade y verify 226. En
un entorno desechable, aplicar el historial hasta 226 y volver a provisionar
los privilegios del runtime y del puente. Usar una versión esperada 226
solo en el entorno candidato. Los SQL anteriores no cambiaron. La ejecución
real del upgrade, las pruebas pobladas y la recertificación se registran por
separado cuando exista evidencia. [Pruebas y límites](TESTING.md#r42-a21--liquidación-en-efectivo).
