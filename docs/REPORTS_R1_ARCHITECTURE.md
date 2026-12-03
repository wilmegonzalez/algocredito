# Centro de reportes institucionales · R1 · esquema 213

Este inventario conserva el corte R1. La [matriz R2](REPORTS_R2_INSTITUTIONAL_MATRIX.md) registra el catálogo ampliado, las solicitudes cubiertas y las dependencias que quedan abiertas. El límite de 5.000 filas sigue vigente en la descarga síncrona y R2 incorpora un flujo diferido con alcance institucional.

## Inventario actual

El catálogo operativo tiene 33 entradas, 32 conjuntos distintos y siete categorías. **Operativo** indica que la entrada tiene una consulta y visor paginado propios o reutiliza una consulta con un alcance funcional distinto. La clasificación cubre disponibilidad y contrato, no sustituye la certificación financiera. Las fuentes son el [catálogo](../backend/src/modules/reports/report-catalog.ts), las [consultas](../backend/src/modules/reports/reports.repository.ts) y el [visor](../frontend/src/app/features/reports/pages/report-detail.page.ts).

| Módulo | Código | Estado y alcance |
| --- | --- | --- |
| Préstamos | `LOANS` | Operativo. Inventario, cliente, estado, saldo y vencido. |
| Préstamos | `INSTALLMENTS` | Operativo. Cuotas y cronograma por vencimiento. |
| Préstamos | `PORTFOLIO` | Operativo. Cartera y saldos vigentes. |
| Préstamos | `AGING_BALANCE` | Operativo. Distribución vigente por antigüedad. |
| Préstamos | `OVERDUE_LOANS` | Operativo. Préstamos con saldo exigible vencido. |
| Préstamos | `ENDING_SOON` | Operativo. Últimas cuotas próximas dentro del rango. |
| Préstamos | `COMPLETED_LOANS` | Operativo. Fecha de terminación de préstamos pagados. |
| Préstamos | `PRINCIPAL_PREPAYMENTS` | Operativo. Pagos confirmados aplicados a capital. |
| Préstamos | `LOAN_WORKOUTS` | Operativo. Reestructuraciones y refinanciamientos con su origen y resultado. |
| Préstamos | `COLLECTION_PROJECTION` | Operativo. Cuotas pendientes proyectadas por vencimiento, derivadas del cronograma. |
| Cobranza | `COLLECTIONS_PERIOD` | Duplicado semántico de `PAYMENTS_RECEIVED`. Conserva el acceso general vigente de Reportes y la ocultación de identidades cuando corresponde. |
| Cobranza | `COLLECTIONS_MONTHLY` | Operativo. Pagos confirmados agregados por mes. |
| Cobranza | `PORTFOLIO_BY_COLLECTOR` | Operativo. Cartera, cobros y mora por responsable. |
| Cobranza | `PAYMENT_PROMISES` | Operativo. Promesas y su estado. |
| Pagos | `PAYMENTS_RECEIVED` | Operativo. Cobros confirmados y recibos. Comparte consulta y columnas con `COLLECTIONS_PERIOD`, exige `payments.view`. |
| Clientes | `CLIENTS` | Operativo. Directorio y cartera relacionada. |
| Clientes | `ACTIVE_CLIENTS` | Operativo. Vista predefinida que usa la familia de consulta del directorio. |
| Clientes | `DELINQUENT_CLIENTS` | Operativo. Usa la misma familia con condición de mora y saldo vencido. |
| Operaciones | `DAILY_CASH_FLOW` | Operativo. Flujo operativo por fecha y moneda. |
| Operaciones | `DISBURSEMENTS` | Operativo. Hechos de desembolso, externos y de reestructuración interna. |
| Operaciones | `OPERATIONAL_SUMMARY` | Operativo. Indicadores en el visor detallado. El resumen panorámico en `/reportes/resumen` tiene exportaciones heredadas con cobertura parcial. |
| Operaciones | `GENERAL_BALANCE` | Operativo. Débitos, créditos y saldos de asientos del rango, agrupados por cuenta y moneda. Solapa con `TRIAL_BALANCE` de Contabilidad. Deben verificarse sus contratos antes de elegir la entrada canónica. |
| Operaciones | `MOVEMENTS` | Operativo. Cronología de pagos, desembolsos y reversos. |
| Caja | `CASH_REGISTERS` | Operativo. Jornadas, entradas, salidas y saldo por caja. |
| Caja | `CASH_MOVEMENTS` | Operativo. Eventos del período con originales y reversos en su propia fecha. |
| Personal y nómina | `EMPLOYEES` | Operativo. Plantilla, cargos, sucursales y estado. |
| Personal y nómina | `EMPLOYEE_CONTRACTS_EXPIRING` | Operativo. Contratos a plazo próximos a terminar, en la ventana vigente. |
| Personal y nómina | `EMPLOYEE_SALARIES` | Operativo. Salarios vigentes, con permiso específico. |
| Personal y nómina | `EMPLOYEE_ADVANCES` | Operativo. Adelantos concedidos y pendientes de descuento. |
| Personal y nómina | `PAYROLL_BY_PERIOD` | Operativo. Renglones por período y empleado. |
| Personal y nómina | `PAYROLL_COST` | Operativo. Coste por sucursal y departamento. |
| Personal y nómina | `PAYROLL_EARNINGS_DEDUCTIONS` | Operativo. Conceptos de ingresos y deducciones. |
| Personal y nómina | `EMPLOYEE_PAYROLL_HISTORY` | Operativo. Historial de importes pagados por persona y período. |

