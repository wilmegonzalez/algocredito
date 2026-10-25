-- migration-window: maintenance
-- 175: corrige la evaluación por fila de las dos políticas nuevas de174.
-- Hallazgo del constructor canónico al ejecutar verify135.174 permanece inmutable.
-- Mismo aislamiento y datos; solo cambia la evaluación del contexto a InitPlan.
\set ON_ERROR_STOP on
BEGIN;
DO $upgrade$ BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version>=175) THEN RETURN;END IF;
ALTER POLICY tenant_isolation ON account_type_declarations
 USING(tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK(tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid));
ALTER POLICY tenant_isolation ON account_enablement_documents
 USING(tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK(tenant_id=(SELECT NULLIF(current_setting('app.tenant_id',true),'')::uuid));
INSERT INTO schema_migrations(version,name) VALUES(175,'account_declaration_rls_initplan') ON CONFLICT(version) DO NOTHING;
END $upgrade$;
COMMIT;
