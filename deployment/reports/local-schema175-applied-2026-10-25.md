# Upgrade local173 →175 — 2026-10-25

**GO técnico local del upgrade.** Readiness HTTP200, schema aplicado/esperado175/175.
Backend normal y workers reanudados. No es certificación ni despliegue productivo.

## Autorización y estado real

Autorización expresa del propietario para PostgreSQL local persistente, sin
respaldo/restauración: riesgo de datos locales aceptado. No se creó un backup ni
se presenta el ejercicio desechable anterior como respaldo de esta actualización.

Base algocredito, localhost ::1:5432, PostgreSQL17.11; usuario algocredito,
NODE_ENV development. Confirmación inicial BEGIN READ ONLY; schema173 y únicas
pendientes174/175. La versión **ya era1.4.7 en la primera inspección**, frente al
1.4.6 del contexto histórico; no se cambió. HEAD observado `6e6f0631cd81b471ac7809ac8a8121ab6ca27255`.
Sin commit/push/tag/deploy; trabajo previo preservado.

## Integridad y migrador

SQL, preflight/verify, baseline175, SHA, catálogo y fingerprints coincidieron con
la certificación3D. Todos los checksums ya registrados coincidieron con sus archivos.
Guarda oficial: Compatibility PASS history173(applied173)→175.

Se utilizó **database/migrate-local.sh**, migrador local oficial, con la conexión
existente de backend/.env leída en memoria. No se usó el wrapper Debian que exige
systemd y reconcilia privilegios/roles productivos. Única corrección de herramienta:
ROOT se calculaba dos niveles por encima de database/, apuntando al layout anterior;
ahora se resuelve al padre inmediato. No cambia el bucle, los SQL ni el registro
de checksum. RED de ruta con URL inerte; GREEN --check READ ONLY y11 contratos.

API/workers detenidos durante el upgrade; sin otro proceso API del checkout.
Solo había pgAdmin, sin locks observados; no se terminaron sesiones ajenas.
Punto de control antes de aplicar: filas, roles, propietarios, ACL y .env intactos.
Ventana de mantenimiento de174/175 respetada con escritores conocidos detenidos,
lock_timeout10s y statement_timeout120s; no se fingió systemd ni se forzó el esquema.

Preflight174 oficial PASS en READ ONLY, global y en80 contextos tenant. El migrador
repitió el preflight174, aplicó174, verificó174, ejecutó preflight175, aplicó175 y
verificó175, en ese orden. Finalizó **exit0, Base al día; huecos0**. El propio
migrador registró las huellas después de cada verify; ninguna edición manual del
ledger. Verificaciones oficiales174/175 y preflight175 adicionales, en READ ONLY,
global y80 tenants: PASS. --check final: **0 pendientes**.

| Migración | Preflight | Upgrade | Verify | Checksum registrado/archivo |
| --- | --- | --- | --- | --- |
|174|PASS|PASS|PASS|`c93cff4221177022475d1a37938f7be5d46b4a5ee5e7afd0e31e63b48c51e653`|
|175|PASS|PASS|PASS|`cf01be8194d9be54daa5d3a32996e8535cbfcc037065754fbd479070782b15ce`|

## Datos, RLS y permisos

Huella por fila/conteos en las269 tablas anteriores (sin schema_migrations),
por tenant y globales: **idénticas después del upgrade**. Ledger hasta173,
roles, propietarios, permisos anteriores y .env también idénticos.
Las dos tablas nuevas de declaraciones/documentos tienen RLS/FORCE RLS, InitPlan
y guardas canónicas; **0 declaraciones y0 documentos**. No se fabricaron permisos
legales, cuentas ni operaciones. Después del arranque se contrastaron
11285 huellas financieras: **sin cambios**.

47 préstamos,136 cuotas,26 pagos,42 allocations,37 asientos y82 líneas preservados.
0 cuentas, movimientos, holds, depósitos, retiros, transferencias, mandatos,
ejecuciones automáticas y configuraciones/devengos/acreditaciones de ahorro.
No se ejecutaron operaciones monetarias sintéticas ni operaciones programadas.

**Límite conservado:** runtime local continúa siendo propietario como antes,
sin SUPERUSER/BYPASSRLS y con FORCE RLS activo; no equivale a segregación productiva
ni se afirma resistencia a su capacidad de DDL. No se cambiaron roles/propietarios,
credenciales ni conexiones. El despliegue productivo mantiene ese requisito separado.

## Arranque y workers

Único trabajo previo: ALGOBACK_PROVISIONING FAILED, no reclamable automáticamente;
no jobs contables PENDING/RUNNING, ni asignaciones programadas de cartera. Outbox
previo274 PROCESSED. Con0 mandatos/configuraciones de intereses no había dinero
programado que disparar. Se comprobó la configuración local y se compiló el backend.

Se inició el servidor normal compilado con la misma .env/conexión, en127.0.0.1:3000
(PID44379; sesión2370 al iniciar). Sin watcher. Única opción temporal de proceso:
OPERATIONAL_SNAPSHOT_PATH en el directorio privado de evidencia; no se editó .env.
Readiness: **HTTP200, versión1.4.7,175/175; database/schema/scanner ok**.
Guardas de workers, consultadas READ ONLY: autodebit READY, alerts READY,
interest READY. Los cuatro bucles relevantes completaron ciclos sin errores ni
incidencias: alert-monitor, account-operations-expiry, account-autodebit y
account-interest. Idle entre ciclos significa espera normal, no worker detenido.
Señal independiente cubrió80/80 empresas:0 atrasos/débitos/fallos de conciliación.

Cambios operativos normales después del arranque: limpieza DPoP y snapshots de
aging/tasa de cartera. No cambiaron préstamos, cuotas, pagos, importes, asientos,
saldos, mandatos ni datos de cuentas. No se modificó Billing/AlgoBack ni Financial
Core. No producción. No se cambió versión.

## Evidencia y límites

Evidencia privada0700: `/tmp/algocredito-local175-20261025`: before/preapply/after/final.json (conteos/huellas,
sin dump de datos), integrity.json, migrate.log, preflight/verify-readonly.log,
verification.json, post-start-verification.json, readiness.json, workers.json,
worker-schema-states.json y compilación/11 contratos. No contiene copia de .env.
No se repitieron las1379 pruebas financieras: pertenecen a la certificación3D;
esta tarea ejecutó controles de migración/consistencia/arranque y11 contratos.

**Pendientes del upgrade: ninguno.** Permanece la separación productiva de roles,
la activación del monitoreo en el host y los requisitos institucionales/fiscales,
fuera de esta autorización local. No se activa producción por este resultado.
