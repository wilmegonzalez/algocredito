# Revisión segura y aprobación institucional —31/10/2026

**IMPLEMENTADO Y PROBADO LOCALMENTE — GO técnico del flujo integrado.**
No se ha autorizado ni realizado despliegue. No equivale a GO productivo.

## Alcance y causa original

El503 procedía de dos bloqueos explícitos en `institutions.service.ts`:
`linkDocument()` y `decide(APPROVE)`. No era un fallo de permisos de almacenamiento.
El aislamiento0700 del usuario público y `InaccessiblePaths` de Admin eran correctos.
El GET antiguo solo identificaba empresa/documento; no podía acreditar solicitud y
versión. Permanece bloqueado por compatibilidad segura. Lo sustituye funcionalmente
un POST acotado por empresa, vinculación, documento y versión, con sesión y CSRF.

Se reutilizan176/177/179, Admin2 existente, HMAC estándar, lector confinado, bitácoras
append-only, intención/efecto/recibo y la función oficial. No se modifica ninguna
migración, baseline, versión comercial ni semántica financiera. Los cambios previos
de presentación/Passkeys e instalación y el trabajo paralelo de recuperación/SMTP se
preservan; no se atribuyen a este flujo. Solo documentos y clústeres sintéticos nuevos.

## Componentes integrados

| Componente | Responsabilidad |
| --- | --- |
| `backend/src/institution-evidence/channel.ts` | Listener HTTP exclusivo de socket Unix y cliente firmado, límites y ciclo de vida |
| `protocol.ts` | Contrato `algocredito-institution-evidence/1`, firma de petición y respuesta |
| `custodian.ts` | Admisión durable, RLS, pertenencia al snapshot y auditoría pública |
| `confined-reader.ts` | Lectura Linux confinada, tamaño, tipo, hash y comprobación de carreras |
| `backend/src/server.ts` | Custodio dentro del proceso público; sin proceso/servicio adicional |
| `backend/src/admin/services/institution-evidence.service.ts` | Autoridad administrativa, descargas, constancias e invalidaciones |
| `institutions.service.ts`, `admin/app.ts` | Decisión oficial y rutas administrativas protegidas |
| `admin/availability.ts`, `auth.ts`, `passkeys.ts`, `http.ts`, `cli.ts` | Capacidad comprobada, perfiles y referencias de auditoría; diagnóstico operativo |
| `frontend/admin/src/app/features/institution-detail.component.ts`, `core/api.service.ts`, `shared/labels.ts` | Descarga, metadatos, observaciones, constancia y confirmación de decisión |
| `deployment/scripts/configure-institution-evidence.sh` | Preparación/rotación y respaldo protegido, sin reiniciar ni desplegar |
| `deployment/admin/scripts/package-admin.sh`, `admin-deploy.sh` | Inclusión del preparador y respaldo de clave/drop-in Admin |
| `deployment/nginx/app.conf.j2` | Denegación explícita del prefijo privado en los vhosts públicos |

El listener Unix nunca se monta en `createApp()` ni en las rutas HTTP públicas. No
hay puerto TCP nuevo, servicio Node adicional, montaje de documentos en Admin ni
URL documental permanente. La API pública continúa operativa si falla el arranque
del canal opcional; se registra un diagnóstico sin rutas/secretos y Admin conserva
el bloqueo. El fallo del canal no autoriza una aprobación por otra vía.

## Permisos y configuración

Configuración opcional, en los entornos separados existentes:

```dotenv
INSTITUTION_EVIDENCE_SOCKET=/run/algocredito-evidence/custodian.sock
INSTITUTION_EVIDENCE_KEY_FILE=/etc/algocredito/institution-evidence.json
INSTITUTION_EVIDENCE_SOCKET_GID=<gid del grupo exclusivo del canal>
```

Admin usa su propia copia `/etc/algocredito-admin/institution-evidence.json`.
No incluir claves reales en repositorio, paquetes, variables de navegador ni logs.

| Recurso | Propietario/grupo | Modo y acceso |
| --- | --- | --- |
| Almacenamiento privado y subdirectorios | Usuario público, grupo público |0700; Admin continúa excluido |
| Documento | Usuario público |0600; un enlace, archivo regular |
| Directorio runtime | Usuario público, `algocredito-evidence` |0710; Admin solo atraviesa |
| Socket | Usuario público, grupo del canal |0620; Admin solo conecta |
| Clave pública | root, grupo primario público |0640 |
| Copia de clave Admin | root, grupo primario Admin |0640 |
| Respaldo de configuración | root | Directorio0700, archivos0600 y SHA-256 |

