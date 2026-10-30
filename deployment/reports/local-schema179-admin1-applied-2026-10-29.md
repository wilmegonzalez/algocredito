# PostgreSQL local178→179 + AlgoCrédito Admin1 — aplicado y verificado

Fecha local:29/10/2026 (America/Santo_Domingo). Autorización expresa del propietario
para la transición LOCAL a principal179 y base administrativa independiente Admin1.
PostgreSQL17.11, `localhost:5432`, producto1.4.7 sin cambio. Producción no tiene178 y
no se accedió a ella. Sin Billing/AlgoBack, reglas financieras, versión, red/VPN/firewall,
commit/push/tag/deploy. Ninguna contraseña, token ni clave se imprimió ni se registró.

## Resultado

**IMPLEMENTADO y PROBADO localmente.** Principal `algocredito`: 178→**179/179**, huecos0,
cero pendientes, migrador local oficial `database/migrate-local.sh` (preflight, upgrade,
verify y checksum). Admin `algocredito_admin`: **1/1** con `migrate-admin.sh` oficial
(manifiesto, preflight, DDL, verify, ledger y checksum propios). Checksums179
`b90e47502adf…` y178 `dd9d577df3fd…` coinciden con sus archivos; las178 filas previas
del ledger son idénticas (hash UTC de filas igual al respaldo; la entrada inicial1 ya
carecía de checksum y se conserva igual). Ningún SQL histórico editado ni recibo fabricado.

## Mantenimiento y preflight

API público (watcher `tsx` que ya fallaba por esperar179 sobre178) detenido; API Admin
no estaba en ejecución. pgAdmin mantenía dos sesiones: se cerró de forma ordenada antes
de continuar; el script de superusuario rehúsa avanzar con sesiones ajenas abiertas.
Las seis tablas administrativas de178 estaban **vacías** (0 administradores, sesiones,
solicitudes, eventos, auditoría o factores MFA): no había información administrativa
que trasladar ni clave MFA original que validar. El plan oficial
`prepare-admin-transition.mjs` (sin `--execute`) lo registró: origen y destino vacíos,
`financialDataTouched:false`. 179 retiró esas tablas vacías sin recibo, como prevé su
contrato. No se crearon administradores para sustituir a otros.

## Respaldo y restauración de ensayo

Un único paso de superusuario interactivo (contraseña tecleada, archivo temporal0600
borrado al salir) hizo, en este orden y con parada ante cualquier fallo:

1. Respaldo fuera del repositorio (`~/Library/Application Support/AlgoCredito/transition-179/
   backup-20261029T190734Z`, directorio0700, archivos0600): roles globales
   (`pg_dumpall --globals-only`), `pg_dump -Fc` de la principal, huella de285 tablas/
   secuencias, roles y ownership previos, cada archivo con SHA-256 comprobado y
   `pg_restore --list` válido. La base Admin no existía antes: nada que respaldar.
2. Restauración real en un clúster PostgreSQL desechable (otro puerto, socket privado):
   **285 huellas idénticas**, schema178. Clúster eliminado al terminar.

Recuperación: antes de179 bastaba conservar el origen. Después de179 solo una
restauración conjunta verificada de este respaldo, con escritores detenidos; sin DOWN
destructivo. Nunca apuntar el panel nuevo a un almacenamiento178.

## Roles, propietarios y privilegios

Claves generadas aleatoriamente, solo en `~/.pgpass` (0600); las URLs no llevan contraseña.
Ningún rol de aplicación es SUPERUSER, BYPASSRLS (salvo respaldo), CREATEDB, CREATEROLE
ni REPLICATION.

| Rol | Uso | Atributos |
| --- | --- | --- |
| `algocredito_migrator` | dueño/migrador principal (antes NOLOGIN) | LOGIN, sin elevación |
| `algocredito` | runtime público (sin cambio de clave ni `.env`) | LOGIN, dueño de0 objetos |
| `algocredito_admin_integration` | puente explícito del panel hacia principal | LOGIN, NOINHERIT |
| `algocredito_admin_owner` | dueño/migrador de `algocredito_admin` | LOGIN, NOINHERIT |
| `algocredito_admin_runtime` | runtime del panel | LOGIN, NOINHERIT |
| `algocredito_backup` | respaldo de solo lectura (exigido por la separación oficial) | LOGIN, BYPASSRLS, NOINHERIT |

Separación dueño/runtime con el SQL oficial `deployment/scripts/lib/role-separation.sql`
(en simulación y luego aplicado, con las mismas compuertas del envoltorio
`database-role-separation.sh`, que requiere bash4 no disponible en este equipo).
Resultado: base, esquema `public` y las1406 relaciones y400 funciones de aplicación
pertenecen a `algocredito_migrator` (36 funciones de extensiones siguen de `postgres`).
Sin membresías entre roles de aplicación. `algocredito_admin` creada con dueño
`algocredito_admin_owner`, plantilla0, UTF8, locale C.

Privilegios oficiales aplicados: `runtime-privileges.sql` (runtime público, tras179),
`admin-privileges.sql` (runtime del panel:10/10 tablas Admin) y
`admin-integration-privileges.sql` (puente: lectura de14 relaciones de suscripción,
trials, instituciones, recuperación y recibos/interlocks; escritura acotada a8; ninguna
tabla financiera). `database-connect-isolation.sql`: CONNECT de PUBLIC retirado en ambas
bases; TEMP solo a cada dueño.

