#!/usr/bin/env bash
# Prepare the optional existing-process Unix channel. Never restarts/deploys services.
set -Eeuo pipefail
source "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/lib/identity.sh"
PUBLIC_USER="$APP_USER" PUBLIC_UNIT="${APP_API_UNIT%.service}" ADMIN_USER="${APP_SLUG}-admin" ADMIN_UNIT="${APP_SLUG}-admin"
PUBLIC_ENV="$APP_ENV_FILE" ADMIN_ENV="${APP_ROOT_PREFIX:-}/etc/${APP_SLUG}-admin/admin.env"
CHANNEL_GROUP="${APP_SLUG}-evidence" RUNTIME_DIR="${APP_ROOT_PREFIX:-}/run/${APP_SLUG}-evidence"
BACKUP_ROOT="${APP_ROOT_PREFIX:-}/var/backups/${APP_SLUG}-evidence"
SYSTEMD_DIR="${APP_ROOT_PREFIX:-}/etc/systemd/system" TMPFILES_DIR="${APP_ROOT_PREFIX:-}/etc/tmpfiles.d"
APPLY=false ROTATE=false CONFIRM=""
while (($#));do case "$1" in
 --public-user) PUBLIC_USER="$2";shift 2;; --admin-user) ADMIN_USER="$2";shift 2;;
 --public-unit) PUBLIC_UNIT="$2";shift 2;; --admin-unit) ADMIN_UNIT="$2";shift 2;;
 --public-env) PUBLIC_ENV="$2";shift 2;; --admin-env) ADMIN_ENV="$2";shift 2;;
 --apply) APPLY=true;shift;; --rotate) ROTATE=true;shift;; --confirm) CONFIRM="$2";shift 2;;
 *) echo "Opción no válida: $1" >&2;exit 64;;esac;done
for value in "$PUBLIC_USER" "$ADMIN_USER" "$PUBLIC_UNIT" "$ADMIN_UNIT";do [[ "$value" =~ ^[a-zA-Z0-9_-]+$ ]]||exit 64;done
[[ "$PUBLIC_USER" != "$ADMIN_USER" ]]||{ echo 'Los usuarios deben ser distintos.' >&2;exit 1; }
if [[ "$APPLY" != true ]];then
 echo "SIMULACIÓN: grupo solo de socket, directorio $RUNTIME_DIR 0710, dos claves0640 separadas y drop-ins para $PUBLIC_UNIT/$ADMIN_UNIT. Sin cambios ni reinicios."
 echo "Para aplicar: --apply --confirm $CHANNEL_GROUP. La rotación exige detener ambos servicios previamente.";exit 0
fi
[[ $EUID -eq 0 && "$CONFIRM" == "$CHANNEL_GROUP" ]]||{ echo "Requiere root y --confirm $CHANNEL_GROUP." >&2;exit 1; }
[[ -f "$PUBLIC_ENV" && ! -L "$PUBLIC_ENV" && -f "$ADMIN_ENV" && ! -L "$ADMIN_ENV" ]]||{ echo 'Faltan los dos entornos oficiales.' >&2;exit 1; }
# Do not change credentials underneath a live multi-step review/approval.
for unit in "$PUBLIC_UNIT" "$ADMIN_UNIT";do if systemctl is-active --quiet "$unit";then echo "Detén $unit dentro del mantenimiento antes de configurar/rotar." >&2;exit 1;fi;done
id "$PUBLIC_USER" >/dev/null;id "$ADMIN_USER" >/dev/null
[[ "$(id -u "$PUBLIC_USER")" != 0 && "$(id -u "$ADMIN_USER")" != 0 ]]||{ echo 'Los runtimes no pueden ser root.' >&2;exit 1; }
PUBLIC_GROUP="$(id -gn "$PUBLIC_USER")";ADMIN_GROUP="$(id -gn "$ADMIN_USER")"
[[ "$PUBLIC_GROUP" != "$ADMIN_GROUP" ]]||{ echo 'Los grupos primarios deben ser distintos.' >&2;exit 1; }
KEY_PUBLIC="$(dirname "$PUBLIC_ENV")/institution-evidence.json" KEY_ADMIN="$(dirname "$ADMIN_ENV")/institution-evidence.json"
# Private paired configuration backup before any credential or env change.
install -d -m0700 "$BACKUP_ROOT"
BACKUP="$(mktemp -d "$BACKUP_ROOT/config-$(date -u +%Y%m%dT%H%M%SZ).XXXXXX")"
install -m0600 "$PUBLIC_ENV" "$BACKUP/public.env";install -m0600 "$ADMIN_ENV" "$BACKUP/admin.env"
for item in "$KEY_PUBLIC" "$KEY_ADMIN" "$TMPFILES_DIR/$CHANNEL_GROUP.conf" "$SYSTEMD_DIR/$PUBLIC_UNIT.service.d/institution-evidence.conf" "$SYSTEMD_DIR/$ADMIN_UNIT.service.d/institution-evidence.conf";do
 if [[ -f "$item" && ! -L "$item" ]];then name="$(printf '%s' "$item"|tr '/' '_')";install -m0600 "$item" "$BACKUP/$name";fi
