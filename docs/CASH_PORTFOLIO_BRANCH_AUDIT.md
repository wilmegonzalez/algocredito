# Caja, cartera y sucursales — validación del 2026-11-06

**GO técnico local; no es GO productivo.** Dos correcciones (C-13 y D-6, esta con autorización expresa sobre Caja, protegida) y cinco decisiones de negocio pendientes. Sin cambios de cálculos,
Billing, Admin, migraciones ni versión. Evidencia en `artifacts/cash-scope/`, excluida de Git.

## Modelo real

- `COLLECTOR` («Cobrador») y `CASHIER` («Cajero») son **roles distintos**. `COLLECTOR` lleva `portfolio.assigned` y `CASHIER` no.
- La limitación de cartera se activa por `roleCode === 'COLLECTOR'` **o** por el permiso `portfolio.assigned` (`hasAssignedPortfolioScope`).
- La sucursal la decide RLS más `assertAuthorizedBranch`. Sin acceso a todas siempre hay una sucursal seleccionada.
- Ningún rol del sistema trae `accounts.*`, salvo el propietario: otorgarlos es solo del propietario, con un rol personalizado.
- El efectivo entra y sale de una caja solo por quien responde por ella (D-6, decidida): cobro 403 `CASH_SESSION_RESPONSIBLE_MISMATCH`, movimiento 403 `CASH_MOVEMENT_NOT_RESPONSIBLE`, devolución 403 `CASH_RETURN_DENIED`, desembolso 403 `CASH_DISBURSEMENT_NOT_RESPONSIBLE`. Sin excepción para `OWNER`, `cash.sessions.review` ni `cash.reconciliation.bypass`.

## Matriz medida

Por HTTP, con los permisos reales de cada rol. «Cobro» es por transferencia y, donde se indica, en efectivo; «—» no se midió.

| Rol | Cobro, cualquier cartera | Cobro, su cartera | Otra sucursal | Depósito | Retiro | Efectivo en la caja de otro |
| --- | --- | --- | --- | --- | --- | --- |
| `OWNER` | Sí | Sí | — (ve todas) | Sin caja propia: 409 | — | 403 (D-6) |
| `ADMIN` | Sí | Sí | — | — | — | — |
| `CASHIER` | **Sí, también efectivo** | Sí | 404 | 403, sin permiso | — | 403 |
| `CASHIER` + permisos de cuentas | Sí | Sí | 404 | **Cualquier cartera**; sin caja: 409 | **Cualquier cartera** | 403 |
| `COLLECTOR` | **404** | Sí, también efectivo | 404 | — | — | 403 |
| `COLLECTOR` + permisos de cuentas | — | — | — | Su cartera sí; otra 404 | Su cartera sí; otra 404 | — |
| Gestor (`portfolio.assigned`) | 404 | Sí | — | — | Solicita en la suya; otra 404 | — |
| Supervisor sin limitación | Sí | Sí | 404 | — | Decide | — |
| `CASH_OFFICER`, `VIEWER` | 403 | 403 | 403 | 403 | — | — |

| Operación | Resultado |
| --- | --- |
| Transferencia de un gestor | Manda la cuenta de la que sale el dinero: de la suya a otra, sí; de otra a la suya, 404 |
| Pago desde cuenta | Su cuenta y su préstamo, sí; préstamo ajeno con su cuenta, 404 |
| Anular cobro | Sin permiso, 403; fuera de cartera, 404; supervisor, 200 |
| Reverso de un depósito por la ruta general de Caja | 409 `CASH_MOVEMENT_SOURCE_BOUND`: no evita el doble control de Cuentas |
| Reverso de Caja desde otra sucursal | 404 |
| Depositante que no es titular | 422 |
| Dos cajeros entregan el mismo retiro a la vez | Una entrega, un 409 |
| Dos supervisores deciden a la vez | Una decisión, un 409 |
| Cobros simultáneos con la misma clave | Mismo pago, un efecto |
| Otra empresa | 404 |

