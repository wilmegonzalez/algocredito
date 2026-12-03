# K6 · Consolidación de clientes empresariales

**Actualización K6.1.** El diagnóstico y los resultados de 211 se conservan abajo.
La intervención autorizada, el estado de 212 y sus pruebas están en el
[registro de cierre K6.1](K61_BUSINESS_AUTHORIZATION.md).

**Dictamen local para el esquema 211: NO GO para habilitación empresarial integral.** El cobro automático canónico pasó con datos sintéticos. Los controles de privilegio y de vinculación de autorizaciones descritos abajo requieren una intervención protegida. Los productos, las afiliaciones y el estado por defecto de las políticas conservan las restricciones vigentes.

## Comportamiento validado

- El recorrido focal usa un expediente societario real de prueba, KYB, beneficiarios, screening, poderes y análisis. Origina el préstamo con el servicio de Préstamos, registra firmas mancomunadas, desembolsa y genera una cuota exigible. La cuenta de ahorro se abre con contrato y aprobación independiente. El motor canónico ejecuta el mandato aprobado.
- Una cuota sintética de RD$500 quedó pagada, con débito de RD$500 a la cuenta de ahorro, una asignación de capital, asiento cuadrado por RD$500 en cada lado y una sola constancia consumida. Dos ejecuciones concurrentes y la repetición posterior no duplicaron el cobro. El test comprobó fondos insuficientes, intervalo de reintento, límite inferior por un centavo, firma mancomunada, suspensión, vencimiento y revocación concurrente. Una excepción inducida al registrar la asignación revirtió el pago, el débito, la autorización y el asiento.
- Una conexión runtime de PostgreSQL confirmó la restauración del contexto ordinario tras una evaluación válida, una evaluación de otra empresa, un savepoint, una excepción de inmutabilidad y una transacción nueva en la misma conexión. Esto valida el comportamiento normal de restauración.
- El expediente de Ahorros verifica el alcance antes de resolver el estado comercial. Esa resolución puede actualizar una suscripción vencida y corre en una transacción aparte. Después, el expediente vuelve a comprobar el alcance y lee los datos en un snapshot de solo lectura. La validación de admisión en el flujo de apertura conserva su transacción y reglas anteriores. Sin cambios en Billing Core.
- Mobile utiliza `clientPartyType`, ya incluido en el detalle del préstamo, para mostrar el nombre empresarial, cuotas, documentos, garantías, historial y demás consultas autorizadas. En la ficha empresarial se ocultan las escrituras de préstamo y los accesos de cobro. El formulario de pago también rechaza el préstamo empresarial al entrar desde otro listado. Ahorros conserva sus pantallas de consulta. Se conservaron los filtros para aperturas y nuevos préstamos, y las obligaciones siguen sometidas a los controles de la API.

## Bloqueos de seguridad

| Hallazgo en 211 | Condición de cierre |
| --- | --- |
| La política de lectura ampliada de instrumentos y firmas reconoce un ajuste de sesión, sin autenticar que lo estableció una guarda. La restauración normal del contexto no demuestra una frontera de autorización para el rol técnico. La revisión no estableció una ruta HTTP que conceda SQL arbitrario. | Migración incremental 212 con autoridad de ejecución verificable y restringida. Mantener FORCE RLS, límites de empresa y de ámbito, y privilegios mínimos. |
| El disparador de movimiento elige una constancia por cuenta, acto compatible, importe, moneda y transacción. Ese predicado omite la referencia exacta del movimiento y los datos específicos del destino o préstamo. La unicidad del consumo no prueba la correspondencia a la instrucción aprobada. | Vincular el consumo en PostgreSQL a la operación canónica y a sus referencias, sin alterar importe, calendario, prioridad, saldos ni contabilidad. |
| El modo de consulta empresarial de Mobile se aplica en la interfaz revisada. Las rutas financieras compartidas siguen requiriendo sus permisos ordinarios y sus guardas financieras. No se verificó un bloqueo general de escrituras empresariales basado en el tipo de sesión autenticada. | Aclarar y aplicar la regla de canal en el servidor con el atributo de sesión ya autenticado. Conservar el acceso a consultas autorizadas y las operaciones de personas. |

Las guardas protegidas y los artefactos históricos permanecen como estaban. La 212 y cualquier cambio de canal en rutas financieras requieren autorización expresa y recertificación. La aprobación institucional de políticas y productos, la validez de firmas, la autoridad de los representantes, el tratamiento de afiliaciones y las decisiones regulatorias de habilitación siguen fuera de esta validación técnica.

## Evidencia local

| Comprobación | Resultado |
| --- | --- |
| PostgreSQL completo v211 | 1848 aprobadas, 0 fallidas, 10 omitidas. Incluye P0 y Financial E2E sobre el backend con el snapshot restaurado; la prueba focal posterior volvió a ejecutar K6 con el rol runtime en un proceso separado. |
| PostgreSQL focal K5-B/K6 | 16 aprobadas, 0 fallidas, 0 omitidas. Trabajador canónico en proceso separado con rol runtime sin propiedad de tablas ni BYPASSRLS. |
| Ahorros con el perfil de casos condicionados | 36 aprobadas, 0 fallidas, 0 omitidas. Cubrió nueve omisiones del runner general. |
| SoD, incluidas 10 000 filas sintéticas | 11 aprobadas, 0 fallidas, 0 omitidas. Cubrió la décima omisión del runner general. |
| Barrido real de autorización, sucursal y cartera | 15 aprobadas, 0 fallidas, 0 omitidas |
| Verificadores de migración | Política de solo lectura v211 comprobada. 12 formas de escritura de prueba rechazadas. |
| Admin004 contra principal211 | 42/42 conexiones y controles PostgreSQL/HTTP/CLI. Restauración del par y exclusión de metadatos sensibles, PASS. |
| Mobile | 109 pruebas focales y `flutter analyze`, PASS. RED del nuevo caso empresarial demostrado antes de la corrección. |
| Backend y frontend | Backend 1229 aprobadas, 0 fallidas y 271 omitidas por perfil. Typecheck y `npm run verify` en frontend, PASS. |
| Navegadores | Preparación y retiro empresarial pasaron por separado, 6 casos Chromium y 2 WebKit. El retiro presenta los firmantes después de registrar la declaración de conflictos vigente en el flujo real. |

Los recorridos de preparación y retiro usan bases separadas: la preparación verifica el estado inicial y el retiro configura una política habilitada. El retiro utiliza el perfil `ACCOUNTS_UI_E2E=1` y la declaración de conflictos en el perfil del operador.

Las omisiones del runner general se mantienen registradas como tales. La ejecución independiente aporta evidencia para cada escenario condicionado sin convertirlo en una aprobación del runner general.
