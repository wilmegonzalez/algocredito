# ADR-007 — Una custodia cerrada es terminal

- Estado: vigente. Servicio y guarda de base desde 119. Cierra el GAP
  VAULT-INV-010 que dejó abierto la congelación del corte 118.

## Contexto

`closeCustody` termina la custodia del oficial devolviendo a la bóveda el
remanente que él declaró en su cuadre: entra un movimiento
`RETURN_FROM_OFFICER` (origen `OFFICER_RETURN`) en el libro de bóveda con
los billetes de la declaración, sale el mismo efectivo del libro de billetes
del oficial, se asienta `OFFICER_FUND_RETURN` (Dr 1100 / Cr 1108) y queda un
checkpoint `VAULT_CLOSURE`. Desde ese instante el dinero está en la bóveda y
la custodia no tiene nada bajo su responsabilidad.

La disponibilidad de una custodia (`cash-vault.repository.ts:custodyAvailableCash`)
parte de `allocated_amount` y descuenta entregas y traspasos, que son los
dos circuitos por los que el efectivo sale y vuelve mientras la custodia
vive. No descuenta la devolución del cierre, porque una custodia cerrada no
vuelve a operar: la devolución es la última línea de su historia, no un
movimiento más.

Hasta el corte 118 esa premisa no estaba protegida. `reopenCustody`
rechazaba `OPEN`, `REOPENED` y `CANCELLED` y **admitía `CLOSED`**; la
guarda `cash_officer_custody_guard_118` fijaba identidad, importes y fecha,
pero no la secuencia de estados. Una custodia reabierta después de cerrar
habría mostrado como disponible su `allocated_amount` completo —efectivo que
ya estaba en la bóveda—, y con él el oficial podía entregar o traspasar
dinero que no tenía: el mismo billete en dos custodias, que es exactamente lo
que ADR-001 prohíbe. Además `reopenCustody` no comprobaba que la fecha de la
custodia siguiera viva, mientras `cash.service.ts:reopen` sí lo exige para
la jornada del cajero (ADR-005).

## Decisión

1. **`CLOSED` es terminal para la custodia del oficial.** Ninguna operación
   la saca de ese estado. Lo que haya que corregir después del cierre se
   corrige con hechos nuevos —una custodia nueva, un traspaso, un
   expediente de diferencia—, nunca reabriendo la cerrada.
2. **El servicio lo dice con código.** `reopenCustody` rechaza `CLOSED` con
   `CASH_CUSTODY_REOPEN_INVALID` (409), igual que `OPEN`, `REOPENED` y
   `CANCELLED`. Reabrir sigue siendo válido desde `SUBMITTED`,
   `UNDER_REVIEW`, `APPROVED` y `REJECTED`: en esos estados el efectivo
   sigue en manos del oficial.
3. **La base lo repite.** `cash_officer_custody_status_guard_119` (`BEFORE
   UPDATE OF status`) rechaza cualquier `UPDATE` que cambie el estado de una
   custodia `CLOSED` con `CASH_CUSTODY_ALREADY_CLOSED` (`P0001`), venga del
   servicio, de una prueba o de un SQL directo del rol de la aplicación.
   `cash_officer_custody_guard_118` se conserva sin cambios: su verify exige
   que siga activa y una migración anterior nunca se edita.
4. **Reabrir exige la fecha viva en los dos cortes**, como la jornada:
   `assertVaultDayOpen` (la bóveda tiene el día abierto) y
   `assertBusinessDayOpen` sobre `operational_date` de la custodia
   (`CASH_VAULT_DAY_CLOSED` / `CASH_OPERATIONAL_DAY_CLOSED`). Una custodia
   reabierta vuelve a mover efectivo, y ese efectivo no puede caer en una
   fecha que ya fue contada y cerrada.

## Consecuencias

- `custodyAvailableCash` puede seguir partiendo de `allocated_amount` sin
  descontar la devolución del cierre: la única fila que la tiene es una que
  ya no opera.
- El estado `CLOSED` queda al mismo nivel que `CLOSED` en `cash_vault_days`
  (ADR-005) y `CLOSED`/`RESOLVED` en los expedientes: terminal en servicio y
  en base.
- Una custodia cerrada por error necesita abrir una nueva. Eso deja dos
  custodias del mismo oficial en el día, con dos cierres y dos devoluciones:
  es el rastro correcto de lo que pasó, no un defecto.
- `verify_119` fallará sobre una base que ya tenga una custodia no `CLOSED`
  con una devolución `OFFICER_RETURN` vigente: esa base contó dos veces un
  remanente y hay que resolverlo antes de instalar la guarda, no después.

## Invariantes

VAULT-INV-010 (pasa de `GAP` a `OK`). Refuerza VAULT-INV-001 y VAULT-INV-002.

## Evidencia

- Migración 119 (`algocredito_upgrade_119_cash_custody_closed_terminal.sql`,
  `algocredito_verify_119_cash_custody_closed_terminal.sql`).
- `src/modules/cash/cash-vault.service.ts:reopenCustody`.
- `test/postgres-cash-services.test.ts` §7b (custodia `CLOSED`: el servicio
  responde `CASH_CUSTODY_REOPEN_INVALID`; `UPDATE … SET status='REOPENED'` y
  `SET status='OPEN'` con el rol de la aplicación fallan con `P0001`
  `CASH_CUSTODY_ALREADY_CLOSED`; la bóveda y el libro del oficial no cambian)
  y §13 (custodia `SUBMITTED` sobre fecha operativa cerrada:
  `CASH_OPERATIONAL_DAY_CLOSED`; con la fecha reabierta, `REOPENED` y la
  revisión pasa a `SUPERSEDED`). Ejecutados contra PostgreSQL 17 con rol
  sin `SUPERUSER` ni `BYPASSRLS`; con el servicio revertido y con el
  disparador deshabilitado, §7b falla en cada mitad por separado.
- `deployment/tests/migration-matrix.test.sh` en PASS con baseline v119
  regenerado por `build-baseline-from-history.sh`.
