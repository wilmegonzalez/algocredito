# AlgoCrédito Admin — despliegue productivo independiente

Guía del operador para instalar y actualizar **AlgoCrédito Admin** en el servidor
Debian de producción, junto al AlgoCrédito público y sin reinstalarlo. Contrato
funcional del panel: [docs/ADMIN_PANEL.md](../../docs/ADMIN_PANEL.md).
Resultados del ensayo y clasificación GO/NO-GO:
[preparación final del release](../reports/final-release-preparation-1.4.7-2026-10-30.md).

> Nada de esta carpeta se ejecuta sola. Cada orden que cambia el servidor exige root,
> `--apply` y `--confirm <slug>-admin`. Sin esas opciones solo simula. Ninguna
> aplicación migra la base al arrancar.

## 1. Arquitectura

| | AlgoCrédito público (existente) | AlgoCrédito Admin (nuevo) |
|---|---|---|
| Paquete | `<slug>-<versión>.tar.gz` (`package-release.sh`) | `<slug>-admin-<versión>.tar.gz` (`package-admin.sh`) |
| Releases | `/opt/<slug>/releases`, `current`, `previous` | `/opt/<slug>-admin/releases`, `current`, `previous` |
| Configuración | `/etc/<slug>/<slug>.env`, `migration.env` | `/etc/<slug>-admin/admin.env` (0640 root:<slug>-admin), `admin-db.env` (0600 root) |
| Usuario Linux | `<slug>` | `<slug>-admin` (sistema, sin shell, nunca en el grupo público) |
| Servicio | `<slug>-api.service` + workers | `<slug>-admin.service` (127.0.0.1:4310) |
| Base | `<slug>` (schema 179) | `algocredito_admin` (schema Admin 1) |
| Roles | `<slug>_migrator` (dueño), `<slug>_app` (runtime), `<slug>_backup` | `<slug>_admin_owner`, `<slug>_admin_runtime`, `<slug>_admin_integration` (puente, en la base principal) |
| Nginx | vhost público (80/443, todas las interfaces) | vhost privado: solo IP de la VPN, `allow` por CIDR + `deny all` |
| Firewall | el del host | tabla nftables propia `inet algocredito_admin` |
| Respaldo | `backup.sh` / `restore.sh --test` | `admin-deploy.sh backup` / `restore-rehearsal` |

- **Código compartido sin duplicar.** El paquete Admin trae el mismo `backend/dist` compilado (el
  API Admin vive en `dist/admin`). No hay otro Financial Core ni otra base financiera: el
  panel solo ve la principal a través del rol puente, sin tablas financieras.
- **Independencia.** Admin se actualiza sin tocar el release público mientras el schema
  principal exigido (179) no cambie. Si un paquete público futuro cambia el schema
  principal, primero se actualiza el público y luego un paquete Admin que declare ese
  schema en `requiredPrincipalSchema`.
- **Orden obligatorio.** Primero el público (principal 179), después Admin. El puente
  falla cerrado si la principal no está en 179.

## 2. Construir el paquete (en tu equipo, nunca en el servidor)

```bash
deployment/admin/scripts/package-admin.sh --output artifacts
```

- Compila en una copia limpia: pruebas del backend (`test:build`), `tsc`, el `ng build` del
  frontend Admin y `npm ci --omit=dev --ignore-scripts`.
- El runtime no lleva dependencias de desarrollo; se comprueba contra el lock.
- No admite enlaces simbólicos, `.env`, claves, volcados ni contraseñas. Una búsqueda de
  secretos detiene el empaquetado.
- `ADMIN-RELEASE.json` declara:
  - versión de producto (no se cambia);
  - `releaseId` por contenido;
  - schema Admin 1 y sus checksums;
  - `requiredPrincipalSchema` 179–179;
  - Node 24 y PostgreSQL 17;
  - commit y `gitDirty`.
- El tar es reproducible: dos builds del mismo árbol dan bytes idénticos.
- **Producción exige un commit limpio.** `--allow-dirty` marca `gitDirty=true` y el
  instalador lo rechaza, salvo en ensayos desechables (`ADMIN_DEPLOY_ACCEPT_DIRTY_PACKAGE=1`).

## 3. Herramienta: `admin-deploy.sh`

Viene en el paquete y en cada release instalado:

- en la raíz del paquete: `./admin-deploy.sh`;
- en el servidor: `/opt/<slug>-admin/current/admin-deploy.sh`.

