import { BUSINESS_SAVINGS_POLICY_CODE, businessSavingsPolicy } from '../compliance/business-savings-policy.js';
import { fail, withCompliance } from '../compliance/compliance-context.js';

export { withCompliance };

type Db = Parameters<Parameters<typeof withCompliance>[1]>[0];

export async function policy(db: Db, tenant: string) {
  const row = (await db.query<{ id: string; version: number; content: string }>(`
    SELECT v.id,v.version,v.content FROM compliance_policy_versions v
    JOIN compliance_policies p ON (p.tenant_id,p.id)=(v.tenant_id,v.policy_id)
    JOIN organizations o ON o.id=v.tenant_id
    WHERE v.tenant_id=$1 AND p.code=$2 AND p.category='GOVERNANCE' AND v.status='APPROVED'
      AND v.effective_from<=(statement_timestamp() AT TIME ZONE o.timezone)::date
      AND coalesce(v.review_due_on,'infinity')>=(statement_timestamp() AT TIME ZONE o.timezone)::date
    ORDER BY v.effective_from DESC,v.version DESC LIMIT 1`, [tenant, BUSINESS_SAVINGS_POLICY_CODE])).rows[0];
  if (!row) return null;
  try {
    const parsed = businessSavingsPolicy.safeParse(JSON.parse(row.content));
    return parsed.success ? { version: row.version, id: row.id, ...parsed.data } : null;
  } catch { return null; }
}
export async function preparation(db: Db, tenant: string) {
  if (!(await policy(db, tenant))?.preparationEnabled) {
    fail(409, 'BUSINESS_SAVINGS_POLICY_REQUIRED', 'La política vigente debe autorizar la preparación del expediente.');
  }
}
export async function product(db: Db, tenant: string, versionId: string) {
  const result = (await db.query(`SELECT p.id AS "productId",v.name,p.status,v.id,v.version,v.currency,v.requires_affiliation AS "requiresAffiliation",
      p.current_version=v.version AS current, coalesce(e.party_types,ARRAY['PERSON']) AS "partyTypes",coalesce(e.revision,0) AS revision
    FROM account_product_versions v JOIN account_products p ON (p.tenant_id,p.id)=(v.tenant_id,v.product_id)
    LEFT JOIN LATERAL (SELECT party_types,revision FROM business_savings_product_eligibility
      WHERE tenant_id=v.tenant_id AND product_version_id=v.id ORDER BY revision DESC LIMIT 1) e ON true
    WHERE v.tenant_id=$1 AND v.id=$2 AND p.product_type='SAVINGS_DEMAND'`, [tenant, versionId])).rows[0];
  if (!result) fail(404, 'BUSINESS_SAVINGS_PRODUCT', 'Versión de ahorro no encontrada.');
  return result;
}

