# Una operadora financiera por tenant

## Decisión y autorización

El propietario autorizó el28/10/2026 fijar una única entidad jurídica operadora por
empresa, separada del suscriptor, y modificar puntualmente Financial Core para
atribución, coherencia documental y prevención de mezclas. No autorizó trasladar
fondos/obligaciones, cambiar acreedores históricos, recalcular dinero, otro libro,
Billing/AlgoBack ni aplicar migraciones a PostgreSQL persistente. Se conserva el
working tree previo. No commit/push/tag/deploy ni cambio de versión de producto.

La decisión sustituye la propuesta multiinstitución del
[diagnóstico anterior](CUSTOMER_ACCOUNTS_OPERATOR_ISSUER_COHERENCE.md). Caja,
cuentas, préstamos y mayor ya comparten tenant; verificar y hacer inmutable su
única responsable jurídica evita añadir dimensiones institucionales monetarias.
No es una corrección cosmética del encabezado.

## Modelo implementado

| Identidad | Fuente y efecto |
| --- | --- |
| Titular de suscripción | `organizations`; conserva identificación y vínculo comercial de AlgoBack. Pagar no otorga facultades financieras. |
| Operadora | Última revisión de `tenant_operator_versions`, RLS/FORCE RLS, append-only y una sola identidad fiscal por tenant. Puede ser propia o representada. |
| Préstamo nuevo | Guarda `operator_identity_snapshot` al insertarse; no puede reemplazarse después. |
| Préstamo anterior | Conserva contrato/política original; si no hay identificación registrada, usa la primera identidad histórica fijada, nunca otro suscriptor o institución actual. |

Una persona física continúa prestando por cuenta propia sin institución
representada, RNC obligatorio, Ahorro o Caja obligatorios. Una empresa directa
opera con su identidad original. Una persona física o jurídica puede pagar por
una institución distinta únicamente si el tenant todavía no contiene historia
incompatible y la representación ha sido revisada con el alcance global actual.

La ausencia de identificación en datos antiguos no impide resolver obligaciones
existentes ni se rellena automáticamente desde otra entidad. Su regularización
jurídica requiere revisión formal; no existe un editor ordinario de RNC/cédula/tipo.

## Fijación e historia

El primer hecho financiero fija a la operadora en la misma transacción. El lock
exclusivo de selección se comparte con solicitudes/aprobaciones y se revalida
tras adquirirlo; una solicitud pendiente impide iniciar accidentalmente préstamos
propios. Para identidades ya fijadas existe fast path: no serializar todos los
movimientos financieros. Las operaciones representadas que requieren autoridad
vigente toman SHARE de su aprobación, compatible entre operaciones y excluyente
con una revocación concurrente.

`financial_operator_roots_177` enumera raíces reales de préstamos de cualquier
estado, contratos, desembolsos/pagos/recibos, cuentas/aperturas/movimientos,
mandatos/intereses/estados, jornadas/custodia/bóveda/transferencias/cierres de Caja,
hechos/asientos/operaciones contables, conciliación, gastos, nómina, anticipos,
obligaciones laborales y documentos/autorizaciones fiscales. Se considera la
historia, incluidos documentos, préstamos cancelados y saldos cero. Clientes,
productos y configuración vacía no son obligaciones financieras. Un perfil fiscal
sin documentos no fija por sí solo la operadora; si está activo y pertenece a otra
entidad, impide nuevos compromisos hasta corregirlo mediante su versionado normal.

La migración fija DIRECT con la identidad original a tenants con historia;
comprueba previamente emisores de contratos, políticas, recibos, comprobantes,
estados, habilitación usada al abrir cuentas y perfiles fiscales. Cualquier
contradicción requiere revisión y detiene el upgrade: no se modifica la historia.
No se rellenan retroactivamente snapshots de préstamos anteriores.

Después de fijar, cambiar a otra persona jurídica está prohibido incluso tras
revocar, cerrar cuentas o liquidar préstamos. La alternativa es otro tenant o un
procedimiento formal de transición posterior que no se implementa aquí.

