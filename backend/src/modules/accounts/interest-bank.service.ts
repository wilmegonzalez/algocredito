import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { repository } from '../../core/database/repository.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { recordExplicitAccountingEvent, reverseAccountingEvent, type ExplicitLine } from '../accounting/accounting-ledger.service.js';
import { renderDetailedReport } from '../reports/report-export.service.js';
import { simulatedBankAdapter, simulatedResults } from './interest-bank-provider.js';

const uuid = z.uuid();
const prepare = z.object({ id:uuid,requestId:uuid,beneficiaryId:uuid,ruleId:uuid }).strict();
const beneficiary = z.object({id:uuid,destination:uuid}).strict();
const evidence = z.object({eventId:uuid,result:z.enum(simulatedResults)}).strict();
const apply = z.object({eventId:uuid}).strict();
const command = z.object({action:z.enum(['approve','send','cancel','request-return','approve-return']),
  withholdingUnremitted:z.literal(true).optional()}).strict();
type Action = 'list'|'beneficiary'|'approve-beneficiary'|'prepare'|'command'|'observe'|'apply';

const errorOf = (status:number,code:string,message:string) => ({status,code,message});
const conflict = () => errorOf(409,'BANK_INTEREST_CONFLICT_227','Revisa el estado de la orden y de su evidencia.');
const operationType = 'SAVINGS_INTEREST_BANK' as const;
const sourceType = 'interest_bank_order';

