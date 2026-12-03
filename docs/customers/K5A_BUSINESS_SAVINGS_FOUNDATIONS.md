# K5-A · Fundamentos de ahorro empresarial

La migración 210 incorpora tres tablas preparatorias. La política `K5-BUSINESS-SAVINGS` utiliza las versiones y la aprobación independiente de Cumplimiento. Sin una versión aprobada, vigente y habilitada, el expediente se puede consultar y se bloquean nuevos borradores, firmas y aprobaciones. La política define las categorías documentales y el tratamiento de cobertura parcial de screening. Ninguna política se activa con la migración.

| Capacidad | Implementación |
| --- | --- |
| Productos | Elegibilidad versionada por versión de producto, con motivo. El valor inicial es «Personas naturales». La configuración empresarial prepara el producto para una futura habilitación. |
| Expediente | Comprueba la elegibilidad institucional y del producto, la empresa, la documentación, el KYB, los beneficiarios finales, la evaluación de riesgos, el screening y la representación. Señala cuando se requiere afiliación empresarial. |
| Contratos | Versiones de preparación ligadas a la empresa, la versión del producto y la evidencia documental. Las firmas quedan en la versión en la que se capturaron. |
| Firmantes | Derivan su alcance de poderes vigentes. El expediente conserva actos, moneda, límite cuando se especifica y fechas. La validación contrasta los límites de K4 aplicables. |
| Mandatos | El borrador exige un préstamo elegible de la misma empresa y moneda, límite y vencimiento. La validación exige evidencia y facultades suficientes. Una firma individual con poder suficiente o el número exigido de personas distintas con poderes mancomunados completa el requisito de firmas. Una revocación puede dejar suspendido un instrumento previamente revisado. |

En WebApp, **Ahorros → Preparación empresarial** configura productos, **Cliente 360° → Cuentas** muestra requisitos y gestiona los instrumentos, y **Cumplimiento → Políticas** prepara la política institucional. La evidencia se selecciona del expediente societario.

## Permisos y contratos

- `GET /api/accounts/business-savings/products` requiere `accounts.view`. `PUT /api/accounts/business-savings/products/:id` exige además `accounts.products.manage`.
- `GET /api/clients/:id/business-savings` exige `accounts.view`, `clients.view` y `clients.compliance.view`. Las escrituras cuelgan de `instruments`, `instruments/:instrumentId/signatures` e `instruments/:instrumentId/review`.
- Preparar y capturar firmas requiere además `accounts.open` y `clients.company.manage`. La elección de préstamo exige `loans.view` y el alcance del préstamo. Revisar y revocar requieren `accounts.approve` y `clients.company.review`. El preparador y quien capturó evidencia de firma quedan excluidos de la revisión.
- Se usan RLS forzada, permisos efectivos, ámbito de cliente, auditoría transaccional y controles de revisión y unicidad en PostgreSQL. Las evidencias siguen sujetas a su contrato documental. El puente de Admin carece de permisos sobre las tres tablas, incluso por columna.

## Validación local

- PostgreSQL focal verifica política inactiva, permisos de producto, firmas mancomunadas, duplicados, SoD, revocación, poderes vencidos, límite exacto, mandato preparatorio, revisiones concurrentes, tenant cruzado y bloqueos de ahorro y afiliación. Pasaron 7/7 pruebas. Regresiones de cuentas, cierres, transferencias y débitos automáticos pasaron 86/86. Cumplimiento C1 y KYB K3 pasaron 17/17 sobre v210.
- Se reconstruyó el baseline v210 desde el historial canónico. Pasaron preflight, instalación limpia, actualización 209→210, reaplicación 210→210, casos negativos de compatibilidad y restauración con rol runtime restringido. El catálogo conserva las rutas históricas y la [evidencia focal de v210](../../deployment/reports/baseline-compatibility-evidence-v210.json) identifica las dos rutas reejecutadas.
- El ensayo de restauración detectó que el verificador candidato esperaba el nombre de una migración y la instalación limpia registra `baseline_v210`. El verificador v210 acepta ahora ambos sellos exactos y el ensayo pasó. Se conservó el artefacto v209 con SHA-256 `8885ad226101a34e4f728c7f3391ac4b0e5bb5e20af11e0681cebdf91ffe2e82`.
- Backend: typecheck y suite unitaria, 1229 aprobadas y 270 omitidas por su configuración. Un timeout sintético de AlgoBack falló bajo ejecución paralela y pasó al repetir la suite sin esa carga. Frontend: `npm run verify` y 2035 unitarias aprobadas.
- En Chromium pasaron escritorio, tableta y móvil (3/3), y en WebKit pasó móvil (1/1). Con API y PostgreSQL locales, los escenarios comprobaron la política inicial desactivada, elegibilidad de producto y creación del borrador, sin crear ninguna cuenta. El fixture de navegador incorpora una política sintética ya revisada para probar la preparación.
- Admin004 pasó 41/41 comprobaciones locales PostgreSQL/HTTP/CLI, preflight 5/5 y la prueba unitaria del contrato 184–210. Rechazó el esquema 211 y un permiso de lectura accidental de una columna K5. Pasó la restauración del par de bases.

## Límite de K5-A y trabajo K5-B

Las guardas existentes de cuentas y afiliaciones empresariales siguen vigentes. El registro de preparación no crea cuentas, autorizaciones de débito ejecutables ni asientos. Mobile conserva los flujos de consulta vigentes.

K5-B requiere autorización explícita para enlazar la revisión a la apertura canónica y aplicar los poderes a cada operación, con revalidación en la transacción de ejecución ante revocaciones concurrentes. Quedan por aprobar las políticas institucionales y requisitos documentales, el tratamiento de afiliaciones empresariales, la aceptación jurídica de firmas y evidencias y las condiciones de cada canal. La habilitación financiera tendrá su propia migración y recertificación.
