import type { PoolClient } from 'pg';

export async function createEvidence(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    sessionId: string | null;
    purpose: string;
    method: string | null;
    actorId: string;
    storageKey: string;
    originalName: string;
    mimeType: string;
    extension: string;
    byteSize: number;
    sha256: string;
    malwareScanStatus: string;
  }
) {
  const file = await client.query(
    `INSERT INTO stored_files (
       tenant_id, storage_key, original_name, mime_type, extension,
       byte_size, sha256, malware_scan_status, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING id`,
    [
      input.tenantId,
      input.storageKey,
      input.originalName,
      input.mimeType,
      input.extension,
      input.byteSize,
      input.sha256,
      input.malwareScanStatus,
      input.actorId
    ]
  );
  const attached = input.purpose !== 'PAYMENT';
  const evidence = await client.query(
    `INSERT INTO cash_evidence_documents (
       tenant_id, branch_id, cash_session_id, file_id, purpose, method,
       status, attached_at, created_by
     ) VALUES (
       $1,$2,$3,$4,$5,$6::payment_method,
       CASE WHEN $7::boolean THEN 'ATTACHED' ELSE 'STAGED' END,
       CASE WHEN $7::boolean THEN CURRENT_TIMESTAMP ELSE NULL END,
       $8
     )
     RETURNING
       id,
       branch_id AS "branchId",
       cash_session_id AS "cashSessionId",
       purpose,
       method,
       status,
       created_at AS "createdAt"`,
    [
      input.tenantId,
      input.branchId,
      input.sessionId,
      file.rows[0].id,
      input.purpose,
      input.method,
      attached,
      input.actorId
    ]
  );
  return {
    ...evidence.rows[0],
    originalName: input.originalName,
    mimeType: input.mimeType,
    byteSize: input.byteSize
  };
}

export async function evidenceById(
  client: PoolClient,
  tenantId: string,
  evidenceId: string
) {
  const result = await client.query(
    `SELECT
       evidence.id,
       evidence.branch_id AS "branchId",
       evidence.cash_session_id AS "cashSessionId",
       evidence.payment_id AS "paymentId",
       evidence.purpose,
       evidence.method,
       evidence.status,
       file.storage_key AS "storageKey",
       file.original_name AS "originalName",
       file.mime_type AS "mimeType",
       file.byte_size AS "byteSize",
       file.sha256,
       file.malware_scan_status AS "malwareScanStatus",
       evidence.created_at AS "createdAt"
     FROM cash_evidence_documents AS evidence
     JOIN stored_files AS file
       ON file.tenant_id = evidence.tenant_id
      AND file.id = evidence.file_id
     WHERE evidence.tenant_id = $1
       AND evidence.id = $2
       AND evidence.status <> 'ARCHIVED'`,
    [tenantId, evidenceId]
  );
  return result.rows[0];
}

export async function sessionEvidence(
  client: PoolClient,
  tenantId: string,
  sessionId: string
) {
  const result = await client.query(
    `SELECT
       evidence.id,
       evidence.purpose,
       evidence.method,
       evidence.status,
       evidence.payment_id AS "paymentId",
       file.original_name AS "originalName",
       file.mime_type AS "mimeType",
       file.byte_size AS "byteSize",
       file.malware_scan_status AS "malwareScanStatus",
       evidence.created_at AS "createdAt"
     FROM cash_evidence_documents AS evidence
     JOIN stored_files AS file
       ON file.tenant_id = evidence.tenant_id
      AND file.id = evidence.file_id
     WHERE evidence.tenant_id = $1
       AND evidence.cash_session_id = $2
       AND evidence.status <> 'ARCHIVED'
     ORDER BY evidence.created_at DESC`,
    [tenantId, sessionId]
  );
  return result.rows;
}

export async function attachPaymentEvidence(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    sessionId: string | null;
    paymentId: string;
    actorId: string;
    evidenceIds: string[];
  }
) {
  if (input.evidenceIds.length === 0) return [];
  const result = await client.query(
    `UPDATE cash_evidence_documents
     SET payment_id = $4,
         status = 'ATTACHED',
         attached_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1
       AND id = ANY($5::uuid[])
       AND branch_id = $2
       AND purpose = 'PAYMENT'
       AND status = 'STAGED'
       AND payment_id IS NULL
       AND created_by = $3
       AND (
         ($6::uuid IS NULL AND cash_session_id IS NULL)
         OR cash_session_id = $6::uuid
       )
     RETURNING id`,
    [
      input.tenantId,
      input.branchId,
      input.actorId,
      input.paymentId,
      input.evidenceIds,
      input.sessionId
    ]
  );
  return result.rows.map((row) => row.id as string);
}

export async function validSessionEvidenceCount(
  client: PoolClient,
  input: {
    tenantId: string;
    sessionId: string;
    method: string | null;
    purpose: string;
    evidenceIds: string[];
  }
) {
  if (!input.evidenceIds.length) return 0;
  const result = await client.query(
    `SELECT count(*)::int AS count
     FROM cash_evidence_documents
     WHERE tenant_id = $1
       AND cash_session_id = $2
       AND (
         $3::payment_method IS NULL
         OR method = $3::payment_method
       )
       AND purpose = $4
       AND id = ANY($5::uuid[])
       AND status = 'ATTACHED'`,
    [
      input.tenantId,
      input.sessionId,
      input.method,
      input.purpose,
      input.evidenceIds
    ]
  );
  return result.rows[0].count as number;
}
