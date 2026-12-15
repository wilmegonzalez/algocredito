-- migration-window: maintenance
\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT FROM public.schema_migrations WHERE version=237) AS apply_237 \gset
\if :apply_237
DO $$ BEGIN
  IF (SELECT max(version) FROM public.schema_migrations) IS DISTINCT FROM 236 THEN
    RAISE EXCEPTION 'MIGRATION_237_REQUIRES_236';
  END IF;
END $$;

ALTER TABLE public.memberships
  ADD COLUMN IF NOT EXISTS owner_managed_schedule boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS assigned_portfolio_scope boolean NOT NULL DEFAULT false;
ALTER TABLE public.loan_approval_decisions
  ADD COLUMN IF NOT EXISTS approver_is_tenant_owner boolean NOT NULL DEFAULT false;

-- Copy restrictions, and the authority recorded when each approval was made.
-- Future role mutations never write these operational policies.
DO $migration$
DECLARE company record;
BEGIN
  FOR company IN SELECT id FROM public.organizations LOOP
    PERFORM set_config('app.tenant_id',company.id::text,true);
    UPDATE public.memberships m
      SET owner_managed_schedule = r.code='ADMIN',
          assigned_portfolio_scope = m.role='COLLECTOR' OR r.code='COLLECTOR',
          bypass_schedule_restrictions = m.bypass_schedule_restrictions AND r.code='ADMIN'
      FROM public.roles r WHERE (r.tenant_id,r.id)=(m.tenant_id,m.role_id)
        AND m.tenant_id=company.id
        AND (r.code IN ('ADMIN','COLLECTOR') OR m.role='COLLECTOR' OR m.bypass_schedule_restrictions);
    UPDATE public.loan_approval_decisions d SET approver_is_tenant_owner=true
      WHERE d.tenant_id=company.id AND d.approver_role_code='OWNER';
  END LOOP;
  PERFORM set_config('app.tenant_id','',true);
END
$migration$;

ALTER TABLE public.memberships DROP CONSTRAINT memberships_bypass_admin_only;
-- Preserve this historical verifier's constraint identifier.
ALTER TABLE public.memberships ADD CONSTRAINT memberships_bypass_admin_only
  CHECK (NOT bypass_schedule_restrictions OR owner_managed_schedule);

