# Fase 3B — atención presencial y apertura

> Cierre vigente de clientes/socios/apertura (2026-11-01):
> [flujo integrado, pruebas y límites](CLIENTS_MEMBERS_ACCOUNTS_LIFECYCLE.md).
> La orientación reactiva siguiente es un corte anterior: ahora también se
> comprueban requisitos antes de enviar desde la ficha del cliente.


## Orientación de socios en la ficha del cliente —2026-11-01

Corrección exclusivamente de presentación y navegación local. «Afiliaciones»
resultaba ambiguo y decía «Opcional» incluso ante el rechazo por socio requerido.
Ahora «Socios y afiliaciones» explica que ahí se registra al cliente como socio,
con «Fecha de ingreso como socio», número opcional y botón «Registrar como socio».
El registro refleja una afiliación admitida por la institución; no abre cuentas ni
registra aportaciones. La API, el estado ACTIVE y la auditoría existentes no cambian.

Cuando el servidor rechaza una apertura con ACCOUNT_AFFILIATION_REQUIRED o
ACCOUNT_COOPERATIVE_MEMBERSHIP_REQUIRED, la ficha conserva un aviso accionable y
permite enfocar el formulario de socio si tiene accounts.manage. Sin ese permiso
explica quién debe hacerlo. No afilia automáticamente, no deduce autorización del
frontend ni elimina el requisito cooperativo. Tras guardar invita a volver a solicitar
la apertura; el servidor comprueba el resto de requisitos. La selección de otro
producto limpia el aviso anterior. «Subledger» se sustituye por explicación sencilla.

Validación: tipos frontend/spec PASS; accounts.spec32/32 PASS (incluye error→formulario,
permisos y ausencia de apertura automática). Sin cambios backend, SQL, migraciones,
datos persistentes ni reglas financieras; sin commit/deploy. Compilación de producción PASS (avisos previos ajenos al cambio). Evidencia
local conservada en `artifacts/client-membership-ux/`.


Estado: **IMPLEMENTADA — GO técnico local del flujo presencial vigente**. Producto detectado 1.4.6, HEAD 5534d4ba49cb1a3896fcb249ef1ad34c9fbb9617; schema fuente/persistente173. Autorización del
propietario: integrar experiencia y contratos de apertura, sin cambiar reglas
financieras, cupos, requisitos, aprobación, numeración o depósito. Sin SQL nuevo,
migraciones persistentes, Billing/AlgoBack, precios, commit ni deploy.

## Diagnóstico y composición

La solicitud existente mostraba primero producto, búsqueda solo de clientes
aprobados y observación. No permitía registrar al cliente desde la apertura ni
anticipaba requisitos específicos, sucursal o condiciones. La bandeja omitía
sucursal y solicitante. Activación, doble control, cupo y depósito ya funcionan:
no se reemplazan.

La ruta /cuentas compone AccountsPage y el adaptador OpeningClientComponent desde
workflows/account-opening.page.ts. El formulario ClientFormDialogComponent, el
payload y CustomersApiService siguen siendo los de Clientes. La composición evita
el ciclo Clientes→Cuentas→Clientes; no se desactiva la validación de arquitectura.
Un cliente pendiente de revisión no se autoaprueba: permanece identificado con
acceso al expediente en otra pestaña y comprobación explícita de su aprobación.
No se amplían permisos ni se crean revisores/roles del producto. El cierre seguro reutiliza UnsavedChangesService y su guard; no permite abandonar el registro durante el guardado y pide confirmar la pérdida de datos no guardados. La política de Clientes decide si el cliente nace aprobado (OWNER) o requiere revisión; el adaptador no aprueba clientes y no altera esa política. La solicitud de cuenta de captación siempre requiere otra persona, también para OWNER.

## Contrato de orientación

GET /api/accounts/opening-context?clientId=UUID exige accounts.open y clients.view.
Tenant y sucursal provienen de la sesión/contexto RLS. Cliente inexistente o ajeno:
404. Devuelve clientId, branchName, items {productId,eligible,code,message} y capacity
canónica. Consulta productos activos con versión vigente, excluye tipos no
ofrecibles o sin autorización firmada y reutiliza assertHolderRequirements.
Explica el primer requisito incumplido y el máximo de cuentas por producto.
Errores de infraestructura no se convierten en elegibilidad negativa.

Es orientación instantánea, no aprobación ni reserva; POST /accounts y aprobación
revalidan sus reglas y versión dentro de sus transacciones originales. No consume
números, crea cuenta, saldo, asiento o movimiento de Caja. No implementa nuevas
reglas financieras. Puede quedar desactualizada si otro operador cambia datos:
la respuesta definitiva del comando sigue siendo autoritativa.

## Interfaz y continuación

Tres bloques en un diálogo: identificar, elegir producto elegible y revisar.
Muestra sucursal, mínimos configurados, requisitos y condiciones de intereses
vigentes consultadas al contrato existente. No interpreta ausencia como una tasa
prometida. Productos bloqueados por requisitos presentan enlace al expediente.
Cupo contextual único; pendientes siguen reservando conforme al motor existente.
La bandeja filtra cliente/producto/código/sucursal/solicitante desde el listado backend y pagina de100 en100, sin ocultar solicitudes después de la primera página; conserva capacidades y
explica que requisitos se revalidan al decidir. No inventa un aprobador asignado.

