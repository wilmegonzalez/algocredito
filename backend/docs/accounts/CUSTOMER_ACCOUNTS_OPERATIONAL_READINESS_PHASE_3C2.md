# Fase 3C.2 — seguridad, supervisión y recuperación

Fecha: 2026-10-24. Documento propietario de esta fase; pruebas ejecutadas y huellas en
`deployment/reports/accounts-phase3c2-2026-10-24.json`. No sustituye los contratos
financieros ni la evidencia histórica de 3C/3C.1.

## Alcance y estado real

Producto 1.4.6, HEAD `5534d4ba49cb1a3896fcb249ef1ad34c9fbb9617`, fuente/baseline173.
El readiness persistente200/173 fue observado al inicio; su watcher local se detuvo
antes de editar el arranque, para no reiniciar workers contra datos persistentes.
**Ese backend local queda pausado.** Los readiness200 posteriores corresponden
exclusivamente a bases sintéticas desechables. No se modificaron `.env`, conexiones,
roles, propietarios, schema ni datos de PostgreSQL persistente. Producción no fue
consultada ni modificada; su schema/estado no se infieren del desarrollo.

| Área | Implementado y probado localmente | Preparado, no aplicado |
|---|---|---|
| Roles | Transferencia explícita acotada a una base; ACL canónicos; runtime sin propiedad ni elevación; respaldo separado | Identidades/configuración reales del despliegue requieren autorización posterior |
| Supervisión | Archivo privado agregado, sonda independiente, caída real de API y workers ausentes con HTTP sano | Unidades/timer y gate integrados; activación nativa Debian no ejecutada en macOS |
| Recuperación | Backup/restore oficiales con dinero sintético y reanudación idempotente | Aplicar runbook a datos reales solo durante incidente/ensayo autorizado |
| Capacidad | Se conserva admisión opcional apagada; presupuesto por flota | Ajustes del servidor real y carga inicial gradual |
| Regulación | Restricciones y separación del importador conservadas | Expediente/emisión independiente y confianza productiva: fase3D, sin autoautorización OWNER |

GO local corresponde a preparación y ensayos de esta fase. No es autorización de
despliegue ni certificación de50,000 solicitudes. La producción continúa NO-GO hasta
completar los controles concretos del host y de la institución descritos abajo.

## 1. Seguridad PostgreSQL

El baseline inicial registrado permite a `algocredito` ser dueño de objetos. No se
corrige sobre esa base en esta tarea. FORCE RLS no impide al propietario cambiar una
política/trigger ni sustituye la separación de identidades.

Se reutilizan identidades del instalador, sin crear roles arbitrarios:

- Migrador/propietario: dueño de objetos y base; sin SUPERUSER/BYPASSRLS/CREATEROLE;
  credencial administrativa fuera del API. DDL solo durante mantenimiento.
- Runtime: LOGIN no dueño, sin SUPERUSER/BYPASSRLS/CREATEDB/CREATEROLE, sin membresía
  directa/indirecta del propietario ni de roles administrativos predefinidos `pg_*`.
- Respaldo: identidad independiente con BYPASSRLS deliberado para leer TODAS las
  empresas, sin SUPERUSER/CREATEDB/CREATEROLE, membresías, ownership, DML de negocio
  ni EXECUTE de rutinas de aplicación. Su credencial nunca se entrega al API.
- Importador regulatorio: conexión separada max2, grants específicos existentes;
  no runtime ni migrador ni miembro elevado. No se emiten firmas ni autorizaciones.
- Ejecutores de débitos/intereses: actores técnicos existentes, sin sesión humana;
  servicios existentes siguen validando schema, suscripción, autorización y producto.

`deployment/scripts/database-role-separation.sh --plan` inspecciona, no transfiere.
`--apply` exige archivo privado propiedad del operador, mantenimiento confirmado,
confirmación exacta de base, dump legible con SHA-256 y **ninguna otra sesión** en
esa base. Hay que haber probado previamente su recuperación completa. El script no
cambia atributos, contraseñas, membresías ni conexiones. Transfiere únicamente
objetos de `public`/base que pertenecían al runtime, excluye extensiones y ejecuta
ACL canónicos y comprobaciones dentro de una transacción. Un objeto no soportado,
rol inválido o privilegio residual de respaldo aborta el proceso. No usa
`REASSIGN OWNED`, no actualiza tablas financieras ni ledger de migraciones.

El archivo administrativo0600 contiene estos nombres explícitos, con valores de
la instalación ya aprovisionada (no copiar credenciales al chat ni a Git):