| Orden | Efecto |
|---|---|
| `verify-package --package P` | Checksum externo, `SHA256SUMS` exhaustivo, manifiesto, sin secretos ni gitDirty. |
| `preflight [--package P]` | Debian, systemd, Node = paquete, psql 17, Jinja2, nginx/nft, schema principal 179, Admin, entorno, roles que perderían CONNECT, puerto y espacio. |
| `check-schemas` | Principal 179 (puente presente, sin panel 178) y Admin 1 con el checksum del paquete. |
| `check-isolation` | Conexiones reales permitidas y denegadas. Comprueba que ningún rol esté elevado, el runtime sin propiedad, el puente sin tablas financieras y PUBLIC sin CONNECT/TEMP. |
| `verify` | Release íntegro, entorno sin secretos públicos, permisos, servicio, escucha solo loopback, salud HTTP + identidad del proceso, schemas y aislamiento. |
| `status` | Release activo y anterior, historial. |
| `provision-db` ✱ | Roles y base Admin. Las contraseñas aleatorias van solo a `/etc/<slug>-admin`. Es idempotente y conserva las credenciales (`--rotate-passwords` para rotarlas). |
| `migrate-db` ✱ | `migrate-admin.sh` (ledger y checksum propios), `admin-privileges.sql`, `admin-integration-privileges.sql` (con el migrador público) y aislamiento CONNECT/TEMP. |
| `install --package P` ✱ | Instalación guiada; integra HTTPS/Nginx/firewall con `--configure-network`, o deja pendiente explícito con `--defer-network`. Reintento del mismo release retoma red sin migrar ni provisionar. |
| `configure-network` ✱ | Completa o cambia red privada, conservando TLS existente; valida IP/CIDR/certificado, respalda y recupera si falla. |
| `update --package P` ✱ | Respaldo previo, release nuevo y migración Admin solo si sube su schema. Si el release no queda sano y no hubo migración, vuelve solo al anterior. |
| `rollback` ✱ | Al release anterior solo si es compatible (mismo schema Admin, principal admitido). |
| `backup` ✱ | Volcado Admin, roles sin contraseñas, configuración crítica y manifiesto con SHA-256 (opcional `--principal-backup`). |
| `restore-rehearsal --from D` | Restaura en un clúster desechable, ejecuta el verify correspondiente al schema respaldado y compara huellas. |
| `bootstrap-admin --email --name` ✱ | Primer SUPERADMIN (contraseña y código ocultos); una sola vez. |
| `recover-admin-mfa --email` ✱ | Recuperación local interactiva: contraseña actual, nuevo TOTP comprobado, revocación de sesiones y auditoría atómicas. |
| `render-network`, `check-network`, `apply-network` ✱, `revert-network` ✱ | Vhost privado y tabla nftables. |

✱ = con efectos: root + `--apply --confirm <slug>-admin`.

Los archivos de distribución y sus directorios extraídos usan únicamente la versión:
`algocredito-1.4.8.tar.gz` y `algocredito-admin-1.4.8.tar.gz`, cada uno con su `.sha256`.
El manifiesto Admin conserva `releaseId` con huella de contenido para verificar y
distinguir releases instalados; no se añade esa huella al nombre descargable. Los
paquetes anteriores con identificador siguen siendo verificables e instalables.

### Instalación inicial guiada y upgrade independiente

Flujo recomendado con VPN ya verificada: una sola orden instala API y acceso privado.
Acepta varias redes separadas por comas. Los valores de este ejemplo corresponden a una
instancia `algocredito`; usar las direcciones y nombres reales del servidor.

```bash
sudo ./admin-deploy.sh install --package ../algocredito-admin-1.4.8.tar.gz \
  --public-origin https://admin.algocredito.local \
  --public-web-url https://credito.algoback.com \
  --allowed-cidrs '10.32.200.0/24' --listen 10.32.200.1 \
  --configure-network --create-local-cert --vpn-validated \
  --apply --confirm algocredito-admin
```

`--create-local-cert` es opcional y explícito: crea un certificado privado con SAN solo
si no existe el par. No renueva, sobrescribe ni cambia claves existentes. Para un par
gestionado externamente, sustituirlo por `--tls-cert /ruta/cert.pem --tls-key /ruta/key.pem`.
Comprueba nombre, vigencia y correspondencia de clave antes de activar Nginx. En terminal
interactiva `install --apply` pregunta si se configura ahora el acceso y solicita los
datos que falten; no inventa IP, redes, nombre ni validación de VPN. La confianza del
certificado privado debe instalarse en cada cliente; no se omite la verificación TLS.

Si la VPN aún no está preparada, añadir `--defer-network` y los datos básicos del API:
la instalación informa **ACCESO PRIVADO PENDIENTE**, sin modificar Nginx/firewall. Más tarde:

```bash
sudo /opt/algocredito-admin/current/admin-deploy.sh configure-network \
  --listen 10.32.200.1 --create-local-cert --vpn-validated \
  --apply --confirm algocredito-admin
```

No se reinstala la base, no se regeneran credenciales y no se repite bootstrap. Tras una
configuración exitosa, IP y rutas TLS se guardan en `/etc/algocredito-admin/network-settings.json`.
Para cambiar o agregar redes, conserva IP/certificado y sincroniza API, Nginx y filtro:

```bash
sudo /opt/algocredito-admin/current/admin-deploy.sh configure-network \
  --allowed-cidrs '10.32.200.0/24,10.50.0.0/24' --vpn-validated \
  --apply --confirm algocredito-admin
```

La orden reutiliza render/check/apply. Guarda respaldo de vhost, enlace, tabla, archivo
nft y unidad de persistencia; recupera ante fallo de validación/aplicación/recarga. Si el
API rechaza el cambio, restaura además `admin.env` y reinicia con los valores anteriores.
El filtro propio se carga al arrancar mediante `algocredito-admin-network.service`;
no edita ni habilita la política global de nftables. Si otra herramienta vacía el ruleset,
recargar esa unidad y volver a verificar el aislamiento. Comprobar en el servidor real
que la interfaz VPN esté disponible antes del arranque de Nginx; no se instala ni modifica
el servicio VPN desde este flujo.

