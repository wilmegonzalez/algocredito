# COLLECTIONS OPERATIONS / DELINQUENCY AUDIT — AlgoCrédito 1.3.16

Fecha de cierre: 2026-10-07. Schema **146 → 146**, sin migraciones.
Alcance: gestión operativa, autorización, privacidad, consultas y presentación.
Financial Core **PROTECTED**; semántica financiera modificada por esta tarea: **NO**.
No se crearon otro motor de cobranza, aging, saldo, pagos, asignaciones o auditoría.
No commit, push, tag ni deploy. Esto no certifica producción.

## A. Arquitectura existente

| Autoridad | Implementación reutilizada | Datos y responsabilidad |
| --- | --- | --- |
| Collections | `backend/src/modules/collections/{collections.service,collections.repository,collections.schemas,collections.routes}.ts` | `collection_actions`, `payment_promises`, `payment_agreements`; cartera, resumen diario, gestiones e historial |
| Arrears authority | `loans/late-fee.repository.ts`, `loans/loan-balance.sql.ts`, `installments`, `payment_allocations` | Cronograma activo e importes persistidos; devengo/condonación de mora y balances siguen siendo autoridad financiera |
| Aging | `portfolio-aging/portfolio-aging.repository.ts` y servicio | `portfolio_aging_buckets`, `portfolio_aging_snapshot_runs`, `portfolio_aging_snapshot_loans`; cartera actual, snapshots, migración entre tramos y recuperación |
| Assignments | `business-officers`, `portfolio-management` | `loans.assigned_to` es la asignación actual del préstamo; historial, destinos, segmentos, trabajos y worker existentes |
| Promises | `payment_promises`, rutas de Collections | Compromisos operativos; no son pagos ni allocations |
| Agreements | `payment_agreements`, documentos soporte del préstamo | Compromisos con términos y documento firmado opcional; no son workouts |
| Notes / contacts | `collection_actions` | Tipo, resultado, nota, actor, fecha, seguimiento, evidencia, geolocalización opcional e identificador offline |
| Reports | `reports/{report-catalog,reports.repository}.ts`, `exports`, dashboard | Reportes operativos y exportaciones consumen préstamos, cuotas y pagos existentes |
| Audit / timeline | `audit_logs`, `shared/utils.ts`, `timeline` | Auditoría canónica y timeline consultado sobre las entidades originales, sin duplicarlas |
| Work queue / agenda | `operations/{tasks.service,work-inbox.repository,agenda.repository}.ts` | Cuotas próximas/vencidas, promesas vencidas y seguimientos derivados de fuentes existentes |
| Metas de cobranza | `collection-goals` backend/frontend y worker existente | Metas mensuales, cartera inicial congelada, progreso, atribución y resultados sobre hechos reales; no scoring |
| Frontend | `frontend/src/app/features/{collections,loans,portfolio}` | `/cobranza`, operaciones del préstamo, cartera, filtros, tabla/tarjetas/compacto; backend sigue decidiendo permisos y deuda |

Endpoints reales, bajo `/api`:

- `GET /collections/delinquency`, `GET /collections/daily`, `GET /loans/:loanId/collections`: `collections.view`.
- `POST /loans/:loanId/collections/actions`, `/promises`, `/agreements`: `collections.create`.
- `POST /loans/:loanId/collections/late-fee-waivers`: permiso separado `collections.late-fee.waive`.
- `GET /collections/late-fees`, `/collections/late-fee-waivers`: `collections.view`.
- Aging, asignaciones, exportaciones y timeline conservan sus routers y permisos actuales.

La consulta opera mediante `withTenant` y contexto de sucursal/RLS existente.
Un préstamo no visible responde 404 en auxiliares; no se aceptan tenant o roles enviados
por el navegador como autorización. No se cambió el lifecycle de Loans.

## B. Existing-first

**Reutilizado:** cuotas/deuda/mora, catálogo de estados vivos, políticas y timezone,
RLS, scope `portfolio.assigned`, privacidad de clientes archivados, audit, formatter
CSV, máscaras de datos sensibles, asignaciones, agenda y documentos existentes.

**Extendido:** filtro de lectura opcional `delinquency=OVERDUE` en el listado de
préstamos; scope de las consultas históricas y de cinco exportaciones existentes.

**Corregido:** confusión DEFAULTED/mora, promesas OPEN omitidas, acceso a historiales
y timeline, privacidad, replay offline cruzado y CSV de cartera.

**Nuevo:** dos archivos de pruebas backend y un spec frontend. El pequeño helper SQL
reutiliza el predicado de cuotas vencidas ya existente; no calcula deuda ni introduce
otro servicio, tabla, flag persistido o workflow.

## C. Matriz de capacidades

