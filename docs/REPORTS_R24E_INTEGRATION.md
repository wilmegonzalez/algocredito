# R2.4-E · Integración candidata 218–222

**Dictamen local · Certificación aplazada.** La integración de código y migraciones está en el
worktree R2.4-E. Falta generar el baseline y validar la composición en un
PostgreSQL desechable. La base persistente y el manifiesto predeterminado
siguen en 217.

## Candidatos integrados

| Versión | Alcance | Estado |
| --- | --- | --- |
| 218 | Grupos económicos y exposición por dimensión | Artefacto previo conservado. SHA-256 comprobado. |
| 219 | Tasación aprobada y cobertura efectiva de garantías | Artefacto previo conservado. SHA-256 comprobado. |
| 220 | Metodología y observaciones de cobranza | SQL conservado. Prueba de la cadena pendiente. |
| 221 | Importación y cruces de extractos con el mayor | Se añadió al candidato inédito una guarda de ejecución única por registro del ledger. La guarda y el registro final comparten transacción. No cambian los controles del extracto. |
| 222 | Historial prospectivo de obligaciones y revisiones aprobadas | SQL conservado. Requiere 221 real. |
| Admin004 | Contrato estático 184–222 | Provisiona exclusión de 14 tablas, 14 rutinas y una secuencia. El verificador de conexión detecta privilegios indebidos. Falta comprobar con el par real. |

El catálogo integrado conserva 64 entradas del visor y los 35 alcances
institucionales. La [matriz](REPORTS_R2_INSTITUTIONAL_MATRIX.md) identifica el
estado de cada uno. Un alcance funcional previo no acredita la composición
con el esquema 222.

El análisis del recálculo 222 confirmó que exige coincidencia de UUID de
cuota y préstamo para imputar principal. Si la FK fue anulada, recupera
el UUID persistido de la asignación. No deduce vínculos entre préstamos por
ordinal, importe o fechas. La imputación cruzada depende de una relación de
negocio comprobable. La evidencia prospectiva no reconstruye cortes históricos.

## Nueve resultados del control 220

| Grupo | Fallos reportados | Hallazgo y acción |
| --- | ---: | --- |
| Cuentas 2H | 2 subpruebas y su prueba raíz | La exportación de estados exige acceso a Reportes antes de probar cartera. Se actualizaron las credenciales de prueba y se conservó el negativo sin permiso. El escenario de escritura prepara su elegibilidad de oficial sin depender de otra subprueba. |
| PDF de desembolsos | 1 subprueba y su prueba raíz | La prueba esperaba separadores de presentación que el PDF de tabla ya no usa. La comparación comprueba todos los campos ordenados de las siete filas, reversos y resúmenes. |
| Evaluación crediticia | 3 subpruebas y su prueba raíz | El fixture envía sueldos manuales para una persona pese al contrato 215. El primer 400 impide crear las versiones necesarias y explica los 409 posteriores. E.1 ajustó la preparación sintética para registrar sueldo por la API de perfil y usar su versión en la evaluación. Quedan las aserciones de historial, anexos, permisos y montos. También se verifica el rechazo explícito del ingreso manual y se conserva el escenario previo a la disponibilidad del perfil. |

Los ajustes de pruebas en Cuentas y PDF requieren repetir el control 220 y
el candidato 222 con PostgreSQL. Los nueve resultados permanecen abiertos
hasta observar esa repetición.

## Ejecución de validación

| Control | Resultado |
| --- | --- |
| Backend completo | 1.182 PASS, 64 FAIL de infraestructura y 279 SKIP. |
| Backend focal, catálogos, formatos y reglas de migración | 57 PASS. Contrato del centro de tareas 3 PASS. |
| Frontend | Compilador Angular y verificación estática de tipos, permisos y arquitectura aprobados. Karma bloqueado en `127.0.0.1:9876`. |
| Baseline 222 por historial | El generador se detuvo en `initdb` con `shmget: Operation not permitted`. |
| PostgreSQL completo, P0 y volumen | El clúster desechable se detuvo en `initdb`. Los casos P0 HTTP están entre los fallos de escucha y no se completaron. |
| E2E Chromium y WebKit, incluido extracto bancario | Los runners se detuvieron en `initdb` antes de iniciar la aplicación. |
| Restauración, migraciones y compatibilidad | Los arneses reales necesitan el clúster desechable y, para certificar destino, un baseline 222. |
| Admin | Typecheck y 6 comprobaciones estáticas de contrato y preflight aprobadas. Separación real bloqueada en `initdb`. |

