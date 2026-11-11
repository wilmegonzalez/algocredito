import { z } from 'zod';
import { normalizeBankRef } from './account-bank-deposit.rules.js';
export const statementImportSchema = z.object({ bankAccountId: z.string().uuid(), csv: z.string().min(1).max(500000) }).strict();
const credit = z.object({ transactionId: z.string().regex(/^[A-Za-z0-9._:-]{1,100}$/), date: z.string().date(), currency: z.enum(['DOP', 'USD']), amount: z.string().regex(/^(?:0|[1-9]\d{0,15})\.\d{2}$/).refine(v => BigInt(v.replace('.', '')) > 0n), reference: z.string().min(1).max(60).refine(v => !!normalizeBankRef(v)) });
export type StatementCredit = z.infer<typeof credit>;
/** Deliberately narrow, documented interchange format. No locale guessing, formulas or active content. */
export function parseStatement(csv: string): StatementCredit[] {
    if (Buffer.byteLength(csv, 'utf8') > 500000 || /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/.test(csv))
        throw Error('STATEMENT_INVALID_TEXT');
    const lines = csv.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
    if (lines.shift() !== 'transaction_id,date,currency,amount,reference' || !lines.length || lines.length > 1000)
        throw Error('STATEMENT_FORMAT');
    const ids = new Set<string>();
    return lines.map((line, i) => {
        const values = line.split(',');
        if (values.length !== 5 || values.some(v => v.includes('"') || /^[=+@\-]/.test(v)))
            throw Error(`STATEMENT_ROW_${i + 2}`);
        const row = credit.parse({ transactionId: values[0], date: values[1], currency: values[2], amount: values[3], reference: values[4] });
        if (ids.has(row.transactionId))
            throw Error(`STATEMENT_DUPLICATE_${i + 2}`);
        ids.add(row.transactionId);
        return row;
    });
}
