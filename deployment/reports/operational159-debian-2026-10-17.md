# Certificación operativa159 sin staging — 2026-10-17

**Bloqueo nativo de flock: CERRADO. Candidato: reproducible e íntegro, sin instalar.**

**GO del alcance operativo probado en Debian13 arm64; NO-GO de certificación
productiva integral**, según la política vigente de paquete instalado en Debian12/13.
La restricción expresa «No publicar ni instalar el paquete» se respetó. No se
convierte un harness con servicios controlados en una instalación real del candidato.
El propietario conserva la decisión de autorizar pasos posteriores.

[Manifest y resultados](operational159-debian-2026-10-17.json) ·
[evidencia y SHA256SUMS](operational159-debian-2026-10-17-evidence/SHA256SUMS).

## 1. Entorno viable y estado detectado

Al iniciar, árbol limpio en `333dd89e4568ca07b85608f5746da15d0f08f6f8`, producto
**1.4.1**, schema esperado/baseline159. Es un commit posterior al cierre local1.4.0;
no se cambió versión ni se hizo commit/push/tag. La DB persistente157 se tomó del
contexto suministrado y **no se abrió ninguna conexión a ella** en esta tarea.

Mac arm64, macOS27.0.1,8GB RAM,8CPU lógicas y unos22GiB libres al entrar. QEMU11.1.2
ya estaba instalado; `kern.hv_support=1` y arranque HVF comprobado realmente. Sin
instalar herramientas globales, UTM, contenedores ni modificar configuración host.

Se creó Debian13.7 arm64 real,2CPU,2048MiB y disco qcow2 de16GiB virtuales (~2.5GB
físicos), sin backing disk operativo ni carpetas compartidas. Firmware QEMU leído
read-only, variables UEFI privadas; SSH exclusivamente127.0.0.1 y clave efímera.
Solo se transfirió fuente pública mediante git archive, sin `.env` ni credenciales.
La preparación, sudo y paquetes del SO ocurrieron **dentro de la VM desechable**.
No se instaló el candidato ni se contactó producción/AlgoBack.

Medio: ISO netinst `debian-13.7.0-arm64-netinst.iso`,735358976 bytes. Firma oficial
Debian CD verificada con fingerprint
`DF9B9C49EAA9298432589D76DA87E80D6294BE9B`, en un GNUPGHOME temporal aislado. SHA512
verificado antes de ejecutar el medio. Los cortes del mirror se resolvieron con
rangos reanudables y validación del archivo completo; no se rebajó la verificación.
La imagen Cloud consultada no ofrecía `.sign`; no se fingió una firma de Cloud.

