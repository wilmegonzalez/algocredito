# PostgreSQL local176→177 — aplicado y verificado

Fecha local:29/10/2026 (America/Santo_Domingo). Autorización expresa del propietario
para actualizar exclusivamente PostgreSQL local persistente, con respaldo y
backend/workers detenidos. No reasignar entidades ni obligaciones para superar
un preflight. No producción/Billing/AlgoBack, reglas financieras, roles, .env,
versión de producto, commit/push/tag/deploy.

## Resultado

**GO técnico local del upgrade.** Aplicado/esperado177/177; cero pendientes y
cero huecos. Se ejecutó únicamente177 con `database/migrate-local.sh` oficial;
no SQL de migración a mano ni sellado manual. Verify oficial global y81 contextos
PASS. Checksum177 registrado y contrastado:
`ed29420d4226308944f724a09f486ace25234aff5c8c3c68baeb70d632951b9c`.
Los176 checksums existentes al terminar (175 anteriores más177) coinciden con sus
archivos. La entrada inicial1 ya carecía de checksum; no se inventó ni cambió.
El ledger anterior completo permanece igual. Producto1.4.7 conservado.

Destino verificado: algocredito, ::1:5432, PostgreSQL17.11, rol habitualalgocredito,
NOSUPERUSER/NOBYPASSRLS,81 empresas. La fuente exige177. No se crearon/cambiaron
roles, propietarios, conexiones ni .env. El ownership local previo se conserva;
no equivale a una separación productiva de roles.

## Mantenimiento y preflight

Al comenzar no había proceso backend/workers ni listener3000; permanecieron
detenidos durante respaldo, ensayo y migración. Otra sesión pgAdmin de otro rol
estaba conectada; sus detalles de actividad no son visibles al rol habitual, pero
no mantenía bloqueos de escritura. No se terminaron sesiones ajenas arbitrariamente.
Huellas de todos los datos y metadata comprobadas otra vez inmediatamente antes
del upgrade: idénticas al respaldo.

Preflight177 oficial READ ONLY global y81 contextos PASS, repetido antes de aplicar.
No contradicciones jurídicas ni reasignación para superar controles. La cobertura
RLS se comprobó con políticas y FK validadas de tenant_id hacia organizations.
175 checksums anteriores PASS. Un trabajo ALGOBACK_PROVISIONING FAILED no es
reclamable; cero trabajos externos PENDING/RUNNING. No se accionó su reintento.

## Respaldo de seguridad y restauración

[Respaldo e instrucciones](</Users/wilmegonzalez/Library/Application Support/AlgoCredito/local-upgrades/2026-10-29-176-177/RESTORE.md>).
Directorio0700 y datos0600, fuera del repositorio. Un único snapshot exportado
para esquema, datos globales y81 porciones RLS; operational_alerts nulas se
volcaron una sola vez.274 tablas/250 con RLS,22.938 filas,20.275 huellas y
secuencias originales. Incluye almacenamiento privado, SHA256SUMS y metadata.
Sin BYPASSRLS, GRANT, cambio de ownership ni desactivar RLS del origen.

Restauración real en PostgreSQL desechable loopback PASS:20.275 huellas idénticas,
22.938 filas y1.050 FK comprobadas, cero violaciones. Ensayo de177 con migrador
local oficial y datos históricos idénticos PASS. Clústeres temporales detenidos
y eliminados; no se restauró sobre la base persistente.

El observador inicial se corrigió antes de aceptar el respaldo: el administrador
de la copia omite RLS y necesitaba filtro tenant explícito; la comparación es
por clave tabla/tenant, independiente del orden de UNION ALL. También se decodifica
el catálogo de nombres como text[]. Esos errores del comprobador no modificaron
el origen ni constituyeron contradicciones jurídicas; no se relajaron conteos ni
hashes y la prueba completa posterior pasó. Evidencia privada conservada.

## Integridad posterior y operación

Inmediatamente después del upgrade: las20.275 huellas de todas las tablas previas
son idénticas (se excluyen solo las dos columnas nuevas nulas y se conserva el
ledger previo<=176). Cero cambios de datos financieros históricos o secuencias.
Roles, ACL, RLS/FORCE RLS de tablas previas y SHA de .env idénticos.
Se añadieron22 registros de operadora HISTORICAL/DIRECT coincidentes con la
identidad original; cero sustituciones o traslados de obligaciones/fondos.

Backend iniciado en su modo habitual `npm run dev`,127.0.0.1:3000, conexión existente.
Señal operativa privada activada solo en el entorno del proceso, sin editar .env.
Readiness HTTP200, statusready, schema177/esperado177; database/schema/scannerok.
Los cuatro workers alert-monitor, account-operations-expiry, account-autodebit y
account-interest completaron ciclos: cero failures/issues y última pasada exitosa.
Reposo entre ciclos no equivale a fallo. La muestra del observador de conciliación
cubre40/81 empresas en ese instante; no se presenta como certificación productiva.

Tras arrancar:13.536 huellas financieras/comerciales idénticas
(4069 filas), incluidas tablas de Billing/AlgoBack y trabajos;
secuencias, roles/ACL/ledger previo y .env conservados. No operaciones monetarias
sintéticas ni activación ficticia de institución/ahorro. Los workers normales
conservan sus funciones; el upgrade no altera reglas financieras.

Evidencia privada: migration-result.json, backup.json, restore-check.json,
final-check.json, before/preapply/after/post-start fingerprints, metadata,
migration177.log, pending-after.log, readiness-final.json, workers-final.json y
backend.log dentro del directorio de respaldo. No se repitió toda la batería
financiera sobre la base persistente; se verificaron migración e integridad reales.
