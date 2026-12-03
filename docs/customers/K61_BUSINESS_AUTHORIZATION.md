# K6.1 · Autorización de operaciones empresariales

**GO técnico local de K0–K6.1 sobre el esquema 212.** Financial Core recertificado para el alcance autorizado. La habilitación institucional sigue sujeta a las condiciones indicadas al final.

## Alcance autorizado

La intervención del Financial Core se limita a los tres hallazgos de la
[consolidación K6 sobre 211](K6_BUSINESS_CUSTOMERS_CONSOLIDATION.md).
La migración incremental 212 añade una huella a la constancia de autorización
y modifica las guardas. Cálculos, repartos, saldos, asientos, precios y Billing Core
conservan sus contratos. Los objetos y artefactos históricos se conservan. Se verificaron las huellas de los baselines 211 y 212 y la huella previa de la migración 211.

| Hallazgo de 211 | Control implementado en 212 |
| --- | --- |
| La lectura ampliada dependía de un ajuste de sesión. | Las guardas de lectura utilizan la identidad efectiva del propietario en funciones acotadas, con ruta de búsqueda fija y verificación de empresa. La ACL impide invocar directamente los lectores internos desde runtime; el trabajador conserva el predicado de elegibilidad del mandato. FORCE RLS conserva el alcance ordinario. La ejecución de las funciones restaura la identidad al salir, también ante excepciones. |
| Una constancia del mismo importe y tipo podía corresponder a otra operación. | El débito consume la constancia de su referencia exacta, una sola vez y dentro de la misma transacción. La comprobación diferida exige el registro canónico y los enlaces a movimientos, cuenta, titular, moneda, importe, destino o préstamo, mandato y huella de la solicitud. Se conserva el control optimista de versión de la operación y el bloqueo de firmantes y poderes. Un cierre exige su propia constancia y el vínculo con la devolución, si corresponde. Las solicitudes históricas aún pendientes se ejecutan a través de su registro canónico. Las constancias históricas no se reescriben. |
| La interfaz Mobile ocultaba acciones sin una restricción del canal equivalente en la API. | El middleware resuelve el canal desde la sesión persistida que acaba de validar con DPoP. Los controladores empresariales de preparación y las guardas sobre registros operativos rechazan escrituras provenientes de esa sesión, incluso por rutas que reciben la referencia de un reverso, un mandato o un expediente. Los encabezados, el agente de usuario y el claim de canal de un token no sustituyen la sesión persistida. |

La restricción clasifica la sesión autenticada. DPoP acredita posesión de la clave de
esa sesión. La clasificación no es una certificación de que una sesión Web se
originó físicamente en un navegador. La custodia de las credenciales del rol
SQL de aplicación sigue siendo parte de la frontera de confianza del sistema.

El puente de Admin004 conserva el rango histórico y admite 212. La configuración
del puente vuelve a retirar el permiso público de las funciones acotadas después
de una restauración sin ACL. La activación rechaza permisos SQL accidentales de
lectura de la nueva huella o de ejecución de los predicados de lectura. Se
conservan las seis columnas de metadatos documentales y su alcance autorizado.

## Validación local

| Verificación | Resultado |
| --- | --- |
| PostgreSQL completo | 1850 aprobadas, 0 fallidas y 10 omitidas. Los 212 archivos del runner habitual se ejecutaron una vez cada uno en seis clústeres desechables independientes. |
| PostgreSQL focal K5-B/K6.1 y frontera de autoridad | 25/25 (18 de operaciones empresariales y 7 de frontera). Incluye consumo indebido rechazado, rol runtime sin lectura ampliada, restauración de identidad, ahorro y cobro canónico, doble envío, reintentos, revocación concurrente y rollback. |
| HTTP de Mobile | Consulta 200; transferencia, solicitud de reverso por referencia y escritura en análisis empresarial 403. Caso sintético con DPoP, sesión persistida Mobile y claim/encabezado de canal discrepantes. Autenticación, alcance y autorización por separado: 17/17. |
| Backend | Typecheck aprobado. Unitarias 1230 aprobadas, 0 fallidas y 271 omitidas por el perfil sin PostgreSQL. |
| Frontend | `npm run verify` aprobado. Chrome Headless 2039/2039. |
| Navegadores WebApp | Chromium 6/6 y WebKit 2/2 en preparación, apertura bloqueada por defecto y retiro con firmantes. |
| Mobile | `flutter analyze --no-pub` sin hallazgos y 470 pruebas aprobadas; sin dispositivos físicos. |
| P0 y Financial E2E focal | 93/93 sobre 211 → 212. |
| Ahorros extendido y SoD | 36/36 y 11/11 en perfiles separados para cubrir las omisiones condicionadas del runner general. |
| Migraciones y restauración | Historia completa y restore del baseline 212. Instalación limpia, 209/210/211 → 212 y repetición 212 → 212 con preservación de datos y RLS. Historia original y ledger anterior a 082 actualizados. Matriz histórica, equivalencia estructural, modos rolling/maintenance, rollback SQL e intentos incompatibles comprobados. |
| Admin | Contrato y preflight, 43/43 comprobaciones PostgreSQL/HTTP/CLI, 19/19 documentales, 65/65 en Linux con custodio Unix, 4/4 en Chromium/WebKit y restauración del par. Verificación de compatibilidad con 211: 41/41. |

El primer runner completo detectó una diferencia en el inventario de funciones
`SECURITY DEFINER` (falló la comprobación y su suite contenedora).
Se retiró el EXECUTE directo del runtime sobre tres funciones disparadoras.
El inventario incorpora únicamente el predicado de mandato que invoca el
trabajador. La comprobación conserva sus aserciones sobre permisos y ruta de
búsqueda fija. La repetición completa y la restauración con la ACL final pasaron.

## Condiciones de habilitación

La capacidad empresarial permanece deshabilitada por defecto. Las afiliaciones
empresariales y transferencias externas no autorizadas permanecen bloqueadas.
La habilitación para una entidad exige política independiente aprobada,
productos admitidos, expedientes y facultades vigentes, y validación
institucional de contratos y evidencias de firma. Este trabajo no autoriza una
habilitación real ni acredita el cumplimiento regulatorio de una institución.
