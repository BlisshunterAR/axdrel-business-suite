// Tests use made-up statements laid out exactly like a Trustbank Amanah PDF
// (same text pieces and positions), so no real bank data is stored here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readStatementText, StatementReadError } from '../src/statement/index.js';
import { parseAmount, parseBalance, formatCents, parseDmy } from '../src/statement/money.js';
import { undouble } from '../src/statement/trustbank.js';
import { findDocumentNumbers } from '../src/statement/references.js';

const money = c => formatCents(c);
const bal = c => `${formatCents(Math.abs(c))} ${c < 0 ? 'DR' : 'CR'}`;

/** Build text data for a statement. rows are newest first, like the bank prints. */
function makeStatement({ opening, rows, perPage = 3, from = '01/11/2026', to = '18/12/2026', currency = 'SRD' }) {
  // compute balances oldest -> newest
  let running = opening;
  const withBal = [...rows].reverse().map(r => { running += (r.credit || 0) - (r.debit || 0); return { ...r, balance: running }; }).reverse();
  const closing = running;
  const pages = [];
  for (let start = 0, n = 1; start < withBal.length || n === 1; start += perPage, n++) {
    const items = [];
    const add = (str, x, y, w = str.length * 6) => items.push({ str, x, y, w });
    add('Trustbank Amanah Online Banking Services – NOT FOR OFFICIAL USE', 399.8, 832, 388.1);
    add('Date: Friday, 18 Dec 2026 12:28:25 PM', 71.5, 86.8);
    add('Branch: Trustbank Amanah Plutostraat', 774.1, 86.8);
    add('Name: TEST COMPANY', 71.5, 108.8);
    add(`From Date: ${from}`, 774.1, 108.8, 164.4);
    add(`To Date: ${to}`, 938.6, 108.8, 145.8);
    add('accountNo_Eng: 1-111-111111-11111-0', 71.5, 130.8);
    add('Account Type: Business Current Acc', 774.1, 130.8);
    add(`Account Available Balance: ${bal(closing)}`, 71.5, 152.8);
    add(`Currency: ${currency}`, 422.9, 152.8);
    add('Blocked Balance: 0.00', 71.5, 174.8);
    add('Pending settlements: 0.00', 774.1, 174.8);
    add('Statement of Account', 73.5, 212.8);
    add('Trade Date', 128.9, 247.8, 55);
    add('Value Date', 304.8, 247.8, 54.4);
    add('Description', 480.2, 247.8, 55);
    add(`Debit (${currency})`, 653.7, 247.8, 59.2);
    add(`Credit (${currency})`, 827.5, 247.8, 62.9);
    add('Balance', 1014.8, 247.8, 39.7);
    let y = 266;
    if (n === 1) { add(`Opening Balance (${currency}):`, 968.6, y, 132); add(bal(opening), 997.6, y + 12, 74); y += 30; }
    for (const r of withBal.slice(start, start + perPage)) {
      add(r.date, 126.4, y, 60);
      add(r.date, 302, y, 60);
      r.desc.forEach((line, i) => add(line, 508 - line.length * 3, y + i * 12, line.length * 6));
      if (r.debit) add(money(r.debit), 768.2 - 46.7, y, 46.7);
      if (r.credit) add(money(r.credit), 943.8 - 46.7, y, 46.7);
      add(bal(r.balance), 1038.8, y, 80.7);
      y += Math.max(2, r.desc.length) * 12 + 6;
    }
    if (start + perPage >= withBal.length) {
      const td = withBal.reduce((s, r) => s + (r.debit || 0), 0);
      const tc = withBal.reduce((s, r) => s + (r.credit || 0), 0);
      add(`Total From ${from} To ${to}`, 246.2, y, 205.3);
      add(money(td), 708.1, y + 1, 60);
      add(money(tc), 883.8, y + 1, 60);
      add(`Available Balance: ${formatCents(Math.abs(closing))}`, 957.4, y + 1, 162);
      add(closing < 0 ? 'DR' : 'CR', 1102.1, y + 13, 17.3);
      add(`Closing Balance (${currency}):`, 989.5, y + 31, 130);
      add(bal(closing), 1038.8, y + 43, 80.7);
    }
    pages.push({ number: n, width: 1191, height: 842, items });
    if (start + perPage >= withBal.length) break;
  }
  return { pages };
}

