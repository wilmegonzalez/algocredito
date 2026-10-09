# PAYMENT REGISTRATION PERMISSION REGRESSION FIX

Validación local aislada del 2026-10-08 UTC. No se accedió a producción, no
se repitió el cobro original y no se modificaron datos de la base del usuario.
Los cambios anteriores del working tree se preservaron.

## A. Incident

| Campo | Evidencia |
| --- | --- |
| Endpoint | POST `/api/payments` |
| HTTP | 500 |
| PostgreSQL | SQLSTATE `42501`, `permission denied for table accounting_periods` |
| Operación | INSERT de evento contable; trigger llama la función que bloquea el período |
| Correlation ID proporcionado | `7b2dab5f-f787-40bc-9fc1-810960b1d9c0` |

No se encontró un log local persistido que permita correlacionar ese incidente
con un pago específico. No se afirma una inspección histórica de sus filas.
El mismo error se reprodujo mediante HTTP y se demostró rollback completo en
la fixture aislada.

## B. Baseline

| Fuente | Estado detectado |
| --- | --- |
| Producto backend/frontend | 1.3.16 |
| Repositorio: baseline / EXPECTED_SCHEMA_VERSION / último upgrade | 147 / 147 / 147 |
| Base local de diagnóstico | 147 migraciones registradas; máximo 147 |
| Producción | Desconocido; sin conexión ni cambios |
| Backend local | `DATABASE_URL`: localhost:5432, base algocredito, rol algocredito; SSL deshabilitado en desarrollo |
| Identidad PostgreSQL | session_user = current_user = current_role = algocredito |
| Rol local | NOSUPERUSER, NOBYPASSRLS, NOCREATEDB, NOCREATEROLE |
| Ownership local | accounting_periods y accounting_period_for_date_124 pertenecen a algocredito |
| ACL efectivo local de accounting_periods | SELECT/INSERT/TRUNCATE/REFERENCES/TRIGGER sí; UPDATE/DELETE no. ACL propio revocado parcialmente; ownership sigue otorgando poder DDL |
| Migrador local | Existe algocredito_migrator; hereda algocredito; no es dueño de los objetos de aplicación |
| Conexión administrativa local | MIGRATION_DATABASE_URL no configurada en .env del backend; conexión peer al migrador rechazada; sudo sin interacción requiere contraseña |
| Working tree | Dirty de entrada, con cambios previos protegidos y PDFs; ningún commit creado |

El pool usa directamente DATABASE_URL, sin SET ROLE. Las transacciones fijan
tenant/sucursal mediante GUC locales y hacen rollback antes de liberar la
conexión. Las llamadas SECURITY DEFINER cambian current_user dentro de la
función al dueño, no la identidad de conexión del pool.

## C. Root Cause

`accounting.repository.upsertEvent` inserta en **accounting_events**, con
`ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`. No escribe períodos
directamente. Su trigger llega a `accounting_period_for_date_124(uuid,date)`.
La autoridad vigente de schema 136 contiene:

```sql
SELECT periodo.id, periodo.status, periodo.period_start, periodo.period_end
FROM accounting_periods periodo
WHERE periodo.tenant_id = p_tenant_id AND periodo.period_start = inicio
FOR SHARE OF periodo;
```

La sentencia exterior de upsertEvent mantiene sus parámetros (no se capturan
sus valores). Su INSERT exacto, previo al RETURNING del DTO existente, es:

```sql
INSERT INTO accounting_events (
  tenant_id, branch_id, operation_type, source_type, source_id, business_date,
  currency, amount, description, status, idempotency_key, control_role,
  reversal_of_event_id, created_by
) VALUES ($1,$2,$3,$4,$5,$6::date,$7,$8,$9,'PENDING',$10,$11,$12,$13)
ON CONFLICT (tenant_id, idempotency_key) DO NOTHING;
```

Si falta el período, lo inserta con ON CONFLICT DO NOTHING y vuelve a tomar
el mismo bloqueo compartido. No hace UPDATE de un período existente.

