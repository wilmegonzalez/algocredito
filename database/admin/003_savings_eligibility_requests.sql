-- Elegibilidad de ahorro: nuevos tipos de solicitud sobre el flujo existente
-- (quien solicita no aprueba ni ejecuta). Historial anterior inmutable.
\set ON_ERROR_STOP on
BEGIN;
ALTER TABLE platform_admin_requests DROP CONSTRAINT platform_admin_requests_request_type_check;
ALTER TABLE platform_admin_requests ADD CONSTRAINT platform_admin_requests_request_type_check
 CHECK(request_type IN ('USER_MFA_RESET','USER_ACCESS_UNLOCK','TENANT_SUSPEND','TENANT_REACTIVATE','TRIAL_EXTEND',
  'TRIAL_GRANT_14_DAYS','SAVINGS_ELIGIBILITY_GRANT','SAVINGS_ELIGIBILITY_SUSPEND','SAVINGS_ELIGIBILITY_REVOKE'));
INSERT INTO admin_schema_migrations(version,name) VALUES(3,'Savings eligibility requests');
COMMIT;
