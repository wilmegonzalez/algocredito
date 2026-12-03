# Clasificación de fallos preexistentes de backend

El control se ejecutó sobre un worktree con el estado compartido previo al
candidato. Resultado de referencia, 1.169 aprobadas, 67 fallidas y 274 omitidas.

| Grupo | Archivo | Fallos |
| --- | --- | ---: |
| Aserción | `audit-sections.test.ts` | 1 |
| Aserción | `customer-accounts.test.ts` | 1 |
| Aserción | `error-catalog.test.ts` | 1 |
| EPERM al escuchar | `algoback-client.test.ts` | 37 |
| EPERM al escuchar | `auth-rate-limit.test.ts` | 1 |
| EPERM al escuchar | `capacity-transport.test.ts` | 1 |
| EPERM al escuchar | `compliance-queue-routing.test.ts` | 2 |
| EPERM al escuchar | `email-smtp.test.ts` | 3 |
| EPERM al escuchar | `institution-evidence-channel.test.ts` | 1 |
| EPERM al escuchar | `mvp-public-availability.test.ts` | 1 |
| EPERM al escuchar | `platform-mail-recovery.test.ts` | 3 |
| Servidor sin arrancar | `accounting-core-authorization.test.ts` | 1 |
| Servidor sin arrancar | `accounts-configuration-permissions.test.ts` | 1 |
| Servidor sin arrancar | `collections-operations-authorization.test.ts` | 1 |
| Servidor sin arrancar | `customer-accounts-rbac-matrix.test.ts` | 2 |
| Servidor sin arrancar | `customer-accounts.test.ts` | 2 |
| Servidor sin arrancar | `guarantors-collateral-contract.test.ts` | 1 |
| Servidor sin arrancar | `internal-platform-auth.test.ts` | 6 |
| Servidor sin arrancar | `loan-core-authorization.test.ts` | 1 |

Los 49 fallos de escucha incluyen el socket Unix de evidencias. Otros 15
reportan que el servidor de prueba quedó sin arranque. Dentro de esos bloqueos,
P0-3 de Contabilidad y P0 de Préstamos pierden su evidencia HTTP de RBAC. También
requieren repetir las matrices de permisos de Cuentas, Cobranza y Garantías.
Los 37 casos de AlgoBack verifican otro dominio.

## Cierre de las tres aserciones en R2.4-D.2

| Aserción original | Causa e impacto | Resultado focal |
| --- | --- | --- |
| Inventario de Cuentas, 187 frente a 188 | La expectativa ya contaba la consulta de firmantes K5-B. Faltaba la exportación CSV/XLSX de un estado de cuenta emitido. Es un GET con `accounts.view`, `reports.view`, `reports.export` y alcance del estado por ID. La descarga conserva auditoría y usa el snapshot emitido. El inventario ahora exige 188 combinaciones únicas, el encadenamiento exacto de permisos y todas las comprobaciones financieras previas. | PASS |
| Nueve acciones de auditoría sin etiqueta | Estados de cuenta y Reportes podían mostrar identificadores técnicos. Se añadieron etiquetas de interfaz. La prueba cubre la presentación. | PASS |
| Once mensajes de guardas ausentes | El catálogo omitía códigos de Cumplimiento y Reportes, incluidos prerrequisitos de migración. Se añadieron los mensajes, con los códigos y condiciones SQL históricos intactos. La aserción verifica cobertura del catálogo y no mide por sí sola la traducción HTTP de todos los SQLSTATE. | PASS |

Durante la revisión del candidato también se detectó que el middleware podía
tratar las guardas `23514` del 221 como errores 500. Ahora los códigos de
extractos que levanta el candidato conservan su identificador de dominio y
responden como conflictos legibles. La prueba focal coteja el SQL candidato
y comprueba el contrato HTTP de cada código mediante el manejador.

## Ejecución de R2.4-D.2 — 2026-11-30

El backend completo registró 1.181 aprobadas, 64 fallidas y 275 omitidas.
Comparados por nombre con el control, los 64 fallos coinciden con los de
infraestructura y desaparecen exactamente las tres aserciones anteriores.
Las pruebas P0 de autorización HTTP de Contabilidad y Préstamos se intentaron
también por separado. Ambas quedaron bloqueadas antes de enviar peticiones.
El P0-3 de Contabilidad conserva las 52 acciones originales y cubre las tres
escrituras nuevas.

PostgreSQL focal, E2E y PostgreSQL completo se detuvieron en `initdb` por
`shmget: Operation not permitted`. El socket local de Docker también denegó
el acceso. No hubo arranque de un clúster ni se ejercieron sus controles.
Los formatos CSV, XLSX y PDF pasaron con el mismo registro sintético en
la prueba de exportación. El recorrido E2E compara la partida aprobada
en pantalla y en los archivos descargados cuando la infraestructura esté
disponible.

El inventario estático de Cuentas y las pruebas de presentación quedan
verificados. Las pruebas pendientes de base de datos, E2E y autorización
protegida impiden registrar un nuevo corte de recertificación.
