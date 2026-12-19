// Step 2: read a Trustbank Amanah "Statement of Account" from its text data.
//
// Strict by design. Every piece of text on every page must be understood:
// a header field, a column title, a transaction cell, the opening balance,
// the totals, or the page footer. Anything else stops the reader with an
// error that names the page and the text, instead of guessing.
//
// After reading, verify() proves the result with the bank's own numbers
// (see ./verify.js). A statement is only usable when every check passes.

import { parseAmount, parseBalance, parseDmy } from './money.js';
import { findDocumentNumbers } from './references.js';

export const BANK_ID = 'trustbank-amanah';

const COLUMNS = ['trade', 'value', 'desc', 'debit', 'credit', 'balance'];
const FOOTER = /^Trustbank Amanah Online Banking Services\b/;

/** Quick test used to pick the right reader for a PDF. */
export function looksLikeTrustbank(textData) {
  const first = textData.pages[0]?.items.map(i => i.str) ?? [];
  return first.some(s => FOOTER.test(s)) && first.includes('Statement of Account') && first.some(s => s.startsWith('accountNo_Eng:'));
}

export class StatementReadError extends Error {
  constructor(message, { page, text } = {}) {
    super(page ? `Page ${page}: ${message}${text !== undefined ? ` ("${text}")` : ''}` : message);
    this.page = page;
    this.text = text;
  }
}

/**
 * @param {{pages:{number:number,items:{str:string,x:number,y:number,w:number}[]}[]}} textData
 * @returns {{ bank:string, header:object, opening:number, closing:number, totals:{debit:number,credit:number}, availableBalance:number|null, transactions:object[], pages:number }}
 */
