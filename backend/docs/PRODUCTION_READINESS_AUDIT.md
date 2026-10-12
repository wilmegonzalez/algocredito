# ALGOCREDITO — PRODUCTION READINESS AUDIT

Audit16 · 2026-10-10 · evaluación local, sin despliegue. **NO-GO**.

El core financiero conserva su certificación dentro del alcance probado. Esta
auditoría no certifica producción: faltan release actual íntegro desde commit
limpio, instalación Debian, recuperación operativa y decisiones del operador.
Los resultados anteriores de Audit15 se conservan como historia; los siguientes
proceden de ejecuciones nuevas de Audit16. Evidencia temporal: `/tmp/audit16-evidence`.

## A. Baseline

| Dato | Detectado |
| --- | --- |
| Product version | backend/frontend/locks: 1.3.19 |
| Commit / branch | `43a17b399fb0cd71be1617f0166eaaf4b2d770c4` / main |
| Working tree | 44 paths pendientes al inicio; preservados. Comparación de contenido de entrada y salida, sin reset/clean/stash |
| Repository schema | baseline/expected/último upgrade: 152 |
| Test schema | 152 en clusters nuevos de loopback; fixtures de upgrade históricas separadas |
| Local persistent schema | 152; consulta READ ONLY. Ledger 152 filas, sin diferencias de checksum respecto del SQL local |
| Runtime | Node 24.18.0, npm 11.16.0, PostgreSQL 17.11 |
| Operating environment | macOS 27.0.1 / arm64; Chrome Headless 154; no servidor Debian instalado por esta tarea |
| Financial Core | PROTECTED; ninguna modificación financiera autorizada ni realizada en Audit16 |

Tres estados distintos: **HEAD/schema151**, **checkout pendiente/schema 152** y
**release preparado**. El archivo existente `artifacts/algocredito-1.3.19.tar.gz`
corresponde a HEAD, fue construido el 2026-10-09 y admite exclusivamente 151.
No es el release del checkout actual aunque comparta número de producto.

## B. Release Engineering

Reutilizados `package-release.sh`, `build-artifact.sh`, `lib/package.sh`,
`lib/artifact.sh` y `lib/release.sh`. Pruebas y compilación se ejecutan en copias
sin `.env`, claves, backups privados, Git ni dependencias previas. El servidor
recibe código compilado y dependencias de producción; no compila ni ejecuta
scripts de instalación npm. Rango de schema y Node quedan en manifiestos.

- **Build process: PASS** backend/frontend y cuatro componentes actuales.
- **Package process: BLOCKED**. Intento real con salida temporal devuelve 1:
  «El árbol tiene cambios sin commit». No se simuló limpieza, commit ni bypass.
- **Clean checkout: BLOCKED** para candidato152. `gitDirty=false` del archivo
  existente describe HEAD151, no los cambios pendientes.
- **Artifact integrity: PASS** checksums y manifiestos de los cuatro componentes
  diagnósticos y del paquete existente (5483 archivos). No sustituyen un release
  completo152 certificado. Backend componente requiere instalar dependencias
  con el lock antes de ejecutarlo; el empaquetador completo las incorpora.
- **Provenance:** paquete existente declara exactamente HEAD; componente actual
  registra cambios pendientes. Firma opcional; sin firma se necesita origen de
  transferencia confiable además del checksum. No se certificó canal externo.
- **Reproducibility:** baseline152 regenerado desde historia con huellas
  semánticas coincidentes; binario dump cambia por timestamps/UUID/pg_dump.
  No se demostró igualdad binaria de dos releases completos actuales.
- **Dependencies:** `npm ci` en copias y locks existentes funciona. `npm audit`
  no está limpio; ver E/N. No actualizadas dependencias.

Comandos reales: `bash deployment/scripts/package-release.sh --output DIR` y
`bash deployment/scripts/build-artifact.sh COMPONENT --output DIR`. Se usaron
solo destinos temporales. Los componentes corresponden al corte anterior a las
correcciones de tests/documentación de esta auditoría; código runtime idéntico
al final, pero no se presentan como paquete de todo el árbol final. No se aceptó
como release un bundle construido a mano. Evidencia estable resumida:
[production-readiness-audit.json](../../deployment/reports/production-readiness-audit.json).

## C. Database

**PASS local:** fresh-install, migrate-empty-database, upgrade151→152,
upgrade-001-current (v1/v2→152), migration-matrix, migration integrity,
verify-only, roles, backup y restore real con datos sintéticos.

`runtime-privileges.sql` sigue siendo autoridad única de grants. Runtime
no propietario, NOSUPERUSER/NOBYPASSRLS, separado del migrador; pruebas HTTP de
pagos, RLS de dos tenants y negativas DDL/TRUNCATE. El rol backup administrativo
BYPASSRLS solo lectura se utiliza únicamente en fixtures desechables conforme
al contrato; no es el rol de aplicación. Audit ordinario sigue append-only.

`backup.sh --database` y `restore.sh --test` se ejecutaron realmente: checksum,
TOC, schema 152/216 tablas, constraints, políticas RLS/FORCE, ownership, grants,
secuencias, datos y rondas históricas concordaron. Fecha del sello sintético:
2026-10-10T19:34:46Z. Conexión runtime real posterior a reaplicar grants y
eliminación del destino temporal comprobadas. No se selló estado de producción.

**BLOCKED operativo:** no backup reciente del destino, documentos privados,
claves de recuperación ni destino equivalente autorizado. No equivale a FAIL
del restore sintético. No se demostró recuperación completa ante pérdida de host.

Rollback de aplicación: PASS en harness controlado; no downgrade de DB. El
paquete previo151 no admite schema 152: no forzar su activación ni ampliar su
rango sin evidencia. Roll-forward tras migración se prueba mediante negativas y
contrato del updater, no mediante incidente de producción. Restore que destruye
estado vigente exige autorización y análisis de hechos posteriores al backup.

## D. Historical Baselines

`regenerate-baseline.sh --version N --output-dir DIR` valida schema/data frente
a registros versionados; no se modificaron huellas para aceptar discrepancias.

- Regeneración actual: **PASS** individual para todas las versiones140–152; matriz
  conservada en la evidencia resumida. El baseline vigente152 es reproducible semánticamente.
- **FAIL esperado al regenerar120 y137:** schema coincide pero datos iniciales
  difieren. El generador rechaza el resultado; requiere artefacto original.
- **FAIL esperado105/106:** catálogo anterior no incluye lo requerido por el
  generador; no puede reconstruirse con este mecanismo.
- No se extrapola de extremos a cada versión intermedia. Para120–137 que no
  fueron ejecutadas individualmente, el registro/documentación describe la
  dependencia del original, no una ejecución nueva.
- Upgrades soportados probados: base vacía; v1/v2; v55,56,81,91,92;151→152;
  rolling/maintenance, huecos, checksum alterado y fallo SQL atómico.
- Un upgrade histórico sin su artefacto necesario queda **BLOCKED**, aunque la
  ruta de migración funcione con el original. Inventariar y custodiar esos
  originales antes de anunciar soporte a instalaciones de esas versiones.

## E. Security

Pruebas nuevas backend/PG/runtime: autenticación, refresh rotatorio, revocación,
DPoP, TOTP, WebAuthn UV/discoverable/challenge/RP/Origin, RBAC y roles personalizados,
SoD, tenant/branch/portfolio, privacidad de exports y auditoría. No se ampliaron
permisos, cookies, TTL ni confianza de proxy.

Nginx canónico + Express reales, TLS efímero en loopback, layout conjunto y
separado: **PASS** `nginx -t`, TLS1.2/1.3, redirect, SPA/API, caché y gzip. HTTP
observado (una ocurrencia de cada header en ambos layouts):

| Header | Valor efectivo |
| --- | --- |
| HSTS | `max-age=31536000; includeSubDomains` |
| X-Frame-Options | `DENY` |
| X-Content-Type-Options | `nosniff` |
| Referrer-Policy | `no-referrer` |
| Permissions-Policy | `camera=(), microphone=(), geolocation=()` |
| CSP SPA | `default-src 'self'`; scripts self, sin wildcard; connect/frame solo orígenes configurados |
| CSP API | `default-src 'none'`, `frame-ancestors 'none'`; política específica de documento conservada |

CSP/HSTS/nosniff/Referrer-Policy duplicados y conflicto SAMEORIGIN/DENY ausentes
**en este HTTP local**. Certificado público, permisos TLS, UFW, NTP y headers del
destino: **BLOCKED**, no se accedió a producción. CORS allowlist exacta;
cookie refresh HttpOnly/Secure según configuración, CSRF/DPoP no relajados.

Escaneo limitado de archivos versionados/no ignorados: dos marcadores de clave
privada en fixtures de higiene, sin material real. Exclusiones de artefactos
probadas. No es escaneo de todo el historial ni certificación de secretos del
servidor; no se imprimieron valores de `.env`.

