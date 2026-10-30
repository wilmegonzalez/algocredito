# Cuentas — emisor institucional y coherencia de fondos

> Corte histórico. La decisión posterior de una operadora única por tenant sustituye
> el bloqueo general y la propuesta multiinstitución de este documento. Condiciones,
> límites y evidencia actuales: [SINGLE_FINANCIAL_OPERATOR.md](SINGLE_FINANCIAL_OPERATOR.md).
> Las evidencias inferiores siguen describiendo exclusivamente su ejecución original.

Cierre local: 2026-10-25. Estado y versiones verificados en PROJECT_STATE.
**NO-GO de habilitación representada. Implementación financiera detenida por el límite
expreso del propietario; no es falta de autorización para editar un encabezado.**

Autorización recibida: modificar puntualmente el Financial Core para identificar al emisor
jurídico de operaciones/documentos de Cuentas y agregar atribución/metadatos mínimos, sin
cambiar titularidad, balances, asientos económicos ni obligaciones. La misma instrucción
exige detenerse si resulta indispensable rediseñar libros, trasladar obligaciones o modificar
sustancialmente Caja. Esta última condición se cumple con el modelo actual.

[Evidencia ejecutada y huellas de logs](../../../deployment/reports/accounts-issuer-coherence-2026-10-25.json).
No producción, Billing/AlgoBack, migraciones persistentes, nuevos permisos regulatorios,
préstamos históricos, versiones comerciales ni commit/push/tag/deploy.

## 1. Identidades realmente utilizadas

| Elemento | Fuente efectiva actual | Límite comprobado |
| --- | --- | --- |
| Suscriptor/facturación | `organizations` | No se sustituye ni se edita para habilitar cuentas. |
| Declaración institucional | `account_effective_institution_176` y snapshot de `account_type_declarations` | Representada solo con vínculo aprobado; aprobación no habilita ahorro. |
| Cuenta abierta | `customer_accounts` guarda tenant, producto/versión, sucursal, titular y estado | No fija declaración, vínculo ni snapshot de institución responsable. |
| Subledger | Movimiento inmutable por tenant/cuenta; enlaza hecho contable | Garantiza importe/origen/saldo, pero no acredita por sí solo qué persona jurídica debe el dinero. |
| Depósito/retiro y CJ/EG | Cuenta + jornada/caja/sucursal/moneda del tenant | Custodia y disponibilidad física no están separadas por institución jurídica. CJ/EG identifican la operación; no demuestran otra titularidad del efectivo. |
| Mayor/asientos | Roles por tenant/sucursal/moneda; partidas y hechos de origen | Un mismo rol/cuenta de Caja o pasivo puede reunir operaciones; no tiene contexto institucional independiente. |
| MOV | `company` copiada desde `organizations` al emitir | Reimpresión lee el snapshot original; no debe resolverse desde la institución actual. |
| EDC | `StatementSnapshot.company` desde `organizations`, plantilla y SHA del snapshot/PDF | Emitido inmutable; una emisión futura tampoco debe atribuir una cuenta antigua a una nueva representación. |
| Contratos de préstamo | Modelo y snapshots existentes de Préstamos | Sin cambios de acreedor, entidad, contrato o identidad histórica. |

Se revisaron los siete emisores MOV: depósito, retiro, transferencia, pago de préstamo,
intereses y las operaciones/reversos asociados; también emisión/reimpresión EDC. No se
cambió ninguno. No se deduce titularidad jurídica únicamente porque coincida tenant_id.

## 2. Evidencia técnica del bloqueo

El sondeo READ ONLY sobre baseline vigente restaurado en un clúster desechable utilizó
`issuer_runtime`: sin SUPERUSER/BYPASSRLS y propietario de **0 objetos**. Inspeccionó columnas,
FK, índices y RLS reales; no modificó schema ni registros.

