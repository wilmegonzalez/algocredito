# K5-B · Operaciones de ahorro de empresas

**Estado: implementado y probado en local, con datos sintéticos. Apagado por omisión en cada institución.**
Migración **211** `business_savings_operations`, baseline v211 y `EXPECTED_SCHEMA_VERSION` 211. Admin004 admite 184–211.
Autorización del propietario (2026-11-26) para modificar el Financial Core solo en tres intervenciones:

- **FC-K5-1:** admisión, apertura y activación de cuentas de empresas;
- **FC-K5-2:** comprobación de facultades y autorizaciones al ejecutar operaciones;
- **FC-K5-3:** mandatos, débitos recurrentes y reintentos.

Base: [K5-A](K5A_BUSINESS_SAVINGS_FOUNDATIONS.md) y [arquitectura K5](K5_BUSINESS_SAVINGS_ARCHITECTURE.md).

## Qué no cambia

- Motores de intereses, comisiones, saldos, Caja y contabilización: sin cambios. Los retiros, transferencias, cierres y
  débitos automáticos de empresas usan los servicios canónicos de siempre.
- Cuentas de personas: sin cambios observables. Las huellas idempotentes solo añaden la instrucción cuando existe.
- Productos existentes: solo para personas mientras su elegibilidad K5-A no incluya empresas.
- Afiliaciones de empresas: siguen bloqueadas (`CLIENT_COMPANY_FINANCIAL_NOT_ENABLED`). No existe transferencia externa.
- Mobile: solo consulta (lee cuentas y movimientos); la API rechaza cualquier débito de una empresa sin instrucción.
- Billing Core, RBAC, RLS, SoD, auditoría y aislamiento multiempresa: se conservan.
- Una firma o un firmante registrados documentan la instrucción; el sistema no acredita su validez jurídica.
- Migraciones ≤210, sus verificadores y baselines: intactos. Los nombres de los disparadores de 201 se conservan.

## Habilitación

La política `K5-BUSINESS-SAVINGS` gana `operationsEnabled` (por omisión `false`). Solo una versión aprobada por otra
persona y vigente con `true` habilita apertura, depósitos, transferencias y débitos automáticos de empresas. La base lo
comprueba con `business_savings_enabled_211()`; el expediente lo informa en el control `FINANCIAL_LOCK`. Con la
política apagada, retirar y cerrar siguen disponibles para que los fondos nunca queden sin cauce.

## FC-K5-1 · Apertura y activación

- Solo desde Cliente 360°, con un contrato K5-A aprobado y vigente de la empresa (`businessContractId`). Sin él, 409
  `BUSINESS_SAVINGS_CONTRACT_REQUIRED`. Un contrato abre una sola cuenta.
- El servicio revalida todos los requisitos de K5-A (política, institución, empresa, producto, KYB, beneficiarios,
  riesgo, screening, documentos y representación) al solicitar y al aprobar: 409 `BUSINESS_SAVINGS_ADMISSION`.
- `business_savings_account_links` vincula la cuenta con su contrato. La función de 201 en `customer_account_parties`
  admite el titular empresa solo con ese vínculo creado en la misma transacción; también ante SQL directo.
- Una cuenta de empresa nunca se activa al solicitarse: la aprueba otra persona (servicio y base, `BUSINESS_SAVINGS_SOD`).
  Activar o reactivar revalida en la base política, contrato, elegibilidad y KYB.
- El cierre ordinario se rechaza para empresas (`BUSINESS_SAVINGS_CLOSING_REQUIRED`): usan el flujo de cierre.

## FC-K5-2 · Facultades al ejecutar

- Retiro, transferencia y cierre exigen `businessInstruction` (`signerInstrumentIds` y `evidenceId`):
  409 `BUSINESS_SAVINGS_INSTRUCTION_REQUIRED` si falta.
- El servicio deja una constancia en `business_savings_authorizations` en la misma transacción. La base bloquea
  instrumentos y poderes (`FOR SHARE`, en orden) y revalida: firmantes SIGNER aprobados de la empresa, acto, moneda,
  límite por operación, vigencia, poder vigente, personas distintas y modo de firma (individual basta; mancomunada exige
  el mayor `required_signatures`). Si no cumple: `BUSINESS_SAVINGS_SIGNERS_INSUFFICIENT`.
- Cada débito de una cuenta de empresa (`CASH_WITHDRAWAL`, `TRANSFER_OUT`, `LOAN_PAYMENT`, `LOAN_PRINCIPAL_PAYMENT`)
  consume exactamente una constancia de ejecución del mismo importe, moneda, acto compatible y transacción
  (`BUSINESS_SAVINGS_AUTHORIZATION_REQUIRED`). Reversos, comisiones e intereses siguen su propio cauce.
- La constancia queda ligada a la operación (`operation_ref` único por etapa) y a su huella: una solicitud aprobada se
  ejecuta solo con la misma instrucción (`BUSINESS_SAVINGS_INSTRUCTION_CHANGED`). Las constancias son inmutables.
- Los créditos de clientes a una cuenta de empresa exigen la política habilitada.
- Las guardas de 211 leen instrumentos y firmas de 210 con un permiso de lectura acotado a la propia guarda
  (`business_savings_guard_read_211`), restaurado al salir: no dependen de los permisos de quien opera (cajero, motor).

## FC-K5-3 · Mandatos y reintentos

