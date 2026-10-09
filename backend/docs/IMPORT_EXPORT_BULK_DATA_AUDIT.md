# Auditoría de importación, exportación y datos masivos

Fecha: 2026-10-08. Producto 1.3.16, schema del repositorio 149 (sin migración
nueva en esta tarea). Financial Core **PROTECTED**: no se modificó ninguna regla
financiera. Sin commit, push, tag ni deploy.

Esta auditoría revisa cómo AlgoCrédito recibe archivos, exporta datos y procesa
operaciones masivas, con el criterio existing-first: inventariar la autoridad
real de cada capacidad, reproducir un defecto antes de corregirlo y no crear
motores, permisos ni plataformas nuevas.

## A. Baseline

| Elemento | Estado |
| --- | --- |
| Producto | 1.3.16 (`backend/package.json`) |
| Schema del repositorio | 149; baseline `algocredito_baseline_v149.backup`; `EXPECTED_SCHEMA_VERSION` 149 |
| Schema de prueba | Clúster desechable restaurado desde el baseline v149 vigente (checksum verificado) |
| Base local persistente | No inspeccionada ni modificada: el rol del sistema no tiene login y la tarea no autoriza tocarla. `PROJECT_STATE` registra 148 |
| Working tree | Dirty por tareas anteriores y paralelas (≈235 rutas); esta tarea solo añade los archivos de la sección R |
| Financial Core | PROTECTED; semántica financiera sin cambios |

## B. Arquitectura existente

- **Importación de datos:** no existe. Ningún endpoint, servicio ni pantalla
  recibe CSV, XLSX ni otro formato tabular para crear o modificar clientes,
  préstamos, pagos, Caja, asientos o garantías. El extracto bancario de la
  conciliación se registra como fecha y saldo (JSON), no como archivo.
- **Recepción de archivos:** documentos binarios (PDF, JPEG, PNG) de clientes,
  contratos y documentos de préstamo, garantías, evidencia de Caja y
  expedientes de empleados. Todos pasan por `shared/secure-file-storage.ts`.
- **Exportación:**
  - catálogo `/exports` (CSV);
  - reportes detallados (`/reports/:code/export`, XLSX y PDF);
  - resumen general de reportes (CSV y PDF);
  - estados financieros (XLSX y PDF);
  - lote contable (CSV);
  - formatos fiscales 606/607/608/609/IR-2 (TXT con huella);
  - cierre diario de Caja (CSV);
  - cartera segmentada (CSV);
  - nómina (XLSX y PDF) y volantes (PDF);
  - documentos: recibos, contratos, amortización, documentos de workout y archivos almacenados.
- **CSV:** un único formateador, `csvCell`/`csvReportCell` en
  `exports/export-catalog.ts`, usado por todos los productores CSV.
- **XLSX:** un único escritor, `createDetailedReportXlsx` en
  `reports/report-export.service.ts` (celdas de texto `inlineStr`, nunca
  fórmulas), compartido por reportes, estados financieros y nómina.
- **PDF:** `shared/modern-pdf.ts` y renderizadores propios de recibo,
  contrato y amortización.
- **Procesamiento masivo:**
  - cola de trabajos en proceso (`job-worker.service.ts`, `SKIP LOCKED`):
    `RECONCILIATION_SCAN` (solo registra hallazgos), `LOAN_ACCOUNTING_RUN`
    (motor contable certificado P0-3, clave de corrida) y `ALGOBACK_PROVISIONING`;
  - comprobantes fiscales desde cobros pendientes;
  - reconstrucción contable por lotes (144).
  No hay exportaciones asíncronas ni enlaces de descarga diferidos.
- **Almacenamiento de archivos:** disco privado bajo `FILE_STORAGE_ROOT`, clave
  `tenant/xx/uuid.ext` validada por patrón, directorios 0700 y archivos 0600,
  subida a `.incoming` y renombrado tras el antivirus. Las exportaciones se
  generan en memoria; no hay archivos temporales de exportación.
