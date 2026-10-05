# Decisiones arquitectónicas vigentes

Formato ligero ADR: decisión, motivo y consecuencia estable.

## D-001 Monorepo modular

Backend, frontend, DB y deployment coexisten para versionar contratos,
migraciones y releases juntos. Móvil es cliente independiente del contrato;
no redefine reglas backend.

## D-002 Backend y PostgreSQL son autoridad

Angular no calcula reglas financieras ni autoriza transiciones. PostgreSQL
protege restricciones, locks, RLS e integridad; backend coordina casos de uso.

## D-003 Identidad y legalidad

`PERSON` requiere `CEDULA`; `COMPANY` requiere `RNC`. Identidad legal se
preserva/bloquea donde ciclo de vida ya lo exige.

## D-004 Pagos y calendario

Waterfall fijo: mora, interés, cargos, capital. `MONTHLY` conserva fecha ya
ajustada. Pagos, asignaciones y recibos son hechos/snapshots históricos; void
crea efecto compensatorio, no borra original.

## D-005 Una función operativa efectiva

Rol concede acciones; función define actividad operativa. Usuario tiene una
función efectiva, con vigencias no solapadas. Cajero conserva identidad humana
por tenant; maker-checker impide autoaprobación.

## D-006 Tenancy defendido en profundidad

Tenant se resuelve en backend. RLS/FORCE RLS y claves tenant-scoped son parte
del modelo; modo local no los elimina.

## D-007 Migraciones y baseline canónico

Toda versión de schema es inmutable desde que se crea y queda lista para
aplicar, aunque todavía no se haya publicado. Esto incluye su migration,
preflight y verify: ningún cambio posterior edita una versión existente,
incluidas versiones antiguas como 100 o 144. Toda corrección, ajuste o retirada
se implementa en una versión nueva (`NNN+1`) y se aplica en el próximo upgrade.
Fresh install restaura baseline más reciente; upgrades preservan historia.
Cambio schema exige migration, verify, manifest/checksum,
`EXPECTED_SCHEMA_VERSION` y matriz relevante.
`schemaSha256` se calcula desde el backup distribuido, omitiendo únicamente
las líneas aleatorias `\\restrict`/`\\unrestrict` de `pg_restore` 17. El SHA-256
del archivo completo se conserva sin normalización. Los baselines sustituidos
se archivan con nombre `algocredito_baseline_vNNN_before_*`, nunca como full.

Una base v1 original sin `schema_migrations` se reconoce por firma estructural
de PostgreSQL 17, sin mirar datos. Solo entonces se aplica 002 para crear
ledger real; cualquier otro esquema sin ledger se rechaza. Inventario de
migraciones exige versiones numéricas únicas y continuas antes de escribir;
preflight se descubre por versión y se ejecuta en modo solo lectura, sin lista
cerrada en el script. Diagnósticos históricos 037, 038 y 041 usan tablas
temporales no persistentes. Antes de v82 la columna checksum no existe; a
partir de v82 se sellan archivos ejecutados y los ya aplicados sin huella
quedan marcados como observados.
Una migración publicada que no cumple una regla introducida después (por
ejemplo, la reejecución de la 141) no se reescribe: queda exenta en la prueba
por su SHA-256 exacto, no por nombre, y cualquier corrección va en una
migración nueva. Así una base que ya la registró nunca la rechaza por huella.
Verificaciones históricas hasta v136 solo se ejecutan sobre el esquema final:
algunas fueron escritas para versiones posteriores o quedaron obsoletas.
Desde v137 cada nueva verificación corre inmediatamente después de su SQL,
además de verificar la versión final antes de otorgar privilegios.

## D-008 Contabilidad operativa y conciliación bancaria

Caja, banco, gasto y nómina se asientan en el mayor común mediante hechos con
origen único; el movimiento físico no crea un segundo asiento de gasto.
Cada banco operativo se vincula a una hoja contable de activo real e inmutable.
Conciliaciones cerradas impiden asientos bancarios retroactivos hasta su fecha.
El pago automático de nóminas con adelantos se rechaza mientras no exista un
hecho contable de desembolso y compensación de esos adelantos.

