# Autorización granular de clientes · Candidato 233

El permiso de consulta habilita el directorio. El alcance decide las filas
visibles. Los permisos de cada módulo gobiernan las operaciones y los
documentos que pueden abrirse desde el expediente.

## Matriz

| Permiso | Alcance o capacidad | Controles adicionales |
| --- | --- | --- |
| `clients.view` | Directorio, expediente, historial de aprobación y resultados completos de Clientes en búsqueda global | Requiere un alcance efectivo. |
| `clients.scope.own` | Clientes asignados al usuario en una sucursal autorizada | La asignación operativa sigue registrándose por separado. |
| `clients.scope.portfolio` | Clientes asignados al usuario o vinculados a un préstamo asignado al usuario | La relación del préstamo respeta también empresa y sucursal. |
| `clients.scope.branches` | Clientes de las sucursales activas autorizadas | La sucursal seleccionada sigue acotando la consulta. |
| `clients.scope.institution` | Clientes de toda la empresa | Requiere `branches.view-all`. Seleccionar una sucursal acota la consulta. |
| `clients.scope.legacy` | Alcance de transición para roles existentes | Conserva la restricción de `portfolio.assigned` cuando corresponde. Se puede retirar desde Roles y permisos. |
| `clients.lookup` | Localización operativa por código completo `CLI-AAAA-XXXXXXXXXX` | Solo clientes activos y aprobados en sucursal autorizada. |
| `clients.lookup.identifiers` | Coincidencia exacta por cédula, RNC, número de préstamo o número de cuenta | Concesión explícita. Cédula y RNC se comparan con los dígitos normalizados; los números de préstamo y cuenta se comparan completos. |
| `clients.lookup.name` | Coincidencia por el inicio del nombre, apellido o razón social | Concesión explícita. Cuatro letras como mínimo, cinco filas por página y tres páginas como máximo. |
| `clients.create` | Alta de clientes | Conserva requisitos institucionales, cupo, estado de aprobación y validación de sucursal. |
| `clients.edit` | Modificar un cliente visible | Los campos personales requieren además `clients.sensitive.view`. Las protecciones existentes de cartera y aprobación siguen aplicándose. |
| `clients.assign` | Asignar o reasignar un cliente visible | El destino debe ser un oficial elegible para la sucursal. |
| `clients.sensitive.view` | Identificación, contacto, domicilio y otros campos personales de la ficha | Los expedientes especializados mantienen sus propios permisos. |
| `clients.export` | CSV directo de Clientes y PDF, Excel y CSV de los reportes del directorio | Conserva los permisos de Reportes cuando aplican. Los campos personales completos exigen además `sensitive.export` y `clients.sensitive.view`. |
| `portfolio.assigned` | Restricción operativa preexistente para cartera, préstamos y pagos | Un alcance explícito más amplio puede ampliar qué fichas se ven. No elimina esta restricción de las operaciones financieras. |

Los permisos efectivos se resuelven a partir de todos los roles de la sesión.
Los alcances explícitos se evalúan de mayor a menor. Con dos roles, retirar un
permiso de uno conserva el acceso si otro sigue otorgándolo. La migración
conserva el alcance anterior y materializa la restricción que antes dependía
del código `COLLECTOR`. La consulta por sucursal de un rol existente requiere
una concesión explícita del administrador cuando antes estaba restringido a
cartera. Los controles de aprobación y segregación permanecen en sus flujos.

Para un Oficial de Cumplimiento que deba revisar los clientes de su sucursal,
asignar `clients.view`, `clients.scope.branches`, `branches.view` y los
permisos de Cumplimiento que correspondan. Para un cobrador que solo deba
gestionar sus clientes y préstamos, usar `clients.scope.portfolio`. Para
consulta en sucursales sin capacidad de alta, retirar `clients.create` de
todos los roles efectivos que lo conceden.

## Localizar y seleccionar

La consulta general de localización devuelve nombre y código. No devuelve
UUID, documentos, teléfonos, números de préstamo o cuenta, enlaces al
expediente ni conteos. El identificador buscado viaja en el cuerpo del POST.
La solicitud requiere el permiso específico aunque el actor pueda ver todas
las sucursales. Los permisos nuevos de identificadores y nombre no se
deducen del comodín ni se siembran en los roles existentes.

| Selector | Permisos operativos efectivos, además del permiso de búsqueda | Resultado |
| --- | --- | --- |
| Préstamos | `loans.create` y `clients.view` | Preselecciona al cliente en el formulario de solicitud y vuelve a consultar los requisitos del flujo. Conserva la restricción de cartera que impide originar. |
| Ahorros | `accounts.open` y `clients.view` | Preselecciona al titular y solicita al flujo canónico el contexto de apertura. |
| Caja | `cash.view`, `loans.view`, `payments.view` y `payments.create`, con Caja habilitada | Lleva al formulario de pago existente con el préstamo habilitado. |
| Cobranza | `collections.view` y `collections.create` | Abre Registrar gestión con un préstamo vivo según los estados operativos de Cobranza. |

Los selectores operativos mantienen la política RLS ordinaria de Clientes y
los filtros de cartera del recurso. La selección solo prellena el contexto.
La API de cada operación vuelve a comprobar sus permisos y requisitos.

