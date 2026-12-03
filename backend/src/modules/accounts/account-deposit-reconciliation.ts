import type { PoolClient } from 'pg';
import { companyWideRead } from '../../core/database/company-wide-read.js';

function text(value: bigint) {
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

function minor(text: string) {
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const value = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return negative ? -value : value;
}

/**
 * Conciliación del subledger con el mayor: por moneda, Σ saldos de cuentas
 * frente al saldo acreedor de las cuentas con rol CUSTOMER_DEPOSITS_LIABILITY,
 * cada depósito con su movimiento de Caja, CJ, hecho y asiento, y cada retiro
 * entregado (164) con su egreso EG, hecho, asiento y débito, y cada transferencia
 * (169) y su reverso con sus dos movimientos y su hecho, y cada pago de préstamo
 * desde cuenta (170) con su cobro, débito, hecho y comprobante (y su anulación con
 * la compensación). Las transferencias no cambian el total del pasivo ni del
 * subledger. Con 173, también los intereses de ahorro: devengado sin acreditar
 * frente al saldo de intereses por pagar. Informa; no corrige nada.
 */
export async function depositsReconciliation(client: PoolClient, tenantId: string) {
  return companyWideRead(client, async () => {
    const subledger = await client.query<{ currency: string; ledger: string }>(
      'SELECT currency, ledger::text AS ledger FROM customer_account_subledger_totals_162($1) ORDER BY currency', [tenantId]);
    const general = await client.query<{ currency: string; balance: string; accounts: number }>(
      `SELECT r.currency, coalesce(sum(CASE WHEN l.direction='CREDIT' THEN l.amount ELSE -l.amount END), 0)::numeric(20,2)::text AS balance,
              count(DISTINCT r.account_id)::int AS accounts
         FROM (SELECT DISTINCT tenant_id, account_id, currency FROM accounting_account_roles
                WHERE tenant_id=$1 AND role_code='CUSTOMER_DEPOSITS_LIABILITY') r
         LEFT JOIN accounting_journal_lines l ON l.tenant_id=r.tenant_id AND l.account_id=r.account_id AND l.currency=r.currency
         LEFT JOIN accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
        WHERE e.id IS NULL OR e.entry_kind='POSTING'
        GROUP BY r.currency ORDER BY r.currency`, [tenantId]);
    const broken = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM customer_account_deposits d
        LEFT JOIN cash_movements m ON m.tenant_id=d.tenant_id AND m.id=d.cash_movement_id
        LEFT JOIN accounting_events e ON e.tenant_id=d.tenant_id AND e.id=d.accounting_event_id
        LEFT JOIN customer_account_movements am ON am.tenant_id=d.tenant_id AND am.id=d.account_movement_id
        WHERE d.tenant_id=$1 AND (m.id IS NULL OR m.status<>'POSTED' OR m.amount<>d.amount OR m.sequence_code IS DISTINCT FROM d.cash_sequence_code
          OR e.id IS NULL OR (e.status<>'POSTED' AND NOT (e.status='REVERSED' AND EXISTS(SELECT 1 FROM customer_account_operations o JOIN accounting_events inv ON inv.tenant_id=o.tenant_id AND inv.id=o.accounting_event_id WHERE o.tenant_id=e.tenant_id AND o.status='EXECUTED' AND inv.reversal_of_event_id=e.id AND inv.status='POSTED'))) OR e.journal_entry_id IS DISTINCT FROM d.journal_entry_id
          OR am.id IS NULL OR am.amount<>d.amount)`, [tenantId]);
    const brokenWithdrawals = await client.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM customer_account_withdrawals w
        LEFT JOIN cash_movements m ON m.tenant_id=w.tenant_id AND m.id=w.cash_movement_id
        LEFT JOIN accounting_events e ON e.tenant_id=w.tenant_id AND e.id=w.accounting_event_id
        LEFT JOIN customer_account_movements am ON am.tenant_id=w.tenant_id AND am.id=w.account_movement_id
        WHERE w.tenant_id=$1 AND w.status='EXECUTED' AND (m.id IS NULL OR m.status<>'POSTED' OR m.amount<>w.amount
          OR m.direction<>'OUTFLOW' OR m.sequence_code IS DISTINCT FROM w.cash_sequence_code
          OR e.id IS NULL OR (e.status<>'POSTED' AND NOT (e.status='REVERSED' AND EXISTS(SELECT 1 FROM customer_account_operations o JOIN accounting_events inv ON inv.tenant_id=o.tenant_id AND inv.id=o.accounting_event_id WHERE o.tenant_id=e.tenant_id AND o.status='EXECUTED' AND inv.reversal_of_event_id=e.id AND inv.status='POSTED'))) OR e.journal_entry_id IS DISTINCT FROM w.journal_entry_id
          OR am.id IS NULL OR am.amount<>w.amount OR am.direction<>'DEBIT')`, [tenantId]);
    const brokenReversals=await client.query<{total:number}>(`SELECT count(*)::int AS total FROM customer_account_operations o
 LEFT JOIN cash_movements c ON c.tenant_id=o.tenant_id AND c.id=o.cash_movement_id
 LEFT JOIN customer_account_movements m ON m.tenant_id=o.tenant_id AND m.id=o.account_movement_id
 LEFT JOIN accounting_events e ON e.tenant_id=o.tenant_id AND e.id=o.accounting_event_id
 LEFT JOIN customer_account_operation_vouchers v ON v.tenant_id=o.tenant_id AND v.operation_id=o.id
 WHERE o.tenant_id=$1 AND o.status='EXECUTED' AND o.kind<>'DEPOSIT_APPROVAL'
 AND (c.id IS NULL OR c.status<>'POSTED' OR c.amount<>o.amount OR m.id IS NULL OR m.amount<>o.amount
 OR m.account_id<>o.account_id OR m.reversal_of IS NULL OR e.id IS NULL OR e.status<>'POSTED' OR v.id IS NULL)`,[tenantId]);
    const brokenTransfers = await client.query<{ total: number }>(`SELECT
 (SELECT count(*) FROM customer_account_transfers t
   LEFT JOIN customer_account_movements dm ON dm.tenant_id=t.tenant_id AND dm.id=t.debit_movement_id
   LEFT JOIN customer_account_movements cm ON cm.tenant_id=t.tenant_id AND cm.id=t.credit_movement_id
   LEFT JOIN accounting_events e ON e.tenant_id=t.tenant_id AND e.id=t.accounting_event_id
   LEFT JOIN customer_account_transfer_vouchers v ON v.tenant_id=t.tenant_id AND v.transfer_id=t.id AND v.document_type='ACCOUNT_TRANSFER'
  WHERE t.tenant_id=$1 AND t.status='EXECUTED' AND (dm.id IS NULL OR cm.id IS NULL OR e.id IS NULL OR v.id IS NULL
   OR dm.amount<>t.amount OR cm.amount<>t.amount OR dm.account_id<>t.origin_account_id OR cm.account_id<>t.destination_account_id
   OR dm.accounting_event_id IS DISTINCT FROM e.id OR cm.accounting_event_id IS DISTINCT FROM e.id
   OR e.status NOT IN ('POSTED','REVERSED') OR e.journal_entry_id IS DISTINCT FROM t.journal_entry_id))
 + (SELECT count(*) FROM customer_account_transfer_reversals r
   LEFT JOIN customer_account_movements dd ON dd.tenant_id=r.tenant_id AND dd.id=r.debit_movement_id
   LEFT JOIN customer_account_movements oc ON oc.tenant_id=r.tenant_id AND oc.id=r.credit_movement_id
   LEFT JOIN accounting_events e ON e.tenant_id=r.tenant_id AND e.id=r.accounting_event_id
   LEFT JOIN customer_account_transfer_vouchers v ON v.tenant_id=r.tenant_id AND v.reversal_id=r.id
  WHERE r.tenant_id=$1 AND r.status='EXECUTED' AND (dd.id IS NULL OR oc.id IS NULL OR e.id IS NULL OR v.id IS NULL
   OR dd.reversal_of IS NULL OR oc.reversal_of IS NULL OR dd.amount<>r.amount OR oc.amount<>r.amount
   OR e.status<>'POSTED')) AS total`, [tenantId]);
    const brokenLoanPayments = await client.query<{ total: number }>(`SELECT count(*)::int AS total
   FROM customer_account_loan_payments r
   LEFT JOIN payments p ON p.tenant_id=r.tenant_id AND p.id=r.payment_id
   LEFT JOIN customer_account_movements m ON m.tenant_id=r.tenant_id AND m.id=r.account_movement_id
   LEFT JOIN accounting_events e ON e.tenant_id=r.tenant_id AND e.id=r.accounting_event_id
   LEFT JOIN customer_account_movements rm ON rm.tenant_id=r.tenant_id AND rm.id=r.reversal_movement_id
   LEFT JOIN customer_account_loan_payment_vouchers v ON v.tenant_id=r.tenant_id AND v.loan_payment_id=r.id
     AND v.document_type='ACCOUNT_LOAN_PAYMENT'
  WHERE r.tenant_id=$1 AND r.status IN ('EXECUTED','REVERSED') AND (p.id IS NULL OR m.id IS NULL OR e.id IS NULL OR v.id IS NULL
   OR p.amount<>r.amount OR m.amount<>r.amount OR m.accounting_event_id IS DISTINCT FROM e.id
   OR p.status::text<>(CASE WHEN r.status='REVERSED' THEN 'VOIDED' ELSE 'CONFIRMED' END)
   OR e.status<>(CASE WHEN r.status='REVERSED' THEN 'REVERSED' ELSE 'POSTED' END)
   OR (r.status='REVERSED' AND (rm.id IS NULL OR rm.reversal_of IS DISTINCT FROM m.id OR rm.amount<>r.amount)))`, [tenantId]);
    const currencies = new Set([...subledger.rows.map(row => row.currency), ...general.rows.map(row => row.currency)]);
    const lines = [...currencies].sort().map(currency => {
      const sub = subledger.rows.find(row => row.currency === currency)?.ledger ?? '0.00';
      const gl = general.rows.find(row => row.currency === currency);
      const difference = minor(gl?.balance ?? '0.00') - minor(sub);
      const sign = difference < 0n ? '-' : '';
      const abs = difference < 0n ? -difference : difference;
      return { currency, subledger: sub, generalLedger: gl?.balance ?? null, liabilityAccounts: gl?.accounts ?? 0,
        difference: `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`,
        status: !gl ? 'NOT_CONFIGURED' : difference === 0n ? 'RECONCILED' : 'DIFFERENCE' };
    });
    // 173: los intereses acreditados están en el pasivo y en el subledger; su devengo se concilia aparte.
    const interestReady = (await client.query<{ ready: boolean }>(
      "SELECT to_regclass('public.customer_account_interest_postings') IS NOT NULL AS ready")).rows[0]!.ready;
    return { lines, unlinkedDeposits: broken.rows[0]!.total, unlinkedWithdrawals: brokenWithdrawals.rows[0]!.total,
      unlinkedReversals: brokenReversals.rows[0]!.total, unlinkedTransfers: Number(brokenTransfers.rows[0]!.total),
      unlinkedLoanPayments: brokenLoanPayments.rows[0]!.total,
      interest: interestReady ? await interestReconciliation(client, tenantId) : null };
  });
}

