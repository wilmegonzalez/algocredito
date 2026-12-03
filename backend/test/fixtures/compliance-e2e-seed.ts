/**
 * Cumplimiento C1 para el E2E (solo con COMPLIANCE_UI_E2E=1).
 *
 * Una segunda persona sintética que revisa y confirma: el propietario propone
 * y ella decide, como exige la separación de funciones. La prueba gratuita
 * admite una sola persona, así que la empresa pasa al plan más bajo (ESSENTIAL,
 * sin módulos opcionales): Cumplimiento funciona igual, no depende del plan.
 */
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { PoolClient } from 'pg';

export async function seedComplianceUi(sql: PoolClient, tenantId: string, ownerId: string, phases: { investigations: boolean; reports: boolean; program: boolean }) {
  // Plan sintético LOCAL_LEGACY, sin proveedor, vínculo ni cobros.
  await sql.query(`UPDATE subscriptions SET plan_id=(SELECT id FROM plans WHERE code='ESSENTIAL'), status='ACTIVE',
    trial_ends_at=NULL, current_period_ends_at=now()+interval '1 month' WHERE tenant_id=$1`, [tenantId]);
  const reviewerId = randomUUID();
  const roleId = randomUUID();
  const reviewer = { username: `cumpl-${randomUUID().slice(0, 8)}`, password: `Cumpl-${randomUUID()}` };
  await sql.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,'Revisora de cumplimiento',$2,$3,$4)`,
    [reviewerId, reviewer.username, `${reviewerId}@example.test`, await bcrypt.hash(reviewer.password, 10)]);
  await sql.query(`INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES($1,$2,'COMPLIANCE_REVIEWER','Revisión de cumplimiento',
    ARRAY['dashboard.view','compliance.view','compliance.profile.approve','compliance.officer.confirm','compliance.policies.approve','clients.view','clients.compliance.view','clients.compliance.review','branches.view-all','notifications.view']::text[])`,
  [roleId, tenantId]);
  await sql.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'CUSTOM',$3)`, [tenantId, reviewerId, roleId]);
  const riskClientId = randomUUID();
  const operationalPolicy = randomUUID();
  await sql.query(`INSERT INTO tenant_policy_versions(id,tenant_id,version,config,config_hash,change_reason)
    SELECT $1,$2,coalesce(max(version),0)+1,'{}',encode(digest('{}','sha256'),'hex'),'Semilla sintética C2'
    FROM tenant_policy_versions WHERE tenant_id=$2`, [operationalPolicy,tenantId]);
  await sql.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,approval_status,status,policy_version_id,
    policy_snapshot,origin_branch_id,servicing_branch_id)
    SELECT $1,$2,'Cliente','Riesgo','8095550130',$3,'APPROVED','ACTIVE',$4,'{}',id,id FROM branches
    WHERE tenant_id=$2 AND is_main`, [riskClientId,tenantId,ownerId,operationalPolicy]);
  await sql.query(`INSERT INTO client_compliance_profiles(tenant_id,client_id,version,nationality,residence_country,pep_status,
    economic_activity,source_of_funds,expected_monthly_band,risk_rating,due_diligence_level,next_review_on,prepared_by)
    VALUES($1,$2,1,'DO','DO','NOT_PEP','Comercio','BUSINESS','UP_TO_25K','LOW','STANDARD',current_date + 20,$3)`,
    [tenantId,riskClientId,ownerId]);
  await sql.query(`INSERT INTO conflict_declarations(tenant_id,user_id,version,statement,valid_until)
    VALUES($1,$2,1,'NO_RELEVANT_RELATIONSHIPS',current_date + 30)`, [tenantId,reviewerId]);
  if (phases.program) {
    await sql.query("UPDATE roles SET permissions=permissions||ARRAY['compliance.program.manage']::text[] WHERE (tenant_id,id)=($1,$2)",
      [tenantId,roleId]);
  }
  if (phases.investigations || phases.reports) {
    await sql.query("UPDATE subscriptions SET plan_id=(SELECT id FROM plans WHERE code='ENTERPRISE') WHERE tenant_id=$1",[tenantId]);
    const confirmerId = randomUUID();
    await sql.query("UPDATE roles SET permissions=permissions||$3::text[] WHERE (tenant_id,id)=($1,$2)",
      [tenantId,roleId,['compliance.investigations.view','compliance.investigations.manage','compliance.screening.view','compliance.screening.run']]);
    await sql.query("INSERT INTO users(id,name,username,email,password_hash) VALUES($1,'Confirmación de prueba',$2,$3,'unused')",
      [confirmerId,`c5-${confirmerId}`,`${confirmerId}@example.test`]);
    await sql.query("INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'CUSTOM',$3)",[tenantId,confirmerId,roleId]);
    await sql.query("SELECT set_config('app.compliance_actor',$1,true)",[ownerId]);
    const designation = (await sql.query<{id:string}>(`INSERT INTO compliance_officer_designations
      (tenant_id,user_id,designation_role,basis,valid_from,proposed_by,idempotency_key,request_hash)
      VALUES($1,$2,'PRINCIPAL','Designación sintética aprobada',current_date-1,$3,gen_random_uuid(),repeat('1',64)) RETURNING id`,
      [tenantId,reviewerId,ownerId])).rows[0]!;
    await sql.query("SELECT set_config('app.compliance_actor',$1,true)",[confirmerId]);
    await sql.query(`UPDATE compliance_officer_designations SET status='ACTIVE',confirmed_by=$3,
      confirmed_at=statement_timestamp() WHERE (tenant_id,id)=($1,$2)`,[tenantId,designation.id,confirmerId]);
    await sql.query("SELECT set_config('app.compliance_actor',$1,true)",[reviewerId]);
    await sql.query(`INSERT INTO compliance_screening_checks
      (tenant_id,client_id,actor_id,request_id,request_hash,coverage,candidates,incomplete)
      VALUES($1,$2,$3,gen_random_uuid(),repeat('2',64),'{"versions":["lista-sintetica"]}',
        '[{"name":"Coincidencia sintética de prueba"}]',false)`,[tenantId,riskClientId,reviewerId]);
    if (phases.reports) {
      const as=async(user:string)=>sql.query("SELECT set_config('app.compliance_actor',$1,true)",[user]);
      await sql.query("SELECT set_config('app.branch_scope_enabled','true',true),set_config('app.branch_all','true',true)");
      await sql.query(`UPDATE roles SET permissions=permissions||ARRAY['compliance.investigations.decide',
        'compliance.reports.view','compliance.reports.prepare','compliance.reports.approve','compliance.reports.export']::text[]
        WHERE (tenant_id,id)=($1,$2)`,[tenantId,roleId]);
      await sql.query(`INSERT INTO conflict_declarations(tenant_id,user_id,version,statement,valid_until)
        VALUES($1,$2,1,'NO_RELEVANT_RELATIONSHIPS',current_date + 30)`,[tenantId,confirmerId]);
      await as(ownerId);
      const alternate=(await sql.query<{id:string}>(`INSERT INTO compliance_officer_designations
        (tenant_id,user_id,designation_role,basis,valid_from,proposed_by,idempotency_key,request_hash)
        VALUES($1,$2,'ALTERNATE','Designación sintética independiente',current_date-1,$3,gen_random_uuid(),repeat('3',64)) RETURNING id`,
        [tenantId,confirmerId,ownerId])).rows[0]!;
      await as(reviewerId);
      await sql.query(`UPDATE compliance_officer_designations SET status='ACTIVE',confirmed_by=$3
        WHERE (tenant_id,id)=($1,$2)`,[tenantId,alternate.id,reviewerId]);
      await as(ownerId);
      const policy=(await sql.query<{id:string}>(`INSERT INTO compliance_policies(tenant_id,code,category,created_by)
        VALUES($1,'C5-INVESTIGATION-PROCEDURE','GOVERNANCE',$2) RETURNING id`,[tenantId,ownerId])).rows[0]!;
      const version=(await sql.query<{id:string}>(`INSERT INTO compliance_policy_versions
        (tenant_id,policy_id,version,title,summary,content,effective_from,prepared_by,idempotency_key,request_hash)
        VALUES($1,$2,1,'Procedimiento sintético','Escalamiento de prueba','{"schema":"investigation-procedure-v1","actions":["ESCALATE"],"severities":{},"allowDeadline":false}',
        current_date-1,$3,gen_random_uuid(),repeat('4',64)) RETURNING id`,[tenantId,policy.id,ownerId])).rows[0]!;
      const file=(await sql.query<{id:string}>(`INSERT INTO stored_files(tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by)
        VALUES($1,$2,'politica.pdf','application/pdf','pdf',7,repeat('5',64),'CLEAN',$3) RETURNING id`,
        [tenantId,`${tenantId}/aa/${randomUUID()}.pdf`,ownerId])).rows[0]!;
      await sql.query(`INSERT INTO compliance_evidence(tenant_id,target_type,target_id,file_id,sha256,title,uploaded_by,idempotency_key)
        VALUES($1,'POLICY_VERSION',$2,$3,repeat('5',64),'Acta sintética',$4,gen_random_uuid())`,[tenantId,version.id,file.id,ownerId]);
      await as(confirmerId);
      await sql.query(`UPDATE compliance_policy_versions SET status='APPROVED',decided_by=$3,decision_reason='Validación de prueba independiente'
        WHERE (tenant_id,id)=($1,$2)`,[tenantId,version.id,confirmerId]);
      await as(reviewerId);
      const investigation=randomUUID();
      await sql.query(`INSERT INTO compliance_investigations(tenant_id,id,subject_kind,subject_id,title,created_by)
        VALUES($1,$2,'CLIENT',$3,'Investigación para ROS de prueba',$4)`,[tenantId,investigation,riskClientId,reviewerId]);
      await sql.query(`INSERT INTO compliance_investigation_triage(tenant_id,id,source,source_id,candidate,revision,investigation_id,reason,actor_id)
        SELECT tenant_id,gen_random_uuid(),'SCREENING',id,0,0,$2,'Vinculación de prueba',$3
        FROM compliance_screening_checks WHERE (tenant_id,client_id)=($1,$4)`,[tenantId,investigation,reviewerId,riskClientId]);
      const proposalId=randomUUID();
      await sql.query(`INSERT INTO compliance_investigation_events(tenant_id,id,investigation_id,revision,action,reason,payload,actor_id)
        VALUES($1,$2,$3,0,'PROPOSE','Escalamiento sintético','{"decision":"ESCALATE"}',$4)`,[tenantId,proposalId,investigation,reviewerId]);
      await as(confirmerId);
      await sql.query(`INSERT INTO compliance_investigation_events(tenant_id,id,investigation_id,revision,action,reason,payload,actor_id)
        VALUES($1,gen_random_uuid(),$2,1,'CONFIRM','Confirmación independiente',jsonb_build_object('proposalId',$3::uuid),$4)`,
        [tenantId,investigation,proposalId,confirmerId]);
      await as(reviewerId);
    }
  }
  return { riskClientId, reviewer, reviewerName: 'Revisora de cumplimiento' };
}