**Cliente que cambia de cartera (cliente y préstamo):** el gestor anterior deja de ver y cancelar (404). El nuevo ve la solicitud en su bandeja, la aprueba, la rechaza o la cancela, y
el cajero la entrega. Quien no tiene limitación siempre puede decidir. Retiros, transferencias y pagos desde cuenta comprobados. Nada queda sin dueño.

## Defecto corregido

| ID | Nivel | Hallazgo | Evidencia | Corrección |
| --- | --- | --- | --- | --- |
| C-13 | P3 | `POST /cash/limits/exceptions` solo exigía `cash.view`: `VIEWER`, de solo lectura, creaba solicitudes de excepción de límite. Sin efecto en dinero: las decide otra persona. | RED 201 → GREEN 403 | Exige un permiso de quien opera efectivo. `CASHIER` y `CASH_OFFICER` conservan el acceso |

Revisado sin defecto: las otras rutas de Caja con `cash.view` (explicar una diferencia, firmar un arqueo, cancelar una excepción) comprueban a la persona en el servicio; `PUT /cash/evidence` comprueba
el permiso por tipo; las acciones sobre mandatos y alertas de débito automático aplican cartera en el servicio. La pantalla solo abre la solicitud de excepción tras una operación bloqueada.

## Decisiones pendientes

