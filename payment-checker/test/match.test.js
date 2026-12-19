import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCheck } from '../src/match/match.js';
import { buildSnapshot, orderTotals } from '../src/crm/snapshot.js';

const line = (seq, tradeDate, kind, credit, message, extra = {}) => ({ seq, page: 1, tradeDate, valueDate: tradeDate, kind, debit: 0, credit, balance: 0, bankRef: String(1000 + seq), message, description: message, documentNumbers: [], cardDate: null, ...extra });
const statement = transactions => ({ file: 'test.pdf', verification: { ok: true }, statement: { header: { account: '1-1', currency: 'SRD', from: '2026-11-01', to: '2026-11-30' }, transactions } });

function snapshotOf(orders, extra = {}) {
  return buildSnapshot({ user: { name: 'X' }, data: { settings: { defaultCurrency: 'SRD' }, users: [{ id: 'u', name: 'Kim' }], customers: [{ id: 'c1', name: 'Mvr Lydia Karto' }, { id: 'c2', name: 'Brown' }], invoices: extra.invoices || [], quotes: [], creditNotes: [], orders } }, { takenAt: '2026-12-01T00:00:00Z' });
}
const order = (id, number, customerId, total, payments, status = 'Completed') => ({ id, number, customerId, currency: 'SRD', items: [{ qty: 1, unitPrice: total, taxRate: 0 }], status, createdAt: '2026-11-01T00:00:00Z', payments });
const pay = (id, amount, date, method) => ({ id, amount, date, method, actorId: 'u' });

test('order number + amount = paid; wrong amount = check; nothing = missing; extra bank line = not in CRM', () => {
  const snap = snapshotOf([
    order('o1', 'ORD-2026-11-00089', 'c1', 3650, [pay('p1', 3650, '2026-11-07', 'Bank transfer')]),
    order('o2', 'ORD-2026-11-00090', 'c1', 3500, [pay('p2', 3500, '2026-11-08', 'Bank transfer')]),
    order('o3', 'ORD-2026-11-00091', 'c1', 800, [pay('p3', 800, '2026-11-09', 'Bank transfer')]),
    order('o4', 'ORD-2026-11-00092', 'c2', 4875, [pay('p4', 4875, '2026-11-03', 'Cash')]),
  ]);
  const st = statement([
    line(1, '2026-11-07', 'transfer_in', 365000, 'MOB TRF ORD-2026-11-00089', { documentNumbers: [{ prefix: 'ORD', number: '2026-11-00089', normalized: 'ORD-2026-11-00089', matchedText: 'ORD-2026-11-00089' }] }),
    line(2, '2026-11-08', 'transfer_in', 345000, 'INV 2026 11 00090', { documentNumbers: [{ prefix: null, number: '2026-11-00090', normalized: '2026-11-00090', matchedText: '2026 11 00090' }] }),
    line(3, '2026-11-03', 'transfer_in', 487500, 'Restant betaling poort Brown'),
  ]);
  const r = runCheck({ snapshot: snap, statements: [st], from: '2026-11-01', to: '2026-11-30' });
  const by = id => r.rows.find(x => x.payment?.id === id);
  assert.equal(by('p1').group, 'paid');
  assert.equal(by('p1').evidence, 'Order nr + amount');
  assert.equal(by('p2').group, 'check');
  assert.match(by('p2').reasons.map(x => x.text).join(), /Amount differs/);
  assert.equal(by('p3').group, 'missing');
  const extra = r.rows.find(x => x.group === 'notInCrm');
  assert.equal(extra.line.amount, 487500);
  assert.match(extra.reasons.map(x => x.text).join(), /booked as Cash/);
  assert.equal(r.summary.paid.count, 1);
  assert.equal(r.summary.missing.count, 1);
});

test('card payments match card settlements by swipe date and amount', () => {
  const snap = snapshotOf([
    order('o1', 'ORD-1', 'c1', 2500, [pay('p1', 2500, '2026-11-14', 'Card')]),
    order('o2', 'ORD-2', 'c1', 2500, [pay('p2', 2500, '2026-11-14', 'Card')]),
    order('o3', 'ORD-3', 'c1', 1100, [pay('p3', 1100, '2026-11-14', 'Card')]),
  ]);
  const st = statement([
    line(1, '2026-11-15', 'card_settlement', 250000, 'POS Purchase ref.1-14/11/26@', { cardDate: '2026-11-14' }),
    line(2, '2026-11-15', 'card_settlement', 250000, 'POS Purchase ref.2-14/11/26@', { cardDate: '2026-11-14' }),
  ]);
  const r = runCheck({ snapshot: snap, statements: [st], from: '2026-11-01', to: '2026-11-30' });
  assert.equal(r.rows.filter(x => x.group === 'paid' && x.channel === 'card').length, 2);
  assert.equal(r.rows.find(x => x.payment?.id === 'p3').group, 'missing');
});

test('one bank line is never used for two CRM payments', () => {
  const snap = snapshotOf([
    order('o1', 'ORD-1', 'c1', 4150, [pay('p1', 4150, '2026-11-02', 'Bank transfer')]),
    order('o2', 'ORD-2', 'c2', 4150, [pay('p2', 4150, '2026-11-02', 'Bank transfer')]),
  ]);
  const st = statement([line(1, '2026-11-02', 'transfer_in', 415000, 'Betaling poort motor')]);
  const r = runCheck({ snapshot: snap, statements: [st], from: '2026-11-01', to: '2026-11-30' });
  const groups = r.rows.map(x => x.group).sort();
  assert.deepEqual(groups, ['check', 'missing']);
});

test('order paid twice (bank + cash) is flagged', () => {
  const snap = snapshotOf([order('o1', 'ORD-2026-11-00219', 'c1', 3750, [pay('p1', 3750, '2026-11-20', 'Bank transfer'), pay('p2', 3750, '2026-11-21', 'Cash')])]);
  const st = statement([line(1, '2026-11-20', 'transfer_in', 375000, 'Aankoop poortmotor Karto')]);
  const r = runCheck({ snapshot: snap, statements: [st], from: '2026-11-01', to: '2026-11-30' });
  const row = r.rows.find(x => x.payment?.id === 'p1');
  assert.equal(row.group, 'check');
  assert.ok(row.flags.includes('overpaid'));
});

test('open orders: balance > 0, not canceled', () => {
  const snap = snapshotOf([
    order('o1', 'ORD-1', 'c1', 9000, [pay('p1', 2600, '2026-11-17', 'Card')]),
    order('o2', 'ORD-2', 'c1', 500, [], 'Canceled'),
    order('o3', 'ORD-3', 'c1', 500, [pay('p3', 500, '2026-11-17', 'Cash')]),
  ]);
  const r = runCheck({ snapshot: snap, statements: [statement([])], from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(r.openOrders.map(o => [o.number, o.balance]), [['ORD-1', 640000]]);
});

test('order totals follow the CRM rules (tax included, discount, credit notes)', () => {
  const o = { items: [{ qty: 2, unitPrice: 110, taxRate: 10, taxIncluded: true }, { qty: 1, unitPrice: 100, taxRate: 10 }], discount: { type: 'percent', value: 10 }, payments: [{ amount: 100 }] };
  const t = orderTotals(o, [{ total: 20 }]);
  assert.equal(t.total, 29700); // (220 + 110) * 0.9
  assert.equal(t.paid, 10000);
  assert.equal(t.balance, 17700);
});