La búsqueda operativa registra un intento por solicitud válida, con un
máximo de 120 por usuario e institución al día en UTC. La fila de cuota
compartida persiste entre sesiones y réplicas. El POST aplica además 12
solicitudes por minuto por usuario e institución en cada proceso. El
consumo se confirma antes de la consulta y cuenta las búsquedas sin
coincidencias. La cuota guarda el día y el contador, sin guardar el término
buscado. La consulta de resultados usa una transacción de solo lectura y
un límite de ejecución de dos segundos.

La sesión del servidor lee los permisos efectivos y la pertenencia en cada
solicitud. Los reportes programados y los archivos diferidos conservan sus
controles de identidad, sucursal, permisos y contenido en la generación y
descarga. Un permiso retirado sigue vigente si otro rol aún lo concede.
La interfaz descarta los resultados de localización cuando cambia la sesión,
la institución, la sucursal o los permisos de la sesión visible.

## Aplicación por módulo

| Módulo | Aplicación |
| --- | --- |
| Administración → Roles y permisos | El catálogo publica las nuevas capacidades a roles personalizados. Los borradores de Oficial de negocios y Cumplimiento incluyen su alcance explícito. |
| Clientes y búsqueda global | RLS común para directorio, ficha, conteo, búsqueda, historial y actualización. La búsqueda limitada usa una transacción de solo lectura separada. |
| Préstamos y Cobranza | Lectura de clientes por la política común. Los préstamos y pagos conservan su propia autorización. Los selectores y el panel de mora filtran datos personales. Las metas identifican cobradores por capacidad efectiva de gestionar cobros. |
| Ahorros y Caja | Los accesos a clientes a través de consultas sobre la tabla común respetan el alcance. Los permisos de cuentas, caja, comprobantes y sus operaciones siguen siendo independientes. |
| Cumplimiento | El alcance es aditivo a los permisos vigentes de KYC, KYB y AML. Las investigaciones, ROS y RTE conservan sus canales, autorizaciones y segregación propios. |
| Dashboard y Reportes | Las consultas sobre clientes y selectores aplican RLS. Se comprueba el cliente UUID de los filtros. Las exportaciones diferidas y sus descargas aplican la identidad efectiva de cada destinatario. |

La conexión fija el alcance por transacción. La política restrictiva se suma
a las políticas de tenant y sucursal, y la relación de cartera consulta
Préstamos con derechos de invocador. Las transacciones internas sin identidad
de usuario mantienen el contexto de empresa de sus procesos. La consulta
de cupo de altas conserva su alcance anterior y la devolución del alta se
limita a la fila recién insertada.

## Pruebas y continuidad

- Upgrade de la base local `algocredito` de 217 a 233. El migrador
  `database/migrate-local.sh` ejecutó 14 preflights y 16 verificadores.
  El ledger 1–217 es idéntico al anterior, las 16 huellas nuevas coinciden
  con los archivos y no quedan huecos ni pendientes.
- PostgreSQL local, con el rol runtime. RLS 232 denegó la consulta sin alcance
  y desde una sucursal ajena, y devolvió el cliente con la sucursal autorizada.
  La cuota 233 admitió al actor autorizado y denegó la lectura y escritura
  sin actor. El ejercicio terminó con rollback.
- Respaldo previo en `artifacts/local-db-backups/upgrade-217-to-233.8OKe4Y`,
  con SHA-256 y lectura completa por `pg_restore`. Tras aplicar los privilegios
  runtime oficiales y restablecer el SELECT del rol dedicado sobre nueve
  tablas nuevas, un `pg_dump` del esquema 233 aprobó.
- El respaldo 217 confirmó que la política documental restrictiva de Admin
  ya contenía el predicado que señalaba el verificador 135. La reparación
  local en 233 mantuvo el predicado por tenant, archivo y SHA-256 en una
  función con derechos de invocador, ejecutable por el puente. Los
  verificadores 135 y 205 aprobaron dentro de la reparación. El puente no
  obtuvo acceso a la clave de almacenamiento.

- 102 pruebas focalizadas de backend aprobadas, sin fallos ni omisiones.
  TypeScript del backend, TypeScript de specs y compilador de plantillas Angular sin emisión.
- Caso PostgreSQL preparado junto a las pruebas de Oficiales de negocios.
  Cubre titularidad, préstamo asignado a otro responsable que el cliente,
  sucursales autorizadas, revocación e institución ajena. El arranque de un clúster
  desechable devolvió `shmget: ENOSPC`. El caso ampliado sigue pendiente de
  ejecución sobre PostgreSQL desechable con rol runtime sujeto a RLS.
- Los esquemas 232 y 233 son incrementales. Los baselines y verificadores históricos
  se conservan. El inventario de release requiere evidencia de compatibilidad
  vigente generada por el procedimiento oficial antes de empaquetar.
- Admin004. El [parche candidato](admin004-principal-233.patch) adapta el
  contrato 184–233, rechaza 234 y excluye la tabla de cuota y los recursos
  privados de los roles del panel y del puente. Pasó `git apply --check`
  contra el checkout hermano, y en la copia de revisión pasaron cinco
  pruebas de preflight, una de contrato y la sintaxis de dos scripts.
  La integración en el checkout hermano está pendiente por su ubicación
  fuera del ámbito de escritura. La comprobación del puente en PostgreSQL
  y las pruebas de navegador quedan sin ejecutar.
