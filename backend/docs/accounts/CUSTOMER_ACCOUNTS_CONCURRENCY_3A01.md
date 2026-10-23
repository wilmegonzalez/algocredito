# Corrección 3A-01 — concurrencia financiera

Autorización expresa del propietario, 2026-10-23: corregir exclusivamente orden de
bloqueos y coordinación transaccional. **3A-01 RESUELTO / GO técnico local de la
corrección.** Matriz, regresión financiera, compatibilidad histórica y recorridos
integrales Chromium/WebKit PASS. Sin migraciones ni escrituras persistentes.

| Identificador | Verificado |
| --- | --- |
| PRODUCT_VERSION | 1.4.5, sin cambio |
| GIT_HEAD | f12e8698130d4cc478947adfbd4473e6c6ff111b; working tree previo preservado |
| EXPECTED_SCHEMA_VERSION / TEST_DATABASE_SCHEMA_VERSION | 173 / 173 |
| PERSISTENT_DATABASE_SCHEMA_VERSION | 172, localhost `::1:5432`, base algocredito, BEGIN READ ONLY |
| PRODUCTION_SCHEMA_VERSION | NOT VERIFIED; no acceso productivo |

## Evidencia inicial y ciclo real

Reproducción determinista con servicios reales, conexiones separadas y barreras:
retener el INSERT de MOV de un retiro y el FOR UPDATE de cuentas de una
transferencia, liberar ambos; PostgreSQL 40P01 (registro privado
/tmp/algocredito-3a01/red-real.log). No timeout inferido como deadlock: el error
contiene 40P01 y las dos transacciones esperando recíprocamente ShareLock.

```
Retiro:       jornada → CJ/EG → período SHARE → asiento → MOV → cuenta UPDATE
Transferencia: período SHARE → cuentas UPDATE(UUID) → asiento → MOV
                                       ↑                        ↓
                    retiro espera cuenta ← transferencia espera MOV
```
MOV bloquea por la fila/número único reservado, aunque su barrera de formato es
compartida. El período existente usa FOR SHARE (136), compatible entre operaciones;
no confundir espera de cierre con deadlock. El asiento usa nextval de secuencia 139,
no un contador de fila transaccional compartido que invierta MOV.

## Corrección implementada

Usar `formatBarrier(ACCOUNT_VOUCHER,true)` existente antes de tomar cuentas en
transferencias y en `lockForPayment` (incluye automático y abono a capital).
No asignar un MOV anticipado: sin huecos por solicitudes, errores o nada debido.
La barrera exclusiva es incompatible con la compartida que ya toman retiro,
depósito e interés antes de la cuenta. Se reutiliza el recurso y namespace 155
por tenant/módulo; no mutex global ni motor financiero paralelo.

Pago/automático: ejecución/solicitud → préstamo UPDATE → período SHARE → barrera
MOV → cuenta UPDATE. Transferencia: solicitud → período SHARE → barrera MOV →
cuentas UPDATE ordenadas por UUID. Depósitos/retiros: jornada→CJ/EG→período→asiento→
MOV compartido→cuenta. Interés: período→MOV compartido→cuenta (SKIP LOCKED en worker).
Reverso de transferencia usa el mismo lockAccounts. Reverso de cuenta efectivo:
solicitud → jornada/custodia → CJ/EG → reverso contable/período → MOV → cuenta →
reserva. Anulación del cobro: pago+préstamo → reverso contable/período → operación
de financiación original → MOV → cuenta; no toma la cuenta antes de MOV. Solicitudes que
solo reservan fondos no emiten MOV ni toman período después de bloquear cuentas.

Los cambios implementados no alteran validaciones, importes, prioridades, cálculos,
contabilización ni claves idempotentes. UUID de cuentas permanece determinista.
No se agregaron reintentos: primero corregir ciclos; PAYMENT_INTENT_STALE intacto.
No migración: 173, preflight/verify, baseline y catálogo deben conservar huellas.

## Mapa ampliado (lectura de servicios y SQL vigentes)

