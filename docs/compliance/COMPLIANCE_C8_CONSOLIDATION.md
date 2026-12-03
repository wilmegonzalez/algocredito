# Cumplimiento C8 — Consolidación del esquema 207

**Dictamen: GO técnico local para C8.** La cobertura regulatoria externa sigue pendiente.

C8 integra C1–C7 y K3 sobre el esquema 207, con la versión comercial 1.5.16. Conserva los baselines, los SQL históricos, Financial Core y Billing Core.

## Cambios

- Backend: el catálogo traduce las 23 guardas C5–C7. El informe anual filtra políticas por rango de fechas. El verificador estático había interpretado `FROM effective_from` dentro de `extract()` como referencia a una relación. El rango conserva el mismo ejercicio y PostgreSQL ejecuta el informe en las pruebas de C7.
- Verificación de despliegue: el catálogo complementario clasifica los verificadores 198, 199, 200 y 202 por nombre exacto y SHA-256. El ejecutor usa el catálogo y PostgreSQL impone solo lectura. Los nueve verificadores de fixtures mantienen su modo y no se ejecutan sobre datos reales. El ensayo de separación de Admin exige cada upgrade y verify, con preflight cuando existe.
- KYB: la pantalla de Políticas permite editar factores, opciones y bandas, y consultar las versiones en lenguaje legible. El editor reutiliza el contrato K3 y los controles de C2. PostgreSQL valida la definición y exige la aprobación independiente antes de que se use.
- Seguimiento: Mis tareas agrupa las revisiones KYC/KYB, fechas vigentes de revisión o de documentos de identidad y actividades asignadas del programa. Usa la fecha local de la institución y la fecha de aviso ya configurada. Notificaciones enlaza a esas tareas mediante un único aviso en pantalla. El estado se calcula al leer, con permiso de módulo, alcance RLS y cartera. El aviso carece de identidades, fechas, códigos de expediente, conteos de hallazgos y referencias a investigaciones o ROS. Los vencimientos confidenciales permanecen en sus áreas restringidas. No se usa correo, push ni outbox.
- UX: navegación por teclado en las pestañas, accesos desde el resumen, iconos diferenciados, enlaces de seguimiento al expediente KYC o KYB y cancelación de consultas obsoletas al cambiar de sección o expediente. K2 y K3 tienen empresas sintéticas distintas por navegador y los casos C5–C7 tienen sus propias semillas.
- Admin: el aprovisionamiento autoriza exclusivamente evaluar el predicado de RLS que protege los archivos de C5. El predicado niega el prefijo de investigaciones antes de consultar casos cuando el rol carece de SELECT sobre ellos. Permanecen las seis columnas de metadatos institucionales, el alcance documental y la denegación de `storage_key`, evidencias bancarias, investigaciones, ROS y tablas financieras. No se modifica Admin004.

## Límites

- ONU y UE siguen pendientes de las confirmaciones y configuraciones documentadas por C3. No se certificó presentación oficial por goAML ni formato de intercambio para ROS/RTE. Consultar [Screening](COMPLIANCE_C3_SCREENING.md) y [Reportes regulatorios](COMPLIANCE_C6_REGULATORY_REPORTING.md).
- La prueba de retención cubre roles ordinarios, guardas de base y detección de alteraciones. Un superusuario o quien controla la infraestructura queda fuera de esa garantía.
- Los ensayos son locales con datos sintéticos. C8 no activa políticas ni habilita fuentes externas.

## Evidencia local

| Verificación | Resultado |
| --- | --- |
| Backend, tipos y unitarias | Tipos correctos; 1.222 aprobadas, 0 fallos y 267 casos PostgreSQL reservados a su ejecución propia. |
| Frontend, `verify` y unitarias | Verificación correcta; 2.023 aprobadas, 0 fallos. |
| E2E de Cumplimiento, incluida la simulación AML | Chromium 18/18 y WebKit 6/6. |
| E2E de K2/K3 y editor KYB | Chromium 9/9 y WebKit 3/3. |
| E2E focal de Notificaciones y Mis tareas | Chromium 3/3 y WebKit 1/1. |
| PostgreSQL completo, incluidos los recorridos financieros | 1.812 aprobadas, 0 fallos y 10 casos de activación opcional ejecutados con sus arneses: Ahorros 36/36 y supervisión SoD 11/11. Los totales de los arneses incluyen casos repetidos. |
| PostgreSQL focal C2, C5, C6 y C7 | 24/24 usando el rol restringido en los casos con pruebas de denegación SQL. También se comprobó la frontera del runtime (7/7). |
| Esquema y restauración | Instalación limpia, reconstrucción desechable desde el historial, restauración v207 con RLS, y 64/64 rutas de baseline originales, con pruebas negativas de identidad y checksum. |
| Verificadores y contratos de despliegue | Matriz de migraciones aprobada; 165 verificadores de solo lectura y 9 de fixtures clasificados. Los nueve de fixtures se ejecutaron con datos sintéticos en su versión de origen. PostgreSQL bloqueó las 12 formas de escritura de la prueba. |
| Admin 184–207 | Esquema 207: 38/38 comprobaciones PostgreSQL, HTTP y CLI, rechazo de 208 y restauración del par. Linux: 52/52 pruebas con el custodio real. Permisos documentales: 19/19 en 202 y 19/19 en 207. |

Las suites de navegador usaron compilación de desarrollo, loopback y datos desechables. Los límites de peticiones aumentaron únicamente en el arnés compartido de estas pruebas para evitar 429 entre recorridos que usan la misma IP. En la muestra sintética, AML procesó 5.122 operaciones de 81 sujetos en tres lotes (247 ms). Con 30.000 cobros sintéticos, el informe SoD registró p95 de 29 ms. No se midió la capacidad productiva del nuevo aviso de tareas.

## Refinamiento visual sobre el esquema 212 — 2026-11-29

- Perfil y políticas, Screening y PEP, Monitoreo AML, Alertas e investigaciones, Reportes regulatorios y Programa anual comparten las pestañas de espacio de trabajo. Las pestañas tienen foco visible, navegación por teclado y paneles asociados. A 320 px las opciones permanecen visibles en filas.
- Se unificaron los estilos de formularios, filtros, paneles de detalle, estados e historiales. El catálogo de obligaciones y la bitácora usan las tablas del sistema. KYC y KYB muestran su contexto dentro de Cumplimiento y conservan los accesos a Cliente 360° y los retornos de apertura donde corresponden.
- Frontend `verify` y 2039/2039 pruebas unitarias. E2E del módulo 21/21 en Chromium y 7/7 en WebKit, incluidos los ejercicios AML y la revisión responsive. Expediente y matriz KYB 6/6 en Chromium y 2/2 en WebKit. La prueba visual cubrió temas claro y oscuro y anchos de 320, 375, 390, 768, 1024 y 1440 px. Los recorridos usaron instalaciones desechables con datos sintéticos.
- El cambio se limitó a Angular. Se conservan contratos API, permisos, reglas de negocio, Financial Core, Billing Core y esquema 212.