Al enviar se conserva la clave idempotente al fallar. Cuenta pendiente enlazada
al detalle; otra persona revisa y activa con el comando existente. Activación no
registra dinero. En la cuenta activa, el personal habilitado conserva el botón
«Registrar depósito» del componente canónico, con Caja, denominaciones, CJ/MOV,
contabilidad y confirmación separada. No hay depósito automático ni desde solicitud.
Clientes y préstamos mantienen sus flujos independientes.

## Límites existentes conservados

`min_opening_amount` solo se almacena en el catálogo/versión desde160; no se usa
en comandos ni guardas posteriores para condicionar la activación. Se muestra
como «Depósito de apertura (referencia)», sin afirmar que sea una regla ejecutada.
Se conserva la activación a saldo cero y el depósito separado existente. Hacer
ese parámetro obligatorio implica definir la transición y extender controles
financieros: requiere alcance financiero específico, no se implementa aquí.
El saldo mínimo y las operaciones posteriores conservan sus controles actuales.
No se promete una tasa cuando no existen condiciones de intereses vigentes.

La orientación ofrece el primer requisito incumplido, con enlace al expediente
y botón de reconsulta; no sustituye su revisión documental ni la comprobación
transaccional al aprobar. No existe asignación nominal de aprobador en el modelo:
se informa «personal autorizado independiente», sin inventar un responsable.

## Evidencia y continuación

Logs privados /tmp/algocredito-phase3b. RED UI: dos fallos reales de autorización
regulatoria/oferta y ausencia de recorrido orientado al cliente (red-3b.log).
Recertificación en curso: registrar resultados reales antes de declarar GO.
Fallo temporal durante implementación: ciclo de features detectado y corregido
mediante composición; prueba de catálogo actualizada por endpoint GET adicional,
sin relajar autorizaciones. No cambiar migraciones ni bases persistentes.

### Resultado final (2026-10-23)

| Validación | PASS | FAIL | SKIP | Evidencia |
| --- | ---: | ---: | ---: | --- |
| PostgreSQL completo, P0 y Financial E2E | 1360 | 0 | 0 | postgres-full.log |
| Cuentas focal, orientación y cupos | 20 | 0 | 0 | postgres-focused.log |
| Backend completo | 1086 | 0 | 214 | backend-full.log; PostgreSQL se ejecuta en la suite anterior |
| Backend arquitectura | 5 | 0 | 0 | backend-architecture.log |
| Frontend verify:full | 1483 | 0 | 0 | frontend-final-full.log, tipos/arquitectura y build incluidos |
| UI focal Cuentas/registro | 28 | 0 | 0 | ui-focused.log |
| Chromium integral | 3 | 0 final | 0 | chromium.log: desktop/mobile; tablet-integral.log: repetición GREEN |
| WebKit integral | 1 | 0 | 0 | webkit-integral.log |
| Chromium presencial/responsive | 3 | 0 | 0 | opening-chromium.log |
| WebKit presencial/responsive | 1 | 0 | 0 | opening-webkit.log |
| Compatibilidad, pruebas unitarias | 11 | 0 | 0 | compatibility-unit.log |

Builds backend/frontend, arquitectura, contratos de despliegue, diff check y
matriz real de migraciones/instalación limpia/checksums/rollback SQL PASS.
El build final de presentación fue repetido tras el último ajuste de estilo: PASS; se comprobó que el bundle incluye el estilo final del filtro de solicitudes.
WARN conservados: NG8107 en MyIntegrityComponent y presupuesto CSS de Suscripción
13.67kB/12kB. No se modifican esos componentes para ocultarlos. El fallo histórico
de employee-form-dialog no se reprodujo: suite frontend completa sin fallos;
no se modificó Empleados.

NOT RUN: producción, firmas/autorizaciones regulatorias reales de clientes,
upgrade/restauración de la base persistente y despliegue (fuera de alcance). No
se repite el barrido exhaustivo de baselines antiguos: sin SQL nuevo; sí se
verifican integridad y compatibilidad canónicas, matriz e instalación limpia.
No se presenta ninguna de estas exclusiones como PASS.

Readiness local final **HTTP200**, producto1.4.6, schema173/173; conexión verificada
BEGIN READ ONLY: algocredito ::1:5432. Roles/conexiones intactos; no operaciones
sintéticas persistentes. Los tests monetarios y autorizaciones firmadas sintéticas
se ejecutan únicamente en clusters desechables con runtime separado NOBYPASSRLS.
No se equipara esa configuración con una certificación de la base persistente.