/** Conciliación de intereses: devengado sin acreditar frente al saldo de intereses por pagar, y piezas completas. */
export async function interestReconciliation(client: PoolClient, tenantId: string) {
  return companyWideRead(client, async () => {
    const cashInstalled = (await client.query<{ installed: boolean }>(
      "SELECT to_regclass('public.external_interest_cash_postings_226') IS NOT NULL AS installed"
    )).rows[0]?.installed;
    const bankInstalled = cashInstalled && (await client.query<{installed:boolean}>(
      "SELECT to_regclass('public.interest_bank_orders_227') IS NOT NULL AS installed"
    )).rows[0]?.installed;
    const accrued = (await client.query<{ currency: string; amount: string }>(`
      SELECT a.currency,coalesce(sum(a.amount),0)::numeric(20,2)::text AS amount
      FROM customer_account_interest_accruals a WHERE a.tenant_id=$1 AND a.status='ACCRUED'
      ${cashInstalled ? `AND NOT EXISTS (
        SELECT 1 FROM external_interest_cash_postings_226 p
        WHERE (p.tenant_id,p.account_id,p.kind)=(a.tenant_id,a.account_id,'PAYMENT')
          AND a.period_start>=p.starts_on AND a.period_end<=p.ends_on
          AND NOT EXISTS (SELECT 1 FROM external_interest_cash_postings_226 r
           WHERE (r.tenant_id,r.original_id)=(p.tenant_id,p.id))
      )` : ''}
      ${bankInstalled ? `AND NOT EXISTS (
        SELECT 1 FROM interest_bank_orders_227 p WHERE (p.tenant_id,p.account_id,p.state)=(a.tenant_id,a.account_id,'CONFIRMED')
          AND a.period_start>=p.starts_on AND a.period_end<=p.ends_on
      )` : ''}
      GROUP BY a.currency ORDER BY a.currency`,[tenantId])).rows;
    const payable = (await client.query<{ currency: string; balance: string }>(`SELECT r.currency,
        coalesce(sum(CASE WHEN l.direction='CREDIT' THEN l.amount ELSE -l.amount END), 0)::numeric(20,2)::text AS balance
        FROM (SELECT DISTINCT tenant_id, account_id, currency FROM accounting_account_roles
               WHERE tenant_id=$1 AND role_code='CUSTOMER_SAVINGS_INTEREST_PAYABLE') r
        LEFT JOIN accounting_journal_lines l ON l.tenant_id=r.tenant_id AND l.account_id=r.account_id AND l.currency=r.currency
        LEFT JOIN accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
       WHERE e.id IS NULL OR e.entry_kind='POSTING' GROUP BY r.currency ORDER BY r.currency`, [tenantId])).rows;
    const broken = (await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM customer_account_interest_postings p
        LEFT JOIN customer_account_movements m ON m.tenant_id=p.tenant_id AND m.id=p.movement_id
        LEFT JOIN accounting_events e ON e.tenant_id=p.tenant_id AND e.id=p.accounting_event_id
       WHERE p.tenant_id=$1 AND p.status IN ('CREDITED','REVERSED')
         AND (m.id IS NULL OR m.amount<>p.amount OR e.id IS NULL OR e.amount<>p.amount
           OR p.amount <> (SELECT coalesce(sum(a.amount),0) FROM customer_account_interest_accruals a
                            WHERE a.tenant_id=p.tenant_id AND a.posting_id=p.id))`, [tenantId])).rows[0]!.total;
    // Operaciones con fecha de un tramo ya devengado registradas después (último año): diferencia por regularizar,
    // nunca corregida en silencio.
    const drift = (await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM customer_account_interest_accruals a
       WHERE a.tenant_id=$1 AND a.status IN ('ACCRUED','CREDITED')
         AND a.period_end >= account_interest_today_173($1) - 400
         AND customer_account_interest_gross_173(a.tenant_id, a.account_id, a.period_start, a.period_end) <> a.gross_interest`,
    [tenantId])).rows[0]!.total;
    const currencies = [...new Set([...accrued.map(r => r.currency), ...payable.map(r => r.currency)])].sort();
    return {
      byCurrency: currencies.map(currency => {
        const a = accrued.find(r => r.currency === currency)?.amount ?? '0.00';
        const b = payable.find(r => r.currency === currency)?.balance ?? '0.00';
        return { currency, accruedNotCredited: a, payableBalance: b, difference: text(minor(b) - minor(a)),
          status: minor(a) === minor(b) ? 'RECONCILED' : 'DIFFERENCE' };
      }),
      incompletePostings: broken, accrualsWithLaterChanges: drift
    };
  });
}
