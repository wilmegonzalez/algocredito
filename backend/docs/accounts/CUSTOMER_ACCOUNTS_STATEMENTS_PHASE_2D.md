# Cuentas de Clientes — fase 2D: estados de cuenta

Estado: **IMPLEMENTADO LOCALMENTE (schema 168) — GO técnico local; no READY FOR
PRODUCTION.** Autorización del propietario (2026-10-20): «AUTORIZO implementar
completamente la Fase 2D: ESTADOS DE CUENTA», limitada a consultas, documentos,
APIs, interfaz y estructuras nuevas; sin cambios de préstamos, mayor, guardas
contables protegidas, Caja, cierres, contabilización de depósitos/retiros,
reversos ni saldos. Entrada: HEAD `065aa02`, producto 1.4.3, schema 167. Base
local persistente: **167** (la 168 no se aplicó; requiere otra autorización).
Producción NO VERIFICADA.

## 1. Qué es un estado de cuenta

Una lectura del subledger (162) por **fecha operativa** de la empresa. No hay un
segundo subledger, mayor ni saldo guardado:

- **Saldo inicial** = `customer_account_ledger_balance_162(cuenta, desde − 1)`:
  saldo contable al cierre del día anterior, aunque haya miles de movimientos
  previos (suma indexada por `(tenant, cuenta, fecha, secuencia)`).
- **Créditos / débitos** = sumas de los movimientos con fecha en el período.
- **Saldo final** = `customer_account_ledger_balance_162(cuenta, hasta)`.
- Invariante: inicial + créditos − débitos = final (también `CHECK` en la tabla).
- **Saldo posterior** de cada fila = inicial + suma acumulada en orden (fecha
  operativa, secuencia); la última fila termina en el saldo final aunque la
  secuencia y la fecha no crezcan juntas.
- Retenciones y disponible **no** se reconstruyen a fechas pasadas
  (`availableBalanceHistorical: false`); el disponible ACTUAL está en los saldos
  de la cuenta.
- Un reverso es su propio movimiento compensatorio (`reversal_of`); el original
  conserva su efecto, figura una vez y queda enlazado («Reversado por MOV…» /
  «Revierte MOV…»). No se reconstruye nada desde Caja: CJ/EG/MOV salen de las
  referencias documentales del movimiento.

Clasificación: depósito (`CASH_DEPOSIT` crédito), retiro (`CASH_WITHDRAWAL`
débito), reverso de depósito (`CASH_DEPOSIT` débito con original), reverso de
retiro (`CASH_WITHDRAWAL` crédito con original), compensación genérica.

Períodos: fechas `YYYY-MM-DD` de la empresa, máximo 366 días, `hasta` nunca
posterior a hoy de la empresa (`ACCOUNT_STATEMENT_PERIOD_FUTURE`); sin período la
consulta propone el mes en curso con la fecha de la empresa. Una cuenta nunca
activada no tiene estado (`ACCOUNT_STATEMENT_NOT_AVAILABLE`); una cerrada
conserva su historial.

## 2. API

| Ruta | Permiso | Uso |
|---|---|---|
| `GET /accounts/:id/statement?from&to&type&direction&nature&page&pageSize` | `accounts.view` | Consulta (snapshot REPEATABLE READ de solo lectura). Filtros solo del detalle; el resumen es del período completo. `nature`: ORIGINAL, COMPENSATION, REVERSED. Página ≤ 100 |
| `GET /accounts/:id/statements` | `accounts.view` | Documentos emitidos (paginado) |
| `POST /accounts/:id/statements` `{from,to,idempotencyKey}` | `accounts.statements.issue` | Emite el período completo (201; replay 200; otra solicitud con la clave 409) |
| `GET /accounts/statements/:statementId` | `accounts.view` | Registro y snapshot |
| `GET /accounts/statements/:statementId/pdf?disposition=inline` | `accounts.view` | PDF reconstruido y verificado; `inline` para imprimir |
| `GET /me/accounts/:id/statement`, `GET/POST /me/accounts/:id/statements`, `GET /me/accounts/:id/statements/:statementId/pdf` | autenticación + vínculo CONFIRMED | Consulta propia del titular, sin nota del operador ni nombre del emisor |

Permiso nuevo `accounts.statements.issue` (requiere `accounts.view`), solo del
propietario por defecto, como el resto del módulo. La emisión exige la llave
comercial (fallo cerrado, 403); consultar y reimprimir no, para conservar el
acceso a la historia. La autorización regulatoria no se exige: el estado de
cuenta no mueve dinero (las operaciones monetarias siguen con fallo cerrado).
Cuenta ajena, de otra sucursal, de otra empresa o sin vínculo confirmado responde
404 igual que una inexistente. El tenant sale de la sesión.

## 3. Emisión, integridad y reimpresión (168)

