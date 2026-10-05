# Production Readiness Gate de AlgoCredito

Release publicable exige dos pruebas distintas:

1. Gate local sobre servidor ya instalado.
2. Instalación limpia real en VMs Debian 12 y 13 desde imagen oficial firmada.

## Gate local

```bash
sudo /usr/local/lib/algocredito/production-readiness.sh
```

Salida usa `PASS`, `WARN` y `FAIL`. Cualquier `FAIL` devuelve código no cero.
Reglas UFW propias pueden declararse explícitamente:

```bash
sudo /usr/local/lib/algocredito/production-readiness.sh \
  --require-ufw-rule 8443/tcp
```

Gate valida estado `INSTALLED`, release actual, schema exacto, ledger sin gaps,
Nginx, API, frontend, PostgreSQL runtime, backup real, ClamAV limpio/EICAR,
socket y firmas, TLS, Certbot cuando está habilitado, UFW, puertos internos,
Node, UTC/NTP, locale, swap, disco, servicios y permisos de secretos.

Gate ejecuta servicio de backup una vez y exige `Result=success`, exit code
cero y `lastBackupOk=true`; timer habilitado por sí solo nunca cuenta como sano.

Los probes ClamAV usan un directorio 0700 y archivos 0600 del usuario de la
aplicación. `clamdscan --stream` transmite los bytes, como el scanner backend;
el daemon no necesita leer archivos privados. Logs y entornos permanecen en
otro directorio privado de root; ambos temporales se eliminan al finalizar.

Configuración pública queda en
`/etc/algocredito/production-gate.conf`, root-only. No contiene credenciales.

## E2E real descartable

Requisitos host Linux: QEMU/KVM, `cloud-localds`, `gpgv`, llave Debian Cloud y
acceso a `cloud.debian.org`. Usa un paquete previamente generado desde un
checkout limpio y su checksum externo; el harness no empaqueta el checkout.

```bash
bash deployment/tests/production-vm-e2e.sh \
  --debian 12 \
  --package artifacts/algocredito-1.3.12.tar.gz \
  --hostname algocredito-debian-12.example.test

bash deployment/tests/production-vm-e2e.sh \
  --debian 13 \
  --package artifacts/algocredito-1.3.12.tar.gz \
  --hostname algocredito-debian-13.example.test
```

Harness verifica firma GPG y SHA-512 de imagen oficial. Crea VM 4 GB sin swap,
mantiene Node/PostgreSQL/Ansible ausentes, configura únicamente escenario TLS
local confiable y regla UFW preexistente, verifica/transfiere el paquete sellado
y su checksum, ejecuta dry-run, instala, reinicia, ejecuta gate y repite
instalación. El script de pruebas se transfiere por separado porque las pruebas
no forman parte del paquete instalable.

El rerun compara OID de DB, ledger, conteos, hashes de los archivos de secretos,
ownership/permisos, unidades, sitio Nginx y `current`. Consulta HTTPS real de
SPA, health, sesión sin autenticación y runtime-config, valida ocurrencias y
valores de los headers y ejecuta `nginx -t`, `verify.sh` y `status.sh`.
Credenciales S2S sintéticas y resolución local bloquean contacto con AlgoBack
sólo dentro de la VM desechable; se conservan los orígenes de su CSP. Este E2E
no certifica AlgoBack/3DS ni un restore de datos operativos reales.

Si la publicación cloud no ofrece `SHA512SUMS.sign` o no valida con una llave
oficial confiable, el harness falla antes de arrancar la imagen. No se omite
la firma. Una VM preparada desde ISO oficial con checksum firmado puede ejecutar
las mismas fases del guest con `PRODUCTION_E2E_SOURCE_ROOT` apuntando a un
paquete íntegro; debe conservarse evidencia de verificación del medio y de
las ejecuciones reales. El marcador desechable y el hostname exacto siguen
siendo obligatorios.

TLS E2E usa CA efímera confiada dentro de VM. No usa Certbot público porque
Let's Encrypt no puede alcanzar VM detrás de NAT; gate sí valida flujo Certbot
cuando instalación real lo habilita.

Ejecución manual/local únicamente: no hay CI/CD ni GitHub Actions. Antes de
publicar una release, quien la publica ejecuta ambos comandos (Debian 12 y 13)
en un host Linux con QEMU/KVM y conserva el resultado.

## Incidentes convertidos en gates

| Incidente real | Prueba que lo reproduce | Corrección/gate | Estado esperado |
|---|---|---|---|
| Node requerido antes del bootstrap | VM comienza sin `node`/`npm`; dry-run primero | lectura de versión sin Node y bootstrap posterior | PASS |
| Preflight exigía herramientas administradas | dry-run limpio sin PostgreSQL/Ansible | preflight `--install` solo exige bootstrap externo | PASS |
| NodeSource con `Signed-By` conflictivo | contrato `clean-debian-bootstrap.test.sh` y rerun VM | normalización única e idempotente | PASS |
| 4 GB RAM sin swap causaba OOM | VM fija 4096 MB y comienza sin swap | Ansible crea 4 GB; gate exige mínimo y una entrada fstab | PASS |
| ClamAV sin `main` dejaba daemon sin socket | VM empieza sin ClamAV/firmas | bootstrap `main`/`daily`; gate prueba socket, limpio y EICAR | PASS |
| Migración histórica destructiva bloqueaba fresh install | `fresh-install.test.sh` y schema exacto E2E | baseline canónico actual; upgrades solo para DB existente | PASS |
| Fallo de migración ocultaba estado real | `migration-observability.test.sh` | resumen sanitizado y ledger verificable | PASS |
| Instalación parcial parecía instalada | state machine y gate | solo `INSTALLED` pasa; `FAILED_PARTIAL` falla | PASS |
| Warnings locale se tomaban como error | `locale-and-stderr.test.sh` y gate post-reboot | locale C.UTF-8; éxito por exit code | PASS |
| Rol backup tenía BYPASSRLS sin SELECT | `backup-role-access.test.sh` y gate | grants actuales/futuros, SELECT RLS, dump y restore list | PASS |
| Timer backup enabled pero roto | gate arranca/valida servicio mediante instalación | enabled + active + ejecución y estado correcto | PASS |
| UFW podía perder reglas existentes | regla 8443 antes de instalar y después del rerun | tareas aditivas; gate exige regla declarada | PASS |

`PASS` en esta tabla significa condición que la ejecución manual del E2E debe
demostrar. Una release no es publicable si falta la ejecución Debian 12,
Debian 13 o cualquiera falla.
