# Aplicación local 172 → 173 — 2026-10-23

**GO técnico local del upgrade.** Producto 1.4.5, HEAD
`f12e8698130d4cc478947adfbd4473e6c6ff111b`, sin cambio. Readiness HTTP200,
esquema aplicado/esperado173/173. No es certificación productiva.

## Autorización y destino

Autorización expresa del propietario para PostgreSQL local persistente, sin
respaldo/restauración (riesgo aceptado). Solo conexión existente de backend/.env:
base algocredito, localhost ::1:5432, PostgreSQL17.11, NODE_ENV development,
usuario algocredito. Identificación inicial en BEGIN READ ONLY. Única pendiente173.
Roles, propietarios existentes, conexión y .env comparados: intactos.

No había backend ni worker local escuchando en3000; solo pgAdmin sin transacción.
Ventana de escritores detenidos hasta verificar migración y datos. En80 empresas:
0 cuentas, 0 configuraciones/mandatos/ejecuciones/intentos automáticos y0 operaciones
de pago desde cuenta. Sin estructura/configuración de intereses antes de173.
No existía actividad monetaria programada que reanudar.

## Integridad y aplicación

Preflight/upgrade/verify conservan las huellas publicadas en el cierre3A-01.
Baseline SHA verificado; manifiesto, catálogo y evidencia v173 coinciden.
Guarda oficial: Compatibility PASS history172(applied172)→173.

Se reutilizó el procedimiento local documentado para172: psql ON_ERROR_STOP,
lock_timeout10s/statement_timeout120s; preflight oficial READ ONLY, sin tenant y
por las80 empresas, upgrade173 y verify oficial READ ONLY. Sellado mediante
`record_checksum` extraído literalmente de migrate.sh, comprobado en el ledger;
ninguna edición manual de schema_migrations. No se ejecutó el wrapper Debian que
reconfigura privilegios/roles: no corresponde a esta autorización local.
La173 no declara migration-window:maintenance; igualmente se mantuvo sin
escritores durante toda su aplicación. No se editó SQL ni se forzó un error.

- Preflight: PASS.
- Upgrade: PASS.
- Verify, incluidas guardas/RLS de173: PASS.
- Checksum: `ce6cfd19ba9b114bef2ef7893e97ecc244a433ad13e85092c274f7f8737599fa`.
- Checksum registrado y archivo: iguales.
- Pendientes:0; aplicado/esperado173/173.

## Backend y datos

Backend iniciado con npm run dev en el backend de este repositorio, sesión local
11466; API en127.0.0.1:3000. Readiness HTTP200 con version1.4.5 y173/173.
startAccountOperationsWorker inicializa expiraciones, automático e intereses;
interestSchemaState, autoDebitSchemaState y autoDebitAlertsSchemaState: READY.
Sin errores de esquema en la salida de arranque. No se invocaron operaciones
monetarias ni pasadas financieras sintéticas. La programación normal permanece
activa; futuras configuraciones legítimas podrán hacer que opere conforme a ellas.

Huellas por fila/conteos, por tenant, de21 tablas en80 empresas: idénticas antes,
después del upgrade y después del arranque. SHA-256 agregado:
`e80e7d16e73b0200bffa49e3a0fc68078732ad97b5b040645475986dd414d7b2`.
47 préstamos,136 cuotas,26 pagos,42 allocations,24 desembolsos,45 eventos contables,
37 asientos y82 líneas;0 movimientos de Caja y0 cuentas/movimientos/holds/depósitos/
retiros/transferencias de Cuentas. No se alteraron datos financieros preexistentes.

## Límites y evidencia

Sin respaldo por dispensa expresa. Permanece la configuración local anterior
runtime=propietario (no equivale a segregación de roles productiva); no se cambió
para este upgrade. RLS/FORCE RLS de las tablas173 verificado por verify, pero no
se afirma que RLS restrinja al propietario como a un runtime no propietario.
No producción, Financial Core, Billing/AlgoBack, versiones, commit/push/tag/deploy.

Evidencia privada: /tmp/algocredito-local173-20261023 (0700): inspección, huellas
antes/después/final, preflight/upgrade/verify/checksum, result.json y readiness.json.