El grupo nuevo solo permite conectarse al socket. Admin no ingresa al grupo público
ni obtiene permiso sobre directorios documentales. Se conserva el endurecimiento
systemd: usuario separado, `InaccessiblePaths`, sin capacidades ni privilegios SQL
adicionales. Drop-ins: `SupplementaryGroups` en ambos procesos y `ReadWritePaths`
únicamente para el runtime del custodio. `tmpfiles.d` recrea el directorio tras reboot.
El propio proceso crea el socket, rechaza otro listener activo, solo retira un socket
obsoleto de su dueño y deja a Node eliminar su pathname al cerrar normalmente.

Las identidades Linux1001/1002 y grupo1003 usados en pruebas son sintéticos; no se
aplicaron usuarios, grupos ni permisos en el equipo de producción o PostgreSQL local
persistente. El preparador funciona en simulación por omisión; su aplicación exige
mantenimiento con ambos servicios detenidos y parámetros explícitos.

## Autenticación y transporte

Credencial documental dedicada de256bits, independiente de JWT, MFA, cookies,
DPoP, AlgoBack y de otras integraciones internas. Archivo JSON estricto con
`secret` y `expiresAt`; el preparador genera90días y dos copias separadas. Cada
petición vuelve a leerlo con `O_NOFOLLOW`; propietario root/servicio, archivo regular,
sin escritura de grupo ni permisos de otros, tamaño acotado y expiración vigente.

HMAC-SHA256 usa las primitivas estándar existentes de Node y comparación constante.
Firma método, path fijo, identidad/protocolo del servicio, actor/sesión, cuerpo exacto
(empresa/vinculación/documento/versión/propósito), timestamp y nonce aleatorio. Ventana
±30s. Respuesta firmada sobre nonce, estado y hash del cuerpo exacto. El cliente exige
respuesta completa, longitud concordante y MAC válida antes de aceptar bytes.

Antes de leer se consume el nonce en `internal_platform_nonces` existente, mediante
una identidad de protocolo dedicada y derivación SHA-256 al formato UUID que admite
esa tabla. Unicidad PostgreSQL y retención61s cubren toda la ventana de aceptación,
aun tras reiniciar. La retención se calcula con el reloj PostgreSQL usado por la
limpieza, sin depender del desfase entre el host Node y la base. Un nonce repetido no se vuelve a aceptar con una nueva instancia
del verificador. Las cookies y Authorization se rechazan en este listener.

Límites: cuerpo2KiB, cabeceras4KiB, documento10MiB, respuesta14MiB, cuatro conexiones,
dos operaciones simultáneas, una petición por conexión, timeouts4–5s y120 peticiones
por actor/minuto (máximo128 actores simultáneos). Una representación admite hasta20
documentos según176; se revalidan en descarga, revisión y aprobación. El propósito
CAPABILITY solo devuelve la versión de protocolo; nunca documentos.

## Autorización y custodia

El navegador solo proporciona identificadores opacos y versión esperada. Admin
obtiene actor/sesión del contexto autenticado y vuelve a comprobar en Admin activo,
corte/versión de autenticación, etapa, revocación, caducidad, MFA, RBAC actual y
reautenticación reciente bajo bloqueo. Se conserva `institutions.view` para lectura
y `institutions.decide` para constancia/decisión. No se crean roles.

Se comprueba conflicto por correo contra usuarios/membresías de la empresa, además
de las guardas jurídicas oficiales. El custodio confía en esta atestación firmada del
servicio Admin, no en datos de identidad recibidos del navegador; no posee credenciales
ni acceso a las sesiones administrativas. Revalida de forma independiente empresa,
vinculación pendiente, versión, pertenencia del documento al snapshot, fileId,
hash original y metadatos registrados mediante el runtime público y RLS.

No se acepta storage_key ni ruta libre de Admin/navegador. El custodio resuelve la
clave registrada y recorre cada ancestro mediante descriptores Linux y O_NOFOLLOW.
Verifica raíz/descendientes privados y de su propietario, regularidad, un solo enlace,
tamaño acotado, extensión/MIME/magic y SHA-256. La lectura acotada y stat nanosegundo
antes/después rechazan cambios detectados; devuelve exactamente el Buffer cuyo hash
verificó. Admin vuelve a comprobar el hash de los bytes recibidos y la coincidencia
con su manifest. Los errores no exponen rutas absolutas ni contenido.

