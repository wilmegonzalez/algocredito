# Estado actual — AlgoCrédito

**Última actualización: 2026-10-05**

Este documento es fuente autoritativa del presente y estado validado. Actualízalo
solo cuando estado real cambie; no conserva explicación histórica extensa.

## Línea estable

- Financial Core: **FINANCIAL CORE PROTECTED** (SOFT PROTECTED BASELINE).
  [Política y recertificación](FINANCIAL_CORE_PROTECTED_BASELINE.md);
  [inventario de paths/dominios](FINANCIAL_CORE_SCOPE.json).
  Conserva FINANCIAL CORE READY de P0-4.1; no significa READY FOR PRODUCTION.

- Producto / objetivo estable: **1.3.16**.
- PostgreSQL schema: **146**.
- Baseline: `database/algocredito_baseline_v146.backup`.
- Manifiesto baseline: `database/algocredito_baseline.json`.
- `EXPECTED_SCHEMA_VERSION`: **146**.

## Stack

| Componente | Versión |
| --- | --- |
| PostgreSQL | 17 |
| Node.js | 24.18 |
| Express | 5 |
| pg | 8.23 |
| TypeScript | 6.0.3 |
| Angular | 22.1.7 |
| RxJS | 7.8.2 |
| Playwright | 1.62 |

## Estado validado

