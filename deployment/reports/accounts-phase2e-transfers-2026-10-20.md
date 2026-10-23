# Cuentas de Clientes — fase 2E: transferencias internas (2026-10-20/21)

Corte local autorizado por el propietario («AUTORIZO implementar la Fase 2E» y
«extender únicamente los contratos y componentes financieros estrictamente
necesarios para transferencias internas y sus reversos»). Implementación el
2026-10-20; recertificación y cierre el 2026-10-21. Sin commit, push, tag, deploy,
producción ni migración persistente. [Contrato](../../backend/docs/accounts/CUSTOMER_ACCOUNTS_TRANSFERS_PHASE_2E.md).

## 1. Estado verificado

| Dato | Resultado |
|---|---|
| PRODUCT_VERSION | 1.4.5 (sin cambio) |
| GIT_HEAD | f12e869 (árbol con 2E sin commit, preservado) |
| EXPECTED_SCHEMA_VERSION | 169 |
| TEST_DATABASE_SCHEMA_VERSION | 169, PostgreSQL 17 desechable (baseline v169 desde historia) |
| PERSISTENT_DATABASE_SCHEMA_VERSION | 168 (`backend/.env`, `BEGIN READ ONLY`, 2026-10-21); 169 no aplicada |
| PRODUCTION_SCHEMA_VERSION | NOT VERIFIED; no consultada |

SQL ≤ 168 intacto; la 169 es nueva (preflight/upgrade/verify).

## 2. Implementado

- **169** `customer_accounts_transfers`: política de transferencias versionada en
  el producto; tablas de transferencias, reversos, historia y comprobantes (FORCE
  RLS, sin DELETE/TRUNCATE, historia y comprobantes de solo añadir); un hecho
  `CUSTOMER_ACCOUNT_TRANSFER` de pasivo a pasivo compartido por el débito
  `TRANSFER_OUT` y el crédito `TRANSFER_IN`; guardas de completitud diferidas a
  COMMIT; vencimiento; número MOV único entre las cuatro tablas de comprobantes;
  `TRANSFER_IN`/`TRANSFER_OUT` RESERVED → ENABLED.
- Backend: `account-transfer.{rules,service}.ts`, 17 rutas (84 en total), permisos
  `accounts.transfers.create/execute/approve`, capacidad `canTransfer`,
  conciliación (transferencias sin vínculo), estados de cuenta con contraparte,
  catálogo de errores, worker de vencimiento, `EXPECTED_SCHEMA_VERSION` 169,
  privilegios runtime.
- Frontend: «Transferir» en el detalle de la cuenta (destino, disponible, umbral,
  confirmación, comprobante, reimpresión e impresión), solicitudes en curso,
  reverso, bandejas «Transferencias por aprobar» y «Reversos de transferencias»,
  política en el producto, estados de cuenta con contraparte.
- Baseline v169 desde historia; catálogo y evidencia de compatibilidad v169.

## 3. Cierre 2026-10-21: HTTP 429 en el E2E móvil

**Causa raíz (infraestructura de pruebas, agravada por los pasos E2E nuevos de
2E; no es código de aplicación ni regresión del producto).**

1. Cada carga completa (`goto`/`reload`) restaura la sesión con
   `POST /api/auth/refresh`. Ese límite de autenticación (20 por 15 min) usa como
   llave la dirección (la ruta no está autenticada) y los tres proyectos
   (escritorio, tablet, móvil) comparten 127.0.0.1 dentro de la misma ventana.
   Antes de 2E el recorrido hacía 6 cargas completas (6 × 3 = 18 ≤ 20); los pasos
   de transferencia añadieron 3 (`goto` de la segunda cuenta, `goto` de la primera,
   `reload` del aprobador): 9 × 3 = 27. El refresh n.º 21 caía exactamente en la
   tercera carga del móvil (`approverPage.reload()`), donde fallaba.
   **RED** con contador: escritorio 9, tablet 9, móvil 429.