El salario base de un empleado corresponde a su frecuencia de pago. Al
calcular una nómina se convierte, en centavos, a la frecuencia del período
(mensual 12, quincenal 24, catorcenal 26, semanal 52 períodos anuales).
Los días trabajados prorratean el resultado; topes mensuales y escalas se
ajustan al período. Los conceptos fijos conservan su importe por ejecución.
Una nómina aprobada o cerrada nunca se recalcula automáticamente.

## D-008 PostgreSQL decide integridad

No sustituir constraints, exclusiones, locks o RLS por validación Angular. Una
regla financiera/operativa crítica se cambia solo con defecto reproducible,
migración y pruebas reales.

## D-009 AlgoBack es autoridad comercial del catálogo

Nombre, precios, límites y módulos de cada plan los publica AlgoBack y se
aceptan sin compararlos con valores locales; AlgoCrédito solo valida
compatibilidad técnica (forma, códigos, módulos conocidos, coherencia de
precios). El catálogo de venta nunca concede módulos ni límites: eso lo hace el
entitlement confirmado. Contratar o cambiar de plan confirma el catálogo con
AlgoBack en el momento.

El catálogo opcional `internal_full` usa esa misma ruta y forma; la política
técnica distingue códigos legibles de códigos seleccionables por clientes.
Los cuatro comerciales conservan precios positivos y selección ordinaria.

## D-010 Un paquete de release compilado una vez, sin etiquetas de Git

Las pruebas y el build se hacen una sola vez en el equipo del desarrollador
(`package-release.sh`) y el servidor recibe un único `.tar.gz` con backend
compilado y sus dependencias de producción ya instaladas, frontend compilado,
migraciones con baseline y scripts. El servidor no compila, no ejecuta
`npm ci` ni scripts de ciclo de vida, y no necesita Chromium ni usuario de
build: menos piezas, misma huella en todos los servidores y una instalación
que se puede hacer a mano. Por eso el empaquetado rechaza dependencias con
código nativo o específicas de sistema operativo.
La identidad del paquete es su contenido: `SHA256SUMS` enumera cada archivo y
`RELEASE.json` declara el hash. La firma de publicación es opcional para no
obligar a operadores pequeños a administrar claves; si el paquete incluye
`RELEASE.sig`, el servidor la verifica con una clave confiada antes de usarlo.
Sin firma, la huella detecta alteraciones accidentales, por lo que el paquete
debe transferirse desde un origen confiable (por ejemplo, SSH). El checkout
debe estar limpio; el commit es informativo y las etiquetas no intervienen. El
servidor vuelve a comprobar el contenido instalado antes de activarlo o hacer
rollback.
En el servidor un release es una carpeta completa `/opt/<slug>/releases/<id>`;
`current` y `previous` son enlaces y activar es un rename atómico. Aplicación
(backend, frontend y esquema) se actualiza junta con `update.sh`; la
plataforma solo la cambia `install.sh`. La base no es un release: se respalda,
se migra antes de activar y no tiene rollback. El layout por componente
anterior se adopta una vez, copiándolo, y sus rutas pasan a enlazar `current`.

## D-011 Compatibilidad aplicación ↔ esquema declarada en el paquete

`RELEASE.json` declara `minimumSchemaVersion`/`maximumSchemaVersion` (por
defecto la migración más alta del paquete). `update.sh` rechaza un paquete más
antiguo que la base y migra antes de activar; si falla tras migrar no vuelve
atrás (la versión anterior no conoce el esquema) y exige corregir hacia
delante. `rollback.sh` compara ese rango con `schema_migrations` antes de mover
`current` y nunca migra.

## D-012 Plan de cuentas jerárquico sobre perfil versionado

