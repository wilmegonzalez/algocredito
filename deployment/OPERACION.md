# AlgoCredito — instalar, actualizar y mantener

Este archivo es el único que hace falta leer para operar el sistema. No
depende de ninguna conversación y no da nada por sabido.

Todo comando de aquí se ejecuta **desde el servidor**, como root con `sudo`.

---

## Antes que nada: el archivo de respuestas

Una sola vez por servidor. Guarda las decisiones de la instalación para que
ninguna actualización futura vuelva a preguntarlas.

Vive en `/etc/algocredito/install.answers`, en `0600` de root, y **no lleva
secretos**: las contraseñas y claves viven aparte y se reutilizan solas.

```ini
DEPLOYMENT_MODE=CLOUD            # CLOUD o ON_PREMISES
APP_SLUG=algocredito
APP_DISPLAY_NAME=AlgoCredito
DOMAIN=algocredito.tudominio.com
FRONTEND_API_BASE_URL=https://api-algocredito.tudominio.com
SUBSCRIPTION_BILLING_AUTHORITY=ALGOBACK # CLOUD; ON_PREMISES usa LOCAL sin cobro web
ALGOBACK_BILLING_API_BASE_URL=https://api-sandbox.algoback.example
ALGOBACK_BILLING_MODAL_BASE_URL=https://pagos-sandbox.algoback.example
NODE_MAJOR=24
DATABASE_MODE=local              # local o remote
REMOTE_APP_DB_ROLE=algocredito_app
INTERNAL_PLATFORM_API_ENABLED=true
INTERNAL_PLATFORM_CLIENT_ID=algocredito-control-plane
CERTBOT_ENABLED=true
CERTBOT_EMAIL=tu@correo.com
CERTBOT_STAGING=false
TLS_CERTIFICATE_PATH=
TLS_PRIVATE_KEY_PATH=
SINGLE_TENANT_ID=                # solo ON_PREMISES
SINGLE_TENANT_NAME=              # solo ON_PREMISES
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
```

Colócalo así:

```bash
sudo install -o root -g root -m 0600 install.answers /etc/algocredito/install.answers
```

`install.conf` **ya no hace falta**. Con `--answers`, este archivo es la única
fuente.

Las ocho claves `VENDOR_URL`, `SUPPORT_*` y `LEGAL_*` son los enlaces de la
pantalla «Acerca de» y son **opcionales**:

- vacías, no se muestran y no se escriben en `/etc/algocredito/algocredito.env`;
- si tienen valor, deben ser URL completas `http(s)://` (máx. 300 caracteres) y
  `SUPPORT_EMAIL` un correo válido; si no, el instalador se detiene antes de
  tocar nada;
- si una clave no aparece en el archivo se conserva la ya instalada; escribirla
  vacía (`LEGAL_COOKIES_URL=`) la quita en la siguiente ejecución.

`--dry-run` las muestra en «Configuración resuelta» para revisarlas.

`FRONTEND_API_BASE_URL` es origen HTTPS, sin `/api`. Puede cambiarse después:
actualiza este archivo y repite `install.sh --answers ...`. Ansible renueva
certificado SAN si hace falta, actualiza CORS/CSP y reescribe configuración
runtime; no recompila Angular.

En `CLOUD`, completa los dos orígenes HTTPS y ejecuta la primera vez con
`ALGOBACK_BILLING_API_KEY` y `ALGOBACK_BILLING_HMAC_SECRET` en el entorno o
introdúcelos en los prompts ocultos. No los agregues a
`install.answers`; el instalador los conserva en almacenamiento root-only.

---

## Publicar una versión

En tu máquina, antes de instalar o actualizar cualquier servidor:

```bash
git switch main && git pull
./deployment/scripts/set-version.sh <versión>
git add -A && git commit -m "release AlgoCredito <versión>"
git tag -a v<versión> -m "AlgoCredito <versión>"
git push origin main && git push origin v<versión>
./deployment/scripts/build-source-package.sh
```

`set-version.sh` cambia la versión en backend, frontend (package.json, locks,
build-info) y `docs/PROJECT_STATE.md`. `build-source-package.sh` exige el tag
`v<versión>` en el commit y deja el paquete en `artifacts/`.

