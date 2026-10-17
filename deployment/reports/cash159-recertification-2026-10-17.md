# Cierre de guardas CJ/EG159 — 2026-10-17

**Corrección de identificadores: VALIDADA EN LOCAL. Veredicto de despliegue: NO-GO.**

159 corrige el defecto de las columnas originales encontrado en158. Las pruebas
financieras y del upgrade pasan. Sigue sin ejecutarse la carrera real de dos
actualizadores con flock en Debian; el harness la marca SKIP en este macOS. Según
el criterio solicitado, no se convierte ese SKIP en PASS ni en READY FOR PRODUCTION.
El informe158 conserva su NO-GO histórico y sus artefactos permanecen inmutables.

## Estado, autorización y límites

HEAD `1c27c272b6529b779c5346bbe6f9ea849ed45f65`; backend/frontend1.4.0 sin cambios. Código/schema esperado/
baseline159. Base persistente157 confirmada por lectura solamente; todas las
migraciones, fixtures y escrituras de pruebas se hicieron en bases desechables
loopback. No se contactó producción ni AlgoBack. Sin commit/push/tag/deploy.

Autorización humana: «Sí, corregir con un upgrade posterior», limitada a guardas
para los identificadores originales, preservando asignación inicial y transiciones
financieras. No se cambiaron servicios financieros, importes, saldos, allocations,
asientos, intereses, reversos, cierres, precios ni Billing. Tampoco se editó SQL,
preflight o verify existente hasta158, ni el backup158. Sus hashes de entrada se
compararon al cierre: cero cambios. El árbol previo se conservó; K lista únicamente
los archivos extendidos/añadidos en este turno, no todos los cambios anteriores.

[Manifest de resultados y huellas](cash159-recertification-2026-10-17.json).
Los logs completos críticos están en la carpeta de evidencia contigua; comandos
exactos y logs de desarrollo adicionales, en `/tmp/algocredito-recert159`.

## A–B. R-02 y evidencia anterior

