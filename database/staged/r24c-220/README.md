# Candidato 220 · Efectividad de cobranza

Migración aditiva de Reportes. Requiere principal 219. Verificada sobre una
restauración desechable del artefacto 219 del worktree R2.4-B. No trae métodos
preaprobados ni actualiza automáticamente la instalación de principal 217.

Para validar, restaurar el artefacto 219 por su huella, aplicar preflight,
upgrade y verify 220, y repetir. Aplicar los privilegios normales del runtime.
La prueba `backend/test/postgres-report-collection-cohorts.test.ts` requiere
`RUN_POSTGRES_TESTS=1`, `REPORT_COLLECTION_220_TEST=1` y
`APP_TEST_DISPOSABLE_DATABASE=1`. El runner local de navegador restaura 219
y aplica estos tres SQL antes de otorgar privilegios al runtime. Usar
`LOCAL_UI_DEVELOPMENT=1`, `ACCOUNTS_UI_E2E=1`, `REPORT_COLLECTION_220_TEST=1`,
`EXPECTED_SCHEMA_VERSION=220` y
`LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.reports-modernization.config.ts`.
El recorrido se selecciona con `--grep 'R2.4-C'`. Desde este worktree:

```bash
LOCAL_UI_BASELINE_DIRECTORY="$PWD/../algocredito-r24b/database/staged/r24b-219" \
  REPORT_COLLECTION_220_TEST=1 LOCAL_UI_DEVELOPMENT=1 ACCOUNTS_UI_E2E=1 \
  EXPECTED_SCHEMA_VERSION=220 VISUAL_BROWSER=chromium \
  LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.reports-modernization.config.ts \
  PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 \
  bash deployment/tests/onboarding-local-e2e.test.sh --grep 'R2.4-C'
```

Repetir con `VISUAL_BROWSER=webkit`. Para PostgreSQL sin navegador, usar
`ONBOARDING_TEST_PG_ONLY=1` con el mismo runner.

[Método, fuentes y brechas](../../../docs/REPORTS_R2_INSTITUTIONAL_MATRIX.md#r24-c--efectividad-y-recuperación-por-cohorte).
