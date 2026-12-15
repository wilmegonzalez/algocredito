# Instalación de AlgoCredito en Debian

> AlgoCrédito Admin (panel privado) tiene paquete, instalador y guía propios:
> [admin/README.md](admin/README.md). Se instala después del público y no lo reinstala.

Esta carpeta instala la aplicación completa sobre una VM Debian limpia:

- Angular, ya compilado en el paquete, servido por Nginx.
- API Node.js ejecutada por `systemd`.
- PostgreSQL local o remoto.
- ClamAV mediante `clamdscan`.
- HTTPS con Certbot o certificado suministrado.
- Modo `CLOUD/MULTI_TENANT` u `ON_PREMISES/SINGLE_TENANT`.

El instalador es idempotente. Ejecutarlo nuevamente no duplica usuarios,
servicios, roles PostgreSQL, migraciones ni releases con el mismo contenido.

## El paquete

El servidor no compila. En tu equipo, desde la raíz del repositorio, crea el
paquete con un solo comando:

```bash
./deployment/scripts/package-release.sh
```

La firma es opcional. Quien ya administre claves de publicación puede definir
`APP_RELEASE_SIGNING_KEY` y `APP_RELEASE_PUBLIC_KEY`; en ese caso el servidor
también exige la clave pública confiada. Sin firma, se validan las huellas
SHA-256 del paquete y se recomienda copiarlo por SSH desde un equipo confiable.

ejecuta las pruebas, compila backend y frontend, instala las dependencias de
producción del backend y deja un único archivo
`artifacts/<slug>-<versión>.tar.gz` (más su `.sha256`):

```text
<slug>-<versión>/
├── install.sh   update.sh   rollback.sh   INSTALAR.md
├── RELEASE.json      versión, releaseId, esquema, Node.js y huella
├── SHA256SUMS        huella de cada archivo
├── RELEASE.sig       firma opcional de RELEASE.json
├── backend/          dist/, package*.json, node_modules/ de producción
├── frontend/         estáticos de Angular
├── database/         migraciones, verificaciones, baseline y su manifiesto
└── deployment/       scripts, Ansible y plantillas
```

No depende de etiquetas de Git y exige un checkout limpio. El `releaseId` se
deriva del contenido; el commit es informativo.

El servidor comprueba `SHA256SUMS` antes de usar un paquete y verifica otra
vez los archivos instalados al activarlos o hacer rollback. Si el paquete
incluye firma, también verifica `RELEASE.sig` contra
`/etc/<slug>/release-signing.pub`. El empaquetado se niega si alguna dependencia de producción
necesita compilar código nativo o es específica de sistema operativo, así que
los mismos bytes funcionan en el servidor (Node.js del mismo major).

Es el único layout soportado; el antiguo bajo `outputs/` no existe. Las rutas
instaladas (`/opt`, `/etc`, `/var/lib`, `/var/backups`, systemd) no dependen de
él.

## Versiones base

El producto se sostiene sobre tres piezas elegidas por su ciclo de vida, no por
ser las últimas publicadas:

| Pieza | Versión | Soporte hasta |
|---|---|---|
| PostgreSQL | 17 | noviembre de 2029 |
| Node.js | 24 | línea LTS |
| Angular | 22 | línea con soporte extendido |

Los tres números viven en `deployment/scripts/lib/version-floors.sh` y una
prueba de contrato —`deployment/tests/version-floors.test.sh`— comprueba que el
instalador, Ansible, el backend y los `package.json` digan lo mismo.

**PostgreSQL 17 no es una recomendación, es un requisito.** El baseline se
publica con `pg_dump` 17 y su cabecera de volcado (formato 1.16) no la sabe leer
un `pg_restore` anterior: con la 16 o menos la instalación no falla al empezar
sino a mitad de la restauración. Por eso lo comprueban el preflight y
`migrate.sh` antes de tocar nada, y el rol de Ansible instala
`postgresql-17` explícitamente en lugar del metapaquete de la distribución.

Debian 13 trae PostgreSQL 17 en sus repositorios. **Debian 12 trae el 15**: ahí
hay que añadir el repositorio PGDG antes de instalar, o usar una base remota que
ya corra la 17. El preflight lo avisa.

## El nombre de la aplicación

Todo el despliegue cuelga de un identificador que se elige al instalar. Si
contestas `AlgoCredito`, el sistema entero queda así:

| | |
|---|---|
| Configuración | `/etc/algocredito/algocredito.env` |
| Releases | `/opt/algocredito/releases`, `current` |
| Datos y subidas | `/var/lib/algocredito` |
| Respaldos | `/var/backups/algocredito` |
| Herramientas | `/usr/local/lib/algocredito` |
| Certificado propio | `/etc/ssl/algocredito` |
| Usuario de sistema | `algocredito` |
| Base de datos | `algocredito`, roles `algocredito_app` y `algocredito_migrator` |
| Servicios | `algocredito-api.service`, `algocredito-backup.timer` |
| Sitio de Nginx | `/etc/nginx/sites-available/algocredito.conf` |
| Cookies de sesión | `algocredito_session`, `algocredito_refresh` |
| Nombre en pantalla | AlgoCredito, en la interfaz, los correos y el doble factor |

El nombre visible y el identificador se preguntan por separado: uno lleva
mayúsculas, tildes y espacios; el otro es a la vez usuario de Linux, nombre de
base de datos y nombre de unidad systemd, así que se limita a letras minúsculas
y números. El instalador propone el identificador a partir del nombre
—`AlgoCredito` → `algocredito`— y deja corregirlo.

### El ancla

Hay un problema de huevo y gallina: la configuración vive en `/etc/<nombre>` y
sin saber el nombre no se puede encontrar. Lo resuelve un archivo diminuto en
una ruta neutra que **no se renombra nunca**:

```
/etc/app-instance.conf
  APP_SLUG=algocredito
  APP_DISPLAY_NAME=AlgoCredito
```

Es lo primero que leen todos los scripts. Sin ancla, una instalación nueva usa
`algocredito`; solo una instalación heredada detectada conserva `algocredito`.

### Lo que no cambia de nombre

- **Los objetos de la base**: ninguna tabla, columna, índice ni función lleva
  el nombre de la aplicación. Solo cambian el nombre de la base y el de los
  roles.
- **Los archivos de migración** (`algocredito_upgrade_NNN_*.sql`): el número es
  lo que importa y el parser lo espera así. Renombrarlos invalidaría las
  huellas SHA-256 de todo lo ya aplicado y detendría el despliegue.
- **Los directorios del repositorio** (`backend/`, `frontend/`, `database/`,
  `deployment/`): son rutas de código fuente, no del servidor instalado.

### Renombrar una instalación existente

No se puede cambiando una variable, y el instalador no lo intenta. Habría que
mover cuatro árboles de directorios, renombrar la base y el usuario de Linux,
reescribir las unidades de systemd y reemitir el certificado, todo sobre un
sistema vivo y con pasos difíciles de deshacer.

El camino soportado es instalar con el nombre nuevo y migrar los datos:

```bash
# En el servidor viejo
sudo /usr/local/lib/algocredito/backup.sh

# En el nuevo, tras instalar con el nombre nuevo
BACKUP="$(sudo find /var/backups/algocredito/database -maxdepth 1 -type f -name '*.dump' -print | sort | tail -1)"
test -n "$BACKUP"
sudo /usr/local/lib/algocredito/restore.sh --test "$BACKUP"   # primero probar
sudo /usr/local/lib/algocredito/restore.sh --into-env /etc/algocredito/migration.env "$BACKUP"
```

### La prueba de restauración

`restore.sh --test` restaura en una base temporal y la descarta. Con PostgreSQL
en esta máquina no necesita nada más, pero **debe ejecutarse con `sudo`**: crea
la base como el usuario del sistema `postgres`, dicho a propósito y no heredado
de quien lanza el script.

Con PostgreSQL en otra máquina hace falta una conexión explícita, porque no hay
socket local ni usuario `postgres` aquí:

```bash
sudo /usr/local/lib/algocredito/restore.sh --test copia.dump --env /etc/algocredito/restore-test.env
```

Ese archivo lleva una sola línea y un rol **con `CREATEDB`** —el de migraciones
es `NOCREATEDB` a propósito, así que no sirve:

```ini
DATABASE_URL=postgresql://<rol-con-createdb>:<clave>@<servidor>:5432/postgres
```

Créalo como root en 0600: lleva una credencial. Si existe, `--test` lo usa sin
que haya que pasar `--env`.

### Con qué rol restaurar

Restaura **siempre con el rol de migraciones**. `pg_restore --no-owner` deja
cada objeto en manos del rol que conecta, así que restaurar como `postgres`
produce una base entera propiedad de postgres: la restauración termina sin un
solo error y la siguiente migración falla con «must be owner of table», ya en
producción. `restore.sh` lo comprueba al terminar y se detiene si no se cumple.

`--into-env` lee la URL del archivo de entorno protegido en vez de recibirla
como argumento. La forma antigua, `--into "$DATABASE_URL"`, sigue funcionando
para automatizaciones existentes, pero deja la contraseña visible en la lista
de procesos (`ps`) y en el historial del shell. En ninguno de los dos casos la
contraseña se escribe en el registro: ahí solo aparecen usuario, servidor,
puerto y base.

`restore.sh` repone los privilegios del rol de runtime al terminar, que es
justo lo que hace falta cuando el rol de destino se llama distinto que el de
origen. Después se apunta el DNS y se retira el servidor viejo.

## Requisitos previos

1. VM Debian 13 recomendada para instalaciones nuevas (Debian 12 sigue
   soportado para infraestructura existente o restricciones validadas), con
   acceso `sudo`.
2. DNS del dominio apuntando a la IP pública de la VM.
3. Puertos 80 y 443 accesibles. El puerto SSH configurado no debe bloquearse.
4. El paquete (`<slug>-<versión>.tar.gz` y su `.sha256`) copiado a la VM y
   extraído.
5. Para base remota: conexión privada o TLS válido, base creada, rol migrador
   con capacidad DDL y rol runtime ya creado.

No instales manualmente Node.js, npm, Ansible, clientes PostgreSQL ni rsync.
El instalador administra esas dependencias. Debian limpio solo debe aportar
`bash`, herramientas base de GNU, APT funcional y acceso a los repositorios.

## Fases de una instalación limpia

1. `install.sh` comprueba el paquete (`SHA256SUMS`) y valida respuestas y
   requisitos externos sin Node.js.
2. `preflight.sh --install` comprueba Debian, disco, puertos y memoria. No exige
   herramientas que todavía instalará el sistema. También detecta locales
   inexistentes sin dejar que sus warnings contaminen comandos posteriores.
3. `bootstrap-install.sh` normaliza NodeSource e instala solo
   `ansible-core`, Python 3, `python3-apt`, rsync y certificados CA.
4. Ansible fija `LANG=C.UTF-8`, elimina `LC_CTYPE` inválidos, crea swap si hace
   falta y aprovisiona Node.js, PostgreSQL, Nginx, ClamAV, usuarios y
   permisos; instala el release del paquete en `/opt/<slug>/releases/<id>`
   (`install-release.sh`, sin compilar), migra y arranca los servicios.
5. Verificación final confirma API, frontend, PostgreSQL, Nginx y scanner.

### Estado y reanudación

`install.sh` guarda `/etc/<nombre>/install-state.json` de forma atómica, modo
`0600`, con estado, release intentado, fechas, última etapa completa/fallida y
esquema antes/después. Estados válidos: `NEW`, `BOOTSTRAPPING`, `INSTALLING`,
`INSTALLED`, `FAILED_PARTIAL` y `UPGRADING`.

Un `.env` o `/etc/app-instance.conf` sin state file no prueba instalación sana:
se clasifica como heredada y debe superar `verify.sh` antes de adoptarse como
`INSTALLED`. Si falla una etapa, queda `FAILED_PARTIAL`; repetir mismo comando
reanuda provisioning idempotente. Secretos aún no materializados en `.env` se
conservan temporalmente bajo `/etc/<nombre>/.install-resume-secrets`, root-only,
y se eliminan por nombre conocido únicamente después de verificación final.

`INSTALLED` se escribe solo tras comprobar esquema exacto, release activo, API,
Nginx, ClamAV y verificación integral. Consulta estado parcial con:

```bash
sudo /usr/local/lib/<slug>/status.sh
```

`--dry-run` termina antes del paso 3. No instala paquetes, no normaliza APT,
no crea swap y no escribe configuración. La lectura de `package.json` y
`package-lock.json` usa Python si existe y un parser `awk` limitado si no.

### Memoria y swap

Con menos de 8 GB de RAM se requieren al menos 3.5 GB de swap. Por defecto:

```ini
MANAGE_SWAP=true
```

Ansible crea `/swapfile` de 4 GB, lo protege en `0600`, lo activa y asegura una
sola entrada en `/etc/fstab`. Nunca sobrescribe un swapfile existente, activo o
inactivo. Si existe pero no aporta capacidad suficiente, se detiene con
instrucciones para corregirlo. PostgreSQL y ClamAV (que carga sus firmas en
memoria) son los que lo necesitan. Usa `MANAGE_SWAP=false` solo si la VM
ya dispone del swap requerido.

### NodeSource heredado

Antes del primer `apt-get update`, el bootstrap elimina definiciones antiguas
de `deb.nodesource.com` en formatos `.list` y `.sources`, y keyrings obsoletos.
El rol Node.js instala después una sola fuente canónica con
`/etc/apt/keyrings/nodesource.asc`. Repetir el proceso no duplica repositorios
ni cambia una configuración ya normalizada.

No ejecutes el backend como `root`. Una instalación nueva crea el usuario de
sistema `algocredito`, sin shell interactivo.

## Instalación más simple

Dentro de la carpeta del paquete extraído:

```bash
sudo ./install.sh
```

Va preguntando lo que necesita, con validación en el momento y valores por
defecto. Un dominio mal escrito o un puerto fuera de rango se rechazan al
teclearlos, no veinte minutos después cuando falla Ansible.

Lo primero que pregunta es el nombre, porque de él cuelga todo lo demás.

### Repetir la misma instalación

```bash
sudo ./install.sh --save-answers ~/instalacion.conf
sudo ./install.sh --answers    ~/instalacion.conf
```

El archivo de respuestas **nunca contiene un secreto**. Las contraseñas de la
base, el pepper de los refresh tokens, la clave de cifrado del doble factor y
el token de arranque se generan en el momento o se piden ocultos, y solo viven
en `/etc/<nombre>/<nombre>.env` con permisos 0640. Un archivo reutilizable con
esos valores dentro acabaría en un repositorio o en un correo.

Durante reanudación tampoco se regeneran: instalador recupera valores ya
creados desde almacén root-only y no los muestra en terminal.

### Sin interacción

```bash
sudo ./install.sh --answers ~/instalacion.conf --non-interactive
```

Falla en vez de preguntar. Los secretos que no se puedan generar solos deben
llegar como variables de entorno.

## Modo Cloud

En `deployment/env/install.conf`:

```ini
DEPLOYMENT_MODE=CLOUD
APP_SLUG=algocredito
APP_DISPLAY_NAME=AlgoCredito
DOMAIN=credito.algoback.com
FRONTEND_API_BASE_URL=https://credito.algoback.com
SUBSCRIPTION_BILLING_AUTHORITY=ALGOBACK
ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=true
ALGOBACK_BILLING_API_BASE_URL=https://api-dgii.algoback.com
ALGOBACK_BILLING_MODAL_BASE_URL=https://api-dgii.algoback.com
DATABASE_MODE=local
```

`DOMAIN` publica Angular. `FRONTEND_API_BASE_URL` publica Node.js y no lleva
`/api`. Instalador genera `runtime-config.json`, CORS exacto, CSP `connect-src`,
cookies `Secure` y certificado SAN para ambos FQDN. Cambiar URL del API exige
editar respuestas y repetir `install.sh`; Angular no se recompila.