export function readTrustbankStatement(textData) {
  if (!textData.pages.length) throw new StatementReadError('The PDF has no pages.');
  const header = {};
  let opening = null;
  let closing = null;
  let availableBalance = null;
  let totals = null;
  const transactions = [];

  for (const page of textData.pages) {
    const p = page.number;
    const items = page.items.map(it => ({ ...it, cx: it.x + it.w / 2 }));
    const used = new Set();
    const use = it => used.add(it);

    // Footer
    for (const it of items) if (FOOTER.test(it.str)) use(it);

    // Column titles: one row holding all six titles.
    const titles = findTitleRow(items, p);
    titles.all.forEach(use);
    const centers = Object.fromEntries(COLUMNS.map(c => [c, titles[c].cx]));
    const currencyInTitles = /\((\w{3})\)$/.exec(titles.debit.str)?.[1];
    if (!currencyInTitles || /\((\w{3})\)$/.exec(titles.credit.str)?.[1] !== currencyInTitles) {
      throw new StatementReadError('Debit and Credit columns do not show the same currency.', { page: p });
    }
    const nearest = it => COLUMNS.reduce((best, c) => Math.abs(it.cx - centers[c]) < Math.abs(it.cx - centers[best]) ? c : best, COLUMNS[0]);

    // Page header (above the column titles).
    const pageHeader = {};
    for (const it of items) {
      if (used.has(it) || it.y >= titles.y) continue;
      if (it.str === 'Statement of Account') { use(it); continue; }
      const field = readHeaderField(it.str);
      if (!field) throw new StatementReadError('Unknown text above the table.', { page: p, text: it.str });
      Object.assign(pageHeader, field);
      use(it);
    }
    for (const key of ['account', 'name', 'currency', 'from', 'to', 'printedAt']) {
      if (pageHeader[key] === undefined) throw new StatementReadError(`Page header is missing "${key}".`, { page: p });
      if (p === 1) header[key] = pageHeader[key];
      else if (header[key] !== pageHeader[key]) throw new StatementReadError(`Page header "${key}" differs from page 1 (${pageHeader[key]} vs ${header[key]}).`, { page: p });
    }
    for (const key of ['branch', 'accountType', 'availableBalanceHeader', 'blocked', 'pending']) if (p === 1 && pageHeader[key] !== undefined) header[key] = pageHeader[key];
    if (currencyInTitles !== header.currency) throw new StatementReadError(`Columns are in ${currencyInTitles} but the header says ${header.currency}.`, { page: p });

    const body = items.filter(it => !used.has(it) && it.y > titles.y).sort((a, b) => a.y - b.y || a.x - b.x);

    // Opening balance block: "Opening Balance (SRD):" with the amount just below it.
    for (const it of body) {
      const m = /^Opening Balance \((\w{3})\):$/.exec(it.str);
      if (!m) continue;
      if (m[1] !== header.currency) throw new StatementReadError('Opening balance is in another currency.', { page: p, text: it.str });
      if (opening !== null) throw new StatementReadError('Opening balance appears twice.', { page: p });
      const val = body.find(v => !used.has(v) && v !== it && v.y > it.y && v.y - it.y < 20 && parseBalance(v.str) !== null);
      if (!val) throw new StatementReadError('Opening balance label has no amount under it.', { page: p });
      opening = parseBalance(val.str);
      use(it); use(val);
    }

    // Totals block: starts at "Total From .. To ..", everything below belongs to it.
    const totalLabel = body.find(it => /^Total From \d{2}\/\d{2}\/\d{4} To \d{2}\/\d{2}\/\d{4}$/.test(it.str));
    let tableEndY = Infinity;
    if (totalLabel) {
      if (totals) throw new StatementReadError('Totals appear twice.', { page: p });
      tableEndY = totalLabel.y - 3;
      use(totalLabel);
      const [, tf, tt] = /^Total From (\S+) To (\S+)$/.exec(totalLabel.str);
      if (parseDmy(tf) !== header.from || parseDmy(tt) !== header.to) throw new StatementReadError('Totals period differs from the header period.', { page: p, text: totalLabel.str });
      const below = body.filter(it => it.y >= tableEndY && !used.has(it));
      totals = {};
      for (const it of below) {
        const amt = parseAmount(it.str);
        if (amt !== null && Math.abs(it.y - totalLabel.y) < 4) {
          const col = nearest(it);
          if (col !== 'debit' && col !== 'credit') throw new StatementReadError('Total amount is not under Debit or Credit.', { page: p, text: it.str });
          if (totals[col] !== undefined) throw new StatementReadError(`Two ${col} totals.`, { page: p, text: it.str });
          totals[col] = amt; use(it); continue;
        }
        const av = /^Available Balance: (\S+)(?: (CR|DR))?$/.exec(it.str);
        if (av) {
          let sign = av[2];
          if (!sign) {
            const s = below.find(v => !used.has(v) && /^(CR|DR)$/.test(v.str) && v.y > it.y && v.y - it.y < 16);
            if (!s) throw new StatementReadError('Available balance has no CR/DR.', { page: p, text: it.str });
            sign = s.str; use(s);
          }
          availableBalance = parseBalance(`${av[1]} ${sign}`);
          if (availableBalance === null) throw new StatementReadError('Available balance is not an amount.', { page: p, text: it.str });
          use(it); continue;
        }
        const cl = /^Closing Balance \((\w{3})\):$/.exec(it.str);
        if (cl) {
          if (cl[1] !== header.currency) throw new StatementReadError('Closing balance is in another currency.', { page: p, text: it.str });
          const val = below.find(v => !used.has(v) && v.y > it.y && v.y - it.y < 20 && parseBalance(v.str) !== null);
          if (!val) throw new StatementReadError('Closing balance label has no amount under it.', { page: p });
          closing = parseBalance(val.str);
          use(it); use(val); continue;
        }
      }
      if (totals.debit === undefined || totals.credit === undefined) throw new StatementReadError('Totals row is missing the debit or credit total.', { page: p });
    }

    // Transactions: each starts with a date in the Trade Date column.
    const table = body.filter(it => !used.has(it) && it.y < tableEndY);
    const anchors = table.filter(it => nearest(it) === 'trade' && parseDmy(it.str) !== null);
    for (const a of anchors) use(a);
    const rows = anchors.map(a => ({ anchor: a, cells: { trade: [a], value: [], desc: [], debit: [], credit: [], balance: [] } }));

    for (const it of table) {
      if (used.has(it)) continue;
      const col = nearest(it);
      // Belongs to the last transaction that starts at or above this text.
      let row = null;
      for (const r of rows) if (r.anchor.y <= it.y + 1) row = r;
      if (!row) {
        // Text above the first transaction on this page: only a description
        // continuing from the previous page is allowed.
        const prev = transactions[transactions.length - 1];
        if (col === 'desc' && prev) { prev.descriptionLines.push(it.str); prev.continuedOnPage = p; use(it); continue; }
        throw new StatementReadError('Text above the first transaction that is not part of any transaction.', { page: p, text: it.str });
      }
      row.cells[col].push(it);
      use(it);
    }

    for (const r of rows) transactions.push(buildTransaction(r, p, transactions.length + 1));

    const leftover = items.filter(it => !used.has(it));
    if (leftover.length) throw new StatementReadError('Text that the reader does not understand.', { page: p, text: leftover[0].str });
  }

  if (opening === null) throw new StatementReadError('No opening balance found.');
  if (closing === null || !totals) throw new StatementReadError('No totals / closing balance found. Is the last page missing?');
  for (const t of transactions) finishDescription(t);
  return { bank: BANK_ID, header, opening, closing, totals, availableBalance, transactions, pages: textData.pages.length };
}