[Verificación oficial de Debian](https://www.debian.org/CD/verify.es.html) y
[plataforma virt de QEMU](https://www.qemu.org/docs/master/system/arm/virt.html).
Se conservaron la firma, sumas y clave pública de Debian como evidencia; las claves
privadas SSH, la ISO y el disco se eliminaron al finalizar.

Dentro del guest: `flock` util-linux2.41.5, systemd257.13, PostgreSQL17.11 y
Node24.18.0. El binario Node24 se verificó con la suma oficial antes de usarlo.
Ninguna unidad systemd fallida quedó al cierre.

## 2–4. flock, concurrencia y actualizador

| Prueba ejecutada en Debian real | Resultado |
|---|---|
| failure-paths canónico, antes omitía la carrera | **31 caminos PASS**, caso nativo ejecutado, cero OMITIDA de flock |
| update-rollback canónico | **PASS**, conserva dobles declarados para comandos/infraestructura |
| Dos procesos reales de update.sh con paquetes sintéticos sellados | **PASS**, primero en barrera tras adquirir flock; segundo rechazado en bloqueo |
| Estado durante el bloqueo | **PASS**, current no cambia por el segundo; después hay exactamente una activación exitosa |
| Fallo inducido del actualizador antes de mutar | **PASS**, termina y el siguiente update adquiere el cerrojo |
| Servicio systemd real sostiene el mismo flock | **PASS**, updater excluido mientras activo; parada libera y siguiente update completa |
| Servicio systemd real termina con exit23 | **PASS**, estado failed y ExecMainStatus23 observados; cerrojo liberado; siguiente update completa |
| release-integrity en Debian y macOS | **PASS** tras corrección mínima de la prueba |
| deployment-contract canónico | **PASS**, es prueba de contrato, no prueba de instalación real |
| PostgreSQL real: historia157→159 | **PASS**, migrador oficial con maintenance, datos intactos, runtime no dueño/RLS, SQL/repetición/no-op |

El nuevo harness reutiliza las funciones de paquetes/layout del canónico, sin
copiar el instalador ni crear un actualizador alternativo. Retira solo el shim
de flock en el escenario de updater: `/usr/bin/flock` y el kernel Linux son reales.
Las unidades systemd externas al fixture son reales. Mantiene explícitamente
los dobles canónicos de DB/API/Nginx; su PASS **no** significa que el candidato
sirvió tráfico real. La prueba PostgreSQL independiente sí aplica158/159 realmente
en clúster temporal. No se suman ambas como si fueran un E2E instalado único.

Corrección RED/GREEN: `release-integrity.test.sh` probaba primero `stat -f` BSD.
GNU stat interpretaba `-f` como filesystem y producía salida parcial para la ruta
válida antes de fallar por el otro operando; el fallback añadía640. Se priorizó
`stat -c` GNU y se conserva fallback BSD, como el harness existente de instalación.
Mismas assertions de640/750, sin modificar permisos, instalador, runtime ni Financial
Core. RED y GREEN preservados; no se omite ni se relaja la prueba fallida.

## 5. Candidato verificable, no instalado

Paquete preparado **dos veces con el empaquetador canónico**, desde el commit
limpio de entrada y SOURCE_DATE_EPOCH del commit. `cmp` confirmó igualdad completa
de los dos `.tar.gz`, no solo de metadatos. No se sobrescribió el paquete previo
que ya tenía el propietario en artifacts/.

- Versión1.4.1, release `1.4.1-bbf8fc023bae`.
- gitCommit `333dd89e4568ca07b85608f5746da15d0f08f6f8`, gitDirty=false **al construir**.
- Schema/baseline/mínimo/máximo159; Node major24.
- Total5586 archivos: runtime5431, deployment151, otros4.
- SHA256 del tar: `e6861b7983a1b87eb9c731f7c34ff77632fdd4f325030c1dd4e6b4db1052b947`.
- Content SHA256: `bbf8fc023bae570e16a9599115ec0e2cb39b735b53e346dab4b67dbe0a4e04fc`.
- [Paquete local](../../artifacts/candidates/1.4.1-333dd89-ops/algocredito-1.4.1.tar.gz)
  y [checksum](../../artifacts/candidates/1.4.1-333dd89-ops/algocredito-1.4.1.tar.gz.sha256).

Verificador canónico PASS: manifiestos completos, SHA de cada archivo, permisos
normalizados, ausencia de symlinks, baseline159 y dependencias de producción del
lock (sin scripts de instalación ni restricciones de plataforma). La creación
canónica ejecutó las pruebas/builds de sus componentes; no se inventan conteos
nuevos a partir de logs internos que el empaquetador limpia.

Revisión: no `.env`, claves de operador, dumps operativos, .git, cachés, trazas,
logs temporales, directorios de build ni paquetes parciales. Los ejecutables npm
`.bin` no se incluyen. Tres archivos de test de la dependencia pública jsrsasign
contienen claves de ejemplo públicas; se clasificaron como vectores del paquete
npm fijado y verificado por SRI, no secretos de empresa ni credenciales usadas por
AlgoCrédito. Se listan sin revelar su material en candidate-audit.json. No se
cambió ni se reempacó esa dependencia a mano. No se detectaron tokens Authorization.
Esta inspección no sustituye una auditoría completa de vulnerabilidades npm.

Los avisos npm de deprecación de jsrsasign/node-domexception se conservan; no se
actualizaron dependencias para ocultarlos. El paquete no se firmó: firma opcional,
SHA y origen confiable siguen obligatorios; si se usa una firma, debe verificarse.

La corrección de la prueba y el nuevo harness se hicieron **después** de construir:
el checkout final tiene solo cambios de pruebas/docs/evidencia sin commit. No se
pretende que el candidato contenga esos cambios posteriores; scripts/runtime/SQL
instalables siguen siendo los mismos del HEAD identificado. Nuevas modificaciones
a contenido instalable exigirían otro candidato, no editar este tar sellado.

## 6. Integridad158/159

SQL, preflight y verify158/159 dentro del candidato son byte idénticos al repo/HEAD.
Baseline159 SHA coincide con su manifest. No se editó ninguna migración ni baseline.
159 exige `migration-window: maintenance`; el migrador rechaza ejecutar sin ventana
(según las pruebas certificadas previas). El upgrade157→159 volvió a pasar en Linux
con datos sintéticos y roles reales; las guardas y regresiones financieras locales
1097 PASS del cierre159 siguen siendo evidencia previa, no una nueva ejecución aquí.
No se volvieron a auditar ni modificar módulos financieros.

## 7. Riesgos y alcance pendiente

El bloqueo específico de flock está cerrado. **No queda un fallo de esa prueba.**
El nuevo RED fue solo una lectura de permisos del harness y ya está GREEN en ambos
SO. No existe prueba de compromiso de datos históricos ni defecto financiero nuevo.

NOT RUN por las restricciones de esta tarea:

- Instalación/activación del candidato1.4.1 en VM: prohibida expresamente.
- E2E integral de ese paquete instalado, gate Nginx/API/ClamAV/TLS/reboot/rerun.
- Debian12 y amd64; no se extrapola un PASS de arm64 a un E2E de otra plataforma.
- Producción: preflight, inventario real, backup operativo, despliegue o smoke.
- Migraciones persistentes, recuperación de DB operativa, banco/AlgoBack real.

La política vigente de [PRODUCTION_READINESS.md](../PRODUCTION_READINESS.md#e2e-real-descartable)
exige paquete instalado y E2E real Debian12/13 para certificar un **release
publicable general**. No se eliminó ni se consideró satisfecha por pruebas con
dobles. No hace falta un servidor de staging: una VM QEMU desechable ya demostró
ser viable; el candidato puede probarse allí posteriormente si se autoriza
instalarlo. Esa instalación sería dentro de la VM, nunca en producción.

## 8. Despliegue manual futuro, sujeto a aprobación

1. Identificar el candidato exacto, versión/schema y ruta de ledger/checksums
   del servidor; no asumir que su estado actual coincide con el contexto local.
   Cerrar la política de E2E instalado antes de una certificación integral.
2. Comprobar SHA externo y origen confiable; validar firma si existe. Extraer y
   ejecutar preflight canónico con el contexto de instancia real. Verificar
   espacio, servicios y separación runtime/migrator/backup; no usar runtime como
   cuenta de respaldo ni saltar compatibilidad/checksums.
3. Acordar ventana, controlar todos los writers/colas y documentar snapshot/corte,
   RPO/RTO y responsables. Crear backup completo comprobable y conservar código,
   configuración, claves y adjuntos anteriores. El backup del updater es anterior
   a parar API: no acredita por sí solo RPO0.
4. Desde el paquete aprobado usar solo el flujo recomendado:
   `sudo ./update.sh --maintenance-window --backup`.
   No rolling, SQL suelto, reinstalación que cree otro tenant ni restauración
   automática. flock excluye update/rollback;159 exige maintenance.
5. Orden real: integridad/preflight de servidor, copia inactiva, backup/legibilidad,
   parada del API, compatibilidad/ledger/preflight SQL por versión, migración y
   verify/grants/schema, activación y health/Nginx. El preflight SQL va después
   del backup y antes de aplicar su SQL; no se presenta otro orden ficticio.
6. Exigir159 exacto, configuración/rango del backend coherentes, RLS/privilegios,
   health y release activo. Smoke autorizado de Numeraciones/Caja/Usuarios,
   permisos, preview sin consumo e historia/reimpresión. Operaciones reales de
   dinero solo con autorización específica de negocio. Reabrir tras validación.

Ninguno de estos pasos se ejecutó sobre el servidor productivo.

## 9. Recuperación157→159

**Rollback solo de código no es una opción segura.**158 retira escritura de
contadores por cajero; el escritor anterior falla42501.159 mantiene ese cambio y
el candidato exige schema159. Volver symlink/config a157 no revierte PostgreSQL.
Los controles probados detienen recuperación automática si schema avanzó o es
incierto; no reabrir contadores ni falsificar EXPECTED_SCHEMA_VERSION.

- Fallo antes de avanzar/activar: confirmar schema anterior intacto y revisar
  cleanup/servicio/health antes de reabrir; no inferirlo por un exit code aislado.
- Schema avanzado o desconocido: mantener mantenimiento, guardar logs y un backup
  íntegro del estado fallido; no activar el escritor viejo. Preferir forward-fix
  compatible recertificado, con nuevo upgrade si hace falta;159 lista es inmutable.
- Restauración como último recurso y decisión explícita del propietario/DBA:
  comprobar SHA/legibilidad de dump anterior, claves/config/adjuntos, espacio,
  privilegios y RPO/RTO. Restaurar en destino separado mediante
  `restore.sh --into-env /ruta/protegida/restore-target.env /ruta/respaldo/postgresql.dump`.
  Confirmar destino y restaurar versión coherente de BD/código/configuración,
  ownership/grants/RLS y adjuntos. Validar historia y regresiones antes de conectar
  runtime y abrir. No sobrescribir por comodidad la DB fallida.
- Reconciliar operaciones/eventos entre snapshot y corte; el backup no recupera
  escrituras posteriores. No repetir pagos/cargos a ciegas ni improvisar si faltan
  claves, respaldo íntegro o decisión de RPO. No se ejecutó recuperación persistente.

## 10. Veredicto

**PASS / GO del cierre operativo específico** de exclusión mutua, liberación de
locks, fallos controlados y upgrade157→159 en Debian13 arm64. Candidato1.4.1
reproducible e íntegro disponible localmente, no publicado ni instalado.

**NO-GO de certificación productiva integral del release general**, porque el E2E
instalado Debian12/13 de la política vigente permanece NOT RUN y no fue autorizado
instalar el candidato. Esta limitación no reabre el fallo de flock ya resuelto ni
obliga a usar producción para probar: la VM temporal es la alternativa verificada.
No se declara READY FOR PRODUCTION ni se autoriza despliegue.

## Reproducir sin servidor de staging

Preparar de nuevo una VM desechable Debian arm64 mediante el QEMU existente:
verificar firma/SHA de ISO oficial,2CPU/2GiB,disco privado16GiB, sin carpetas ni
conexiones productivas, SSH127.0.0.1 y clave efímera. Crear únicamente dentro del
guest el marcador `/etc/algocredito-disposable-ops`, usuario de pruebas con sudo y
herramientas Node24/PostgreSQL17/openssl/python3/rsync. No ejecutar en host/servidor
operativo; no usar claves/dumps de producción. Transferir fuente HEAD mediante
git archive, no `.env` ni node_modules host ni instalar el candidato.

Como usuario de prueba **no root** en ese guest:

```bash
export PATH=/usr/lib/postgresql/17/bin:/usr/local/bin:$PATH
bash deployment/tests/failure-paths.test.sh
bash deployment/tests/update-rollback.test.sh
bash deployment/tests/release-integrity.test.sh
bash deployment/tests/deployment-contract.test.sh
bash deployment/tests/native-updater-concurrency.test.sh
NUMBERING_HISTORY_SOURCE=157 bash deployment/tests/upgrade-numbering-current.test.sh
```

El harness nativo exige Debian y marcador explícito, usa datos/paquetes sintéticos
y elimina sus unidades y temporales. Su límite de dobles está impreso en la salida.
Guardar logs sin secretos y hashes; apagar QEMU y eliminar disco, claves y medio al
terminar. Esta tarea confirmó el cierre SSH, proceso terminado y limpieza efectiva.
