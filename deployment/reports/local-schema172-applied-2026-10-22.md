# Actualización local 171→172 (alertas de débitos automáticos, 2026-10-22)

Autorización del propietario (2026-10-22): «AUTORIZO actualizar exclusivamente la base
PostgreSQL local de desarrollo `algocredito` al esquema vigente, reportado como 172», sin
respaldo (riesgo local aceptado) y sin producción, Billing, AlgoBack, Financial Core, roles,
propietarios, conexiones/.env, reglas de débitos automáticos, versión del producto, commit,
push, tag ni deploy. La certificación de 172 en bases desechables está en el
[informe 2H §16](../../backend/docs/accounts/CUSTOMER_ACCOUNTS_INTEGRATION_VALIDATION_PHASE_2H.md#16-cierre-de-2h-03-alertas-operativas-de-débitos-automáticos-2026-10-22);
no se repitió porque archivos y contratos publicados no cambiaron.

| Dato | Valor |
|---|---|
| Producto | 1.4.5 (sin cambio) |
| HEAD | f12e869 (sin commit) |
| Destino | `algocredito`, `::1:5432`, usuario habitual, `NODE_ENV=development`, PostgreSQL 17.11 |
| Schema anterior → posterior | **171 → 172** |
| Pendientes antes / después | `algocredito_upgrade_172_customer_accounts_autodebit_alerts.sql` / **0** |
| Checksum 172 sellado | `2c2a8cad548a0e95c5ff437d87e544a05a7928bb6007adc7f515e5b77dcc081b` = archivo publicado |
| Readiness | 503 (171/172) antes; **HTTP 200**, `ready`, 172/172, database/schema/scanner `ok` después |
| Producción | No tocada; NOT VERIFIED |

## Identificación (solo lectura)

`BEGIN READ ONLY` con la conexión de `backend/.env`: base `algocredito`, servidor `::1:5432`,
schema 171, ledger continuo 1–171 sin fila de baseline, 171 sellado `745a608d…`. Única
pendiente 172. SHA de upgrade/preflight/verify 172 calculados; manifiesto, catálogo y evidencia
v172 con el mismo destino (schemaSha256 `d9cb3ae5…`). Guarda oficial
`baseline-compatibility.py guard --kind history --source 171 --applied 171`:
**Compatibility PASS: history 171 (applied 171) -> 172**.

## Seguridad del worker

Antes de migrar, en las 80 empresas (todas activas): 0 configuraciones de débito automático
(0 habilitadas), 0 mandatos (0 activos), 0 ejecuciones (0 abiertas o vencidas), 0 intentos,
0 pagos con origen `AUTO_DEBIT` y 0 operaciones de pago desde cuenta pendientes. Solo existía el
ejecutor técnico inactivo `svc-autodebito-171`. No había actividad monetaria programada.

Backend identificado: `npm run dev` (PID 33360) → `tsx watch src/server.ts` (33387) → node
(16766, escuchando en `127.0.0.1:3000`), cwd `algocredito/backend`, terminal ttys006 del
propietario. Se detuvo con SIGINT al grupo de procesos 33360 (equivale a Ctrl-C; cierre ordenado
de `server.ts`); terminó en menos de 1 s y liberó el puerto. Después solo quedaba una sesión
pgAdmin inactiva sin transacción. No se detuvo el frontend (`ng serve` en 4200) ni otros
procesos y no se cambió ninguna configuración financiera.

## Aplicación oficial

Mismo procedimiento que 171 (script privado): preflight 172 oficial con
`default_transaction_read_only=on`, sin contexto y en las 80 empresas: **PASS**. Upgrade con
`ON_ERROR_STOP`, `lock_timeout=10s`, `statement_timeout=120s`: **PASS**. Verify 172 de solo
lectura: **PASS**. Sellado con `record_checksum` copiado literalmente de `migrate.sh`: **PASS**;
el SHA del archivo no cambió entre preflight y sellado. `schema_migrations` no se editó a mano.
Roles, propietarios existentes y `backend/.env` comparados antes/después: sin cambios.

Comprobación posterior: `customer_account_autodebit_alerts` y `_alert_events` con RLS y FORCE
RLS; políticas `tenant_isolation` en ambas y `branch_scope_restriction_172` (RESTRICTIVE) en
alertas; UNIQUE (empresa, ejecución, tipo) y (empresa, alerta, versión); FK compuestas por
empresa; triggers guarda (INSERT/UPDATE/DELETE), evento (AFTER INSERT/UPDATE), historia inmutable
(UPDATE/DELETE), sin TRUNCATE en ambas; `customer_accounts_schema_contract_172()` presente;
`overdue_alert_minutes` NOT NULL por defecto 60. 0 alertas y 0 eventos.

Huella de datos (conteo y md5 por fila de 15 tablas financieras y de Cuentas/débitos en las
80 empresas): `5622d8ea9e150ed762b544b39ffb413b37d844e523d1185f595daf2ecc4111dd` antes del
upgrade, después del upgrade y después del reinicio (47 préstamos, 26 pagos, 42 allocations,
24 desembolsos, 37 asientos, 82 líneas).

## Backend, worker y monitor

Backend reiniciado con el mismo comando (`npm run dev` en `backend/`), ahora en la pestaña
«backend dev» del panel de terminal de esta sesión, porque la terminal original no es accesible
desde aquí. `AlgoCredito API lista`, readiness HTTP 200 (172/172). Estado leído con las funciones
del propio código: worker de débitos automáticos `READY` (171) y alertas `READY` (172). Lazos
`account-autodebit` (5 min) y `alert-monitor` (15 min, primera pasada inmediata) arrancados; sin
errores en la salida. Al no haber configuración ni ejecuciones, no se crearon alertas, avisos,
mandatos, ejecuciones ni pagos. No hubo cobros ni datos de prueba en la base persistente.

## Advertencias

- `RUNTIME_OWNERSHIP_CONFLICT` local sigue igual (runtime = dueño): los REVOKE canónicos de
  172 no limitan al dueño; protegen los triggers de la base (sin DELETE/TRUNCATE en alertas,
  historia inmutable). No se tocaron roles.
- La terminal ttys006 del propietario muestra `npm run dev` terminado; el backend corre en la
  pestaña del panel y se detiene con Ctrl-C allí.
- Sin respaldo previo por decisión del propietario.
- NO READY FOR PRODUCTION: llave comercial AlgoBack, autorización regulatoria real y
  validación productiva pendientes.

Evidencia privada: `/tmp/algocredito-local172-20261022/` (0700): inspección antes/después,
huellas, logs de preflight/upgrade/verify/checksum, estructura y `result.json`.