| SQL operation | Required privilege | Effective role local | Current privilege | Expected privilege |
| --- | --- | --- | --- | --- |
| SELECT … FOR SHARE | SELECT + UPDATE para el bloqueo de fila | Dueño SECURITY DEFINER = algocredito | SELECT sí; UPDATE no | SELECT/UPDATE en el dueño dedicado; runtime sin UPDATE |
| INSERT del período ausente | INSERT | Dueño SECURITY DEFINER | INSERT sí | INSERT en el dueño dedicado |
| INSERT accounting_events | INSERT; ejecución del trigger | Runtime algocredito | INSERT sí | INSERT runtime, con guards intactos |

La revocación de UPDATE/DELETE al runtime sobre accounting_periods ya existía
antes del hardening 147. El diff de ese hardening añade restricciones de
audit_logs y de funciones de auditoría, no una nueva revocación sobre períodos.
La configuración local viola la separación de roles del despliegue oficial:
revocar al runtime también revoca al dueño de la función. No hay evidencia
temporal suficiente para atribuir la ejecución que cambió el ACL a una tarea
concreta. Una reaplicación del SQL canónico en esa configuración reproduce la
deficiencia; no se atribuye la causa a la migración 147 por su proximidad.

REASSIGN OWNED conserva ACL revocados. La prueba también demostró que separar
ownership sin restaurar el privilegio legítimo del dueño seguía dando 42501.

## D. Existing-first

- **REUTILIZADO:** runtime-privileges.sql, migrador/runtime del instalador,
  migrate.sh, restore.sh, routers, servicios financieros, fixtures de Caja,
  baseline y runners existentes.
- **CORREGIDO:** reconciliación de privilegios del dueño del período y
  solicitud de denominaciones desde la UI.
- **NUEVO:** una prueba de regresión aislada HTTP/PostgreSQL y una spec de UX;
  no existía cobertura del POST con el runtime como dueño y ACL autorrevocado.
- No se creó motor, tabla, endpoint ni sistema de permisos paralelo.

## E. Minimal Fix

| Archivo | Cambio | Razón |
| --- | --- | --- |
| deployment/scripts/lib/runtime-privileges.sql | Preflight antes de GRANT/REVOKE: rechaza identidad/ownership/herencia del dueño por runtime | Evita autorrevocar derechos de SECURITY DEFINER o dar acceso administrativo al backend |
| Mismo archivo | SELECT/INSERT/UPDATE únicamente al dueño conjunto de accounting_periods y accounting_period_for_date_124 | Restablece el derecho de bloqueo que un ACL histórico puede haber retirado al dueño |
| frontend/src/app/features/payments/pages/payments.page.ts | Primero contexto de jornadas; denominaciones solo para CASH que requiere sesión física; descarta respuestas de contexto superado | Evita consultar Caja deshabilitada para un cobro directo, sin cambiar el contrato backend |
| backend/test/helpers/payment-runtime-permissions.ts | Routers/servicios/DB reales, rol no propietario tras reparación explícita en fixture | RED/GREEN, persistencia, seguridad y restore |
| deployment/tests/payment-runtime-permissions.test.sh | Cluster loopback desechable; baseline dinámico y checksum; cleanup | No toca credenciales ni bases existentes |
| frontend/src/app/features/payments/pages/payments-cash-context.spec.ts | Cuatro regresiones de contexto/denominaciones | Preserva CASH físico y TRANSFER |
| backend/docs/PAYMENT_REGISTRATION_PERMISSION_REGRESSION.md | Informe canónico de esta regresión | Evidencia, causa y bloqueo de ambiente sin duplicar auditorías financieras |
| docs/PROJECT_STATE.md, docs/TESTING.md, docs/INVARIANTS.md, docs/DECISIONS.md, database/README.md | Estado local, comando nuevo y separación de roles documentados | Contexto operativo veraz y contrato permanente de permisos |

No GRANT ALL, no UPDATE/DELETE de períodos para runtime, ninguna modificación
de SQL financiero ni migración nueva. Schema 147 → 147. El script no reasigna
ownership automáticamente ni incorpora un bypass. La función y sus guards
financieros permanecen byte idénticos al estado de entrada.