```text
ADMIN_DATABASE_URL=...
OWNER_ROLE=...
APP_DB_ROLE=...
BACKUP_DB_ROLE=...
APP_DB_REGULATORY_ROLE=...
```

Procedimiento futuro, exclusivamente con autorización para la base objetivo:

```bash
ROLE_SEPARATION_ENV_FILE=/ruta/privada/roles.env database-role-separation.sh --plan
# Detener TODOS los escritores/instancias/jobs, impedir nuevas conexiones externas.
# Confirmar backup completo, roles y restauración de prueba antes de aplicar.
ROLE_SEPARATION_ENV_FILE=/ruta/privada/roles.env \
ROLE_SEPARATION_MAINTENANCE=CONFIRMED \
ROLE_SEPARATION_CONFIRMED_DATABASE=nombre_exacto \
ROLE_SEPARATION_BACKUP=/ruta/backup_completo.dump \
database-role-separation.sh --apply
```

El bloqueo de otras sesiones es una comprobación, no un sustituto del aislamiento
de escritores: la ventana de mantenimiento debe impedir que aparezcan nuevas
sesiones entre esa comprobación y el cambio. No se modifica automáticamente la
conexión del backend. Verificar primero con sus credenciales separadas y solicitar
la autorización para cambiar el archivo protegido correspondiente.

ACL canónicos, compartidos por instalación/migración/restauración:
`deployment/scripts/lib/runtime-privileges.sql`. Se retira EXECUTE de PUBLIC en
rutinas de aplicación actuales y por defecto; se mantienen grants explícitos y
revocaciones financieras/regulatorias anteriores. Esto impide que una identidad
solo de respaldo herede funciones con efectos. Runtime conserva USAGE/SELECT de
secuencias, sin UPDATE/setval; se retira TEMPORARY público y del runtime. No se
cambian cuerpos SQL financieros ni migraciones publicadas.

Ensayos: legado dueño reproduce exceso de capacidades (RED); transferencia y
repetición GREEN; sesión concurrente bloquea la transferencia; runtime real rechaza
DDL/asumir propietario/setval, no ve datos sin contexto, aísla tenant y clientes de
sucursales distintas. El catálogo de sucursales sigue visible dentro de la empresa
según contrato: no se confundió con documentos sujetos al alcance de sucursal.
Auditoría no se edita. Se validan search_path fijos de SECURITY DEFINER y sus ACL;
recuperación/servicios reales se ejecutan como runtime no propietario.

Límite: no existe garantía contra el superusuario, migrador o robo de sus secretos.
El backend confiable establece el contexto tenant/sucursal de cada transacción;
RLS no autentica por sí mismo al usuario HTTP ni convierte una credencial compartida
del API en una identidad individual por empresa. No se expone SQL al navegador.