La contabilidad de cada empresa parte de una configuración (`accounting_settings`)
y de una plantilla de catálogo global, versionada por perfil y edición e
inmutable: un cambio es una edición nueva. `RD_LENDING_SME` es el catálogo
estándar de AlgoCrédito para prestamistas y financieras no sujetas al catálogo
regulatorio de la Superintendencia de Bancos; no se presenta como obligación
legal. `CUSTOM` y `RD_SB_SUPERVISED` existen en el modelo sin plantilla. El
catálogo existente se convirtió en árbol en la misma tabla (sin fuente
paralela): `account_type` es la clase, `normal_balance` la naturaleza (no se
deduce de la clase: contracuentas) y `allows_posting` el posteo. Una sola
función de base de datos siembra desde la plantilla, para la migración y para
el alta; lo personalizado por la empresa no se borra ni se renombra.

## D-013 Diario general sobre el mayor existente

El diario de partida doble es `accounting_journal_entries`/`_lines`: no hay un
segundo libro ni saldos editables; todo saldo sale de líneas asentadas. El
diario solo contiene asientos POSTED/REVERSED: un asiento manual o de apertura
nace como documento en borrador fuera del diario y lo asienta otra persona por
una función de la base (maker-checker, cuadre, período y guardas de siempre).
La numeración es una secuencia global, única y creciente por empresa (puede
tener huecos): una por empresa volvería a serializar los asientos que la 136
dejó concurrentes. El cierre blando admite solo ajustes manuales y de
apertura; un período cerrado, ninguno.

## D-014 La cartera es el subledger; el mayor la refleja por posiciones

Préstamos, cuotas y pagos deciden lo que el cliente debe; Contabilidad no
duplica el motor financiero. El motor contable compara lo que la política de la
empresa manda reconocer con la posición del préstamo, derivada de los
componentes de sus hechos vivos, y asienta la diferencia (devengo, cargos,
amortización, realización, provisión). La base verifica cada ajuste contra la
posición y su efecto al COMMIT, y nunca deja una posición negativa. La política
es de la empresa y versionada: base devengada por defecto, sin suspensión ni
tramos de provisión regulatorios impuestos. Las comisiones que forman parte del
rendimiento se difieren y se reconocen por interés efectivo, de modo que el
costo amortizado completo no exige cambiar el modelo. Una reestructuración no
inventa ingreso: lo capitalizado no reconocido queda por realizar. El castigo
usa primero la provisión y exige dos personas; lo cobrado después es
recuperación.

## D-017 Estados financieros derivados y presentación por mapeo

Los estados se calculan al consultarlos desde las líneas asentadas: no hay
saldos ni estados guardados que puedan divergir del diario. La estructura de
presentación es de la empresa (líneas con clave propia y mapeo por nodo del
árbol), sembrada desde su propio plan, para que el catálogo evolucione sin
tocar reportes. Mientras no existan asientos de cierre, el resultado no
trasladado se presenta en patrimonio como resultado de ejercicios anteriores
y del ejercicio. El flujo de efectivo usa método directo: la variación de
efectivo de cada asiento se reparte entre sus contrapartidas, clasificadas por
reglas de cuenta, rol semántico, clase o tipo de operación, no por numeración.
Una moneda por estado, sin conversión.

## D-018 Cierre anual, adopción y conservación contable

El cierre anual es un par de hechos contables del propio registro de cierre:
cierre de resultados por sucursal el último día (así el balance de cada
sucursal sigue cuadrando) y traslado a resultados acumulados el primer día del
siguiente; revertirlo es reversar ambos con enlace. La base, no la pantalla,
rechaza hechos y asientos dentro de un ejercicio cerrado.
Una empresa con historia adopta la contabilidad por una estrategia explícita:
saldos de apertura a una fecha de corte (lo derivado se recalcula al aprobar y,
si cambió, se rechaza) o reconstrucción desde hechos canónicos por lotes
reanudables, siempre con integridad comprobada y doble firma. Los hechos sin
asiento previos al corte se anulan con auditoría y cuentan como cubiertos; su
operación ya no se anula (fallo cerrado) porque su efecto vive en la apertura.
La conservación mínima de 10 años se protege en la base con guardas de borrado
y un catálogo global inmutable; la depuración de lo vencido es un procedimiento
de operación, no una acción de la aplicación. La salud contable es de la
empresa (`/accounting/health`); la de plataforma es una función de base que
recorre empresas con su contexto de RLS, sin tocar el contrato M2M existente.

