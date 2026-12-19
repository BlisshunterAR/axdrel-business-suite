#!/usr/bin/env node
// Usage: node bin/read-statement.js <statement.pdf> [output-folder]
// Writes <name>.text.txt (what the PDF says), <name>.transactions.csv,
// <name>.json and prints the checks. Exit code 1 if any check fails.
import fs from 'node:fs';
import path from 'node:path';
import { readStatementPdf, textDataToPlainText, transactionsToCsv, StatementReadError } from '../src/statement/index.js';
import { formatCents as f } from '../src/statement/money.js';

const [file, outDir] = process.argv.slice(2);
if (!file) { console.error('Usage: read-statement <statement.pdf> [output-folder]'); process.exit(2); }

try {
  const { textData, statement, verification } = await readStatementPdf(fs.readFileSync(file));
  const st = statement;
  console.log(`${st.header.name} · account ${st.header.account} (${st.header.currency}) · ${st.header.from} to ${st.header.to} · ${st.pages} pages`);
  console.log(`Opening ${f(st.opening)} · credits ${f(st.totals.credit)} · debits ${f(st.totals.debit)} · closing ${f(st.closing)}`);
  const kinds = {};
  for (const t of st.transactions) kinds[t.kind] = (kinds[t.kind] || 0) + 1;
  console.log(`${st.transactions.length} transactions: ${Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  console.log('');
  for (const c of verification.checks) console.log(`${c.ok ? 'OK  ' : 'FAIL'}  ${c.name}: ${c.detail}`);
  console.log('');
  console.log(verification.ok ? 'STATEMENT VERIFIED: every number matches the bank\'s own totals.' : 'STATEMENT NOT VERIFIED: do not use these numbers.');
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    const base = path.join(outDir, path.basename(file).replace(/\.pdf$/i, ''));
    fs.writeFileSync(`${base}.text.txt`, textDataToPlainText(textData));
    fs.writeFileSync(`${base}.transactions.csv`, '\ufeff' + transactionsToCsv(st));
    fs.writeFileSync(`${base}.json`, JSON.stringify({ statement: st, verification }, null, 2));
    console.log(`Written: ${base}.text.txt, .transactions.csv, .json`);
  }
  process.exit(verification.ok ? 0 : 1);
} catch (err) {
  if (err instanceof StatementReadError) { console.error(`COULD NOT READ STATEMENT: ${err.message}`); process.exit(1); }
  throw err;
}
