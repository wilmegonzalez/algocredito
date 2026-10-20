# Schema 162 aplicado a la base local — 2026-10-18

Autorización del propietario: «Autorizo aplicar la migración 162 a la base local».
Solo la base local de desarrollo; producción no se consultó ni se modificó.

## Destino

- PostgreSQL 17.11 local, `::1:5432`, base `algocredito`, rol `algocredito`
  (conexión existente de `backend/.env`; no se crearon roles ni conexiones).
- Estado previo: schema **161**, una sola versión sin sellar (141, conocida y
  documentada). Producción: NO VERIFICADA.

## Procedimiento

1. Respaldo **solo de esquema** (`pg_dump --schema-only`, SHA-256
   `6129116565056034c6f67d2542d509d8feb521555d3ffe5eb08e2b1c7d53dc90`) y del ledger `schema_migrations`, en el área temporal de la
   sesión. Un respaldo completo con este rol sigue siendo imposible por FORCE RLS
   (sin BYPASSRLS); no se afirma restauración completa.
2. Instantánea de datos: huella por empresa y tabla (80 empresas × 218 tablas
   con `tenant_id`), en una transacción revertida.
3. SQL oficiales de la 162, como en las versiones anteriores locales: preflight
   en modo solo lectura, upgrade y verify; después sellado del checksum con la
   rutina canónica. No se ejecutó el wrapper de despliegue completo (el paso de
   privilegios aborta localmente con `RUNTIME_OWNERSHIP_CONFLICT`, porque
   `algocredito` es dueño y runtime; decisión local vigente).
4. Migración en línea (162 solo añade objetos y guardas); el backend siguió
   ejecutándose.

## Resultado

- Preflight, upgrade y verify 162: PASS. Verify 160 y 161 repetidos: PASS.
- Ledger: máximo 162, 162 filas; solo 141 sin sellar. Checksums 159–162 iguales a
  los archivos.
- Datos existentes: **0 diferencias** en las 218 tablas de las 80 empresas. Las tres
  tablas nuevas están vacías; ningún tipo de movimiento habilitado (6 RESERVED).
- Backend local: `/api/health/readiness` → `ready`, schema 162 / esperado 162.
- Base local sin cuentas de clientes: funciones de saldo comprobadas en solo
  lectura (0 cuentas, 0 saldos distintos de cero).

## Límites

Los privilegios mínimos del runtime de la 162 (`runtime-privileges.sql`) no rigen
en esta base local porque el runtime es dueño; las guardas de inmutabilidad, fondos
y catálogo sí operan (son triggers). Sin commit, push, tag ni deploy.
