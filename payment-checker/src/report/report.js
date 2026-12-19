// The report for a person to tick off: Excel and a printable page (Save as PDF).
import { formatCents } from '../statement/money.js';
import { buildXlsx } from './xlsx.js';
import { CHANNELS } from '../match/match.js';

export const GROUPS = [
  ['missing', 'In the CRM, NOT on the bank'],
  ['check', 'Found, but something to check'],
  ['notInCrm', 'On the bank, NOT in the CRM'],
  ['paid', 'Paid, found on the bank'],
];
const label = Object.fromEntries(GROUPS);
const money = (cur, c) => `${cur} ${formatCents(c)}`;
const sums = s => Object.entries(s || {}).map(([c, v]) => money(c, v)).join(' + ') || '-';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nice = iso => { if (!iso) return ''; const [y, m, d] = iso.split('-'); return `${+d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m - 1]} ${y}`; };

function rowAmount(r) { return r.payment ? [r.payment.currency, r.payment.amount] : [r.line.currency, r.line.amount]; }
function rowWho(r) { return r.payment ? `${r.payment.customerName}` : (r.order ? `${r.order.number}` : ''); }
function rowOrder(r) { return r.payment?.orderNumber || r.order?.number || ''; }
function bankText(r) { return r.line ? `${r.line.tradeDate}${r.line.cardDate && r.line.cardDate !== r.line.tradeDate ? ` (swipe ${r.line.cardDate})` : ''} · ${money(r.line.currency, r.line.amount)} · ${r.line.message || r.line.description} · p.${r.line.page}` : ''; }
function why(r) { return r.reasons.filter(x => !x.ok).map(x => x.text).join(' · ') || (r.evidence ? `${r.evidence}: ` : '') + r.reasons.map(x => x.text).join(' · '); }

/**
 * @param {object} check  result of runCheck
 * @param {{ ticks?:object, notes?:object, include?:object }} marks
 */
export function reportXlsx(check, { ticks = {}, notes = {} } = {}) {
  const head = [`Payment check ${check.from} to ${check.to}`];
  const summary = [
    [{ v: head[0], bold: true }],
    [`Company: ${check.company || ''}`],
    [`CRM data from: ${check.snapshotTakenAt}`],
    [`Check made: ${check.createdAt}`],
    ['Statements: ' + check.accounts.map(a => `${a.file} (${a.account}, ${a.currency}, ${a.from} to ${a.to})`).join('; ')],
    [],
    [{ v: 'Group', bold: true }, { v: 'Bank transfer', bold: true }, { v: 'Card', bold: true }, { v: 'Total count', bold: true }, { v: 'Amount', bold: true }],
    ...GROUPS.map(([g, l]) => [l, check.summary[g].byChannel.transfer, check.summary[g].byChannel.card, check.summary[g].count, sums(check.summary[g].sums)]),
    ['Still to be paid (open orders)', '', '', check.summary.open.count, sums(check.summary.open.sums)],
    [],
    ...check.warnings.map(w => [`Warning: ${w}`]),
  ];
  const sheets = [{ name: 'Summary', rows: summary, widths: [40, 14, 10, 12, 30] }];
  for (const [g, l] of GROUPS) {
    const rows = [[{ v: 'Date', bold: true }, { v: 'Method', bold: true }, { v: 'Customer', bold: true }, { v: 'Order', bold: true }, { v: 'Currency', bold: true }, { v: 'Amount', bold: true }, { v: 'Booked by', bold: true }, { v: 'Bank line', bold: true }, { v: 'Why', bold: true }, { v: 'What to do', bold: true }, { v: 'Checked', bold: true }, { v: 'Note', bold: true }]];
    for (const r of check.rows.filter(x => x.group === g)) {
      const [cur, amt] = rowAmount(r);
      rows.push([r.date, CHANNELS[r.channel].label, rowWho(r), rowOrder(r), cur, { v: amt / 100, fmt: 'money' }, r.payment?.bookedBy || '', bankText(r), why(r), r.todo || '', ticks[r.id] ? 'Yes' : '', notes[r.id] || '']);
    }
    sheets.push({ name: l.replace(/,/g, ''), rows, widths: [11, 13, 26, 20, 8, 12, 12, 60, 60, 36, 8, 30] });
  }
  const open = [[{ v: 'Order date', bold: true }, { v: 'Order', bold: true }, { v: 'Customer', bold: true }, { v: 'Status', bold: true }, { v: 'Currency', bold: true }, { v: 'Total', bold: true }, { v: 'Paid', bold: true }, { v: 'Credited', bold: true }, { v: 'Still to pay', bold: true }, { v: 'Checked', bold: true }, { v: 'Note', bold: true }]];
  for (const o of check.openOrders) open.push([o.createdAt, o.number, o.customerName, o.status, o.currency, { v: o.total / 100, fmt: 'money' }, { v: o.paid / 100, fmt: 'money' }, { v: o.credited / 100, fmt: 'money' }, { v: o.balance / 100, fmt: 'money' }, ticks[`open:${o.id}`] ? 'Yes' : '', notes[`open:${o.id}`] || '']);
  sheets.push({ name: 'Still to be paid', rows: open, widths: [11, 20, 28, 12, 8, 12, 12, 12, 12, 8, 30] });
  return buildXlsx(sheets);
}

