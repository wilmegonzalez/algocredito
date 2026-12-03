import { moneyToMinor } from '../../shared/money.js';

type BankMovement = { transactionId: string; date: string; reference: string; debit: string; credit: string };
type LedgerMovement = { id: string; date: string; reference: string; amount: string; legacyMatched: boolean };
type MatchEvent = { id: string; action: string; proposalId: string | null; bankIds: string[]; ledgerIds: string[] };

export function exactBankSuggestions(bank: BankMovement[], ledger: LedgerMovement[], history: MatchEvent[]) {
  const ended = new Set(history.filter(event => ['REJECT', 'REVERSE'].includes(event.action)).map(event => event.proposalId));
  const active = history.filter(event => !event.proposalId && !ended.has(event.id));
  const reservedBank = new Set(active.flatMap(event => event.bankIds));
  const reservedLedger = new Set(active.flatMap(event => event.ledgerIds));
  const key = (item: { date: string; reference: string }, amount: bigint) =>
    JSON.stringify([item.date, item.reference, amount.toString()]);
  const banks = new Map<string, BankMovement[]>();
  const lines = new Map<string, LedgerMovement[]>();
  function index<T>(target: Map<string, T[]>, id: string, row: T) {
    const group = target.get(id);
    if (group) group.push(row);
    else target.set(id, [row]);
  }
  for (const row of bank) index(banks, key(row, moneyToMinor(row.credit) - moneyToMinor(row.debit)), row);
  for (const row of ledger) index(lines, key(row, moneyToMinor(row.amount)), row);
  return Array.from(banks).flatMap(([id, bankRows]) => {
    const ledgerRows = lines.get(id);
    if (bankRows.length !== 1 || ledgerRows?.length !== 1) return [];
    const [movement] = bankRows;
    const [line] = ledgerRows;
    if (!movement || !line || line.legacyMatched || reservedBank.has(movement.transactionId) || reservedLedger.has(line.id)) return [];
    return [{ transactionId: movement.transactionId, ledgerId: line.id }];
  });
}