| Capacidad | Estado al cierre | Implementación actual | Gap | Prioridad | Recomendación |
| --- | --- | --- | --- | --- | --- |
| Cartera vencida | EXISTE Y FUNCIONA | Collections + cuotas activas con saldo vencido | Ninguno demostrado en matriz | — | Mantener autoridad existente |
| Filtro En mora de Préstamos | EXISTE PERO TENÍA DEFECTO; CORREGIDO | Query backend + filtro Angular | Usaba DEFAULTED | P1 cerrado | Consumir `delinquency=OVERDUE` |
| Aging actual | EXISTE Y FUNCIONA | Buckets configurables y read model actual | Risk label usa rangos fijos distintos de buckets configurables | P2 | Explicar diferencia antes de cambiar producto |
| Historia aging / recuperación | EXISTE PERO TENÍA DEFECTO; CORREGIDO | Snapshots y allocations reales | Faltaba scope actual de cartera | P1 cerrado | Mantener importes históricos; filtrar acceso |
| Asignación / reasignación | EXISTE Y FUNCIONA | `loans.assigned_to`, jobs/worker/historia | Carrera autorización–reasignación no probada aquí | P2 | Prueba dirigida antes de cambiar locks |
| Historia de asignaciones | EXISTE PERO TENÍA DEFECTO; CORREGIDO | `loan_portfolio_assignments` | Faltaba filtro por cartera del lector | P1 cerrado | Reutilizar misma autoridad de acceso |
| Notas y contactos | EXISTE Y FUNCIONA | `collection_actions` | No entrega mensajes por proveedores externos | Decisión de negocio | No construir CRM paralelo |
| Seguimientos | EXISTE Y FUNCIONA | `next_follow_up_date`, agenda e inbox | Finalización formal de seguimiento no expuesta | P2 / negocio | Extender workflow existente si se autoriza |
| Promesas | EXISTE PARCIALMENTE | Alta, fecha, monto, nota, estado e historial | No endpoint de resolución/conciliación automática con pagos | P2 / negocio | Definir correspondencia antes de automatizar |
| Resumen diario de promesas | EXISTE PERO TENÍA DEFECTO; CORREGIDO | Conteo sobre préstamos visibles | Consultaba PENDING en vez de OPEN | P1 cerrado | Mantener estados DB reales |
| Agreements | EXISTE PARCIALMENTE | Alta, términos y documento firmado | Sin workflow de resolución expuesto | Negocio | No confundir con reestructuración |
| Workout / refinanciación | EXISTE Y FUNCIONA | Módulo certificado existente | Reverso comercial y otras deudas previas fuera de alcance | Negocio / externo a esta fase | No modificar Loans ni workout |
| Waivers | EXISTE Y FUNCIONA | Servicio, permiso separado, motivo/audit | Umbral/maker-checker pendientes; workbench no lista DEFAULTED | Negocio / P2 | No inventar umbrales ni cálculo |
| Castigo | EXISTE Y FUNCIONA en Accounting | `loan_charge_offs`, evento/journal canónicos | Vista operativa específica de castigos no unificada | P2 / negocio | Consumir autoridad contable; no alterar status |
| Garantes / garantías | EXISTE Y FUNCIONA en alcance previamente auditado | `guarantees`, documentos privados, vínculos al préstamo | Liberación/legal/valoración requieren definición previa | Negocio | Consumir recursos existentes autorizados |
| Timeline | EXISTE PERO TENÍA DEFECTO; CORREGIDO | UNION de entidades originales | Eventos de cobranza sin `collections.view` | P1 cerrado | Filtrar antes de LIMIT |
| Cola / agenda | EXISTE Y FUNCIONA | Inbox/tareas/agenda operativos | No scoring predictivo ni casos CRM independientes | No requerido / negocio | Reutilizar, sin scheduler nuevo |
| Metas y productividad | EXISTE Y FUNCIONA en suite existente | `collection-goals`, snapshots, atribución de pagos y worker | No confundir progreso de meta con prioridad predictiva | — | Reutilizar métricas y evidencia existente |
| Reportes | EXISTE Y FUNCIONA con límites | Catálogo actual y scope SQL | Filtrar cliente puede ser más restrictivo que acceso por préstamo | P2 | No relajar sin test y contrato |
| Exportaciones | EXISTE PERO TENÍA DEFECTO; CORREGIDO | Cinco queries del catálogo y CSV de cartera | Scope, máscara, audit y CSV injection corregidos | P1 cerrado | Usar protecciones existentes |
| Dashboard del oficial | EXISTE PERO TENÍA DEFECTO; CORREGIDO | `officerPortfolio` | Mezclaba cuotas históricas cerradas y omitía OPEN vencidas | P1 cerrado | Misma población viva para indicadores de vencimiento |
| Búsqueda / paginación | EXISTE Y FUNCIONA en matriz | Search y count scoped | Páginas vacías pueden perder total en consultas con window count | P2 | Test específico antes de ampliar contrato |
| Tenant / cartera / sucursal | EXISTE; ENDURECIDO | Auth verificada + RLS + assignment | Casos fuera de scope corregidos | P1 cerrado | Backend como autoridad |
| Auditoría | EXISTE; EXTENDIDA | Eventos canónicos en `audit_logs` | Sin audit CSV cartera antes de esta fase | P1 cerrado | No otro audit log |

## D. Mora vs DEFAULTED

**Mora operacional:** préstamo vivo (`DISBURSED`, `ACTIVE`, `DEFAULTED`) con cuota
activa no PAID, `total_amount > paid_amount` y `due_date < fecha_operativa` del tenant.
Se consumen importes persistidos; no se recalculan cronograma, interés o mora en Angular.
El helper `overdueInstallmentExistsSql` expresa pertenencia al conjunto, no una fórmula
monetaria. Montos y cargos siguen procediendo de sus autoridades existentes.

**DEFAULTED:** estado formal de préstamo. No implica necesariamente una cuota vencida.
Antes, En mora enviaba `status=DEFAULTED`. Ahora envía `status=''` y
`delinquency=OVERDUE`. La query de filas y la de count usan el mismo filtro,
scope y búsqueda. El parámetro es opcional y conserva consumidores anteriores.
Las etiquetas de DEFAULTED se presentan como «Incumplimiento formal».

Pruebas reales: ACTIVE vencido aparece; ACTIVE corriente y DEFAULTED corriente
no aparecen en OVERDUE; préstamo cerrado con cuota histórica pendiente tampoco.
No se asignó DEFAULTED, no se creó declare-default ni rehabilitación.