El instalador habilita el contrato API W actualizado por defecto en CLOUD y lo
escribe en el archivo de entorno del servicio. Al repetir la instalación conserva
un valor instalado explícito (`true` o `false`); una selección por entorno o
`install.answers` lo reemplaza. Guarda también la opción al exportar respuestas.
Las actualizaciones de releases conservan el archivo de entorno. En Ansible directo,
la variable equivalente es `app_algoback_updated_contract_enabled: true` (booleano).
`false` queda disponible solo para compatibilidad deliberada con proveedores antiguos.

Con autoridad `ALGOBACK`, la API key y el secreto HMAC no se escriben en el
archivo de respuestas. En una instalación no interactiva se entregan como
variables `ALGOBACK_BILLING_API_KEY` y `ALGOBACK_BILLING_HMAC_SECRET`; en un
rerun el instalador conserva los valores root-only existentes. Nginx permite
los orígenes exactos `ALGOBACK_BILLING_API_BASE_URL` y
`ALGOBACK_BILLING_MODAL_BASE_URL` en `connect-src` y `frame-src`, sin
comodines ni ampliar `script-src`. En producción ambos apuntan a
`https://api-dgii.algoback.com`; nunca deben apuntar al frontend
`https://credito.algoback.com`. AlgoBack, en su propio despliegue, debe
permitir en CORS el origen exacto de `DOMAIN`; AlgoCredito no puede configurar
ese servidor.

El reto 3DS de `/pagos-3ds/challenge/*` lo sirve AlgoBack. El iframe exterior puede
navegar desde esa página al ACS bancario. Por la reproducción reportada, la CSP del
frontend permite también **solo** `https://bpd-msc.mycardplace.com` en `frame-src`
cuando la autoridad es ALGOBACK. No se añade a `connect-src`, `script-src` ni
`form-action`, y LOCAL no hereda ese origen. No se utilizan comodines de emisores.

Si AlgoBack crea un iframe bancario hijo, su propio documento HTML debe autorizar
el ACS en su `frame-src` y, si envía un formulario al banco, en su `form-action`.
Su `frame-ancestors`/X-Frame-Options también deben permitir la integración autorizada.
AlgoCrédito no puede reemplazar esas cabeceras remotas. Cardinal, otros emisores y
orígenes futuros no se añaden por inferencia: requieren evidencia y revisión específica.
La plantilla corregida debe aplicarse a la configuración Nginx del frontend por el
operador; publicar únicamente JavaScript no actualiza una CSP instalada anteriormente.

La plantilla Nginx conserva el CSP y los headers también en
`/runtime-config.json`, cuya ubicación reemplaza los headers heredados por
Nginx. Antes de instalar el sitio, Ansible valida la plantilla renderizada
junto con los demás sitios activos; un error conserva el archivo y el enlace
anteriores, detiene la instalación y no recarga Nginx.

El instalador deriva internamente:

```text
DEPLOYMENT_MODE=CLOUD
TENANCY_MODE=MULTI_TENANT
```

El registro SaaS permanece habilitado y el tenant siempre se resuelve desde la
sesión autenticada.

## Modo On-Premises

El instalador deriva:

```text
DEPLOYMENT_MODE=ON_PREMISES
TENANCY_MODE=SINGLE_TENANT
```

Se conserva `tenant_id`, RLS y toda la protección multiempresa. El backend fija
el tenant configurado, oculta suscripción SaaS y bloquea el registro público de
otras empresas.

## PostgreSQL remoto

Configura:

```ini
DATABASE_MODE=remote
REMOTE_APP_DB_ROLE=algocredito_app
```

El instalador solicita ocultamente tres URL distintas:

- `APP_DATABASE_URL`: rol runtime sin DDL ni bypass de RLS.
- `APP_MIGRATION_DATABASE_URL`: rol migrador/propietario del esquema.
- `APP_BACKUP_DATABASE_URL`: rol de solo lectura **con `BYPASSRLS`**.

Los nombres `APP_*` equivalentes siguen aceptados como aliases para
automatizaciones existentes.

Con base local el playbook crea el rol de respaldo por su cuenta. Con base
remota no puede —los roles viven en otro servidor— así que hay que crearlo allí
y pasar su URL. Debe ser un rol distinto del de runtime: si fueran el mismo, la
aplicación entera podría leer las filas de todas las empresas.

```sql
CREATE ROLE algocredito_backup LOGIN PASSWORD '...'
  NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS;
GRANT CONNECT ON DATABASE algocredito TO algocredito_backup;
GRANT USAGE ON SCHEMA public TO algocredito_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO algocredito_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO algocredito_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE algocredito_migrator IN SCHEMA public
  GRANT SELECT ON TABLES TO algocredito_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE algocredito_migrator IN SCHEMA public
  GRANT SELECT ON SEQUENCES TO algocredito_backup;
```

El `FOR ROLE algocredito_migrator` no es opcional: sin él, los privilegios por
defecto solo cubren lo que cree quien ejecuta la sentencia, y el respaldo
perdería el acceso a cada tabla que añada una migración futura.

Sin `BYPASSRLS` el volcado no falla: sale vacío, y eso solo se descubre al
intentar restaurarlo. La instalación lo verifica antes de terminar.

La verificación no se limita a mirar atributos del rol. Ejecuta un `SELECT`
real sobre `public.organizations` bajo RLS, comprueba `SELECT` sobre todas las
tablas y secuencias, rechaza privilegios de escritura, crea un `pg_dump` real
y valida su catálogo con `pg_restore --list`:

```bash
sudo /usr/local/lib/algocredito/verify-backup-access.sh
```

También se ejecuta después de cada migración y antes de activar el release.
Por eso una tabla nueva sin privilegios detiene el despliegue sin sustituir el
release estable. Para una base remota, corrige los grants con el rol
administrador de PostgreSQL usando las sentencias anteriores y vuelve a
ejecutar el despliegue; nunca concedas escritura al rol de respaldo.

También pueden pasarse sin interacción:

```bash
sudo \
  APP_DATABASE_URL='postgresql://algocredito_app:...@db-privada:5432/algocredito' \
  APP_MIGRATION_DATABASE_URL='postgresql://algocredito_migrator:...@db-privada:5432/algocredito' \
  APP_BACKUP_DATABASE_URL='postgresql://algocredito_backup:...@db-privada:5432/algocredito' \
  ./install.sh
```

En producción remota el backend exige TLS y validación del certificado.
PostgreSQL no debe exponerse a Internet; limita `pg_hba.conf` y el firewall a la
red privada de la aplicación.

## Los seis respaldos, que no son lo mismo

«Hacer backup» son seis cosas distintas con riesgos distintos. Mezclarlas es lo
que hace creer que hay una copia cuando falta la mitad.

| # | Qué | Cuándo | Dónde | Secretos |
|---|---|---|---|---|
| 1 | Previo a la actualización | antes de migrar, en cada `update.sh` con migraciones (o `--backup`) | `/var/backups/<slug>/<fecha-id>/` | sí, ver abajo |
| 2 | Base de datos, periódico | temporizador diario | `/var/backups/<slug>/database/` | no |
| 3 | Documentos privados | temporizador diario | `/var/backups/<slug>/files/` | no |
| 4 | Configuración y secretos | solo con el previo (1) | junto al previo | **sí** |
| 5 | Copia fuera del servidor | tu herramienta | fuera | depende de ti |
| 6 | Prueba de restauración | a mano | base temporal | no |

**1 — Previo a la actualización.** Volcado completo, `configuration.tar.gz` y
`metadata.json`, con `SHA256SUMS`. Se valida con `pg_restore --list` *antes* de
tocar la base: una actualización no migra sin un respaldo comprobado.

**2 y 3 — Periódicos.** Los hace `backup.sh` desde el temporizador. Retención
local de 7 días: es la red corta, para deshacer un error reciente sin salir del
servidor. **No llevan secretos**, y es deliberado — son los que más se copian a
otro sitio.