Referencias primarias: [RLS PostgreSQL17](https://www.postgresql.org/docs/17/ddl-rowsecurity.html),
[privilegios PostgreSQL17](https://www.postgresql.org/docs/17/sql-grant.html).

## 2. Supervisión independiente

`OPERATIONAL_SNAPSHOT_PATH` es opcional, apagado si no se configura localmente.
La plantilla oficial lo define en el almacenamiento privado de la instalación.
El productor `backend/src/operations/accounts-operational-snapshot.ts` utiliza:

- Señal cada60s, creación exclusiva de temporal aleatorio0600 y reemplazo atómico.
- Elimina la señal del proceso/restauración anterior antes de certificar uno nuevo.
- Salud de los cuatro bucles reales: vencimientos, débitos, intereses y alertas.
- Observaciones exclusivamente READ ONLY/REPEATABLE READ, con tenant/sucursal
  internos; reutiliza el reconciliador canónico y no repara ni ejecuta dinero.
- Hasta20 empresas por pasada, sin solapamiento. La cobertura completa se informa;
  jamás se interpreta una muestra incompleta o fallida como conciliación completa.
- Archivo sin IDs, nombres, importes, documentos, consultas SQL ni credenciales.
  Solo estados/códigos/timestamps/contadores agregados. No hay endpoint público nuevo.

La sonda canónica vive en `deployment/scripts/lib/accounts-readiness-probe.py`;
`deployment/tools/accounts-readiness-probe.py` conserva la entrada de desarrollo.
No usa JWT, DPoP ni conexión a PostgreSQL. Lee señal privada regular, rechaza symlinks,
permisos públicos/escritura de grupo y contenido mayor64KiB. No sigue redirecciones;
HTTP solo loopback, HTTPS remoto sin credenciales en URL.

Distingue API no disponible/schema-readiness incorrectos, señal ausente/inválida o
mayor180s, worker ausente o atrasado, tres fallos/incidencias técnicas repetidas,
cola/pool ocupados en tres señales DISTINTAS (leer la misma tres veces no cuenta),
cobros programados atrasados dentro de la ventana vigente, backlog de intereses,
alertas técnicas y diferencias del reconciliador. Incidencias de negocio no se
confunden con errores técnicos atendidos. Los avisos contienen códigos permitidos,
nunca contenido del error ni cifras financieras.

Umbrales iniciales observables, no SLO aprobados: worker sin éxito después de
3 intervalos+120s; débito programado atrasado15min; cobertura contable al menos cada
`max(15min, ceil(empresas/20)*60s+180s)`. A500 empresas el barrido cuesta25min más margen:
no se promete conciliación instantánea. Un bloqueo o colector demasiado lento vuelve
la señal no saludable. Ajustar el costo/frecuencia del barrido al host real, sin
retirar conciliación ni presentar cobertura parcial como total.

`app-supervision.service.j2` y `.timer.j2`: oneshot de root, código instalado propiedad
de root, estado0700/0600, sandbox de systemd, límite20s, cada60s. No depende del
ciclo de vida del API (`Requires/PartOf/BindsTo` ausentes). Funciona con API detenido.
Ansible instala/habilita el timer; el gate oficial exige timer activo más señal sana,
no solo HTTP. Ejecutar después del primer ciclo completo/cobertura; una señal aún
incompleta impide declarar salud. [Contrato de timers](https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html).

Prueba real: subprocess API detenido y sonda ejecutada después devuelve DOWN; API
normal restaurado responde200/173 y sus cuatro workers/señales pasan; tras detenerlo,
el monitor vuelve a ejecutarse y registra API_UNAVAILABLE. Las unidades se renderizan
con Jinja existente; no se fingió systemd nativo en macOS.

Entrega de avisos: journal y unidad fallida de `*-supervision` son el mecanismo
local implementado. Vincular ese origen al receptor operativo existente y comprobar
recepción durante la activación autorizada. No se enviaron mensajes, no se configuró
correo/SMS ni servicios de pago. Este timer no detecta por sí mismo la pérdida del
host completo: una sonda HTTPS desde otra máquina, sin token, cubre esa contingencia.

## 3. Recuperación financiera integral

`deployment/tests/accounts-recovery-local.test.sh` crea DOS clústeres PostgreSQL17
loopback y roles separados; no carga `.env` ni usa la base persistente. Reutiliza
los fixtures canónicos de apertura, identidad, autorizaciones sintéticas firmadas,
Caja/denominaciones, préstamos y servicios transaccionales. No hay ledger paralelo.
La opción de diferir intereses solo afecta al fixture desechable; los callers
existentes conservan su ejecución y todas sus aserciones.

Antes de respaldar: tres empresas, clientes/cuentas/préstamos, depósitos reales,
retiro EG, transferencia, pago desde cuenta/REC, CJ/MOV, contabilidad/subledger,
intereses ya acreditados en otras empresas; una cuenta con intereses pendientes y
un mandato con ejecución SCHEDULED que todavía NO cobró. Planificación del runner
con batchSize0 registra pendiente sin inventar pagos. Conciliación canónica por
empresa, sin diferencias ni hechos huérfanos.

Se ejecutan **backup.sh completo y restore.sh --into-env oficiales**, usando la
identidad de respaldo BYPASSRLS solo lectura y un propietario/migrador separado en
el segundo clúster. Se verifican SHA-256 del dump y archivo privado. pg_dump no
incluye roles globales: el harness los crea expresamente en el destino ANTES de
restaurar; el instalador/runbook debe reproducir sus atributos y ACL, no suponerlos.
`--no-owner --no-privileges` seguido de ACL canónicos mantiene al runtime sin dueño.

Se compara cada fila de las270 tablas públicas, con fingerprintSHA-256 por tabla,
y cada last_value/is_called de todas las secuencias. El consentimiento sintético del
archivo privado se extrae en carpeta vacía y se compara byte por byte. MOV/REC/CJ/EG,
asientos, autorizaciones, mandatos y comprobantes SQL quedan incluidos en la
comparación, no solo saldos agregados.

Después: conciliación independiente; replay del depósito prebackup con la misma
clave no duplica hechos; el worker cobra el débito pendiente exactamente una vez;
el worker de intereses acredita dos períodos pendientes. Segunda pasada:0 cobros,
0 devengos/acreditaciones adicionales, fingerprint financiero idéntico y nueva
conciliación. Se ejecuta verify173; API normal con runtime separado y workers inicia
y produce señales sanas. Ambos clústeres/procesos se eliminan al terminar.

El backup anterior de prueba de estructura `backup-restore-runtime.test.sh` conserva
su función de validar el sello oficial `restoreTestedAt`; este nuevo ensayo monetario
no fabrica ese sello ni lo confunde con una restauración productiva.

## 4. Despliegue posterior: camino breve y controles indispensables

No exige staging complejo ni50,000 solicitudes. No omite seguridad/recuperación.

1. Autorizar release y destino. Revisar working tree, procedencia, paquete completo,
   dependencias, manifiesto y SHA-256; si está firmado verificar firma. No publicar
   un paquete de esta copia sucia como si procediera de HEAD limpio.
2. Medir recursos reales/presupuesto de conexiones; conservar admisión false.
   Preparar identidades independientes con el instalador existente y probar conexión.
3. Mantenimiento: aislar todos los escritores/API/workers/instancias; respaldo
   completo DB+archivos y sus checksums, copia fuera del host y restauración probada.
   Guardar configuración, confianza regulatoria pública e identidades técnicas por
   separado y protegidas; no enviar claves privadas al runtime ni asumir que vienen
   dentro del dump.
4. Inspeccionar/aplicar separación solo con autorización específica si el runtime
   todavía es dueño; cambiar su conexión únicamente después de validar el destino.
5. Usar el actualizador/migrador oficial: preflight, compatibilidad, checksum/ledger,
   migraciones pendientes, verify. No hay nueva migración3C.2 ni descenso de schema.
   Esta fase no ejecutó migraciones persistentes.
6. Activar release coherente y API; esperar primer ciclo/cobertura de observación.
   Verificar readiness200 con esperado/aplicado iguales, timer enabled/active,
   workers sin fallos, Nginx, conectividad y permisos mínimos. Ejecutar
   `production-readiness.sh`; sus controles existentes de backup, ledger, HTTPS,
   ClamAV/servicios siguen vigentes. El gate añade supervisión real de workers.
7. Comprobar lectura autorizada de empresa/sucursal, UI y documentos existentes,
   conciliación y ausencia de cobros inesperados. No realizar pagos sintéticos sobre
   datos reales. Durante ventana autorizada, detener API y verificar aviso del
   supervisor/receptor; reiniciar y comprobar recuperación.
8. Registrar responsable, resultados y fin de mantenimiento. Volver a abrir tráfico
   gradualmente y observar latencias/rechazos/colas. Fallo crítico: mantener cerrado,
   conservar evidencia, no forzar schema, privilegios ni health.

## 5. Recuperación durante un incidente

1. Detener entrada/escritores y todos los workers, también réplicas y ejecutores
   manuales. Conservar logs, claves idempotentes, versión/schema y resultados de
   COMMIT conocidos. Un timeout no demuestra que una operación no se ejecutó.
2. Elegir **forward-fix** compatible si permite conservar commits legítimos. No
   ejecutar SQL financiero inverso ni reabrir períodos automáticamente.
3. Si requiere restauración, acordar RPO/pérdida de commits posteriores y reconciliar
   contra evidencia externa de efectivo/banco/documentos. Una copia anterior puede
   perder operaciones válidas; no restaurar mientras siguen entrando fondos.
4. Preparar destino aislado con PostgreSQL compatible, propietario/runtime/respaldo/
   importador ya creados y sin membresías indebidas. Verificar dump+archivos y origen.
   Usar `restore.sh --into-env` con confirmación explícita. Recuperar archivos del
   MISMO checkpoint en carpeta vacía; verificar huellas y permisos antes de activarlos.
5. Reponer ACL canónicos y configuración separada. Verificar schema/checksums,
   RLS/FORCE RLS, funciones/paths y ausencia de ownership runtime; conciliar ledger,
   subledger, Caja, préstamos, comprobantes y numeraciones. No renumerar historia.
6. Arrancar API/workers de forma controlada. Revisar pendientes, autorizaciones
   vigentes y ventana de cobro. Reanudar con las mismas identidades/keys; no crear
   mandatos sustitutos ni nuevas órdenes para “asegurar” un cobro. Intenciones
   PAYMENT_INTENT_STALE siguen requiriendo confirmación conforme al contrato.
7. Repetir lectura/conciliación, comprobar un único efecto de cada pendiente y
   supervisión independiente antes de abrir tráfico. Registrar recuperación y RPO.

Rollback solo de código no resuelve schema/datos incompatibles ni deshace dinero
entregado. Conservar código+schema+archivos/configuración coherentes. En3C.2 no hay
nuevo SQL, pero el historial previo y los commits monetarios siguen determinando
si una versión anterior puede operar. No se ensayó ni recomienda restaurar datos
reales o retroceder solo el binario para corregir un hecho financiero.

## 6. Capacidad: activación gradual

Pool y workers actuales comparten el pool principal por proceso; el importador
regulatorio tiene otro max2. Presupuesto candidato por flota:
`instancias × (DB_POOL_MAX + 2) + administración + respaldo + otros procesos`, menor
que las conexiones utilizables del servidor, dejando reserva de emergencia. No
sumar un pool ficticio por cada worker ni aumentar max_connections por usuarios.

Conservar pool10–20 solo como punto de partida condicionado a recursos/consultas y
al presupuesto real; no es capacidad certificada. DB_ADMISSION_ENABLED=false sigue
siendo default probado. Si posteriormente se activa: maxActive≤poolMax, límites por
empresa, cola acotada y espera breve. Medir primero lecturas y escrituras por separado,
p95/p99 de éxitos, rechazos503 por causa, tiempos SQL/pool, CPU/RAM, conexiones y
esperas. Aumentar UN límite por vez con observación; revertir configuración si el
throughput útil no mejora. Nunca retirar locks/RLS/intenciones para acelerar.

No se extrapola MacBookAirM2 a producción. Los límites son por instancia; el rate
limiting sigue siendo local al proceso, no se certificó una flota horizontal ni
PgBouncer. Aceptar una rampa inicial del host no implica aceptar el SLO de50,000.

## 7. Validaciones y límites

| Validación ejecutada | PASS | FAIL | SKIP |
|---|---:|---:|---:|
| PostgreSQL completo, incluidos P0/Financial E2E | 1361 | 0 | 0 |
| Backend completo sin DB | 1099 | 0 | 215 |
| Arquitectura | 5 | 0 | 0 |
| Archivo privado/atómico y reinicio | 4 | 0 | 0 |
| Sonda y caída independiente | 9 | 0 | 0 |
| Render supervisión y configuración admisión | 6 | 0 | 0 |

PASS adicional: build/typecheck, separación de roles, runtime/RLS/paths, recuperación
monetaria y sello oficial de restore,33 baselines históricos más negativos, matriz/
instalación limpia, Nginx, contratos de despliegue/readiness y diffcheck. Los215SKIP
del backend corresponden a casos PostgreSQL condicionados; la suite PostgreSQL se
corrió separadamente con0SKIP. Ningún FAIL final. NOT RUN: frontend/Chromium/WebKit,
activación Debian nativa, producción, recepción remota y cargas masivas.

Durante el armado del harness de roles, las restricciones vigentes rechazaron
nombres/códigos de sucursal y un cliente sin membresía creadora: se corrigieron
exclusivamente esos fixtures. También se corrigió una expectativa de alcance:
las sucursales son catálogo de empresa; la comprobación de aislamiento se hace
sobre clientes de sucursales distintas, protegidos por la política correspondiente.
No se cambió esa política ni se relajaron aserciones financieras.


La evidencia estructurada registra PASS/FAIL/SKIP/NOT RUN separadamente, comandos y
huellas. Incluye PostgreSQL/P0/Financial E2E completos, backend, build/tipos,
arquitectura, runtime no dueño, RLS/sucursales, SECURITY DEFINER, monitor independiente,
recuperación monetaria, migraciones/baselines/contratos y diffcheck. Frontend,
Chromium/WebKit no se repiten: esta fase no modifica UI ni contratos HTTP existentes.
El fallo histórico employee-form-dialog no se corrige ni se declara nuevamente
comprobado; consultar el último cierre de frontend1485PASS, no inventar un nuevo run.

Advertencia observada: `pg` anuncia deprecación de consultas concurrentes sobre un
mismo cliente en el recorrido canónico de recuperación. No hubo error/diferencia;
no se refactoriza Financial Core por este warning. Investigar por separado antes
de pg9; las dependencias no se actualizaron.

Pendiente/autorización posterior: aplicar roles/conexiones/timer al destino real;
prueba nativa del host Debian y recepción de avisos; backup off-host, RPO/RTO y
responsable; requisitos regulatorios/fiscales de la institución, expediente3D;
capacidad real y configuración gradual. Ninguno se marca PASS por estar documentado.
No se usa la meta50,000 como condición artificial para cerrar esta preparación.
