# Preparación del commit y del par productivo1.4.7 —30/10/2026

El propietario autoriza el commit LOCAL controlado de los desarrollos previamente
aprobados y dos paquetes oficiales desde ese mismo commit limpio. No autoriza producción,
despliegue, push, tags, cambios de versión, reglas económicas/comerciales ni bases persistentes.

## Revisión y alcance

El inventario anterior de396 archivos coincide exactamente con el árbol al iniciar este
cierre: sin archivos nuevos inesperados ni cambios de contenido respecto a la revisión Zod.
Se conserva su clasificación: onboarding/UX, recursos, operadora176/177, Admin178/179/base1,
seguridad MVP, compatibilidad Zod y documentación/instalación/pruebas asociadas.
Las adaptaciones de los validadores AlgoBack son las de compatibilidad Zod ya autorizadas;
no hay cambios de cobros, planes pagados, firmas, autoridad comercial o reglas de Billing.

Cambios exclusivos de este cierre:

- Expectativa del menú alineada con el shell y sus pruebas unitarias aprobadas: CLIENTES Y
  CUENTAS y CRÉDITOS. Se conservan todas las otras aserciones y la prueba de accesos rápidos.
- Launcher de pruebas: Chromium de Playwright ya instalado, en vez de requerir Google Chrome
  del sistema. No cambia ninguna interfaz, permiso, operación o aserción.
- Negativos explícitos schema175 en el verificador del par y en el arnés Admin. No se elimina
  la prueba177 existente; se añade un rechazo separado.
- Guía manual de veinte pasos con rutas/opciones reales, comprobación de ruta soportada,
  respaldo/restore, parada de escritores, provisión, acceso privado y cierre de ventana.
- Contexto compartido, clasificación final de archivos y evidencia de revisión.

No hay eliminaciones, cambios de migraciones, backend funcional, arquitectura ni producto.
Los636 archivos de database cotejados permanecen idénticos.176–179/Admin1 y sus checksums
se verifican. El único binario que se incorpora es el baseline canónico179: restore oficial
PASS, cero datos operativos. No es un respaldo de una base de trabajo. No se incluyen .env
privados, volcados operativos, logs, artifacts, node_modules, dist, cachés ni claves privadas.
El scanner revisó143 coincidencias; todas son fixtures/templates no operativos. Los cambios
nuevos de este cierre solo contienen textos, selección de motor de prueba y negativos SQL de
un clúster desechable. Ninguna credencial real se imprime ni se incorpora.

## Pruebas previas al commit

| Comprobación | Evidencia local |
|---|---|
| Backend test:build +build |1128 PASS/0 FAIL/221 SKIP; raíces PostgreSQL aparte |
| Frontend verify:full +producción |1534 PASS; tipos/arquitectura/build |
| Admin independiente PostgreSQL/API |19/19; RLS, roles, cruces, login/TOTP, CSRF, permisos, trials y bloqueos MVP |
| Admin UI y producción |10/10 Chromium/WebKit y build |
| Menú, acceso, recibos y responsive WebKit |36/36; incluye accesos rápidos anteriormente no alcanzado |
| Mismo grupo Chromium |36/36 |
| PostgreSQL completo |1403 PASS/0 FAIL/1 SKIP; P0-1/P0-2/P0-3/P0-4 y Financial E2E incluidos |
| Backup/restore público oficial |PASS: datos, RLS/ACL, secuencias, ownership y conexión runtime |
| Instalación limpia principal179 |PASS: ledger real, baseline íntegro y cero datos operativos |
| Integridad de migraciones |PASS;176–179/Admin1 idénticas y manifest/checksums correctos |
| Validador del par |4 tests PASS, incluye175 con mismo commit limpio |
| Debian público, instalación/update/rollback |PASS Debian13/Node24.22.1, scripts reales con dobles de servicios, SHA oficial de Node verificado |
| Debian12/13, Nginx/nft/systemd-analyze |15/15 cada uno; no VPN/systemd PID1 productivos |
| Audit omit=dev de fuentes |0 backend y frontend |
| Ensayo Admin previo al commit |32/32 sobre candidato de prueba; se repetirá sobre paquete definitivo limpio |