function findTitleRow(items, p) {
  const trade = items.filter(it => it.str === 'Trade Date');
  for (const t of trade) {
    const same = items.filter(it => Math.abs(it.y - t.y) < 2);
    const pick = test => same.filter(it => test(it.str));
    const value = pick(s => s === 'Value Date');
    const desc = pick(s => s === 'Description');
    const debit = pick(s => /^Debit \(\w{3}\)$/.test(s));
    const credit = pick(s => /^Credit \(\w{3}\)$/.test(s));
    const balance = pick(s => s === 'Balance');
    if ([value, desc, debit, credit, balance].every(a => a.length === 1)) {
      const row = { trade: t, value: value[0], desc: desc[0], debit: debit[0], credit: credit[0], balance: balance[0], y: t.y };
      const order = COLUMNS.map(c => row[c].cx);
      if (order.some((cx, i) => i && cx <= order[i - 1])) throw new StatementReadError('Column titles are not in the expected order.', { page: p });
      row.all = COLUMNS.map(c => row[c]);
      return row;
    }
  }
  throw new StatementReadError('Could not find the table column titles (Trade Date, Value Date, Description, Debit, Credit, Balance). This does not look like a Trustbank statement page.', { page: p });
}

function readHeaderField(s) {
  let m;
  if ((m = /^Date: \w+, (\d{1,2} \w{3} \d{4} \d{1,2}:\d{2}:\d{2} [AP]M)$/.exec(s))) return { printedAt: m[1] };
  if ((m = /^Branch: (.+)$/.exec(s))) return { branch: m[1] };
  if ((m = /^Name: (.+)$/.exec(s))) return { name: m[1] };
  // The PDF sometimes glues "From Date" and "To Date" into one piece of text.
  if ((m = /^From Date: (\d{2}\/\d{2}\/\d{4}) ?To Date: (\d{2}\/\d{2}\/\d{4})$/.exec(s))) return { from: dmy(m[1], s), to: dmy(m[2], s) };
  if ((m = /^From Date: (\d{2}\/\d{2}\/\d{4})$/.exec(s))) return { from: dmy(m[1], s) };
  if ((m = /^To Date: (\d{2}\/\d{2}\/\d{4})$/.exec(s))) return { to: dmy(m[1], s) };
  if ((m = /^accountNo_Eng: ([\d-]+)$/.exec(s))) return { account: m[1] };
  if ((m = /^Account Type: (.+)$/.exec(s))) return { accountType: m[1] };
  if ((m = /^Account Available Balance: (.+)$/.exec(s))) return { availableBalanceHeader: bal(m[1], s) };
  if ((m = /^Currency: (\w{3})$/.exec(s))) return { currency: m[1] };
  if ((m = /^Blocked Balance: (.+)$/.exec(s))) return { blocked: amt(m[1], s) };
  if ((m = /^Pending settlements: (.+)$/.exec(s))) return { pending: amt(m[1], s) };
  return null;
}
function dmy(t, s) { const v = parseDmy(t); if (!v) throw new StatementReadError('Bad date in header.', { text: s }); return v; }
function amt(t, s) { const v = parseAmount(t); if (v === null) throw new StatementReadError('Bad amount in header.', { text: s }); return v; }
function bal(t, s) { const v = parseBalance(t); if (v === null) throw new StatementReadError('Bad balance in header.', { text: s }); return v; }

