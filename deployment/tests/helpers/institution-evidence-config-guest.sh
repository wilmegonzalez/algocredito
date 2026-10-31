#!/usr/bin/env bash
# Only inside institution-evidence-integrated's disposable container.
set -Eeuo pipefail
[[ ${EVIDENCE_CONFIG_DISPOSABLE:-} == 1 && $EUID == 0 ]] || exit 64
groupadd -g 1001 algocredito
groupadd -g 1002 algocredito-admin
groupadd -g 1003 algocredito-evidence
useradd -u 1001 -g algocredito -M algocredito
useradd -u 1002 -g algocredito-admin -M algocredito-admin
install -d -m0750 -o root -g algocredito /etc/algocredito
install -d -m0750 -o root -g algocredito-admin /etc/algocredito-admin
printf 'SYNTHETIC_PUBLIC_SETTING=keep\n' > /etc/algocredito/algocredito.env
printf 'SYNTHETIC_ADMIN_SETTING=keep\n' > /etc/algocredito-admin/admin.env
chmod 0640 /etc/algocredito/algocredito.env /etc/algocredito-admin/admin.env
chgrp algocredito /etc/algocredito/algocredito.env
chgrp algocredito-admin /etc/algocredito-admin/admin.env
install -d /tmp/evidence-tools
cat > /tmp/evidence-tools/systemctl <<'MOCK'
#!/bin/sh
case "$1" in is-active) test -f /tmp/evidence-unit-active;; daemon-reload) exit 0;; *) exit 64;; esac
MOCK
chmod 0755 /tmp/evidence-tools/systemctl
export PATH=/tmp/evidence-tools:$PATH
helper=/work/deployment/scripts/configure-institution-evidence.sh
bash "$helper"
[[ ! -f /etc/algocredito/institution-evidence.json ]]
touch /tmp/evidence-unit-active
if bash "$helper" --apply --confirm algocredito-evidence >/dev/null 2>&1;then exit 1;fi
rm /tmp/evidence-unit-active
bash "$helper" --apply --confirm algocredito-evidence
first="$(sha256sum /etc/algocredito/institution-evidence.json|cut -d' ' -f1)"
bash "$helper" --apply --confirm algocredito-evidence
[[ "$first" == "$(sha256sum /etc/algocredito/institution-evidence.json|cut -d' ' -f1)" ]]
bash "$helper" --apply --rotate --confirm algocredito-evidence
[[ "$first" != "$(sha256sum /etc/algocredito/institution-evidence.json|cut -d' ' -f1)" ]]
cmp /etc/algocredito/institution-evidence.json /etc/algocredito-admin/institution-evidence.json
[[ $(stat -c '%a:%u:%g' /run/algocredito-evidence) == 710:1001:1003 ]]
[[ $(stat -c '%a:%u:%g' /etc/algocredito/institution-evidence.json) == 640:0:1001 ]]
[[ $(stat -c '%a:%u:%g' /etc/algocredito-admin/institution-evidence.json) == 640:0:1002 ]]
! id -G algocredito-admin | tr ' ' '\n' | grep -qx 1001
grep -qx SYNTHETIC_ADMIN_SETTING=keep /etc/algocredito-admin/admin.env
grep -qx 'ReadWritePaths=/run/algocredito-evidence' /etc/systemd/system/algocredito-api.service.d/institution-evidence.conf
for dir in /var/backups/algocredito-evidence/*;do (cd "$dir";sha256sum -c SHA256SUMS >/dev/null);done
echo 'PASS: provisión/rotación, respaldo, permisos mínimos y servicio activo rechazado (systemctl simulado; solo contenedor desechable).'