El **upgrade** sigue siendo independiente y conserva `admin.env`, claves, certificados,
redes y vhost. No pide otra vez los datos ni crea certificados:

```bash
sudo ./admin-deploy.sh update --package ../algocredito-admin-1.4.8.tar.gz \
  --apply --confirm algocredito-admin
```

`update` rechaza opciones para cambiar red/dominio/TLS: esos cambios se hacen únicamente
con `configure-network`. Sin cambios de schema no reescribe historial; conserva los
respaldos, comprobaciones y rollback compatible existentes. Estas opciones nuevas no
están disponibles en paquetes anteriores; preparar el release corregido primero.

El respaldo incluye `network-settings.json`, el par TLS registrado y la unidad del
filtro, además de los archivos anteriores; todo queda0600 dentro de un directorio0700,
con SHA-256. Si falta un archivo TLS registrado, el upgrade se detiene antes de activar
el release. Los directorios de respaldo son únicos, incluso al repetir en el mismo segundo.
Para descargar un certificado local al equipo cliente, exportar solo su parte pública
(`sudo install -m 0644 /ruta/server.crt "$HOME/algocredito-admin.crt"`), copiarla por SSH
y comparar la huella SHA-256 que imprime el instalador antes de darle confianza.
No exportar ni compartir la clave privada. Cambiar la confianza del Mac no puede
automatizarse desde el instalador del servidor ni sustituirse por ignorar avisos TLS.

### Recuperación local de un factor TOTP administrativo expuesto

Disponible en el código corregido: **los paquetes anteriores no incorporan esta orden**.
Preparar y verificar el nuevo release antes de usarla; no editar archivos de un release
activo ni desactivar su verificador. No borrar la cuenta, repetir bootstrap, modificar
SQL a mano ni cambiar la clave global MFA. No requiere migraciones.

El propietario autoriza expresamente la recuperación de la cuenta. Desde una terminal
privada en el servidor, sin grabación ni `tee`, y con el respaldo protegido correspondiente:

```bash
sudo systemctl stop algocredito-admin.service
sudo /opt/algocredito-admin/current/admin-deploy.sh recover-admin-mfa \
  --email '<correo-real>' --apply --confirm algocredito-admin
```

Solicita contraseña actual, motivo sin secretos y código del NUEVO factor. Inscribir el
URI directamente en la aplicación autenticadora; no copiar su salida a chats/tickets.
La entrada permanece oculta y se restaura la terminal al terminar/interrumpir. La cuenta
debe estar activa y sin bloqueo temporal; no se eluden bloqueos ni permisos, ni se usa el
factor comprometido como prueba. La contraseña y los roles se conservan. El cambio del
TOTP cifrado, incremento de `auth_version`, revocación de sesiones ACTIVE/MFA_PENDING y
evento `ADMIN_MFA_RECOVERED_LOCALLY` se confirman en una única transacción. Si falla la
auditoría o la validación, no se confirma ningún cambio. Nunca se registra el secreto,
contraseña o código en la auditoría. No existe una ruta HTTP de recuperación local.

Solo tras resultado `recovered:true`, reiniciar y verificar:

```bash
sudo systemctl start algocredito-admin.service
sudo /opt/algocredito-admin/current/admin-deploy.sh verify
```

Esperar el siguiente código del autenticador para iniciar sesión: el usado en la
recuperación queda consumido. Retirar la entrada antigua del autenticador tras confirmar
el nuevo factor. VPN, TLS y denegación exterior siguen siendo requisitos independientes.

## 4. Primer despliegue productivo: secuencia manual

**Estas órdenes son para una ventana futura autorizada. No se ejecutaron sobre producción.**
El propietario autoriza la ventana y el operador/DBA aporta las conexiones, credenciales,
nombres, certificados y direcciones reales. La VPN debe estar operativa antes de publicar
el panel. El diagnóstico nunca permite deducir el schema por el nombre del paquete antiguo.

Completa las variables con el servidor real; conserva las credenciales en los archivos
protegidos existentes, nunca en la línea de comandos ni en esta guía:

```bash
SLUG='<identidad-real-de-la-instancia>'       # comprobar /etc/app-instance.conf
PUBLIC_DIR='<ruta-absoluta-al-paquete-publico-extraido>'
ADMIN_DIR='<ruta-absoluta-al-paquete-admin-extraido>'
ADMIN_ARCHIVE='<ruta-absoluta-al-tar.gz-admin>'
MAIN_DB='<base-principal-real>'
PUBLIC_API_ORIGIN='https://<api-publica-real>'
ADMIN_HOST='<nombre-DNS-privado-con-certificado>'
ADMIN_ORIGIN="https://$ADMIN_HOST"
PUBLIC_WEB_ORIGIN='https://<web-publica-real>'
VPN_IP='<IP-privada-real-del-servidor>'
ALLOWED_CIDRS='10.32.200.0/24'               # configurable; cambios requieren aprobación
TLS_CERT='<ruta-real-fullchain.pem>'
TLS_KEY='<ruta-real-privkey.pem>'
EVIDENCE_DIR='<directorio-privado-de-evidencia>'
NET_DIR='<directorio-privado-para-la-red-generada>'
LIB="/usr/local/lib/$SLUG"
PUBLIC_SCRIPTS="$PUBLIC_DIR/deployment/scripts"
ADMIN_TOOL="$ADMIN_DIR/admin-deploy.sh"
umask 077
```

