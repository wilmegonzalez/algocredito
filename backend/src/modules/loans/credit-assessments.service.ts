import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { selectedBranchId } from '../branches/branch-access.service.js';
import { assessmentClientIncome, canReadAssessmentIncome, clientIncomeAvailable } from '../customers/client-income.service.js';
import { loansRepository } from './loans.repository.js';
import {
  buildCreditIndicators, creditAssessmentInput, fingerprint, verifiedCreditScenario,
  type CreditAssessmentInput, type CreditScenario, type EvaluatedLoanTerms
} from './credit-assessment-snapshot.js';

const notFound = { status: 404, code: 'CREDIT_ASSESSMENT_NOT_FOUND', message: 'No se encontró el préstamo o la evaluación solicitada.' };
const conflict = { status: 409, code: 'CREDIT_ASSESSMENT_CONFLICT',
  message: 'La evaluación ya cambió. Consulta la última versión antes de volver a guardar.' };
const invalidScenario = { status: 400, code: 'CREDIT_SCENARIO_INVALID', message: 'Revisa los escenarios incluidos y selecciona cada uno una sola vez.' };
const positiveVersion = z.coerce.number().int().min(1).max(2147483647);
const pageNumber = z.coerce.number().int().min(1).max(100000).default(1);
const pageSize = 15;
const headerSql = `version, author_name AS "authorName", recorded_at AS "recordedAt", reason,
  snapshot_sha256 AS "sha256", snapshot->'indicators'->>'status' AS "status", (snapshot->'loan'->>'termsRevision')::int AS "termsRevision"`;

async function assessmentScope(db: PoolClient, req: Request): Promise<void> {
  await db.query(`SELECT set_config('app.credit_assessment_actor',$1,true),
                         set_config('app.credit_assessment_portfolio',$2,true)`,
  [authOf(req).userId, assignedPortfolioOnly(req) ? 'assigned' : 'all']);
}

async function visibleLoan(db: PoolClient, req: Request, loanId: string, writing = false) {
  const auth = authOf(req);
  const result = await db.query<EvaluatedLoanTerms & { branchId: string; recordedDate: string; clientId: string }>(
    `SELECT l.terms_revision AS "termsRevision", l.product_id AS "productId", l.currency,
       l.principal::float, l.annual_interest_rate::float AS "annualInterestRate",
       l.installment_count AS "installmentCount", l.frequency,
       coalesce(l.first_payment_date,l.planned_first_payment_date)::text AS "firstPaymentDate",
       l.servicing_branch_id AS "branchId", l.client_id AS "clientId",
       (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date::text AS "recordedDate"
     FROM loans l JOIN organizations o ON o.id=l.tenant_id
     WHERE l.tenant_id=$1 AND l.id=$2 AND (NOT $3 OR l.assigned_to=$4)
       AND ($5::uuid IS NULL OR l.servicing_branch_id=$5)
     ${writing ? 'FOR SHARE OF l' : ''}`,
    [auth.tenantId, loanId, assignedPortfolioOnly(req), auth.userId, selectedBranchId(req)]);
  if (!result.rows[0]) throw notFound;
  return result.rows[0];
}

async function visibleAssessment<T extends {
  snapshot: { profileIncome?: unknown; entries: CreditAssessmentInput['entries']; indicators: ReturnType<typeof buildCreditIndicators>; documents?: unknown };
}>(db: PoolClient, req: Request, clientId: string, row: T): Promise<T> {
  const snapshot = { ...row.snapshot };
  if (!hasPermission(authOf(req), 'loans.contracts.view')) delete snapshot.documents;
  if (snapshot.profileIncome && !await canReadAssessmentIncome(db, req, clientId)) {
    delete snapshot.profileIncome;
    snapshot.entries = snapshot.entries.filter(entry => entry.kind !== 'income');
    snapshot.indicators = {
      ...snapshot.indicators,
      budgets: snapshot.indicators.budgets.map(budget => ({ ...budget, income: null, available: null })),
      comparison: null
    };
  }
  return { ...row, snapshot };
}