El primer intento Chromium apuntaba a un Chrome del sistema ausente; no se contó como PASS.
El launcher ahora usa el Chromium oficial disponible y el grupo completo pasó36/36. La
expectativa WebKit antigua se corrige con autorización expresa, manteniendo cobertura.
El único SKIP PostgreSQL es Admin, ejecutado aparte19/19; no se omiten pruebas financieras.
La equivalencia Zod anterior159.629/159.629 conserva validez: los validadores no cambian aquí.
La advertencia de presupuesto SCSS de Suscripción es previa y no se cambia en este cierre.

## Commit y artefactos posteriores

El commit solo se crea después de revisar el conjunto exacto, comprobar ausencia de secretos,
aprobar las pruebas críticas y validar integridad. Se usa una lista explícita, nunca
`git add .`; no se eluden hooks ni se cambia historia. Versión1.4.7 conservada.

El empaquetado se realiza DESPUÉS del commit limpio con `package-release.sh` y
`package-admin.sh`, sin allow-dirty/skip-tests, en dos directorios distintos. Se comparan
bytes de dos construcciones de cada paquete, SHA externos, manifiestos, contenido exhaustivo,
misma revisión limpia, schemas179/Admin1, Node24/PostgreSQL17 y dependencia runtime.
Se ejecutan los verificadores oficiales y el ensayo Admin ampliado, incluidos install,
update, rollback, recuperación, backup/restore pareado y rechazo175.

**Este documento registra la preparación; no inventa el SHA del commit que lo contiene
ni resultados de paquetes aún no creados al escribirlo.** El informe FINAL firmado por
huellas de archivos, con commit, nombres y SHA completos, resultados del par, reproducibilidad
y GO técnico, se genera sin ensuciar Git en:

`artifacts/final-release-1.4.7-2026-10-30/FINAL-REPORT.json`

El conjunto propuesto está en
[final-release-commit-files-1.4.7-2026-10-30.txt](final-release-commit-files-1.4.7-2026-10-30.txt)
y la clasificación/huellas en
[final-release-preparation-1.4.7-2026-10-30.json](final-release-preparation-1.4.7-2026-10-30.json).

## GO y responsabilidades

Código y pruebas locales válidos para el commit controlado. **GO técnico del par solo cuando
el informe FINAL confirme ambos paquetes limpios, íntegros, compatibles, reproducibles,
auditados y probados.** No se confunde esa decisión con producción.

**NO-GO productivo:** el operador/DBA debe verificar schema real, ruta, roles, checksums,
respaldo productivo y restauración real. Infraestructura debe verificar VPN/red/CIDR/origen,
TLS, Nginx/firewall IPv4/IPv6 y servicios reales. El propietario autoriza ventana y despliegue.
No se recibió respaldo productivo ni se ejecutó ningún paso sobre ese servidor.

Se conserva contraseña+TOTP obligatorio, reautenticación, RBAC, auditoría, cookies/CSRF,
dos bases y puente mínimo; correo disabled y recuperaciones bloqueadas, documentos privados
y aprobación institucional bloqueados. WebAuthn, SMTP real y mecanismo documental quedan
fuera. [Secuencia manual exacta](../admin/README.md#4-primer-despliegue-productivo-secuencia-manual).

## Adenda: ensayo de paquete limpio

El primer commit745000ed produjo dos construcciones idénticas de cada paquete. El ensayo
posterior falló en una aserción del arnés: esperaba rechazo dirty usando el paquete real,
que ya era limpio. Ese FAIL está conservado como RED; no se cuenta como PASS ni se cambia
el manifiesto del archivo productivo. La corrección crea una copia temporal marcada dirty,
mantiene ambos rechazos originales y añade aceptación del paquete limpio sin override,
también fuera de selftest. No modifica código de aplicación ni guardas. Se registra la
revisión suplementaria y otro commit local, sin amend/reset; se regeneran ambos paquetes
sobre la revisión final limpia. Resultados y huellas definitivos solo en FINAL-REPORT.json.