| Flujo | Orden relevante conservado/corregido |
| --- | --- |
| Depósito/retiro, ejecución aprobada | solicitud si existe → jornada → denominaciones/CJ o EG → período SHARE/asiento → MOV compartido y reserva única → cuenta → reserva consumida |
| Transferencia/reverso | solicitud/original si existe → período SHARE → **barrera MOV exclusiva** → cuentas UUID ascendente → hecho/asiento → MOV → movimientos/reserva |
| Pago de cuota/capital desde cuenta | solicitud si existe → préstamo UPDATE → período SHARE → **barrera MOV exclusiva** → cuenta → cobro canónico/REC/asiento → MOV/subledger |
| Débito automático | ejecución SKIP LOCKED/mandato → mismo lockForPayment anterior → cobro canónico → intento/auditoría |
| Devengo sin acreditación | período SHARE → cuenta SKIP LOCKED → devengo/hecho/asiento; no MOV ni Caja |
| Acreditación regular o anticipada | período SHARE → MOV compartido/reserva → cuenta → devengo/acreditación/asiento/movimiento; nunca CJ/EG |
| Reverso de interés | período SHARE → MOV si hay fondos → cuenta → solicitud/posting/devengos → inversos/movimiento |
| Reverso de efectivo | solicitud → jornada/CJ o EG → inverso/período SHARE → MOV → cuenta → reserva |
| Anulación de pago desde cuenta | pago+préstamo → inverso/período SHARE → financiación original → MOV → cuenta |
| Solicitudes/reservas sin dinero | solicitud/préstamo si corresponde → cuenta → reserva; no toman después MOV, período ni otro préstamo |
| Vencimientos | solicitudes SKIP LOCKED → cuenta → reserva; no MOV, asientos ni préstamo posterior |
| Suspensión/cierre administrativo | cuenta → validación/estado/auditoría; no liquida interés dentro de esta transacción |
| Formato de numeración | barrera exclusiva del módulo; consulta historia, no bloquea cuentas/préstamos para contabilizar |

El cierre contable requiere exclusividad frente al período compartido y espera a
los escritores existentes; no es en sí un deadlock. MOV, CJ, EG y REC son módulos
separados; Caja se bloquea antes de CJ/EG y las transferencias/pagos desde cuenta
no registran efectivo. El número del asiento usa nextval (139), no un contador
transaccional de fila. Los hechos contables e idempotencias coordinan su origen,
no una fila común a todos los asientos. Las reservas consumidas se validan con
cuenta antes que hold; liberar una retención administrativa no toma después la
cuenta ni MOV. El mapa describe estos caminos, no promete ausencia absoluta de
40P01 frente a SQL externo, mantenimiento u operaciones fuera del alcance.

## Matriz determinista

`test/helpers/financial-lock-barrier.ts` envuelve únicamente el acceso SQL de los
servicios reales: pausa después de adquirir el recurso de la primera operación,
arranca la segunda y exige que adquiera su recurso o que `pg_blocking_pids`
confirme que espera al primer backend. Libera ambas y comprueba sus resultados.
No sustituye saldos, asientos ni bloqueos con mocks; conexiones y transacciones
reales, barreras con plazo de 15 s. Siempre restaura el repositorio en finally.

| Caso | Primera A / primera B | Verificación específica |
| --- | --- | --- |
| Retiro / transferencia | PASS / PASS | saldos exactos 6000/1000 |
| Transferencias A→B / B→A | PASS / PASS | saldo inicial conservado en ambas |
| Pago / retiro | PASS / PASS | un pago, saldo exacto y conciliación |
| Pago / transferencia | PASS / PASS | un pago, destino exacto y conciliación |
| Débito automático / retiro | PASS / PASS | una cuota y retiro, sin sobregiro |
| Débito automático / pago manual | PASS / PASS | una allocation; PAYMENT_INTENT_STALE si el automático ganó, NOTHING_DUE si ganó el manual |
| Acreditación / retiro | PASS / PASS | mes devengado real antes de la barrera; un crédito y saldo exacto |
| Acreditación / transferencia | PASS / PASS | crédito sin Caja, destino y conciliación exactos |
| Acreditación / pago desde cuenta | PASS / PASS | un pago, crédito y conciliación exactos |
| Reverso / transferencia | PASS / PASS | posting REVERSED, compensación y destino exactos |