- **Autorización:** permisos existentes por conjunto (`clients.view`,
  `loans.view`, `payments.view`, `collections.view`, `team.view`,
  `reconciliation.view`, `reports.export`, `accounting.export`,
  `fiscal.reports.export`, `portfolio.export`), `sensitive.export` para datos
  personales completos, sucursal por contexto y RLS, y cartera asignada.
- **Auditoría:** `DATA_EXPORTED` (catálogo y cartera), `REPORT_EXPORTED`
  (reportes y estados), `ACCOUNTING_EXPORT_CREATED`, `FISCAL_REPORT_EXPORTED`,
  `LOAN_AMORTIZATION_EXPORTED`, descargas de contratos, documentos, workouts y
  volantes.

## C. Existing-first

- **Reutilizado:** `maskSensitive` y `sensitive.export` del catálogo, la regla
  de archivo de clientes (`canReadArchivedClients`), el formateador
  `csvReportCell` (DIS-03, REP), el importe del hecho de desembolso de DIS-03
  y las funciones de diario y mayor existentes.
- **Extendido:** el catálogo de reportes marca columnas sensibles; los filtros
  detallados llevan el permiso de lectura de archivados; tres conjuntos de
  `/exports` declaran su moneda.
- **Corregido:** EXP-01 a EXP-06 (sección P).
- **Creado:** solo pruebas (`postgres-data-export-integrity.test.ts`,
  `data-export-integrity.test.ts`). Ningún motor, permiso, tabla ni migración.

## D. Matriz de capacidades

| Dominio | Operación | Formato | Fuente | Autorización | Alcance | Validación | Auditoría | Estado | Riesgo |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Clientes | `/exports CLIENTS` | CSV | `clients` | `clients.view`; datos completos con `sensitive.export` | Empresa (RLS), sucursal, cartera, archivados | Catálogo, tope 5000 | `DATA_EXPORTED` | EXISTS AND WORKS | Bajo |
| Clientes | Reportes CLIENTS / ACTIVE / DELINQUENT | XLSX, PDF | `clientDetailQuery` | `reports.view` + `reports.export` | Empresa, sucursal, cartera; archivados con permiso de archivo | Zod | `REPORT_EXPORTED` con `sensitiveIncluded` | CORREGIDO (EXP-01, EXP-02) | Bajo |
| Préstamos | `/exports LOANS` | CSV | `loans` | `loans.view` | Empresa, sucursal, cartera, archivados | Tope 5000 | `DATA_EXPORTED` | EXISTS AND WORKS | Bajo |
| Préstamos | Reportes de cartera, cuotas, aging, proyección, saldos | XLSX, PDF | `reports.repository` (REP-01..10) | `reports.export` | Empresa, sucursal, cartera | Zod | `REPORT_EXPORTED` | EXISTS AND WORKS | Bajo |
| Préstamos | Amortización, contrato, documentos | PDF | Servicios de préstamo y contratos | Permisos del préstamo | Préstamo visible | — | Eventos de descarga | EXISTS AND WORKS | Bajo |
| Pagos | `/exports PAYMENTS`, reportes de cobros | CSV, XLSX, PDF | `payments` | `payments.view` | Empresa, sucursal de cobro, cartera | — | Sí | EXISTS AND WORKS | Bajo |
| Pagos | Recibo | PDF | Snapshot del recibo | `payments.view` | Pago visible | — | No (reimpresión) | EXISTS AND WORKS | Bajo |
| Cobranza | `/exports OVERDUE_INSTALLMENTS`, `PAYMENT_PROMISES` | CSV | `installments`, `payment_promises` | `collections.view` | Empresa, sucursal, cartera, archivados | — | `DATA_EXPORTED` | CORREGIDO (EXP-04) | Bajo |
| Desembolsos | `/exports DISBURSEMENTS` | CSV | `loan_disbursements` | `loans.view` | Empresa, sucursal, cartera | — | `DATA_EXPORTED` | CORREGIDO (EXP-03) | Bajo |
| Desembolsos | Reporte DISBURSEMENTS (DIS-03) | XLSX, PDF | Hecho de desembolso | `reports.export` | Igual | — | Sí | EXISTS AND WORKS | Bajo |
| Caja | Cierre diario | CSV | Resumen de Caja | `cash.reports.view` | Sucursal | — | No | EXISTS AND WORKS | Bajo |
| Caja | Reportes CASH_MOVEMENTS, CASH_REGISTERS | XLSX, PDF | REP-06 | `reports.export` | Sucursal | — | Sí | EXISTS AND WORKS | Bajo |
| Contabilidad | Lote de exportación | CSV | `accounting_journal_entries` | `accounting.export` | Sucursal por fila (RLS + aserción) | Una moneda por lote | Creación sí, descarga no | EXISTS AND WORKS | Bajo |
| Contabilidad | Estados financieros, diario y mayor | XLSX, PDF | Diario asentado (143) | `accounting.export` | Empresa o sucursal | Zod | `REPORT_EXPORTED` | CORREGIDO (EXP-05) | Bajo |
| Fiscal | 606/607/608/609/IR-2 | TXT | Comprobantes fiscales | `fiscal.reports.export` | Toda la empresa | Validación bloqueante, versión, SHA-256 | `FISCAL_REPORT_EXPORTED` | EXISTS AND WORKS | Bajo |
| Cartera | Cartera segmentada | CSV | `portfolio-management` | `portfolio.export` | Cartera asignada | Tope 10 000 (413) | `DATA_EXPORTED` | EXISTS AND WORKS | Bajo |
| Nómina | Período y volante | XLSX, PDF | Nómina | Permisos de nómina | Empresa (Nómina y Empleados no aplican alcance de sucursal; decisión pendiente, ver la auditoría RBAC) | — | Volante sí, período no | EXISTS AND WORKS | Bajo |
| Usuarios / roles | `/exports USERS` | CSV | `memberships` | `team.view` | Sucursal principal | Sin secretos ni hashes | `DATA_EXPORTED` | EXISTS AND WORKS | Bajo |
| Conciliación | `/exports RECONCILIATION_FINDINGS` | CSV | Hallazgos | `reconciliation.view` | Empresa, sucursal | — | `DATA_EXPORTED` | CORREGIDO (EXP-04, EXP-06) | Bajo |
| Bitácora | Exportación | — | — | — | — | — | — | MISSING (no existe) | — |
| Documentos | Subida | PDF, JPEG, PNG | `secure-file-storage` | Permisos `*.documents.upload` | Recurso visible | Bytes reales, MIME, extensión, tamaño, nombre, antivirus | Sí | EXISTS AND WORKS | Bajo |
| Todos | Importación CSV/XLSX | — | — | — | — | — | — | MISSING (no existe) | — |