Descarga como adjunto de nombre fijo, `Cache-Control: no-store`, `nosniff`, CSP
`sandbox; default-src 'none'` y `Referrer-Policy: no-referrer`. Blob temporal revocado
en el SPA; no almacenamiento documental en la base Admin, caché ni visor complejo.

## Constancias y flujo de aprobación

1. Abrir la solicitud y verificar capacidad mediante handshake firmado real. Incluye
   protocolo, clave, raíz Linux privada, schema≥179 y admisión/auditoría públicas.
2. Descargar todos los documentos desde la sesión revisora. La entrega se audita de
   forma durable en ambas bases antes de enviar los bytes al navegador.
3. Examinar jurídicamente los documentos, registrar observaciones y confirmar el
   examen humano. El servidor exige accesos previos auditados de esa misma sesión y
   manifest; no acepta un booleano como prueba. Vuelve a leer/verificar cada archivo.
4. Guardar `INSTITUTION_EVIDENCE_REVIEWED` en la bitácora Admin append-only, con actor,
   sesión, tenant/link, versión de solicitud, documentos/hashes/fecha de registro,
   fingerprint del conjunto, referencias de descargas, resultado y observaciones.
   No se inventa un contador de versión documental: id/fileId/hash/snapshot registrados
   por176 y fecha/version de solicitud identifican la evidencia vigente.
5. Aprobar exige una constancia ACCEPTED propia y vigente. Una constancia anterior a
   una revisión propia posterior no vale. Una verificación documental fallida registra
   INVALIDATED durable, aun cuando se revierta la operación; invalida las constancias
   previas de ese vínculo y exige descargas nuevas y una nueva revisión, incluso si
   después se restauran bytes con el hash original. El bloqueo administrativo por
   vínculo serializa revisiones, invalidaciones y decisiones concurrentes.
6. Preparar intención durable. La clave de idempotencia APPROVE incluye la constancia,
   para permitir una nueva revisión tras un intento fallido sin mutar la intención
   anterior. Mismo intento conserva fingerprint, actor y recibo; no duplica efectos.
7. Bajo la autoridad administrativa y lock institucional existentes, comprobar otra
   vez solicitud, versión, conflicto, constancia y todos los bytes; ejecutar únicamente
   `platform_admin_institution_decision_179`. Las guardas176/177 siguen decidiendo.
8. Efecto, auditoría principal y recibo se confirman juntos; si falla esa auditoría,
   no hay aprobación ni recibo. La confirmación Admin es posterior y recuperable con
   el recibo existente, sin repetir el efecto. No se promete una transacción2PC.

Se conservan rechazo/revocación, operadora única e inmutabilidad histórica. Aprobar
no activa Ahorro ni acredita licencia regulatoria; SHA-256 solo prueba integridad
respecto del registro, nunca autenticidad jurídica. No se alteran préstamos, cuentas,
saldos, Caja, asientos, acreedores históricos ni permisos financieros del puente.

## Auditoría y fallos

Admin: REQUESTED, DOWNLOADED, REVIEWED, INVALIDATED, DECISION_REQUESTED, decisión final
con versión/constancia/comando y denegaciones del servicio y del middleware (incluidas
sesión, CSRF, RBAC y reauth). Público: REQUESTED, DELIVERED y DENIED, con actor,
institución/documento/versión/propósito y resultado de integridad. Los mensajes sin
firma válida no se atribuyen a una identidad administrativa no verificada.

No se registran cuerpos documentales, claves, firmas ni cookies. Si falla la auditoría
que precede a entrega/revisión/decisión, se deniega. Si ya se confirmó el efecto y
falla la confirmación administrativa posterior, la intención y recibo permiten
reconciliarlo; un500 no significa que no hubo efecto. Nunca existe bypass de auditoría.
Los fallos/incompatibilidad del canal, archivos ausentes/alterados, sesiones revocadas,
revisión obsoleta y conflictos bloquean de forma segura.

## Pruebas y evidencia

