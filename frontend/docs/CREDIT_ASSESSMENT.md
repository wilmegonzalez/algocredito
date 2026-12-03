# Evaluación crediticia en la solicitud y el expediente

Implementación de origen `codex/evaluacion-crediticia`, integrada en WebApp
1.5.14, esquema 196. [Validación de la integración](../../docs/WEBAPP_SCHEMA196_INTEGRATION_2026-11-23.md).

- La vista de escenarios reutiliza `POST /loans/simulate`, el producto, las
  condiciones admitidas y el cronograma oficial. Conserva hasta tres resultados
  en memoria. Al cambiar condiciones, invalida la anterior y cancela su consulta.
  La tasa de excepción solo viaja con el permiso vigente. El servidor la valida.
- El selector de producto conserva el ancho del formulario cuando WebKit
  presenta opciones largas. Las tablas conservan desplazamiento propio y acceso
  por teclado mediante la directiva compartida.
- **Capacidad de pago** se habilita después de elegir al solicitante. Recoge
  ingresos, gastos y obligaciones mensuales declarados, por moneda. Disponible
  = ingresos − gastos − obligaciones. Los datos faltantes se distinguen de 0.
  La relación cuota/ingreso usa la suma de cuotas del mes calendario más exigente
  del cronograma devuelto. La otra relación suma a esa carga las obligaciones
  mensuales declaradas. Ambas relaciones requieren ingresos positivos. Cada
  comparación usa solo la moneda del préstamo, fuentes anotadas, revisión para
  la fecha operativa devuelta y coincidencia de la primera cuota con la del
  cronograma. El contrato actual del simulador calcula su propia primera cuota.
- **Consultar préstamos** usa el listado autorizado y paginado que también
  utiliza la ficha del cliente. Los saldos y la próxima fecha son referencias
  para verificar obligaciones. La ficha recibe el mismo contrato de siempre a
  través de `CustomersApiService.clientLoans`, ahora delegado en `LoansApiService`.
  Al integrar Cliente 360°, conservar su ampliación independiente de garantías
  en ese servicio.
- El formulario conserva las partidas y observaciones en memoria hasta que se
  selecciona **Guardar evaluación con la solicitud**. La creación y la primera
  versión comparten la transacción. El TXT sigue disponible desde la hoja de
  trabajo. Los datos quedan fuera del borrador y del almacenamiento del navegador.
- En **Expediente → Evaluación** se abre el historial paginado, se consulta la
  instantánea con su autor, fecha, motivo y SHA-256 y se pueden comparar importes
  por moneda entre dos versiones. **Nueva versión** toma la última como base.
  La edición puede guardar rubros incompletos y corregirlos en una versión
  posterior. Los anexos y sus hashes se referencian desde **Documentos**.
- La comparación histórica presenta los indicadores guardados, el escenario
  elegido y las cuotas exactas del simulador. La fecha y revisión de términos
  corresponden al registro. Si el escenario difiere de las condiciones, o se
  documentó en otra fecha, el historial lo presenta como referencia. Estado
  permanente del dato, umbrales, conversión y decisiones siguen fuera del flujo.

## Persistencia y control de acceso

- `GET /loans/:id/credit-assessments` lista versiones. La ruta con `/:version`
  devuelve el detalle. `POST` recibe la versión de partida y una clave de
  idempotencia. El alta del préstamo admite `creditAssessment` opcional.
- `loan_credit_assessments` es una colección de solo adición con clave
  (empresa, préstamo, versión), RLS forzada y un hash generado por PostgreSQL
  sobre el JSONB canónico. En una transacción se valida el alcance sobre el
  préstamo, se bloquea el flujo de versiones, se agrega el registro y se
  registra la auditoría con versión y huella. El evento omite partidas y notas.
- Los resultados del simulador llevan una captura HMAC separada de los tokens
  de sesión y vinculada a la empresa y al usuario. El servidor valida la firma
  antes de aceptar fechas, resultados y términos, y calcula los indicadores de
  la nueva versión a partir de los datos enviados y del cronograma capturado.
  Recuperar una versión usa el JSONB registrado. Para una nueva versión se
  puede referenciar un escenario de la anterior sin consultar el producto actual.