Los paquetes deben proceder del mismo commit limpio. Verificar ambos `.sha256` antes de
extraerlos, sus firmas cuando existan y el par con
`python3 "$PUBLIC_DIR/deployment/admin/scripts/verify-release-pair.py" "$PUBLIC_DIR" "$ADMIN_DIR"`.
No usar el paquete local antiguo de schema175. No desactivar guardas ni aceptar paquetes dirty.
La conexión `sudo -u postgres psql` de abajo corresponde a PostgreSQL local; si la base es
remota, el DBA debe usar su conexión administrativa protegida equivalente, sin publicar la URL.

1. **Inspeccionar producción, sin modificar las bases.** Registrar Debian, servicios y
   versión activa. Las herramientas instaladas aún describen el release anterior:

   ```bash
   cat /etc/os-release
   sudo "$LIB/status.sh"
   sudo systemctl status "$SLUG-api.service" --no-pager
   sudo env PGOPTIONS='-c default_transaction_read_only=on' \
     "$PUBLIC_SCRIPTS/migrate.sh" --diagnose "$PUBLIC_DIR/database"
   ```

2. **Identificar schema, roles, ownership y checksums reales.** Con el DBA, revisar el
   ledger completo y privilegios. El diagnóstico anterior contrasta los checksums y la
   fuente nueva; una discrepancia o linaje no soportado detiene el despliegue:

   ```bash
   sudo -u postgres psql -X -v ON_ERROR_STOP=1 --dbname "$MAIN_DB" <<'SQL'
   BEGIN READ ONLY;
   SELECT version,name,checksum FROM schema_migrations ORDER BY version;
   SELECT current_database(),current_user,version();
   SELECT datname,pg_get_userbyid(datdba) AS owner,datacl FROM pg_database ORDER BY datname;
   SELECT rolname,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolcanlogin
     FROM pg_roles WHERE rolname NOT LIKE 'pg_%' ORDER BY rolname;
   COMMIT;
   SQL
   ```

   Si el ledger histórico todavía no tiene columna `checksum`, usar su estructura real y
   el diagnóstico oficial; no crear la columna, sellar historia ni corregir datos a mano.
   No asumir que existe Admin. Comprobar la ruta soportada sin aplicar nada:

   ```bash
   pending_status=0
   sudo env PGOPTIONS='-c default_transaction_read_only=on' \
     "$PUBLIC_SCRIPTS/migrate.sh" --check-pending "$PUBLIC_DIR/database" || pending_status=$?
   case "$pending_status" in
     0) echo 'Ruta soportada; hay migraciones pendientes' ;;
     3) echo 'Ruta soportada; sin migraciones pendientes' ;;
     *) echo 'DETENER: ruta/checksums/ledger no verificados'; exit "$pending_status" ;;
   esac
   ```

3. **Validar requisitos Debian.** Debian12/13, Node24, PostgreSQL17, Python3/Jinja2,
   Nginx, nftables, espacio y consola fuera de banda. Instalar prerrequisitos solo con
   autorización del operador; el servidor no compila ni ejecuta npm.

   ```bash
   node --version
   psql --version
   python3 -c 'import jinja2'
   ```

4. **Comprobar VPN, TLS y firewall reales.** El responsable de red confirma ruta,
   origen VPN sin NAT que oculte clientes, IP privada, CIDR y denegación exterior.
   Verificar nombres/SAN, vigencia y cadena de confianza del certificado:

   ```bash
   sudo nginx -t
   sudo nft list ruleset
   openssl x509 -in "$TLS_CERT" -noout -subject -issuer -dates -ext subjectAltName
   ```

   No publicar Admin por Internet para probarlo. No usar `curl -k` como validación TLS;
   para una CA privada, suministrar explícitamente la CA confiable a curl/OpenSSL.

5. **Ejecutar preflight.** Verificar paquetes y anfitrión; ejecutar el diagnóstico contra
   la fuente nueva. El preflight Admin puede señalar principal antigua/Admin inexistente
   antes de su instalación: debe volver a ejecutarse después del paso12, sin otros FAIL.

   ```bash
   sudo env PREFLIGHT_MANAGE_SWAP=false "$PUBLIC_SCRIPTS/preflight.sh" --update
   "$ADMIN_TOOL" verify-package --package "$ADMIN_ARCHIVE"
   sudo "$ADMIN_TOOL" preflight --package "$ADMIN_ARCHIVE"
   ```

   Los preflights SQL que dependen de estados intermedios los ejecuta el migrador oficial
   antes de cada upgrade, primero en el ensayo aislado y luego durante mantenimiento.
   No existe una opción ficticia `migrate.sh --preflight` ni se aplican todos los SQL a ciegas.

