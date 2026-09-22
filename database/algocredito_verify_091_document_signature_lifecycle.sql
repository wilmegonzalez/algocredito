-- verify-mode: read-only
--
-- Esta verificación no escribe. Se ejecuta automáticamente tras las
-- migraciones, sobre la base de producción, dentro de una transacción de solo
-- lectura: si algún día intentara escribir, PostgreSQL la detendría.
--
-- Comprobado ejecutándola con `default_transaction_read_only = on` contra una
-- base real, no deduciéndolo del texto.

-- Comprueba que el ciclo de vida de la firma quedó completo.
\set ON_ERROR_STOP on

SELECT CASE
         WHEN (
           SELECT count(*) FROM information_schema.columns
           WHERE table_name = 'loan_contracts'
             AND column_name IN ('signature_due_on', 'rejected_reason',
                                 'rejected_at', 'rejected_by')
         ) = 4 THEN 'OK: loan_contracts guarda plazo y evidencia de rechazo'
         ELSE 'FALTA: columnas de rechazo o plazo en loan_contracts'
       END AS contratos;

SELECT CASE
         WHEN (
           SELECT count(*) FROM information_schema.columns
           WHERE table_name = 'loan_supporting_documents'
             AND column_name IN ('signature_due_on', 'signature_rejected_reason',
                                 'signature_rejected_at', 'signature_rejected_by')
         ) = 4 THEN 'OK: loan_supporting_documents guarda plazo y evidencia'
         ELSE 'FALTA: columnas de rechazo o plazo en loan_supporting_documents'
       END AS respaldos;

-- RECHAZADO tiene que estar permitido, y el estado anterior seguir estándolo:
-- si el CHECK nuevo dejara fuera un valor existente, cualquier actualización
-- de una fila vieja fallaría.
SELECT CASE
         WHEN pg_get_constraintdef(oid) LIKE '%GENERATED%'
          AND pg_get_constraintdef(oid) LIKE '%SIGNED%'
          AND pg_get_constraintdef(oid) LIKE '%REJECTED%'
          AND pg_get_constraintdef(oid) LIKE '%SUPERSEDED%'
         THEN 'OK: los cuatro estados de contrato admitidos'
         ELSE 'FALLO: el estado del contrato perdió algún valor'
       END AS estados
  FROM pg_constraint
 WHERE conrelid = 'loan_contracts'::regclass
   AND conname = 'loan_contracts_status_091';

-- El CHECK anterior tiene que haber desaparecido. Si sobreviviera, seguiría
-- rechazando REJECTED y el endpoint fallaría en producción.
SELECT CASE
         WHEN NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = 'loan_contracts'::regclass
             AND conname = 'loan_contracts_status_check'
         ) THEN 'OK: la restricción de estado anterior fue reemplazada'
         ELSE 'FALLO: convive la restricción vieja y bloquea REJECTED'
       END AS reemplazo;

-- Un rechazo sin motivo, autor o fecha no es evidencia de nada.
SELECT CASE
         WHEN EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = 'loan_contracts'::regclass
             AND conname = 'loan_contracts_rejection_evidence_091'
         ) AND EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = 'loan_contracts'::regclass
             AND conname = 'loan_contracts_signature_exclusive_091'
         ) THEN 'OK: el rechazo exige evidencia y excluye la firma'
         ELSE 'FALLO: se puede rechazar sin motivo o firmar y rechazar a la vez'
       END AS evidencia;

-- Quien registra el rechazo tiene que ser de la misma empresa.
SELECT CASE
         WHEN EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conrelid = 'loan_contracts'::regclass
             AND conname = 'loan_contracts_rejected_by_091'
             AND contype = 'f'
         ) THEN 'OK: el autor del rechazo queda atado a su empresa'
         ELSE 'FALLO: falta la clave foránea compuesta del autor'
       END AS aislamiento;

SELECT CASE
         WHEN (SELECT max(version) FROM schema_migrations) >= 91
         THEN 'OK: esquema en la versión 91 o superior'
         ELSE 'FALLO: la migración 091 no quedó registrada'
       END AS version;
