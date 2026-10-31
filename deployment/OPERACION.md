# AlgoCredito — instalar, actualizar y mantener

Este archivo es el único que hace falta leer para operar el sistema. No
depende de ninguna conversación y no da nada por sabido.

Todo comando de aquí se ejecuta **desde el servidor**, como root con `sudo`,
salvo «Generar el paquete», que es en tu equipo.

---

## Instalación interactiva: el camino más corto

En un servidor Debian limpio, dentro de la carpeta del paquete, ejecuta:

```bash
sudo ./install.sh --save-answers /etc/algocredito/install.answers
```

El instalador pregunta la configuración, genera los secretos locales y guarda
las respuestas no secretas para futuras ejecuciones. En `CLOUD`, pide la API
key y el secreto HMAC de AlgoBack de forma oculta. Si prefieres no guardar las
respuestas, ejecuta `sudo ./install.sh`. Si se interrumpe, repite el comando.

## Instalación no interactiva: archivo de respuestas

Úsalo solo para automatizar o revisar valores antes de aplicar la instalación.
Guarda decisiones no secretas para que una actualización no vuelva a pedirlas;
las contraseñas y claves se solicitan aparte y se protegen automáticamente.

Se guarda en `/etc/algocredito/install.answers`, en `0600` de root, y **no lleva
secretos**: las contraseñas y claves viven aparte y se reutilizan solas.

```ini
# CLOUD o ON_PREMISES
DEPLOYMENT_MODE=CLOUD
APP_SLUG=algocredito
APP_DISPLAY_NAME=AlgoCredito
DOMAIN=algocredito.tudominio.com
FRONTEND_API_BASE_URL=https://api-algocredito.tudominio.com
# CLOUD usa ALGOBACK; ON_PREMISES usa LOCAL, sin cobro web
SUBSCRIPTION_BILLING_AUTHORITY=ALGOBACK
ALGOBACK_BILLING_API_BASE_URL=https://api-dgii.algoback.com
ALGOBACK_BILLING_MODAL_BASE_URL=https://api-dgii.algoback.com
NODE_MAJOR=24
# local o remote
DATABASE_MODE=local
REMOTE_APP_DB_ROLE=algocredito_app
INTERNAL_PLATFORM_API_ENABLED=true
INTERNAL_PLATFORM_CLIENT_ID=algocredito-control-plane
CERTBOT_ENABLED=true
CERTBOT_EMAIL=tu@correo.com
CERTBOT_STAGING=false
TLS_CERTIFICATE_PATH=
TLS_PRIVATE_KEY_PATH=
# solo ON_PREMISES
SINGLE_TENANT_ID=
SINGLE_TENANT_NAME=
MANAGE_FIREWALL=true
MANAGE_SWAP=true
SSH_PORT=22
VENDOR_URL=https://algoback.com
SUPPORT_HELP_URL=https://ayuda.algoback.com
SUPPORT_EMAIL=soporte@algoback.com
SUPPORT_ISSUE_URL=https://soporte.algoback.com/nuevo-caso
LEGAL_PRIVACY_URL=https://algoback.com/privacidad
LEGAL_TERMS_URL=https://algoback.com/terminos
LEGAL_COOKIES_URL=https://algoback.com/cookies
LEGAL_LICENSES_URL=https://algoback.com/algocredito/licencias
# Correo de plataforma (recuperación de contraseña); disabled o smtp
PLATFORM_MAIL_MODE=smtp
PLATFORM_SMTP_HOST=smtp.tudominio.com
PLATFORM_SMTP_PORT=587
PLATFORM_SMTP_SECURE=false
PLATFORM_SMTP_USERNAME=seguridad@tudominio.com
PLATFORM_SMTP_FROM_EMAIL=no-responder@tudominio.com
PLATFORM_SMTP_FROM_NAME=AlgoCredito
```

Una clave por línea, `CLAVE=valor`. Los comentarios van en su propia línea,
empezando por `#`: lo que haya detrás del `=` es el valor completo, así que un
comentario al final de la línea lo invalida. La API key y el secreto HMAC de
AlgoBack no van aquí (el archivo los rechaza): en una instalación nueva
`install.sh` los pide sin mostrarlos y los guarda en
`/etc/algocredito/algocredito.env`; después se reutilizan.

Colócalo así:

```bash
sudo install -D -o root -g root -m 0600 install.answers /etc/algocredito/install.answers
```

`install.conf` **ya no hace falta**. Al usar `--answers`, este archivo es la
única fuente de valores no secretos.

Las ocho claves `VENDOR_URL`, `SUPPORT_*` y `LEGAL_*` son los enlaces de la
pantalla «Acerca de» y son **opcionales**:

- vacías, no se muestran y no se escriben en `/etc/algocredito/algocredito.env`;
- si tienen valor, deben ser URL completas `http(s)://` (máx. 300 caracteres) y
  `SUPPORT_EMAIL` un correo válido; si no, el instalador se detiene antes de
  tocar nada;
- si una clave no aparece en el archivo se conserva la ya instalada; escribirla
  vacía (`LEGAL_COOKIES_URL=`) la quita en la siguiente ejecución.

`--dry-run` las muestra en «Configuración resuelta» para revisarlas.

Las claves `PLATFORM_*` configuran el **correo de plataforma**, que envía los
enlaces de recuperación de contraseña y el aviso de contraseña cambiada:

- `PLATFORM_MAIL_MODE=disabled` (por omisión): no se envía correo y la opción
  «¿Olvidaste tu contraseña?» no aparece. `spool` no se acepta en el servidor;
- `PLATFORM_MAIL_MODE=smtp` exige servidor, remitente y TLS:
  `PLATFORM_SMTP_SECURE=true` con el puerto 465 (TLS directo) o `false` con el
  587 (STARTTLS obligatorio); el certificado del servidor se valida siempre;
- el remitente debe pertenecer a un dominio con SPF, DKIM y DMARC; vacío,
  `PLATFORM_SMTP_FROM_NAME` usa el nombre de la aplicación;
- la **contraseña SMTP no va en este archivo** (lo rechaza): pásala la primera
  vez como `PLATFORM_SMTP_PASSWORD` en el entorno o escríbela en el prompt
  oculto; después se conserva del `.env`. Sin usuario no se autentica;
- si las claves no aparecen se conserva el correo ya instalado;
  `PLATFORM_MAIL_MODE=disabled` lo apaga y quita sus valores del `.env`.

`--dry-run` muestra servidor, puerto, TLS, remitente y si hay contraseña,
nunca la contraseña. Tras instalar, `GET /api/platform/config` debe responder
`passwordRecoveryEnabled: true`; haz una prueba con una cuenta propia. El
procedimiento completo está en `backend/docs/PASSWORD_RECOVERY.md`.

`FRONTEND_API_BASE_URL` es origen HTTPS, sin `/api`. Puede cambiarse después:
actualiza este archivo y repite `install.sh --answers ...`. Ansible renueva
certificado SAN si hace falta, actualiza CORS/CSP y reescribe configuración
runtime; no recompila Angular.

En `CLOUD`, completa los dos orígenes HTTPS y ejecuta la primera vez con
`ALGOBACK_BILLING_API_KEY` y `ALGOBACK_BILLING_HMAC_SECRET` en el entorno o
introdúcelos en los prompts ocultos. No los agregues a
`install.answers`; el instalador los conserva en almacenamiento root-only.

---

## Generar el paquete (en tu equipo)

El servidor no compila nada. En tu equipo, desde la raíz del repositorio,
ejecuta:

```bash
./deployment/scripts/set-version.sh <versión>     # solo si cambias de versión
./deployment/scripts/package-release.sh
```

No hace falta preparar claves para el flujo normal. Si la organización ya firma
sus releases, puede definir `APP_RELEASE_SIGNING_KEY` y
`APP_RELEASE_PUBLIC_KEY`; la clave pública debe estar previamente en el
servidor como `/etc/<slug>/release-signing.pub`.

Deja en `artifacts/`:

- `algocredito-<versión>.tar.gz` — backend compilado con sus dependencias de
  producción, frontend compilado, migraciones con el baseline y los scripts;
- `algocredito-<versión>.tar.gz.sha256` — su huella.

No depende de etiquetas de Git: exige un checkout limpio. La firma es
opcional; siempre se genera una huella SHA-256 para detectar daños al copiar.
Necesita Node.js 24 y Chrome/Chromium (pruebas del frontend) en tu equipo.

Cópialo al servidor:

```bash
scp artifacts/algocredito-<versión>.tar.gz artifacts/algocredito-<versión>.tar.gz.sha256 usuario@servidor:~/
```

Y en el servidor:

```bash
sha256sum --check algocredito-<versión>.tar.gz.sha256
tar -xzf algocredito-<versión>.tar.gz
cd algocredito-<versión>
```

Para el flujo normal ya no se copia ni configura ninguna clave. Si el paquete
se publicó firmado, `install.sh` y `update.sh` verifican automáticamente la
firma con la clave pública que la organización haya aprovisionado.

Dentro: `install.sh`, `update.sh`, `rollback.sh`, `INSTALAR.md` y las carpetas
`backend/`, `frontend/`, `database/` y `deployment/`.

