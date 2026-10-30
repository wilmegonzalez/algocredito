# Preparación y ensayo del despliegue productivo — AlgoCrédito + AlgoCrédito Admin

> Corte previo. El [cierre mínimo MVP](mvp-production-closure-2026-10-29.md) sustituye
> los pendientes de SMTP/passkeys por funciones dependientes bloqueadas y TOTP obligatorio.
> La infraestructura productiva continúa sin verificar.

Fecha: 29/10/2026. Producto **1.4.7** (sin cambio de versión). Principal **179**, Admin **1**.
Autorización del propietario: preparar, empaquetar, ensayar y documentar.

**Sin acceso a producción ni despliegue.** No se modificaron:
- bases persistentes locales, VPN, red o firewall del host;
- Billing o AlgoBack, reglas financieras;
- versión; no hubo commit, push ni tag.

Ensayos solo en clústeres PostgreSQL desechables y contenedores Debian desechables.

Guía del operador (primer despliegue, actualizaciones, recuperación):
[deployment/admin/README.md](../admin/README.md).

## Clasificación: **NO-GO productivo** (preparación técnica local: GO)

La preparación está implementada y ensayada. No se declara GO productivo porque siguen sin
verificar controles críticos (lista abajo). Cada uno es un bloqueo, no una formalidad.

| Bloqueo | Estado |
|---|---|
| VPN | **No existe.** Sin ella no se aplica la red del panel (`apply-network` exige `--vpn-validated`). |
| Commit limpio | **Pendiente.** Los paquetes de producción salen de un commit limpio: `package-release.sh` rechaza el árbol actual y el paquete Admin ensayado es `gitDirty=true`, rechazado fuera de ensayo. Requiere autorización de commit. |
| Estado real de producción | **SIN VERIFICAR.** Schema exacto (¿177?), roles, ownership, extensiones y datos. El migrador lo detecta y rechaza rutas no soportadas, pero no se ha ejecutado contra producción. |
| Respaldo productivo real | **SIN VERIFICAR.** Recuperación ensayada con baseline y datos sintéticos, no con un respaldo de producción (no proporcionado). |
| Firewall real del host | **SIN VERIFICAR.** La tabla se validó en Debian real (contenedor) y solo añade descartes; falta comprobar la interacción con el conjunto de reglas real del servidor y su persistencia. |
| Nginx privado en el servidor | **No desplegado.** Validado con `nginx -t` de Debian 12/13; falta la IP privada real, el certificado y la convivencia con el vhost público instalado. |
| SMTP real de plataforma | **No configurado.** El instalador deja `PLATFORM_MAIL_MODE=disabled`; la recuperación por correo no envía. |
| WebAuthn/passkeys administrativos | **No implementados** (solo contraseña + TOTP). |
| Aprobación institucional real | **BLOQUEADA.** El panel no puede leer los documentos privados del API público (0700 de otro usuario); ver documentos devuelve 409. Falta decidir un mecanismo seguro. |
| systemd como PID 1, IPv6 real | **No probados.** Contenedores sin systemd en ejecución; `systemd-analyze verify` sí. |

## 1. Arquitectura preparada

Dos despliegues independientes sobre el mismo servidor y el mismo clúster PostgreSQL:
- el público existente: paquete, `install.sh`/`update.sh`/`rollback.sh`, `<slug>-api.service`
  y workers, vhost público;
- Admin nuevo: paquete propio, `admin-deploy.sh`, `/opt/<slug>-admin`, `<slug>-admin.service`
  en 127.0.0.1:4310, usuario `<slug>-admin`, base `algocredito_admin`, vhost privado y tabla
  nftables propia.

El Financial Core y la base financiera no se duplican. El panel usa el mismo `dist`
compilado y llega a la principal solo por el rol puente. Detalle en la guía §1.

## 2. Paquetes

