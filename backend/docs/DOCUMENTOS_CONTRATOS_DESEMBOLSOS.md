# Documentos, contratos y desembolsos

## Migración

Antes de iniciar esta versión:

```bash
cd "$(git rev-parse --show-toplevel)/database"

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_preflight_023_documents_contracts_disbursement.sql

/Library/PostgreSQL/15/bin/psql \
  "postgresql://algocredito:TU_CLAVE@localhost:5432/algocredito" \
  -v ON_ERROR_STOP=1 \
  -f algocredito_upgrade_023_documents_contracts_disbursement.sql
```

El reporte previo no modifica información. Debido a `FORCE RLS`, para revisar
una empresa concreta se puede agregar
`-v tenant_id=UUID_DE_LA_EMPRESA`.

## Archivos privados

Los binarios no se guardan en PostgreSQL. La base conserva metadatos, hash,
tenant, versión y clave interna. El contenido queda bajo `FILE_STORAGE_ROOT`
con permisos privados y nombres aleatorios.

Configuración mínima:

```env
FILE_STORAGE_ROOT=./var/private-files
MAX_UPLOAD_BYTES=10485760
MALWARE_SCANNER=disabled
MALWARE_SCAN_TIMEOUT_MS=30000
```

`MALWARE_SCANNER=disabled` solo se admite en desarrollo. En producción el
backend exige `MALWARE_SCANNER=clamdscan`; `clamdscan` debe estar instalado y
el directorio privado debe vivir en almacenamiento persistente respaldado.

Configuración Debian:

```env
CLAMAV_CONFIG_PATH=/etc/clamav/clamd.conf
CLAMAV_SOCKET=/ruta/real/detectada
CLAMAV_DATABASE_PATH=/var/lib/clamav
CLAMAV_MAX_SIGNATURE_AGE_HOURS=72
```

Si `CLAMAV_SOCKET` no se define, backend obtiene `LocalSocket` desde
`CLAMAV_CONFIG_PATH`. En instalación automatizada Ansible detecta y fija el
valor real. Nunca se usa una ruta de macOS.

La carga es fail-closed. Un archivo solo pasa a almacenamiento definitivo
después de confirmar `CLEAN`. Infección, daemon detenido, socket ausente,
permisos insuficientes, firmas ausentes o vencidas, timeout y fallos internos
eliminan el temporal y producen un error controlado en español. Los detalles
técnicos se escriben únicamente en logs con el `requestId`.

`GET /api/health/scanner` ejecuta una prueba limpia cacheada durante 15
segundos. La verificación Debian también ejecuta EICAR y exige su detección.

Formatos admitidos: PDF, JPEG y PNG. Se valida nombre, tamaño, extensión, MIME
y firma real del contenido. Todas las descargas vuelven a validar tenant,
permiso y cartera asignada; nunca se devuelve `storage_key`.

## Flujo del préstamo

```text
DRAFT
  -> PENDING_APPROVAL
  -> APPROVED_PENDING_DOCUMENTS
  -> READY_FOR_DISBURSEMENT
  -> DISBURSED
  -> PAID o DEFAULTED
```

También existen `REJECTED` y `CANCELED`.

- Aprobar no desembolsa.
- `READY_FOR_DISBURSEMENT` se calcula desde las políticas de empresa, el
  documento vigente y el contrato firmado de la revisión actual.
- El desembolso usa fecha operativa calculada por PostgreSQL con la zona
  horaria de la empresa.
- El cronograma se crea dentro de la misma transacción del desembolso.
- Una clave `Idempotency-Key` y bloqueos de PostgreSQL evitan desembolsos
  duplicados.
- Cambiar términos antes de desembolsar incrementa `terms_revision`,
  invalida aprobación cuando corresponde y marca el contrato actual como
  `SUPERSEDED`.
- Después del desembolso, la edición directa se rechaza. La reestructuración,
  refinanciamiento o adenda debe implementarse como un flujo posterior,
  conservando el contrato y cronograma originales.
- Los cargos monetarios nuevos se rechazan hasta que exista una política
  contable que defina su distribución; así no pueden quedar fuera del
  cronograma o del saldo.

## Contratos

Cada contrato conserva:

- plantilla y versión;
- revisión de términos;
- snapshot JSON inmutable;
- número y versión;
- fecha técnica UTC y fecha operativa;
- cronograma incluido;
- hash SHA-256 del PDF;
- firma registrada y copia firmada opcional.

El PDF histórico se reconstruye únicamente desde el snapshot y se compara con
su hash. Regenerar un contrato crea otra versión; no sobrescribe la anterior.

## API

```text
GET    /api/clients/:clientId
GET    /api/clients/:clientId/loans
GET    /api/clients/:clientId/documents
PUT    /api/clients/:clientId/documents/:side
GET    /api/client-documents/:documentId/content

PATCH  /api/loans/:loanId
POST   /api/loans/:loanId/review
POST   /api/loans/:loanId/disburse
GET    /api/loans/:loanId/audit

GET    /api/loans/:loanId/contracts
POST   /api/loans/:loanId/contracts
GET    /api/loan-contracts/:contractId
GET    /api/loan-contracts/:contractId/pdf
POST   /api/loan-contracts/:contractId/sign
PUT    /api/loan-contracts/:contractId/signed-copy
GET    /api/loan-contracts/:contractId/signed-copy
```

## Pruebas

```bash
npm run build
npm test
npm run test:postgres
```

`test:postgres` exige PostgreSQL iniciado y la migración 023 aplicada. Incluye
doble desembolso concurrente, idempotencia, transacción e intento de acceso
desde otro tenant.
