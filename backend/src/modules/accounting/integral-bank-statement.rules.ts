import { z } from 'zod';

const column = z.string().min(1).max(120);
const money = z.string().regex(/^-?(?:0|[1-9]\d{0,15})\.\d{2}$/);
const date = z.string().date().refine(value => !value.startsWith('0000-'));
const rowSchema = z.object({
  transactionId: z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/),
  date,
  currency: z.string().regex(/^[A-Z]{3}$/),
  reference: z.string().min(1).max(160),
  debit: money,
  credit: money,
  balance: money.nullable()
});

export const integralStatementSchema = z.object({
  bankAccountId: z.string().uuid(),
  from: date,
  to: date,
  opening: money,
  closing: money,
  csv: z.string().min(1).max(500000),
  delimiter: z.enum([',', ';', '\t']),
  columns: z.object({
    transactionId: column, date: column, currency: column, reference: column,
    debit: column, credit: column, balance: column.optional()
  }).strict()
}).strict();

export type IntegralStatementInput = z.infer<typeof integralStatementSchema>;

// Parse delimiters and escaped quotes without guessing a bank's layout or conventions.
function records(csv: string, delimiter: string): string[][] {
  if (Buffer.byteLength(csv) > 500000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(csv)) {
    throw new Error('STATEMENT_TEXT');
  }
  const source = csv.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const rows: string[][] = [];
  let cells: string[] = [];
  let field = '';
  let state: 'plain' | 'quoted' | 'closed' = 'plain';
  const endRow = () => {
    rows.push([...cells, field]);
    if (rows.length > 1001) throw new Error('STATEMENT_ROWS');
    cells = [];
    field = '';
    state = 'plain';
  };
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (state === 'quoted') {
      if (char !== '"') field += char;
      else if (source[index + 1] === '"') {
        field += '"';
        index++;
      } else state = 'closed';
    } else if (char === delimiter) {
      cells.push(field);
      field = '';
      state = 'plain';
    } else if (char === '\n') {
      endRow();
    } else if (state === 'closed' || (char === '"' && field !== '')) {
      throw new Error('STATEMENT_QUOTE');
    } else if (char === '"') {
      state = 'quoted';
    } else {
      field += char;
    }
  }
  if (state === 'quoted') throw new Error('STATEMENT_QUOTE');
  if (cells.length || field || state === 'closed') endRow();
  return rows;
}

const minor = (value: string) => BigInt(value.replace('.', ''));
const presentAmount = (value: string | undefined) => value === '' ? '0.00' : value;

export function parseIntegralStatement(input: IntegralStatementInput) {
  const [head, ...data] = records(input.csv, input.delimiter);
  if (!head || !data.length || new Set(head).size !== head.length || input.from > input.to) {
    throw new Error('STATEMENT_HEADER_OR_PERIOD');
  }
  const mappings = Object.values(input.columns);
  if (new Set(mappings).size !== mappings.length || mappings.some(name => !head.includes(name))) {
    throw new Error('STATEMENT_COLUMNS');
  }

  const seen = new Set<string>();
  let previousDate = input.from;
  let balance = minor(input.opening);
  const rows = data.map(cells => {
    if (cells.length !== head.length) throw new Error('STATEMENT_COLUMNS');
    const value = (name: string) => cells[head.indexOf(name)];
    const row = rowSchema.parse({
      transactionId: value(input.columns.transactionId),
      date: value(input.columns.date),
      currency: value(input.columns.currency),
      reference: value(input.columns.reference),
      debit: presentAmount(value(input.columns.debit)),
      credit: presentAmount(value(input.columns.credit)),
      balance: input.columns.balance ? value(input.columns.balance) : null
    });
    const debit = minor(row.debit);
    const credit = minor(row.credit);
    if (row.date < previousDate || row.date > input.to || seen.has(row.transactionId)
        || debit < 0n || credit < 0n || (debit > 0n) === (credit > 0n)
        || !row.reference.trim() || /[\r\n\t]/.test(row.reference)) {
      throw new Error('STATEMENT_ROW');
    }
    balance += credit - debit;
    if (row.balance !== null && minor(row.balance) !== balance) throw new Error('STATEMENT_RUNNING_BALANCE');
    seen.add(row.transactionId);
    previousDate = row.date;
    return row;
  });
  if (balance !== minor(input.closing)) throw new Error('STATEMENT_CLOSING_BALANCE');
  return rows;
}
