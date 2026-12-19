// Match CRM payments against verified bank statement lines.
//
// Two channels are checked:
//   Bank transfer  (CRM method "Bank transfer")  <->  incoming SWIFT SNEP lines
//   Card           (CRM method "Card")           <->  "Settlement Entry" card terminal lines
//
// Each CRM payment is paired with at most one bank line and the other way
// round. Every pairing carries the reasons it was made, so a person can check it.
//
//   paid      : found on the bank, nothing odd
//   check     : found, but something needs a human look (amount, date, only weak evidence)
//   missing   : in the CRM, but not on the bank statement
//   notInCrm  : on the bank, but not booked with that method on any order
// Plus "still to be paid": orders with an open balance.

import { formatCents } from '../statement/money.js';

export const CHANNELS = {
  transfer: { method: 'Bank transfer', bankKind: 'transfer_in', label: 'Bank transfer' },
  card: { method: 'Card', bankKind: 'card_settlement', label: 'Card' },
};
const CLOSE_DAYS = 3;
const FAR_DAYS = 14;

const day = iso => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000;
const addDays = (iso, n) => new Date((day(iso) + n) * 86400000).toISOString().slice(0, 10);
const money = (cur, c) => `${cur} ${formatCents(c)}`;

const STOP = new Set(['mr', 'mvr', 'dhr', 'mevr', 'mevrouw', 'mw', 'ms', 'mrs', 'miss', 'de', 'van', 'der', 'den', 'het', 'nv', 'bv', 'vof', 'the', 'and', 'en', 'fam', 'familie', 'heer', 'meneer', 'sir', 'inc', 'ltd', 'llc', 'company', 'co']);
export function nameTokens(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length >= 3 && !STOP.has(t) && !/^\d+$/.test(t));
}

/** Bank lines from verified statements, without duplicates when statements overlap. */
export function collectBankLines(statements) {
  const seen = new Set();
  const lines = [];
  for (const s of statements) {
    if (!s.verification?.ok) continue;
    const st = s.statement;
    for (const t of st.transactions) {
      const key = [st.header.account, t.tradeDate, t.bankRef, t.debit, t.credit, t.balance].join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push({
        id: `${st.header.account}#${t.tradeDate}#${t.bankRef || t.seq}#${t.credit || -t.debit}`,
        file: s.file || '',
        account: st.header.account,
        currency: st.header.currency,
        page: t.page,
        tradeDate: t.tradeDate,
        date: t.cardDate || t.tradeDate,
        cardDate: t.cardDate || null,
        kind: t.kind,
        amount: t.credit,
        debit: t.debit,
        bankRef: t.bankRef,
        message: t.message,
        description: t.description,
        documentNumbers: t.documentNumbers || [],
      });
    }
  }
  return lines;
}

function orderDocs(order) {
  return [order.number, ...order.invoiceNumbers, ...order.quoteNumbers].filter(Boolean).map(n => String(n).toUpperCase());
}
function docHit(line, order) {
  if (!order) return null;
  const docs = orderDocs(order);
  for (const d of line.documentNumbers) {
    const hit = d.prefix ? docs.find(x => x === d.normalized) : docs.find(x => x.endsWith(`-${d.number}`));
    if (hit) return { doc: hit, typed: d.matchedText };
  }
  return null;
}

/**
 * @param {{ snapshot:object, statements:{file:string, statement:object, verification:object}[], from:string, to:string }} input
 */