---

## Instalación nueva

Servidor limpio con **Debian 13 recomendado** para toda instalación nueva.
Debian 12 sigue soportado para infraestructura existente o una restricción
validada; no es la opción predeterminada para servidores nuevos.

No instales Node.js, npm, PostgreSQL client, Ansible ni rsync manualmente. El
instalador realiza un bootstrap mínimo y Ansible administra el resto.

Locale administrado: `LANG=C.UTF-8`. Instalador captura valores heredados,
elimina categorías inválidas como `LC_CTYPE=UTF-8` y Ansible deja
`/etc/default/locale` consistente. Un warning escrito en stderr se conserva
como diagnóstico; solo exit code distinto de cero marca fallo del comando.

**1.** Genera el paquete en tu máquina desde la versión publicada (commit con
su tag `v<versión>`; lleva el baseline, que no está en Git), cópialo al
servidor y descomprímelo:

```bash
./deployment/scripts/build-source-package.sh --tag v<versión>
scp artifacts/algocredito-<versión>.tar.gz artifacts/algocredito-<versión>.tar.gz.sha256 usuario@servidor:~/
```

```bash
cd ~ && sha256sum --check algocredito-<versión>.tar.gz.sha256
rm -rf ~/releases/algocredito-<versión>
mkdir -p ~/releases/algocredito-<versión>
tar -xzf ~/algocredito-<versión>.tar.gz -C ~/releases/algocredito-<versión>
cd ~/releases/algocredito-<versión>
```

**2.** Comprueba qué haría, sin que haga nada:

```bash
sudo ./deployment/scripts/install.sh --answers /etc/algocredito/install.answers --dry-run
```

Lee el bloque **Configuración resuelta**. Debe decir `INSTALACIÓN NUEVA` y tus
valores. Si algo no cuadra, corrige el archivo de respuestas y repite. `--dry-run`
no escribe nada.

**3.** Instala:

```bash
sudo ./deployment/scripts/install.sh --answers /etc/algocredito/install.answers
```

La instalación instala Chromium para ejecutar las pruebas Angular sin interfaz
gráfica. Si una compilación falla, Ansible muestra el error del componente y
conserva el log privado en `/var/lib/algocredito-build/tmp/build-<componente>.*.log`.
No ejecutes `build-artifact.sh` desde `/usr/local/lib` como usuario de build:
usa el árbol de staging bajo `/var/lib/algocredito-build/tmp/source-<release>`.

**4.** Verifica:

```bash
sudo /usr/local/lib/algocredito/verify-installation.sh
```

**5.** Prueba la restauración. Sin esto, no tienes respaldos — tienes archivos:

```bash
sudo /usr/local/lib/algocredito/backup.sh
```

```bash
BACKUP="$(sudo find /var/backups/algocredito/database -maxdepth 1 -type f -name '*.dump' -print | sort | tail -1)"
test -n "$BACKUP"
sudo /usr/local/lib/algocredito/restore.sh --test "$BACKUP"
```

---

## Actualización

El ciclo normal. Siempre estos cuatro pasos, siempre en este orden.

**1.** Sube el paquete nuevo y entra en él (igual que en la instalación nueva:
`build-source-package.sh`, `scp`, `sha256sum --check`, `tar -xzf` en un
directorio nuevo `~/releases/algocredito-<versión>`).

**2.** Comprueba qué haría:

```bash
sudo ./deployment/scripts/install.sh --answers /etc/algocredito/install.answers --dry-run
```

Debe decir `reinstalación sobre lo existente` y la misma modalidad y dominio
de siempre. Si dice `INSTALACIÓN NUEVA` sobre un servidor que ya funciona,
**para**: falta `/etc/algocredito/algocredito.env` o algo más grave pasa.

**3.** Aplica la configuración. Crea el usuario de compilación e instala los
scripts. Reutiliza todos los secretos existentes; no regenera ninguno:

```bash
sudo ./deployment/scripts/install.sh --answers /etc/algocredito/install.answers
```