export function bankInterest(action:Action):RequestHandler {
  return async (req,res,next) => {
    try {
      const account = uuid.parse(req.params.accountId);
      const {tenantId,userId} = authOf(req);
      const result = await repository.withTenant(tenantId,async db => {
        const ready = (await db.query<{ ready:boolean }>(
          "SELECT to_regclass('public.interest_bank_orders_227') IS NOT NULL AS ready")).rows[0]?.ready;
        if (!ready) {
          if (action==='list') return {ready:false,rows:[],beneficiaries:[],requests:[]};
          throw conflict();
        }
        if (action==='list') return {
          ready:true,actorId:userId,
          rows:(await db.query(`SELECT o.id,o.state,o.currency,o.gross::text,o.withheld::text,o.net::text,
              o.prepared_by,o.approved_by,o.dispatch_by,o.return_requested_by,o.return_approved_by,o.observation_id,
              latest.id AS pending_observation,latest.result AS pending_result,
              EXISTS (SELECT 1 FROM interest_bank_facts_227 f
                JOIN accounting_journal_lines l ON (l.tenant_id,l.entry_id)=(f.tenant_id,f.journal_entry_id)
                JOIN external_interest_cash_rules_226 r ON (r.tenant_id,r.id,r.cash_account_id)=(o.tenant_id,o.rule_id,l.account_id)
                JOIN bank_statement_matches_221 m ON m.tenant_id=l.tenant_id AND l.id=ANY(m.ledger_ids)
                WHERE (f.tenant_id,f.id,f.kind)=(o.tenant_id,o.id,CASE WHEN o.state='REVERSED' THEN 'RETURN' ELSE 'PAYMENT' END)
                 AND m.action IN ('AUTO','MANUAL')
                 AND EXISTS (SELECT 1 FROM bank_statement_matches_221 x WHERE (x.tenant_id,x.proposal_id,x.action)=(m.tenant_id,m.id,'APPROVE'))
                 AND NOT EXISTS (SELECT 1 FROM bank_statement_matches_221 x WHERE (x.tenant_id,x.proposal_id,x.action)=(m.tenant_id,m.id,'REVERSE'))
               ) AS matched
            FROM interest_bank_orders_227 o LEFT JOIN LATERAL (
              SELECT i.id,i.result FROM interest_bank_inbox_227 i
               WHERE (i.tenant_id,i.order_id)=(o.tenant_id,o.id) ORDER BY i.created_at DESC,i.id DESC LIMIT 1
            ) latest ON latest.id IS DISTINCT FROM o.observation_id
            WHERE (o.tenant_id,o.account_id)=($1,$2) ORDER BY o.created_at DESC,o.id LIMIT 100`,[tenantId,account])).rows,
          beneficiaries:(await db.query(`SELECT id,prepared_by,approved_by FROM interest_bank_beneficiaries_227
              WHERE (tenant_id,account_id)=($1,$2) ORDER BY id LIMIT 100`,[tenantId,account])).rows,
          requests:(await db.query(`SELECT p.id,p.amount::text,p.currency,r.id AS rule_id
            FROM external_interest_preparations_224 p JOIN LATERAL (
              SELECT v.id,v.enabled,v.effective_until FROM external_interest_cash_rules_226 v
              WHERE (v.tenant_id,v.product_id,v.currency,v.mode,v.decision)=(p.tenant_id,p.product_id,p.currency,'BANK_TRANSFER','APPROVED')
               AND v.effective_from<=account_interest_today_173(p.tenant_id) ORDER BY v.effective_from DESC LIMIT 1
            ) r ON r.enabled AND (r.effective_until IS NULL OR r.effective_until>=account_interest_today_173(p.tenant_id))
            WHERE (p.tenant_id,p.account_id,p.kind,p.mode,p.status)=($1,$2,'REQUEST','BANK_TRANSFER','APPROVED')
              AND NOT EXISTS (SELECT 1 FROM interest_bank_orders_227 o WHERE (o.tenant_id,o.request_id)=(p.tenant_id,p.id))
            ORDER BY p.decided_at DESC LIMIT 50`,[tenantId,account])).rows
        };
        await db.query("SELECT set_config('app.external_interest_actor',$1,true)",[userId]);
        if (action==='beneficiary') {
          const b=beneficiary.parse(req.body);
          const inserted=await db.query(`INSERT INTO interest_bank_beneficiaries_227 (tenant_id,branch_id,account_id,id,destination,prepared_by)
            SELECT tenant_id,branch_id,id,$3,$4,$5 FROM customer_accounts WHERE (tenant_id,id)=($1,$2)`,[tenantId,account,b.id,b.destination,userId]);
          if (!inserted.rowCount) throw conflict();
          await audit(db,tenantId,userId,'BANK_INTEREST_BENEFICIARY_CREATED','interest-bank-beneficiary',b.id,{accountId:account});
          return {id:b.id};
        }
        if (action==='prepare') {
          const p=prepare.parse(req.body);
          await db.query("SELECT pg_advisory_xact_lock(hashtextextended('external-interest-preparation:'||$1::text,0))",[tenantId]);
          const prior=await db.query(`SELECT id FROM interest_bank_orders_227 WHERE
            (tenant_id,account_id,id,request_id,beneficiary_id,rule_id,prepared_by)=($1,$2,$3,$4,$5,$6,$7)`,
            [tenantId,account,p.id,p.requestId,p.beneficiaryId,p.ruleId,userId]);
          if (prior.rowCount) return {id:p.id};
          await db.query(`INSERT INTO interest_bank_orders_227 (tenant_id,account_id,id,request_id,beneficiary_id,rule_id,prepared_by)
            VALUES($1,$2,$3,$4,$5,$6,$7)`,[tenantId,account,p.id,p.requestId,p.beneficiaryId,p.ruleId,userId]);
          await audit(db,tenantId,userId,'BANK_INTEREST_ORDER_PREPARED','interest-bank-order',p.id,{accountId:account});
          return {id:p.id};
        }
        const id=uuid.parse(req.params.operationId);
        const identifiers=[tenantId,account,id];
        if (action==='approve-beneficiary') {
          const changed=await db.query(`UPDATE interest_bank_beneficiaries_227 SET approved_by=$4
            WHERE (tenant_id,account_id,id)=($1,$2,$3) AND approved_by IS NULL`,[...identifiers,userId]);
          if (!changed.rowCount) throw conflict();
          await audit(db,tenantId,userId,'BANK_INTEREST_BENEFICIARY_APPROVED','interest-bank-beneficiary',id,{accountId:account});
          return {id};
        }
        const order=(await db.query<{
          id:string; state:string; observation_id:string|null; branch_id:string; currency:string;
          gross:string; withheld:string; net:string; payable_account_id:string; cash_account_id:string;
          tax_account_id:string|null; day:string; provider:string; dispatch_by:string|null;
        }>(`SELECT o.*,o.gross::text,o.withheld::text,o.net::text,r.payable_account_id,r.cash_account_id,r.tax_account_id,
            account_interest_today_173(o.tenant_id)::text AS day
          FROM interest_bank_orders_227 o JOIN external_interest_cash_rules_226 r ON (r.tenant_id,r.id)=(o.tenant_id,o.rule_id)
          WHERE (o.tenant_id,o.account_id,o.id)=($1,$2,$3) FOR UPDATE OF o`,identifiers)).rows[0];
        if (!order) throw conflict();
        if (action==='command') {
          const value=command.parse(req.body);
          if (value.action==='approve-return' && !value.withholdingUnremitted) throw conflict();
          if (value.action==='send' && order.dispatch_by === userId) return {id,state:order.state};
          const transition = {
            approve: "state='APPROVED'",send:"state='SENT'",cancel:"state='CANCELLED'",
            'request-return':'return_requested_by=$4','approve-return':'return_approved_by=$4,withholding_unremitted=true'
          }[value.action];
          await db.query(`UPDATE interest_bank_orders_227 SET ${transition} WHERE (tenant_id,account_id,id)=($1,$2,$3)`,
            value.action.endsWith('return') ? [...identifiers,userId] : identifiers);
          await audit(db,tenantId,userId,'BANK_INTEREST_ORDER_DECISION','interest-bank-order',id,{action:value.action});
          return {id};
        }
        if (order.dispatch_by!==userId || order.provider!=='SIMULATED') throw errorOf(403,'BANK_INTEREST_FORBIDDEN_227','Operador de la simulación no autorizado.');
        if (action==='observe') {
          const fact=evidence.parse(req.body);
          const eventId=await simulatedBankAdapter(db).observe({tenantId,orderId:id,actorId:userId,...fact});
          await audit(db,tenantId,userId,'BANK_INTEREST_OBSERVATION_SAVED','interest-bank-order',id,{eventId,result:fact.result});
          return {eventId};
        }
        const fact=apply.parse(req.body);
        if (order.observation_id===fact.eventId) return {id,state:order.state};
        const observation=(await db.query<{result:string}>(`SELECT result FROM interest_bank_inbox_227
          WHERE (tenant_id,order_id,id)=($1,$2,$3)`,[tenantId,id,fact.eventId])).rows[0];
        if (!observation) throw conflict();
        await db.query(`UPDATE interest_bank_orders_227 SET state=$4,observation_id=$5
          WHERE (tenant_id,account_id,id)=($1,$2,$3)`,[...identifiers,observation.result,fact.eventId]);
        if (observation.result==='CONFIRMED') {
          const lines:ExplicitLine[]=[
            {accountId:order.payable_account_id,direction:'DEBIT',amount:order.gross},
            {accountId:order.cash_account_id,direction:'CREDIT',amount:order.net}
          ];
          if (order.withheld!=='0.00' && order.tax_account_id) lines.push({accountId:order.tax_account_id,direction:'CREDIT',amount:order.withheld});
          const posted=await recordExplicitAccountingEvent(db,{tenantId,actorId:userId,operationType,sourceType,sourceId:id,
            branchId:order.branch_id,currency:order.currency,operationalDate:order.day,amount:order.gross,
            description:'Liquidación bancaria simulada de intereses',lines});
          if (!posted.posted) throw conflict();
        }
        if (observation.result==='REVERSED') {
          const reversed=await reverseAccountingEvent(db,{tenantId,actorId:userId,operationType,sourceType,sourceId:id,
            operationalDate:order.day,reason:'Devolución bancaria simulada confirmada'});
          if (!reversed.reversed) throw conflict();
        }
        await audit(db,tenantId,userId,'BANK_INTEREST_OBSERVATION_APPLIED','interest-bank-order',id,
          {eventId:fact.eventId,state:observation.result});
        return {id,state:observation.result};
      });
      res.setHeader('Cache-Control','private, no-store');
      res.json(result);
    } catch (error) {
      if ((error as {code?:string}).code==='23505') next(conflict());
      else if ((error as {message?:string}).message==='BANK_INTEREST_FORBIDDEN_227')
        next(errorOf(403,'BANK_INTEREST_FORBIDDEN_227','Se requiere autorización independiente.'));
      else next(error);
    }
  };
}