## E. Cartera vencida / Aging

Collections entrega préstamo/cliente autorizado, cuotas y monto vencidos, días de
atraso, próximo vencimiento y saldo; historial aporta gestiones/promesas/acuerdos.
No existe en esa lista una columna única con toda la última/próxima gestión y
promesa activa agregadas. Es una mejora operativa P2, no otra pantalla obligatoria.

Aging YA tiene buckets tenant-configurables. Defaults encontrados, sin modificarlos:
CURRENT 0; DAYS_1_30 1–30; DAYS_31_60 31–60; DAYS_61_90 61–90;
DAYS_91_120 91–120; DAYS_121_PLUS desde 121. Snapshots conservan sus importes,
fechas y tramos originales. Series, migraciones entre tramos y recuperación ahora
filtran por asignación actual y préstamo actualmente visible en RLS de sucursal.

Las etiquetas CURRENT/LOW/MEDIUM/HIGH/CRITICAL de Collections son rangos de días
existentes (0, 1–30, 31–60, 61–90, 91+); no son scoring ni IA. No se inventaron buckets.

## F. Asignaciones

`loans.assigned_to` determina cartera actual; `clients.assigned_to` no concede
todos los préstamos de un cliente compartido. Business officers valida membresía;
portfolio management reutiliza segmentos, destinos TEAM/BRANCH/ROUTE/CAMPAIGN,
trabajos, items, historial y worker existentes.

El historial expone actor/fechas y estado original solamente para préstamos
actualmente visibles. Sucursal se controla con contexto servidor y RLS. No se
reescribe la historia según la nueva asignación, ni se otorgan accesos históricos
por haber sido gestor anteriormente. No se modificó el worker de reasignación.

## G. Notes / Contacts

`collection_actions` soporta CALL, VISIT, COMMENT, MESSAGE y OTHER; resultado,
nota, fecha/actor, próxima gestión, evidencias y ubicación opcional con controles
existentes. `clients.notes` permanece separado. MESSAGE no demuestra envío real
de WhatsApp/email. No se añadió proveedor ni CRM.

Se corrigió replay offline entre préstamos: la clave existente es tenant + actor
+ offlineId, pero el replay ahora debe corresponder también al préstamo solicitado.
Si no, 409 `COLLECTION_ACTION_IDEMPOTENCY_CONFLICT`; no crea segunda acción ni
auditoría de éxito. Mismo préstamo/clave devuelve la gestión original. No hay
fingerprint completo de payload: cambiar contenido con la misma clave sigue
retornando el original; se documenta P2, no se afirma una semántica nueva.

## H. Promesas

Modelo actual: monto NUMERIC(14,2) positivo, fecha prometida, notas, actor,
timestamps y `resolved_at`. Estados DB: **OPEN, KEPT, BROKEN, CANCELED**.
Hay alta y lectura; no se encontró ruta de resolución ni job que marque KEPT
por un pago. OPEN vencida se muestra operativamente vencida en agenda/inbox y
ahora en dashboard; no se persiste BROKEN automáticamente por este cambio.

Promesas vencidas/hoy cuentan en resumen diario usando OPEN, no el inexistente
PENDING. La prueba compara préstamos, cuotas, allocations, pagos y eventos
contables antes/después de la promesa: no hay efecto financiero. Un pago real
actualiza cartera; la promesa sigue OPEN porque su cumplimiento necesita contrato
de correspondencia, no una inferencia arbitraria.

## I. Agreements / Workouts

Agreements: **ACTIVE, FULFILLED, BREACHED, CANCELED**, `terms_snapshot`, actor y
documento firmado opcional. Se verifica tenant, préstamo, documento SIGNED y no
archivado. No cambia cuotas/saldos ni inicia workout. La prueba demuestra rechazo
de documento de otro préstamo y ausencia de efectos financieros.

Workouts siguen siendo la autoridad certificada de modificación de deuda y
cronograma. Collections consulta la población resultante y excluye fuentes
cerradas de las vistas de vencimiento; no copia garantías ni recrea cronogramas.
No se modificó aplicación, aprobación, SOURCE_CHANGED ni reglas de reverso.

## J. Waivers / Castigos

Waiver usa `collections.late-fee.waive`, motivo, idempotencia, locks y audit
`LOAN_LATE_FEE_WAIVED` existentes. Consultar no permite condonar. No se cambió
importe/devengo. Umbral y maker-checker: **BUSINESS DECISION PENDING**.
El workbench existente lista DISBURSED/ACTIVE; disponibilidad de DEFAULTED queda P2.

Castigo tiene autoridad en `accounting/loan-accounting.service.ts`,
`loan_charge_offs`, `accounting_events` y journals. Request/aplicación y
segregación siguen su contrato. No se infiere castigo de loan.status ni se cambia
estado para arreglar filtros. No se realizó otra auditoría contable ni cambios allí.

## K. Garantes / Garantías

Reutilizados `guarantors`, `collateral_assets`, vínculos, `guarantee_documents` y
`stored_files`, con permisos/contexto de préstamo. La auditoría canónica previa
[Garantes y garantías](GUARANTORS_COLLATERAL_AUDIT_1_3_16.md) conserva su autoridad.
La suite PostgreSQL completa reejecuta sus negativas de tenant/cartera/archivados
y concurrencia. Collections no conserva copias ni añade ejecución judicial,
tasación, realización, liberación o codeudor.

## L. Reporting / Exports

