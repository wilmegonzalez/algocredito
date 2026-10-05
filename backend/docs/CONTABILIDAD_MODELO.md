# Modelo contable de AlgoCrédito

Referencia de conjunto del módulo contable: qué es la fuente de verdad, cómo
nace un asiento, cómo se corrige, cómo se cierra un período y un ejercicio,
cómo empieza a contabilizar una empresa que ya tenía historia, qué se concilia,
cómo se relaciona con la fiscalidad y cómo se recupera. El detalle de cada
migración está en [CONTABILIDAD.md](CONTABILIDAD.md); las reglas permanentes, en
[INVARIANTS.md](../../docs/INVARIANTS.md).

Todo el modelo vive en la base compartida por todas las empresas: cada tabla con
datos de empresa lleva `tenant_id`, claves compuestas por empresa y RLS forzada
(`tenant_isolation`). Los procesos que recorren empresas fijan `app.tenant_id`
empresa por empresa; ninguno usa `BYPASSRLS`.

## 1. Fuente de verdad

- **Subledgers**: préstamos, cuotas, cobros con su reparto, desembolsos,
  caja (bóveda, gavetas, oficiales), bancos, gastos y nómina. Deciden lo que el
  cliente debe y lo que la empresa tiene. Contabilidad no los recalcula.
- **Hechos contables** (`accounting_events`): uno por hecho de negocio y tramo,
  con origen (`source_type`, `source_id`), fecha operativa, moneda, importe e
  idempotencia `OPERACIÓN:origen:id`. Estados: `PENDING`, `READY`, `UNMAPPED`
  (falta cuenta), `POSTED`, `REVERSED`, `NO_GL_EFFECT`, `CANCELED`.
- **Diario** (`accounting_journal_entries` / `_lines`): solo asientos
  `POSTED`/`REVERSED`, numerados por empresa, con débitos = créditos > 0 y cada
  línea con un solo lado. Todo saldo, estado financiero y conciliación sale de
  aquí. No existe un saldo editable.
- **Componentes** (`accounting_event_components`): el reparto de un hecho de
  cartera por concepto y préstamo; de ellos se deriva la posición contable de
  cada préstamo (140).

## 2. Eventos y catálogo

- Cada módulo registra su hecho dentro de la misma transacción que el hecho de
  negocio. Si falta la cuenta, el hecho queda `UNMAPPED` en la cola de
  pendientes: el negocio no se detiene y el contable lo resuelve después.
- La cuenta se decide por **roles semánticos** (`accounting_account_roles`:
  cartera, interés por cobrar, caja del cajero, banco…) y **mapeos** por
  operación; nunca por un código fijo en el código.
- El plan de cuentas es un árbol por empresa sembrado desde una plantilla
  versionada (`RD_LENDING_SME`); solo las hojas posteables reciben líneas. Las
  cuentas controladas (caja, bancos, cartera) solo las mueven sus subledgers.
- Tipos de asiento: `OPERATIONAL`, `MANUAL`, `OPENING_BALANCE`, `REVERSAL`,
  `CHECKPOINT` y, desde la 144, `CLOSING` (cierre anual y traslado).

## 3. Política de corrección

- Un asiento asentado no se edita ni se borra (guardas en PostgreSQL). Se
  corrige con un **reverso enlazado** (`reversal_of_entry_id` /
  `reversed_by_entry_id`) y, si hace falta, un asiento nuevo.
- Anular un hecho de negocio (cobro, desembolso) reversa su hecho contable con
  fecha operativa de hoy; el original se conserva.
- Un asiento manual lo prepara una persona y lo asienta otra (maker-checker).
- Los soportes documentales de un asiento (`accounting_entry_supports`) son de
  solo añadir: se agregan con referencia, descripción y huella SHA-256
  opcional; no se editan ni se borran. Recibos y comprobantes fiscales ligados
  al asiento se muestran como soportes derivados.

## 4. Períodos y cierre

- Períodos mensuales por empresa: `OPEN` → `SOFT_CLOSED` (solo ajustes
  manuales, de apertura, de cierre anual y de adopción) → `CLOSING` → `CLOSED`
  (ningún asiento). El cierre formal lo decide la base con sus bloqueadores
  (hechos sin cuenta, hechos de negocio sin hecho contable, cartera y caja
  descuadradas, reversos inconsistentes…).