6. **Respaldar producción.** Con su rol de respaldo verificado y configuración protegida:

   ```bash
   sudo "$LIB/verify-backup-access.sh"
   sudo "$LIB/backup.sh"
   ```

   Guardar dump+SHA, documentos privados, configuración crítica y roles/privilegios.
   El DBA puede exportar roles sin contraseñas con
   `sudo -u postgres pg_dumpall --roles-only --no-role-passwords > "$EVIDENCE_DIR/roles.sql"`.
   Custodiar aparte las claves y certificados necesarios para recuperación. Si Admin ya
   existe, el respaldo final de ambas bases exige detener escritores según el paso9.

7. **Restaurar y verificar en aislamiento.** Usar el dump real recién generado:

   ```bash
   sudo "$LIB/restore.sh" --test '<dump-productivo-real-con-su-sha256>'
   ```

   Registrar `restoreTestedAt`, integridad, datos, secuencias, RLS/ACL y conexión runtime.
   Ensayar además la ruta oficial hacia179 sobre esa restauración en un entorno separado,
   con sus propios archivos de conexión: debe ejecutar preflights jurídicos/financieros y
   verify sin contradicciones. No apuntar un entorno de ensayo al PostgreSQL productivo.
   Si Admin existe, usar también `restore-rehearsal` del par. Un ensayo sintético local
   no sustituye este requisito. Sin respaldo productivo disponible, este paso es PENDIENTE.

8. **Abrir la ventana autorizada.** Confirmar usuarios avisados, acceso de recuperación,
   respaldo restaurable, ambas huellas de paquetes y responsables disponibles. No continuar
   con contradicción jurídica, integridad fallida, ruta desconocida o permisos inseguros.

9. **Detener API y workers.** Los cuatro workers viven en el proceso API. Detener también
   Admin si ya existe, usando el servicio realmente instalado:

   ```bash
   sudo systemctl stop "$SLUG-api.service"
   # Solo si el servicio Admin ya existe:
   sudo systemctl stop "$SLUG-admin.service"
   sudo systemctl is-active "$SLUG-api.service"   # debe estar inactive
   ```

   Obtener respaldo final con escritores detenidos y repetir su comprobación de restore.
   Si ambas bases existen, generar el par con `backup --principal-backup` de la sección6;
   conservar consistencia entre recibos e intenciones. No utilizar dos copias tomadas
   mientras siguen entrando operaciones. No tocar servicios financieros externos.

10. **Actualizar principal a179 con el migrador oficial**, dentro del update público:

    ```bash
    sudo "$PUBLIC_DIR/update.sh" --maintenance-window --backup
    ```

    Esa orden valida, respalda, detiene/reanuda el API, migra y activa el paquete. No se
    sustituye con copias ni SQL manual.178 permanece inmutable y se recorre dentro de la
    ventana cuando corresponda, sin arrancar el modelo Admin anterior. Si el servidor es
    una instalación nueva sin datos, el flujo oficial es `sudo "$PUBLIC_DIR/install.sh"`;
    usa baseline179 y provisión propia. Nunca restaurar datos de desarrollo en producción.

11. **Preparar el schema Admin del paquete y roles mínimos.** La orden `install` del paso12 realiza dentro del
    mismo procedimiento `provision-db` y `migrate-db`: dueño, runtime y puente distintos,
    ownership y aislamiento CONNECT/TEMP. Aportar al instalador la conexión administrativa
    necesaria mediante su configuración protegida; no darle credenciales AlgoBack ni
    privilegios financieros al runtime. No ejecutar los SQL178 de `admin/legacy`.

    Corrección de instalador (2026-10-30): el SQL de aislamiento se abre como root y se
    entrega por stdin a `runuser -u postgres`, porque el paquete temporal es privado0700.
    No ampliar permisos del temporal ni cambiar SQL/checksums. Un fallo anterior en ese
    punto deja Admin1 y credenciales creados, sin release activo; `install` puede retomarse
    con el ejecutor corregido y el archivo original verificado, conservando credenciales.
    El operador reportó reanudación y verificaciones de salud/aislamiento aprobadas en
    el servidor; no se inspeccionó directamente. Regresión local en Debian aislado:
    `bash deployment/tests/admin-private-sql-input.test.sh`.

12. **Instalar el paquete Admin compatible** y comprobar su preflight tras principal179:

    ```bash
    sudo "$ADMIN_TOOL" install --package "$ADMIN_ARCHIVE" \
      --public-origin "$ADMIN_ORIGIN" --allowed-cidrs "$ALLOWED_CIDRS" \
      --public-web-url "$PUBLIC_WEB_ORIGIN" --configure-network \
      --listen "$VPN_IP" --tls-cert "$TLS_CERT" --tls-key "$TLS_KEY" \
      --vpn-validated --apply --confirm "$SLUG-admin"
    sudo "$ADMIN_TOOL" preflight --package "$ADMIN_ARCHIVE"
    ```

    La API permanece en127.0.0.1:4310 y el vhost solo en la IP privada verificada. Mantener
    `PLATFORM_MAIL_MODE=disabled` en ambos procesos mientras no exista entrega real.
    Las operaciones de los pasos10–12 usan los paquetes verificados, no reconstrucciones.