Catálogo real: LOANS, INSTALLMENTS, PORTFOLIO, AGING_BALANCE, OVERDUE_LOANS,
COLLECTION_PROJECTION, COLLECTIONS_PERIOD, COLLECTIONS_MONTHLY,
PORTFOLIO_BY_COLLECTOR, PAYMENT_PROMISES, PAYMENTS_RECEIVED, DELINQUENT_CLIENTS,
LOAN_WORKOUTS, entre otros. Reports consume las autoridades SQL ya implementadas,
no un motor nuevo. No se cambiaron sus fórmulas ni generadores PDF en esta tarea.

Exportaciones corregidas: LOANS, PAYMENTS, OVERDUE_INSTALLMENTS, PAYMENT_PROMISES,
DISBURSEMENTS. Ahora siguen assignment actual, sucursal/RLS y privacidad de
archivados. Vencidas también excluye préstamos cerrados y cuotas sin saldo.
Prueba no vacía: dos pagos reales TRANSFER de 10, uno por gestor; el export del
gestor A incluye su pago y excluye el de B. Misma separación en las cinco queries.

CSV de portfolio reutiliza `csvCell` canónico para neutralizar prefijos de fórmula
y escapar comillas, máscara de documento salvo `sensitive.export` y
`DATA_EXPORTED`. No elimina el permiso `portfolio.export` ni añade otro exportador.

Metas de cobranza YA existe en `collection-goals`: permisos propios
`collection-goals.view/manage`, metas mensuales, snapshots iniciales, progreso,
activación/cierre/cancelación y atribución explícita de pagos. Métricas incluyen
cobros, capital/interés/mora recuperados, pagos, regularización, clientes contactados,
promesas cumplidas y recuperación/reducción aging. Consume `currentPortfolioCte`,
pagos confirmados/allocations y evidencia de asignación histórica. No implica
cumplimiento automático de promesas ni scoring. La prueba PG existente de metas,
confirmados, reversos y asignación histórica entre tenants pasó en el runner completo;
no se modificaron su lógica, snapshot inicial congelado ni resultado cerrado.

Dashboard de oficial excluye cuotas de préstamos cerrados de vencimiento/hoy y
monto vencido, y reconoce OPEN vencidas además de BROKEN. No se cambian balances
financieros: el KPI de saldo/préstamos activos sigue DISBURSED/ACTIVE, mientras
cartera operativa viva admite DEFAULTED. Diferencia de población documentada P2;
no se garantiza igualdad entre indicadores con significado distinto.

## M. Seguridad / Privacidad

- **Tenant:** joins/predicados tenant y RLS vigentes. Tenant equivocado no accede.
- **Portfolio:** préstamo, no cliente compartido, determina scope; count, export,
  assignment history, aging recovery y timeline respetan esa autoridad.
- **Branch:** contexto servidor/RLS; otro branch bloqueado en lectura y escritura.
- **Archived:** Collections reutiliza `canReadArchivedClients`; historia, alta,
  diario/cartera y exports ocultan archivado/anónimo sin permisos canónicos.
  Propietario/actor autorizado mantiene consulta de retención según política actual.
- **Permissions:** 15 rutas reales bloquean 403/PERMISSION_DENIED sin permiso.
  Timeline filtra promesas/acuerdos/gestiones con `collections.view` ANTES del LIMIT.
- **PII:** CSV de cartera enmascara identificación sin permiso sensible; audit de
  export contiene tipo/conteo/actor, no el dataset completo. No se añadieron logs
  técnicos de documentos, teléfonos, credenciales o tokens.

La prueba incluye cliente con dos préstamos de distintos gestores: el gestor A
no recibe historial ni promesas del préstamo B. No se declara auditoría externa
de storage ni autenticación/DPoP navegador por haber probado routers y servicios.

## N. Concurrencia

| Caso | Evidencia ejecutada | Resultado / límite |
| --- | --- | --- |
| Dos acciones, misma offline key | Dos peticiones concurrentes a servicio real + PostgreSQL | PASS: 201/200, mismo ID, una acción y un audit |
| Retry contra otro préstamo | Servicio/constraint reales | PASS: 409, sin nueva gestión |
| Crear promesa/acuerdo vs deuda | Snapshot real antes/después | PASS: no cambia autoridad financiera; prueba secuencial |
| Pago y actualización de cartera | Payments reales 10 + 90 | PASS: cartera refleja el cierre desde cuotas; no fulfillment inventado |
| Concurrencia Payments/Cash/workout | Suites P0 existentes en PG completo | PASS; no modificadas |
| Reassignment durante alta operativa | No se ejecutó carrera específica | No afirmar serialización: loanForActor lee autorización sin nuevo lock |
| Dos gestores editan promesa | No existe endpoint de edición/resolución | No aplica al API actual |
| Promise + pago simultáneos / waiver + consulta | No ensayo específico adicional aquí | No afirmar snapshot distribuido o atomicidad nueva |

No se añadieron locks por hipótesis. Reasignación concurrente es límite de evidencia
y candidato P2 de prueba; no se demostró fuga explotable en esa carrera.

## O. Defectos reproducidos

Todos se corrigieron reutilizando autoridad existente; ninguno requirió semántica
financiera protegida. P0 demostrados abiertos: **0**; P1 del alcance abiertos: **0**.

