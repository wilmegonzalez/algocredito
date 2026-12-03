# Esquema 218 · Grupos económicos

Registro de grupo por UUID y versiones con historial. Preparar una versión
congela su grafo y la referencia de evidencia de cada relación. El revisor
puede aprobar o rechazar con motivo, y el runtime solo puede actualizar
las columnas de decisión. La base exige una persona activa distinta,
verifica membresía, alcance y permiso, y serializa decisiones por empresa.
Un integrante puede pertenecer a un solo grupo confirmado durante una fecha
dada. El cambio de vigencia opera por fechas civiles de la empresa y la
versión anterior termina al comenzar la siguiente. Una fecha de fin es
exclusiva. La fecha de inicio de una versión aprobada debe avanzar.

Se valida un grafo conectado con vínculos entre miembros distintos.
Propiedad, control y dependencia tienen dirección. Vinculación es simétrica.
Se impiden duplicados, ciclos dirigidos y participaciones de propiedad
acumuladas superiores a 100 % para una misma entidad en el grafo. Los
documentos KYB deben pertenecer a uno de los extremos. Las otras evidencias
usan el almacenamiento privado existente y la huella SHA-256 comprobada
en la descarga y la aprobación. La huella comprueba los bytes registrados.
El revisor conserva la responsabilidad de evaluar qué acreditan.

Persisten dos tablas nuevas con RLS/FORCE RLS. La administración es
institucional con todas las sucursales; se excluyen perfiles de cartera
asignada. El visor restringe y enmascara la exposición con los permisos
existentes. La auditoría registra alta de evidencias, descarga, propuesta
y decisión; la versión conserva actores, fechas y justificaciones.
Se preservan los contratos y las operaciones de préstamos, cuentas y
garantías. El par con Admin004 conserva el límite 217.

## Validación local reproducible

```bash
bash deployment/tests/economic-groups-local.test.sh
TMPDIR=/tmp bash deployment/tests/fresh-install.test.sh
TMPDIR=/tmp bash deployment/tests/migration-matrix.test.sh
BASELINE_COMPATIBILITY_SOURCES=216,217,218 bash deployment/tests/baseline-compatibility.test.sh
LOCAL_UI_DEVELOPMENT=1 LOCAL_UI_PLAYWRIGHT_CONFIG=playwright.economic-groups.config.ts \
  bash deployment/tests/onboarding-local-e2e.test.sh
```

El harness focal verifica upgrade y repetición desde 217, compara el prefijo
del ledger, comprueba los privilegios del runtime y restaura el artefacto
nuevo en una segunda base desechable. Admite la variable opcional
`ECONOMIC_GROUP_ADMIN_GRANTS_SQL` para ejecutar la política del puente del
checkout hermano y comprobar los permisos efectivos de tablas, columnas y
funciones. El flujo E2E usa dos credenciales sintéticas independientes y
datos locales. [Matriz de Reportes](../../../docs/REPORTS_R2_INSTITUTIONAL_MATRIX.md#r24a--exposición-de-grupos-económicos).


La matriz histórica y el baseline limpio convergieron a 218. Pasaron 75
rutas oficiales desde artefactos originales. Los casos 216, 217 y 218 se
repitieron tras declarar el verify en solo lectura, con negativos de
artefactos, downgrade y huellas. La reconstrucción cotejó 486 SQL históricos
hasta 217 byte a byte. El 218 usa su propio baseline y conserva el artefacto
original 217.
[Evidencia de compatibilidad](../../../deployment/reports/baseline-compatibility-evidence-v218.json).