## Nombre, representante y revocación

- Nombre directo: POST `/accounts/enablement/operator-name`, OWNER real activo,
  contraseña/MFA, documento LEGAL_BASIS privado y comprobado contra su SHA-256,
  motivo, versión esperada e idempotencia. Añade revisión de la misma entidad;
  no edita facturación ni préstamos/documentos emitidos.
- Representada: la nueva revisión de nombre o representante sigue el flujo176 de
  solicitud, evidencias, aprobación por una persona ajena al solicitante y al
  tenant, auditoría e historial. Solo se admite el mismo RNC. Se valida integridad
  real de los archivos antes de aprobar, no solo su metadata.
- Fecha final de representación, cuando consta: se conserva en la solicitud y se
  verifica al aprobar y operar. Ausencia de fecha no equivale a licencia estatal;
  permanece el deber de documentar y comunicar fin/cambio de representación.
- Revocar/vencer no devuelve la operadora al pagador ni borra obligaciones. Se
  detienen nuevos préstamos/desembolsos, captación, transferencias, mandatos y
  demás compromisos que requieren autoridad. Cobros de obligaciones previas,
  intereses adeudados y devoluciones legítimas conservan sus mecanismos y guardas.
  La excepción de retiro no habilita transferencias o pagos desde cuentas.

Las aprobaciones176 aceptaron un alcance limitado a cuentas. **No adquieren
facultades sobre todo el tenant por actualizar schema.** Una institución limpia
con aprobación176 debe revocarla/retirarla y presentar alcance `INSTITUTION-177-1`
para nueva revisión independiente. El replay idempotente de una solicitud176
sigue respondiendo el resultado original sin conceder poderes nuevos. Una
aprobación antigua con historia propia no puede reasignar esa historia.

## Caja, contabilidad y documentos

No se cambian cuentas contables, líneas económicas, saldos, importes, redondeos,
amortización, intereses, conciliadores, secuencias, firmas ni maker-checker. Las
guardas177 fijan y verifican identidad antes de registrar hechos. La vista
`financial_organizations_177` es security_invoker y solo reemplaza metadatos
jurídicos; moneda, fecha operativa, sucursal y configuración siguen sus contratos.

| Emisión | Identidad y conservación |
| --- | --- |
| MOV de depósitos/retiros/transferencias/pagos/intereses/reversos | Operadora al emitir; snapshot y hash almacenados, lectura/reimpresión original. |
| EDC | Operadora al emitir; snapshots/hashes originales inmutables. |
| REC de préstamo | Acreedor fijado en el préstamo o snapshot histórico; no cambia retroactivamente por renovación o nombre posterior. |
| Contratos nuevos | Acreedor del préstamo; contrato y PDF emitidos mantienen snapshots/hashes. |
| CJ/EG | Referencias de operación de Caja, no otra institución ni nueva numeración; aparecen en MOV del mismo operador. No hay libro paralelo. |
| Informes financieros/nómina/fiscalidad | Nueva emisión usa operadora; perfiles fiscales se versionan por su flujo existente y deben coincidir al emitir documentos nuevos. |

**Límite documental heredado:** algunos REC antiguos guardan identidad legal pero
resuelven logo/pie/formato desde configuración al reimprimir. No se modifica aquí
ese renderer ni se inventan archivos visuales originales ausentes. Se preservan
sus snapshots y acreedores; no se certifica igualdad binaria de toda reimpresión
REC histórica si su presentación original nunca fue almacenada. Reconstruir
activos perdidos requeriría evidencia y un procedimiento separado. No bloquea la
operación representada nueva en tenants sin esa historia incompatible.

## Habilitación de Ahorro representado

