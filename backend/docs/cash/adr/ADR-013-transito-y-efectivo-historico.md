# ADR-013 — Efectivo en tránsito y efectivo histórico sin respaldo físico

- Estado: vigente desde la migración 128 (septiembre de 2026).
- Complementa: ADR-010 (cierre de período), ADR-011 (correcciones de la
  auditoría), ADR-012 (integridad del origen contable).

## Contexto

La auditoría de Contabilidad dejó dos pendientes medios, los dos sobre el
mismo síntoma: la conciliación de caja llamaba «descuadre» a dinero que estaba
perfectamente localizado, y el período no cerraba.

1. **El traspaso en camino.** Al despachar un traspaso el efectivo sale de la
   custodia de origen —la bóveda, la caja o el libro del oficial bajan en el
   acto—, pero el hecho contable nacía entero en la recepción. Entre los dos
   momentos el mayor decía más efectivo del que el conteo encontraba. Un
   despacho el 31 y una recepción el 1 dejaban el mes anterior sin poder
   cerrarse, aunque nadie hubiera perdido un peso.

2. **El efectivo de cobros sin jornada.** Los cobros en efectivo anteriores al
   módulo de Caja (`LEGACY_UNLINKED`, marcados por la 049) y los que se
   registraron con el módulo apagado (`DIRECT_OWNER`, `DIRECT_BYPASS`) dejaron
   su importe en la cuenta de control de la caja. No hay jornada, ni
   movimiento, ni billete que lo respalde: no hubo caja por la que pasaran. En
   la empresa de desarrollo eran 418,865.58 que bloqueaban el cierre desde
   siempre, sin ninguna forma de resolverlo. Y no es un accidente local:
   cualquier instalación que encienda el módulo de Caja después de haber
   cobrado en efectivo llega al mismo estado.

## Decisión

**El tránsito es una posición contable, no un limbo.** Un traspaso pasa a
tener dos tramos: `CASH_TRANSFER_DISPATCH` (Dr efectivo en tránsito / Cr
custodia de origen) y `CASH_TRANSFER_RECEIPT` (Dr custodia de destino / Cr
efectivo en tránsito). El neto es exactamente el de antes —débito a quien
recibe, crédito a quien entrega, sin resultado—, pero el tramo intermedio
existe y se puede señalar. Mientras el dinero está en camino, la custodia de
origen cuadra con su conteo y el tránsito dice dónde está.

Las líneas del tránsito viven en la sucursal que despachó: es su
responsabilidad hasta que alguien firme la recepción, y así su posición vuelve
a cero con la recepción misma. La cuenta del tránsito del mayor tiene que
decir lo que dicen los traspasos en curso; cualquier diferencia —un traspaso
perdido, uno devuelto sin cerrar su tránsito, uno contabilizado dos veces— es
un bloqueador propio, `CASH_IN_TRANSIT_MISMATCH`. Devolver un traspaso
rechazado revierte su tramo de despacho; reversar uno completo revierte los
dos.

**El efectivo histórico se reconoce, no se inventa ni se esconde.** Un trámite
administrativo (`cash_legacy_regularizations`, permiso
`cash.legacy.regularize`) reconoce ese saldo en su propia cuenta —«efectivo
histórico sin respaldo físico»— con actor, motivo y fecha:
`Dr efectivo histórico / Cr control de la custodia`. El importe no lo elige
quien firma: sale de los cobros que lo explican, y el trámite guarda cuántos
son. Repetirlo no duplica nada, porque lo pendiente se recalcula contra lo ya
reconocido. Y no ocurre solo: mientras quede saldo sin reconocer el período no
cierra (`PENDING_LEGACY_CASH`).

**Un hecho de negocio, un hecho contable vivo por tramo.** La unicidad de la
127 se generaliza: `accounting_event_leg_128` enumera los tramos legítimos —el
hecho, su reclasificación histórica, el despacho y la recepción— y un único
índice parcial los garantiza. La migración aborta si ya existieran duplicados.

## Consecuencias

- Un traspaso a caballo entre dos meses deja de producir un descuadre de caja.
  El día de bóveda sigue sin cerrarse con un traspaso en curso: ese control es
  del módulo de Caja, tiene su propia razón —el traspaso todavía puede
  rechazarse y volver— y esta decisión no lo toca.
- Los reportes de traspasos muestran dos asientos en vez de uno. La traza es
  más explícita: origen → tránsito → destino sobre el mismo hecho de negocio.
- Una instalación con efectivo histórico no cierra períodos hasta que alguien
  firme el reconocimiento. Es deliberado: el saldo existe en los libros y
  alguien tiene que hacerse cargo de él con su nombre.
- Reconocer no es dar de baja. El importe sigue en el activo, en una cuenta
  que dice lo que es. Darlo de baja contra un gasto sería una decisión
  contable que el sistema no puede tomar por nadie.

## Alternativas descartadas

- **Excluir el efectivo histórico de la conciliación.** Habría hecho
  desaparecer el síntoma dejando el saldo escondido dentro de la cuenta de
  caja, que es justamente lo que nadie podía explicar.
- **Darlo de baja contra un gasto.** Es una decisión del contable, no del
  sistema, y requiere criterio sobre por qué ese efectivo no está.
- **Inventar jornadas, movimientos o billetes históricos.** Habría hecho pasar
  por caja un dinero que nunca pasó, y falsificado el libro físico.
- **Que la conciliación reste el tránsito al vuelo, sin asiento.** El mayor
  seguiría diciendo lo que no es, y el arreglo viviría solo en un informe:
  cualquier otra lectura de las cuentas volvería a ver el descuadre.
- **Contabilizar el traspaso entero en el despacho.** Acreditaría a la
  custodia de destino un efectivo que todavía no ha recibido ni contado.