export function runCheck({ snapshot, statements, from, to }) {
  const warnings = [];
  const verified = statements.filter(s => s.verification?.ok);
  for (const s of statements) if (!s.verification?.ok) warnings.push(`${s.file}: not verified, so it is left out of the check.`);
  const lines = collectBankLines(verified);
  const orders = new Map(snapshot.orders.map(o => [o.id, o]));
  const accounts = verified.map(s => ({ file: s.file, account: s.statement.header.account, currency: s.statement.header.currency, from: s.statement.header.from, to: s.statement.header.to }));

  // Does the bank data cover the period, per currency?
  const currencies = [...new Set(accounts.map(a => a.currency))];
  for (const cur of currencies) {
    const covered = accounts.filter(a => a.currency === cur);
    const minFrom = covered.map(a => a.from).sort()[0];
    const maxTo = covered.map(a => a.to).sort().at(-1);
    if (minFrom > from || maxTo < to) warnings.push(`The ${cur} statements cover ${minFrom} to ${maxTo}, but the check is for ${from} to ${to}. Payments outside the statements will show as not found.`);
  }

  const payments = snapshot.payments.filter(p => p.date >= from && p.date <= to && !p.refund && p.amount > 0);
  const scoped = payments.filter(p => Object.values(CHANNELS).some(c => c.method === p.method));
  for (const cur of new Set(scoped.map(p => p.currency))) {
    if (!currencies.includes(cur)) warnings.push(`There are ${cur} payments in the CRM but no ${cur} bank statement was added. They will show as not found.`);
  }

  const rows = [];
  const matchedPayments = new Set();
  const leftLines = [];
  for (const [channel, ch] of Object.entries(CHANNELS)) {
    const ps = scoped.filter(p => p.method === ch.method);
    const ls = lines.filter(l => l.kind === ch.bankKind && l.date >= addDays(from, -FAR_DAYS) && l.date <= addDays(to, FAR_DAYS));

    // All possible pairs with their evidence.
    const cands = [];
    for (const p of ps) {
      const order = orders.get(p.orderId);
      const names = nameTokens(p.customerName);
      for (const l of ls) {
        const sameCur = p.currency === l.currency;
        const amountEq = sameCur && p.amount === l.amount;
        const dd = Math.abs(day(l.date) - day(p.date));
        const doc = docHit(l, order);
        const msgTokens = new Set(nameTokens(l.message));
        const nameHit = names.find(t => msgTokens.has(t)) || null;
        if (!amountEq && !doc) continue;
        if (!doc && dd > FAR_DAYS) continue;
        cands.push({ p, l, amountEq, sameCur, dd, doc, nameHit });
      }
    }
    // How many equally plausible partners does each side have (same amount, close date)?
    const closeFor = new Map();
    const closeForLine = new Map();
    for (const c of cands) if (c.amountEq && c.dd <= CLOSE_DAYS) {
      closeFor.set(c.p.id, (closeFor.get(c.p.id) || 0) + 1);
      closeForLine.set(c.l.id, (closeForLine.get(c.l.id) || 0) + 1);
    }
    for (const c of cands) {
      const unique = closeFor.get(c.p.id) === 1 && closeForLine.get(c.l.id) === 1;
      const sameDayCard = channel === 'card' && c.amountEq && c.dd === 0;
      if (c.doc && c.amountEq) { c.score = 100; c.group = c.dd > FAR_DAYS ? 'check' : 'paid'; }
      else if (c.amountEq && c.dd <= CLOSE_DAYS && c.nameHit) { c.score = 90; c.group = 'paid'; }
      else if (sameDayCard) { c.score = 85; c.group = 'paid'; }
      else if (c.amountEq && c.dd <= CLOSE_DAYS && unique) { c.score = 80; c.group = 'paid'; c.weak = true; }
      else if (c.amountEq && c.dd <= CLOSE_DAYS) { c.score = 70; c.group = 'check'; c.ambiguous = true; }
      else if (c.doc) { c.score = 60; c.group = 'check'; }
      else if (c.amountEq && c.nameHit) { c.score = 50; c.group = 'check'; }
      else { c.score = 40; c.group = 'check'; }
    }
    cands.sort((a, b) => b.score - a.score || a.dd - b.dd || a.l.tradeDate.localeCompare(b.l.tradeDate));

    const usedP = new Set();
    const usedL = new Set();
    for (const c of cands) {
      if (usedP.has(c.p.id) || usedL.has(c.l.id)) continue;
      usedP.add(c.p.id); usedL.add(c.l.id); matchedPayments.add(c.p.id);
      rows.push(pairRow(channel, c, orders));
    }
    for (const p of ps) if (!usedP.has(p.id)) rows.push(missingRow(channel, p, lines, usedL, currencies));
    for (const l of ls) if (!usedL.has(l.id) && l.date >= from && l.date <= to) leftLines.push([channel, l]);
  }
  for (const [channel, l] of leftLines) rows.push(notInCrmRow(channel, l, snapshot, orders, matchedPayments));

  // Orders paid more than once (e.g. bank transfer and cash for the same money).
  for (const r of rows) {
    const o = r.payment && orders.get(r.payment.orderId);
    if (o && o.balance < 0 && !o.canceled) {
      const others = snapshot.payments.filter(p => p.orderId === o.id && p.id !== r.payment.id && !p.refund).map(p => `${p.method} ${money(p.currency, p.amount)} on ${p.date}`);
      r.reasons.push({ ok: false, text: `Order is paid ${money(o.currency, -o.balance)} too much${others.length ? ` (other payments: ${others.join(', ')})` : ''}. Booked twice?` });
      if (r.group === 'paid') r.group = 'check';
      r.flags.push('overpaid');
    }
  }

  const openOrders = snapshot.orders
    .filter(o => !o.canceled && o.balance > 0 && (!o.createdAt || o.createdAt <= to))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(o => ({ id: o.id, number: o.number, customerName: o.customerName, createdAt: o.createdAt, status: o.status, currency: o.currency, total: o.total, paid: o.paid, credited: o.credited, balance: o.balance }));

  rows.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.payment?.orderNumber || '').localeCompare(b.payment?.orderNumber || ''));
  rows.forEach((r, i) => { r.id = `r${i + 1}`; });

  const summary = {};
  for (const g of ['paid', 'check', 'missing', 'notInCrm']) {
    const list = rows.filter(r => r.group === g);
    summary[g] = { count: list.length, byChannel: Object.fromEntries(Object.keys(CHANNELS).map(c => [c, list.filter(r => r.channel === c).length])), sums: sumByCurrency(list.map(r => r.payment ? [r.payment.currency, r.payment.amount] : [r.line.currency, r.line.amount])) };
  }
  summary.open = { count: openOrders.length, sums: sumByCurrency(openOrders.map(o => [o.currency, o.balance])) };

  return { from, to, createdAt: new Date().toISOString(), snapshotTakenAt: snapshot.takenAt, company: snapshot.company, accounts, warnings, rows, openOrders, summary, bankLinesUsed: lines.length };
}

