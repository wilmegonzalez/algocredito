# PostgreSQL local — schema169 aplicado (2026-10-21)

Autorización expresa del propietario: actualizar exclusivamente desarrollo local,
sin respaldo ni restauración, aceptando el riesgo. No producción ni cambio de
roles, propietarios, conexión, código financiero, Billing o AlgoBack.

- Destino confirmado: `algocredito`, `::1:5432`, usuario habitual `algocredito`
  de `backend/.env`. Producto1.4.5, HEADf12e8698130d4cc478947adfbd4473e6c6ff111b.
- Antes: schema168; única pendiente169. No se repitió ninguna otra migración.
- Preflight169 oficial: PASS, contexto general y las80 empresas con RLS activa,
  en solo lectura. No se desactivó RLS.
- Upgrade169 oficial: PASS, transacción definida por el archivo. Sin editar SQL.
- Verify169 oficial: PASS en solo lectura.
- Sellado: función `record_checksum` extraída sin cambios de `migrate.sh`;
  checksum registrado y comparado con SHA-256 del archivo ejecutado:
  `a595b4758bfb6a11900864a9d6e3a15f105c2d1852d652c7fcca4c59e99b9513`.
- Después: schema169, cero migraciones pendientes respecto de los archivos
  vigentes. Roles y propietarios de objetos existentes iguales; conexión intacta.
- `/api/health/readiness`: HTTP200 dos consultas; ready, versión1.4.5,
  schema169/expected169; database/schema/scanner OK. Backend sigue respondiendo,
  sin reiniciarlo ni cambiar configuración.
- Sin respaldo/restore por dispensa expresa. Sin operaciones financieras de
  prueba ni nuevas regresiones: esta tarea aplica el upgrade ya recertificado.
- Procedimiento local vigente: SQL oficiales con psql y sellado canónico; no se
  ejecutó el wrapper Debian/root/systemd ni su etapa de privilegios, que alteraría
  el alcance autorizado. No se declara ejecución de ese wrapper.

Evidencia restringida: `/tmp/algocredito-local169-20261021/`, logs preflight,
upgrade, verify y checksum, result.json y readiness.json. Sin credenciales en
este informe. No commit, push, tag ni deploy. **GO técnico de actualización local**;
no certifica producción ni habilita licencias/autorizaciones regulatorias.