**4 — Configuración y secretos.** `configuration.tar.gz` contiene
`/etc/<slug>`: la credencial de PostgreSQL, el secreto de firma de tokens y la
clave de cifrado del segundo factor. En el servidor, en `0600` de root, es
razonable: quien pueda leerlo ya tiene la máquina.

Lo que no es razonable es sacarlo así. Para cifrarlo:

```bash
sudo APP_BACKUP_ENCRYPT_CMD='age -r age1tuclavepublica' ./update.sh --backup
```

El comando recibe el archivo por la entrada estándar y escribe el cifrado por
la salida: sirve `age`, `gpg --encrypt`, o un cliente de KMS. Si falla, la
actualización **se detiene** en vez de dejar el archivo en claro haciendo creer
que está protegido. Sin configurar, no se cifra y se avisa cada vez.

No se elige la herramienta por ti: la gestión de claves es tuya, y una que no
controles es peor que ninguna.

**5 — Fuera del servidor.** No está integrada con ningún proveedor a propósito,
y la arquitectura no lo impide. Un respaldo que solo vive junto a la base no
protege del caso peor, que es perder el servidor entero. Los manifiestos
`.sha256` usan **nombres relativos**, así que el par archivo + comprobante se
puede mover a cualquier parte y verificarse desde su propio directorio:

```bash
cd /donde/lo/copiaste && sha256sum --check copia.dump.sha256
```

Antes guardaban la ruta absoluta y comprobar un archivo movido fallaba aunque
estuviera intacto.

**6 — Prueba de restauración.** Ver más arriba. Un respaldo sin restauración
probada no es un respaldo, y `status.sh` lo dice mientras siga sin probarse.

## Migraciones y compatibilidad hacia atrás

El despliegue migra la base **antes** de activar la aplicación nueva. Entre
esos dos pasos —y durante todo un rollback— la aplicación anterior sigue
corriendo contra la base ya migrada.

De ahí el contrato: **una migración que se aplica en un despliegue normal tiene
que ser compatible con la release anterior.** Si borra una columna que el
código de antes todavía lee, el rollback deja de ser una salida: se puede
volver a la aplicación anterior, pero ya no funciona, y PostgreSQL no se
revierte.

`migrate.sh` rechaza en las migraciones pendientes: `DROP TABLE`, `DROP
COLUMN`, `RENAME COLUMN`, `ALTER TABLE ... RENAME TO`, `TRUNCATE`, `DROP TYPE`
y `DROP SCHEMA`.

No rechaza `ADD COLUMN`, `CREATE TABLE`, `CREATE INDEX`, `DROP CONSTRAINT`
seguido de volver a añadirla, ni `SET NOT NULL`: eso es expand/contract, que es
la forma correcta.

Para retirar algo, dos despliegues:

1. **Expand.** Añade lo nuevo y escribe en ambos sitios. Compatible.
2. **Contract.** En el despliegue siguiente, cuando ninguna versión en marcha
   usa lo viejo, retíralo.

Si una migración necesita de verdad parar el servicio, se declara:

```sql
-- migration-window: maintenance
```

`migrate.sh` no la aplicará sola; hay que ejecutarla a mano con el servicio
detenido. Declararlo cuesta una línea; el problema era que no había forma de
distinguir una cosa de la otra.

## Verificaciones que no pueden escribir

Cada migración trae su `algocredito_verify_NNN_*.sql`, y se ejecutan
automáticamente tras migrar, sobre la base de producción. Cada una declara en
su cabecera qué hace:

```sql
-- verify-mode: read-only   -- no escribe; se ejecuta en producción
-- verify-mode: fixtures    -- escribe filas de prueba; NO se ejecuta aquí
```

De las 58 actuales: **49 de solo lectura, 9 de fixtures**. La clasificación no
se dedujo del texto — se ejecutaron todas contra una base real bajo
`default_transaction_read_only = on` para ver cuáles intentaban escribir.

La declaración no es la protección. Las de solo lectura se ejecutan dentro de
una transacción de solo lectura, y eso lo impone PostgreSQL: se comprobó que
detiene `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `MERGE`, `CREATE`, `ALTER`,
`DROP`, un `DO` con un `INSERT` dentro y un `DO` con `EXECUTE` dinámico. Antes
la decisión la tomaba una expresión regular que no veía ninguno de los cinco
últimos.

## Versiones

Backend y frontend **se versionan por separado**. Llevan ritmos distintos y no
tienen por qué coincidir; exigirlo obligaría a subir versiones falsas solo para
poder desplegar. La versión del producto es la del backend, y `.release.json`
registra las dos.

Lo que sí se comprueba, y detiene el empaquetado, es que **cada componente
cuadre consigo mismo**: `npm ci` lee el `package-lock.json`, así que un lock
que declara otra versión instala un árbol que dice algo distinto de lo que se
compiló. Al sincronizarlos se toca solo el campo de versión — nunca las
dependencias.

No hay versión manual en el servidor: el release se llama
`<versión>-<huella>` y su `RELEASE.json` dice qué lleva. Dos paquetes con la
misma versión y contenido distinto tienen `releaseId` distinto, así que nunca
se confunden; aun así, `package-release.sh` no reemplaza un archivo publicado
con otro contenido sin `--force`.

## Respaldos: aviso, no bloqueo

Ni `preflight.sh` ni `verify-installation.sh` detienen nada si el temporizador
de respaldo no existe o está deshabilitado. Avisan. Llevar los respaldos a
nivel de máquina virtual con otra herramienta es una decisión legítima y no le
corresponde a un script tomarla.

La regla que sí se mantiene es que **los dos clasifiquen igual**. Antes
`preflight.sh` avisaba y `verify-installation.sh` abortaba, y como este último
corre *después* de migrar y activar, el despliegue avanzaba, tocaba la base y
entonces se declaraba fallido por algo que se sabía media hora antes. El
rollback devuelve la aplicación anterior; la base ya está migrada.

## Quién compila y quién ejecuta

Se compila en tu equipo, con tus herramientas, y en ningún otro sitio. El
servidor solo ejecuta: no tiene compiladores, Chromium ni un usuario de
compilación, y no ejecuta `npm ci` ni scripts de ciclo de vida de paquetes
(las dependencias llegan instaladas y `package-release.sh` exige que ninguna
los necesite). Un paquete comprometido del árbol de npm no corre como root ni
como el usuario de la aplicación al instalar.

| Identidad | Qué hace | Qué alcanza |
|---|---|---|
| tu equipo | pruebas, build y `package-release.sh` | el repositorio |
| `<slug>` | ejecuta la API | el entorno, la base y los documentos privados |

## HTTPS

Con Certbot:

```ini
CERTBOT_ENABLED=true
CERTBOT_EMAIL=admin@miempresa.com
CERTBOT_STAGING=false
```

Para probar primero sin consumir límites de Let's Encrypt:

```ini
CERTBOT_STAGING=true
```

Con certificado ya administrado:

```ini
CERTBOT_ENABLED=false
TLS_CERTIFICATE_PATH=/etc/ssl/algocredito/fullchain.pem
TLS_PRIVATE_KEY_PATH=/etc/ssl/algocredito/privkey.pem
```

Nginx es el único punto público. La API escucha exclusivamente en
`127.0.0.1:3000`.

## Qué instala

```text
/etc/algocredito/
  algocredito.env         root:algocredito 0640
  migration.env           root:root       0600
  install.answers         root:root       0600 (sin secretos)
/opt/algocredito/
  releases/<id>/          backend/, frontend/, database/, .release.json, .ready
  current  -> releases/<id>   en servicio (systemd: current/backend, Nginx: current/frontend)
  previous -> releases/<id>   destino de rollback.sh
  history.jsonl           una línea por activación o rollback
  shared/                 platform.json (huella de la plataforma aplicada)
/var/lib/algocredito/
  private-files/          archivos privados
  tmp/                    escaneo
/var/log/algocredito/
  updates.jsonl           versión, fecha, operador y resultado
/var/backups/algocredito/
  <fecha-id>/
    postgresql.dump
    configuration.tar.gz
    metadata.json
    SHA256SUMS