/** Se llama dentro de la transacción de alta o dentro de la actualización independiente del expediente. */
export async function recordCreditAssessment(db: PoolClient, req: Request, loanId: string, input: CreditAssessmentInput) {
  const auth = authOf(req);
  await assessmentScope(db, req);
  // FOR SHARE mantiene los términos y el alcance estables durante la escritura.
  const { branchId, recordedDate, clientId, ...terms } = await visibleLoan(db, req, loanId, true);
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`loan-credit-assessment:${auth.tenantId}:${loanId}`]);
  const requestHash = fingerprint(input);
  const replay = (await db.query(
    `SELECT ${headerSql}, snapshot, request_hash, author_id
       FROM loan_credit_assessments WHERE tenant_id=$1 AND loan_id=$2 AND idempotency_key=$3`,
    [auth.tenantId, loanId, input.idempotencyKey])).rows[0];
  if (replay) {
    if (replay.request_hash !== requestHash || replay.author_id !== auth.userId) throw conflict;
    const { request_hash: _hash, author_id: _actor, ...existing } = replay;
    return { created: false, assessment: await visibleAssessment(db, req, clientId, existing) };
  }
  const last = (await db.query(
    `SELECT version, snapshot FROM loan_credit_assessments WHERE tenant_id=$1 AND loan_id=$2
     ORDER BY version DESC LIMIT 1`, [auth.tenantId, loanId])).rows[0];
  if ((last?.version ?? 0) !== input.expectedVersion) throw conflict;

  const scenarios = input.scenarios.map(scenario => {
    if ('capture' in scenario) return verifiedCreditScenario(scenario.capture, auth);
    const previous: CreditScenario | undefined = last?.snapshot.scenarios[scenario.previousIndex];
    if (!previous) throw invalidScenario;
    return previous;
  });
  if (new Set(scenarios.map(({ capturedAt: _at, ...scenario }) => fingerprint(scenario))).size !== scenarios.length) {
    throw invalidScenario;
  }
  let documents: { id: string; title: string; version: number; sha256: string }[] = [];
  if (input.documentIds.length) {
    if (!hasPermission(auth, 'loans.contracts.view')) {
      throw { status: 403, code: 'CREDIT_ASSESSMENT_DOCUMENT_PERMISSION', message: 'No tienes permiso para vincular los documentos del préstamo.' };
    }
    documents = (await db.query<typeof documents[number]>(
      `SELECT id, title, version, integrity_sha256 AS sha256 FROM loan_supporting_documents
       WHERE tenant_id=$1 AND loan_id=$2 AND id=ANY($3::uuid[]) ORDER BY id FOR SHARE`,
      [auth.tenantId, loanId, input.documentIds])).rows;
    if (documents.length !== input.documentIds.length) {
      throw { status: 400, code: 'CREDIT_ASSESSMENT_DOCUMENT_INVALID', message: 'Alguno de los anexos no pertenece al expediente.' };
    }
  }
  const selected = input.selectedScenario === null ? undefined : scenarios[input.selectedScenario];
  let entries = input.entries;
  if (!input.profileIncomeRef && (hasPermission(auth, 'clients.income.view') || entries.some(entry => entry.kind === 'income'))
      && await clientIncomeAvailable(db)) {
    const { rows } = await db.query(
      "SELECT 1 FROM clients WHERE tenant_id=$1 AND id=$2 AND party_type='COMPANY'", [auth.tenantId, clientId]);
    if (!rows.length) {
      throw { status: 400, code: 'CLIENT_INCOME_FROM_PROFILE', message: 'Consulta el sueldo desde el perfil del cliente antes de guardar.' };
    }
  }
  let profileIncome;
  if (input.profileIncomeRef) {
    if (input.profileIncomeRef.clientId !== clientId) throw conflict;
    if (entries.some(entry => entry.kind === 'income')) {
      throw { status: 400, code: 'CLIENT_INCOME_FROM_PROFILE', message: 'Actualiza el sueldo en el perfil del cliente.' };
    }
    profileIncome = await assessmentClientIncome(db, req, clientId, input.profileIncomeRef.version);
    if (profileIncome?.monthlyAmount && profileIncome.currency) {
      entries = [{ kind: 'income', currency: profileIncome.currency, amount: Number(profileIncome.monthlyAmount) }, ...entries];
    }
  }
  const snapshot = {
    format: 1, loan: terms, branchId, entries,
    ...(profileIncome ? { profileIncome } : {}),
    reviewDate: input.reviewDate, sources: input.sources, observations: input.observations,
    indicators: buildCreditIndicators({ ...input, entries }, selected, terms, recordedDate),
    scenarios, selectedScenario: input.selectedScenario, documents
  };
  const version = input.expectedVersion + 1;
  const result = await db.query(
    `INSERT INTO loan_credit_assessments
       (tenant_id,loan_id,version,author_id,author_name,reason,idempotency_key,request_hash,snapshot)
     VALUES ($1,$2,$3,$4,(SELECT name FROM users WHERE id=$4),$5,$6,$7,$8)
     RETURNING ${headerSql}, snapshot`,
    [auth.tenantId, loanId, version, auth.userId, input.reason, input.idempotencyKey, requestHash, snapshot]);
  const assessment = result.rows[0];
  await audit(db, auth.tenantId, auth.userId, 'LOAN_CREDIT_ASSESSMENT_RECORDED', 'loan', loanId, {
    version, termsRevision: terms.termsRevision, snapshotSha256: assessment.sha256, servicingBranchId: branchId
  });
  return { created: true, assessment: await visibleAssessment(db, req, clientId, assessment) };
}