Cliente activo y cliente en mora son vistas con criterios operativos definidos. El catálogo conserva ambos accesos. La lista de 50 solo cuenta una vez la pareja idéntica Cobros/Reporte de pagos. El Centro filtra por módulo, reutiliza búsqueda, favoritos, recientes y filtros por sesión, y abre el mismo visor desde el módulo de origen. Los reportes de origen con visor nativo siguen en sus propias rutas hasta que se registre su enlace autorizado.

## Fundamentos implementados

- `GET /reports/catalog` publica exclusivamente las definiciones autorizadas. `GET /reports/:reportCode` usa las consultas y los filtros existentes. El código del reporte identifica el visor desde cualquier origen. Los componentes actuales conservan el orden remoto cuando el reporte lo admite y el alcance de sesión de los filtros. La selección de columnas es local al visor abierto.
- `GET /reports/:reportCode/export` admite `pdf`, `xlsx` y `csv`. `columns` acepta claves válidas separadas por comas y aplica el orden del catálogo. El servidor vuelve a comprobar consulta, exportación y permisos específicos antes de resolver los filtros y consultar los datos. RLS y el repositorio mantienen empresa, sucursal y cartera. La política de datos personales conserva el enmascarado de exportación cuando corresponde. Una columna de moneda puede añadirse a la exportación para que sus importes sigan siendo interpretables.
- Cada solicitud entrega el conjunto filtrado completo hasta 5.000 filas. Si lo supera, responde `413 REPORT_EXPORT_LIMIT` antes de generar un archivo o auditar una entrega. Se conserva la auditoría transaccional de exportación con filtros, orden y cantidad. La respuesta privada no queda cacheada y se sirve directamente a la sesión que la pidió. Dos solicitudes reflejan los datos disponibles en cada momento, por lo que una operación concurrente puede cambiar el resultado entre vista y descarga.
- PDF apaisado con nombre institucional, fecha operativa y zona horaria, período solicitado, filtros, resumen y encabezados repetidos con numeración. XLSX con fechas y cifras tipadas, autofiltro, encabezado fijo, moneda y resumen cuando corresponda. CSV tabular en UTF-8 con BOM, separador de punto y coma, saltos CRLF y protección ante fórmulas en texto. Sus filas concilian con la tabla y con las hojas de datos, respetando el enmascarado y la proyección.
- La fecha operativa contextualiza el reporte. Cada rango se interpreta conforme a la consulta original. Un saldo vigente no adquiere valor histórico al escribir una fecha anterior. Las comparaciones y gráficos se incorporarán solo donde las fuentes ofrezcan series y períodos comparables. Contabilidad mantiene sus contratos nativos.
- ROS, RTE, investigaciones y otros reportes de Cumplimiento conservan sus propios accesos. El Centro general no los incluye en el catálogo, favoritos, conteos ni recientes. La integración futura debe validar la autorización confidencial antes de publicar incluso un descriptor o trabajar sobre un archivo.

## R2 · Integración con fuentes existentes