CREATE OR REPLACE FUNCTION public.membership_is_owner_237(company uuid, membership uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS (
    SELECT FROM public.membership_roles a JOIN public.roles r ON (r.tenant_id,r.id)=(a.tenant_id,a.role_id)
    WHERE a.tenant_id=company AND a.membership_id=membership AND r.is_owner
  );
$$;

-- Replace only the authorization predicates in the deployed function bodies.
CREATE OR REPLACE FUNCTION public.account_declaration_owner_174(p_tenant uuid, p_actor uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
 SELECT EXISTS(SELECT 1 FROM memberships m
 JOIN users u ON u.id=m.user_id WHERE m.tenant_id=p_tenant AND m.user_id=p_actor AND m.is_active AND u.is_active AND public.membership_is_owner_237(m.tenant_id,m.id))
$$;

CREATE OR REPLACE FUNCTION public.collateral_review_guard_219() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  actor uuid;
  permission_key text;
  last_version integer;
  today date;
  is_method boolean := TG_TABLE_NAME='collateral_valuation_methods';
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'COLLATERAL_219_IMMUTABLE'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('collateral-valuation:'||NEW.tenant_id,0));
  IF TG_OP='INSERT' THEN
    actor := NEW.prepared_by;
    permission_key := 'guarantees.create';
    NEW.prepared_at := statement_timestamp();
    IF is_method THEN
      SELECT coalesce(max(version),0) INTO last_version FROM public.collateral_valuation_methods WHERE tenant_id=NEW.tenant_id;
    ELSE
      SELECT coalesce(max(version),0) INTO last_version FROM public.collateral_valuations
        WHERE tenant_id=NEW.tenant_id AND collateral_id=NEW.collateral_id;
    END IF;
    IF NEW.status<>'PROPOSED' OR NEW.version<>last_version+1 THEN
      RAISE EXCEPTION 'COLLATERAL_219_VERSION';
    END IF;
  ELSE
    actor := NEW.decided_by;
    permission_key := 'guarantees.validate';
    IF OLD.status<>'PROPOSED' OR NEW.status NOT IN ('APPROVED','REJECTED')
      OR (to_jsonb(NEW)-ARRAY['status','decided_by','decision_reason','decided_at'])
        IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','decided_by','decision_reason','decided_at'])
    THEN RAISE EXCEPTION 'COLLATERAL_219_IMMUTABLE'; END IF;
    IF actor=OLD.prepared_by THEN RAISE EXCEPTION 'COLLATERAL_219_FORBIDDEN'; END IF;
    NEW.decided_at := statement_timestamp();
  END IF;

  IF actor IS NULL OR actor IS DISTINCT FROM nullif(current_setting('app.collateral_actor',true),'')::uuid
    OR NOT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
      CROSS JOIN LATERAL (SELECT public.membership_effective_permissions_058(m.tenant_id,m.id) AS keys) p
      WHERE m.tenant_id=NEW.tenant_id AND m.user_id=actor AND m.is_active AND u.is_active
        AND NOT m.assigned_portfolio_scope AND NOT p.keys @> ARRAY['portfolio.assigned']
        AND ('*'=ANY(p.keys) OR p.keys @> ARRAY['branches.view-all','loans.view','clients.view','guarantees.view',permission_key])
    ) THEN RAISE EXCEPTION 'COLLATERAL_219_FORBIDDEN'; END IF;
  IF is_method OR NEW.status='REJECTED' THEN RETURN NEW; END IF;

  SELECT (statement_timestamp() AT TIME ZONE timezone)::date INTO today FROM public.organizations WHERE id=NEW.tenant_id;
  IF NEW.appraised_on>today OR NEW.valid_until<=today THEN RAISE EXCEPTION 'COLLATERAL_219_DATES'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.collateral_assets a JOIN public.clients c ON (c.tenant_id,c.id)=(a.tenant_id,a.client_id)
      WHERE (a.tenant_id,a.id)=(NEW.tenant_id,NEW.collateral_id) AND a.is_active AND NOT c.is_archived AND NOT c.is_anonymized)
    OR NOT EXISTS (
      SELECT 1 FROM public.guarantee_documents d JOIN public.stored_files f ON (f.tenant_id,f.id)=(d.tenant_id,d.file_id)
      WHERE (d.tenant_id,d.id,d.collateral_id)=(NEW.tenant_id,NEW.evidence_id,NEW.collateral_id)
        AND d.is_active AND f.sha256=NEW.evidence_sha256 AND f.malware_scan_status IN ('CLEAN','SKIPPED_DEVELOPMENT')
    )
  THEN RAISE EXCEPTION 'COLLATERAL_219_EVIDENCE'; END IF;
  IF NEW.method_id IS DISTINCT FROM (SELECT id FROM public.collateral_valuation_methods
      WHERE tenant_id=NEW.tenant_id AND status='APPROVED' ORDER BY version DESC LIMIT 1)
  THEN RAISE EXCEPTION 'COLLATERAL_219_METHOD'; END IF;
  IF (NEW.kind='INITIAL') IS DISTINCT FROM (NOT EXISTS (
    SELECT 1 FROM public.collateral_valuations v WHERE (v.tenant_id,v.collateral_id)=(NEW.tenant_id,NEW.collateral_id)
      AND v.status='APPROVED' AND v.id<>NEW.id))
  THEN RAISE EXCEPTION 'COLLATERAL_219_KIND'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.collateral_valuations v WHERE (v.tenant_id,v.collateral_id)=(NEW.tenant_id,NEW.collateral_id)
      AND v.status='APPROVED' AND v.id<>NEW.id AND v.appraised_on>NEW.appraised_on
  ) THEN RAISE EXCEPTION 'COLLATERAL_219_DATES'; END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(NEW.liens) AS l(reference text,priority integer,amount numeric,currency text)
    WHERE length(btrim(coalesce(l.reference,''))) NOT BETWEEN 3 AND 160 OR l.priority IS NULL OR l.priority<=0
      OR l.currency IS DISTINCT FROM NEW.currency OR l.amount IS NULL OR l.amount<=0
      OR l.amount>999999999999.99 OR scale(l.amount)>2
  ) OR (SELECT count(DISTINCT lower(btrim(l->>'reference'))) FROM jsonb_array_elements(NEW.liens) l)<>jsonb_array_length(NEW.liens)
  THEN RAISE EXCEPTION 'COLLATERAL_219_LIEN'; END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(NEW.allocations) AS a("linkId" uuid,percent numeric)
    LEFT JOIN public.loan_collateral g ON (g.tenant_id,g.id,g.collateral_id)=(NEW.tenant_id,a."linkId",NEW.collateral_id) AND g.is_active
    LEFT JOIN public.loans l ON (l.tenant_id,l.id)=(g.tenant_id,g.loan_id)
    WHERE l.id IS NULL OR l.currency IS DISTINCT FROM NEW.currency OR a.percent IS NULL
      OR a.percent<=0 OR a.percent>100 OR scale(a.percent)>6
  ) OR (SELECT count(DISTINCT (a->>'linkId')::uuid) FROM jsonb_array_elements(NEW.allocations) a)<>jsonb_array_length(NEW.allocations)
    OR coalesce((SELECT sum(a.percent) FROM jsonb_to_recordset(NEW.allocations) AS a(percent numeric)),0)>100
  THEN RAISE EXCEPTION 'COLLATERAL_219_ALLOCATION'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.compliance_aml_actor_200(p_tenant uuid, p_actor uuid, p_permission text DEFAULT 'compliance.view'::text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
 SELECT public.compliance_confidential_actor_197(p_tenant,p_actor) AND EXISTS (
  SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id AND u.is_active

  CROSS JOIN LATERAL (SELECT public.membership_effective_permissions_058(m.tenant_id,m.id) AS keys) p
  WHERE (m.tenant_id,m.user_id)=(p_tenant,p_actor) AND m.is_active
    AND (public.membership_is_owner_237(m.tenant_id,m.id) OR p.keys && ARRAY['*','branches.view-all'])
    AND NOT ('portfolio.assigned'=ANY(p.keys)) AND NOT m.assigned_portfolio_scope
    AND p.keys && ARRAY['*',p_permission] AND p.keys && ARRAY['*','compliance.view']
 );
$$;

CREATE OR REPLACE FUNCTION public.compliance_investigation_actor_202(company uuid, actor uuid, permission text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
 SELECT current_setting('app.branch_scope_enabled',true)='true' AND current_setting('app.branch_all',true)='true'
   AND public.compliance_aml_actor_200(company,actor) AND EXISTS (
   SELECT 1 FROM public.memberships m
   WHERE (m.tenant_id,m.user_id)=(company,actor) AND m.is_active AND NOT public.membership_is_owner_237(m.tenant_id,m.id)
     AND permission=ANY(public.membership_effective_permissions_058(m.tenant_id,m.id))
 );
$$;

CREATE OR REPLACE FUNCTION public.compliance_program_allowed_204(company uuid, actor uuid, permission text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
 SELECT current_setting('app.branch_all',true)='true' AND current_setting('app.branch_scope_enabled',true)='true'
 AND EXISTS (
  SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id AND u.is_active

   CROSS JOIN LATERAL (SELECT public.membership_effective_permissions_058(m.tenant_id,m.id) AS keys) p
   WHERE (m.tenant_id,m.user_id)=(company,actor) AND m.is_active AND NOT m.assigned_portfolio_scope
     AND p.keys && ARRAY['*','branches.view-all'] AND NOT ('portfolio.assigned'=ANY(p.keys))
     AND p.keys && ARRAY['*','compliance.view']
     AND (permission='compliance.view' OR permission=ANY(p.keys))
 );
$$;

CREATE OR REPLACE FUNCTION public.compliance_screening_actor_199() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE target uuid;
DECLARE required_permission text;
DECLARE prior public.compliance_screening_checks%ROWTYPE;
DECLARE observation public.compliance_screening_pep%ROWTYPE;
DECLARE related_person uuid;
DECLARE related_entity uuid;
BEGIN
  PERFORM public.compliance_assert_actor_197(NEW.actor_id);
  IF TG_TABLE_NAME='compliance_screening_pep_reviews' THEN
    SELECT * INTO observation FROM public.compliance_screening_pep WHERE (tenant_id,id)=(NEW.tenant_id,NEW.observation_id);
    IF NOT FOUND OR observation.observation NOT IN ('PEP','PEP_RELATED') THEN RAISE EXCEPTION 'COMPLIANCE_SCREENING_NOT_FOUND'; END IF;
    IF observation.actor_id=NEW.actor_id THEN RAISE EXCEPTION 'COMPLIANCE_SCREENING_SELF_REVIEW'; END IF;
    IF NEW.policy_version_id IS DISTINCT FROM public.compliance_screening_pep_policy_199(NEW.tenant_id,NEW.actor_id)
       OR NOT public.user_conflict_declaration_current_161(NEW.tenant_id,NEW.actor_id)
    THEN RAISE EXCEPTION 'COMPLIANCE_SCREENING_POLICY_REQUIRED'; END IF;
    target := observation.client_id;
    required_permission := 'compliance.pep.approve';
  ELSIF TG_TABLE_NAME='compliance_screening_reviews' THEN
    SELECT * INTO prior FROM public.compliance_screening_checks WHERE (tenant_id,id)=(NEW.tenant_id,NEW.check_id);
    IF NOT FOUND OR jsonb_array_length(prior.candidates)<=NEW.candidate_index THEN RAISE EXCEPTION 'COMPLIANCE_SCREENING_NOT_FOUND'; END IF;
    IF prior.actor_id=NEW.actor_id THEN RAISE EXCEPTION 'COMPLIANCE_SCREENING_SELF_REVIEW'; END IF;
    IF NOT public.user_conflict_declaration_current_161(NEW.tenant_id,NEW.actor_id) THEN RAISE EXCEPTION 'COMPLIANCE_RISK_ACTOR_FORBIDDEN'; END IF;
    target := prior.client_id;
    required_permission := 'compliance.screening.review';
  ELSE
    target := NEW.client_id;
    related_person := NEW.related_person_id;
    -- Cada lectura de NEW en su propia sentencia: la de PEP no tiene entidad relacionada.
    IF TG_TABLE_NAME='compliance_screening_checks' THEN related_entity := NEW.related_entity_id; END IF;
    IF related_person IS NOT NULL OR related_entity IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE (c.tenant_id,c.id)=(NEW.tenant_id,target) AND c.party_type='COMPANY')
         OR NOT EXISTS (SELECT 1 FROM public.client_company_relationships r
              WHERE r.tenant_id=NEW.tenant_id AND r.company_client_id=target AND r.status='ACTIVE'
                AND ((related_person IS NOT NULL AND r.counterpart_person_id=related_person)
                  OR (related_entity IS NOT NULL AND (r.counterpart_entity_id=related_entity OR r.holder_entity_id=related_entity)))) THEN
        RAISE EXCEPTION 'COMPLIANCE_SCREENING_SUBJECT_INVALID';
      END IF;
    END IF;
    IF TG_TABLE_NAME='compliance_screening_pep' THEN
      required_permission := 'compliance.pep.manage';
      IF NEW.document_id IS NOT NULL AND (
        NOT public.compliance_risk_permission_198(NEW.tenant_id,NEW.actor_id,'clients.documents.view') OR
        NOT EXISTS (SELECT 1 FROM public.client_identity_documents WHERE (tenant_id,client_id,id)=(NEW.tenant_id,target,NEW.document_id) AND is_active)
      ) THEN RAISE EXCEPTION 'COMPLIANCE_RISK_EVIDENCE_INVALID'; END IF;
    ELSE
      IF NEW.policy_version_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.compliance_policy_versions v
          JOIN public.compliance_policies p ON (p.tenant_id,p.id)=(v.tenant_id,v.policy_id)
          JOIN public.organizations o ON o.id=v.tenant_id AND o.is_active
        WHERE (v.tenant_id,v.id,v.prepared_by)=(NEW.tenant_id,NEW.policy_version_id,NEW.actor_id)
          AND p.code='C3-SCREENING-SCHEDULE' AND p.category='SANCTIONS' AND v.status='APPROVED'
          AND v.effective_from <= (statement_timestamp() AT TIME ZONE o.timezone)::date
          AND (v.review_due_on IS NULL OR v.review_due_on >= (statement_timestamp() AT TIME ZONE o.timezone)::date)
          AND public.compliance_screening_policy_object_199(v.content)->>'schema'='screening-schedule-v1'
          AND jsonb_typeof(public.compliance_screening_policy_object_199(v.content)->'clientIds')='array'
          AND public.compliance_screening_policy_object_199(v.content)->'clientIds' ? NEW.client_id::text
          AND EXISTS(SELECT 1 FROM public.compliance_evidence e
            WHERE e.tenant_id=v.tenant_id AND e.target_type='POLICY_VERSION' AND e.target_id=v.id)
        FOR SHARE OF v
      ) THEN RAISE EXCEPTION 'COMPLIANCE_SCREENING_POLICY_REQUIRED'; END IF;
      required_permission := 'compliance.screening.run';
    END IF;
  END IF;
  IF NOT public.compliance_risk_permission_198(NEW.tenant_id,NEW.actor_id,required_permission)
     OR NOT public.compliance_risk_permission_198(NEW.tenant_id,NEW.actor_id,'clients.compliance.view')
     OR NOT public.compliance_risk_permission_198(NEW.tenant_id,NEW.actor_id,'compliance.screening.view')
     OR NOT EXISTS (
       SELECT 1 FROM public.clients c JOIN public.memberships m ON m.tenant_id=c.tenant_id AND m.user_id=NEW.actor_id

       WHERE (c.tenant_id,c.id)=(NEW.tenant_id,target) AND NOT c.is_archived AND NOT c.is_anonymized
       AND (public.membership_is_owner_237(m.tenant_id,m.id) OR public.compliance_risk_permission_198(NEW.tenant_id,NEW.actor_id,'branches.view-all')
         OR EXISTS (SELECT 1 FROM public.user_branch_assignments ba WHERE (ba.tenant_id,ba.user_id,ba.branch_id)
           =(c.tenant_id,NEW.actor_id,coalesce(c.servicing_branch_id,c.origin_branch_id)) AND ba.revoked_at IS NULL))
       AND ((NOT m.assigned_portfolio_scope AND NOT ('portfolio.assigned'=ANY(public.membership_effective_permissions_058(m.tenant_id,m.id))))
         OR c.assigned_to=NEW.actor_id OR EXISTS (
           SELECT 1 FROM public.loans l WHERE (l.tenant_id,l.client_id,l.assigned_to)=(c.tenant_id,c.id,NEW.actor_id)))
     )
     OR public.user_client_conflicted_161(NEW.tenant_id,NEW.actor_id,target)
  THEN RAISE EXCEPTION 'COMPLIANCE_RISK_ACTOR_FORBIDDEN'; END IF;
  NEW.created_at := statement_timestamp();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.economic_group_actor_218(p_tenant uuid, p_actor uuid, p_permission text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
  SELECT p_actor IS NOT NULL
     AND p_actor=nullif(current_setting('app.economic_group_actor',true),'')::uuid
     AND current_setting('app.branch_all',true)='true'
     AND EXISTS (
       SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
       CROSS JOIN LATERAL (SELECT public.membership_effective_permissions_058(m.tenant_id,m.id) AS keys) p
       WHERE m.tenant_id=p_tenant AND m.user_id=p_actor AND m.is_active AND u.is_active
         AND NOT m.assigned_portfolio_scope AND NOT p.keys @> ARRAY['portfolio.assigned']
         AND ('*'=ANY(p.keys) OR p.keys @> ARRAY['branches.view-all','clients.view','clients.compliance.view',p_permission])
     )
$$;

CREATE OR REPLACE FUNCTION public.report_governance_guard_230() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $_$
DECLARE actor uuid; required text; today date; start_on date; end_on date; metric text; formula text;
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_IMMUTABLE'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'PROPOSED' THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_PROPOSAL_REQUIRED'; END IF;
    NEW.prepared_at:=clock_timestamp();
    actor:=NEW.prepared_by;
    required:=CASE WHEN NEW.kind='MAP' THEN 'accounting.mappings.manage' ELSE 'collection-goals.manage' END;
  ELSE
    IF OLD.status<>'PROPOSED' OR NEW.status NOT IN ('APPROVED','REJECTED') OR NEW.decided_by=OLD.prepared_by
      OR (to_jsonb(NEW)-ARRAY['status','decided_by','decided_at','decision_reason'])
        IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','decided_by','decided_at','decision_reason']) THEN
      RAISE EXCEPTION 'REPORT_GOVERNANCE_INDEPENDENT_DECISION';
    END IF;
    NEW.decided_at:=clock_timestamp();
    actor:=NEW.decided_by;
    required:='accounting.period.manage';
  END IF;
  IF actor IS NULL OR actor IS DISTINCT FROM nullif(current_setting('app.report_governance_actor',true),'')::uuid
    OR NOT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id

      JOIN public.organizations o ON o.id=m.tenant_id
      CROSS JOIN LATERAL (SELECT public.membership_effective_permissions_058(m.tenant_id,m.id) AS permissions) p
      WHERE (m.tenant_id,m.user_id)=(NEW.tenant_id,actor) AND m.is_active AND u.is_active AND o.is_active
        AND NOT u.must_change_password AND NOT m.assigned_portfolio_scope AND NOT ('portfolio.assigned'=ANY(p.permissions))
        AND (public.membership_is_owner_237(m.tenant_id,m.id) OR p.permissions @> ARRAY[required,'branches.view-all',
          CASE WHEN NEW.kind='MAP' THEN 'accounting.view' ELSE 'branches.reports.view' END]::text[])
    ) THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_FORBIDDEN'; END IF;
  IF NEW.status='REJECTED' THEN RETURN NEW; END IF;
  IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_ISOLATION'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('report-governance:'||NEW.tenant_id::text,0));
  SELECT (clock_timestamp() AT TIME ZONE o.timezone)::date INTO today FROM public.organizations o WHERE o.id=NEW.tenant_id;
  IF NEW.kind='MAP' THEN
    IF NEW.effective_on<=today OR EXISTS (SELECT 1 FROM public.report_governance_230 v WHERE v.tenant_id=NEW.tenant_id
        AND v.kind='MAP' AND v.status='APPROVED' AND v.effective_on>=NEW.effective_on) THEN
      RAISE EXCEPTION 'REPORT_GOVERNANCE_MAP_DATE';
    END IF;
    IF NEW.payload->>'baseVersion' IS DISTINCT FROM (SELECT v.id::text FROM public.report_governance_230 v
      WHERE v.tenant_id=NEW.tenant_id AND v.kind='MAP' AND v.status='APPROVED' ORDER BY v.effective_on DESC LIMIT 1)
      THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_MAP_STALE'; END IF;
    IF jsonb_typeof(NEW.payload->'entries') IS DISTINCT FROM 'array'
      OR jsonb_array_length(NEW.payload->'entries') NOT BETWEEN 1 AND 5000 THEN
      RAISE EXCEPTION 'REPORT_GOVERNANCE_MAPPING_INVALID';
    END IF;
    IF EXISTS (
      SELECT 1 FROM jsonb_to_recordset(NEW.payload->'entries') x("accountId" uuid,"lineId" uuid)
      LEFT JOIN public.accounting_chart_of_accounts a ON (a.tenant_id,a.id)=(NEW.tenant_id,x."accountId")
      LEFT JOIN public.accounting_report_lines l ON (l.tenant_id,l.id)=(NEW.tenant_id,x."lineId")
      WHERE a.id IS NULL OR l.id IS NULL OR NOT l.is_active OR a.account_type<>l.section
        OR l.statement<>CASE WHEN a.account_type IN ('INCOME','EXPENSE') THEN 'INCOME_STATEMENT' ELSE 'BALANCE_SHEET' END
    ) OR EXISTS (
      SELECT 1 FROM jsonb_to_recordset(NEW.payload->'entries') x("accountId" uuid,"lineId" uuid)
      GROUP BY x."accountId" HAVING count(*)>1
    ) OR EXISTS (
      SELECT 1 FROM public.accounting_chart_of_accounts a
      LEFT JOIN jsonb_to_recordset(NEW.payload->'entries') x("accountId" uuid,"lineId" uuid) ON x."accountId"=a.id
      WHERE a.tenant_id=NEW.tenant_id AND a.allows_posting AND x."accountId" IS NULL
    ) THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_MAPPING_INVALID'; END IF;
  ELSE
    start_on:=(NEW.payload->>'from')::date;
    end_on:=(NEW.payload->>'to')::date;
    metric:=NEW.payload->>'metric'; formula:=NEW.payload->>'formula';
    IF start_on IS NULL OR end_on IS NULL OR NOT isfinite(start_on) OR NOT isfinite(end_on) OR end_on<start_on
      OR NEW.effective_on NOT BETWEEN start_on AND end_on OR end_on-start_on>366
      OR coalesce(metric,'') NOT IN ('PLACEMENT','RECOVERY','SAVINGS','PORTFOLIO_GROWTH','CLIENTS','PROFITABILITY','DELINQUENCY','EFFICIENCY')
      OR coalesce(NEW.payload->>'direction','') NOT IN ('UP','DOWN')
      OR coalesce(NEW.payload->>'target','') !~ '^[0-9]{1,15}(\.[0-9]{1,4})?$'
      OR coalesce(NEW.payload->>'weight','') !~ '^[0-9]{1,3}(\.[0-9]{1,2})?$'
      OR (NEW.payload->>'weight')::numeric NOT BETWEEN 0.01 AND 100
      OR (CASE WHEN metric='CLIENTS' THEN NEW.payload->>'currency' IS DISTINCT FROM '' ELSE coalesce(NEW.payload->>'currency','') !~ '^[A-Z]{3}$' END)
      OR NOT EXISTS (SELECT 1 FROM public.branches b WHERE (b.tenant_id,b.id)=(NEW.tenant_id,NEW.branch_id) AND b.status='ACTIVE')
      OR NOT EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
        WHERE (m.tenant_id,m.user_id)=(NEW.tenant_id,(NEW.payload->>'responsible')::uuid)
          AND m.is_active AND u.is_active AND (public.membership_is_owner_237(m.tenant_id,m.id) OR
            'branches.view-all'=ANY(public.membership_effective_permissions_058(m.tenant_id,m.id)) OR EXISTS (
              SELECT 1 FROM public.user_branch_assignments a WHERE
                (a.tenant_id,a.user_id,a.branch_id)=(m.tenant_id,m.user_id,NEW.branch_id) AND a.revoked_at IS NULL)))
      OR NOT coalesce(CASE metric
        WHEN 'PLACEMENT' THEN formula='EXTERNAL_NET'
        WHEN 'RECOVERY' THEN formula IN ('PRINCIPAL','TOTAL')
        WHEN 'SAVINGS' THEN formula='NET_LEDGER'
        WHEN 'PORTFOLIO_GROWTH' THEN formula IN ('CHANGE','GROWTH_RATE')
        WHEN 'CLIENTS' THEN formula='REGISTRATIONS'
        WHEN 'PROFITABILITY' THEN formula IN ('NET_RESULT','NET_MARGIN')
        WHEN 'DELINQUENCY' THEN formula IN ('PAR30','PAR60','PAR90')
        WHEN 'EFFICIENCY' THEN formula='EXPENSE_RATIO' END,false)
      THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_GOAL_INVALID'; END IF;
    IF EXISTS (SELECT 1 FROM public.report_governance_230 v WHERE (v.tenant_id,v.branch_id)=(NEW.tenant_id,NEW.branch_id)
      AND v.kind='GOAL' AND v.status='APPROVED' AND v.payload->>'metric'=metric
      AND v.payload->>'currency'=NEW.payload->>'currency'
      AND daterange((v.payload->>'from')::date,(v.payload->>'to')::date,'[]') && daterange(start_on,end_on,'[]')
      AND ((v.payload->>'from',v.payload->>'to') IS DISTINCT FROM (NEW.payload->>'from',NEW.payload->>'to')
        OR v.effective_on>=NEW.effective_on))
      THEN RAISE EXCEPTION 'REPORT_GOVERNANCE_GOAL_OVERLAP'; END IF;
  END IF;
  RETURN NEW;
