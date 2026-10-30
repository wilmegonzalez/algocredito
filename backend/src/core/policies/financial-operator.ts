import type {PoolClient} from 'pg';

/** Legal metadata only. Never resolves money, tenant, permissions or a second ledger. */
export async function financialOperatorOverview(client:PoolClient,tenantId:string,includeHistory=false){
 const current=(await client.query(`SELECT v.version,v.source,v.entity_type AS "entityType",v.tax_id_type AS "taxIdType",
  v.tax_id AS "taxId",v.legal_name AS "legalName",v.institution_link_id AS "linkId",(SELECT created_at FROM tenant_operator_versions first_version WHERE first_version.tenant_id=$1 ORDER BY version LIMIT 1) AS "fixedAt",
  financial_operator_active_177($1) AS active,financial_operator_accounts_ready_177($1) AS "accountsReady",
  NOT EXISTS(SELECT 1 FROM fiscal_tax_profiles f WHERE f.tenant_id=$1 AND f.status='ACTIVE'
   AND (f.taxpayer_id IS DISTINCT FROM v.tax_id OR f.taxpayer_id_type IS DISTINCT FROM v.tax_id_type OR f.taxpayer_kind<>v.entity_type)) AS "fiscalIdentityCompatible"
  FROM tenant_operator_versions v WHERE v.tenant_id=$1 ORDER BY v.version DESC LIMIT 1`,[tenantId])).rows[0]??null;
 const history=includeHistory?(await client.query(`SELECT version,legal_name AS "legalName",origin,reason,created_at AS "createdAt"
  FROM tenant_operator_versions WHERE tenant_id=$1 ORDER BY version DESC`,[tenantId])).rows:[];
 return {current,history};
}

/** New receipts for an existing loan retain that loan's creditor identity. */
export async function financialLoanIssuer(client:PoolClient,tenantId:string,loanId:string){
 const row=(await client.query<{identity:{name:string;legalName:string|null;taxId:string|null;taxIdType?:string|null}|null;originalType:string|null}>(
  `SELECT financial_loan_issuer_177($1,$2) AS identity,
   (SELECT tax_id_type FROM tenant_operator_versions WHERE tenant_id=$1 ORDER BY version LIMIT 1) AS "originalType"`,[tenantId,loanId])).rows[0];
 return row?.identity ? {...row.identity,taxIdType:row.identity.taxIdType??row.originalType} : null;
}

/** Setup is not savings activation: own lending and an unused fiscal configuration remain optional. */
export async function financialOperatorSetupReady(client:PoolClient,tenantId:string):Promise<boolean>{
 const result=await client.query<{ready:boolean}>(`SELECT coalesce((
  SELECT (v.source='DIRECT' OR financial_operator_active_177($1)) AND NOT EXISTS(
   SELECT 1 FROM fiscal_tax_profiles f WHERE f.tenant_id=$1 AND f.status='ACTIVE'
    AND (f.taxpayer_id IS DISTINCT FROM v.tax_id OR f.taxpayer_id_type IS DISTINCT FROM v.tax_id_type OR f.taxpayer_kind<>v.entity_type))
  FROM tenant_operator_versions v WHERE v.tenant_id=$1 ORDER BY v.version DESC LIMIT 1),
  NOT EXISTS(SELECT 1 FROM account_institution_links WHERE tenant_id=$1 AND status IN ('PENDING_REVIEW','APPROVED'))) AS ready`,[tenantId]);
 return result.rows[0]?.ready===true;
}
