# ADR-011 — Correcciones de la auditoría adversarial de Contabilidad

- Estado: vigente desde la migración 124 (septiembre de 2026).
- Complementa y corrige: ADR-008 (hecho durable), ADR-009 (cobertura),
  ADR-010 (cierre de período).

## Contexto

La auditoría final adversarial y de solo lectura sobre el schema 123 no
encontró defectos críticos, pero sí seis altos y ocho medios que dejaban a
Contabilidad fuera de "listo":

1. El preflight y el cierre del período heredaban el alcance de sucursal
   del solicitante (`X-Branch-Id`, usuario sin `branches.view-all`): un
   bloqueador en otra sucursal quedaba invisible y el período se cerraba.
2. El traslado de un préstamo entre sucursales cambiaba su sucursal sin
   hecho contable: la cartera del mayor se quedaba en la sucursal anterior
   para siempre, y el cierre solo avisaba.
3. Una diferencia de custodia del oficial devolvía a la bóveda lo declarado
   y dejaba en su libro de billetes el residuo: la conciliación OFFICER no
   cuadraba nunca más y bloqueaba el cierre sin flujo de corrección.
4. La guarda del período confiaba en un GUC que cualquier sesión puede
   fijar: reapertura, asiento y recierre sin rastro.
5. Un hecho contable podía fabricarse con `source_type` legítimo y
   `source_id` inexistente: asientos solo de P&L sin ningún control que los
   viera.
6. Los cobros asentados antes de la 120 acreditaron el importe entero a la
   cartera; los ingresos nunca llegaron al mayor y no había forma formal de
   corregirlo.

Y los medios: un hecho UNMAPPED se colaba entre el preflight y el COMMIT del
cierre; el informe de un período cerrado cambiaba con un reverso posterior;
la verificación 120 pasaba en vacío bajo RLS; una nómina CLOSED se leía
como pagada; `created_at`, `status` y `reversal_of_entry_id` de un asiento
eran editables; la fecha del asiento no tenía que pertenecer a su período;
roles y mapeos se editaban sin rastro; la función de transición era una API
genérica del runtime.

## Decisión

1. **Cierre tenant-wide.** Los bloqueadores los calcula la base
   (`accounting_period_blockers_124`, SECURITY DEFINER, con el alcance de
   sucursal suspendido dentro) y el servicio ejecuta preflight y cierre en
   un contexto de control de toda la empresa. El permiso sigue siendo RBAC.
2. **Flujo de período sin GUC.** `accounting_period_close_124` (bloquea la
   fila, calcula bloqueadores, CLOSING → CLOSED) y
   `accounting_period_reopen_124` son las únicas entradas; la transición
   técnica `accounting_period_transition_124` es interna y solo admite ser
   invocada desde ellas, comprobado por la pila de llamadas (`PG_CONTEXT`;
   una homónima en `pg_temp` aparece calificada y no cuenta). Las tres son
   SECURITY DEFINER; `migrate.sh` retira al runtime UPDATE/DELETE sobre los
   períodos, INSERT/UPDATE/DELETE sobre el rastro y EXECUTE sobre la
   transición interna. El cierre no acepta un preflight del cliente.
3. **Todo hecho prueba su origen.** `accounting_source_exists_124` por
   `source_type`; guardas de inserción en eventos y asientos; el reparto
   solo se escribe mientras el hecho no está asentado. Un hecho contable sin
   hecho de negocio es bloqueador (`ORPHAN_ACCOUNTING_EVENTS`) y hace fallar
   la verificación.
4. **Traslado de préstamo = hecho.** `LOAN_BRANCH_TRANSFER` mueve el
   capital vivo de la sucursal anterior a la nueva; sin capital vivo,
   `NO_GL_EFFECT`. Sin P&L ni cuenta puente. Los traslados anteriores
   reciben su hecho en la migración por el capital vivo a su fecha.
5. **Libro del oficial compensado.** Al cerrar un expediente OFFICER se
   registra en su libro la diferencia contada por denominación (IN el
   sobrante, OUT el faltante) además del asiento; el expediente conoce su
   custodia (`custody_id`, con búsqueda por oficial, bóveda y fecha para los
   anteriores).
6. **Reclasificación formal de cobros pre-120.** Evento
   `LOAN_PAYMENT_RECLASSIFICATION` (mismo origen `payment`, idempotente) que
   mueve solo la parte no capital desde la cartera a sus ingresos, calculada
   de `payment_allocations`; el asiento histórico no se toca; sin cuenta
   para un rol queda UNMAPPED en la cola y el cierre sigue bloqueado. Fecha
   original si su período admite asientos; si no, la del día.
7. **El hecho toma la fila de su período al nacer.** `accounting_period_for_date_124`
   (upsert con bloqueo) desde la guarda de inserción del evento; un período
   que no admite asientos rechaza el hecho aunque fuera a quedar UNMAPPED.
8. **Asiento y configuración inmutables.** `created_at`, `event_id` y
   `reversal_of_entry_id` no cambian; el reverso nace enlazado y el original
   pasa a REVERSED solo dentro de `accounting_entry_mark_reversed_124`;
   `operational_date` pertenece a su período; roles y mapeos solo pasan de
   ACTIVE a INACTIVE con actor y momento, nunca se editan ni se borran.
9. **Informe con cifras históricas estables.** `activityInPeriod`,
   `reversalsInPeriod`, `subsequentReversals`, `currentNetEffect` junto a
   las métricas de la 122; un reverso posterior no reescribe el período.
10. **Verificaciones por empresa, sin vacuidad.** La 120 examina datos por
    empresa como la 121/122/124; el universo es `organizations`, tengan o
    no usuarios; una empresa sin su sucursal principal visible delata que
    el contexto no surte efecto. Las verificaciones aceptan baseline.
11. **Nómina CLOSED ≠ pagada.** Semántica documentada en el módulo y en la
    pantalla; el pago sigue siendo bloqueo de negocio.

## Consecuencias

- Producción: `migrate.sh` retira privilegios al runtime; `periodForDate`
  del repositorio pasa por la función SECURITY DEFINER. En clústeres de un
  solo rol (pruebas) la guarda por pila de llamadas es la que protege.
- La auditoría del cierre se escribe antes de tomar la fila del período
  (mismo orden de cerrojos que un cobro: usuario, luego período) para no
  interbloquearse con un cobro en curso del mismo usuario.
- Un cobro con tarjeta sin cuenta de tarjeta en un período cerrado ya no
  se registra: la operación de negocio falla cerrada (antes quedaba UNMAPPED
  imposible de asentar).
- Las pruebas del motor siembran hechos de negocio reales; ya no hay
  `sourceId` inventados.

## Invariantes

ACC-INV-027 a ACC-INV-034; RLS-INV-002 (actualizada); ACC-INV-019 a 022
(actualizadas).

## Evidencia

- `algocredito_upgrade_124_accounting_audit_fixes.sql`,
  `algocredito_verify_124_accounting_audit_fixes.sql`; verificaciones
  120/121/122 corregidas.
- `deployment/scripts/migrate.sh` (privilegios 124).
- `src/modules/accounting/accounting.repository.ts`, `accounting.service.ts`,
  `accounting-ledger.service.ts`; `branches.service.ts`;
  `cash-differences.service.ts`, `cash-differences.repository.ts`,
  `cash-vault.service.ts`; `payroll-transitions.ts`.
- `test/postgres-accounting-audit-fixes.test.ts`,
  `deployment/tests/accounting-backfill-124.test.sh`;
  `test/postgres-accounting.test.ts`, `test/postgres-accounting-close.test.ts`
  (adaptadas).