## E. Seguridad de la recepción de archivos

- **Validación de subida:** `validateSecureUpload` exige contenido, aplica el
  tope `MAX_UPLOAD_BYTES` (`express.raw` y servicio), detecta el tipo por la
  firma de los bytes y exige que el MIME declarado y la extensión coincidan
  con el contenido real. Un archivo con extensión permitida y otro contenido
  se rechaza (415).
- **Tipos:** solo PDF, JPEG y PNG.
- **Parsing:** no existe análisis de CSV ni XLSX.
- **Tamaño y recursos:** límite por petición; JSON general de 100 KB;
  limitador de peticiones de la API. No hay archivos comprimidos aceptados,
  por lo que no aplican la bomba zip ni la extracción.
- **Archivos temporales:** escritura exclusiva (`wx`, 0600) en `.incoming`,
  antivirus y renombrado atómico; se borran si el análisis falla.
- **Entradas maliciosas:** el nombre original se recorta y se rechaza con
  caracteres de control, separadores de ruta o más de 255 caracteres; la clave
  de almacenamiento es un UUID, nunca el nombre, y la lectura valida el patrón
  y la raíz (sin path traversal).
- **Brecha P3 (UX, no corregida):** el nombre viaja en la cabecera
  `X-Original-File-Name`; el navegador rechaza nombres fuera de Latin-1 al
  subir documentos de clientes, préstamos y Caja, y Empleados guarda el
  nombre codificado con `%`.

## F. Validación de datos