function buildTransaction(r, page, seq) {
  const c = r.cells;
  const only = (col, what) => {
    if (c[col].length !== 1) throw new StatementReadError(`Transaction on ${r.anchor.str} has ${c[col].length} ${what} values, expected 1.`, { page, text: c[col].map(i => i.str).join(' | ') });
    return c[col][0].str;
  };
  const tradeDate = parseDmy(r.anchor.str);
  const valueDate = parseDmy(only('value', 'value date'));
  if (!valueDate) throw new StatementReadError('Value date is not a date.', { page, text: c.value[0].str });
  if (c.debit.length + c.credit.length !== 1) {
    throw new StatementReadError(`Transaction on ${r.anchor.str} must have exactly one amount (debit or credit), found ${c.debit.length + c.credit.length}.`, { page, text: [...c.debit, ...c.credit].map(i => i.str).join(' | ') });
  }
  const amountItem = c.debit[0] || c.credit[0];
  const amount = parseAmount(amountItem.str);
  if (amount === null) throw new StatementReadError('Amount is not a number.', { page, text: amountItem.str });
  if (amountItem.y !== r.anchor.y) throw new StatementReadError('Amount is not on the same line as its date.', { page, text: amountItem.str });
  const balanceText = c.balance.sort((a, b) => a.y - b.y || a.x - b.x).map(i => i.str).join(' ');
  const balance = parseBalance(balanceText);
  if (balance === null) throw new StatementReadError('Balance is not an amount with CR/DR.', { page, text: balanceText });
  if (!c.desc.length) throw new StatementReadError(`Transaction on ${r.anchor.str} has no description.`, { page });
  const descriptionLines = c.desc.sort((a, b) => a.y - b.y || a.x - b.x).map(i => i.str);
  return {
    seq,
    page,
    tradeDate,
    valueDate,
    debit: c.debit.length ? amount : 0,
    credit: c.credit.length ? amount : 0,
    balance,
    descriptionLines,
  };
}

// Description lines are wrapped by the bank. Rejoin them and split out the
// parts: "SWIFT SNEP # 1225616,INV 2026 12 00531 ..." -> type, bank ref, message.
function finishDescription(t) {
  let text = '';
  for (const line of t.descriptionLines) {
    if (!text) text = line;
    else if (/-$/.test(text)) text += line; // "INV-" + "2026-12-00525"
    else text += ' ' + line;
  }
  t.description = text;
  const m = /^(.*?)\s*#\s*(\d+)\s*,?\s*(.*)$/.exec(text);
  if (m) { t.type = m[1].trim(); t.bankRef = m[2]; t.message = undouble(m[3].trim()); }
  else { t.type = text; t.bankRef = ''; t.message = ''; }
  t.kind = classify(t);
  t.documentNumbers = findDocumentNumbers(t.message);
  // Card terminal settlements carry the day of the swipe: "POS Purchase ref.635100902227-17/12/26@".
  const card = /ref\.(\d+)-(\d{2})\/(\d{2})\/(\d{2})@?/.exec(t.message);
  t.cardDate = t.kind === 'card_settlement' && card ? parseDmy(`${card[2]}/${card[3]}/20${card[4]}`) : null;
  t.cardRef = t.kind === 'card_settlement' && card ? card[1] : '';
}

// The bank prints the payer's message twice ("tbv Santokhi A tbv Santokhi A").
// Keep one copy, but only when both halves are exactly the same.
export function undouble(msg) {
  const compact = msg.replace(/\s+/g, '');
  if (!compact || compact.length % 2) return msg;
  const half = compact.slice(0, compact.length / 2);
  if (half !== compact.slice(compact.length / 2)) return msg;
  let seen = 0;
  for (let i = 0; i < msg.length; i++) {
    if (!/\s/.test(msg[i])) seen++;
    if (seen === half.length) return msg.slice(0, i + 1).trim();
  }
  return msg;
}

function classify(t) {
  const type = t.type.toLowerCase();
  if (type.startsWith('swift snep') || type.startsWith('swift')) return t.credit ? 'transfer_in' : 'transfer_out';
  if (type.startsWith('settlement entry')) return t.credit ? 'card_settlement' : 'other';
  if (type.startsWith('pos withdr')) return 'card_purchase';
  if (type.startsWith('cash withdrawal')) return 'cash_withdrawal';
  if (type.startsWith('cash deposit')) return 'cash_deposit';
  if (type.startsWith('fees') || type.includes('monthly fee') || type.startsWith('btw')) return 'bank_fee';
  if (type === 'so' || type.startsWith('so ')) return 'standing_order';
  return t.credit ? 'other_in' : 'other_out';
}
