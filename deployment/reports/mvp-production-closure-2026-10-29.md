# Cierre mínimo MVP — AlgoCrédito 1.4.7 y Admin

> Corte histórico del29/10. El bloqueo Zod de este informe queda resuelto por la
> [corrección autorizada y recertificación del30/10](zod-release-closure-2026-10-30.md).
> Los límites productivos y de commit se conservan. No usar este corte como GO actual.

29/10/2026. Todo local; principal179/Admin1 y producto1.4.7 conservados. Sin acceso a
producción, cambios en bases persistentes, VPN, Billing/AlgoBack o Financial Core.
Sin commit, push, tag ni deploy. Se preservan los desarrollos anteriores.

## Decisión de salida

**GO técnico: NO-GO. Queda una vulnerabilidad alta en Zod3 del backend cuya corrección
requiere resolver una incompatibilidad financiera concreta. Los controles MVP, builds y
procedimientos se probaron, pero no equivalen a un release seguro terminado. GO productivo:
NO-GO; también faltan commit autorizado, paquetes definitivos e infraestructura real.**

No se puede presentar como definitivo un paquete salido del árbol sin commit. El propietario
pidió preparar el conjunto del commit, sin crearlo. No se elude ese límite ni la guarda del
empaquetador. El paquete público local existente `artifacts/algocredito-1.4.7.tar.gz` declara
**schema175**: no usarlo con este Admin, que exige179. Esto describe un archivo local,
**no** el schema real de producción, que continúa desconocido.

## 1. Releases y controles corregidos

| Área | Resultado |
|---|---|
| Público | NO-GO por Zod3 pendiente; build/tests válidos;179; login y operación existentes conservados. Recuperación cerrada sin entrega. No expone rutas Admin. |
| Admin | NO-GO: comparte la dependencia Zod3 pendiente. Proceso/backend/frontend independientes; Admin1/puente179; contraseña+TOTP, reautenticación, CSRF, roles y auditoría conservados. |
| Excepción AlgoBack | La marca interna nace del entrypoint Admin; APP_PROCESS_ROLE solo no exime configuración pública. El servidor público rechaza esa marca. |
| Credenciales | Admin rechaza secretos públicos, credenciales AlgoBack, URLs regulatorias y de migración. Sus roles siguen sin finanzas ni CONNECT cruzado. |
| Correo disabled | Antes emitía tokens y prometía entrega inexistente. Ahora API pública/Admin rechazan emisión/finalización antes de escribir; interfaz recibe disponibilidad del backend. También se cierra SMTP incompleto. Spool prohibido en producción. |
| Instituciones | Antes dependía de fallar al leer un archivo. Consulta de archivos y aprobación devuelven503 explícito antes de lectura/efecto. Sin flag de desbloqueo. Directorio privado inaccesible por systemd. |
| Dependencias corregidas | body-parser2.4.0 y qs6.17.1 en backend; override de Zod4.6.7 en frontend (Angular fija4.6.5). Sin nuevas dependencias ni cambio de versión del producto. Prueba HTTP de gzip inválido:400 y servicio continúa. |
| Permisos de restore | Clientes con identidad del operador para leer respaldos0700/0600; solo servidor temporal como postgres. No se abren directorios privados. |
| Respaldo pareado | Antes podía pasar si faltaba el principal. Ahora exige su archivo/SHA, restaura ambas bases y coteja recibos con intención/actor/huella/operación. Rechaza pares incoherentes aun con SHA válidos. |
| Paquetes | Verificador del par: contenido, revisión limpia común, versión, Node, schemas y checksums. Override dirty limitado a selftest. Scripts178 históricos fuera de paquetes activos. |

No hay migraciones nuevas ni cambios a SQL existente.178,179, Admin1, baselines y checksums
se cotejaron con el snapshot de entrada. Los cambios financieros pendientes de la tarea
anterior de operadora única permanecen byte iguales: este cierre no cambia sus reglas.

## Bloqueo de seguridad reproducido — no forzar actualización mayor

`npm audit --omit=dev`: frontend **0 avisos** después del parche; backend conserva
**1 HIGH**, Zod3.25.76 ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)).
El aviso describe consumo de memoria durante validación de colecciones; no se ejecutó un
ataque de agotamiento sobre servicios. Los límites de cuerpo100kb/32kb existentes no
sustituyen la corrección de la biblioteca. No hay parche3.x publicado en el registro consultado;
la versión corregida indicada es4.6.6, actual4.6.7.

