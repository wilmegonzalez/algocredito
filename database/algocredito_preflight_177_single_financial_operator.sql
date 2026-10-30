-- Preflight177: solo lectura; nunca reasigna obligaciones ni corrige identidades.
\set ON_ERROR_STOP on
DO $$ BEGIN
 IF (SELECT max(version) FROM public.schema_migrations)<176 THEN RAISE EXCEPTION 'Preflight177 requires176';END IF;
 PERFORM public.customer_accounts_schema_contract_176();
 IF NOT EXISTS(SELECT 1 FROM schema_migrations WHERE version>=177)
  AND to_regclass('public.tenant_operator_versions') IS NOT NULL
 THEN RAISE EXCEPTION 'Preflight177 objects outside migration ledger';END IF;
END $$;

-- Una identidad histórica contradictoria requiere revisión, nunca una corrección
-- automática. Solo se leen claves que identifican al emisor/acreedor, no terceros.
DO $$
DECLARE org record;tab text;col text;conflict boolean;old_tenant text:=current_setting('app.tenant_id',true);
 old_branch text:=current_setting('app.branch_all',true);
BEGIN
 IF EXISTS(SELECT 1 FROM schema_migrations WHERE version>=177) THEN RETURN;END IF;
 PERFORM set_config('app.branch_all','true',true);
 FOR org IN SELECT id,tax_id FROM organizations LOOP
  PERFORM set_config('app.tenant_id',org.id::text,true);
  FOR tab,col IN SELECT * FROM (VALUES
   ('loans','policy_snapshot'),('loan_contracts','terms_snapshot'),('payment_receipts','snapshot'),
   ('customer_account_vouchers','snapshot'),('customer_account_withdrawal_vouchers','snapshot'),
   ('customer_account_transfer_vouchers','snapshot'),('customer_account_loan_payment_vouchers','snapshot'),
   ('customer_account_operation_vouchers','snapshot'),('customer_account_interest_vouchers','snapshot'),
   ('customer_account_statements','snapshot')) AS sources(t,c) LOOP
   EXECUTE format($q$SELECT EXISTS(SELECT 1 FROM %I WHERE tenant_id=$1
    AND nullif(regexp_replace(coalesce(%I#>>'{company,taxId}',%I->>'companyTaxId',%I->>'taxId'),'[^0-9]','','g'),'') IS NOT NULL
    AND regexp_replace(coalesce(%I#>>'{company,taxId}',%I->>'companyTaxId',%I->>'taxId'),'[^0-9]','','g')
      IS DISTINCT FROM regexp_replace($2,'[^0-9]','','g'))$q$,tab,col,col,col,col,col,col)
    INTO conflict USING org.id,org.tax_id;
   IF conflict THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_HISTORICAL_IDENTITY_REVIEW_REQUIRED: tenant %, source %',org.id,tab;END IF;
  END LOOP;
  -- La identidad histórica de una apertura también procede de su habilitación,
  -- aunque todavía no haya depósito/MOV ni saldo. Una declaración representada
  -- usada o un sobre firmado de otra entidad impiden fijar al suscriptor actual.
  IF EXISTS(SELECT 1 FROM customer_accounts a
   LEFT JOIN LATERAL(SELECT d.action,d.tax_id FROM account_type_declarations d
    WHERE d.tenant_id=a.tenant_id AND d.product_type=a.product_type AND d.action<>'DRAFT'
     AND d.created_at<=coalesce(a.activated_at,a.requested_at) ORDER BY d.version DESC LIMIT 1) d ON true
   LEFT JOIN LATERAL(SELECT x.action,x.legal_id_number FROM account_signed_authorizations x
    WHERE x.tenant_id=a.tenant_id AND x.regulatory_class='DEPOSIT_TAKING'
     AND x.imported_at<=coalesce(a.activated_at,a.requested_at) ORDER BY x.sequence DESC LIMIT 1) x ON true
   WHERE a.tenant_id=org.id AND (
    d.action='ENABLED' AND regexp_replace(d.tax_id,'[^0-9]','','g') IS DISTINCT FROM regexp_replace(org.tax_id,'[^0-9]','','g')
    OR d.action IS NULL AND x.action IN ('GRANTED','REINSTATED')
     AND regexp_replace(x.legal_id_number,'[^0-9]','','g') IS DISTINCT FROM regexp_replace(org.tax_id,'[^0-9]','','g')))
  THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_HISTORICAL_IDENTITY_REVIEW_REQUIRED: tenant %, account authority',org.id;END IF;
  IF EXISTS(SELECT 1 FROM fiscal_tax_profiles WHERE tenant_id=org.id
    AND regexp_replace(taxpayer_id,'[^0-9]','','g') IS DISTINCT FROM regexp_replace(org.tax_id,'[^0-9]','','g'))
  THEN RAISE EXCEPTION 'FINANCIAL_OPERATOR_HISTORICAL_IDENTITY_REVIEW_REQUIRED: tenant %, fiscal profile',org.id;END IF;
 END LOOP;
 PERFORM set_config('app.tenant_id',coalesce(old_tenant,''),true);PERFORM set_config('app.branch_all',coalesce(old_branch,''),true);
END $$;
