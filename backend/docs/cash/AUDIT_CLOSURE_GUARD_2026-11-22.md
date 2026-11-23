# Cierres de Caja bloqueados por arqueos activos — 2026-11-22

**GO técnico local; no productivo.** Ningún cierre de Caja termina mientras un
arqueo activo cubre su alcance. Fuente, baseline y `EXPECTED_SCHEMA_VERSION`
**195**; 195 no se aplicó a ninguna base persistente.

## Causa raíz

- El arqueo ya bloqueaba operaciones nuevas con `cash_audit_lock_active_061`.
  Eso cubría movimientos, fondeos, retiros y apertura de custodia, pero ningún
  cierre lo consultaba: cuadre y cierre de jornada, cuadre y cierre de
  custodia, y cierre del día de bóveda.
- El arqueo tampoco compartía un candado con los cierres. Un arqueo podía
  nacer mientras un cierre de la misma sucursal estaba en curso, y al revés.
- Defecto previo hallado al probar: `cancelAudit` escribía `resolved_by`, y el
  CHECK `cash_audits_resolution_shape_061` lo prohíbe fuera de `RESOLVED`.
  **Ningún arqueo podía cancelarse.** Sin esa vía, un cierre bloqueado solo se
  liberaba resolviendo el conteo. Corregido en el repositorio: el autor de la
  cancelación queda en la bitácora `CASH_AUDIT_CANCELLED`, como antes.

## Arqueo activo y alcance

Un arqueo está **activo** si está `OPEN` o `DECLARED` y conserva
`operations_locked`. Resuelto o cancelado, deja de bloquear.

| Cierre | Estado que se bloquea | Arqueos que lo impiden |
| --- | --- | --- |
| Cuadre de jornada (`submit`) | → `SUBMITTED` | Arqueo de esa caja o de esa jornada |
| Cierre de jornada (`close`, también el directo del propietario) | → `CLOSED` | Igual |
| Cuadre de custodia (`submitCustodyClosure`) | → `SUBMITTED` | Arqueo de bóveda de esa bóveda, o el del propio oficial |
| Cierre de custodia (`closeCustody`) | → `CLOSED` | Igual |
| Cierre del día de bóveda (`closeVaultDay`) | → `CLOSED` | Cualquier arqueo de la sucursal en la moneda de la bóveda |

Fuera del alcance, sin bloqueo:

- un arqueo de otra caja, sucursal o empresa;
- el arqueo de un cajero, frente a la custodia del oficial;
- abrir el día de bóveda;
- aprobar un cuadre (no es un cierre).

## Implementación

- **Servicio** (`assertNoAuditBlocksClosure`):
  - corre en los cinco cierres, después de las comprobaciones de permiso y
    visibilidad que ya existían;
  - responde 409 `CASH_AUDIT_BLOCKS_CLOSURE` con el código del arqueo, su tipo
    y si está en conteo o declarado;
  - no expone importes, participantes ni resultados;
  - quien no tiene permiso recibe su propio rechazo, nunca el código del arqueo.
- **PostgreSQL (195)**:
  - disparadores `BEFORE UPDATE OF status` en `cash_sessions`,
    `cash_officer_custodies` y `cash_vault_days` rechazan
    `CASH_AUDIT_BLOCKS_CLOSURE`, también ante SQL directo del rol de la
    aplicación;
  - la regla de alcance vive en una sola función,
    `cash_audit_closure_blocker_195`, que usan el servicio y los disparadores.
- **Concurrencia**:
  - candado transaccional por empresa y sucursal
    (`cash_audit_scope_lock_195`);
  - el arqueo lo toma exclusivo al nacer, en el servicio antes de bloquear caja
    o bóveda y en un disparador `BEFORE INSERT` de `cash_audits`;
  - un cierre lo toma compartido antes de comprobar;
  - así un arqueo y un cierre no se cruzan, y dos cierres no se esperan entre
    sí;
  - el cierre del día lo toma antes de bloquear la bóveda, en el mismo orden
    que el arqueo, para no interbloquearse.