Sobre los 32 resultados distintos actuales, sumar ocho enlaces al visor nativo, previa verificación de alcance y exportación: estado de situación financiera, resultados, cambios en patrimonio, flujo de efectivo contable, libro diario, libro mayor, auxiliar de cartera y movimientos de Ahorros. El flujo contable y el flujo diario operativo tienen contratos distintos. Para balance de comprobación, conciliar `GENERAL_BALANCE` con `TRIAL_BALANCE` y elegir una sola entrada institucional sin retirar contratos vigentes. Fuente: [Contabilidad](../frontend/src/app/features/accounting/models/financial-reporting.models.ts) y módulo de Ahorros.

Completar con una sola proyección autorizada por reporte. Para cada adaptador, documentar período, fecha de corte real si existe, moneda, totales, permisos, equivalencia de filas y formatos soportados por el contrato fuente. Si necesita comparativos, preferir los nativos. El logotipo todavía no se incrusta. Integrarlo desde una imagen gestionada y validada por institución mediante el almacenamiento autorizado, con límites de tamaño y dimensiones. El generador no debe resolver URL arbitrarias del perfil de la empresa. Las preferencias, selecciones de columnas y filtros reutilizables deben revalidarse bajo la sesión y el alcance actual.

## R3 · Diez candidatos y trabajos diferidos

| Candidato | Fuente que hay que verificar antes de publicar |
| --- | --- |
| Saldos por cuenta de ahorro | Listado y exportación de Ahorros. Documentar si corresponde saldo actual o histórico. |
| Cuentas de ahorro inactivas | Estados y eventos de Ahorros. Reutilizar su definición de inactividad. |
| Depósitos bancarios en revisión | Operaciones bancarias registradas y sus estados autorizados. |
| Partidas pendientes de conciliación bancaria | Importaciones, partidas y conciliación existente. |
| Débitos automáticos fallidos | Historial del motor de débitos y su catálogo de resultados. |
| Inventario de garantías | Datos ya registrados de bien, estado, valoración y asociación. |
| Obligaciones respaldadas por garantes | Vínculos y estados del expediente de garantías y préstamos. |
| Diferencias de arqueo por jornada | Arqueos y diferencias de Caja, con permiso de supervisión aplicable. |
| Cambios de responsables de cartera | Historial de asignaciones y permisos de cartera. |
| Auditoría de accesos y administración | Bitácora autorizada, excluyendo eventos confidenciales y sus metadatos. |

La meta es **32 conjuntos existentes + 8 integraciones nativas + 10 candidatos = 50**. Antes de catalogar un candidato, confirmar que aporta un conjunto distinguible por propósito y que la fuente cubre las dimensiones exigidas. Las vistas que resulten simples accesos alternativos al mismo reporte deben compartir código y ocupar una sola posición.

El volumen superior a 5.000 filas requiere un trabajo asíncrono con lectura por lotes y un orden estable. Reutilizar el procesamiento y la custodia existentes si su alcance permite estas garantías. Registrar solicitante, institución, reporte, filtros, versión y expediente de auditoría. Comprobar permisos al encolar, al ejecutar y al descargar. Los trabajos deben ser idempotentes, con cuotas, vencimiento, cancelación, recuperación y limpieza de archivos por tenant. Mantener la programación y la distribución desactivadas hasta definir quién autoriza destinos, cómo se revalidan destinatarios y qué reportes admiten esa modalidad. Para reportes confidenciales, usar exclusivamente el canal autorizado para su expediente.

## Validación focal

- Backend: typecheck y 21 pruebas unitarias de catálogo, formatos, estado y enmascarado. Frontend: `npm run verify` y 69 pruebas de Reportes y navegación.
- PostgreSQL desechable: 23 pruebas de reportes, exportación y autorización bajo el rol de fixtures, incluyendo una consulta con 5.001 filas rechazada sin archivo ni auditoría de entrega. Otras ocho comprobaciones ejecutaron los 33 reportes y la matriz de rutas con un rol de aplicación sin propiedad de tablas ni `BYPASSRLS`.
- E2E: 3/3 en Chromium y 3/3 en WebKit, con API real y PostgreSQL desechable. Cubren navegación desde Préstamos, filtros, búsqueda remota, orden, descarga, columnas y resolución a 390, 768 y 1440 px en temas claro y oscuro.
- Artefactos sintéticos: PDFKit leyó cinco páginas con encabezados, filtros y última fila. Se validaron el ZIP y XML del XLSX, y la concordancia de 100 filas con el CSV, incluyendo el tipo de la fecha y el importe.