| Área | Estado | Evidencia |
| --- | --- | --- |
| Database performance | FAIL temporal conocido | Runner PostgreSQL schema146,99 archivos: ejecución previa518/518 PASS; última517 PASS/1 FAIL/0 SKIP por prueba semanal de mora conocida antes de12:00 UTC; no se oculta ni se modifica el core. Upgrade145→146 repetido, baseline canónico y matriz histórica PASS |
| Backend performance | READY | Suite backend956 PASS,0 FAIL;158 skips justificados:157 raíces PostgreSQL ejecutadas por separado y1 revisión Dart sin proyecto móvil. Build TypeScript PASS |
| Frontend | READY | Suite1142/1142 PASS, typecheck app/spec y build producción PASS. Architecture gate falla por explicit-any preexistente en financial-reporting.models.ts:36. Audit prod reporta advisory Angular/router limitado a SSR; SPA cliente no afectada según fuente oficial; deuda documentada fuera de passkeys |
| Integración | PENDING | Respuesta oficial AlgoBack 2026-10-02: antes de crear suscripción el backend consulta el GET firmado `/api/w/clientes/:tenant_id/metodo-pago` (#21) y solo envía #2 con `apta_para_cobro=true`; no persiste el resultado. Son llamadas separadas, no atómicas. Browser #13 lista métodos activos (lista vacía válida); agregar usa `agregar_tarjeta`; eliminar usa sesión nueva `eliminar_tarjeta` y DELETE directo Browser→AlgoBack #22, con restricciones remotas. `tarjeta_recurrente` procede del GET de detalle. E2E local aislado 31/31; falta E2E real en sandbox. |
| Deployment | BLOCKED | Paquete 1.3.12 schema 145 íntegro instalado realmente en Debian 13.7 arm64: install/reboot/rerun idempotente, PostgreSQL 17, Node 24, Nginx/systemd/ClamAV y headers HTTPS sin duplicaciones. El gate incluido falló por acceso a fixtures ClamAV; corrección actual probada aisladamente: 68 PASS. Falta backup operativo con checksum para restore y paquete desde commit limpio que incorpore/probe esta corrección; sin deploy a producción |
| Sistema AlgoCrédito | READY | Línea funcional validada; certificación operacional de producción BLOCKED |

Empleados (2026-10-04): máscaras de documento e importes compartidas,
vistas tabla/tarjetas/lista con edición según permiso y ficha con estilos
canónicos. Altas nuevas usan `EMP-AAAA-0001`, consecutivo por empresa/año de
registro, serializado dentro de la transacción; códigos anteriores se conservan.
Schema y baseline continúan en 145. PostgreSQL cubre altas simultáneas, tenant,
legacy numérico, rollback, bajas, otros años, crecimiento y agotamiento del rango.
E2E empleados/nómina: 13/13 contra API real y PostgreSQL desechable con rol
runtime sin BYPASSRLS; alta, edición, tres vistas, escritorio/móvil, ficha,
historial y salario. La edición ya no exige remuneración en el PATCH; los
campos salariales se rechazan allí y conservan su acción específica. El
formulario refleja fallos de API y permite reintentar.

Schemas 139–140 pasaron backend unit, PostgreSQL real, frontend unit, build
de producción y deployment (fresh install, upgrades 136→137 y 137→140, matriz).
Integración y E2E no se reejecutaron para estos schemas.
Schema 141 pasó backend build y 48 pruebas unitarias dirigidas, 43 pruebas de
PostgreSQL (incluidos gastos/Caja/nómina/conciliación) con rol sin BYPASSRLS,
frontend typecheck/build y 13 pruebas dirigidas,
baseline canónico, instalación limpia, upgrade 140→141 y matriz histórica.
No se reejecutó la suite E2E completa.
Schema 142 (capa fiscal) pasó 12 casos PostgreSQL propios, lógica y contrato
fiscal, suite PostgreSQL completa, frontend completo y build, baseline v142 y
deployment. E2E no se reejecutó. Las 6 fallas de backend unit heredadas de
1.3.5 están resueltas (traducciones de auditoría, `PAYROLL_ALREADY_PAID`,
mínimos de `operational-accounting.schemas`, ruta AlgoBack de cargo; la
repetibilidad de la 141 se resuelve conservando el archivo publicado, exento
solo mientras mantenga su huella), igual que `fresh-install-pgss`,
`upgrade-137-140` y 127–131.
Schema 143 (estados financieros) pasó 13 casos PostgreSQL propios (ecuación,
comparativos, períodos, contracuentas, saldos cero, reversos, multisucursal,
filtros, drill-down, redondeo, flujo, patrimonio, exportación), lógica y
contrato, suite PostgreSQL completa, frontend completo y build, baseline v143 y
deployment.
Schema 144 (cierre anual, adopción, conciliación, auditoría y retención) pasó
20 casos PostgreSQL propios (cierre por sucursal, ejercicio cerrado, reapertura
excepcional, reversión, soportes, adopción por apertura con doble firma y
detección de cambios, hechos sustituidos en el cierre de período, anulación
bloqueada, reconstrucción por lotes, tablero, salud, retención), lógica y
contrato, suite PostgreSQL completa, frontend completo y build, baseline v144,
upgrade 143→144 y matriz. E2E no se reejecutó.
Schema 145 (plan interno AlgoBack) pasó 9 casos PostgreSQL con privilegios
runtime reales y RLS, 24 casos existentes de catálogo/lifecycle con rol sin
BYPASSRLS, backend completo, specs de suscripciones y build frontend, baseline canónico v145, instalación
limpia, upgrade 144→145 repetible y matriz histórica. Las respuestas AlgoBack
son fixtures: falta creación/asignación real y E2E contra ese servidor.
Detalle de alcance y controles externos pendientes:
[algoback-internal-plan-design.md](../backend/docs/integrations/algoback-internal-plan-design.md).
La centralización de entitlements no cambia schema: publica el contrato aditivo
`subscription.entitlements`, un resolver backend y un store UX. Pasó backend
completo y frontend completo/build, más 16 casos PostgreSQL runtime y 44 de
regresión (RLS, HTTP directo, estados, cupos, originación/concurrencia y DEV).
No se reejecutó E2E real con AlgoBack. Modelo y deuda de compatibilidad:
[effective-entitlements.md](../backend/docs/integrations/effective-entitlements.md).
Billing pasó validación exclusivamente local con Angular/Express/DPoP reales,
PostgreSQL efímero y simulador contractual AlgoBack/3DS: 31 casos navegador,
12 de la matriz PostgreSQL, 16 runtime de interno/entitlements y 46 de regresión.
Se corrigieron pérdida de trial por precheck rechazado, mensajes sensibles,
aptitud inconsistente, tarjeta recurrente desactualizada y bloqueo de reactivación
tras cancelación confirmada. Render Nginx/CSP verificado; no se contactó AlgoBack
ni se cobró realmente. TOCTOU, browserInfo/issuer y validación externa siguen
pendientes. Matriz A–V, prioridades y deuda UX/DTO:
[billing-e2e-matrix.md](../backend/docs/integrations/billing-e2e-matrix.md).
El cierre operacional del 2026-10-03 no modifica billing ni SQL. Pasó la suite
PostgreSQL completa, backend/frontend, build/typechecks, restore oficial aislado
con runtime/RLS/ownership y Nginx real con ambos layouts. El seguimiento de los
cuatro P1 verificó el paquete existente 1.3.12 del commit `3d9e2a76f7f7`, schema
145 (4146 = 4056 runtime + 86 deployment + 4 otros), y lo instaló en una VM
Debian 13.7 arm64 desde ISO oficial firmada. Pasaron instalación, reboot,
segunda instalación idempotente, servicios y headers HTTPS reales. El gate
incluido falló dos probes ClamAV por permisos del directorio temporal; el gate
actual separa fixtures privados y usa streaming, como el backend. Probado contra
los servicios reales en una copia aislada: 68 PASS antes/después del rerun; el
paquete original no fue alterado y aún contiene el gate anterior. La corrección
necesita release commit autorizado, paquete nuevo y su E2E. Falta dump operativo
reciente con checksum: los backups de la VM vacía no certifican ese restore.
Producción no fue modificada. Informes y dependencias exactas:
[p1-operational-closure-2026-10-03.md](../deployment/reports/p1-operational-closure-2026-10-03.md)
y [auditoría inicial](../deployment/reports/production-operational-closure.md).
La migración 141 conserva exactamente su contenido publicado. No se modifica
una migración ya distribuida para resolver cambios posteriores; esos cambios
requieren una migración nueva. El árbol local debe preservar su checksum para
que el instalador no la rechace en bases que ya la registraron.
Pendiente operativo: se reportó checksum `ca727bcd…` en la base local para la
141, mientras el archivo de la versión rastreada es `88235c75…`. El SQL
original que produjo el primero no aparece en Git ni en los paquetes locales;
no se debe conciliar el checksum ni ejecutar la migración 141 en esa base
hasta recuperar ese archivo original.
Las pruebas de upgrade 140→141 y 141→142 parten de commits fijos (no de tags,
que pueden moverse), validan el baseline contra su huella versionada y no
dependen del directorio de ejecución.
El flujo de despliegue reconoce v1 original por firma estructural antes de
crear el ledger; bases sin ledger que no coinciden se rechazan. El upgrade
v1/v2 a v140 se comprobó en PostgreSQL temporal con rol migrador. Datos
particulares de producción siguen sujetos a preflight y backup previo.

## Decisiones funcionales vigentes

- Frecuencias soportadas: `WEEKLY`, `BIWEEKLY`, `MONTHLY`.
- `MONTHLY` parte de fecha ya ajustada al último día válido: `2026-01-31`,
  `2026-02-28`, `2026-03-28`.
- Waterfall de pago: mora, interés, cargos, capital.
- Función operativa efectiva: exactamente una por usuario:
  `GENERAL`, `CASHIER`, `CASH_OFFICER`, `BUSINESS_OFFICER`.
- Maker-checker y segregación de funciones son invariantes.
- Frontend no es fuente financiera ni contable.

## Últimos cambios estructurales relevantes

- Schema 132: función operativa, vigencia excluyente e identidad permanente de
  Cajero por tenant.
- Schema 134: segregación Cajero/Oficial de caja reforzada en PostgreSQL.
- Schemas 135–136: RLS/index hygiene y bloqueo compartido de período contable.
- Schema 137: precio anual AlgoBack admite el equivalente mensual redondeado
  (`anual/12` a céntimos) además de `equivalente×12`.
- Schema 138: configuración contable por empresa y plan de cuentas jerárquico
  (perfil `RD_LENDING_SME` 2026.1, 94 cuentas; `CUSTOM` y `RD_SB_SUPERVISED`
  previstos en el modelo, sin plantilla).
- Schema 139: diario general sobre el mayor existente: períodos por ejercicio
  con cierre blando, asientos numerados POSTED/REVERSED inmutables, asientos
  manuales y de apertura como borrador con maker-checker, Libro Diario, Mayor
  y Balance de Comprobación con drill-down; permiso `accounting.period.manage`.
- Schema 140: la cartera alimenta el mayor por posiciones (devengo de interés
  y mora, cargos por tratamiento, amortización por interés efectivo,
  provisión, castigo con maker-checker, recuperación), roles contables
  semánticos, plantilla `RD_LENDING_SME` 2026.2 (97 cuentas), política
  contable versionada por empresa y conciliación cartera vs mayor.
- Schema 141: gastos y cuentas por pagar, pagos bancarios de gastos y nómina,
  mapeo de bancos a cuentas reales, dimensiones operativas y conciliación
  bancaria sobre el mayor. Caja integra gasto autorizado y traslado a banco
  sin reconocer ingreso o gasto por la transferencia.
- Schema 142: capa fiscal dominicana sobre el mayor (perfil tributario, códigos
  y tratamientos versionados, secuencias y comprobantes NCF/e-CF E31–E47 sin
  transmisión, formatos 606/607/608/609 con huella y presentación registrada,
  IR-2 con mapeo A1/B1 o A2/B2 y ajustes fiscales, conciliaciones fiscal ↔
  contable). No escribe en el mayor ni presenta a la DGII.
- Schema 143: estados financieros desde el diario asentado (situación,
  resultados, patrimonio, flujo directo, comprobación, diario, mayor y auxiliar
  de cartera) con comparativos, acumulado, dimensiones y drill-down hasta la
  operación original; presentación por mapeos de línea y reglas de flujo
  configurables por empresa; exportación PDF/XLSX.
- Schema 144: cierre anual por sucursal con traslado a resultados acumulados y
  ejercicio cerrado a hechos y asientos; reapertura de período con permiso
  excepcional; adopción de la contabilidad por saldos de apertura o
  reconstrucción histórica con integridad comprobada y doble firma; tablero de
  conciliación y salud contable; soportes de asiento; conservación mínima de 10
  años protegida en la base.
- La liquidación automática de nómina con adelantos queda bloqueada hasta
  disponer de un desembolso contable de adelantos y su compensación.
- Schema 145: referencia técnica oculta `INTERNAL_FULL` / `internal_full`,
  precio cero, seis módulos y cinco límites ilimitados; exige suscripción
  confirmada AlgoBack, impide alta local/tiendas y excluye controles comerciales.
  El catálogo y el entitlement usan las rutas existentes; un endpoint interno
  firmado vincula una suscripción ya asignada remotamente, con motivo y auditoría.
- Baseline v146 se genera desde historia canónica, no desde DB de trabajo, y
  conserva las plantillas del plan de cuentas.
- Layout canónico único: `backend/`, `frontend/`, `database/`, `deployment/` en
  raíz del repositorio; layout `outputs/` retirado sin compatibilidad.
- Distribución por paquete único (`package-release.sh`): compilado y probado en
  el equipo del desarrollador, identificado por contenido (`RELEASE.json`,
  `SHA256SUMS`); firma opcional para organizaciones con gestión de claves. El
  servidor no compila; `install.sh`,
  `update.sh` y `rollback.sh` operan sobre `/opt/<slug>/releases/<id>` con
  `current`/`previous`. Retirados `deploy.sh`, `build-release.sh`,
  `build-source-package.sh`, staging y usuario de build.

## Dependencias externas para pago web en producción

- Los orígenes de API S2S y de pago del navegador son
  `https://api-dgii.algoback.com`; no deben apuntar al frontend
  `https://credito.algoback.com`, que puede devolver el fallback SPA para
  `/pago-externo/*`. Deployment persiste ambos valores en el entorno backend y
  permite explícitamente esos orígenes en la CSP de AlgoCrédito.
- AlgoBack sirve `/pagos-3ds/challenge/*`; su propio documento debe permitir
  `https://authentication.cardinalcommerce.com` en `frame-src`. Este
  repositorio no administra la configuración de `api-dgii.algoback.com`, por
  lo que esa directiva es una dependencia externa.
- Confirmar el origen HTTPS de la web de AlgoCrédito (`WEB_URL`), autorizarlo
  en CORS de AlgoBack y completar prueba end to end con aprobación para
  cualquier cobro real.

## Pendientes conocidos no bloqueantes

- Registro público sin RNC ni cédula sigue sujeto al contrato de identidad
  `PERSON/CEDULA` o `COMPANY/RNC`; requiere decisión de producto y nueva
  migración si se desea abrirlo a extranjeros.

- Adopción por apertura: comisiones diferidas y provisión no se abren (la
  primera corrida de provisión asienta la provisión completa); lo capitalizado
  por realizar no se abre; no admite hechos posteriores al corte; una operación
  anterior al corte ya no se anula. La depuración de registros vencidos no está
  automatizada y la base legal de conservación debe validarla un asesor.

- `GET /reports` devuelve catálogo grande de clientes (~20k / 1.6 MB).
- Banco de mora sin paginación.
- Búsqueda global usa `ILIKE`.
- Rate limiter por proceso.
- `CURRENT_DATE` en vigencias de asignaciones.

No abordarlos salvo petición explícita o umbral documentado superado.


## Cierre funcional P0-1 — core de préstamos (2026-10-04)

**READY FOR P0-2** para el alcance local ejecutado; producto 1.3.12,
schema/baseline 145 sin cambios. Se conserva el core existente. Corregidos
redondeo flat, cierre con mora, conservación de método/cargos, workout stale,
reversos dependientes/orden de aplicación, alcance de cartera, estado DEFAULTED,
lectura de amortización y mora/condonación de préstamos cerrados.

Resultados actuales del cierre: backend 952 PASS (154 skips explicados),
PostgreSQL completo 429/429 sin skips, frontend 1106/1106, typechecks y builds
PASS. Verificador de arquitectura frontend FAIL heredado por explicit-any en
reportes contables; P2 separado, tests/build ejecutados independientemente.
No se reejecutó E2E navegador completo ni se validó producción.

Los 52 archivos dirty de entrada se verificaron íntegros antes de añadir
este cierre documental; los cinco docs globales reciben contenido aditivo.
Sin commit/push/tag/deploy. Los bloqueos operacionales y externos vigentes
no quedan cerrados por esta validación funcional. Matriz, contratos, archivos
y riesgos: [P0-1](../backend/docs/LOAN_CORE_P0_AUDIT.md).


## Cierre funcional P0-2 — Cobros / Caja (2026-10-04)

**READY FOR P0-3** dentro del alcance local probado. Producto 1.3.12 y
schema/baseline 145 permanecen. Sin nuevas tablas, motores, endpoints ni
migraciones. Se conserva íntegro el core endurecido P0-1.

Corregidos: método desactivado omitido de cuadre, reverso manual y de cobro con unidades
insuficientes, replay monetario distinto, retry de submit, auditoría de
apertura duplicada, alcance del detalle de transferencia, reportes de
anulaciones/diferencias y elegibilidad CASH contradictoria.

Backend 952 PASS; PostgreSQL completo 447/447 PASS, cero skips; frontend
1106/1106; focalizadas 149/149 y 131/131; P0-1 dirigido 21/21; typechecks y
builds PASS. Los 155 skips del runner unitario backend se explican en
TESTING (154 PG ejecutados aparte y uno Dart sin proyecto).

El contenido de los 76 archivos de entrada se preserva. Los cinco documentos
globales solo reciben adiciones; una guarda física se añade a payment-void
tras reproducir un reverso con billetes gastados. El fuente original P0-1
permanece íntegro, comprobado al excluir esa adición; los otros 70 archivos
son idénticos por SHA-256.
Sin commit/push/tag/deploy. Pendientes operacionales anteriores, E2E externo
y P2 P0-1 no se cierran por esta validación. Reporte universal de otros
movimientos y comprobante PDF no préstamo siguen parciales; no se añadieron
features para completarlos. Inventario, evidencia y límite contable:
[P0-2](../backend/docs/cash/CASH_P0_2_AUDIT.md).

## Cierre funcional P0-3 — core contable (2026-10-04)

**READY FOR P0-4** dentro del alcance local ejecutado. Producto 1.3.12 y
schema/baseline 145 permanecen; ninguna migración, tabla, motor o endpoint
nuevo. Se reutilizó el mayor y se preservaron todos los productores P0-1/P0-2.

Corregidos: mezcla de DOP/USD en Mayor y Diario (incluyendo apertura, saldo
corrido y paginación), total ambiguo de exportación multimoneda y replay de
asiento manual con contenido diferente. También se corrigió la carrera
entre apertura y movimientos del Mayor mediante una única consulta. Consultas legacy aceptan moneda
opcional resuelta en backend; frontend conserva/rotula la moneda efectiva.

Accounting focalizado 200/200; P0-1 21/21; P0-2 149/149; backend 953 PASS;
PostgreSQL completo 462/462 en 97 archivos, cero skips; frontend 1108/1108.
HTTP Accounting: 52 acciones críticas bloqueadas. Roles contables runtime/
migrator/backup reales, restore sintético oficial, upgrade144→145, deployment,
typechecks y builds PASS. Skips unitarios: 155 raíces PG ejecutadas aparte
y una revisión Dart sin proyecto. ShellCheck y E2E externos no ejecutados.

Los 89 archivos de entrada se preservan: cinco documentos globales solo
reciben adiciones; otros 84 conservan SHA-256. No se tocó fuente financiero
protegido, HEAD ni schema. Sin commit/push/tag/deploy. Certificación
operacional de producción y dependencias externas siguen abiertas según su
evidencia previa, sin reauditoría ni PASS inferido. Informe y límites:
[P0-3](../backend/docs/ACCOUNTING_CORE_P0_3_AUDIT.md).

## Cierre transversal P0-4 — 2026-10-04

**BLOCKED** por un P1 reproducido: Caja permite cobro CASH100 y cierre
operativo nominal100 del propietario sin cajero asignado, pero inventario
físico0/control100 impide cierre contable con
`ACCOUNTING_PERIOD_CLOSE_BLOCKED` / `CASH_RECONCILIATION_MISMATCH`. No se
relajó esa guarda ni se presentó el nominal como evidencia de billetes.

Corregidos un P0 (abono PRINCIPAL parcial sin allocations persistidas) y un
P1 (gaveta de cajero asignado con conteo0 no podía cerrar). Cambios mínimos
en registro de pagos, su lectura histórica y submit Caja; se reutiliza el
modelo existente.
Producto1.3.12/schema145 permanecen, sin migración ni frontend nuevo.

P0-1 21/21, P0-2 149/149, P0-3 200/200 PASS. Backend953 PASS con157 skips
explicados (156 raíces PG habilitadas aparte +1 Dart ausente); frontend1108
PASS; typechecks/builds/migration integrity/diff check PASS. PostgreSQL
completo489 tests/98 archivos:487 PASS,2 FAIL,0 SKIP. Ambos FAIL corresponden
al único escenario P1 y a su contenedor. Financial E2E25 PASS/2 FAIL,0 SKIP.
No afirmar FINANCIAL CORE READY ni certificación productiva.

Entrada104 archivos dirty preservada; tres fuentes modificadas localmente,
cinco documentos globales solo reciben adiciones; resto byte idéntico.
HEAD permanece, sin commit/push/tag/deploy. Historia productiva no auditada
ni backfilleada. Evidencia, matriz A–Z, pendientes y riesgo eventual:
[P0-4 canónico](../backend/docs/FINANCIAL_CORE_P0_4_AUDIT.md).

## Cierre F04-03 — P0-4.1 — 2026-10-04

**FINANCIAL CORE READY** en alcance local probado; **no significa READY FOR
PRODUCTION**. Reemplaza el BLOCKED financiero del corte P0-4 anterior.
F04-03 CORREGIDO; P0/P1 financieros demostrados abiertos0/0.

Owner opera su gaveta existente con responsible como custodio inmutable.
Recibido/cambio real obligatorio para CASH de toda sesión; sin desglose
422 antes del payment. Movimientos/desembolsos/conteos aplican el mismo
contrato y void compensa billetes originales disponibles también después
de cierre, conservando snapshot. Accounting y su reconciliación estricta,
historia inconsistente, TRANSFER/BANK y core P0 previos se preservan.
ADR-015 sustituye únicamente la excepción nominal de ADR-002 punto5.
Frontend reutiliza catálogo/cuadrícula de denominaciones en FULL/QUICK.

P0-1 21/21, P0-2 149/149, P0-3 200/200, Financial E2E31/31 PASS.
PostgreSQL493/493 en98 archivos,0 FAIL/0 SKIP. Backend953 PASS/157 SKIP
justificados (156 raíces PG ejecutadas aparte +1 Dart sin proyecto);
frontend1109/1109. Authorization Loans12/Cash18/Accounting52, typechecks,
builds producción, migration integrity y git diff --check PASS.
Arquitectura frontend adicional FAIL heredado explicit-any en reporting
models (fuente idéntica a HEAD); permanece P2, no se afirma verify PASS.

Producto1.3.12/schema145/HEAD intactos; sin migración ni cambios Accounting,
workouts o infraestructura.106 archivos de entrada preservados; cambios
localizados y documentación en auditoría canónica, resto SHA-256 idéntico.
Historia productiva no auditada ni auto-regularizada. Certificación
operacional/artefacto limpio/backup real/VM/ClamAV y E2E externos continúan
pendientes con su evidencia previa. Sin commit/push/tag/deploy.
[Contrato, cambios y resultados vigentes](../backend/docs/FINANCIAL_CORE_P0_4_AUDIT.md#v-cierre-f04-03--p0-41).

## Protección documental del Financial Core — 2026-10-04

**FINANCIAL CORE PROTECTED**, por solicitud explícita del usuario. Se conserva
el corte financiero certificado P0-4.1 y su evidencia; no se modificó código
financiero, pruebas, SQL ni auditorías P0. Producto1.3.12/schema145 permanecen.
No se crearon guard scripts, hashes obligatorios ni bloqueos CI/release.

Inventario de archivos/dominios y política canónica enlazados en Línea estable.
Core y pruebas son NO TOCAR ante prompts genéricos; un cambio necesita
autorización humana específica, reproducción, cambio mínimo, regresiones
P0-1/P0-2/P0-3/P0-4 y PostgreSQL completo, documentación y recertificación.
Los resultados de la sección P0-4.1 son evidencia previa, no suites reejecutadas
por esta tarea documental. Validación de esta tarea: coherencia del inventario,
paths/enlaces, preservación de fuentes y `git diff --check`.
Release commit aún no creado; pendientes operacionales y P2 previos continúan.
Sin commit/push/tag/deploy; esta política no certifica producción.

## Passkeys WebAuthn — implementación completada — 2026-10-05

**PASSKEY AUTHENTICATION READY** en alcance local probado. Schema146 autorizado
exclusivamente para autenticación: credenciales globales por users, challenges
de un uso ligados a DPoP y provenance fuerte persistida en sesiones existentes.
Primera passkey requiere password+TOTP reciente; login passkey+UV no pide otro
factor. Selección inicial multiempresa conserva prueba verificada. Máximo4
bajo lock, reauth para gestión y revocación con invalidación global de sesiones.

Evidencia:3 unit criptográficos,25 casos PostgreSQL/HTTP reales; Chrome154 en
macOS27 con autenticador virtual CTAP2.1 discoverable/UV: enrolamiento,
passwordless, renombre, refresh y revocación PASS. PostgreSQL tuvo518/518 PASS;
última ejecución517 PASS/1 FAIL/0 SKIP por test semanal de mora dependiente de
hora UTC ya documentado (expected1010n vs actual1162n, sin cambio financiero).
Backend956 PASS/158 skips justificados, frontend1118/1118, typechecks/builds,
upgrade145→146 repetido, runtime grants, baseline y migration matrix PASS.

Financial Core **PROTECTED, semántica NO MODIFICADA**: P0-1 21/21, P0-2 149/149,
P0-3 200/200 y P0-4 31/31 PASS; estructuras preexistentes preservadas
salvo extensión de auth_sessions. Migrations históricas
intactas; baseline146 generado de historia canónica. Producto1.3.13 permanece.
No se repitió la auditoría inicial ni se sustituyó el sistema de sesiones/RBAC.

Pendientes: fragilidad temporal de esa prueba financiera (no se relaja ni
modifica sin autorización específica), dispositivos físicos y otros navegadores,
smoke del RP/origin en producción, Conditional UI opcional y deudas de seguridad preexistentes.
Gate architecture/audit frontend no se presentan como PASS; detalles y límites
están en el [informe canónico Passkeys/WebAuthn](../backend/docs/PASSKEYS_WEBAUTHN.md).
No significa READY FOR PRODUCTION; bloqueadores operacionales previos continúan.
Sin commit/push/tag/deploy.

UX de gestión de passkeys (2026-10-05): progressive disclosure en Mi perfil;
confirmación de identidad reutilizable solo al ejecutar una acción; el
interceptor ya no cierra la sesión por contraseña/TOTP/passkey rechazados al
confirmar identidad. Sin cambios backend, schema ni Financial Core. Frontend
1142/1142, backend956 PASS/158 skips justificados, PostgreSQL518/518 PASS
(0 FAIL/0 SKIP), E2E navegador passkeys PASS con inspección visual de estados.
[Detalle](../backend/docs/PASSKEYS_WEBAUTHN.md#j1-experiencia-de-gestión-2026-10-05).