- **Admin:** `algocredito-admin-1.4.7-admin-351069df48c5.tar.gz`. Contiene 5097 archivos y
  `ADMIN-RELEASE.json`, que declara:
  - Admin1 con sus checksums;
  - principal 179–179;
  - Node24 y PostgreSQL17;
  - `containsSecrets:false`, commit `6e6f063…` y `gitDirty:true`.

  Comprobaciones durante el empaquetado:
  - pruebas del backend: **1119 PASS / 0 FAIL / 220 SKIP**;
  - runtime sin dependencias `dev` del lock (44 excluidas), sin `.bin`, sin paquetes nativos
    ni enlaces;
  - búsqueda de secretos sin hallazgos;
  - schema Admin con checksums del manifiesto.

  **Reproducible:** dos builds independientes del mismo árbol dieron el mismo `.tar.gz` byte
  a byte (SHA-256 `93c7d6b9…25ba9a3`; también en una ronda anterior, `e1353553…`).
  Generado en el área temporal del ensayo, no en el repositorio.
- **Público:** se reutiliza `package-release.sh` sin cambios. **BLOQUEADO** hasta un commit
  limpio, porque se niega a empaquetar un árbol con cambios (por diseño).

## 3. Scripts (nuevos o actualizados, en `deployment/admin/`)

| Script | Estado |
|---|---|
| `scripts/package-admin.sh` | Nuevo |
| `scripts/admin-deploy.sh` | Nuevo; 18 órdenes, simulación por omisión |
| `scripts/lib/admin-common.sh` | Nuevo; identidad derivada del ancla pública |
| `scripts/admin-health.mjs` | Nuevo; sonda local que actúa como el proxy de confianza |
| `scripts/check-admin-network.py` | Nuevo; contratos del vhost y la tabla |
| `scripts/migrate-admin.sh` | Ajuste: `ADMIN_SQL_DIR` del paquete y `sha256sum` en Debian |
| `scripts/render-admin-network.py` | Ajuste: `--protect-port` |
| `scripts/apply-admin-network.sh` | Ajuste: respaldo persistente y `--revert` |

## 4. systemd

`systemd/algocredito-admin.service.j2` incluye:
- usuario y grupo propios, `WorkingDirectory` del release activo y entorno propio;
- `ExecStartPost` con salud HTTP real;
- `StartLimit` de 5 en 300 s, `Restart=on-failure`, `TimeoutStopSec`;
- `StateDirectory`;
- endurecimiento: `ProtectSystem=strict`, `NoNewPrivileges`, `ProtectProc`,
  `RestrictNamespaces` y `SystemCallArchitectures`, entre otros. `MemoryDenyWriteExecute` se
  excluye porque es incompatible con el JIT de Node;
- red solo loopback más las salidas explícitas (`--egress`, p. ej. el relé SMTP);
- `MemoryMax`, `TasksMax` y `LimitNOFILE`.

`systemd-analyze verify` PASS en Debian 12 y 13.

## 5. Nginx privado

`nginx/admin.conf.j2`:
- escucha solo en la IP privada indicada, sin `default_server`;
- `allow` por CIDR y `deny all` en el servidor, el API y el SPA;
- `X-Forwarded-For` anulado y `X-Real-IP` fijado por Nginx;
- proxy solo a 127.0.0.1:4310;
- TLS 1.2/1.3 sin tickets, HSTS y CSP.

Se usa `listen … ssl http2` para que funcione en Nginx 1.22 (Debian 12) y 1.26 (Debian 13);
`http2 on` no existía en 1.22. Validación: `validate-nginx-site.sh` con el `nginx.conf` real
de Debian.

## 6. Firewall (nftables, sin aplicar al host)

`firewall/nftables-admin.nft.j2` es una tabla propia `inet algocredito_admin`, sin
`flush ruleset` y con `policy accept`:
- 443 de la IP privada solo desde los CIDR;
- 4310 y 5432 solo por loopback, en IPv4 e IPv6.

`apply-admin-network.sh` guarda el vhost y la tabla anteriores y `revert-network` los
restaura.

## 7. PostgreSQL principal 179 / Admin 1

