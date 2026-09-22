# Reglas de negocio compartidas entre Web, móvil y API

## Quién manda

**El backend.** El cliente web y la aplicación móvil replican algunas reglas
para no ofrecer acciones que el servidor va a rechazar —un botón encendido
que produce un 400 es peor que un botón apagado—, pero ninguna de esas copias
decide nada: la validación autorizada corre en la API y, por debajo, en las
restricciones de la base de datos.

Replicar tiene un coste conocido: las copias se separan y nadie se entera. No
falla nada visible, la pantalla sigue funcionando; simplemente exige de más o
de menos que el servidor. Este documento recoge lo que se encontró separado y
cómo se impide que vuelva a pasar.

## Longitud mínima de los textos

Tres familias, no una:

| Familia | Mínimo | Qué es |
| --- | ---: | --- |
| Motivo | **3** | Dice *por qué* y cabe en una palabra: «Baja», «Cese» |
| Nota / explicación / resolución | **5** | Un relato corto: el descuadre de una caja, la resolución de un arqueo |
| Motivo de alto riesgo | **10** | Anonimizar un cliente, reabrir una fecha cerrada, restablecer el segundo factor |

Dónde vive cada una:

| | Archivo | Nombres |
| --- | --- | --- |
| API | `src/shared/http/request-helpers.ts` | `REASON_MIN_LENGTH`, `NOTES_MIN_LENGTH`, `SENSITIVE_REASON_MIN_LENGTH` y sus constructores `reasonText()`, `notesText()`, `sensitiveReasonText()` |
| Web | `src/app/shared/utils/reason.ts` | los mismos tres, más `reasonIsValid()` y los mensajes |
| Móvil | `lib/core/rules/text_minimums.dart` | `TextMinimums.reason` / `.notes` / `.sensitiveReason` |

### Lo que estaba separado

La migración `076` bajó los motivos de cinco a tres caracteres. Lo que quedó
detrás:

- **Veinte plantillas del cliente web** seguían con `length < 5` escrito a
  mano. El método de TypeScript ya validaba tres, pero el botón «Guardar» se
  apagaba a cinco: la persona escribía «Baja», el botón no se encendía y nada
  explicaba por qué. En un caso el mensaje decía «al menos 5 caracteres»
  sobre un campo que aceptaba tres.
- **Cuatro pantallas de la aplicación móvil** con el número a mano y
  desparejadas entre sí: revertir un préstamo exigía cinco —y el botón
  **simplemente no respondía al toque**, sin mensaje— mientras revisar un
  cliente exigía tres.
- **El módulo de caja de la API** definía su propio `reason` con `min(5)` en
  un archivo aparte, así que una docena de operaciones de caja pedían más que
  el resto de la aplicación sin ninguna razón de negocio.
- **Contabilidad y conciliación** hacían lo mismo, cada uno con su copia.
- **Anular un pago** pedía cinco por estar escrito a mano con su propio
  mensaje, aunque la base de datos ya aceptaba tres desde la `076`.
- **Cuatro restricciones de la base de datos** se le escaparon a la `076`
  porque no tenían la forma que buscaba: viven dentro de una restricción
  compuesta que además describe el estado de la fila, con el texto envuelto
  en un `COALESCE`. La migración `081` las alinea.

`extraordinary_reason` de una transferencia de caja se queda en cinco a
propósito: no es un motivo, es la justificación de haber roto el circuito
habitual de custodia, y ahí un relato corto sí aporta.

## Estados de un préstamo

| Conjunto | Estados | Para qué |
| --- | --- | --- |
| `LIVE_LOAN_STATUSES` | DISBURSED, ACTIVE, DEFAULTED | El dinero está fuera y la deuda se puede reclamar |
| `OPEN_LOAN_STATUSES` | los anteriores + DRAFT, PENDING_APPROVAL, APPROVED_PENDING_DOCUMENTS, READY_FOR_DISBURSEMENT | El préstamo sigue su curso; sirve para saber si un Oficial de negocios aún tiene trabajo asignado |
| `DISBURSED_LOAN_STATUSES` | los vivos + PAID | El dinero llegó a salir alguna vez; universo de la tasa ponderada |

`ALL_LOAN_STATUSES` es el vocabulario completo y de él salen los tres
recortes, para que nadie invente un cuarto sin ver que ya existía.

Vive en `src/shared/loan-status.ts` (API), `src/app/shared/utils/loan-status.ts`
(web) y `lib/core/rules/loan_status.dart` (móvil).

**Por qué importa el conjunto de vivos**: una reestructuración cancela el
préstamo de origen pero **no** desactiva sus cuotas, que siguen activas y sin
pagar. Sin este filtro se reclama una deuda ya sustituida, contada además dos
veces. Estaba escrito literalmente en doce archivos de la API, dos del cliente
web y dos del móvil.

## Cómo se impide que vuelvan a separarse

| Prueba | Qué falla si alguien escribe el número a mano |
| --- | --- |
| `test/rule-constants.test.ts` | Recorre todos los `*.schemas.ts` y falla si un campo explicativo declara su mínimo con un número literal en lugar de `reasonText` / `notesText` / `sensitiveReasonText` |
| `src/app/shared/utils/rule-constants.spec.ts` | Fija los tres umbrales y comprueba que los mensajes escriben el número **desde** la constante |
| `test/core/rules/text_minimums_test.dart` | Lo mismo en el móvil |
| `loan-status.spec.ts` / `loan_status_test.dart` | Fijan los tres conjuntos de estados y su relación |

Las pruebas miran el código, no el comportamiento, y es a propósito: la
pantalla **funciona** cuando los umbrales se separan. Solo exige de más. Eso
no lo detecta ninguna prueba de comportamiento.

## Lo que sigue sin unificar

- **Decimales del importe.** El cliente web formatea sin decimales por
  omisión (`maximumFractionDigits = 0`) y solo dos de sus veinticinco puntos
  de llamada piden dos; el móvil usa `NumberFormat.simpleCurrency`, que para
  DOP da dos. El mismo pago se lee `RD$ 1,240` en la web y `RD$ 1,240.00` en
  el teléfono. El cálculo es el mismo en los dos —el número que llega del
  servidor no cambia—, pero un pago de `RD$ 1,240.50` se muestra en la web
  como `RD$ 1,241`. **Es una decisión de la empresa**, no técnica, y afecta a
  todas las pantallas: está anotada, no cambiada.