/usr/local/lib/algocredito/
  update.sh  rollback.sh  status.sh  verify.sh  backup.sh  restore.sh
  migrate.sh  preflight.sh  install-release.sh  activate-release.sh  …
  (installed-scripts.list)  lib/  components/  platform/
```

Además instala:

- `algocredito-api.service`.
- sitio Nginx y cabeceras de seguridad.
- ClamAV y actualización de firmas.
- logrotate.
- UFW opcional.
- Node.js del major configurado.

## Migraciones

En una base realmente vacía se verifica `algocredito_baseline.json` y se
restaura directamente `algocredito_baseline_vNNN.backup` en una transacción.
Fresh install registra una sola entrada `baseline_vNNN`; no recorre ni finge
90 upgrades históricos. En una base existente:

1. Si falta ledger, solo se reconoce v1 original cuando su firma estructural
   coincide; entonces 002 crea filas v1 y v2. Otros esquemas se rechazan.
2. Se valida ledger y se comprueba que archivos 002 a versión objetivo sean
   únicos y continuos antes de ejecutar SQL.
3. Solo se ejecutan upgrades pendientes, en orden numérico. Cada preflight
   `algocredito_preflight_NNN_*.sql` se ejecuta en modo solo lectura antes de
   su upgrade; 037, 038 y 041 son excepciones históricas con tablas temporales
   no persistentes.
4. Se comprueba la huella SHA-256 de cada migración ya aplicada. Si el archivo
   cambió después de correr, el despliegue se detiene: la base no tiene ese
   cambio y este script no reejecuta migraciones.
5. Se verifica esquema final. Desde 137, también cada versión al aplicarla.
6. Se comprueba que la secuencia no tenga huecos desde 1 o desde baseline.
7. Un conflicto detiene el despliegue; nunca modifica datos para “resolverlo”.
8. Se otorgan privilegios mínimos al rol runtime.

Las migraciones no se revierten automáticamente. Son append-only. Un cambio
destructivo sigue bloqueado en rolling deploy. Para una base histórica como
v55, usa backup verificado y ventana explícita:

```bash
sudo ./update.sh --maintenance-window
```

Script detiene API después del backup, demuestra estado inactivo y permite el
upgrade destructivo. Si falla sin que el esquema avance, reinicia el release
anterior. Si PostgreSQL ya avanzó, mantiene el API detenido: no ejecuta código
anterior potencialmente incompatible ni revierte automáticamente la base. Se
corrige hacia delante o se restaura el backup tras una decisión operativa.

### Caso histórico 056

`algocredito_upgrade_056_operational_type_separation.sql` separa numeración de
ingresos y egresos. Primero copia `prefix`/`next_value` hacia
`prefix_income`/`next_income_value` y crea equivalentes de egreso; luego elimina
columnas legacy. En una base v55 real debe ejecutarse bajo mantenimiento porque
release anterior todavía puede leerlas. Rollback de aplicación no reconstruye
columnas eliminadas: recuperación segura es backup previo o forward-fix.

### Diagnóstico y resumen de migraciones

Cada ejecución escribe un resumen sanitizado en
`/var/log/<slug>-migrations/latest.json` y detalle root-only `0600` en el mismo
directorio. El JSON conserva versión anterior/posterior, migración intentada,
versiones confirmadas, etapa fallida y `releaseActivated: false`. Nunca guarda
URLs, contraseñas ni variables de entorno.

Diagnóstico read-only:

```bash
sudo /usr/local/lib/algocredito/migrate.sh --diagnose \
  /opt/algocredito/current/database
```

`--verify-only` comprueba la versión final ya registrada. No aplica
migraciones, privilegios ni activa releases. Una tarea Ansible fallida muestra
el resumen; no afirma que PostgreSQL quedó igual sin comparar ambas versiones.

Fresh install no ejecuta 056. Baseline v91 ya contiene solo modelo final y CI
demuestra equivalencia contra cadena histórica completa.

### Verificación

Cada migración trae un `algocredito_verify_NNN_*.sql` junto a ella. Antes nadie
los ejecutaba, y el despliegue daba por buena una migración que hubiera quedado
a medias. `migrate.sh` verifica la versión final **antes** de activar el
release. Desde v137, además verifica cada nueva migración inmediatamente.
Los verificadores históricos hasta v136 no comparten contrato temporal:
algunos dependen de columnas futuras y otros describen reglas sustituidas.
La matriz valida por separado la historia estructural completa.

Para auditar una base ya migrada sin aplicar nada:

```bash
sudo /usr/local/lib/algocredito/migrate.sh --verify-only
```

Nueve de esas verificaciones insertan filas de prueba para ejercitar el
esquema, y cuatro ni siquiera las revierten. Ejecutarlas contra datos reales
dejaría clientes o sucursales inventados entre los de verdad, así que el script
las detecta y las salta diciendo por qué.

### Por qué las migraciones no van en una transacción

`migrate.sh` ejecuta cada archivo con `psql -f`, sin `--single-transaction`.
No es un descuido: la migración 086 usa `CREATE INDEX CONCURRENTLY`, que
PostgreSQL prohíbe dentro de una transacción. Envolverlas rompería el
despliegue y dejaría índices inválidos.

Una prueba de contrato lo impide. Si necesitas atomicidad en una migración
concreta, escribe el `BEGIN`/`COMMIT` dentro de su propio archivo, como hacen
las demás.

## Comprobar el anfitrión antes de nada

```bash
sudo ./deployment/scripts/preflight.sh --update   # antes de actualizar
sudo ./deployment/scripts/preflight.sh --install  # antes de instalar
```

`update.sh` lo ejecuta solo, antes de instalar nada. Se puede correr aparte para
saber si la máquina está lista sin comprometerse a nada.

Cada comprobación corresponde a un fallo que ocurrió de verdad y costó tiempo
diagnosticar. Vivían como prosa en las guías de instalación manual, donde había
que acordarse de leerlas:

| Comprueba | Por qué |
|---|---|
| Swap ≥ 3.5 GB si hay menos de 8 GB de RAM | En instalación Ansible crea 4 GB si `MANAGE_SWAP=true`; en actualización la ausencia bloquea antes de migrar |
| Espacio en `/opt`, `/var/lib`, `/var/backups` | El release nuevo y el respaldo no caben, y el fallo llega tarde |
| Puertos 3000 y 5432 solo en loopback | Nginx debe ser el único punto público |
| Node.js major esperado | El paquete declara el major con que se probó; otro distinto arranca y falla después |
| `clamdscan` responde | Si no, **toda** subida de archivos falla sin decir que la causa es el antivirus |
| Huecos en `schema_migrations` | El backend se niega a arrancar, pero solo lo descubres tras activar |
| Reloj sincronizado | Un reloj desviado invalida tokens y firmas M2M |
| Consta una prueba de restauración | Un respaldo que nadie restauró nunca es una suposición |

Distingue **BLOQUEO** de **AVISO** a propósito. Un bloqueo detiene el
despliegue; un aviso solo informa. Si todo bloqueara, alguien acabaría
desactivando el guardián entero para seguir adelante con una advertencia menor,
y entonces deja de guardar nada.

## Actualizar

Aplicación y plataforma van por caminos distintos:

| Capa | Qué incluye | Cómo se cambia |
|---|---|---|
| Aplicación | backend, frontend, esquema (migraciones), scripts de operación | `update.sh` |
| Plataforma | PostgreSQL 17, Nginx, systemd, certificados/Certbot, ClamAV, Node.js, paquetes del SO, configuración base | `install.sh` (Ansible, idempotente) |

`install.sh` sigue siendo el orquestador completo: instalación nueva,
recuperación, plataforma y aplicación. Repetido sobre un servidor instalado es
una actualización completa que reutiliza todos los secretos.

### Publicar una versión

En tu equipo:

```bash
./deployment/scripts/set-version.sh 1.3.6     # package.json, locks, build-info.ts, PROJECT_STATE
./deployment/scripts/package-release.sh       # artifacts/algocredito-1.3.6.tar.gz + .sha256
```

`set-version.sh` cambia la versión en los sitios donde vive y comprueba que
queden coherentes. Commit, etiqueta y push son decisión tuya y no afectan al
paquete. Volver a empaquetar la misma versión con contenido distinto se niega
(el archivo ya existe con otra huella) salvo `--force`; lo correcto es subir la
versión.

### Instalar o actualizar desde el paquete

```bash
sha256sum --check algocredito-<versión>.tar.gz.sha256
tar -xzf algocredito-<versión>.tar.gz && cd algocredito-<versión>
sudo ./update.sh                    # o, en un servidor nuevo: sudo ./install.sh
```

La firma y su clave solo se necesitan si se eligió publicar paquetes firmados;
el instalador las verifica automáticamente. Para el flujo simple no hay que
crear, copiar ni configurar claves.

También sin extraer: `sudo /usr/local/lib/algocredito/update.sh
~/algocredito-<versión>.tar.gz`. El `./update.sh` del paquete pasa por el
`update.sh` instalado, que verifica el paquete y relanza el que trae el
paquete. Un servidor con 1.3.5 o anterior no tenía `update.sh` instalado: la
primera vez se usa el del paquete (salvo que el servidor confíe en una clave de
firma) y desde entonces queda instalado.

### Qué hace `update.sh`

1. Comprueba el paquete contra `SHA256SUMS` y toma un cerrojo exclusivo.
2. Comprueba Node.js, PostgreSQL, Nginx y ClamAV; rechaza un paquete cuyo
   esquema es más antiguo que la base; ejecuta `preflight.sh --update`.
3. Adopta una sola vez el layout por componente de versiones anteriores.
4. Si el release ya está activo: verifica, sincroniza scripts y registra
   `NO_CHANGE`.
5. Copia el paquete a `releases/<id>` sin tocar `current`
   (`install-release.sh`): comprueba dependencias, aplica permisos
   (`finalize-release.sh`) y marca `.ready`.
6. Si hay migraciones pendientes (o `--backup`): respaldo de PostgreSQL y
   `/etc/<slug>`, validado con `pg_restore --list` y SHA-256.
7. Aplica solo migraciones pendientes y verifica el esquema.
8. Mueve `current` (rename atómico), reinicia el API, recarga Nginx.
9. Exige health check y que Nginx sirva el `index.html` nuevo.
10. Sincroniza `/usr/local/lib/<slug>`, aplica retención (`current`,
    `previous` y los `APP_KEEP_RELEASES`=3 más recientes) y registra el
    resultado en `/var/log/<slug>/updates.jsonl`.

Si algo falla antes de activar, `current` no cambia. Si falla después y no se
migró, vuelve solo al release anterior y lo verifica. Si el esquema ya avanzó,
no vuelve atrás (la versión anterior no lo conoce): lo dice, conserva el
respaldo y se corrige con un paquete nuevo. PostgreSQL nunca se revierte solo.

Si el paquete trae cambios de Ansible o plantillas (`platform.json` difiere),
`update.sh` lo avisa y pide `install.sh --answers …` para aplicarlos.

### Compatibilidad aplicación ↔ PostgreSQL

`RELEASE.json` declara `minimumSchemaVersion`/`maximumSchemaVersion` (por
defecto la migración más alta del paquete). `update.sh` migra antes de activar,
así que el backend nuevo siempre arranca sobre su esquema. `rollback.sh` lee
`schema_migrations` y solo vuelve a una versión cuyo rango incluye el esquema
aplicado, salvo `--allow-newer-schema`.

### Layout de releases

```text
/opt/<slug>/
  releases/<id>/    un release completo: backend/, frontend/, database/
  current  -> releases/<id>     (systemd: current/backend, Nginx: current/frontend)
  previous -> releases/<id>
  history.jsonl