No hay importación, así que no hay datos tabulares que validar. Las entradas
JSON de cada dominio conservan sus esquemas Zod y restricciones de base.
Hallazgo transversal: los textos libres admiten caracteres de control, y uno
solo dejaba un XLSX inservible. Se corrigió en la salida (EXP-06), sin cambiar
la validación de entrada de ningún dominio.

## G. Protección financiera frente a importaciones

No existe ninguna vía de archivo que inserte pagos, cambie saldos,
allocations, amortización, mora, desembolsos, Caja, asientos, estados o
períodos. Los procesos masivos existentes usan las autoridades certificadas:

- el motor contable de cartera (P0-3), con clave de corrida;
- la detección de inconsistencias, que solo registra hallazgos;
- los comprobantes fiscales, que leen cobros confirmados.

Numeración comercial, maker-checker, reverso manual con dos personas,
barrera del cierre diario y bitácora de solo añadir no se tocaron.

**No se crearon importaciones financieras.**

## H. Procesamiento masivo

- **Cola de trabajos:** `SKIP LOCKED`; los errores se sanean antes de
  guardarse (`sanitizeJobError`).
- **Motor contable:** idempotente por `runKey`.
- **Exportaciones:** todas síncronas.
  - El catálogo y la cartera tienen tope.
  - El reporte detallado lee páginas de 500 en una transacción hasta el total.
  - Los libros por líneas tienen ahora un tope de 100 000 líneas, con aviso si se supera.
- **Atomicidad:** una exportación no escribe más que su evento de auditoría.
  El lote contable marca sus asientos en la misma transacción que lo crea.
- **Concurrencia:** dos lotes contables a la vez no comparten asientos, porque
  se marcan con `export_batch_id IS NULL` dentro de la transacción. Una
  exportación fiscal se serializa con candado consultivo por formato y período.

## I. Integridad de las exportaciones

- **Fuentes:** cada archivo usa la consulta del reporte o del catálogo; no hay
  otra fuente de verdad.
- **Precisión:** los importes salen como texto `numeric` en CSV y como cifra
  en XLSX, sin recálculo. En XLSX la cifra es un doble IEEE: exacta a dos
  decimales hasta unos 9×10¹³.
- **Monedas:** desde EXP-04, el catálogo indica la moneda en todo conjunto
  monetario. Los reportes ya la indicaban (REP).
- **Filtros:** el archivo de un reporte usa los mismos filtros y el mismo
  alcance que su pantalla, y deja constancia de ellos en el propio archivo.
- **Archivo completo:** reportes y libros exportan el resultado filtrado
  completo; el catálogo `/exports` avisa en el archivo cuando llega a su tope.
- **Histórico:** el reporte de desembolsos y el catálogo usan el importe del
  hecho (EXP-03), y Caja usa eventos históricos (REP-06).
- **Orden:** con 1250 clientes de nombre idéntico y tres páginas, el XLSX no
  repitió ni perdió filas, aunque el orden del reporte de clientes no es
  único. El riesgo queda registrado como P3, no como defecto.

## J. Seguridad CSV / Excel

- **Inyección de fórmulas:** `csvCell` antepone `'` a todo texto que empieza
  por `=`, `+`, `-`, `@`, TAB o CR; las cifras pasan por `csvReportCell`.
  Las correcciones previas de Caja y Contabilidad siguen verdes, y las
  comillas y el separador quedan dentro de la celda.
- **XLSX:** todo texto se escribe como `inlineStr`, nunca como `<f>`, y no hay
  macros ni referencias externas.
- **Codificación:** CSV en UTF-8 con BOM; XLSX en XML escapado, sin los
  caracteres que XML 1.0 no admite (EXP-06).
- **Endurecimiento opcional, sin defecto demostrado:** texto que empiece por
  salto de línea o espacios seguidos de una fórmula.

## K. Seguridad multiempresa

- **Empresa:** sale de la sesión. La prueba nueva y las previas confirman que
  ningún archivo incluye filas de otra empresa.
- **Sucursal:**
  - el catálogo filtra por las sucursales autorizadas y, además, por RLS;
  - pedir otra sucursal devuelve 403;
  - el lote contable valida la sucursal de cada fila.
