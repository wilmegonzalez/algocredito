-- migration-window: maintenance
-- 180: elegibilidad de plataforma para captación (ahorro), decidida solo por
-- AlgoCrédito Admin. Separa la declaración/firma jurídica (174/161) de la
-- decisión de la plataforma: la empresa solicita, nunca se concede a sí misma.
-- Añade una condición a la admisión existente; no cambia fórmulas, saldos,
-- asientos, acreedores, operadoras ni historia financiera. No editar 161-179.
\set ON_ERROR_STOP on
BEGIN;
DO $upgrade$
DECLARE org record; cls record; basis_declaration uuid; basis_signed uuid; inventory jsonb; previous text:=current_setting('app.tenant_id',true);
BEGIN
IF EXISTS(SELECT 1 FROM schema_migrations WHERE version>=180) THEN RETURN;END IF;
IF (SELECT max(version) FROM schema_migrations)<>179 THEN RAISE EXCEPTION 'SAVINGS_ELIGIBILITY_REQUIRES179';END IF;
IF position('financial_operator_accounts_ready_177' IN pg_get_functiondef('account_class_authorized_161(uuid,character varying)'::regprocedure))=0
 OR position('account_platform_eligible_180' IN pg_get_functiondef('account_class_authorized_161(uuid,character varying)'::regprocedure))>0
THEN RAISE EXCEPTION 'SAVINGS_ELIGIBILITY_EXPECTED_177_AUTHORIZATION';END IF;

-- Decisiones de plataforma, de solo añadir. LEGACY_TRANSITION solo lo escribe esta
-- migración; GRANTED/SUSPENDED/REVOKED, el contrato definer del puente Admin.
CREATE TABLE IF NOT EXISTS account_platform_eligibility_decisions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES organizations(id),
 regulatory_class varchar(24) NOT NULL REFERENCES account_regulatory_classes(code),
 sequence integer NOT NULL CHECK(sequence>0),
 action varchar(20) NOT NULL CHECK(action IN ('LEGACY_TRANSITION','GRANTED','SUSPENDED','REVOKED')),
 declaration_id uuid,
 signed_authorization_id uuid REFERENCES account_signed_authorizations(authorization_id),
 valid_until date,
 reason text NOT NULL CHECK(length(btrim(reason)) BETWEEN 10 AND 1000),
 requested_by uuid,approved_by uuid,executed_by uuid,admin_request_id uuid UNIQUE,
 evidence jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(evidence)='object'),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,regulatory_class,sequence),UNIQUE(tenant_id,id),
 FOREIGN KEY(tenant_id,declaration_id) REFERENCES account_type_declarations(tenant_id,id),
 CHECK(action NOT IN ('LEGACY_TRANSITION','GRANTED') OR num_nonnulls(declaration_id,signed_authorization_id)=1),
 CHECK(action IN ('LEGACY_TRANSITION','GRANTED') OR num_nonnulls(declaration_id,signed_authorization_id)=0),
 CHECK(action='LEGACY_TRANSITION' OR (requested_by IS NOT NULL AND approved_by IS NOT NULL AND executed_by IS NOT NULL
  AND admin_request_id IS NOT NULL AND requested_by<>approved_by AND requested_by<>executed_by)),
 CHECK(action<>'LEGACY_TRANSITION' OR num_nonnulls(requested_by,approved_by,executed_by,admin_request_id,valid_until)=0),
 CHECK(action='GRANTED' OR valid_until IS NULL)
);
CREATE INDEX IF NOT EXISTS account_platform_eligibility_head_180 ON account_platform_eligibility_decisions(tenant_id,regulatory_class,sequence DESC);
ALTER TABLE account_platform_eligibility_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_platform_eligibility_decisions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON account_platform_eligibility_decisions;
CREATE POLICY tenant_isolation ON account_platform_eligibility_decisions
 USING(tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid))
 WITH CHECK(tenant_id=(SELECT nullif(current_setting('app.tenant_id',true),'')::uuid));