## D-016 Fiscalidad dominicana como capa sobre el mayor

Contabilidad financiera y fiscalidad se relacionan por mapeos, no por identidad:
el plan de cuentas no es un catálogo fiscal. Los formatos de envío (606, 607,
608, 609) se originan en comprobantes fiscales ligados a su hecho de negocio y
a su asiento, y se concilian con el mayor en vez de inferirse de saldos. El
IR-2 parte del mayor mapeado a anexos y líneas configurables por ejercicio y
suma ajustes fiscales (no deducibles, depreciación fiscal, exentos) que viven
fuera del mayor. Perfil, códigos y tratamientos son de la empresa y
versionados; solo el interés de préstamos trae un valor de partida (exento de
ITBIS). Los tipos e-CF quedan modelados y marcados sin transmitir: firma y envío
a la DGII requieren infraestructura que aún no existe. AlgoCrédito exporta,
valida y deja huella; la presentación la hace la empresa y la registra.

## D-015 Primer cobro web con AlgoBack

Solo el propietario pide el primer cargo inmediato mediante acción explícita.
Backend comprueba suscripción activa, tarjeta recurrente, ausencia de cobro
aprobado y fecha automática todavía futura en RD. El comando usa operación
durable: reintentos conservan su Idempotency-Key; un primer cargo aprobado o
pendiente impide crear otro. Renovaciones y e-CF quedan en AlgoBack.

## D-019 Prevalidación de métodos de pago para contratar con AlgoBack

Según la respuesta oficial de AlgoBack del 2026-10-02, antes de contratar la
interfaz crea una payment-session nueva con `proposito: elegir_tarjeta` y el
navegador consulta directamente `GET /pago-externo/metodos-pago`. Ese GET solo
devuelve tarjetas activas y no incluye vencimiento ni recencia; una lista no
vacía permite continuar la UX. Antes de crear una suscripción, el backend hace
la consulta firmada `GET /api/w/clientes/:tenant_id/metodo-pago` y solo envía
`POST /api/w/suscripciones` cuando `apta_para_cobro` es verdadero. AlgoBack
selecciona la predeterminada o, si no hay, la tarjeta activa más reciente, y
calcula el vencimiento en hora de República Dominicana. No se persiste la
respuesta ni se confía en flags del navegador. La consulta y creación son dos
llamadas separadas, no una operación atómica. El alta de tarjeta conserva el
propósito `agregar_tarjeta`.

Un rechazo previo a #2 no retira la prueba de registro: el link PENDING vacío
es preparación local, no contratación. Un ID remoto o cualquier operación de
alta mantienen el requisito de entitlement confirmado, incluso si el resultado
es incierto. Billing proyecta tarjeta/ciclo/fecha/importes desde #4 y no conserva
una ausencia de tarjeta que contradiga una confirmación remota nueva.
Un comando de estado solo deja de estar pendiente cuando #4 devuelve el estado
solicitado (cancelar admite cancelada_pendiente o cancelada). Un GET antiguo
no abre la posibilidad de otro comando incompatible.

La respuesta oficial añade `DELETE /pago-externo/metodos-pago/:id`, autorizado
solo por una sesión nueva `eliminar_tarjeta`. El navegador usa el ID real y
refresca la lista tras éxito. AlgoBack es autoridad de restricciones y errores;
no se simula una eliminación local. La misma sesión puede listar métodos y
marcar la predeterminada según el contrato. Los métodos del tenant son
distintos de `tarjeta_recurrente` en suscripción; este último viene de
`GET /api/w/suscripciones/:id`.