- **Cartera:** cartera asignada en catálogo, reportes y cartera segmentada.
  El catálogo de inconsistencias no aplica cartera, igual que su pantalla:
  queda como decisión de negocio.
- **RBAC:** permisos existentes; no se crearon permisos.
- **Decisión de negocio:** `reports.view` permite ver los reportes de clientes
  sin `clients.view`, igual que los demás reportes de cartera.

## L. Privacidad

- **Defectos corregidos:**
  - cédula y teléfono completos en XLSX y PDF sin `sensitive.export` (EXP-01);
  - clientes archivados o anonimizados en los reportes sin el permiso de la ficha (EXP-02).
- **Usuarios:** sin hashes, secretos, tokens ni sesiones.
- **Respuestas de la API:** `Cache-Control: no-store`; en producción el
  registro de peticiones no incluye URL ni consulta.

## M. Coherencia de reportes

Diario y mayor exportados completos, con el saldo corrido sobre el libro
entero (EXP-05). Los totales siguen por moneda, sin FX.

## N. Auditoría

- **Exportaciones auditadas:** catálogo, cartera, reportes (ahora con
  `sensitiveIncluded`), estados financieros, fiscal, amortización, contratos,
  documentos y volantes.
- **Sin evento:** CSV diario de Caja, descarga de un lote contable ya creado,
  XLSX/PDF de nómina por período y recibos. Auditar toda descarga es una
  decisión de política, no una obligación incumplida.
- **Importaciones:** no aplica.
- **Retención:** sin cambios.

## O. Experiencia de uso

Los errores de exportación usan el catálogo existente (403, 404, 409, 413,
422) y el aviso de recorte va dentro del archivo. No se rediseñó ninguna
pantalla.

## P. Hallazgos

| ID | Severidad | Dominio | Esperado | Real (RED) | Causa raíz | Corrección | GREEN | Core |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| EXP-01 | P1 | Reportes de clientes | Sin `sensitive.export`, cédula y teléfono enmascarados en XLSX/PDF, como en el CSV | Salían completos | El exportador de reportes no aplicaba la máscara | Columnas `sensitive` en el catálogo de reportes, `maskSensitive` en la exportación, `sensitiveIncluded` en la auditoría | Subcaso 1 | No |
| EXP-02 | P2 | Reportes de clientes | Archivados y anonimizados solo con `clients.archive/anonymize/purge` | Visibles en pantalla y archivo | La consulta no aplicaba la regla de la ficha | `readArchivedClients` (parámetro 15) con `canReadArchivedClients` | Subcaso 2 | No |
| EXP-03 | P2 | `/exports DISBURSEMENTS` | Importe y moneda del desembolso | Capital actual del préstamo: el reversado de 1000 salía como 1200 | Leía `loan.principal` | `COALESCE(disbursement.amount, loan.principal)` y su moneda (DIS-03); orden con `disbursed_at` | Subcaso 3 | No |
| EXP-04 | P2 | `/exports` vencidas, promesas e inconsistencias | Moneda en cada fila monetaria | Importes sin moneda | Columna ausente | Columna `Moneda` aditiva (préstamo o cobro; nula si no hay hecho) | Subcaso 4 | No |
| EXP-05 | P2 | Libro diario y mayor exportados | Libro completo del filtro | Solo la primera página: 1000 de 1200 líneas, sin aviso | La exportación reutilizaba el límite de página | Solo en la exportación: página 1 y hasta 100 000 líneas, con aviso si hay más; funciones de libro sin cambios | Subcaso 8 | No (solo serialización) |
| EXP-06 | P3 | XLSX compartido | Libro válido con cualquier texto | Un carácter de control lo dejaba inservible | `xml()` no omitía caracteres inválidos en XML 1.0 | Se omiten al escribir | Unitario | No |
| EXP-07 | P3 | `/exports` (CSV) | Una diferencia negativa sigue siendo cifra | `'-50.50` (texto) | `toCsv` usaba `csvCell` para todo | `csvReportCell` | Subcaso 5 y unitario | No |