- **Reabrir** un período cerrado exige el permiso excepcional
  `accounting.period.reopen`, motivo de al menos 10 caracteres y auditoría. Un
  período dentro de un ejercicio cerrado no se reabre, salvo el que contiene el
  último día del ejercicio (para poder revertir el cierre).
- **Cierre anual** (`accounting.year_close`): exige cuentas de resultado del
  ejercicio y de resultados acumulados (hojas de patrimonio), todos los períodos
  del ejercicio cerrados salvo el último en cierre blando, ningún hecho sin
  asiento y el período del traslado abierto. Asienta:
  1. el último día del ejercicio, cada cuenta de ingreso y gasto contra
     resultado del ejercicio, **por sucursal** (el balance de cada sucursal
     sigue cuadrando);
  2. el primer día del ejercicio siguiente, el traslado a resultados
     acumulados.
  Desde entonces el ejercicio no admite hechos ni asientos (salvo el reverso
  del propio cierre). El estado de resultados excluye el asiento de cierre; el
  estado de cambios en el patrimonio lo muestra como traslado.
- Revertir un cierre reversa los dos asientos con enlace y deja el registro en
  `REVERSED`; se puede volver a cerrar.

## 5. Apertura en empresas con historia (adopción)

Nunca se fabrica historia. Una empresa que empieza a contabilizar elige una de
dos estrategias explícitas, preparadas por una persona
(`accounting.adoption.prepare`) y aprobadas por otra
(`accounting.adoption.approve`); la base impide la autoaprobación.

**Comprobación de integridad** (antes de preparar y otra vez al aprobar):
cobros cuyo reparto no suma su importe, cuotas cuyo pagado no coincide con los
repartos, calendarios que no suman el capital, capital cobrado de más,
desembolsos sin registro, custodias de efectivo negativas, asientos ya
existentes hasta el corte, hechos posteriores al corte, cobertura de hechos
canónicos. Cada hallazgo indica qué estrategia bloquea.

- **`OPENING_BALANCE_DATE`**: saldos auditables a una fecha de corte.
  - Lo derivado sale del subledger: posición de cada préstamo con la política
    vigente (capital, interés, mora, cargos por cobrar, con su préstamo y
    componente `ADOPTION_*` para que el motor de cartera la reconozca) y el
    efectivo de cada custodia.
  - Lo declarado lleva evidencia: saldo de extracto de cada banco activo y
    saldos de cuentas de balance no controladas (préstamos por pagar,
    proveedores, activos fijos…). Nunca cuentas de resultados ni controladas.
  - La diferencia por sucursal va a la cuenta de patrimonio elegida, nunca a
    ingreso.
  - Al aprobar se recalcula lo derivado; si la cartera o la caja cambiaron, se
    rechaza (`ACCOUNTING_ADOPTION_STALE`) y se prepara de nuevo. Se asienta un
    único asiento `OPENING_BALANCE` en la fecha de corte y los hechos contables
    sin asiento hasta esa fecha se anulan con auditoría
    (`ACCOUNTING_EVENT_SUPERSEDED_BY_ADOPTION`): su efecto está en la apertura.
  - Esos hechos sustituidos cuentan como cubiertos para la cobertura y el
    cierre de período (`accounting_adoption_covers_144`). Anular después una
    operación anterior a la apertura se rechaza
    (`ACCOUNTING_ADOPTION_SUPERSEDED_FACT`): se corrige con una operación
    posterior.
- **`HISTORICAL_REPLAY`**: reconstrucción solo desde hechos contables canónicos
  que la integridad demuestra completos (ningún hecho de negocio sin su hecho,
  ningún desembolso sin registro, repartos y cuotas coherentes). Al aprobar se
  asientan en orden cronológico, cada uno en su transacción, por lotes; el lote
  se detiene en el primero que no puede asentarse (por ejemplo, falta un mapeo)
  y se reanuda con `replay`. El devengo del motor de cartera se pone al día en
  la fecha operativa, no en fechas pasadas.

## 6. Conciliaciones y salud

Tablero (`/accounting/reconciliation-dashboard`), ejecutado bajo pedido y
guardado como corrida de solo añadir:

| Control | Fuente | Error cuando |
| --- | --- | --- |
| Cartera vs mayor | posición por préstamo y concepto vs cuentas por rol | diferencia no explicada por devengo pendiente |
| Caja vs mayor | custodias físicas vs cuentas de control | descuadre en una custodia con rol |
| Bancos vs mayor | conciliaciones bancarias (141) | aviso con movimientos sin conciliar |
| Fiscal vs mayor | comprobantes vigentes vs asientos | aviso con comprobantes sobre operaciones reversadas |
| Asientos descuadrados | líneas por asiento | cualquiera |
| Operaciones sin asiento | cola y cobertura del año | aviso |
| Asientos sin origen | origen inexistente | cualquiera |
| Mapeos faltantes | roles núcleo y cuentas de cierre | aviso |
| Asientos en períodos cerrados | creados después del cierre | cualquiera (debe ser imposible) |

Salud (`GET /accounting/health`, barata): configuración inicializada, esquema
igual al esperado por el backend, último asiento, hechos sin cuenta, antigüedad
y estado de la última conciliación (aviso si no hay o tiene más de 7 días) e
infracciones de período cerrado. Para operación de plataforma,
`accounting_platform_health_144()` recorre empresas fijando su contexto de RLS
y devuelve contadores agregados, sin datos de empresa.

## 7. Fiscalidad frente a contabilidad

La capa fiscal (142) es separada: nunca escribe en el mayor. Los formatos
606/607/608/609 salen de comprobantes ligados a su hecho y a su asiento, no de
saldos; el IR-2 sale del mayor por mapeos de cuenta a línea más ajustes
fiscales que viven fuera del mayor. Las conciliaciones fiscal ↔ contable
muestran diferencias; no las corrigen.

## 8. Auditoría y conservación

- Cada asiento guarda quién lo preparó y quién lo asentó, cuándo, módulo,
  tipo y id de origen, hecho contable, correlación, idempotencia y enlace de
  reverso; `GET /accounting/entries/:id/audit` reúne eso, sus soportes y el
  rastro de `audit_logs`.
- Conservación mínima de **10 años** (deberes formales de la Ley 11-92 y
  normativa comercial dominicana; validar con asesor legal). Catálogo global
  `accounting_retention_classes` (qué tabla y qué fecha) y política por
  empresa `accounting_retention_policies` (10–50 años, solo se amplía).
- Las guardas `accounting_retention_delete_guard_144` impiden borrar cobros,
  repartos, recibos, desembolsos, contratos, reestructuraciones, gastos,
  exportaciones y operaciones sin cuenta. Solo se retira lo que nunca produjo un
  hecho contable (un préstamo sin desembolso ni cobros, una reestructuración o
  un gasto que ningún hecho cita). La depuración de lo vencido exige el
  procedimiento de operación (`app.retention_purge`), con respaldo previo, y
  aun así solo alcanza registros más antiguos que el plazo. La limpieza de
  bitácora nunca borra decisiones contables, fiscales ni castigos.

## 9. Recuperación y respaldo

- La base es la única fuente: un respaldo completo de PostgreSQL (el de
  `deployment/`, previo a cada migración) conserva diario, hechos, soportes y
  auditoría juntos. No hay saldos que reconstruir aparte.
- Tras restaurar: `GET /accounting/health`, ejecutar la conciliación y revisar
  que `accounting_closed_period_violations_144` siga en cero por empresa.
- Un error de negocio no se "arregla" en la base: se corrige con reverso,
  asiento manual con doble firma o, en adopción, anulando el borrador y
  preparando de nuevo.
- Las migraciones no tienen rollback de esquema (D-010); un cierre anual sí se
  revierte funcionalmente con su reverso.
## 10. Contratos de libros e idempotencia — cierre P0-3

Mayor y Libro Diario aceptan `currency` opcional; al omitirla el backend usa
`accounting_settings.base_currency`. Responden la moneda efectiva, y sus saldos,
líneas, totales y páginas pertenecen solo a ella. No hay conversión FX implícita.
El balance existente conserva sus grupos por moneda. La exportación de un
rango multimoneda exige elegir una: sin filtro devuelve 409
`ACCOUNTING_EXPORT_CURRENCY_REQUIRED` antes de escribir el lote.

Crear un asiento manual con la misma `Idempotency-Key` compara actor,
cabecera y líneas normalizadas bajo lock del documento. Reintento equivalente
devuelve el documento actual; contenido distinto devuelve 409
`IDEMPOTENCY_CONFLICT`. Si se editó el borrador, el contenido anterior deja de
ser equivalente; no se inventa un historial de payload paralelo.

Evidencia, contratos y límites del cierre local:
[ACCOUNTING_CORE_P0_3_AUDIT.md](ACCOUNTING_CORE_P0_3_AUDIT.md).