COMMENT ON TABLE account_platform_eligibility_decisions IS
 'Elegibilidad de plataforma para captación. Solo AlgoCrédito Admin decide (contrato definer180); la declaración OWNER es una solicitud, no una concesión.';

CREATE FUNCTION account_eligibility_immutable_180() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $f$
BEGIN RAISE EXCEPTION 'ACCOUNT_ELIGIBILITY_DECISION_IMMUTABLE' USING ERRCODE='42501'; END $f$;
CREATE TRIGGER immutable_180 BEFORE UPDATE OR DELETE ON account_platform_eligibility_decisions
 FOR EACH ROW EXECUTE FUNCTION account_eligibility_immutable_180();
CREATE TRIGGER no_truncate_180 BEFORE TRUNCATE ON account_platform_eligibility_decisions
 FOR EACH STATEMENT EXECUTE FUNCTION account_eligibility_immutable_180();
-- Secuencia contigua por empresa/clase; la transición histórica se cierra con esta migración.
CREATE FUNCTION account_eligibility_insert_guard_180() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $f$
BEGIN
 IF NEW.action='LEGACY_TRANSITION' AND EXISTS(SELECT 1 FROM schema_migrations WHERE version>=180) THEN
  RAISE EXCEPTION 'ACCOUNT_ELIGIBILITY_LEGACY_CLOSED' USING ERRCODE='42501';
 END IF;
 IF NEW.sequence<>coalesce((SELECT max(sequence) FROM account_platform_eligibility_decisions
   WHERE tenant_id=NEW.tenant_id AND regulatory_class=NEW.regulatory_class),0)+1 THEN
  RAISE EXCEPTION 'ACCOUNT_ELIGIBILITY_STALE';
 END IF;
 NEW.created_at:=now();RETURN NEW;
END $f$;
CREATE TRIGGER insert_guard_180 BEFORE INSERT ON account_platform_eligibility_decisions
 FOR EACH ROW EXECUTE FUNCTION account_eligibility_insert_guard_180();

-- Base jurídica (declaración174 o firma161) exactamente como en177, con otro nombre.
EXECUTE replace(pg_get_functiondef('account_class_authorized_161(uuid,character varying)'::regprocedure),
 'public.account_class_authorized_161(','public.account_legal_class_authorized_180(');

-- Vigente si la última decisión concede, no venció y corresponde a la base jurídica
-- actual. La declaración la controla la empresa: cada versión nueva (renovación,
-- cambio de alcance) exige otra revisión. La cadena firmada161 la produce solo la
-- plataforma; sus suspensiones y reactivaciones siguen rigiendo por sí mismas.
CREATE FUNCTION account_platform_eligible_180(p_tenant uuid,p_class varchar) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $f$
 SELECT CASE WHEN NOT coalesce((SELECT requires_authorization FROM account_regulatory_classes WHERE code=p_class),true) THEN true
 ELSE coalesce((SELECT d.action IN ('GRANTED','LEGACY_TRANSITION')
   AND (d.valid_until IS NULL OR d.valid_until>=(now() AT TIME ZONE o.timezone)::date)
   AND CASE WHEN EXISTS(SELECT 1 FROM account_current_declaration_174(p_tenant,p_class))
    THEN d.declaration_id IS NOT DISTINCT FROM (SELECT x.id FROM account_current_declaration_174(p_tenant,p_class) x)
    ELSE d.signed_authorization_id IS NOT NULL END
  FROM account_platform_eligibility_decisions d JOIN organizations o ON o.id=d.tenant_id
  WHERE d.tenant_id=p_tenant AND d.regulatory_class=p_class ORDER BY d.sequence DESC LIMIT 1),false) END
$f$;

