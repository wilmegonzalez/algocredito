# Upgrade PostgreSQL local175→176 — aplicado

Fecha local: 2026-10-25 (America/Santo_Domingo).
Autorización expresa para actualizar desarrollo sin respaldo; riesgo local aceptado.
No backup/restore, producción, datos sintéticos ni commit/push/tag/deploy.

- Destino confirmado READ ONLY: algocredito, ::1:5432, PostgreSQL17.11, usuario habitual
  algocredito;81 tenants. Producto1.4.7 y fuentes sin cambios de versión.
- Inicial175; solo176 pendiente. SQL/preflight/verify176 certificados y baseline SHA
  conservados; checksums anteriores sin discrepancias.
- Backend local npm/tsx watch identificado por PID/cwd, detenido antes de DDL junto a
  su proceso API y workers. Puerto3000 sin listener; ninguna otra sesión tenía bloqueos
  de escritura sobre objetos públicos. Sesiones pgAdmin de otro rol permanecieron:
  sus detalles de actividad no son visibles al usuario habitual, no se les atribuye
  inactividad absoluta ni se terminaron arbitrariamente.
- Ventana de mantenimiento efectiva. Preflight oficial READ ONLY global y81 contextos;
  `database/migrate-local.sh` oficial aplicó exclusivamente176 y ejecutó su verify.
  Exit0: versión176, huecos0. Sin forzar SQL ni editar manualmente schema_migrations.
- Verify oficial repetido READ ONLY global y81 contextos. Check oficial final:176,
  cero pendientes. Checksum registrado por el migrador y contrastado con el archivo:
  `7f0e41dcacd122f7a15ea66844b449b98beacc8ec04defb3ef77f59bacfc79e5`.
-20351 huellas de filas anteriores idénticas antes/después del upgrade. Roles,
  propietarios/ACL/RLS anteriores, ledger previo y SHA de .env idénticos. Nuevas tablas
  de vínculos/historia vacías y RLS/FORCE RLS activos; no representación ficticia.
- Sin cuentas/mandatos/intereses/retiros/depósitos pendientes; único background job
  ALGOBACK_PROVISIONING FAILED, no reclamable como PENDING. Reinicio del mismo modo
  de desarrollo (`npm run dev`), conexión existente y sin modificar .env. Observación
  operativa solo en entorno del proceso, archivo privado temporal.
- ReadinessHTTP200, aplicado/esperado176/176. Cuatro workers completaron ciclos sin
  fallos: alert-monitor, account-operations-expiry, account-autodebit y account-interest;
  su próxima pasada está programada. running:false entre ciclos significa reposo.
-11426 huellas financieras idénticas también tras reiniciar; sin operaciones monetarias
  inesperadas. La API/watch quedan operativos en127.0.0.1:3000. No se repiten regresiones
  monetarias ni se aplican nuevos cambios de reglas durante este upgrade.

**GO técnico local del upgrade.** Runtime conserva su ownership local anterior: no se
ha aplicado separación productiva de roles. La habilitación de institución representada
sigue bloqueada por coherencia jurídica-financiera; este upgrade no la resuelve ni
retira sus controles. Producción intacta y no accedida.

Evidencia privada temporal: /tmp/algocredito-local176-20261025 (before/preapply/after/final,
integrity, verification, preflight/migrate/verify/pending, readiness, workers y backend.log).
Los archivos contienen conteos/huellas, no volcados de filas ni credenciales. El respaldo
se omitió por autorización específica, no como recomendación para otros despliegues.