13. **Validar servicios, schemas y aislamiento** antes del acceso de usuarios:

    ```bash
    sudo "$LIB/status.sh"
    sudo "$LIB/verify-installation.sh"
    sudo "$PUBLIC_SCRIPTS/migrate.sh" --verify-only "$PUBLIC_DIR/database"
    sudo "/opt/$SLUG-admin/current/admin-deploy.sh" check-schemas
    sudo "/opt/$SLUG-admin/current/admin-deploy.sh" check-isolation
    sudo "/opt/$SLUG-admin/current/admin-deploy.sh" verify
    curl --fail --show-error "$PUBLIC_API_ORIGIN/api/health/readiness"
    ```

    Principal179/179 sin pendientes, Admin con el schema requerido por su paquete, cero FAIL y workers sanos. Las conexiones
    cruzadas deben estar denegadas y el puente no debe leer finanzas. Detenerse ante un
    fallo: aplicar recuperación/rollback compatible, nunca DOWN destructivo de migraciones.

14. **Comprobar acceso privado** instalado en el paso12. Si se eligió antes
    `--defer-network`, completarlo ahora, sin reinstalar la base:

    ```bash
    sudo "/opt/$SLUG-admin/current/admin-deploy.sh" configure-network \
      --listen "$VPN_IP" --tls-cert "$TLS_CERT" --tls-key "$TLS_KEY" \
      --vpn-validated --apply --confirm "$SLUG-admin"
    ```

    Equivalencia manual para diagnóstico/recuperación (no repetir tras éxito del flujo
    integrado): generar, validar y aplicar con las mismas guardas y respaldos:

    ```bash
    sudo "/opt/$SLUG-admin/current/admin-deploy.sh" render-network \
      --listen "$VPN_IP" --server-name "$ADMIN_HOST" --allowed-cidrs "$ALLOWED_CIDRS" \
      --tls-cert "$TLS_CERT" --tls-key "$TLS_KEY" --output "$NET_DIR"
    sudo "/opt/$SLUG-admin/current/admin-deploy.sh" check-network --dir "$NET_DIR"
    sudo "/opt/$SLUG-admin/current/admin-deploy.sh" apply-network --dir "$NET_DIR" \
      --vpn-validated --apply --confirm "$SLUG-admin"
    ```

    Verificar `systemctl is-enabled "$SLUG-admin-network.service"` y la tabla privada.
    Revisar persistencia en el servidor y orden de arranque de VPN/Nginx. La herramienta
    no instala VPN, no autoriza un NAT oculto y no sustituye la revisión del firewall existente.

15. **Crear el SUPERADMIN productivo**, una sola vez y sin trasladar cuentas de desarrollo:

    ```bash
    sudo "/opt/$SLUG-admin/current/admin-deploy.sh" bootstrap-admin \
      --email '<correo-real-del-propietario>' --name '<nombre-real>' \
      --apply --confirm "$SLUG-admin"
    ```

    Seguir los prompts ocultos y el enrolamiento TOTP; custodiar los medios de recuperación.

16. **Confirmar login y TOTP por VPN.** Verificar cookies Secure/HttpOnly, CSRF,
    expiración, reautenticación y separación de permisos. No interpretar una sesión de
    tenant como sesión Admin. Mantener las recuperaciones y aprobación documental bloqueadas.

17. **Verificar funcionalidad pública.** Login, consultas y navegación con usuarios
    autorizados; readiness200 y cuatro workers sanos. No generar préstamos, pagos o saldos
    ficticios en producción para una prueba de humo.

18. **Comprobar acceso permitido y denegado.** Desde VPN, usando el nombre del certificado:

    ```bash
    curl --fail --show-error --resolve "$ADMIN_HOST:443:$VPN_IP" \
      "$ADMIN_ORIGIN/admin-api/health"
    ```

    Desde una red no autorizada, comprobar denegación de Admin y de4310/5432 sin interferir
    con el vhost público existente. Revisar la IP VPN real en la auditoría, no la de un gateway.
    Validar IPv4/IPv6 según las interfaces reales; no inferirlo del ensayo local.

19. **Guardar evidencia y respaldos.** Detener escritores para obtener el par
    principal/Admin y ensayar su restauración según la sección6:

    ```bash
    sudo systemctl stop "$SLUG-api.service" "$SLUG-admin.service"
    sudo "$LIB/backup.sh"
    # Seleccionar el dump final que acaba de producir backup.sh; no uno anterior.
    FINAL_MAIN_DUMP='<ruta-real-del-dump-final>'
    sudo "/opt/$SLUG-admin/current/admin-deploy.sh" backup \
      --principal-backup "$FINAL_MAIN_DUMP" --apply --confirm "$SLUG-admin"
    PAIR_DIR='<directorio-real-del-respaldo-pareado-generado>'
    sudo "$LIB/restore.sh" --test "$FINAL_MAIN_DUMP"
    sudo "/opt/$SLUG-admin/current/admin-deploy.sh" restore-rehearsal --from "$PAIR_DIR"
    ```

    No cerrar la ventana si cualquiera falla. Guardar SHA de paquetes,
    commit, ledger/checksums, resultados de health/aislamiento/TLS/red y registro de la ventana
    en un directorio protegido, sin secretos en el informe compartido.