-- Estado explicable para empresa y Admin, sin conceder nada.
CREATE FUNCTION account_platform_eligibility_state_180(p_tenant uuid,p_class varchar) RETURNS text LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $f$
 WITH last AS (SELECT d.* FROM account_platform_eligibility_decisions d WHERE d.tenant_id=p_tenant AND d.regulatory_class=p_class ORDER BY d.sequence DESC LIMIT 1),
 legal AS (SELECT account_legal_class_authorized_180(p_tenant,p_class) AS ok),
 local AS (SELECT (now() AT TIME ZONE timezone)::date AS today FROM organizations WHERE id=p_tenant)
 SELECT CASE
  WHEN NOT coalesce((SELECT requires_authorization FROM account_regulatory_classes WHERE code=p_class),true) THEN 'NOT_REQUIRED'
  WHEN NOT EXISTS(SELECT 1 FROM last) THEN CASE WHEN (SELECT ok FROM legal) THEN 'PENDING_REVIEW' ELSE 'NOT_REQUESTED' END
  WHEN (SELECT action FROM last)='SUSPENDED' THEN 'SUSPENDED'
  WHEN (SELECT action FROM last)='REVOKED' THEN 'REVOKED'
  WHEN account_platform_eligible_180(p_tenant,p_class) THEN CASE WHEN (SELECT action FROM last)='LEGACY_TRANSITION' THEN 'LEGACY_TRANSITION' ELSE 'GRANTED' END
  WHEN (SELECT valid_until FROM last) IS NOT NULL AND (SELECT valid_until FROM last)<(SELECT today FROM local) THEN 'EXPIRED'
  WHEN (SELECT ok FROM legal) THEN 'RENEWAL_REVIEW'
  ELSE 'BASIS_INACTIVE' END
$f$;

-- La admisión de161 conserva el cuerpo177 y además exige la elegibilidad de plataforma.
CREATE OR REPLACE FUNCTION account_class_authorized_161(p_tenant uuid,p_class varchar) RETURNS boolean LANGUAGE sql STABLE
SET search_path=pg_catalog,public,pg_temp AS $f$
 SELECT (CASE WHEN account_platform_prohibited_174(p_tenant,p_class) THEN false
 WHEN EXISTS(SELECT 1 FROM account_current_declaration_174(p_tenant,p_class)) THEN coalesce((SELECT d.action='ENABLED'
  AND d.accepted AND d.valid_from<=(now() AT TIME ZONE o.timezone)::date
  AND (d.valid_until IS NULL OR d.valid_until>=(now() AT TIME ZONE o.timezone)::date)
  AND account_declaration_institution_current_176(p_tenant,d.tax_id,d.institution_link_id)
  AND financial_operator_accounts_ready_177(p_tenant)
  FROM account_current_declaration_174(p_tenant,p_class) d JOIN organizations o ON o.id=d.tenant_id),false)
 ELSE NOT EXISTS(SELECT 1 FROM financial_operator_current_177(p_tenant) WHERE source='REPRESENTED')
  AND NOT EXISTS(SELECT 1 FROM financial_operator_current_177(p_tenant) v JOIN organizations o ON o.id=v.tenant_id
   WHERE v.tax_id IS DISTINCT FROM o.tax_id OR v.tax_id_type IS DISTINCT FROM o.tax_id_type OR v.entity_type<>o.entity_type)
  AND (EXISTS(SELECT 1 FROM financial_operator_current_177(p_tenant) WHERE source='DIRECT')
   OR NOT EXISTS(SELECT 1 FROM account_institution_links WHERE tenant_id=p_tenant AND status IN ('PENDING_REVIEW','APPROVED')))
  AND account_signed_class_authorized_174(p_tenant,p_class) END)
 AND account_platform_eligible_180(p_tenant,p_class)
$f$;