| Prueba ejecutada | Resultado |
| --- | --- |
| Unix real + procesos UID separados + PostgreSQL segregado + flujo institucional/adversarios |12/12 PASS,0 SKIP |
| Chromium, descarga → constancia → aprobación real |2/2 PASS (escritorio/móvil) |
| WebKit, descarga → constancia → aprobación real |2/2 PASS (escritorio/móvil) |
| Lector Linux confinado |5/5 PASS |
| Primitivas de protocolo |3/3 PASS |
| Backend final |1138 PASS,0 FAIL,224 SKIP (raíces DB ejecutadas aparte) |
| PostgreSQL principal completo (P0/Financial E2E/176/177/179/RLS incluidos) |1414 PASS,0 FAIL,3 SKIP (raíces Admin/Linux ejecutadas aparte) |
| PostgreSQL Admin separado |32/32 PASS |
| UI Admin existente Chromium/WebKit y responsive |16/16 PASS |
| Paquete y ensayo oficial install/update/backup/restore/rollback |37/37 PASS |

Se verifica EACCES al leer directamente como Admin, CONNECT cruzado y SELECT financiero
rechazados, bytes autorizados exactos, doc/tenant/link/versión ajenos, archivo inexistente,
symlinks/traversal, hashes erróneos, integridad y constancias obsoletas, RBAC/reauth/sesión
revocada/actor inactivo/conflicto, HMAC alterado/clave equivocada/timestamp expirado y replay
antes/después de reiniciar. SIGKILL deja socket obsoleto y la recuperación lo resuelve.
Auditoría pública fallida impide descarga; fallo de auditoría de decisión revierte efecto
oficial y recibo. Dos aprobaciones simultáneas y reintentos devuelven una sola transición.
Rechazo/revocación e inmutabilidad administrativa siguen activos. El API TCP público real
responde404 a la ruta privada. El transporte rechaza respuestas parciales/MAC inválidas,
limita concurrencia y admite rotación mientras deniega claves vencidas.

Arnés Linux desechable: Docker Node24 y PostgreSQL17, restauración del baseline y
migradores oficiales separados, contraseñas SCRAM por rol y CONNECT cruzado revocado.
Procesos público/Admin ejecutados con UIDs y grupos primarios distintos, sin capacidades
operativas; solo el controlador de pruebas puede preparar y terminar esos procesos.
No se monta backend/.env ni almacenamiento jurídico real. Prueba la aplicación real,
no un mock de aprobación. El proxy TCP adicional existe exclusivamente en este arnés
para los navegadores, publicado en127.0.0.1 del host; nunca forma parte del producto.

```bash
EVIDENCE_BROWSER_TEST=1 bash deployment/tests/institution-evidence-integrated.test.sh
bash deployment/tests/institution-evidence-primitives.test.sh
bash deployment/tests/admin-panel-local.test.sh
```

El preparador se ejecuta realmente en el contenedor y se comprueban claves, permisos,
rotación, idempotencia y SHA de respaldos. `systemctl` se simula para comprobar la
negativa con servicio activo y la creación de drop-ins; este caso no acredita un boot
real de systemd. El ensayo oficial de releases comprueba generación de unidad y salud,
backup/restore, updates, rollback e incompatibilidad de schemas.

Evidencia local ignorada por Git:
[resumen verificable](../artifacts/institution-evidence-integrated-2026-10-31/results.json),
[Linux y navegadores](../artifacts/institution-evidence-integrated-2026-10-31/integrated.log),
[regresión principal](../artifacts/institution-evidence-integrated-2026-10-31/postgresql-main.log),
[ensayo de releases](../artifacts/institution-evidence-integrated-2026-10-31/release-rehearsal.log).
Paquete de ensayo local `1.4.8-admin-ac36038d40f1`, `gitDirty=true`; SHA-256
`bcc2ee81fb68f70bbe86b966dac1583e44c69517162d21675fb6dac2769e6f99`.
No es un release productivo: el instalador productivo lo rechaza por árbol sucio.

## Actualización compatible — preparada, NO ejecutar en esta tarea

Requiere ambos procesos. Producto1.4.8, principal179 y Admin2 existentes. No hay
migraciones nuevas en este desarrollo. Si la instalación sigue en Admin1, debe ejecutar
la migración2 de Passkeys ya existente con su migrador/preflight/verify independiente;
no pertenece a una actualización de principal ni debe falsificarse el ledger.

1. Crear paquetes con los empaquetadores oficiales desde una revisión limpia autorizada,
   origen confiable y SHA-256 verificado; verificar firma si el paquete está firmado.
   Un paquete `--allow-dirty` se usa exclusivamente para ensayos locales y el instalador
   productivo lo rechaza. Respaldar ambas bases con sus mecanismos oficiales y ensayar
   restore/cotejo de recibos e intenciones; conservar documentos y configuración.
