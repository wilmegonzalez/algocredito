# Estado actual — AlgoCrédito

**Última actualización: 2026-10-02**

Este documento es fuente autoritativa del presente y estado validado. Actualízalo
solo cuando estado real cambie; no conserva explicación histórica extensa.

## Línea estable

- Producto / objetivo estable: **1.3.11**.
- PostgreSQL schema: **144** (1.3.6 no trae migraciones: SQL y baseline
  idénticos a 1.3.5).
- Baseline: `database/algocredito_baseline_v144.backup`.
- Manifiesto baseline: `database/algocredito_baseline.json`.
- `EXPECTED_SCHEMA_VERSION`: **144**.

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
| Database performance | READY | PostgreSQL 377/377 (la prueba semanal de mora falla si corre antes de 12:00 UTC) |
| Backend performance | READY | Suite backend 922 passed; 130 pruebas PostgreSQL omitidas sin habilitar `RUN_POSTGRES_TESTS`; build TypeScript |
| Frontend | READY | Suite frontend 1075/1075; typecheck app/spec y build producción |
| Integración | PENDING | Respuesta oficial AlgoBack 2026-10-02: antes de crear suscripción el backend consulta el GET firmado `/api/w/clientes/:tenant_id/metodo-pago` (#21) y solo envía #2 con `apta_para_cobro=true`; no persiste el resultado. Son llamadas separadas, no atómicas. Browser #13 lista métodos activos (lista vacía válida); agregar usa `agregar_tarjeta`; eliminar usa sesión nueva `eliminar_tarjeta` y DELETE directo Browser→AlgoBack #22, con restricciones remotas. `tarjeta_recurrente` procede del GET de detalle. Falta E2E real en sandbox. |
| Deployment | PENDING | Pruebas dirigidas de paquete, install, update, rollback y contratos pasan; falta regenerar un paquete desde checkout limpio y validarlo en VM Debian real |
| Sistema AlgoCrédito | READY | Línea estable validada |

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
- Baseline v144 se genera desde historia canónica, no desde DB de trabajo, y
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
