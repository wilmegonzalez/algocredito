# Conciliación financiera y cierre de la fecha operativa (upgrade `067`)

Dos piezas que faltaban para operar de verdad. Ninguna corrige dinero por su
cuenta: **detectan, registran y bloquean**. Una cifra confirmada solo se
arregla con un reverso o un movimiento compensatorio, igual que en el resto
del sistema.

## Detector de inconsistencias

`detect_financial_inconsistencies_067(tenant)` compara lo que cada módulo
afirma. Es de **solo lectura** y compara siempre en `numeric`, nunca en punto
flotante.

| Hallazgo | Severidad | Qué compara |
| --- | --- | --- |
| `PAYMENT_WITHOUT_ALLOCATION` | CRITICAL | Pago confirmado del que no se sabe a qué se aplicó |
| `ALLOCATION_SUM_MISMATCH` | CRITICAL | La distribución no suma el importe del pago |
| `ALLOCATION_BREAKDOWN_MISMATCH` | CRITICAL | Capital + interés + mora + cargos ≠ total de la línea |
| `PAYMENT_WITHOUT_RECEIPT` | WARNING | Pago confirmado sin recibo emitido |
| `RECEIPT_WITHOUT_CONFIRMED_PAYMENT` | WARNING | Recibo cuyo pago dejó de estar confirmado sin anulación |
| `SCHEDULE_TOTAL_MISMATCH` | CRITICAL | La amortización no suma el total a pagar |
| `INSTALLMENT_OVERPAID` | CRITICAL | Cuota cobrada por encima de su importe |
| `DISBURSED_WITHOUT_CONFIRMATION` | CRITICAL | Préstamo activo sin desembolso confirmado |

`ALLOCATION_BREAKDOWN_MISMATCH` es defensa en profundidad: la restricción
`payment_allocations_component_total` ya lo impide en la tabla. El detector lo
mantiene por si esa restricción llegara a retirarse.

### Hallazgos

```text
GET  /api/reconciliation/findings          listado y resumen
POST /api/reconciliation/detect            ejecuta el detector
POST /api/reconciliation/findings/:id/review   cambia el estado de revisión
```

Cada hallazgo se identifica por su **causa** (`fingerprint`), no por el
momento de la detección: volver a pasar el detector actualiza la fila
existente en vez de acumular copias del mismo problema.

Un hallazgo **no se borra nunca** (`financial_finding_no_delete_067`): es la
prueba de que algo se detectó. Solo cambia su estado de revisión, y cerrarlo
exige explicar por qué (mínimo 5 caracteres). Marcarlo `RESOLVED` exige además
la referencia del reverso o movimiento compensatorio que lo corrigió: sin ella
no se puede afirmar que quedó resuelto.

El listado respeta el alcance de sucursales del usuario: quien solo ve una
sucursal no descubre hallazgos de otra.

## Cierre de la fecha operativa

```text
GET  /api/operational-day            actividad del día y qué impide cerrarlo
GET  /api/operational-day/history    últimos cierres
POST /api/operational-day/close      cierra la fecha
POST /api/operational-day/reopen     la reabre (permiso propio + motivo)
```

**No exige usar Caja.** Una empresa que solo registra pagos manuales ve sus
bloqueos de Caja en cero y cierra con normalidad.

Bloqueos que se reportan antes de cerrar, cada uno con su mensaje y su
cantidad:

- `OPEN_CASH_SESSIONS` — jornadas de cajero abiertas.
- `PENDING_CASH_REVIEW` — cuadres esperando al oficial.
- `UNRESOLVED_DIFFERENCES` — diferencias de caja sin resolver.
- `CRITICAL_FINDINGS` — inconsistencias financieras críticas sin revisar.

Cerrar con bloqueos es posible, pero exige `acknowledgePending: true`: es una
decisión consciente, no un descuido, y queda en la auditoría.

### Retroactividad

Cerrada una fecha, `payments` y `loan_disbursements` **rechazan en la propia
base** cualquier fila nueva con esa fecha operativa
(`reject_closed_operational_day_067`). Un camino que no pase por el backend
tampoco puede fechar en un día ya reportado. Lo ya registrado no se toca.

Reabrir exige permiso propio (`operational-day.reopen`), un motivo de al menos
10 caracteres y queda auditado. La foto del día se conserva aunque se reabra.

## Diagnóstico de datos existentes

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_diagnose_data_integrity.sql
```

**Solo lectura.** No corrige, no inventa valores y no toca información
histórica. Devuelve una fila por problema, con la empresa, el registro y qué
hay que hacer:

`USER_WITHOUT_BRANCH`, `USER_WITHOUT_PRIMARY_BRANCH`,
`USER_ON_INACTIVE_BRANCH`, `OPERATIONAL_TYPE_MISMATCH`, `CASHIER_AND_OFFICER`,
`CASHIER_WITHOUT_SEQUENCE`, `STALE_OPEN_CASH_SESSION`,
`REDUNDANT_CASH_REGISTER`, `PAYMENT_WITHOUT_ALLOCATION`,
`RECEIPT_WITHOUT_PAYMENT`, más todo lo que ve el detector financiero.

La columna `auto_fixable` marca lo que una migración podría resolver **sin
ambigüedad** — un usuario con una sola sucursal y sin principal, un cajero sin
secuencias que aún no emitió ningún número. Todo lo demás exige una decisión
humana y se lista para que alguien la revise, nunca para rellenarla a ciegas.

## Permisos

| Permiso | Para qué |
| --- | --- |
| `reconciliation.view` | Consultar hallazgos y el estado del día |
| `reconciliation.run` | Ejecutar la detección |
| `reconciliation.review` | Revisar y resolver hallazgos |
| `operational-day.close` | Cerrar la fecha operativa |
| `operational-day.reopen` | Reabrir una fecha cerrada |

## Instalación

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_067_financial_reconciliation.sql
```