2. Actualizar primero el API público mediante el release oficial. Sin configuración de
   canal el listener no existe y Admin anterior continúa bloqueando aprobaciones.
3. En mantenimiento detener ambos servicios. Ejecutar el preparador incluido, primero
   sin opciones para ver el plan, después con los nombres/rutas oficiales efectivos:

   ```bash
   sudo bash deployment/scripts/configure-institution-evidence.sh
   sudo bash deployment/scripts/configure-institution-evidence.sh --apply --confirm algocredito-evidence
   ```

   No reinicia servicios. Respalda previamente ambos entornos, claves/drop-ins existentes
   y tmpfiles en `/var/backups/algocredito-evidence/` con SHA-256 y permisos privados.
   Para nombres distintos usar `--public-user/--admin-user/--public-unit/--admin-unit` y
   `--public-env/--admin-env`; unidades sin sufijo `.service`. Una reinstalación/reconfiguración Ansible que regenere el entorno requiere repetir
   este preparador en mantenimiento; el update oficial conserva el entorno existente.
   No copiar credenciales al shell ni alterar el origen privado/red de Admin.
4. Arrancar primero el público; comprobar salud SaaS y socket/permisos. Actualizar
   Admin por su release independiente y arrancarlo. Desde el working directory backend
   del release Admin y como su usuario, con su entorno protegido:

   ```bash
   DOTENV_CONFIG_PATH=/etc/algocredito-admin/admin.env node dist/admin/cli.js check-institution-evidence
   ```

   El comando comprueba el canal real; no descarga documentos ni cambia instituciones.
   Si falla, las aprobaciones continúan bloqueadas. Verificar además schemas, roles,
   auditoría, aislamiento efectivo systemd/Linux/PG y descarga/revisión sintética bajo
   autorización operativa. Las cuatro pruebas E2E usan PDF sintéticos completos, con
   objetos, tabla de referencias y tráiler; no solo una cabecera de archivo. La capacidad se publica solo tras handshake satisfactorio;
   no existe flag manual para habilitarla.
5. Rotación: detener ambos procesos y repetir el preparador con `--rotate`; provisiona
   ambas copias iguales y90días de vigencia. Iniciar público y Admin y repetir checks.
   Programar rotación antes del vencimiento; una clave caducada deniega el canal.

Contrato: público nuevo sin Admin nuevo es compatible con SaaS; Admin nuevo sin
custodio compatible mantiene503. Protocolo incorrecto/MAC inválida/socket ausente no
habilitan capacidades. Rollback: detener Admin consumidor, volver al artefacto Admin
compatible, después retirar/revertir custodio público si hace falta. Mantener audit,
intenciones y recibos posteriores; no restaurar una base aislada a un instante anterior
ni borrar constancias para desbloquear. No hay DOWN ni schema nuevo que revertir aquí.
Si se restaura un par de bases, seguir el procedimiento pareado oficial y la invalidación
de sesiones existente. **Rotar las dos copias HMAC antes de reabrir el canal**: restaurar
el registro de nonces podría perder admisiones recientes; no reutilizar la credencial
anterior tras recuperar esa base. Recuperar configuración desde el respaldo protegido,
restablecer dueños/modos y repetir salud/handshake; ante duda dejar canal deshabilitado.

## Límites y GO/NO-GO

**GO técnico local para descarga/revisión/aprobación integrada.** La aprobación positiva
ya no depende de retirar un503 por suposición: se observó APPROVED/version2 por la
función oficial con documentos sintéticos y en ambos navegadores. **NO autorización de
despliegue ni declaración READY FOR PRODUCTION.**

La plataforma certificada en este arnés es Linux/Node24/PostgreSQL17. El lector falla
cerrado fuera de Linux. No se verificaron servicios productivos, VPN/Internet reales,
reboot real con systemd ni expedientes jurídicos reales. La prueba de acceso público
usa el API real por TCP con respuesta404; Nginx incluye además la negativa explícita; render y contratos de despliegue PASS.
El custodio es parte de la frontera de confianza del usuario público y Admin de la suya;
comprometer esos procesos/credencial dedicada queda fuera de lo que un HMAC puede reparar.
La constancia acredita responsabilidad del revisor; no prueba que una persona haya leído
con atención ni sustituye su juicio jurídico. No se cambió la elegibilidad de Ahorro.