-- Única vía de decisión. Solo el rol puente recibe EXECUTE; la identidad y los roles
-- proceden de la sesión Admin verificada y bloqueada en la base administrativa.
CREATE FUNCTION platform_admin_savings_eligibility_decision_180(p_tenant uuid,p_class varchar,p_action text,
 p_declaration uuid,p_signed uuid,p_expected_sequence integer,p_valid_until date,p_reason text,
 p_requested_by uuid,p_approved_by uuid,p_admin_request uuid,p_evidence jsonb)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $f$
DECLARE actor uuid:=nullif(current_setting('app.admin_actor_id',true),'')::uuid; last record; decl record; today date;
 signed record; basis_at timestamptz;
BEGIN
 IF nullif(current_setting('app.tenant_id',true),'')::uuid IS DISTINCT FROM p_tenant THEN RAISE EXCEPTION 'PLATFORM_ADMIN_TENANT_CONTEXT';END IF;
 IF actor IS NULL OR NOT coalesce(nullif(current_setting('app.admin_actor_roles',true),'')::jsonb ?| ARRAY['SUPERADMIN','SECURITY_ADMIN'],false)
 THEN RAISE EXCEPTION 'PLATFORM_ADMIN_ACTOR_INVALID';END IF;
 IF p_action NOT IN ('GRANTED','SUSPENDED','REVOKED') OR length(btrim(coalesce(p_reason,''))) NOT BETWEEN 10 AND 1000
  OR p_admin_request IS NULL OR p_requested_by IS NULL OR p_approved_by IS NULL
  OR p_requested_by=p_approved_by OR p_requested_by=actor OR jsonb_typeof(coalesce(p_evidence,'null'::jsonb))<>'object'
 THEN RAISE EXCEPTION 'PLATFORM_ADMIN_DECISION_INVALID';END IF;
 IF NOT EXISTS(SELECT 1 FROM public.account_regulatory_classes WHERE code=p_class AND requires_authorization) THEN
  RAISE EXCEPTION 'ACCOUNT_ELIGIBILITY_CLASS_INVALID';END IF;
 -- Mismo lock que las declaraciones OWNER: una declaración nueva no se cruza con la revisión.
 PERFORM pg_advisory_xact_lock(hashtextextended('account-enablement:'||p_tenant::text||':SAVINGS_DEMAND',174));
 SELECT (now() AT TIME ZONE timezone)::date INTO today FROM public.organizations WHERE id=p_tenant;
 IF today IS NULL THEN RAISE EXCEPTION 'TENANT_NOT_FOUND';END IF;
 SELECT * INTO last FROM public.account_platform_eligibility_decisions WHERE tenant_id=p_tenant AND regulatory_class=p_class ORDER BY sequence DESC LIMIT 1;
 IF p_expected_sequence IS NULL OR coalesce(last.sequence,0)<>p_expected_sequence THEN RAISE EXCEPTION 'ACCOUNT_ELIGIBILITY_STALE';END IF;
 IF p_action='GRANTED' THEN
  IF num_nonnulls(p_declaration,p_signed)<>1 OR (p_valid_until IS NOT NULL AND p_valid_until<today) THEN
   RAISE EXCEPTION 'PLATFORM_ADMIN_DECISION_INVALID';END IF;
  IF public.account_platform_prohibited_174(p_tenant,p_class) THEN RAISE EXCEPTION 'ACCOUNT_PLATFORM_PROHIBITION';END IF;
  SELECT * INTO decl FROM public.account_current_declaration_174(p_tenant,p_class);
  IF p_declaration IS NOT NULL THEN
   IF decl.id IS DISTINCT FROM p_declaration OR decl.action<>'ENABLED' THEN RAISE EXCEPTION 'ACCOUNT_ELIGIBILITY_BASIS_STALE';END IF;
   IF NOT EXISTS(SELECT 1 FROM public.account_enablement_documents e JOIN public.stored_files f ON f.tenant_id=e.tenant_id AND f.id=e.file_id AND f.sha256=e.sha256
     WHERE e.tenant_id=p_tenant AND e.id=ANY(decl.document_ids) AND e.kind='LEGAL_BASIS') THEN
    RAISE EXCEPTION 'ACCOUNT_ELIGIBILITY_EVIDENCE_REQUIRED';END IF;
   basis_at:=decl.created_at;
  ELSE
   SELECT authorization_id,imported_at INTO signed FROM public.account_signed_authorizations
    WHERE tenant_id=p_tenant AND regulatory_class=p_class ORDER BY sequence DESC LIMIT 1;
   IF decl.id IS NOT NULL OR signed.authorization_id IS DISTINCT FROM p_signed THEN RAISE EXCEPTION 'ACCOUNT_ELIGIBILITY_BASIS_STALE';END IF;
   basis_at:=signed.imported_at;
  END IF;
  -- Tras una revocación, solo una base jurídica nueva puede revisarse otra vez.
  IF last.action='REVOKED' AND basis_at<=last.created_at THEN RAISE EXCEPTION 'ACCOUNT_ELIGIBILITY_NEW_BASIS_REQUIRED';END IF;
  IF NOT public.account_legal_class_authorized_180(p_tenant,p_class) THEN RAISE EXCEPTION 'ACCOUNT_ELIGIBILITY_LEGAL_BASIS_INVALID';END IF;
  IF last.action='GRANTED' AND last.declaration_id IS NOT DISTINCT FROM p_declaration AND last.signed_authorization_id IS NOT DISTINCT FROM p_signed
   AND last.valid_until IS NOT DISTINCT FROM p_valid_until THEN RAISE EXCEPTION 'ACCOUNT_ELIGIBILITY_ALREADY_GRANTED';END IF;
 ELSIF p_action='SUSPENDED' THEN
  IF num_nonnulls(p_declaration,p_signed,p_valid_until)>0 OR coalesce(last.action,'') NOT IN ('GRANTED','LEGACY_TRANSITION') THEN
   RAISE EXCEPTION 'ACCOUNT_ELIGIBILITY_TRANSITION_INVALID';END IF;
 ELSE
  IF num_nonnulls(p_declaration,p_signed,p_valid_until)>0 OR coalesce(last.action,'') NOT IN ('GRANTED','LEGACY_TRANSITION','SUSPENDED') THEN
   RAISE EXCEPTION 'ACCOUNT_ELIGIBILITY_TRANSITION_INVALID';END IF;
 END IF;
 INSERT INTO public.account_platform_eligibility_decisions(tenant_id,regulatory_class,sequence,action,declaration_id,signed_authorization_id,
  valid_until,reason,requested_by,approved_by,executed_by,admin_request_id,evidence)
 VALUES(p_tenant,p_class,p_expected_sequence+1,p_action,p_declaration,p_signed,p_valid_until,btrim(p_reason),p_requested_by,p_approved_by,actor,
  p_admin_request,coalesce(p_evidence,'{}'::jsonb));
 RETURN p_expected_sequence+1;
