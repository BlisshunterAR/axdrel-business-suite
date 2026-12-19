// Step 3: prove that what was read is exactly what the bank printed.
//
// The statement carries its own control numbers, so a single wrong digit,
// a missed line, an extra line or a debit read as a credit always shows up:
//   1. Each line: previous balance + credit - debit = balance on that line.
//   2. The oldest line starts from the opening balance.
//   3. The newest line ends on the closing balance.
//   4. Sum of all debits  = the bank's debit total.
//   5. Sum of all credits = the bank's credit total.
//   6. Opening + credits - debits = closing.
//   7. Every date lies inside the statement period.

import { formatCents as f } from './money.js';

/**
 * @returns {{ ok:boolean, checks:{ name:string, ok:boolean, detail:string }[], order:'newest-first'|'oldest-first'|null }}
 */
export function verifyStatement(st) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
  const tx = st.transactions;

  add('Transactions found', tx.length > 0, `${tx.length} lines`);

  // Work out the printing order from the balance chain itself.
  const chain = order => {
    const list = order === 'newest-first' ? [...tx].reverse() : tx; // list is oldest -> newest
    let prev = st.opening;
    for (const t of list) {
      const expect = prev + t.credit - t.debit;
      if (expect !== t.balance) return { ok: false, at: t, expect };
      prev = t.balance;
    }
    return { ok: true, last: prev };
  };
  let order = null;
  let result = null;
  for (const o of ['newest-first', 'oldest-first']) {
    const r = chain(o);
    if (r.ok) { order = o; result = r; break; }
    if (!result) result = r;
  }
  if (order) {
    add('Every line follows from the line before (balance chain)', true, `All ${tx.length} balances add up, starting at the opening balance ${f(st.opening)}.`);
    add('Last balance equals closing balance', result.last === st.closing, `${f(result.last)} vs closing ${f(st.closing)}`);
  } else {
    const t = result.at;
    add('Every line follows from the line before (balance chain)', false,
      `Breaks at page ${t.page}, ${t.tradeDate} "${t.description || t.descriptionLines.join(' ')}": expected balance ${f(result.expect)}, statement says ${f(t.balance)}.`);
  }

  const sumDebit = tx.reduce((s, t) => s + t.debit, 0);
  const sumCredit = tx.reduce((s, t) => s + t.credit, 0);
  add('Debits add up to the bank total', sumDebit === st.totals.debit, `${f(sumDebit)} vs bank total ${f(st.totals.debit)}`);
  add('Credits add up to the bank total', sumCredit === st.totals.credit, `${f(sumCredit)} vs bank total ${f(st.totals.credit)}`);
  add('Opening + credits - debits = closing', st.opening + st.totals.credit - st.totals.debit === st.closing,
    `${f(st.opening)} + ${f(st.totals.credit)} - ${f(st.totals.debit)} = ${f(st.opening + st.totals.credit - st.totals.debit)} vs closing ${f(st.closing)}`);

  const outside = tx.filter(t => t.tradeDate < st.header.from || t.tradeDate > st.header.to);
  add('All dates inside the statement period', outside.length === 0,
    outside.length ? `${outside.length} outside ${st.header.from}..${st.header.to}, first on page ${outside[0].page}` : `${st.header.from} to ${st.header.to}`);

  if (order) {
    const dates = order === 'newest-first' ? [...tx].reverse() : tx;
    const back = dates.findIndex((t, i) => i && t.tradeDate < dates[i - 1].tradeDate);
    add('Dates are in order', back === -1, back === -1 ? `Printed ${order.replace('-', ' ')}` : `Out of order at page ${dates[back].page}`);
  }

  return { ok: checks.every(c => c.ok), checks, order };
}
