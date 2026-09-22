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

Configuración pública queda en
`/etc/algocredito/production-gate.conf`, root-only. No contiene credenciales.

## E2E real descartable

Requisitos host Linux: QEMU/KVM, `cloud-localds`, `gpgv`, llave Debian Cloud y
acceso a `cloud.debian.org`.

```bash
bash deployment/tests/production-vm-e2e.sh \
  --debian 12 \
  --hostname algocredito-debian-12.example.test

bash deployment/tests/production-vm-e2e.sh \
  --debian 13 \
  --hostname algocredito-debian-13.example.test
```

Harness verifica firma GPG y SHA-512 de imagen oficial. Crea VM 4 GB sin swap,
mantiene Node/PostgreSQL/Ansible ausentes, configura únicamente escenario TLS
local confiable y regla UFW preexistente, copia artefacto, ejecuta dry-run,
instala, reinicia, ejecuta gate y repite instalación.

TLS E2E usa CA efímera confiada dentro de VM. No usa Certbot público porque
Let's Encrypt no puede alcanzar VM detrás de NAT; gate sí valida flujo Certbot
cuando instalación real lo habilita.

Workflow [production-readiness.yml](../.github/workflows/production-readiness.yml)
ejecuta matriz Debian 12/13 en QEMU real para pull requests relevantes, tags
`v*` y ejecuciones manuales. Check debe configurarse como obligatorio antes de
publicar releases.

## Incidentes convertidos en gates

| Incidente real | Prueba que lo reproduce | Corrección/gate | Estado esperado CI |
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

`PASS` en esta tabla significa condición que workflow debe demostrar. Una
release no es publicable si falta job Debian 12, Debian 13 o cualquiera falla.