2. Tras corregir lo anterior apareció un segundo 429, del límite general (300 por
   minuto por dirección): el rastreador de presupuesto del E2E vive en el proceso
   de Playwright y cada proyecto corre en otro proceso, así que cada recorrido
   empezaba con presupuesto «infinito» aunque el anterior dejara 51 solicitudes
   en la ventana. **RED** con traza: `remaining=Infinity` al inicio de cada
   proyecto. Además el rastreador mezclaba las cabeceras del límite de
   autenticación (`/api/auth/*`) con las del general.

El servicio de renovación ya es de vuelo único (promesa compartida y Web Lock);
no hubo refresh duplicados, interceptores en bucle ni carreras: cada carga
completa produjo exactamente un refresh.

**Corrección (solo `frontend/e2e/accounts/accounts.e2e.ts`)**: los tres pasos
nuevos navegan por la SPA (`reopenAccount`: volver a la lista y elegir la cuenta);
contador de refresh con tope explícito de 6 por recorrido (falla con mensaje
claro si alguien vuelve a añadir cargas completas); el presupuesto general se
consulta al servidor al empezar cada recorrido (`GET /api/platform/config`) y el
rastreador ignora `/api/auth/*`. Sin elevar límites, sin excepciones productivas,
sin desactivar autenticación ni ignorar 429. **GREEN**: 6 refresh por proyecto;
Chromium 3/3 y WebKit 1/1.

El E2E amplió además su cobertura de 2E: transferencia desde el umbral (reserva,
«La aprueba otra persona», sin botón de aprobar para quien la pidió), aprobación
por otra persona desde su bandeja, reverso solicitado por el propietario y
aprobado por otra persona, saldos finales (origen 900.00/disponible 890.00,
destino 600.00), reimpresión del comprobante de transferencia y del de reverso e
impresión. El seed E2E del aprobador recibe `accounts.transfers.approve`.

**Defecto de interfaz encontrado y corregido**: tres avisos decían que las
transferencias «todavía no» estaban disponibles (bandeja de Cuentas, saldos del
detalle y panel de cuentas en la ficha del cliente); ahora describen las
transferencias internas sin Caja. Solo texto.

## 4. Resultados

Ejecución final del 2026-10-21 sobre el código final, salvo donde se indica.

| Validación | PASS | FAIL | SKIP | Nota |
|---|---:|---:|---:|---|
| Suite transferencias (PG) | 21 + raíz | 0 | 0 | RED en 168: falla al preparar (sin política de transferencias en el producto) |
| Unitarias transferencias / contrato Cuentas | PASS | 0 | 0 | 84 rutas; consultar no concede transferir |
| PostgreSQL completo | 1253 | 0 | 0 | Incluye P0-1…P0-4, Financial E2E, depósitos, retiros, integridad 2C.1, estados de cuenta y transferencias; repetido tras publicar el catálogo |
| Backend completo (`test:build`) | 1057 | 0 | 209 | SKIP: raíces PG condicionales (ejecutadas en el runner completo) y revisión Dart sin proyecto |
| Backend build / arquitectura | PASS | 0 | 0 | arquitectura 5 |
| Frontend `verify:full` | 1422 | 0 | 0 | tipos app/spec, entitlements, arquitectura y build production; avisos preexistentes (presupuesto CSS de Suscripciones) |
| E2E Cuentas Chromium | 3 | 0 | 0 | escritorio, tablet, móvil; 6 refresh por recorrido |
| E2E Cuentas WebKit | 1 | 0 | 0 | móvil |
| E2E Numeraciones | Chromium 3, WebKit 1 | 0 | 0 | |
| Upgrade 168→169 | 1 RED + 3 PASS | 0 | 0 | migrador oficial, runtime no dueño, RLS, repetición; repetido en el repositorio tras publicar |
| Baselines 140–168→169 | 29 | 0 | 0 | [evidencia v169](baseline-compatibility-evidence-v169.json) |
| Historias 153, 156–168→169 | 14 | 0 | 0 | primera corrida: 153 y 156–160 FAIL por el harness (ver abajo); repetidas PASS |
| upgrade-001-current, base vacía, instalación limpia, matriz, backup/restore runtime, roles contables, clean-install-backup | PASS | 0 | 0 | upgrade-001-current y base vacía repetidos tras publicar |
| Upgrades 158→159 … 167→168 | 10 | 0 | 0 | |
| Compatibilidad unit / deployment-contract | PASS | 0 | 0 | sin omisiones (Jinja2 en venv temporal existente); repetidos tras publicar |
| git diff --check | PASS | | | |

