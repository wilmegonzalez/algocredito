\set ON_ERROR_STOP on

BEGIN;

-- Catálogo mínimo para la API interna. Evita cargar todos los tenants y luego
-- filtrarlos en memoria. No expone clientes, préstamos, pagos ni documentos.
CREATE OR REPLACE FUNCTION internal_platform_tenant_ids_v074(
  p_search text,
  p_status text,
  p_plan text,
  p_trial text,
  p_subscription text,
  p_limit integer,
  p_offset integer
)
RETURNS TABLE (tenant_id uuid, total_count bigint)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  organization record;
  subscription_id uuid;
  subscription_status text;
  plan_code text;
  plan_price numeric;
  trial_status text;
  tenant_status text;
  matched_ids uuid[] := ARRAY[]::uuid[];
  matched_total integer;
  item_index integer;
BEGIN
  FOR organization IN
    SELECT item.id,item.is_active,item.platform_suspended_at
    FROM public.organizations item
    WHERE coalesce(p_search,'')=''
      OR strpos(lower(item.id::text),lower(p_search))>0
      OR strpos(lower(item.name),lower(p_search))>0
      OR strpos(lower(coalesce(item.legal_name,'')),lower(p_search))>0
      OR strpos(lower(CASE WHEN item.tax_id_type='RNC' THEN coalesce(item.tax_id,'') ELSE '' END),lower(p_search))>0
    ORDER BY item.created_at DESC,item.id DESC
  LOOP
    PERFORM set_config('app.tenant_id',organization.id::text,true);
    subscription_id := NULL;
    subscription_status := NULL;
    plan_code := NULL;
    plan_price := NULL;
    SELECT subscription.id,subscription.status::text,plan.code,plan.price_monthly
      INTO subscription_id,subscription_status,plan_code,plan_price
    FROM public.subscriptions subscription
    LEFT JOIN public.plans plan ON plan.id=subscription.plan_id
    WHERE subscription.tenant_id=organization.id
    LIMIT 1;

    SELECT CASE
      WHEN trial.id IS NULL THEN 'NONE'
      WHEN trial.closed_at IS NULL AND trial.ends_at>CURRENT_TIMESTAMP
        AND subscription_status='TRIALING' THEN 'ACTIVE'
      ELSE 'EXPIRED'
    END
      INTO trial_status
    FROM (SELECT 1) seed
    LEFT JOIN LATERAL (
      SELECT period.id,period.ends_at,period.closed_at
      FROM public.subscription_trial_periods period
      WHERE period.tenant_id=organization.id
      ORDER BY period.starts_at DESC,period.id DESC
      LIMIT 1
    ) trial ON true;

    tenant_status := CASE
      WHEN organization.platform_suspended_at IS NOT NULL THEN 'SUSPENDED'
      WHEN NOT organization.is_active OR subscription_id IS NULL THEN 'INACTIVE'
      WHEN subscription_status IN ('PAST_DUE','CANCELED') THEN 'EXPIRED'
      WHEN subscription_status='ACTIVE' AND plan_price<=0 THEN 'EXPIRED'
      ELSE 'ACTIVE'
    END;
    IF (p_status IS NULL OR tenant_status=p_status)
      AND (p_plan IS NULL OR plan_code=p_plan)
      AND (p_trial IS NULL OR trial_status=p_trial)
      AND (p_subscription IS NULL OR coalesce(subscription_status,'NONE')=p_subscription)
    THEN
      matched_ids := array_append(matched_ids,organization.id);
    END IF;
  END LOOP;

  matched_total := cardinality(matched_ids);
  total_count := matched_total;
  IF matched_total=0 OR p_offset>=matched_total THEN
    tenant_id := NULL;
    RETURN NEXT;
    RETURN;
  END IF;
  FOR item_index IN (p_offset+1)..least(matched_total,p_offset+p_limit) LOOP
    tenant_id := matched_ids[item_index];
    RETURN NEXT;
  END LOOP;
END;
$function$;

REVOKE ALL ON FUNCTION internal_platform_tenant_ids_v074(
  text,text,text,text,text,integer,integer
) FROM PUBLIC;

INSERT INTO schema_migrations (version,name)
VALUES (74,'internal_platform_tenant_catalog')
ON CONFLICT (version) DO NOTHING;

COMMIT;