```

Cambiar de versión es mover `current` con un `rename(2)`. Un release no se
modifica después de instalado.

**Adopción del layout anterior.** Las instalaciones con `backend/current`,
`frontend/current` y `database/applied` se adoptan en la primera ejecución de
`update.sh`: se copia lo activo a `releases/<id>` sin moverlo (el API en marcha
tiene módulos cargados desde ahí), `current` apunta a ese release y
`backend/current`/`frontend/current` pasan a enlazar `current/backend` y
`current/frontend`. La unidad systemd y Nginx instalados siguen funcionando;
las plantillas nuevas se aplican la próxima vez que se ejecute `install.sh`.

### Cambiar de Node.js

```ini
NODE_MAJOR=26
```

Actualiza `deployment/env/install.conf` y ejecuta `install.sh`; Ansible cambia
Node.js y registra el major administrado. No se permite una versión menor de 24.
El paquete declara el major con que se probó y `update.sh` se niega si el del
servidor no lo cumple.

## Verificar

El instalador verifica al final. También puede ejecutarse manualmente:

```bash
sudo EXPECTED_NODE_MAJOR=24 \
  ./deployment/scripts/verify.sh
```

La verificación comprueba:

- Debian y Node.js.
- permisos de secretos.
- `systemd`, Nginx y ClamAV.
- escucha exclusiva en loopback.
- healthcheck directo y HTTPS.
- smoke test del frontend Angular y API.
- acceso PostgreSQL runtime.
- escaneo real con `clamdscan` como usuario `algocredito`.
- release activo.
- modalidad Cloud/On-Premises reportada por el backend.

Comandos de diagnóstico:

```bash
sudo ./deployment/scripts/status.sh
sudo systemctl status algocredito-api nginx clamav-daemon postgresql
sudo journalctl -u algocredito-api -n 200 --no-pager
sudo journalctl -u clamav-daemon -n 100 --no-pager
sudo nginx -t
sudo -u algocredito clamdscan --no-summary --stream /ruta/a/archivo-de-prueba
```

Fallos habituales de ClamAV:

- firmas aún no descargadas;
- `clamav-daemon` detenido;
- `LocalSocket` configurado en `clamd.conf` ausente;
- usuario `algocredito` sin grupo `clamav`;
- directorio temporal inaccesible;
- tamaño mayor que `StreamMaxLength`;
- timeout de escaneo.

El playbook configura y prueba estos puntos.

### Validación ClamAV aplicada

Ansible instala `clamav`, `clamav-daemon`, `clamav-freshclam` y `clamdscan`.
No supone una ruta de socket: lee `LocalSocket` desde
`/etc/clamav/clamd.conf`, la valida y la guarda en el entorno del backend.

En Debian, systemd puede omitir `clamav-daemon` cuando falta la familia de
firmas `main`, aunque `daily` ya exista. Por eso el role no usa `daily` como
única señal de preparación ni espera el socket antes de revisar las condiciones
del servicio.

También:

- agrega `algocredito` al grupo `clamav`;
- configura socket `0660`, límites de archivo y timeouts;
- exige bases `main.cvd|main.cld` y `daily.cvd|daily.cld` legibles y no vacías;
- si falta cualquiera, detiene temporalmente `clamav-freshclam`, ejecuta una
  descarga inicial controlada y reintenta locks temporales;
- inicia `clamav-daemon` solamente después de validar ambas familias de firmas;
- mantiene activo `clamav-freshclam`;
- valida sobre `daily` la antigüedad máxima de 72 horas (`main` cambia con
  menor frecuencia y su fecha no mide vigencia);
- detecta `LocalSocket` directamente desde `clamd.conf`, sin asumir `/run` ni
  `/var/run`;
- ante fallo muestra `systemctl status`, `ConditionResult`, journal, estado de
  `main`/`daily` y socket detectado antes de detener la instalación;
- prueba acceso a almacenamiento privado y temporal;
- analiza un archivo limpio como el usuario de la aplicación;
- crea y detecta un EICAR controlado;
- elimina ambos archivos de prueba incluso si ocurre un error.

La advertencia de que el motor empaquetado por Debian no coincide con la
última versión upstream no falla por sí sola. Fallan firmas ausentes/vencidas,
daemon o socket indisponible, permisos incorrectos, archivo limpio rechazado o
EICAR no detectado. En un segundo pase sano no se repite la descarga inicial.

Variables:

```env
MALWARE_SCANNER=clamdscan
CLAMAV_CONFIG_PATH=/etc/clamav/clamd.conf
CLAMAV_SOCKET=/ruta/detectada/por/ansible
CLAMAV_DATABASE_PATH=/var/lib/clamav
CLAMAV_MAX_SIGNATURE_AGE_HOURS=72
MALWARE_SCAN_TIMEOUT_MS=30000
```

Healthcheck específico:

```bash
curl --fail https://algocredito.miempresa.com/api/health/scanner
```

Producción funciona en modo fail-closed. Socket ausente, daemon detenido,
permisos incorrectos, firmas ausentes o vencidas, timeout y errores internos
rechazan la carga. El archivo temporal se elimina y nunca se activa como
documento válido. Usuario recibe mensaje controlado; detalles quedan en:

```bash
sudo journalctl -u algocredito-api -g clamav --no-pager
```

Control Plane consulta `GET /internal/platform/operations/health` con firma M2M.
Respuesta contiene solo disponibilidad, latencia, almacenamiento agregado,
salud de jobs, fechas de backup/restore, release y esquema DB. No expone rutas,
URLs internas, credenciales, errores crudos, tenants ni información financiera.

## Rollback

```bash
sudo /usr/local/lib/algocredito/rollback.sh             # a la versión anterior
sudo /usr/local/lib/algocredito/rollback.sh --list      # releases disponibles
sudo /usr/local/lib/algocredito/rollback.sh --target <id>
```

Valida que el release esté completo, Nginx y la compatibilidad de esquema;
mueve `current` atómicamente y deja el desplazado como `previous` (repetirlo
deshace el rollback). Si el objetivo no inicia o no pasa las verificaciones,
restaura el que estaba activo.

El rollback no revierte PostgreSQL. Antes de publicar una migración
incompatible con la versión anterior planifica una corrección hacia delante.

### Restauración PostgreSQL: solo intervención controlada

Cada actualización con migraciones genera:

```text
/var/backups/algocredito/<fecha-id>/postgresql.dump
/var/backups/algocredito/<fecha-id>/configuration.tar.gz
/var/backups/algocredito/<fecha-id>/metadata.json
/var/backups/algocredito/<fecha-id>/SHA256SUMS
```

Antes de restaurar:

1. Detén escrituras y conserva una copia del estado fallido.
2. Verifica `SHA256SUMS`.
3. Revisa qué migraciones aparecen en `schema_migrations`.
4. Confirma que restaurar no eliminará operaciones válidas posteriores.
5. Restaura primero en otra base y ejecuta `verify.sh`.

No ejecutes `pg_restore --clean` directamente sobre producción sin ese análisis.

## Respaldos y prueba de restauración

El respaldo nocturno lo ejecuta `algocredito-backup.timer` a las 02:15 hora del
servidor, con dispersión de hasta quince minutos. Escribe base de datos y
documentos privados en `/var/backups/algocredito` y deja el resultado en
`/var/lib/algocredito/backup-status.json`, que la aplicación lee para su
checklist de producción.

```bash
sudo systemctl list-timers algocredito-backup.timer  # cuándo corre
sudo journalctl -u algocredito-backup -n 50          # qué pasó la última vez
sudo /usr/local/lib/algocredito/backup.sh            # forzar uno ahora
sudo /usr/local/lib/algocredito/verify-backup-access.sh # rol, RLS y dump real
```

`enabled` solo indica que el temporizador está programado. La verificación de
instalación exige además que esté activo, ejecuta el servicio una vez y valida
su exit code y `lastBackupOk`; warnings legítimos en stderr no convierten un
comando exitoso en fallo.

### Probar la restauración

Un respaldo que nadie ha restaurado nunca es una suposición. `--test` restaura
en una base temporal, comprueba que el esquema llegó completo, la descarta y
sella la fecha en el archivo de estado:

```bash
sudo -u algocredito /usr/local/lib/algocredito/restore.sh --test \
  /var/backups/algocredito/<fecha>/algocredito.dump
