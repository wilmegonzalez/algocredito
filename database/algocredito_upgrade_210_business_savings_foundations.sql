-- migration-window: rolling
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version=210) AS apply_210 \gset
\if :apply_210
CREATE TABLE public.business_savings_product_eligibility (
 tenant_id uuid NOT NULL,
 product_version_id uuid NOT NULL,
 revision integer NOT NULL CHECK (revision>0),
 party_types text[] NOT NULL CHECK (party_types IN (ARRAY['PERSON'],ARRAY['COMPANY'],ARRAY['PERSON','COMPANY'])),
 actor_id uuid NOT NULL,
 reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 3 AND 1000),
 created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY (tenant_id,product_version_id,revision),
 FOREIGN KEY (tenant_id,product_version_id) REFERENCES public.account_product_versions(tenant_id,id),
 FOREIGN KEY (tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id)
);

-- Preparatory instrument versions only. No account, executable mandate, or movement FK.
CREATE TABLE public.business_savings_instruments (
 tenant_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 client_id uuid NOT NULL,
 product_version_id uuid NOT NULL,
 kind text NOT NULL CHECK (kind IN ('CONTRACT','SIGNER','MANDATE')),
 series_id uuid NOT NULL,
 revision integer NOT NULL CHECK (revision>0),
 title text NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 180),
 evidence_id uuid NOT NULL,
 power_id uuid,
 loan_id uuid,
 acts text[] NOT NULL DEFAULT '{}',
 max_amount numeric(18,2) CHECK (max_amount>0),
 currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
 valid_from date NOT NULL,
 valid_until date,
 prepared_by uuid NOT NULL,
 prepared_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','APPROVED','REJECTED','REVOKED')),
 decided_by uuid,
 decided_at timestamptz,
 decision_reason text,
 revoked_by uuid,
 revoked_at timestamptz,
 revoke_reason text,
 PRIMARY KEY (tenant_id,id),
 UNIQUE (tenant_id,client_id,id),
 UNIQUE (tenant_id,series_id,revision),
 FOREIGN KEY (tenant_id,client_id) REFERENCES public.clients(tenant_id,id),
 FOREIGN KEY (tenant_id,product_version_id) REFERENCES public.account_product_versions(tenant_id,id),
 FOREIGN KEY (tenant_id,evidence_id) REFERENCES public.client_company_documents(tenant_id,id),
 FOREIGN KEY (tenant_id,power_id) REFERENCES public.client_representation_powers(tenant_id,id),
 FOREIGN KEY (tenant_id,loan_id) REFERENCES public.loans(tenant_id,id),
 FOREIGN KEY (tenant_id,revoked_by) REFERENCES public.memberships(tenant_id,user_id),
 FOREIGN KEY (tenant_id,prepared_by) REFERENCES public.memberships(tenant_id,user_id),
 FOREIGN KEY (tenant_id,decided_by) REFERENCES public.memberships(tenant_id,user_id),
 CHECK (valid_until IS NULL OR valid_until>=valid_from),
 CHECK ((kind='MANDATE')=(loan_id IS NOT NULL)),
 CHECK (kind<>'MANDATE' OR valid_until IS NOT NULL),
 CHECK ((status<>'REVOKED' AND num_nonnulls(revoked_by,revoked_at,revoke_reason)=0) OR
  (status='REVOKED' AND num_nonnulls(revoked_by,revoked_at,revoke_reason)=3 AND length(btrim(revoke_reason)) BETWEEN 3 AND 1000)),
 CHECK ((kind='CONTRACT' AND power_id IS NULL AND acts='{}' AND max_amount IS NULL)
     OR (kind='SIGNER' AND power_id IS NOT NULL AND cardinality(acts)>0
         AND acts <@ ARRAY['ACCOUNT_OPEN','ACCOUNT_WITHDRAW','ACCOUNT_TRANSFER','AUTODEBIT_AUTHORIZE'])
     OR (kind='MANDATE' AND power_id IS NULL AND acts=ARRAY['AUTODEBIT_AUTHORIZE'] AND max_amount IS NOT NULL)),
 CHECK ((status='DRAFT' AND decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL)
     OR (status<>'DRAFT' AND decided_by IS NOT NULL AND decided_at IS NOT NULL
         AND decision_reason IS NOT NULL AND length(btrim(decision_reason)) BETWEEN 3 AND 1000))
);
CREATE INDEX business_savings_instruments_client_210 ON public.business_savings_instruments(tenant_id,client_id,prepared_at DESC,id);
CREATE TABLE public.business_savings_signatures (
 tenant_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 client_id uuid NOT NULL,
 instrument_id uuid NOT NULL,
 power_id uuid NOT NULL,
 evidence_id uuid NOT NULL,
 signer_identity text NOT NULL,
 captured_by uuid NOT NULL,
 captured_at timestamptz NOT NULL DEFAULT statement_timestamp(),
 PRIMARY KEY (tenant_id,id),
 UNIQUE (tenant_id,instrument_id,signer_identity),
 FOREIGN KEY (tenant_id,client_id,instrument_id) REFERENCES public.business_savings_instruments(tenant_id,client_id,id),
 FOREIGN KEY (tenant_id,power_id) REFERENCES public.client_representation_powers(tenant_id,id),
 FOREIGN KEY (tenant_id,evidence_id) REFERENCES public.client_company_documents(tenant_id,id),
 FOREIGN KEY (tenant_id,captured_by) REFERENCES public.memberships(tenant_id,user_id)
);