---

## Health y headers operacionales

Update espera systemd activo y HTTP 2xx con JSON `status:"ok"`, por defecto
90 segundos cada 2 segundos. Status, verify y gate usan el mismo contrato, con
peticiones de 10 segundos como máximo. HTTP 200 con página de arranque o JSON
incorrecto no demuestra salud. Errores transitorios de conexión se mantienen
silenciosos; un fallo final muestra diagnóstico de systemd/journal.

El template Nginx posee HSTS/DENY/nosniff/referrer/permissions en el borde. API
transmite una sola CSP definida por backend, preservando documentos/recibos;
no agrega la política frontend. El documento frontend mantiene AlgoBack en
connect-src/frame-src y camera/microphone bloqueadas. API/interno no se
comprimen. No añadir una segunda copia de estos headers en otro proxy.

Las pruebas locales no certifican backup operativo ni servicios reales del
servidor. `restore.sh --test` sólo prueba el dump que recibe; usar un backup
reciente de origen confiable con su checksum y entorno protegido. Nunca
reescribir `restoreTestedAt` a mano ni copiar el sello de una fixture.
Evidencia y bloqueos actuales:
[production-operational-closure.md](reports/production-operational-closure.md).

## Dónde queda todo

En RELEASE.json se declaran los conteos packageFiles, runtimeFiles,
deploymentFiles y otherFiles, calculados desde SHA256SUMS. El paquete incluye
scripts y plataforma; el release instalado solo copia backend/, frontend/ y
database/. Por eso los conteos del paquete y del runtime pueden diferir. Los
conteos incluyen solo archivos enumerados en SHA256SUMS; RELEASE.json,
SHA256SUMS y RELEASE.sig (si existe) son metadatos y no se cuentan. Los
paquetes anteriores que aún no declaran estos conteos se clasifican
directamente desde SHA256SUMS.

```text
/opt/algocredito/releases/<id>/     cada versión instalada, completa
                 current  -> releases/<id>     la que está en servicio
                 previous -> releases/<id>     a la que vuelve rollback.sh
/etc/algocredito/                   entorno, secretos y respuestas (root)
/var/lib/algocredito/               documentos privados de los clientes
/var/backups/algocredito/           respaldos
/usr/local/lib/algocredito/         scripts de operación (status, backup, rollback…)
```

systemd arranca `current/backend` y Nginx sirve `current/frontend`. Cambiar de
versión es mover `current` y reiniciar el API.

---

## Instalación nueva

Servidor limpio con **Debian 13 recomendado** (Debian 12 sigue soportado). No
instales nada a mano: el instalador pone Node.js, PostgreSQL, Nginx, ClamAV y
Certbot.

**1.** Comprueba qué haría, sin que haga nada:

```bash
sudo ./install.sh --answers /etc/algocredito/install.answers --dry-run
```

Lee **Configuración resuelta**: debe decir `INSTALACIÓN NUEVA`, tus valores y
el release del paquete. Sin archivo de respuestas, `sudo ./install.sh` pregunta.

**2.** Instala:

```bash
sudo ./install.sh --answers /etc/algocredito/install.answers
```

Si se corta, repite el mismo comando: reanuda.

**3.** Verifica:

```bash
sudo /usr/local/lib/algocredito/verify-installation.sh
```

**4.** Prueba la restauración. Sin esto, no tienes respaldos — tienes archivos:

```bash
sudo /usr/local/lib/algocredito/backup.sh
BACKUP="$(sudo find /var/backups/algocredito/database -maxdepth 1 -type f -name '*.dump' -print | sort | tail -1)"
sudo /usr/local/lib/algocredito/restore.sh --test "$BACKUP"
```

---

## Actualizar

**Primera vez desde 1.3.5 o una base aplicada a mano.** `update.sh` compara la
huella de cada migración ya aplicada con su archivo y se detiene, sin activar
nada, si alguna difiere. Para saberlo antes, dentro de la carpeta del paquete:

```bash
sudo -u postgres psql -d algocredito -Atc "SELECT version, coalesce(checksum,'(sin huella)') FROM schema_migrations WHERE version >= 137 ORDER BY version"
sha256sum database/algocredito_upgrade_13[7-9]_*.sql database/algocredito_upgrade_14*.sql
```

Cada huella registrada debe coincidir con la de su archivo. «Sin huella» es
válido: se registra la del archivo al actualizar. Una distinta no se corrige
editando nada: avisa antes de seguir.