export async function bankInterestReceipt(req:Request) {
  const {tenantId,userId}=authOf(req);
  const account=uuid.parse(req.params.accountId),id=uuid.parse(req.params.operationId);
  return repository.withTenant(tenantId,async db => {
    const available=(await db.query<{ready:boolean}>("SELECT to_regclass('public.interest_bank_facts_227') IS NOT NULL AS ready")).rows[0]?.ready;
    if (!available) throw errorOf(404,'BANK_INTEREST_CONFLICT_227','El comprobante no está disponible.');
    const facts=(await db.query(`SELECT f.*,f.operational_date::text,o.name,o.timezone,e.entry_number::text
      FROM interest_bank_facts_227 f JOIN financial_organizations_177 o ON o.id=f.tenant_id
      JOIN accounting_journal_entries e ON (e.tenant_id,e.id)=(f.tenant_id,f.journal_entry_id)
      WHERE (f.tenant_id,f.account_id,f.id)=($1,$2,$3) ORDER BY f.recorded_at`,[tenantId,account,id])).rows;
    if (!facts.length) throw errorOf(404,'BANK_INTEREST_CONFLICT_227','La orden aún no tiene comprobante.');
    const row=facts[0];
    const report=await renderDetailedReport({definition:{ title:'Intereses · transferencia simulada',description:'Comprobante interno de simulación.',
      supportsDateRange:true,columns:[{key:'entry_number',label:'Asiento',type:'text'},{key:'kind',label:'Tipo',type:'text'},
        {key:'gross',label:'Bruto',type:'money'},{key:'withheld',label:'Retención',type:'money'},{key:'net',label:'Neto',type:'money'}]},
      organization:{name:row.name,currency:row.currency,timezone:row.timezone},
      period:{from:row.operational_date,to:facts.at(-1)!.operational_date,operationalDate:facts.at(-1)!.operational_date},
      filters:{},summary:[],rows:facts
    },'pdf');
    await audit(db,tenantId,userId,'BANK_INTEREST_RECEIPT_DOWNLOADED','interest-bank-order',id,{accountId:account});
    return {...report,fileName:`intereses-banco-simulado-${id}.pdf`};
  });
}