- **Interfaz**:
  - el catálogo de errores añade título y la acción «Ver arqueos»
    (Conciliación);
  - se conserva el mensaje del servidor, que nombra el arqueo
    (`useServerMessage`);
  - si la base responde primero, se usa el texto genérico del catálogo.
- **Sin cambios** en saldos, asientos, diferencias, movimientos, importes ni
  historia. Las migraciones 061–194 quedan intactas.

## Archivos

| Área | Archivos |
| --- | --- |
| SQL | `database/algocredito_{upgrade,preflight,verify}_195_cash_audit_closure_guard.sql`, baseline v195, manifiesto, huellas, catálogo de compatibilidad y política v194 archivada |
| Backend | `cash-audits.{repository,service}.ts`, `cash.service.ts`, `cash-vault.service.ts`, `cash-vault-day.service.ts`, `core/http/database-guard-catalog.ts`, `core/config/environment.ts` |
| Frontend | `shared/utils/error-catalog.ts`, `shared/utils/ui-error.ts` y su spec |
| Pruebas | `backend/test/postgres-cash-audit-closure-guard.test.ts`, seed `cash-audits-e2e-seed.ts`, `frontend/e2e/cash158/audit-closure.e2e.ts`, `playwright.cash-audits.config.ts` |

## Pruebas

- **PostgreSQL nueva, 9/9** con rol runtime. Recorre por los servicios:
  - arqueo en conteo y declarado, después resuelto o cancelado;
  - cuadre y cierre de jornada, cuadre y cierre de custodia (arqueo de bóveda
    y del oficial) y cierre del día;
  - otra sucursal, otra empresa y arqueo del cajero frente a la custodia, sin
    bloqueo;
  - usuario sin permiso, que no ve el código;
  - SQL directo rechazado en las tres tablas;
  - libros, asientos, diferencias y movimientos idénticos tras cada rechazo;
  - carrera en los dos órdenes, con espera comprobada por `pg_blocking_pids`.
- **RED**: sin la comprobación del servicio, 1 PASS/8 FAIL. La base ya frenaba
  el cierre, pero sin nombrar el arqueo.
- **Regresiones**:
  - suites PostgreSQL de Caja + Financial E2E: 177/177;
  - PostgreSQL completo: 1702 PASS/0 FAIL/10 SKIP (las 10 de siempre:
    superusuario desechable o volumen), P0 incluidos;
  - backend: 1188 PASS/0 FAIL/255 SKIP (las raíces PG se ejecutan aparte);
  - frontend: 1969/1969 y `verify`.
- **Migraciones**:
  - compatibilidad 55 rutas 140–195 PASS
    (`deployment/reports/baseline-compatibility-evidence-v195.json`);
  - historia, instalación limpia, matriz y restauración:
    `history-compatibility-evidence-v195.json`.
- **E2E** (`CASH158_UI_E2E=1 CASH_AUDITS_UI_E2E=1`,
  `playwright.cash-audits.config.ts`): Chromium 6/6 (escritorio, tableta,
  móvil) y WebKit móvil 2/2. Con un arqueo de bóveda en curso, abrir el día
  funciona y cerrarlo responde 409, que el diálogo muestra con el código.

## Pendientes y decisiones abiertas

- **Formato del código de arqueo.** El código que se muestra (`ARQ-2026-…`)
  es aleatorio, no consecutivo; no se cambió.
- **Alcance del cierre del día.** Lo bloquea cualquier arqueo de la sucursal
  en esa moneda, también el de una caja sin jornada abierta. Si el negocio
  prefiere limitarlo a la bóveda, basta con cambiar la rama `VAULT_DAY` en una
  migración nueva.
- **Arqueo después de un cierre.** Un arqueo que se solicita cuando el cuadre
  ya se confirmó sí se crea; lee la jornada después del candado, así que no
  la toma como abierta. Si el negocio quiere impedir arquear una caja ya
  cuadrada, es otra regla.
- **Defecto previo fuera de alcance.** Al abrir o cerrar el día de bóveda sin
  observaciones, el formulario muestra el texto técnico en inglés de la
  validación de servidor (`Too small: expected string…`). No se modificó.
- **Base local.** La base persistente sigue en 194. Aplicar 195 requiere
  autorización.