- **Principal:** solo `update.sh --maintenance-window` del público, con el migrador oficial
  y el catálogo de compatibilidad. Desde 177 aplica 178 y 179 en la misma ventana, sin
  arrancar ningún panel antiguo.
- **Admin:** `admin-deploy.sh` (`provision-db` y `migrate-db`):
  - roles `<slug>_admin_owner`, `_runtime` e `_integration`: LOGIN, NOINHERIT, sin elevación
    y con `CONNECTION LIMIT 20`;
  - base `algocredito_admin` (nombre que exige `001_preflight.sql`);
  - `migrate-admin.sh`, `admin-privileges.sql` y `admin-integration-privileges.sql` (con el
    migrador público);
  - `database-connect-isolation.sql` y CONNECT explícito al rol de respaldo público.

  Las contraseñas aleatorias van solo a `/etc/<slug>-admin` y nunca salen por pantalla. No
  se trasladan cuentas de desarrollo; el primer SUPERADMIN se crea con `bootstrap-admin`.

## 8. Respaldo y recuperación

`backup` genera:
- volcado `-Fc` de Admin validado con `pg_restore --list`;
- roles sin contraseñas;
- configuración crítica (0600);
- huellas por tabla;
- manifiesto con SHA-256, schemas y, si se indica, el respaldo público (`--principal-backup`).

`restore-rehearsal` comprueba el manifiesto, restaura en un clúster desechable, ejecuta
`001_verify.sql` y compara huellas.

La recuperación conjunta de ambas bases y la tabla de fallos (preflight, migración, backend,
readiness, autenticación, permisos, versiones) están en la guía §6. No se usa DOWN.

## 9. Ensayo local (`deployment/tests/admin-deploy-local.test.sh`): **29/29 PASS**

Se ejecutó con el paquete final real y un clúster PostgreSQL17 nuevo:
- superusuario solo por socket privado;
- roles de producción `algocredito_migrator`, `_app` y `_backup` con contraseñas SCRAM reales;
- el proceso `node` real del release como servicio.

| Grupo | Comprobado |
|---|---|
| Principal 177→179 | Migrador oficial en mantenimiento; huella de datos idéntica |
| Paquete | `.tar.gz` íntegro; alterado y `gitDirty` rechazados; preflight |
| Simulación y confirmación | Install sin `--apply` sin efectos (sin archivos, roles ni base); `--apply` sin `--confirm` → 64 |
| Instalación | Roles y base, schema1, privilegios, aislamiento, release, unidad, salud y habilitado; roles sin elevación; ninguna contraseña en la salida; `verify` 17 PASS |
| Conexiones reales | Runtime público ↛ Admin; puente ↛ Admin; runtime Admin ↛ principal; puente sin tablas financieras |
| Red del API | VPN 200; externa, loopback directo y `X-Forwarded-For` → 403 |
| Autenticación | Primer SUPERADMIN (un segundo alta se rechaza); login contraseña+TOTP; cookie `Secure`/`HttpOnly`; `/tenants` y `/platform/status` por el puente; mutación sin CSRF 403; logout |
| Respaldo | Backup y restauración ensayada (verify y huellas); respaldo alterado rechazado |
| Ciclo de releases | Update A→B; repetición NO_CHANGE; C que no arranca vuelve solo a B; rollback B→A y repetición |
| Fallos | Principal 177: Admin se niega; permisos indebidos detectados; entorno con `JWT_SECRET`: verify FAIL |
| Repeticiones | Migrador público repetido conserva puente y CONNECT; `migrate-db` y `provision-db` idempotentes |
| Integridad | Huella completa de la principal idéntica tras todo el despliegue Admin |
| API público | Mismo build: readiness 200 en 179 y sin `/admin-api` |

### Defectos reales encontrados y corregidos

Las rondas anteriores fallaron y se corrigió la causa, sin relajar comprobaciones:
1. **El panel no arrancaba en producción.** Heredaba la exigencia de facturación del API
   público. Corrección acotada en `environment.ts`, `server.ts` y `bootstrap-env.ts`, con
   prueba nueva `backend/test/admin-process-role.test.ts` (2 PASS).