Primera corrida de historias: `upgrade-numbering-current` repetía `verify167` sobre
una base ya en 169; esa verificación describe su versión (D-007) y rechaza los tipos
`TRANSFER_*` que 169 habilita. El harness ahora repite SQL hasta 169 y comprueba con
`verify169`, como ya hacía con verify162/163/168. SQL y verify sin cambios.

Navegador: el recorrido de Cuentas ejerce depósito, retiro, devolución de retiro
aprobada por otra persona, estado de cuenta con descarga del PDF, segunda cuenta,
transferencia inmediata con comprobante, transferencia con doble control, reverso
aprobado por otra persona, reimpresión e impresión de comprobantes, suspensión y
restricción, sin desbordamiento horizontal. Capturas sintéticas revisadas.

## 5. Garantías financieras recertificadas

Cubiertas por `postgres-customer-accounts-transfers.test.ts` (21 + raíz) dentro del
PostgreSQL completo:

- Débito y crédito en la misma transacción con un único hecho y un asiento de dos
  líneas del pasivo; el pasivo total no cambia; sin Caja, CJ, EG, REC, ingreso,
  gasto ni UNMAPPED (01, 12).
- Idempotencia (doble clic, timeout, 409 con otro contenido) (06); concurrencia
  sin sobregiro (04) y cruzadas sin interbloqueo (05).
- Reserva desde el umbral, aprobación independiente (sin excepción OWNER),
  consumo único; rechazo, cancelación y vencimiento liberan (07, 08, 18).
- Reversos con compensación de ambos movimientos y asiento inverso; incidencia
  sin dinero cuando el destino ya no tiene fondos (16, 17).
- Fallos inducidos con ROLLBACK total y escrituras directas rechazadas al COMMIT:
  sin movimientos parciales (11, 15); conciliación RECONCILED en cada caso.
- RLS, otra empresa 404, otra sucursal rechazada (02, 20, 21).
- Depósitos, retiros, reversos de efectivo y estados de cuenta: sus suites siguen
  verdes en el mismo runner. Préstamos: ninguna tabla de préstamos tiene
  `account_id` (21; depósitos 25; retiros 33/34) y los recorridos financieros
  P0-1…P0-4 y Financial E2E desembolsan y cobran préstamos de clientes sin cuentas.

## 6. Cambios autorizados del Financial Core

Todos en la migración nueva 169, con su texto vigente y un único cambio señalado
«169» (detalle en el contrato §8): operación y origen contables
`CUSTOMER_ACCOUNT_TRANSFER`/`customer_account_transfer` (mismos nombres de
restricción, valores previos conservados), `accounting_source_exists_124`,
`accounting_line_guard_124` (el pasivo controlado admite el origen y operación de
la transferencia), `account_liability_entry_valid_165`,
`customer_account_movement_guard_162`, `account_reversal_reserve_link_165`,
sustitución del índice `customer_account_movements_accounting_event_162` por una
garantía igual para los tipos no transferencia y un par débito/crédito para
`TRANSFER_*`, y `account_movement_types`. No cambian préstamos, pagos,
allocations, mora, amortización, cierres, Caja, depósitos, retiros ni sus reversos.

## 7. Riesgos y pendientes

1. 169 no está aplicada en la base persistente: el backend local responde 503
   hasta un upgrade autorizado (no se baja `EXPECTED_SCHEMA_VERSION`).
2. Solo misma sucursal; entre sucursales requiere cuentas interoficinas (D-018).
3. Llave comercial AlgoBack (`accounts`) sin contrato del proveedor; autorización
   regulatoria real pendiente.
4. El límite de `/auth/refresh` por dirección es compartido por los proyectos del
   E2E: el recorrido de Cuentas queda con tope 6 cargas completas; nuevas pruebas
   deben navegar por la SPA.
5. Producción no verificada.

**GO técnico local de 2E** (todas las validaciones obligatorias en PASS, sin
fallos pendientes). **NO READY FOR PRODUCTION**: llave comercial, autorización
regulatoria real, 169 persistente y producción pendientes.
