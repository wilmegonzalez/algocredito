# PostgreSQL local 177→178 — aplicado y verificado

Fecha local: 29/10/2026 (America/Santo_Domingo). Autorización expresa del propietario («Aplicar 178 a la
local») tras observar el readiness HTTP 503 del backend local (aplicado 177 / esperado 178). Solo PostgreSQL
local persistente, con respaldo y backend/workers detenidos. No producción, Billing/AlgoBack, roles, .env,
versión de producto, commit/push/tag/deploy.

## Resultado

**GO técnico local del upgrade.** algocredito (localhost:5432), PostgreSQL 17.11, rol habitual algocredito
(NOSUPERUSER/NOBYPASSRLS), 81 empresas. Aplicado/esperado 178/178, cero pendientes y cero huecos. Solo 178 con
`database/migrate-local.sh` oficial; preflight 178 READ ONLY y verify 178 PASS. Checksum 178
`dd9d577df3fd24fad7cc43f0b6a7f64ace0528d281b0019f3979a35923bf713c`; 177 checksums del ledger coinciden con sus
archivos (la entrada inicial 1 seguía sin checksum; no se inventó). Producto 1.4.7 sin cambio.

## Procedimiento

1. Fuentes: 176 checksums previos PASS, solo 178 pendiente, cero trabajos externos pendientes.
2. Backend `npm run dev` (127.0.0.1:3000) detenido de forma ordenada.
3. Respaldo con un único snapshot exportado: esquema, datos globales, 81 porciones RLS, operational_alerts y
   almacenamiento privado; 275 tablas, 23.188 filas, 20.356 huellas, SHA256SUMS.
4. Restauración real en clúster loopback desechable: huellas idénticas, 1.053 FK sin violaciones; ensayo de 178
   con el migrador oficial sin cambios históricos. La primera comparación del ensayo marcó las dos secuencias
   nuevas de 178 (identidades de tablas nuevas); se ajustó el comprobador para comparar solo secuencias
   preexistentes, sin relajar filas ni huellas, y el ensayo pasó.
5. Antes de aplicar: sin bloqueos de escritura ajenos, preflight 178 y huellas/metadata idénticas al respaldo.
6. Después: 20.356 huellas y secuencias previas idénticas; roles, ACL, RLS/FORCE RLS, ledger ≤177 y SHA de
   .env iguales; tablas nuevas vacías.
7. Backend reiniciado en su modo habitual con la conexión existente y la señal operativa privada en el entorno
   del proceso: readiness HTTP 200, schema 178/178; los cuatro workers (alert-monitor,
   account-operations-expiry, account-autodebit, account-interest) con ciclos exitosos y sin fallos; 13.536
   huellas financieras/comerciales (incluidas Billing/AlgoBack y trabajos) idénticas tras el arranque.

## Límites

- No se creó el rol técnico del panel ni se ejecutó `admin-privileges.sql` en la base local (crear/cambiar
  roles no estaba autorizado). Mientras tanto el panel no puede conectarse a esta base con su rol propio.
- La base local conserva su ownership previo (runtime = dueño): aquí el rol habitual también puede leer las
  tablas del panel; la separación descrita en ADMIN_PANEL solo existe con roles separados.
- No hay administradores de plataforma creados en esta base (alta inicial pendiente por CLI).
- No se repitió la batería financiera sobre la base persistente; se verificaron migración e integridad reales.

Evidencia privada (fuera del repositorio):
`/Users/wilmegonzalez/Library/Application Support/AlgoCredito/local-upgrades/2026-10-29-177-178` — backup.json, restore-check.json, source-integrity.json, migration-result.json, final-check.json,
huellas antes/preapply/después/post-start, migration178.log, pending-after.log, readiness-final.json,
workers-final.json, backend.log y RESTORE.md.