R-02 era una expectativa temporal fija del test de Reporting: la cuota440 del
préstamo sustituto venció el15/octubre y debía aparecer en el panel operativo,
además de1100. El resultado1540 era correcto. Los dos FAIL correspondían al subcaso
y su raíz. La reproducción en HEAD aislado con schema156 y158 demostró la misma
causa antes de CJ/EG. El usuario autorizó corregir solo la prueba, conservando los
servicios y la exclusión de deuda sustituida. Esa corrección previa se conserva;
no se modificó Reporting en este turno. La suite completa159 vuelve a ejecutar
R-02 y pasa. [Evidencia original, causa y RED/GREEN](cash158-recertification-2026-10-17.md#a–b-r-02-causa-raíz-y-prueba-de-preexistencia).

## C. Corrección159 y RED/GREEN

RED158 inicial: runtime no dueño reescribe movimientos y jornadas (dos FAIL).
La prueba ampliada demuestra la sustitución en las cinco tablas originales:
pagos, movimientos, entregas, traspasos y jornadas (cinco FAIL más su raíz).
Cada intento se revierte. Los FAIL de desarrollo de fixtures también se
conservaron en la sesión; no se tomaron como evidencia del defecto del producto.

159 añade:

- Guarda BEFORE INSERT/UPDATE invoker/RLS de las cinco columnas originales.
  Código emitido no se reemplaza ni se pone NULL; el mismo valor es válido.
- xid8 de reserva y de alta de pago/movimiento, xid8 de confirmación de entrega y
  marca de provisional de jornada. Son impuestos/protegidos por la base, no por
  un GUC o timestamp elegido por cliente. Sin defaults ni backfill histórico.
- Primera asignación solo con reserva fresca del mismo tenant/tipo/transacción.
  Preserva el alta de pago/movimiento, confirmación y posterior numeración de
  entrega, despacho de traspaso y provisional→definitivo al activar la jornada.
  Savepoints/reintentos no abren el sello; una jornada no recupera permiso por
  pasar otra vez a PENDING_FUNDING. Reservas anteriores no autorizan backfill.
- Error409 seguro `CASH_OPERATION_CODE_IMMUTABLE` por el catálogo existente.
  No cambian DTOs ni permisos administrativos ni se crea otro motor/ledger.
- Preflight/verify read-only, baseline canónico159 y marcador obligatorio
  `migration-window: maintenance`. El migrador real rechaza159 sin ventana,
  conservando schema158. No fue necesario editar158 para añadir el marcador.

GREEN159:14/14 con runtime separado NOSUPERUSER/NOBYPASSRLS y no dueño. Incluye
campos históricos exactos antes/después de migrar, reserva correcta/incorrecta,
NULL antiguos, asignación inicial, rollback/savepoints, replay, entregas/jornadas
pendientes anteriores, despacho, marca no falsificable/reabrible, RLS de otra
empresa, imposibilidad runtime de desactivar triggers o session_replication_role
y repetición159 con todos los campos/procedencia intactos. La suite completa
PostgreSQL la ejecuta además bajo el owner no privilegiado de fixtures.

No se afirma protección absoluta ante DDL del dueño/superusuario. No se convierte
esta guarda en garantía de unicidad de INSERT arbitrarios fuera del servicio:
la emisión legítima sigue dependiendo del motor transaccional existente y sus
reservas/cerrojos. Los duplicados históricos permanecen intactos.

## D–G. Resultados ejecutados

| Validación | PASS | FAIL | SKIP / NOT RUN |
|---|---:|---:|---|
| PostgreSQL completo159 |1097|0|0|
| Guardas159 runtime no dueño |14|0|0|
| Backend completo |1030|0|201:200 raíces PG ejecutadas aparte,1 Dart ausente|
| Frontend Angular |1357|0|0|
| Tipos/arquitectura/builds backend/frontend |PASS|0|0|
| P0-1 y regresiones financieras de préstamos/pagos/caja/reportes |PASS|0|0 en runner completo|
| P0-2 propio (17 subcasos +raíz) |18|0|0|
| P0-3 propio (14 subcasos +raíz) |15|0|0|
| P0-4 Financial E2E (30 subcasos +raíz) |31|0|0|
| Numeraciones Chromium / WebKit |3 /1|0|0|
| Caja/Usuarios/diálogos/permisos/responsive Chromium / WebKit |3 /1|0|0|
| Billing simulado Chromium / WebKit |51 /51|0|0 tras corregir invocación del fixture|
| Nginx render / real |PASS /2 configuraciones|0|0|
| Baselines140–158→159 |19 rutas|0|Fuera de rutas declaradas: NOT VERIFIED|
| Historias1/2/153/156/157/158→159 |6 rutas|0|Otros histories: NOT VERIFIED|
| Fresh/matriz/equivalencia canónica/repetición/negativos |PASS|0|0|
| Contratos deployment/update-rollback/health/readiness/install/failure paths |PASS|0|1 carrera nativa omitida sin flock|
| Historial157→158 fijado a158 |PASS|0|Los probes opcionales siguen RED en158|
| Integridad de baseline/migraciones, sintaxis y diff |PASS|0|0|
| Producción, recuperación operativa y banco/AlgoBack real |—|—|NOT RUN|

La regresión completa usa el mismo baseline candidato que se publicó localmente
tras validar las rutas; su SHA coincide con el manifest159. No usó la DB
persistente. Las suites cubren desembolsos/cobros CASH, dos cajeros intercalados,
entregas/transferencias, aperturas/cierres, recibos y reimpresión idéntica,
allocations, saldos, accounting, reversos, concurrencia CJ/EG, cambio de formato,
pisos/colisiones históricos, auditoría y RLS. No se relajaron expectativas ni se
cambiaron servicios/cálculos para obtener PASS.

Nginx utilizó la plantilla canónica y el entorno Jinja2 de pruebas ya preparado,
sin dependencias globales nuevas. Dos configuraciones reales verificaron sintaxis,
SPA/API, cabeceras, caché, gzip, redirección y TLS1.2/1.3.

Billing: las primeras44+6 pruebas Chromium pasaron; la invocación terminal omitía
el flag updated requerido y el fixture se detuvo antes del navegador. Se corrigió
solo la invocación, sin cambios de Billing: Chromium terminal1 y WebKit44+6+1 PASS.
Los101 casos PG de Billing también pasan en esos harnesses; no son cargos reales.

Se preserva warning preexistente del budget SCSS de Suscripción (13.67kB frente
al warning12kB); build termina correctamente. No se amplía alcance para corregir
estilos ajenos. Los mensajes de contratos de QEMU son pruebas del contrato del
runner, no ejecución de una VM Debian ni prueba productiva real.

## H. Upgrade159 y admisión

Baseline159 reconstruido desde consolidación/historia, restaurado en PostgreSQL,
sin tenants/usuarios/clientes/préstamos/pagos operativos. Preflight/verify,
repetición, mínimos privilegios/RLS, integridad SHA y huellas semánticas PASS.
Rutas de baselines140–158 con datos sintéticos, runtime no dueño, aislamiento y
no-op posterior ejecutadas antes de publicar la admisión159. Historias1/2 y
153/156/157/158 ejecutadas realmente; no se promueven rutas no probadas.

[Admisión y evidencia159](baseline-compatibility-evidence-v159.json). La política
158 se archivó para hacer reproducible el runner histórico157→158; no se cambia
su destino a159 para ocultar la vulnerabilidad de158. Los candidatos de admisión
se probaron en un directorio privado y su declaración de prueba no se toma como
evidencia productiva. Después se publicaron únicamente resultados ejecutados.

## I. Compatibilidad y rollback

No se certifica rollback solo de código. El escritor previo a158 falla42501 al
usar los contadores retirados, según la prueba conservada del informe158. Tampoco
se da por certificado código158 con schema159: el schema esperado y las
comprobaciones de salud deben concordar. Una guarda adicional compatible con las
asignaciones normales no acredita todo un release anterior.

El backup anterior a migrar es obligatorio, pero el actualizador lo toma antes de
la parada del API; no acredita RPO0. Registrar el snapshot y corte efectivo de
escrituras, controlar trabajos externos y reconciliar la ventana si se restaura.
La recuperación viable es forward-fix compatible recertificado o restaurar BD,
configuración, código y adjuntos coherentes en un destino separado. No se ejecutó
una restauración operativa ni se asegura que recupere escrituras posteriores.

## J–L. Riesgos, archivos y pruebas no ejecutadas

Bloqueante operativo: carrera real de dos actualizadores en Debian con flock
NOT RUN/SKIP en este Mac, sin Docker/Podman/Lima disponibles. No se instala una
herramienta global ni se simula flock para convertirlo en prueba nativa.

También NOT RUN: despliegue/smoke productivo, banco/renovación externa real,
restauración de la DB operativa, fault suite destructiva de VM Debian/systemd/
ClamAV y Dart ausente. Las restauraciones de baselines desechables sí se ejecutaron,
pero no equivalen a una recuperación operativa con RPO documentado.

Árbol de trabajo sucio con trabajos previos preservados; no hay paquete publicado
ni commit identificable de este conjunto. Antes de liberar se necesita un paquete
inmutable revisado con SHA y pruebas del servidor. El defecto DML de códigos ya
no es un riesgo abierto en159 bajo el rol probado. Dueño/superusuario con DDL,
compromiso de identidad del tenant o INSERT arbitrarios están fuera de la garantía
específica de estas guardas, sin implicar un bypass HTTP demostrado.

Archivos extendidos/añadidos en este turno:

- `.gitignore`
- `backend/.env.example`
- `backend/docs/numbering/design.md`
- `backend/src/core/config/environment.ts`
- `backend/src/core/http/database-guard-catalog.ts`
- `backend/test/postgres-cash-identifier-guards.test.ts`
- `database/README.md`
- `database/algocredito_baseline.json`
- `database/algocredito_baseline_compatibility.json`
- `database/algocredito_baseline_fingerprints.json`
- `database/algocredito_baseline_v159.backup`
- `database/algocredito_baseline_v159.backup.sha256`
- `database/algocredito_baseline_v159.backup.version`
- `database/algocredito_preflight_159_cash_operation_identifier_guards.sql`
- `database/algocredito_upgrade_159_cash_operation_identifier_guards.sql`
- `database/algocredito_verify_159_cash_operation_identifier_guards.sql`
- `deployment/reports/baseline-compatibility-evidence-v159.json`
- `deployment/reports/baseline-compatibility-policy-v158.json`
- `deployment/reports/cash159-recertification-2026-10-17-evidence/`
- `deployment/reports/cash159-recertification-2026-10-17.json`
- `deployment/reports/cash159-recertification-2026-10-17.md`
- `deployment/tests/upgrade-157-158-cash-sequences.test.sh`
- `deployment/tests/upgrade-158-159-cash-identifiers.test.sh`
- `deployment/tests/upgrade-numbering-current.test.sh`
- `docs/ARCHITECTURE.md`
- `docs/DECISIONS.md`
- `docs/FINANCIAL_CORE_SCOPE.json`
- `docs/INVARIANTS.md`
- `docs/PROJECT_STATE.md`
- `docs/TESTING.md`

Los SQL159 son nuevos. SQL/preflight/verify anteriores,158backup, frontend, reglas
financieras y package.json no se modificaron en este turno.

## M. Procedimiento de despliegue manual, pendiente de aprobación

1. Cerrar la carrera nativa en una VM Debian desechable con systemd/flock mediante
   los harnesses canónicos. Revalidar el paquete exacto, su SHA/origen y firma si
   existe. No copiar directamente este checkout sucio a producción.
2. Identificar schema/ledger/checksums y ruta admitida de la DB destino; ejecutar
   el preflight de servidor canónico, comprobar espacio, permisos de migrador,
   rol de respaldo completo y artefactos confiables del release anterior.
3. Acordar mantenimiento, bloquear escrituras y controlar colas/writers externos.
   Registrar corte, RPO y backup íntegro; comprobar SHA/legibilidad y capacidad de
   recuperación. Runtime no es cuenta de respaldo. No afirmar RPO0 automático.
4. Usar el flujo recomendado del paquete aprobado:
   `sudo ./update.sh --maintenance-window --backup`.
   No rolling, SQL suelto, modificación de ledger/checksum ni permisos reabiertos
   sobre contadores retirados.159 bloquea el migrador sin ventana.
5. Orden real del actualizador: integridad/preflight servidor/configuración,
   copia inactiva y detección de pendientes, backup y legibilidad, parada del API,
   compatibilidad/ledger/preflight SQL por versión, migración transaccional y
   verify/grants/schema, activación del release y health/Nginx. El preflight SQL
   ocurre después del backup y antes de su SQL; puede bloquear sin aplicar cambios.
   Las comprobaciones funcionales posteriores no se sustituyen por health200.
6. Confirmar159, configuración esperada, runtime mínimo/RLS y release activo.
   Verificar Caja/Usuarios/Numeraciones, previews sin consumo, controles de permisos
   y reimpresión histórica. Cualquier operación de dinero real requiere la
   autorización/datos de prueba que disponga el propietario. Reabrir solo tras
   revisión del resumen y validación funcional. No fue ejecutado aquí.

## N. Recuperación ante fallos

- Antes de avanzar schema/activar, si se demuestra estado anterior intacto, el
  cleanup existente puede reiniciar el anterior; revisar logs, schema y salud.
- Con schema avanzado/desconocido, mantener mantenimiento/API detenido. El cleanup
  probado no reactiva a ciegas el código antiguo. Conservar logs y un respaldo
  completo del estado fallido para no perder operaciones posteriores.
- Preferir forward-fix compatible y recertificado, con nuevo upgrade si hace falta,
  nunca editar159 listo ni otras migraciones publicadas.
- Último recurso con decisión explícita del propietario/DBA: validar respaldo,
  hashes, claves/configuración y adjuntos; restaurar en una DB separada usando el
  flujo existente `restore.sh --into-env /ruta/protegida/restore-target.env
  /ruta/respaldo/postgresql.dump`. Revisar destino y confirmación operativa.
  Validar schema, ownership/grants, RLS, historia y regresiones antes de conectar
  runtime/código/configuración compatibles. No restaurar automáticamente sobre la
  DB fallida ni editar EXPECTED_SCHEMA_VERSION para fingir compatibilidad.
- Reconciliar operaciones/eventos entre snapshot y corte; no repetir cargos ni
  operaciones a ciegas. Si no hay respaldo íntegro, espacio, claves o RPO aceptado,
  permanecer en mantenimiento y escalar. No se ejecutó restauración real aquí.

## O. Veredicto

**Guardas159: PASS local; PostgreSQL/Financial E2E: PASS; producción: NO-GO.**
El cierre159 resuelve la reescritura histórica encontrada en158. Para recomendar
GO de despliegue falta la carrera nativa del actualizador en Debian y el paquete
exacto revisado; no se certifica producción por haber pasado las suites locales.
La decisión de publicar sigue en manos del propietario.
