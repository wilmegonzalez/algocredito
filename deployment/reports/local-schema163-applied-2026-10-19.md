# Schema 163 aplicado a la base local — 2026-10-19

Autorización del propietario: «AUTORIZO actualizar PostgreSQL LOCAL PERSISTENTE
de schema 162 a 163», limitada a la base local de desarrollo. Producción no se
consultó ni se modificó.

## Destino verificado

- PostgreSQL 17.11 local (macOS), `::1:5432`, base `algocredito`, rol
  `algocredito` (conexión existente de `backend/.env`; no se crearon roles ni
  conexiones, no se leyeron contraseñas de terceros).
- Rol `algocredito`: NOSUPERUSER, NOBYPASSRLS, dueño de los objetos (decisión
  local vigente). El superusuario `postgres` existe pero no es accesible sin
  contraseña; no se usó.
- Estado previo: ledger máximo **162** (162 filas); última migración disponible
  en el repositorio al aplicar: 163. 80 empresas, 242 tablas (218 con FORCE RLS).

## Respaldo completo (sin BYPASSRLS)

`GRANT`/dueño no sustituye BYPASSRLS: el `pg_dump` directo falla por FORCE RLS.
Se obtuvo un respaldo lógico **completo** sin eludir RLS:

1. Un único snapshot exportado (`pg_export_snapshot`, REPEATABLE READ) compartido
   por todos los volcados y huellas: estado coherente aunque el API siguiera
   conectado.
2. Esquema completo (`pg_dump --schema-only`) y datos de las 24 tablas sin RLS
   (ledger incluido, con secuencias).
3. Datos de las 218 tablas con RLS volcados **por empresa** con
   `--enable-row-security` y `app.tenant_id` de cada una de las 80 empresas;
   `operational_alerts` (admite `tenant_id` NULL) por COPY una sola vez.
4. Cobertura demostrada: las 218 tablas RLS referencian `organizations`
   por `tenant_id` (directa o transitivamente por FK compuestas) y sus políticas
   de sucursal son permisivas sin contexto de sucursal; la unión de las 80
   porciones más la porción NULL contiene todas las filas.
5. Huellas por empresa y tabla (cantidad + MD5 ordenado de filas): 17 465
   huellas, 19 668 filas. `SHA256SUMS` sobre los 168 archivos.

Ubicación privada (0700; archivos 0600), fuera del repositorio:
`~/Library/Application Support/AlgoCredito/local-upgrades/2026-10-19-162-163/`.

## Restauración verificada

Clúster PostgreSQL 17.11 desechable (initdb propio, solo TCP loopback):
`SHA256SUMS` OK; esquema + datos globales + 80 porciones restaurados;
**huellas idénticas** (17 465/17 465, 19 668 filas); ledger idéntico; 853 FK
comprobadas con 0 violaciones. Verify 160–162 PASS sobre la copia. Ensayo en la
copia: preflight 163 PASS, upgrade PASS, verify 163 PASS, datos existentes
idénticos salvo `account_movement_types` (CASH_DEPOSIT → ENABLED) y el ledger.

## Aplicación

Mismo procedimiento local que 161/162 (SQL oficiales + rutina canónica de
sellado `record_checksum` de `migrate.sh`; el wrapper completo exige root/systemd
y su etapa de privilegios rechaza runtime = dueño, `RUNTIME_OWNERSHIP_CONFLICT`).
163 no declara ventana de mantenimiento. Antes de aplicar: huellas idénticas a
las del respaldo (sin escrituras desde el snapshot).

- Preflight 163 (solo lectura): PASS.
- Upgrade 163: PASS. Verify 163 (solo lectura): PASS. Verify 160/161: PASS.
  Verify 162 no se repite: describe su versión (CASH_DEPOSIT RESERVED, D-007).
- Sellado: checksum de 163 igual al archivo; checksums 150–163 iguales a sus
  archivos (141 sigue sin sellar, como está documentado).
- Ledger: máximo 163, 163 filas; cero migraciones pendientes respecto de los
  archivos disponibles en ese momento (163).

## Después

- Datos existentes: 0 diferencias en todas las tablas de las 80 empresas salvo
  `account_movement_types` (CASH_DEPOSIT ENABLED) y la fila 163 del ledger.
- `customer_account_deposits` y `customer_account_vouchers`: FORCE RLS, dueño
  `algocredito`, vacías.
- Backend local (código con `EXPECTED_SCHEMA_VERSION` 163 en ese momento):
  `/api/health/readiness` → `ready`, schema 163 / esperado 163.
- Rol `algocredito` sigue NOSUPERUSER/NOBYPASSRLS y dueño; no se cambiaron roles,
  propietarios, RLS ni `schema_migrations` a mano.

Posterior en el mismo día: el código de la fase 2C espera schema 164, así que el
backend local reporta `not-ready` (163/164) hasta que se autorice y aplique 164.
Sin commit, push, tag ni deploy.
