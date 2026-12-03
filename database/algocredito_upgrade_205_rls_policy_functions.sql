\set ON_ERROR_STOP on
BEGIN;
SELECT NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = 205) AS apply_205 \gset
\if :apply_205

-- 205: las políticas RLS de 198–204 vuelven a cumplir la regla de 135 sin cambiar qué ve cada usuario.
--
-- La verificación 135 exige que una política lea la sesión una sola vez por consulta (subconsulta
-- escalar) y no fila a fila. Once políticas de empresa de C2–C4 comparaban current_setting sin
-- subconsulta, y trece políticas de alcance usaban EXISTS directamente en la expresión, que 135 no
-- distingue de una lectura por fila. La historia completa no superaba 135 desde la 198: el
-- generador de baselines y una actualización desde la historia fallaban.
--
-- Las de empresa se reescriben con la subconsulta escalar. Las de alcance pasan su EXISTS a una
-- función SQL con permisos del invocador, sin SET ni SECURITY DEFINER: el planificador la incorpora
-- a la consulta y el RLS de la tabla consultada se aplica igual que antes. Mismos nombres, mismo
-- carácter restrictivo, mismo comando. 198–204 y verify 135 no se modifican.

CREATE FUNCTION public.rls_client_visible_205(p_tenant uuid, p_client uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = p_tenant AND c.id = p_client)
$$;
CREATE FUNCTION public.rls_client_active_visible_205(p_tenant uuid, p_client uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.clients c WHERE c.tenant_id = p_tenant AND c.id = p_client
                   AND NOT c.is_archived AND NOT c.is_anonymized)
$$;
CREATE FUNCTION public.rls_risk_assessment_visible_205(p_tenant uuid, p_assessment uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.compliance_risk_assessments a WHERE a.tenant_id = p_tenant AND a.id = p_assessment)
$$;
CREATE FUNCTION public.rls_screening_check_visible_205(p_tenant uuid, p_check uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.compliance_screening_checks s WHERE s.tenant_id = p_tenant AND s.id = p_check)
$$;
CREATE FUNCTION public.rls_screening_pep_visible_205(p_tenant uuid, p_observation uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.compliance_screening_pep p WHERE p.tenant_id = p_tenant AND p.id = p_observation)
$$;
CREATE FUNCTION public.rls_investigation_visible_205(p_tenant uuid, p_investigation uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.compliance_investigations i WHERE i.tenant_id = p_tenant AND i.id = p_investigation)
$$;
CREATE FUNCTION public.rls_program_item_visible_205(p_tenant uuid, p_item uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.compliance_program_items i WHERE i.tenant_id = p_tenant AND i.id = p_item)
$$;
CREATE FUNCTION public.rls_kyc_profile_active_visible_205(p_tenant uuid, p_profile uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.client_compliance_profiles p
                   JOIN public.clients c ON c.tenant_id = p.tenant_id AND c.id = p.client_id
                  WHERE p.tenant_id = p_tenant AND p.id = p_profile AND NOT c.is_archived AND NOT c.is_anonymized)
$$;
CREATE FUNCTION public.rls_regulatory_report_visible_205(p_tenant uuid, p_report uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM public.compliance_regulatory_reports r WHERE r.tenant_id = p_tenant AND r.id = p_report)
$$;