```

No toca la base real. `preflight.sh` avisa mientras no conste ninguna prueba.

### Restaurar de verdad

```bash
sudo /usr/local/lib/algocredito/restore.sh --into-env /etc/algocredito/migration.env <archivo.dump>
```

Exige escribir `RESTAURAR` a mano. Sobrescribe los datos y no se puede deshacer.

Después de restaurar, el script **repone los privilegios del rol de runtime**.
Hace falta porque `pg_restore` corre con `--no-privileges`: el dump trae los
`GRANT` del servidor de origen, cuyos roles pueden no existir aquí, y
restaurarlos falla o concede de más. El precio es que la base queda sin ningún
permiso para la aplicación, y el síntoma es `permission denied for table
schema_migrations` al arrancar el backend, **después** de una restauración que
terminó sin errores.

Si no puede determinar `APP_DB_ROLE`, avisa y no concede nada: conceder a un
rol adivinado sería peor.

## Production Readiness Gate

Antes de publicar o después de instalar:

```bash
sudo /usr/local/lib/algocredito/production-readiness.sh
```

Cualquier `FAIL` devuelve código no cero. Matriz limpia Debian 12/13, QEMU y
tabla de incidentes cubiertos: [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md).

## Instalación manual, sin Ansible

Los scripts y una instalación a mano producen el mismo resultado: misma
estructura, mismo usuario de servicio, mismos archivos de entorno. `update.sh`
no depende de Ansible: solo exige Debian 12/13, el usuario `algocredito`,
`/opt/algocredito` y los archivos de `/etc/algocredito`.

Incluso sin Ansible, toda actualización debe pasar por el orquestador instalado:

```bash
sudo ./update.sh
```

No ejecutes por separado copia, respaldo, migraciones, activación ni reinicio:
`update.sh` aplica el cerrojo, las comprobaciones de compatibilidad y salud, y
define qué hacer si algo falla.

Para que un servidor manual gane las herramientas, cópialas una vez (lista
única en `scripts/installed-scripts.list`):

```bash
sudo install -d -o root -g algocredito -m 0750 /usr/local/lib/algocredito
sudo install -o root -g algocredito -m 0750 \
  deployment/scripts/{activate-release,backup,finalize-release,install-release,migrate,preflight,production-readiness,restore,rollback,status,update,verify,verify-backup-access,verify-installation}.sh \
  /usr/local/lib/algocredito/