- Lectura mediante `loans.view`, escritura posterior mediante `loans.view`
  y `loans.edit`. Se valida cartera y sucursal autorizadas. La asociación y
  consulta de metadatos de anexos requiere `loans.contracts.view`. La API
  presenta un subconjunto cuando corresponde y la huella identifica el
  registro completo de PostgreSQL. La aprobación, los contratos, el cronograma
  pactado y el desembolso siguen en sus flujos canónicos.
- La migración `196_loan_credit_assessments` continúa desde [Caja 195](../../deployment/reports/history-compatibility-evidence-v195.json).
  Los SQL, huellas y evidencia de 195 se incorporaron con sus bytes originales
  como dependencia del worktree. Caja 195 y la evaluación 196 conviven en el
  árbol integrado. El panel Admin se certificó desde su propio proyecto.

## Validación local del trabajo original

- Frontend `npm run verify` y Chrome Headless 1973/1973.
- Backend TypeScript `tsc --noEmit`. Suite focal 40/40 sin omitidas
  en `deployment/tests/security-sweep-local.test.sh`. Incluye simulación,
  permisos, RLS, autor, alcance, documentos, concurrencia, idempotencia,
  inmutabilidad y contratos de migración, con PostgreSQL desechable.
- E2E Chromium 3/3 y WebKit 3/3 a 1440, 768 y 390 px. Usa
  `deployment/tests/onboarding-local-e2e.test.sh` con `LOCAL_UI_DEVELOPMENT=1`,
  `ACCOUNTS_UI_E2E=1`, `LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.credit-assessment.config.ts`.
  Prueba el alta con evaluación, TXT, recuperación, escenarios y una revisión.
- [Compatibilidad de baselines v196](../../deployment/reports/baseline-compatibility-evidence-v196.json)
  con 56 rutas. [Historia, instalación y restauración](../../deployment/reports/history-compatibility-evidence-v196.json).
  Verificado en entornos desechables. Las pruebas generales de producción,
  la certificación Admin y las baterías financieras completas corresponden a
  sus respectivas integraciones.

## Ingresos vigentes en el perfil del cliente o socio · candidato 215

El perfil de la persona es la fuente del sueldo vigente y la afiliación de socio
reutiliza ese mismo perfil. Las evaluaciones existentes mantienen los ingresos,
gastos y obligaciones tal como se registraron en su fecha.

### Registro en el perfil

- **Perfil del cliente o socio → General → Ingresos.** Registrar y actualizar el sueldo desde esta sección. Mostrar el sueldo
  vigente, moneda, periodicidad, fecha desde la que aplica y su estado declarado. Mostrar «Sin registrar» cuando se desconoce y permitir registrar
  que la persona no percibe sueldo. Reservar los ingresos de negocios y otros
  ingresos para categorías separadas, con historial propio.
- Registrar el importe **neto** por período, con moneda explícita. Ofrecer
  periodicidades inequívocas, por ejemplo mensual, dos veces al mes y cada 14
  días. Aceptar un importe exacto con la precisión de la moneda. Derivar su
  equivalente mensual en el servidor y conservar el valor original para poder
  explicar el cálculo. Evitar conversión entre monedas en la primera entrega.
- Crear una versión al actualizar, con fecha efectiva, autor y motivo. Distinguir
  la fecha efectiva de la fecha de registro. Rechazar actualizaciones sobre una
  revisión desactualizada. La primera entrega registra sueldo declarado. La
  verificación documental queda pendiente de un soporte vinculado al registro y
  de un circuito de verificación autorizado.
- Separar la lectura y la edición del sueldo mediante permisos específicos,
  con alcance de empresa, sucursal y cartera. Consultar la sección por separado
  de la ficha general para evitar que el sueldo aparezca en listados, exportaciones
  o registros de actividad generales. Auditar cambios con referencias de versión
  y sin importes ni contenido de soportes. Integrar la información con las reglas
  de archivo, anonimización y eliminación del cliente.
### Consulta desde la solicitud de préstamo

- Al seleccionar al cliente o socio, la solicitud carga automáticamente el
  sueldo vigente de su perfil como dato de solo lectura, con moneda, frecuencia,
  vigencia y estado de verificación. Aplicar los permisos de lectura y el alcance
  del perfil también en la solicitud. Al cambiar de titular, retirar el dato
  anterior y descartar cualquier respuesta tardía correspondiente a esa persona.