function sumByCurrency(pairs) {
  const s = {};
  for (const [c, v] of pairs) s[c] = (s[c] || 0) + v;
  return s;
}

function lineInfo(l) {
  return { id: l.id, file: l.file, account: l.account, currency: l.currency, page: l.page, tradeDate: l.tradeDate, cardDate: l.cardDate, amount: l.amount, bankRef: l.bankRef, message: l.message, description: l.description, kind: l.kind };
}

function pairRow(channel, c, orders) {
  const { p, l } = c;
  const reasons = [];
  const dateWord = channel === 'card' ? 'Card swipe' : 'Bank';
  if (c.doc) reasons.push({ ok: true, text: `${c.doc.doc} is written in the bank message ("${c.doc.typed}")` });
  if (c.amountEq) reasons.push({ ok: true, text: `Same amount: ${money(p.currency, p.amount)}` });
  else if (!c.sameCur) reasons.push({ ok: false, text: `Different currency: CRM ${money(p.currency, p.amount)}, bank ${money(l.currency, l.amount)}` });
  else reasons.push({ ok: false, text: `Amount differs: CRM ${money(p.currency, p.amount)}, bank ${money(l.currency, l.amount)} (difference ${money(p.currency, l.amount - p.amount)})` });
  if (c.dd === 0) reasons.push({ ok: true, text: `${dateWord} date is the same day as in the CRM (${p.date})` });
  else reasons.push({ ok: c.dd <= CLOSE_DAYS, text: `${dateWord} date ${l.date}, CRM date ${p.date}: ${c.dd} day${c.dd === 1 ? '' : 's'} apart` });
  if (c.nameHit) reasons.push({ ok: true, text: `Customer name "${c.nameHit}" is in the bank message` });
  if (c.weak) reasons.push({ ok: true, text: 'No order number or name in the bank message, but this is the only bank line with this amount near this date' });
  if (c.ambiguous) reasons.push({ ok: false, text: 'More than one bank line or CRM payment has this amount near this date. Make sure this is the right one.' });
  const evidence = c.doc && c.amountEq ? 'Order nr + amount' : c.amountEq && c.nameHit && c.dd <= CLOSE_DAYS ? 'Name + amount + date' : channel === 'card' && c.amountEq && c.dd === 0 ? 'Card swipe same day + amount' : c.weak ? 'Amount + date only (the only match)' : '';
  return { group: c.group, channel, date: p.date, payment: p, line: lineInfo(l), order: orderInfo(orders.get(p.orderId)), reasons, flags: [], evidence, todo: c.group === 'paid' ? '' : todoFor(c) };
}