const ROWS = [
  { date: '18/12/2026', desc: ['POS WITHDR #', '700885171,POS Purchase', 'ref.014536-1218091910-00006'], debit: 159176 },
  { date: '18/12/2026', desc: ['SWIFT SNEP # 1225616,INV', '2026 12 00531 Tjong Akiet', 'Joshu INV 2026 12 00531', 'Tjong Akiet Joshu'], credit: 1430000 },
  { date: '17/12/2026', desc: ['SWIFT SNEP # 1225502,INV-', '2026-12-00525 INV-2026-12-', '00525'], credit: 1420000 },
  { date: '17/12/2026', desc: ['Settlement Entry #', '1225136,POS Purchase', 'ref.635100902227-17/12/26@'], credit: 500000 },
  { date: '30/11/2026', desc: ['monthly fee CO CA Corporate'], debit: 2500 },
  { date: '02/11/2026', desc: ['Cash Withdrawal #', '1070691,Singh Ricardo Singh', 'Ricardo'], debit: 5000000 },
  { date: '02/11/2026', desc: ['SWIFT SNEP # 1064898,2de', 'bet Poort motor 2de bet Poort', 'motor'], credit: 415000 },
];

test('reads and verifies a multi-page statement', () => {
  const { statement, verification } = readStatementText(makeStatement({ opening: 8880368, rows: ROWS }));
  assert.equal(verification.ok, true, JSON.stringify(verification.checks.filter(c => !c.ok)));
  assert.equal(verification.order, 'newest-first');
  assert.equal(statement.transactions.length, 7);
  assert.equal(statement.header.account, '1-111-111111-11111-0');
  assert.equal(statement.header.from, '2026-11-01');
  const [pos, inv, inv2, card, fee, cash, snep] = statement.transactions;
  assert.equal(pos.debit, 159176); assert.equal(pos.kind, 'card_purchase');
  assert.equal(inv.credit, 1430000); assert.equal(inv.kind, 'transfer_in'); assert.equal(inv.bankRef, '1225616');
  assert.equal(inv.message, 'INV 2026 12 00531 Tjong Akiet Joshu');
  assert.deepEqual(inv.documentNumbers.map(d => d.normalized), ['INV-2026-12-00531']);
  assert.equal(inv2.message, 'INV-2026-12-00525');
  assert.equal(card.kind, 'card_settlement');
  assert.equal(fee.kind, 'bank_fee'); assert.equal(fee.bankRef, '');
  assert.equal(cash.kind, 'cash_withdrawal');
  assert.equal(snep.message, '2de bet Poort motor');
  assert.equal(statement.closing, statement.transactions[0].balance);
});

test('a wrong amount anywhere fails the balance chain', () => {
  const data = makeStatement({ opening: 8880368, rows: ROWS });
  const it = data.pages[0].items.find(i => i.str === '14,300.00');
  it.str = '14,800.00';
  const { verification } = readStatementText(data);
  assert.equal(verification.ok, false);
  const chain = verification.checks.find(c => c.name.includes('balance chain'));
  assert.equal(chain.ok, false);
  assert.match(chain.detail, /page 1/);
});

test('a missing transaction is caught', () => {
  const data = makeStatement({ opening: 8880368, rows: ROWS });
  // drop every text piece of the 2nd transaction on page 1
  const y = data.pages[0].items.find(i => i.str === '14,300.00').y;
  data.pages[0].items = data.pages[0].items.filter(i => i.y < y || i.y >= y + 48);
  const { verification } = readStatementText(data);
  assert.equal(verification.ok, false);
});

test('a credit read as a debit is caught', () => {
  const data = makeStatement({ opening: 8880368, rows: ROWS });
  const it = data.pages[0].items.find(i => i.str === '14,300.00');
  it.x = 768.2 - 46.7; // move into the Debit column
  const { verification } = readStatementText(data);
  assert.equal(verification.ok, false);
});