20. **Cerrar mantenimiento.** Reanudar los servicios detenidos para el respaldo y
    repetir health/readiness/verify y las comprobaciones de acceso:

    ```bash
    sudo systemctl start "$SLUG-api.service" "$SLUG-admin.service"
    curl --fail --show-error "$PUBLIC_API_ORIGIN/api/health/readiness"
    sudo "/opt/$SLUG-admin/current/admin-deploy.sh" verify
    ``` El propietario acepta la
    evidencia antes de cerrar la ventana. Si falta una comprobación real, no declarar GO
    productivo ni dejar Admin publicado provisionalmente.

## 5. Actualizaciones posteriores

- **Solo Admin** (el público no cambia el schema principal):

  ```bash
  sudo /opt/<slug>-admin/current/admin-deploy.sh update --package <nuevo.tar.gz> --apply --confirm <slug>-admin
  ```

  Respalda, instala, reinicia y comprueba la salud. Si el release no queda sano y no hubo
  migración Admin, vuelve solo al anterior. El público no se toca.
- **Público con cambio de schema principal.** Primero `update.sh` del público; el puente
  queda en FAIL cerrado hasta que se instale un paquete Admin que admita el schema nuevo.
  Programa ambos en la misma ventana.
- **Rollback de artefactos:** `rollback --apply --confirm <slug>-admin`. Se niega si el
  release anterior espera otro schema Admin o principal. Nunca hay DOWN: tras una migración
  se corrige hacia delante o se restaura el respaldo.

## 6. Respaldo, recuperación y fallos

Una recuperación consistente de las dos bases empieza con escritores detenidos: `<slug>-api`
con sus workers y `<slug>-admin`. Después:

- respaldo del público con `backup.sh`;
- `admin-deploy.sh backup --apply --confirm <slug>-admin --principal-backup <dump público>`;
  su manifiesto registra ambos SHA-256 y los schemas 179/1. El ensayo restaura ambas
  bases y comprueba que cada recibo principal tiene una intención Admin con la misma
  clave, actor y huella. Si falta el respaldo principal, el ensayo falla.

Para restaurar:

1. Ensaya primero: `restore.sh --test` y `admin-deploy.sh restore-rehearsal --from <dir>`.
   Los clientes de restauración conservan la identidad del operador para leer respaldos
   privados0700/0600; únicamente el servidor temporal se ejecuta como postgres. No cambiar
   permisos ni añadir el usuario PostgreSQL al directorio privado del SaaS.
2. Restaura las dos bases desde el mismo par de respaldos.
3. Aplica de nuevo `migrate-db` (privilegios y aislamiento).
4. Antes de arrancar, invalidar sesiones restauradas: como migrador principal,
   `UPDATE users SET auth_version=auth_version+1`; como dueño Admin,
   `UPDATE admin_database_identity SET sessions_valid_from=clock_timestamp()`.
   Es una medida de autenticación posterior al cotejo, no una alteración de datos financieros.
5. Arranca el público y luego Admin, y ejecuta `verify`.

No restaures solo una base de un par incoherente: los recibos del puente
(`admin_integration_receipts`) y las intenciones Admin se corresponden.

| Situación | Qué hacer |
|---|---|
| Preflight con FAIL | No continuar. Corregir la causa (versión, schema, entorno, puerto) y repetir. Nada cambió. |
| Falla una migración pública | `update.sh` no activa el release. La base no se revierte sola. Diagnosticar con `migrate.sh --diagnose`. Corregir hacia delante o `restore.sh --into` del respaldo previo (confirmación escrita). Admin no se instala. |
| Falla `migrate-db` Admin | La base Admin es nueva: se puede borrar y repetir `install`. Con datos: restaurar el respaldo `pre-update` y volver a ejecutar `migrate-db`. |
| El backend público no inicia / readiness ≠ 200 | `update.sh` vuelve solo al release anterior si no hubo migraciones. Si las hubo, corregir hacia delante. `journalctl -u <slug>-api`. |
| Admin no arranca o no está sano | `install` deja el servicio detenido; `update` vuelve solo al release anterior. `journalctl -u <slug>-admin`. |
| Admin no autentica | Comprobar el reloj (TOTP), `admin.env` (clave MFA), bloqueo por intentos (`cli unlock`) y la red (`X-Real-IP` real, sección 7). |
| Permisos indebidos | `check-isolation` los señala. Revocar el exceso, volver a ejecutar `migrate-db` y repetir `verify`. Nunca dar a un rol de aplicación SUPERUSER/BYPASSRLS/CREATEDB/CREATEROLE. |
| Incompatibilidad de versiones | `check-schemas` / `update` / `rollback` se niegan. Instalar el par compatible (público y Admin del mismo commit). |

## 7. Red privada y VPN (pendiente de infraestructura)

- **Escucha y acceso.** El vhost escucha solo en la IP privada que indiques, nunca en
  `0.0.0.0`/`[::]` ni como `default_server`. Tiene `allow` por CIDR y `deny all` en el
  servidor, el API y el SPA, y reenvía al API por 127.0.0.1:4310. Fija `X-Real-IP $remote_addr`
  y anula `X-Forwarded-For`; el API ignora ambas cabeceras salvo `X-Real-IP` del Nginx local.
- **Tabla nftables.** Es propia (`inet`, IPv4 e IPv6) y solo añade descartes:
  - 443 de la IP privada solo desde los CIDR;
  - 4310 y 5432 solo por loopback (`--no-postgres-guard` si PostgreSQL atiende a otros hosts).

  No vacía ni cambia la política del host. Si otra tabla descarta el 443 de la interfaz VPN,
  hay que permitirlo allí.