La aprobación **no habilita** cuentas. La declaración debe cumplir todos sus
requisitos legales/documentales, OWNER/MFA, disponibilidad comercial/RBAC,
revisión independiente, representación vigente y la identidad estable del tenant.
Además, el perfil fiscal activo debe corresponder a la operadora (RNC, tipo y
nombre), con tratamiento realmente soportado. WITHHOLDING_REQUIRED representado
permanece bloqueado: no hay implementación fiscal que lo habilite.

El bloqueo general `ACCOUNT_INSTITUTION_DOCUMENT_ISSUER_PENDING` se retira solo
cuando estas comprobaciones son efectivas. Las prohibiciones explícitas de
plataforma y autorizaciones históricas firmadas conservan sus restricciones;
ninguna habilitación firmada para otra entidad se reutiliza para la representada.
OWNER no sustituye licencia estatal, revisión documental ni verificación jurídica.

## Interfaz y onboarding

Configuración muestra una tarjeta compartida de operadora de solo lectura,
separada del titular de suscripción, con nombre, identificación, vínculo, estado,
representación e historial según permiso. La documentación privada se mantiene
restringida a OWNER/auditor. Solicitudes, revisión y revocación reutilizan el flujo
actual; acciones con foco, espaciado, guardas de cambios sin guardar y temas existentes.
Fiscalidad navega internamente a `/contabilidad?tab=FISCAL` solo con los permisos
requeridos; no recomienda cambiar la identidad fiscal comercial protegida.

Onboarding y Puesta en marcha comparten el hecho real `operatorSetupReady`;
una vinculación pendiente, revocada o perfil activo incompatible mantiene pendiente
Empresa y el porcentaje. No se requiere Ahorro para terminar este requisito ni
para usar Préstamos. La guía conserva versión1 y el router existente.

## Migración y validación

Se prepara177 con preflight/upgrade/verify, contrato de schema, baseline reconstruido
desde historia y restauración real, fingerprints y versión esperada. No se toca
ningún SQL histórico176 o anterior. Los fixtures usan únicamente PostgreSQL
nuevo, loopback, runtime no propietario y archivos sintéticos privados.

El migrador oficial se ajusta a Bash3 de macOS usando un array numérico indexado
para versiones; no se instala otra dependencia. La selección, duplicados, huecos
y checksum mantienen sus verificaciones. El upgrade176→177 prueba mantenimiento,
repetición, hashes de todas las filas anteriores, historia cerrada e idempotencia176.

Resultados finales y comandos: [TESTING](../../../docs/TESTING.md) y el informe
[de validación](../../../deployment/reports/single-financial-operator-2026-10-28.json).
Estado vigente de la recertificación: [PROJECT_STATE](../../../docs/PROJECT_STATE.md).

## Regresiones resueltas durante la implementación

Primer completo del borrador:1391 PASS/9 FAIL/0 SKIP. El lock exclusivo en cada
raíz serializaba transacciones ya atribuidas y provocaba deadlocks en concurrencia
171/173 y cierre C19. Se corrigió con fast path y SHARE de representación; no se
alteraron barreras ni aserciones financieras. El siguiente completo:1400 PASS/0
FAIL/0 SKIP (evidencia intermedia, distinta de la ejecución final).

También se corrigió GROUP BY de comprobante de pago al consultar una vista (sin
la dependencia funcional implícita de la tabla), la clasificación/nombre de la
nueva auditoría, el progreso real del onboarding y fixtures visuales que simulaban
una identidad editable antes de operar. No se reducen pruebas P0 ni se ocultan fallos.

La matriz detectó además que el orden físico de columnas de `organizations`
difiere entre instalación consolidada y linaje v1 real. La vista177 enumera columnas
por nombre, determinísticamente, para converger ambos sin tocar SQL histórico.
Las pruebas visuales comparten el límite real de peticiones por IP: al ampliar
casos se agotaba en tablet. Los escenarios de lectura usan «Actualizar estado»
en vez de recargar repetidamente toda la aplicación y provocar refresh de sesión. El harness espera la ventana indicada por el servidor;
no se elevan límites ni se reintentan escrituras con otra intención. Los mocks de
lectura previos al primer hecho no conservan una operadora ya fijada ni una falsa
habilitación firmada de otra entidad.

