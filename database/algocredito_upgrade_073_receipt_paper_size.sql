-- PrestaFlow 073: tamaño de papel del recibo, configurable por empresa.
--
-- El recibo pasa a tener una sola definición visual que alimenta la vista
-- previa, la impresión y el PDF. Lo único que cambia entre empresas es el
-- papel: A4 es el estándar en República Dominicana, pero una empresa que
-- opere con proveedores o auditores en Estados Unidos necesita Carta.
--
-- Migración puramente estructural: añade una columna con valor por defecto
-- 'A4', que es exactamente lo que el PDF ya producía (MediaBox 612x842).
-- Ninguna empresa existente cambia de comportamiento.
\set ON_ERROR_STOP on

BEGIN;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS receipt_paper_size varchar(10) NOT NULL DEFAULT 'A4';

ALTER TABLE organizations
  DROP CONSTRAINT IF EXISTS organizations_receipt_paper_size_valid_073;
ALTER TABLE organizations
  ADD CONSTRAINT organizations_receipt_paper_size_valid_073 CHECK (
    receipt_paper_size IN ('A4', 'LETTER')
  );

COMMENT ON COLUMN organizations.receipt_paper_size IS
  'Tamaño de papel del recibo de pago: A4 (210x297mm) o LETTER (216x279mm). '
  'Lo consumen por igual el HTML de impresión y el PDF descargable, que '
  'comparten la misma definición del documento.';

INSERT INTO schema_migrations (version, name)
VALUES (73, 'receipt_paper_size')
ON CONFLICT (version) DO NOTHING;

COMMIT;
