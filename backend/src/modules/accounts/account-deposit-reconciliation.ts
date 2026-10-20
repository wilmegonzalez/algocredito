import type { PoolClient } from 'pg';
import { companyWideRead } from '../../core/database/company-wide-read.js';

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
 * entregado (164) con su egreso EG, hecho, asiento y débito. Informa; no
 * corrige nada.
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
    return { lines, unlinkedDeposits: broken.rows[0]!.total, unlinkedWithdrawals: brokenWithdrawals.rows[0]!.total, unlinkedReversals: brokenReversals.rows[0]!.total };
  });
}