La prueba aislada del código real `products.schemas.ts`, sin modificarlo ni usar una DB,
compara3.25.76 con4.6.7. Al enviar solo nombre y motivo, v3 conserva únicamente esos campos;
v4 materializa `minimumInterestRate=null`, `maximumInterestRate=null`, `lateFeeMode=FLAT`,
`charges=[]`, requisitos vacíos e `isActive=true`. `products.service.ts` fusiona todos los
campos definidos del PATCH con el producto vigente. Una actualización directa podría borrar
cargos/rangos o cambiar mora DAILY a FLAT al renombrar un producto. Es una diferencia real
del contrato financiero, explicada por los [defaults opcionales de Zod4](https://zod.dev/v4/changelog).
No se aplicó esa actualización al backend ni se modificaron sus validadores financieros.

**BLOCKED BY PROTECTED FINANCIAL CORE**, exclusivamente para esta actualización mayor:
[política canónica](../../docs/FINANCIAL_CORE_PROTECTED_BASELINE.md) exige autorización
explícita cuando el cambio afecta contratos financieros. La restricción vigente del propietario
prohíbe alterarlos. Se necesita autorización puntual para corregir esta vulnerabilidad y adaptar
la compatibilidad de validación, manteniendo los términos existentes y recertificando P0,
PostgreSQL completo y regresiones afectadas. No se necesita rediseño financiero ni migración.
No se sustituye esa corrección con un ajuste cosmético ni se suprime el aviso.

Parches compatibles sí aplicados y validados:
[body-parser](https://github.com/advisories/GHSA-27r3-jxmh-p828),
[qs](https://github.com/advisories/GHSA-6pq8-jhm2-2vcw) y Zod4 del frontend.
Evidencia: `artifacts/mvp-release-closure-2026-10-29/mvp-*-audit-*.json`,
`mvp-zod-contract-probe.json` y su reproductor `.mjs`.

## 2. Funciones habilitadas y diferidas

Este es el alcance preparado del código; no se habilitó ningún servicio en producción.

**Habilitadas:** operación pública existente; Admin privado con contraseña+TOTP obligatorio,
login/bloqueo por intentos/expiración/invalidación, permisos y auditoría; consultas de empresas, usuarios,
suscripciones y metadatos institucionales; trials existentes con segregación; suspensión,
desbloqueo, revocación de sesiones y reset MFA con verificación independiente y avisos internos.
Bootstrap CLI y alta por enlace de un uso entregado por canal seguro existente no requieren SMTP.
Rechazo/revocación institucional conservan permisos, reautenticación y guardas jurídicas.
Planes pagados siguen bajo autoridad AlgoBack.

**Deshabilitadas:** recuperación por correo sin entrega configurada, tanto solicitud como
finalización; lectura de documentos privados y aprobación institucional. El frontend no
ofrece esas acciones como funcionales; llamadas directas a API también fallan de forma segura.
No se habilita Ahorro por aprobación ni se cambian requisitos legales/fiscales/financieros.

**Posterior, no bloqueante del MVP cerrado:** WebAuthn/passkeys Admin y SMTP real. No se
implementaron. No usar SMTP simulado en producción. No agregar un mecanismo documental aquí.

## 3. Pruebas y evidencia

| Ejecución | Resultado |
|---|---|
| Backend completo |1122 PASS /0 FAIL /220 SKIP (casos PostgreSQL aparte); build PASS |
| Frontend público verify:full |1534 PASS; tipos, arquitectura y build producción PASS |
| Admin PostgreSQL/RLS/dos bases |19/19; conexiones reales cruzadas denegadas, puente sin finanzas; trials/segregación y bloqueos API |
| Chromium/WebKit Admin |10/10 con spool de prueba y10/10 con correo disabled; este último verifica interfaz sin envío y reset MFA seguro |
| Ensayo de candidato Admin (no productivo) |31/31; instalación, actualización, rollback/repetición, fallos, backup/restore pareado, cookies, CSRF, TOTP y readiness público179 |
| Restore con operador root |PASS Debian13 real: respaldos0700/0600 inaccesibles para postgres, clientes del operador y servidor temporal sin privilegios de root |
| Auditoría de dependencias |Frontend0; backend1 HIGH Zod3, actualización mayor detenida por incompatibilidad reproducida |
| Backup/restore oficial público |PASS; datos, constraints, RLS/políticas, secuencias, ownership/ACL y runtime real |
| Rollback público |PASS en Debian13/Node24; sin DOWN tras migración |
| Debian12.15 y13.7 aislados |15/15 cada uno: nginx-t, nft-c, filtro aplicado/denegaciones, cabeceras falsas, puertos ocultos, systemd-analyze y reversión |
| Contratos de despliegue |PASS |
| Par de releases |Validador probado: positivo y rechazos por revisión, dirty, versión, schemas, Node, checksums y archivo alterado |
| Integridad/versión/secretos |SQL y manifiestos sin cambios, producto1.4.7, diff-check PASS; coincidencias revisadas de ejemplos/fixtures, sin secretos operativos detectados |

La batería financiera completa no se repitió: no se modificaron sus fuentes, SQL ni
semántica respecto a la entrada. Conserva evidencia vigente1402 PASS/0 FAIL/1 SKIP, sin
presentarla como una nueva ejecución. No se relajaron pruebas financieras ni asserts.

Incidencias de validación: el primer empaquetado concurrente tuvo un fallo temporal del test
de temporización worker-loop; la repetición completa pasó sin tocar worker ni aserciones.
El rollback falla con el Bash3.2 de macOS (array vacío bajo nounset); el objetivo Debian13,
Bash5 y Node24 pasó las mismas aserciones. No se presenta una simulación como infraestructura
productiva. IPv6 real, systemd como PID1 y VPN del servidor siguen pendientes de verificación real.

## 4. Paquetes, commit y alcance revisado

El candidato Admin de ensayo está en `artifacts/mvp-release-closure-2026-10-29/packages/`;
release `1.4.7-admin-41144404d564`, `gitDirty=true`, exclusivamente local. Runtime sin
herramientas de desarrollo, checksum externo y SHA256SUMS verificados. No es un paquete productivo y conserva Zod3 pendiente: no desplegarlo.

El empaquetador público debe seguir rechazando este árbol dirty. No se sustituyó el paquete
175 anterior ni se inventó una revisión limpia. El inventario exacto propuesto contiene324 archivos y está en
[mvp-release-commit-files-2026-10-29.txt](mvp-release-commit-files-2026-10-29.txt) y sus huellas,
clasificación/autorización y resultados en
[mvp-production-closure-2026-10-29.json](mvp-production-closure-2026-10-29.json).
El índice Git permanece intacto. Se incluyen los desarrollos previamente autorizados
(onboarding/UX, recursos, operadora176/177, Admin178/179 y despliegue), sin atribuirlos a este cierre.
Se excluyen .env privados, respaldos operativos, logs, node_modules/dist y paquetes de artifacts.

## 5. Pendientes reales y responsables

| Requisito | Responsable |
|---|---|
| Autorizar corrección puntual de Zod3 y compatibilidad de validadores protegidos; luego recertificación financiera | Propietario y desarrollador autorizado |
| Revisar/autorizar el commit del conjunto exacto, sin cambiar1.4.7 | Propietario |
| Crear commit limpio y generar los dos paquetes definitivos desde esa revisión | Propietario/desarrollador autorizado |
| Verificar schema productivo real, ledger/checksums/ruta, roles y ownership | Operador/DBA, bajo autorización posterior |
| Respaldo productivo real y restauración de ensayo de ambas bases cuando existan | Operador/DBA; **PENDIENTE: no se proporcionó respaldo productivo** |
| VPN10.32.200.0/24 u otras redes aprobadas, origen real sin NAT oculto, denegación exterior | Responsable de red/infraestructura |
| Certificado TLS, Nginx/firewall reales IPv4/IPv6, systemd y convivencia con vhost público | Operador del servidor |
| Ventana autorizada, readiness, workers, login/TOTP y accesos finales reales | Propietario y operador |

SMTP y passkeys ya no figuran como requisitos para desplegar este MVP deshabilitado.
No aplicar la red Admin ni publicarla temporalmente por Internet antes de verificar la VPN.

## 6. Procedimiento mínimo personal, después de autorizar

1. Resolver primero el bloqueo Zod3 con autorización específica y sus pruebas; después revisar el inventario, incorporar solo ese conjunto y crear el commit autorizado.
   Confirmar árbol limpio y producto1.4.7. No hay commit automático en este trabajo.
2. Desde esa misma revisión, generar en un directorio nuevo los paquetes público y Admin;
   comprobar SHA-256/firma si existe y ejecutar `verify-release-pair.py` sobre ambos extraídos.
   No reutilizar el archivo público175 existente.
3. Ya en la ventana autorizada: diagnosticar el estado real de producción sin asumir schema;
   validar ruta/checksums/preflight, respaldar y restaurar de ensayo. Si hay contradicción,
   detenerse. No copiar datos de desarrollo a producción.
4. Con escritores detenidos, actualizar principal a179 por el migrador oficial e instalar
   Admin1 separado con sus roles mínimos.178 permanece inmutable y, si corresponde,
   se recorre dentro del mantenimiento sin arrancar el modelo antiguo. Verificar integridad,
   CONNECT/TEMP, readiness público y workers; luego salud/Admin y login con TOTP.
5. Solo tras VPN/TLS/red reales verificados, aplicar acceso privado y comprobar desde dentro
   y fuera de la red autorizada. Mantener correo disabled y aprobación documental bloqueada.
   Guardar respaldo pareado y ejecutar el ensayo de restauración. Rollback de artefactos
   únicamente compatible; tras migrar, nunca DOWN destructivo.

Comandos detallados y recuperación:
[deployment/admin/README.md](../admin/README.md). Para una restauración real, invalidar las
sesiones restauradas después del cotejo y antes de reabrir servicios, según esa guía.