2. **Correo `spool` prohibido en producción** (`/platform/status` 500). El instalador usa
   `disabled` sin SMTP y `verify` rechaza `spool`.
3. **La salud no distinguía qué proceso respondía.** Un proceso anterior que tardaba en
   salir validó un release roto. Ahora se comprueba la identidad del proceso.
4. **`previous` quedaba igual a `current`** tras la vuelta automática; se restaura.
5. Problemas de portabilidad:
   - URL de rol: Python 3.9 no admite barras invertidas en f-strings;
   - socket de restauración demasiado largo;
   - doble extracción del paquete;
   - comprobación de espacio sobre una ruta inexistente;
   - `migrate-admin.sh` usaba `shasum` (Debian: `sha256sum`).
6. **`http2 on` incompatible con Nginx 1.22** (Debian 12).

## 10. Seguridad y regresión

### Debian real (`deployment/tests/admin-network-debian.test.sh`)

Contenedores oficiales Debian 12.x (nginx 1.22) y 13.7 (nginx 1.26.3, nft 1.1.3,
systemd 257) en una red aislada 10.32.200.0/24. Resultado: **15/15 PASS en cada versión**.
- `admin-network-render.test.py` completo con `nginx -t` y `nft -c` reales;
- `validate-nginx-site.sh` y `nft -c`;
- cliente autorizado (.20 de /25): SPA y API por HTTPS 200;
- cliente no autorizado (.200): sin respuesta, incluso falsificando `X-Real-IP` o
  `X-Forwarded-For`;
- 4310 y 5432 cerrados para ambos aunque el proceso escuche en 0.0.0.0;
- `systemd-analyze verify`;
- `revert-network` retira la tabla.

### Resto de regresiones

| Suite | Resultado |
|---|---|
| Backend `test:build` | 1119 PASS / 0 FAIL / 220 SKIP (raíces PG ejecutadas aparte) |
| `admin-panel-local` | 18/18 |
| `admin-network-render` (macOS) | PASS; `nginx -t` / `nft -c` OMITIDAS en macOS, ejecutadas en Debian |
| `deployment-contract` | PASS |
| PostgreSQL completo (`postgres-complete`) | **1402 PASS / 0 FAIL / 1 SKIP** (la omitida es la suite Admin, que corre en su arnés); incluye P0 y Financial E2E |
| `update-rollback` del público, en contenedor Debian 13 con Node 24.22.1 oficial (SHA-256 comprobado) y bash 5 | **PASS** en los 13 bloques: paquete, lanzador, adopción, migraciones con respaldo, reintentos, rollback automático, status, retención y mantenimiento |
| `rebranding-contract`, `embedded-snippets`, `locale-and-stderr` | PASS |

Ejecuciones bloqueadas por el entorno, no por el cambio:
- `update-rollback` en macOS: bash 3.2 rechaza un arreglo vacío bajo `set -u` en `components/database.sh`;
- `update-rollback` en Debian con Node 20: `status.sh` exige el major 24;
- `about-links`: exige bash 4.

`artifact-hygiene` da **FAIL ajeno**: `app-supervision.service.j2` no está referenciada desde
Ansible. Ocurre igual en el árbol del commit 1.4.7 y es independiente de este trabajo
(pendiente aparte).

## 11. Requisitos de infraestructura pendientes

- VPN con direcciones reales y sin NAT, o con NAT documentado (guía §7);
- IP privada y nombre definitivos del servidor;
- certificado TLS del vhost privado;
- relé SMTP y salida en `--egress`;
- inclusión de `/etc/nftables.d/*.nft` en `/etc/nftables.conf`;
- `python3-jinja2` instalado;
- consola fuera de banda;
- respaldo productivo para el ensayo de restauración;
- autorización de commit y de la ventana de mantenimiento.

## 12–13. Guías

- Primer despliegue paso a paso: guía §4.
- Actualizaciones independientes: guía §5.