Tabla `customer_account_statements` (FORCE RLS por empresa): período, moneda,
cifras, `movement_count`, `last_sequence` (corte), `template_version`,
`snapshot` jsonb, `snapshot_sha256`, `document_sha256`, páginas y bytes, vía
(STAFF/SELF_SERVICE), clave idempotente, emisor y `issued_at` (transacción).

- Número **EDC-{YYYY}-{SEQ:6}** de la serie propia `ACCOUNT_STMT` (Numeraciones),
  reservado en la transacción; un rollback no lo consume.
- La emisión bloquea la cuenta `FOR SHARE`: ningún movimiento se confirma mientras
  se arma el documento.
- Guarda de la base (invoker): cuenta activada, moneda, período no futuro,
  `issued_at` de la transacción y **cifras recalculadas contra el subledger**
  (`ACCOUNT_STATEMENT_TOTALS_MISMATCH`); el snapshot declara exactamente número,
  id, plantilla, cuenta, período, cifras y cantidad de filas
  (`ACCOUNT_STATEMENT_SNAPSHOT_MISMATCH`). Sin UPDATE/DELETE/TRUNCATE, tampoco el
  dueño (`ACCOUNT_STATEMENT_IMMUTABLE`).
- El PDF es función pura del snapshot y la plantilla (sin reloj, sin fecha de
  creación ni identificadores aleatorios). No se guarda el binario en PostgreSQL:
  la reimpresión lo reconstruye, comprueba primero `snapshot_sha256` (JSON
  canónico) y luego `document_sha256`, bytes y páginas; si algo difiere responde
  409 `ACCOUNT_STATEMENT_INTEGRITY_FAILED` y **no** entrega un documento que no
  puede demostrar idéntico. Una plantilla futura conservará la V1 para reimprimir.
- A (consulta nueva) y B (reimpresión) son distintas: un movimiento registrado
  después con fecha del período cambia la consulta, no el documento emitido.
- Tope de 2,000 movimientos por documento (`ACCOUNT_STATEMENT_TOO_LARGE`, 422):
  el snapshot y el PDF quedan acotados; períodos más largos se dividen.
- Auditoría: `ACCOUNT_STATEMENT_ISSUED` y `ACCOUNT_STATEMENT_DOWNLOADED`
  (DOWNLOAD/PRINT, vía y huella), sin importes de movimientos ni documento del
  titular.
- Identificación del titular enmascarada (últimos 4) en snapshot y PDF; el
  snapshot no guarda el documento completo ni el emisor.

## 4. PDF (ACCOUNT_STATEMENT_V1)

A4, Helvetica WinAnsi (acentos y eñe), escrito sin librería como recibos y
contratos (métricas de recibos para alinear y recortar). Encabezado institucional
en cada página (empresa, razón social y RNC, contacto, «ESTADO DE CUENTA»,
número, fecha de emisión); bloque de cliente y cuenta (titular, identificación
enmascarada, cuenta, producto y versión, moneda, estado) y período; cuatro
totales (inicial, créditos, débitos, final); tabla Fecha · Concepto · Referencia
(MOV y CJ/EG) · Débito · Crédito · Saldo, con encabezado repetido, filas de alto
fijo que nunca se cortan y totales/notas siempre juntos; pie con número,
identificador, plantilla, fecha y hora de emisión con zona horaria, empresa y
«Página X de Y». El logotipo configurado no se incrusta (no hay canal de imágenes
en el generador ni se descargan recursos externos): el snapshot registra
`logoConfigured`.

## 5. Pantalla

Detalle de cuenta → «Estados de cuenta»: período (propuesto por el servidor),
dirección y naturaleza; cuatro totales; nota de base contable y disponible
ACTUAL; detalle paginado con enlaces original ↔ compensación y referencias;
estados vacío, generando, generado, error, acceso denegado y cuenta no
disponible; «Generar estado de cuenta (PDF)» según la capacidad
`canIssueStatement`; documentos emitidos con Descargar e Imprimir (el mismo PDF
verificado en un marco oculto). En «Mi perfil → Mis cuentas» el titular con
vínculo confirmado abre el mismo componente sobre `/me/accounts`. Nunca calcula
saldos ni muestra datos ficticios.

## 6. Préstamos y límites

Préstamos, desembolsos, cobros, abonos, amortización, intereses, mora,
allocations, REC y su contabilidad no cambian ni referencian cuentas; un cliente
sin cuentas sigue siendo válido para préstamos. El estado de cuenta de ahorro no
es un estado de préstamo. No se implementan transferencias, intereses,
comisiones, pagos desde cuentas ni débitos automáticos.

Pendientes: la 168 no está en la base persistente (autorización aparte);
logotipo en el PDF; llave comercial AlgoBack (`accounts`) sin contrato del
proveedor; estado de cuenta de préstamos sería otra funcionalidad.

## 7. Validación

Resultados y comandos en `docs/TESTING.md` (sección 168) y
`deployment/reports/accounts-phase2d-statements-2026-10-20.md`.
