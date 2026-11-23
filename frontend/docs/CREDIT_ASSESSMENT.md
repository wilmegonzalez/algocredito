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