Seguridad: EXP-01 y EXP-02 cerraban un acceso a datos personales fuera de la
política existente. Impacto financiero: ninguno, porque ningún importe ni
cálculo cambió. EXP-03 a EXP-05 eran archivos incompletos o ambiguos.

### Riesgos observados, no corregidos

- **P3:** el catálogo `/exports` avisa de recorte también cuando el resultado
  tiene exactamente el tope (`>=`).
- **P3:** el reporte detallado carga todo en memoria sin tope, y la cartera
  segmentada lee todo antes de rechazar más de 10 000.
- **P3:** entre páginas del reporte detallado (READ COMMITTED) una escritura
  concurrente puede desplazar el OFFSET. No se reprodujo.
- **P3, PROTECTED CORE CHANGE REQUIRED:** la API del mayor de estados
  financieros reinicia el saldo corrido en páginas posteriores a la primera.
  La pantalla no pagina y la exportación ya usa el libro completo, así que
  solo es alcanzable por la API directa. Corregirlo cambia la función del
  mayor (Financial Reporting protegido).
- **P3 (UX):** nombres de archivo fuera de Latin-1 en las subidas (sección E).

## Q. Capacidades

- **EXISTS AND WORKS:**
  - subida segura de documentos;
  - catálogo CSV;
  - reportes, con las correcciones;
  - lote contable y formatos fiscales;
  - cartera segmentada;
  - documentos PDF;
  - cola de trabajos;
  - neutralización de fórmulas.
- **EXISTS PARTIALLY:** auditoría de descargas (sección N).
- **DEFECT CONFIRMED:** EXP-01 a EXP-07, todos corregidos.
- **MISSING:**
  - importación CSV/XLSX de cualquier dominio;
  - exportación de la bitácora;
  - exportaciones asíncronas.
- **BUSINESS DECISION REQUIRED:**
  - separar `reports.view` del permiso del dominio (clientes);
  - cartera en el catálogo de inconsistencias;
  - política de auditoría de toda descarga;
  - cualquier importación (contrato, idempotencia, revisión).
- **PROTECTED CORE CHANGE REQUIRED:** saldo corrido del mayor por API en
  páginas posteriores.

**Propuesta funcional, no implementada:** una importación (clientes, cartera
histórica, pagos) exige contrato propio: identificadores, fechas en la zona de
la empresa, moneda explícita, claves idempotentes, vista previa sin efectos,
revisión de dos personas para efectos financieros y el uso exclusivo de las
autoridades existentes (alta de cliente, ciclo de préstamo, registro de pago).

## R. Archivos cambiados

| Archivo | Cambio | Motivo | Autorización | Impacto financiero |
| --- | --- | --- | --- | --- |
| `backend/src/modules/exports/export-catalog.ts` | Columna Moneda en tres conjuntos; `toCsv` con `csvReportCell` | EXP-04, EXP-07 | Corrección de serialización autorizada | Ninguno |
| `backend/src/modules/exports/exports.repository.ts` | Moneda; importe y moneda del desembolso; desempate | EXP-03, EXP-04 | Lectura | Ninguno |
| `backend/src/modules/reports/report-catalog.ts` | `sensitive` en documento y teléfono | EXP-01 | Privacidad | Ninguno |
| `backend/src/modules/reports/reports.schemas.ts` | `readArchivedClients` | EXP-02 | Privacidad | Ninguno |
| `backend/src/modules/reports/reports.repository.ts` | Parámetro 15 y filtro de archivados en clientes | EXP-02 | Lectura | Ninguno |
| `backend/src/modules/reports/reports.service.ts` | Regla de archivo; máscara y `sensitiveIncluded` en la exportación | EXP-01, EXP-02 | Privacidad | Ninguno |
| `backend/src/modules/reports/report-export.service.ts` | Omite caracteres inválidos en XML | EXP-06 | Serialización | Ninguno |
| `backend/src/modules/financial-reporting/financial-reporting.service.ts` | Solo `exportStatement`: libros completos y aviso de recorte | EXP-05 | Exportación completa autorizada; funciones de cálculo intactas | Ninguno |
| `backend/test/reporting-suite.test.ts` | Aridad 15 y archivados por defecto en falso | Contrato de parámetros | No protegida | — |
| `backend/test/postgres-data-export-integrity.test.ts` | Nueva (raíz + 8) | RED/GREEN | — | — |
| `backend/test/data-export-integrity.test.ts` | Nueva (4) | RED/GREEN | — | — |

