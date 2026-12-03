# C7 — Programa y gobierno de cumplimiento

Reserva de coordinación local: principal 204 para C7, sucesor del baseline 203. K2 debe comprobar la reserva antes de asignar su versión. La corrección de verify 135, si exige cambios SQL, necesita una versión nueva e independiente. No se encontró una reserva posterior a 203 en el árbol principal ni en el worktree KYB al abrir esta fase.

## Operación

**Cumplimiento → Programa anual** centraliza el plan por ejercicio, sus objetivos, responsables, fechas, calendario e informe de gestión. Cada ejercicio admite un programa anual. La publicación del programa y de una obligación requiere aprobación independiente. Las nuevas versiones conservan lo publicado y la ficha permite consultar el último texto aprobado mientras se prepara otro.

- **Obligaciones.** Un registro anual se vincula con una obligación legal o sectorial ya verificada en C1 y un perfil regulatorio vigente al que le aplique. La institución documenta el fundamento, la periodicidad, las fechas y el respaldo. El programa puede enlazar políticas C1 aprobadas. No se publican reglas sectoriales ni plazos por defecto.
- **Calendario.** Actividades y revisiones aparecen por fecha, con filtros de año, mes, tipo y estado. Los indicadores de plazo usan la fecha institucional y la fecha de recordatorio que se configuró para el registro. Las fechas recurrentes se programan como actividades explícitas.
- **Capacitación.** El registro documenta responsables, fechas, asistentes, ausencias, excusas, evaluaciones y evidencia. El listado muestra el último resultado por participante y el historial conserva las rectificaciones. Se admite a miembros activos de la institución.
- **Controles.** Se registran responsables, periodicidad, pruebas documentadas y un resultado de efectividad, parcial o inefectividad. El cierre requiere resultado, evidencia de la versión vigente y validación por otra persona.
- **Hallazgos de gobierno y remediación.** Un hallazgo se vincula al programa o a un control. Cada plan tiene responsable, fecha, resultado, evidencia y validación. El hallazgo solo se cierra cuando sus remediaciones están validadas.
- **Gerencia y oficial.** El informe interno muestra totales por tipo y estado, vencimientos y políticas del período. Se puede descargar como JSON. Un operador autorizado también puede descargar el índice de evidencias con huellas SHA-256. El índice no transporta archivos. Cada archivo sigue sujeto a consulta autorizada y verificación de huella con el componente de evidencias existente.

El alcance jurídico de referencia es el art. 34 de la Ley 155-17. Exige a los sujetos obligados un programa basado en riesgo, capacitación permanente y auditoría externa de efectividad. C7 registra la planificación y el seguimiento institucional. Los procedimientos, periodicidades, requisitos del supervisor y designación de auditor externo requieren fundamento para cada institución. [Texto oficial de la Ley 155-17](https://incabide.gob.do/phocadownload/SobreNosotros/MarcoLegal/Leyes/LEY_155-17.pdf).

## Permisos y custodia

| Facultad | Permiso |
| --- | --- |
| Consultar programa, calendario e informe de gestión | `compliance.view` y alcance institucional de todas las sucursales |
| Preparar, programar, registrar resultados, adjuntar evidencias y descargar su índice | `compliance.program.manage` explícito |
| Publicar, devolver y validar cierres | `compliance.program.review` explícito y revisión independiente |

El comodín del Owner permite consultar gobierno según su alcance, pero no concede los permisos de gestión y revisión. Los nuevos objetos tienen RLS forzada por empresa y alcance institucional. PostgreSQL conserva el historial, exige la revisión esperada, aplica SoD e impide cerrar hallazgos con planes pendientes. Cada mutación escribe en la bitácora encadenada de C1. La descarga de evidencia reutiliza la custodia privada, la validación de archivo, la huella y el registro de acceso.

Las consultas de gerencia leen únicamente tablas del programa y agregados de políticas. No leen ni agregan coincidencias, investigaciones, órdenes, reportes regulatorios o ROS. El puente Admin no recibe acceso a las tablas C7. Las limitaciones de superusuarios y custodia de infraestructura siguen siendo las de C1.

## Migración y coordinación

La serie principal avanza de 203 a **204**. La migración añade dos tablas de solo inserción, los controles de alcance y los eventos, y admite `PROGRAM_ITEM` como origen de la evidencia existente. No se cambiaron los archivos históricos, incluido verify 135. No se encontró una reserva coincidente en el worktree KYB ni un chat identificable para K2 o verify 135. La reserva se dejó en la documentación compartida. Admin004 admite 184–204 y rechaza 205. La versión comercial se conserva.

Se ajustó el comprobador unitario de idempotencia. Confundía el `END;` de una expresión `CASE` dentro de PL/pgSQL con un cierre de transacción. El nuevo caso de prueba conserva el rechazo de un `END;` ejecutable fuera del cuerpo de función. El SQL 204 y el verify 135 se conservaron byte a byte.

## Pruebas y límites

- PostgreSQL C7 6/6 con rol runtime. Incluye publicación, revisiones, aislamiento, evidencia, capacitación, pruebas de efectividad, cierre de remediaciones, calendario y bitácora. El arnés es `bash deployment/tests/compliance-program-local.test.sh`.
- Regresión focal C5/C6 en v204, 10/10. Con investigaciones y ROS sintéticos presentes, el informe C7 para Owner conserva exclusivamente los agregados de gobierno.
- Pruebas unitarias e integridad de migraciones 22/22. TypeScript, `frontend verify` y plantillas Angular verificadas sin emisión.
- Chromium 3/3 (escritorio, tableta y móvil) y WebKit 1/1 (móvil), con API real y datos desechables. El escenario prepara un plan, adjunta evidencia, somete la revisión y valida calendario e informe para Owner.
- Actualización 203 → 204, reaplicación 204, instalación limpia y restauración. Admin PostgreSQL/HTTP/CLI 37/37, preflight 5/5 y comprobación de manifiestos 15/15, con restauración de un par y denegación de una concesión de columna accidental. Las rutas históricas anteriores se apoyan en evidencia previa hasta 203 y el tramo focal a 204.
- Las suites extensas se reservan para C8. El calendario no envía notificaciones externas ni genera recurrencias automáticamente. El índice de auditoría reúne huellas y metadatos, y una auditoría externa formal se realiza fuera del producto.