## Cierre local y continuidad

IMPLEMENTADO y PROBADO en PostgreSQL desechable:1402 PASS/0 FAIL/0 SKIP, incluidos
P0 y Financial E2E. Backend1113 PASS/219 SKIP (PG ejecutado realmente aparte),
frontend verify:full1531 PASS y build. Configuración Chromium12/WebKit4;
operadora WebKit3 tamaños; matriz de linajes, instalación vacía, historias1/2,
37 baselines disponibles, negativos y upgrade176 desde baseline/historia PASS.
El informe enlazado conserva logs y huellas. No se suman los22 casos focales otra
vez al total completo. Aserciones monetarias intactas.

BLOQUEADO: cambiar entidad con historia, contradicción jurídica previa, scope176
sin nueva revisión global, representación vencida/revocada y fiscalidad no soportada.
NO EJECUTADO: migración o consultas a PostgreSQL persistente, producción, operación
externa/gubernamental, publicación o cambios comerciales. La evidencia local no
certifica la validez gubernamental de documentos ni reconstruye activos históricos
REC ausentes. La ruta baseline174 sin archivo original permanece NOT VERIFIED;
las demás rutas históricas no ejecutadas tampoco se declaran probadas.

El29/10 el propietario autorizó y se aplicó el upgrade local persistente por su
flujo oficial, con mantenimiento, respaldo restaurado y comprobación de historia.
[Informe de aplicación y continuidad](../../../deployment/reports/local-schema177-applied-2026-10-29.md).
El estado vigente está en PROJECT_STATE; los NO EJECUTADO anteriores describen
el alcance de implementación del28/10. Ningún operador futuro debe trasladar
fondos/historia para superar un preflight.


## Completar una identidad histórica ausente — 2026-11-01

Autorización concreta del propietario para resolver el bloqueo de Empresa Demo;
confirmó que la empresa y toda su historia son exclusivamente sintéticas. Las
versiones nuevas182/183 permiten registrar una identificación ausente de la misma
empresa DIRECT/COMPANY. No permiten sustituir un RNC/cédula ya fijado, cambiar
PERSON a COMPANY ni convertir al pagador en otra institución. No se reescribe177.

Se añade un recibo append-only, una versión de operadora con evidencia registrada
y auditoría. La autoridad es exclusivamente el dueño de migración; el runtime
público no tiene INSERT/UPDATE/DELETE/TRUNCATE sobre los recibos ni puede usar
el origen de mantenimiento. El caso legado cuyo nombre histórico era el nombre
comercial admite la razón social actual mediante183, conservando ambos valores.
No se modifica la identidad comercial, préstamos, snapshots, documentos ni dinero.
La aprobación de ahorro sigue separada y obligatoria.

`backend/tools/complete-local-synthetic-operator.mjs` es una herramienta offline
exclusiva para datos sintéticos locales confirmados, no un endpoint ni un proceso
jurídico productivo. Verifica el nombre confirmado, rol migrador, OWNER vigente,
identidad declarada y ausencia de contradicciones en emisores documentales,
autoridades de cuentas y perfiles fiscales. Requiere respaldo/restauración previa;
usa lock de operadora, transacción y recibo para ejecución concurrente/idempotente.
Su archivo de evidencia se identifica expresamente como sintético; no representa
una licencia ni una revisión legal real. No debe usarse para regularizar datos
reales. Una contradicción se detiene, no se reasigna ni se oculta.

Prueba reproducible exclusivamente desechable:
`bash deployment/tests/operator-identity-completion-local.test.sh`.
Incluye181→183 oficial, SQL repetido, denegación runtime, RLS, sustitución,
recibos inmutables, concurrencia, vista pública válida y ausencia de concesión de
ahorro. El estado de aplicación local y resultados globales están en PROJECT_STATE.
