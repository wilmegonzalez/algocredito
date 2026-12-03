# Esquema 219 · Valoración y cobertura de garantías

Candidato coordinado sobre 217 con el 218 de Grupos económicos como paso
obligatorio. El upgrade añade únicamente dos tablas, índices, políticas,
guardas y la entrada del ledger. La migración no lee ni convierte el valor
estimado de bienes preexistentes. Los contratos de préstamo y contabilidad
se consumen en consulta. El historial, los cálculos y los permisos se
describen en la [matriz R2](../../../docs/REPORTS_R2_INSTITUTIONAL_MATRIX.md#r24b--valoración-y-cobertura-efectiva-de-garantías).

## Vigencia y revisión

Cada registro presenta una tasación con soporte documental. Se comprueban
los bytes contra la huella SHA-256 registrada al preparar y aprobar. El
analista registra la fecha de tasación, la fecha de aviso y el vencimiento
exclusivo. Empieza a aportar cobertura tras aprobarse. Un método nuevo se
aplica a nuevas propuestas o revisiones; las valoraciones aprobadas
conservan su método. Las propuestas rechazadas siguen visibles en el
historial y la última aprobada sigue en vigor hasta su fecha de vencimiento
o sustitución. Las cargas de moneda diferente requieren una valoración
homogénea documentada y una política de conversión aprobada aparte.

El runtime tiene permisos de inserción y consulta, y puede actualizar las
columnas de decisión. Las guardas exigen autorización vigente de un
revisor distinto y orden consistente. RLS/FORCE RLS limita a empresa y
ámbito institucional. El puente administrativo conserva su lista de acceso
y carece de permisos sobre el nuevo registro. El expediente usa las
descargas privadas de Garantías existentes.

## Validación local

```bash
bash deployment/tests/collateral-coverage-local.test.sh
TMPDIR=/tmp bash deployment/tests/fresh-install.test.sh
TMPDIR=/tmp bash deployment/tests/migration-matrix.test.sh
BASELINE_COMPATIBILITY_SOURCES=217,218,219 bash deployment/tests/baseline-compatibility.test.sh
LOCAL_UI_DEVELOPMENT=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.collateral-coverage.config.ts \
  bash deployment/tests/onboarding-local-e2e.test.sh
```

La variable opcional `COLLATERAL_ADMIN_GRANTS_SQL` apunta al script de
privilegios del checkout Admin para verificar el puente con sus grants
reales sobre un clúster desechable. La evidencia focal para 219 cubre el
upgrade oficial desde 217 y 218, instalación limpia y repetición. El catálogo
conserva la evidencia preexistente para las rutas anteriores a través de 218.
[Evidencia de compatibilidad](../../../deployment/reports/baseline-compatibility-evidence-v219.json).