| ID / prioridad | RED / causa | Cambio mínimo | GREEN |
| --- | --- | --- | --- |
| CO-01 P1 | ACTIVE vencido ausente de En mora: filtro DEFAULTED | Read predicate backend + delinq opcional + mapping/labels UI | ACTIVE vencido visible, corriente/formal corriente excluidos, count correcto |
| CO-02 P1 | Promesa hoy OPEN contada como 0 por PENDING | Estado real OPEN en diario | Una promesa propia cuenta; ajena no |
| CO-03 P1 | Queries de cinco exports ignoraban cartera | Assignment y privacidad existentes en queries | Datos reales de ambos gestores, export únicamente propio |
| CO-04 P1 | Serie/recuperación aging incluía préstamos ajenos | Scope actual de loan con importes snapshot intactos | 3 préstamos propios; recuperación propia 10 frente al global 20 |
| CO-05 P1 | Historia asignación incluía otro préstamo | Filtro actual assigned_to | Solo préstamo permitido |
| CO-06 P1 | Offline key de otra gestión devolvía falso éxito | Replay ligado al loan solicitado, conflicto estable | 409; retry válido conserva 201/200 e ID |
| CO-07 P1 | Auxiliares Collections accedían a cliente archivado sin privilegio de retención | Helper canónico de privacidad | 404/0 para actor normal; consulta autorizada preservada |
| CO-08 P1 | CSV cartera permitía contenido fórmula; máscara/audit canónicos ausentes | Reutilizar formatter/mask/audit | Celda neutralizada, documento masked, DATA_EXPORTED presente |
| CO-09 P1 | Timeline mostraba PROMISE sin collections.view | Gate SQL previo a orden/LIMIT | Sin permiso no hay eventos de cobranza; con permiso solo préstamos propios |
| CO-10 P1 | Dashboard contaba préstamo cerrado vencido y omitía OPEN vencida | Población viva + estado OPEN/fecha, sin mutación | Overdue correcto y promesa vencida visible |

RED procede de ejecución dirigida previa a correcciones; en historia se reprodujo
el query-path anterior controladamente y se restauró el nuevo scope. No se cuentan
errores de preparación de fixtures como defectos del producto. Los pagos reales
añadidos a fixtures posteriores evitan una prueba vacía de PAYMENTS. CSV tiene
RED de neutralización y evidencia fuente de ausencia de máscara/audit; no se
inventa un RED separado para cada assertion de la misma corrección.

### Archivos de esta tarea

Paths relativos a la raíz. No representa todo el diff acumulado previo ni cambios
de la tarea visual paralela.

| Archivo | Tipo | Cambio / razón |
| --- | --- | --- |
| `backend/src/modules/collections/collections.repository.ts` | EXTENDIDO | Predicado de pertenencia a cartera vencida, sin fórmula nueva |
| `backend/src/modules/collections/collections.service.ts` | CORREGIDO | OPEN, privacidad y conflicto de replay |
| `backend/src/modules/loans/loans.service.ts` | EXTENDIDO | Solo getLoans: filtro/count/read model; no originación ni lifecycle |
| `backend/src/modules/dashboard/home.repository.ts` | CORREGIDO | Población de vencimiento y promesas, sin writes |
| `backend/src/modules/exports/exports.repository.ts` | CORREGIDO | Scope/archivados de cinco exports; preservar corrección CLIENTS previa |
| `backend/src/modules/exports/export-catalog.ts` | REUTILIZADO | Exportar formatter CSV ya existente, misma protección |
| `backend/src/modules/portfolio-management/portfolio-management.service.ts` | CORREGIDO | Mask/audit/formatter CSV y contexto para historia |
| `backend/src/modules/portfolio-management/portfolio-management.repository.ts` | CORREGIDO | Scope lectura del historial |
| `backend/src/modules/portfolio-aging/portfolio-aging.service.ts` | CORREGIDO | Propagar contexto de autorización |
| `backend/src/modules/portfolio-aging/portfolio-aging.repository.ts` | CORREGIDO | Filtrar historia/recovery; importes históricos intactos |
| `backend/src/modules/timeline/timeline.{service,repository}.ts` | CORREGIDO | Permiso Collections; preservar cambios previos de Customers |
| `frontend/src/app/features/loans/data-access/loans-api.service.ts` | CORREGIDO | Mapping OVERDUE → delinquency |
| `frontend/src/app/features/loans/domain/loans-page.logic{,.spec}.ts` | CORREGIDO | Filtro y expectativa UX; ninguna assertion financiera |
| `frontend/src/app/shared/utils/ui-language.ts` | CORREGIDO | DEFAULTED se etiqueta Incumplimiento formal |
| `frontend/src/app/features/portfolio/domain/portfolio-management.normalizers.ts` | CORREGIDO | Misma etiqueta formal |
| `frontend/src/app/features/portfolio/domain/portfolio-management.domain.spec.ts` | CORREGIDO | Expectativa de etiqueta |
| `frontend/src/app/features/portfolio/pages/portfolio-management.page.html` | CORREGIDO | Etiqueta formal del filtro |
| `backend/test/postgres-collections-operations-audit.test.ts` | NUEVO | 23 subcasos + raíz sobre PG real y servicios existentes |
| `backend/test/collections-operations-authorization.test.ts` | NUEVO | 15 negativas HTTP sobre routers reales |
| `frontend/src/app/features/loans/data-access/loans-delinquency-api.service.spec.ts` | NUEVO | Contrato HTTP del filtro y DEFAULTED formal |
| Este informe y `docs/{ARCHITECTURE,DECISIONS,INVARIANTS,PROJECT_STATE,TESTING}.md` | DOCUMENTADO | Contrato, reglas y evidencia actual sin sustituir auditorías P0 |

## P. Funcionalidades faltantes

**REALMENTE FALTA:** resolución expuesta de promesas/acuerdos, workflow de finalización
del seguimiento y vista agregada última/próxima gestión en cartera. La ausencia
no autoriza inventar efectos financieros, scheduler, tablas o reglas.

