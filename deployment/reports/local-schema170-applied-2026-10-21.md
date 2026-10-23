# PostgreSQL local — schema170 aplicado (2026-10-21)

Autorización expresa del propietario: upgrade exclusivo del PostgreSQL local de
desarrollo, sin respaldo/restauración, aceptando el riesgo sobre los datos locales.

| Comprobación | Resultado |
|---|---|
| Destino confirmado por SELECT | algocredito, ::1:5432, usuario habitual algocredito; NODE_ENV=development |
| Producto / HEAD |1.4.5 / f12e8698130d4cc478947adfbd4473e6c6ff111b; sin cambios|
| Esquema anterior → posterior |169 → 170|
| Única migración aplicada |algocredito_upgrade_170_customer_accounts_loan_payments.sql|
| Preflight oficial |PASS; contexto general y80 empresas, solo lectura con RLS activa|
| Mantenimiento |No hay declaración migration-window:maintenance en170; psql con lock_timeout10s, statement_timeout120s y ON_ERROR_STOP|
| Upgrade oficial |PASS, ejecutado tal como está; sin envolver ni alterar sus transacciones|
| Verify oficial |PASS, solo lectura|
| Checksum |Registrado mediante record_checksum canónico de migrate.sh y comprobado contra el archivo ejecutado|
| Pendientes |0 respecto de migraciones disponibles|
| Backend |Continúa respondiendo sin reinicio ni cambio de configuración|
| Readiness |HTTP200 dos consultas, ready, schema170/expected170, database/schema/scanner OK|

SHA-256 de170: `a9f730ee154f368c681522f20a4473c1bf2a4ad5c8a10c0fde80325aaab610dc`.

Procedimiento local vigente: conexión existente de backend/.env, SQL oficiales
con psql y función de sellado extraída sin cambios de migrate.sh. No se ejecutó
el wrapper Debian/root/systemd ni su fase de privilegios: no se afirma ejecución
de ese wrapper. No se insertaron filas manuales ni se forzó el ledger; el alta de
versión corresponde al propio upgrade y la huella a la rutina oficial.

Roles y propietarios de objetos existentes comprobados sin cambios; backend/.env
idéntico, sin cambiar conexiones. Sin respaldo ni restore por dispensa expresa.
Sin pagos monetarios de prueba ni nuevas funcionalidades. No se editaron SQL,
Financial Core, Billing, AlgoBack ni versiones. Producción no consultada ni tocada.
No commit, push, tag ni deploy. Las regresiones de Fase2F son evidencia previa,
no una nueva ejecución en esta actualización.

Evidencia restringida: /tmp/algocredito-local170-20261021/ (0700), preflight.log,
upgrade.log, verify.log, checksum.log, result.json, readiness.json y huellas de logs.
**GO técnico de actualización local**; no certifica producción ni habilita
licencias comerciales o autorizaciones regulatorias.