1.3.5 no instalaba `update.sh` en `/usr/local/lib/algocredito`; la primera vez
`sudo ./update.sh` usa el del paquete y lo deja instalado. La forma con
`/usr/local/lib/algocredito/update.sh <paquete>.tar.gz` sirve desde entonces.

Dentro de la carpeta del paquete nuevo:

```bash
sudo ./update.sh
```

O directamente con el archivo, desde cualquier sitio:

```bash
sudo /usr/local/lib/algocredito/update.sh ~/algocredito-<versión>.tar.gz
```

Qué hace, en este orden:

1. comprueba cada archivo del paquete contra su huella y que el servidor esté
   listo (`preflight`: disco, servicios, Nginx, ClamAV, PostgreSQL);
2. copia la versión a `/opt/algocredito/releases/<id>` (lo que está en
   servicio no cambia);
3. si hay migraciones nuevas, respalda la base y la configuración y las aplica;
4. mueve `current` a la versión nueva, reinicia el API y recarga Nginx;
5. exige que el API responda sano y que Nginx sirva el frontend nuevo;
6. actualiza los scripts de `/usr/local/lib/algocredito` y borra versiones
   viejas (conserva la activa, la anterior y las tres más recientes).

Después de reiniciar, la actualización espera hasta 90 segundos y revisa cada
2 segundos el estado de systemd y GET /api/health. Solo acepta HTTP 2xx con
{"status":"ok"}. APP_API_HEALTH_TIMEOUT_SECONDS y
APP_API_HEALTH_INTERVAL_SECONDS permiten ajustar espera e intervalo desde
/etc/algocredito/algocredito.env (límites: 1–600 y 1–30 segundos). Si systemd
entra en failed o vence el tiempo, el upgrade falla y aplica el rollback
automático cuando el esquema permite volver atrás.

Si la versión nueva no arranca y **no** hubo migraciones, vuelve sola a la
anterior. Si hubo migraciones, no vuelve atrás (la versión anterior no conoce
el esquema nuevo): lo dice, deja el respaldo indicado y se corrige con un
paquete nuevo.

Ejecutar el mismo paquete dos veces no cambia nada. Un paquete más antiguo que
la base se rechaza.

Migraciones largas, con el API detenido mientras migra:

```bash
sudo ./update.sh --maintenance-window
```

**Cambios de plataforma.** Si el paquete trae cambios de Ansible o plantillas
(Nginx, systemd, versión de Node.js), `update.sh` lo avisa y actualiza la
aplicación igual. Para aplicarlos:

```bash
sudo ./install.sh --answers /etc/algocredito/install.answers
```

`install.sh` sobre un servidor instalado es una actualización completa e
idempotente: plataforma más aplicación, reutilizando todos los secretos.

**Servidores instalados con versiones anteriores** (layout `backend/current`,
`frontend/current`): la primera actualización los convierte sola, sin tocar lo
instalado. Las rutas antiguas siguen funcionando como enlaces a `current` hasta
que `install.sh` vuelva a escribir systemd y Nginx con las nuevas.

---

## Volver atrás

```bash
sudo /usr/local/lib/algocredito/rollback.sh            # a la versión anterior
sudo /usr/local/lib/algocredito/rollback.sh --list     # qué versiones hay
sudo /usr/local/lib/algocredito/rollback.sh --target <id>
```

Repetirlo deshace el rollback. Si la base ya está en un esquema que la versión
de destino no conoce, se niega. La base de datos nunca se revierte sola.

---

## Actualización sin Ansible

La actualización de aplicación sigue usando el mismo flujo protegido aunque
el servidor no use Ansible:

```bash
sudo ./update.sh
```

Para volver a la versión anterior:

```bash
sudo /usr/local/lib/<slug>/rollback.sh
```

No ejecutes por separado copia, respaldo, migraciones, cambio de enlace ni
reinicio: los orquestadores aplican el cerrojo, verifican compatibilidad y
salud, y evitan una activación incompleta.

---

## Comprobar el estado

```bash
sudo /usr/local/lib/algocredito/status.sh
```

- **ESTADO DE INSTALACIÓN** — `INSTALLED`, actualización en curso o
  `FAILED_PARTIAL`. Un estado parcial se reanuda repitiendo `install.sh`.
- **APLICACIÓN / BACKEND / FRONTEND** — qué está corriendo ahora, su versión,
  la anterior y si el esquema es compatible. Es lo que importa.
- **ÚLTIMA ACTUALIZACIÓN** — historial. Puede decir `FAILED` con el sistema
  funcionando: una actualización fallida vuelve a la versión anterior.
- **RESPALDOS** — última copia y si la restauración se ha probado.

---

## Si el API no arranca