done
(cd "$BACKUP";sha256sum ./* > SHA256SUMS);chmod 0600 "$BACKUP/SHA256SUMS"
getent group "$CHANNEL_GROUP" >/dev/null||groupadd --system "$CHANNEL_GROUP"
usermod -a -G "$CHANNEL_GROUP" "$PUBLIC_USER";usermod -a -G "$CHANNEL_GROUP" "$ADMIN_USER"
install -d -m0710 -o "$PUBLIC_USER" -g "$CHANNEL_GROUP" "$RUNTIME_DIR"
install -d -m0755 "$TMPFILES_DIR"
printf 'd %s 0710 %s %s -\n' "$RUNTIME_DIR" "$PUBLIC_USER" "$CHANNEL_GROUP" > "$TMPFILES_DIR/$CHANNEL_GROUP.conf"
# Both locations must exist: no adoption of half-configured credentials.
if [[ -e "$KEY_PUBLIC" || -e "$KEY_ADMIN" ]];then
 [[ -f "$KEY_PUBLIC" && ! -L "$KEY_PUBLIC" && -f "$KEY_ADMIN" && ! -L "$KEY_ADMIN" ]]||{ echo 'Claves incompletas o enlaces no admitidos.' >&2;exit 1; }
 if [[ "$ROTATE" != true ]];then
  cmp -s "$KEY_PUBLIC" "$KEY_ADMIN"||{ echo 'Claves desalineadas; revisa antes de rotar.' >&2;exit 1; }
  node - "$KEY_PUBLIC" "$KEY_ADMIN" "$(id -g "$PUBLIC_USER")" "$(id -g "$ADMIN_USER")" <<'JS' || { echo 'Clave vencida o permisos/formato inseguros; revisa y rota en mantenimiento.' >&2;exit 1; }
const fs=require('node:fs');
try{for(let i=2;i<4;i++){const st=fs.lstatSync(process.argv[i]);if(!st.isFile()||st.nlink!==1||st.uid!==0||st.gid!==Number(process.argv[i+2])||(st.mode&511)!==416||st.size>512)throw Error();const k=JSON.parse(fs.readFileSync(process.argv[i],'utf8'));if(Object.keys(k).sort().join(',')!=='expiresAt,secret'||!/^[A-Za-z0-9_-]{43}$/.test(k.secret)||!Number.isFinite(Date.parse(k.expiresAt))||Date.parse(k.expiresAt)<=Date.now())throw Error();}}
catch{process.exit(1);}
JS
 fi
fi
if [[ ! -f "$KEY_PUBLIC" || "$ROTATE" == true ]];then
 umask 077
 TEMP_KEY="$(mktemp "$(dirname "$KEY_PUBLIC")/.evidence-key.XXXXXX")";trap 'rm -f "$TEMP_KEY"' EXIT
 node -e 'const c=require("node:crypto");process.stdout.write(JSON.stringify({secret:c.randomBytes(32).toString("base64url"),expiresAt:new Date(Date.now()+90*86400000).toISOString()})+"\n")' > "$TEMP_KEY"
 install -m0640 -o root -g "$PUBLIC_GROUP" "$TEMP_KEY" "$KEY_PUBLIC"
 install -m0640 -o root -g "$ADMIN_GROUP" "$TEMP_KEY" "$KEY_ADMIN"
 rm -f "$TEMP_KEY";trap - EXIT
fi
GID="$(getent group "$CHANNEL_GROUP" | cut -d: -f3)"
python3 - "$PUBLIC_ENV" "$ADMIN_ENV" "$KEY_PUBLIC" "$KEY_ADMIN" "$GID" "$RUNTIME_DIR" <<'PY'
from pathlib import Path
import sys,os,tempfile
for filename,key in [(sys.argv[1],sys.argv[3]),(sys.argv[2],sys.argv[4])]:
 p=Path(filename);st=p.stat();raw=p.read_text();prefix='INSTITUTION_EVIDENCE_'
 lines=[line for line in raw.splitlines() if not line.startswith(prefix)]
 lines += ['INSTITUTION_EVIDENCE_SOCKET='+sys.argv[6]+'/custodian.sock','INSTITUTION_EVIDENCE_KEY_FILE='+key,'INSTITUTION_EVIDENCE_SOCKET_GID='+sys.argv[5]]
 fd,temp=tempfile.mkstemp(prefix='.evidence-env-',dir=p.parent)
 try:
  os.fchmod(fd,st.st_mode&0o777);os.fchown(fd,st.st_uid,st.st_gid)
  with os.fdopen(fd,'w') as f:f.write('\n'.join(lines)+'\n');f.flush();os.fsync(f.fileno())
  os.replace(temp,p)
 finally:
  if os.path.exists(temp):os.unlink(temp)
PY
for unit in "$PUBLIC_UNIT" "$ADMIN_UNIT";do
 install -d -m0755 "$SYSTEMD_DIR/$unit.service.d"
 printf '[Service]\nSupplementaryGroups=%s\n' "$CHANNEL_GROUP" > "$SYSTEMD_DIR/$unit.service.d/institution-evidence.conf"
done
printf 'ReadWritePaths=%s\n' "$RUNTIME_DIR" >> "$SYSTEMD_DIR/$PUBLIC_UNIT.service.d/institution-evidence.conf"
systemctl daemon-reload
echo "Respaldo de configuración protegido: $BACKUP"
echo 'PREPARADO: no se reinició ni desplegó nada. Actualiza/arranca público primero y Admin después; verifica el handshake y una revisión sintética. Claves caducan en90 días.'