La ejecución en un entorno local autorizado debe permitir memoria compartida
PostgreSQL y puertos de escucha HTTP de pruebas. El socket de Docker local
denegó el acceso. La recertificación de Financial Core queda pendiente y
su inventario conserva el último corte registrado.

## R2.4-E.1 · Reintento de certificación

**NO GO.** La sonda HTTP devolvió `EPERM` en loopback. La inicialización de
PostgreSQL desechable falló en `shmget` y el socket de Docker denegó el acceso.
El control 220, el generador 222, PostgreSQL completo, migraciones y
compatibilidad se detuvieron en `initdb`. Los intentos E2E y Admin también
se detuvieron al crear el segmento de memoria compartida, con el código
`ENOSPC` de esa llamada. No se tocó la configuración del host.

El fixture de Evaluación crediticia usa la API del perfil para registrar
sueldo sintético cuando el esquema admite la función. Comprueba el rechazo
explícito de ingresos manuales, la versión y los importes del sueldo usado.
Conserva los escenarios de historial, anexos, autorización, concurrencia y
el cálculo por moneda del contrato anterior. Compila, pero el control 220
aún debe confirmar el ajuste. Los nueve resultados quedan abiertos.

Backend completo, 1.182 aprobadas, 64 fallos de infraestructura y 279
omitidas. Pasaron 24 pruebas focales de Evaluación, formatos y migraciones.
Pasaron TypeScript y la verificación estática de frontend. Karma falló
al abrir el puerto de prueba. Falta acreditar P0 HTTP, Financial E2E,
instalación limpia, restauración 222, Admin004/222 y volumen.

La matriz conserva los 35 alcances y enumera cada dependencia pendiente
de los 11 reportes parciales. Los requisitos de política institucional
y de evidencia financiera permanecen abiertos. La versión local
sigue en 217.


## Aplazamiento y continuidad de R3

Por instrucción del propietario se aplaza R2.4-E.1 mientras el entorno
impida iniciar PostgreSQL desechable o escuchar en loopback. La solicitud
de permisos ampliados fue rechazada por la política de la sesión antes
de ejecutar la comprobación. El aplazamiento no genera resultados nuevos.
El inventario de Financial Core conserva el último corte certificado.

| Comprobación pendiente | Evidencia que falta |
| --- | --- |
| Control 220 | Repetir los nueve resultados de Cuentas, PDF de desembolsos y Evaluación crediticia, incluidos los fixtures corregidos. |
| HTTP local | Repetir los 64 casos afectados por infraestructura y acreditar P0 de Contabilidad y Préstamos. |
| Historial y baseline 222 | Reconstruir desde el historial, validar la secuencia 218–222, instalación limpia, restauración y compatibilidad. |
| Regresión y recertificación | PostgreSQL focal y completo, backend y frontend en entorno funcional, P0-1 a P0-4 y Financial E2E. |
| Navegadores y volumen | Chromium y WebKit, concordancia entre pantalla, PDF, XLSX y CSV con datos poblados y volumen representativo. |
| Admin004 | Compatibilidad real con principal 222 y separación de privilegios del puente. |

El punto de partida para R3 es el [inventario de candidatos y fuentes](REPORTS_R1_ARCHITECTURE.md#r3--diez-candidatos-y-trabajos-diferidos)
junto con la [matriz R2](REPORTS_R2_INSTITUTIONAL_MATRIX.md). El esquema 217
sigue siendo la referencia verificada. Clasificar cada propuesta de R3
según su fuente y dependencia real de 218–222. Los trabajos independientes
pueden partir de 217. Cuando un reporte dependa de un contrato candidato,
dejar pendiente la validación correspondiente. Conservar los candidatos
y las pruebas en el worktree de integración para reanudar la certificación.