END $f$;

-- Inventario de solo lectura para revisar o decidir: conteos, nunca importes ni datos de clientes.
CREATE FUNCTION platform_admin_savings_overview_180(p_tenant uuid) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public AS $f$
DECLARE previous text:=current_setting('app.tenant_id',true); r jsonb;
BEGIN
 PERFORM set_config('app.tenant_id',p_tenant::text,true);
 WITH accounts AS (SELECT a.id,a.status FROM public.customer_accounts a JOIN public.account_product_types t ON t.code=a.product_type
   WHERE a.tenant_id=p_tenant AND t.regulatory_class='DEPOSIT_TAKING'),
 balances AS (SELECT m.account_id FROM public.customer_account_movements m JOIN accounts a ON a.id=m.account_id
   WHERE m.tenant_id=p_tenant GROUP BY m.account_id HAVING sum(CASE m.direction WHEN 'CREDIT' THEN m.amount ELSE -m.amount END)<>0)
 SELECT jsonb_build_object(
  'state',public.account_platform_eligibility_state_180(p_tenant,'DEPOSIT_TAKING'),
  'legalBasisValid',public.account_legal_class_authorized_180(p_tenant,'DEPOSIT_TAKING'),
  'eligible',public.account_platform_eligible_180(p_tenant,'DEPOSIT_TAKING'),
  'authorized',public.account_class_authorized_161(p_tenant,'DEPOSIT_TAKING'),
  'platformProhibited',public.account_platform_prohibited_174(p_tenant,'DEPOSIT_TAKING'),
  'declaration',(SELECT jsonb_build_object('id',d.id,'version',d.version,'action',d.action,'createdAt',d.created_at)
    FROM public.account_current_declaration_174(p_tenant,'DEPOSIT_TAKING') d),
  'signedAuthorizationId',(SELECT s.authorization_id FROM public.account_signed_authorizations s
    WHERE s.tenant_id=p_tenant AND s.regulatory_class='DEPOSIT_TAKING' ORDER BY s.sequence DESC LIMIT 1),
  'lastDecision',(SELECT jsonb_build_object('sequence',e.sequence,'action',e.action,'createdAt',e.created_at,'validUntil',e.valid_until,
    'declarationId',e.declaration_id,'signedAuthorizationId',e.signed_authorization_id)
    FROM public.account_platform_eligibility_decisions e WHERE e.tenant_id=p_tenant AND e.regulatory_class='DEPOSIT_TAKING'
    ORDER BY e.sequence DESC LIMIT 1),
  'accountsByStatus',coalesce((SELECT jsonb_object_agg(status,n) FROM (SELECT status,count(*) n FROM accounts GROUP BY status) s),'{}'::jsonb),
  'accountsWithBalance',(SELECT count(*) FROM balances),
  'movements',(SELECT count(*) FROM public.customer_account_movements m JOIN accounts a ON a.id=m.account_id WHERE m.tenant_id=p_tenant),
  'pendingOperations',(SELECT count(*) FROM public.customer_account_operations o JOIN accounts a ON a.id=o.account_id
    WHERE o.tenant_id=p_tenant AND o.status IN ('PENDING','APPROVED','REVIEW_REQUIRED')),
  'activeHolds',(SELECT count(*) FROM public.customer_account_holds h JOIN accounts a ON a.id=h.account_id WHERE h.tenant_id=p_tenant AND h.status='ACTIVE'),
  'activeMandates',(SELECT count(*) FROM public.customer_account_autodebit_mandates x JOIN accounts a ON a.id=x.account_id
    WHERE x.tenant_id=p_tenant AND x.status IN ('PENDING_APPROVAL','ACTIVE')),
  'interestAccruedNotCredited',(SELECT count(*) FROM public.customer_account_interest_accruals x JOIN accounts a ON a.id=x.account_id
    WHERE x.tenant_id=p_tenant AND x.status='ACCRUED'),
  'interestPostings',(SELECT count(*) FROM public.customer_account_interest_postings x JOIN accounts a ON a.id=x.account_id
    WHERE x.tenant_id=p_tenant AND x.status='CREDITED')) INTO r;
 PERFORM set_config('app.tenant_id',coalesce(previous,''),true);
 RETURN r;