export function reportHtml(check, { ticks = {}, notes = {}, include = {} } = {}) {
  const inc = { paid: false, check: true, missing: true, notInCrm: true, open: true, ...include };
  const table = (g, l) => {
    const list = check.rows.filter(r => r.group === g);
    return `<h2>${esc(l)} (${list.length})</h2>${list.length ? `<table><thead><tr><th>Date</th><th>Method</th><th>Customer / order</th><th class="n">Amount</th><th>Bank line</th><th>Why / what to do</th><th>OK</th></tr></thead><tbody>${list.map(r => {
      const [cur, amt] = rowAmount(r);
      return `<tr><td>${esc(nice(r.date))}</td><td>${esc(CHANNELS[r.channel].label)}</td><td><b>${esc(rowWho(r))}</b><br><span class="m">${esc(rowOrder(r))}${r.payment?.bookedBy ? ` · ${esc(r.payment.bookedBy)}` : ''}</span></td><td class="n">${esc(money(cur, amt))}</td><td class="m">${esc(bankText(r))}</td><td>${esc(why(r))}${r.todo ? `<br><b>${esc(r.todo)}</b>` : ''}${notes[r.id] ? `<br><i>Note: ${esc(notes[r.id])}</i>` : ''}</td><td class="ok">${ticks[r.id] ? '☑' : '☐'}</td></tr>`;
    }).join('')}</tbody></table>` : '<p class="m">None.</p>'}`;
  };
  const openTable = `<h2>Still to be paid (${check.openOrders.length})</h2>${check.openOrders.length ? `<table><thead><tr><th>Order date</th><th>Customer / order</th><th class="n">Total</th><th class="n">Paid</th><th class="n">Still to pay</th><th>OK</th></tr></thead><tbody>${check.openOrders.map(o => `<tr><td>${esc(nice(o.createdAt))}</td><td><b>${esc(o.customerName)}</b><br><span class="m">${esc(o.number)} · ${esc(o.status)}</span></td><td class="n">${esc(money(o.currency, o.total))}</td><td class="n">${esc(money(o.currency, o.paid))}</td><td class="n"><b>${esc(money(o.currency, o.balance))}</b></td><td class="ok">${ticks[`open:${o.id}`] ? '☑' : '☐'}</td></tr>`).join('')}</tbody></table>` : '<p class="m">None.</p>'}`;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Payment check ${esc(check.from)} to ${esc(check.to)}</title><style>
body{font-family:"Segoe UI",Arial,sans-serif;color:#0f172a;margin:28px;font-size:12px}h1{font-size:20px;margin:0}h2{font-size:14px;margin:22px 0 6px}
table{width:100%;border-collapse:collapse}th{text-align:left;font-size:11px;color:#475569;border-bottom:1px solid #cbd5e1;padding:5px}td{border-bottom:1px solid #e2e8f0;padding:5px;vertical-align:top}
.n{text-align:right;white-space:nowrap}.m{color:#64748b;font-size:11px}.ok{font-size:15px;text-align:center}.warn{background:#fef3c7;padding:6px 10px;border-radius:6px;margin:4px 0}
.bar{position:sticky;top:0;background:#fff;padding:8px 0;margin-bottom:8px;border-bottom:1px solid #e2e8f0}.bar button{font-size:14px;padding:8px 16px;border-radius:8px;border:0;background:#0f1b33;color:#fff;font-weight:700;cursor:pointer}
@media print{.bar{display:none}body{margin:10mm}tr{page-break-inside:avoid}}
</style></head><body><div class="bar"><button id="pdfBtn">Save as PDF</button> <button onclick="window.print()" style="background:#e2e8f0;color:#0f172a">Print</button><span id="pdfMsg" style="margin-left:12px;color:#15803d"></span></div>
<script>document.getElementById('pdfBtn').onclick=async()=>{if(window.paymentChecker){const r=await window.paymentChecker.savePdf();if(r&&r.ok)document.getElementById('pdfMsg').textContent='Saved: '+r.filePath;}else window.print();};</script>
<h1>Payment check, ${esc(nice(check.from))} to ${esc(nice(check.to))}</h1>
<p class="m">${esc(check.company || '')} · CRM data from ${esc(check.snapshotTakenAt.replace('T', ' ').slice(0, 16))} · ${check.accounts.map(a => `${esc(a.account)} ${esc(a.currency)} (${esc(a.from)} to ${esc(a.to)})`).join(', ')} · all statement balances verified</p>
${check.warnings.map(w => `<div class="warn">${esc(w)}</div>`).join('')}
<table style="width:auto;min-width:60%"><thead><tr><th></th><th class="n">Bank transfer</th><th class="n">Card</th><th class="n">Amount</th></tr></thead><tbody>
${GROUPS.map(([g, l]) => `<tr><td>${esc(l)}</td><td class="n">${check.summary[g].byChannel.transfer}</td><td class="n">${check.summary[g].byChannel.card}</td><td class="n">${esc(sums(check.summary[g].sums))}</td></tr>`).join('')}
<tr><td>Still to be paid (open orders)</td><td class="n" colspan="2">${check.summary.open.count}</td><td class="n">${esc(sums(check.summary.open.sums))}</td></tr></tbody></table>
${GROUPS.filter(([g]) => inc[g]).map(([g, l]) => table(g, l)).join('')}
${inc.open ? openTable : ''}
</body></html>`;
}

export { label as groupLabel };
