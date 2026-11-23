# Pagos y conciliación operativa: excepciones y duplicados — 2026-11-23

**GO técnico local; no productivo.** Sin migración, schema ni versión. No cambia cobros, reparto,
reversos, asientos ni saldos. Trabajo en el worktree `claude/pagos-conciliacion`, separado de Caja.

## Lo que ya existía y se reutiliza

- **Detector de inconsistencias** (`detect_financial_inconsistencies_067`): de solo lectura, con
  ocho tipos de hallazgo y huella por causa. Sin cambios.
- **Revisión de hallazgos** (`POST /reconciliation/findings/:id/review`): estados `PENDING_REVIEW`,
  `UNDER_REVIEW`, `RESOLVED`, `ACCEPTED` y `FALSE_POSITIVE`, más la bitácora
  `RECONCILIATION_FINDING_REVIEWED`.
- **Alcance** (`findingScopeSql`): sucursal y cartera asignada.
- **Correcciones**: anulación de cobros y reverso de desembolsos (`financial_reversals`).
- **Bitácora de solo añadir** (147): de ella sale el historial.
- **Fuera de este trabajo**: la conciliación bancaria contable (141), los extractos de Cuentas
  (190) y el cierre diario.

## Carencias reales encontradas

1. **La gestión de excepciones no tenía pantalla.** La API de revisión existía, pero ninguna
   pantalla la usaba. La sección mostraba estados y severidades en crudo (`PENDING_REVIEW`,
   `CRITICAL`), sin acciones, detalle ni paginación, y solo filtraba por severidad.
2. **Trazabilidad incompleta en la fila.** `UNDER_REVIEW` borra `reviewed_by` (CHECK 067) y cada
   revisión sobrescribe `review_notes`. Quién investigó y qué notó solo quedaba en la bitácora,
   sin forma de consultarlo desde la excepción.
3. **«Resuelta» podía apuntar a nada.** `resolutionReference` aceptaba cualquier UUID, aunque la
   regla dice que cita el reverso o movimiento compensatorio.
4. **Sin concurrencia optimista.** Dos personas podían decidir en secuencia sobre un estado que ya
   no veían; la segunda pisaba la primera.
5. **Nombre del cliente sin `clients.view`** en el listado, en contra de la política 12.1.
6. **Moneda fija.** La diferencia se mostraba siempre en RD$, aunque el préstamo fuera en otra
   moneda.
7. **Cobros duplicados.** No había forma de identificarlos.

## Mejoras

- **Detalle** (`GET /reconciliation/findings/:id`):
  - el hallazgo con la moneda del préstamo;
  - el cobro relacionado (recibo, importe, forma de pago, estado, quién lo registró; solo con
    `payments.view`);
  - los reversos del cobro o de su préstamo que pueden resolverla;
  - la resolución citada;
  - el historial completo: revisiones y notas, con autor, fecha, transición y justificación.
- **Notas de investigación** (`POST /reconciliation/findings/:id/notes`, `reconciliation.review`):
  dejan constancia sin cambiar el estado ni ningún importe (bitácora
  `RECONCILIATION_FINDING_NOTED`).
- **Resolver** exige un reverso (`financial_reversals`) o un asiento contable de la misma empresa;
  si no, 422 `FINDING_RESOLUTION_REFERENCE_NOT_FOUND`.
- **`expectedStatus` opcional** en revisión y nota: si otra persona movió el estado, 409
  `FINDING_STALE` sin escribir.
- **Listado**:
  - búsqueda `q` por préstamo y recibo, y por nombre solo con `clients.view`;
  - nombre del cliente solo con ese permiso;
  - moneda del préstamo.
- **Posibles duplicados** (`GET /reconciliation/duplicate-payments`, `reconciliation.view` +
  `payments.view`):
  - qué detecta: cobros confirmados del mismo préstamo, importe, moneda y forma de pago,
    registrados con poco tiempo entre sí (ventana de 1 a 1440 minutos, 30 por defecto);
  - filtros de fecha y paginación;
  - alcance de sucursal y cartera;
  - es una señal de solo lectura: un duplicado se anula en Pagos con su permiso y motivo.
- **Interfaz** (componente `app-reconciliation-exceptions` en Operaciones → Conciliación):
  - filtros de estado, severidad y tipo, búsqueda y paginación;
  - etiquetas legibles e importes con la moneda real;
  - detalle con cobro, enlaces al préstamo y a Pagos, y línea de tiempo;
  - acciones según el estado y el permiso, siempre con justificación;
  - selector de reverso al resolver;
  - aviso y recarga si otra persona la cambió;
  - pestaña de posibles duplicados.
- **Defectos corregidos al probar la interfaz**:
  - el aviso de conflicto se borraba al recargar;
  - en móvil, el texto oculto del encabezado «Acciones» (posición absoluta) escapaba de la tabla
    con desplazamiento y ensanchaba la página a 627 px; el contenedor ahora está posicionado.

## Pruebas

- **PostgreSQL**: `backend/test/postgres-reconciliation-exceptions.test.ts` (9/9), con cobros y una
  anulación reales del servicio de pagos. Cubre:
  - búsqueda, moneda y privacidad del nombre;
  - detalle, alcance de sucursal y de otra empresa;
  - nota sin efecto financiero;
  - referencia falsa o de otra empresa rechazada;
  - resolución con un reverso real;
  - historial con autores distintos;
  - dos revisores a la vez (200 y 409);
  - duplicados con ventana, fechas, sucursal, cartera, permiso y otra empresa;
  - libros, reversos y cuotas iguales tras cada lectura o revisión.
  - **RED** contra el código original: 1 PASS/8 FAIL.
- **Backend**: 1188 PASS/0 FAIL/255 SKIP (las raíces PostgreSQL se ejecutan aparte).
- **Frontend**: spec del componente 7/7, Operaciones 39/39, suite completa 1975/1975 y `verify`.
- **E2E** (`RECONCILIATION_UI_E2E=1`, `playwright.reconciliation.config.ts`): Chromium 3/3
  (escritorio, tableta, móvil) y WebKit móvil 1/1. Recorre localizar, buscar, filtrar, nota,
  investigar, aceptar con justificación, historial de 3 pasos, duplicados y rango inválido; sin
  escrituras en pagos, Caja ni contabilidad.
- **PostgreSQL completo**: 1702 PASS/0 FAIL/10 SKIP (las 10 habituales), P0 y Financial E2E incluidos.

## Decisiones pendientes

- **Duplicados como hallazgos con revisión propia.** Hoy son una señal de solo lectura.
  Persistirlos como hallazgos exigiría cambiar el detector 067, que es protegido.
- **Segregación de funciones.** ¿Puede cerrar una excepción la misma persona que registró el cobro
  afectado? Hoy no se restringe.
- **Retención del historial.** El historial sale de la bitácora, que conserva 24 meses. Si debe
  durar más, se necesita una tabla propia (migración).
- **Pagos no identificados.** No existe registro de pagos bancarios de préstamos sin identificar.
  Para cuentas, ya lo cubren los extractos (190). Para préstamos haría falta un contrato de
  importación bancaria.
- **Asignar responsable.** No se puede asignar una excepción a una persona: requiere migración.
