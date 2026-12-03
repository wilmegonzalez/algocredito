# Candidato 215 · Sueldo del cliente o socio

La fuente de ingresos es el perfil de la persona. El candidato continúa la
reserva 214 de metodologías de Reportes. El manifiesto principal sigue en 213.
Este directorio conserva preflight, upgrade, verify y metadatos. El backup
binario usa el mecanismo local de artefactos del repositorio.

El baseline se generó con `deployment/scripts/build-baseline-from-history.sh`
sobre una copia temporal del inventario canónico con 214 y 215 agregados.
La restauración limpia y el recorrido de actualización por SQL se ejecutaron
en PostgreSQL desechable. El recorrido verifica el rechazo del preflight 215
desde 213, 213 → 214 → 215, repetición y conservación de las entradas previas
en el ledger.

Para ejecutar la prueba en un navegador y la suite de PostgreSQL con el
baseline local, desde la raíz:

```bash
LOCAL_UI_CLIENT_INCOME=1 LOCAL_UI_DEVELOPMENT=1 ACCOUNTS_UI_E2E=1 \
  EXPECTED_SCHEMA_VERSION=215 LOCAL_UI_BASELINE_DIRECTORY="$PWD/database/staged/client-income-215" \
  LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.credit-assessment.config.ts \
  PGGSSENCMODE=disable PGCONNECT_TIMEOUT=5 \
  bash deployment/tests/onboarding-local-e2e.test.sh --grep 'trae el sueldo'
```

Usar `UI_E2E_BROWSER=webkit` para repetir en WebKit. La promoción requiere
integrar la reserva 214, certificar la matriz de compatibilidad del migrador
oficial y verificar la pareja con Admin antes de avanzar el destino principal.
[Contrato de ingresos](../../../frontend/docs/CREDIT_ASSESSMENT.md).