-- Aislamiento de empresa: la sesión se lee una vez por consulta.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['compliance_aml_findings','compliance_aml_reviews','compliance_aml_rules','compliance_aml_runs',
    'compliance_risk_assessment_reviews','compliance_risk_assessments','compliance_screening_checks',
    'compliance_screening_pep','compliance_screening_pep_reviews','compliance_screening_reviews'] LOOP
    EXECUTE format('DROP POLICY tenant_isolation ON public.%I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I USING (tenant_id = (SELECT NULLIF(current_setting(''app.tenant_id'', true), '''')::uuid))', t);
  END LOOP;
END $$;

-- Alcance heredado del cliente, la evaluación, la verificación, la investigación, el informe o el
-- elemento del programa: la misma condición, ahora en una función.
DROP POLICY client_scope_201 ON public.client_company_documents;
CREATE POLICY client_scope_201 ON public.client_company_documents AS RESTRICTIVE
  USING (public.rls_client_visible_205(tenant_id, client_id));
DROP POLICY client_scope_201 ON public.client_company_profiles;
CREATE POLICY client_scope_201 ON public.client_company_profiles AS RESTRICTIVE
  USING (public.rls_client_visible_205(tenant_id, client_id));

DROP POLICY compliance_risk_client_scope ON public.compliance_risk_assessments;
CREATE POLICY compliance_risk_client_scope ON public.compliance_risk_assessments AS RESTRICTIVE
  USING (public.rls_client_active_visible_205(tenant_id, client_id));
DROP POLICY compliance_risk_client_scope ON public.compliance_risk_assessment_reviews;
CREATE POLICY compliance_risk_client_scope ON public.compliance_risk_assessment_reviews AS RESTRICTIVE
  USING (public.rls_risk_assessment_visible_205(tenant_id, assessment_id));

DROP POLICY compliance_screening_client ON public.compliance_screening_checks;
CREATE POLICY compliance_screening_client ON public.compliance_screening_checks AS RESTRICTIVE
  USING (public.rls_client_active_visible_205(tenant_id, client_id));
DROP POLICY compliance_screening_client ON public.compliance_screening_pep;
CREATE POLICY compliance_screening_client ON public.compliance_screening_pep AS RESTRICTIVE
  USING (public.rls_client_active_visible_205(tenant_id, client_id));
DROP POLICY compliance_screening_client ON public.compliance_screening_reviews;
CREATE POLICY compliance_screening_client ON public.compliance_screening_reviews AS RESTRICTIVE
  USING (public.rls_screening_check_visible_205(tenant_id, check_id));
DROP POLICY compliance_screening_client ON public.compliance_screening_pep_reviews;
CREATE POLICY compliance_screening_client ON public.compliance_screening_pep_reviews AS RESTRICTIVE
  USING (public.rls_screening_pep_visible_205(tenant_id, observation_id));

DROP POLICY compliance_kyc_evidence_scope ON public.compliance_evidence;
CREATE POLICY compliance_kyc_evidence_scope ON public.compliance_evidence AS RESTRICTIVE
  USING (target_type NOT LIKE 'KYC_%' OR public.rls_kyc_profile_active_visible_205(tenant_id, target_id));
DROP POLICY c5_evidence_scope ON public.compliance_evidence;
CREATE POLICY c5_evidence_scope ON public.compliance_evidence AS RESTRICTIVE
  USING (target_type <> 'INVESTIGATION' OR public.rls_investigation_visible_205(tenant_id, target_id));
DROP POLICY c7_evidence_scope ON public.compliance_evidence;
CREATE POLICY c7_evidence_scope ON public.compliance_evidence AS RESTRICTIVE
  USING (target_type <> 'PROGRAM_ITEM' OR public.rls_program_item_visible_205(tenant_id, target_id));

DROP POLICY c5_subject ON public.compliance_investigation_events;
CREATE POLICY c5_subject ON public.compliance_investigation_events AS RESTRICTIVE
  USING (public.rls_investigation_visible_205(tenant_id, investigation_id));
DROP POLICY c5_subject ON public.compliance_investigation_triage;
CREATE POLICY c5_subject ON public.compliance_investigation_triage AS RESTRICTIVE
  USING (public.compliance_investigation_subject_202(tenant_id, subject_kind, subject_id)
    AND (investigation_id IS NULL OR public.rls_investigation_visible_205(tenant_id, investigation_id)));

DROP POLICY c6_access ON public.compliance_regulatory_report_events;
CREATE POLICY c6_access ON public.compliance_regulatory_report_events AS RESTRICTIVE
  USING (public.rls_regulatory_report_visible_205(tenant_id, report_id));

INSERT INTO public.schema_migrations(version, name) VALUES (205, 'rls_policy_functions');
\endif
COMMIT;