- `customer_accounts` no tiene vínculo a `account_institution_links` o declaración
  responsable; su apertura (`accounts.service.ts`, inserción en `requestAccount`) solo
  registra tenant/producto/versión/tipo/moneda/sucursal/actor. El evento y la auditoría de
  apertura tampoco fijan la institución jurídica. Consultar la institución **actual** no
  identifica de forma inmutable al responsable de una cuenta anterior.
- En las tablas financieras inspeccionadas hay **0 FK explícitas** a vínculo/declaración
  institucional. Este dato por sí solo no prueba un defecto: se contrastó con los contratos
  y consultas de dominio siguientes; los snapshots documentales no se usan como autoridad
  para disponibilidad física, cierre o liquidación.
- `accounting.repository.ts:resolveRole` acepta tenant, branch, role y currency. El índice
  `accounting_role_one_active_120` usa tenant/sucursal/rol/moneda. La resolución del pasivo
  de depósitos y de Caja carece de parámetro institucional.
- `account-deposit.service.ts` resuelve `CASHIER_CASH_CONTROL` y
  `CUSTOMER_DEPOSITS_LIABILITY`, y registra debe Caja / haber pasivo con ese ámbito. El
  retiro invierte ese circuito. El origen sí se verifica, pero no una entidad jurídica.
- `cash-account-deposit.service.ts`, `cash-account-session.ts` y el circuito de retiros
  validan jornada, custodio, efectivo/denominaciones y límites. Bóveda es única por
  tenant/sucursal/moneda; ni su inventario, ni la disponibilidad de jornada, ni sus cierres
  separan fondos por beneficiario institucional.
- `account-loan-payment.service.ts:execute` llama al cobro canónico con
  `method='CUSTOMER_ACCOUNT'`. `accounting-ledger.service.ts` selecciona
  `LOAN_PAYMENT_ACCOUNT` y `CUSTOMER_DEPOSITS_LIABILITY`: disminuye pasivo de depósitos
  contra cartera/ingresos del préstamo dentro del mismo circuito. No registra una
  liquidación entre dos personas jurídicas. Un MOV con otra razón social no crea esa
  liquidación ni cambia legítimamente al acreedor del préstamo.
- `account-deposit-reconciliation.ts` concilia subledger y mayor por tenant/moneda y
  comprueba los enlaces e importes. Una diferencia cero **no certifica** atribución por
  institución; no hay dimensión jurídica para formular esa comparación.
- 176 no define vencimiento propio de la representación: sus estados son PENDING_REVIEW,
  APPROVED, REJECTED, WITHDRAWN y REVOKED. Las fechas de `account_type_declarations` son de
  la habilitación, no prueba de vigencia independiente de un poder. No se puede afirmar
  que exista ya una validación de representación vencida separada de esa declaración.

### Ejemplo del problema (conceptual, no operación ejecutada entre entidades)

Si un depósito perteneciera a la institución B y se utilizara para pagar un préstamo cuyo
acreedor histórico es A, el asiento interno actual disminuiría el pasivo y la cartera sin
un hecho que liquide B→A. Al imprimir B en MOV, las dos identidades no quedarían resueltas.
Algo similar ocurre al consumir inventario de Caja compartido: agregar un nombre al
comprobante no establece ni limita qué efectivo puede usar cada entidad.

No se afirma que ya haya ocurrido ese cruce: la API mantiene bloqueada la habilitación
representada. El caso demuestra por qué sería incorrecto quitar esa protección solo por
adaptar el encabezado. Tampoco se modifica un préstamo ni se crea un asiento ficticio.

## 3. Qué se cambió y qué permanece bloqueado

**Implementado y probado:**

1. El mensaje del bloqueo y su comentario ya no afirman que falte autorización para
   adaptar el emisor: explican que falta coherencia de fondos/documentos con Caja y
   Contabilidad. Misma condición y mismo código
   `ACCOUNT_INSTITUTION_DOCUMENT_ISSUER_PENDING`; no cambia una decisión financiera.