RED adicional en navegadores: selector genérico antiguo coincidía con main y el
nuevo host; se acotó al componente. La prueba focal asumía cliente nuevo pendiente
pero la política vigente de OWNER lo aprueba al registrar: ahora comprueba la
respuesta del servidor y que el adaptador no llama /review. La cuenta de captación
sigue requiriendo aprobación independiente. Integral tablet falló esperando la
ficha de Préstamos: se añadió espera explícita a URL y encabezado, y selección en
main; repetición GREEN. Sin modificar Préstamos ni su lógica. Evidencia RED en
tablet-navigation-red.md y registration-policy-red.md; no se eliminaron pruebas
financieras ni se relajaron sus aserciones.

Capturas revisadas de escritorio/tablet/móvil en screenshots/. Se corrigió el
estilo nativo de campos utilizando modal-body y los tokens existentes; scroll
del cuerpo y acciones visibles, sin desbordamiento. No hay pruebas en curso al
cierre. **GO técnico local para el contrato vigente de apertura; no READY FOR
PRODUCTION.** Obligatoriedad de depósito mínimo y cualquier cambio financiero
adicional requieren autorización y diseño propios; no se prometen aquí.


## Matriz del recorrido solicitado

| Caso | Evidencia ejecutable |
| --- | --- |
| A Cliente nuevo → solicitud → aprobación → activación | accounts.e2e.ts, tramo3B; formulario real/POST Clients, respuesta de política vigente, otro usuario activa |
| B Cliente existente → segunda cuenta | accounts.e2e.ts, segunda cuenta Lucía; solicitud y aprobación independientes |
| C Rechazo libera cupo | postgres-customer-accounts.test.ts, caso cupo tenant y replay |
| D Cierre libera y conserva historia | mismo caso y ciclo de vida; cierre canónico sin borrar ni renumerar |
| E Cupo agotado | mismo caso, disponibilidad UI y rechazo backend |
| F Sin autorización | pruebas de firmas/fundación PostgreSQL y UI de oferta regulatoria; contexto excluye tras suspensión |
| G Autoaprobación | PostgreSQL y detalle UI, también OWNER; no excepción nueva |
| H Depósito separado | integración PostgreSQL B y accounts.e2e.ts: saldo cero al activar, luego depósito explícito, CJ/MOV/denominaciones y contabilidad |
| I Préstamo sin cuenta | postgres-customer-accounts-loan-payments.test.ts caso03 y regresión financiera completa |
| J Último cupo simultáneo | postgres-customer-accounts.test.ts, dos conexiones compiten y solo una reserva |

No se afirma que los diez casos sean diez pruebas browser nuevas: el recorrido
presencial usa navegador real y las invariantes/concurrencia se verifican por
servicios reales y PostgreSQL desechable. La apertura no altera préstamos ni crea
movimientos monetarios. El depósito de prueba solo se ejecuta en el harness aislado.

## Archivos de este trabajo

Backend:
- src/modules/accounts/accounts.service.ts: contexto, metadato de solicitante y búsqueda; comandos monetarios intactos.
- src/modules/accounts/accounts.controller.ts y accounts.routes.ts: GET autenticado de orientación.
- test/customer-accounts.test.ts: catálogo HTTP128 y rechazo sin permisos.
- test/postgres-customer-accounts.test.ts: orientación sin efectos, requisitos, tenant, cupo/producto y búsqueda.
- test/fixtures/accounts-e2e-seed.ts: solo el revisor sintético recibe clients.approve; ningún rol del producto cambia.

Frontend:
- src/app/workflows/account-opening.page.ts: composición de features.
- src/app/app.routes.ts: carga de composición y guard canónico de cambios sin guardar.
- src/app/features/customers/components/opening-client.component.ts y .spec.ts: adaptador del formulario, permisos, validación, errores, cierre seguro y guardado.
- src/app/features/accounts/accounts-api.service.ts y accounts.models.ts: contrato aditivo de orientación y requestedByName.
- src/app/features/accounts/pages/accounts.page.ts/.html/.scss: recorrido, consulta, condiciones, registro, reconsulta, bandeja y paginación.
- src/app/features/accounts/pages/account-detail.page.html: continuación contextual y expediente; reutiliza AccountDepositComponent.
- src/app/features/accounts/accounts.spec.ts: requisitos, oferta legal, selección, reserva y registro pendiente sin autoaprobación.
- e2e/accounts/accounts.e2e.ts: recorrido presencial nuevo y espera determinista antes de abrir Préstamos.
- e2e/accounts-opening/opening.e2e.ts y playwright.accounts-opening.config.ts: control visual/responsive, formulario reutilizado, política de cliente y ausencia de comandos monetarios.

Deployment y documentación:
- deployment/tests/accounts-opening-ui-local.test.sh: delega al harness canónico desechable, sin nueva infraestructura.
- este contrato; docs/ARCHITECTURE.md, PROJECT_STATE.md y TESTING.md: estado compartido y continuidad.

Los cambios ya existentes en layout/app-shell.component.ts y su spec pertenecen
al trabajo paralelo de organización del sidebar. Se conservaron sin editarlos.
No se cambió schema, baseline, migraciones, dependencias, versión, Financial Core,
Billing/AlgoBack, precios ni roles/conexiones persistentes.
