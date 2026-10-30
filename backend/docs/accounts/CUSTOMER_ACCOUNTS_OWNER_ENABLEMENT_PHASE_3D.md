# Habilitación institucional de tipos de cuenta — Fase3D

> Operadora única177: la declaración utiliza la identidad financiera fijada,
> separada del suscriptor. Representación vigente y revisada con alcance global,
> perfil fiscal coincidente y tratamiento soportado preceden a la habilitación;
> aprobar una vinculación no habilita cuentas. El bloqueo general de emisor176 se
> sustituye solo para escenarios seguros. Ver [contrato vigente](SINGLE_FINANCIAL_OPERATOR.md).

> Posteriormente se autorizó y completó el upgrade local. El estado vigente de
> API/base está en PROJECT_STATE y en el [informe de aplicación local](../../../deployment/reports/local-schema175-applied-2026-10-25.md).
> El cierre de certificación aislada inferior conserva su corte previo al upgrade.

Documento propietario de implementación, autorización y cierre. Estado vigente y
resultados finales: `docs/PROJECT_STATE.md`; evidencia: informe enlazado al cierre.
El desarrollo es local. No hay autorización para migrar una base persistente,
reiniciar su API, publicar, cambiar versión ni desplegar.

## Modelo anterior y transición

La161 exige un documento Ed25519 importado con identidad técnica separada.
La importación, las claves, su verificador, los sobres originales y su cadena
permanecen intactos. No se crea un firmador ni una licencia ficticia.
Sin declaración OWNER efectiva se conserva el contrato firmado anterior.
Una suspensión o revocación explícita de la plataforma prevalece sobre OWNER.
Los registros antiguos sin firma siguen siendo evidencia, nunca habilitación.

La declaración responsable es otro origen de admisión institucional, no una
verificación oficial, licencia gubernamental ni autorización fiscal emitida por
AlgoCrédito. No concede permisos financieros a los empleados ni modifica el plan.

## Flujo OWNER implementado

En Configuración → Configuración de cuentas → Habilitación de tipos de cuenta
(reorganización UX posterior; marcadores anteriores compatibles):

1. Consultar tipos disponibles, estado y motivo de bloqueo.
2. Revisar razón social/RNC de la empresa ya existente; no crear otro tenant.
3. Identificar actividad, jurisdicción, autoridad/fundamento y vigencia.
4. Adjuntar documentación mediante almacenamiento privado existente.
5. Preparar un borrador o confirmar identidad y declaración en dos casillas
   inicialmente desmarcadas; para activar/suspender se reconfirman contraseña y
   MFA mediante el mecanismo administrativo existente.
6. Registrar una nueva revisión; consultar historia/evidencia o suspender.

Solo una membresía activa del OWNER real puede presentar, cargar o suspender;
`*` o `organization.manage` no convierten otro usuario en OWNER. La ruta valida
permiso y el servicio revalida la identidad. No hay excepción financiera OWNER.
OWNER y `audit.view` pueden leer evidencia; el resto consulta solo estados.

Estados: No habilitado, Documentación incompleta, Habilitado mediante declaración,
Suspendido, Vencido y Revisión independiente requerida. La autorización firmada
histórica tiene una etiqueta propia. Una fecha futura no habilita anticipadamente.
Los borradores no sustituyen una decisión efectiva anterior. La vigencia usa el
día civil de la empresa; no se modifica el reloj ni las fechas financieras.

## Disponibilidad y actividad institucional

Solo Ahorro a la vista (`SAVINGS_DEMAND`) es técnicamente operativo.
Cuenta corriente, plazo fijo, saldo a favor e interna permanecen reservados.
Renombrar un producto no cambia ese catálogo ni permite su activación.

El flujo implementado admite identidad institucional dominicana COMPANY/RNC
válida. Puede activar una entidad que declara facultades de captación o una
cooperativa de ahorro y crédito con respaldo; dedicarse solo a préstamos u otra
actividad no basta. Es una declaración de la institución, no comprobación externa
de su condición jurídica. Otras jurisdicciones requieren revisión específica.

Una declaración cooperativa exige afiliación MEMBER vigente del titular al
solicitar y activar, incluso si el producto omite la casilla. Backend explica el
requisito y PostgreSQL lo comprueba al confirmar la transacción. No se impone una
cuenta por cliente. Clientes y préstamos sin cuentas conservan sus contratos.