**REQUIERE DECISIÓN DE NEGOCIO:** matching promesa–pago, cumplimiento parcial,
cancelación/sustitución de acuerdos, DEFAULTED/rehabilitación, waiver maker-checker,
scoring/priorización distinta de días, CRM/contactos externos, workflows legales.

**NO REQUERIDO ACTUALMENTE:** segundo motor de deuda/aging/pagos, segunda persona de
garante, otro audit, nueva copia de timeline, nuevo assignment engine o flag mora
persistido. Ya existen autoridades suficientes para el alcance probado.

## Q. Business decisions pending

1. DEFAULTED y rehabilitación: transición formal y autorizaciones requieren contrato
   específico y autorización del Financial Core; no sirven para filtros.
2. Waivers: umbrales, maker-checker y autoridad comercial, pendientes previos intactos.
3. Promesas/acuerdos: cuándo y con qué pago se cumplen, parcialidad, fecha y resolución.
4. Scoring: no confundir buckets de antigüedad ni etiquetas actuales con predicción.
5. Nuevos workflows legales/contactos/seguimientos: definir primero sobre módulos existentes.

## R. Tests

Ejecuciones locales reales sobre código del checkout; PG temporal aislado, baseline146
verificado, usuario sin BYPASSRLS, loopback y limpieza de recursos. No DB productiva
ni cobros externos. Los doubles Request/Response del test PG representan transporte;
la consistencia de préstamos, cuotas, pagos, allocations, snapshots y audit se prueba
en servicios/DB reales. Authorization usa routers reales con auth sintética fiable.

| Validación | Resultado ejecutado | Evidencia / límite |
| --- | --- | --- |
| Focused PostgreSQL Collections | **PASS 24/24**, 0 FAIL, 0 SKIP | 23 subcasos + raíz; `postgres-collections-operations-audit.test.ts` |
| Focused frontend | **PASS 28/28** | Specs del contrato/filtros/portfolio |
| Authorization + migration integrity | **PASS 15/15**, 0 SKIP | 91 negativas HTTP: Collections15, Loans12, Accounting52, Guarantees12; integridad9 tests |
| PostgreSQL completo | **PASS 611/611**, 0 FAIL, 0 SKIP | 105 archivos del runner canónico; incluye suites P0 y nuevo Collections |
| Backend completo | **FAIL: 964 PASS, 3 FAIL, 164 SKIP** | Tres assertions PDF afectadas por tarea visual paralela confirmada por usuario |
| Frontend completo | **PASS 1178/1178** | ChromeHeadless154 |
| P0 financieros | **PASS en runner completo** | Loans, payments/reversals/workouts, Cash, Accounting y Financial E2E; expectativas P0 intactas |
| Financial E2E P0-4 | **PASS 31/31** | Incluye F04-03 físico/cambio/concurrencia/legacy |
| Typecheck backend / frontend app / spec | **PASS** | tsc y scripts existentes |
| Builds backend / frontend producción | **PASS** | Scripts existentes |
| Migration integrity | **PASS 9/9** | También incluida en gate dirigido; baseline146 restaurado en runner |
| git diff --check | **PASS** | Verificación al cierre |
| E2E navegador de Collections / proveedores externos | **NO EJECUTADO** | Specs DOM/HTTP y PG no son prueba manual completa de navegador |

Skips backend: 163 raíces PostgreSQL habilitadas en el runner separado y una revisión
Dart sin proyecto Mobile en este checkout. No equivalen a 163 subcasos: al habilitar
DB se expanden; runner PG termina con cero omisiones. No sumar suites P0 solapadas
al total ni presentar los conteos históricos 21/149/200 como runs focalizados nuevos.
El reporter muestra117 omisiones PG genéricas y46 con razón RUN_POSTGRES_TESTS,
además de la revisión Mobile; las dos ejecuciones backend terminaron964/3/164.

Fallos backend observados:

- `exports the amortization view as a user-friendly PDF` (`amortization.test.ts`).
- `una nómina sin cerrar avisa de que puede cambiar` (`payroll-export.test.ts`).
- `los días trabajados solo aparecen cuando se prorrateó` (`payroll-export.test.ts`).

Los generadores PDF cambian en paralelo para mejorar visualización, confirmado por
el usuario. Las assertions buscan etiquetas/texto anteriores: amortización espera
`Liquidacion`, y nómina texto con acentos ahora codificados mediante escapes PDF.
No se editaron esos archivos ni tests para conseguir PASS. El gate
backend global **permanece FAIL en esta evidencia** y necesita su cierre separado.
No es un fallo de Collections reproducido ni una certificación de calidad global.

Comandos reproducibles:

```bash
# raíz: baseline/PG temporal y todas las suites DB, sin .env ni DB existente
bash deployment/tests/postgres-complete.test.sh
# backend: HTTP/rutas y suite sin DB real
cd backend
npm run test:build
npm run build
# frontend
cd ../frontend
npm run typecheck
npm run typecheck:spec
npm test -- --watch=false --browsers=ChromeHeadless
npm run build -- --configuration production
```

Para repetir Collections solo, usar una DB exclusivamente de test habilitada según
[TESTING](../../docs/TESTING.md); no ejecutar el spec PG contra desarrollo/producción.
Logs de ejecución locales temporales: `/tmp/algocredito-collections-{focused-final,
postgres-full,backend-full,frontend-full,authorization}.log`. Este documento conserva
resultados; dichos logs no son artefactos versionados ni contienen PII productiva.

## S. Financial Core

**FINANCIAL CORE: PROTECTED. FINANCIAL CORE SEMANTICS MODIFIED: NO.**