Las pruebas de acreditación preparan el mes con `accrueSegment` real y sus guardas
activas, para probar CREDIT en ambos órdenes y no confundir una omisión legítima
SKIP LOCKED durante un devengo anterior con la acreditación. Después ejecutan el
worker real y comprueban saldo/reconciliación. Las suites existentes conservan
además rollback parcial, replays, holds, comprobantes únicos, RLS/runtime y los
préstamos sin cuentas. No se relajaron aserciones ni se deshabilitaron pruebas.

Ejecución focal serial: **54 PASS / 0 FAIL / 0 SKIP**, 20 casos nuevos en ambos
sentidos. Primer intento de ejecutar ambos archivos en paralelo: todos los casos
monetarios PASS, pero cleanup DDL de la suite 173 falló con 55P03 al coincidir con
la otra suite. Repetición serial conforme al runner canónico: PASS. Hubo también
un fallo inicial del harness por cargar configuración antes del simulador y una
barrera que esperaba CREDIT cuando el worker omitía un devengo ocupado; corregidos
en las pruebas, sin cambiar los servicios para esconder esos resultados.

## Recertificación y evidencia local

Registros privados sin credenciales en `/tmp/algocredito-3a01` (carpeta 0700).
No se publicaron ni se añadieron a un paquete. Comandos canónicos en
[TESTING](../../../docs/TESTING.md#corrección-3a-01-bloqueos-financieros-2026-10-23).

| Validación | PASS | FAIL | SKIP / NOT RUN | Evidencia |
| --- | --- | --- | --- | --- |
| RED anterior al cambio | 40P01 reproducido, aserción de éxito falla | esperado: caso+raíz | 0 | red-real.log |
| PostgreSQL focal (171+173, serial) | 54 | 0 | 0 | green-matrix-serial.log |
| PostgreSQL completo, P0-1…P0-4 / Financial E2E incluidos | 1358 | 0 | 0 | postgres-complete-final.log |
| Backend completo | 1086 | 0 | 214: 213 raíces PG ejecutadas aparte y 1 Mobile sin código Dart en esta copia | backend-final.log |
| Backend tipos/build y arquitectura | PASS; arquitectura 5 | 0 | 0 | backend-build-final.log, backend-architecture-final.log |
| Frontend verify:full | 1472; tipos app/spec, contratos, arquitectura y build PASS | 0 | 0 | frontend-verify-full.log |
| Cuentas Chromium / WebKit | 3 / 1 | 0 | 0 | accounts-chromium.log, accounts-webkit.log |
| Préstamos Chromium / WebKit | 36 / 36 | 0 | 0 | loans-chromium.log, loans-webkit.log |
| Integral Cuentas+Préstamos+intereses Chromium / WebKit | 2 / 1 | 0 | 0 | integration-chromium.log, integration-webkit.log |
| Upgrade oficial 172→173, preflight/verify, guardas worker y runtime | PASS | 0 | 0 | upgrade172-173.log |
| Compatibilidad baselines 140–172→173 | 33 rutas; negativos y repetición PASS | 0 | 0 | compatibility.log, compatibility-results.json |
| Matriz de migraciones, instalación limpia y restauración temporal | PASS | 0 | 0 | migration-matrix.log |
| Contratos despliegue | PASS | 0 | 0 | deployment-contract.log |
| git diff --check e inventario (conteos/rutas únicas) | PASS | 0 | 0 | comprobación final local |
| Render Nginx | 0 | 0 | SKIP: Jinja2 ausente, también en el entorno temporal canónico anterior; no cambios Nginx | nginx-render*.log |
| Persistente / producción: migración, operaciones monetarias, readiness del backend persistente | 0 | 0 | NOT RUN, fuera de autorización | persistent-readonly.json confirma solo lectura 172 |

El fallo antiguo de employee-form-dialog no se reprodujo: verify:full 1472 PASS.
No se modificó Empleados. Warnings no bloqueantes: budget SCSS de Suscripciones
preexistente y aviso pg sobre consultas concurrentes de fixtures antiguos;
55P03 de alertas en la prueba de fallo/bloqueo deliberado del worker automático.
No se ampliaron límites ni se silenciaron errores para lograr PASS.

### Integridad de 173

Ningún SQL, baseline, catálogo ni evidencia publicada fue editado. Se verificó
SHA-256 del baseline v173 contra su manifest y registro de fingerprints:
`1d3ef422dfb82725cc16fff7553a0bed41e20bbb5cfccd68a865d8111fd6230d`.

| Archivo 173 | SHA-256 observado |
| --- | --- |
| preflight | d540a9c2b3ccaaa32369d4cddd8fb00a237c642e354455955948e6f5c61a47f4 |
| upgrade | ce6cfd19ba9b114bef2ef7893e97ecc244a433ad13e85092c274f7f8737599fa |
| verify | 20f78779584b9f671d6248e3fa2a857911918a9c5fe538dad4a0026ca237a822 |

El migrador oficial y las pruebas de compatibilidad comprueban el checksum del
upgrade y la igualdad de esquema/datos/privilegios. No hay nueva migración.

## Archivos y frontera protegida

Solo dos servicios protegidos cambian en esta corrección:

- `backend/src/modules/accounts/account-transfer.service.ts`: import y barrera en
  lockAccounts, compartida por transferencias y reversos; UUID queda intacto.
- `backend/src/modules/accounts/account-loan-payment.service.ts`: import y barrera
  en lockForPayment; conserva préstamo primero, período abierto y misma cuenta.

Archivos de pruebas modificados/agregado:

- `backend/test/postgres-customer-accounts-savings-interest.test.ts`.
- `backend/test/postgres-customer-accounts-autodebit.test.ts`.
- `backend/test/helpers/financial-lock-barrier.ts` (nuevo).

Documentación compartida actualizada:

- `docs/PROJECT_STATE.md`, `docs/TESTING.md`, `docs/INVARIANTS.md`.
- `docs/DECISIONS.md`, `docs/FINANCIAL_CORE_SCOPE.json`.
- `backend/docs/accounts/CUSTOMER_ACCOUNTS_CONCURRENCY_3A01.md` (nuevo).
- `backend/docs/accounts/CUSTOMER_ACCOUNTS_SAVINGS_INTEREST_PHASE_3A.md`.
- `deployment/reports/accounts-phase3a-savings-interest-2026-10-23.md`.

Contexto:
este contrato, PROJECT_STATE, TESTING, INVARIANTS, DECISIONS y FINANCIAL_CORE_SCOPE;
los contratos/informe 3A señalan qué conclusión histórica sustituye este cierre.
No cambia API, fórmulas, intereses, amortización, mora, allocations, importes,
contabilidad, reversos, claves idempotentes ni reservas. No hay retry genérico,
motor paralelo, renumeración ni modificación de datos históricos.

## Riesgos y límites

La coordinación exclusiva puede aumentar la espera por MOV dentro del mismo
tenant durante transferencias/pagos desde cuenta; no se midió capacidad productiva
ni un benchmark comparativo. No se promete ausencia de todos los deadlocks de
PostgreSQL fuera de estos flujos; un 40P01 nuevo exige conservar su grafo y probarlo,
no reintentar parcialmente ni desactivar guardas. Períodos cerrados y conflictos
de intención siguen rechazándose conforme a sus reglas.

Persistente 172 sin aplicar 173; su upgrade requiere autorización posterior. No
iniciar aquí el backend/worker persistente para fabricar readiness. Llave comercial
AlgoBack, autorización regulatoria real, contrato fiscal y validación productiva
siguen siendo dependencias separadas de 3A. No hubo cambios en producción,
Billing/AlgoBack, roles, conexiones, versión, ni commit/push/tag/deploy.

## Veredicto

**GO técnico local para 3A-01.** La inversión confirmada se eliminó con dos puntos
de coordinación; los veinte casos controlados y las regresiones financieras
completas pasan sin diferencias contables. La Fase 3A queda recertificada en el
entorno desechable 173. **NO READY FOR PRODUCTION**: persistente172 a la espera de
su autorización de upgrade y dependencias comerciales/regulatorias/fiscales y
validación productiva todavía separadas. El SKIP de render Nginx no certifica su
configuración en producción; no hubo cambios Nginx en este alcance.

Siguiente paso: el propietario podrá autorizar por separado el upgrade local 172→173.
No aplicar automáticamente la migración ni iniciar escritores sobre la persistente.
