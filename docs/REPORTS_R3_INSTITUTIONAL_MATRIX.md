# R3 · Reportes financieros, regulatorios y de auditoría

[Cierre integrado, inventario 218–230 y validaciones aplazadas](REPORTS_R4_INTEGRATION_230.md).

## R4.1-B · Certificación sobre el candidato 227

Las 15 posiciones conservan rutas, permisos y tres formatos declarados.
La conciliación 42 incorpora el bruto pagado y devuelto por las fuentes
226 y 227 en el control del interés por pagar. La observación simultánea
del mayor de Préstamos y el cotejo cruzado por sucursal siguen pendientes.
Las pruebas focales de lectores y exportaciones aprobaron. La reconciliación
poblada sobre 227 queda pendiente para los 15 reportes. Los canales
restringidos de investigaciones, ROS y RTE conservan su alcance.
[Estado individual y dictamen](REPORTS_R4_INSTITUTIONAL_CATALOG.md#r41-b--estado-del-candidato-227).

## R4.2-B · Conciliación histórica de intereses de Ahorros

El control 42 añade el interés pendiente por sucursal y fecha operativa.
La proyección lee los devengos, acreditaciones y reversos de 173 e identifica
separadamente el mayor por rol de intereses por pagar. Conserva los permisos
del auxiliar y el alcance institucional para resolver asientos cruzados.
El corte simultáneo del mayor de Préstamos y la verificación poblada
siguen pendientes. [Revisión individual](REPORTS_R4_INSTITUTIONAL_CATALOG.md#r42-b--revisión-individual-de-los-doce-reportes-parciales).

## R4.1-A · Cortes históricos de auxiliares

El reporte 42 añade depósitos de Ahorros por sucursal, históricos de depósitos
y custodias de efectivo, y la observación de cartera registrada en 216. Las
fechas operativas alimentan los saldos. Bóveda usa la fecha local del reverso
registrado cuando corresponde. La vista de corte requiere alcance institucional
antes de filtrar sucursal, para incluir líneas cuyo encabezado pertenece a otra
sucursal. El mayor de cartera al momento exacto de su captura y el saldo
histórico de intereses por acreditar siguen abiertos.
[Contrato y resultados](REPORTS_R4_INSTITUTIONAL_CATALOG.md#las-doce-brechas-de-r41-a).

## R4 · Consolidación de R3.1-A, B y C

Las posiciones 42–48 y 50 reflejan los cambios integrados de A y B.
Programación se documenta en el contrato de R3.1-C. Para esta revisión, el
resultado de las pruebas PostgreSQL y de navegador sobre la composición
queda pendiente. [Catálogo y dictamen R4](REPORTS_R4_INSTITUTIONAL_CATALOG.md).

## Dictamen técnico

**NO GO para certificar R3 integralmente.** El worktree `/tmp/algocredito-r3`
parte de las fuentes verificadas del esquema 217. Siete vistas contables
correspondientes a los reportes 36–41 tienen consulta y tres formatos.
El auxiliar de cartera, el resumen fiscal, la cobertura de fuentes de
screening, el informe de gobierno C7 y la bitácora general también ofrecen
los tres formatos dentro de su alcance.
Las 15 posiciones quedan inventariadas. Los resultados pendientes siguen
identificados por reporte.

El [catálogo institucional](REPORTS_R2_INSTITUTIONAL_MATRIX.md#catálogo-institucional-de-50-reportes)
mantiene las posiciones 1–35 en R2 y añade las 36–50 de esta matriz. El diario
y el mayor son dos vistas de la posición 40. Los accesos a visores nativos
no cambian los códigos ni los totales de reportes detallados de la API.

## Matriz 36–50

**3F** indica PDF, Excel (.xlsx) y CSV internos. **Funcional** indica una
pantalla y sus formatos implementados, pendientes de certificación.
**Parcial** indica una fuente o entrega incompleta. **Bloqueado** se
refiere al alcance nuevo de R3 y conserva el flujo operativo existente.
**U** indica evidencia de pruebas unitarias para el contrato o cálculo.
**P** indica PostgreSQL desechable, Chromium, WebKit y reconciliación real
de formatos pendientes. Los permisos incluyen las guardas nativas de cada
módulo y el alcance efectivo del tenant.

| N.º | Reporte · módulo / submódulo | Ruta de pantalla | Estado, permiso y formatos | Fuente, método y dependencias | Pruebas |
| --- | --- | --- | --- | --- | --- |
| 36 | Estado de situación financiera · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=BALANCE_SHEET` | Funcional · `accounting.view`; 3F con `accounting.export` | Líneas de asientos asentados al corte. Activo − pasivo − patrimonio, con resultado del ejercicio aún sin cerrar y validaciones de clasificación. Comparativo por período anterior o año anterior. El gobierno independiente de mapeos de estados aún requiere un contrato autorizado. | U + P |
| 37 | Estado de resultados · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=INCOME_STATEMENT` | Funcional · mismos permisos y 3F | Ingresos − gastos según naturaleza y mapeos, excluyendo el cierre cuando corresponde. Rango, comparación y acumulado del ejercicio. Las asignaciones sin mapear quedan visibles como validaciones. | U + P |
| 38 | Estado de flujo de efectivo · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=CASH_FLOW` | Funcional · mismos permisos y 3F | Método directo del 143. Entradas y salidas de equivalentes de efectivo, reparto por contrapartidas, precedencia de clasificación, eliminación de traslados internos y diferencia contra el efectivo del mayor. Se conserva el aviso de clasificación pendiente. Comparativo de flujo en un mismo archivo pendiente. | U + P |
| 39 | Balance de comprobación · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=TRIAL_BALANCE` | Funcional · mismos permisos y 3F | Por cuenta y moneda. Saldo inicial más débitos menos créditos en la convención del mayor, con validación de cuadre del universo autorizado. | U + P |
| 40 | Libro diario y mayor general · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=JOURNAL` y `/contabilidad?tab=ESTADOS&estado=GENERAL_LEDGER` | Funcional · mismos permisos y 3F en las dos vistas | Diario por rango y líneas asentadas. Mayor por cuenta con saldo de apertura y acumulado. Mantienen la visibilidad de cierres y enlaces al origen. La descarga completa el filtro hasta 100.000 líneas y responde 422 si lo supera, independientemente del formato. | U + P |
| 41 | Estado de cambios en el patrimonio · Contabilidad / Estados financieros | `/contabilidad?tab=ESTADOS&estado=EQUITY_CHANGES` | Funcional · mismos permisos y 3F | Saldos iniciales, movimientos del rango y saldos finales por cuenta patrimonial. El visor conserva la prueba de movimiento detectada por el 143. | U + P |
| 42 | Conciliación de auxiliares · Contabilidad / Control contable | `/contabilidad?tab=CONTROL` | Parcial · 3F · `accounting.view`; exporta `accounting.export`; cada auxiliar exige la lectura de su módulo | Préstamos, Caja, Bóveda y Ahorros contra sus cuentas de mayor en el corte operativo vigente. Incluye totales por auxiliar y moneda, pendientes, reversos y partidas sin enlace. El filtro de depósitos por sucursal exige alcance institucional para resolver asientos cruzados. R4.1-A incorpora depósitos por sucursal y cortes históricos de depósitos, gavetas, oficiales y bóveda. La observación 216 de Préstamos muestra su hora y deja el mayor simultáneo en blanco. R4.2-B incorpora el saldo histórico del interés pendiente de acreditar por sucursal, con devengos, acreditaciones, compensaciones y mayor del rol por pagar. Los candidatos 226 y 227 restan el bruto liquidado y suman restituciones al corte, por sucursal y moneda. | U + P |
| 43 | Reporte fiscal y comprobantes · Contabilidad / Gestión fiscal | `/contabilidad?tab=FISCAL&fiscal=registro` | Funcional como registro interno · 3F · `accounting.view` y `fiscal.view`; exporta `fiscal.reports.export` | Comprobantes NCF/e-CF, notas, anulaciones, impuestos y referencias al asiento. Totales por moneda, sentido, estado y tipo. Anulaciones de números institucionales con contexto de todas las sucursales. El TXT fiscal y el IR-2 conservan sus rutas de origen. | U + P |
| 44 | Debida diligencia · Cumplimiento / KYC y KYB | `/cumplimiento/expedientes/:clienteId`, `/cumplimiento/kyb` | Implementado por expediente · PDF, Excel y CSV · `clients.compliance.view` + `reports.export`; documentos con `clients.documents.view` | Perfil y revisiones C2/K3, historial de evaluaciones, beneficiarios y contrapartes visibles, registro mercantil y poderes vigentes o vencidos. Metadatos documentales según permiso; sin archivos de identidad adjuntos. | U + P |
| 45 | Screening, sanciones y PEP · Cumplimiento / Screening | `/cumplimiento/screening` | Implementado por página de cliente · PDF, Excel y CSV · `compliance.screening.view` + `clients.compliance.view` + `reports.export` | C3 preserva cobertura actual y por verificación, coincidencias revisadas o pendientes, observaciones PEP y sus decisiones. Se advierte sobre cobertura incompleta. La exportación de fuentes conserva su acceso independiente. | U + P |
| 46 | AML e investigaciones · Cumplimiento / Monitoreo e Investigaciones | `/cumplimiento/monitoreo`, `/cumplimiento/investigaciones` | Implementado por página y expediente · PDF, Excel y CSV · `reports.export` más las puertas C4 o C5 de consulta y designación vigente | Reglas, ejecuciones, hallazgos, decisiones, alertas, asignaciones y seguimiento de casos. Fuente C4/C5 y exclusiones vigentes en consulta y entrega. | U + P |
| 47 | ROS · Cumplimiento / Reportes regulatorios | `/cumplimiento/reportes-regulatorios` | Implementado como derivado interno · PDF, Excel y CSV más JSON nativo · `compliance.reports.view` y `compliance.reports.export` explícitos, designación y RLS C6 | Revisión vigente expedida o con constancia, snapshot sellado, aprobación independiente y comprobante de huella en bitácora confidencial. | U + P |
| 48 | RTE · Cumplimiento / Reportes regulatorios | `/cumplimiento/reportes-regulatorios` | Implementado como derivado interno · PDF, Excel y CSV más JSON nativo · mismas puertas C6 de ROS | Base sellada C6 con hechos registrados de efectivo, ventanas, conversiones y reversos. Se conserva el alcance de orígenes cubiertos del procedimiento vigente. | U + P |
| 49 | Programa anual · Cumplimiento / Gobierno | `/cumplimiento/programa-anual?vista=informe` | Funcional para informe de gestión · `compliance.view`, acceso institucional C7 y 3F con `reports.export` | Última revisión de cada ítem del año, agrupada por tipo y estado. Vencidos son los ítems no completados con vencimiento anterior al día local, excluyendo programa y obligación. Conteo de versiones de políticas cuya vigencia inicia en el año. El índice JSON de evidencia conserva `compliance.program.manage`. [C7](compliance/COMPLIANCE_C7_PROGRAM.md) | U de denegación, filas y auditoría + P |
| 50 | Auditoría y control interno · Administración / Auditoría | `/auditoria` y `/auditoria/segregacion` | Funcional para bitácora y controles C-07 existentes · 3F · `audit.view`, permisos de sección y dominio; bitácora y PDF/Excel de SoD con `reports.export` | Bitácora y supervisión de pasos documentados con filtros nativos. Supervisión exige alcance de empresa y controles autorizados. Las vistas son de lectura y no copian evidencia de Cumplimiento. | U + P |

## Contratos técnicos

- Finanzas conserva el cálculo, la configuración y las validaciones del 143.
  El filtro de moneda separa importes. CSV añade la moneda junto a cada fila.
  PDF y Excel incluyen el bloque de totales y advertencias del motor. CSV
  incluye moneda y rango en cada fila. Distingue filas de detalle y resumen en
  una misma tabla, con los totales y advertencias de la proyección. Se requiere prueba de cotejo por proyección y período con los registros
  originales. Los archivos vuelven a consultar los filtros aplicados, por lo
  que un asiento posterior puede cambiar una descarga respecto de una pantalla
  anterior. El corte solo representa los registros observables de la fuente.
- `GET /api/reports/catalog` publica `moduleReports` después de verificar las
  guardas pertinentes. Son enlaces fijos sin conteos de casos ni datos de
  expediente. C7 verifica también el predicado institucional 204 en el
  contexto del actor. Los reportes 44–48 usan el canal original.
- `GET /api/accounting/financial-statements/:statement/export` acepta
  `format=pdf|xlsx|csv`. El informe C7 usa
  `GET /api/compliance/program/report/export?year=…&format=…` y construye
  su tabla a partir de los mismos agregados que la pantalla. La cobertura
  vigente de listas usa `GET /api/compliance/screening/coverage/export` y
  el mismo cálculo de disponibilidad que la sección Fuentes. El archivo
  conserva la cobertura incompleta como aviso explícito y excluye expedientes,
  coincidencias y observaciones PEP.
- El resumen fiscal interno usa
  `GET /api/accounting/fiscal/reports/:report/internal-summary`.
  La descarga de auditoría usa `GET /api/audit-logs/export`. Vuelve a aplicar
  secciones, empresa, alcance de sucursal y cartera y reserva de cierres de la
  consulta nativa. Excluye metadatos de operación, IP, correo y agente de
  usuario. Los conflictos de funciones conservan el canal de supervisión.
- Los archivos se generan mediante los exportadores de Reportes y se entregan
  con `private, no-store`. La exportación financiera, fiscal y de bitácora
  registra `REPORT_EXPORTED`; C7 registra `PROGRAM_REPORT_EXPORTED` en la
  bitácora encadenada. La cobertura de listas registra
  `SCREENING_COVERAGE_EXPORTED` en esa misma bitácora. El cliente conserva los filtros aplicados a la consulta.

## Dependencias transversales

| Capacidad | Estado y condición pendiente |
| --- | --- |
| Recurrencia y distribución | Pendiente. La cola existente de R2.1 entrega artefactos iniciados por un solicitante. Para recurrencia hacen falta un registro persistente de reglas, zona horaria y frecuencia, revisión de destinatarios, ocurrencias idempotentes, revalidación al generar y descargar, caducidad y avisos privados. La próxima migración candidata se reserva en 223 o posterior después de consolidar sus predecesoras. Sin temporizadores ni distribución activa en este corte. |
| Mapeos contables | Se reutiliza la configuración vigente del 143. La aprobación independiente versionada de clasificaciones de estados financieros requiere autorización sobre esa semántica. La metodología R2 de rentabilidad tiene otro propósito y no se aplica a estos estados. |
| Secuencia 218–222 | Diferida y sin dependencia de ejecución en las rutas R3 implementadas. El 221 sería necesario para asociar conciliación bancaria integral a una futura vista que la requiera. Los candidatos de grupos, garantías, cobranza y obligaciones quedan en R2. |
| Autorización y formatos regulatorios | Se requiere evidencia institucional para nuevos canales, cobertura y formatos. No hay declaración de compatibilidad con goAML, UAF o DGII ni cambio en las presentaciones existentes. |
| Infraestructura de verificación | PostgreSQL desechable con memoria compartida y servicios HTTP de prueba en loopback, Chromium y WebKit en entorno autorizado. La certificación integral de R2/R3 queda para consolidación. |

## Validación de este corte

| Verificación | Resultado local |
| --- | --- |
| Backend focal sin conexión | 85 aprobadas, 0 fallos, 0 omitidas. Cubre R3, exportadores, cálculos contables, fiscal, C6, auditoría, catálogo y arquitectura. |
| Backend TypeScript | `tsc --noEmit` aprobado. |
| Frontend estático | `npm run verify` y `ngc --noEmit` aprobados. Incluyen tipos de aplicación y specs, contrato de permisos y plantillas. Hay avisos de Angular en componentes ajenos a los cambios. |
| Frontend focal en Karma | Compiló los specs de estados, fiscal y auditoría. El servidor no pudo escuchar en `127.0.0.1:9876` (`EPERM`). Cero pruebas ejecutadas. |
| PostgreSQL desechable | Pendiente. El entorno actual restringe memoria compartida. La certificación aplazada de R2.4-E.1 se conserva. |
| E2E y volumen | Pendientes en Chromium y WebKit. Queda por acreditar permisos con sesiones reales, aislamiento base, cortes, cuadre y equivalencia de los formatos con registros sintéticos. |

La regresión de títulos de auditoría se reprodujo en las fuentes de 217.
Se añadieron nueve traducciones de eventos existentes en el visor. La
corrección es de interfaz y la aserción original aprueba con R3.

## R3.1-A · Fuentes verificadas y límites

El worktree `/tmp/algocredito-r31a` parte de la implementación de R3 sobre 217.
Los accesos directos nuevos usan los contratos de los módulos y se publican con
la autorización correspondiente en el Centro de Reportes. Consulta, filas de
totales y exportación comparten una proyección autorizada. En PDF el auxiliar
usa A3 y el registro fiscal usa A2, en orientación horizontal.

### Conciliación contable de auxiliares

- **Préstamos.** El repositorio contable de 217 compara el capital de los
  préstamos y los repartos confirmados contra el saldo de
  `LOAN_PRINCIPAL_RECEIVABLE`.
- **Caja y Bóveda.** El repositorio existente compara movimientos de
  denominaciones de gavetas y oficiales, y movimientos asentados de bóveda,
  con `CASHIER_CASH_CONTROL`, `OFFICER_CASH_CONTROL` y
  `VAULT_CASH_CONTROL`. Se conserva el alcance de la sucursal y su moneda.
- **Ahorros.** El control institucional 163 reutiliza la suma del subledger
  de cuentas y los roles `CUSTOMER_DEPOSITS_LIABILITY` y
  `CUSTOMER_SAVINGS_INTEREST_PAYABLE`. Se devuelve por moneda. Los conteos
  institucionales de enlaces incompletos se omiten al seleccionar moneda,
  porque la fuente no los desglosa por moneda ni sucursal.
- **Diferencias.** Auxiliar menos mayor, con centavos exactos. Si falta la
  cuenta de control, el mayor y la diferencia quedan indeterminados. Los
  totales se agrupan por auxiliar y moneda. El número de diferencias
  detectadas permanece visible aunque se compensen sus importes.
- **Detalle.** Hechos canónicos pendientes, reversos, originales reversados y
  hechos o líneas de las cuentas de control sin vínculo visible. Incluye
  referencia del hecho o línea y número de asiento cuando existe. Una línea
  sin hecho contable vinculado puede ser manual. El rango filtra ese detalle,
  con tope de 2.000 filas. Los saldos usan una instantánea de lectura del corte
  operativo vigente. Una fecha histórica se rechaza explícitamente por falta
  de cortes comparables de los cuatro auxiliares.
- **Permisos.** `accounting.view` sin alcance de cartera, más `loans.view`,
  `cash.view` o `accounts.view` para el dato del dominio. Ahorros exige
  todas las sucursales para su saldo institucional. `accounting.export` para
  descargar. API `/api/accounting/reports/auxiliary-control` y `/export`.

### Registro fiscal interno

Los comprobantes salen de `fiscal_documents`, incluidos su estado e-CF, las
notas con el NCF modificado, el motivo codificado de anulación y el asiento
visible. `fiscal_ncf_voids` añade números anulados de secuencias en alcance
institucional. Se puede seleccionar fecha de emisión o de anulación, rango,
sentido, tipo, estado y sucursal. Los importes son los documentales; los
totales suman en centavos por moneda original, tipo, naturaleza, sentido y
estado. Un número anulado sin comprobante aporta cantidad y carece de importe.
Las notas se totalizan en su propio grupo. El registro limita la lectura a
2.000 hechos y excluye identificadores de contraparte y motivos libres.

Consulta con `fiscal.view` y `accounting.view`. Descarga con
`fiscal.reports.export`. API `/api/accounting/fiscal/register` y `/export`.
Los formatos oficiales, el IR-2 y las constancias permanecen en sus flujos
nativos. El registro interno usa lecturas del 142 y carece de función de
presentación electrónica.

### Bitácora y supervisión de funciones

La bitácora y la supervisión son vistas enlazadas del mismo reporte. La
bitácora conserva usuario, módulo, acción, sección, período, sucursal y
resultado. Supervisión conserva filtros por actor, control, alcance, fecha y
clasificación. C-07 usa únicamente los controles ya disponibles con evidencia
canónica de los pasos. El CSV existente conserva su permiso de consulta
institucional y pasa a registrar la descarga. PDF y Excel exigen además
`reports.export`. Los tres archivos usan la misma proyección de operaciones
y rechazan conjuntos incompletos o superiores a 20.000 filas. Cada control
retiene su permiso de dominio. Los archivos excluyen expedientes y bitácoras
reservadas de Cumplimiento. Los visores carecen de rutas de edición de evidencias.

### Dependencias y validación R3.1-A

Los tres reportes ejecutan sobre 217. Conciliación bancaria de extractos
integrales depende del 221 y pertenece al reporte 35. Los candidatos 218–220
y 222 no aportan fuentes obligatorias a estas vistas. R3.1-A no necesita
migración ni reserva del 223.

Queda pendiente ejecutar PostgreSQL desechable, Chromium y WebKit en un
entorno autorizado. Prioridades de validación con datos sintéticos:
aislamiento entre empresas y sucursales, un reverso por auxiliar, cuentas de
control sin rol, cuadre con el mayor, dígitos de NCF/e-CF y notas, anulaciones
institucionales, bloqueos por alcance de SoD y cotejo de todos los formatos.

En este corte aprobaron 90 pruebas focales de backend, TypeScript del backend,
`npm run verify` y `ngc --noEmit` del frontend. Los casos nuevos cubren sumas
por moneda, diferencias compensadas, roles ausentes, corte histórico no
disponible, sucursal denegada, alcance de SoD y equivalencia del registro
fiscal con datos sintéticos en los tres formatos. El bloqueo previo de puertos
locales y memoria compartida se conserva como pendiente, sin reejecutar
Karma, PostgreSQL ni E2E en este entorno.


## R3.1-B · Reportes de Cumplimiento

Las cinco posiciones se implementan en sus canales nativos sobre 217. Las
bandejas y expedientes existentes siguen siendo la consulta en pantalla. La
exportación usa las mismas lecturas y filtros nativos, incluidos expediente
actual, cursores, sección, página y decisión. Los archivos son internos.
Las condiciones de aplicación normativa, cobertura de proveedores, formato
oficial y transmisión siguen las limitaciones documentadas en
[C3](compliance/COMPLIANCE_C3_SCREENING.md) y
[C6](compliance/COMPLIANCE_C6_REGULATORY_REPORTING.md).

| Reporte | Rutas de archivo bajo `/api/compliance` | Alcance |
| --- | --- | --- |
| 44 | `POST /due-diligence/report-file?format=…` | Cliente seleccionado en el cuerpo. Usa historial de perfiles, página de hasta 50 evaluaciones de riesgo, documentos autorizados y expediente empresarial. Advierte si hay evaluaciones anteriores. |
| 45 | `POST /screening/report-file?format=…` | Cliente, filtros de revisión y página visible. Usa los cursores nativos para verificaciones y PEP y señala si quedan páginas. |
| 46 | `POST /monitoring/report-file?format=…`, `POST /investigations/queue-file?format=…`, `POST /investigations/report-file?format=…` | Página activa C4 o C5 y expediente C5 con sus páginas de alertas vinculadas e historial. Aplica las guardas nativas de fechas, asignación y visibilidad. |
| 47 y 48 | `POST /regulatory-reports/release-file?format=…` | Identificador y revisión vigente en el cuerpo. Requiere estado exportado o con constancia. Usa la revisión sellada que antecede a una aprobación independiente, verifica SHA-256 sobre el JSON canónico y bloquea revisiones sustituidas. |

### Entrega, versión y custodia

- La generación y la entrega integran una sola solicitud autenticada, con
  revalidaciones separadas. Se comprueba nuevamente la sesión, permisos
  efectivos, empresa, sucursal y acceso nativo, así como que el contenido
  no cambió durante el renderizado. C6 vuelve a leer y comprueba la revisión
  con el bloqueo del flujo, en la transacción que autoriza la entrega.
- El registro retiene dos actos, uno por generación y uno por entrega
  autorizada. Ambos contienen actor, formato, versión de proyección y
  SHA-256 de fuente y de bytes. C6 conserva además la revisión expedida, la
  revisión sellada y la de aprobación. La auditoría de entrega acredita la
  respuesta autorizada del servidor, sin afirmar que el navegador guardó
  el archivo. Las trazas de C4–C6 van a la cadena confidencial. La bitácora
  C1 excluye esas nuevas trazas de sus filas, totales y numeración visible.
- Los archivos son de entrega directa con `private, no-store` y nombres
  genéricos. No hay catálogo general, buscador, notificaciones, URL de archivo
  reutilizable ni copia persistente nueva. El JSON de C6 y sus flujos de
  expedición, corrección y constancia conservan su contrato.
- Las celdas con listas o valores anidados usan JSON de lectura, con partes
  numeradas si el campo es largo. Los tres formatos conservan la misma
  proyección. El hash de fuente se muestra en el archivo. Si supera 2 MB
  de texto de valores o 18.000 filas se rechaza explícitamente. En RTE
  conserva importes y tasas textuales sin recalcular umbrales.
- R3.1-B usa un worktree separado basado en R3 y 217. No necesita reservar
  223 ni fuentes de los candidatos 218–222.

### Validación R3.1-B

Las 50 pruebas focales de backend aprobaron. TypeScript de backend,
`npm run verify` y `ngc --noEmit` de frontend también aprobaron. Las
pruebas sin conexión verifican la fuente sellada, roles y
revocación durante la entrega, el bloqueo ante correcciones concurrentes,
auditoría por formato, exportación sintética de ROS/RTE y exclusión del
catálogo general. La validación sobre PostgreSQL desechable (RLS, políticas
de conflicto, retención e aislamiento real) y E2E en Chromium y WebKit sigue
pendiente en un entorno autorizado, junto con el cotejo visual de volúmenes
y casos representativos de los cinco reportes.
