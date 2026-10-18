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

## Pruebas operativas desde macOS sin servidor de staging

QEMU/HVF existente permite un Debian arm64 temporal sin instalar herramientas
host ni usar producción. El cierre159 ejecutó Debian13.7 real: flock/kernel,
concurrencia de update.sh y unidades systemd reales, además de PostgreSQL17
157→159 aislado. Nuevo harness `tests/native-updater-concurrency.test.sh`, solo
en guest explícitamente marcado desechable; sus dobles DB/API/Nginx quedan
declarados. Candidato1.4.1 reproducible preparado sin instalarlo.

[Procedimiento, resultados y limpieza](reports/operational159-debian-2026-10-17.md).
Esto cierra la omisión nativa de flock; no sustituye el E2E del **paquete instalado**
Debian12/13 de la sección siguiente. La restricción del propietario impidió esa
instalación en esta tarea. No se declara una VM12/amd64 ejecutada ni un PASS de
producción por haber pasado el harness.

## E2E real descartable

Requisitos host Linux: QEMU/KVM, `cloud-localds`, `gpgv`, llave Debian Cloud y
acceso a `cloud.debian.org`. Usa un paquete previamente generado desde un
checkout limpio y su checksum externo; el harness no empaqueta el checkout.

```bash
bash deployment/tests/production-vm-e2e.sh \
  --debian 12 \
  --package /ruta/paquete.tar.gz \
  --hostname algocredito-debian-12.example.test

bash deployment/tests/production-vm-e2e.sh \
  --debian 13 \
  --package /ruta/paquete.tar.gz \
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

## Audit16 — Procedimiento de release y recuperación

Estado evaluado el2026-10-10: **NO-GO**, no autorización de producción.
[Auditoría canónica](../backend/docs/PRODUCTION_READINESS_AUDIT.md) y
[evidencia resumida](reports/production-readiness-audit.json). Los PASS de
fixtures/DB no acreditan Debian instalado, recuperación del destino ni
integraciones externas. Repetir esos controles sobre el candidato final.

Este procedimiento reutiliza los scripts anteriores; no crea otro instalador,
pipeline o sistema de backup. Responsable por designar: operador de release,
DBA/recuperación, seguridad y aprobador de negocio. Antes de una operación real
acordar ventana, responsables, RPO/RTO, criterios de aborto y comunicaciones;
no existen objetivos numéricos aprobados en esta auditoría.

1. **Preparar y revisar.** Detectar versión/schema del repositorio, del manifiesto
   y del servidor; revisar el diff completo y autorizar el release commit en una
   tarea separada. Mantener las pruebas P0 y los cambios previos. Resolver el
   FAIL de billing y la revisión de dependencias; probar las integraciones que
   realmente se habilitarán. Un paquete de HEAD anterior no representa el árbol
   pendiente, aunque lleve la misma versión comercial.
2. **Construir y distribuir.** Desde el commit limpio revisado:
   `bash deployment/scripts/package-release.sh --output artifacts`.
   Conservar paquete, checksum externo, manifiesto y origen confiable. Verificar
   la firma si existe; nunca usar bypass de limpieza/integridad/compatibilidad.
   Ejecutar el E2E real Debian12/13 de arriba usando ese paquete. Para el manual,
   seguir el mismo `install.sh` y gate, sin omitir reboot, rerun ni controles.
3. **Preflight y respaldo.** En el servidor autorizado, revisar estado con
   `status.sh`; el updater invoca `preflight.sh --update` con su contexto real.
   `backup.sh --database` usa el rol backup separado. Comprobar checksum/TOC y
   ejecutar `restore.sh --test` en un destino desechable autorizado. Asegurar
   además respaldo de archivos privados/configuración/secretos, cifrado y copia
   fuera del host según política aprobada. El backup PostgreSQL por sí solo no
   recupera documentos ni claves. No imprimir credenciales ni probar restore
   destructivo sobre la base instalada. Para fresh install usar `install.sh`
   conforme al README y `preflight.sh --install`, no una ruta alternativa.
4. **Quiesce y actualización.** Para una migración que exige ventana, utilizar
   el mecanismo existente:
   `sudo /usr/local/lib/algocredito/update.sh /ruta/paquete.tar.gz --backup --maintenance-window`.
   Detiene el API durante la migración; coordinar también escritores externos,
   cron/colas independientes y cualquier segunda instancia antes de continuar.
   El modo normal no garantiza quiesce de todos esos escritores. Verificar que
   la ventana y el modo declarado por las migraciones correspondan. El flujo
   manual equivalente conserva preflight → backup verificado → detención
   aprobada → `migrate.sh` con rol migrador → verify → activación/reinicio; no
   ejecutar SQL suelto ni aplicar migraciones con el runtime.
5. **Arranque y comprobación.** El updater exige health y frontend nuevo antes
   de finalizar. Ejecutar `verify.sh`, `status.sh` y `production-readiness.sh`
   sobre la instalación; comprobar servicios, PostgreSQL/runtime, Nginx/TLS,
   ClamAV, backup/timer, reloj y permisos efectivos. Hacer smoke autenticado de
   roles/tenant/sucursal/cartera con operaciones sintéticas autorizadas; no
   repetir un cobro real para probar. Conservar correlation IDs sanitizados.
6. **Monitorear y abortar.** Revisar errors, readiness, workers/backlog y alertas
   externas atendidas durante la ventana acordada. Ante fallo, detener nueva
   actividad financiera y conservar logs/snapshot de diagnóstico. No repetir
   ciegamente operaciones con resultado desconocido ni activar purge/ajustes.
7. **Elegir recuperación.** Sin avance de schema, el updater puede rollback
   automático si sus contratos lo permiten. Con schema avanzado, verificar el
   rango del manifiesto anterior: no forzar su activación ni inventar un DOWN.
   Si el anterior no es compatible, decidir roll-forward corregido o restore
   autorizado con DBA/negocio. Restore necesita considerar operaciones posteriores
   al backup, archivos y secretos; no borrar historia para que el software viejo
   arranque. El paquete anterior151 observado no es compatible con152.
8. **Verificación posterior.** Repetir schema/ledger/checksums/roles, health,
   controles de aislamiento, respaldos y revisión de eventos financieros según
   autoridades existentes. Registrar resultado, responsable por rol, tiempos
   medidos y pendientes. Un FAIL esencial mantiene NO-GO; un servicio opcional
   solo es NOT APPLICABLE si su deshabilitación está documentada/aprobada.

La ruta manual no omite respaldos, preflight, integridad, salud ni compatibilidad.
Los comandos con privilegios anteriores son instrucciones para una operación
futura autorizada; no fueron ejecutados contra producción durante Audit16.