## F. Financial Integrity

Fixture: préstamo DOP200, desembolso TRANSFER real antes de reproducir el ACL
inválido; obligación pendiente y período válido. Después de separar roles y
reaplicar permisos canónicos:

| Hecho | Resultado ejecutado |
| --- | --- |
| TRANSFER100 | HTTP201; allocation100, recibo100, evento POSTED, auditoría y saldo100 |
| Retry misma key | HTTP200, mismo payment id; un solo pago/recibo/efecto |
| CASH50, jornada abierta, denominación real50 | HTTP201; expected50 = inventario físico50; recibo50; evento POSTED; saldo50 |
| Retry CASH | HTTP200; inventario y pago únicos |
| Efectivo operacional | Se reutiliza el vínculo payment.cash_session_id y los movimientos físicos existentes; no se fabrica otro cash movement |
| Accounting falla por 42501 | Loan balance, cuotas, pagos, allocations, recibos, movimientos, eventos, journals y audit quedan iguales al snapshot previo |
| Período cerrado por flujo canónico | CLOSED; POST posterior409 ACCOUNTING_PERIOD_CLOSED; snapshot financiero sin cambios |
| Restore sin owner/ACL | HTTP201 adicional TRANSFER25, replay200; tres pagos, suma175 = allocations175 = receipts175; saldo25; evento POSTED |
| Mayor de cada cobro | Débitos = créditos = importe del pago:100,50 y25; joins reales event→journal→lines, bajo runtime |

No se ejecutó ningún pago real del usuario. La evidencia de atomicidad es
ejecución aislada más la frontera transaccional existente; no una afirmación
de que se inspeccionaron filas del incidente original.

## G. Security

| Caso | Resultado |
| --- | --- |
| Runtime registra pago permitido | PASS: HTTP y persistencia reales |
| UPDATE accounting_periods | DENIED42501 |
| DELETE accounting_periods | DENIED42501 |
| Transición técnica interna de período | DENIED42501 |
| SET ROLE migrador desde runtime separado | DENIED42501 |
| TRUNCATE/REFERENCES/TRIGGER períodos en runtime separado | Privilegios efectivos false/false/false |
| UPDATE audit_logs | DENIED42501 |
| DELETE audit_logs | DENIED42501 |
| TRUNCATE audit_logs | DENIED42501 |
| Otro tenant: loan id ajeno | RLS no devuelve préstamo; HTTP404 |
| Cartera asignada sin asignación | HTTP404 |
| Sin payments.create | HTTP403 |
| Runtime hereda migrador | Reconciliación rechazada; se retira esa membresía solo en fixture |
| Runtime miembro NOINHERIT, con SET ROLE posible | RED con chequeo solo USAGE; GREEN con MEMBER, sin mutar ACL |
| Período CLOSED | HTTP409 canónico; no posting/pago parcial |
| NOBYPASSRLS, ownership, DDL y backup lectura | PASS accounting-role-access con baseline vigente |

RLS/FORCE RLS, scope de sucursal/cartera y autorización existentes no se
alteraron. Los tests financieros y de autorización completos permanecen
verdes. Las sesiones HTTP usan actor autenticado **sintético confiable** para
aislar permisos/transacciones; no certifican login, DPoP o navegador completo.
Las funciones SECURITY DEFINER mantienen cuerpo, search_path y controles;
restricciones de PUBLIC/EXECUTE y mantenimiento de auditoría se preservan.

## H. Cash Denominations 409

La reproducción HTTP independiente devolvió:

```json
{"code":"CASH_MODULE_DISABLED","message":"La empresa opera sin Caja. Registra el cobro desde Pagos."}
```

La genera requireCashModuleEnabled, antes del repositorio de denominaciones.
No consulta accounting_periods. Con Caja habilitada, el mismo endpoint devuelve
200 y el catálogo real DOP. El servicio de denominaciones no requiere jornada
y un catálogo vacío devuelve array vacío, no este409.

El formulario consultaba ese endpoint incondicionalmente para CASH, antes de
saber si el backend exigía sesión. Su error genérico hacía parecer averiado
un cobro directo permitido sin Caja. La UI ahora consume primero
`/cash/sessions/eligible` y conserva el backend como autoridad.

