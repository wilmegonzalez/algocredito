# Actualización local 170→171 aplicada tras corregir el worker 2G (2026-10-22)

Autorización del propietario (2026-10-22): corregir el defecto de inicialización del
worker de débitos automáticos, eliminar exclusivamente la fila accidental del usuario
técnico `svc-autodebito-171` y aplicar 171 a la base local de desarrollo `algocredito`.
Sin respaldo (riesgo local aceptado), sin producción, Billing, AlgoBack, roles,
propietarios, conexiones, versión del producto, commit, push, tag ni deploy.
Sustituye la conclusión NO-GO de
[local-schema171-blocked-2026-10-21.md](local-schema171-blocked-2026-10-21.md), que
se conserva como evidencia del bloqueo.

| Dato | Valor |
|---|---|
| Producto | 1.4.5 (sin cambio) |
| HEAD | f12e869 (sin commit) |
| Destino | `algocredito`, `::1:5432`, usuario habitual, NODE_ENV=development |
| Schema anterior → posterior | **170 → 171** |
| Pendientes después | **0** |
| Checksum 171 sellado | `745a608d4968838a08616fbf3b8e75731d7d15823e2f0302a81a74530880300a` = archivo = catálogo publicado |
| Readiness | **HTTP 200**, `ready`, schema 171 / expected 171, database/schema/scanner `ok` |
| Producción | NOT VERIFIED |

## Causa raíz confirmada

`runAutoDebits()` llamaba a `ensureAutoDebitExecutor` (INSERT en `users` con
`ON CONFLICT DO NOTHING`) antes de comprobar nada. El backend local corre con
`tsx watch`, recargó el código 2G mientras la base seguía en 170 y el lazo
`account-autodebit` del worker de cuentas insertó el usuario técnico el
2026-10-21 18:50:41 (-04). El preflight 171 exige con razón que ese ID esté libre,
así que se detuvo. RED reproducido en base desechable: con el código anterior el
worker crea `svc-autodebito-171` sobre 170
(`actual: [{ is_active: false, username: 'svc-autodebito-171' }]`, esperado `[]`).

## Corrección (sin tocar 171 ni reglas financieras)

- `account-autodebit.rules.ts`: `AUTODEBIT_REQUIRED_SCHEMA_VERSION = 171`,
  `classifyAutoDebitSchema` (READY / INCOMPATIBLE / UNVERIFIED) y
  `autoDebitSchemaNotice` (aviso por cambio de estado y, si persiste, cada 6 h).
- `account-autodebit-runner.service.ts`: `autoDebitSchemaState()` lee el ledger
  oficial `schema_migrations` (fila 171 o `baseline_vN` con N ≥ 171, la misma
  cobertura que la verificación de arranque) y la estructura de 171 (tablas de
  mandatos/ejecuciones y `account_autodebit_executor_171()`). `runAutoDebits` la
  evalúa al inicio de **cada** pasada, antes de crear identidades, membresías,
  roles, mandatos o ejecuciones. Fuera de READY devuelve `skipped` sin escribir; un
  error de consulta distinto de base no disponible cuenta como UNVERIFIED. No
  depende de `EXPECTED_SCHEMA_VERSION`. Los demás lazos del worker (vencimientos de
  cuentas) y el resto del backend no cambian.

## Limpieza de la identidad accidental

Inspección de solo lectura (`BEGIN READ ONLY`): exactamente una fila (inactiva,
hash centinela, `created_at = updated_at`). Escaneo de todas las columnas uuid,
texto y JSON de las 257 tablas base de `public`, sin contexto y en cada una de las
80 empresas: las únicas apariciones son `users.id` y `users.username` de la propia
fila. Sin membresías, rol `SYSTEM_AUTODEBIT`, mandatos, pagos, movimientos ni
auditoría. `users` no tiene RLS ni triggers de borrado.

Antes de borrar se comprobó que el backend cargado contenía la guarda (proceso
reiniciado por `tsx watch` a las 04:36:06, misma marca que la última escritura del
runner). Borrado en una transacción SERIALIZABLE: `FOR UPDATE` de la fila con todos
sus atributos, `DELETE` de esa única fila (rowCount 1), sin CASCADE ni restricciones
deshabilitadas, y verificación de que las 42 tablas referenciantes conservan el
mismo número de filas en los 81 contextos (3,402 conteos idénticos). COMMIT a las
08:39:53Z. La fila no reapareció en 6,5 min de comprobaciones cada 20 s (más de un
ciclo de 5 min del worker), con la base aún en 170.

## Aplicación oficial

Mismo procedimiento que 170 (script privado, conexión de `backend/.env`):
destino y única pendiente 171 confirmados; SHA de upgrade/preflight/verify iguales
a los publicados; inventario, manifiesto, artefacto v171 y política activa iguales a
la evidencia publicada. Preflight oficial en las 80 empresas con
`default_transaction_read_only=on`: **PASS**. Upgrade con `ON_ERROR_STOP`,
`lock_timeout=10s`, `statement_timeout=120s`: **PASS**. Verify 171 de solo lectura:
**PASS**. Sellado con `record_checksum` copiado literalmente de `migrate.sh`: **PASS**.
Roles, propietarios existentes y `backend/.env` sin cambios. La migración no declara
ventana especial de mantenimiento. 171 no se había aplicado antes a ninguna base
persistente y sus archivos no se editaron.

## Backend y worker

Backend sin reinicio manual; readiness pasó de 503 (170/171) a 200 (171/171). En el
siguiente ciclo (08:51:07Z) el worker creó solo el ejecutor técnico inactivo
`svc-autodebito-171`. Ninguna empresa tiene configuración, así que no se crearon
membresías, rol de sistema, mandatos, ejecuciones, intentos ni pagos
(`AUTO_DEBIT` = 0 en las 80 empresas). No se ejecutaron débitos ni datos de prueba
en la base persistente. Los mensajes del proceso local no se leyeron (no corre en una
terminal accesible); la ausencia de errores del worker en 171 está probada en la base
desechable, no observada en este proceso.

## Pruebas

| Prueba | Resultado |
|---|---|
| `upgrade-170-171-customer-accounts-autodebit.test.sh` con la regresión nueva | PASS (RED sin guarda: crea el usuario técnico sobre 170) |
| Unitarias 2G (`account-autodebit.test.ts`) | 7/7 (2 nuevas) |
| Backend completo | 1069 PASS / 0 FAIL / 211 SKIP (raíces PG ejecutadas aparte + Dart) |
| Backend build, `tsc --noEmit`, arquitectura | PASS, PASS, 5/5 |
| PostgreSQL completo (`postgres-complete.test.sh`) | **1293/1293, 0 FAIL / 0 SKIP** |

Frontend y E2E no se ejecutaron: no hubo cambios de interfaz.

## Advertencias

- Mientras una base no tenga 171, el worker deja un aviso cada 6 h; no escribe.
- `RUNTIME_OWNERSHIP_CONFLICT` local sigue igual (runtime = dueño); no se tocaron roles.
- Sin respaldo previo por decisión del propietario.
- NO READY FOR PRODUCTION: llave comercial AlgoBack, autorización regulatoria real y
  validación productiva siguen pendientes.

Evidencia privada: `/tmp/algocredito-local171-fix-20261022/` (0700): inspección,
resultado del borrado, logs de preflight/upgrade/verify/checksum y `result.json`.