```bash
sudo systemctl status algocredito-api --no-pager | head -12
sudo journalctl -u algocredito-api -n 30 --no-pager
```

Lo más rápido es volver a la versión anterior:

```bash
sudo /usr/local/lib/algocredito/rollback.sh
```

**`EACCES` o `permission denied`** — el release no quedó legible para el
usuario de la aplicación:

```bash
sudo /usr/local/lib/algocredito/finalize-release.sh "$(readlink -f /opt/algocredito/current)" && sudo systemctl restart algocredito-api
```

**`Cannot find module`** — no debería poder pasar: el paquete se comprueba
archivo a archivo y la activación exige cada dependencia. Vuelve atrás y
reinstala el paquete (`update.sh`).

## Respaldos

Seis cosas distintas. Mezclarlas es lo que hace creer que hay copia cuando
falta la mitad.

| Qué | Cuándo | Lleva secretos |
|---|---|---|
| Previo a la actualización | cada `update.sh` con migraciones | **sí** |
| Base de datos | temporizador diario | no |
| Documentos privados | temporizador diario | no |
| Configuración y secretos | con el previo | **sí** |
| Copia fuera del servidor | tu herramienta | según lo anterior |
| Prueba de restauración | a mano | no |

Copia manual:

```bash
sudo /usr/local/lib/algocredito/backup.sh
sudo ls -lt /var/backups/algocredito/database/ | head -5
```

Prueba de restauración — crea una base temporal, restaura ahí y la borra. No
toca la de producción:

```bash
BACKUP="$(sudo find /var/backups/algocredito/database -maxdepth 1 -type f -name '*.dump' -print | sort | tail -1)"
test -n "$BACKUP"
sudo /usr/local/lib/algocredito/restore.sh --test "$BACKUP"
```

Restauración real sobre producción. **Destructiva**, pide confirmación escrita:

```bash
sudo /usr/local/lib/algocredito/restore.sh --into-env /etc/algocredito/migration.env <archivo.dump>
```

Restaura siempre con `migration.env`. Hacerlo como `postgres` deja las tablas
en manos de postgres y la siguiente migración falla con «must be owner».

### Si sacas los respaldos del servidor

`configuration.tar.gz` lleva la contraseña de PostgreSQL, el secreto de firma
de sesiones y la clave del segundo factor, en claro. Dentro del servidor está
bien; fuera, no. Para cifrarlo:

```bash
sudo APP_BACKUP_ENCRYPT_CMD='age -r age1tuclavepublica' ./update.sh --backup
```

Guarda la clave **fuera** del servidor. Si falla el cifrado, la actualización se
detiene en vez de dejar el archivo en claro creyendo que está protegido.

---

## Reglas al desarrollar

**Migración nueva** — debe funcionar con la versión anterior de la aplicación,
porque entre migrar y activar esa versión sigue corriendo. Para retirar algo,
dos versiones: añade en una, retira en la siguiente. Si necesita parar el
servicio, ponle `-- migration-window: maintenance` en la cabecera.

**Verificación nueva** — primera línea: `-- verify-mode: read-only` o
`-- verify-mode: fixtures`.

**Tabla nueva con `tenant_id`** — `ENABLE` y `FORCE ROW LEVEL SECURITY` con su
política. Hay una prueba que lo exige.

**Antes de publicar** — desde la raíz del proyecto:

```bash
for t in deployment/tests/*.test.sh; do bash "$t" || break; done
```

`package-release.sh` ejecuta además las pruebas de backend y frontend: si
alguna falla, no hay paquete.

---

## Cuando algo no cuadra

| Síntoma | Qué mirar |
|---|---|
| `install.sh` muestra `FAILED_PARTIAL` | repite mismo comando; revisa última etapa con `status.sh` |
| Instalación legacy sin state file | `install.sh` ejecutará `verify.sh` antes de adoptar `INSTALLED` |
| `No se permite cambiar modalidad` | `DEPLOYMENT_MODE` del archivo de respuestas ≠ el del `.env` |
| `package-release.sh` se detiene | una prueba o el build fallaron: el log está arriba |
| `update.sh`: `no es un paquete de release` | ejecútalo dentro de la carpeta extraída o pásale el `.tar.gz` |
| `update.sh`: `no coincide con SHA256SUMS` | el paquete se dañó al copiarlo: vuelve a copiarlo y comprueba el `.sha256` |
| `permission denied for table schema_migrations` | se restauró con el rol equivocado |
| El respaldo sale casi vacío | el rol de respaldo perdió `BYPASSRLS` |
| Subir archivos falla | ClamAV parado o sin firmas |

Ante cualquiera: `status.sh` primero.
