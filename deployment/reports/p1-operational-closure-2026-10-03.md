# Cierre de los cuatro P1 operacionales — 2026-10-03

Alcance: repositorio actual, instalación Debian desechable y validación local.
Sin commit, push, tag, cambios de SQL/billing ni deploy a producción. P0 nuevo: 0.
La certificación final continúa **BLOCKED**. Evidencia estructurada:
[p1-operational-closure-2026-10-03.json](p1-operational-closure-2026-10-03.json).

## 1. Debian E2E

| Control | Resultado / evidencia ejecutada |
| --- | --- |
| Entorno | Debian **13.7 arm64**, QEMU/HVF, 2 CPU, 4 GB RAM, disco privado, NAT/SSH sólo en loopback |
| Medio | ISO netinst oficial; SHA-512 y firma Debian CD verificados antes de arrancar |
| Stack instalado | Node **24.21.0**, PostgreSQL **17.11**, Nginx **1.26.3**, systemd **257.13**, ClamAV **1.4.3** / daily **28142** |
| Release / schema | **1.3.12-633ca6111d09 / 145**, paquete original sellado del commit `3d9e2a76f7f7aa4197478eef377b7f260268d0eb` |
| Primera instalación | **PASS**, `install.sh --answers ... --non-interactive`, Ansible 135 OK / 68 changed / 0 failed; dry-run previo inmutable |
| Reboot | **PASS**, arranque del disco instalado; servicios activos y ninguna unidad fallida |
| Segunda instalación | **PASS**, mismo instalador y answers; Ansible 121 OK / 4 changed / 0 failed |
| Idempotencia | **PASS**, OID de DB, ledger completo, conteos de 210 tablas públicas, 7 archivos de configuración/unidades, hashes de secretos, ownership/permisos y `current` idénticos; 10 tablas no vacías del baseline/configuración conservadas |
| Nginx | **PASS**, `nginx -t` real dentro de Debian antes/después del rerun; sitio sin duplicados |
| PostgreSQL | **PASS**, tres identidades distintas runtime/migrator/backup, conexiones reales, schema 145, ledger/checksums, RLS/políticas y grants de secuencias |
| systemd | **PASS**, API, backup timer, clamav-daemon/freshclam activos/habilitados; API ejecutada como `algocredito`, `Restart=on-failure` |
| Frontend / API | **PASS**, SPA/runtime-config servidos por Nginx; health 200; sesión sin autenticar 401; `verify.sh` correcto |
| status.sh | **PASS**, INSTALLED / UPGRADE, release intentado y activo actuales, schema 145/145; backup correcto; restore probado **NUNCA**, conservado sin falsificación |
| TLS | **PASS** en la VM: CA efímera confiable, SAN correcto, permisos de clave y cliente HTTPS con verificación estricta; emisión ACME pública no ejecutada |
| Limpieza | **PASS**, VM detenida, disco/SSH/claves TLS/snapshots temporales eliminados; evidencia local retenida con permisos restringidos |

