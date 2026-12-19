// Read a bank statement PDF: PDF -> text data -> transactions -> verified.
import { pdfToTextData, textDataToPlainText } from './pdf-text.js';
import { looksLikeTrustbank, readTrustbankStatement, StatementReadError } from './trustbank.js';
import { verifyStatement } from './verify.js';
import { formatCents } from './money.js';

export { StatementReadError, pdfToTextData, textDataToPlainText, verifyStatement };

const READERS = [{ id: 'trustbank-amanah', name: 'Trustbank Amanah', detect: looksLikeTrustbank, read: readTrustbankStatement }];

/** Read text data that was already extracted from the PDF. */
export function readStatementText(textData) {
  const reader = READERS.find(r => r.detect(textData));
  if (!reader) throw new StatementReadError('This PDF is not a bank statement layout the program knows (supported: Trustbank Amanah).');
  const statement = reader.read(textData);
  const verification = verifyStatement(statement);
  return { statement, verification };
}

/** Read a statement PDF from its bytes. Never throws on a bad check: look at verification.ok. */
export async function readStatementPdf(bytes) {
  const textData = await pdfToTextData(bytes);
  return { textData, ...readStatementText(textData) };
}

const CSV_COLS = ['seq', 'page', 'tradeDate', 'valueDate', 'kind', 'type', 'bankRef', 'message', 'debit', 'credit', 'balance', 'description'];

/** Transactions as CSV (amounts as 1234.56, no thousands separator), oldest first as printed order is kept in "seq". */
export function transactionsToCsv(statement) {
  const esc = v => { const s = String(v ?? ''); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const money = c => (c === 0 ? '' : formatCents(c).replace(/,/g, ''));
  const lines = [CSV_COLS.join(',')];
  for (const t of statement.transactions) {
    lines.push(CSV_COLS.map(k => (k === 'debit' || k === 'credit' || k === 'balance' ? (k === 'balance' ? formatCents(t.balance).replace(/,/g, '') : money(t[k])) : esc(t[k]))).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}