Ninguna suite P0 protegida se editó.

## S. Regresiones

| Suite | Resultado |
| --- | --- |
| Nueva PG (raíz + 8) | RED 6 de 8 subcasos (los de aislamiento y empates pasaron desde el inicio); GREEN 9/9 |
| Nueva unitaria | RED 2 de 4; GREEN 4/4 |
| Focal PG: estados financieros, reportes, catálogo, cobranza, expediente, desembolsos, lote contable, Caja, cobradores, saldos, zona horaria | 138/138 |
| Backend completo | 971 PASS / 3 FAIL / 182 SKIP; los 3 FAIL son los PDF conocidos de amortización y nómina; no es PASS global |
| PostgreSQL completo | 797/797 en 123 archivos, 0 FAIL / 0 SKIP (incluye P0-1..P0-4, Financial E2E, numeración, SoD, cierres, RLS) |
| Build backend, typecheck, integridad de migraciones (dentro del unitario), `git diff --check` | PASS |
| Frontend | Sin cambios en esta tarea: 1207/1207, typecheck app/spec y build de producción PASS |
| Upgrade, instalación limpia, backup/restore, privilegios runtime | NOT APPLICABLE: sin migración, schema ni privilegios nuevos |

### S.1 Ejecuciones globales

El runner canónico (`deployment/tests/postgres-complete.test.sh`) se ejecutó
después de las correcciones, entre las 19:34 y las 19:45 UTC. La mora
semanal dependiente de la hora UTC y la aserción EXPLAIN de RLS pasaron en
esta ejecución, sin cambios.

## T. Financial Core

**STATUS: PROTECTED.** Semántica financiera modificada: **NO**. La única
edición en un archivo protegido (`financial-reporting.service.ts`) cambia
cuántas líneas pide la exportación de los libros, no cómo se calculan.

## U. Riesgos remanentes

- **P0:** ninguno.
- **P1:** ninguno abierto.
- **P2:** ninguno abierto en el alcance.
- **P3:** los de la sección P, «Riesgos observados».
- **Fallos ajenos conocidos:** 3 assertions PDF (amortización y nómina); la
  mora semanal sensible a la hora UTC; RLS/EXPLAIN intermitente.
- **Dependencias de producción:** sin cambios respecto de `PROJECT_STATE`.

## V. Recomendaciones

- **Inmediato:** ninguna acción técnica pendiente en el alcance.
- **Antes de producción:** decidir la política de auditoría de descargas y si
  `reports.view` debe exigir el permiso del dominio en los reportes de
  clientes.
- **Mejoras futuras:**
  - tope y desempate único en el reporte detallado;
  - aviso exacto de recorte en `/exports`;
  - nombres de archivo Unicode en las subidas.
- **Políticas requeridas:** cualquier importación necesita contrato aprobado
  antes de implementarse.

## Seguimiento: decisiones resueltas (auditoría 12.1, 2026-10-08)

Las decisiones de negocio de este informe se resolvieron con autorización
explícita. El detalle está en la
[sección X del informe RBAC](RBAC_AUTHORIZATION_SECURITY_AUDIT.md#x-remediación-de-políticas-auditoría-121-2026-10-08).

- **`reports.view` frente a `clients.view`:**
  - los reportes de clientes (CLIENTS, ACTIVE_CLIENTS, DELINQUENT_CLIENTS),
    el ranking de morosos y la lista de clientes de los filtros exigen ahora
    `clients.view`;
  - esa lista aplica la regla de archivados y la cartera asignada.
- **Cartera en inconsistencias:** se aplica (RBAC-02).
- **Auditoría de descargas:** es obligatoria para la nómina por período
  (corregido) y para las exportaciones de clientes con datos completos, que
  ya auditaban. Las demás descargas siguen sin evento por decisión.