**4.** Despliega. Respalda, migra, compila, activa y verifica:

```bash
sudo ./deployment/scripts/deploy.sh
```

Si solo cambió una parte, genera su artifact en tu máquina y despliega solo
esa parte (más rápido y con menos riesgo):

```bash
./deployment/scripts/build-artifact.sh frontend
scp artifacts/algocredito-frontend-*.tar.gz* servidor:/tmp/
sudo /usr/local/lib/algocredito/deploy.sh frontend /tmp/algocredito-frontend-<…>.tar.gz
```

Igual con `backend`, `database` y `deployment`. Cada artifact exige su
`.sha256`. Frontend y backend vuelven atrás por separado:
`sudo /usr/local/lib/algocredito/rollback.sh frontend|backend`. PostgreSQL,
Nginx, certificados, ClamAV y paquetes del sistema se cambian con
`install.sh`, nunca con `deploy.sh`.

**No inviertas el orden.** `deploy.sh` compila con el usuario que crea
`install.sh`.

---

## Comandos de referencia

Instalación nueva (o repetirla para aplicar cambios de plataforma):

```bash
sudo ./deployment/scripts/install.sh --answers /etc/algocredito/install.answers
```

Qué se desplegaría, sin cambiar nada:

```bash
sudo ./deployment/scripts/deploy.sh --plan
```

Frontend, backend o base desde el árbol de fuentes (o con su artifact como
segundo argumento):

```bash
sudo ./deployment/scripts/deploy.sh frontend
```

```bash
sudo ./deployment/scripts/deploy.sh backend
```

```bash
sudo ./deployment/scripts/deploy.sh database
```

```bash
sudo ./deployment/scripts/deploy.sh backend /tmp/algocredito-backend-1.3.5-<hash>.tar.gz
```

Todo junto (base, backend y frontend; compila solo lo que cambió):

```bash
sudo ./deployment/scripts/deploy.sh all
```

Volver atrás un componente sin tocar el otro:

```bash
sudo ./deployment/scripts/rollback.sh frontend
```

```bash
sudo ./deployment/scripts/rollback.sh backend
```

Estado y verificación:

```bash
sudo /usr/local/lib/algocredito/status.sh
```

```bash
sudo /usr/local/lib/algocredito/verify.sh backend
```

Un backend solo se activa si el esquema de PostgreSQL está dentro del rango
que declara su manifest; si necesita migraciones, `deploy.sh` lo dice y hay que
desplegar antes `database` (o `all`). Un deploy de backend nunca migra.

## Comprobar el estado

```bash
sudo /usr/local/lib/algocredito/status.sh
```

Cinco apartados, y conviene no confundirlos:

- **ESTADO DE INSTALACIÓN** — `INSTALLED`, actualización en curso o
  `FAILED_PARTIAL`, incluyendo etapa y esquema antes/después. Un estado parcial
  se reanuda repitiendo `install.sh`; no equivale a producto instalado.
- **ESTADO ACTUAL** — qué está corriendo ahora. Es el que importa.
- **ÚLTIMO INTENTO DE DESPLIEGUE** — historial. Puede decir `FAILED` con el
  sistema funcionando perfectamente, porque un despliegue fallido restaura la
  versión anterior.
- **ÚLTIMO DESPLIEGUE CORRECTO** — el último que terminó bien.
- **RESPALDOS** — última copia y si la restauración se ha probado alguna vez.

---

## Si un despliegue falla

`deploy.sh` imprime al final en qué estado quedó cada cosa. Léelo: distingue
si el release llegó a activarse y si la base pudo quedar migrada a medias.

**PostgreSQL nunca se revierte solo, y es deliberado**: deshacer migraciones
automáticamente puede destruir datos escritos después de aplicarlas.

Volver a la versión anterior de un componente:

```bash
sudo /usr/local/lib/algocredito/rollback.sh backend
```

```bash
sudo /usr/local/lib/algocredito/rollback.sh frontend
```

Eso devuelve la aplicación. La base se queda como está.

---

## Si el API no arranca tras un despliegue

Primero, dónde estás:

```bash
sudo systemctl status algocredito-api --no-pager | head -12
```