function todoFor(c) {
  if (!c.sameCur) return 'Check the currency booked in the CRM.';
  if (c.doc && !c.amountEq) return 'Check the amount booked in the CRM.';
  if (c.ambiguous) return 'Confirm this bank line belongs to this order.';
  if (c.dd > CLOSE_DAYS) return 'Dates far apart: confirm this is the same payment.';
  return 'Confirm this is the same payment.';
}

function orderInfo(o) {
  return o ? { id: o.id, number: o.number, status: o.status, currency: o.currency, total: o.total, paid: o.paid, balance: o.balance, invoiceNumbers: o.invoiceNumbers, quoteNumbers: o.quoteNumbers } : null;
}

function missingRow(channel, p, lines, usedL, currencies) {
  const reasons = [{ ok: false, text: `No ${channel === 'card' ? 'card settlement' : 'incoming bank transfer'} of ${money(p.currency, p.amount)} found near ${p.date}` }];
  let todo = channel === 'card' ? 'Ask staff: was this really paid by card?' : 'Ask staff or the customer: cash, card, or not paid?';
  if (!currencies.includes(p.currency)) { reasons.push({ ok: false, text: `Paid in ${p.currency}, but no ${p.currency} statement was added` }); todo = `Add the ${p.currency} statement, or check the currency in the CRM.`; }
  // Same money arriving through the other channel?
  const otherKind = channel === 'card' ? 'transfer_in' : 'card_settlement';
  const other = lines.find(l => l.kind === otherKind && !usedL.has(l.id) && l.currency === p.currency && l.amount === p.amount && Math.abs(day(l.date) - day(p.date)) <= CLOSE_DAYS);
  if (other) { reasons.push({ ok: false, text: `There is a ${otherKind === 'transfer_in' ? 'bank transfer' : 'card settlement'} of the same amount on ${other.date}: maybe booked with the wrong method` }); todo = 'Check the payment method in the CRM.'; }
  return { group: 'missing', channel, date: p.date, payment: p, line: other ? lineInfo(other) : null, order: null, reasons, flags: [], todo };
}

function notInCrmRow(channel, l, snapshot, orders, matchedPayments) {
  const reasons = [{ ok: false, text: `No CRM ${CHANNELS[channel].label.toLowerCase()} payment matches this ${money(l.currency, l.amount)}` }];
  let todo = 'Find the order and book the payment, or explain it.';
  let orderRef = null;
  for (const o of orders.values()) {
    const hit = docHit(l, o);
    if (!hit) continue;
    orderRef = orderInfo(o);
    const ps = snapshot.payments.filter(p => p.orderId === o.id && !p.refund);
    const same = ps.find(p => p.amount === l.amount && p.currency === l.currency);
    if (same) { reasons.push({ ok: false, text: `${hit.doc} (${o.customerName}) has this amount booked as ${same.method} on ${same.date}` }); todo = `Change the payment method on ${o.number} to ${CHANNELS[channel].method}.`; }
    else { reasons.push({ ok: false, text: `The message names ${hit.doc} (${o.customerName}), but that order has no payment of this amount` }); todo = `Book the payment on ${o.number}.`; }
    break;
  }
  if (!orderRef) {
    const loose = snapshot.payments.find(p => !p.refund && !matchedPayments.has(p.id) && p.method !== CHANNELS[channel].method && p.currency === l.currency && p.amount === l.amount && Math.abs(day(p.date) - day(l.date)) <= CLOSE_DAYS);
    if (loose) { reasons.push({ ok: false, text: `${loose.orderNumber} (${loose.customerName}) has this amount booked as ${loose.method} on ${loose.date}` }); todo = 'Check whether that payment has the wrong method.'; orderRef = orderInfo(orders.get(loose.orderId)); }
  }
  return { group: 'notInCrm', channel, date: l.date, payment: null, line: lineInfo(l), order: orderRef, reasons, flags: [], todo };
}