END $_$;

CREATE OR REPLACE FUNCTION public.report_profitability_guard_214() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $_$
DECLARE
  actor uuid;
  permission_key text;
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN
    RAISE EXCEPTION 'REPORT_METHODOLOGY_IMMUTABLE';
  ELSIF TG_OP='INSERT' THEN
    IF NEW.status<>'PROPOSED' THEN RAISE EXCEPTION 'REPORT_METHODOLOGY_PROPOSAL_REQUIRED'; END IF;
    NEW.prepared_at := statement_timestamp();
    actor := NEW.prepared_by;
    permission_key := 'accounting.settings.manage';
  ELSE
    IF OLD.status<>'PROPOSED' OR NEW.status NOT IN ('APPROVED','REJECTED')
      OR (to_jsonb(NEW)-ARRAY['status','decided_by','decided_at','decision_reason'])
        IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','decided_by','decided_at','decision_reason']) THEN
      RAISE EXCEPTION 'REPORT_METHODOLOGY_IMMUTABLE';
    END IF;
    actor := NEW.decided_by;
    permission_key := 'accounting.period.manage';
    NEW.decided_at := statement_timestamp();
  END IF;

  IF actor IS NULL OR actor IS DISTINCT FROM nullif(current_setting('app.report_methodology_actor',true),'')::uuid
    OR NOT EXISTS (
      SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
      WHERE (m.tenant_id,m.user_id)=(NEW.tenant_id,actor) AND m.is_active AND u.is_active
        AND public.membership_effective_permissions_058(m.tenant_id,m.id) && ARRAY['*',permission_key]::text[]
        AND (public.membership_is_owner_237(m.tenant_id,m.id) OR public.membership_effective_permissions_058(m.tenant_id,m.id)
          @> ARRAY['branches.view-all']::text[])
    ) THEN
    RAISE EXCEPTION 'REPORT_METHODOLOGY_ACTOR_FORBIDDEN';
  END IF;

  IF NEW.status='REJECTED' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_each_text(NEW.classifications))
    OR (SELECT count(*) FROM jsonb_each_text(NEW.classifications))>3000
    OR EXISTS (
      SELECT 1 FROM jsonb_each_text(NEW.classifications) c
      LEFT JOIN public.accounting_chart_of_accounts a ON a.tenant_id=NEW.tenant_id AND a.id::text=c.key
      WHERE CASE a.account_type
        WHEN 'INCOME' THEN c.value IS NULL OR c.value NOT IN ('INTEREST_INCOME','OTHER_GROSS_INCOME','EXCLUDED')
        WHEN 'EXPENSE' THEN c.value IS NULL OR c.value NOT IN ('INTEREST_EXPENSE','OPERATING_EXPENSE','EXCLUDED')
        ELSE true END
    ) THEN
    RAISE EXCEPTION 'REPORT_METHODOLOGY_INVALID_CLASSIFICATION';
  END IF;

  IF NEW.status='APPROVED' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('report-profitability:'||NEW.tenant_id,0));
    IF NEW.effective_on <= (SELECT (statement_timestamp() AT TIME ZONE o.timezone)::date
        FROM public.organizations o WHERE o.id=NEW.tenant_id)
      OR EXISTS (SELECT 1 FROM public.report_profitability_methodologies prev
        WHERE prev.tenant_id=NEW.tenant_id AND prev.status='APPROVED' AND prev.effective_on>=NEW.effective_on) THEN
      RAISE EXCEPTION 'REPORT_METHODOLOGY_EFFECTIVE_DATE_INVALID';
    END IF;
    IF EXISTS (SELECT 1 FROM public.accounting_chart_of_accounts a
      WHERE a.tenant_id=NEW.tenant_id AND a.is_active AND a.allows_posting
        AND a.account_type IN ('INCOME','EXPENSE') AND NOT NEW.classifications ? a.id::text)
      OR NOT (NEW.classifications @? '$.* ? (@ == "INTEREST_INCOME")'
        AND NEW.classifications @? '$.* ? (@ == "INTEREST_EXPENSE")'
        AND NEW.classifications @? '$.* ? (@ == "OPERATING_EXPENSE")') THEN
      RAISE EXCEPTION 'REPORT_METHODOLOGY_INCOMPLETE';
    END IF;
  END IF;
  RETURN NEW;