Comparación con snapshot de entrada: database/migraciones/baseline/EXPECTED_SCHEMA
no cambian; tampoco policy/scope financiero. Todas las suites backend P0 y Financial
E2E permanecen byte a byte iguales. De 140 paths de tests en inventario amplio,
139 no cambian; el restante es `loans-page.logic.spec.ts`, únicamente una expectativa
de filtro UX DEFAULTED → OVERDUE, autorizada en esta tarea. No es una assertion
financiera y no modifica/elimina casos P0.

Archivos compartidos modificados aquí: consultas de lectura, filtros de acceso,
presentación y eventos de auditoría operacional. Sumas/formulas de aging, snapshots,
allocations, devengo, payoff, cronogramas, journals y transiciones quedan intactos.
No se modifican migraciones144/145/146 ni se introduce flag financiero persistido.
No se rebaselinea ni se añaden hashes obligatorios/guards técnicos.

La comparación detectó por separado cambios concurrentes en contratos, amortización,
nómina, reportes y workouts PDF más `modern-pdf.ts`, confirmados por el usuario como
tarea visual. Se preservaron. No se atribuyen a esta auditoría ni se certifica aquí
la tarea paralela; sus tres fallos de suite están explícitos en R.

## T. Recomendaciones

**P0:** 0 defectos demostrados abiertos de esta auditoría.

**P1:** 0 defectos demostrados abiertos de Collections fuera del core protegido;
CO-01…CO-10 corregidos. Cerrar en la tarea visual el gate global backend fallido
antes de considerar un release; esta auditoría no autoriza producción.

**P2:** definición de resolución promesas/acuerdos/seguimientos; test de race de
reasignación y autorización; payload fingerprint offline; paginación de historias;
count en página vacía; requests frontend desactualizadas; acciones de solo consulta
en pantalla de operaciones; filtro Reports por cliente más restrictivo; DEFAULTED
en workbench de waiver y significado de KPIs/rangos. No implementados por preferencia.

**P3:** mejoras visuales/contextuales de timeline y presentación de estados de
acuerdos (label heredado COMPLETED vs estado real FULFILLED); documentación de rangos.

**Dependencias externas:** E2E manual completo de navegador y proveedores/canales
de contacto si se autorizan. Backup operativo y release conservan sus pendientes
previos; la evidencia Debian existente no se repite ni se revoca.
YubiKey/AlgoBack/3DS no se reabren en esta fase.

## VEREDICTO

**COLLECTIONS OPERATIONS ASSESSED** en el alcance probado.

Auditoría completa, sin P0/P1 demostrado abierto de Collections; mora consume
autoridad existente, DEFAULTED conserva significado formal, tenant/cartera/sucursal
endurecidos y Financial Core sin modificación semántica. El resultado no declara
PASS al backend global ni READY FOR PRODUCTION: tres fallos PDF paralelos quedan
documentados y fuera de las correcciones de esta tarea.


## Addendum — gestión de cobranza y seguimiento (2026-10-12)

### A. Inventario y baseline

Entrada limpia: HEAD `e56e771`, producto detectado 1.3.23, schema/baseline 153.
Se inspeccionaron Collections, Mis tareas, operaciones del préstamo, scope y
contratos inmediatos. No se reconstruyó el módulo ni se reabrieron decisiones financieras.

| Capacidad | Estado actual | Reutilización / mejora | Límite o decisión pendiente |
| --- | --- | --- | --- |
| Cartera vencida | EXISTE Y FUNCIONA | Query paginada Collections y autoridades vigentes de cuotas/mora | DEFAULTED conserva su significado formal |
| Vencimientos de hoy | EXTENDIDA | `status=TODAY` en el mismo listado; fecha operativa del tenant | Un préstamo puede tener otra cuota anterior vencida |
| Indicadores diarios | REUTILIZADA | GET `/api/collections/daily` existente, presentado en web | Cuotas, clientes y promesas son unidades diferentes |
| Prioridades | REUTILIZADA | Orden actual: días de atraso DESC, vencimiento, número | Sin scoring ni nuevos criterios de riesgo |
| Búsqueda / filtros | MEJORADA | Cliente/préstamo/teléfono, estado, paginación servidor | Rango arbitrario o nuevo filtro de gestor no implementados |
| Sucursal / cartera | REUTILIZADA | Contexto autorizado backend y Mi cartera / alcance en Mis tareas | No nuevos permisos ni asignaciones |
| Gestiones / contactos | MEJORADA | Alta original CALL/VISIT/COMMENT/MESSAGE/OTHER, resultado libre, notas y próxima fecha | No nuevo CRM ni catálogo de resultados |
| Historia | MEJORADA | GET por préstamo; presentación compartida con operaciones del préstamo | API existente sin paginación histórica |
| Promesas / acuerdos | REUTILIZADA | Historia, estados reales y formularios originales del préstamo | No automatizar cumplimiento ni resolución |
| Cola de tareas | REUTILIZADA | Navegación a Mis tareas existente | No equivale a resolución de fechas de collection_actions |
| Seguimiento resuelto | REQUIERE DEFINICIÓN POSTERIOR | Próxima fecha visible en historial | Usuario decidió cierre explícito en una fase posterior |
| Pagos / workouts / waivers | REUTILIZADA | Autoridades y flujos previos intactos | No cambios financieros |

### B. Problemas y mejoras operativas

La cartera ofrecía vencidos/próximos, pero no pertenencia a vencimientos del día.
Comparar solamente la próxima cuota habría omitido préstamos con una cuota vencida
anterior y otra hoy. El filtro nuevo comprueba si existe una cuota pendiente hoy
en el agregado existente, sin recalcular deuda, mora ni cronograma. El booleano
interno no se expone en el JSON. Es una extensión compatible del enum de consulta.