CREATE FUNCTION public.business_savings_actor_210(company uuid, actor uuid, permission text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce(actor=public.compliance_acting_user_197() AND EXISTS (
  SELECT 1 FROM public.memberships m JOIN public.users u ON u.id=m.user_id
  WHERE m.tenant_id=company AND m.user_id=actor AND m.is_active AND u.is_active
    AND ARRAY['*',permission] && public.membership_effective_permissions_058(m.tenant_id,m.id)),false)
$$;

CREATE FUNCTION public.business_savings_preparation_210(company uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE content text; policy jsonb;
BEGIN
 SELECT v.content INTO content FROM public.compliance_policy_versions v
 JOIN public.compliance_policies p ON (p.tenant_id,p.id)=(v.tenant_id,v.policy_id)
 JOIN public.organizations o ON o.id=v.tenant_id
 WHERE v.tenant_id=company AND p.code='K5-BUSINESS-SAVINGS' AND p.category='GOVERNANCE' AND v.status='APPROVED'
 AND v.effective_from<=(statement_timestamp() AT TIME ZONE o.timezone)::date
 AND coalesce(v.review_due_on,'infinity')>=(statement_timestamp() AT TIME ZONE o.timezone)::date
 ORDER BY v.effective_from DESC,v.version DESC LIMIT 1;
 policy:=content::jsonb;
 RETURN coalesce(policy->>'schema'='business-savings-v1' AND policy->'preparationEnabled'='true'::jsonb
   AND jsonb_typeof(policy->'requiredDocumentCategories')='array',false);
EXCEPTION WHEN invalid_text_representation THEN RETURN false;
END $$;

-- Resolve the canonical natural person across multiple powers/relationships.
CREATE FUNCTION public.business_savings_power_210(company uuid, customer uuid, power uuid, required_acts text[])
RETURNS TABLE(identity text, mode varchar, required integer)
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE
   WHEN rp.normalized_document IS NOT NULL THEN concat_ws(':',rp.document_country,rp.document_type,rp.normalized_document)
   WHEN c.normalized_document_number IS NOT NULL THEN concat_ws(':', 'DO',c.document_type,c.normalized_document_number)
   WHEN rp.id IS NOT NULL THEN concat('related:',rp.id)
   ELSE concat('client:',c.id) END,
   p.signature_mode,p.required_signatures::integer
 FROM public.client_representation_powers p
 JOIN public.client_company_relationships r ON (r.tenant_id,r.id)=(p.tenant_id,p.relationship_id)
 JOIN public.organizations o ON o.id=p.tenant_id
 LEFT JOIN public.client_related_persons rp ON (rp.tenant_id,rp.id)=(r.tenant_id,r.counterpart_person_id)
 LEFT JOIN public.clients c ON (c.tenant_id,c.id)=(r.tenant_id,r.counterpart_client_id) AND c.party_type='PERSON'
 WHERE p.tenant_id=company AND p.company_client_id=customer AND p.id=power AND r.company_client_id=customer
   AND p.status='APPROVED' AND r.status='ACTIVE' AND (rp.id IS NOT NULL OR (c.id IS NOT NULL AND NOT c.is_archived AND NOT c.is_anonymized))
   AND (statement_timestamp() AT TIME ZONE o.timezone)::date BETWEEN coalesce(r.valid_from,'-infinity') AND coalesce(r.valid_until,'infinity')
   AND required_acts <@ p.acts
   AND (statement_timestamp() AT TIME ZONE o.timezone)::date BETWEEN p.valid_from AND coalesce(p.valid_until,'infinity')
$$;

CREATE FUNCTION public.business_savings_signer_valid_210(i public.business_savings_instruments)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.business_savings_power_210(i.tenant_id,i.client_id,i.power_id,i.acts))
  AND (i.max_amount IS NULL OR EXISTS (
    SELECT 1 FROM public.client_representation_power_limits l
    WHERE l.tenant_id=i.tenant_id AND l.company_client_id=i.client_id AND l.power_id=i.power_id
      AND l.status='APPROVED' AND l.currency=i.currency AND i.acts <@ l.acts AND i.max_amount<=l.max_amount
      AND NOT EXISTS (SELECT 1 FROM public.client_representation_power_limits newer WHERE newer.tenant_id=l.tenant_id
        AND newer.power_id=l.power_id AND newer.version>l.version AND newer.status IN ('APPROVED','REVOKED'))))
$$;

CREATE FUNCTION public.business_savings_signatures_ready_210(i public.business_savings_instruments)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce(bool_or(p.mode='INDIVIDUAL'),false)
    OR coalesce(count(DISTINCT p.identity) FILTER (WHERE p.mode='JOINT')>=max(p.required) FILTER (WHERE p.mode='JOINT'),false)
 FROM public.business_savings_signatures s
 CROSS JOIN LATERAL public.business_savings_power_210(s.tenant_id,s.client_id,s.power_id,
   CASE i.kind WHEN 'CONTRACT' THEN ARRAY['ACCOUNT_OPEN','CONTRACT_SIGN'] ELSE ARRAY['AUTODEBIT_AUTHORIZE'] END) p
 WHERE (s.tenant_id,s.client_id,s.instrument_id)=(i.tenant_id,i.client_id,i.id) AND s.signer_identity=p.identity
   AND (i.kind='CONTRACT' OR EXISTS (
    SELECT 1 FROM public.client_representation_power_limits l
    WHERE l.tenant_id=i.tenant_id AND l.company_client_id=i.client_id AND l.power_id=s.power_id
      AND l.status='APPROVED' AND l.currency=i.currency AND 'AUTODEBIT_AUTHORIZE'=ANY(l.acts) AND i.max_amount<=l.max_amount
      AND NOT EXISTS (SELECT 1 FROM public.client_representation_power_limits newer WHERE newer.tenant_id=l.tenant_id
        AND newer.power_id=l.power_id AND newer.version>l.version AND newer.status IN ('APPROVED','REVOKED'))))
$$;

CREATE FUNCTION public.business_savings_guard_210()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE i public.business_savings_instruments; current_revision integer; selected_currency text; signer text;
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_IMMUTABLE'; END IF;
 IF TG_TABLE_NAME='business_savings_product_eligibility' THEN
   IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_IMMUTABLE'; END IF;
   IF NOT public.business_savings_actor_210(NEW.tenant_id,NEW.actor_id,'accounts.products.manage') THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_SCOPE'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text||':'||NEW.product_version_id::text,210));
   SELECT coalesce(max(revision),0)+1 INTO current_revision FROM public.business_savings_product_eligibility
     WHERE tenant_id=NEW.tenant_id AND product_version_id=NEW.product_version_id;
   IF NEW.revision<>current_revision THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_STALE'; END IF;
   IF NOT EXISTS (SELECT 1 FROM public.account_product_versions v JOIN public.account_products p
     ON (p.tenant_id,p.id)=(v.tenant_id,v.product_id)
     WHERE (v.tenant_id,v.id)=(NEW.tenant_id,NEW.product_version_id) AND p.product_type='SAVINGS_DEMAND')
     THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_PRODUCT'; END IF;
   NEW.created_at:=statement_timestamp();
   RETURN NEW;
 END IF;
 IF TG_TABLE_NAME='business_savings_signatures' THEN
   IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_IMMUTABLE'; END IF;
   IF NOT public.business_savings_actor_210(NEW.tenant_id,NEW.captured_by,'accounts.open')
     OR NOT public.business_savings_actor_210(NEW.tenant_id,NEW.captured_by,'clients.company.manage') THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_SCOPE'; END IF;
   IF NOT public.business_savings_preparation_210(NEW.tenant_id) THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_POLICY_REQUIRED'; END IF;
   SELECT * INTO i FROM public.business_savings_instruments WHERE (tenant_id,client_id,id)=(NEW.tenant_id,NEW.client_id,NEW.instrument_id) FOR UPDATE;
   IF i.kind IS NULL OR i.status<>'DRAFT' OR i.kind NOT IN ('CONTRACT','MANDATE') THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_TRANSITION'; END IF;
   SELECT identity INTO signer FROM public.business_savings_power_210(NEW.tenant_id,NEW.client_id,NEW.power_id,
      CASE i.kind WHEN 'CONTRACT' THEN ARRAY['ACCOUNT_OPEN','CONTRACT_SIGN'] ELSE ARRAY['AUTODEBIT_AUTHORIZE'] END);
   IF signer IS NULL THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_POWER'; END IF;
   IF NOT EXISTS(SELECT 1 FROM public.client_company_documents WHERE (tenant_id,client_id,id)=(NEW.tenant_id,NEW.client_id,NEW.evidence_id))
     THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_EVIDENCE'; END IF;
   NEW.signer_identity:=signer;
   NEW.captured_at:=statement_timestamp();
   RETURN NEW;
 END IF;
 IF TG_OP='INSERT' THEN
   IF NOT public.business_savings_actor_210(NEW.tenant_id,NEW.prepared_by,'accounts.open')
     OR NOT public.business_savings_actor_210(NEW.tenant_id,NEW.prepared_by,'clients.company.manage') THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_SCOPE'; END IF;
   IF NOT public.business_savings_preparation_210(NEW.tenant_id) THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_POLICY_REQUIRED'; END IF;
   IF NEW.status<>'DRAFT' THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_TRANSITION'; END IF;
   IF NOT EXISTS(SELECT 1 FROM public.clients WHERE (tenant_id,id)=(NEW.tenant_id,NEW.client_id)
      AND party_type='COMPANY' AND NOT is_archived AND NOT is_anonymized) THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_SCOPE'; END IF;
   IF NOT EXISTS(SELECT 1 FROM public.client_company_documents WHERE (tenant_id,client_id,id)=(NEW.tenant_id,NEW.client_id,NEW.evidence_id))
     THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_EVIDENCE'; END IF;
   SELECT v.currency INTO selected_currency FROM public.account_product_versions v JOIN public.account_products p
      ON (p.tenant_id,p.id)=(v.tenant_id,v.product_id)
    WHERE (v.tenant_id,v.id)=(NEW.tenant_id,NEW.product_version_id) AND p.product_type='SAVINGS_DEMAND';
   IF selected_currency IS DISTINCT FROM NEW.currency THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_PRODUCT'; END IF;
   PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text||':'||NEW.series_id::text,210));
   SELECT coalesce(max(revision),0)+1 INTO current_revision FROM public.business_savings_instruments
     WHERE tenant_id=NEW.tenant_id AND series_id=NEW.series_id AND client_id=NEW.client_id
       AND product_version_id=NEW.product_version_id AND kind=NEW.kind;
   IF NEW.revision<>current_revision THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_STALE'; END IF;
   IF NEW.kind='MANDATE' AND (NOT public.business_savings_actor_210(NEW.tenant_id,NEW.prepared_by,'loans.view')
      OR NOT EXISTS (SELECT 1 FROM public.loans
      WHERE (tenant_id,id,client_id,currency)=(NEW.tenant_id,NEW.loan_id,NEW.client_id,NEW.currency)
        AND status IN ('DISBURSED','DEFAULTED'))) THEN
      RAISE EXCEPTION 'BUSINESS_SAVINGS_MANDATE';
   END IF;
   IF NEW.kind='SIGNER' AND NOT public.business_savings_signer_valid_210(NEW) THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_POWER'; END IF;
   NEW.prepared_at:=statement_timestamp();
   RETURN NEW;
 END IF;
 IF NEW.status='REVOKED' THEN
   IF OLD.status<>'APPROVED' OR (to_jsonb(NEW)-ARRAY['status','revoked_by','revoked_at','revoke_reason'])
     IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','revoked_by','revoked_at','revoke_reason']) THEN
      RAISE EXCEPTION 'BUSINESS_SAVINGS_TRANSITION';
   END IF;
   IF NOT public.business_savings_actor_210(NEW.tenant_id,NEW.revoked_by,'accounts.approve')
     OR NOT public.business_savings_actor_210(NEW.tenant_id,NEW.revoked_by,'clients.company.review') THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_SCOPE'; END IF;
   NEW.revoked_at:=statement_timestamp();
   RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-ARRAY['status','decided_by','decided_at','decision_reason'])
     IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','decided_by','decided_at','decision_reason']) THEN
   RAISE EXCEPTION 'BUSINESS_SAVINGS_IMMUTABLE';
 END IF;
 IF NOT public.business_savings_actor_210(NEW.tenant_id,NEW.decided_by,'accounts.approve')
   OR NOT public.business_savings_actor_210(NEW.tenant_id,NEW.decided_by,'clients.company.review') THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_SCOPE'; END IF;
 IF OLD.status='DRAFT' AND NEW.status IN ('APPROVED','REJECTED') THEN
   IF OLD.prepared_by=NEW.decided_by OR EXISTS (SELECT 1 FROM public.business_savings_signatures
     WHERE (tenant_id,instrument_id,captured_by)=(NEW.tenant_id,NEW.id,NEW.decided_by)) THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_SOD'; END IF;
   IF NEW.status='APPROVED' AND NOT public.business_savings_preparation_210(NEW.tenant_id) THEN
      RAISE EXCEPTION 'BUSINESS_SAVINGS_POLICY_REQUIRED';
   END IF;
   IF NEW.status='APPROVED' AND coalesce(NEW.valid_until,'infinity') < (SELECT (statement_timestamp() AT TIME ZONE timezone)::date FROM public.organizations WHERE id=NEW.tenant_id) THEN
      RAISE EXCEPTION 'BUSINESS_SAVINGS_POWER';
   END IF;
   IF NEW.status='APPROVED' AND (CASE WHEN NEW.kind='SIGNER' THEN NOT public.business_savings_signer_valid_210(NEW)
      ELSE NOT public.business_savings_signatures_ready_210(NEW) END) THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_POWER'; END IF;
   IF NEW.status='APPROVED' AND EXISTS (SELECT 1 FROM public.business_savings_instruments
      WHERE tenant_id=NEW.tenant_id AND series_id=NEW.series_id AND revision>NEW.revision) THEN RAISE EXCEPTION 'BUSINESS_SAVINGS_STALE'; END IF;
 ELSE
   RAISE EXCEPTION 'BUSINESS_SAVINGS_TRANSITION';
 END IF;
 NEW.decided_at:=statement_timestamp();
 RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['business_savings_product_eligibility','business_savings_instruments','business_savings_signatures'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id=(SELECT nullif(current_setting(''app.tenant_id'',true),'''')::uuid))',t);
  EXECUTE format('CREATE POLICY business_savings_read_scope ON public.%I AS RESTRICTIVE USING
   (public.business_savings_actor_210(tenant_id,public.compliance_acting_user_197(),''accounts.view''))',t);
  IF t<>'business_savings_product_eligibility' THEN
   EXECUTE format('CREATE POLICY business_savings_client_scope ON public.%I AS RESTRICTIVE USING (public.rls_client_visible_205(tenant_id,client_id)
      AND public.business_savings_actor_210(tenant_id,public.compliance_acting_user_197(),''clients.view'')
      AND public.business_savings_actor_210(tenant_id,public.compliance_acting_user_197(),''clients.compliance.view''))',t);
  END IF;
  EXECUTE format('CREATE TRIGGER business_savings_guard BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.business_savings_guard_210()',t);
  EXECUTE format('CREATE TRIGGER business_savings_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.business_savings_guard_210()',t);
 END LOOP;
END $$;
INSERT INTO public.schema_migrations(version,name) VALUES(210,'business_savings_foundations');
\endif
COMMIT;