**Estado:** condición funcional409 preservada; defecto UX corregido y probado.
No se crearon denominaciones ni se habilitó Caja automáticamente. Falta el
cuerpo original del409 de la sesión del usuario para confirmar que era
exactamente CASH_MODULE_DISABLED; no se confunde la reproducción con ese log.

## I. RED → GREEN

- RED backend: POST500,42501 y contexto de función accounting_period_for_date_124;
  sin efectos parciales. El reconciliador antiguo aceptaba owner=runtime.
  Incluso reasignando ownership, el POST seguía500 por ACL conservado.
- GREEN: separación explícita en fixture + SQL canónico corregido; POST201,
  replay200, contabilidad POSTED, CASH físico coherente y negativos42501.
- RED frontend: dos de cuatro nuevas pruebas fallaban por llamada indebida a
  denominaciones y respuesta de contexto superado; dos rutas ya funcionaban.
- GREEN frontend: cuatro de cuatro; selección Payments completa34/34 y
  frontend global1182/1182.

## J. Deployment Compatibility

La misma autoridad se ejecuta después de migrate.sh y restore.sh. No hay GRANT
manual como solución permanente. Instalación oficial crea migrador dueño y
runtime separado. El nuevo preflight aborta antes de modificar ACL si detecta
la configuración inválida; no marca reconciliación exitosa.

PASS: accounting-role-access, instalación limpia, migrate-empty-database,
upgrade001→current, upgrade146→147, matriz de migraciones, restore-determinism,
restore-credentials, restore-extensions, backup-restore-runtime, deployment
contract, verify-readonly y update-rollback. Backup/restore oficial usa fixture
histórica145; la nueva prueba usa baseline **vigente147**, dump real y restore
sin owner/privileges, reaplica SQL e inicia otro proceso de aplicación runtime
para registrar/repetir un pago mediante HTTP. No certifica backup productivo.

En la base local afectada falta una conexión administrativa válida. El código
no puede convertir al runtime dueño en un rol seguro concediéndole UPDATE.
La intervención administrativa debe respaldar la base, inventariar ownership
y ACL, separar el dueño/migrador del runtime sin herencia inversa, restaurar
los derechos legítimos del dueño y ejecutar el reconciliador canónico. No
ejecutar REASSIGN OWNED a ciegas en un cluster compartido: alcanza objetos
compartidos y su alcance debe revisarse. No se rotan ni publican credenciales.

## K. Regression Tests

| Validación ejecutada | Resultado |
| --- | --- |
| Payment runtime regression | PASS10/10 (9 subcasos + raíz; incluye proceso HTTP tras restore) |
| Frontend Payments | PASS34/34, incluidos4 nuevos; solapa con global |
| PostgreSQL completo | PASS721/721, 0 FAIL, 0 SKIP |
| P0-1 | PASS:19 escenarios PG +2 unitarios de redondeo flat |
| P0-2 | PASS: suites Caja/Payments/recibos/concurrencia y submatriz P0-2 en runner completo |
| P0-3 | PASS: core/chart/journal/close/coverage/period-lock/reporting y P0-3 en runner completo |
| P0-4 / Financial E2E | PASS31/31 dentro del runner completo |
| Backend completo | **FAIL**:967 PASS,3 FAIL,175 SKIP |
| Skips backend |174 raíces PostgreSQL se ejecutaron en runner dedicado;1 inspección Dart sin proyecto móvil |
| Fallos backend |amortization.test PDF; payroll-export.test dos assertions de texto PDF; presentes al inicio, fuentes intactas durante esta tarea |
| Frontend completo |PASS1182/1182 |
| Accounting role access |PASS real; rg disponible; sin skip |
| Audit/retention/append-only |PASS dentro de PostgreSQL y upgrade146→147 |
| Authorization |PASS routers críticos Loans/Cash/Accounting/Collections y nueva matriz runtime |
| Migration integrity |PASS9/9 dentro del backend; matriz/upgrade/verify adicionales PASS |
| Typechecks |PASS backend, frontend app/spec y nueva prueba runtime |
| Inspección adicional backend con noUnusedLocals/noUnusedParameters |FAIL por flip, percentageOf y lower heredados; flags fuera del comando canónico backend, no se modificó core protegido para limpiarlos |
| Production builds |PASS backend/frontend |
| Shell syntax / git diff --check |PASS |

