-- PrestaFlow 091: el ciclo de vida de una firma se completa.
--
-- Firmar ya era formal: `loan_contracts` guarda quién firmó, con qué método,
-- cuándo, quién lo registró, el hash del PDF que se firmó y la copia física
-- escaneada. Nunca se dibujó una firma sobre un PDF para darla por válida, y
-- eso no cambia aquí.
--
-- Lo que faltaba era el resto del recorrido. Un contrato solo podía quedarse
-- esperando o pasar a firmado. No había forma de decir «el cliente no quiso
-- firmar» ni de que un contrato dejara de estar vivo por haber pasado su
-- plazo. En la práctica eso significaba carpetas con contratos en espera desde
-- hacía meses que nadie podía cerrar, indistinguibles de los de ayer.
--
-- Se añaden dos cosas, y solo dos:
--
--   1. **Rechazo**, con motivo obligatorio, quién lo registró y cuándo. Es un
--      hecho: alguien decidió y quedó constancia.
--   2. **Fecha límite de firma**, opcional.
--
-- `EXPIRED` no se guarda a propósito. Un estado almacenado obligaría a un
-- proceso que recorra la tabla cambiando filas solo porque pasó la
-- medianoche, y eso es escritura automática sobre documentos que respaldan
-- dinero. Vencido se deriva de la fecha límite contra la fecha operativa de la
-- empresa: es exacto, no necesita proceso, no toca ninguna fila, y corregir un
-- plazo mal puesto es cambiar una fecha en vez de deshacer un barrido.
--
-- Nada de esto altera un contrato existente. Las columnas nacen en NULL y NULL
-- significa lo mismo que hoy: sin plazo, sin rechazo. Un contrato que nadie
-- toque conserva su estado exacto.
\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Contratos de préstamo
--
-- El plazo es `date` y no `timestamptz` porque quien lo fija piensa en días,
-- no en instantes, y compararlo contra la fecha operativa de la empresa —que
-- también es un día— evita que un contrato venza a distinta hora según la
-- zona horaria de quien mire.
-- ---------------------------------------------------------------------------
ALTER TABLE loan_contracts
  ADD COLUMN IF NOT EXISTS signature_due_on date;
ALTER TABLE loan_contracts
  ADD COLUMN IF NOT EXISTS rejected_reason varchar(1000);
ALTER TABLE loan_contracts
  ADD COLUMN IF NOT EXISTS rejected_at timestamptz;
ALTER TABLE loan_contracts
  ADD COLUMN IF NOT EXISTS rejected_by uuid;

COMMENT ON COLUMN loan_contracts.signature_due_on IS
  'Último día para firmar. NULL = sin plazo, que es como se comportaban todos '
  'los contratos antes de la 091. Vencido se deriva de aquí contra la fecha '
  'operativa de la empresa; no se guarda ningún estado VENCIDO.';
COMMENT ON COLUMN loan_contracts.rejected_reason IS
  'Por qué no se firmó. Obligatorio cuando el estado es RECHAZADO: un rechazo '
  'sin motivo no se puede auditar ni explicar al cliente meses después.';

-- Quien registra el rechazo tiene que pertenecer a la misma empresa. La FK es
-- compuesta por eso: sin el tenant, un INSERT directo podría atribuir el
-- rechazo a un usuario de otra empresa.
ALTER TABLE loan_contracts
  DROP CONSTRAINT IF EXISTS loan_contracts_rejected_by_091;
ALTER TABLE loan_contracts
  ADD CONSTRAINT loan_contracts_rejected_by_091
    FOREIGN KEY (tenant_id, rejected_by)
    REFERENCES memberships(tenant_id, user_id);

-- El CHECK de estado se reescribe entero porque no se puede ampliar en su
-- sitio. El conjunto anterior se conserva tal cual y solo se suma RECHAZADO,
-- así que ninguna fila existente puede quedar fuera.
ALTER TABLE loan_contracts
  DROP CONSTRAINT IF EXISTS loan_contracts_status_check;
ALTER TABLE loan_contracts
  DROP CONSTRAINT IF EXISTS loan_contracts_status_091;
ALTER TABLE loan_contracts
  ADD CONSTRAINT loan_contracts_status_091 CHECK (
    status IN ('GENERATED', 'SIGNED', 'REJECTED', 'SUPERSEDED')
  );