2. Avisos administrativos actualizados; el spec exige explicar Caja y Contabilidad y
   conserva la comprobación de que no se puede activar. Aprobación de representación,
   borradores, documentos, suspensión, MFA y auditoría siguen sus contratos.
3. Sondeo de schema de solo lectura y harness local desechable reproducible. Se reutilizan
   baseline, validación SHA, ACL y servicios/pruebas canónicas; no hay otro motor financiero.

**No implementado / NO-GO:**

- Nuevo emisor MOV/EDC y atribución financiera de institución representada.
- Cuenta vinculada históricamente a su institución y vigencia verificable del vínculo.
- Segregación de custodia/mayor y liquidación entre personas jurídicas.
- Retirada del bloqueo de habilitación. Borradores/suspensión continúan; aprobar no activa.

**Cambios exactos del Financial Core:** ningún cálculo, movimiento, asiento, saldo,
cuenta de control, custodia, numeración, emisor, snapshot o regla financiera se modifica.
En `account-enablement.service.ts` solo comentario y texto del error existente. No se
modifican los emisores protegidos, `accounts.service.ts`, Caja, Mayor ni Préstamos.
No se crea migración177 ni se edita176; crear un schema parcial no resolvería el bloqueo.

## 4. Propuesta concreta para una autorización delimitada posterior

Reutilizar los motores existentes. Antes de habilitar dinero de entidades distintas se
necesita aprobar estos contratos, sin atribuir retroactivamente fondos ni alterar préstamos:

| Cambio necesario | Componentes a revisar | Control exigido |
| --- | --- | --- |
| Fijar institución por cuenta | Nueva migración; `accounts.service.ts` / repository y guardas de apertura/activación | Snapshot/vínculo/declaración/versión inmutables, tenant y fechas verificadas. Registros antiguos mantienen su atribución; lo ambiguo no se asigna al operador actual. |
| Vigencia de representación | Nueva migración y servicios de vínculo de176 | Fechas/documentación verificables y fallo cerrado cuando no pueda acreditarse vigencia; revocación no cambia historia. |
| Atribución en Mayor | `accounting.repository.ts`, motor de eventos/asientos, conciliación y cierres | Contexto institucional vinculante y validación por institución. No basta un campo descriptivo que no intervenga en los controles. Mismo motor, sin libro paralelo. |
| Custodia y disponibilidad | `cash-account-session.ts`, depósitos/retiros, jornadas, bóvedas, entregas/traspasos, cierres y sus guardas | Determinar quién posee los fondos de apertura y qué entidad puede consumir cada disponibilidad. Requiere decisiones de Caja más allá de metadatos. No convertir efectivo ajeno en propio por etiqueta. |
| Cruces entre entidades | Pagos/abonos desde cuentas, débitos automáticos y transferencias | No tratar el cruce como liquidación interna. Definir rechazo mientras no exista un circuito autorizado de liquidación; este circuito nuevo NO está autorizado ni implementado. Mantener préstamos sin cuentas. |
| Emisores nuevos | Siete emisores MOV, `account-statement.service.ts` y plantilla PDF | Resolver desde la institución fijada en la operación/cuenta; snapshot, vínculo y revisión histórica. CJ/EG/MOV/EDC coinciden con la atribución contable. Reimpresiones no leen la institución actual. |

La autorización adicional necesaria concierne a **atribución/segregación por institución en
Caja y Mayor, su disponibilidad/conciliación/cierres y la política de cruces entre entidades**.
No es autorización para cambiar intereses, amortización, importes, allocations, acreedores,
contratos o datos históricos. Si se decide no soportar coexistencia, hay que definir un
ámbito financiero exclusivo por institución antes de activar; tampoco puede imponerse
silenciosamente ni trasladar el saldo del tenant actual.

