-- Cloud onboarding UI progress only; no operational or financial settings.
\set ON_ERROR_STOP on
BEGIN;
ALTER TABLE organizations ADD COLUMN onboarding_state jsonb;
ALTER TABLE organizations ADD CONSTRAINT organizations_onboarding_state_154 CHECK (
 onboarding_state IS NULL OR (
  jsonb_typeof(onboarding_state) = 'object'
  AND onboarding_state ?& ARRAY['version','revision','step','reviewed','skipped','completedAt']
  AND onboarding_state->>'version' = '1'
  AND jsonb_typeof(onboarding_state->'revision') = 'number'
  AND onboarding_state->>'revision' ~ '^[0-9]+$'
  AND onboarding_state->>'step' IN ('WELCOME','COMPANY','BRANCHES','TEAM','SETTINGS','SUMMARY')
  AND jsonb_typeof(onboarding_state->'reviewed') = 'array'
  AND jsonb_typeof(onboarding_state->'skipped') = 'array'
  AND (onboarding_state->'completedAt' = 'null'::jsonb OR jsonb_typeof(onboarding_state->'completedAt') = 'string')
  AND length(onboarding_state::text) <= 4096
 )
);
COMMENT ON COLUMN organizations.onboarding_state IS
 'Versioned Cloud onboarding UI progress. NULL preserves legacy organizations without auto-prompting. Never grants entitlements or certifies operational readiness.';
INSERT INTO schema_migrations(version,name) VALUES(154,'cloud_onboarding') ON CONFLICT(version) DO NOTHING;
COMMIT;