```bash
sudo journalctl -u algocredito-api -n 30 --no-pager
```

**`Cannot find module .../node_modules/algo`** — el release quedó sin
dependencias. No debería poder pasar: `deploy.sh backend` comprueba cada
dependencia declarada antes de mover `backend/current`. Si aun así ocurre, lo
normal es volver al anterior (`rollback.sh backend`); para repararlo en su
sitio:

```bash
sudo npm ci --omit=dev --ignore-scripts --no-audit --no-fund --prefix /opt/algocredito/backend/current
```

```bash
sudo chown -R root:algocredito /opt/algocredito/backend/current/node_modules && sudo systemctl restart algocredito-api
```

**`EACCES` o `permission denied`** — el release no quedó legible para el
usuario de la aplicación:

```bash
sudo chown -R root:algocredito "$(readlink -f /opt/algocredito/backend/current)" && sudo chmod 0755 "$(readlink -f /opt/algocredito/backend/current)" && sudo systemctl restart algocredito-api
```

**Cualquier otra cosa, o si tienes prisa** — vuelve al backend anterior:

```bash
sudo /usr/local/lib/algocredito/rollback.sh backend
```

Devuelve el backend anterior y verifica que responde. La base no se toca, y
no hace falta: las migraciones de un despliegue normal son compatibles con la
versión anterior.

### Ver qué releases hay y cuáles sirven

```bash
for d in /opt/algocredito/backend/releases/*/; do printf '%s  listo=%s  dependencias=%s\n' "$(basename $d)" "$([ -f $d.ready ] && echo si || echo NO)" "$(sudo ls $d/node_modules 2>/dev/null | wc -l)"; done
```

```bash
ls -l /opt/algocredito/backend/current /opt/algocredito/backend/previous /opt/algocredito/frontend/current /opt/algocredito/frontend/previous
```

Un release con `listo=si` y `dependencias=0` está roto: no lo actives.

## Respaldos

Seis cosas distintas. Mezclarlas es lo que hace creer que hay copia cuando
falta la mitad.

| Qué | Cuándo | Lleva secretos |
|---|---|---|
| Previo al despliegue | cada `deploy.sh database` / `all` | **sí** |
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
sudo APP_BACKUP_ENCRYPT_CMD='age -r age1tuclavepublica' ./deployment/scripts/deploy.sh
```

Guarda la clave **fuera** del servidor. Si falla el cifrado, el despliegue se
detiene en vez de dejar el archivo en claro creyendo que está protegido.

---

## Reglas al desarrollar

**Migración nueva** — debe funcionar con la versión anterior de la aplicación,
porque entre migrar y activar esa versión sigue corriendo. Para retirar algo,
dos despliegues: añade en uno, retira en el siguiente. Si necesita parar el
servicio, ponle `-- migration-window: maintenance` en la cabecera.

**Verificación nueva** — primera línea: `-- verify-mode: read-only` o
`-- verify-mode: fixtures`.

**Tabla nueva con `tenant_id`** — `ENABLE` y `FORCE ROW LEVEL SECURITY` con su
política. Hay una prueba que lo exige.

**Antes de subir nada** — desde la raíz del proyecto:

```bash
for t in deployment/tests/*.test.sh; do bash "$t" || break; done
```

---

## Cuando algo no cuadra

| Síntoma | Qué mirar |
|---|---|
| `install.sh` muestra `FAILED_PARTIAL` | repite mismo comando; revisa última etapa con `status.sh` |
| Instalación legacy sin state file | `install.sh` ejecutará `verify.sh` antes de adoptar `INSTALLED` |
| `No se permite cambiar modalidad` | `DEPLOYMENT_MODE` del archivo de respuestas ≠ el del `.env` |
| `deploy.sh` falla al compilar | `install.sh` no se ejecutó antes |
| `permission denied for table schema_migrations` | se restauró con el rol equivocado |
| El respaldo sale casi vacío | el rol de respaldo perdió `BYPASSRLS` |
| Subir archivos falla | ClamAV parado o sin firmas |

Ante cualquiera: `status.sh` primero.
