# Caja: arqueos, diferencias e historial (2026-11-19)

Revisión de Caja y Centro Operativo para completar arqueos, diferencias y
cierres sin reconstruir lo existente. Sin migraciones, schema, versión,
Financial Core ni Billing. Ninguna regla de dinero, saldo ni asiento cambió.

## Lo que ya existía y se reutiliza

- Arqueo sorpresa por denominación y moneda: el esperado lo calcula el
  servidor y queda inmutable al declarar (`cash-audits.service.ts`, guarda 061).
- Bloqueo de caja, custodia o bóveda mientras el arqueo está en curso
  (`assertNoOpenAudit`).
- Una diferencia abre un expediente de sobrante o faltante: explicación
  obligatoria del responsable, revisión por otra persona
  (`CASH_DIFFERENCE_SELF_REVIEW_DENIED`), aprobación adicional por tolerancia,
  historial de eventos y evidencias. Un arqueo con diferencia no se resuelve
  como aprobado: pasa a observado.
- El saldo no cambia por un arqueo. El asiento compensatorio solo se registra
  al cerrar el expediente de forma explícita (`closeDifference`).
- El cierre del día de bóveda se bloquea con diferencias sin resolver, jornadas,
  custodias, entregas o traspasos pendientes (`CASH_VAULT_DAY_HAS_PENDING_WORK`).
- Cuadre, revisión y cierre de jornada con segregación (`CASH_SELF_REVIEW_DENIED`).

## Carencias corregidas

1. **Detalle por ID más abierto que el listado (seguridad).** El listado de
   arqueos solo muestra a quien no supervisa los arqueos en que custodia, y el
   de diferencias solo las propias a quien no revisa. El detalle por ID solo
   comprobaba la sucursal: un cajero con `cash.view` leía arqueos y
   expedientes ajenos de su sucursal. Ahora responde 404 como inexistente,
   con la misma regla (participantes del arqueo y quien aprueba o cierra
   expedientes también los consultan).
2. **Historial sin límite.** Arqueos y diferencias se devolvían completos.
   Con `page` se devuelven por páginas (10/25/50/100) con su total, y una
   página más allá del final conserva el total. Sin `page` la respuesta es la
   lista de siempre (la usa el flujo del cuadre).
3. **Filtros.** Arqueos: estado, objetivo y rango de fechas operativas.
   Diferencias: estado, origen, tipo (sobrante/faltante) y rango. Un rango
   invertido es 400 en el servidor y se avisa antes de consultar.
4. **Arqueo sin detalle en pantalla.** La API ya devolvía el conteo por
   denominación y las aceptaciones, pero la pantalla no los mostraba. Ahora el
   detalle presenta esperado, contado y diferencia por denominación,
   participantes y si la diferencia se envió a sobrantes y faltantes.
5. **Historial de jornadas.** Mostraba solo las primeras 50 y descartaba un
   cambio de filtro hecho mientras cargaba. Ahora es una consulta paginada
   propia, con estado y fechas, y cada consulta cancela la anterior. La
   operación conserva su lista de jornadas recientes para hallar la jornada
   activa.
6. Montos con su moneda, rótulos «Cuadra/Sobrante/Faltante», filtros que se
   ajustan en móvil y estados vacíos que distinguen «sin datos» de «sin
   coincidencias».

## Decisiones pendientes (no implementadas)

- **Cerrar mientras hay un arqueo en curso.** Movimientos, cobros,
  desembolsos, entregas y traspasos ya se bloquean; enviar el cuadre de la
  jornada, cerrarla, cerrar la custodia o el día de bóveda **no** comprueban
  un arqueo abierto. Exigirlo cambia las reglas de cierre (dominio protegido):
  requiere decisión del propietario.
- Formato del detalle por ID de arqueo: devuelve columnas de la base
  (`difference_id`), a diferencia del listado. La pantalla usa del detalle
  solo desglose y participantes; unificarlo cambiaría el contrato de la API.

## Pruebas

- PostgreSQL `postgres-cash-audit-history.test.ts` (5): exacto, sobrante y
  faltante sin cambio de saldo ni asientos; bloqueo durante el arqueo; día
  que no cierra con diferencias; explicación solo del responsable; revisión
  independiente; paginación, filtros, rango inválido y compatibilidad; detalle
  con visibilidad, otra sucursal y otra empresa. Sin la corrección 1 el caso 4
  falla (RED). Todas las suites `postgres-cash-*` 137/137.
- Backend 1188 PASS / 0 FAIL; frontend 1966/1966 y `npm run verify`.
- E2E `e2e/cash158/audit-history.e2e.ts`: Chromium 3/3 (escritorio, tableta, móvil) y
  WebKit 1/1; la suite `cash158` sigue 6/6 Chromium y 2/2 WebKit. Con `CASH_AUDITS_UI_E2E=1` (semilla
  sintética `cash-audits-e2e-seed.ts`, sin efectivo ni asientos):

```bash
LOCAL_UI_DEVELOPMENT=1 CASH158_UI_E2E=1 CASH_AUDITS_UI_E2E=1 VISUAL_BROWSER=chromium \
  LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.cash-audits.config.ts \
  bash deployment/tests/onboarding-local-e2e.test.sh
```

  Repetir con `VISUAL_BROWSER=webkit UI_E2E_BROWSER=webkit`. Va en su propia
  ejecución y navega dentro de la aplicación: junto con la suite `cash158`
  superaba el límite de inicios de sesión por IP del harness (429 en móvil),
  que no se eleva. `playwright.cash158.config.ts` lo excluye.