test('unknown text stops the reader instead of being ignored', () => {
  const data = makeStatement({ opening: 8880368, rows: ROWS });
  data.pages[0].items.push({ str: 'Something new', x: 600, y: 120, w: 70 });
  assert.throws(() => readStatementText(data), StatementReadError);
});

test('a missing last page is refused', () => {
  const data = makeStatement({ opening: 8880368, rows: ROWS });
  data.pages.pop();
  assert.throws(() => readStatementText(data), /closing balance/i);
});

test('two amounts on one line are refused', () => {
  const data = makeStatement({ opening: 8880368, rows: ROWS });
  const it = data.pages[0].items.find(i => i.str === '14,300.00');
  data.pages[0].items.push({ ...it, x: 768.2 - 46.7 });
  assert.throws(() => readStatementText(data), /exactly one amount/);
});

test('page header must be the same on every page', () => {
  const data = makeStatement({ opening: 8880368, rows: ROWS });
  data.pages[1].items.find(i => i.str.startsWith('accountNo_Eng')).str = 'accountNo_Eng: 9-999-999999-99999-0';
  assert.throws(() => readStatementText(data), /differs from page 1/);
});

test('a statement going below zero (DR) still adds up', () => {
  const rows = [{ date: '05/11/2026', desc: ['Cash Withdrawal #', '1,x'], debit: 100000 }];
  const { statement, verification } = readStatementText(makeStatement({ opening: 50000, rows }));
  assert.equal(verification.ok, true);
  assert.equal(statement.closing, -50000);
});

test('money and dates are parsed exactly', () => {
  assert.equal(parseAmount('1,591.76'), 159176);
  assert.equal(parseAmount('702,320.14'), 70232014);
  assert.equal(parseAmount('0.10'), 10);
  assert.equal(parseAmount('1,59.76'), null);
  assert.equal(parseAmount('1591.7'), null);
  assert.equal(parseAmount('12,300'), null);
  assert.equal(parseBalance('359,504.63 CR'), 35950463);
  assert.equal(parseBalance('12.00 DR'), -1200);
  assert.equal(parseBalance('12.00'), null);
  assert.equal(formatCents(35950463), '359,504.63');
  assert.equal(formatCents(-5), '-0.05');
  assert.equal(parseDmy('18/12/2026'), '2026-12-18');
  assert.equal(parseDmy('31/11/2026'), null);
});

test('doubled messages are kept once only when both halves are identical', () => {
  assert.equal(undouble('tbv Santokhi A tbv Santokhi A'), 'tbv Santokhi A');
  assert.equal(undouble('INV-2026-12-00525 INV-2026-12-00525'), 'INV-2026-12-00525');
  assert.equal(undouble('Herstelwerkzaamhede n poort Herstelwerkzaamheden poort'), 'Herstelwerkzaamhede n poort');
  assert.equal(undouble('betaling'), 'betaling');
  assert.equal(undouble('a b c'), 'a b c');
});

test('document numbers are found however the customer typed them', () => {
  const n = s => findDocumentNumbers(s).map(d => d.normalized);
  assert.deepEqual(n('INV 2026 12 00531 Tjong Akiet Joshu'), ['INV-2026-12-00531']);
  assert.deepEqual(n('INV20261100090'), ['INV-2026-11-00090']);
  assert.deepEqual(n('Inv2026120364'), ['INV-2026-12-00364']);
  assert.deepEqual(n('Fact 2026-11-00330'), ['INV-2026-11-00330']);
  assert.deepEqual(n('Quo -2026-11-00031'), ['QUO-2026-11-00031']);
  assert.deepEqual(n('inv2026-11-00055tnv Ilahi'), ['INV-2026-11-00055']);
  assert.deepEqual(n('restant ORD-2026-11-00219'), ['ORD-2026-11-00219']);
  assert.deepEqual(n('2026-11-00040'), ['2026-11-00040']);
  assert.deepEqual(n('poort motor 0300'), []);
  assert.deepEqual(n('Stondoifistraat 9'), []);
});
