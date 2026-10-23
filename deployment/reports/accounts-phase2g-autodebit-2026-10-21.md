# Cuentas de Clientes — fase 2G: débitos automáticos de cuotas (cierre local, 2026-10-21)

Autorización del propietario: «AUTORIZO implementar la Fase 2G: DÉBITOS
AUTOMÁTICOS DE CUOTAS DESDE CUENTAS DE CLIENTES» y «AUTORIZO exclusivamente las
extensiones mínimas necesarias para integrar el scheduler de débitos con los
contratos financieros existentes». Contrato:
[fase 2G](../../backend/docs/accounts/CUSTOMER_ACCOUNTS_AUTODEBIT_PHASE_2G.md).

| Dato | Valor |
|---|---|
| PRODUCT_VERSION | 1.4.5 (sin cambio) |
| GIT_HEAD | f12e869 (sin commit/push/tag/deploy) |
| EXPECTED_SCHEMA_VERSION | 171 |
| TEST_DATABASE_SCHEMA_VERSION | 171, PostgreSQL 17 desechable (baseline v171 desde historia) |
| PERSISTENT_DATABASE_SCHEMA_VERSION | 170 (consultado con `BEGIN READ ONLY`; 171 no aplicada) |
| PRODUCTION_SCHEMA_VERSION | NOT VERIFIED (sin acceso ni consulta a producción) |

## Qué se implementó

- Migración 171 (preflight, upgrade, verify de solo lectura): configuración por
  empresa, mandatos con historia, ejecuciones por obligación con intentos de solo
  añadir, canal `AUTO_DEBIT`, origen de la operación de 2F, guardas de base y
  bandera de producto `loan_autodebit_enabled`. Baseline v171 reconstruido desde la
  historia canónica; catálogo de compatibilidad, política y evidencia v171
  publicados tras ejecutar todas las rutas.
- Backend: `account-autodebit.rules.ts`, `account-autodebit.service.ts` (mandatos,
  configuración, consultas con cartera asignada), `account-autodebit-runner.service.ts`
  (scheduler en el worker de cuentas), `shared/system-actors.ts` (ejecutor técnico),
  12 rutas, 3 permisos solo del propietario, catálogo de errores y traducciones.
- Frontend: sección «Débitos automáticos» (préstamo y cuenta), bandeja y
  configuración en `/cuentas`, bandera del producto, marca «Automático» en Pagos,
  origen en el comprobante MOV.

## Pruebas (resultados reales)

| Prueba | Resultado |
|---|---|
| PostgreSQL completo (`postgres-complete.test.sh`, tras publicar el catálogo) | **1293/1293, 0 FAIL / 0 SKIP** (P0-1…P0-4 y Financial E2E incluidos) |
| Suite 2G `postgres-customer-accounts-autodebit.test.ts` | 16 subpruebas + raíz PASS; RED sobre 170: falla al preparar (`loan_autodebit_enabled` no existe) |
| Backend completo | 1067 PASS / 0 FAIL / 211 SKIP (210 raíces PG ejecutadas aparte + 1 Dart sin proyecto) |
| Backend build y arquitectura | PASS / 5 PASS |
| Frontend `verify:full` | 1442 PASS, tipos, arquitectura y build production PASS |
| E2E Cuentas | Chromium 3/3 (escritorio, tablet, móvil), WebKit 1/1 |
| E2E Numeraciones | Chromium 3/3, WebKit 1/1 |
| Upgrade 170→171 | 1 RED + 3 PASS |
| Baselines 140–170→171 | 31/31 PASS |
| Historias 153/156–170→171 | 16/16 PASS |
| Upgrades 158→159 … 169→170 | 12/12 PASS |
| upgrade-001-current, base vacía, instalación limpia, matriz, backup/restore runtime, roles contables, clean-install-backup, unit de compatibilidad, deployment-contract | PASS (contratos dependientes repetidos tras publicar) |

Primeras corridas fallidas (conservadas en los logs de la sesión, corregidas):

- Suite 2G: el ejecutor sin membresía violaba `audit_tenant_user_membership_fk`
  (→ membresía técnica inactiva); expectativas de prueba (CJ/EG contados antes y
  después, preplanificación fuera de ventana, vencimiento simulado en la base
  desechable, doble anulación devuelve 409); la limpieza de la prueba no podía
  borrar el ciclo ejecución↔cobro (→ claves diferibles en 171, aún no publicada).
- Integridad de migraciones: `ADD CONSTRAINT` sin `DROP` previo (→ DROP/ADD).
- Contrato de rutas y catálogo: conteo 94→106, escritura `FOR UPDATE SKIP LOCKED`,
  traducciones `ACCOUNT_AUTODEBIT_*`, `LOAN_NOT_ACTIVE` en el catálogo, concepto del
  estado de cuenta movido a sus reglas.
- Frontend: 8 FAIL en specs existentes sin los métodos nuevos del cliente (→ mocks).
- E2E: contexto del aprobador cerrado antes de tiempo, nombre accesible ambiguo
  («Suspender» de la cuenta y del mandato), cuerpos de respuesta leídos tarde en
  Chromium (lectura al llegar), desbordamiento medido en toda la ficha: la sección
  2G cabe; fuera de ella se registró `app-loan-documents` (campo a 776/769 px en
  tablet, preexistente, no modificado) y el aviso emergente en animación en móvil.

## Garantías verificadas por la suite 2G

Registro presencial con evidencia y aprobación independiente (también OWNER);
consentimiento ausente o incompleto; cuenta, préstamo y empresa ajenos; cobro al
vencer con REC, MOV, pasivo y sin Caja/CJ/EG con el ejecutor técnico; cuota ya
pagada, pago parcial, abono previo y préstamo liquidado; fondos insuficientes con
reintentos limitados; límite excedido; retención y restricción; dos workers, caída
y reinicio con un solo cobro; pago manual, retiro, transferencia y revocación
concurrentes; fallos de subledger, allocations y contabilidad con ROLLBACK y
reintento; reverso canónico sin nuevo cobro; licencia y autorización regulatoria;
zona horaria, ventana, vencimiento y vigencia futura; ciclo de vida completo;
permisos, cartera asignada y configuración; guardas directas, RLS e independencia
de préstamos; regresión sin débitos automáticos.

## Estado

**GO técnico local de 2G; NO READY FOR PRODUCTION.** 171 se aplicó a la base local
el 2026-10-22, tras corregir el worker que creaba el ejecutor antes de comprobar el
schema ([aplicación local](local-schema171-applied-2026-10-22.md)). Pendientes: llave comercial AlgoBack,
autorización regulatoria real, validación productiva, calendario de feriados y
firma digital de mandatos (no existen en el sistema).
[Evidencia](baseline-compatibility-evidence-v171.json) ·
[política](baseline-compatibility-policy-v171.json).