| ID | Decisión | Hoy | Recomendación |
| --- | --- | --- | --- |
| D-1 | ¿Un `COLLECTOR` atiende en ventanilla clientes de otras carteras? | No, 404 | Darle el rol `CASHIER` a quien atiende ventanilla, sin cambiar código. Una excepción para `COLLECTOR` con caja abierta ampliaría el acceso de todo cobrador |
| D-2 | ¿Quitar `portfolio.assigned` a un rol `COLLECTOR` debe levantar el límite? | No: el nombre del rol lo mantiene | Mantenerlo. Falla hacia lo seguro, pero la pantalla de roles no lo explica |
| D-3 | ¿Quien combina cajero y gestor atiende otras carteras? | No: los permisos se unen y el límite gana | Mantenerlo, con usuarios separados si hace falta |
| D-4 | ¿Un cajero pide una excepción de límite a nombre de otra persona? | Sí, 201. No decide: el solicitante y el beneficiario no pueden aprobarla | Limitarlo a quien gestiona fondos: es la única vía sin un uso claro |
| D-5 | ¿Debe existir un cajero de cuentas de fábrica? | No: el propietario crea el rol | Agregar el rol si la mayoría usa Cuentas; requiere sembrarlo en empresas existentes |
| D-6 | ¿`OWNER` y `cash.sessions.review` registran efectivo en la caja de un cajero? | **Decidida: no.** Corregida con autorización del propietario. Ver [Corrección D-6](#corrección-d-6) | Aplicada |

**Traslado parcial:** reasignar un cliente desde su ficha traslada sus préstamos. Solo la reasignación de un préstamo suelto deja cliente y préstamo con gestores distintos: ambos ven la cuenta, quien solicitó no
decide y lo resuelve un supervisor o el vencimiento. No se cambió.

## Corrección D-6

Autorizada por el propietario el 2026-11-06. RED: cobro, movimiento y desembolso se aceptaban en la caja de otro, y la devolución pasaba el control de identidad.

| Operación en la caja de otra persona | `OWNER` / revisor / bypass | Quien responde por la caja |
| --- | --- | --- |
| Cobro en efectivo, también tardío sobre caja cerrada | 403 `CASH_SESSION_RESPONSIBLE_MISMATCH` | Sí |
| Movimiento (fondo, retiro, gasto, depósito, otro) | 403 `CASH_MOVEMENT_NOT_RESPONSIBLE` | Sí |
| Devolución a custodia | 403 `CASH_RETURN_DENIED` | Sí |
| Desembolso en efectivo | 403 `CASH_DISBURSEMENT_NOT_RESPONSIBLE` | Sí |

**Sin cambios, a propósito:** ajuste formal con `cash.reconciliation.approve-exception`, reverso de movimiento y de desembolso y anulación de cobro: son correcciones, con su permiso y su rastro. Revisar, aprobar, cerrar y reabrir. Entregar fondo inicial. Cobro que no es efectivo ligado a una caja: conserva la regla anterior porque no entra en la custodia física, aunque cuenta en lo esperado de esa jornada por método. La pantalla de Pagos solo ofrece cajas propias.

**Efecto operativo:** `OWNER` abre su propia caja para operar efectivo. Un depósito a banco desde la caja de un cajero lo registra ese cajero. Con un cajero ausente, el efectivo de su caja solo se corrige con ajuste formal. La pantalla oculta el botón a quien no puede usarlo, y a quien solo corrige le ofrece únicamente el ajuste formal. Lo ya registrado no se altera.

**Pruebas protegidas ajustadas, con autorización:** `postgres-cash-contract-gaps`, `postgres-cash-services`, `postgres-accounting-close` y `postgres-accounting-coverage` tenían a `OWNER` operando en la caja del cajero; ahora lo hace el cajero, con las mismas aserciones. `postgres-cash-disbursement` pierde el parámetro retirado `actorIsOwner`.

## Pruebas

| Prueba | Resultado |
| --- | --- |
| Regresión D-6 (`postgres-cash-foreign-drawer`) | RED 6 fallos → 8/8 |
| Matriz por HTTP en `postgres-customer-accounts-integration` | 75 filas comprobadas, 0 diferencias; 2 informativas |
| Rol de ejecución real, no propietario, sin BYPASSRLS (`postgres-cash-portfolio-runtime`) | 5/5, con D-6 |
| PostgreSQL completo, con P0 y Financial E2E | **1530/1530, 0 omitidas** |
| Backend | 1171 pasan, 0 fallos, 234 omitidas (raíces PG, ejecutadas aparte, y Dart); build y arquitectura 5/5 |
| Frontend `verify:full` | 1674/1674, dos veces; tipos, arquitectura y build |
| Navegador: roles `CASHIER` y `COLLECTOR` | Chromium 2/2, WebKit 2/2 |
| Navegador: flujos de Caja y Usuarios | Chromium 3/3, WebKit 1/1 |

Tras cada operación de la matriz concilia: Caja física contra Caja contable, en las cuatro cajas, subledger contra pasivo y partida doble.

Corridas conservadas: PostgreSQL 1526/4 fallos por dos pruebas contables que desembolsaban como `OWNER` (corregidas). `verify:full` 1672/2 fallos en R-03 con la máquina cargada, por una pausa fija de 30 ms en dos pruebas de `BroadcastChannel`; ahora esperan la condición con un límite. En la corrida final de PostgreSQL el envoltorio falló por una variable de zsh: el código de salida no quedó registrado, y el resultado sale del resumen de la suite.

**Limitaciones:**
- La matriz con Cuentas corre con el rol dueño de la base de pruebas, sin BYPASSRLS y con FORCE RLS, porque la importación regulatoria lo exige. El rol de ejecución real cubre cobros, consultas y concurrencia, no Cuentas.
- En navegador se comprueban listados, fichas y entrada a Pagos. Un cobro y un depósito completos por pantalla con estos roles **no** se ejecutaron: están cubiertos por API.
- La regla de D-6 se prueba por servicio y API. En navegador, el diálogo de corrección y la ocultación del botón solo tienen prueba de componente: no hay recorrido de `OWNER` sobre la caja de un cajero.
- Sin Safari, Edge ni Chrome instalados, Windows ni dispositivos físicos. Sin producción.

```bash
bash deployment/tests/postgres-complete.test.sh
SECURITY_TEST_FILES=test/postgres-cash-portfolio-runtime.test.ts bash deployment/tests/security-sweep-local.test.sh
bash deployment/tests/cash158-ui-local.test.sh
LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.cash-scope.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
DRAFT_BROWSER=webkit LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.cash-scope.config.ts bash deployment/tests/onboarding-local-e2e.test.sh
```
