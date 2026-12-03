# C3 · Screening y personas expuestas políticamente

## Operación

Cumplimiento tiene un grupo propio en el menú. **Expedientes KYC** reúne la preparación, revisión independiente, evaluación C2 y documentación. Clientes y Cuentas muestran el resumen autorizado y enlazan al expediente. Las rutas anteriores redirigen al mismo expediente y los contratos de lectura y escritura que utiliza Mobile siguen vigentes.

En **Screening y PEP**, busca un cliente, ábrelo o selecciona hasta 25 para una consulta. El historial conserva las fuentes consultadas y permite revisar coincidencias pendientes. Una coincidencia indica señales compartidas y requiere investigación. «Consulta incompleta» puede aparecer junto con coincidencias. «Sin coincidencias» exige fuentes configuradas, disponibles y actualizadas, además de una consulta sin truncamiento.

La búsqueda compara nombre completo, alias, versiones normalizadas, similitud por trigramas, transliteración cirílica y griega, y números de documento normalizados. Nacionalidad y fecha exacta corroboran la revisión cuando se conocen. El sistema actual no tiene una fecha de nacimiento canónica. La consulta individual admite una fecha verificada opcional y los lotes y tareas periódicas omiten esa señal. Las fechas parciales, variantes no cubiertas de escritura y documentos ausentes requieren evaluación humana.

Las decisiones de coincidencias son «Falso positivo» y «Remitir a investigación». Exigen justificación, otro actor y una declaración de conflictos vigente. PEP permite registrar observación, fuente, justificación y, cuando existe y está autorizada, un documento de identidad del expediente. La clasificación del KYC sigue su flujo independiente. Los documentos de ingresos, origen de fondos, actividad económica y debida diligencia se adjuntan a la versión del perfil mediante el servicio documental de C1.

## Fuentes oficiales y activación