- El mandato de débito de una cuenta de empresa exige su instrumento MANDATE aprobado y firmado del mismo préstamo y
  moneda (`businessInstrumentId`) y un límite que no supere el del instrumento (`BUSINESS_SAVINGS_MANDATE_NOT_AUTHORIZED`).
  La base lo comprueba al registrar y al activar o reactivar.
- Cada cobro automático deja una constancia `AUTODEBIT_EXECUTE` revalidada bajo bloqueo; el motor la consume con el
  débito. Sin instrumento vigente o con la política apagada, el intento termina `MANDATE_INACTIVE` y la ejecución se
  cancela: ningún reintento evita la autorización.
- Revocar el instrumento suspende en la misma transacción los mandatos que lo usan, bloqueándolos antes que el
  instrumento (orden del motor). El pago manual de préstamos desde una cuenta de empresa se rechaza
  (`BUSINESS_SAVINGS_LOAN_PAYMENT_MANDATE_ONLY`).

## Cierre y devolución de fondos

Una empresa cierra con el acto expreso `ACCOUNT_CLOSE` de sus firmantes (añadido al catálogo de poderes) y, si devuelve
fondos, siempre con aprobación de otra persona: 211 sustituye las guardas de solicitud de retiro (164) y de
transferencia (194) solo para admitir esa aprobación cuando existe la solicitud `ACCOUNT_CLOSE` de la misma transacción;
las personas conservan la regla del producto. Cerrar la cuenta exige una constancia `ACCOUNT_CLOSE` de ejecución en la
misma transacción (también ante SQL directo).

## Interfaz

- Cliente 360° → Cuentas: la apertura de una empresa pide el contrato aprobado y explica si la política no la habilita.
- Cuenta → Retiro, Transferencia y Cierre: selector de firmantes y evidencia de la empresa (`GET
  /accounts/:accountId/business-authorities`, `accounts.view`, solo lectura con la identidad de cumplimiento de quien
  consulta).
- Préstamo → Débito automático: el mandato de una cuenta de empresa pide su instrumento aprobado.
- Expediente K5: el acto «Cierre y devolución de fondos».

## Pruebas (bases desechables, datos sintéticos)

| Prueba | Resultado |
|---|---|
| 211 sobre v210: preflight, upgrade, verify | PASS |
| PostgreSQL focal K5-B (`postgres-business-savings-operations.test.ts`) | 15/15 |
| Regresión Ahorros + empresas (cuentas, K1–K5, habilitación) | 455 PASS / 0 FAIL / 9 SKIP condicionales |
| Baseline v211 desde la historia; compatibilidad 209, 210, 211 → 211; historia v1/v2 → 211 | PASS |
| fresh-install, migrate-empty, upgrade-001-current, migration-matrix, verify-readonly | PASS |
| PostgreSQL completo (P0-1 a P0-4 y Financial E2E incluidos) | 1847 PASS / 0 FAIL / 10 SKIP condicionales |
| Barrido de autorización de todas las rutas | 7/7 |
| Backend unitario; build; arquitectura | 1229 PASS / 0 FAIL / 271 SKIP; PASS; 5/5 |
| Frontend `verify`; unitarias completas | PASS; 2038/2038 |
| E2E `business-savings/operations.e2e.ts` | Chromium 3/3, WebKit 1/1 |
| E2E K5-A `business-savings/preparation.e2e.ts` (regresión) | Chromium 3/3, WebKit 1/1 |
| Mobile: pruebas completas y analyze de ahorros | 469/469; limpio |
| Admin `CFG_MAIN_SCHEMA=211` | PASS (50 comprobaciones), preflight 5/5, contrato 1/1 |

Escenarios del focal: apagado por omisión; producto solo para personas; contrato obligatorio y único; SoD de activación
(servicio y SQL); firmas mancomunadas incompletas; límite excedido; evidencia ajena; operaciones duplicadas (una sola
constancia y un solo débito); retiros simultáneos sin sobregiro; SQL directo (constancias inmutables, vínculo indebido,
cierre directo); transferencias; revocación concurrente; mandatos y su suspensión; política apagada; cierre con
aprobación independiente; aislamiento multiempresa; integridad contable (subledger = saldos, asientos cuadrados).

La primera ejecución completa encontró dos fallos del barrido de autorización: el expediente K5 respondía 500 para
otra empresa o fuera de cartera porque las comprobaciones de admisión leían antes de comprobar el alcance. Ahora el
alcance va primero (404); repetición completa 1847/0. El E2E de K5-A encontró otro 500: la verificación comercial puede
vencer una prueba local (UPDATE de `subscriptions`) y el expediente se leía en una transacción de solo lectura; se
quitó ese modo de la lectura del expediente. Focales K5-A/K5-B 22/22 y barrido 7/7 tras el cambio.

Ajustes de pruebas existentes, por cambio legítimo: el inventario de rutas de Cuentas pasa de 186 a 187 (lectura de
firmantes) y la tabla de vínculos entra en las escrituras del módulo. `purge-tenant` fija la identidad de cumplimiento
del propietario y la lectura de guardas para limpiar las tablas K5 en bases desechables. Ninguna suite P0 cambió.

## Pendientes

- Decisiones institucionales (§ arquitectura K5): requisitos documentales por producto, aceptación jurídica de firmas y
  evidencias, tratamiento de afiliaciones empresariales y condiciones por canal.
- Mobile: operaciones de empresas (hoy solo consulta).
- Cobro automático de extremo a extremo con un préstamo de empresa desembolsado: probado en la base (constancia,
  consumo y suspensión); el recorrido completo del motor con cuotas reales queda pendiente.