END $f$;

-- Cola de revisión de todas las empresas; identificadores y estado, sin datos financieros.
CREATE FUNCTION platform_admin_savings_queue_180(p_limit integer,p_offset integer)
 RETURNS TABLE(tenant_id uuid,tenant_name text,state text,declaration_id uuid,declaration_version integer,
  declared_at timestamptz,signed_authorization_id uuid,last_sequence integer,last_action text,decided_at timestamptz,total_count integer)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $f$
DECLARE org record; previous text:=current_setting('app.tenant_id',true); collected jsonb:='[]'::jsonb;
BEGIN
 IF p_limit NOT BETWEEN 1 AND 100 OR p_offset NOT BETWEEN 0 AND 100000 THEN RAISE EXCEPTION 'PLATFORM_ADMIN_PAGE_INVALID';END IF;
 FOR org IN SELECT o.id,o.name FROM public.organizations o LOOP
  PERFORM set_config('app.tenant_id',org.id::text,true);
  collected:=collected||(SELECT jsonb_build_array(jsonb_build_object('tenant_id',org.id,'tenant_name',org.name,
   'state',public.account_platform_eligibility_state_180(org.id,'DEPOSIT_TAKING'),
   'declaration_id',d.id,'declaration_version',d.version,'declared_at',d.created_at,
   'signed_authorization_id',(SELECT s.authorization_id FROM public.account_signed_authorizations s WHERE s.tenant_id=org.id AND s.regulatory_class='DEPOSIT_TAKING' ORDER BY s.sequence DESC LIMIT 1),
   'last_sequence',e.sequence,'last_action',e.action,'decided_at',e.created_at))
   FROM (SELECT 1) one
   LEFT JOIN LATERAL (SELECT x.* FROM public.account_current_declaration_174(org.id,'DEPOSIT_TAKING') x) d ON true
   LEFT JOIN LATERAL (SELECT y.* FROM public.account_platform_eligibility_decisions y WHERE y.tenant_id=org.id AND y.regulatory_class='DEPOSIT_TAKING'
     ORDER BY y.sequence DESC LIMIT 1) e ON true);
 END LOOP;
 PERFORM set_config('app.tenant_id',coalesce(previous,''),true);
 RETURN QUERY SELECT r.tenant_id,r.tenant_name,r.state,r.declaration_id,r.declaration_version,r.declared_at,r.signed_authorization_id,
   r.last_sequence,r.last_action,r.decided_at,(count(*) OVER ())::integer
  FROM jsonb_to_recordset(collected) AS r(tenant_id uuid,tenant_name text,state text,declaration_id uuid,declaration_version integer,
   declared_at timestamptz,signed_authorization_id uuid,last_sequence integer,last_action text,decided_at timestamptz)
  WHERE r.state NOT IN ('NOT_REQUESTED','NOT_REQUIRED')
  ORDER BY CASE r.state WHEN 'PENDING_REVIEW' THEN 0 WHEN 'RENEWAL_REVIEW' THEN 1 WHEN 'LEGACY_TRANSITION' THEN 2 ELSE 3 END,
   coalesce(r.declared_at,r.decided_at),r.tenant_id LIMIT p_limit OFFSET p_offset;