## D-020 Plan interno FULL solo como suscripción remota

`INTERNAL_FULL` / `internal_full` procede del catálogo AlgoBack existente,
cuesta cero y concede los módulos/cupos mediante el entitlement confirmado
ordinario. No es seleccionable por clientes, no se publica en tiendas y no
admite suscripciones locales. Billing centraliza su presentación sin controles
comerciales. La API M2M existente puede vincular una suscripción remota con
identidad del tenant comprobada, actor firmado, motivo y auditoría; no asigna
planes en AlgoBack. El administrador remoto debe gestionar asignaciones,
cambios y revocaciones, que la reconciliación confirma en AlgoCrédito.
No se altera ningún permiso ni invariante financiera por tener acceso FULL.

## D-021 Entitlements canónicos y contrato técnico compartido

La selección de autoridad y vigencia conserva el resolver de suscripción
existente; `getEffectiveEntitlements` expone su resultado canónico para todos los
consumidores de autorización. Features son inclusión; escribir exige además
vigencia, RBAC y reglas de negocio. Cupo `null` significa ilimitado, nunca
desconocido. Código incompatible o proyección ausente no concede derechos.

La sesión y detalle incluyen `entitlements` como extensión aditiva. Los campos
anteriores y predicados públicos se conservan durante la migración. El catálogo
tipado de claves/fronteras reside en backend y genera su vista frontend, con
verificación de drift. Angular consume flags/cupos backend; no decide vigencia
por precio ni nombre. Reportes/móvil siguen siendo núcleo, y multisucursal es
capacidad derivada del cupo existente, sin nuevos paywalls.

## D-022 Ownership de headers y health operacional

Nginx emite una sola copia de las políticas comunes públicas (HSTS, DENY,
nosniff, referrer y permissions). Backend conserva Helmet para acceso directo
de loopback y define la CSP específica del documento API; el proxy oculta su
copia original para transmitir ese mismo valor una sola vez. La CSP del
frontend nunca se agrega a documentos API. Errores sin upstream reciben una
CSP restrictiva. API/interno no se comprimen; estáticos sí.

La verificación HTTP operacional requiere 2xx y JSON `status:"ok"`: status,
verify y gate usan el helper one-shot; update mantiene su espera de systemd y
presupuesto configurables. HTTP 200, HTML o JSON de arranque no constituyen
readiness. Sólo una restauración real puede sellar `restoreTestedAt`, y una
fixture local no certifica el backup productivo ni altera su archivo de estado.

## D-023 Códigos consecutivos de empleados

Las altas nuevas usan `EMP-AAAA-0001`, consecutivo por empresa/año de
registro resuelto en la zona horaria de la organización. Se genera dentro de
la transacción de creación, serializando empresa/año mediante advisory lock
y conservando el UNIQUE existente. Las bajas no liberan números; una
transacción revertida no consume uno. Códigos legacy y snapshots permanecen
intactos. El mecanismo usa los expedientes existentes, sin nueva migración;
introducir borrado físico requeriría revisar la conservación del consecutivo.


## D-024 Integridad del core y dependencias financieras posteriores

P0-1 (2026-10-04) fortalece los motores existentes sin cambiar schema 145.
Un recálculo no cambia el método pactado ni elimina cargos pendientes. Un
payoff por capital no los condona: se rechaza y se usa el cobro normal del
saldo. La mora no reduce el calendario ni puede cerrar deuda todavía viva.

La aprobación de un workout se refiere a los términos/saldo solicitados.
Si cambiaron, su aplicación cancela y audita esa solicitud; una nueva deberá
aprobarse con valores actuales. Un reverso de cobro no puede sobrescribir
un workout, cambio de tasa o castigo posterior. Se bloquea cuando no existe
un flujo compensatorio seguro, preservando original e historia.

El orden de nuevos cobros refleja aplicación serializada por préstamo,
no hora de inicio de una transacción que esperó. No se reescribe historia
anterior ni se supone que una clave sin huella demuestra igualdad de contenido.
Evidencia: [P0-1](../backend/docs/LOAN_CORE_P0_AUDIT.md).