La autenticidad del medio se comprobó con la llave Debian CD
`DF9B9C49EAA9298432589D76DA87E80D6294BE9B`, conforme a
[la verificación oficial de Debian](https://www.debian.org/CD/verify).
Debian 12/amd64 no fue ejecutado en esta tarea; la política ampliada de release
12+13 de `PRODUCTION_READINESS.md` permanece vigente.

**Defecto operacional reproducido:** el gate del paquete 1.3.12 terminó
**FAIL: 66 PASS / 2 FAIL**. El usuario de la aplicación no podía atravesar el
directorio temporal 0700 de root; además, el análisis por ruta requería acceso
del daemon a los fixtures. No era un fallo del daemon ni de sus firmas.

La corrección separa los dos fixtures en un directorio 0700 del usuario de la
aplicación, archivos 0600, y usa `clamdscan --stream`, igual que el backend.
Los logs/entornos siguen privados de root y ambos temporales se limpian.
Archivo limpio aceptado y EICAR detectado: **PASS**, gate **68 PASS / 0 WARN /
0 FAIL**, dos ejecuciones contra los servicios reales antes/después del rerun.

Se probó una **copia aislada del gate corregido**, con sus dependencias
instaladas, sin modificar el gate instalado ni el paquete original. La segunda
instalación fue real; el flujo completo con un nuevo paquete que incluya esta
corrección está **BLOQUEADO / PENDIENTE DE RELEASE COMMIT**.

El harness también se ajustó a contratos existentes: excepciones RLS globales
exactas de la prueba canónica, CORP del middleware de orígenes, extensiones de
la CA del fixture y persistencia del guest después del reboot. Python se prepara
antes de extraer el paquete dentro de la VM. No se modificaron SQL, backend ni
controles de TLS/CORS para conseguir el resultado.

## 2. Restore operativo

| Campo | Resultado |
| --- | --- |
| Backup operativo reciente | **BLOQUEADO**: ruta/archivo no proporcionado |
| Checksum correspondiente | **BLOQUEADO**: falta `<backup-operativo>.dump.sha256` junto al dump |
| Fecha backup | No disponible; no se inventó |
| Restore oficial operativo | **BLOQUEADO**: no se ejecutó sobre un dump operativo |
| Schema / migration history | **BLOQUEADO** para ese backup |
| RLS / aislamiento / roles / ownership / grants | **BLOQUEADO** para ese backup |
| Constraints / secuencias / conteos / conexión runtime | **BLOQUEADO** para ese backup |
| Resultado | **BLOQUEADO POR ENTORNO** |

Faltan un `.dump` reciente generado por el mecanismo de backup de una instancia
operativa y su `.dump.sha256`, o acceso autorizado de lectura a ambos. La VM
produjo backups mediante el servicio usado por el timer: **PASS del mecanismo**.
Son de una instalación de prueba sin datos operativos; no cierran este P1.
El restore oficial de fixtures locales volvió a pasar con datos sintéticos,
RLS/roles/constraints/secuencias/runtime y limpieza: **PASS**, evidencia distinta.
No se restauró sobre producción ni se alteró su estado de restore.

## 3. Release/package

| Campo | Resultado |
| --- | --- |
| Checkout schema / versión | **145 / 1.3.12** |
| Paquete existente schema | **145**, el estado de entrada que lo describía como 144 ya no corresponde al artefacto actual |
| Commit exacto existente | `3d9e2a76f7f7aa4197478eef377b7f260268d0eb` |
| builtAt existente | `2026-10-03T23:45:55+00:00` |
| Schema admitido | mínimo/máximo/baseline **145** |
| SHA256SUMS / manifests | **PASS**, verificación canónica y release runtime instalado íntegro |
| Archivos del paquete | **4146 = 4056 runtime + 86 deployment + 4 otros** |
| Checkout limpio | **No**; cambios preexistentes protegidos más corrección/tests/docs actuales |
| Artefacto actual válido | **PASS de integridad/procedencia/schema**; contiene el gate que falló los dos probes, no la corrección de esta tarea |
| Artefacto de la corrección | **BLOQUEADO / PENDIENTE DE RELEASE COMMIT** |
| Guard dirty | **PASS**, generación rechazada antes de compilar; sin `--force`, excepción ni gitCommit falso |

SHA-256 del archivo `algocredito-1.3.12.tar.gz`:
`16aee400c644b755de1872b34913f52a6e36f52dcfdc2e24255cd2e9b93d4dd8`.
El paquete original no fue reescrito ni reutilizado como evidencia de que
contiene la corrección.

Próximo release sugerido: **1.3.13** (no se cambió la versión). Tras un commit
explícitamente autorizado y checkout limpio, el empaquetador deberá generar:
versión coherente, SHA completo real de ese commit, `gitDirty=false`, `builtAt`
derivado de `SOURCE_DATE_EPOCH`, schema/baseline/mínimo/máximo 145, Node major 24,
`RELEASE.json`, metadatos de componentes durante el build y `SHA256SUMS`
completos. La instalación deberá conservar `RELEASE.json`/`SHA256SUMS` y generar
la metadata operativa `.release.json` coherente con ellos, como el flujo vigente.
`releaseId`, hashes y conteos se calculan desde el contenido real; no se
anticipan ni falsifican. Luego debe instalarse **ese archivo exacto** en VM
limpia y pasar el gate instalado, reboot/rerun y headers. Ese E2E aún no se
ha ejecutado: no puede generarse el artefacto nuevo desde el árbol dirty.
La barrera de release commit es una protección correcta, no un defecto.

## 4. Security headers

HTTP **real HTTPS servido por Nginx en Debian**, antes/después de la segunda
instalación: `GET /` 200, `GET /api/health` 200, `GET /api/auth/session` 401 y
`GET /runtime-config.json` 200. Origen ajeno a la allowlist: 403 sin ACAO.
La evidencia JSON conserva todos los valores/ocurrencias recibidos.

| Header | Frontend efectivo | API efectiva | Ocurrencias F/API | Propietario |
| --- | --- | --- | --- | --- |
| content-security-policy | CSP SPA abajo | CSP JSON API abajo | 1/1 | Nginx SPA / Helmet API |
| strict-transport-security | `max-age=31536000; includeSubDomains` | `max-age=31536000; includeSubDomains` | 1/1 | Nginx |
| x-frame-options | `DENY` | `DENY` | 1/1 | Nginx |
| x-content-type-options | `nosniff` | `nosniff` | 1/1 | Nginx |
| referrer-policy | `no-referrer` | `no-referrer` | 1/1 | Nginx |
| permissions-policy | `camera=(), microphone=(), geolocation=()` | `camera=(), microphone=(), geolocation=()` | 1/1 | Nginx |
| cross-origin-opener-policy | Ausente | `same-origin` | 0/1 | Helmet API |
| cross-origin-resource-policy | Ausente | `cross-origin` | 0/1 | Middleware de orígenes API |
| x-dns-prefetch-control | Ausente | `off` | 0/1 | Helmet API |
| x-download-options | Ausente | `noopen` | 0/1 | Helmet API |
| x-permitted-cross-domain-policies | Ausente | `none` | 0/1 | Helmet API |
| x-xss-protection | Ausente | `0` | 0/1 | Helmet API |

CSP SPA efectiva:

```text
default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https://api-dgii.algoback.com; frame-src 'self' https://api-dgii.algoback.com
```

CSP API efectiva:

```text
default-src 'none';base-uri 'none';font-src 'self' https: data:;form-action 'none';frame-ancestors 'none';img-src 'self' data:;object-src 'none';script-src 'self';script-src-attr 'none';style-src 'self' https: 'unsafe-inline';upgrade-insecure-requests
```

**PASS en la VM:** desaparecieron CSP y HSTS duplicados, SAMEORIGIN/DENY,
nosniff duplicado y Referrer-Policy duplicado. No se desplegó ni verificó una
nueva configuración sobre producción. Los headers sólo del backend tienen
0 ocurrencias en estáticos y 1 en API por ownership deliberado.

`connect-src` y `frame-src` conservan exactamente `'self'
https://api-dgii.algoback.com`. Sin wildcard ni Cardinal en el documento
incorrecto; cámara/micrófono/geolocalización siguen restringidos. Esto verifica
la CSP instalada, no constituye E2E externo de AlgoBack/3DS.

## 5. Regression tests

Todas las filas PASS siguientes corresponden a ejecución de esta tarea,
repetida tras la corrección operacional; no se sustituyó ejecución por lectura.

| Validación | Resultado |
| --- | --- |
| Backend | **PASS: 945**, 0 FAIL, 133 skips explicados abajo |
| Frontend | **PASS: 1092**, 0 FAIL |
| PostgreSQL completa | **PASS: 408**, 95 archivos, 0 FAIL / 0 SKIP |
| Deployment local | **PASS: 53 scripts**, más 1 skip de VM legacy separado |
| Update / rollback | **PASS**, readiness retardado/timeout/systemd failed/HTTP/JSON, rollback automático/manual y compatibilidad schema |
| Nginx render | **PASS**, Jinja2 real |
| Nginx local real | **PASS**, 2 layouts, `nginx -t`, HTTP/headers/redirect/TLS 1.2/1.3 |
| Nginx Debian real | **PASS**, `nginx -t` de la configuración instalada |
| Shell syntax | **PASS: 105 scripts**; snippets Python válidos |
| Backend build | **PASS** |
| Frontend typecheck app/spec/entitlements | **PASS** |
| Frontend production build | **PASS** |
| Frontend architecture / npm verify | **FAIL conocido P2**, explicit-any preexistente en `financial-reporting.models.ts:36`; no corregido fuera de alcance |
| ShellCheck | **SKIP JUSTIFICADO**, herramienta ausente, excluida del alcance obligatorio |
| Billing navegador | **SKIP JUSTIFICADO** en esta tarea; 31/31 anteriores preservados, sin cambios funcionales |
| git diff --check | **PASS** |

133 skips backend = 132 raíces PostgreSQL cubiertas por la ejecución completa
independiente de 408 tests, más una revisión Dart sin proyecto móvil en la ruta
requerida. La suite PostgreSQL completa no tiene skips.

El script legacy `debian-vm-install.test.sh` requiere su VM limpia/root/marker
para inyectar ocho interrupciones y fue **SKIP JUSTIFICADO** en la tanda local;
no se ejecutó esa matriz ampliada. La instalación nativa normal/reboot/rerun se
probó con `production-install-guest.test.sh`; su gate original **FAIL** y el
probe corregido **PASS** se mantienen explícitos en §1 y JSON, separados de los
53 scripts locales. El contrato padre también omite el escenario legacy: no
se cuenta esa omisión como prueba nativa aprobada.

### Archivos modificados por esta tarea

| Archivo | Cambio / motivo |
| --- | --- |
| `deployment/scripts/production-readiness.sh` | Corregir permisos/streaming de probes ClamAV reproducidos en Debian; conservar probes y limpieza |
| `deployment/tests/production-vm-e2e.sh` | Exigir/validar paquete sellado, transferir archivo original y checksum, preparar Python antes de extracción, persistir guest tras reboot |
| `deployment/tests/production-install-guest.test.sh` | Probar TLS/headers/roles/RLS/secuencias, snapshots de idempotencia, contexto AlgoBack sin tráfico externo |
| `deployment/tests/production-readiness-contract.test.sh` | Cubrir contratos del paquete/guest y probes ClamAV |
| `deployment/PRODUCTION_READINESS.md` | Comandos con paquete y ownership/limpieza de probes; requisitos y alternativa firmada |
| `docs/TESTING.md` | Contrato de ejecución y distinción entre pruebas aisladas/artefacto final |
| `docs/PROJECT_STATE.md` | Reemplazar el estado schema 144 obsoleto con evidencia nativa y bloqueos actuales |
| `deployment/reports/p1-operational-closure-2026-10-03.md` | Informe reproducible y límites de evidencia |
| `deployment/reports/p1-operational-closure-2026-10-03.json` | Observaciones HTTP/versiones/manifiesto/resultados sanitizados y hashes de evidencia |

Los tres archivos de suscripciones dirty a la entrada conservan exactamente
sus SHA-256. Las modificaciones concurrentes de favicon/index también se
preservaron; no forman parte de la corrección operacional ni se atribuyen a
una fase aprobada sin el contexto de su autor. Deben revisarse antes del release
commit. No se editaron
migraciones, contratos AlgoBack ni funcionalidad de suscripciones/entitlements.

## 6. P1 restantes

- **Restore operativo real: BLOQUEADO POR ENTORNO**, falta dump operativo
  reciente y checksum/acceso. No se certifica restaurabilidad de datos que
  no se recibieron.
- **Certificación del release corregido: PENDIENTE DE RELEASE COMMIT**,
  protección correcta del empaquetador. El defecto del gate está corregido
  y probado contra servicios reales; falta incluirlo en un artefacto limpio y
  ejecutar su E2E sin la copia aislada. No se declara producción preparada.

Los otros controles originales tienen evidencia ejecutada: Debian compatible,
idempotencia y headers **PASS**; discrepancia 144→145 resuelta al verificar el
artefacto 1.3.12 real. Esto no equivale a un paquete nuevo de la corrección.

## 7. P2 / dependencias externas

P2 preservados: FK histórica NOT VALID, DTO/guard explicit-any, UX read-only,
TOCTOU, ShellCheck ausente y revisión Dart sin proyecto. Sin cambios especulativos.
Warning Nginx `listen ... http2` deprecado: configuración válida; actualización
de sintaxis requiere conservar compatibilidad con las versiones soportadas.

Dependencias externas: sandbox autorizado AlgoBack/3DS; dump operativo con
checksum; autorización de release commit; nuevo artefacto y su E2E. Matriz
ampliada Debian 12/amd64 y Certbot público no ejecutados. La ruta cloud/latest
consultada no ofreció la firma requerida; el harness falla cerrado y se usó
ISO oficial firmada para la prueba nativa, sin omitir autenticidad.

## 8. VEREDICTO

**BLOCKED**

No hay autorización para crear el commit ni se dispone del backup operativo.
No hubo commit, push, tag ni deploy a producción.
