import type { PoolClient } from 'pg';
import type { AmlConfiguration } from './aml-rules.js';

export const amlBatchSize=40;

export interface AmlSlice {
  tenantId:string;
  day:string;
  cutoff:string;
  after:string|null;
  rule:AmlConfiguration;
}

interface Finding {
  subject_kind:'CLIENT'|'BRANCH';
  subject_id:string;
  measurements: Record<string,unknown>;
  evidence: Record<string,unknown>[];
}

/**
 * Calendar windows use the operational date. The input cutoff includes reversals
 * known when the run started. Original amounts and dates are read as numeric/date.
 */
export async function evaluateAmlSlice(db:PoolClient, input:AmlSlice) {
  const config=input.rule;
  const result=await db.query<{after_key:string; subjects:number; findings:Finding[]}>(`
    WITH qualifying AS NOT MATERIALIZED (
      SELECT v.*,v.subject_kind||':'||v.subject_id::text AS subject_key FROM compliance_aml_operations v
       WHERE v.tenant_id=$1 AND v.kind=ANY($6::text[]) AND v.currency=$5
         AND ($7::text IS NULL OR v.channel=$7)
         AND v.recorded_at<=$4::timestamptz AND (v.reversed_at IS NULL OR v.reversed_at>$4::timestamptz)
         AND ($8::text<>'PREPAYMENT' OR v.prepayment)
         AND ($8<>'THIRD_PARTY' OR v.third_party IS TRUE)
         AND ($8<>'STRUCTURING' OR v.amount<$10::numeric)
         AND (($8 NOT IN ('PREPAYMENT','THIRD_PARTY') AND $16::text IS DISTINCT FROM 'SINGLE') OR v.amount >= $9::numeric)
         AND ($8<>'PROFILE_DEVIATION' OR v.subject_kind='CLIENT')
    ), subjects AS MATERIALIZED (
      SELECT DISTINCT subject_key COLLATE "C" AS subject_key,subject_kind,subject_id FROM qualifying
       WHERE day=$2::date AND (subject_key COLLATE "C") > coalesce($3::text,'')
       ORDER BY subject_key LIMIT $15
    ), aggregates AS (
      SELECT s.subject_key,s.subject_kind,s.subject_id,
        count(*) FILTER(WHERE q.day BETWEEN $2::date-$12::int+1 AND $2::date) AS count_new,
        sum(q.amount) FILTER(WHERE q.day BETWEEN $2::date-$12::int+1 AND $2::date) AS sum_new,
        sum(q.amount) FILTER(WHERE q.day BETWEEN $2::date-2*$12::int+1 AND $2::date-$12::int) AS sum_previous,
        max(q.amount) FILTER(WHERE q.day BETWEEN $2::date-$12::int+1 AND $2::date) AS max_new
      FROM subjects s JOIN qualifying q ON (s.subject_kind,s.subject_id)=(q.subject_kind,q.subject_id)
      WHERE q.day BETWEEN $2::date-(CASE WHEN $8='ACTIVITY_SPIKE' THEN 2 ELSE 1 END)*$12::int+1 AND $2::date
      GROUP BY 1,2,3
    ), matches AS (
      SELECT a.*,p.profile_id,p.band,($14::jsonb->>p.band)::numeric AS profile_limit
      FROM aggregates a LEFT JOIN LATERAL (
        SELECT k.id AS profile_id,k.expected_monthly_band AS band,k.next_review_on FROM client_compliance_profiles k
        JOIN client_compliance_reviews kr ON (kr.tenant_id,kr.profile_id)=(k.tenant_id,k.id) AND kr.decision='APPROVED'
        JOIN organizations o ON o.id=k.tenant_id
        WHERE $8='PROFILE_DEVIATION' AND k.tenant_id=$1 AND k.client_id=a.subject_id AND
          (kr.reviewed_at AT TIME ZONE o.timezone)::date <= $2::date AND kr.reviewed_at<=$4::timestamptz
        ORDER BY k.version DESC LIMIT 1
      ) p ON true
      WHERE a.sum_new >= $9::numeric AND CASE $8
        WHEN 'STRUCTURING' THEN a.count_new >= $11::integer
        WHEN 'ACTIVITY_SPIKE' THEN a.sum_previous>0 AND a.sum_new >= a.sum_previous*$13::numeric
        WHEN 'PROFILE_DEVIATION' THEN p.next_review_on >= $2::date AND a.sum_new > ($14::jsonb->>p.band)::numeric
        ELSE true END
    ), documented AS (
      SELECT m.subject_kind,m.subject_id,jsonb_strip_nulls(jsonb_build_object(
        'strategy',$8,'count',m.count_new,'total',m.sum_new::text,'previousTotal',m.sum_previous::text,
        'maximum',m.max_new::text,'threshold',$9::text,'individualLimit',$10::text,'minimumCount',$11::integer,
        'multiplier',$13::text,'regulatoryAggregation',$16::text,'profileId',m.profile_id,'profileBand',m.band,'profileLimit',m.profile_limit::text,
        'windowDays',$12::integer,'channel',$7::text)) AS measurements,
        (
          SELECT jsonb_agg(jsonb_build_object('key',w.ref_key,'kind',w.kind,'id',w.id,'amount',w.amount::text,
            'branchId',w.branch_id,'day',w.day,'channel',w.channel,'window',CASE WHEN w.day>$2::date-$12::int THEN 'CURRENT' ELSE 'REFERENCE' END)
            ORDER BY w.day,w.ref_key)
          FROM qualifying w WHERE (w.subject_kind,w.subject_id)=(m.subject_kind,m.subject_id)
            AND w.day BETWEEN $2::date-(CASE WHEN $8='ACTIVITY_SPIKE' THEN 2 ELSE 1 END)*$12::int+1 AND $2::date
        ) AS evidence
      FROM matches m
    )
    SELECT (SELECT max(subject_key COLLATE "C") FROM subjects) AS after_key,
      (SELECT count(*)::int FROM subjects) AS subjects,
      coalesce((SELECT jsonb_agg(to_jsonb(documented)) FROM documented),'[]'::jsonb) AS findings`,
    [input.tenantId,input.day,input.after,input.cutoff,config.currency,config.kinds,config.channel ?? null,
      config.strategy,config.minTotal,config.maxIndividual ?? null,config.minCount ?? null,config.windowDays,
      config.multiplier ?? null,JSON.stringify(config.bands ?? {}),amlBatchSize,config.regulatoryAggregation ?? null]);
  return result.rows[0]!;
}