| Fuente | Alcance comprobado | Condición de uso |
| --- | --- | --- |
| OFAC SDN y no SDN | Las dos publicaciones XML oficiales respondieron. El lector validó 19 629 y 486 registros, respectivamente, en la consulta pública del 25 de noviembre de 2026. | El FAQ oficial permite usar los datos a cualquier persona. Habilitación operativa mediante `COMPLIANCE_SCREENING_SYNC=1`. [Publicaciones](https://ofac.treasury.gov/sanctions-list-service) · [FAQ de OFAC](https://ofac.treasury.gov/sdn-list-data-formats-data-schemas/frequently-asked-questions-on-advanced-sanctions-list-standard) |
| Consejo de Seguridad de la ONU | XML oficial de individuos y entidades. El lector se probó con datos sintéticos. El enlace oficial entrega el archivo mediante una redirección con vigencia. | La disponibilidad pública del XML y su propósito automatizado no acreditan por sí solos reutilización comercial. La fuente permanece en «Licencia pendiente» hasta documentar autorización aplicable y confirmar `COMPLIANCE_SCREENING_UN_REUSE_CONFIRMED=1`. [Lista](https://main.un.org/securitycouncil/en/content/un-sc-consolidated-list) · [Términos](https://www.un.org/en/about-us/terms-of-use/) |
| Unión Europea | Lista consolidada de sanciones financieras de la Comisión. Lector probado con datos sintéticos. La URL del exportador rechazó el acceso sin token. | La Decisión 2011/833/UE contempla reutilización comercial dentro de su ámbito, con condiciones de atribución, restricciones y protección de datos. Confirmar los términos específicos del conjunto y del acceso antes de fijar `COMPLIANCE_SCREENING_EU_REUSE_CONFIRMED=1` y aprovisionar `COMPLIANCE_SCREENING_EU_TOKEN`. [Catálogo](https://data.europa.eu/data/datasets/consolidated-list-of-persons-groups-and-entities-subject-to-eu-financial-sanctions?locale=en) · [Decisión](https://eur-lex.europa.eu/legal-content/ES/TXT/?uri=CELEX:32011D0833) |

El sincronizador descarga listas públicas hacia la instalación. Los datos del cliente se comparan localmente. HTTPS, orígenes y archivos permitidos, máximo de redirecciones, límites de bytes, XML estricto sin DTD, unicidad de registros y verificación del conteo publicado de OFAC protegen la importación. Se conserva una huella SHA-256 del contenido recibido para identificación y deduplicación. La huella local no equivale a una firma del proveedor. Una réplica sincroniza cada fuente a la vez, con reintentos progresivos y reutilización marcada de la última versión válida. El umbral técnico de frescura es de 24 horas desde la última descarga válida, con consultas normales a la fuente cada 6 horas.

## Política y permisos

- Lectura de screening requiere `compliance.screening.view` y `clients.compliance.view`. Ejecución y revisión usan `compliance.screening.run` y `compliance.screening.review`, respectivamente. PEP manual usa `compliance.pep.manage`; la revisión de alta gerencia usa `compliance.pep.approve`. Los roles ordinarios no reciben estos permisos por defecto.
- Las verificaciones periódicas requieren `COMPLIANCE_SCREENING_PERIODIC=1`, política SANCTIONS vigente con código `C3-SCREENING-SCHEDULE`, evidencia y aprobación independiente. El contenido usa `{"schema":"screening-schedule-v1","intervalDays":14,"clientIds":["uuid"]}`. El intervalo de este ejemplo es sintético. La institución aporta su intervalo y su selección de hasta 25 clientes. La tarea revalida al patrocinador, la visibilidad de cada cliente y la vigencia de la política.
- Para alta gerencia se reutiliza el circuito de C1. La institución aporta política DUE_DILIGENCE con código `C3-PEP-HIGH-MANAGEMENT`, aprobación independiente, evidencia y contenido `{"schema":"pep-management-v1","approvers":["uuid"]}`. Cada decisión exige una persona distinta del autor, permiso, inclusión en la política vigente y declaración de conflictos. Una revocación impide nuevas decisiones y conserva el historial. La autoridad y el fundamento normativo de alta gerencia deben ser aportados por la institución.
- Se define la interfaz `PepConnector` para proveedores opcionales. Ningún conector comercial se ejecuta y no se configura una autorización externa por defecto.

## Persistencia y controles

La migración **199** añade versiones y disponibilidad de fuentes, verificaciones, revisiones e historial PEP. Preserva 197–198 y sus artefactos. Las tablas de resultados aplican RLS forzado, referencias de tenant y conservación de registros. El API conserva los filtros de sucursal y cartera. PostgreSQL verifica identidad, permisos, vigencia de política, separación de actor y revisión y el ámbito del cliente al escribir. Los eventos se guardan transaccionalmente en la bitácora de C1. Admin004 admite 184–199 mediante su contrato explícito y el puente sigue excluyendo las tablas de Cumplimiento.

C3 verifica personas naturales registradas como clientes. KYB, beneficiarios finales, personas no registradas como clientes y monitoreo de transacciones quedan fuera de esta etapa. Los resultados necesitan revisión humana y no alteran estados financieros ni inician congelamientos.

## Verificación local y estado

- Migración 198 → 199, replay, restore limpio e instalación desechable. 59 rutas de baseline documentadas, con datos de muestra conservados, runtime restringido y negativos de integridad. [Evidencia de compatibilidad](../../deployment/reports/baseline-compatibility-evidence-v199.json).
- PostgreSQL integrado 1 747 aprobadas, 0 fallos, 10 omitidas por condiciones de la suite. Corrida C3 ampliada 9/9, incluidas política PEP y revocación, tareas periódicas, paginación, deduplicación y recuperación de fuentes simuladas, reejecución concurrente, SoD y aislamiento.
- Backend 1 202 aprobadas, 0 fallos y 261 omitidas condicionales. Frontend 1 999/1 999 y `npm run verify` aprobado. Chromium 9/9 en escritorio, tableta y móvil y WebKit móvil 3/3 con datos sintéticos. Admin 33/33 en PostgreSQL, HTTP y CLI, con restauración del par y rechazo del esquema 200.
- El acceso real a OFAC se limitó a descargar los archivos públicos; las verificaciones de clientes se probaron en local. ONU y UE quedan pendientes de confirmación documental y prueba operativa. No hay cobertura completa de producción ni activación regulatoria certificada.