-- Un rechazo sin motivo, sin autor o sin fecha no es evidencia de nada.
ALTER TABLE loan_contracts
  DROP CONSTRAINT IF EXISTS loan_contracts_rejection_evidence_091;
ALTER TABLE loan_contracts
  ADD CONSTRAINT loan_contracts_rejection_evidence_091 CHECK (
    status <> 'REJECTED'
    OR (
      rejected_reason IS NOT NULL
      AND length(btrim(rejected_reason)) >= 3
      AND rejected_at IS NOT NULL
      AND rejected_by IS NOT NULL
    )
  );

-- Firmado y rechazado son excluyentes. Sin esto, un contrato podría arrastrar
-- la evidencia de un rechazo anterior y presentarse como firmado.
ALTER TABLE loan_contracts
  DROP CONSTRAINT IF EXISTS loan_contracts_signature_exclusive_091;
ALTER TABLE loan_contracts
  ADD CONSTRAINT loan_contracts_signature_exclusive_091 CHECK (
    signed_at IS NULL OR rejected_at IS NULL
  );

-- Los contratos en espera con plazo son los que hay que perseguir. El índice
-- parcial los aísla: la mayoría de las filas de esta tabla ya están firmadas o
-- reemplazadas y no interesan para esa pregunta.
CREATE INDEX IF NOT EXISTS idx_loan_contracts_signature_due_091
  ON loan_contracts (tenant_id, signature_due_on)
  WHERE status = 'GENERATED' AND signature_due_on IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Documentos de respaldo del préstamo
--
-- Mismo recorrido y mismas razones. Aquí el estado vive en
-- `signature_status`, con NOT_APPLICABLE para lo que no se firma nunca.
-- ---------------------------------------------------------------------------
ALTER TABLE loan_supporting_documents
  ADD COLUMN IF NOT EXISTS signature_due_on date;
ALTER TABLE loan_supporting_documents
  ADD COLUMN IF NOT EXISTS signature_rejected_reason varchar(1000);
ALTER TABLE loan_supporting_documents
  ADD COLUMN IF NOT EXISTS signature_rejected_at timestamptz;
ALTER TABLE loan_supporting_documents
  ADD COLUMN IF NOT EXISTS signature_rejected_by uuid;

COMMENT ON COLUMN loan_supporting_documents.signature_due_on IS
  'Último día para firmar. NULL = sin plazo. Vencido se deriva, no se guarda.';

ALTER TABLE loan_supporting_documents
  DROP CONSTRAINT IF EXISTS loan_supporting_documents_rejected_by_091;
ALTER TABLE loan_supporting_documents
  ADD CONSTRAINT loan_supporting_documents_rejected_by_091
    FOREIGN KEY (tenant_id, signature_rejected_by)
    REFERENCES memberships(tenant_id, user_id);

ALTER TABLE loan_supporting_documents
  DROP CONSTRAINT IF EXISTS loan_supporting_documents_signature_status_check;
ALTER TABLE loan_supporting_documents
  DROP CONSTRAINT IF EXISTS loan_supporting_documents_signature_status_091;
ALTER TABLE loan_supporting_documents
  ADD CONSTRAINT loan_supporting_documents_signature_status_091 CHECK (
    signature_status IN ('NOT_APPLICABLE', 'PENDING', 'SIGNED', 'REJECTED')
  );

ALTER TABLE loan_supporting_documents
  DROP CONSTRAINT IF EXISTS loan_supporting_documents_rejection_evidence_091;
ALTER TABLE loan_supporting_documents
  ADD CONSTRAINT loan_supporting_documents_rejection_evidence_091 CHECK (
    signature_status <> 'REJECTED'
    OR (
      signature_rejected_reason IS NOT NULL
      AND length(btrim(signature_rejected_reason)) >= 3
      AND signature_rejected_at IS NOT NULL
      AND signature_rejected_by IS NOT NULL
    )
  );

CREATE INDEX IF NOT EXISTS idx_loan_supporting_documents_due_091
  ON loan_supporting_documents (tenant_id, signature_due_on)
  WHERE signature_status = 'PENDING' AND signature_due_on IS NOT NULL;

INSERT INTO schema_migrations (version, name)
VALUES (91, 'document_signature_lifecycle')
ON CONFLICT (version) DO NOTHING;

COMMIT;