END $f$;

-- Transición: solo continúa, transitoriamente y con la base jurídica vigente, quien
-- ya estaba habilitado y tiene cuentas en curso. Las demás empresas solicitan revisión.
-- No congela fondos: la devolución de saldos de174 sigue disponible en cualquier caso.
FOR org IN SELECT o.id FROM organizations o ORDER BY o.id LOOP
 PERFORM set_config('app.tenant_id',org.id::text,true);
 FOR cls IN SELECT code FROM account_regulatory_classes WHERE requires_authorization ORDER BY code LOOP
  CONTINUE WHEN NOT account_legal_class_authorized_180(org.id,cls.code);
  CONTINUE WHEN NOT EXISTS(SELECT 1 FROM customer_accounts a JOIN account_product_types t ON t.code=a.product_type
   WHERE a.tenant_id=org.id AND t.regulatory_class=cls.code AND a.status IN ('PENDING_APPROVAL','ACTIVE','SUSPENDED'));
  basis_declaration:=(SELECT x.id FROM account_current_declaration_174(org.id,cls.code) x);
  basis_signed:=CASE WHEN basis_declaration IS NULL THEN (SELECT s.authorization_id FROM account_signed_authorizations s
   WHERE s.tenant_id=org.id AND s.regulatory_class=cls.code ORDER BY s.sequence DESC LIMIT 1) END;
  CONTINUE WHEN basis_declaration IS NULL AND basis_signed IS NULL;
  SELECT jsonb_build_object('accountsByStatus',coalesce(jsonb_object_agg(status,n),'{}'::jsonb)) INTO inventory
   FROM (SELECT a.status,count(*) n FROM customer_accounts a JOIN account_product_types t ON t.code=a.product_type
    WHERE a.tenant_id=org.id AND t.regulatory_class=cls.code GROUP BY a.status) s;
  INSERT INTO account_platform_eligibility_decisions(tenant_id,regulatory_class,sequence,action,declaration_id,signed_authorization_id,reason,evidence)
  VALUES(org.id,cls.code,1,'LEGACY_TRANSITION',basis_declaration,basis_signed,
   'Transición180: habilitación previa con cuentas en curso; pendiente de revisión de AlgoCrédito Admin.',inventory||jsonb_build_object('origin','MIGRATION_180'));
 END LOOP;