No se reetiquetan los totales históricos149/200 como conteos nuevos de una
selección independiente: todos sus componentes se ejecutaron en las suites
completas actuales. No sumar suites superpuestas. No se reprodujo fallo semanal
de mora ni EXPLAIN/RLS en esta ejecución. Los tres FAIL PDF impiden afirmar
PASS del backend global y no se corrigieron mediante cambios ajenos al alcance.

## L. Financial Core

**STATUS: PROTECTED. Financial semantics modified: NO.**

Comparación contra snapshot de entrada: los únicos fuentes existentes
modificados por esta tarea son runtime-privileges.sql y payments.page.ts.
Servicios financieros, contratos SQL, migraciones, baseline y suites P0
permanecen intactos. La corrección es configuración de seguridad y UX que
consume contexto backend; ningún cálculo ni estado financiero se redefine.

## M. Remaining Issues / Verdict

1. **P1 operacional local abierto:** separar/reconciliar ownership en la base
   del usuario requiere conexión administrativa; no está configurada ni fue
   aplicada esta reparación a esa base. No se afirma que su POST ya funciona.
2. Backend global conserva tres fallos PDF fuera de esta corrección.
3. Confirmar cuerpo del409 original; reproducción y corrección UX ya probadas.
4. Producción desconocida; antes de aplicar, comprobar identidad, ownership,
   ACL y schema efectivos. Ningún deploy realizado.

**BLOCKED POR ENTORNO PARA CIERRE OPERACIONAL LOCAL.**

Corrección de código/configuración y regresión aislada: PASS. No corresponde
declarar PAYMENT REGISTRATION PERMISSION REGRESSION CORRECTED en la base
afectada mientras siga el ownership inválido. No existe bloqueo por semántica
del Financial Core y no se solicita cambiarla.

## N. Excepción LOCAL DEVELOPMENT ONLY (2026-10-08)

Decisión del usuario: en su base personal de desarrollo (`localhost:5432`,
base `algocredito`) el rol `algocredito` sigue siendo a la vez runtime y dueño;
no se separan roles ni se ejecuta `REASSIGN OWNED`. **No aplica a producción ni
a instalaciones oficiales**, donde rige la separación migrador/runtime.

- Antes: `accounting_periods` ACL `{algocredito=arDxtm/algocredito}` (sin
  UPDATE); `accounting_period_for_date_124(uuid,date)` SECURITY DEFINER del
  mismo rol; reproducido el 42501 en su `FOR SHARE` dentro de una transacción
  revertida.
- SQL ejecutado (único cambio): `GRANT UPDATE ON TABLE public.accounting_periods
  TO algocredito;`
- Después: ACL `{algocredito=arwDxtm/algocredito}` (SELECT/INSERT/UPDATE sí,
  DELETE no). `audit_logs` sin cambios. Ningún período ni registro contable
  modificado: la función se validó en transacciones revertidas (bloquea el
  período abierto y crearía el del mes, revertido; sigue 1 período).
- Quién podría retirarlo: solo `deployment/scripts/lib/runtime-privileges.sql`
  (`REVOKE UPDATE, DELETE ON accounting_periods FROM <app_role>`), vía
  `migrate.sh` o `restore.sh`. En esta configuración su preflight aborta antes
  con `RUNTIME_OWNERSHIP_CONFLICT`, así que no llega a revocar. Las migraciones
  no lo tocan. Si en el futuro se aplica una versión del reconciliador sin ese
  preflight con `app_role=algocredito`, volverá el 42501: repetir este GRANT.
- Limitación conocida de la excepción: con un solo rol, el backend también
  puede UPDATE períodos y conserva los privilegios de dueño sobre `audit_logs`;
  la protección real es la de las instalaciones con roles separados.