`EXPECTED_SCHEMA_VERSION` pasa a `67`.

---

# Centro operativo, trabajos y alertas (upgrade `068`)

## Centro de tareas pendientes

```text
GET /api/operations/pending-work
```

Frontend: **Centro operativo** (`/operaciones`).

Devuelve solo lo que el usuario puede ver: cada grupo se descarta si no tiene
su permiso, y los de Caja desaparecen cuando la empresa no usa el módulo. Una
empresa que solo registra pagos manuales nunca ve tareas de cuadre.

Todo se cuenta **en una sola consulta** — contar grupo por grupo era
exactamente el patrón N+1 que había que evitar. El alcance por sucursal se
aplica dentro: quien no ve todas las sucursales no descubre trabajo de una
ajena.

Grupos: clientes por aprobar, préstamos por aprobar, préstamos esperando
documentos, préstamos listos para desembolsar, cuotas vencidas, cuotas de la
semana, promesas incumplidas, promesas próximas, jornada propia abierta,
cuadres por revisar, diferencias sin resolver, inconsistencias críticas,
trabajos fallidos, usuarios sin sucursal y alertas críticas.

Cada tarea lleva a su registro: la ruta la decide el backend.

## Trabajos en segundo plano

```text
GET  /api/operations/jobs
POST /api/operations/jobs/:jobId/cancel
```

Cola sobre PostgreSQL, sin Redis ni broker externo: `FOR UPDATE SKIP LOCKED`
basta para que varios workers tomen trabajos distintos sin pisarse, y evita
añadir una pieza más que administrar.

- `claim_background_job_068(empresa, tipos[])` toma el siguiente disponible
  **de una empresa**. La empresa es un parámetro explícito porque la RLS de
  `background_jobs` es forzada y no la evita ni el propietario de la tabla: el
  worker recorre las empresas activas fijando el contexto de cada una, igual
  que el resto de workers del sistema. Así no hace falta ninguna puerta
  trasera que salte el aislamiento.
- `finish_background_job_068(...)` lo cierra. Si falló y le quedan intentos,
  vuelve a la cola con **espera creciente** (1, 2, 4… minutos) en vez de
  reintentar en bucle contra un servicio caído.
- La clave de idempotencia impide que pulsar dos veces "exportar" genere dos
  exportaciones: la segunda llamada devuelve el trabajo que ya existía.
- `last_error` guarda el error **sanitizado**: nunca SQL ni rutas internas.

## Alertas operativas

```text
GET  /api/operations/alerts
POST /api/operations/alerts/:alertId/decision
```

Una alerta se identifica por su causa (`fingerprint`), no por el instante: un
problema que sigue ahí actualiza su fila y sube el contador en vez de generar
cien alertas iguales. Si estaba resuelta y reaparece, vuelve a abrirse — una
alerta cerrada que regresa no debe pasar desapercibida.

Las alertas de plataforma (respaldos, antivirus, migraciones) llevan
`tenant_id` nulo: visibles para la administración sin romper el aislamiento.

# Matriz de acceso efectivo

```text
GET /api/users/:membershipId/access-matrix
```

Responde a "¿qué puede hacer esta persona y por qué?". **Solo explica**: no
permite actuar en su nombre, no emite sesiones ni tokens y no devuelve
secretos. Hay una prueba que falla si alguien introduce cualquiera de esas
cosas en el handler.

Separa las dos preguntas que suelen confundirse:

- **Quién se lo concede** — los roles que otorgan el permiso, todos, no solo
  el primero.
- **Qué se lo impide** — cuenta inactiva, sin sucursal, sin sucursal
  principal, MFA pendiente, cambio de contraseña pendiente, fuera de horario.

Un usuario puede tener el permiso por dos roles y aun así estar bloqueado por
su horario: la matriz lo dice con esas palabras.

`effectiveAccess` responde de un vistazo: `PUEDE_OPERAR` o `BLOQUEADO`.

## Worker y monitor

Ambos corren dentro del proceso de la API, como el resto de workers:

- **Worker de trabajos** (`startJobWorker`) — vacía la cola cada 30 segundos,
  con un tope por empresa para que una sola con mucho trabajo no deje a las
  demás esperando. El error que guarda está sanitizado: se le quitan rutas y
  palabras de SQL antes de escribirlo.
- **Monitor de alertas** (`startAlertMonitor`) — cada 15 minutos comprueba
  jornadas de caja olvidadas, inconsistencias críticas, trabajos fallidos,
  rachas de pagos rechazados, pagos sin recibo, antigüedad del respaldo,
  restauración nunca probada y migraciones pendientes.

Las comprobaciones de plataforma (respaldo, esquema) se registran con
`tenant_id` nulo: visibles para la administración sin romper el aislamiento.