END LOOP;
PERFORM set_config('app.tenant_id',coalesce(previous,''),true);

CREATE FUNCTION savings_platform_eligibility_schema_contract_180() RETURNS void LANGUAGE plpgsql
SET search_path=pg_catalog,public,pg_temp AS $f$
BEGIN
 PERFORM independent_admin_schema_contract_179();
 IF NOT EXISTS(SELECT 1 FROM pg_class WHERE oid='public.account_platform_eligibility_decisions'::regclass AND relrowsecurity AND relforcerowsecurity)
  OR NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='account_platform_eligibility_decisions' AND qual LIKE '%SELECT%' AND with_check LIKE '%SELECT%')
 THEN RAISE EXCEPTION 'Missing eligibility FORCE RLS InitPlan';END IF;
 IF (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.account_platform_eligibility_decisions'::regclass
   AND tgname IN ('immutable_180','no_truncate_180','insert_guard_180') AND tgenabled='O')<>3
 THEN RAISE EXCEPTION 'Missing eligibility guards';END IF;
 IF position('account_platform_eligible_180' IN pg_get_functiondef('account_class_authorized_161(uuid,character varying)'::regprocedure))=0
  OR to_regprocedure('account_legal_class_authorized_180(uuid,character varying)') IS NULL
 THEN RAISE EXCEPTION 'Missing platform eligibility admission';END IF;
 IF EXISTS(SELECT 1 FROM pg_proc WHERE proname IN ('account_platform_eligible_180','account_platform_eligibility_state_180','account_legal_class_authorized_180') AND prosecdef)
  OR (SELECT count(*) FROM pg_proc WHERE proname IN ('platform_admin_savings_eligibility_decision_180','platform_admin_savings_overview_180','platform_admin_savings_queue_180')
   AND prosecdef AND array_to_string(proconfig,',') LIKE '%search_path=pg_catalog, public%')<>3
 THEN RAISE EXCEPTION 'Eligibility definer contract invalid';END IF;
 IF EXISTS(SELECT 1 FROM pg_proc p WHERE p.proname IN ('platform_admin_savings_eligibility_decision_180','platform_admin_savings_overview_180','platform_admin_savings_queue_180')
   AND has_function_privilege('public',p.oid,'EXECUTE'))
 THEN RAISE EXCEPTION 'Eligibility contract executable by PUBLIC';END IF;
END $f$;

REVOKE ALL ON account_platform_eligibility_decisions FROM PUBLIC;
REVOKE ALL ON FUNCTION platform_admin_savings_eligibility_decision_180(uuid,character varying,text,uuid,uuid,integer,date,text,uuid,uuid,uuid,jsonb),
 platform_admin_savings_overview_180(uuid),platform_admin_savings_queue_180(integer,integer),
 savings_platform_eligibility_schema_contract_180() FROM PUBLIC;
INSERT INTO schema_migrations(version,name) VALUES(180,'savings_platform_eligibility') ON CONFLICT(version) DO NOTHING;
END $upgrade$;
COMMIT;