La pantalla incorpora Trabajo de hoy: cuotas que vencen hoy, clientes con atraso
y promesas abiertas cuya fecha comprometida es hoy o anterior. Son valores de
la API original, no conteos sobre la página visible ni sumas entre monedas. Las
promesas por revisar no se etiquetan automáticamente como BROKEN. El filtro de
vencimientos muestra préstamos; su próxima fecha y sus importes conservan el
significado anterior, no pasan a representar exclusivamente la cuota de hoy.

Historial y compromisos está disponible en las tres vistas, mediante una consulta
al abrir el préstamo seleccionado. Presenta notas, resultado, actor, fecha de
gestión y próxima fecha; promesas y acuerdos conservan estados e importes oficiales.
El mismo componente de lectura se reutiliza en operaciones del préstamo, donde
permanecen los formularios originales de promesas/acuerdos. Los enlaces hacia
cliente/préstamo se condicionan a sus permisos; registrar gestión sigue exigiendo
collections.create tanto en UI como backend. No hay formularios ni endpoints duplicados.

Las consultas de cartera/historia/resumen cancelan respuestas anteriores y se
liberan al abandonar la pantalla. Carga, error, reintento, vacío y diálogo accesible
siguen patrones existentes; una consulta fallida no se convierte en un éxito ni
en una cartera vacía. No se consulta historia por cada fila (sin N+1).

### C. RED → GREEN y seguridad

Se reprodujo un defecto adicional: COUNT OVER no tiene fila para transmitir el
total cuando se solicita una página vacía; resultado previo total=0 para un
conjunto autorizado de un préstamo. La prueba dirigida esperaba total=1 y falló.
La corrección ejecuta la misma query y parámetros autorizados con limit=1/offset=0
únicamente para ese caso; devuelve la página vacía original y el total correcto.
No introduce una segunda fuente de deuda; supone una consulta adicional acotada
en páginas fuera de rango, no una consulta por fila ni carga de toda la cartera.
La prueba pasó en PostgreSQL real: focal 25/25, sin skips.

El spec conserva pruebas de tenant, sucursal, cartera, cliente compartido,
archivados, actor, replay y promesas/acuerdos sin efecto financiero. La fixture
de TODAY distribuye el mismo capital original entre cuota vencida y cuota de hoy;
restaura sus datos sintéticos al terminar. No modifica fixtures ni assertions P0.
Autorización HTTP: 15 acciones reales denegadas sin permiso (1 test PASS).
RLS/FORCE RLS y permisos no se cambiaron. No hubo escrituras en bases persistentes.

### D. Decisiones y alcance pendiente

Instrucción humana: «Definir cierre explícito del seguimiento en una fase posterior».
No se crea estado, tabla, migración ni regla implícita de resolución. La fecha
registrada se presenta como próxima fecha; no se afirma que siga pendiente o esté
resuelta. Promesas no reducen saldo, crean caja/asientos ni se cumplen por
coincidencia de fecha/importe. Su resolución requiere contrato posterior.

La creación de promesas/acuerdos conserva la entrada existente en operaciones
del préstamo, que exige loans.view además del permiso de creación correspondiente.
Usuarios con collections.view pueden consultar historial desde cobranza sin
recibir permisos adicionales. Nuevos workflows, filtros estructurales y una cola
global de seguimientos resueltos requieren definición/autorización separada.
No se declara validación manual completa de navegador ni de canales externos.

### E. Archivos e impacto

- Backend schemas/service Collections: enum y query de lectura, filtro TODAY y total paginado.
- Spec PostgreSQL Collections: nuevo caso de vencimiento del día y página vacía.
- Frontend API/models Collections: reutilización tipada de resumen diario existente.
- Page Collections TS/HTML/SCSS/spec: indicadores, filtro, historia, navegación y cancelación.
- Componente compartido collection-history TS/HTML/spec: presentación de historia original, sin escrituras.
- Loan operations TS/HTML: reutiliza esa presentación; altas existentes intactas.
- ARCHITECTURE, DECISIONS, TESTING y PROJECT_STATE: contrato, decisión y evidencia.

FINANCIAL CORE: PROTECTED. FINANCIAL CORE SEMANTICS MODIFIED: NO.
Schema 153 → 153; sin migraciones, nueva versión, Billing, Nómina ni modificaciones
de préstamos/pagos/caja/contabilidad. Entrada limpia y diff final comparados.
No commit, push, tag ni deploy.

### F. Validación final

Resultados finales y límites de evidencia se registran junto a los comandos en
`docs/TESTING.md`, sección Gestión de cobranza y seguimiento.


Resultados finales sobre el último código funcional:

| Validación | Resultado |
| --- | --- |
| Collections PostgreSQL focal | 25 PASS / 0 FAIL / 0 SKIP |
| PostgreSQL completo (incluye P0 y Financial E2E) | 948 PASS / 0 FAIL / 0 SKIP |
| Backend completo | 987 PASS / 0 FAIL / 193 SKIP explicados en TESTING |
| Collections frontend focal | 35/35 PASS |
| Frontend completo verify:full | 1251/1251 PASS; tipos app/spec, arquitectura y build producción PASS |
| Autorización HTTP | 15 rutas bloqueadas, 1 test PASS |
| Arquitectura backend + integridad migraciones | 16/16 PASS |
| Typecheck/build backend | PASS |
| git diff --check | PASS |

**COMPLETED** para el alcance implementado y acordado. Cierre explícito de
seguimientos queda diferido por instrucción del usuario; no hay defectos
demostrados pendientes dentro de las mejoras implementadas. No se declara
READY FOR PRODUCTION ni validación manual completa de navegador.