END $_$;

CREATE OR REPLACE FUNCTION public.report_risk_guard_229() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $_$
DECLARE actor uuid; permission_key text; today date; payment record; obligation record;
        recovered numeric; origin_paid numeric; payment_used numeric; origin_used numeric;
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'REPORT_RISK_IMMUTABLE'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.status<>'PROPOSED' THEN RAISE EXCEPTION 'REPORT_RISK_PROPOSAL_REQUIRED'; END IF;
    actor:=NEW.prepared_by;
    permission_key:=CASE NEW.kind WHEN 'OWNERSHIP' THEN 'accounts.manage' WHEN 'COVERAGE' THEN 'accounting.settings.manage' ELSE 'collection-goals.manage' END;
    NEW.prepared_at:=clock_timestamp();
  ELSE
    IF OLD.status<>'PROPOSED' OR NEW.status NOT IN ('APPROVED','REJECTED') OR NEW.decided_by=OLD.prepared_by
      OR (to_jsonb(NEW)-ARRAY['status','decided_by','decided_at','decision_reason'])
        IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','decided_by','decided_at','decision_reason']) THEN
      RAISE EXCEPTION 'REPORT_RISK_INDEPENDENT_DECISION';
    END IF;
    actor:=NEW.decided_by;
    permission_key:='accounting.period.manage';
    NEW.decided_at:=clock_timestamp();
  END IF;
  IF actor IS NULL OR actor IS DISTINCT FROM nullif(current_setting('app.report_risk_actor',true),'')::uuid
    OR NOT EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id

      JOIN public.organizations org ON org.id=m.tenant_id
      WHERE (m.tenant_id,m.user_id)=(NEW.tenant_id,actor) AND m.is_active AND u.is_active AND org.is_active AND NOT u.must_change_password AND NOT m.assigned_portfolio_scope
        AND (public.membership_is_owner_237(m.tenant_id,m.id) OR (public.membership_effective_permissions_058(m.tenant_id,m.id) @>
          (ARRAY['reports.view','branches.view-all',permission_key]::text[] || CASE NEW.kind
            WHEN 'OWNERSHIP' THEN ARRAY['accounts.view','clients.view']
            WHEN 'COVERAGE' THEN ARRAY['accounts.view','accounting.view','clients.view']
            ELSE ARRAY['collections.view','payments.view','loans.view'] END)
          AND NOT ('portfolio.assigned'=ANY(public.membership_effective_permissions_058(m.tenant_id,m.id)))))) THEN
    RAISE EXCEPTION 'REPORT_RISK_ACTOR_FORBIDDEN';
  END IF;
  IF NEW.status='REJECTED' THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.stored_files f WHERE (f.tenant_id,f.id)=(NEW.tenant_id,NEW.evidence_file_id)
        AND f.created_by=NEW.prepared_by AND f.malware_scan_status IN ('CLEAN','SKIPPED_DEVELOPMENT') AND f.sha256=NEW.evidence_sha256 AND f.storage_key LIKE NEW.tenant_id::text||'/report-risk-evidence/%') THEN
    RAISE EXCEPTION 'REPORT_RISK_INVALID_EVIDENCE';
  END IF;
  SELECT (clock_timestamp() AT TIME ZONE o.timezone)::date INTO today FROM public.organizations o WHERE o.id=NEW.tenant_id;
  IF NEW.kind='OWNERSHIP' THEN
    IF NOT EXISTS (SELECT 1 FROM public.customer_accounts a JOIN public.account_product_types t ON t.code=a.product_type
      WHERE (a.tenant_id,a.id,a.currency)=(NEW.tenant_id,NEW.account_id,NEW.currency) AND t.regulatory_class='DEPOSIT_TAKING')
      OR jsonb_typeof(NEW.details->'participants') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'REPORT_RISK_INVALID_OWNERSHIP'; END IF;
    IF jsonb_array_length(NEW.details->'participants') NOT BETWEEN 1 AND 30
      OR EXISTS (SELECT 1 FROM jsonb_to_recordset(NEW.details->'participants') AS s("clientId" uuid,bps integer)
        LEFT JOIN public.clients c ON (c.tenant_id,c.id)=(NEW.tenant_id,s."clientId")
        WHERE c.id IS NULL OR c.is_anonymized OR c.is_archived OR s.bps IS NULL OR s.bps NOT BETWEEN 1 AND 10000)
      OR (SELECT sum(s.bps)<>10000 OR count(*)<>count(DISTINCT s."clientId")
          FROM jsonb_to_recordset(NEW.details->'participants') AS s("clientId" uuid,bps integer))
      OR NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(NEW.details->'participants') AS s("clientId" uuid,bps integer)
        JOIN public.customer_account_parties h ON (h.tenant_id,h.account_id,h.client_id)=(NEW.tenant_id,NEW.account_id,s."clientId")
        JOIN public.organizations o ON o.id=h.tenant_id
        WHERE h.role='PRIMARY_HOLDER'
          AND h.valid_from<(NEW.effective_on+1)::timestamp AT TIME ZONE o.timezone
          AND (h.valid_until IS NULL OR h.valid_until>=(NEW.effective_on+1)::timestamp AT TIME ZONE o.timezone)) THEN RAISE EXCEPTION 'REPORT_RISK_INVALID_OWNERSHIP'; END IF;
  ELSIF NEW.kind='COVERAGE' THEN
    IF coalesce(NEW.details->>'bps','') !~ '^(0|[1-9][0-9]{0,3}|10000)$'
      OR jsonb_typeof(NEW.details->'excludedProducts') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'REPORT_RISK_INVALID_POLICY'; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(NEW.details->'excludedProducts') x(code)
        WHERE NOT EXISTS (SELECT 1 FROM public.account_product_types t WHERE t.code=x.code AND t.regulatory_class='DEPOSIT_TAKING')) THEN
      RAISE EXCEPTION 'REPORT_RISK_INVALID_POLICY'; END IF;
  ELSE
    IF NEW.effective_on>today THEN RAISE EXCEPTION 'REPORT_RISK_RECOVERY_DATE'; END IF;
    IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'REPORT_RISK_ISOLATION_REQUIRED'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('report-risk-recovery:'||NEW.tenant_id::text,0));
    IF NEW.kind='REVERSAL' THEN
      IF NOT EXISTS (SELECT 1 FROM public.report_risk_evidence_229 e WHERE (e.tenant_id,e.id)=(NEW.tenant_id,NEW.reverses_id)
        AND e.kind='RECOVERY' AND e.status='APPROVED' AND e.currency=NEW.currency AND e.effective_on<=NEW.effective_on) THEN
        RAISE EXCEPTION 'REPORT_RISK_INVALID_REVERSAL'; END IF;
      RETURN NEW;
    END IF;
    SELECT p.id,p.loan_id,p.status,p.currency,p.operational_date,p.created_at,l.client_id INTO payment FROM public.payments p JOIN public.loans l ON (l.tenant_id,l.id)=(p.tenant_id,p.loan_id)
      WHERE (p.tenant_id,p.id)=(NEW.tenant_id,NEW.payment_id) FOR SHARE OF p;
    SELECT i.id,i.loan_id,i.principal_amount,l.client_id,l.currency INTO obligation FROM public.installments i JOIN public.loans l ON (l.tenant_id,l.id)=(i.tenant_id,i.loan_id)
      WHERE (i.tenant_id,i.id)=(NEW.tenant_id,NEW.origin_installment_id) FOR SHARE OF i;
    IF payment.id IS NULL OR obligation.id IS NULL OR payment.status<>'CONFIRMED' OR payment.currency<>NEW.currency
      OR obligation.currency<>NEW.currency OR payment.client_id<>obligation.client_id OR payment.operational_date>NEW.effective_on
      OR obligation.loan_id=payment.loan_id THEN RAISE EXCEPTION 'REPORT_RISK_INVALID_RECOVERY'; END IF;
    IF NEW.workout_id IS NOT NULL THEN
      IF NEW.details->>'relation' IS DISTINCT FROM 'WORKOUT' OR NOT EXISTS (SELECT 1 FROM public.loan_workouts w WHERE (w.tenant_id,w.id)=(NEW.tenant_id,NEW.workout_id)
        AND w.source_loan_id=obligation.loan_id AND w.resulting_loan_id=payment.loan_id AND w.status='APPLIED'
        AND w.applied_at<=payment.created_at) THEN RAISE EXCEPTION 'REPORT_RISK_INVALID_RELATION'; END IF;
    ELSIF NEW.details->>'relation'='CHARGE_OFF' THEN
      IF NOT EXISTS (SELECT 1 FROM public.loan_charge_offs c WHERE c.tenant_id=NEW.tenant_id AND c.loan_id=obligation.loan_id
        AND c.status='APPLIED' AND c.decided_at<=payment.created_at) THEN RAISE EXCEPTION 'REPORT_RISK_INVALID_RELATION'; END IF;
    ELSIF NEW.details->>'relation' IS DISTINCT FROM 'SUBSTITUTION' THEN RAISE EXCEPTION 'REPORT_RISK_INVALID_RELATION'; END IF;
    SELECT coalesce(sum(a.principal_amount),0) INTO recovered FROM public.payment_allocations a
      WHERE (a.tenant_id,a.payment_id)=(NEW.tenant_id,NEW.payment_id);
    SELECT coalesce(sum(a.principal_amount),0) INTO origin_paid FROM public.payment_allocations a
      JOIN public.payments p ON (p.tenant_id,p.id)=(a.tenant_id,a.payment_id)
      WHERE (a.tenant_id,a.installment_id)=(NEW.tenant_id,NEW.origin_installment_id) AND p.status='CONFIRMED';
    SELECT coalesce(sum(e.amount) FILTER (WHERE e.payment_id=NEW.payment_id),0),
           coalesce(sum(e.amount) FILTER (WHERE e.origin_installment_id=NEW.origin_installment_id),0)
      INTO payment_used,origin_used FROM public.report_risk_evidence_229 e
      JOIN public.payments p ON (p.tenant_id,p.id)=(e.tenant_id,e.payment_id) AND p.status='CONFIRMED'
      WHERE e.tenant_id=NEW.tenant_id AND e.kind='RECOVERY' AND e.status='APPROVED'
        AND (e.payment_id=NEW.payment_id OR e.origin_installment_id=NEW.origin_installment_id)
        AND NOT EXISTS (SELECT 1 FROM public.report_risk_evidence_229 x WHERE x.tenant_id=e.tenant_id AND x.reverses_id=e.id AND x.kind='REVERSAL' AND x.status='APPROVED');
    IF EXISTS (SELECT 1 FROM public.report_risk_evidence_229 e
      WHERE (e.tenant_id,e.payment_id,e.origin_installment_id)=(NEW.tenant_id,NEW.payment_id,NEW.origin_installment_id)
        AND e.kind='RECOVERY' AND e.status='APPROVED' AND NOT EXISTS (
          SELECT 1 FROM public.report_risk_evidence_229 x WHERE (x.tenant_id,x.reverses_id)=(e.tenant_id,e.id)
            AND x.kind='REVERSAL' AND x.status='APPROVED')) THEN RAISE EXCEPTION 'REPORT_RISK_RECOVERY_DUPLICATE'; END IF;
    IF payment_used+NEW.amount>recovered OR origin_paid+origin_used+NEW.amount>obligation.principal_amount THEN
      RAISE EXCEPTION 'REPORT_RISK_RECOVERY_LIMIT'; END IF;
  END IF;
  RETURN NEW;
END $_$;

INSERT INTO public.schema_migrations(version,name) VALUES (237,'membership_authorization');
\endif
COMMIT;