# lib/, components/ y platform/ los copia update.sh; las unidades son plantillas Jinja (install.sh).
```

## Estado

```bash
sudo /usr/local/lib/algocredito/status.sh
```

Muestra estado de instalación, aplicación (release actual/anterior, esquema y
compatibilidad), backend (servicio, health), frontend, respaldos, plataforma y
las últimas actualizaciones. No muestra secretos.

## Validación después de reiniciar Debian

```bash
sudo reboot
# Después de reconectar:
sudo /usr/local/lib/algocredito/status.sh
sudo /usr/local/lib/algocredito/verify.sh
```

`algocredito-api`, Nginx, ClamAV y freshclam están habilitados por systemd. La
verificación falla si cualquiera no regresó correctamente.

## Pruebas del proceso de despliegue

Todas se ejecutan desde la raíz del proyecto, sin tocar nada instalado:

```bash
for t in deployment/tests/*.test.sh; do bash "$t" || break; done
```

Las principales:

- `update-rollback.test.sh` — paquete íntegro y alterado, adopción del layout
  anterior, actualización sin y con migraciones, relanzado desde `.tar.gz`,
  vuelta automática frente a `not_safe`, paquete más antiguo rechazado,
  rollback, deshacer, `--list` y retención.
- `install-package.test.sh` — `install.sh` toma versión y release de
  `RELEASE.json` y rechaza un paquete alterado.
- `failure-paths.test.sh` — cada fallo antes de activar deja `current` igual.
- `fresh-install.test.sh` — restaura el baseline actual y confirma ledger único,
  hash, versión y cero datos operativos.
- `migration-matrix.test.sh` — bases v55, v56, v81 y v91, rolling/maintenance,
  huecos, checksum alterado y equivalencia estructural baseline ↔ historia.
- `upgrade-001-current.test.sh` y `upgrade-NNN-MMM.test.sh` — `migrate.sh` real
  con rol migrador sobre PostgreSQL efímero.

`deployment-contract.test.sh` no prueba comportamiento: prueba que las
decisiones difíciles siguen tomadas. Cada aserción corresponde a algo que se
rompió una vez —migraciones envueltas en una transacción, la mora escrita como
cero, el respaldo apuntando a una ruta inexistente, `EXPECTED_SCHEMA_VERSION`
por delante del esquema— y que volvería a romperse sin un guardián.
`install-flow.test.sh` ejecuta instalaciones secas con respuestas y confirma
los orígenes AlgoBack. `nginx-render.test.sh` renderiza la CSP con Jinja2 cuando
está disponible. `production-readiness-contract.test.sh` protege el gate de
CSP, headers de seguridad y Nginx.

En una VM Debian descartable debe completarse además esta matriz real:

1. Instalar una versión A desde su paquete.
2. Actualizar a B y confirmar `SUCCESS`.
3. Alterar un archivo del paquete C y confirmar que se rechaza y B sigue activa.
4. Añadir una migración deliberadamente inválida y confirmar que B sigue activa.
5. Instalar un backend que termina al iniciar y confirmar la vuelta a B.
6. Validar que `nginx -t` inválido y `clamav-daemon` detenido abortan antes de activar.
7. Ejecutar `rollback.sh`, reiniciar Debian y correr `status.sh`/`verify.sh`.
8. Ejecutar dos veces el mismo paquete y confirmar `NO_CHANGE`.

No realices inyección de fallos en un servidor con datos reales.

## Ejecutar Ansible directamente

El instalador es la vía recomendada. Para administración avanzada:

```bash
cd deployment/ansible
ansible-galaxy collection install -r requirements.yml
ANSIBLE_CONFIG=ansible.cfg ansible-playbook \
  -i inventory/localhost.ini site.yml \
  --extra-vars @/ruta/segura/vars.json
```

`group_vars/all.example.yml` documenta las variables públicas. No guardes
secretos reales en Git.

## Síntomas conocidos y su causa real

Cada fila costó una tarde de diagnóstico en un despliegue real. La columna de
la derecha dice dónde vive la corrección para que no vuelva a ocurrir.

| Síntoma | Causa real | Dónde está resuelto |
|---|---|---|
| ClamAV: `Not a regular file ERROR` | `--fdpass` no funciona dentro del *mount namespace* del servicio endurecido | `--stream` en el código; prueba de contrato impide volver a `--fdpass`. No se debilita el sandbox |
| Tests de Zod: `DATABASE_URL` / `JWT_SECRET` undefined | El entorno de test no se inyectó | `build-artifact.sh` pasa las variables explícitamente al build |
| El CSS no carga y la consola culpa a la CSP | El build metió `onload` en línea en el HTML | `build-artifact.sh` rechaza el build si aparece `onload=` o `media="print"` |
| `permission denied for table schema_migrations` tras restaurar | `pg_restore --no-privileges` borra los `GRANT` del rol de runtime | `restore.sh --into-env` los repone al terminar |
| El backend se niega a arrancar tras migrar | Hueco en `schema_migrations`, o `EXPECTED_SCHEMA_VERSION` por delante del esquema | `migrate.sh` detecta huecos; `update.sh` escribe la versión esperada desde el release; una prueba de contrato exige que el valor por defecto coincida con la última migración |
| El build de Angular muere sin explicación en el servidor | OOM al compilar en una VM de 4 GB | El servidor ya no compila: `package-release.sh` en tu equipo |
| Ansible muestra solo `rc=1` al compilar | El build en el servidor descartaba su salida al fallar | El servidor ya no compila; el log del build queda en tu terminal |
| `npm ci` o ChromeHeadless fallan en el servidor | Lockfile ilegible, Chromium ausente, red caída al instalar dependencias | El servidor no ejecuta `npm ci` ni pruebas: todo llega en el paquete |
| APT: `Conflicting values set for option Signed-By` | Dos definiciones NodeSource apuntaban al mismo repositorio con keyrings distintos | `normalize-nodesource.sh` limpia las definiciones heredadas antes del primer `apt-get update`; Ansible crea una sola fuente |
| No hay ningún respaldo y nadie lo sabía | La unidad apuntaba a una ruta inexistente, Ansible no instalaba el temporizador y el directorio era de `root` mientras el servicio corre como usuario de aplicación | Los tres corregidos; prueba de contrato sobre la cadena completa |
| Control Plane a AlgoCredito devuelve 403 | El hostname resolvía a la IP pública en vez de a loopback | `/etc/hosts` con `127.0.0.1 <dominio>` |
| `curl` a `/internal/platform/` devuelve 401 | Falta la firma M2M | Es el comportamiento correcto. Valida con el health del Control Plane |

## Límites actuales

- El playbook soporta Debian 12 y 13.
- La base remota debe estar preparada previamente con ambos roles.
- El rollback automático es solo de aplicación, no de esquema.
- El backup local previo a la actualización no sustituye una política 3-2-1 ni pruebas
  periódicas de restauración.
- Cambios de Nginx, systemd, Node.js, paquetes o ClamAV se aplican mediante
  `install.sh`/Ansible, no mediante `update.sh`.
- Observabilidad centralizada y retención externa de backups dependen del
  entorno operativo.

## Compatibilidad de instalaciones y upgrades — Audit16.3

El flujo existente de `update.sh`/preflight/migrate usa el catálogo versionado
`database/algocredito_baseline_compatibility.json`. Antes del primer cambio de
base se rechaza una ruta sin evidencia para el destino del paquete. Se conserva
la validación de ledger, checksums, mantenimiento, preflights/verifies y runtime.
El ledger conserva su baseline inicial. Por ejemplo, una instalación puede
mostrar esquema aplicado 234 y conservar `baseline_v144`. El actualizador
comprueba la ruta desde ese origen y muestra ambos números antes de copiar el
release o generar el respaldo.

El empaquetador incorpora el catálogo, el registro de huellas y la evidencia
ligada por SHA-256. Bloquea antes de compilar si falta una ruta declarada o
heredada, o si cambió el inventario SQL. Para comprobarlo sin generar un paquete:

```bash
bash deployment/scripts/package-release.sh --check-compatibility
```

Para un destino nuevo, conserva las políticas previas y prepara su baseline
canónico. El plan detecta el destino desde las migraciones y recupera los
orígenes admitidos por el catálogo y las políticas archivadas desde 234. El
ensayo restaura los baselines originales en PostgreSQL 17 desechable, prueba
rutas directas y puntos de partida instalados en 234 y genera evidencia en un
directorio temporal para revisión. Incluye instalación limpia, controles
negativos y repetición idempotente.

```bash
python3 deployment/scripts/lib/baseline-compatibility.py routes database --reports deployment/reports
bash deployment/tests/certify-baseline-routes.sh
```

Promueve únicamente la política y el informe del directorio `validated` si todos
los ensayos aprueban. Conserva los informes y políticas previos. Ejecuta de
nuevo `package-release.sh --check-compatibility` con esos archivos.

Para consultar soporte y disponibilidad local sin conectarse:

```bash
python3 deployment/scripts/lib/baseline-compatibility.py inventory database
```

Un original con checksum válido puede seguir BLOCKED si su upgrade no fue
probado. `migrate.sh --diagnose` permite investigar de forma READ ONLY, pero no
habilita una ruta ni modifica la matriz. No hay modo force ni autorebaseline.
El camino manual usa el mismo migrador y las mismas guardas.

El catálogo se revisa después de verificar el nuevo destino con las pruebas
oficiales; no se extiende por asumir compatibilidad numérica. Ver la matriz y
los límites del addendum Audit16.3 en el informe canónico. Los paquetes locales
de esta tarea son componentes de diagnóstico con `gitDirty`, no releases
certificados, y no se publicaron ni activaron.