## Aislamiento comprobado con conexiones reales

| Conexión | Resultado |
| --- | --- |
| runtime público → `algocredito` | PASS (dueño de0 objetos, sin TEMP, no ve ni escribe tablas del panel/recibos) |
| runtime público → `algocredito_admin` | rechazada: permission denied |
| runtime panel → `algocredito` | rechazada: permission denied |
| puente → `algocredito_admin` | rechazada: permission denied |
| dueño Admin → `algocredito` | rechazada: permission denied |

La base de mantenimiento `postgres` (y `algocredito_restore_anterior`, de `postgres`)
conservan el CONNECT de PUBLIC: quedan fuera del script oficial y no contienen datos
de aplicación. Pendiente opcional, no ejecutado.

## Integridad de datos

Huellas con el rol de respaldo (lee todas las empresas, sin TEMP), zona UTC, mismo
método que el respaldo. Tras179: 280 objetos; diferencias exclusivamente esperadas —
seis tablas administrativas vacías y sus dos secuencias retiradas, tres tablas nuevas
vacías de179 (`admin_integration_receipts`, `admin_security_interlocks`,
`admin_security_interlock_closures`) y una fila más del ledger. RLS251/251, FORCE RLS
251/251 y300 políticas idénticas a las del respaldo. Tras arrancar el backend:
**183 tablas financieras/comerciales (4.448 filas) idénticas**, incluidas Billing/AlgoBack,
préstamos, pagos, Caja, contabilidad, cuentas y operadora.

## Servicios

- API público (`npm run dev`, `127.0.0.1:3000`, `.env` sin cambios): readiness HTTP200,
  `schemaVersion`179/esperado179, database/schema/scanner ok. Señal operativa privada solo
  en el entorno del proceso: cuatro workers (alert-monitor, account-operations-expiry,
  account-autodebit, account-interest) sin fallos ni incidencias; conciliación sin fallos
  en la muestra (20/81 empresas en ese instante; no es certificación).
- API Admin (`npm run dev:admin`, `127.0.0.1:4310`, modo local, solo loopback):
  autocomprobaciones de arranque PASS (Admin schema1, puente179, roles sin elevación ni
  propiedad, runtime sin CONNECT a principal y puente sin CONNECT a Admin);
  `/admin-api/health` HTTP200; sin sesión 401 `ADMIN_AUTH_REQUIRED`; un Bearer público 401.
- Panel web `127.0.0.1:4320` (`ng serve`, proxy a4310).
- Entorno privado del panel actualizado fuera del repo (0600, copia previa conservada):
  runtime y puente nuevos; red privada futura 10.32.200.0/24 anotada, no activa.

## Pruebas

Todas en clústeres desechables (nunca la base persistente ni `backend/.env`), sin reducir
aserciones:

| Prueba | Resultado |
| --- | --- |
| Backend `npm run test:build` | 1117 PASS / 0 FAIL / 220 SKIP (raíces PG se ejecutan aparte) |
| `admin-panel-local.test.sh` (separación de bases) | 18/18 PASS |
| `upgrade-178-179-independent-admin.test.sh` (baseline e historia) | PASS / PASS |
| `upgrade-177-179-independent-admin.test.sh` | PASS |
| `admin-history-prefix-upgrades.test.sh` (prefijos153–178) | PASS |
| `ADMIN_UI_E2E=1` Chromium/WebKit (cinco proyectos) | 10/10 PASS |

El primer intento de `upgrade-178-179` dio FAIL por `rg: command not found` en el PATH
de bash3.2 (entorno, no transición); se repitió con el ripgrep de VS Code enlazado en un
PATH temporal y pasó. Los3 FAIL unitarios y5 FAIL E2E observados antes de esta tarea no se
reprodujeron. PostgreSQL completo y frontend `verify:full` no se repitieron: la transición
no modificó código del repositorio (último resultado en PROJECT_STATE).

## Pendientes y límites

- Alta del primer SUPERADMIN: **HECHA** por el propietario con la CLI local
  (`created_via=LOCAL_CLI`, ACTIVE, MFA inscrito; auditoría `ADMIN_BOOTSTRAP`). Login real
  con contraseña y TOTP: **PASS** (`ADMIN_LOGIN_PASSWORD_ACCEPTED` y `ADMIN_LOGIN` SUCCESS,
  sesión ACTIVE). Tras el login, 183 tablas financieras idénticas y readiness200 179/179.
  Recorrido manual de todos los módulos con datos reales: no verificado por mí; los
  módulos sí están cubiertos por el E2E.
- CONNECT de PUBLIC en `postgres`/`algocredito_restore_anterior`: fuera de alcance.
- Los scripts locales antiguos del rol178 (`admin-panel/create-panel-role.sh`,
  `grant-panel-role.sh`) quedan obsoletos: no usarlos con179.
- NO EJECUTADO: producción, VPN, firewall, red privada, SMTP real, nginx, Debian,
  commit/push/tag/deploy. Respaldo y evidencia se conservan.