## D-025 Reconciliación y replay operativo de Caja

P0-2 (2026-10-04) conserva el dominio y schema 145. Desactivar un método
no elimina los cobros ya confirmados del esperado. Una clave de movimiento,
transferencia o declaración no acepta términos diferentes silenciosamente;
se rechazan con 409 usando el hecho persistido o la huella del snapshot.
Repetir un comando autorizado ya confirmado no crea dinero ni otro cierre.

Un reverso manual o de cobro verifica disponibilidad de las mismas denominaciones
antes de compensar; no se inventa un flujo comercial para devolver otras.
El detalle de transferencia respeta participación/view-all y sucursal,
igual que el listado. No se alteran waterfall P0-1, tolerancias, políticas
de cierre tardío, accounting ni RBAC.
[ADR-014](../backend/docs/cash/adr/ADR-014-replay-y-reconciliacion-operativa.md)
y [evidencia P0-2](../backend/docs/cash/CASH_P0_2_AUDIT.md).

## 2026-10-04 — Libros por moneda y replay contable semántico (P0-3)

Mayor y Diario legacy no suman monedas heterogéneas: consulta explícita por
moneda, o moneda base del backend al omitirla. Devolver moneda efectiva
evita interpretar USD como DOP. Exportación mixta exige filtro, manteniendo
formulario/endpoint existentes; no se inventa conversión FX ni se convierte
el total nominal mixto en una cifra financiera válida.

La clave de creación manual se vincula al contenido normalizado del documento
persistido actual y actor. Se reutilizan advisory lock, row lock, documento y
líneas; contenido incompatible devuelve 409. No se añade un fingerprint o
historial paralelo de payload ni migración por comodidad. El preparador
conserva edición de DRAFT y otro usuario conserva aprobación.

Los tres defectos multimoneda P0, lectura concurrente del Mayor P0 y replay P1 se reprodujeron en PG antes de
corregir; el core de posting/productores/schema145 se conserva.
[Detalles y evidencia](../backend/docs/ACCOUNTING_CORE_P0_3_AUDIT.md).

## 2026-10-04 — Reparto persistido y aceptación física P0-4

El abono parcial a capital conserva su allocation usando installment NULL
existente. Se reutilizan snapshot/reverso/calendario y controles monetarios
BigInt; no se cambia el motor de cuotas. La igualdad de totales persistidos
se comprueba antes de emitir recibo y registrar contabilidad del nuevo pago.
El cierre de una gaveta vacía acepta conteo CASH0 sin una línea ficticia de
billetes, manteniendo controles para importes no cero y diferencias.

Una consulta nominal de conciliación no puede sustituir evidencia física:
la guarda SQL actual impide cerrar cuando inventario0/control100 aunque Caja
haya aceptado cobro/cierre nominal. La aceptación queda FAIL y P0-4 BLOCKED.
No se inventa una regularización, billetes o regla para el propietario, ni
se cambia una migración publicada. El contrato de ese circuito y su historia
requieren resolución compatible y cobertura antes de retirar el bloqueo.
[Informe y evidencia](../backend/docs/FINANCIAL_CORE_P0_4_AUDIT.md).

La corrección de allocation conserva compatibilidad de la lectura de
amortización: movimiento principal sin cuota sigue visible una vez, también
VOIDED después del reverso. Se ajusta únicamente su filtro de consulta; no
se cambia calendario, saldo ni UI. Regresión real reprodujo la omisión
antes del ajuste y comprueba ambas lecturas después.

## 2026-10-04 — Custodia del responsable sin excepción nominal (P0-4.1)