Pruebas mínimas de ese cambio futuro: dos instituciones con fondos en la misma infraestructura,
consumo de efectivo ajeno rechazado, pasivo y cierre conciliados por entidad, cambio/revocación/
vencimiento sin reinterpretar cuentas, reverso con emisor histórico, pago interinstitucional
rechazado o liquidado solo por contrato autorizado, RLS/sucursal y doble control, idempotencia,
concurrencia, MOV/EDC/CJ/EG y reimpresión de bytes históricos idénticos. Después P0-1 a P0-4,
PostgreSQL completo y E2E monetario representado. Ninguno se sustituye por comprobar un logo.

## 5. Validaciones ejecutadas y límites

| Ejecución | PASS | FAIL | SKIP |
| --- | ---: | ---: | ---: |
| PostgreSQL focal: institución176, depósitos, retiros, EDC, pagos desde cuenta, integración y Financial E2E | 146 | 0 | 0 |
| Backend focal: reglas/identidad/permisos, plataforma y arquitectura | 36 | 0 | 0 |
| Frontend verify:full, tipos/arquitectura y build | 1506 | 0 | 0 |
| Configuración Chromium (escritorio/tablet/móvil) | 9 | 0 | 0 |
| Configuración WebKit | 3 | 0 | 0 |

Compilación backend en /tmp, sintaxis Bash/Node y `git diff --check`: PASS. El sondeo
rechaza tres configuraciones antes de conectar: sin marca desechable, host externo y
nombre de base persistente. Una
aserción UI nueva dio inicialmente TS2531 por nullable; se corrigió el tipo sin reducir
la comprobación y la ejecución final completa pasó. No se declara RED financiero ni
GREEN del modo representado: ese modo no se implementó. Advertencias de build previas
(my-integrity y presupuesto SCSS de Suscripción) no se modifican.

La regresión demuestra empresa directa, vinculación pendiente/aprobada/rechazada/revocada,
aprobación independiente, reautenticación/documentos (MFA preservado, sin nueva recertificación
de dos factores), borrador representado, bloqueo del emisor,
aislamiento/RLS con runtime no propietario, aperturas y dinero en el circuito existente,
CJ/EG/MOV, EDC y PDF multipágina/reimpresión, atomicidad, idempotencia y conciliación.
La prueba176 contiene un INSERT sintético para verificar su guarda de declaración; no es
una vía de producción ni prueba de habilitación financiera por la API, que continúa bloqueada.

**NOT RUN / BLOCKED:** dinero y documentos con institución representada, vencimiento
independiente de representación, certificación jurídica por entidad; PostgreSQL/backend
completos nuevos (se ejecutaron los focales anteriores), nueva migración/upgrade/instalación/
restore y producción. No se atribuyen los1392 PASS históricos de176 como ejecución actual.

Persistente local verificado únicamente READ ONLY: `algocredito`, ::1:5432, schema175.
La API ya responde HTTP503 con aplicado175/esperado176 antes de cambiar los mensajes.
No se actualiza la base para corregir ese desfase sin autorización posterior. No se
inicia, detiene ni reconfigura deliberadamente API/workers; no se escribe dinero ni
se generan instituciones o declaraciones ficticias en esa base. .env y las huellas
capturadas de176/baseline/environment.ts/producto permanecen iguales. Producción no accedida.

### Reproducción

```bash
# Node24, PostgreSQL17 y Bash5 existentes en PATH; no instalaciones nuevas.
ISSUER_EVIDENCE_DIR=/tmp/algocredito-issuer-review \
  bash deployment/tests/accounts-issuer-coherence-local.test.sh
npm --prefix frontend run verify:full
bash deployment/tests/accounts-configuration-ui-local.test.sh
UI_E2E_BROWSER=webkit bash deployment/tests/accounts-configuration-ui-local.test.sh
git diff --check
```

El harness crea y elimina su clúster loopback, comprueba SHA del baseline, configura
roles exclusivos y ejecuta pruebas canónicas sin .env. El sondeo no modifica registros;
su JSON no certifica por sí solo cumplimiento jurídico. `146 PASS` significa regresión
preservada, **no** habilitación representada completada. Evidencia privada temporal en
`/tmp/algocredito-issuer-20261025`; resumen verificable y hashes en el informe enlazado.