export const postCreditAssessment: RequestHandler = async (req, res, next) => {
  try {
    const loanId = uuid.parse(req.params.id);
    const input = creditAssessmentInput.parse(req.body);
    const result = await loansRepository.withTenant(authOf(req).tenantId, db => recordCreditAssessment(db, req, loanId, input));
    res.status(result.created ? 201 : 200).json(result.assessment);
  } catch (error) { next(error); }
};

export const listCreditAssessments: RequestHandler = async (req, res, next) => {
  try {
    const loanId = uuid.parse(req.params.id);
    const page = pageNumber.parse(req.query.page);
    const tenantId = authOf(req).tenantId;
    const output = await loansRepository.withTenant(tenantId, async db => {
      await visibleLoan(db, req, loanId);
      await assessmentScope(db, req);
      const versions = (await db.query(
        `SELECT ${headerSql} FROM loan_credit_assessments WHERE tenant_id=$1 AND loan_id=$2
         ORDER BY version DESC LIMIT $3 OFFSET $4`, [tenantId, loanId, pageSize + 1, (page - 1) * pageSize])).rows;
      return { items: versions.slice(0, pageSize), hasMore: versions.length > pageSize };
    });
    res.json(output);
  } catch (error) { next(error); }
};

export const getCreditAssessment: RequestHandler = async (req, res, next) => {
  try {
    const loanId = uuid.parse(req.params.id);
    const version = positiveVersion.parse(req.params.version);
    const tenantId = authOf(req).tenantId;
    const assessment = await loansRepository.withTenant(tenantId, async db => {
      const { clientId } = await visibleLoan(db, req, loanId);
      await assessmentScope(db, req);
      const row = (await db.query(
        `SELECT ${headerSql}, snapshot FROM loan_credit_assessments WHERE tenant_id=$1 AND loan_id=$2 AND version=$3`,
        [tenantId, loanId, version])).rows[0];
      if (!row) throw notFound;
      return visibleAssessment(db, req, clientId, row);
    });
    res.json(assessment);
  } catch (error) { next(error); }
};
