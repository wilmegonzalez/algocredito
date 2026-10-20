# Cuentas de Clientes — fase 2D: estados de cuenta (2026-10-20)

Corte local autorizado por el propietario («AUTORIZO implementar completamente la
Fase 2D: ESTADOS DE CUENTA»). Sin commit, push, tag, deploy, producción ni
migración persistente nueva. [Contrato](../../backend/docs/accounts/CUSTOMER_ACCOUNTS_STATEMENTS_PHASE_2D.md).

## 1. Estado verificado

| Dato | Resultado |
|---|---|
| PRODUCT_VERSION | 1.4.3 (sin cambio) |
| GIT_HEAD | 065aa02 (árbol con fases anteriores sin commit, preservado) |
| EXPECTED_SCHEMA_VERSION | 168 |
| TEST_DATABASE_SCHEMA_VERSION | 168, PostgreSQL 17.11 desechable |
| PERSISTENT_DATABASE_SCHEMA_VERSION | 167 (`::1:5432/algocredito`, consulta READ ONLY); 168 no aplicada |
| PRODUCTION_SCHEMA_VERSION | NOT VERIFIED; no consultada |
| Readiness local persistente | HTTP 503, schema 167 / esperado 168 (incompatibilidad esperada hasta autorizar 168) |

SQL ≤ 167 intacto; la 168 es nueva (preflight/upgrade/verify).

## 2. Implementado

- **168** `customer_account_statements` (FORCE RLS, inmutable también para el
  dueño, guarda invoker que recalcula cifras contra `customer_account_ledger_balance_162`
  y exige un snapshot coherente) y módulo de numeración `ACCOUNT_STMT`
  (EDC-{YYYY}-{SEQ:6}; mismas restricciones con todos sus valores previos).
- Backend: `account-statement.{rules,service}.ts`, `account-statement-pdf.ts`
  (plantilla V1 determinista), 9 rutas (5 administrativas, 4 propias), permiso
  `accounts.statements.issue`, capacidad `canIssueStatement`, catálogo de errores,
  auditoría ISSUED/DOWNLOADED, `EXPECTED_SCHEMA_VERSION` 168, privilegios runtime
  sin UPDATE/DELETE/TRUNCATE.
- Frontend: sección «Estados de cuenta» en el detalle de cuenta y en «Mis
  cuentas» del titular; numeración EDC en Numeraciones; etiquetas de auditoría.
- Baseline v168 desde historia; catálogo y evidencia de compatibilidad v168.

No cambian préstamos, mayor, guardas contables, Caja, cierres, contabilización de
depósitos/retiros, reversos ni saldos.

## 3. Resultados

| Validación | PASS | FAIL | SKIP | Nota |
|---|---:|---:|---:|---|
| Suite estados de cuenta (PG) | 11 + raíz | 0 | 0 | RED en 167: 10 de 11 fallan (sin tabla); el caso de consulta pura pasa porque solo lee el subledger existente |
| Unitarias estados de cuenta | 5 | 0 | 0 | PDF determinista multipágina, aritmética exacta, clasificación |
| Contrato Cuentas (rutas/permisos/403) | 10 | 0 | 0 | 67 rutas; consultar no concede emitir |
| PostgreSQL completo | 1231 | 0 | 0 | Incluye P0-1…P0-4, Financial E2E, depósitos, retiros, integridad 2C.1 |
| Backend completo | 1055 | 0 | 208 | SKIP: raíces PG condicionales ejecutadas en el runner completo y revisión Dart sin proyecto |
| Backend build / arquitectura | PASS | 0 | 0 | arquitectura 5 |
| Frontend tipos app/spec, entitlements, arquitectura | PASS | 0 | 0 | dentro de `verify:full` |
| Frontend unitarias | 1415 | 1 | 0 | FAIL conocido `employee-form-dialog.component.spec.ts:77:71`, Empleados sin tocar; `verify:full` aborta antes del build |
| Frontend build production | PASS | 0 | 0 | ejecutado aparte; avisos preexistentes NG8107 (my-integrity línea 9) y presupuesto CSS de Suscripciones |
| Upgrade 167→168 | 1 RED + 3 PASS | 0 | 0 | migrador oficial, runtime no dueño, RLS, repetición |
| Baselines 140–167→168 | 28 | 0 | 0 | evidencia v168 |
| Historias 153, 156–167→168 | 13 | 0 | 0 | |
| upgrade-001-current, base vacía, instalación limpia, matriz, backup/restore runtime, roles contables, clean-install-backup | PASS | 0 | 0 | |
| Upgrades 158→159 … 166→167 | 9 | 0 | 0 | |
| Compatibilidad unit / deployment-contract | PASS | 0 | 0 | Jinja2 en venv temporal existente |
| git diff --check | PASS | | | |

## 4. Navegadores

E2E Cuentas Chromium 3/3 (escritorio, tablet, móvil) y WebKit 1/1: depósito, retiro
y reverso reales; consulta del estado de cuenta (inicial 0.00, final 1,500.00 DOP,
«Reverso de retiro» con MOV/CJ), emisión EDC (201), documento listado y descarga
de un PDF real (`%PDF-1.4`, nombre `EDC-AAAA-NNNNNN.pdf`) sin desbordamiento
horizontal. Numeraciones Chromium 3/3 y WebKit 1/1 con la serie EDC registrada.
Capturas sintéticas revisadas (escritorio y móvil). La impresión usa el mismo PDF
verificado; el diálogo de impresión del navegador no se automatiza.

## 5. Riesgos y pendientes

1. 168 no está en la base persistente: el backend local responde 503 hasta un
   upgrade autorizado (no se baja `EXPECTED_SCHEMA_VERSION`).
2. Empleados mantiene 1 FAIL conocido (fuera de alcance).
3. Llave comercial de AlgoBack para `accounts` sigue sin contrato; en CLOUD no se
   emiten estados (consultar sí).
4. El PDF no incrusta el logotipo (sin canal de imágenes ni recursos externos).
5. Un movimiento registrado después con fecha del período cambia la consulta
   nueva, no el documento emitido (corte `last_sequence`).
6. Reimprimir con una plantilla futura exige conservar la V1 en el código.

**GO técnico local de 2D; NO READY FOR PRODUCTION** (llave comercial,
autorización regulatoria real, 168 persistente y producción pendientes).