- Si el sueldo está sin registrar o necesita corrección, dirigir a la sección
  de Ingresos y ofrecer «Actualizar sueldo desde el perfil» para volver a consultarlo. Mostrar por separado
  «Sin registrar» y «No percibe sueldo» cuando la persona pueda acceder al dato.
- Al guardar una evaluación, el backend valida que la versión consultada
  corresponda al cliente de la solicitud y siga vigente. Si cambió, pide
  actualizar la consulta antes de guardar. La evaluación conserva el valor
  utilizado y la referencia a su versión como evidencia histórica. La edición
  del perfil mantiene intactos los valores de las evaluaciones ya guardadas.

### Datos para un futuro puntaje de riesgo crediticio

| Señal | Fuente a reutilizar | Criterio para su futura incorporación |
| --- | --- | --- |
| Ingresos | Perfil vigente propuesto | Importe original, fecha, moneda, procedencia y verificación. Tratar información faltante o antigua de forma explícita. |
| Gastos y obligaciones externas | Partidas de la evaluación crediticia versionada | Usar solo datos válidos para el período. Distinguir de las cuotas propias para evitar contar la misma deuda dos veces. |
| Préstamos y cuotas | Cartera y cronograma canónicos | Diferenciar saldo total de carga mensual. Calcular la morosidad con fechas de vencimiento, pagos aplicados y fecha operativa de corte. |
| Puntualidad y atrasos | Historial de vencimientos y pagos aplicados | Definir ventana de observación, pagos parciales, reversos y reestructuraciones. Distinguir falta de historial de historial sin atraso. |
| Dinero en cuentas | Saldos autorizados de las cuentas del cliente | Distinguir disponible de retenido. Un saldo observado es patrimonio líquido en una fecha, no ingreso periódico. |

La captura propuesta es independiente de AML/KYC y de los indicadores actuales
por préstamo. El puntaje queda para un alcance posterior con metodología,
ventanas, tratamiento de faltantes y validación aprobados. La primera entrega no
cambia aprobación, desembolso ni elegibilidad del cliente.

### Contrato y validación

- `GET /api/clients/:id/income` obtiene la versión vigente. La ficha pide también
  las 20 versiones más recientes. `POST` agrega una versión o registra «No
  percibe sueldo». `clients.income.view` permite consultar y
  `clients.income.edit` permite registrar. Los permisos son explícitos para
  roles delegados. `assessment=true` permite a Préstamos identificar el modo
  disponible sin obtener importes ni historial si no tiene el permiso de lectura.
- La evaluación envía una referencia al titular y a la versión observada.
  PostgreSQL conserva el sueldo original por período. El backend obtiene el
  equivalente mensual, lo incorpora a la evaluación y enmascara el sueldo y
  los indicadores derivados al consultar el historial sin acceso al perfil.
  `CLIENT_INCOME_RECORDED` audita versión, actor y expediente sin importes.
- `client_income_versions` agrega versiones con RLS forzada y hereda el alcance
  de sucursal del cliente. La API verifica cartera asignada. La anonimización
  elimina el registro de sueldo y la eliminación definitiva lo arrastra por FK.
- El [candidato 215](../../database/staged/client-income-215/README.md) se
  incorporó al historial principal junto con 214 y 216. El [par local](../../docs/PROJECT_STATE.md)
  incluye Admin004 con acceso denegado a los sueldos del cliente.

Validación local del candidato: 210 pruebas de Clientes y Préstamos, `verify`
del frontend y comprobación de tipos del backend. PostgreSQL con rol de
runtime: 15/15 (4 casos específicos de sueldo, su prueba principal y 10 de
Onboarding). El E2E nuevo pasó 3/3 en Chromium y 3/3 en WebKit. La regresión
del flujo vigente en 213 pasó 7/7 en PostgreSQL y 3/3 en Chromium. Verificada
la restauración limpia y el recorrido SQL 213 → 214 → 215 con preflight,
verify, repetición y ledger previo intacto. La matriz de promoción y la
compatibilidad del panel Admin quedan pendientes.