- **Redes autorizadas.** `ADMIN_ALLOWED_CIDRS` en `admin.env` y el vhost/tabla deben coincidir.
  Para agregar, sustituir o eliminar redes:
  1. edita el valor;
  2. `render-network`, `check-network` y `apply-network`;
  3. reinicia `<slug>-admin`.
- **Al habilitar la VPN** (no existe todavía):
  1. Desde un cliente, acceder por el nombre DNS del certificado con TLS verificado:
     `curl --fail https://<nombre-privado>/admin-api/health` debe dar200. Para una CA privada,
     usar `--cacert <CA-confiable>`; no usar `-k` para dar por validado HTTPS.
  2. `journalctl -u <slug>-admin` y la auditoría deben mostrar la IP VPN real del cliente,
     no la de un NAT/gateway. Si aparece la del gateway, la VPN hace NAT: autorizar solo
     esa IP debilita la segregación y debe revisarse antes de dar acceso.
  3. Desde fuera de la VPN no debe haber respuesta en 443, 4310 ni 5432.

## 8. Límites conocidos

- **Documentos de representación.** El panel no puede leer `/var/lib/<slug>/private-files`:
  es 0700 del usuario público y no se concede acceso cruzado. Ver documentos y aprobar se bloquean explícitamente en backend con503, antes de leer
  archivos o registrar una decisión. La interfaz explica la restricción. Las consultas
  de metadatos, rechazo y revocación conservan sus permisos y guardas existentes.
- **Validación hecha y pendiente.**
  - Validado en Debian 12/13 reales (contenedores): plantillas, `nginx -t`, `nft -c`, filtro
    aplicado y `systemd-analyze verify`.
  - **No** probado: systemd como PID 1 en un servidor real, IPv6 real, la VPN ni el servidor
    productivo.

## 9. Alcance habilitado del MVP

Contraseña+TOTP obligatorio, reautenticación, segregación, bloqueo por intentos,
expiración, sesiones y auditoría permanecen. WebAuthn administrativo es una mejora
posterior y no bloquea este MVP. Bootstrap por CLI y altas mediante enlace de un uso
entregado por canal seguro ya existente no dependen de SMTP. No hay contraseñas temporales.

Sin correo: recuperación pública y desde Admin bloqueadas (solicitud y finalización),
con disponibilidad publicada por el backend; no hay botones que prometan entrega.
Reset MFA con verificación independiente conserva sus notificaciones internas y controles;
los correos adicionales no son su mecanismo de autorización. Trials existentes continúan;
planes pagados siguen bajo autoridad de AlgoBack. Sin nuevas facultades financieras.

La corrección de Zod quedó recertificada localmente el30/10; audit0 en backend/frontend y
en los runtimes público/Admin extraídos. El código tiene GO técnico local de compatibilidad;
el propietario autorizó el commit local controlado y la generación del par definitivo.
Sus huellas, commit y resultados posteriores al empaquetado se registran fuera del árbol Git
en `artifacts/final-release-1.4.7-2026-10-30/FINAL-REPORT.json`.
[Informe y salvedad de navegador heredada](../reports/zod-release-closure-2026-10-30.md).
No desplegar los candidatos dirty de ensayo.

El GO productivo exige además commit autorizado,
paquetes definitivos del mismo commit, diagnóstico del schema real, respaldo productivo
restaurado en ensayo, VPN real sin NAT que oculte al cliente, TLS, reglas reales IPv4/IPv6,
systemd activo, mantenimiento autorizado y comprobaciones externas. No existe VPN todavía.


## Llaves de acceso del panel

El paquete con Passkeys requiere la siguiente migración exclusivamente administrativa;
las versiones fuente/aplicada están en [PROJECT_STATE](../../docs/PROJECT_STATE.md).
No editar SQL anterior ni cambiar credenciales/red durante `update`. El flujo recomendado
es el update con respaldo descrito en esta guía: comprueba integridad del paquete/ledger,
migra Admin, reaplica privilegios mínimos y valida salud. El ensayo de restauración elige
el verify de la versión del respaldo, por lo que admite respaldos anteriores. Tras una
migración no se vuelve a código que requiera un schema anterior sin recuperar el respaldo.

Usa un dominio con HTTPS válido en `ADMIN_PUBLIC_ORIGIN`; para desarrollo abre
`http://localhost:4320` y configura ese mismo origen. Una IP numérica no sirve como RP.
La API continúa escuchando en loopback. Si el panel privado ya usa un dominio HTTPS,
no requiere otra variable ni clave para activar Passkeys. Una corrección de dominio se
hace mediante `configure-network`, conservando VPN/TLS y las comprobaciones de esta guía.

Después del upgrade: entrar con contraseña+TOTP, abrir «Mi acceso», asignar nombre y
agregar una llave. Probar nuevo ingreso y confirmación de una acción sensible. Eliminar
una llave cierra todas las sesiones propias; puede volver a entrar con otra llave o con
contraseña+TOTP. Verificar con el dispositivo real y RP del servidor antes de dar por
terminado el smoke. [Contrato de seguridad](../../docs/ADMIN_PANEL.md).