Referencia jurídica de alcance, sin sustituir revisión institucional:
[Ley183-02 y normativa de intermediación](https://www.sb.gob.do/regulacion/compendio-de-leyes-y-reglamentos/ley-no-183-02-monetaria-y-financiera/),
[registro de entidades SB](https://www.sb.gob.do/servicios/registro-de-entidades/),
[Ley127-64](https://idecoop.gob.do/wp-content/uploads/2023/06/Ley-127-64-Sobre-Asociaciones-Cooperativas.pdf)
y [reglamento cooperativo](https://idecoop.gob.do/wp-content/uploads/2023/06/Reglamento-para-la-Aplicacion-de-la-Ley-127-64.pdf).

## Evidencia, trazabilidad y seguridad

`account_enablement_documents` enlaza `stored_files` con tenant, SHA256, clase de
respaldo, referencia, responsable, fecha y clave de carga idempotente. Reutiliza
validación de extensión/MIME/bytes, tamaño máximo, escaneo y almacenamiento seguro.
No hay enlaces públicos a documentos ni contenido sensible en auditoría/logs.
La descarga autentica, autoriza, comprueba SHA256 y devuelve attachment/no-store.
Cada nueva activación vuelve a leer/comprobar los archivos asociados.

`account_type_declarations` conserva revisiones append-only: institución/RNC,
actividad, alcance, fechas, decisión, actor y nombre histórico, texto completo y
versión de condiciones, aceptaciones, motivo y snapshot documental con SHA256.
No se sobrescriben decisiones ni archivos asociados. Nueva evidencia genera otro
registro; la evidencia anterior sigue accesible tras suspensión.

Ambas tablas tienen RLS/FORCE RLS, FK compuestas por tenant, unicidad de versión
e idempotencia. El runtime carece de UPDATE/DELETE/TRUNCATE sobre ellas.
Funciones nuevas son invoker con search_path explícito; no se eleva al runtime.
El bloqueo de decisión tenant/tipo y `expectedVersion` impiden sobrescrituras.
La identidad institucional se bloquea/contrasta mediante fingerprint al confirmar.
El servidor calcula tenant, actor, términos históricos y snapshots; no los acepta
como autoridad desde el navegador. No se afirma resistencia absoluta a superusuario.

Las acciones de cargar/leer evidencia y preparar/habilitar/suspender se auditan
con identificadores, versión y cantidad, sin contraseñas, tokens ni documentos.
Autenticación sensible reutiliza contadores/validaciones MFA actuales.

## Fiscalidad y obligaciones existentes

Opciones: sin remuneración; retención requerida/no soportada; o no retención con
fundamento documental específico. Esta última exige documento TAX_BASIS, además
de LEGAL_BASIS. No se presume exención por ser cooperativa, no se inventa tasa y
no se implementa retención. [DGII señala obligaciones de retención sobre intereses
en supuestos cooperativos](https://ayuda.dgii.gov.do/conversations/discusiones/cooperativas/63d1782e2c015d03d4e7f4a8).

La declaración no sustituye condiciones fiscales del producto ni su aprobación
independiente. Sin tratamiento soportado se bloquean nuevas condiciones
remuneradas y acreditaciones; guardas SQL también se aplican al runtime. El worker
conserva la planificación/devengo contractual y registra el impedimento de crédito:
no cambia fórmulas, redondeos, importes, períodos ni asientos. No hay activación
retroactiva de una exención ni liquidación fiscal automática.

## Separación financiera expresamente autorizada

Autorización humana adicional recibida: separar nuevas aperturas de devoluciones
legítimas de fondos existentes tras suspensión/vencimiento. No es autorización
para ampliar transferencias, pagos desde cuentas ni eludir prohibiciones explícitas.

El nuevo predicado de devolución exige cuenta previamente activada y autorización
histórica legítima, o habilitación vigente, sin suspensión/revocación de plataforma.
El backend sigue verificando firmas históricas exactas cuando son su evidencia.
La guarda164 de retiro conserva cuerpo, titular, estado, restricción y conflicto;
solo cambia su predicado de habilitación en una migración nueva. El servicio usa
el mismo predicado en consulta/solicitud/ejecución y preserva saldo, retenciones,
efectivo, denominaciones, aprobación, límites, transacción, CJ/EG/MOV y conciliación.

Nuevas aperturas y depósitos siguen bloqueados sin habilitación vigente. No se
cierran cuentas, borran saldos o rehacen movimientos. Restricciones comerciales
siguen vigentes; regularizar situaciones con prohibición expresa o suscripción
inoperable requiere una decisión separada, no una ruta alternativa de Caja.

## API y componentes reutilizados

| Ruta | Permiso/control |
| --- | --- |
| GET `/api/accounts/enablement` | accounts.view; historia privada solo OWNER/audit.view |
| POST `/api/accounts/enablement/:productType` | organization.manage + OWNER real + reautenticación en decisión |
| POST `/api/accounts/enablement-documents` | organization.manage + OWNER real + archivo validado |
| GET `/api/accounts/enablement-documents/:documentId/content` | accounts.view + OWNER/audit.view + tenant |

Componente standalone en la configuración existente, formularios Angular,
AccountsApi, tokens de diseño, temas y navegación vigentes. Se conservan productos,
personalización de ocho nombres y débitos. En historial se consulta el texto
aceptado y sus datos originales. No hay un segundo proceso financiero.

## Migraciones y recuperación

174 introduce declaraciones/evidencia y admisión;175 corrige sus políticas para
cumplir el contrato global de InitPlan de135. Las versiones anteriores no se editan.
No usar174 sola como candidato final. Fuente/baseline final y catálogo solo se
declaran certificados después de sus pruebas; el primer freeze anunciado fue
prematuro. Autorización humana recibida: «Sí, corregir los borradores 174/175»
(respuesta de esta tarea, referida a174/175 sin aplicar/publicar). Se conservaron
los primeros archivos como evidencia privada; solo estos dos borradores se
corrigieron.173 y anteriores permanecen intactas. La guarda de versión evita
repetir DDL y la fila de ledger usa ON CONFLICT; reejecutar174 después de175 no
restaura la política anterior. La congelación definitiva se hace tras recertificar.

Preflight/verify son de solo lectura; ventana de mantenimiento explícita y roles
separados mediante migrador oficial. No hay UPDATE de datos operativos históricos.
Pruebas de upgrade, repetición, checksums, restauración y baseline deben constar en
el cierre; la base persistente no se migra en esta fase.

Rollback solo de código no es seguro: el anterior exige firmas y no entiende la
admisión OWNER, aunque las tablas financieras permanezcan. Preferir forward-fix
revisado. Una restauración exige respaldo completo previo más archivos privados y
roles, escritores detenidos y reconciliación posterior; no descartar operaciones
posteriores sin recuperación documentada. No se ejecuta restauración persistente.

## Validación y pendientes

Focal nuevo: falta de aceptación/documentos, OWNER real y wildcard, duplicados,
RLS/append-only, archivos corruptos/otro tenant, aprobación independiente, apertura
sin dinero, suspensión/expiry, devolución real con Caja/saldo/conciliación,
decisiones concurrentes, membresía cooperativa, fiscalidad y firmas/prohibiciones.
UI: Chromium escritorio/tablet/móvil y WebKit, ambos temas, sin overflow,
documento → aceptación explícita → activación → suspensión → historia.

Cierre2026-10-25: **GO técnico local3D**, producción sin activar.

| Validación | PASS | FAIL | SKIP |
| --- | ---: | ---: | ---: |
| PostgreSQL completo (incluye18 nuevos y regresión financiera/P0) |1379|0|0|
| Backend completo (incluye5 unitarios nuevos) |1104|0|216|
| Frontend verify:full |1488|0|0|
| Chromium configuración/apertura/integral |11|0|0|
| WebKit configuración/apertura/integral |4|0|0|

Builds, tipos, arquitectura, Nginx, contratos de despliegue,12 formas de escritura
bloqueadas por PostgreSQL, catálogo de34 baselines, historia v1/v2, instalación
vacía, repetición oficial/SQL y matriz de migraciones PASS. Upgrade173→175 preservó
el fingerprint de todas las tablas anteriores; cada checksum se registró/comprobó.
Respaldo/restauración oficial en dos clústeres:272 tablas/todas las secuencias
idénticas; declaración y2 archivos SHA intactos. Débito pendiente y2 acreditaciones
se ejecutaron una vez; segunda pasada sin duplicación, conciliación exacta.
Readiness200/175, cuatro workers sanos y monitor independiente tras detener API.

NOT RUN: despliegue/host nativo productivo, upgrade/roles persistentes, operaciones
monetarias persistentes, benchmarks masivos, verificación gubernamental externa y
tratamientos de retención/jurisdicciones no implementados. Los216 skips del runner
unitario no son PASS: las raíces PG se ejecutan aparte en la suite completa.
Empleados no se modificó; el fallo histórico no se reprodujo. Permanecen warnings
existentes de optional-chain my-integrity y presupuesto SCSS de suscripción.

RED/GREEN conservados: EXPLAIN en copia reutilizada; primeras verificaciones de
RLS/repetibilidad, inventario y traducciones; clasificadores legacy de read-only;
y no-op175 ausente del catálogo inicial. No se editaron165/166 para añadir cabeceras:
la prueba técnica usa su catálogo publicado con SHA exacto y rechaza modificaciones.
La matriz de errores/correcciones y huellas de logs se conserva en el
[informe verificable](../../../deployment/reports/accounts-phase3d-2026-10-25.json).
Los archivos de ese JSON distinguen este alcance del diff previo compartido.

Producto1.4.6/HEAD5534d4ba49cb1a3896fcb249ef1ad34c9fbb9617; fuente/test175.
Persistente confirmado173 en READ ONLY; API persistente pausada. Producción no
accedida.174/175 quedan congeladas tras estas pruebas; aplicación persistente
requiere autorización posterior. Sin .env, roles persistentes, versión ni publicación.

Pendientes independientes de la función: revisión institucional de facultades y
documentos, tratamiento fiscal que requiera retenciones, jurisdicciones no
soportadas, productos reservados, aplicación autorizada de roles/monitor/upgrade
en el host real y capacidad del servidor. No se declara READY FOR PRODUCTION.