Dependencias actuales:
- backend `proxy-addr2.0.7`: advisory critical, parche2.0.8. Requiere una trust
  subnet IPv6 mal configurada. El código usa `loopback` o false y el probe actual
  rechaza spoof de una IP externa; no se reprodujo explotación en esa topología.
  [Advisory del mantenedor](https://github.com/jshttp/proxy-addr/security/advisories/GHSA-jqcg-44mw-7w3h).
- frontend `@angular/router22.1.7`: advisory high para DoS SSR. El build observado
  es SPA estática sin SSR; vector SSR no demostrado aplicable. Debe revisarse
  igual el lock afectado y resolver/aceptar formalmente riesgo antes del release.
  [Advisory Angular](https://github.com/angular/angular/security/advisories/GHSA-ff3f-86qr-9cv3).

Severity del advisory no se traduce automáticamente en P0 del producto. No se
ocultan los exits no cero de npm audit ni se declara seguridad productiva PASS.

## F. Financial Integrity

**PASS en las ejecuciones actuales**: Loan Lifecycle, amortización, payments,
allocations, abonos REDUCE_TERM/REDUCE_PAYMENT, desembolsos, caja/custodia física,
Accounting/journals, períodos/reversos/cierres, reconciliación, snapshots152,
General Ledger y reporting, Dashboard de capital amortizado y scopes.

Financial E2E: **31/31 PASS**, incluido rollback por fallo, reverso, cobro/cierre
concurrentes, physical vs control, multicurrency y tesorería Payroll/Expenses.
P0-1/P0-2/P0-3 están incluidos en la ejecución completa actual; se conserva su
matriz, sin borrar assertions ni modificar sus archivos para conseguir PASS.
No se usan conteos históricos como prueba nueva ni se certifican hechos reales
de producción. Ningún pago, asiento, saldo o cierre persistente modificado.

## G. Operations

Reutilizados systemd API/backup, timers, logrotate, status/verify,
production-readiness, live/health/readiness, operational-health, métricas por
proceso, jobs/outbox, alert-monitor y worker-lifecycle.

- API systemd: usuario separado, NoNewPrivileges, filesystem protegido,
  umask0077, socket ClamAV requerido, reinicio por fallo. **Fuente/contrato**,
  no ejecución systemd en este Mac.
- Healthchecks: PASS HTTP local y negativas de readiness; live no depende DB.
- Workers: pruebas PG de claim, retry, deduplicación, expiración, rollback,
  stop cooperativo y tenants; backoff acotado. No se activó purge en servidor.
- Logs: request correlation y métricas acotadas; producción evita URL/query en
  Morgan. No se certificaron logs privados, rotación o acceso del destino.
- Monitoring/alerts: existen APIs y avisos internos; no hay evidencia de alarma
  externa atendida ante caída del host. Métricas en memoria por proceso no
  sustituyen vigilancia externa ni historial centralizado.
- Backlog: expiry y resumen de push probado; FCM/SMTP real y recuperación de
  backlog después de caída prolongada en destino no ejecutados.

Responsable de operación, canales de alertas, escalamiento y cobertura horaria:
**OPERATIONAL DECISION REQUIRED**. No se inventan nombres ni turnos.

## H. Performance

Reutilizados `algocredito_perf_seed.sql`, `tools/perf-bench.ts` y `perf-explain.ts`
en cluster nuevo, runtime no propietario,3 sucursales, datos sintéticos. Son
handlers/repositorios reales, no HTTP/auth completo ni prueba de capacidad del
servidor. Ocho mediciones seriales tras warmup,4 clientes concurrentes durante3s;
percentiles con pocas muestras son descriptivos, no SLA.

| Dataset | Clientes | Loans | Cuotas | Payments | Audit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Menor |500|600|7200|3360|10081|
| Mayor |5000|6000|72000|33600|100801|

| Lectura real | p95 menor/ms | p95 mayor/ms |
| --- | ---: | ---: |
| Loans página1 |5.3|11.8|
| Payments listado |15.6|59.4|
| Dashboard |38.8|73.6|
| Mora workbench |51.9|779.1|
| Audit listado |148.7|845.9|
| Aging resumen |79.3|306.6|
| Reports resumen |37.8|207.2|

Carga combinada: menor262 requests/0 errores,83.5 req/s,p95=162.3ms;
mayor78/0 errores,25.4 req/s,p95=1157.5ms. Sin nuevos deadlocks/temp files.
EXPLAIN ANALYZE/BUFFERS de los escenarios reales conservado temporalmente.
Mayor histórico:10000 líneas,5000 elegibles,page50/offset4950; windows antes de
paginación y plan actual probados por el test GL-25; ninguna escritura.
Cierres/historia 152 prueban paginación y concurrencia en suite focal.

No benchmark de escritura de pagos sostenida ni recuperación bajo tráfico
real. Mora/audit son candidatos a revisión por crecimiento; sin SLA, servidor
objetivo ni mix real no se afirma capacidad suficiente. **PERFORMANCE READINESS:
BLOCKED** para producción, medición local satisfactoria dentro de su alcance.

## I. Integrations

AlgoBack: catálogo/entitlements/HMAC/idempotencia/retries/timeouts y respuestas
negativas probados con simulador loopback en PG; browser billing se registra
separadamente en L/M. No contacto con proveedor, tarjetas reales ni cobros.
Apple/Google/FCM/email: adapters/validaciones y suites existentes; no transacción
sandbox externa ni comprobación de credenciales/deliverability del operador.

Webhooks/callbacks no aceptan tenant arbitrario ni ignoran autenticación; tests
reales locales y contratos, no confirmación de entrega externa. Verificación de
secrets, DNS, allowlists, reloj, callback URL y pruebas sandbox por cada
integración **habilitada** requieren operador/credenciales autorizadas.
Un servicio deshabilitado y no requerido puede ser NOT APPLICABLE únicamente
cuando esa elección operativa esté documentada; no se presume aquí.

## J. Data Protection

PASS del código probado: minimum privilege, scopes de cartera/sucursal, RLS,
exports sensitive/export y CSV injection, documentos privados y auditoría de
operaciones. Retención existente y append-only probados; no se activó purge real.

Periodic backup local tiene retención7d; copia offsite no viene integrada.
Backup previo a update puede incluir secretos: mecanismo de cifrado opcional
ya existe y falla si el cifrado solicitado falla. Configurar offsite, cifrado,
key escrow y verificación de restore antes de salir a producción. No afirmar
que el backup operativo está cifrado por existir soporte en el código.

Compliance: no dictamen jurídico, certificación normativa ni autorización de
tratamiento. Responsable de privacidad/negocio debe definir conservación legal,
destinatarios, exportaciones y procedimiento de incidente según instalación.

## K. Production-like Validation

- **Artefacto compilado actual: PASS parcial.** Componente backend checksum
  verificado/extract oficial, deps prod con lock, imports compilados, cluster152
  nuevo/runtime no propietario. Guards de schema/security y HTTP live200,
  health200, me/payments401, readiness200. NODE_ENV=test y scanner deshabilitado;
  no prueba ClamAV, workers del entrypoint ni systemd. No se llamó install.sh.
- **Fuente runtime HTTP: PASS.** Registro/reverso/rollback financiero y scopes
  probados mediante launchers existentes contra PG real separado.
- **Debian12 y13: BLOCKED.** Harness real invocado con paquete existente íntegro;
  ambos exits69 por `cloud-localds` ausente. También falta keyring Debian confiable.
  No arrancó VM. Ese paquete151 además no valida candidato152.
- **Fresh install/upgrade del artefacto actual: BLOCKED** por release candidato
  ausente y entorno. Fresh/upgrade de DB sí pasan; install-package es fixture y
  update/rollback simula comandos externos. No confundir esas pruebas.
- **Recovery end-to-end objetivo: BLOCKED**, sin backup/documentos/configuración
  del destino ni RPO/RTO aprobados. Failure injection financiera/rollback de
  aplicación sí se ejecutó en fixtures.

## L. Regression Results

| Gate ejecutado | Resultado nuevo |
| --- | --- |
| PostgreSQL completo | PASS947/947,0 FAIL,0 SKIP;426.4s |
| Backend completo | PASS982,0 FAIL,193 SKIP JUSTIFICADO;43.0s en repetición final |
| Frontend completo | PASS1224/1224 en ChromeHeadless |
| Financial E2E/P0-4 | PASS31/31 incluido en PG completo |
| P0-1/P0-2/P0-3 | PASS en suites existentes completas; no modificadas |
| Runtime Dashboard/historia/closing rounds | PASS82/82 |
| Payment runtime / restore / audit append-only | PASS10/10 |
| Typechecks backend/frontend app/spec | PASS |
| Builds producción backend/frontend | PASS |
| Build-artifact cuatro componentes | PASS diagnóstico en copias, con pruebas completas de build |
| Migration integrity | PASS11 pruebas en backend |
| Fresh / migrate-empty / upgrade151→152 | PASS |
| v1/v2→current y migration-matrix | PASS |
| Backup/restore runtime y role-access | PASS real sintético; runtime separado |
| Install-package / install-flow / install-state / bootstrap | PASS contrato/fixture, no VM |
| Update/rollback | FAIL intermitente original; PASS fixture corregida y repetición completa; no cambio a updater |
| Operational-day launcher | RED contra149; GREEN4/4 HTTP contra baseline actual, pruebas149 preservadas |
| Nginx render/operational/TLS/HTTP headers | PASS real local tras preparar Jinja en venv temporal |
| Health/restore-credentials/extensions/determinism/verify-readonly | PASS |
| Browser MFA/Passkeys | PASS4/4 Chromium: TOTP, refresh tras305s, USB/platform virtuales; sin hardware real |
| Billing browser local | FAIL1;30 casos no ejecutados por suite serial. Login/options funcionan; diálogo de métodos de pago no aparece |
| Package-release actual | BLOCKED por dirtytree; no bypass |
| Debian12/13 | BLOCKED; exit69 host prerequisite |
| npm audit prod | FAIL de inventario: backend1 critical/frontend1 high; aplicabilidad discutida en E |
| git diff --check | PASS al cierre |

193 omisiones backend:192 raíces PostgreSQL ejecutadas aparte en el runner
completo y1 revisión Dart sin proyecto Mobile en la ruta esperada. No se
convierten en PASS ni se suman como pruebas financieras ausentes. Jinja faltó
inicialmente: dos scripts dijeron OMITIDA con exit0; rerun final sí ejecutado.
ShellCheck no instalado: SKIP JUSTIFIED, sintaxis Bash ejecutada; no afirmar
análisis ShellCheck. Hardware YubiKey/Safari: no ejecución física nueva.

## M. Known Failures

El FAIL original de rollback exigía>=3 probes en ventana real3s. Bash SECONDS,
procesos externos y carga concurrente permiten agotarla con2 probes; rerun sin
cambiar código pasó. Solo el caso503 usa5s de fixture, conserva>=3, timeout
fallido y rollback. Producción conserva90s. No se eliminó el caso ni la negativa.

Operacional: launcher probaba API vigente contra149 sin tablas de historia 152;
HTTP devolvía error y capabilities undefined. Barrera/upgrade149 ya pasaban.
Ahora segunda DB desechable actual para HTTP; assertions y fixture financiera
originales intactas, sin parchear reader ni migración.

Billing: harness fijo145 carecía `auth_sessions.auth_method`; login500. Selector
fijo «Administrar método de pago» ya no coincide con las tres etiquetas actuales
de la misma acción. Correcciones exclusivamente de preparación/selector; no
retiro de casos ni relajación de seguridad. La ejecución final sigue **FAIL1/30 NOT RUN**: la acción se encuentra y
`payment-session` responde201, pero el diálogo «Métodos de pago» no aparece.
No se aisló si es el simulador/provider bridge o producto; no modificar billing
ni inventar una causa para conseguir PASS. Se requiere diagnóstico focalizado.
Los30 casos posteriores no fueron ejecutados por el modo serial, no pasan.

PDF y weekly anteriores: ningún FAIL observado en backend/PG completos nuevos.
EXPLAIN/RLS y accounting-role-access se ejecutaron; no se atribuye un fallo
hipotético al entorno ni se reutilizan omisiones anteriores.

## N. Findings

| ID / prioridad | Evidencia / estado | Impacto, acción y autorización |
| --- | --- | --- |
| PR16-01/P1 | BLOCKED package152 por44 cambios de entrada; existente151 | No candidato revisable instalable152. Revisar diff y autorizar release commit en tarea posterior; nunca simular limpio |
| PR16-02/P1 | BLOCKED VM12/13 y gate instalado | Preparar host confiable con herramientas/keyring y candidato actual, ejecutar instalación, rerun, reboot, servicios/ClamAV/TLS/UFW. No defecto probado de Debian |
| PR16-03/P1 | BLOCKED recuperación objetivo | Proveer backup operativo reciente/checksum y destino aislado autorizado; restore DB+files+secrets, roles y smoke; acordar RPO/RTO |
| PR16-04/P1 | BLOCKED aprobación operativa | Asignar roles responsables, vigilancia externa, alertas atendidas, capacidad/SLA y aceptación de riesgos. No código nuevo automático |
| PR16-05/P2 | FAIL npm audit; precondiciones de exploits no vistas en topología canónica | Revisión de seguridad y remediación autorizada de locks; conservar loopback y SPA. No actualización incidental |
| PR16-06/P2 | CORREGIDO: preparación de fixtures y selector obsoleto, rollback repetido PASS | Cuatro cambios de tests, sin cambios al producto; billing conserva el fallo independiente PR16-11 |
| PR16-07/P1 existente | YubiKey Safari física pendiente/fallo descrito en informe canónico | No nueva ejecución física. Reproducción y registro+UV+logout/login con llave, o decisión explícita de compatibilidad antes del release |
| PR16-08/P1 condicional | Integraciones externas habilitadas no verificadas | Sandbox autorizado, correo/push/callbacks, credenciales y canales. Si no se habilitan, registrar NOT APPLICABLE |
| PR16-09/P2 | Mora/audit crecen en benchmark; p95 carga mayor1157ms | Fijar mix/SLA y medir host objetivo; no inventar índice/cache ni alterar lectores protegidos |
| PR16-10/P2 | Baselines antiguos no reconstruibles sin originales | Remediación focal Audit16.3: ver sección Y y catálogo de compatibilidad; no se promete recuperar todas las versiones |
| PR16-11/P1 validación | FAIL billing browser:1 fallo y30 no ejecutados; diálogo ausente tras201 | Bloquea certificación del flujo habilitado. Diagnóstico focalizado del bridge/simulador vs producto; no causa raíz demostrada ni nuevo defecto financiero atribuido |

No P0 financiero/técnico nuevo demostrado. P1 anteriores son bloqueos de
evidencia/operación o compatibilidad ya pendiente; no downgrade ni presunción de
pérdida monetaria. Cambios financieros y nuevas migraciones siguen prohibidos.

## O. Production Blockers

Release152 limpio; Debian12/13; configuración efectiva de seguridad/servicios;
recuperación integral y backup offsite; responsables/RPO/RTO; servicios externos
habilitados; cierre de compatibilidad física Passkey y del FAIL browser
de billing. Financial regression local no es blocker en esta ejecución.

## P. Operational Decisions

RPO/RTO/capacidad: **sin valores aprobados**. Responsable de backup/restore: rol
DBA/operación por designar. Monitoreo/incidente: operador/seguridad por designar.
Release approval: negocio + operador + revisión de seguridad/DB acorde al alcance;
no personas inventadas ni proceso empresarial impuesto. Definir políticas de
cifrado/offsite/key escrow/retención y riesgo residual; ninguna aprobada por el
hecho de existir este informe.

## Q. Files Changed

- `deployment/tests/operational-day-serialization.test.sh`: separa DB histórica149
  de DB actual para HTTP; cambio de preparación, no a casos P0/financial assertions.
- `deployment/tests/billing-local-e2e.test.sh`: baseline dinámico del manifiesto;
  corrige login500 de fixture145; mismo cluster nuevo y simulador loopback.
- `deployment/tests/update-rollback.test.sh`: margen5s exclusivo fixture503;
  conserva assertions y timeout producción.
- `frontend/e2e/billing/billing.e2e.ts`: selector de acción existente con sus
  etiquetas actuales; no cambia producto ni contrato de pago.
- Este informe, evidencia resumida de deployment y documentos PROJECT_STATE/
  TESTING/PRODUCTION_READINESS: estado y operación, sin reglas financieras nuevas.

Autorización: Audit16 permite defectos menores demostrados de diagnóstico/tests/
documentación sin cambio funcional/seguridad sustantiva. Evidencia RED retenida.
Comparación final de2360 archivos de entrada: cambios limitados a los cuatro
tests y extensiones documentales declaradas, sin archivos eliminados.
Todos los cambios previos preservados excepto extensiones documentales expresas.
No se modifican archivos fuente financieros, SQL ni snapshots persistentes.

## R. Financial Core

**STATUS: PROTECTED. Financial semantics modified: NO.**
Unauthorized protected changes: NONE. Migrations created: NONE. Version/schema
cambiados por Audit16: NO. Persistent databases modified: NO. Producción: no
acceso. No commit/push/tag/deploy. Hashes de entrada/salida se usan solo para
comprobar preservación durante la tarea; no guardas técnicas de inmutabilidad.

## S. Release Gate Matrix

| Domain/control | Status/evidence | Blocking | Severity | Required action / retest | Responsible role |
| --- | --- | --- | --- | --- | --- |
| Release candidato actual | BLOCKED/package.log | Sí |P1| Revisar diff, commit autorizado, package completo y revalidar | Developer/release operator |
| Artifacts/higiene | PASS/component-integrity,release-integrity | No dentro alcance |—| Repetir sobre release final | Release operator |
| Reproducibilidad | PASS semántica 152; BLOCKED release completo | Sí release |P1| Dos builds/manifest/provenance candidato | Developer/release operator |
| Install Debian12/13 | BLOCKED/debian-results | Sí |P1| Herramientas/keyring/candidato; VM real | Release operator |
| Upgrade DB | PASS/matrix/151→152 | No local |—| Upgrade real instalación destino aislada | DBA/operator |
| Runtime privileges/RLS | PASS/roles/runtime82/payments10 | No local |—| Verificar roles instalados y restored | DBA/security reviewer |
| Tenant/branch/portfolio/RBAC | PASS/PG947/backend982 | No local |—| Smoke autenticado sobre artefacto final | Security reviewer |
| Financial/P0 | PASS/PG947/E2E31 | No local |—| Mantener suite íntegra en candidato | Developer/financial reviewer |
| Backup/restore sintético | PASS/backup-restore-runtime | No local |—| Mantener pruebas y custody de artefacto | DBA |
| Recovery operativo | BLOCKED/sin backup objetivo | Sí |P1| Restore integral y RPO/RTO medido | DBA/operator/business approver |
| Rollback | PASS controlado; BLOCKED target152→151 | Sí plan recovery |P1| Compatibilidad real o roll-forward/restore aprobado | DBA/operator |
| Auth/MFA/session | PASS automatizado; hardware pendiente | Sí compatibilidad pendiente |P1| Browser/hardware real y target TLS | Security reviewer/operator |
| TLS/headers | PASS HTTP loopback; BLOCKED destino | Sí destino |P1| Certificados/firewall/headers reales | Operator/security reviewer |
| Secrets/config | PASS higiene; BLOCKED instalado | Sí instalado |P1| Ownership/modes/rotación/key escrow | Operator/security reviewer |
| Dependencies | FAIL inventory,canonical vectors no reproducidos | Sí revisión de riesgo |P2| Revisión/patch autorizado/retest audit | Security reviewer/developer |
| Observability | PASS interfaces/tests; BLOCKED external monitoring | Sí |P1| Alarma externa y recepción real | Operator |
| Jobs/workers | PASS fixtures; BLOCKED operación sostenida | Sí operativo |P1| Backlog/caída/reinicio sin entrega duplicada | Operator/developer |
| Integrations | PASS simuladores; BLOCKED externos habilitados | Condicional al uso |P1| Sandbox/callback/email/push real | Operator/security reviewer |
| Audit/privacy/exports | PASS regresiones; límites compliance | No técnico local |—| Política aprobada y smoke permisos final | Security/business reviewer |
| Compliance/retention | BLOCKED política objetivo | Sí decisión |P1| Definir responsable/conservación/contratos | Business approver |
| Performance | PASS local; BLOCKED capacidad destino | Sí objetivo desconocido |P1 validación| Mix/SLA/volumen/soak autorizado | Operator/business approver |
| Historical baselines | FAIL esperado antiguos sin original | Según versiones soportadas |P2| Custodiar original y retest upgrade | DBA/release operator |
| Regression global | FAIL billing browser y npm audit; suites DB/backend/unit UI PASS | Sí gates pendientes |P1 validación| No ocultar FAIL; reejecutar tras remediación | Developer/security reviewer |
| Release approval/runbook | BLOCKED/no autorización deploy | Sí |P1 decisión| Aprobar riesgo y operación concreta | Business approver/operator |

## T. Remediation Roadmap

P0 inmediato: ninguno nuevo demostrado. No volver a abrir core financiero.

P1 antes de producción: cerrar evidencia browser/hardware pendiente; revisión
de dependencias; revisar diff/release commit autorizado, crear candidato actual;
instalar/actualizar/reiniciar Debian12/13 desechable; recuperar backup integral en
destino aislado; validar configuración real e integraciones habilitadas; nombrar
roles y aprobar RPO/RTO/capacidad/retención/alertas y ventana de operación.

P2: custodiar baselines originales, mayores muestras/soak, perf mora/audit y
revisión de dependencia afectada aunque vector canónico no aplique. P3: mejoras
de presentación del runbook solo después de criterios operacionales; no nuevo
framework, scheduler o pipeline por preferencia técnica.

Usar runbook canónico [deployment/PRODUCTION_READINESS](../../deployment/PRODUCTION_READINESS.md)
y procedimientos existentes; pasos reales requieren aprobación de release.

## U. Final Verdict

RELEASE ENGINEERING: **BLOCKED**.
DATABASE READINESS: **BLOCKED** para el destino operativo; comprobación DB local PASS.
SECURITY READINESS: **BLOCKED**.
FINANCIAL INTEGRITY: **PASS** en alcance actual probado.
OPERATIONAL READINESS: **BLOCKED**.
RECOVERY READINESS: **BLOCKED**.
PERFORMANCE READINESS: **BLOCKED** para capacidad del destino.
REGRESSION GATE: **FAIL**, por billing browser e inventario npm audit; las
suites financieras/DB/backend/unit UI sí pasan en sus alcances separados.

**FINAL PRODUCTION READINESS VERDICT: NO-GO.**

No se autoriza ni realiza producción. Un número alto de pruebas financieras
verdes no sustituye release reproducible, instalación, recuperación y operación
verificadas. NO-GO no revoca certificación financiera local ni atribuye a producto
un defecto no reproducido; impide declarar producción sin evidencias esenciales.

## V. Audit16.1 — Dependency Security Remediation (PR16-05)

Ejecución local del 2026-10-10 sobre producto **1.3.19**, Node **v24.18.0** y
npm **11.16.0**. Al inicio había 44 rutas con cambios preexistentes; se
preservaron. Esta remediación solo cambió dependencias/lockfiles, una prueba
focalizada de límites de proxy y este registro. No cambió lógica financiera,
datos persistentes, autenticación de producto, trust proxy, CSP ni CORS.

| Paquete | Antes → después | Advisory / severidad | Evaluación y resolución |
| --- | --- | --- | --- |
| `proxy-addr` backend | 2.0.7 → 2.0.8 | GHSA-jqcg-44mw-7w3h / CVE-2026-90711, Critical | Dependencia de Express 5.2.1. El vector requiere una trust subnet IPv4-mapped IPv6 mal especificada o demasiado amplia. La configuración real solo confía `loopback` cuando `TRUST_PROXY` está activo; no configura CIDR del advisory. Se actualizó al parche compatible y se añadieron pruebas IPv4/IPv6 de no suplantación. |
| Angular Router y toolchain Angular | 22.1.7 → 22.2.2 | GHSA-ff3f-86qr-9cv3 / CVE-2026-101896, High | El advisory afecta SSR en Node/V8. La aplicación es SPA estática: no instala `@angular/ssr` y `angular.json` configura únicamente `@angular/build:application` con `src/main.ts`. No aplicable a la superficie actual; también se actualizó el conjunto coordinado de Angular dentro del mismo major para usar versión corregida y peers coherentes. |
| Angular build transitivo `piscina` | 5.2.0 → 5.3.2 | GHSA-67c8-pqhq-4rmx / CVE-2026-102992, Critical | Resuelto al actualizar Angular build/CLI 22.2.2. |
| `@modelcontextprotocol/sdk` transitivo | 1.30.0 → cadena corregida actual | GHSA-6qxp-vccf-f47h / CVE-2026-104850, High | Dependencia de tooling Angular CLI, no runtime estático. Resuelto al actualizar CLI 22.2.2; la cadena instalada ya no contiene el SDK afectado. |
| `engine.io` frontend | 6.6.9 → 6.6.11 | GHSA-2gc4-cqfq-p2gv / CVE-2026-102599, High | Actualización transitiva compatible en el lockfile. |
| `source-map-js` frontend | 1.2.1 → 1.2.2 | GHSA-68fv-2mgg-jv7q / CVE-2026-93749, High | Actualización transitiva compatible en el lockfile. |
| `braces` vía Karma/Chokidar | 3.0.3, sin versión corregida publicada | GHSA-vfj7-8cjw-p6xm / CVE-2026-93687, High | Riesgo residual del tooling de pruebas. El advisory no publica versión corregida; el remedio automático propuesto por npm baja Karma a una major incompatible. No se aplicó downgrade ni override especulativo. Requiere aceptación de riesgo o parche upstream. Se excluye del runtime y `npm audit --omit=dev` queda limpio; el audit completo frontend sigue FAIL por esta cadena. |

La prueba específica confirma que Express continúa confiando solo en loopback:
direcciones externas IPv4 e IPv4-mapped IPv6 no se vuelven confiables aunque
`X-Forwarded-For` intente suplantarlas. No se amplió la confianza de proxy.
Nginx mantiene la cadena XFF existente; la actualización no cambió su
configuración.

**RED → GREEN:** los audits iniciales de producción identificaban `proxy-addr`
Critical y Angular Router High. Tras la actualización, audits backend y
frontend de producción (`npm audit --omit=dev --audit-level=high`) encuentran
0 vulnerabilidades; el audit completo backend también encuentra 0. El audit
completo frontend conserva el advisory High de `braces` sin parche disponible.
No se ocultó ni excluyó ese advisory.

Validaciones ejecutadas: prueba focalizada de proxy 4/4; backend 982 PASS,
0 FAIL, 193 SKIP justificados; PostgreSQL 947/947 PASS, 0 FAIL, 0 SKIP;
frontend 1224/1224 PASS; typechecks de backend y frontend PASS; build backend y
build de producción frontend PASS; migration integrity 11/11; deployment
contract PASS; MFA/Passkeys automatizados 4/4; `git diff --check` se repetirá
al cierre. El subtest opcional de render Nginx requiere Jinja2 y se reportó
omitido por el harness. Billing browser E2E sigue **DEFERRED**, conservando su
FAIL histórico 1/30 y 29 NOT RUN; no se atribuye PASS ni se modificó Billing.

**FINANCIAL CORE: PROTECTED.** No se modificaron semántica financiera, pruebas
P0 ni datos. El release y la preparación de producción siguen **NO-GO** por los
bloqueos operacionales independientes descritos en esta auditoría, además del
riesgo residual de `braces` en herramientas de desarrollo/prueba.

## W. Audit16.2 — Performance & Query Optimization (PR16-09)

Ejecución local del 2026-10-10, producto 1.3.19/schema 152, sobre un PostgreSQL
17.11 desechable y rol de runtime no propietario, sin escritura en la base
persistente. La muestra de volumen grande tuvo 20.000 clientes, 30.000
préstamos, 360.000 cuotas, 168.000 pagos, 168.000 allocations y 504.001
eventos de auditoría. No se cambiaron datos persistentes, índices, migraciones
ni configuración de PostgreSQL.

**Cambio autorizado y medido:** `findAuditLogs()` consolida resumen y facetas
de acciones, tipos y sucursales en una sola consulta materializada; mantiene
separados resultados paginados, conteo y actores. Para el mismo dataset grande,
las consultas bajaron de7 a4. Latencias seriales p50/p95/p99 cambiaron de
2292/2600/2618ms a1181/1359/1489ms (reducciones aproximadas de48.5%,47.7% y
43.1%). El plan usa el índice tenant/fecha existente. El CTE materializado
todavía derrama bloques temporales con `work_mem=4MB`; queda como límite medido,
sin elevar memoria ni crear índices.

Con 8 workers durante10s: throughput observado pasó de7.48 a9.10 req/s,
errores0, deadlocks0. En esta mezcla el p50 pasó122→92ms, p95 5968→4660ms y
p99 7677→8041ms; el p99 no mejoró, por lo que no se declara SLA ni mejora
general. Archivos temporales aumentaron aproximadamente365MB durante la prueba.
Son mediciones locales, no capacidad del host de producción.

Mora (Workbench), Aging y Financial Reporting se midieron, pero no cambiaron:
sus consultas alteran lectura/semántica financiera protegida y requieren
autorización específica. EXPLAIN mostró subconsulta repetida en Workbench,
sorts externos/uso temporal en Aging y consultas costosas en Reporting. No se
crearon índices ni propuestas de cambio ejecutable bajo esta autorización.

**RED→GREEN:** el test focal falló contra la implementación previa porque
esperaba cuatro consultas y recibió siete; con el query combinado pasa y afirma
el scope de tenant/actor/sección, facetas y resultados. Unit de auditoría5/5;
integración PostgreSQL focal9/9. Backend completo982 PASS,0 FAIL,193 SKIP
justificados; PostgreSQL947/947 PASS,0 FAIL,0 SKIP; frontend1224/1224 PASS;
build backend/frontend y typechecks backend/app/spec PASS. `verify:full` frontend
no pasa el chequeo de arquitectura por un `explicit-any` en
`financial-reporting.models.ts`, archivo concurrente/no modificado en esta
tarea; los typechecks, suite y build sí pasaron de forma independiente.
Deployment contract PASS; el render opcional de Nginx no estuvo disponible en
ese entorno. Billing browser E2E sigue DEFERRED. `git diff --check` se verifica
al cierre de la tarea.

**PR16-09: PARTIALLY RESOLVED.** Registro de auditoría optimizado y validado;
Mora, Aging y Financial Reporting quedan pendientes de autorización específica.
Financial Core PROTECTED; ninguna semántica financiera ni prueba P0 fue
modificada. No significa READY FOR PRODUCTION.

## X. Audit 16.2.1 — Financial read-only performance (PR16-09)

Ejecución local 2026-10-10/11 sobre producto **1.3.19**, `main`, HEAD
`43a17b399fb0cd71be1617f0166eaaf4b2d770c4`, schema del repositorio **152**,
Node **24.18.0**, PostgreSQL **17.11**. El working tree ya contenía trabajo
concurrente; se preservó. No se conectó ni modificó una base persistente. Las
mediciones usaron PostgreSQL desechable con `bench_runtime` (NOSUPERUSER,
NOBYPASSRLS); RLS/FORCE RLS siguió activo. `work_mem=4MB`,
`shared_buffers=128MB`, `max_connections=100`, `temp_file_limit=unlimited`,
871 índices globales preexistentes. Tres empresas sintéticas, cada una con
3 sucursales y 0 asignaciones a carteras; los tests PostgreSQL existentes
cubren portfolio scope por separado. No se usó PII.

| Dataset | Clientes | Préstamos | Cuotas | Pagos / allocations | Audit logs |
| --- | ---: | ---: | ---: | ---: | ---: |
| Small | 500 | 600 | 7.200 | 3.360 / 3.360 | 10.081 |
| Medium | 5.000 | 6.000 | 72.000 | 33.600 / 33.600 | 100.801 |
| Large | 20.000 | 30.000 | 360.000 | 168.000 / 168.000 | 504.001 |

### Delinquency Workbench — cambio aplicado

El endpoint `cobranza: banco de mora` llega al lector por lotes
`annotatedInstallmentsByLoan()` en `late-fee.repository.ts`. Antes, por cada
cuota activa, el `LEFT JOIN LATERAL` agregaba allocations confirmadas para
mora pagada y `schedulePaymentsJsonSql()` volvía a recorrerlas para el
calendario; otra subconsulta lateral sumaba condonaciones. En el dataset grande
el EXPLAIN mostraba **198.900 filas**, subplanes repetidos hasta **198.900
loops** y **2,77 millones de buffer hits**; el plan tardaba aproximadamente
1.959 ms.

Se sustituyó solo esa lectura por una selección explícita de cuotas del tenant
y préstamos solicitados, seguida por agregaciones agrupadas por
`(tenant_id, installment_id)` para allocations confirmadas y condonaciones.
Se conservó el orden `(payment.operational_date, allocation.created_at)` del
calendario, sus importes, filtros y columnas. La función TypeScript que calcula
mora no cambió. El plan resultante evaluó la consulta principal en **804,6 ms**
y otra consulta de **41,3 ms**; aún usa archivos temporales (hasta 2.865 bloques
escritos en el nodo observado), sin índices ni memoria nuevos.

En el dataset grande, con fecha y configuración iguales (20 iteraciones,
concurrencia 8), banco de mora pasó de **p50/p95/p99 1.850,8/2.172,1/2.296,3
ms** a **1.474,4/1.567,1/1.827,7 ms**. Es una mejora observada en una pareja de
rondas, no un SLA. Small/medium se midieron después del cambio de fecha
operativa; por ello sus tiempos no se comparan con el baseline del día previo.

Equivalencia RED/GREEN: comparación directa de las filas del SQL original
recuperado desde HEAD y el SQL agrupado con fecha fija `2026-10-10`, bajo el
mismo tenant/runtime. Resultado exacto, sin diferencias: small **3.876** filas
(hash `0a85adfb5cd1eafef03eab1b65d06f27dab6090d310582822817e3cc8b8fc2db`),
medium **39.780** (`b0045b2e67548d1a530583515809c45b10a33ad1607ee17ffcddbc597d48df7`),
large **198.900** (`2a1935152eaec43d4a2202ec0c4fd6f72348651c1ea1001db0118d0ae0570506`).
Incluye id y orden de cuotas, saldo pagado de mora, condonaciones, fechas e
importes del calendario. El test focal asegura la agregación por cuota, estado
`CONFIRMED` y orden determinista.

### Portfolio Aging — investigado, cambio no retenido

El endpoint de antigüedad usa `currentPortfolioCte`. El plan original evaluó
`WindowAgg` sobre las cuotas, con aproximadamente **484.000 buffer hits**,
**20.900 lecturas** y sort externo; un plan medido leyó/escribió **10.415 / 
10.417 bloques temporales**. Se probó una agrupación de `MIN(due_date)` por
préstamo: en el grande el plan aislado mejoró aproximadamente **1.730 → 1.617
ms**, y los hashes de resumen y página fueron idénticos con fecha fija para los
tres volúmenes. Sin embargo, la muestra no demostró una mejora uniforme y una
segunda forma basada en cuotas crudas produjo un plan regresivo en pequeño:
bucles anidados, **2.488.884 filas descartadas por filtro de join** y cerca de
**1.836 ms**. Se retiraron ambos experimentos y `portfolio-aging.repository.ts`
quedó igual a su versión inicial. No se cambió la fórmula, los tramos, RLS ni
las fechas. Aging queda investigado, **sin optimización retenida**; cualquier
nuevo cambio necesita un plan que no empeore los volúmenes menores.

### Financial Reporting — sin cambio

`reports.repository.ts::reportData()` se investigó con EXPLAIN. El resumen
ejecutó una consulta de aproximadamente **369,6 ms**, con **40.399 hits** y
**10.958 bloques leídos** en esa captura. No se demostró una consulta duplicada
ni un reprocesamiento independiente que pudiera eliminarse preservando
monedas, períodos, reversos, filtros y paginación. En el benchmark grande el
resumen fue **550,4/563,7/566,1 ms** antes y **555,6/584,6/985,3 ms** en la
primera medición posterior; no hay mejora demostrada. El repositorio no se
modificó. La comparación p99 es de una ronda y tiene variabilidad; no es un
resultado de regresión atribuible.

### Concurrencia y Audit Trail

Se conservaron las mejoras previas de Audit Trail; su serial grande quedó
aproximadamente entre **1.156–1.168 ms p50**, **1.225–1.290 ms p95** y
**1.338–1.485 ms p99** en rondas posteriores, frente al baseline de
1.173/1.223/1.518 ms. Con 8 workers, el benchmark mixto posterior produjo tres
rondas grandes: **p50/p95/p99 102/5.055/7.188**, **91/6.621/8.240** y
**111/4.594/6.759 ms**; 0 errores y 0 deadlocks. La ronda baseline única fue
119/5.614/7.870 ms. Throughput posterior varió de **6,7 a 8,2 req/s**, frente
a **7,7 req/s** baseline. Archivos temporales: **+46** baseline, **+67** en la
primera ronda posterior y **+72** en las dos siguientes. El p95/p99 varía y
los contadores incluyen todas las operaciones del benchmark; como no existe
medición concurrente aislada por operación ni varias rondas baseline, la
degradación anterior **no se puede atribuir ni declarar reproducida en Audit
Trail**. Los derrames temporales siguen siendo un riesgo medido; no se elevó
`work_mem` ni se añadieron índices.

### Seguridad, pruebas y alcance

Las lecturas optimizadas se ejecutaron como runtime sin propiedad ni
`BYPASSRLS`; tenant/sucursal permanecieron en el contexto existente. El test
focal PostgreSQL sobre mora, Aging, cascada de cobro y reportes pasó **17/17**;
las pruebas unitarias focales pasaron **14/14**. Suite backend: **983 PASS,
0 FAIL, 193 skips justificados**; build/typecheck backend PASS. PostgreSQL
completo en el harness canónico, clúster desechable nuevo con baseline152 y
configuración modal de prueba: **947/947 PASS, 0 FAIL, 0 SKIP**, incluidos P0 y
Financial E2E. Suite frontend **1224/1224 PASS**, typechecks app/spec y build
de producción PASS. Backend architecture **5/5 PASS**. Frontend architecture
FAIL por el `explicit-any` concurrente en
`frontend/src/app/features/accounting/models/financial-reporting.models.ts:36`,
fuera de esta tarea y sin modificar. Deployment contract PASS; migration matrix
PASS sobre clúster limpio. `git diff --check` PASS.

No se tocaron pagos, allocations, asientos, cierres, snapshots, fórmulas,
reglas de mora, migraciones, índices, permisos ni bases persistentes. El único
cambio de runtime retenido es la lectura agrupada del Workbench; Aging y
Financial Reporting siguen pendientes de optimización demostrable.

**FINANCIAL CORE: PROTECTED WITH NARROW READ-ONLY OPTIMIZATION EXCEPTION.**
**PR16-09: PARTIALLY RESOLVED.** Mora tiene equivalencia y mejora medida;
Aging fue investigado y los experimentos regresivos se descartaron; Reporting
no tiene mejora segura demostrada; la causalidad de la cola concurrente queda
inconclusa. No significa READY FOR PRODUCTION. Sin commit/push/tag/deploy.

## Y. Audit16.3 — Historical Baseline Compatibility (PR16-10)

### A. Baseline actual y alcance

Fecha: 2026-10-11. Producto **1.3.19**, manifiesto/EXPECTED_SCHEMA_VERSION/último
upgrade disponible **152**. HEAD de entrada
`43a17b399fb0cd71be1617f0166eaaf4b2d770c4`, branch main, working tree con trabajo
previo y concurrente de Audit14–16.2.1. No se crea release commit. Schema de una
base persistente local o de producción: **no consultado en esta tarea**. Todas
las escrituras de diagnóstico ocurrieron en clusters PostgreSQL temporales.
La lectura local152 de Audit16 continúa como evidencia histórica, no se repite.

PR16-10 es compatibilidad de desarrollo/deployment. Los bloqueos operacionales
excluidos y Billing browser E2E **DEFERRED** no se reabren. El gate de producción
permanece **NO-GO**, independiente de este hallazgo.

### B. Causa raíz de PR16-10 y evidencia RED

Existían regenerador, fingerprints de esquema/datos, checksums de originales,
ledger, preflight/verify y scripts oficiales de upgrade. Faltaba una autoridad
que distinguiera «artefacto íntegro», «reconstrucción equivalente» y «upgrade
probado para este destino». El migrador podía aceptar una historia reconocible
sin una ruta de compatibilidad certificada.

RED real antes de la corrección: el test focal restauró el original 137 y
`migrate.sh` lo llevó a 152; el test falló con
`RED: accepted NOT VERIFIED original 137 -> 152`. Una ejecución sobre el
baseline vacío no certifica preservación de datos empresariales y RLS. Por ello
no se elevó137 a soporte probado. En el estado corregido su ledger histórico
contiene una huella distinta de la identidad canónica vigente y se rechaza
sin adoptarla silenciosamente. Un segundo fixture desechable, con la identidad
canónica ya comprobada, aísla el rechazo de la ruta NOT VERIFIED. No se modifica
el archivo original ni el registro de fingerprints.

Reconstrucciones ejecutadas de 105/106 fallan por las capacidades/catalogación
histórica requeridas por el generador.120/137 mantienen esquema equivalente,
pero los datos iniciales reconstruidos no coinciden con `dataSha256` canónico.
Esto demuestra limitación de reconstrucción, **no** incompatibilidad del SQL
ni ausencia de originales.140–152 se reconstruyeron con éxito, comparando ambos
fingerprints. Ningún fingerprint se cambió para conseguir PASS.

### C. Inventario de baselines

Catálogo: `database/algocredito_baseline_compatibility.json`.
Inventario de solo lectura:

```bash
python3 deployment/scripts/lib/baseline-compatibility.py inventory database
```

La salida depende de los archivos disponibles en ese checkout; no promete
artefactos históricos incluidos en un release. El registro tiene 51 baselines;
la unión con sidecars históricos suma 57 filas. Los 51 originales registrados
están presentes localmente: **51/51 checksums binarios y 51/51 fingerprints de
esquema verificados**.97–102 solo tienen metadata lateral local y carecen de
registro semántico y binario original disponible.

### D. Matriz de compatibilidad verificable

| Schema/baseline | Reproducible | Original required | Artifact available local | Integrity verified | Upgrade tested hacia 152 | Supported | Reason/limitation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 140–152, 13 entradas | Sí: esquema y datos | No para reconstrucción equivalente | Sí | SHA binario + schema; data comprobado en restore | PASS, migrador oficial con datos y runtime | Sí | Destino/inventario SQL exactos; no certifica drift manual |
| 105,106 | REQUIRES ORIGINAL ARTIFACT | Sí | Sí | SHA binario + schema | NOT VERIFIED | BLOCKED | Regeneración histórica no equivalente; original disponible no prueba upgrade |
| 120,137 | REQUIRES ORIGINAL ARTIFACT | Sí | Sí | SHA binario + schema | NOT VERIFIED | BLOCKED | Datos iniciales reconstruidos distintos; no alterar fingerprints |
| Otras34 entradas del registro | NOT VERIFIED | No determinado | Sí | SHA binario + schema | NOT VERIFIED | BLOCKED | Reconstrucción y upgrade no certificados en este alcance |
| 97–102, 6 sidecars fuera del registro | NOT VERIFIED | No determinado | No | No | NOT VERIFIED | BLOCKED | Falta evidencia semántica y artefacto verificable |
| Historia original 1 / ledger 2 | No es baseline custom | Historia auténtica canónica | Fixtures canónicos existentes | Catálogo v1/checksums del migrador | PASS | Sí | Rutas oficiales originales; no generaliza otras historias |
| Base vacía | Baseline vigente | Original válido o regenerado canónico | Sí, vigente | SHA/schema/data canónicos | Fresh install PASS | Sí | Sin ejecutar historia destructiva ficticia |
| Versiones futuras/downgrade | No aplica | No aplica | No importa | No importa | Incompatible con destino actual | BLOCKED | Rechazo antes de SQL |

Detalle **fila por fila** y evidencia estructurada:
`deployment/reports/baseline-compatibility-evidence.json`. «SUPPORTED» no significa
que cualquier copia con ese número, ledger manipulado o estructura alterada
sea compatible. Se conservan todas las validaciones previas del migrador.
No se encontró una incompatibilidad histórica de migración que autorice
reparar datos: las demás rutas se clasifican como no verificadas.

### E. Cambios implementados / existing-first

- **REUTILIZADO:** baseline JSON, registro de fingerprints, SHA de originales,
  `migration-policy.sh`, regenerador, SQL/preflights/verifies, ledger, RLS/runtime.
- **EXTENDIDO:** `migrate.sh` valida evidencia de compatibilidad antes de restore,
  bootstrap002, adopción de checksums o GRANT. `--check-pending` comparte la
  frontera; `--diagnose` queda READ ONLY y no certifica soporte.
- **CORREGIDO:** el empaquetador valida el destino/evidencia y distribuye el
  catálogo junto con el registro de fingerprints.
- **NUEVO:** catálogo y lector Python stdlib pequeños porque no existía una
  autoridad de rutas probadas. No ejecutan SQL ni crean infraestructura de
  migración paralela. Pruebas y evidencia complementan las existentes.

El catálogo vincula la evidencia al baselineVersion/schemaSha256/dataSha256 y
al digest determinista del inventario de upgrades/preflights/verifies. Un
cambio de destino o SQL publicado invalida evidencia anterior. Esto aplica
compatibilidad de migraciones; no introduce protección técnica por hashes del
source financiero. No hay force, bypass de environment ni actualización
automática del catálogo. Ampliar soporte exige pruebas y revisión explícita.

### F. Versiones soportadas y bloqueadas

Rutas soportadas para el destino comprobado: baselines 140–152; historias
canónicas 1/2 y repetición de historia continua al día; instalación vacía actual.
Las demás rutas quedan NOT VERIFIED/BLOCKED por defecto, incluso si su original
existe. Versiones superiores al destino se rechazan como downgrade incompatible.
No se habilitan por similitud de número, disponibilidad de SQL ni una ejecución
vacía. Recuperar un original no habilita su upgrade sin la prueba correspondiente.

### G. Verificación de fingerprints/checksums

Se conservan `algocredito_baseline.json`, el registro canónico de fingerprints,
los checksums originales y el normalizador de schema del proyecto. Las huellas
binarias verifican integridad del archivo; schema/data verifican equivalencia
semántica del baseline. El catálogo compara el destino y el inventario SQL antes
de escribir; no cambia ninguna huella ni acepta diferencias para obtener PASS.
`originalRequired=null` significa «no determinado» en filas NOT VERIFIED, no
«el original es innecesario». La evidencia de 51 originales y 17 reconstrucciones
está detallada en el JSON del informe.

### H. Resultados de instalación y upgrade

13 rutas 140–152: restore original con checksum, fingerprint de datos canónico,
fixtures de dos tenants, migración oficial hasta 152, comparación de datos de
cliente antes/después, acceso de runtime no propietario/NOSUPERUSER/NOBYPASSRLS,
RLS/FORCE RLS y repetición idempotente. La preservación específica del nuevo
fixture compara una fila completa de cliente; no pretende probar cada tabla
histórica. El test151→ 152 existente añade snapshots/rounds y backup/restore.
Las rutas1/2 conservan pruebas oficiales de ledger, origen y verifies.

`migration-matrix` prueba SQL histórico 55/56/81/91/92 directamente; **no** habilita
esas versiones en el catálogo de upgrade oficial. Se mantiene la diferencia
entre compatibilidad teórica y soporte demostrado. Un ledger canónico continuo
con origen soportado y checksums válidos puede retomar una actualización
interrumpida; no se certifica estructura modificada manualmente.

El paquete real de database y deployment se construyó localmente y su database
extraído se instaló/migró en PostgreSQL temporal. Artefactos `gitDirty` de
validación: no release certificado, firma, tag, publicación ni deploy. La prueba
simula systemctl inactivo para ejecutar el migrador; no valida Debian/systemd
ni operaciones de producción reales.

### I. Regresiones completas

Resultados finales de esta ejecución: ver evidencia estructurada al lado del
catálogo. Las primeras corridas del test nuevo detectaron errores de fixture
(role_id, policy FK, ejecución mientras se editaba el test y una expectativa
que confundía rechazo de identidad con rechazo de ruta); fueron corregidos
solo en pruebas. No se atribuyen a producción ni se ocultan como skips.

| Validación final | Resultado |
| --- | --- |
| Compatibilidad metadata | 11/11 PASS |
| Originales registrados | 51/51 SHA binario y 51/51 schema fingerprint PASS |
| Reconstrucción140–152 | 13/13 equivalentes en schema/data; 105/106/120/137 rechazos documentados |
| Upgrade original 140–152 → 152 | 13/13 PASS; runtime no dueño y RLS; repetición idempotente |
| Historias1/2 → 152 y futuro sintético | PASS; preflight/verify preservados |
| Rechazos | 8 casos PASS; sin escrituras; dump completo antes/después en 5 casos |
| Fresh install y migrador base vacía | PASS, fuente y paquete real extraído |
| Upgrade151→ 152, backup/restore | PASS |
| Migration matrix / integrity | PASS; matriz SQL no habilita rutas oficiales no certificadas |
| Empaquetador | Componentes database/deployment reales y fixture PASS; gitDirty, sin release |
| Deployment contract | PASS sin omisiones en repetición con Jinja2 temporal |
| Backend completo | 983 PASS / 0 FAIL / 193 SKIP: PostgreSQL separado y checkout móvil ausente |
| PostgreSQL completo final | 947 PASS / 0 FAIL / 0 SKIP |
| Frontend completo | 1224/1224 PASS |
| P0 financieros y Financial E2E | PASS incluidos en runner PostgreSQL completo, sin modificar sus pruebas |
| Typechecks | Backend, frontend app/spec PASS |
| Production builds | Backend/frontend PASS |
| git diff --check | PASS |
| Billing browser E2E | DEFERRED; no ejecutado |

El primer contrato de despliegue omitió el render de Nginx por falta de Jinja2;
se repitió completo con una dependencia exclusivamente temporal y sin omisiones.
La comprobación por dump del test focal se corrigió para usar un observador
administrador del cluster efímero: FORCE RLS impedía correctamente el dump del
migrador. Los accesos y upgrades siguen comprobados con roles restringidos; no
se desactivó RLS ni se concedieron permisos adicionales en el repositorio.

### J. Archivos modificados

| Archivo | Cambio / razón |
| --- | --- |
| `database/algocredito_baseline_compatibility.json` | Estado de reconstrucción y upgrade por origen/destino; revisión explícita |
| `deployment/scripts/lib/baseline-compatibility.py` | Inventario y rechazo READ ONLY de evidencia ausente/inconsistente/no probada |
| `deployment/scripts/migrate.sh` | Frontera previa a cualquier escritura; mismas autoridades SQL y privilegios |
| `deployment/scripts/build-artifact.sh` | Validación e inclusión de catálogo y fingerprints en database |
| `deployment/tests/baseline-compatibility-unit.test.py` | Metadata íntegra/alterada/faltante y rutas no habilitadas |
| `deployment/tests/baseline-compatibility.test.sh` | Restores/upgrade reales, fixtures aislados, runtime no dueño y rechazos sin escrituras |
| `deployment/tests/upgrade-001-current.test.sh` | Metadata en fixture futuro; preserva casos preflight/verify existentes |
| `deployment/tests/build-artifact.test.sh` | Catálogos en paquete y fixture sintético; preserva controles previos |
| Docs canónicos y evidencia JSON | Matriz, procedimiento y resultados; sin segunda auditoría |

### K. Riesgos y limitaciones

La procedencia local del original se comprueba contra checksums versionados del
repositorio, no una firma externa. No se confía en un backup desconocido por
tener formato PostgreSQL. Para restaurar una versión que requiere original:
recuperar el original auténtico con integridad comprobable y certificar la ruta;
no reemplazarlo por una reconstrucción distinta.

No se probaron upgrades de los 34 baselines registrados restantes ni de los
cuatro que requieren originales. No se generaliza soporte a datos/estructuras
alterados manualmente. El chequeo de cliente sintético y los tests existentes
no reemplazan un restore real de cada instalación productiva. Los binarios
históricos ignorados por Git necesitan custodia/distribución propia. El
empaquetador probado produjo componentes locales gitDirty, no un release limpio.
Los bloqueos operacionales excluidos y Billing E2E DEFERRED se mantienen.

### L. Financial Core y veredicto PR16-10

**PR16-10: RESOLVED dentro del alcance de desarrollo.** No recuperar todas las versiones
históricas es una limitación explícita, no una promesa de soporte. Los P0/P1
financieros, Billing y el gate de producción no se reetiquetan por esta tarea.
Financial Core **PROTECTED**; reglas, cálculos, balances, asientos, RLS,
privilegios financieros y snapshots sin cambios. Sin migraciones ni bases
persistentes modificadas. Sin commit/push/tag/deploy. No READY FOR PRODUCTION.

## Z. Audit16.4 — Release Candidate & Reproducible Packaging (PR16-01)

### A. Baseline

Evaluación local 2026-10-11. Producto detectado **1.3.19**, schema esperado,
baseline y última migración **152**; HEAD
`43a17b399fb0cd71be1617f0166eaaf4b2d770c4`, branch `main`.
Node 24.18.0 / npm 11.16.0 / PostgreSQL 17 en macOS. No cambio de versión.
69 paths pendientes al entrar (49 modificados, 20 nuevos). Tras el tipado son
72 (52 modificados, 20 nuevos). La documentación de esta tarea actualiza paths
que ya estaban pendientes; no agrega otro documento de auditoría.

El inventario de entrada registra huellas de 2,367 archivos para comparar
el trabajo paralelo, no para congelar el Financial Core. Solo cambian respecto
a esa entrada los tres archivos frontend autorizados y cuatro documentos:
este informe, PROJECT_STATE, DECISIONS y TESTING. Backend financiero, SQL,
privilegios, pruebas P0 y snapshots permanecen idénticos al inicio de la tarea.
No se inspeccionaron ni modificaron bases persistentes. No commit/add/push/tag/deploy.

### B. Git review y propuesta exacta de integración

Categorías: A funcional terminado; B remediación verificada; C pruebas; D schema
preexistente/metadata; E documentación/evidencia; F concurrente; G validación
incompleta; H excluido de distribución. La siguiente lista es el alcance exacto
propuesto de revisión/commit, **no** una orden de staging ni certificación nueva
de todos sus contratos. Las autorizaciones de H15/PR16 previas conservan su alcance.
No hubo ediciones concurrentes adicionales detectadas durante esta tarea (F).
Las dos pruebas Billing tienen clasificación C/G: sus ajustes no prueban Billing.
No se encontraron features nuevas incompletas en la revisión; los controles
operacionales excluidos, PR16-09 parcial y el advisory de desarrollo siguen abiertos.

| Path pendiente | Categoría | Procedencia / condición de integración |
| --- | --- | --- |
| `backend/docs/DASHBOARD_OPERATIONAL_METRICS_AUDIT.md` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `backend/docs/HISTORICAL_DATA_INTEGRITY_AUDIT.md` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `backend/docs/PRODUCTION_READINESS_AUDIT.md` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `backend/package-lock.json` | B | PR16-05: locks/toolchain y dependencias de producción |
| `backend/src/core/config/environment.ts` | A | Capital amortizado Audit14.1 / rondas históricas Audit15.2; trabajo preexistente |
| `backend/src/modules/audit/audit.repository.ts` | B | PR16-09/16.2.1: optimización equivalente de lecturas audit/mora; preservada |
| `backend/src/modules/dashboard/dashboard.service.ts` | A | Capital amortizado Audit14.1 / rondas históricas Audit15.2; trabajo preexistente |
| `backend/src/modules/financial-reporting/financial-reporting.repository.ts` | B | H15-01: lectura de saldo acumulado; autorización anterior, no editado aquí |
| `backend/src/modules/financial-reporting/financial-reporting.service.ts` | B | H15-01: lectura de saldo acumulado; autorización anterior, no editado aquí |
| `backend/src/modules/loans/late-fee.repository.ts` | B | PR16-09/16.2.1: optimización equivalente de lecturas audit/mora; preservada |
| `backend/src/modules/reconciliation/reconciliation.repository.ts` | A | Capital amortizado Audit14.1 / rondas históricas Audit15.2; trabajo preexistente |
| `backend/src/modules/reconciliation/reconciliation.schemas.ts` | A | Capital amortizado Audit14.1 / rondas históricas Audit15.2; trabajo preexistente |
| `backend/src/modules/reconciliation/reconciliation.service.ts` | A | Capital amortizado Audit14.1 / rondas históricas Audit15.2; trabajo preexistente |
| `backend/test/auth-rate-limit.test.ts` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `backend/test/dashboard-capital-progress.test.ts` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `backend/test/helpers/postgres-test-clock.ts` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `backend/test/late-fee-workbench.test.ts` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `backend/test/migration-integrity.test.ts` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `backend/test/postgres-dashboard-capital-progress.test.ts` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `backend/test/postgres-historical-data-integrity.test.ts` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `backend/test/postgres-operational-closing-rounds.test.ts` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `backend/test/postgres-weekly-late-fee-flow.test.ts` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `backend/test/user-audit.test.ts` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `database/README.md` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `database/algocredito_baseline.json` | D | H15-02 schema existente y PR16-10 metadata de compatibilidad; sin SQL nuevo en Audit16.4 |
| `database/algocredito_baseline_compatibility.json` | D | H15-02 schema existente y PR16-10 metadata de compatibilidad; sin SQL nuevo en Audit16.4 |
| `database/algocredito_baseline_fingerprints.json` | D | H15-02 schema existente y PR16-10 metadata de compatibilidad; sin SQL nuevo en Audit16.4 |
| `database/algocredito_baseline_v152.backup.sha256` | D | H15-02 schema existente y PR16-10 metadata de compatibilidad; sin SQL nuevo en Audit16.4 |
| `database/algocredito_baseline_v152.backup.version` | D | H15-02 schema existente y PR16-10 metadata de compatibilidad; sin SQL nuevo en Audit16.4 |
| `database/algocredito_preflight_152_operational_closing_rounds.sql` | D | H15-02 schema existente y PR16-10 metadata de compatibilidad; sin SQL nuevo en Audit16.4 |
| `database/algocredito_upgrade_152_operational_closing_rounds.sql` | D | H15-02 schema existente y PR16-10 metadata de compatibilidad; sin SQL nuevo en Audit16.4 |
| `database/algocredito_verify_152_operational_closing_rounds.sql` | D | H15-02 schema existente y PR16-10 metadata de compatibilidad; sin SQL nuevo en Audit16.4 |
| `deployment/PRODUCTION_READINESS.md` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `deployment/README.md` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `deployment/reports/baseline-compatibility-evidence.json` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `deployment/reports/production-readiness-audit.json` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `deployment/scripts/build-artifact.sh` | B | PR16-10 migrador/artefacto y H15-02 privilegios ya autorizados; preservados |
| `deployment/scripts/lib/baseline-compatibility.py` | B | PR16-10 migrador/artefacto y H15-02 privilegios ya autorizados; preservados |
| `deployment/scripts/lib/runtime-privileges.sql` | B | PR16-10 migrador/artefacto y H15-02 privilegios ya autorizados; preservados |
| `deployment/scripts/migrate.sh` | B | PR16-10 migrador/artefacto y H15-02 privilegios ya autorizados; preservados |
| `deployment/tests/backup-restore-runtime.test.sh` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `deployment/tests/baseline-compatibility-unit.test.py` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `deployment/tests/baseline-compatibility.test.sh` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `deployment/tests/billing-local-e2e.test.sh` | C / G | Mantenimiento del harness preexistente; Billing E2E DEFERRED, no certifica el flujo |
| `deployment/tests/build-artifact.test.sh` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `deployment/tests/dashboard-runtime.test.sh` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `deployment/tests/operational-day-serialization.test.sh` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `deployment/tests/update-rollback.test.sh` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `deployment/tests/upgrade-001-current.test.sh` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `deployment/tests/upgrade-151-152.test.sh` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `docs/ARCHITECTURE.md` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `docs/DECISIONS.md` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `docs/FINANCIAL_CORE_PROTECTED_BASELINE.md` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `docs/FINANCIAL_CORE_SCOPE.json` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `docs/INVARIANTS.md` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `docs/PROJECT_STATE.md` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `docs/TESTING.md` | E | Contexto y evidencia de auditorías; revisar conjuntamente con el cambio descrito |
| `frontend/e2e/billing/billing.e2e.ts` | C / G | Mantenimiento del harness preexistente; Billing E2E DEFERRED, no certifica el flujo |
| `frontend/package-lock.json` | B | PR16-05: locks/toolchain y dependencias de producción |
| `frontend/package.json` | B | PR16-05: locks/toolchain y dependencias de producción |
| `frontend/src/app/features/accounting/components/financial-statements.component.html` | B | Audit16.4: tipado exclusivamente; sin cambio de importes ni contrato HTTP |
| `frontend/src/app/features/accounting/components/financial-statements.component.spec.ts` | C | Audit16.4: fixtures tipados y siete regresiones de presentación |
| `frontend/src/app/features/accounting/models/financial-reporting.models.ts` | B | Audit16.4: tipado exclusivamente; sin cambio de importes ni contrato HTTP |
| `frontend/src/app/features/dashboard/models/dashboard.models.ts` | A | Capital amortizado Audit14.1 / rondas históricas Audit15.2; trabajo preexistente |
| `frontend/src/app/features/dashboard/pages/dashboard.page.html` | A | Capital amortizado Audit14.1 / rondas históricas Audit15.2; trabajo preexistente |
| `frontend/src/app/features/dashboard/pages/dashboard.page.spec.ts` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `frontend/src/app/features/dashboard/pages/dashboard.page.ts` | A | Capital amortizado Audit14.1 / rondas históricas Audit15.2; trabajo preexistente |
| `frontend/src/app/features/operations/data-access/operations-api.service.ts` | A | Capital amortizado Audit14.1 / rondas históricas Audit15.2; trabajo preexistente |
| `frontend/src/app/features/operations/models/operations.models.ts` | A | Capital amortizado Audit14.1 / rondas históricas Audit15.2; trabajo preexistente |
| `frontend/src/app/features/operations/pages/operations-closing-rounds.spec.ts` | C | Regresiones previas Dashboard, historia, rendimiento, seguridad y deployment |
| `frontend/src/app/features/operations/pages/operations.page.html` | A | Capital amortizado Audit14.1 / rondas históricas Audit15.2; trabajo preexistente |
| `frontend/src/app/features/operations/pages/operations.page.ts` | A | Capital amortizado Audit14.1 / rondas históricas Audit15.2; trabajo preexistente |

**Propuesta:** un commit de integración revisado que incluya estos 72 paths,
con código, locks, SQL ya autorizado, pruebas y documentación juntos. Mensaje
recomendado: `chore(release): integrate audited release candidate`. Describir
Audit14.1/15.1/15.2/16.1/16.2/16.2.1/16.3/16.4, schema vigente y gates pendientes.
Los ajustes de pruebas Billing requieren aceptación explícita como mantenimiento
DEFERRED; incluirlos no declara el flujo aprobado. Si se decide separarlos,
necesitan su propio commit autorizado antes del empaquetado: dejarlos sucios o
ocultarlos no satisface el gate. No se proponen cambios nuevos de negocio.

H: `.env`, claves, backups privados, uploads, temporales, cachés, `.git`,
node_modules de desarrollo y dist locales no forman parte del scope Git propuesto.
Se preservan físicamente. La revisión de patrones de credenciales no encontró
material privado en los 72 paths; el único encabezado de clave privada es una
cadena sintética en el test de higiene (`echo` a un fixture temporal), no una clave.
Los artefactos inspeccionados excluyen tests, fuentes frontend, cachés y claves.
Deployment sí distribuye sus README y seis reportes operacionales canónicos,
porque el mecanismo actual los incluye; son metadata de diagnóstico, no prueba
de que el release actual esté desplegado. No se eliminó contenido automáticamente.
El baseline limpio actual es el único backup operativo intencional del componente DB;
los originales históricos no se copian indiscriminadamente al runtime.

### C. Architecture — RED → GREEN

RED: `npm run check:architecture` frontend rechazaba `explicit-any` en
`features/accounting/models/financial-reporting.models.ts:36` (tres declaraciones,
un hallazgo por archivo). El modelo era legado del commit `fe04681` y estaba
limpio al entrar; no se atribuye el defecto a un cambio concurrente.

Corrección mínima: `FinancialStatement` discrimina las ocho respuestas existentes
por `statement`, reutiliza `FinancialRow` y `FinancialAccountLine`, modela las
filas existentes trial/portfolio y conserva importes como `string` decimal.
No casts que oculten errores, `@ts-ignore`, relaxed rules ni conversiones monetarias.
El template discrimina por `current.statement` (metadata de la respuesta) para
que Angular pueda estrechar el tipo y elimina `$any(row)`. No cambia formato JSON,
HTTP, cálculos, escritura ni reglas contables. `accounts` continúa opcional.

GREEN: arquitectura frontend 554 archivos, typechecks app/spec y producción PASS.
Siete nuevas pruebas de las formas de reporte se suman a las de balance/drilldown
existentes: verifican texto decimal y que renderizar no modifica la respuesta.
Backend architecture 5/5 PASS. Semántica financiera modificada: NO.

### D. Dependencies

Locks preservados, `npm ls --all --json` sin problemas de dependencias, proxy-addr
2.0.8 y Angular 22.2.2. Dos builds oficiales independientes por backend/frontend
hicieron `npm ci` en copias aisladas. No se actualizaron paquetes en esta tarea.
Audits backend producción/completo: 0; frontend producción: 0.
**Frontend audit completo: FAIL, 6 paquetes High afectados por la cadena Braces
3.0.3 → Chokidar/Karma/tooling Angular**, advisory residual PR16-05; no seis
causas independientes. No se ocultó ni aplicó downgrade/override especulativo.

Se extrajo el componente backend y se ejecutó la función canónica
`app_release_install_backend_dependencies`: `npm ci --omit=dev --ignore-scripts`,
203 paquetes instalados / 174 entradas de primer nivel y todas las dependencias
declaradas presentes; `npm ls --omit=dev` íntegro, audit de runtime 0.
No Braces/Karma/TypeScript/tsx/tooling Angular en ese runtime. Frontend distribuye
solo estáticos compilados. Esta copia valida dependencias, no es un release sellado.

### E. Database compatibility

Catálogo, fingerprints, checksums y SQL de PR16-10 preservados byte a byte.
Inventario actual: 57 orígenes, 51 originales locales disponibles con SHA válido;
soporte demostrado 140–152, historias canónicas 1/2 y fresh 152. Los otros
orígenes permanecen NOT VERIFIED/BLOCKED; un original válido no habilita por sí
solo una ruta. Los históricos 97/103/105/106 requieren originales y no se prometen.

11 tests de metadata PASS; 13 upgrades originales, reconstrucciones equivalentes
y negativos de compatibilidad PASS con RLS/runtime e idempotencia. Matriz SQL,
fresh install y upgrade 151→152 PASS. Los negativos comparan estado completo
antes/después del rechazo. Componente database incorpora catálogo vigente,
fingerprints, SQL, manifest y checksum del baseline. No se fabricaron backups ni
se cambiaron huellas. Los originales ignorados por Git necesitan custodia aparte;
el fallback de clean checkout debe regenerar solo equivalentes canónicos.

### F. Packaging e integridad

Empaquetador único: `deployment/scripts/package-release.sh`; componentes:
`deployment/scripts/build-artifact.sh`. Ejecución real:

```sh
bash deployment/scripts/package-release.sh --output /tmp/audit16-4-evidence/release
```

**Exit 1: árbol con cambios sin commit. No paquete release generado.**
HEAD no se manipuló, no se crearon commits temporales, no `--force` ni bypass.
Un paquete antiguo de schema 151 no representa schema 152 ni el contenido pendiente.
No manifest RELEASE del candidato final ni checksum final disponibles aún.

Sí se generaron dos veces los cuatro componentes con herramientas oficiales.
Cada manifest conserva HEAD real y `gitDirty=true`, dimensiones/version/schema,
sourceHash y builtAt. Ocho verificaciones `app_artifact_verify` PASS. Alterar un
byte de copia backend y conservar su checksum hizo fallar el verificador.
Release-integrity e install-package PASS con fixtures, incluyendo alteración,
checksum, firma ausente/alterada y paquete sin firma conforme al contrato.
Esos fixtures no se presentan como el release del producto actual.

INTEGRITY: bytes contrastados con SHA/manifiesto. AUTHENTICITY: firma opcional o
fuente confiable; SHA por sí solo no autentica al publicador. PROVENANCE: commit
limpio autorizado, todavía faltante. REPRODUCIBILITY: evidencia parcial abajo.
No se añadió infraestructura de firma ni sellado técnico del Financial Core.

### G. Reproducibility y procedimiento posterior

Dos ejecuciones independientes backend/frontend: 451/120 archivos de contenido
respectivamente idénticos y sourceHash igual. Tarballs binariamente distintos
solo por `ARTIFACT.json.builtAt`; no se declara BYTE-FOR-BYTE REPRODUCIBLE global.
Database/deployment con el mismo `SOURCE_DATE_EPOCH` del HEAD: 308/93 archivos y
archivos tar.gz idénticos. Usaron el original actual local: no prueban identidad
binaria de un dump regenerado. Canonical regeneration valida equivalencia
semántica; pg_dump puede introducir metadata variable.

Evidencia temporal restringida: `/tmp/audit16-4-evidence/`, incluidos
`component-comparison.json`, logs y checksums. No se distribuyen como release.
Las compilaciones son posteriores al último cambio funcional, anteriores al
addendum documental; sus sourceHash no certifican el futuro commit que lo incluya.

Después de autorización humana y revisión del scope:
1. Crear el commit de integración autorizado, sin publicar ni cambiar versión.
2. Comprobar árbol limpio y versión coherente. Usar un checkout real de ese commit.
3. Node/npm compatibles, Python3, rsync, tar/gzip, sha256sum; PostgreSQL si se
   necesita regenerar baseline. No `.env`/claves privadas necesarias para compilar.
4. Ejecutar los gates finales sobre ese commit y `package-release.sh --output`
   con dos directorios nuevos distintos, sin `--force`; el epoch canónico procede
   del commit. No tomar artefactos antiguos de la carpeta artifacts como resultado.
5. Verificar SHA externo, RELEASE/SHA256SUMS, versión/commit/schema/dependencias,
   catálogo y validación segura de extracción mediante helpers canónicos.
6. Comparar ambas ejecuciones completas: contenido, manifiestos y hashes. Si un
   baseline se regenera, documentar metadata variable y equivalencia sin alterar
   fingerprints. No prometer identidad binaria antes de medirla.

No se simula un checkout limpio. No se exige preparar claves de firma opcionales.

### H. Regression results del código final

| Gate real | Resultado Audit16.4 |
| --- | --- |
| PostgreSQL completo desechable | **947 PASS / 0 FAIL / 0 SKIP**, 399.5 s |
| Backend completo sin DB persistente | **983 PASS / 0 FAIL / 193 SKIP**; 192 omisiones PostgreSQL en este modo y 1 contrato Dart por proyecto Mobile ausente; ver runner completo separado |
| Frontend `verify:full` | **1231 PASS**, types app/spec, entitlements, arquitectura y production build PASS |
| Financial E2E / P0-1/2/3/4 | PASS dentro del runner PostgreSQL completo; suites protegidas sin cambios |
| Backend architecture | 5 PASS / 0 FAIL / 0 SKIP |
| Backend typecheck/build | PASS |
| Builds oficiales independientes | Backend/frontend/database/deployment, dos por componente, PASS como diagnóstico gitDirty |
| npm ci / runtime dependencies | PASS; copias aisladas, producción completa y sin tooling de desarrollo |
| Production audits backend/frontend/runtime | 0 vulnerabilidades |
| Full development audit frontend | **FAIL: Braces residual**, seis paquetes afectados |
| Migration integrity | PASS dentro de backend completo; SQL existente intacto |
| Migration matrix / fresh install / upgrade 151→152 | PASS |
| Compatibility unit / originales / negativos | 11 metadata, 13 rutas y negativos PASS |
| Deployment contract | PASS sin omisiones; Jinja2 de venv temporal, no Ansible/Debian real |
| Artifact hygiene | PASS; 13 patrones de exclusión y slug/configuración |
| Release integrity / install package | PASS fixtures; no certifica paquete actual |
| Ocho checksums de componentes / alteración de un byte | PASS / alteración correctamente rechazada |
| Backup/restore runtime | PASS schema/constraints/RLS/ownership/grants y conexión runtime |
| Payments runtime / Accounting role | 10/10 PASS con salida0 / PASS, roles no propietarios |
| Upgrade historia1/2 y negativos futuros | PASS con migrate.sh real en PostgreSQL desechable |
| Update/rollback sobre árbol local | **FAIL**: fixture copia `deployment/scripts/lib/__pycache__`, que `/usr/bin/install` rechaza |
| Update/rollback en copia aislada de scripts sin caché | PASS: mismo test/scripts; caché excluida, sin simular Git ni modificar fuentes |
| `deployment/tests/build-artifact.test.sh` | **NO EJECUTADO**: crea git add/commit en fixture temporal; restricción humana prohíbe commits incluso temporales |
| Package release final | **BLOCKED — COMMIT AUTHORIZATION REQUIRED** |
| Billing E2E | DEFERRED; no ejecutado ni modificado |
| Debian / recuperación integral / monitoreo externo / YubiKey / destino / release gate final | Fuera de alcance; NO certificados |
| `git diff --check` | PASS |

Los 193 skips de backend son 192 omisiones PostgreSQL del modo sin DB y una
prueba Dart por ausencia del proyecto Mobile en este checkout; no se silencian.
PostgreSQL completo sí habilita
sus tests y termina con cero skips. No se modificaron expectations P0 ni gates.
No backend global FAIL observado; los antiguos fallos PDF no reaparecieron en
esta ejecución. El advisory de desarrollo sí sigue FAIL y no se etiqueta PASS.

El FAIL de update/rollback se reprodujo antes de la comparación aislada: `cp -R`
del harness incorpora una caché Python ignorada que ya existía al inicio; fecha
local 08:22:24. El empaquetador oficial excluye `__pycache__` en `build_deployment`.
La segunda ejecución copió scripts idénticos mediante rsync excluyendo solo esa
caché y pasó, sin Git y sin llamarla release limpio. No se borró ni revirtió
la caché o trabajo paralelo; no se modificó el test ni el updater para ocultarlo.
Es una limitación del fixture local, no evidencia de fallo del paquete oficial.
También se corrigió el wrapper de captura de diagnóstico: usar `status` como
variable en zsh es inválido; no fue un fallo del sistema. El resultado 10/10 de
pagos se confirmó con salida0 en una ejecución independiente.

### I. Cambios realizados exclusivamente en Audit16.4

| Archivo | Cambio / autorización / impacto |
| --- | --- |
| frontend/.../accounting/models/financial-reporting.models.ts | Tipos de ocho respuestas existentes; autorización sección3, sin cambio HTTP/dinero |
| frontend/.../accounting/components/financial-statements.component.html | Discriminación por respuesta y eliminación de `$any`; sin cálculo/acción nueva |
| frontend/.../accounting/components/financial-statements.component.spec.ts | Fixtures tipados y siete regresiones de renderizado existentes |
| backend/docs/PRODUCTION_READINESS_AUDIT.md | Addendum canónico, lista exacta y evidencia; no segunda auditoría |
| docs/PROJECT_STATE.md | PR16-01 pendiente de commit/paquete; resultados actuales separados de producción |
| docs/DECISIONS.md | Diagnóstico gitDirty no equivale a release autorizado; no commits de simulación |
| docs/TESTING.md | Comandos/resultados/omisiones y reproducibilidad parcial |

### J. Financial Core

**PROTECTED. Semántica financiera modificada: NO.** Excepción de tipado limitada
al frontend sin tocar código de cálculos. Migraciones creadas: NO. Migraciones
anteriores modificadas: NO. Bases persistentes modificadas: NO. RLS/privilegios/
asientos/saldos/pagos/cierres/snapshots y suites financieras P0 intactos frente
al estado de entrada. Los cambios financieros anteriores del dirty tree siguen
requiriendo revisión para su integración, no se reatribuyen a esta tarea.

### K. Remaining blockers

Código/arquitectura dentro del alcance: explicit-any corregido, ningún bloqueo
nuevo observado. Packaging: falta commit limpio autorizado y ejecución del
release completo; reproducibilidad/procedencia finales no demostradas.
Desarrollo: advisory Braces residual documentado; PR16-09 continúa parcial.
Validación: comando local update/rollback FAIL por caché heredada en fixture;
PASS aislado documentado, sin afirmar un gate global íntegramente PASS. La suite
build-artifact con commits temporales permanece NO EJECUTADA por restricción.
Controles diferidos/excluidos de producción continúan sin aprobación.
No cambiar reglas del empaquetador ni declarar READY FOR PRODUCTION.

### L. Final verdict

**PR16-01: BLOCKED — COMMIT AUTHORIZATION REQUIRED.**
La preparación, integración propuesta y pruebas parciales son verificables;
no sustituyen el paquete oficial de un commit limpio. Incluso tras aprobar
el commit, PR16-01 solo cambia a RESOLVED después de ejecutar y comprobar el
paquete y su reproducibilidad. No commit/push/tag/deploy realizados.

## AA. Hotfix — migration 152 / reconocimiento SQL del validador

### Causa demostrada y baseline

2026-10-11: producto detectado 1.3.20, HEAD `32a39b8`, schema esperado/baseline
152 y working tree limpio al entrar. Sin acceso a producción ni bases persistentes.
Incidente comunicado: `migration_policy_rejected` sobre
`algocredito_upgrade_152_operational_closing_rounds.sql`.

La autoridad `deployment/scripts/lib/migration-policy.sh` utilizaba el patrón
`TRUNCATE` sin límites de palabra. Detectaba tanto el evento SQL
`CREATE TRIGGER ... BEFORE TRUNCATE ON ...` como el fragmento del identificador
`operational_round_no_truncate_152`. El reporte de la función reproduce la línea
`EXECUTE format(...)` como operación destructiva. No es un `TRUNCATE TABLE`.

Se inspeccionó la 152 completa: el trigger BEFORE TRUNCATE protege exclusivamente
las dos tablas nuevas de evidencia histórica, llamando a una función que rechaza
la operación con 23514. No vacía tablas. El trigger de captura de cierre es otro:
AFTER INSERT/UPDATE sobre la fila actual. Su contrato y el backfill publicado
no se modifican. No se encontró una incompatibilidad por la construcción señalada.

### Corrección mínima / alcance

Solo el validador productivo cambia: reconoce un encabezado completo
`CREATE TRIGGER <identificador> BEFORE TRUNCATE ON` y enmascara únicamente la
palabra de evento, incluyendo la declaración dentro de `EXECUTE format(...)`.
Acepta mayúsculas/minúsculas, saltos de línea y nombres entre comillas. Busca
TRUNCATE como palabra SQL, no como fragmento de identificador.

No se descarta una línea completa: un TRUNCATE TABLE real, TRUNCATE sin TABLE,
TRUNCATE ONLY, SQL dinámico destructivo, DROP o rename en esa misma línea siguen
produciendo hallazgo. Los otros patrones incompatibles permanecen iguales.
Es un reconocimiento focalizado, no un parser SQL general ni certificación de
cualquier trigger nuevo. Python3 ya es dependencia del migrador/compatibilidad;
no se agrega librería. No bandera de mantenimiento ni bypass del validador.

Archivos de código/prueba:
- `deployment/scripts/lib/migration-policy.sh`: reconocimiento del evento y límites de palabra.
- `backend/test/migration-policy.test.ts`: RED/GREEN del SQL real y fixtures seguros/destructivos.
- `deployment/tests/upgrade-151-152.test.sh`: extiende el test existente con migrador normal,
  contrato SQL anterior, aislamiento y rechazo de TRUNCATE por el propio trigger.

La migration, preflight y verify 152 conservan SHA-256 de entrada. Baseline,
fingerprints, catálogo, permisos, RLS, fórmulas, snapshots y datos históricos
no fueron editados. Tampoco se tocaron suites financieras P0.

### RED → GREEN y compatibilidad del runtime anterior

RED: dos pruebas focalizadas FAIL con el validador original; el SQL publicado
produce hallazgo destructivo. GREEN: las mismas pruebas pasan y se conservan
los negativos de TRUNCATE/DROP/rename. Migration integrity incluido: 13/13 PASS
(2 pruebas del hotfix y 11 de integridad).

El test de upgrade restaura el original 151 verificado en PostgreSQL desechable,
prepara dos cierres sintéticos, ejecuta `migrate.sh` **sin --maintenance-window**,
aplica preflight/verify/checksums/privilegios canónicos y vuelve a comprobar la
migración publicada. Los snapshots iniciales permanecen exactamente iguales.
El migrador y el runtime son roles diferentes sin SUPERUSER/BYPASSRLS.

Se comparó el repositorio de reconciliación del release anterior (`43a17b3`,
schema esperado 151) con el contrato nuevo. Sus operaciones sobre la fila actual
siguen utilizando INSERT, reapertura condicionada por CLOSED y UPSERT condicionado
por REOPENED. Esas formas SQL se ejecutan tras el upgrade con rol runtime:
cierre/reapertura/segundo cierre funcionan, se conserva evidencia de cada ronda,
y la consulta con otro tenant no ve la historia ajena. El fixture se revierte
con ROLLBACK. Incluso el dueño de las tablas no puede ejecutar TRUNCATE CASCADE:
el trigger lo rechaza. Backup/restore sin privilegios, reaplicación canónica y
nuevas rondas después de restore pasan.

Esto demuestra compatibilidad de las operaciones SQL inspeccionadas, no un
arranque E2E del binario anterior en un servidor real. `rollback.sh` continúa
validando el rango de schema del paquete: si el destino no admite 152, rechaza
el rollback y corresponde corregir hacia delante. No se amplió ese rango ni se
usó/recomendó --allow-newer-schema. La prueba update/rollback conserva ese rechazo.

### Regresiones / límites de evidencia

| Validación | Resultado |
| --- | --- |
| Policy + migration integrity | 13/13 PASS, cero skips |
| Upgrade real 151 → 152 en modo normal | PASS |
| Contrato SQL anterior / snapshots / tenant / runtime / trigger | PASS |
| Backup/restore de historia y ACL/RLS | PASS |
| Migration matrix | PASS: rolling/maintenance, checksums, huecos, rollback SQL, linaje |
| PostgreSQL completo | 947 PASS / 0 FAIL / 0 SKIP, 350.9 s; P0/Financial E2E incluidos sin cambios |
| Backend completo | 985 PASS / 0 FAIL / 193 skips (192 PostgreSQL, 1 Dart ausente); separado del runner PG |
| Deployment contract | PASS sin omisiones; Jinja2 de venv temporal, no Debian real |
| Failure paths / migration observability | 30 caminos PASS / PASS |
| Update/rollback | PASS en copia aislada; rangos de schema y negativa de rollback incompatibles conservados |
| Backend architecture / types / build | 5/5 PASS / PASS / PASS |
| SHA de upgrade/preflight/verify publicados | Iguales al inicio |
| bash syntax / git diff --check | PASS |

Las pruebas utilizan bases desechables y fixtures sintéticos. El test de
update/rollback se ejecuta en copia aislada de scripts excluyendo la caché Python
ignorada, igual que el builder oficial; no simula un checkout limpio ni crea
commits. Los antiguos límites del fixture local están documentados en Audit16.4.
No se modificó el test de rollback ni su política. No frontend ni paquetes de
release generados en este hotfix. La corrección debe distribuirse mediante los
scripts de un paquete íntegro: update.sh se relanza con el updater del paquete,
y migrate.sh carga su biblioteca hermana. No editar un paquete sellado ni
alterar checksums SQL para reintentar. Backup, integridad y verificaciones del
flujo oficial siguen siendo obligatorios; este trabajo no instala el hotfix.

**Financial Core PROTECTED; semántica financiera modificada: NO.**
Schema 152 → 152; sin migraciones nuevas ni modificación de migraciones
publicadas. Sin bases persistentes modificadas. Sin commit/push/tag/deploy.

**Resultado: falso positivo corregido y upgrade normal verificado en desarrollo.**
No se declara un despliegue productivo probado ni READY FOR PRODUCTION. La SQL
152 y sus huellas no cambian: el hotfix pertenece al validador de deployment.

## AB. Baseline compatibility refresh — payroll schema 153 (2026-10-12)

### Causa raíz y baseline

Producto detectado: 1.3.22. Esquema/baseline canónico del repositorio: 153;
origen inmediatamente anterior documentado: 152. No había credenciales de una
base persistente configuradas, así que no se afirma haber consultado el schema
de un servidor activo. El empaquetador bloqueaba porque el catálogo y el reporte
seguían ligados al target 152 y al digest anterior del inventario: la nueva
migración de nómina 153 agregó upgrade, preflight y verify, cambiando el digest
determinista. No se cambió ningún fingerprint para obtener compatibilidad.

El catálogo se reancló a las huellas canónicas del baseline v153 y al digest
calculado desde los archivos SQL presentes. Se certificaron solo rutas que
pasaron las pruebas. Los baselines 140–152 convergen a 153; rutas históricas 1
y 2 llegan a 153; la historia 153 permite su verificación sin cambios; la
instalación limpia pasa. El origen directo de historia 152 queda
NOT VERIFIED: el origen 152 certificado es su baseline con checksum, probado
por separado. Otras rutas históricas mantienen su estado previo NOT
VERIFIED/BLOCKED.

### Migración de nómina 152→153

`deployment/tests/upgrade-152-153-payroll.test.sh` pasó contra PostgreSQL
temporal: comparó nóminas cerradas y conceptos antes/después, preservó líneas de
bono y los snapshots `NULL` legados, ejecutó preflight/verify, comprobó runtime
no propietario, RLS/FORCE RLS y aislamiento entre dos tenants, y repitió el
migrador idempotentemente. No se alteraron SQL, preflight ni verify publicados.
Se amplió la prueba de integridad para reconocer el checksum exacto de la
migración 153 transaccional con restricciones additivas. Para un baseline
canónico `baseline_vNNN`, `migrate.sh` valida identidad/checksum y no ejecuta el
verify que presupone una fila de migración ejecutada; las rutas de migración
real siguen ejecutando su verify.

### Resultados

| Validación | Resultado |
| --- | --- |
| Catálogo/digest e inventario | PASS; 295 archivos upgrade/preflight/verify; target 153 |
| Baselines 140–152 → 153 | 13/13 PASS; preservación de datos, runtime/RLS e idempotencia |
| Historical ledger 1/2 → 153 | PASS; verify-only y rechazo de versión futura cubiertos |
| Historical ledger directo 152 → 153 | NOT VERIFIED; no se promociona por inferencia |
| Instalación limpia / migrador vacío | PASS; baseline 153 y no-op verificados |
| Migración 152→153 nómina/bonos/RLS | PASS |
| Migration integrity / matrix | 11/11 PASS / PASS |
| PostgreSQL completo / P0 / Financial E2E | 947 PASS / 0 FAIL / 0 SKIP; P0/E2E incluidos |
| Backend completo | 987 PASS / 0 FAIL / 193 skips documentados (DB separado y Dart ausente) |
| Frontend `verify:full` | PASS |
| Typechecks/builds y deployment contract | PASS |
| Database artifact builder / baseline gate | PASS; artefacto de componente temporal generado |
| `package-release.sh` completo | BLOCKED por precondición de árbol limpio; no se autorizó commit |
| `git diff --check` | PASS |

El catálogo canónico es `database/algocredito_baseline_compatibility.json`; el
reporte calculado es `deployment/reports/baseline-compatibility-evidence.json`.
Las pruebas usan clusters PostgreSQL desechables; no se modificó una base
persistentemente. Financial Core permanece PROTECTED. Esto no certifica
READY FOR PRODUCTION ni un servidor activo.