Se aplica la opción B existente: OWNER puede operar su gaveta; el custodio
es `cash_sessions.responsible_user_id`, no el usuario que se nombre cajero
posteriormente. ADR-015 sustituye solo la excepción antigua de ADR-002 punto5
porque F04-03 demostró incompatibilidad con la reconciliación física.
Recibido/cambio se declaran y escriben en el libro existente; si faltan,
422 CASH_DENOMINATION_REQUIRED antes del payment. Desglose incorrecto aborta
toda la transacción. Conteo no sustituye inventario, ni ajustes contables
ni billetes implícitos. El reverso compensa notas originales disponibles
incluso después del cierre, conservando snapshot. Accounting sigue estricto.
Schema145 sin migración, sin reparación histórica ni cambio bancario.
[ADR-015](../backend/docs/cash/adr/ADR-015-custodia-fisica-de-la-jornada.md).

## 2026-10-04 — Financial Core Protected, protección documental

Se declara **FINANCIAL CORE PROTECTED** sobre el estado financiero certificado
P0-1/P0-2/P0-3/P0-4.1, producto 1.3.12/schema145. Por ajuste explícito del
usuario, es un SOFT PROTECTED BASELINE: inventario y reglas para personas y
agentes, sin hashes obligatorios, bloqueo de CI/release o inmutabilidad técnica
del source. No cambia comportamiento financiero ni certificación productiva.

Prompts genéricos no autorizan editar el core o reducir su evidencia. Solo una
autorización humana específica para un defecto/requisito permite un cambio
mínimo, seguido de reproducción, regresiones P0-1/P0-2/P0-3/P0-4, PostgreSQL
completo y actualización de auditorías antes de declarar protegido nuevamente.
Política única y procedimiento: [Financial Core Protected Baseline](FINANCIAL_CORE_PROTECTED_BASELINE.md).
Paths/dominios/clasificación: [inventario documental](FINANCIAL_CORE_SCOPE.json).

## 2026-10-05 — Financial Core Protected por semántica

Se corrige el alcance de la protección: protege la semántica financiera
certificada, no congela archivos compartidos completos ni bloquea por path.
Cambios separados de plataforma y autenticación pueden editar un archivo
compartido cuando preservan contratos, datos, comportamiento e invariantes
financieras. Una migration legítima no financiera puede actualizar
`EXPECTED_SCHEMA_VERSION` y el manifiesto global `database/algocredito_baseline.json`;
se mantiene la integridad de migrations y la regresión financiera global. Las
migrations financieras históricas listas/aplicadas siguen inmutables.
`BLOCKED BY PROTECTED FINANCIAL CORE` aplica solo si el cambio altera
semántica certificada y falta autorización específica. Política:
[Financial Core Protected Baseline](FINANCIAL_CORE_PROTECTED_BASELINE.md).

## 2026-10-05 — Passkeys con UV sobre identidad y sesiones existentes

WebAuthn se verifica mediante SimpleWebAuthn fijado en lockfiles, sin parser ni
criptografía productiva propios. RP/origins derivan exclusivamente de WEB_URL
confiable. Credential discoverable con UV obligatorio permite login sin otra
contraseña/TOTP y satisface MFA; no se atribuye certificación AAL3 ni proveedor
de sincronización a partir de metadata. Password+TOTP permanece disponible.

Credenciales pertenecen a users globales; no contienen roles ni tenant. Las
memberships siguen decidiendo empresas accesibles. Primera passkey exige
password+TOTP reciente; recovery o fecha MFA sin procedencia no autoriza
bootstrap. Después puede usarse passkey+UV para step-up. Máximo4 activas bajo
lock del usuario, challenge de un uso ligado a DPoP/sesión y prueba SELECT
consumida dentro de la transacción de sesión existente. Revocar preserva
historia e invalida todas las sesiones/pruebas vía auth_version global.

BE/BS normativos se conservan; contador synced no impone monotonicidad inválida,
pero mantiene verificación criptográfica estricta, máximo observado y auditoría
de anomalías. Device-bound usa la política de contador de la biblioteca.
Schema146 es aditivo exclusivamente de autenticación y no cambia semántica
financiera. Contrato/pruebas: [Passkeys/WebAuthn](../backend/docs/PASSKEYS_WEBAUTHN.md).
